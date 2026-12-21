const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { postDto } = require('../lib/dto')
const { createTaskActions, assertTaskPostMutable } = require('../lib/tasks')
const { memoryDb } = require('../test-support/memory-db')

async function fixture() {
  const db = memoryDb()
  let now = 1_800_000_000_000
  let request = 0
  const options = { now: () => ++now, moderation: { check: async () => 'pass' } }
  const actions = createTaskActions(db, options)
  const users = {}
  for (const name of ['owner', 'applicant', 'other', 'stranger', 'admin']) {
    users[name] = await activateUser(db, `synthetic-${name}`, ++now)
    if (name === 'admin') {
      users[name].role = 'admin'
      await db.set('users', users[name]._id, users[name])
    }
  }
  const post = { _id: 'task-main', category: 'task', content: '合成校园互助任务', authorUserId: users.owner.publicUserId, author: users.owner, visibility: 'active', progressStatus: 'open', commentCount: 0, reward: '合成酬谢', createdAt: ++now, updatedAt: now }
  await db.set('posts', post._id, post)
  const get = (name = 'owner', postId = post._id) => actions.getTask({ postId }, users[name])
  async function mutate(name, action, extra = {}) {
    const postId = extra.postId || post._id
    const state = await get(name, postId)
    const terms = action === 'select' || action === 'accept' ? { expectedPostRevision: (await db.get('posts', postId)).editRevision || 0 } : {}
    return actions.mutateTask({ postId, action, expectedRevision: state.revision, clientRequestId: `task-${++request}`, ...terms, ...extra }, users[name])
  }
  async function start(name = 'applicant') {
    const applied = await mutate(name, 'apply', { note: `合成申请-${name}` })
    await mutate('owner', 'select', { applicationId: applied.applications[0].id })
    await mutate(name, 'accept')
  }
  return { db, users, post, actions, options, get, mutate, start }
}
const code = expected => error => error?.code === expected

test('single-assignee task lifecycle requires selection, assignee consent and publisher completion', async () => {
  const f = await fixture()
  assert.equal((await f.get()).revision, 0)
  await assert.rejects(f.mutate('owner', 'apply'), code('FORBIDDEN'))
  const applied = await f.mutate('applicant', 'apply', { note: '六点顺路' })
  assert.equal(applied.status, 'open')
  assert.equal(applied.applications[0].status, 'pending')
  assert.equal((await f.get()).applications[0].note, '六点顺路')
  const selected = await f.mutate('owner', 'select', { applicationId: applied.applications[0].id })
  assert.equal(selected.status, 'confirming')
  await assert.rejects(f.mutate('other', 'accept'), code('FORBIDDEN'))
  await assert.rejects(f.mutate('owner', 'complete'), code('CONFLICT'))
  await assert.rejects(f.mutate('owner', 'share_contact', { kind: 'wechat', value: 'synthetic-owner' }), code('CONFLICT'))
  const accepted = await f.mutate('applicant', 'accept')
  assert.equal(accepted.status, 'in_progress')
  assert.equal(accepted.applications[0].status, 'accepted')
  await assert.rejects(f.mutate('other', 'apply'), code('CONFLICT'))
  await assert.rejects(f.mutate('owner', 'request_completion'), code('FORBIDDEN'))
  assert.equal((await f.mutate('applicant', 'request_completion')).status, 'awaiting_completion')
  assert.equal((await f.mutate('owner', 'complete')).status, 'completed')
  assert.equal((await f.db.get('posts', f.post._id)).progressStatus, 'completed')
})

