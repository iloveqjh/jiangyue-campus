/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
register('./helpers/recycle-page-loader.mjs', import.meta.url)
const { createLocalCommunityRepository, COMMUNITY_STORAGE_KEY } = await import('../src/repositories/community/local.ts')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { default: RecyclePage } = await import('../src/pages/community/recycle.vue')

const post = id => ({ id, authorId: 'me', type: 'dynamic', content: `合成回收正文-${id}`, createdAt: '2026-01-01T00:00:00.000Z', likedBy: [], favoritedBy: [] })
function storage(posts) {
  const records = new Map([[COMMUNITY_STORAGE_KEY, { version: 1, currentUserId: 'me', posts, comments: [] }]])
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    removeStorageSync: key => records.delete(key),
    getStorageInfoSync: () => ({ keys: [...records.keys()] }),
    showModal: input => input.success?.({ confirm: true }),
    stopPullDownRefresh() {},
    navigateTo() {},
    setTabBarBadge() {},
    removeTabBarBadge() {},
  }
  return records
}
async function localFixture(ids = ['a', 'b', 'c']) {
  const records = storage(ids.map(post))
  let now = Date.now()
  const options = { lifecycle: true, trashRetentionMs: 100000, now: () => now }
  const repo = createLocalCommunityRepository(undefined, options)
  Object.assign(repo, { feedV2Enabled: true, postLifecycleEnabled: true, postTrashEnabled: true })
  const change = (id, action, expectedRevision) => repo.changePostLifecycle({ postId: id, action, expectedRevision, clientRequestId: `${id}-${action}-${expectedRevision}` })
  for (const id of ids)
    await change(id, 'trash', 0)
  return { records, repo, change, options, advance: ms => now += ms }
}
async function page(f, context) {
  globalThis.__campusTestCommunityRepository = f.repo
  globalThis.__campusTestHooks = {}
  setActivePinia(createPinia())
  const community = useCommunityStore()
  const scope = effectScope()
  const view = scope.run(() => RecyclePage.setup({}, { expose() {} }))
  context.after(() => scope.stop())
  const hooks = { ...globalThis.__campusTestHooks }
  hooks.onShow()
  for (let i = 0; i < 15 && view.state.loading; i++)
    await tick()
  return { view, community, hooks }
}

test('Local recycle preserves same-time pagination, future insert freeze, expiry and v2 recovery', async () => {
  const f = await localFixture()
  const first = await f.repo.listMyTrashedPosts({ limit: 1 })
  assert.deepEqual(first.items.map(row => row.id), ['c'])
  f.advance(1)
  const snapshot = f.records.get(COMMUNITY_STORAGE_KEY)
  f.records.set(COMMUNITY_STORAGE_KEY, { ...snapshot, posts: [post('later')] })
  await f.change('later', 'trash', 0)
  const second = await f.repo.listMyTrashedPosts({ limit: 1, cursor: first.cursor })
  const third = await f.repo.listMyTrashedPosts({ limit: 1, cursor: second.cursor })
  assert.deepEqual([...first.items, ...second.items, ...third.items].map(row => row.id), ['c', 'b', 'a'])
  await assert.rejects(f.repo.listMyTrashedPosts({ limit: 2, cursor: first.cursor }), { code: 'CONFLICT' })
  assert.equal(f.records.get(COMMUNITY_STORAGE_KEY).version, 2)
  const reconstructed = createLocalCommunityRepository(undefined, f.options)
  assert.equal((await reconstructed.listMyTrashedPosts()).items.length, 4)
  await assert.rejects(reconstructed.listMyTrashedPosts({ limit: 1, cursor: first.cursor }), { code: 'CONFLICT' })
  f.advance(100000)
  assert.ok((await f.repo.listMyTrashedPosts()).items.every(row => row.blockedReason === 'expired' && !row.canRestore))
})

test('Local recycle administrator restrictions survive reload and account erasure removes recovery bodies', async () => {
  const f = await localFixture(['restricted'])
  const snapshot = f.records.get(COMMUNITY_STORAGE_KEY)
  snapshot.trashedPosts.restricted.blocked = true
  f.records.set(COMMUNITY_STORAGE_KEY, snapshot)
  const entry = (await f.repo.listMyTrashedPosts()).items[0]
  assert.equal(entry.blockedReason, 'moderated')
  await assert.rejects(f.change('restricted', 'restore', entry.lifecycleRevision), { code: 'CONFLICT' })
  await f.repo.startOwnDataDeletion()
  await f.repo.processOwnDataDeletion()
  assert.doesNotMatch(JSON.stringify(f.records.get(COMMUNITY_STORAGE_KEY)), /合成回收正文/)
  await assert.rejects(f.repo.listMyTrashedPosts(), { code: 'ACCOUNT_REQUIRED' })
})

