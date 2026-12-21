const assert = require('node:assert/strict')
const test = require('node:test')
const { setImmediate: tick } = require('node:timers/promises')
const { createApi } = require('../lib/api')
const { createWechatModeration, parseWechatResult, postText } = require('../lib/moderation')
const { memoryDb } = require('../test-support/memory-db')
const { envelope, fakeWechat } = require('../test-support/wechat-moderation')

const request = (action, input = {}) => ({ action, input })
const postInput = (clientRequestId = 'new-post') => ({ category: 'dynamic', content: '校园生活分享', clientRequestId })
function data(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}
function withoutModerationAttempts(collections) {
  const snapshot = structuredClone(collections)
  for (const user of snapshot.get('users')?.values() || []) {
    for (const key of Object.keys(user.limits || {})) {
      if (key.startsWith('moderation-'))
        delete user.limits[key]
    }
    if (user.limits && !Object.keys(user.limits).length)
      delete user.limits
  }
  return snapshot
}
async function fixture() {
  const db = memoryDb()
  const calls = []
  let response = envelope()
  let inTransaction = false
  const transaction = db.transaction
  db.transaction = callback => transaction(async (tx) => {
    inTransaction = true
    try {
      return await callback(tx)
    }
    finally { inTransaction = false }
  })
  const moderation = fakeWechat(async (input) => {
    assert.equal(inTransaction, false, 'moderation must run outside retriable transactions')
    calls.push(input)
    if (response instanceof Error)
      throw response
    return response
  })
  let now = 1_800_000_000_000
  const api = createApi(db, { now: () => ++now, moderation })
  const publish = (action, input, openid = 'openid-B') => api(request(action, input), openid)
  const author = data(await publish('activateMyCommunityAccount', { confirm: true }, 'openid-A'))
  data(await publish('activateMyCommunityAccount', { confirm: true }))
  const post = data(await publish('createPost', postInput('original'), 'openid-A'))
  const root = data(await publish('createComment', { postId: post.id, content: '课程讨论', clientRequestId: 'original-comment' }))
  return {
    db,
    api,
    publish,
    post,
    root,
    calls,
    author,
    setResponse(value) { response = value },
  }
}

test('explicit passes publish posts, comments and exact replies with counts and notifications', async () => {
  const { db, publish, post, root, calls } = await fixture()
  const reply = data(await publish('createComment', { postId: post.id, content: ' 回复讨论 ', replyToCommentId: root.id, clientRequestId: 'reply' }, 'openid-A'))
  assert.equal(reply.replyToCommentId, root.id)
  assert.equal(reply.parentCommentId, root.id)
  assert.equal(data(await publish('getPost', { postId: post.id })).commentCount, 2)
  assert.equal(data(await publish('listPosts')).items.length, 1)
  assert.equal(data(await publish('listComments', { postId: post.id })).items.length, 2)
  assert.equal(db.collections.get('notifications').size, 2)
  assert.deepEqual(calls.map(row => row.scene), [3, 2, 2])
  assert.deepEqual(calls.map(row => row.version), [2, 2, 2])
  assert.equal(calls.at(-1).content, '回复讨论')
  assert.equal(calls.at(-1).openid, 'openid-A')
})

for (const [name, response, code] of [
  ['review', envelope('review'), 'CONTENT_REJECTED'],
  ['risky', envelope('risky'), 'CONTENT_REJECTED'],
  ['service error', { ...envelope(), errcode: 45009 }, 'MODERATION_UNAVAILABLE'],
  ['transport rejection', new Error('private request payload and identity'), 'MODERATION_UNAVAILABLE'],
  ['malformed response', { ...envelope(), result: undefined }, 'MODERATION_UNAVAILABLE'],
  ['unknown suggestion', envelope('unknown'), 'MODERATION_UNAVAILABLE'],
]) {
  for (const kind of ['post', 'comment', 'reply']) {
    test(`${name} blocks ${kind} without any residual writes or identity leakage`, async () => {
      const f = await fixture()
      const before = structuredClone(f.db.collections)
      f.setResponse(response)
      const input = kind === 'post' ? postInput() : { postId: f.post.id, content: '本次提交内容', clientRequestId: 'new-comment', ...(kind === 'reply' ? { replyToCommentId: f.root.id } : {}) }
      const result = await f.publish(kind === 'post' ? 'createPost' : 'createComment', { ...input, openid: 'forged', moderation: 'pass', approved: true })
      assert.deepEqual(result, { ok: false, error: { code, message: code === 'CONTENT_REJECTED' ? '这段内容暂时无法发布，请调整后再试。' : '暂时无法检查内容，请稍后重试。' } })
      assert.deepEqual(withoutModerationAttempts(f.db.collections), withoutModerationAttempts(before), 'only the preflight moderation attempt counter may change')
      assert.equal(f.calls.at(-1).openid, 'openid-B', 'identity must come from trusted context')
      assert.equal(data(await f.publish('listPosts')).items.length, 1)
      assert.equal(data(await f.publish('listComments', { postId: f.post.id })).items.length, 1)
    })
  }
}