test('applications and contacts are visible only to their authorized participants including against admins', async () => {
  const f = await fixture()
  await f.start()
  await f.mutate('owner', 'share_contact', { kind: 'wechat', value: 'synthetic-owner' })
  await f.mutate('applicant', 'share_contact', { kind: 'phone', value: '13800000000' })
  const owner = await f.get()
  const applicant = await f.get('applicant')
  assert.equal(owner.contacts.length, 2)
  assert.deepEqual(owner.contacts, applicant.contacts)
  for (const name of ['other', 'stranger', 'admin']) {
    const view = await f.get(name)
    assert.deepEqual(view.applications, [])
    assert.deepEqual(view.contacts, [])
    assert.equal(view.selectedApplicationId, undefined)
    await assert.rejects(f.mutate(name, 'share_contact', { kind: 'wechat', value: 'forged-contact' }), code('FORBIDDEN'))
    await assert.rejects(f.mutate(name, 'revoke_contact'), code('FORBIDDEN'))
  }
  const publicPost = postDto(await f.db.get('posts', f.post._id))
  const notices = await f.db.list('notifications', {}, { limit: 100 })
  const publicJson = JSON.stringify({ publicPost, notices })
  assert.equal(publicJson.includes('13800000000'), false)
  assert.equal(publicJson.includes('synthetic-owner'), false)
  assert.equal(publicJson.includes('合成申请'), false)
  assert.equal(publicJson.includes('openid'), false)
  await f.mutate('owner', 'revoke_contact')
  assert.equal((await f.get('applicant')).contacts.length, 1)
  assert.equal((await f.get('applicant')).contacts[0].ownerUserId, f.users.applicant.publicUserId)
})

test('withdraw, decline and release reopen capacity without exposing old relation contacts to a replacement', async () => {
  const f = await fixture()
  await f.mutate('other', 'apply')
  await f.mutate('other', 'withdraw')
  assert.equal((await f.get('other')).applications[0].status, 'withdrawn')
  await f.start()
  await f.mutate('owner', 'share_contact', { kind: 'wechat', value: 'old-relation-contact' })
  await f.mutate('applicant', 'release')
  assert.deepEqual((await f.get('applicant')).contacts, [])
  const other = await f.mutate('other', 'apply')
  await f.mutate('owner', 'select', { applicationId: other.applications[0].id })
  assert.equal((await f.mutate('other', 'decline')).status, 'open')
  await f.start('other')
  assert.deepEqual((await f.get('other')).contacts, [])
  assert.deepEqual((await f.get('applicant')).contacts, [])
  await f.mutate('owner', 'share_contact', { kind: 'wechat', value: 'new-relation-contact' })
  assert.equal((await f.get('other')).contacts[0].value, 'new-relation-contact')
  assert.deepEqual((await f.get('applicant')).contacts, [])
})

