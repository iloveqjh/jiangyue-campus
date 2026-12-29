const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const test = require('node:test')
const { setImmediate: tick } = require('node:timers/promises')
const { createApi } = require('../lib/api')
const { userKey } = require('../lib/auth')
const { memoryDb } = require('../test-support/memory-db')

function data(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}
async function fixture() {
  const db = memoryDb()
  let now = 1_800_000_000_000
  let moderate = async () => 'pass'
  const api = createApi(db, { now: () => now, feedEnabled: true, feedKey: 'synthetic-feed-key-not-used-in-production', lifecycleEnabled: true, trashRetentionMs: 100, moderation: { check: input => moderate(input) } })
  const call = (action, input = {}, user = 'author') => api({ action, input }, user)
  const actors = {}
  for (const name of ['author', 'admin', 'reader', 'inactive']) {
    data(await call('activateMyCommunityAccount', { confirm: true }, name))
    actors[name] = await db.get('users', userKey(name))
  }
  await db.set('users', actors.admin._id, { ...actors.admin, role: 'admin' })
  async function post(id, overrides = {}, name = 'author') {
    const actor = actors[name]
    await db.set('posts', id, { category: 'dynamic', visibility: 'active', content: '合成校园分享', createdAt: now, updatedAt: now, commentCount: 0, author: { publicUserId: actor.publicUserId, displayName: '合成作者' }, authorUserId: actor.publicUserId, ...overrides })
  }
  const change = (postId, action, expectedRevision, user = 'author', extra = {}) => call('changePostLifecycle', { postId, action, expectedRevision, clientRequestId: `${postId}-${action}-${expectedRevision}`, ...extra }, user)
  return { db, call, post, change, clock: () => now, advance: delta => (now += delta), setModeration: check => (moderate = check) }
}

test('both revision fences batch pin and scope lookups and tolerate unordered results', async () => {
  const f = await fixture()
  await f.post('pin-me')
  await f.post('regular')
  data(await f.change('pin-me', 'pin', 0, 'admin'))
  const { getMany } = f.db
  const revisions = []
  f.db.getMany = async (name, ids, fields) => {
    if (ids.some(id => id.startsWith('_feed_scope_')))
      revisions.push(ids)
    return (await getMany(name, ids, fields)).reverse()
  }
  const result = data(await f.call('listFeedV2', {}, 'reader'))
  assert.deepEqual(result.pinned.map(row => row.id), ['pin-me'])
  assert.deepEqual(result.items.map(row => row.id), ['regular'])
  assert.equal(revisions.length, 2)
  assert.ok(revisions.every(ids => ids.length === 2 && ids.includes('_community_feed_v2')))
  revisions.length = 0
  data(await f.call('listFeedV2', { view: 'history' }, 'reader'))
  assert.deepEqual(revisions.map(ids => ids.length), [1, 1])
})

test('ordinary and pinned media are read once at confirmation, never during a probe', async () => {
  const f = await fixture()
  const media = [{ id: 'photo', mime: 'image/jpeg', width: 960, height: 720 }]
  await f.post('regular', { media })
  await f.post('featured', { media })
  data(await f.change('featured', 'pin', 0, 'admin'))
  const reads = []
  for (const method of ['feedPosts', 'getMany']) {
    const original = f.db[method]
    f.db[method] = async (...args) => {
      const rows = await original(...args)
      reads.push(...rows.filter(row => row.media).map(row => row._id))
      return rows
    }
  }
  const result = data(await f.call('listFeedV2'))
  assert.deepEqual(result.items[0].media, media)
  assert.deepEqual(result.pinned[0].media, media)
  assert.deepEqual(reads.sort(), ['featured', 'regular'])
  reads.length = 0
  assert.deepEqual(data(await f.call('probeFeedV2', { query: {}, headToken: result.headToken })), { hasNew: false })
  assert.deepEqual(reads, [])
})

