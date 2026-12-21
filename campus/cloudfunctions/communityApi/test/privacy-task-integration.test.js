const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { userKey } = require('../lib/auth')
const { memoryDb } = require('../test-support/memory-db')

async function fixture() {
  const db = memoryDb()
  let now = 1_800_000_000_000
  let request = 0
  const options = { now: () => ++now, moderation: { check: async () => 'pass' } }
  const api = createApi(db, options)
  const raw = (who, action, input = {}) => api({ action, input }, who)
  async function call(who, action, input = {}) {
    const result = await raw(who, action, input)
    assert.equal(result.ok, true, JSON.stringify(result))
    return result.data
  }
  const users = {}
  for (const who of ['owner', 'applicant', 'stranger'])
    users[who] = await call(who, 'activateMyCommunityAccount', { confirm: true })
  const post = await call('owner', 'createPost', { category: 'task', content: '合成互助任务', clientRequestId: 'task-post' })
  async function mutate(who, action, extra = {}) {
    const state = await call(who, 'getTask', { postId: post.id })
    return call(who, 'mutateTask', { postId: post.id, action, expectedRevision: state.revision, expectedPostRevision: 0, clientRequestId: `operation-${++request}`, ...extra })
  }
  async function start() {
    const applied = await mutate('applicant', 'apply', { note: '仅发布者可见的合成申请说明' })
    await mutate('owner', 'select', { applicationId: applied.applications[0].id })
    await mutate('applicant', 'accept')
    await mutate('owner', 'share_contact', { kind: 'wechat', value: 'private_owner_contact' })
    await mutate('applicant', 'share_contact', { kind: 'phone', value: '13800000000' })
  }
  async function finish(who) {
    let state = await call(who, 'startOwnDataDeletion', { confirm: true })
    for (let count = 0; state.hasMore && count < 200; count++)
      state = await call(who, 'processOwnDataDeletion')
    assert.equal(state.status, 'absent')
  }
  const snapshot = () => JSON.stringify([...db.collections].map(([name, rows]) => [name, [...rows.values()]]))
  return { db, api, options, call, raw, users, post, mutate, start, finish, snapshot }
}

test('deleting a private sender or recipient preserves private tombstone permissions and public counts', async () => {
  for (const deleted of ['owner', 'applicant']) {
    const f = await fixture()
    const publicPost = await f.call('stranger', 'createPost', { category: 'dynamic', content: '独立的公开讨论', clientRequestId: 'public' })
    const comment = await f.call('owner', 'createComment', { postId: publicPost.id, content: '公开问题', clientRequestId: 'public-root' })
    await f.call('stranger', 'createComment', { postId: publicPost.id, content: '保留的公开评论', clientRequestId: 'retained-public' })
    const privateReply = await f.call('applicant', 'createPrivateComment', { postId: publicPost.id, replyToCommentId: comment.id, audience: 'private', content: 'private_reply_contact', clientRequestId: 'private-contact' })
    await f.finish(deleted)
    const erased = await f.db.get('private_comments', privateReply.id)
    assert.equal(erased.audience, 'private')
    assert.equal(erased.content, '')
    assert.equal((await f.raw('stranger', 'getComment', { includePrivate: true, commentId: privateReply.id })).error.code, 'NOT_FOUND')
    const visible = await f.call('stranger', 'listComments', { includePrivate: true, postId: publicPost.id })
    assert.equal(visible.items.some(row => row.id === privateReply.id), false)
    const post = await f.call('stranger', 'getPost', { postId: publicPost.id })
    assert.equal(post.commentCount, deleted === 'owner' ? 1 : 2)
    assert.equal(f.snapshot().includes('private_reply_contact'), false)
    assert.equal(f.snapshot().includes(f.users[deleted].publicUserId), false)
  }
})

test('account deletion erases both relation contacts and applicant snapshots, then reopens the remaining publisher task', async () => {
  const f = await fixture()
  await f.start()
  const before = await f.call('owner', 'getTask', { postId: f.post.id })
  assert.equal(before.contacts.length, 2)
  await f.call('applicant', 'startOwnDataDeletion', { confirm: true })
  const after = await f.call('owner', 'getTask', { postId: f.post.id })
  assert.deepEqual(after.contacts, [])
  assert.deepEqual(after.applications, [])
  const denied = await f.raw('owner', 'mutateTask', { postId: f.post.id, action: 'share_contact', expectedRevision: before.revision, clientRequestId: 'blocked-new-contact', kind: 'wechat', value: 'must_never_reappear' })
  assert.equal(denied.error.code, 'NOT_FOUND')
  const revoke = await f.raw('owner', 'mutateTask', { postId: f.post.id, action: 'revoke_contact', expectedRevision: before.revision, clientRequestId: 'blocked-contact-tombstone' })
  assert.equal(revoke.error.code, 'NOT_FOUND')
  await f.finish('applicant')
  const state = await f.call('owner', 'getTask', { postId: f.post.id })
  assert.equal(state.status, 'open')
  assert.deepEqual(state.applications, [])
  assert.deepEqual(state.contacts, [])
  for (const value of ['private_owner_contact', '13800000000', 'must_never_reappear', '仅发布者可见的合成申请说明', f.users.applicant.publicUserId])
    assert.equal(f.snapshot().includes(value), false, value)
})

