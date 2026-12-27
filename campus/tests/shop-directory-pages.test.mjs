/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/shop-directory-loader.mjs', import.meta.url)

const { default: ShopList } = await import('../src/pages/shops/index.vue')
const { default: Mine } = await import('../src/pages/shops/mine.vue')
const { default: Manage } = await import('../src/pages/shops/manage.vue')
const { default: NearbyList } = await import('../src/pages/nearby/index.vue')
const { default: NearbyDetail } = await import('../src/pages/nearby/detail.vue')
const { default: ServiceList } = await import('../src/pages/services/index.vue')
const { default: ServiceDetail } = await import('../src/pages/services/detail.vue')

const campusStore = { id: 'shop_demo_campus', name: '合成饮品店', scope: 'campus', campus: '合成甲校区', category: '餐饮', location: '甲栋一层' }
const otherCampusStore = { id: 'shop_demo_branch', name: '合成饮品店', scope: 'campus', campus: '合成乙校区', category: '餐饮', location: '乙栋一层' }
const nearbyStore = { id: 'shop_demo_nearby', name: '合成文具店', scope: 'nearby', campus: '合成甲校区', district: '合成街区', category: '生活', location: '合成街一号' }

function page(component, context) {
  const hooks = globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => component.setup({}, { expose() {} }))
  context.after(() => {
    hooks.onUnload?.()
    scope.stop()
  })
  return { hooks, view }
}

function material(id, kind, state = 'published') {
  const result = { state }
  if (state === 'published')
    result.material = { id, kind, revision: 1, state, content: { id, name: '合成同名地点' } }
  return result
}

function environment({ feature = true, listStores = async () => ({ items: [] }), findStore = async () => ({}), materials = [] } = {}) {
  const routes = []
  globalThis.uni = {
    $on() {},
    $off() {},
    getStorageSync: () => '',
    navigateTo: ({ url }) => routes.push(['navigate', url]),
    redirectTo: ({ url }) => routes.push(['redirect', url]),
    navigateBack: () => routes.push(['back']),
  }
  globalThis.getCurrentPages = () => []
  globalThis.__campusTestMaterialsRepository = {
    mode: 'local',
    get: async id => materials.find(row => row.id === id)?.result ?? { state: 'not-found' },
  }
  globalThis.__campusTestShopFeature = feature
  globalThis.__campusTestShopRepository = { listStores, findStore }
  setActivePinia(createPinia())
  return routes
}

test('两个原目录进入同一门店目录，旧资料及纠错路由仍保留', (context) => {
  const routes = environment()
  const nearby = page(NearbyList, context).view
  const service = page(ServiceList, context).view
  nearby.openShops()
  service.openShops()
  nearby.open('demo_nearby')
  service.openService('demo_service')
  service.chooseFeedback()
  service.openService('demo_service')
  assert.deepEqual(routes, [
    ['navigate', '/pages/shops/index?scope=nearby'],
    ['navigate', '/pages/shops/index?scope=campus'],
    ['navigate', '/pages/nearby/detail?id=demo_nearby'],
    ['navigate', '/pages/services/detail?id=demo_service'],
    ['navigate', '/pages/materials/feedback?id=demo_service'],
  ])
})

test('从校园服务筛选中纠错，保持搜索结果并区分本机、演示和共享收件箱', (context) => {
  for (const [mode, workshop, hint] of [
    ['local', false, /尚未连接.*不能提交/],
    ['local', true, /仅演示资料.*模拟/],
    ['cloud', false, /填写反馈/],
  ]) {
    const routes = environment()
    Object.assign(globalThis.__campusTestMaterialsRepository, { mode, workshop })
    const service = page(ServiceList, context).view
    service.keyword.value = '图书馆'
    service.category.value = 'study'
    service.chooseFeedback()
    assert.equal(service.keyword.value, '图书馆')
    assert.equal(service.category.value, 'study')
    assert.match(service.feedbackHint.value, hint)
    service.openService('demo_library')
    service.chooseFeedback()
    assert.equal(service.keyword.value, '图书馆')
    service.openService('demo_library')
    assert.deepEqual(routes, [
      ['navigate', '/pages/materials/feedback?id=demo_library'],
      ['navigate', '/pages/services/detail?id=demo_library'],
    ])
  }
})

