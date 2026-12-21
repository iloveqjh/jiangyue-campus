const assert = require('node:assert/strict')
const test = require('node:test')
const { setImmediate: tick } = require('node:timers/promises')
const { createApi } = require('../lib/api')
const { activateUser, currentUser } = require('../lib/auth')
const { createDatabase } = require('../lib/db')
const { createMaterialsActions, materialInput } = require('../lib/materials')
const { assertPublishableText } = require('../lib/moderation')
const { memoryDb } = require('../test-support/memory-db')
const { envelope, fakeWechat } = require('../test-support/wechat-moderation')

function data(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}
function deferred() {
  let resolve
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function material(clientRequestId = 'material') {
  return { kind: 'service', applicableTo: '合成验收对象', content: { name: '合成服务', category: 'study', summary: '合成说明', source: '回归测试', verifiedAt: '2026-10-09' }, clientRequestId }
}
async function fixture() {
  const db = memoryDb()
  let now = 1_800_000_000_000
  const options = { now: () => ++now, moderation: { check: async () => 'pass' } }
  const api = createApi(db, options)
  const call = (action, input = {}, openid = 'owner') => api({ action, input }, openid)
  const author = data(await call('activateMyCommunityAccount', { confirm: true }))
  const reader = data(await call('activateMyCommunityAccount', { confirm: true }, 'reader'))
  const admin = { ...await activateUser(db, 'admin', now), role: 'admin' }
  await db.set('users', admin._id, admin)
  const post = data(await call('createPost', { category: 'dynamic', content: '合成帖子', clientRequestId: 'post' }))
  return { db, call, options, author, reader, admin, post }
}

test('document adapter recognizes only an exact missing-document response, never generic SDK/network errors', async () => {
  let response = { data: [] }
  const source = { collection: () => ({ doc: () => ({ async get() {
    if (response instanceof Error || typeof response === 'string')
      throw response
    return response
  } }) }) }
  const db = createDatabase(source)
  assert.equal(await db.get('users', 'key'), undefined)
  response = { data: null }
  assert.equal(await db.get('users', 'key'), undefined)
  response = Object.assign(new Error('document with _id key does not exist'), { errCode: -1 })
  assert.equal(await db.get('users', 'key'), undefined)
  response = 'document with _id key does not exist'
  assert.equal(await db.get('users', 'key'), undefined)
  response = Object.assign(new Error('document.get:fail document with _id key does not exist'), { errCode: -1 })
  assert.equal(await db.get('users', 'key'), undefined)
  for (const message of ['network timeout', 'database collection not exists', 'API not found', 'document with _id other does not exist']) {
    response = Object.assign(new Error(message), { errCode: -1 })
    await assert.rejects(db.get('users', 'key'), error => error === response)
  }
  response = { data: { _id: 'key', role: 'user' } }
  assert.deepEqual(await db.get('users', 'key'), response.data)
  for (const malformed of [{}, { data: undefined }, { data: 0 }, { data: '' }, { data: { role: 'user' } }, { data: { _id: 'other' } }, { data: [{ _id: 'key' }, { _id: 'key' }] }]) {
    response = malformed
    await assert.rejects(db.get('users', 'key'), /Invalid database document/)
  }
})

test('failed identity read returns a service error without recreating an existing identity', async () => {
  let writes = 0
  const source = {
    collection: () => ({ doc: () => ({ get: async () => {
      throw Object.assign(new Error('network timeout'), { errCode: -1 })
    }, set: async () => { writes++ } }) }),
    runTransaction: operation => operation(source),
  }
  const result = await createApi(createDatabase(source))({ action: 'bootstrapCurrentUser' }, 'synthetic-openid')
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'INTERNAL_ERROR')
  assert.equal(writes, 0)
})

