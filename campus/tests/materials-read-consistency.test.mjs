/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, reactive } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { createCloudMaterialsRepository } = await import('../src/repositories/materials/cloud.ts')
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { createWorkshopRepository, setWorkshopActor } = await import('../src/repositories/materials/workshop.ts')
const { default: SearchPage } = await import('../src/pages/search/index.vue')
const { default: ServicePage } = await import('../src/pages/services/detail.vue')
const { default: NearbyPage } = await import('../src/pages/nearby/detail.vue')
const { default: AffairsPage } = await import('../src/pages/student-affairs/index.vue')
const { default: HomePinButton } = await import('../src/components/HomePinButton.vue')
const { default: HomeQuickTools } = await import('../src/components/HomeQuickTools.vue')
const { useHomePreferences } = await import('../src/stores/home-preferences.ts')
const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')

async function cloudAccounts() {
  const db = memoryDb()
  const api = createApi(db, { moderation: { check: async () => 'pass' } })
  const maintainer = 'synthetic-maintainer'
  assert.equal((await api({ action: 'activateMyCommunityAccount', input: { confirm: true } }, maintainer)).ok, true)
  const [user] = db.collections.get('users').values()
  await db.set('users', user._id, { ...user, role: 'admin' })
  const repo = actor => createCloudMaterialsRepository((action, input) => api({ action, input }, actor))
  return { reader: repo('synthetic-reader'), writer: repo(maintainer) }
}

function page(component, context, props = {}) {
  const scope = effectScope()
  const hooks = globalThis.__campusTestHooks = {}
  const view = scope.run(() => component.setup(props, { expose() {}, emit() {} }))
  context.after(() => {
    hooks.onUnload?.()
    scope.stop()
  })
  return { view, hooks }
}

test('周边收藏旧链接与本机目录在北京时间跨日后重新读取同一资料', async (context) => {
  const start = Date.parse('2040-05-01T23:59:59+08:00')
  context.mock.timers.enable({ apis: ['Date'], now: start })
  const storage = new Map()
  let route
  globalThis.uni = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    navigateTo: ({ url, success }) => {
      route = new URL(url, 'https://synthetic.invalid')
      success?.()
    },
  }
  const id = 'preview_synthetic-square'
  const row = {
    id,
    kind: 'nearby',
    state: 'published',
    applicableTo: '隔离校区',
    effectiveFrom: '2040-05-02',
    effectiveThrough: '2040-05-02',
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    content: { id, name: '合成广场', category: 'weekend', summary: '合成路线', reason: '', suitableFor: '', departurePoint: '', locationVerified: false, source: '合成来源', verifiedAt: '2040-05-01', evidence: 'public-source' },
  }
  setActivePinia(createPinia())
  globalThis.__campusTestMaterialsRepository = createLocalMaterialsRepository([row])
  const search = page(SearchPage, context)
  search.hooks.onLoad({ browse: '1' })
  search.view.query.value = '合成广场'
  const shortcuts = page(HomeQuickTools, context, { tools: [{ kind: 'nearby', id, title: '曾收藏的地点' }] }).view
  shortcuts.openTool(shortcuts.shortcuts.value[0].url)
  assert.equal(route.pathname, '/pages/nearby/detail')
  const saved = page(NearbyPage, context)
  saved.hooks.onLoad(Object.fromEntries(route.searchParams))
  for (const [clock, state, notice] of [
    [start, 'not-yet-effective', /尚未生效/],
    [start + 1000, 'published', /有效期 2040-05-02 至 2040-05-02/],
    [start + 1000 + 86400000, 'expired', /已过有效期/],
  ]) {
    context.mock.timers.setTime(clock)
    search.hooks.onShow()
    await tick()
    const result = search.view.visibleAnswers.value.find(item => item.sourceId === id)
    assert.equal(Boolean(result), state === 'published')
    if (result)
      assert.match(result.metadata.join(' · '), notice)
    search.hooks.onHide()
    saved.hooks.onShow()
    await tick()
    assert.equal(saved.view.state.value, state)
    assert.match(state === 'published' ? saved.view.periodLabel.value : saved.view.readNotice.value.title, notice)
    assert.equal(saved.view.place.value?.summary, state === 'published' ? row.content.summary : undefined)
    saved.hooks.onHide()
  }
})