test('parser requires an explicit successful envelope and known aggregate suggestion', () => {
  for (const suggest of ['pass', 'review', 'risky'])
    assert.equal(parseWechatResult(envelope(suggest)), suggest)
  for (const response of [null, [], 'pass', {}, { ...envelope(), errcode: '0' }, { ...envelope(), errmsg: 'permission denied' }, { ...envelope(), detail: null }, { ...envelope(), detail: [{ strategy: 'synthetic', errcode: -1 }] }, { ...envelope(), result: { suggest: 'pass', label: 20003 } }])
    assert.equal(parseWechatResult(response), 'error')
})

test('an observed keyword acknowledgement is neutral only alongside a complete model pass', () => {
  const model = { strategy: 'content_model', errcode: 0, suggest: 'pass', label: 100, prob: 90 }
  const keyword = { strategy: 'keyword', errcode: 0 }
  const withDetail = detail => ({ ...envelope(), detail })
  assert.equal(parseWechatResult(withDetail([model, keyword])), 'pass')
  for (const detail of [
    [keyword],
    [model, keyword, keyword],
    [model, { ...keyword, strategy: 'unknown' }],
    [model, { ...keyword, errcode: -1 }],
    [model, { ...keyword, suggest: 'pass' }],
    [model, { ...keyword, label: 100 }],
    [model, { ...keyword, keyword: 'matched' }],
    [model, { ...keyword, suggest: 'review', label: 20006 }],
    [{ ...model, suggest: 'risky' }, keyword],
  ])
    assert.equal(parseWechatResult(withDetail(detail)), 'error')
  assert.equal(parseWechatResult({ ...withDetail([model, keyword]), result: { suggest: 'risky', label: 20006 } }), 'risky')
})

test('all displayed post text is included in one request within the official limit', () => {
  const fields = { content: '正文', location: '地点', eventTime: '时间', reward: '酬谢', deadline: '期限', context: { title: '课程' } }
  assert.equal(postText(fields), '正文\n地点\n时间\n酬谢\n期限\n课程')
  assert.ok(postText({ content: '文'.repeat(1000), location: '地'.repeat(60), eventTime: '时'.repeat(60), reward: '酬'.repeat(40), deadline: '期'.repeat(60), context: { title: '课'.repeat(80) } }).length < 2500)
})

test('Cloud entrypoint has no implicit pass when no moderation adapter is configured', async () => {
  const db = memoryDb()
  const api = createApi(db)
  data(await api(request('activateMyCommunityAccount', { confirm: true }), 'openid-A'))
  const result = await api(request('createPost', postInput()), 'openid-A')
  assert.equal(result.error.code, 'MODERATION_UNAVAILABLE')
  assert.equal(db.collections.get('posts')?.size || 0, 0)
  assert.equal(db.collections.get('requests')?.size || 0, 0)
})

test('successful idempotent retries survive moderation outage; rejected requests can retry', async () => {
  const f = await fixture()
  const calls = f.calls.length
  f.setResponse(new Error('service unavailable'))
  assert.equal(data(await f.publish('createPost', postInput('original'), 'openid-A')).id, f.post.id)
  assert.equal(data(await f.publish('createComment', { postId: f.post.id, content: '课程讨论', clientRequestId: 'original-comment' })).id, f.root.id)
  assert.equal((await f.publish('createPost', { ...postInput('original'), content: '不同内容' }, 'openid-A')).error.code, 'CONFLICT')
  assert.equal(f.calls.length, calls)
  assert.equal((await f.publish('createPost', postInput())).error.code, 'MODERATION_UNAVAILABLE')
  f.setResponse(envelope())
  const created = data(await f.publish('createPost', postInput()))
  assert.equal(data(await f.publish('createPost', postInput())).id, created.id)
  assert.equal(f.db.collections.get('posts').size, 2)
})