test('malformed identity read cannot recreate a user and prototype action names are rejected', async () => {
  for (const response of [{}, { data: false }, { data: { role: 'user' } }]) {
    let writes = 0
    const source = {
      collection: () => ({ doc: () => ({ get: async () => response, set: async () => { writes++ } }) }),
      runTransaction: operation => operation(source),
    }
    const result = await createApi(createDatabase(source))({ action: 'bootstrapCurrentUser' }, 'synthetic-openid')
    assert.equal(result.error.code, 'INTERNAL_ERROR')
    assert.equal(writes, 0)
  }
  for (const action of ['constructor', 'toString', '__proto__'])
    assert.equal((await createApi(memoryDb())({ action }, 'synthetic-openid')).error.code, 'INVALID_INPUT')
})

test('public profile fields use the profile moderation scene and the trusted OpenID', async () => {
  const f = await fixture()
  const checks = []
  const api = createApi(f.db, { ...f.options, moderation: fakeWechat((input) => {
    checks.push(input)
    return envelope()
  }) })
  data(await api({ action: 'updateMyCommunityProfile', input: { displayName: '合成昵称', major: '合成专业', className: '合成班级', openid: 'forged' } }, 'reader'))
  assert.deepEqual(checks, [{ openid: 'reader', scene: 1, version: 2, content: '合成昵称\n合成专业\n合成班级' }])
})

test('profile completion after permission revocation preserves current role, identity and every current limit', async () => {
  const f = await fixture()
  const gate = deferred()
  const started = deferred()
  const api = createApi(f.db, { ...f.options, moderation: { check: () => {
    started.resolve()
    return gate.promise
  } } })
  const pending = api({ action: 'updateMyCommunityProfile', input: { displayName: '新昵称', major: '测试专业', className: '测试班', role: 'admin' } }, 'admin')
  await started.promise
  const current = await f.db.get('users', f.admin._id)
  const limits = { ...current.limits, post: { window: 1, count: 7 } }
  await f.db.set('users', current._id, { ...current, role: 'user', limits, materialFeedbackLimit: { window: 1, count: 9 } })
  gate.resolve('pass')
  assert.equal(data(await pending).role, 'user')
  const saved = await f.db.get('users', current._id)
  assert.equal(saved.displayName, '新昵称')
  assert.equal(saved.role, 'user')
  assert.equal(saved.openid, current.openid)
  assert.equal(saved.publicUserId, current.publicUserId)
  assert.deepEqual(saved.limits, limits)
  assert.deepEqual(saved.materialFeedbackLimit, { window: 1, count: 9 })
})

test('profile text rejection and write failures do not return success or overwrite saved public fields', async () => {
  const f = await fixture()
  const before = await f.db.get('users', f.admin._id)
  const rejected = createApi(f.db, { ...f.options, moderation: { check: async () => 'risky' } })
  const result = await rejected({ action: 'updateMyCommunityProfile', input: { displayName: '不能发布', major: '', className: '' } }, 'admin')
  assert.equal(result.error.code, 'CONTENT_REJECTED')
  assert.equal((await f.db.get('users', f.admin._id)).displayName, before.displayName)
  const write = f.db.set
  f.db.set = async (name, id, value) => {
    if (name === 'users' && value.displayName === '保存失败')
      throw new Error('synthetic write failure')
    await write(name, id, value)
  }
  assert.equal((await f.call('updateMyCommunityProfile', { displayName: '保存失败', major: '', className: '' }, 'admin')).error.code, 'INTERNAL_ERROR')
  assert.equal((await f.db.get('users', f.admin._id)).displayName, before.displayName)
})

test('admin edit awaiting moderation cannot change another author content after its permission is revoked', async () => {
  const f = await fixture()
  const gate = deferred()
  const started = deferred()
  const api = createApi(f.db, { ...f.options, moderation: { check: () => {
    started.resolve()
    return gate.promise
  } } })
  const pending = api({ action: 'updatePost', input: { postId: f.post.id, category: 'dynamic', content: '失效管理员编辑', expectedRevision: 0 } }, 'admin')
  await started.promise
  await f.db.set('users', f.admin._id, { ...await f.db.get('users', f.admin._id), role: 'user' })
  gate.resolve('pass')
  assert.equal((await pending).error.code, 'FORBIDDEN')
  assert.equal((await f.db.get('posts', f.post.id)).content, '合成帖子')
})