test('学生从具体详情与事务目录替换首页入口，取消、写失败和切换目标都保留原顺序', async (context) => {
  const storage = new Map()
  const dialogs = []
  const routes = []
  let rejectWrites = false
  globalThis.uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync(key, value) {
      if (rejectWrites)
        throw new Error('write failed')
      storage.set(key, structuredClone(value))
    },
    showToast() {},
    showModal: options => dialogs.push(options.content),
    navigateTo: ({ url, success }) => {
      routes.push(url)
      success()
    },
  }
  setActivePinia(createPinia())
  const repo = createWorkshopRepository(createLocalMaterialsRepository([], CAMPUS_SERVICE_MATERIALS))
  globalThis.__campusTestMaterialsRepository = repo
  const prefs = useHomePreferences()
  const service = page(ServicePage, context)
  const nearby = page(NearbyPage, context)
  const guide = page(AffairsPage, context)
  const busId = 'material_initial_campus-bus-907'
  const shopId = 'demo_material_bookshop'
  service.hooks.onLoad({ id: busId })
  service.hooks.onShow()
  nearby.hooks.onLoad({ id: shopId })
  nearby.hooks.onShow()
  await tick()
  const bus = service.view.pinTarget.value
  const shop = nearby.view.pinTarget.value
  const affairs = guide.view.pinTarget
  assert.deepEqual(bus, { kind: 'service', id: busId, title: service.view.service.value.name })
  assert.deepEqual(shop, { kind: 'nearby', id: shopId, title: nearby.view.place.value.name })
  assert.deepEqual(affairs, { kind: 'affairs' })
  const props = reactive({ target: undefined, removeOnly: false })
  const pin = page(HomePinButton, context, props).view
  const initial = [...prefs.preferences.tools]
  assert.equal(initial.length, 7)
  assert.equal(pin.pinned.value, false)
  pin.toggle()
  assert.equal(pin.choosing.value, false)
  props.target = { kind: 'nearby', id: shopId, title: '' }
  pin.toggle()
  assert.equal(pin.canAdd.value, false)
  assert.equal(pin.choosing.value, false)
  props.target = bus
  pin.toggle()
  assert.deepEqual(pin.choices.value.map(item => item.tool), initial)
  pin.choosing.value = false
  assert.deepEqual(prefs.preferences.tools, initial)
  pin.toggle()
  props.target = shop
  assert.equal(pin.choosing.value, false)
  pin.replace(initial[2])
  assert.deepEqual(prefs.preferences.tools, initial)

  props.target = bus
  pin.toggle()
  rejectWrites = true
  pin.replace(initial[2])
  assert.match(dialogs.at(-1), /未能保存/)
  assert.equal(pin.choosing.value, true)
  assert.deepEqual(prefs.preferences.tools, initial)
  rejectWrites = false
  pin.replace(initial[2])
  assert.equal(pin.choosing.value, false)
  assert.equal(pin.pinned.value, true)
  props.target = shop
  pin.toggle()
  pin.replace(initial[6])
  props.target = affairs
  pin.toggle()
  pin.replace(initial[4])

  setActivePinia(createPinia())
  const reopened = useHomePreferences()
  reopened.refresh()
  const expected = [...initial]
  expected[2] = bus
  expected[6] = shop
  expected[4] = affairs
  assert.deepEqual(reopened.preferences.tools, expected)
  const tools = page(HomeQuickTools, context, { tools: reopened.preferences.tools }).view
  for (const index of [2, 6, 4])
    tools.openTool(tools.shortcuts.value[index].url)
  assert.deepEqual(routes, [
    `/pages/services/detail?id=${busId}`,
    `/pages/nearby/detail?id=${shopId}`,
    '/pages/student-affairs/index',
  ])

  setWorkshopActor('maintainer')
  try {
    await repo.withdraw(shopId, nearby.view.material.value.revision, 'withdraw-pinned-shop')
  }
  finally {
    setWorkshopActor('student-a')
  }
  const reopenedShop = page(NearbyPage, context)
  reopenedShop.hooks.onLoad({ id: new URL(routes[1], 'https://synthetic.invalid').searchParams.get('id') })
  reopenedShop.hooks.onShow()
  await tick()
  assert.equal(reopenedShop.view.state.value, 'withdrawn')
  assert.equal(reopenedShop.view.place.value, undefined)
  props.target = reopenedShop.view.pinTarget.value
  props.removeOnly = true
  const expired = page(HomePinButton, context, props).view
  assert.equal(expired.pinned.value, true)
  expired.toggle()
  expired.toggle()
  assert.equal(expired.pinned.value, false)
  assert.equal(expired.choosing.value, false)
  assert.deepEqual(reopened.preferences.tools, expected.slice(0, 6))
})

