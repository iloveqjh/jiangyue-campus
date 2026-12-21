/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { reactive, ref, watch } from 'vue'
import './helpers/app-loader.mjs'

const { COMMUNITY_STORAGE_KEY, LOCAL_ACCOUNT_STATE_KEY, createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { useCommunityFeedPage } = await import('../src/utils/community-feed-page.ts')

const createdAt = '2026-01-01T00:00:00.000Z'
const post = id => ({ id, authorId: 'me', type: 'dynamic', content: '合成校园分享', createdAt, likedBy: [], favoritedBy: [] })
function storage(posts) {
  const records = new Map([[COMMUNITY_STORAGE_KEY, { version: 1, currentUserId: 'me', posts, comments: [] }]])
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    removeStorageSync: key => records.delete(key),
    getStorageInfoSync: () => ({ keys: [...records.keys()] }),
  }
  return records
}
function change(repository, postId, action, expectedRevision, extra = {}) {
  return repository.changePostLifecycle({
    postId,
    action,
    expectedRevision,
    clientRequestId: `${postId}-${action}-${expectedRevision}`,
    ...extra,
  })
}

test('local feed totals count only visible public replies on pinned, first and subsequent pages', async () => {
  const records = storage(['a', 'b', 'c'].map(post))
  const comments = records.get(COMMUNITY_STORAGE_KEY).comments
  for (const [i, postId] of ['a', 'b', 'c'].entries()) {
    const reply = { postId, createdAt, authorId: 'me', content: '测试' }
    for (let j = 0; j < i; j++)
      comments.push({ ...reply, id: postId + j })
    comments.push({ ...reply, id: `${postId}x`, unavailable: true })
    comments.push({ ...reply, id: `${postId}y`, audience: 'private', recipientUserId: 'me' })
  }
  const now = Date.parse(createdAt)
  const repository = createLocalCommunityRepository(undefined, { admin: true, lifecycle: true, now: () => now })
  await change(repository, 'b', 'pin', 0, { pinUntil: new Date(now + 60000).toISOString() })
  const first = await repository.listFeedV2({ limit: 1 })
  const second = await repository.listFeedV2({ limit: 1, cursor: first.cursor })
  const counts = list => Object.fromEntries(list.map(item => [item.id, item.commentCount]))
  assert.deepEqual(counts(first.pinned), { b: 1 })
  assert.deepEqual(counts(first.items), { c: 2 })
  assert.deepEqual(counts(second.items), { a: 0 })
  assert.deepEqual(counts((await repository.listPosts()).items), { a: 0, b: 1, c: 2 })
})

test('Local v1 snapshots paginate on stable same-time keys and detect pin snapshot changes', async () => {
  storage(['Z', 'a', 'b', '_', 'c'].map(post))
  let now = Date.parse(createdAt)
  const repository = createLocalCommunityRepository(undefined, { admin: true, lifecycle: true, now: () => now })
  const query = { limit: 2 }
  const first = await repository.listFeedV2(query)
  assert.deepEqual(first.items.map(item => item.id), ['c', 'b'])
  assert.deepEqual((await repository.listFeedV2({ ...query, cursor: first.cursor })).items.map(item => item.id), ['a', '_'])
  await assert.rejects(repository.listFeedV2({ ...query, cursor: first.cursor, view: 'history' }), { code: 'CONFLICT' })
  await change(repository, 'a', 'pin', 0, { pinUntil: new Date(now + 1).toISOString() })
  assert.deepEqual(await repository.probeFeedV2({ query, headToken: first.headToken }), { hasNew: true })
  await assert.rejects(repository.listFeedV2({ ...query, cursor: first.cursor }), { code: 'CONFLICT' })
  const pinned = await repository.listFeedV2(query)
  assert.deepEqual(pinned.pinned.map(item => item.id), ['a'])
  now++
  await assert.rejects(repository.listFeedV2({ ...query, cursor: pinned.cursor }), { code: 'CONFLICT' })
  assert.deepEqual((await repository.listFeedV2({ limit: 5 })).items.map(item => item.id), ['c', 'b', 'a', '_', 'Z'])
})