test('Feed v2 bounds same-time keys, rejects tampering and scope reuse, and probes without exposing rows', async () => {
  const f = await fixture()
  for (const id of ['b', 'a', 'Z', '_', 'd'])
    await f.post(id)
  const query = { limit: 2 }
  const first = data(await f.call('listFeedV2', query))
  assert.deepEqual(first.items.map(post => post.id), ['d', 'b'])
  assert.deepEqual(data(await f.call('probeFeedV2', { query, headToken: first.headToken })), { hasNew: false })
  await f.post('c') // Same millisecond, inserted into the scanned prefix.
  assert.deepEqual(data(await f.call('probeFeedV2', { query, headToken: first.headToken })), { hasNew: true })
  f.advance(1)
  await f.post('newer')
  const second = data(await f.call('listFeedV2', { ...query, cursor: first.cursor }))
  assert.deepEqual(second.items.map(post => post.id), ['a', '_'])
  assert.equal(second.pinned, undefined)
  assert.deepEqual(data(await f.call('listFeedV2', { ...query, cursor: second.cursor })).items.map(post => post.id), ['Z'])
  const altered = `${first.cursor.slice(0, 8)}${first.cursor[8] === 'a' ? 'b' : 'a'}${first.cursor.slice(9)}`
  for (const [input, actor] of [[{ cursor: altered }, 'author'], [{ cursor: first.cursor, view: 'history' }, 'author'], [{ cursor: first.cursor }, 'reader']])
    assert.equal((await f.call('listFeedV2', { ...query, ...input }, actor)).error.code, 'CONFLICT')
  f.advance(900000)
  assert.equal((await f.call('listFeedV2', { ...query, cursor: first.cursor })).error.code, 'CONFLICT')
})

test('bounded scans advance across unreadable rows without leaking their IDs or silently ending', async () => {
  const f = await fixture()
  const scanned = []
  const queryPosts = f.db.feedPosts
  f.db.feedPosts = async (...args) => {
    scanned.push(args[1].limit)
    return queryPosts(...args)
  }
  data(await f.call('startOwnDataDeletion', { confirm: true }, 'inactive'))
  await f.post('readable', { createdAt: f.clock() - 1000 })
  for (let i = 0; i < 82; i++)
    await f.post(`inactive_${i}`, { content: '不可读合成正文' }, 'inactive')
  const first = data(await f.call('listFeedV2', { limit: 1 }))
  assert.deepEqual(first.items, [])
  assert.equal(first.hasMore, true)
  assert.deepEqual(scanned, [2, 24, 24, 24])
  assert.ok(first.cursor.startsWith('2.'))
  assert.doesNotMatch(Buffer.from(first.cursor.slice(2), 'base64url').toString(), /inactive_|不可读/)
  const second = data(await f.call('listFeedV2', { limit: 1, cursor: first.cursor }))
  assert.deepEqual(second.items.map(post => post.id), ['readable'])
  assert.equal(second.hasMore, false)
})

test('legacy feed continues after revoked rows and disabling A never restores access', async () => {
  const f = await fixture()
  await f.post('active-oldest', { createdAt: f.clock() - 2 }, 'reader')
  await f.post('active-older', { createdAt: f.clock() - 1 }, 'reader')
  for (let index = 0; index < 9; index++)
    await f.post(`revoked-${index}`, { content: '已撤回的合成正文' }, 'inactive')
  data(await f.call('startOwnDataDeletion', { confirm: true }, 'inactive'))
  const fallback = createApi(f.db, { feedEnabled: false, lifecycleEnabled: false })
  for (const call of [f.call, (action, input, user) => fallback({ action, input }, user)]) {
    const first = data(await call('listPosts', { limit: 1 }, 'reader'))
    assert.deepEqual(first.items, [])
    assert.equal(first.hasMore, true)
    const second = data(await call('listPosts', { limit: 1, cursor: first.cursor }, 'reader'))
    assert.deepEqual(second.items.map(post => post.id), ['active-older'])
    assert.equal(second.hasMore, true)
    const third = data(await call('listPosts', { limit: 1, cursor: second.cursor }, 'reader'))
    assert.deepEqual(third.items.map(post => post.id), ['active-oldest'])
    assert.equal(third.hasMore, false)
    assert.equal((await call('getPost', { postId: 'revoked-0' }, 'reader')).error.code, 'NOT_FOUND')
    assert.equal((await call('listComments', { postId: 'revoked-0' }, 'reader')).error.code, 'NOT_FOUND')
  }
})

