const process = require('node:process')
const { freshUser } = require('../auth')
const { hash } = require('../validation')
const { createCommentBacklog } = require('./comment-backlog')
const { createRegistry, emptyRegistry, validId } = require('./registry')
const { createSubscriptionService, intents, outbox } = require('./service')
const { createSubscriptionWorker } = require('./worker')

const privacyStages = Object.freeze([intents, outbox, 'subscription_quotas'])
const taskActions = new Set(['apply', 'withdraw', 'select', 'accept', 'decline', 'release', 'cancel', 'request_completion', 'complete'])
const publicComment = row => row?.visibility === 'active' && (row.audience === undefined || row.audience === 'public')
function readablePost(post, now) {
  return post?.visibility === 'active' && !post.trash && !post.archivedAt
    && !(post.category === 'activity' && (['ended', 'cancelled'].includes(post.progressStatus) || (Number.isSafeInteger(post.expiresAt) && post.expiresAt <= now)))
}
const taskKey = (postId, userId) => `application_${hash(postId, userId).slice(0, 40)}`
const roleForTask = (post, userId) => post.authorUserId === userId ? 'owner' : 'participant'

function readSubscriptionConfig(env = process.env) {
  const runtimeEnvironment = env.TCB_ENV || env.SCF_NAMESPACE || ''
  const environment = env.COMMUNITY_SUBSCRIPTION_ENV_ID || runtimeEnvironment
  let templates = []
  let valid = true
  try {
    const raw = env.COMMUNITY_SUBSCRIPTION_TEMPLATES_JSON || '[]'
    if (raw.length > 16_384)
      throw new Error('Configuration too large')
    templates = JSON.parse(raw)
    if (!Array.isArray(templates))
      throw new Error('Invalid template configuration')
  }
  catch { valid = false }
  // The database uses the function's current environment, even if a different
  // environment and its template are both present in the subscription settings.
  const enabled = valid && !!runtimeEnvironment && environment === runtimeEnvironment && env.COMMUNITY_SUBSCRIPTIONS_ENABLED === '1'
  return {
    enabled,
    dispatchEnabled: enabled && env.COMMUNITY_SUBSCRIPTION_DISPATCH_ENABLED === '1',
    environment,
    appId: env.COMMUNITY_WECHAT_APP_ID || '',
    miniprogramState: env.COMMUNITY_SUBSCRIPTION_MINIPROGRAM_STATE || 'formal',
    templates: valid ? templates : [],
  }
}

