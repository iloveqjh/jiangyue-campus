const assert = require('node:assert/strict')
const test = require('node:test')
const { setImmediate: tick } = require('node:timers/promises')
const { createApi } = require('../lib/api')
const { clean, hash, postInput } = require('../lib/validation')
const { memoryDb } = require('../test-support/memory-db')

function data(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}
async function fixture() {
  const db = memoryDb()
  let now = 1_800_000_000_000
  let checks = 0
  const api = createApi(db, { now: () => ++now, moderation: { check: async () => {
    checks++
    return 'pass'
  } } })
  const call = (action, input = {}, openid = 'author') => api({ action, input }, openid)
  const author = data(await call('activateMyCommunityAccount', { confirm: true }))
  data(await call('activateMyCommunityAccount', { confirm: true }, 'reader'))
  const post = data(await call('createPost', { category: 'help', content: '原需求', clientRequestId: 'main' }))
  return { db, api, call, post, author, checks: () => checks, advance: () => {
    now += 30 * 24 * 60 * 60 * 1000
  } }
}

test('old authors can update moderated text without changing category, chronology, or leaking bounded audit', async () => {
  const f = await fixture()
  f.advance()
  const before = await f.db.get('posts', f.post.id)
  assert.equal((await f.call('updatePost', { postId: f.post.id, category: 'dynamic', content: '转换类型', expectedRevision: 0 })).error.code, 'CONFLICT')
  assert.equal((await f.call('updatePost', { postId: f.post.id, category: 'help', content: '越权', expectedRevision: 0 }, 'reader')).error.code, 'FORBIDDEN')
  assert.equal(f.checks(), 1, 'invalid edit must not reach external moderation')
  for (let index = 0; index < 23; index++) {
    const updated = data(await f.call('updatePost', { postId: f.post.id, category: 'help', content: `需求补充 ${index}`, expectedRevision: index }))
    assert.equal(updated.createdAt, f.post.createdAt)
    assert.equal('editHistory' in updated, false)
    assert.equal(updated.editRevision, index + 1)
  }
  const row = await f.db.get('posts', f.post.id)
  assert.equal(row.createdAt, before.createdAt)
  assert.equal(row.editRevision, 23)
  assert.equal(row.editHistory.length, 20)
  assert.equal(row.editHistory.at(-1).previous.content, '需求补充 21')
  assert.equal(row.editHistory.at(-1).editorUserId, f.author.publicUserId)
  assert.equal(data(await f.call('listPosts')).items[0].content, '需求补充 22')
})

test('unknown categories reject before moderation while historical retries and edits remain supported', async () => {
  const f = await fixture()
  const before = f.checks()
  assert.equal((await f.call('createPost', { category: 'unknown', content: '不支持的类型', clientRequestId: 'unknown-category' })).error.code, 'INVALID_INPUT')
  assert.equal(f.checks(), before)
  assert.equal((await f.db.get('posts', f.post.id)).category, 'help')
  const intent = postInput({ category: 'activity', content: '历史活动', location: '原地点', eventTime: '今晚' })
  const row = await f.db.get('posts', f.post.id)
  await f.db.set('posts', row._id, { ...row, ...intent, progressStatus: 'upcoming' })
  const key = `req_${hash(f.author.publicUserId, 'post', 'historical')}`
  await f.db.set('requests', key, { ownerUserId: f.author.publicUserId, kind: 'post', digest: hash(clean(intent)), result: row._id, createdAt: row.createdAt })
  assert.equal(data(await f.call('createPost', { ...intent, clientRequestId: 'historical' })).id, row._id)
  const updated = data(await f.call('updatePost', { ...intent, postId: row._id, content: '历史活动已改期', location: '修改地点', expectedRevision: 0 }))
  assert.equal(updated.location, '修改地点')
  assert.equal(updated.createdAt, f.post.createdAt)
  await f.db.set('posts', row._id, { ...await f.db.get('posts', row._id), visibility: 'hidden' })
  const unavailable = await f.call('createPost', { ...intent, clientRequestId: 'historical' })
  assert.equal(unavailable.error.code, 'POST_HIDDEN')
  assert.equal('data' in unavailable, false)
})

test('closed, resolved, cancelled and ended states stay distinct, reversible, and author-owned', async () => {
  const f = await fixture()
  for (const status of ['resolved', 'pending', 'closed', 'pending']) {
    const updated = data(await f.call('setPostStatus', { postId: f.post.id, status }))
    assert.equal(updated.progressStatus, status)
    assert.equal(updated.createdAt, f.post.createdAt)
  }
  assert.equal((await f.call('setPostStatus', { postId: f.post.id, status: 'resolved' }, 'reader')).error.code, 'FORBIDDEN')
  assert.equal((await f.call('setPostStatus', { postId: f.post.id, status: 'ended' })).error.code, 'INVALID_INPUT')
  const row = await f.db.get('posts', f.post.id)
  await f.db.set('posts', row._id, { ...row, category: 'activity', progressStatus: 'upcoming' })
  for (const status of ['cancelled', 'upcoming', 'ended', 'upcoming'])
    assert.equal(data(await f.call('setPostStatus', { postId: row._id, status })).progressStatus, status)
  await f.db.set('posts', row._id, { ...await f.db.get('posts', row._id), category: 'dynamic', progressStatus: undefined })
  assert.equal((await f.call('setPostStatus', { postId: row._id, status: 'resolved' })).error.code, 'INVALID_INPUT')
})