test('legacy feed confirms authors again when revocation completes during the scan', async () => {
  const f = await fixture()
  await f.post('withdrawn', {}, 'inactive')
  await f.post('another', {}, 'reader')
  const readerId = (await f.db.get('users', userKey('reader'))).publicUserId
  let start
  let resume
  const started = new Promise((resolve) => {
    start = resolve
  })
  const gate = new Promise((resolve) => {
    resume = resolve
  })
  const lookup = f.db.accountsByPublicIds
  f.db.accountsByPublicIds = async (ids, limit) => {
    const rows = await lookup(ids, limit)
    if (ids.includes(readerId)) {
      start()
      await gate
    }
    return rows
  }
  const pending = f.call('listPosts', {}, 'reader')
  try {
    await started
    data(await f.call('startOwnDataDeletion', { confirm: true }, 'inactive'))
  }
  finally { resume() }
  assert.deepEqual(data(await pending).items.map(post => post.id), ['another'])
})

test('a full page shares one account lookup per visibility pass and preserves ambiguous account rejection', async () => {
  const f = await fixture()
  const batchSizes = []
  const lookup = f.db.accountsByPublicIds
  f.db.accountsByPublicIds = async (ids, limit) => {
    batchSizes.push(ids.length)
    return lookup(ids, limit)
  }
  for (let i = 0; i < 20; i++) {
    const id = `synthetic_author_${i}`
    await f.db.set('users', `account_${i}`, { publicUserId: id, createdAt: f.clock() })
    await f.post(`post_${i}`, { authorUserId: id, author: { publicUserId: id, displayName: '合成作者' } })
  }
  assert.equal(data(await f.call('listFeedV2', { limit: 20 })).items.length, 20)
  assert.deepEqual(batchSizes, [20, 20])
  // One extra matching row within the first batch must hide its public identity.
  await f.db.set('users', 'first_duplicate', { publicUserId: 'synthetic_author_0', createdAt: f.clock() })
  const sparse = data(await f.call('listPosts', { limit: 20 }))
  assert.equal(sparse.items.length, 19)
  assert.ok(!sparse.items.some(item => item.id === 'post_0'))
  // A saturated response is insufficient to establish uniqueness, even for
  // an apparently unique account whose second row could be just off the end.
  for (let i = 0; i < 40; i++)
    await f.db.set('users', `duplicate_${i}`, { publicUserId: 'synthetic_author_0', createdAt: f.clock() })
  await f.db.set('users', 'trailing_duplicate', { publicUserId: 'synthetic_author_1', createdAt: f.clock() })
  const saturated = data(await f.call('listFeedV2', { limit: 20 }))
  assert.equal(saturated.items.length, 18)
  assert.ok(!saturated.items.some(item => ['post_0', 'post_1'].includes(item.id)))
})

test('pins are scoped, capped transactionally and removed at expiry; an old page restarts', async () => {
  const f = await fixture()
  const context = { type: 'course', id: 'course:数学', title: '数学' }
  for (const id of ['a', 'b', 'c', 'd', 'e'])
    await f.post(id, id === 'a' ? { context } : {})
  assert.equal((await f.change('a', 'pin', 0)).error.code, 'FORBIDDEN')
  const pinUntil = new Date(f.clock() + 10).toISOString()
  data(await f.change('a', 'pin', 0, 'admin', { pinUntil }))
  const others = await Promise.all(['b', 'c', 'd'].map(id => f.change(id, 'pin', 0, 'admin')))
  assert.equal(others.filter(result => result.ok).length, 2)
  assert.equal(others.find(result => !result.ok).error.code, 'CONFLICT')
  const query = { limit: 1 }
  const first = data(await f.call('listFeedV2', query))
  assert.equal(first.pinned.length, 3)
  assert.ok(!first.pinned.some(post => post.id === first.items[0].id))
  assert.deepEqual(data(await f.call('listFeedV2', { contextType: context.type, contextId: context.id })).pinned.map(post => post.id), ['a'])
  f.advance(10)
  assert.equal((await f.call('listFeedV2', { ...query, cursor: first.cursor })).error.code, 'CONFLICT')
  assert.deepEqual(data(await f.call('probeFeedV2', { query, headToken: first.headToken })), { hasNew: true })
  const refreshed = data(await f.call('listFeedV2', { ...query, limit: 50 }))
  assert.equal(refreshed.pinned.length, 2)
  assert.equal(refreshed.items.at(-1).id, 'a')
  const pinned = refreshed.pinned[0]
  data(await f.call('moderateContent', { targetId: pinned.id, targetType: 'post', visibility: 'hidden' }, 'admin'))
  assert.ok(!data(await f.call('listFeedV2')).pinned.some(post => post.id === pinned.id))
})