test('revision conflicts and duplicate retries cannot select two assignees or replay revoked contact payloads', async () => {
  const f = await fixture()
  const a = await f.mutate('applicant', 'apply')
  const b = await f.mutate('other', 'apply')
  const revision = (await f.get()).revision
  const results = await Promise.allSettled([
    f.actions.mutateTask({ postId: f.post._id, action: 'select', applicationId: a.applications[0].id, expectedRevision: revision, expectedPostRevision: 0, clientRequestId: 'race-a' }, f.users.owner),
    f.actions.mutateTask({ postId: f.post._id, action: 'select', applicationId: b.applications[0].id, expectedRevision: revision, expectedPostRevision: 0, clientRequestId: 'race-b' }, f.users.owner),
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'CONFLICT')
  const selected = await f.get()
  const name = selected.selectedApplicationId === a.applications[0].id ? 'applicant' : 'other'
  await f.mutate(name, 'accept')
  const input = { postId: f.post._id, action: 'share_contact', expectedRevision: (await f.get()).revision, clientRequestId: 'repeat-contact', kind: 'wechat', value: 'only-current-view' }
  const shared = await f.actions.mutateTask(input, f.users.owner)
  assert.equal(shared.contacts.length, 1)
  const duplicate = await f.actions.mutateTask(input, f.users.owner)
  assert.equal(duplicate.revision, shared.revision)
  await assert.rejects(f.actions.mutateTask({ ...input, value: 'changed-intent' }, f.users.owner), code('CONFLICT'))
  await f.mutate('owner', 'revoke_contact')
  assert.deepEqual((await f.actions.mutateTask(input, f.users.owner)).contacts, [])
})

test('cancel and reopen invalidate pending applications and old contacts, and reject unauthorized state changes', async () => {
  const f = await fixture()
  await f.mutate('other', 'apply')
  await f.start()
  await f.mutate('owner', 'share_contact', { kind: 'wechat', value: 'cancelled-contact' })
  await assert.rejects(f.mutate('admin', 'cancel'), code('FORBIDDEN'))
  assert.equal((await f.mutate('owner', 'cancel')).status, 'cancelled')
  assert.deepEqual((await f.get('applicant')).contacts, [])
  assert.equal((await f.get('other')).applications[0].status, 'declined')
  assert.equal((await f.mutate('owner', 'reopen')).status, 'open')
  const reapplied = await f.mutate('other', 'apply')
  assert.equal(reapplied.applications[0].status, 'pending')
  assert.equal((await f.get()).applications.length, 1)
})

test('active tasks cannot be edited or deleted through old post routes and hidden tasks are inaccessible', async () => {
  const f = await fixture()
  await assertTaskPostMutable(f.db, await f.db.get('posts', f.post._id))
  const application = await f.mutate('applicant', 'apply')
  await f.mutate('owner', 'select', { applicationId: application.applications[0].id })
  await assert.rejects(assertTaskPostMutable(f.db, await f.db.get('posts', f.post._id)), code('CONFLICT'))
  await f.mutate('applicant', 'accept')
  await assert.rejects(assertTaskPostMutable(f.db, await f.db.get('posts', f.post._id)), code('CONFLICT'))
  await f.db.set('posts', f.post._id, { ...await f.db.get('posts', f.post._id), visibility: 'hidden' })
  await assert.rejects(f.get(), code('NOT_FOUND'))
  await assert.rejects(f.mutate('applicant', 'request_completion'), code('NOT_FOUND'))
})

test('closed task terms are immutable until reopened, while non-active tasks can still be deleted', async () => {
  const f = await fixture()
  await f.mutate('owner', 'cancel')
  const post = await f.db.get('posts', f.post._id)
  await assert.rejects(assertTaskPostMutable(f.db, post, 'edit'), code('CONFLICT'))
  await assertTaskPostMutable(f.db, post, 'delete')
  await f.mutate('owner', 'reopen')
  await assertTaskPostMutable(f.db, await f.db.get('posts', f.post._id), 'edit')
})

test('a post edit waiting for moderation cannot overwrite terms after an applicant has been selected', async () => {
  const f = await fixture()
  const application = await f.mutate('applicant', 'apply')
  let notifyEntered
  let resume
  const entered = new Promise((resolve) => {
    notifyEntered = resolve
  })
  const gate = new Promise((resolve) => {
    resume = resolve
  })
  const api = createApi(f.db, { ...f.options, moderation: { check: async () => {
    notifyEntered()
    await gate
    return 'pass'
  } } })
  const edit = api({ action: 'updatePost', input: { postId: f.post._id, category: 'task', content: '不可覆盖的新条件', reward: '不同酬谢', expectedRevision: 0 } }, 'synthetic-owner')
  await entered
  await f.mutate('owner', 'select', { applicationId: application.applications[0].id })
  resume()
  const result = await edit
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'CONFLICT')
  assert.equal((await f.db.get('posts', f.post._id)).content, f.post.content)
  assert.equal((await f.db.get('posts', f.post._id)).reward, f.post.reward)
})

test('selection and acceptance reject cached task terms and require the current public post revision', async () => {
  const f = await fixture()
  const application = await f.mutate('applicant', 'apply')
  const api = createApi(f.db, f.options)
  const updated = await api({ action: 'updatePost', input: { postId: f.post._id, category: 'task', content: '更新后的合成任务条件', reward: '新酬谢', expectedRevision: 0 } }, 'synthetic-owner')
  assert.equal(updated.ok, true)
  assert.equal(updated.data.editRevision, 1)
  await assert.rejects(f.mutate('owner', 'select', { applicationId: application.applications[0].id, expectedPostRevision: 0 }), code('CONFLICT'))
  await f.mutate('owner', 'select', { applicationId: application.applications[0].id, expectedPostRevision: 1 })
  await assert.rejects(f.mutate('applicant', 'accept', { expectedPostRevision: 0 }), code('CONFLICT'))
  assert.equal((await f.get()).status, 'confirming')
  assert.equal((await f.mutate('applicant', 'accept', { expectedPostRevision: 1 })).status, 'in_progress')
})

