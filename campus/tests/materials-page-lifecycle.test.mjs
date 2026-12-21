/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia } from 'pinia'
import { byClass, compileComponent, dataModule, element, gate, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const hooksModule = dataModule(['onLoad', 'onShow', 'onHide', 'onUnload', 'onShareAppMessage', 'onShareTimeline']
  .map(name => `export const ${name} = cb => { globalThis.__campusTestHooks.${name} = cb }`).join('\n'))
const nearbyModules = {
  '@dcloudio/uni-app': hooksModule,
  '../../repositories/materials': dataModule('export const materialsPreviewEnabled = false'),
}
const { default: Directory } = await import(compileComponent('../src/pages/nearby/index.vue', nearbyModules))
const { default: Detail } = await import(compileComponent('../src/pages/nearby/detail.vue', nearbyModules))

async function page(t, component, query = {}) {
  const hooks = globalThis.__campusTestHooks = {}
  const root = element('root')
  const app = renderer.createApp(component)
  app.use(createPinia())
  app.component('scroll-view', { setup: (_, { slots }) => () => slots.default?.() })
  const state = app.mount(root).$.setupState
  t.after(() => app.unmount())
  hooks.onLoad?.(query)
  hooks.onShow()
  await tick()
  return { root, hooks, state }
}

function places(t) {
  const now = Date.parse('2040-05-02T23:59:55+08:00')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  globalThis.uni = { getStorageSync: () => '' }
  const rows = ['weekend', 'food', 'food', 'weekend'].map((category, index) => {
    const id = `preview_${index}`
    return { id, kind: 'nearby', state: 'published', revision: 1, content: { id, name: `合成地点${index}`, category } }
  })
  rows[0].effectiveThrough = '2040-05-02'
  rows[1].effectiveThrough = '2040-05-03'
  const repo = globalThis.__campusTestMaterialsRepository = createLocalMaterialsRepository(rows)
  return { list: t.mock.method(repo, 'listPublished'), get: t.mock.method(repo, 'get') }
}

test('周边目录跨日仅重读一次，条目减至三项后仍能清除分类，隐藏和卸载不再刷新', async (t) => {
  const { list } = places(t)
  const { root, hooks, state } = await page(t, Directory)
  hooks.onShow()
  state.category = 'weekend'
  assert.equal(state.visible.length, 2)
  t.mock.timers.tick(5000)
  await tick()
  assert.equal(list.mock.callCount(), 2)
  assert.deepEqual(state.visible.map(item => item.id), ['preview_3'])
  byClass(root, 'filters').children.find(child => child.tag === 'button').props.onClick()
  assert.equal(state.visible.length, 3)
  hooks.onHide()
  t.mock.timers.tick(86400000)
  assert.equal(list.mock.callCount(), 2)
  hooks.onShow()
  await tick()
  assert.equal(state.visible.length, 2)
  hooks.onUnload()
  t.mock.timers.tick(86400000)
  assert.equal(list.mock.callCount(), 3)
})

test('周边详情留在前台跨日后清空旧地点，重新确认期间不可导航，连续跨日不漏更新', async (t) => {
  const { get } = places(t)
  const { hooks, state } = await page(t, Detail, { id: 'preview_1' })
  assert.equal(state.place.name, '合成地点1')
  t.mock.timers.tick(5000)
  assert.equal(state.place, undefined)
  await tick()
  assert.equal(state.state, 'published')
  t.mock.timers.tick(86400000)
  await tick()
  assert.equal(state.state, 'expired')
  assert.equal(state.place, undefined)
  hooks.onUnload()
  t.mock.timers.tick(86400000)
  assert.equal(get.mock.callCount(), 3)
})

test('跨日重新核对时断网不再展示旧地点，重试能读取到期结果', async (t) => {
  const { get } = places(t)
  globalThis.uni.getNetworkType = ({ success }) => success({ networkType: 'none' })
  const { state } = await page(t, Detail, { id: 'preview_0' })
  assert.equal(state.place.name, '合成地点0')
  get.mock.mockImplementationOnce(() => Promise.reject(new Error('合成断网')))
  t.mock.timers.tick(5000)
  await tick()
  assert.equal(state.state, 'offline')
  assert.equal(state.place, undefined)
  await state.refresh(true)
  assert.equal(state.state, 'expired')
})

test('学习资源核对链接时切走或直接返回，旧响应不能写剪贴板，重进后可立即再点复制', async (t) => {
  const writes = []
  globalThis.uni = {
    setClipboardData({ data, success }) {
      writes.push(data)
      success()
    },
    showToast() {},
  }
  const resource = { id: 'r', title: '合成资料', url: 'https://synthetic.invalid/r', type: 'notes', status: 'verified' }
  let waiting
  globalThis.__testCatalog = {
    groups: [{ id: 'g', canonicalName: '合成课程', aliases: [], resources: [resource] }],
    status: 'ready',
    refresh: () => waiting?.hold(),
  }
  const { default: Resources } = await import(compileComponent('../src/pages/course-resources/index.vue', {
    '@dcloudio/uni-app': hooksModule,
    '../../repositories/course-resources': dataModule('export const liveCourseResourceLinks = true, courseResourceCatalog = globalThis.__testCatalog'),
  }))
  for (const leave of ['onUnload', 'onHide']) {
    const { hooks, root } = await page(t, Resources, { groupId: 'g', resourceId: 'r' })
    const copy = () => byClass(root, 'copy-button').props.onClick()
    const pending = waiting = gate()
    copy()
    await pending.ready
    hooks[leave]()
    waiting = undefined
    if (leave === 'onHide') {
      hooks.onShow()
      copy()
      await tick()
      assert.deepEqual(writes, [resource.url])
    }
    pending.release()
    await tick()
    assert.deepEqual(writes, leave === 'onHide' ? [resource.url] : [])
  }
})
