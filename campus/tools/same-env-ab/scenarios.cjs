const { createHash, randomBytes } = require('node:crypto')
const { tables, optionalTables } = require('./namespace.cjs')
const { runPrivateScenario } = require('./private-replies.cjs')

const controlId = '_qa_control'
function missingCollection(error) {
  return error?.code === 'DATABASE_COLLECTION_NOT_EXIST' || error?.errCode === -502005
}
function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

async function runScenario({ db, createApi, config, state, check, scenario }) {
  if (['privateSeed', 'privateRead', 'privateErasure'].includes(scenario))
    return runPrivateScenario({ db, createApi, config, state, check, scenario })
  let time = state.now
  const identity = `${config.prefix}${randomBytes(4).toString('hex')}`
  const actor = `${identity}_author`
  const admin = `${identity}_admin`
  let request = 0
  // Real business handlers; deliberate simulated moderation. No feature factory,
  // raw subscription query, storage port, WeChat provider, or external sender.
  const api = createApi(db, { now: () => time, feedEnabled: true, lifecycleEnabled: true, feedKey: digest([config.prefix, 'qa-feed']), trashRetentionMs: 60000, pinLimit: 3, moderation: { check: async () => 'pass' } })
  async function call(action, input = {}, who = actor) {
    state.stage = action
    const response = await api({ action, input }, who)
    if (response?.ok !== true) {
      state.businessCode = response?.error?.code
      throw new Error('QA_BUSINESS_REJECTED')
    }
    return response.data
  }
  async function enroll(who) {
    await call('activateMyCommunityAccount', { confirm: true }, who)
    const key = `u_${digest([who])}`
    const user = await db.get('users', key)
    check(!!user && user.openid === who, 'ENROLLMENT_IDENTITY')
    return user
  }
  async function seed(user, suffix, createdAt = time) {
    const id = `${identity}_${suffix}`
    await db.set('posts', id, { category: 'dynamic', visibility: 'active', content: '合成校园验收内容', createdAt, updatedAt: createdAt, commentCount: 0, author: { publicUserId: user.publicUserId, displayName: '合成验收作者' }, authorUserId: user.publicUserId })
    return id
  }
  async function change(id, action, who = actor, extra = {}) {
    const row = await db.get('posts', id)
    return call('changePostLifecycle', { postId: id, action, expectedRevision: row.lifecycleRevision || 0, clientRequestId: `${identity}_${++request}`, ...extra }, who)
  }
  async function denied(action, input, who, code, stage) {
    state.stage = action
    const result = await api({ action, input }, who)
    check(result?.ok === false && (Array.isArray(code) ? code.includes(result.error?.code) : result.error?.code === code), stage)
  }

  if (scenario === 'health') {
    check(true, 'AUTHENTICATED_NAMESPACE')
    return {}
  }
  if (scenario === 'database') {
    const id = `${identity}_db`
    state.stage = 'missing-document'
    check(await db.get('requests', id) === undefined, 'MISSING_DOCUMENT')
    await db.set('requests', id, { synthetic: true, count: 0 })
    check((await db.get('requests', id)).count === 0, 'SET_GET')
    let rolledBack = false
    try {
      await db.transaction(async (tx) => {
        await tx.set('requests', id, { synthetic: true, count: 99 })
        throw new Error('QA_INTENTIONAL_ROLLBACK')
      })
    }
    catch (error) {
      if (error?.message !== 'QA_INTENTIONAL_ROLLBACK')
        throw error
      rolledBack = true
    }
    check(rolledBack && (await db.get('requests', id)).count === 0, 'ROLLBACK')
    state.stage = 'two-writers'
    let callbacks = 0
    await Promise.all([0, 1].map(() => db.transaction(async (tx) => {
      callbacks++
      const row = await tx.get('requests', id)
      await tx.set('requests', id, { ...row, count: row.count + 1 })
    })))
    check((await db.get('requests', id)).count === 2, 'NO_LOST_UPDATE')
    await db.transaction(tx => tx.remove('requests', id))
    check(await db.get('requests', id) === undefined, 'TRANSACTION_REMOVE')
    return { transactionCallbacks: Math.min(callbacks, 20), concurrentWriters: 2, conflictWasForced: false }
  }
  if (scenario === 'accountErasure') {
    // This synthetic job lives in the same prefixed requests collection as the
    // control lease. Its QA metadata is retained until cleanup, not counted as
    // erased product data. A fixed server-derived identity permits bounded
    // continuation without accepting a client-selected account or cursor.
    const jobId = '_qa_account_erasure'
    const subject = `${config.prefix}erasure_subject`
    const observer = `${config.prefix}erasure_observer`
    const body = `qa_erasure_${digest([config.prefix, 'body']).slice(0, 18)}`
    const retainedBody = '合成验收中应保留的其他作者内容'
    let job = await db.get('requests', jobId)
    if (!job) {
      const target = await enroll(subject)
      const other = await enroll(observer)
      const post = await call('createPost', { category: 'dynamic', content: body, clientRequestId: 'qa-erasure-own-post' }, subject)
      const retained = await call('createPost', { category: 'dynamic', content: retainedBody, clientRequestId: 'qa-erasure-retained-post' }, observer)
      const comment = await call('createComment', { postId: retained.id, content: body, clientRequestId: 'qa-erasure-comment' }, subject)
      job = { version: 1, targetUserId: target.publicUserId, targetAccountKey: target._id, observerAccountKey: other._id, postId: post.id, retainedPostId: retained.id, commentId: comment.id, fixtureVerified: false, started: false, completed: false }
      await db.set('requests', jobId, job)
      job = await db.get('requests', jobId)
    }
    check(job._qaRun === config.prefix, 'ERASURE_JOB_OWNERSHIP')
    check(job.version === 1 && typeof job.fixtureVerified === 'boolean' && typeof job.started === 'boolean' && typeof job.completed === 'boolean'
      && job.targetAccountKey === `u_${digest([subject])}` && job.observerAccountKey === `u_${digest([observer])}`
      && [job.targetUserId, job.postId, job.retainedPostId, job.commentId].every(value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value)), 'ERASURE_JOB_IDENTITY')
    if (!job.fixtureVerified) {
      check(!job.started && (await call('getPost', { postId: job.postId }, observer)).content === body, 'ERASURE_FIXTURE_READABLE')
      job = { ...job, fixtureVerified: true }
      await db.set('requests', jobId, job)
    }
    if (!job.started) {
      const started = await call('startOwnDataDeletion', { confirm: true }, subject)
      check(started.status === 'deleting' && started.hasMore === true, 'ERASURE_STARTED')
      job = { ...job, started: true }
      await db.set('requests', jobId, job)
    }
    let status = await call('getOwnDataDeletionStatus', {}, subject)
    let batches = 0
    if (status.status === 'deleting') {
      await denied('bootstrapCurrentUser', {}, subject, 'ACCOUNT_DELETING', 'ERASURE_ACCOUNT_FENCED')
      await denied('getPost', { postId: job.postId }, observer, ['NOT_FOUND', 'POST_DELETED'], 'ERASURE_PUBLIC_READ_FENCED')
      for (; status.hasMore && batches < 4; batches++)
        status = await call('processOwnDataDeletion', {}, subject)
    }
    check(status.status === 'deleting' || status.status === 'absent', 'ERASURE_STATUS')
    if (status.status !== 'absent') {
      check(status.hasMore === true, 'ERASURE_PROGRESS_EXPLICIT')
      return { completed: false, hasMore: true, batches, fixtureLedgerRetained: true, mediaAndSubscriptionsVerified: false }
    }
    check(status.hasMore === false && await db.get('users', job.targetAccountKey) === undefined, 'ERASURE_ACCOUNT_REMOVED')
    const erasedPost = await db.get('posts', job.postId)
    const erasedComment = await db.get('comments', job.commentId)
    check(erasedPost?.visibility === 'deleted' && erasedPost.content === '' && erasedPost.authorUserId === 'user_deleted', 'ERASURE_POST_CONTENT')
    check(erasedComment?.visibility === 'deleted' && erasedComment.content === '' && erasedComment.authorUserId === 'user_deleted', 'ERASURE_COMMENT_CONTENT')
    check(await db.count('requests', { ownerUserId: job.targetUserId }) === 0, 'ERASURE_REQUEST_COPIES')
    check(await db.count('notifications', { 'actor.publicUserId': job.targetUserId }) === 0
      && await db.count('notifications', { recipientUserId: job.targetUserId }) === 0, 'ERASURE_NOTICE_COPIES')
    const retained = await call('getPost', { postId: job.retainedPostId }, observer)
    check(retained.content === retainedBody && retained.commentCount === 0 && !!await db.get('users', job.observerAccountKey), 'ERASURE_OTHER_AUTHOR_PRESERVED')
    if (!job.completed)
      await db.set('requests', jobId, { ...job, completed: true })
    return { completed: true, hasMore: false, batches, fixtureLedgerRetained: true, verifiedCollections: ['users', 'posts', 'comments', 'notifications', 'requests'], mediaAndSubscriptionsVerified: false }
  }
  const author = await enroll(actor)
  if (scenario === 'taskContacts') {
    const applicant = `${identity}_applicant`
    const outsider = `${identity}_outsider`
    await enroll(applicant)
    await enroll(outsider)
    const post = await call('createPost', { category: 'task', content: '合成校园任务验收', clientRequestId: `${identity}_task_post` })
    async function mutate(who, action, extra = {}) {
      const current = await call('getTask', { postId: post.id }, who)
      const input = { postId: post.id, action, expectedRevision: current.revision, expectedPostRevision: 0, clientRequestId: `${identity}_task_${++request}`, ...extra }
      return { input, result: await call('mutateTask', input, who) }
    }
    const applied = await mutate(applicant, 'apply', { note: '仅用于合成验收的申请说明' })
    check(applied.result.applications.length === 1, 'TASK_APPLICATION_CREATED')
    const selected = await mutate(actor, 'select', { applicationId: applied.result.applications[0].id })
    check(selected.result.status === 'confirming', 'TASK_SELECTION')
    check((await mutate(applicant, 'accept')).result.status === 'in_progress', 'TASK_CONSENT')
    const value = `qa_${digest([identity, 'contact']).slice(0, 18)}`
    const shared = await mutate(actor, 'share_contact', { kind: 'wechat', value })
    check(shared.result.contacts.length === 1 && shared.result.contacts[0].value === value, 'TASK_CONTACT_SHARED')
    const partnerView = await call('getTask', { postId: post.id }, applicant)
    check(partnerView.contacts.length === 1 && partnerView.contacts[0].value === value, 'TASK_PARTNER_READ')
    const publicView = await call('getTask', { postId: post.id }, outsider)
    check(publicView.contacts.length === 0 && publicView.applications.length === 0 && publicView.selectedApplicationId === undefined, 'TASK_OUTSIDER_REDACTED')
    check(!JSON.stringify(await call('getPost', { postId: post.id }, outsider)).includes(value), 'TASK_PUBLIC_POST_REDACTED')
    check((await mutate(actor, 'revoke_contact')).result.contacts.length === 0, 'TASK_OWNER_REVOKED')
    check((await call('getTask', { postId: post.id }, applicant)).contacts.length === 0, 'TASK_PARTNER_REVOKED')
    check((await call('mutateTask', shared.input, actor)).contacts.length === 0, 'TASK_OLD_SHARE_REAUTHORIZED')
    const contacts = await db.scan('task_contacts', { filter: { postId: post.id }, limit: 2 })
    check(contacts.length === 1 && contacts[0].revoked === true && contacts[0].value === '', 'TASK_SENSITIVE_VALUE_ERASED')
    return { participants: 2, outsiders: 1, revocationVerified: true, replayVerified: true, clipboardDeviceVerified: false }
  }
  if (scenario === 'copyRevocation') {
    const id = await seed(author, 'copy')
    const before = await call('getPost', { postId: id })
    check(before.content === '合成校园验收内容', 'READ_BEFORE_REVOKE')
    await change(id, 'trash')
    state.stage = 'read-after-trash'
    const response = await api({ action: 'getPost', input: { postId: id } }, actor)
    check(response?.ok === false && response.error?.code === 'POST_HIDDEN', 'READ_REVOKED')
    return { clipboardDeviceVerified: false, businessReauthorizationVerified: true }
  }
  if (scenario === 'feedLifecycle') {
    const moderator = await enroll(admin)
    await db.set('users', moderator._id, { ...moderator, role: 'admin' })
    const ids = []
    for (const suffix of ['a', 'b', 'c', 'd'])
      ids.push(await seed(author, suffix))
    const query = { limit: 2, mine: true }
    const first = await call('listFeedV2', query)
    time++
    await seed(author, 'new')
    const second = await call('listFeedV2', { ...query, cursor: first.cursor })
    const expected = [...ids].sort().reverse()
    check(JSON.stringify([...first.items, ...second.items].map(row => row.id)) === JSON.stringify(expected), 'KEYSET_AND_WINDOW')
    const id = ids[0]
    await change(id, 'pin', admin, { pinUntil: new Date(time + 1000).toISOString() })
    const pinned = await call('listFeedV2', { ...query, limit: 10 })
    check(pinned.pinned?.some(row => row.id === id) && !pinned.items.some(row => row.id === id), 'PIN_SEPARATE')
    time += 1000
    const expired = await call('listFeedV2', { ...query, limit: 10 })
    check(!expired.pinned?.some(row => row.id === id) && expired.items.some(row => row.id === id), 'PIN_EXPIRY')
    await change(id, 'unpin', admin)
    check(!(await call('listFeedV2', { ...query, limit: 10 })).pinned?.some(row => row.id === id), 'UNPIN')
    const original = await db.get('posts', id)
    await change(id, 'trash')
    check((await call('listMyTrashedPosts', { limit: 5 })).items.some(row => row.id === id), 'RECYCLE_LIST')
    await change(id, 'restore')
    check(Date.parse((await call('getPost', { postId: id })).createdAt) === original.createdAt, 'RESTORE_CHRONOLOGY')
    await change(id, 'trash')
    await call('deletePost', { postId: id })
    const removed = await db.get('posts', id)
    check(!removed || (removed.visibility === 'deleted' && removed.content === '' && removed.contentErased === true && !removed.contentDeletion), 'PERMANENT_ERASURE')
    return { frozenPages: 2, lifecycleActions: 6, businessClock: 'controlled-model' }
  }
  throw new Error('QA_SCENARIO_UNAVAILABLE')
}

async function cleanup(db, prefix, check) {
  let removed = 0
  let remaining = 0
  for (const table of tables) {
    let rows
    try {
      rows = await db.scan(table, { limit: 5 })
    }
    catch (error) {
      if (!optionalTables.includes(table) || !missingCollection(error))
        throw error
      continue
    }
    for (const row of rows) {
      if (table === 'requests' && row._id === controlId)
        continue
      check(row._qaRun === prefix, 'CLEANUP_OWNERSHIP')
      await db.remove(table, row._id)
      removed++
    }
    remaining += await db.count(table, {}) - (table === 'requests' ? 1 : 0)
  }
  check(remaining >= 0, 'CLEANUP_ACCOUNTING')
  return { removed, remaining, controlRowRetained: true }
}

module.exports = { cleanup, controlId, missingCollection, runScenario }