test('timeout and late pass cannot write content or manufacture success', async () => {
  const db = memoryDb()
  let resolve
  let signal
  const moderation = fakeWechat((_, requestSignal) => new Promise((done) => {
    resolve = done
    signal = requestSignal
  }), { timeoutMs: 10 })
  const api = createApi(db, { moderation })
  data(await api(request('activateMyCommunityAccount', { confirm: true }), 'openid-A'))
  const result = await api(request('createPost', postInput()), 'openid-A')
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'MODERATION_UNAVAILABLE')
  const before = structuredClone(db.collections)
  assert.equal(signal.aborted, true)
  resolve(envelope())
  await tick()
  assert.deepEqual(db.collections, before)
})

test('no publication occurs while moderation is pending; targets are rechecked after pass', async () => {
  const f = await fixture()
  let finish
  const api = createApi(f.db, { moderation: { check: () => new Promise((resolve) => {
    finish = resolve
  }) } })
  const before = structuredClone(f.db.collections)
  const pending = api(request('createComment', { postId: f.post.id, content: '等待审核', clientRequestId: 'pending' }), 'openid-B')
  await tick()
  assert.deepEqual(withoutModerationAttempts(f.db.collections), withoutModerationAttempts(before))
  const postRow = await f.db.get('posts', f.post.id)
  await f.db.set('posts', f.post.id, { ...postRow, visibility: 'hidden' })
  finish('pass')
  assert.equal((await pending).error.code, 'NOT_FOUND')
  assert.equal(f.db.collections.get('comments').size, 1)
  assert.equal(f.db.collections.get('notifications').size, 1)
  assert.equal(f.db.collections.get('requests').size, 2)
  assert.equal((await f.db.get('posts', f.post.id)).commentCount, 1)
})

test('a write failure after pass rolls back content/counts/notices/requests and returns no success', async () => {
  const f = await fixture()
  const before = structuredClone(f.db.collections)
  const write = f.db.set
  f.db.set = async (collection, id, value) => {
    if (collection === 'notifications')
      throw new Error('private content and identity in a database exception')
    return write(collection, id, value)
  }
  const logs = []
  const originalLog = console.error
  console.error = (...args) => logs.push(args)
  let result
  try {
    result = await f.publish('createComment', { postId: f.post.id, content: '正常内容', clientRequestId: 'write-failure' })
  }
  finally { console.error = originalLog }
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'INTERNAL_ERROR')
  assert.deepEqual(withoutModerationAttempts(f.db.collections), withoutModerationAttempts(before))
  assert.deepEqual(logs, [['communityApi internal error']])
})

test('editing cannot bypass moderation or restore hidden content during the check', async () => {
  const f = await fixture()
  for (const suggest of ['review', 'risky']) {
    f.setResponse(envelope(suggest))
    const before = structuredClone(f.db.collections)
    const result = await f.publish('updatePost', { postId: f.post.id, category: 'dynamic', content: '替换公开正文', expectedRevision: f.post.editRevision }, 'openid-A')
    assert.equal(result.error.code, 'CONTENT_REJECTED')
    assert.deepEqual(withoutModerationAttempts(f.db.collections), withoutModerationAttempts(before))
  }
  let finish
  const api = createApi(f.db, { now: () => 1_800_000_000_100, moderation: { check: () => new Promise((resolve) => {
    finish = resolve
  }) } })
  const pending = api(request('updatePost', { postId: f.post.id, category: 'dynamic', content: '修改内容', expectedRevision: f.post.editRevision }), 'openid-A')
  await tick()
  const row = await f.db.get('posts', f.post.id)
  await f.db.set('posts', f.post.id, { ...row, visibility: 'hidden' })
  finish('pass')
  assert.equal((await pending).error.code, 'NOT_FOUND')
  assert.equal((await f.db.get('posts', f.post.id)).content, '校园生活分享')
})

async function grantAdmin(f) {
  const admin = [...f.db.collections.get('users').values()].find(row => row.publicUserId === f.author.publicUserId)
  await f.db.set('users', admin._id, { ...admin, role: 'admin' })
  return admin._id
}