test('Local recycling survives repository reload, honors expiry, and yields to erasure', async () => {
  const records = storage(['life', 'expire', 'erase'].map(post))
  let now = Date.parse(createdAt)
  const options = { lifecycle: true, trashRetentionMs: 10, now: () => now }
  const repository = createLocalCommunityRepository(undefined, options)
  const denied = createLocalCommunityRepository()
  await assert.rejects(change(denied, 'life', 'trash', 0), { code: 'FORBIDDEN' })
  await change(repository, 'life', 'archive', 0)
  assert.deepEqual((await repository.listFeedV2({ view: 'history' })).items.map(item => item.id), ['life'])
  await change(repository, 'life', 'trash', 1)
  assert.equal(records.get(COMMUNITY_STORAGE_KEY).removedPosts.life, 'hidden')
  assert.deepEqual((await repository.listPosts()).items.map(item => item.id).sort(), ['erase', 'expire'])
  const restarted = createLocalCommunityRepository(undefined, options)
  await assert.rejects(restarted.getPost('life'), { code: 'POST_HIDDEN' })
  assert.deepEqual(await change(restarted, 'life', 'trash', 1), { revision: 2 })
  const restored = await change(restarted, 'life', 'restore', 2)
  assert.equal(restored.post.createdAt, createdAt)
  assert.ok(restored.post.feedMeta.archivedAt)
  await change(restarted, 'expire', 'trash', 0)
  now += 10
  await assert.rejects(change(restarted, 'expire', 'restore', 1), { code: 'CONFLICT' })
  await restarted.deletePost('expire')
  await assert.rejects(restarted.getPost('expire'), { code: 'POST_DELETED' })
  await change(restarted, 'erase', 'trash', 0)
  await restarted.startOwnDataDeletion()
  await restarted.processOwnDataDeletion()
  assert.deepEqual(records.get(COMMUNITY_STORAGE_KEY).trashedPosts, {})
  await assert.rejects(change(restarted, 'erase', 'restore', 1), { code: 'ACCOUNT_REQUIRED' })
})

test('本机恢复审核期间快照身份异常、账号代次变化或正文变化，原确认均不能写回', async () => {
  for (const changed of ['owner', 'generation', 'content']) {
    const records = storage(['a', 'b'].map(post))
    const review = Promise.withResolvers()
    const options = { lifecycle: true, trashRetentionMs: 10000, now: () => Date.parse(createdAt) }
    const repo = createLocalCommunityRepository({ check: () => review.promise }, options)
    await change(repo, 'a', 'trash', 0)
    await change(repo, 'b', 'trash', 0)
    const first = await repo.listMyTrashedPosts({ limit: 1 })
    const restoring = change(repo, 'a', 'restore', 1)
    const snapshot = records.get(COMMUNITY_STORAGE_KEY)
    if (changed === 'owner')
      snapshot.currentUserId = 'u2'
    else if (changed === 'generation')
      records.set(LOCAL_ACCOUNT_STATE_KEY, { status: 'active', generation: 1 })
    else
      snapshot.trashedPosts.a.post.content = '审核中更新的合成正文'
    const beforeApproval = structuredClone(snapshot)
    review.resolve('pass')
    // Local snapshots only accept the fixed "me" identity. Reopening this
    // identity changes the generation instead of changing its user ID.
    const expected = changed === 'owner' ? /本地数据读取异常/ : { code: 'CONFLICT' }
    await assert.rejects(restoring, expected)
    assert.deepEqual(records.get(COMMUNITY_STORAGE_KEY), beforeApproval)
    if (changed !== 'content')
      await assert.rejects(repo.listMyTrashedPosts({ limit: 1, cursor: first.cursor }), expected)
  }
})

test('本机两次同标识恢复交错完成，保留新回复并且不重复恢复旧回复', async () => {
  storage([post('restored')])
  const options = { lifecycle: true, trashRetentionMs: 10000, now: () => Date.parse(createdAt) }
  const active = createLocalCommunityRepository(undefined, options)
  const original = await active.createComment({ postId: 'restored', content: '合成原回复' }, 'before-restore')
  await change(active, 'restored', 'trash', 0)
  const review = Promise.withResolvers()
  const pending = createLocalCommunityRepository({ check: () => review.promise }, options)
  const earlier = change(pending, 'restored', 'restore', 1)
  const accepted = await change(active, 'restored', 'restore', 1)
  const fresh = await active.createComment({ postId: 'restored', content: '合成新回复' }, 'after-restore')
  review.resolve('pass')
  const replay = await earlier
  assert.equal(replay.revision, accepted.revision)
  assert.equal(replay.post.editRevision, accepted.post.editRevision)
  assert.equal(replay.post.commentCount, 2)
  assert.deepEqual((await active.listComments('restored')).items.map(item => item.id).sort(), [original.id, fresh.id].sort())
})

