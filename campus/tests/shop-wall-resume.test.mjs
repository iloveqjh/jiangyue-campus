/* eslint-disable test/no-import-node-test -- Runs the actual Campus page setup with Pinia and synthetic repositories. */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const shopStub = `
  export const shopFeatureAvailable = () => true
  export const shopPreviewEnabled = false
  export const shopPreviewActorEvent = 'qa-shop-wall-actor'
  export const getShopPreviewActor = () => 'guest'
  export const shopRepository = { listStoreReferences: ids => globalThis.__shopWallResume.read(ids) }
`
const loader = `
  export function resolve(specifier, context, nextResolve) {
    const parent = context.parentURL || ''
    const usesFacet = specifier === '../shops' && parent.endsWith('/src/repositories/community/shop-references.ts')
    const usesFlag = specifier === '../repositories/shops' && ['/src/pages/campus.vue', '/src/stores/messages.ts'].some(suffix => parent.endsWith(suffix))
    if (usesFacet || usesFlag)
      return { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(shopStub)}`)}, shortCircuit: true }
    return nextResolve(specifier, context)
  }
`
register(`data:text/javascript,${encodeURIComponent(loader)}`)
const { default: Campus } = await import('../src/pages/campus.vue')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useMessagesStore } = await import('../src/stores/messages.ts')

const storeA = 'synthetic_store_a'
const storeB = 'synthetic_store_b'
const oldName = '合成旧卡名称'
const nextName = '合成续页已校验名称'
const newA = '合成甲店新名'
const newB = '合成乙店新名'
const times = { 'first': 7, 'ordinary': 6, 'second': 5, 'branch': 4, 'third': 3, 'pin-first': 2, 'pin-second': 1 }

function post(id, storeId, name = oldName) {
  return {
    id,
    authorId: 'synthetic-wall-user',
    type: 'dynamic',
    content: `合成帖子 ${id}`,
    createdAt: new Date(Date.UTC(2026, 11, 4, 0, 0, times[id] ?? 0)).toISOString(),
    likedBy: [],
    favoritedBy: [],
    ...(storeId && { storeId, linkedStore: { id: storeId, name } }),
  }
}

function mount(context, { feedV2 = false, plain = false, unordered = false } = {}) {
  const a = plain ? undefined : storeA
  const b = plain ? undefined : storeB
  const first = [post('first', a), post('ordinary')]
  const second = [post('second', a), post('branch', b)]
  const third = [post('third', a, nextName)]
  const pinned = [post('pin-first', a), post('pin-second', b)].map(row => ({ ...row, pinned: true }))
  const listings = []
  const probes = []
  const reads = []
  const scrolls = []
  const state = {
    fail: false,
    pending: undefined,
    async read(ids) {
      reads.push([...ids])
      if (state.pending)
        return state.pending
      if (state.fail)
        throw new Error('合成门店查询故障')
      const names = new Map([[storeA, newA], [storeB, newB]])
      return { items: ids.map(id => ({ id, name: names.get(id) })) }
    },
  }
  function listing(query, v2) {
    listings.push({ ...query })
    if (query.cursor === 'third-page')
      return { items: third, hasMore: false }
    if (query.cursor === 'second-page') {
      const secondPage = unordered ? [{ ...second[0], createdAt: '2026-12-04T00:00:08.000Z' }, second[1]] : second
      return { items: secondPage, cursor: 'third-page', hasMore: true }
    }
    return {
      items: unordered ? [...first].reverse() : first,
      cursor: 'second-page',
      hasMore: true,
      ...(v2 && { pinned, headToken: 'current-head' }),
    }
  }
  const previous = {
    uni: globalThis.uni,
    hooks: globalThis.__campusTestHooks,
    repository: globalThis.__campusTestCommunityRepository,
    wall: globalThis.__shopWallResume,
  }
  globalThis.uni = { pageScrollTo: ({ scrollTop, duration }) => scrolls.push({ scrollTop, duration }) }
  globalThis.__campusTestHooks = {}
  const hooks = globalThis.__campusTestHooks
  globalThis.__shopWallResume = state
  globalThis.__campusTestCommunityRepository = {
    mode: 'local',
    feedV2Enabled: feedV2,
    initialize: async () => ({ id: 'synthetic-wall-user', nickname: '合成同学', profileSource: 'self_reported' }),
    getPost: async id => id === 'published-older' ? post(id) : undefined,
    listPosts: async query => listing(query, false),
    listFeedV2: async query => listing(query, true),
    async probeFeedV2(input) {
      probes.push(input)
      return { hasNew: false }
    },
  }
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useCommunityStore()
  useMessagesStore().refreshOnForeground = async () => {}
  const scope = effectScope()
  const page = scope.run(() => Campus.setup({}, { expose() {}, emit() {} }))
  context.after(() => {
    hooks.onUnload?.()
    scope.stop()
    disposePinia(pinia)
    globalThis.uni = previous.uni
    globalThis.__campusTestHooks = previous.hooks
    globalThis.__campusTestCommunityRepository = previous.repository
    globalThis.__shopWallResume = previous.wall
  })
  function resume() {
    // The card reports a successful push via its existing open-detail event.
    page.rememberDetail()
    hooks.onHide()
    return hooks.onShow()
  }
  return { hooks, page, listings, probes, reads, scrolls, state, store, resume }
}

const cardOrder = rows => rows.map(post => post.id)
const cardNames = rows => rows.map(post => post.linkedStore?.name)

test('legacy 返场批量刷新两页的店卡，保留筛选、游标、顺序及原 Pinia 对象', async (context) => {
  const wall = mount(context)
  await wall.hooks.onShow()
  await wall.page.selectFilter('dynamic')
  await wall.page.loadMore()
  const raw = wall.store.getPosts({ type: 'dynamic' })[0]
  const previousListings = wall.listings.length
  const cursor = wall.page.queryState.value.nextCursor
  const ids = cardOrder(wall.page.visiblePosts.value)

  await wall.resume()
  assert.equal(wall.page.filter.value, 'dynamic')
  assert.equal(wall.page.queryState.value.nextCursor, cursor)
  assert.equal(wall.listings.length, previousListings)
  assert.deepEqual(cardOrder(wall.page.visiblePosts.value), ids)
  assert.deepEqual(cardNames(wall.page.visiblePosts.value), [newA, undefined, newA, newB])
  assert.deepEqual(wall.reads, [[storeA, storeB]])
  assert.equal(wall.store.getPosts({ type: 'dynamic' })[0], raw)
  assert.equal(wall.store.getPost(raw.id), raw)
  assert.equal(raw.linkedStore.name, oldName)
})

test('Feed V2 返场同批查历史置顶帖与续页，失败保留时间顺序且下一次恢复店卡', async (context) => {
  const wall = mount(context, { feedV2: true })
  await wall.hooks.onShow()
  await wall.page.loadMore()
  const cursor = wall.page.queryState.value.nextCursor
  const items = cardOrder(wall.page.visiblePosts.value)
  assert.deepEqual(items, ['first', 'ordinary', 'second', 'branch', 'pin-first', 'pin-second'])
  assert.deepEqual(wall.reads, [])

  await wall.resume()
  assert.deepEqual(cardNames(wall.page.visiblePosts.value), [newA, undefined, newA, newB, newA, newB])
  wall.state.fail = true
  await wall.resume()
  assert.deepEqual(cardNames(wall.page.visiblePosts.value), [undefined, undefined, undefined, undefined, undefined, undefined])
  assert.equal(wall.page.queryState.value.error, '')
  assert.equal(wall.store.getPost('pin-first').linkedStore.name, oldName)
  wall.state.fail = false
  await wall.resume()
  assert.deepEqual(cardNames(wall.page.visiblePosts.value), [newA, undefined, newA, newB, newA, newB])
  assert.deepEqual(cardOrder(wall.page.visiblePosts.value), items)
  assert.equal(wall.page.queryState.value.nextCursor, cursor)
  assert.equal(wall.listings.length, 2)
  assert.equal(wall.probes.length, 3)
  assert.deepEqual(wall.reads, [[storeA, storeB], [storeA, storeB], [storeA, storeB]])
})

test('没有门店关联的实际校园墙返场保持零门店查询', async (context) => {
  const wall = mount(context, { feedV2: true, plain: true })
  await wall.hooks.onShow()
  await wall.page.loadMore()
  await wall.resume()
  assert.deepEqual(wall.reads, [])
  assert.deepEqual(cardOrder(wall.page.visiblePosts.value), ['first', 'ordinary', 'second', 'branch', 'pin-first', 'pin-second'])
})

test('切范围后丢弃上一范围的查店回包，纵使两页引用同一个帖子对象', async (context) => {
  const wall = mount(context, { feedV2: true })
  await wall.hooks.onShow()
  const row = wall.page.loadedPosts.value[0]
  const obsolete = Promise.withResolvers()
  wall.state.pending = obsolete.promise
  const resuming = wall.resume()
  assert.deepEqual(wall.reads, [[storeA, storeB]])

  await wall.page.selectFilter('dynamic')
  assert.equal(wall.page.loadedPosts.value[0], row)
  obsolete.resolve({ items: [{ id: storeA, name: '上一范围的过期门店名' }] })
  await resuming
  assert.equal(wall.page.filter.value, 'dynamic')
  assert.equal(wall.page.visiblePosts.value[0].linkedStore.name, oldName)
  assert.equal(wall.page.visiblePosts.value.find(post => post.id === 'pin-first').linkedStore.name, oldName)
})

test('查店期间续页可先完成，晚到查店回包只修改返场时已加载的行', async (context) => {
  const wall = mount(context, { feedV2: true })
  await wall.hooks.onShow()
  await wall.page.loadMore()
  const delayed = Promise.withResolvers()
  wall.state.pending = delayed.promise
  const resuming = wall.resume()
  assert.deepEqual(wall.reads, [[storeA, storeB]])

  await wall.page.loadMore()
  assert.equal(wall.page.queryState.value.hasMore, false)
  assert.equal(wall.page.visiblePosts.value.find(post => post.id === 'third').linkedStore.name, nextName)
  delayed.resolve({ items: [{ id: storeA, name: newA }, { id: storeB, name: newB }] })
  await resuming
  assert.deepEqual(cardOrder(wall.page.visiblePosts.value), ['first', 'ordinary', 'second', 'branch', 'third', 'pin-first', 'pin-second'])
  assert.deepEqual(cardNames(wall.page.visiblePosts.value), [newA, undefined, newA, newB, nextName, newA, newB])
  assert.equal(wall.page.queryState.value.hasMore, false)
  assert.equal(wall.page.queryState.value.nextCursor, undefined)
})

for (const feedV2 of [false, true]) {
  test(`campus first page and load-more strictly descend by publication time in ${feedV2 ? 'Feed V2' : 'legacy'}`, async (context) => {
    const wall = mount(context, { feedV2, unordered: true })
    const historicalPins = feedV2 ? ['pin-first', 'pin-second'] : []
    await wall.hooks.onShow()
    assert.deepEqual(cardOrder(wall.page.visiblePosts.value), ['first', 'ordinary', ...historicalPins])
    assert.equal(wall.page.visiblePosts.value.some(post => post.pinned), false)
    await wall.page.loadMore()
    const sorted = ['second', 'first', 'ordinary', 'branch', ...historicalPins]
    assert.deepEqual(cardOrder(wall.page.visiblePosts.value), sorted)
    assert.equal(wall.page.queryState.value.nextCursor, 'third-page')
    await wall.resume()
    assert.deepEqual(cardOrder(wall.page.visiblePosts.value), sorted)
  })

  test(`successful publishing returns to the top in ${feedV2 ? 'Feed V2' : 'legacy'} without scrolling ordinary detail returns`, async (context) => {
    const wall = mount(context, { feedV2 })
    await wall.hooks.onShow()
    await wall.page.loadMore()
    await wall.resume()
    assert.deepEqual(wall.scrolls, [])

    wall.store.setPublishedPost(post('published-older'))
    const refresh = wall.hooks.onShow()
    assert.deepEqual(wall.scrolls, [{ scrollTop: 0, duration: 0 }])
    await refresh
    assert.equal(wall.page.view.value, 'latest')
    assert.equal(wall.page.queryState.value.nextCursor, 'second-page')
    assert.equal(wall.page.visiblePosts.value[0].id, 'first')
    if (!feedV2)
      assert.equal(wall.page.visiblePosts.value.at(-1).id, 'published-older')

    await wall.resume()
    assert.equal(wall.scrolls.length, 1)
  })
}