test('restoring posts and public comments requires fresh moderation of the original author and exact text', async () => {
  const f = await fixture()
  await grantAdmin(f)
  for (const [targetType, targetId, content, openid, scene] of [
    ['post', f.post.id, f.post.content, 'openid-A', 3],
    ['comment', f.root.id, f.root.content, 'openid-B', 2],
  ]) {
    const collection = targetType === 'post' ? 'posts' : 'comments'
    const input = { targetType, targetId, visibility: 'active' }
    f.setResponse(new Error('service unavailable'))
    const callsBeforeHide = f.calls.length
    data(await f.publish('moderateContent', { ...input, visibility: 'hidden' }, 'openid-A'))
    assert.equal(f.calls.length, callsBeforeHide, 'a hide needs no provider approval')
    assert.equal((await f.publish('moderateContent', input, 'openid-A')).error.code, 'MODERATION_UNAVAILABLE')
    f.setResponse(envelope('review'))
    assert.equal((await f.publish('moderateContent', input, 'openid-A')).error.code, 'CONTENT_REJECTED')
    assert.equal((await f.db.get(collection, targetId)).visibility, 'hidden')
    f.setResponse(envelope())
    data(await f.publish('moderateContent', { ...input, openid: 'forged', content: 'forged' }, 'openid-A'))
    assert.deepEqual(f.calls.at(-1), { content, openid, scene, version: 2 })
    assert.equal((await f.db.get(collection, targetId)).visibility, 'active')
  }
  assert.equal((await f.db.get('posts', f.post.id)).commentCount, 1)
})

for (const change of ['text', 'moderation version', 'audience', 'admin revocation', 'parent hidden']) {
  test(`restore rejects a pending pass after ${change}`, async () => {
    const f = await fixture()
    const adminId = await grantAdmin(f)
    const input = { targetType: 'comment', targetId: f.root.id, visibility: 'active' }
    data(await f.publish('moderateContent', { ...input, visibility: 'hidden' }, 'openid-A'))
    let start
    let finish
    const started = new Promise((resolve) => {
      start = resolve
    })
    const decision = new Promise((resolve) => {
      finish = resolve
    })
    const api = createApi(f.db, { moderation: { check: async () => {
      start()
      return decision
    } } })
    const pending = api(request('moderateContent', input), 'openid-A')
    await started
    const row = await f.db.get('comments', f.root.id)
    let code = 'CONFLICT'
    if (change === 'admin revocation') {
      await f.db.set('users', adminId, { ...await f.db.get('users', adminId), role: 'user' })
      code = 'FORBIDDEN'
    }
    else if (change === 'parent hidden') {
      await f.db.set('posts', f.post.id, { ...await f.db.get('posts', f.post.id), visibility: 'hidden' })
      code = 'POST_HIDDEN'
    }
    else if (change === 'audience') {
      await f.db.set('comments', row._id, { ...row, audience: 'private', privateRecipientUserId: f.author.publicUserId })
    }
    else {
      await f.db.set('comments', row._id, change === 'text'
        ? { ...row, content: '审核期间已替换' }
        : { ...row, moderationRevision: row.moderationRevision + 2 })
    }
    finish('pass')
    assert.equal((await pending).error.code, code)
    assert.equal((await f.db.get('comments', row._id)).visibility, 'hidden')
    assert.equal((await f.db.get('posts', f.post.id)).commentCount, 0)
  })
}

test('unconfigured or mismatched WeChat app credentials fail closed without a request', async () => {
  for (const options of [{ appSecret: '' }, { appId: 'other-app' }]) {
    let fetches = 0
    const adapter = createWechatModeration({ getWXContext: () => ({ APPID: 'synthetic-app' }) }, {
      appId: 'synthetic-app',
      appSecret: 'synthetic-credential',
      fetchResponse: async () => { fetches++ },
      ...options,
    })
    assert.equal(await adapter.check({ kind: 'post', content: '合成', openid: 'synthetic-openid' }), 'error')
    assert.equal(fetches, 0)
  }
})

test('stable token is shared across concurrent checks and a rejection retries with a new token', async () => {
  const appId = 'synthetic-app'
  let tokenRequests = 0
  const tokensUsed = []
  const adapter = createWechatModeration({ getWXContext: () => ({ APPID: appId }) }, {
    appId,
    appSecret: 'synthetic-credential',
    async fetchResponse(url) {
      const endpoint = new URL(url)
      if (endpoint.pathname === '/cgi-bin/stable_token') {
        const token = `token-${++tokenRequests}`
        await tick()
        return Response.json({ access_token: token, expires_in: 7200 })
      }
      const token = endpoint.searchParams.get('access_token')
      tokensUsed.push(token)
      return Response.json(tokensUsed.length === 3 ? { errcode: 42001 } : envelope())
    },
  })
  const input = { kind: 'post', content: '合成', openid: 'synthetic-openid' }
  assert.deepEqual(await Promise.all([adapter.check(input), adapter.check(input)]), ['pass', 'pass'])
  assert.equal(tokenRequests, 1)
  assert.equal(await adapter.check(input), 'pass')
  assert.equal(await adapter.check(input), 'pass')
  assert.deepEqual(tokensUsed, ['token-1', 'token-1', 'token-1', 'token-2', 'token-2'])
})