test('archive remains readable by the legacy endpoint, read-only, and separate from task state', async () => {
  const f = await fixture()
  await f.post('archive')
  await f.post('ordinary', { createdAt: f.clock() - 100000 })
  await f.post('activity', { category: 'activity', progressStatus: 'ended' })
  const archived = data(await f.change('archive', 'archive', 0))
  assert.ok(archived.post.feedMeta.archivedAt)
  assert.equal((await f.change('archive', 'pin', 1, 'admin')).error.code, 'CONFLICT')
  assert.deepEqual(data(await f.call('listFeedV2')).items.map(post => post.id), ['ordinary'])
  assert.deepEqual(data(await f.call('listFeedV2', { view: 'history' })).items.map(post => post.id), ['archive', 'activity'])
  assert.equal(data(await f.call('listPosts')).items.length, 3)
  assert.equal(data(await f.call('getPost', { postId: 'archive' })).id, 'archive')
  assert.equal((await f.call('createComment', { postId: 'archive', content: '回复', clientRequestId: 'reply' }, 'reader')).error.code, 'CONFLICT')
  assert.equal(data(await f.change('archive', 'unarchive', 1)).post.createdAt, archived.post.createdAt)
})

test('trash blocks legacy readers and admin restoration, keeps private edges, and accepts permanent erasure', async () => {
  const f = await fixture()
  await f.post('trash')
  const privateReply = data(await f.call('createPrivateComment', { postId: 'trash', content: '私密合成评论', audience: 'private', clientRequestId: 'private' }, 'reader'))
  data(await f.call('reportContent', { targetType: 'comment', targetId: privateReply.id, reason: 'privacy' }))
  data(await f.change('trash', 'pin', 0, 'admin'))
  const trash = data(await f.change('trash', 'trash', 1))
  assert.deepEqual(trash, { revision: 2 })
  assert.deepEqual(data(await f.change('trash', 'trash', 1)), trash)
  assert.equal((await f.change('trash', 'restore', 2, 'reader')).error.code, 'NOT_FOUND')
  assert.equal((await f.call('getPost', { postId: 'trash' })).error.code, 'POST_HIDDEN')
  assert.equal((await f.call('listComments', { postId: 'trash' }, 'reader')).error.code, 'NOT_FOUND')
  assert.deepEqual(data(await f.call('listPosts')).items, [])
  const adminReports = data(await f.call('listReports', {}, 'admin'))
  assert.doesNotMatch(JSON.stringify(adminReports), /私密合成评论/)
  assert.equal(adminReports.items[0].target.visibility, 'hidden')
  assert.equal((await f.call('moderateContent', { targetType: 'post', targetId: 'trash', visibility: 'active' }, 'admin')).error.code, 'CONFLICT')
  const restored = data(await f.change('trash', 'restore', 2))
  assert.equal(restored.post.feedMeta, undefined)
  assert.equal(data(await f.call('listComments', { postId: 'trash', includePrivate: true })).items[0].content, '私密合成评论')
  assert.deepEqual(data(await f.call('listComments', { postId: 'trash' }, 'admin')).items, [])
  data(await f.change('trash', 'trash', 3))
  f.advance(100)
  assert.equal((await f.change('trash', 'restore', 4)).error.code, 'CONFLICT')
  data(await f.call('deletePost', { postId: 'trash' }))
  assert.equal((await f.call('getPost', { postId: 'trash' })).error.code, 'POST_DELETED')
  assert.equal((await f.db.get('posts', 'trash')).content, '')
  assert.equal((await f.change('trash', 'restore', 4)).error.code, 'NOT_FOUND')
})

test('admin hide and account erasure fence an author restore already under moderation', async () => {
  for (const erase of [false, true]) {
    const f = await fixture()
    await f.post('race')
    data(await f.change('race', 'trash', 0))
    let finish
    f.setModeration(() => new Promise(resolve => (finish = resolve)))
    const restore = f.change('race', 'restore', 1)
    await tick()
    assert.equal(typeof finish, 'function')
    if (erase) {
      data(await f.call('startOwnDataDeletion', { confirm: true }))
      let status
      do {
        status = data(await f.call('processOwnDataDeletion'))
      } while (status.hasMore)
    }
    else {
      data(await f.call('moderateContent', { targetType: 'post', targetId: 'race', visibility: 'hidden' }, 'admin'))
    }
    finish('pass')
    assert.equal((await restore).ok, false)
    assert.deepEqual(data(await f.call('listPosts', {}, 'reader')).items, [])
    assert.equal((await f.db.get('posts', 'race')).visibility, erase ? 'deleted' : 'trashed')
  }
})