test('Cloud recycle rejects malformed summaries, keeps recovery content out of normal post cache and preserves media omission', async () => {
  storage([])
  const calls = []
  const now = new Date().toISOString()
  let malformed = false
  const repo = createCloudCommunityRepository(async (action, input) => {
    calls.push({ action, input })
    if (action === 'bootstrapCurrentUser')
      return { ok: true, data: { publicUserId: 'cloud-owner', displayName: '合成同学', role: 'user', profileSource: 'self_reported' } }
    if (action === 'listMyTrashedPosts')
      return { ok: true, data: { items: [{ id: 'private', type: 'dynamic', content: '合成私有回收', createdAt: now, trashedAt: now, restoreUntil: new Date(Date.now() + 10000).toISOString(), lifecycleRevision: 1, canRestore: !malformed }], hasMore: false } }
    return { ok: false, error: { code: 'FORBIDDEN' } }
  }, 'synthetic-recycle')
  await repo.initialize()
  assert.equal((await repo.listMyTrashedPosts()).items[0].content, '合成私有回收')
  malformed = true
  await assert.rejects(repo.listMyTrashedPosts(), { code: 'INVALID_RESPONSE' })
  const base = { type: 'dynamic', content: '合成正文' }
  for (const mediaAssetIds of [undefined, [], ['asset-b', 'asset-a']]) {
    const input = { ...base, ...(mediaAssetIds !== undefined && { mediaAssetIds }) }
    await assert.rejects(repo.createPost(input, 'request'), { code: 'FORBIDDEN' })
    const request = calls.at(-1).input
    assert.equal(Object.hasOwn(request, 'mediaAssetIds'), mediaAssetIds !== undefined)
    if (mediaAssetIds !== undefined)
      assert.deepEqual(request.mediaAssetIds, mediaAssetIds)
  }
})

test('Local rejects foreign image references and still supports plain text', async () => {
  storage([post('text')])
  const repo = createLocalCommunityRepository()
  await assert.rejects(repo.createPost({ type: 'dynamic', content: '合成正文', mediaAssetIds: ['asset'] }, 'request'), { code: 'FORBIDDEN' })
  await assert.rejects(repo.updatePost('text', { type: 'dynamic', content: '更新', mediaAssetIds: ['asset'] }, 0), { code: 'FORBIDDEN' })
  const created = await repo.createPost({ type: 'dynamic', content: '仍然纯文字', mediaAssetIds: [] }, 'plain')
  assert.equal(created.content, '仍然纯文字')
  assert.equal(created.media, undefined)
})

test('real recovery page restores and permanently deletes without caching hidden bodies as public content', async (context) => {
  const f = await localFixture(['restore', 'erase'])
  const { view, community } = await page(f, context)
  assert.equal(view.state.items.length, 2)
  assert.deepEqual(community.posts, [])
  await view.perform(view.state.items.find(row => row.id === 'restore'), 'restore')
  assert.equal((await f.repo.getPost('restore')).content, '合成回收正文-restore')
  assert.equal(view.state.items.some(row => row.id === 'restore'), false)
  await view.perform(view.state.items.find(row => row.id === 'erase'), 'delete')
  assert.equal(view.state.items.length, 0)
  await assert.rejects(f.repo.getPost('erase'), { code: 'POST_DELETED' })
})

test('real recovery page cancels a pending confirmation when the user leaves', async (context) => {
  const f = await localFixture(['safe'])
  const { view, hooks } = await page(f, context)
  let confirmation
  globalThis.uni.showModal = input => confirmation = input
  const pending = view.perform(view.state.items[0], 'delete')
  hooks.onHide()
  confirmation.success({ confirm: true })
  await pending
  assert.deepEqual(view.state.items, [])
  assert.equal((await f.repo.listMyTrashedPosts()).items[0].id, 'safe')
})

test('real recovery page and store discard a pre-deletion list response', async (context) => {
  const f = await localFixture(['private'])
  const opened = await page(f, context)
  let release
  const list = f.repo.listMyTrashedPosts.bind(f.repo)
  f.repo.listMyTrashedPosts = async (...args) => {
    const result = await list(...args)
    await new Promise(resolve => release = resolve)
    return result
  }
  const pending = opened.view.refresh()
  for (let i = 0; i < 10; i++) {
    if (release)
      break
    await tick()
  }
  await f.repo.startOwnDataDeletion()
  await opened.community.refreshOwnDataStatus()
  release()
  await pending
  assert.deepEqual(opened.view.state.items, [])
  assert.equal(opened.community.accountState, 'deleting')
})