function createSubscriptionIntegration(db, options = {}) {
  const now = options.now || Date.now
  let registry = emptyRegistry
  try {
    registry = createRegistry({ enabled: options.enabled, env: options.environment, appid: options.appId, templates: options.templates })
  }
  catch {
    // Invalid optional configuration must not break the existing community API.
  }
  const isCommentEnabled = () => registry.hasTemplateFor('post_comment')
  const isEnabled = () => isCommentEnabled() || registry.hasTemplateFor('task_update')
  const getRegistry = () => registry

  async function fenceAccount(tx, key, publicUserId) {
    if (!validId(key) || !validId(publicUserId))
      return null
    const account = await tx.get('users', key)
    if (!account || account.deletion || account.publicUserId !== publicUserId)
      return null
    await tx.set('users', key, account)
    return account
  }

  function actor(user) {
    return { recipientUserId: user.publicUserId, accountGeneration: user.publicUserId, accountKey: user._id, openid: user.openid }
  }

  async function canSubscribe(tx, current, scope) {
    const user = await freshUser(tx, { _id: current.accountKey, openid: current.openid, publicUserId: current.recipientUserId })
    await tx.set('users', user._id, user)
    const post = await tx.get('posts', scope.postId)
    if (!readablePost(post, now()))
      return false
    let permission = true
    if (scope.eventKind === 'task_update') {
      if (post.category !== 'task')
        return false
      const state = await tx.get('task_states', post._id)
      if (['completed', 'cancelled'].includes(state?.status || post.progressStatus))
        return false
      permission = roleForTask(post, user.publicUserId)
      if (permission === 'participant') {
        const application = await tx.get('task_applications', taskKey(post._id, user.publicUserId))
        if (!state || !application || application.postId !== post._id || application.applicantUserId !== user.publicUserId || application.generation !== state.generation
          || !['pending', 'selected', 'accepted'].includes(application.status) || !state.applicationIds?.includes(application._id)) {
          return false
        }
        await tx.set('task_applications', application._id, application)
      }
      if (state)
        await tx.set('task_states', state._id, state)
    }
    await tx.set('posts', post._id, post)
    return permission
  }

  const service = createSubscriptionService({
    db,
    clock: now,
    getRegistry,
    canSubscribe,
    async canRevoke(tx, current) {
      const user = await freshUser(tx, { _id: current.accountKey, openid: current.openid, publicUserId: current.recipientUserId })
      await tx.set('users', user._id, user)
      return true
    },
  })

  async function commentEligible(tx, notice, post) {
    const comment = await tx.get('comments', notice.commentId)
    if (!publicComment(comment) || comment.postId !== notice.postId || comment.authorUserId !== notice.actor?.publicUserId)
      return false
    let recipientUserId = post.authorUserId
    for (const id of new Set([comment.rootCommentId, comment.replyToCommentId].filter(Boolean))) {
      const parent = await tx.get('comments', id)
      if (!publicComment(parent) || parent.postId !== notice.postId)
        return false
      if (id === comment.replyToCommentId)
        recipientUserId = parent.authorUserId
      await tx.set('comments', parent._id, parent)
    }
    if (recipientUserId !== notice.recipientUserId)
      return false
    await tx.set('comments', comment._id, comment)
    return true
  }

  async function taskEligible(tx, notice, post) {
    const expected = notice.subscriptionTask
    if (post.category !== 'task' || !expected || !taskActions.has(expected.action))
      return false
    const state = await tx.get('task_states', post._id)
    if (!state || post.progressStatus !== state.status || ['status', 'revision', 'round', 'generation'].some(key => state[key] !== expected[key]))
      return false
    if (notice.recipientUserId !== post.authorUserId) {
      const application = await tx.get('task_applications', taskKey(post._id, notice.recipientUserId))
      // Cancellation advances the task generation as it releases the former participant.
      const generation = state.generation - Number(expected.action === 'cancel')
      if (!application || application.postId !== post._id || application.applicantUserId !== notice.recipientUserId || application.generation !== generation)
        return false
      if (['cancel', 'release'].includes(expected.action)) {
        if (!['selected', 'accepted', 'declined', 'withdrawn'].includes(application.status))
          return false
      }
      else if (state.selectedApplicationId !== application._id || !['selected', 'accepted'].includes(application.status)) {
        return false
      }
      await tx.set('task_applications', application._id, application)
    }
    await tx.set('task_states', state._id, state)
    return true
  }

  async function resolveRecipient(tx, event) {
    const notice = await tx.get('notifications', event.eventId)
    if (!notice || notice.deleted || notice.privateComment || notice.targetUnavailable || notice.recipientUserId !== event.recipientUserId
      || notice.postId !== event.postId || notice.createdAt !== event.occurredAt || event.accountGeneration !== event.recipientUserId) {
      return null
    }
    const kind = notice.type === 'task_update' ? 'task_update' : ['post_comment', 'comment_reply'].includes(notice.type) ? 'post_comment' : null
    if (kind !== event.eventKind)
      return null
    const post = await tx.get('posts', notice.postId)
    if (!readablePost(post, now()))
      return null
    const recipient = await fenceAccount(tx, notice.subscriptionRecipientAccountKey, notice.recipientUserId)
    const author = await fenceAccount(tx, notice.subscriptionPostAuthorAccountKey || post.authorAccountKey, post.authorUserId)
    const source = await fenceAccount(tx, notice.subscriptionActorAccountKey, notice.actor?.publicUserId)
    if (!recipient || !author || !source)
      return null
    if (!(kind === 'post_comment' ? await commentEligible(tx, notice, post) : await taskEligible(tx, notice, post)))
      return null
    await tx.set('posts', post._id, post)
    await tx.set('notifications', notice._id, notice)
    return {
      openId: recipient.openid,
      ...(kind === 'task_update' && {
        taskStatus: notice.subscriptionTask.status,
        taskRevision: notice.subscriptionTask.revision,
        taskRole: roleForTask(post, recipient.publicUserId),
      }),
    }
  }

  async function enqueueNotification(tx, notice, metadata = {}) {
    if (!isEnabled())
      return false
    const kind = notice?.type === 'task_update' ? 'task_update' : ['post_comment', 'comment_reply'].includes(notice?.type) ? 'post_comment' : null
    if (!kind || !registry.hasTemplateFor(kind) || notice.privateComment || notice.deleted || !validId(notice._id)
      || !validId(metadata.recipientAccountKey) || !validId(metadata.actorAccountKey)) {
      return false
    }
    const saved = await tx.get('notifications', notice._id)
    if (!saved || ['recipientUserId', 'postId', 'commentId', 'type', 'createdAt'].some(key => saved[key] !== notice[key]))
      return false
    const post = await tx.get('posts', notice.postId)
    const authorKey = metadata.postAuthorAccountKey || post?.authorAccountKey
    if (!validId(authorKey))
      return false
    const enriched = { ...saved, subscriptionRecipientAccountKey: metadata.recipientAccountKey, subscriptionActorAccountKey: metadata.actorAccountKey, subscriptionPostAuthorAccountKey: authorKey }
    if (kind === 'task_update') {
      if (!taskActions.has(metadata.taskAction) || ![metadata.taskRevision, metadata.taskRound, metadata.taskGeneration].every(value => Number.isSafeInteger(value) && value >= 0))
        return false
      enriched.subscriptionTask = { action: metadata.taskAction, status: metadata.taskStatus, revision: metadata.taskRevision, round: metadata.taskRound, generation: metadata.taskGeneration }
    }
    const event = { eventId: notice._id, eventKind: kind, recipientUserId: notice.recipientUserId, postId: notice.postId, accountGeneration: notice.recipientUserId, occurredAt: notice.createdAt }
    await tx.set('notifications', notice._id, enriched)
    // Check the same authority at enqueue and claim. The caller supplies the
    // transaction, either a comment backlog promotion or a task mutation.
    const recipient = await resolveRecipient(tx, event)
    return recipient ? service.enqueue(tx, { ...event, taskRole: recipient.taskRole, taskRevision: recipient.taskRevision }) : false
  }

  const isDispatchEnabled = () => isEnabled() && options.dispatchEnabled === true && typeof options.send === 'function' && typeof options.listDue === 'function'
  const worker = createSubscriptionWorker({
    db,
    clock: now,
    getRegistry,
    listDue: options.listDue || (async () => []),
    resolveRecipient,
    send: options.send || (async () => ({ kind: 'unknown' })),
    isDispatchEnabled,
  })
  const promoteComments = createCommentBacklog({ db, environment: options.environment, appId: options.appId, enqueueNotification })
  async function drain(input) {
    let errors = 0
    if (isCommentEnabled() && isDispatchEnabled()) {
      try {
        errors = await promoteComments(input)
      }
      catch { errors++ }
    }
    const delivery = await worker.drain(input)
    return errors ? { ...delivery, error: (delivery.error ?? 0) + errors } : delivery
  }

  async function eraseRow(tx, collection, row, user) {
    const uid = user.publicUserId
    if (collection === intents) {
      if (row.recipientUserId === uid)
        await tx.remove(collection, row._id)
    }
    else if (collection === outbox) {
      const notice = await tx.get('notifications', row.eventId)
      const post = await tx.get('posts', row.postId)
      if (row.recipientUserId === uid || !notice || notice.actor?.publicUserId === uid || !post || post.visibility === 'deleted')
        await tx.remove(collection, row._id)
    }
    else if (collection === 'subscription_quotas') {
      if (row.ownerUserId === uid || row._id === hash('subscription-quota', options.appId, 'user', uid))
        await tx.remove(collection, row._id)
    }
  }

  return {
    isEnabled,
    isCommentEnabled,
    actions: {
      async prepareSubscription(input, user) { return isEnabled() ? service.prepare(actor(user), input) : { status: 'unavailable' } },
      async recordSubscription(input, user) { return isEnabled() ? service.record(actor(user), input) : { status: 'unavailable' } },
      async revokeSubscription(input, user) { return service.revoke(actor(user), input) },
      async getSubscriptionStatus(input, user) { return isEnabled() ? service.getStatus(actor(user), input) : { status: 'unavailable' } },
    },
    enqueueNotification,
    drain,
    eraseRow,
    privacyStages,
  }
}

module.exports = { createSubscriptionIntegration, readSubscriptionConfig, privacyStages }