test('统一目录按范围及校区或商圈筛选，同名分店打开各自的详情', async (context) => {
  const reads = []
  const routes = environment({ listStores: async (query) => {
    reads.push(query)
    return { items: [campusStore, otherCampusStore, nearbyStore] }
  } })
  const campus = page(ShopList, context)
  campus.hooks.onLoad({ scope: 'campus' })
  campus.hooks.onShow()
  const nearby = page(ShopList, context)
  nearby.hooks.onLoad({ scope: 'nearby' })
  nearby.hooks.onShow()
  const all = page(ShopList, context)
  all.hooks.onLoad({ scope: 'all' })
  all.hooks.onShow()
  await tick()
  assert.deepEqual(reads, [{ scope: 'campus' }, { scope: 'nearby' }, { scope: 'all' }])
  assert.deepEqual(campus.view.visibleStores.value.map(row => row.id), [campusStore.id, otherCampusStore.id])
  assert.deepEqual(campus.view.areas.value, [campusStore.campus, otherCampusStore.campus])
  assert.deepEqual(nearby.view.areas.value, [nearbyStore.district])
  assert.deepEqual(nearby.view.visibleStores.value.map(row => row.id), [nearbyStore.id])
  campus.view.area.value = otherCampusStore.campus
  campus.view.keyword.value = '合成饮品店'
  assert.deepEqual(campus.view.visibleStores.value.map(row => row.id), [otherCampusStore.id])
  campus.view.openStore(campus.view.visibleStores.value[0].id)
  all.view.category.value = nearbyStore.category
  all.view.openStore(all.view.visibleStores.value[0].id)
  assert.deepEqual(routes, [
    ['navigate', `/pages/shops/detail?id=${otherCampusStore.id}`],
    ['navigate', `/pages/shops/detail?id=${nearbyStore.id}`],
  ])
})

test('目录先显示首屏，搜索可查到后页，跨页重名不覆盖不同分店', async (context) => {
  const calls = []
  let finish
  environment({ listStores: async (input) => {
    calls.push(input)
    if (!input.cursor)
      return { items: [campusStore], hasMore: true, cursor: 'next' }
    return new Promise((resolve) => {
      finish = resolve
    })
  } })
  const { view, hooks } = page(ShopList, context)
  hooks.onLoad({ scope: 'campus' })
  hooks.onShow()
  await tick()
  assert.equal(view.state.value, 'ready')
  assert.equal(view.visibleStores.value.length, 1)
  view.keyword.value = '乙栋'
  assert.deepEqual(calls, [{ scope: 'campus' }, { scope: 'campus', cursor: 'next' }])
  finish({ items: [campusStore, otherCampusStore], hasMore: false })
  await tick()
  assert.deepEqual(view.visibleStores.value.map(row => row.id), [otherCampusStore.id])
  assert.equal(view.stores.value.length, 2)
})

test('目录过滤空页继续读，失效的后页不覆盖重开，异常游标不误报无结果', async (context) => {
  let count = 0
  let finish
  environment({ listStores: async () => {
    ++count
    if (count === 1)
      return { items: [], hasMore: true, cursor: 'next' }
    if (count === 2)
      return new Promise((resolve) => { finish = resolve })
    return { items: [nearbyStore], hasMore: true, cursor: 'cycle' }
  } })
  const { view, hooks } = page(ShopList, context)
  hooks.onShow()
  await tick()
  assert.equal(count, 2)
  hooks.onHide()
  hooks.onShow()
  await tick()
  finish({ items: [campusStore], hasMore: true, cursor: 'late' })
  await tick()
  assert.equal(count, 4)
  assert.equal(view.incomplete.value, true)
  assert.deepEqual(view.stores.value.map(s => s.id), [nearbyStore.id])
})

test('个人评价和审核队列均可续页，返回重复数据只展示一次，重新读取隔离旧结果', async (context) => {
  for (const [component, first, second, items, reports] of [
    [Mine, 'listMine', 'listMyReports', 'rows', 'cases'],
    [Manage, 'listPending', 'listReports', 'pending', 'reports'],
  ]) {
    environment()
    const read = async cursor => cursor
      ? { items: [{ id: 'a' }, { id: 'b' }], hasMore: false }
      : { items: [{ id: 'a' }], hasMore: true, cursor: 'more' }
    Object.assign(globalThis.__campusTestShopRepository, { [first]: read, [second]: read })
    const { hooks, view } = page(component, context)
    hooks.onShow()
    await tick()
    assert.equal(view[items].value.length, 1)
    await view.loadMore()
    for (const name of [items, reports])
      assert.deepEqual(view[name].value.map(row => row.id), ['a', 'b'])
    hooks.onShow()
    await tick()
    assert.equal(view[items].value.length, 1)
    hooks.onHide()
    assert.equal(view[items].value.length, 0)
  }
})

test('同一管理员刷新保留隐藏的编辑区，网络失败可续读，撤权立即清空', async (context) => {
  environment()
  const reported = []
  let failure
  Object.assign(globalThis.__campusTestShopRepository, {
    listPending: async () => ({ items: [], hasMore: false }),
    listReports: async (cursor) => {
      reported.push(cursor)
      if (failure)
        throw Object.assign(new Error('读取失败'), { code: failure })
      return { items: [{ id: cursor || 'first' }], hasMore: !cursor, cursor: cursor ? undefined : 'second' }
    },
  })
  const { hooks, view } = page(Manage, context)
  assert.equal(view.keepDraft.value, false)
  hooks.onShow()
  await tick()
  assert.equal(view.ready.value, true)
  hooks.onHide()
  assert.equal(view.keepDraft.value, true)
  assert.equal(view.ready.value, false)
  hooks.onShow()
  assert.equal(view.ready.value, false)
  await tick()
  failure = 'NETWORK_ERROR'
  await view.loadMore()
  assert.equal(view.reports.value.length, 1)
  assert.ok(view.moreError.value)
  failure = undefined
  await view.loadMore()
  assert.deepEqual(reported, [undefined, undefined, 'second', 'second'])
  assert.equal(view.reports.value.length, 2)
  failure = 'FORBIDDEN'
  await view.refresh()
  assert.equal(view.reports.value.length, 0)
  assert.equal(view.keepDraft.value, false)
  hooks.onHide()
  assert.equal(view.keepDraft.value, false)
})