test('concurrent moderation completions cannot overwrite a newer accepted edit', async () => {
  const f = await fixture()
  const completions = []
  const api = createApi(f.db, { moderation: { check: () => new Promise(resolve => completions.push(resolve)) } })
  const edit = content => api({ action: 'updatePost', input: { postId: f.post.id, category: 'help', content, expectedRevision: 0 } }, 'author')
  const slow = edit('较早草稿')
  const fast = edit('后来的有效修改')
  await tick()
  assert.equal(completions.length, 2)
  completions[1]('pass')
  assert.equal(data(await fast).content, '后来的有效修改')
  completions[0]('pass')
  assert.equal((await slow).error.code, 'CONFLICT')
  const row = await f.db.get('posts', f.post.id)
  assert.equal(row.content, '后来的有效修改')
  assert.equal(row.editHistory.length, 1)
})

test('an old same-author client version conflicts before moderation and cannot overwrite saved text', async () => {
  const f = await fixture()
  const openedA = data(await f.call('getPost', { postId: f.post.id }))
  const openedB = data(await f.call('getPost', { postId: f.post.id }))
  assert.equal(openedA.editRevision, 0, 'legacy storage without a revision reads as zero')
  const savedB = data(await f.call('updatePost', { postId: f.post.id, category: 'help', content: 'B已保存的正文', expectedRevision: openedB.editRevision }))
  assert.equal(savedB.editRevision, 1)
  const checks = f.checks()
  assert.equal((await f.call('updatePost', { postId: f.post.id, category: 'help', content: '旧A窗口的正文', expectedRevision: openedA.editRevision })).error.code, 'CONFLICT')
  for (const expectedRevision of [undefined, -1, 1.5, Number.MAX_SAFE_INTEGER])
    assert.equal((await f.call('updatePost', { postId: f.post.id, category: 'help', content: '不能绕过版本', expectedRevision })).error.code, 'INVALID_INPUT')
  assert.equal(f.checks(), checks, 'stale and invalid forms must not trigger an external check')
  assert.equal(data(await f.call('getPost', { postId: f.post.id })).content, savedB.content)
  assert.equal((await f.db.get('posts', f.post.id)).editHistory.length, 1)
})

test('deletion and hiding during a pending edit remain terminal to that request', async () => {
  for (const visibility of ['hidden', 'deleted']) {
    const f = await fixture()
    let finish
    const api = createApi(f.db, { moderation: { check: () => new Promise((resolve) => {
      finish = resolve
    }) } })
    const pending = api({ action: 'updatePost', input: { postId: f.post.id, category: 'help', content: '迟到的编辑', expectedRevision: 0 } }, 'author')
    await tick()
    const row = await f.db.get('posts', f.post.id)
    await f.db.set('posts', f.post.id, { ...row, visibility })
    finish('pass')
    assert.equal((await pending).error.code, 'NOT_FOUND')
    const saved = await f.db.get('posts', f.post.id)
    assert.equal(saved.content, f.post.content)
    assert.equal(saved.visibility, visibility)
    assert.equal(saved.editRevision, undefined)
  }
})

test('exact comment reads bypass paging while parent visibility protects lookup, reports, notices and retries', async () => {
  const f = await fixture()
  const comments = []
  for (let index = 0; index < 4; index++)
    data(await f.call('activateMyCommunityAccount', { confirm: true }, `reader-${index}`))
  for (let index = 0; index < 21; index++)
    comments.push(data(await f.call('createComment', { postId: f.post.id, content: `对应回应 ${index}`, clientRequestId: `comment-${index}` }, `reader-${index % 4}`)))
  const first = data(await f.call('listComments', { postId: f.post.id }))
  const oldest = comments[0]
  const last = comments.at(-1)
  assert.deepEqual(first.items.map(item => item.id), comments.slice(1).reverse().map(item => item.id))
  assert.equal(data(await f.call('getComment', { commentId: oldest.id })).content, '对应回应 0')
  const row = await f.db.get('posts', f.post.id)
  await f.db.set('posts', row._id, { ...row, visibility: 'hidden' })
  assert.equal((await f.call('getComment', { commentId: last.id })).error.code, 'POST_HIDDEN')
  assert.equal((await f.call('reportContent', { targetType: 'comment', targetId: last.id, reason: 'spam' })).error.code, 'NOT_FOUND')
  assert.equal((await f.call('createComment', { postId: f.post.id, content: '对应回应 20', clientRequestId: 'comment-20' }, 'reader-0')).error.code, 'POST_HIDDEN')
  for (const notice of data(await f.call('listNotifications')).items) {
    assert.equal(notice.preview, '原评论已不可见')
    assert.equal(notice.postPreview, '原内容已不可见')
    assert.equal(notice.targetUnavailable, true)
  }
  await f.db.set('posts', row._id, row)
  data(await f.call('deleteComment', { commentId: last.id }, 'reader-0'))
  const tombstone = data(await f.call('getComment', { commentId: last.id }))
  assert.equal(tombstone.unavailable, true)
  assert.equal(tombstone.content, '该评论已不可见')
  assert.equal((await f.call('createComment', { postId: f.post.id, content: '对应回应 20', clientRequestId: 'comment-20' }, 'reader-0')).error.code, 'NOT_FOUND')
  data(await f.call('deletePost', { postId: f.post.id }))
  assert.equal((await f.call('getPost', { postId: f.post.id })).error.code, 'POST_DELETED')
  assert.equal((await f.call('getPost', { postId: 'missing' })).error.code, 'NOT_FOUND')
  const deletedRetry = await f.call('createPost', { category: 'help', content: '原需求', clientRequestId: 'main' })
  assert.equal(deletedRetry.error.code, 'POST_DELETED')
})