test('material publication and feedback resolution recheck administrator permission after remote moderation', async () => {
  for (const kind of ['save', 'resolve']) {
    const f = await fixture()
    const actions = createMaterialsActions(f.db, f.options)
    const original = await actions.saveMaterial(material(), f.admin)
    const user = await currentUser(f.db, 'reader', f.options.now())
    const feedback = await actions.submitMaterialFeedback({ materialId: original.id, content: '合成纠错', clientRequestId: 'feedback' }, user)
    const gate = deferred()
    const started = deferred()
    const delayed = createMaterialsActions(f.db, { ...f.options, moderation: { check: () => {
      started.resolve()
      return gate.promise
    } } })
    const pending = kind === 'save'
      ? delayed.saveMaterial({ ...material('update'), materialId: original.id, expectedRevision: 1 }, f.admin)
      : delayed.resolveMaterialFeedback({ feedbackId: feedback.id, expectedRevision: 1, result: '处理意见', clientRequestId: 'resolve' }, f.admin)
    await started.promise
    await f.db.set('users', f.admin._id, { ...await f.db.get('users', f.admin._id), role: 'user' })
    gate.resolve('pass')
    await assert.rejects(pending, error => error.code === 'FORBIDDEN')
    assert.equal((await f.db.get('materials', original.id)).revision, 1)
    assert.equal((await f.db.get('materialFeedback', feedback.id)).status, 'open')
    assert.equal(f.db.collections.get('materialAudit').size, 1)
  }
})

test('privileged mutations include the permission document in the write set and stay below the documented operation budget', async () => {
  const f = await fixture()
  const transactions = []
  const original = f.db.transaction
  f.db.transaction = callback => original(async (tx) => {
    const writes = []
    let operations = 0
    const result = await callback({
      async get(...args) {
        operations++
        return tx.get(...args)
      },
      async set(name, id, value) {
        operations++
        writes.push({ name, id })
        return tx.set(name, id, value)
      },
      async remove(name, id) {
        operations++
        writes.push({ name, id })
        return tx.remove(name, id)
      },
    })
    transactions.push({ writes, operations })
    return result
  })
  data(await f.call('updatePost', { postId: f.post.id, category: 'dynamic', content: '管理员校正', expectedRevision: 0 }, 'admin'))
  data(await f.call('moderateContent', { targetType: 'post', targetId: f.post.id, visibility: 'hidden' }, 'admin'))
  data(await f.call('moderateContent', { targetType: 'post', targetId: f.post.id, visibility: 'active' }, 'admin'))
  data(await f.call('reportContent', { targetType: 'post', targetId: f.post.id, reason: 'spam' }, 'reader'))
  const reportId = [...f.db.collections.get('reports').keys()][0]
  data(await f.call('resolveReport', { reportId, action: 'dismiss' }, 'admin'))
  const actions = createMaterialsActions(f.db, f.options)
  const saved = await actions.saveMaterial(material(), f.admin)
  await actions.withdrawMaterial({ materialId: saved.id, expectedRevision: 1, clientRequestId: 'withdraw' }, f.admin)
  data(await f.call('deletePost', { postId: f.post.id }, 'admin'))
  const privilegedWrites = transactions.filter(row => row.writes.some(write => ['posts', 'materials'].includes(write.name)) && row.writes.some(write => write.id === f.admin._id))
  assert.ok(privilegedWrites.length >= 6)
  for (const transaction of privilegedWrites) {
    assert.ok(transaction.writes.some(write => write.name === 'users' && write.id === f.admin._id))
    assert.ok(transaction.operations < 100)
  }
  const resolution = transactions.find(row => row.writes.some(write => write.name === 'reports' && write.id === reportId) && row.writes.some(write => write.id === f.admin._id))
  assert.ok(resolution)
  await assert.rejects(f.db.transaction(async (tx) => {
    for (let index = 0; index < 101; index++)
      await tx.get('users', f.admin._id)
  }), /operation limit/)
})