test('default cloud gates reject new actions without changing legacy reads', async () => {
  const f = await fixture()
  await f.post('legacy')
  const api = createApi(f.db, { feedEnabled: false, lifecycleEnabled: false })
  assert.equal((await api({ action: 'listFeedV2' }, 'author')).error.code, 'FORBIDDEN')
  assert.equal((await api({ action: 'changePostLifecycle' }, 'author')).error.code, 'FORBIDDEN')
  assert.equal(data(await api({ action: 'listPosts' }, 'author')).items[0].id, 'legacy')
})

test('review A01: lifecycle invalidation is scoped and author mutations are rate limited', async () => {
  const f = await fixture()
  await f.post('own')
  await f.post('help-a', { category: 'help', progressStatus: 'pending' })
  await f.post('help-b', { category: 'help', progressStatus: 'pending' })
  for (let revision = 0; revision < 20; revision++) {
    const query = { category: 'help', limit: 1 }
    const first = data(await f.call('listFeedV2', query, 'reader'))
    data(await f.change('own', revision % 2 ? 'unarchive' : 'archive', revision))
    assert.equal(data(await f.call('listFeedV2', { ...query, cursor: first.cursor }, 'reader')).items.length, 1)
  }
  assert.equal((await f.change('own', 'archive', 20)).error.code, 'RATE_LIMITED')
})
test('review A02: author trash is not an old administrator hide; contradictory rows fail closed', async () => {
  const f = await fixture()
  await f.post('downgrade')
  data(await f.change('downgrade', 'trash', 0))
  const row = await f.db.get('posts', 'downgrade')
  assert.equal(row.visibility, 'trashed')
  assert.ok(!['active', 'hidden'].includes(row.visibility), 'historical administrator handler rejects this state')
  await f.db.set('posts', row._id, { ...row, visibility: 'active' })
  assert.equal((await f.call('getPost', { postId: row._id }, 'reader')).error.code, 'POST_HIDDEN')
  const feed = data(await f.call('listFeedV2', {}, 'reader'))
  assert.deepEqual(feed.items, [])
})
test('review A05: hiding ordinary content invalidates a previously issued head token', async () => {
  const f = await fixture()
  await f.post('hide-me')
  const first = data(await f.call('listFeedV2', {}, 'reader'))
  data(await f.call('moderateContent', { targetType: 'post', targetId: 'hide-me', visibility: 'hidden' }, 'admin'))
  assert.equal((await f.call('probeFeedV2', { query: {}, headToken: first.headToken }, 'reader')).error.code, 'CONFLICT')
})
test('review A06: pinned rows participate in the same final row recheck as ordinary content', async () => {
  const f = await fixture()
  await f.post('pin-me')
  await f.post('regular')
  data(await f.change('pin-me', 'pin', 0, 'admin'))
  const getMany = f.db.getMany.bind(f.db)
  let fired = false
  f.db.getMany = async (collection, ids) => {
    if (!fired && collection === 'posts' && ids.includes('regular')) {
      fired = true
      data(await f.call('moderateContent', { targetType: 'post', targetId: 'pin-me', visibility: 'hidden' }, 'admin'))
    }
    return getMany(collection, ids)
  }
  const result = await f.call('listFeedV2', {}, 'reader')
  assert.equal(fired, true)
  assert.equal(result.error.code, 'CONFLICT')
  assert.doesNotMatch(JSON.stringify(result), /合成校园分享/)
})

