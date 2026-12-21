const { Buffer } = require('node:buffer')
const { accountVisibility, findUserAccount, freshUser, writeRecipientAccount, writeUser } = require('./auth')
const { postDto, publicUser } = require('./dto')
const { assertPublishable } = require('./moderation')
const { clean, fail, hash, id, oneOf, page, pageInput, record, requestId, revision, text } = require('./validation')

const TASK_STATUSES = ['open', 'confirming', 'in_progress', 'awaiting_completion', 'completed', 'cancelled']
const ACTIVE_STATUSES = ['confirming', 'in_progress', 'awaiting_completion']
const CONTACT_STATUSES = ['in_progress', 'awaiting_completion', 'completed']
const ACTIONS = ['apply', 'withdraw', 'select', 'accept', 'decline', 'release', 'cancel', 'reopen', 'request_completion', 'complete', 'share_contact', 'revoke_contact']
const applicationId = (postId, userId) => `application_${hash(postId, userId).slice(0, 40)}`
const contactId = (postId, round, userId) => `contact_${hash(postId, round, userId).slice(0, 40)}`
const iso = value => new Date(value).toISOString()

async function taskAccount(reader, key, userId, lock = false) {
  const account = key ? await reader.get('users', key) : undefined
  if (!account || account.deletion || account.publicUserId !== userId)
    return false
  if (lock)
    await reader.set('users', key, account)
  return true
}
async function requireTaskAccounts(tx, state, post, selected) {
  if (!selected || !await taskAccount(tx, state.ownerAccountKey, post.authorUserId, true)
    || !await taskAccount(tx, state.applicantAccountKey, selected.applicantUserId, true)) {
    fail('NOT_FOUND', '合作对象的校园账号已停用，请刷新任务状态。')
  }
}

function initialState(post) {
  return { _id: post._id, postId: post._id, status: TASK_STATUSES.includes(post.progressStatus) ? post.progressStatus : 'open', revision: 0, round: 0, generation: 0, applicationIds: [] }
}
async function taskPost(reader, postId) {
  const post = await reader.get('posts', postId)
  if (!post || post.visibility !== 'active' || post.trash || post.category !== 'task')
    fail('NOT_FOUND', '任务不存在或不可见。')
  return post
}
async function assertTaskPostMutable(reader, post, operation = 'edit') {
  if (post.category !== 'task')
    return
  const state = await reader.get('task_states', post._id) || initialState(post)
  if (operation === 'edit' && state.status !== 'open')
    fail('CONFLICT', '只有等待同学接下的任务可以编辑，请先重新开放。')
  if (ACTIVE_STATUSES.includes(state.status))
    fail('CONFLICT', '任务已有同学确认或正在协助，请先结束本次协助再修改或删除。')
}
function requireOwner(post, user) {
  if (post.authorUserId !== user.publicUserId)
    fail('FORBIDDEN', '只有任务发布者可以操作。')
}
function requireStatus(state, statuses) {
  if (!statuses.includes(state.status))
    fail('CONFLICT', '任务状态已变化，请刷新后重试。')
}
function applicantDto(application, state) {
  const expired = application.generation !== state.generation && ['pending', 'selected', 'accepted'].includes(application.status)
  return clean({ id: application._id, postId: application.postId, applicant: application.applicant, note: application.note, status: expired ? 'declined' : application.status, createdAt: iso(application.createdAt), updatedAt: iso(application.updatedAt) })
}
async function taskDetail(reader, post, state, user) {
  const mine = applicationId(post._id, user.publicUserId)
  const ids = post.authorUserId === user.publicUserId ? state.applicationIds : [mine]
  const applications = []
  for (const key of ids) {
    const application = await reader.get('task_applications', key)
    if (application && application.postId === post._id)
      applications.push(application)
  }
  const selected = state.selectedApplicationId ? await reader.get('task_applications', state.selectedApplicationId) : undefined
  const participant = selected && (user.publicUserId === post.authorUserId || user.publicUserId === selected.applicantUserId)
  const contacts = []
  if (participant && CONTACT_STATUSES.includes(state.status)
    && await taskAccount(reader, state.ownerAccountKey, post.authorUserId)
    && await taskAccount(reader, state.applicantAccountKey, selected.applicantUserId)) {
    for (const ownerUserId of [post.authorUserId, selected.applicantUserId]) {
      const contact = await reader.get('task_contacts', contactId(post._id, state.round, ownerUserId))
      if (contact && !contact.revoked && contact.round === state.round && contact.selectedApplicationId === state.selectedApplicationId)
        contacts.push({ id: contact._id, ownerUserId, kind: contact.kind, value: contact.value, createdAt: iso(contact.createdAt) })
    }
  }
  return { post, state, applications, selectedApplicationId: participant ? state.selectedApplicationId : undefined, contacts }
}
async function taskLimit(tx, user, kind, now, maximum = 40) {
  const current = await freshUser(tx, user)
  const window = Math.floor(now / 60000)
  const previous = current.limits?.[kind]
  const count = previous?.window === window ? previous.count + 1 : 1
  if (count > maximum)
    fail('RATE_LIMITED', '任务操作较频繁，请稍后重试。')
  await tx.set('users', current._id, { ...current, limits: { ...current.limits, [kind]: { window, count } } })
}
function mutationInput(input) {
  const raw = record(input)
  const action = oneOf(raw.action, ACTIONS)
  const result = { postId: id(raw.postId), action, expectedRevision: revision(raw.expectedRevision), clientRequestId: requestId(raw.clientRequestId) }
  if (action === 'select' || action === 'accept')
    result.expectedPostRevision = revision(raw.expectedPostRevision)
  if (action === 'select')
    result.applicationId = id(raw.applicationId)
  if (action === 'apply')
    result.note = text(raw.note, 200, true)
  if (action === 'share_contact') {
    result.kind = oneOf(raw.kind, ['wechat', 'phone'])
    result.value = text(raw.value, 40)
    if (/\s/.test(result.value))
      fail('INVALID_INPUT', '联系方式请填写连续的微信号或手机号，不要包含空格或换行。')
    if (result.kind === 'phone' && !/^\+?\d{6,20}$/.test(result.value))
      fail('INVALID_INPUT', '请填写有效的手机号。')
  }
  return result
}