test('delayed mark-read cannot resurrect a notification deleted while it was pending; other users remain untouched', async () => {
  const f = await fixture()
  data(await f.call('createComment', { postId: f.post.id, content: '合成回复', clientRequestId: 'comment' }, 'reader'))
  const notice = data(await f.call('listNotifications')).items[0]
  const gate = deferred()
  const started = deferred()
  const update = f.db.updateNotifications
  f.db.updateNotifications = async (userId, ids, changes) => {
    if (changes.readAt !== undefined) {
      started.resolve()
      await gate.promise
    }
    return update(userId, ids, changes)
  }
  const pending = f.call('markNotificationsRead', { ids: [notice.id] })
  await started.promise
  data(await f.call('deleteNotifications', { ids: [notice.id] }))
  gate.resolve()
  data(await pending)
  assert.equal(await f.db.get('notifications', notice.id), undefined)
  assert.equal(data(await f.call('listNotifications')).items.length, 0)
  data(await f.call('deleteNotifications', { ids: [notice.id] }, 'reader'))
  assert.equal(await f.db.get('notifications', notice.id), undefined)
})

test('notification updates retain the first read time and fail visibly on database update errors', async () => {
  const f = await fixture()
  data(await f.call('createComment', { postId: f.post.id, content: '合成回复', clientRequestId: 'comment' }, 'reader'))
  const notice = data(await f.call('listNotifications')).items[0]
  data(await f.call('markNotificationsRead', { ids: [notice.id] }))
  const first = (await f.db.get('notifications', notice.id)).readAt
  data(await f.call('markNotificationsRead', { ids: [notice.id] }))
  assert.equal((await f.db.get('notifications', notice.id)).readAt, first)
  f.db.remove = async () => {
    throw new Error('synthetic remove error')
  }
  assert.equal((await f.call('deleteNotifications', { ids: [notice.id] })).error.code, 'INTERNAL_ERROR')
  assert.equal((await f.db.get('notifications', notice.id)).deleted, false)
})

test('the SDK notification update uses recipient/deleted predicates and changes only the requested field', async () => {
  const seen = []
  const source = { command: { in: ids => ({ in: ids }) }, collection: name => ({ where: filter => ({ update: async change => seen.push({ name, filter, change }), count: async () => ({ total: 0 }) }) }) }
  const db = createDatabase(source)
  await db.updateNotifications('recipient', ['notice'], { readAt: 123 })
  await db.updateNotifications('recipient', ['notice'], { deleted: true })
  assert.deepEqual(seen, [
    { name: 'notifications', filter: { recipientUserId: 'recipient', deleted: false, _id: { in: ['notice'] }, readAt: null }, change: { data: { readAt: 123 } } },
    { name: 'notifications', filter: { recipientUserId: 'recipient', deleted: false, _id: { in: ['notice'] } }, change: { data: { deleted: true } } },
  ])
})

test('query/count response corruption and partial batch updates cannot manufacture an empty list or successful mark-all', async () => {
  let response = {}
  let total = 1
  const source = {
    command: { in: ids => ({ in: ids }), lte: value => ({ lte: value }) },
    collection: () => ({ where: () => ({
      limit: () => ({ get: async () => response }),
      count: async () => ({ total }),
      update: async () => ({ stats: { updated: 50 } }),
      orderBy() { return this },
    }) }),
  }
  const db = createDatabase(source)
  await assert.rejects(db.getMany('posts', ['post']), /Invalid database query/)
  await assert.rejects(db.list('posts', {}), /Invalid database query/)
  total = undefined
  await assert.rejects(db.count('posts', {}), /Invalid database count/)
  total = 1
  await assert.rejects(db.markAllRead('recipient', 123), error => error.code === 'INTERNAL_ERROR')
  await assert.rejects(db.updateNotifications('recipient', ['notice'], { deleted: true }), error => error.code === 'INTERNAL_ERROR')
  await assert.rejects(db.updateNotifications('recipient', ['notice'], { readAt: 123 }), error => error.code === 'INTERNAL_ERROR')
  response = { data: [] }
  total = 0
  assert.deepEqual(await db.getMany('posts', ['post']), [])
  await db.markAllRead('recipient', 123)
  await db.updateNotifications('recipient', ['notice'], { deleted: true })
})

