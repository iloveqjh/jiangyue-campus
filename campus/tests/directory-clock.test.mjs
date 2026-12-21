/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { default: ServicesPage } = await import('../src/pages/services/index.vue')
const { default: AffairsPage } = await import('../src/pages/student-affairs/index.vue')
const { default: SearchPage } = await import('../src/pages/search/index.vue')

test('the student affairs empty-state action preserves a services directory already in the page stack', (context) => {
  const previousUni = globalThis.uni
  const previousPages = globalThis.getCurrentPages
  const previousRepository = globalThis.__campusTestMaterialsRepository
  const previousHooks = globalThis.__campusTestHooks
  const navigateBack = context.mock.fn()
  const navigateTo = context.mock.fn()
  globalThis.uni = { ...previousUni, navigateBack, navigateTo }
  globalThis.__campusTestMaterialsRepository = { mode: 'local' }
  globalThis.__campusTestHooks = {}
  context.after(() => {
    globalThis.uni = previousUni
    globalThis.getCurrentPages = previousPages
    globalThis.__campusTestMaterialsRepository = previousRepository
    globalThis.__campusTestHooks = previousHooks
  })

  setActivePinia(createPinia())
  const scope = effectScope()
  context.after(() => scope.stop())
  const view = scope.run(() => AffairsPage.setup({}, { expose() {} }))

  globalThis.getCurrentPages = () => [{ route: 'pages/services/index' }, { route: 'pages/student-affairs/index' }]
  view.openServices()
  assert.equal(navigateBack.mock.callCount(), 1)
  assert.equal(navigateTo.mock.callCount(), 0)

  globalThis.getCurrentPages = () => [{ route: 'pages/assistant/query' }, { route: 'pages/student-affairs/index' }]
  view.openServices()
  assert.equal(navigateBack.mock.callCount(), 1)
  assert.deepEqual(navigateTo.mock.calls[0].arguments, [{ url: '/pages/services/index' }])
})

for (const [name, component] of [['services', ServicesPage], ['student affairs', AffairsPage], ['campus search', SearchPage]]) {
  test(`${name} directory owns one ticking clock and releases it on hide, unload and disposal`, (context) => {
    // Compile and run the real SFC. All material reads and clocks stay in memory.
    const start = Date.parse('2040-05-02T23:59:00+08:00')
    context.mock.timers.enable({ apis: ['Date'], now: start })
    const listPublished = context.mock.fn(async () => ({ items: [], hasMore: false }))
    globalThis.__campusTestMaterialsRepository = { mode: 'local', listPublished }
    globalThis.__campusTestHooks = {}
    setActivePinia(createPinia())
    const clocks = new Map()
    let id = 0
    context.mock.method(globalThis, 'setInterval', (callback, delay) => {
      clocks.set(++id, { callback, delay })
      return id
    })
    context.mock.method(globalThis, 'clearInterval', timer => clocks.delete(timer))
    const scope = effectScope()
    context.after(() => scope.stop())
    const view = scope.run(() => component.setup({}, { expose() {} }))
    const hooks = globalThis.__campusTestHooks
    if (component === SearchPage)
      hooks.onLoad({ browse: '1' })

    hooks.onShow()
    assert.equal(clocks.size, 1)
    const clock = [...clocks.values()][0]
    assert.equal(clock.delay, 60_000)
    const previous = view.now.value
    const reads = listPublished.mock.callCount()
    clock.callback()
    assert.notEqual(view.now.value, previous, 'the current directory still updates its time-dependent labels')
    assert.equal(listPublished.mock.callCount(), reads)
    context.mock.timers.setTime(start + 60_000)
    clock.callback()
    clock.callback()
    assert.equal(listPublished.mock.callCount(), reads + 1, '午夜重新向资料仓库核对一次')

    hooks.onShow()
    assert.equal(clocks.size, 1, 'repeated show replaces the old interval')
    hooks.onHide()
    assert.equal(clocks.size, 0)
    hooks.onShow()
    assert.equal(clocks.size, 1)
    hooks.onUnload()
    assert.equal(clocks.size, 0, 'navigateBack unloads a page without requiring a prior hide callback')
    hooks.onUnload()
    assert.equal(clocks.size, 0, 'cleanup is idempotent')

    hooks.onShow()
    assert.equal(clocks.size, 1)
    scope.stop()
    assert.equal(clocks.size, 0, 'disposing the Vue scope also releases the interval')
  })
}