test('Cloud contract keeps query scope and reports a failed probe explicitly', async () => {
  storage([])
  const calls = []
  const repo = createCloudCommunityRepository(async (action, input) => {
    calls.push([action, input])
    if (action === 'listFeedV2')
      return { ok: true, data: { items: [], pinned: [], hasMore: true, cursor: 'resume', headToken: 'head' } }
    return { ok: false, error: { code: 'CONFLICT', message: '合成冲突' } }
  }, 'synthetic-feed-test')
  const query = { context: { type: 'course', id: 'course:合成课程', title: '合成课程' }, view: 'history', mine: true, type: 'help', limit: 5 }
  const result = await repo.listFeedV2(query)
  assert.equal(result.cursor, 'resume')
  assert.equal(calls[0][1].contextId, 'course:合成课程')
  assert.equal(calls[0][1].category, 'help')
  assert.equal(calls[0][1].view, 'history')
  await assert.rejects(repo.probeFeedV2({ query, headToken: 'head' }), { code: 'CONFLICT' })
  assert.deepEqual(calls.map(call => call[0]), ['listFeedV2', 'probeFeedV2'])
})

test('page ignores old filters, disposed/account-stale responses, and retains list on refresh failure', async () => {
  const waits = []
  const query = ref({ type: 'dynamic' })
  const store = reactive({
    feedV2Enabled: true,
    accountRevision: 0,
    handleAccountError() {},
    cacheFeedPosts() {},
    fetchFeed: () => new Promise((resolve, reject) => waits.push({ resolve, reject })),
    probeFeed: async () => ({ hasNew: true }),
  })
  const feed = useCommunityFeedPage(store, () => query.value)
  const stale = feed.refresh()
  query.value = { type: 'help' }
  const current = feed.refresh()
  waits[1].resolve({ items: [post('current')], hasMore: true, cursor: 'more', headToken: 'head' })
  await current
  waits[0].resolve({ items: [post('stale')], hasMore: false })
  await stale
  await feed.show()
  assert.equal(feed.state.hasNew, true)
  feed.hide()
  assert.deepEqual(feed.state.items.map(item => item.id), ['current'])
  const failed = feed.refresh()
  waits[2].reject(new Error('合成失败'))
  await failed
  assert.deepEqual(feed.state.items.map(item => item.id), ['current'])
  const more = feed.loadMore()
  await feed.loadMore()
  assert.equal(waits.length, 4)
  waits[3].resolve({ items: [post('current'), post('older')], hasMore: false })
  await more
  assert.deepEqual(feed.state.items.map(item => item.id), ['current', 'older'])
  const otherAccount = feed.refresh()
  store.accountRevision++
  waits[4].resolve({ items: [post('wrong-account')], hasMore: false })
  await otherAccount
  assert.deepEqual(feed.state.items, [])
  const unloaded = feed.refresh()
  feed.dispose()
  waits[5].resolve({ items: [post('disposed')], hasMore: false })
  await unloaded
  await tick()
  assert.deepEqual(feed.state.items, [])
})

test('slow feed probes share one request and returning from background discards a superseded response', async (t) => {
  let now = Date.UTC(2026, 10, 25)
  t.mock.method(Date, 'now', () => now)
  const resolvers = []
  const store = reactive({
    feedV2Enabled: true,
    accountRevision: 0,
    cacheFeedPosts() {},
    fetchFeed: async () => ({ items: [], hasMore: false, headToken: 'head' }),
    probeFeed: () => new Promise(resolve => resolvers.push(resolve)),
  })
  const feed = useCommunityFeedPage(store, () => ({}))
  t.after(feed.dispose)
  await feed.refresh()
  const original = feed.show()
  now += 60001
  const overlapping = feed.show()
  assert.equal(resolvers.length, 1)
  feed.hide()
  const resumed = feed.show()
  assert.equal(resolvers.length, 2)
  resolvers[1]({ hasNew: true })
  await resumed
  resolvers[0]({ hasNew: false })
  await Promise.all([original, overlapping])
  assert.equal(feed.state.hasNew, true)
})