test('the oldest of 101 reports is truly saved; all reports are processed through bounded pages without transaction queries', async () => {
  const f = await fixture()
  for (let index = 0; index < 101; index++)
    await f.db.set('reports', `report_${index}`, { targetType: 'post', targetId: f.post.id, status: 'open', reason: 'spam', createdAt: index, reporterUserId: `synthetic_${index}` })
  const first = data(await f.call('resolveReport', { reportId: 'report_0', action: 'hide' }, 'admin'))
  assert.equal(first.status, 'resolved')
  assert.equal((await f.db.get('reports', 'report_0')).status, 'resolved')
  assert.equal(await f.db.count('reports', { status: 'open' }), 100)
  let processed = 1
  for (;;) {
    const page = data(await f.call('listReports', { limit: 20 }, 'admin'))
    if (!page.items.length)
      break
    for (const report of page.items) {
      const saved = data(await f.call('resolveReport', { reportId: report.id, action: 'hide' }, 'admin'))
      assert.equal(saved.status, (await f.db.get('reports', report.id)).status)
      processed++
    }
  }
  assert.equal(processed, 101)
  assert.equal(await f.db.count('reports', { status: 'open' }), 0)
  assert.equal((await f.db.get('posts', f.post.id)).visibility, 'hidden')
  await f.db.transaction(async tx => assert.equal('list' in tx, false))
})

test('report persistence failure rolls back target hiding; retry after an ambiguous successful response stays idempotent', async () => {
  const f = await fixture()
  data(await f.call('reportContent', { targetType: 'post', targetId: f.post.id, reason: 'spam' }, 'reader'))
  const reportId = [...f.db.collections.get('reports').keys()][0]
  const write = f.db.set
  f.db.set = async (name, id, value) => {
    if (name === 'reports' && value.status === 'resolved')
      throw new Error('synthetic persistence error')
    return write(name, id, value)
  }
  assert.equal((await f.call('resolveReport', { reportId, action: 'hide' }, 'admin')).error.code, 'INTERNAL_ERROR')
  assert.equal((await f.db.get('posts', f.post.id)).visibility, 'active')
  assert.equal((await f.db.get('reports', reportId)).status, 'open')
  f.db.set = write
  const committed = data(await f.call('resolveReport', { reportId, action: 'hide' }, 'admin'))
  const retried = data(await f.call('resolveReport', { reportId, action: 'hide' }, 'admin'))
  assert.deepEqual(retried, committed)
})

test('post deletion retry after a lost successful response succeeds for its owner without granting another user authority', async () => {
  const f = await fixture()
  const committed = data(await f.call('deletePost', { postId: f.post.id }))
  assert.equal(committed, null)
  const before = await f.db.get('posts', f.post.id)
  assert.equal(before.visibility, 'deleted')
  // The transport may have discarded the first result; the same intent is safe.
  assert.equal(data(await f.call('deletePost', { postId: f.post.id })), null)
  assert.deepEqual(await f.db.get('posts', f.post.id), before)
  assert.equal((await f.call('deletePost', { postId: f.post.id }, 'reader')).error.code, 'FORBIDDEN')
  assert.equal(data(await f.call('deletePost', { postId: f.post.id }, 'admin')), null)
  await f.db.set('users', f.admin._id, { ...await f.db.get('users', f.admin._id), role: 'user' })
  assert.equal((await f.call('deletePost', { postId: f.post.id }, 'admin')).error.code, 'FORBIDDEN')
  const hidden = data(await f.call('createPost', { category: 'dynamic', content: '合成隐藏内容', clientRequestId: 'hidden' }))
  await f.db.set('posts', hidden.id, { ...await f.db.get('posts', hidden.id), visibility: 'hidden' })
  assert.equal(data(await f.call('deletePost', { postId: hidden.id })), null)
  assert.equal((await f.db.get('posts', hidden.id)).visibility, 'deleted')
})