function createTaskActions(db, options = {}) {
  const clock = options.now || Date.now
  async function getTask(input, user) {
    const postId = id(record(input).postId)
    const snapshot = await db.transaction(async (tx) => {
      const current = await freshUser(tx, user)
      const post = await taskPost(tx, postId)
      return taskDetail(tx, post, await tx.get('task_states', postId) || initialState(post), current)
    })
    const ownerKey = snapshot.post.authorAccountKey || (await findUserAccount(db, snapshot.post.authorUserId))._id
    // At most 50 applications. Batch account reads outside the transaction
    // instead of performing a second document read per applicant.
    const keys = [...new Set([user._id, ownerKey, ...snapshot.applications.map(application => application.applicantAccountKey).filter(Boolean)])]
    const accounts = new Map((await db.getMany('users', keys)).map(account => [account._id, account]))
    function available(key, publicUserId) {
      const account = accounts.get(key)
      return !!account && account.publicUserId === publicUserId && !account.deletion
    }
    if (!available(user._id, user.publicUserId) || !available(ownerKey, snapshot.post.authorUserId))
      fail('NOT_FOUND', '任务不存在或不可见。')
    const applications = snapshot.applications.filter(application => available(application.applicantAccountKey, application.applicantUserId))
    const selected = applications.find(application => application._id === snapshot.selectedApplicationId)
    return clean({ postId, status: snapshot.state.status, revision: snapshot.state.revision, applications: applications.map(application => applicantDto(application, snapshot.state)), selectedApplicationId: selected?._id, contacts: selected ? snapshot.contacts : [] })
  }
  return {
    getTask,
    async mutateTask(input, user) {
      const intent = mutationInput(input)
      const { postId, action, clientRequestId } = intent
      const requestKey = `task_request_${hash(user.publicUserId, clientRequestId)}`
      const digest = hash(clean(intent))
      const previous = await db.get('requests', requestKey)
      if (previous) {
        if (previous.digest !== digest)
          fail('CONFLICT', '请求标识已用于不同内容。')
        return getTask({ postId }, user)
      }
      const initialPost = await taskPost(db, postId)
      const ownerAccount = await findUserAccount(db, initialPost.authorUserId)
      const moderationText = action === 'apply' ? intent.note : action === 'share_contact' ? intent.value : ''
      if (moderationText) {
        await taskPost(db, postId)
        await db.transaction(tx => taskLimit(tx, user, 'moderation-task', clock()))
        await assertPublishable(options.moderation, { kind: 'comment', content: moderationText, openid: user.openid })
      }
      await db.transaction(async (tx) => {
        const current = await writeUser(tx, user)
        const post = await taskPost(tx, postId)
        await writeRecipientAccount(tx, ownerAccount)
        const prior = await tx.get('requests', requestKey)
        if (prior) {
          if (prior.digest !== digest)
            fail('CONFLICT', '请求标识已用于不同内容。')
          return
        }
        const state = await tx.get('task_states', postId) || initialState(post)
        state.ownerAccountKey = ownerAccount._id
        if (state.revision !== intent.expectedRevision)
          fail('CONFLICT', '任务已被更新，请刷新后重试。')
        if ((action === 'select' || action === 'accept') && (post.editRevision || 0) !== intent.expectedPostRevision)
          fail('CONFLICT', '任务条款已更新，请刷新原帖并核对后再确认。')
        revision(state.revision + 1)
        const now = clock()
        await taskLimit(tx, current, 'task', now)
        const mineId = applicationId(postId, current.publicUserId)
        const mine = await tx.get('task_applications', mineId)
        const selected = state.selectedApplicationId ? await tx.get('task_applications', state.selectedApplicationId) : undefined
        const owner = post.authorUserId === current.publicUserId
        const assignee = selected?.applicantUserId === current.publicUserId
        let recipient
        let recipientAccountKey
        const removeApplication = (key) => {
          state.applicationIds = state.applicationIds.filter(value => value !== key)
        }
        const clearSelection = () => {
          state.selectedApplicationId = undefined
          delete state.applicantAccountKey
          state.round++
        }
        const setApplication = async (application, status) => tx.set('task_applications', application._id, { ...application, status, updatedAt: now })
        if (action === 'apply') {
          requireStatus(state, ['open'])
          if (owner)
            fail('FORBIDDEN', '不能申请自己发布的任务。')
          if (mine && mine.generation === state.generation && ['pending', 'selected', 'accepted'].includes(mine.status))
            fail('CONFLICT', '你已经申请过这项任务。')
          if (state.applicationIds.length >= 50)
            fail('CONFLICT', '当前申请人数已满，请稍后再试。')
          await tx.set('task_applications', mineId, { _id: mineId, postId, applicantUserId: current.publicUserId, applicantAccountKey: current._id, applicant: publicUser(current), note: intent.note, status: 'pending', generation: state.generation, createdAt: mine?.createdAt || now, updatedAt: now })
          state.applicationIds.push(mineId)
          recipient = post.authorUserId
        }
        else if (action === 'withdraw') {
          if (!mine || mine.status !== 'pending' || mine.generation !== state.generation || !state.applicationIds.includes(mineId))
            fail('CONFLICT', '当前没有可撤回的申请。')
          await setApplication(mine, 'withdrawn')
          removeApplication(mineId)
          recipient = post.authorUserId
        }
        else if (action === 'select') {
          requireOwner(post, current)
          requireStatus(state, ['open'])
          const application = await tx.get('task_applications', intent.applicationId)
          if (!application || application.postId !== postId || application.status !== 'pending' || application.generation !== state.generation || !state.applicationIds.includes(application._id))
            fail('CONFLICT', '这项申请已不可选，请刷新。')
          if (!await taskAccount(tx, application.applicantAccountKey, application.applicantUserId, true))
            fail('NOT_FOUND', '申请者的校园账号已停用，请选择其他同学。')
          await setApplication(application, 'selected')
          state.selectedApplicationId = application._id
          state.ownerAccountKey = current._id
          state.applicantAccountKey = application.applicantAccountKey
          state.round++
          state.status = 'confirming'
          recipient = application.applicantUserId
          recipientAccountKey = application.applicantAccountKey
        }
        else if (action === 'accept' || action === 'decline') {
          if (!assignee)
            fail('FORBIDDEN', '只有被选中的同学可以确认。')
          requireStatus(state, ['confirming'])
          if (action === 'accept')
            await requireTaskAccounts(tx, state, post, selected)
          await setApplication(selected, action === 'accept' ? 'accepted' : 'declined')
          state.status = action === 'accept' ? 'in_progress' : 'open'
          if (action === 'decline') {
            removeApplication(selected._id)
            clearSelection()
          }
          recipient = post.authorUserId
        }
        else if (action === 'release') {
          if (!owner && !assignee)
            fail('FORBIDDEN', '只有本次协助双方可以结束协助。')
          requireStatus(state, ACTIVE_STATUSES)
          await setApplication(selected, owner ? 'declined' : 'withdrawn')
          removeApplication(selected._id)
          state.status = 'open'
          recipient = owner ? selected.applicantUserId : post.authorUserId
          clearSelection()
        }
        else if (action === 'cancel') {
          requireOwner(post, current)
          requireStatus(state, ['open', ...ACTIVE_STATUSES])
          state.status = 'cancelled'
          recipient = selected?.applicantUserId
          state.generation++
          state.applicationIds = []
          clearSelection()
        }
        else if (action === 'reopen') {
          requireOwner(post, current)
          requireStatus(state, ['completed', 'cancelled'])
          state.status = 'open'
          state.generation++
          state.applicationIds = []
          clearSelection()
        }
        else if (action === 'request_completion') {
          if (!assignee)
            fail('FORBIDDEN', '只有接下任务的同学可以申请完成。')
          requireStatus(state, ['in_progress'])
          await requireTaskAccounts(tx, state, post, selected)
          state.status = 'awaiting_completion'
          recipient = post.authorUserId
        }
        else if (action === 'complete') {
          requireOwner(post, current)
          requireStatus(state, ['awaiting_completion'])
          await requireTaskAccounts(tx, state, post, selected)
          state.status = 'completed'
          recipient = selected?.applicantUserId
        }
        else if (action === 'share_contact' || action === 'revoke_contact') {
          if (!owner && !assignee)
            fail('FORBIDDEN', '只有本次协助双方可以分享自己的联系方式。')
          requireStatus(state, action === 'share_contact' ? ['in_progress', 'awaiting_completion'] : CONTACT_STATUSES)
          if (!selected)
            fail('CONFLICT', '当前没有已确认的协助对象。')
          await requireTaskAccounts(tx, state, post, selected)
          const cid = contactId(postId, state.round, current.publicUserId)
          await tx.set('task_contacts', cid, clean({ _id: cid, postId, round: state.round, selectedApplicationId: selected._id, ownerUserId: current.publicUserId, kind: intent.kind, value: action === 'share_contact' ? intent.value : '', revoked: action === 'revoke_contact', createdAt: now, updatedAt: now }))
          recipient = owner ? selected.applicantUserId : post.authorUserId
        }
        state.revision++
        state.updatedAt = now
        await tx.set('task_states', postId, clean(state))
        await tx.set('posts', postId, { ...post, progressStatus: state.status, updatedAt: now })
        await tx.set('requests', requestKey, { _id: requestKey, ownerUserId: current.publicUserId, kind: 'task', digest, postId, createdAt: now })
        recipientAccountKey ||= recipient === post.authorUserId ? state.ownerAccountKey : selected?.applicantAccountKey
        const recipientAvailable = !recipientAccountKey || await taskAccount(tx, recipientAccountKey, recipient, true)
        if (recipient && recipient !== current.publicUserId && recipientAvailable) {
          const nid = `task_notice_${hash(requestKey, recipient).slice(0, 40)}`
          const notice = { _id: nid, recipientUserId: recipient, actor: publicUser(current), type: 'task_update', postId, preview: '任务有新进展，请进入查看。', postPreview: post.content.slice(0, 80), targetUnavailable: false, readAt: null, deleted: false, createdAt: now }
          await tx.set('notifications', nid, notice)
          await options.subscriptions?.enqueueNotification(tx, notice, {
            recipientAccountKey,
            actorAccountKey: current._id,
            postAuthorAccountKey: ownerAccount._id,
            taskAction: action,
            taskStatus: state.status,
            taskRevision: state.revision,
            taskRound: state.round,
            taskGeneration: state.generation,
          })
        }
      })
      // Retries return current permissions and never restore an old contact payload.
      return getTask({ postId }, user)
    },
    async listMyTasks(input, user) {
      const raw = record(input)
      const role = oneOf(raw.role, ['published', 'applied', 'accepted'])
      const paging = pageInput(raw)
      const current = await freshUser(db, user)
      if (role === 'published') {
        const rows = await db.list('posts', { visibility: 'active', category: 'task', authorUserId: current.publicUserId }, { ...paging, limit: paging.limit + 1 })
        return page(rows, paging.limit, postDto)
      }
      const filter = { applicantUserId: current.publicUserId }
      if (role === 'accepted')
        filter.status = 'accepted'
      const rows = await db.list('task_applications', filter, { ...paging, limit: paging.limit + 1 })
      const consumed = rows.slice(0, paging.limit)
      const items = []
      const readable = accountVisibility(db)
      for (const application of consumed) {
        const post = await db.get('posts', application.postId)
        if (post?.visibility !== 'active' || post.trash || post.category !== 'task' || !await readable(post.authorUserId))
          continue
        if (role === 'accepted') {
          const state = await db.get('task_states', post._id) || initialState(post)
          if (state.selectedApplicationId !== application._id || !CONTACT_STATUSES.includes(state.status))
            continue
        }
        items.push(postDto(post))
      }
      const last = consumed.at(-1)
      return clean({ items, hasMore: rows.length > paging.limit, cursor: rows.length > paging.limit && last ? Buffer.from(JSON.stringify({ time: last.createdAt, id: last._id })).toString('base64url') : undefined })
    },
  }
}

module.exports = { createTaskActions, assertTaskPostMutable, TASK_STATUSES }