for (const mode of ['workshop', 'cloud']) {
  test(`${mode} search and original service link re-read a correction and withdrawal on page return`, async (context) => {
    const storage = new Map()
    let target
    globalThis.uni = {
      getStorageSync: key => structuredClone(storage.get(key) ?? ''),
      setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
      navigateTo: ({ url }) => { target = new URL(url, 'https://synthetic.invalid') },
    }
    const accounts = mode === 'cloud'
      ? await cloudAccounts()
      : {
          reader: createWorkshopRepository(createLocalMaterialsRepository()),
          writer: createWorkshopRepository(createLocalMaterialsRepository()),
        }
    async function maintain(change) {
      if (mode === 'workshop')
        setWorkshopActor('maintainer')
      try {
        return await change(accounts.writer)
      }
      finally {
        if (mode === 'workshop')
          setWorkshopActor('student-a')
      }
    }
    const input = {
      kind: 'service',
      applicableTo: '隔离测试',
      content: {
        name: '合成服务窗口',
        category: 'living',
        summary: '位于甲栋',
        source: '合成来源',
        verifiedAt: '2026-11-28',
        dataStatus: 'verified',
      },
    }
    const original = await maintain(repo => repo.save(input, 'create-synthetic-window'))
    setActivePinia(createPinia())
    globalThis.__campusTestMaterialsRepository = accounts.reader
    const search = page(SearchPage, context)
    const detail = page(ServicePage, context)
    search.hooks.onLoad({ browse: '1' })
    search.view.query.value = '合成服务窗口'
    search.hooks.onShow()
    await tick()
    const [found] = search.view.visibleAnswers.value
    assert.equal(found.snippet, '位于甲栋')
    search.view.openResult(found)
    assert.equal(target.pathname, '/pages/services/detail')
    assert.equal(target.searchParams.get('id'), original.id)
    detail.hooks.onLoad({ id: target.searchParams.get('id') })
    detail.hooks.onShow()
    await tick()
    assert.equal(detail.view.service.value.summary, found.snippet)
    detail.hooks.onHide()

    const revised = await maintain(repo => repo.save({
      ...input,
      materialId: original.id,
      expectedRevision: original.revision,
      content: { ...input.content, summary: '迁至乙栋' },
    }, 'revise-synthetic-window'))
    search.hooks.onShow()
    await tick()
    assert.deepEqual(search.view.visibleAnswers.value.map(row => [row.sourceId, row.snippet]), [[original.id, '迁至乙栋']])
    detail.hooks.onShow()
    await tick()
    assert.equal(detail.view.material.value.revision, revised.revision)
    assert.equal(detail.view.service.value.summary, search.view.visibleAnswers.value[0].snippet)
    detail.hooks.onHide()

    await maintain(repo => repo.withdraw(original.id, revised.revision, 'withdraw-synthetic-window'))
    search.hooks.onShow()
    await tick()
    assert.deepEqual(search.view.visibleAnswers.value, [])
    detail.hooks.onShow()
    await tick()
    assert.equal(detail.view.state.value, 'withdrawn')
    assert.equal(detail.view.service.value, undefined)
  })
}