test('pending erasure revokes comment, private reply, task and notification reads before sweeping', async () => {
  const f = await fixture()
  await f.start()
  const root = await f.call('applicant', 'createComment', { postId: f.post.id, content: '保留的合成讨论', clientRequestId: 'notice-root' })
  const reply = await f.call('stranger', 'createComment', { postId: f.post.id, replyToCommentId: root.id, content: '将撤回的公开回复', clientRequestId: 'notice-reply' })
  const privateReply = await f.call('applicant', 'createPrivateComment', { postId: f.post.id, replyToCommentId: reply.id, audience: 'private', content: '将撤回的私密回复', clientRequestId: 'erasure-private' })
  await f.call('stranger', 'startOwnDataDeletion', { confirm: true })
  for (const commentId of [reply.id, privateReply.id])
    assert.equal((await f.raw('applicant', 'getComment', { commentId, includePrivate: true })).error.code, 'NOT_FOUND')
  const comments = await f.call('applicant', 'listComments', { postId: f.post.id, includePrivate: true })
  assert.deepEqual(comments.items.map(row => row.id), [root.id])
  const notices = await f.call('applicant', 'listNotifications')
  const notice = notices.items.find(row => row.commentId === reply.id)
  assert.equal(notice.preview, '原评论已不可见')
  assert.equal(notice.actor.publicUserId, 'user_deleted')
  await f.call('owner', 'startOwnDataDeletion', { confirm: true })
  assert.equal((await f.raw('applicant', 'getTask', { postId: f.post.id })).error.code, 'NOT_FOUND')
  for (const role of ['applied', 'accepted'])
    assert.deepEqual((await f.call('applicant', 'listMyTasks', { role })).items, [])
  const updated = await f.call('applicant', 'listNotifications')
  const revoked = updated.items.find(row => row.id === notice.id)
  assert.equal(revoked.postPreview, '原内容已不可见')
  assert.equal(revoked.targetUnavailable, true)
})

test('full tasks can read all 50 applicants and omit a withdrawn account before sweeping', async () => {
  const f = await fixture()
  for (let index = 0; index < 50; index++) {
    const applicant = `applicant-${index}`
    await f.call(applicant, 'activateMyCommunityAccount', { confirm: true })
    await f.call(applicant, 'mutateTask', { postId: f.post.id, action: 'apply', expectedRevision: index, clientRequestId: `apply-${index}`, note: `合成申请 ${index}` })
  }
  assert.equal((await f.call('owner', 'getTask', { postId: f.post.id })).applications.length, 50)
  await f.call('applicant-0', 'startOwnDataDeletion', { confirm: true })
  const after = await f.call('owner', 'getTask', { postId: f.post.id })
  assert.equal(after.applications.length, 49)
  assert.ok(!after.applications.some(application => application.note === '合成申请 0'))
})

test('a contact awaiting moderation cannot recreate either participant data after deletion starts', async () => {
  const f = await fixture()
  await f.start()
  const state = await f.call('owner', 'getTask', { postId: f.post.id })
  let begin
  let resume
  const entered = new Promise((resolve) => {
    begin = resolve
  })
  const gate = new Promise((resolve) => {
    resume = resolve
  })
  const api = createApi(f.db, { ...f.options, moderation: { check: async () => {
    begin()
    await gate
    return 'pass'
  } } })
  const pending = api({ action: 'mutateTask', input: { postId: f.post.id, action: 'share_contact', kind: 'wechat', value: 'late_private_contact', expectedRevision: state.revision, clientRequestId: 'pending-contact' } }, 'owner')
  await entered
  await f.call('applicant', 'startOwnDataDeletion', { confirm: true })
  resume()
  const result = await pending
  assert.equal(result.error.code, 'NOT_FOUND')
  await f.finish('applicant')
  assert.equal(f.snapshot().includes('late_private_contact'), false)
})