test('post-publication reports and admin moderation work during a moderation outage', async () => {
  const f = await fixture()
  f.setResponse(new Error('service unavailable'))
  assert.equal((await f.publish('createPost', postInput())).error.code, 'MODERATION_UNAVAILABLE')
  for (const [targetType, targetId] of [['post', f.post.id], ['comment', f.root.id]]) {
    const input = { targetType, targetId, reason: 'spam' }
    assert.deepEqual(data(await f.publish('reportContent', { ...input, detail: '不能落库的说明' })), { created: true, status: 'open', textIssue: 'MODERATION_UNAVAILABLE' })
    assert.deepEqual(data(await f.publish('reportContent', input)), { created: false, status: 'open' })
  }
  assert.equal((await f.publish('listReports')).error.code, 'FORBIDDEN')
  await grantAdmin(f)
  const queue = data(await f.publish('listReports', {}, 'openid-A'))
  for (const item of queue.items) {
    assert.equal(item.detail, '')
    const resolved = data(await f.publish('resolveReport', { reportId: item.id, action: 'hide', adminNote: '不能落库的备注' }, 'openid-A'))
    assert.equal(resolved.textIssue, 'MODERATION_UNAVAILABLE')
    assert.equal(resolved.status, 'resolved')
    assert.equal((await f.db.get('reports', item.id)).adminNote, '')
  }
  assert.equal(data(await f.publish('listReports', {}, 'openid-A')).items.length, 0)
  assert.equal((await f.db.get('posts', f.post.id)).visibility, 'hidden')
  assert.equal((await f.db.get('comments', f.root.id)).visibility, 'hidden')
  assert.equal((await f.db.get('posts', f.post.id)).commentCount, 0)
})

test('report details and admin notes store only approved text and duplicates cannot replace it', async () => {
  const f = await fixture()
  await grantAdmin(f)
  const post = { targetType: 'post', targetId: f.post.id, reason: 'privacy' }
  const comment = { targetType: 'comment', targetId: f.root.id, reason: 'privacy' }
  assert.deepEqual(data(await f.publish('reportContent', { ...post, detail: ' 合成说明 ', openid: 'forged' })), { created: true, status: 'open' })
  assert.equal(f.calls.at(-1).openid, 'openid-B')
  assert.equal(f.calls.at(-1).content, '合成说明')
  f.setResponse(envelope('risky'))
  assert.equal(data(await f.publish('reportContent', { ...comment, detail: '需拦截的文字' })).textIssue, 'CONTENT_REJECTED')
  assert.equal(data(await f.publish('reportContent', { ...post, detail: '替换说明' })).textIssue, 'ALREADY_HANDLED')
  const queue = data(await f.publish('listReports', {}, 'openid-A')).items
  const first = queue.find(row => row.targetType === 'post')
  const second = queue.find(row => row.targetType === 'comment')
  assert.equal(first.detail, '合成说明')
  assert.equal(second.detail, '')
  assert.equal(data(await f.publish('resolveReport', { reportId: first.id, action: 'dismiss', adminNote: '拒绝的备注' }, 'openid-A')).textIssue, 'CONTENT_REJECTED')
  f.setResponse(envelope())
  const resolved = data(await f.publish('resolveReport', { reportId: second.id, action: 'hide', adminNote: ' 合成备注 ', openid: 'forged' }, 'openid-A'))
  assert.equal(resolved.adminNote, '合成备注')
  assert.equal(resolved.textIssue, undefined)
  assert.equal(f.calls.at(-1).openid, 'openid-A')
  const retry = data(await f.publish('resolveReport', { reportId: second.id, action: 'hide', adminNote: '尝试覆盖' }, 'openid-A'))
  assert.equal(retry.textIssue, 'ALREADY_HANDLED')
  assert.equal(retry.adminNote, '合成备注')
})