test('rejected submissions are limited before further remote checks; successful idempotent retries bypass exhausted checks', async () => {
  const f = await fixture()
  let checks = 0
  const rejecting = createApi(f.db, { ...f.options, moderation: { check: async () => {
    checks++
    return 'risky'
  } } })
  for (let index = 0; index < 15; index++) {
    const result = await rejecting({ action: 'createPost', input: { category: 'dynamic', content: '审核拒绝', clientRequestId: 'same-rejected-intent' } }, 'reader')
    assert.equal(result.error.code, index < 10 ? 'CONTENT_REJECTED' : 'RATE_LIMITED')
  }
  assert.equal(checks, 10)
  assert.equal(f.db.collections.get('posts').size, 1)
  const before = (await f.db.get('users', [...f.db.collections.get('users').values()].find(user => user.publicUserId === f.author.publicUserId)._id)).limits
  const retry = data(await f.call('createPost', { category: 'dynamic', content: '合成帖子', clientRequestId: 'post' }))
  assert.equal(retry.id, f.post.id)
  assert.deepEqual((await f.db.get('users', [...f.db.collections.get('users').values()].find(user => user.publicUserId === f.author.publicUserId)._id)).limits, before)
  assert.equal((await rejecting({ action: 'createComment', input: { postId: 'missing', content: '无效目标', clientRequestId: 'invalid' } }, 'reader')).error.code, 'NOT_FOUND')
  assert.equal(checks, 10)
})

test('long moderation runs at most two checks and total-budget expiry cannot publish after late passes', async () => {
  let active = 0
  let peak = 0
  const requests = []
  const adapter = { async check(request) {
    active++
    peak = Math.max(peak, active)
    requests.push(request)
    await tick()
    active--
    return 'pass'
  } }
  await assertPublishableText(adapter, { content: '合'.repeat(5000), kind: 'post', openid: 'synthetic' })
  assert.equal(peak, 2)
  assert.equal(requests.length, 5)
  assert.equal(requests.map(row => row.content).join(''), '合'.repeat(5000))
  const f = await fixture()
  const completions = []
  const actions = createMaterialsActions(f.db, { ...f.options, moderationBudgetMs: 10, moderation: { check: () => new Promise(resolve => completions.push(resolve)) } })
  await assert.rejects(actions.saveMaterial({ ...material('slow'), content: { ...material().content, notes: '长'.repeat(2000) } }, f.admin), error => error.code === 'MODERATION_UNAVAILABLE')
  assert.equal(completions.length, 2)
  completions.forEach(resolve => resolve('pass'))
  await tick()
  assert.equal(completions.length, 2, 'late passes must not initiate more chunks')
  assert.equal(f.db.collections.get('materials')?.size || 0, 0)
  assert.equal(f.db.collections.get('materialAudit')?.size || 0, 0)
})

test('affair date-only boundaries use Asia/Shanghai and allow mixed same-day exact times', () => {
  const affair = (startAt, deadline) => materialInput({ kind: 'affair', applicableTo: '合成对象', content: { title: '合成事务', category: 'procedure', summary: '测试', source: '回归测试', verifiedAt: '2026-10-09', startAt, deadline } })
  assert.equal(affair('2026-10-09', '2026-10-09T06:00:00+08:00').content.deadline, '2026-10-09T06:00:00+08:00')
  assert.equal(affair('2026-10-09T20:00:00+08:00', '2026-10-09').content.startAt, '2026-10-09T20:00:00+08:00')
  assert.equal(affair('2026-10-08T23:00:00Z', '2026-10-09').content.deadline, '2026-10-09')
  assert.throws(() => affair('2026-10-09', '2026-10-08T15:59:59Z'), error => error.code === 'INVALID_INPUT')
  assert.throws(() => affair('2026-10-10', '2026-10-09'), error => error.code === 'INVALID_INPUT')
  assert.throws(() => affair('2026-02-30', '2026-03-01'), error => error.code === 'INVALID_INPUT')
})