test('confirmed post deletion rejects the wrong state, restoration and re-trash inside the transaction', async () => {
  const f = await fixture()
  const postId = 'guarded'
  await f.post(postId)
  const remove = (expected, user) => f.call('deletePostIfCurrent', { postId, expected }, user)
  const original = { source: 'detail', lifecycleRevision: 0, editRevision: 0, status: null }
  for (const expected of [undefined, {}, { ...original, editRevision: -1 }, { source: 'trash' }, { source: 'unknown', lifecycleRevision: 0 }])
    assert.equal((await remove(expected)).error.code, 'INVALID_INPUT')
  assert.equal((await remove(original, 'reader')).error.code, 'FORBIDDEN')
  assert.equal((await remove({ source: 'trash', lifecycleRevision: 0 })).error.code, 'CONFLICT')
  data(await f.change(postId, 'trash', 0))
  const trash = { source: 'trash', lifecycleRevision: 1 }
  assert.equal((await remove({ ...original, lifecycleRevision: 1 })).error.code, 'CONFLICT')
  assert.equal((await remove(trash, 'admin')).error.code, 'FORBIDDEN')
  data(await f.change(postId, 'restore', 1))
  const restored = await f.db.get('posts', postId)
  assert.equal((await remove(trash)).error.code, 'CONFLICT')
  assert.equal((await f.call('deletePost', { postId })).error.code, 'CONFLICT')
  assert.deepEqual(await f.db.get('posts', postId), restored)
  data(await f.change(postId, 'trash', 2))
  const again = await f.db.get('posts', postId)
  assert.equal((await remove(trash)).error.code, 'CONFLICT')
  assert.deepEqual(await f.db.get('posts', postId), again)
  f.advance(100)
  const fresh = { source: 'trash', lifecycleRevision: 3 }
  assert.equal(data(await remove(fresh)), null)
  const deleted = await f.db.get('posts', postId)
  assert.equal(deleted.contentErased, true)
  assert.equal(data(await remove(fresh)), null)
  assert.deepEqual(await f.db.get('posts', postId), deleted)
  assert.equal((await remove(fresh, 'reader')).error.code, 'FORBIDDEN')
})

test('legacy cleanup resumes only authorized tombstones and never erases a living post', async () => {
  const f = await fixture()
  const id = 'author-content'
  const clean = actor => f.call('continueContentDeletion', { kind: 'post', id }, actor)
  await f.post(id)
  assert.equal(data(await clean()), false)
  data(await f.change(id, 'trash', 0))
  const original = await f.db.get('posts', id)
  assert.equal(data(await clean()), false)
  assert.equal((await clean('reader')).error.code, 'FORBIDDEN')
  assert.deepEqual(await f.db.get('posts', id), original)
  await f.db.set('posts', id, { ...original, visibility: 'hidden', moderationRevision: 1 })
  assert.equal(data(await f.call('deletePostIfCurrent', { postId: id, expected: { source: 'trash', lifecycleRevision: 1 } })), null)
  assert.equal(data(await clean()), true)
  assert.equal((await clean('reader')).error.code, 'FORBIDDEN')
})

test('permanent deletion wins when restoration moderation finishes late', async () => {
  const f = await fixture()
  const postId = 'late-restore'
  await f.post(postId)
  data(await f.change(postId, 'trash', 0))
  const slow = Promise.withResolvers()
  f.setModeration(() => slow.promise)
  const old = f.change(postId, 'restore', 1)
  await tick()
  const removing = await f.call('deletePostIfCurrent', { postId, expected: { source: 'trash', lifecycleRevision: 1 } })
  slow.resolve('pass')
  assert.equal(data(removing), null)
  assert.equal((await old).error.code, 'NOT_FOUND')
  assert.equal((await f.db.get('posts', postId)).content, '')
})

test('a restore between request arrival and the delete transaction invalidates the original decision', async () => {
  const f = await fixture()
  const postId = 'before-write'
  await f.post(postId)
  data(await f.change(postId, 'trash', 0))
  const transaction = f.db.transaction
  f.db.transaction = async (commit) => {
    f.db.transaction = transaction
    data(await f.change(postId, 'restore', 1))
    return transaction(commit)
  }
  const deletion = await f.call('deletePostIfCurrent', { postId, expected: { source: 'trash', lifecycleRevision: 1 } })
  assert.equal(deletion.error.code, 'CONFLICT')
  assert.equal(data(await f.call('getPost', { postId })).lifecycleRevision, 2)
})

test('a matching delete decision does not bypass active task protection', async () => {
  const f = await fixture()
  const postId = 'busy-task'
  await f.post(postId, { category: 'task', progressStatus: 'open' })
  for (const status of ['confirming', 'in_progress', 'awaiting_completion']) {
    await f.db.set('task_states', postId, { status })
    const deletion = await f.call('deletePostIfCurrent', { postId, expected: { source: 'detail', lifecycleRevision: 0, editRevision: 0, status: 'open' } })
    assert.equal(deletion.error.code, 'CONFLICT')
    assert.equal((await f.db.get('posts', postId)).visibility, 'active')
  }
})
