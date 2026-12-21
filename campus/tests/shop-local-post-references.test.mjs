/* eslint-disable test/no-import-node-test -- Exercises the real Local repository with synthetic storage and shops. */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import './helpers/app-loader.mjs'

const shopStub = `
  export const shopFeatureAvailable = () => globalThis.__shopLocalPostReferences.enabled
  export const shopRepository = {
    listStoreReferences: ids => globalThis.__shopLocalPostReferences.read(ids),
  }
`
const loader = `
  export function resolve(specifier, context, nextResolve) {
    if (specifier === '../shops' && context.parentURL?.endsWith('/src/repositories/community/shop-references.ts'))
      return { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(shopStub)}`)}, shortCircuit: true }
    return nextResolve(specifier, context)
  }
`
register(`data:text/javascript,${encodeURIComponent(loader)}`)
const { COMMUNITY_STORAGE_KEY, createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')

const day = '2026-12-04'
const storeA = 'demo_store_a'
const storeB = 'demo_store_b'
const legacyName = '合成门店旧名'

function post(id, second, storeId) {
  return {
    id,
    authorId: 'me',
    type: 'dynamic',
    content: `合成旧帖 ${id}`,
    createdAt: `${day}T00:00:${String(second).padStart(2, '0')}.000Z`,
    likedBy: [],
    favoritedBy: [],
    ...(storeId && { storeId, linkedStore: { id: storeId, name: legacyName } }),
  }
}

function fixture(context, posts) {
  const snapshot = { version: 1, currentUserId: 'me', posts, comments: [] }
  const records = new Map([[COMMUNITY_STORAGE_KEY, structuredClone(snapshot)]])
  const previousUni = globalThis.uni
  const previousShop = globalThis.__shopLocalPostReferences
  const requests = []
  const names = new Map([[storeA, '合成门店甲新名'], [storeB, '合成门店乙新名']])
  const state = {
    enabled: true,
    fail: false,
    async read(ids) {
      requests.push([...ids])
      if (state.fail)
        throw new Error('合成门店查询失败')
      return { items: ids.flatMap(id => names.has(id) ? [{ id, name: names.get(id) }] : []) }
    },
  }
  globalThis.__shopLocalPostReferences = state
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    removeStorageSync: key => records.delete(key),
    getStorageInfoSync: () => ({ keys: [...records.keys()] }),
  }
  context.after(() => {
    globalThis.uni = previousUni
    globalThis.__shopLocalPostReferences = previousShop
  })
  const repo = createLocalCommunityRepository(undefined, { lifecycle: true, now: () => Date.parse(`${day}T01:00:00Z`) })
  return { repo, snapshot, records, requests, names, state }
}

test('旧版存盘的卡片按本页门店批量去重，后续页才查询另一门店', async (context) => {
  const posts = [post('plain', 1), post('other', 2, storeB), post('second', 3, storeA), post('first', 4, storeA)]
  const { repo, snapshot, records, requests, names } = fixture(context, posts)
  const first = await repo.listPosts({ limit: 2 })
  assert.deepEqual(first.items.map(item => [item.id, item.linkedStore.name]), [
    ['first', names.get(storeA)],
    ['second', names.get(storeA)],
  ])
  assert.equal(first.hasMore, true)
  assert.deepEqual(requests, [[storeA]])
  const second = await repo.listPosts({ limit: 2, cursor: first.cursor })
  assert.deepEqual(second.items.map(item => [item.id, item.linkedStore?.name]), [['other', names.get(storeB)], ['plain', undefined]])
  assert.equal(second.hasMore, false)
  assert.deepEqual(requests, [[storeA], [storeB]])
  assert.deepEqual(records.get(COMMUNITY_STORAGE_KEY), snapshot)
})

test('旧帖详情及修改回执读取当前店名，撤下和查店故障均保留正文', async (context) => {
  const historical = post('legacy', 1, storeA)
  const { repo, names, requests, state, records, snapshot } = fixture(context, [historical])
  assert.equal((await repo.getPost(historical.id)).linkedStore?.name, names.get(storeA))

  names.delete(storeA)
  const withdrawn = await repo.getPost(historical.id)
  assert.equal(withdrawn.content, historical.content)
  assert.equal(withdrawn.storeId, storeA)
  assert.equal(Object.hasOwn(withdrawn, 'linkedStore'), false)
  assert.deepEqual((await repo.listPosts()).items.map(item => item.id), [historical.id])

  names.set(storeA, '合成门店恢复后的名称')
  state.fail = true
  const unavailable = (await repo.listPosts()).items[0]
  assert.equal(unavailable.content, historical.content)
  assert.equal(unavailable.storeId, storeA)
  assert.equal(Object.hasOwn(unavailable, 'linkedStore'), false)

  state.fail = false
  assert.equal((await repo.getPost(historical.id)).linkedStore?.name, names.get(storeA))
  assert.deepEqual(records.get(COMMUNITY_STORAGE_KEY), snapshot)
  const edited = await repo.updatePost(historical.id, { type: 'dynamic', content: '合成旧帖正文修订' }, 0)
  assert.equal(edited.content, '合成旧帖正文修订')
  assert.equal(edited.linkedStore?.name, names.get(storeA))
  assert.deepEqual(requests, Array.from({ length: 6 }, () => [storeA]))
})

test('Feed V2 同一批查询置顶及普通帖用到的门店，每个门店只查一次', async (context) => {
  const pinned = { ...post('pinned', 1, storeA), feedMeta: { pinnedAt: `${day}T00:10:00Z` } }
  const { repo, requests, names } = fixture(context, [post('branch', 2, storeB), post('regular', 3, storeA), pinned])
  const feed = await repo.listFeedV2({ limit: 2 })
  assert.deepEqual(feed.items.map(item => [item.id, item.linkedStore.name]), [
    ['regular', names.get(storeA)],
    ['branch', names.get(storeB)],
  ])
  assert.deepEqual(feed.pinned.map(item => [item.id, item.linkedStore.name]), [['pinned', names.get(storeA)]])
  assert.deepEqual(requests, [[storeA, storeB]])
})

test('普通帖和关闭探店后的旧卡均不查询门店', async (context) => {
  const plain = post('plain', 2)
  const legacy = post('legacy', 1, storeA)
  const { repo, state, requests } = fixture(context, [plain, legacy])
  const first = await repo.listPosts({ limit: 1 })
  assert.equal(first.items[0].id, plain.id)
  assert.equal(Object.hasOwn(await repo.getPost(plain.id), 'linkedStore'), false)
  assert.deepEqual(requests, [])

  state.enabled = false
  const disabled = await repo.listPosts()
  assert.deepEqual(disabled.items.map(item => item.id), [plain.id, legacy.id])
  assert.equal(disabled.items[1].storeId, storeA)
  assert.equal(Object.hasOwn(disabled.items[1], 'linkedStore'), false)
  assert.equal(Object.hasOwn(await repo.getPost(legacy.id), 'linkedStore'), false)
  assert.deepEqual(requests, [])
})