test('publisher account deletion removes the entire task relation including the other participant contact', async () => {
  const f = await fixture()
  await f.start()
  await f.finish('owner')
  for (const collection of ['task_contacts', 'task_applications', 'task_states'])
    assert.equal((await f.db.scan(collection)).length, 0)
  for (const value of ['private_owner_contact', '13800000000', f.users.owner.publicUserId])
    assert.equal(f.snapshot().includes(value), false, value)
  assert.equal((await f.raw('applicant', 'getTask', { postId: f.post.id })).error.code, 'NOT_FOUND')
})

test('deleting a task post removes private replies, reports previews and all task records while preserving public foreign content', async () => {
  const f = await fixture()
  await f.start()
  const publicComment = await f.call('stranger', 'createComment', { postId: f.post.id, content: '独立的公开评论保留', clientRequestId: 'foreign-public' })
  const privateReply = await f.call('applicant', 'createPrivateComment', { postId: f.post.id, content: 'private_under_task', audience: 'private', clientRequestId: 'private-under-task' })
  await f.call('owner', 'reportContent', { targetType: 'comment', targetId: privateReply.id, reason: 'privacy' })
  await f.mutate('owner', 'cancel')
  await f.call('owner', 'deletePost', { postId: f.post.id })
  for (const collection of ['task_contacts', 'task_applications', 'task_states'])
    assert.equal((await f.db.scan(collection)).length, 0)
  assert.equal((await f.db.get('private_comments', privateReply.id)).audience, 'private')
  assert.equal((await f.db.get('private_comments', privateReply.id)).content, '')
  assert.equal((await f.db.get('comments', publicComment.id)).content, '独立的公开评论保留')
  for (const value of ['private_owner_contact', '13800000000', 'private_under_task', '仅发布者可见的合成申请说明'])
    assert.equal(f.snapshot().includes(value), false, value)
})

test('receiver account fencing rejects private replies behind a deletion scan cursor', async () => {
  const f = await fixture()
  const publicPost = await f.call('owner', 'createPost', { category: 'dynamic', content: '其他人的公开帖子', clientRequestId: 'cursor-post' })
  const source = { _id: 'z_target', postId: publicPost.id, authorUserId: f.users.applicant.publicUserId, author: f.users.applicant, content: '待删除的来源', visibility: 'active', createdAt: 1, updatedAt: 1 }
  await f.db.set('comments', source._id, source)
  for (let index = 0; index < 12; index++)
    await f.db.set('comments', `x_filler_${index}`, { ...source, _id: `x_filler_${index}`, authorUserId: f.users.owner.publicUserId, author: f.users.owner, content: '其他公开内容' })
  await f.db.set('posts', publicPost.id, { ...await f.db.get('posts', publicPost.id), commentCount: 13 })
  await f.call('applicant', 'startOwnDataDeletion', { confirm: true })
  await f.call('applicant', 'processOwnDataDeletion')
  const scanning = await f.call('applicant', 'processOwnDataDeletion')
  assert.equal(scanning.stage, 'comments')
  const late = await f.raw('owner', 'createPrivateComment', { postId: publicPost.id, replyToCommentId: source._id, audience: 'private', content: 'private_behind_cursor', clientRequestId: 'behind-cursor' })
  assert.equal(late.error.code, 'NOT_FOUND')
  await f.finish('applicant')
  assert.equal(f.snapshot().includes('private_behind_cursor'), false)
  assert.equal(await f.db.get('users', userKey('applicant')), undefined)
})

test('single-task cleanup resumes after a failed contact removal without claiming partial success', async () => {
  const f = await fixture()
  await f.start()
  await f.mutate('owner', 'cancel')
  const remove = f.db.remove
  let shouldFail = true
  f.db.remove = async (...args) => {
    if (args[0] === 'task_contacts' && shouldFail) {
      shouldFail = false
      throw new Error('synthetic contact cleanup failure')
    }
    return remove(...args)
  }
  const failed = await f.raw('owner', 'deletePost', { postId: f.post.id })
  assert.equal(failed.error.code, 'INTERNAL_ERROR')
  assert.ok((await f.db.get('posts', f.post.id)).contentDeletion)
  assert.equal((await f.db.scan('task_contacts')).length, 2)
  await f.call('owner', 'deletePost', { postId: f.post.id })
  assert.equal((await f.db.scan('task_contacts')).length, 0)
  assert.equal((await f.db.get('posts', f.post.id)).contentDeletion, undefined)
})