test('周边详情回目录复用上一个筛选页，直达详情或来自查询时才替换为目录', (context) => {
  const routes = environment()
  const detail = page(NearbyDetail, context).view
  const current = { route: 'pages/nearby/detail' }
  globalThis.getCurrentPages = () => [{ route: 'pages/nearby/index' }, current]
  detail.directory()
  globalThis.getCurrentPages = () => [{ route: 'pages/assistant/query' }, current]
  detail.directory()
  globalThis.getCurrentPages = () => [current]
  detail.directory()
  assert.deepEqual(routes, [
    ['back'],
    ['redirect', '/pages/nearby/index'],
    ['redirect', '/pages/nearby/index'],
  ])
})

test('统一目录识别服务端关闭并能返回两张原目录', async (context) => {
  let reads = 0
  const routes = environment({ listStores: async () => {
    reads++
    throw Object.assign(new Error('合成关闭回执'), { code: 'FEATURE_DISABLED' })
  } })
  const directory = page(ShopList, context)
  directory.hooks.onLoad({ scope: 'all' })
  directory.hooks.onShow()
  await tick()
  assert.equal(directory.view.state.value, 'closed')
  globalThis.__campusTestShopFeature = false
  await directory.view.refresh()
  assert.equal(reads, 1)
  directory.view.openDirectory('campus')
  directory.view.openDirectory('nearby')
  globalThis.getCurrentPages = () => [{ route: 'pages/services/index' }, { route: 'pages/shops/index' }]
  directory.view.openDirectory('campus')
  assert.deepEqual(routes, [['redirect', '/pages/services/index'], ['redirect', '/pages/nearby/index'], ['back']])
})

test('旧分享只就已发布的确切资料 ID 查映射，普通、撤下或读取关闭的资料保留旧路径', async (context) => {
  const lookups = []
  const routes = environment({
    materials: [
      { id: 'demo_service_store', result: material('demo_service_store', 'service') },
      { id: 'demo_nearby_store', result: material('demo_nearby_store', 'nearby') },
      { id: 'demo_service_normal', result: material('demo_service_normal', 'service') },
      { id: 'demo_nearby_closed', result: material('demo_nearby_closed', 'nearby') },
      { id: 'demo_service_withdrawn', result: material('demo_service_withdrawn', 'service', 'withdrawn') },
    ],
    findStore: async (lookup) => {
      lookups.push(lookup)
      if (lookup.materialId === 'demo_nearby_closed')
        throw Object.assign(new Error('合成关闭回执'), { code: 'FEATURE_DISABLED' })
      return lookup.materialId.endsWith('_store') ? { storeId: campusStore.id } : {}
    },
  })
  const oldShare = async (component, id) => {
    const current = page(component, context)
    current.hooks.onLoad({ id })
    current.hooks.onShow()
    await tick()
    return current.view
  }
  await oldShare(ServiceDetail, 'demo_service_store')
  await oldShare(NearbyDetail, 'demo_nearby_store')
  const ordinary = await oldShare(ServiceDetail, 'demo_service_normal')
  const closed = await oldShare(NearbyDetail, 'demo_nearby_closed')
  const withdrawn = await oldShare(ServiceDetail, 'demo_service_withdrawn')
  assert.deepEqual(lookups, [
    { kind: 'service', materialId: 'demo_service_store' },
    { kind: 'nearby', materialId: 'demo_nearby_store' },
    { kind: 'service', materialId: 'demo_service_normal' },
    { kind: 'nearby', materialId: 'demo_nearby_closed' },
  ])
  assert.equal(ordinary.service.value.id, 'demo_service_normal')
  assert.equal(closed.place.value.id, 'demo_nearby_closed')
  assert.equal(withdrawn.state.value, 'withdrawn')
  assert.deepEqual(routes, [
    ['redirect', `/pages/shops/detail?id=${campusStore.id}`],
    ['redirect', `/pages/shops/detail?id=${campusStore.id}`],
  ])
})

test('离开旧详情后到达的门店映射不会替换用户当前页面', async (context) => {
  let complete
  const routes = environment({
    materials: [{ id: 'demo_nearby_slow', result: material('demo_nearby_slow', 'nearby') }],
    findStore: () => new Promise((resolve) => { complete = resolve }),
  })
  const oldShare = page(NearbyDetail, context)
  oldShare.hooks.onLoad({ id: 'demo_nearby_slow' })
  oldShare.hooks.onShow()
  await tick()
  oldShare.hooks.onHide()
  complete({ storeId: nearbyStore.id })
  await tick()
  assert.deepEqual(routes, [])
})
