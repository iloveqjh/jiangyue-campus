const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { memoryDb } = require('../test-support/memory-db')

function ok(response) {
  assert.equal(response.ok, true, JSON.stringify(response))
  return response.data
}

async function fixture() {
  const db = memoryDb()
  let now = 1_800_000_000_000
  const options = { now: () => ++now, moderation: { check: async () => 'pass' } }
  const api = createApi(db, options)
  const call = (who, action, input = {}) => api({ action, input }, who)
  const users = {}
  for (const who of ['owner', 'sender', 'outsider'])
    users[who] = ok(await call(who, 'activateMyCommunityAccount', { confirm: true }))
  const post = ok(await call('owner', 'createPost', { category: 'dynamic', content: '合成权限边界帖子', clientRequestId: 'post' }))
  const send = () => call('sender', 'createPrivateComment', { postId: post.id, content: 'synthetic_private_boundary_body', clientRequestId: 'private', audience: 'private' })
  return { db, options, api, call, users, post, send }
}

test('same-millisecond public, isolated private and legacy participant rows paginate once in binary ID order', async () => {
  const f = await fixture()
  const privateComment = ok(await f.send())
  const row = await f.db.get('private_comments', privateComment.id)
  const at = row.createdAt
  await f.db.set('comments', 'comment_a', { ...row, _id: 'comment_a', audience: 'public', createdAt: at })
  await f.db.set('comments', 'comment_legacy_private', { ...row, _id: 'comment_legacy_private', createdAt: at })
  await f.db.set('comments', 'comment_unrelated_private', { ...row, _id: 'comment_unrelated_private', authorUserId: f.users.outsider.publicUserId, privateRecipientUserId: f.users.outsider.publicUserId, createdAt: at })
  for (const includePrivate of [false, true]) {
    const ids = []
    let cursor
    for (let page = 0; page < 6; page++) {
      const result = ok(await f.call('owner', 'listComments', { postId: f.post.id, limit: 1, cursor, includePrivate }))
      ids.push(...result.items.map(item => item.id))
      if (!result.hasMore)
        break
      assert.ok(result.cursor)
      cursor = result.cursor
    }
    assert.deepEqual(ids, includePrivate ? [privateComment.id, 'comment_legacy_private', 'comment_a'] : ['comment_a'])
    assert.equal(new Set(ids).size, ids.length)
  }
})

test('an explicitly absent optional private table keeps public reads usable without inventing private content', async () => {
  const f = await fixture()
  const comment = ok(await f.call('owner', 'createComment', { postId: f.post.id, content: '仍可读的公开内容', clientRequestId: 'public' }))
  const originalList = f.db.list
  f.db.list = async (table, ...args) => {
    if (table === 'private_comments')
      throw Object.assign(new Error('synthetic missing table'), { errCode: -502005 })
    return originalList(table, ...args)
  }
  assert.deepEqual(ok(await f.call('owner', 'listComments', { postId: f.post.id, includePrivate: true })).items.map(row => row.id), [comment.id])
  const originalGet = f.db.get
  f.db.get = async (table, ...args) => {
    if (table === 'private_comments')
      throw Object.assign(new Error('synthetic missing table'), { code: 'DATABASE_COLLECTION_NOT_EXIST' })
    return originalGet(table, ...args)
  }
  assert.equal((await f.call('owner', 'getComment', { commentId: 'private_comment_missing', includePrivate: true })).error.code, 'NOT_FOUND')
})

for (const code of ['DATABASE_PERMISSION_DENIED', 'SYNTHETIC_NETWORK_TIMEOUT']) {
  test(`a ${code} private read never becomes a successful public-only fallback`, async () => {
    const f = await fixture()
    ok(await f.send())
    const originalList = f.db.list
    f.db.list = async (table, ...args) => {
      if (table === 'private_comments')
        throw Object.assign(new Error('synthetic private query failure'), { code })
      return originalList(table, ...args)
    }
    const response = await f.call('owner', 'listComments', { postId: f.post.id, includePrivate: true })
    assert.equal(response.ok, false)
    assert.equal('data' in response, false)
    assert.equal(JSON.stringify(response).includes('synthetic_private_boundary_body'), false)
    assert.equal((await f.call('owner', 'listComments', { postId: f.post.id })).ok, true)
  })
}

for (const decision of ['review', 'risky', 'unavailable', 'throw']) {
  test(`the new private action keeps ${decision} moderation failure atomic`, async () => {
    const f = await fixture()
    const api = createApi(f.db, { ...f.options, moderation: { check: async () => {
      if (decision === 'throw')
        throw new Error('synthetic provider transport failure')
      return decision
    } } })
    const result = await api({ action: 'createPrivateComment', input: { postId: f.post.id, content: 'synthetic_must_not_persist', audience: 'private', clientRequestId: 'rejected-private' } }, 'sender')
    assert.equal(result.ok, false)
    assert.equal(result.error.code, ['review', 'risky'].includes(decision) ? 'CONTENT_REJECTED' : 'MODERATION_UNAVAILABLE')
    assert.equal(f.db.collections.get('private_comments')?.size || 0, 0)
    assert.equal(f.db.collections.get('comments')?.size || 0, 0)
    assert.equal((await f.db.get('posts', f.post.id)).commentCount, 0)
    for (const table of ['notifications', 'requests'])
      assert.equal(JSON.stringify([...(f.db.collections.get(table)?.values() || [])]).includes('synthetic_must_not_persist'), false)
  })
}