test('failed moderation and failed transaction never persist contacts, state transitions or notifications', async () => {
  const f = await fixture()
  await f.start()
  const blocked = createTaskActions(f.db, { ...f.options, moderation: { check: async () => 'risky' } })
  const before = await f.get()
  await assert.rejects(blocked.mutateTask({ postId: f.post._id, action: 'share_contact', kind: 'wechat', value: 'blocked-value', expectedRevision: before.revision, clientRequestId: 'blocked' }, f.users.owner), code('CONTENT_REJECTED'))
  assert.equal((await f.get()).revision, before.revision)
  assert.equal((await f.db.list('task_contacts', {})).length, 0)
  const broken = { ...f.db, transaction: callback => f.db.transaction(tx => callback({ ...tx, set: async (collection, key, value) => {
    if (collection === 'notifications')
      throw new Error('synthetic write failure')
    return tx.set(collection, key, value)
  } })) }
  const failing = createTaskActions(broken, f.options)
  await assert.rejects(failing.mutateTask({ postId: f.post._id, action: 'request_completion', expectedRevision: before.revision, clientRequestId: 'rollback' }, f.users.applicant), /synthetic write failure/)
  assert.equal((await f.get()).status, 'in_progress')
  assert.equal((await f.get()).revision, before.revision)
  assert.equal((await f.db.get('posts', f.post._id)).progressStatus, 'in_progress')
})

test('my-task lists filter hidden posts and retain source application cursors without losing the next page', async () => {
  const f = await fixture()
  for (let index = 0; index < 5; index++) {
    const postId = `page-task-${index}`
    await f.db.set('posts', postId, { ...f.post, _id: postId, createdAt: f.post.createdAt + index + 10 })
    await f.mutate('applicant', 'apply', { postId })
    if (index === 2 || index === 3)
      await f.db.set('posts', postId, { ...await f.db.get('posts', postId), visibility: 'hidden' })
  }
  const ids = []
  let cursor
  let hasMore = true
  while (hasMore) {
    const page = await f.actions.listMyTasks({ role: 'applied', cursor, limit: 2 }, f.users.applicant)
    ids.push(...page.items.map(post => post.id))
    cursor = page.cursor
    hasMore = page.hasMore
    if (hasMore)
      assert.ok(cursor)
  }
  assert.deepEqual(ids.sort(), ['page-task-0', 'page-task-1', 'page-task-4'])
  assert.equal((await f.actions.listMyTasks({ role: 'published' }, f.users.stranger)).items.length, 0)
  assert.equal((await f.actions.listMyTasks({ role: 'accepted' }, f.users.applicant)).items.length, 0)
})

test('my accepted list never claims an old partner is assigned again after cancellation or reopening', async () => {
  const f = await fixture()
  await f.start()
  assert.equal((await f.actions.listMyTasks({ role: 'accepted' }, f.users.applicant)).items.length, 1)
  await f.mutate('owner', 'cancel')
  assert.equal((await f.get('applicant')).applications[0].status, 'declined')
  assert.equal((await f.actions.listMyTasks({ role: 'accepted' }, f.users.applicant)).items.length, 0)
  await f.mutate('owner', 'reopen')
  assert.equal((await f.actions.listMyTasks({ role: 'accepted' }, f.users.applicant)).items.length, 0)
  await f.start()
  assert.equal((await f.actions.listMyTasks({ role: 'accepted' }, f.users.applicant)).items.length, 1)
})

test('application capacity is bounded and a withdrawal frees a slot; task mutations are rate limited', async () => {
  const f = await fixture()
  const state = { _id: f.post._id, postId: f.post._id, status: 'open', revision: 0, round: 0, generation: 0, applicationIds: Array.from({ length: 50 }, (_, index) => `occupied-${index}`) }
  await f.db.set('task_states', f.post._id, state)
  await assert.rejects(f.mutate('applicant', 'apply'), code('CONFLICT'))
  state.applicationIds.pop()
  await f.db.set('task_states', f.post._id, state)
  await f.mutate('applicant', 'apply')
  assert.equal((await f.db.get('task_states', f.post._id)).applicationIds.length, 50)
  await f.mutate('applicant', 'withdraw')
  assert.equal((await f.db.get('task_states', f.post._id)).applicationIds.length, 49)
  const user = await f.db.get('users', f.users.applicant._id)
  await f.db.set('users', user._id, { ...user, limits: { ...user.limits, task: { window: Math.floor(f.options.now() / 60000), count: 40 } } })
  await assert.rejects(f.mutate('applicant', 'apply'), code('RATE_LIMITED'))
})