test('unrelated post mutations preserve displayed arrays and a matching event updates the correct card', async (t) => {
  const store = reactive({
    feedV2Enabled: true,
    accountRevision: 0,
    cacheFeedPosts() {},
    fetchFeed: async () => ({ items: [post('regular')], pinned: [{ ...post('top'), pinned: true }], hasMore: false, headToken: 'head' }),
  })
  const feed = useCommunityFeedPage(store, () => ({}))
  t.after(feed.dispose)
  await feed.refresh()
  let replacements = 0
  const stop = watch([() => feed.state.items, () => feed.state.pinned], () => replacements++, { flush: 'sync' })
  t.after(stop)
  for (let index = 0; index < 10; index++)
    store.feedPostEvent = { id: 'absent', post: post('absent'), refresh: false }
  assert.equal(replacements, 0)
  store.feedPostEvent = { id: 'top', post: { ...post('top'), content: '合成修改' }, refresh: false }
  assert.equal(feed.state.pinned[0].content, '合成修改')
  assert.equal(feed.state.pinned[0].pinned, true)
  store.feedPostEvent = { id: 'regular', refresh: true }
  assert.equal(feed.state.items.length, 0)
  assert.equal(feed.state.restart, true)
})

test('review A03: lifecycle writes use a downgrade fence and restore survives reconstruction', async () => {
  const records = storage([post('protected')])
  const options = { lifecycle: true, trashRetentionMs: 1000, now: () => Date.parse(createdAt) }
  await change(createLocalCommunityRepository(undefined, options), 'protected', 'trash', 0)
  assert.equal(records.get(COMMUNITY_STORAGE_KEY).version, 2)
  const fresh = createLocalCommunityRepository(undefined, options)
  assert.equal((await change(fresh, 'protected', 'restore', 1)).post.content, '合成校园分享')
  assert.equal(records.get(COMMUNITY_STORAGE_KEY).version, 2)
})
test('review A04: a comment hidden during post recovery stays unavailable after restoration', async () => {
  storage([post('reported')])
  const options = { admin: true, lifecycle: true, trashRetentionMs: 1000, now: () => Date.parse(createdAt) }
  const repo = createLocalCommunityRepository(undefined, options)
  const comment = await repo.createComment({ postId: 'reported', content: '合成举报目标' }, 'comment')
  await repo.report({ targetType: 'comment', targetId: comment.id, reason: 'spam' })
  const report = (await repo.listReports()).items[0]
  await change(repo, 'reported', 'trash', 0)
  assert.equal((await repo.resolveReport(report.id, 'hide')).resolution, 'content_hidden')
  await change(repo, 'reported', 'restore', 1)
  const comments = (await repo.listComments('reported')).items
  assert.ok(comments.every(item => item.content !== '合成举报目标'))
})
test('review A01 Local: archiving a dynamic post preserves unrelated category pagination', async () => {
  storage([post('own'), { ...post('help-a'), type: 'help', status: 'pending' }, { ...post('help-b'), type: 'help', status: 'pending' }])
  const repo = createLocalCommunityRepository(undefined, { lifecycle: true, now: () => Date.parse(createdAt) })
  const query = { type: 'help', limit: 1 }
  const first = await repo.listFeedV2(query)
  await change(repo, 'own', 'archive', 0)
  assert.equal((await repo.listFeedV2({ ...query, cursor: first.cursor })).items.length, 1)
})
test('review A05 UI: authoritative invalidation clears loaded cards and requires explicit refresh', async () => {
  const store = reactive({
    feedV2Enabled: true,
    accountRevision: 0,
    handleAccountError() {},
    cacheFeedPosts() {},
    fetchFeed: async () => ({ items: [post('old')], hasMore: false, headToken: 'head' }),
    probeFeed: async () => {
      throw Object.assign(new Error('changed'), { code: 'CONFLICT' })
    },
  })
  const feed = useCommunityFeedPage(store, () => ({}))
  await feed.refresh()
  await feed.show()
  assert.equal(feed.state.restart, true)
  assert.deepEqual(feed.state.items, [])
  feed.dispose()
})

test('review A03 migration: reading an existing v1 recovery snapshot upgrades its downgrade fence', async () => {
  const records = storage([post('migrate')])
  const options = { lifecycle: true, trashRetentionMs: 1000, now: () => Date.parse(createdAt) }
  await change(createLocalCommunityRepository(undefined, options), 'migrate', 'trash', 0)
  const legacy = { ...records.get(COMMUNITY_STORAGE_KEY), version: 1 }
  records.set(COMMUNITY_STORAGE_KEY, legacy)
  const fresh = createLocalCommunityRepository(undefined, options)
  await fresh.initialize()
  assert.equal(records.get(COMMUNITY_STORAGE_KEY).version, 2)
  assert.equal((await change(fresh, 'migrate', 'restore', 1)).post.content, '合成校园分享')
})
