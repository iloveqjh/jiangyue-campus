/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { reducedMotion, syncMotion, toggleMotion, updateDock } from '../src/utils/motion.ts'

const source = name => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8')
const manifest = JSON.parse(source('pages.json')).tabBar

function gesture() {
  const script = { exports: {} }
  vm.runInNewContext(source('custom-tab-bar/dock.wxs'), { module: script })
  const state = {}
  const events = []
  const views = new Map()
  function view(name) {
    if (!views.has(name)) {
      const classes = new Set()
      views.set(name, {
        classes,
        addClass: c => classes.add(c),
        removeClass: c => classes.delete(c),
        setStyle(style) {
          this.transform = style.transform
        },
      })
    }
    return views.get(name)
  }
  const owner = {
    getState: () => state,
    selectComponent: view,
    callMethod: (name, data) => events.push([name, data.index, data.from]),
  }
  const dataset = { box: { top: 660, left: 10, width: 320 }, selected: 0, quiet: false }
  let timeStamp = 100
  function fire(name, clientX, clientY = 690, count = name === 'end' ? 0 : 1) {
    const pt = { clientX, clientY }
    timeStamp += 12
    script.exports[name]({
      instance: view('.dock'),
      touches: Array.from({ length: count }).fill(pt),
      changedTouches: [pt],
      currentTarget: { dataset },
      timeStamp,
    }, owner)
  }
  return { view, fire, dataset, events, reset: () => script.exports.reset(1, 0, owner) }
}

test('微信视图层折返只在释放时选中最后一格，途经发布不触发跳转', () => {
  const { fire, dataset, view, events, reset } = gesture()
  fire('start', 42)
  assert.ok(view('.slot0').classes.has('down'))
  fire('move', 48)
  assert.ok(!view('.dock').classes.has('drag'))
  fire('move', 170)
  assert.equal(view('.pointer').transform, 'translateX(200%)')
  fire('move', 298)
  assert.ok(view('.slot4').classes.has('near'))
  fire('move', 242)
  assert.ok(view('.slot3').classes.has('near'))
  assert.ok(!view('.slot4').classes.has('near'))
  assert.deepEqual(events, [])
  fire('end', 242)
  reset()
  dataset.idx = 0
  fire('tap', 242)
  assert.deepEqual(events, [['choose', 3, 3.125]])
  assert.ok(!view('.dock').classes.has('drag'))
  dataset.idx = 2
  fire('start', 170)
  fire('end', 170)
  fire('tap', 170)
  assert.deepEqual(events[1], ['choose', 2, undefined])
})

test('微信底栏拒绝纵向和多指，移出或取消只复位，减少动态仍能选页', () => {
  for (const trigger of ['cancel', 'outside', 'multiple', 'vertical', 'quiet']) {
    const { fire, dataset, events, view } = gesture()
    dataset.quiet = trigger === 'quiet'
    fire('start', 42)
    if (trigger === 'vertical')
      fire('move', 42, 702)
    fire('move', 170)
    if (trigger === 'cancel')
      fire('cancel', 170)
    if (trigger === 'outside')
      fire('move', 180, 620)
    if (trigger === 'multiple')
      fire('move', 170, 690, 2)
    fire('end', 234)
    dataset.idx = 3
    fire('tap', 234)
    if (trigger === 'quiet') {
      assert.equal(view('.pointer').transform, undefined)
      assert.deepEqual(events, [['choose', 3, 3]])
    }
    else {
      assert.ok(events.length <= 1)
      assert.ok(events.every(([, i]) => i === 0))
    }
  }
})

function runtime() {
  let component
  const app = {}
  const requests = []
  const failures = []
  const pages = []
  const wx = {
    getAppBaseInfo: () => ({ theme: 'dark' }),
    switchTab: options => requests.push(options),
    showToast: message => failures.push(message),
  }
  vm.runInNewContext(source('custom-tab-bar/index.js'), {
    Component: (definition) => { component = definition },
    getApp: () => app,
    getCurrentPages: () => pages,
    wx,
  })
  const bars = new Map()
  function show(index) {
    const old = pages[0]?.getTabBar?.()
    if (old)
      component.pageLifetimes.hide.call(old)
    const first = !bars.has(index)
    const bar = bars.get(index) || {
      data: structuredClone(component.data),
      setData: patch => Object.assign(bar.data, patch),
      ...component.methods,
      measure() {},
    }
    bars.set(index, bar)
    pages[0] = { route: manifest.list[index].pagePath, getTabBar: () => bar }
    if (first)
      component.lifetimes.attached.call(bar)
    component.pageLifetimes.show.call(bar)
    if (first)
      component.lifetimes.ready.call(bar)
    return bar
  }
  return { app, requests, failures, show, pages }
}

test('五个原生标签与路由、主题图标对应，冷进、代码跳转和返场以当前路由为准', () => {
  const { requests, show } = runtime()
  const profile = show(4)
  assert.equal(profile.data.pos, 400)
  assert.equal(profile.data.landing, false)
  assert.equal(profile.data.dark, true)
  const theme = JSON.parse(source('theme.json'))
  assert.equal(manifest.custom, true)
  assert.equal(profile.data.tabs.length, 5)
  profile.data.tabs.forEach(({ route, title, icon }, i) => {
    const item = manifest.list[i]
    assert.equal(item.pagePath, route)
    assert.equal(item.text, title)
    for (const mode of ['dark', 'light']) {
      for (const selected of [false, true]) {
        const key = (selected ? item.selectedIconPath : item.iconPath).slice(1)
        assert.equal(theme[mode][key], `static/tabbar/${icon}${selected ? '-active' : ''}${mode === 'dark' ? '-dark' : ''}.png`)
      }
    }
  })
  profile.choose({ index: 4, from: 3.7 })
  assert.equal(requests.length, 0)
  profile.choose({ index: 0 })
  assert.equal(requests[0].url, '/pages/index')
  const home = show(0)
  requests[0].success()
  assert.equal(home.data.from, 400)
  assert.equal(home.data.ms, 245)
  assert.equal(home.data.landing, true)
  assert.equal(show(4).data.pos, 400)
  assert.equal(profile.data.landing, false)
})

test('快速改点仅追到最新请求，旧回调不覆盖下次，失败复位，挂起清除待切换', () => {
  const { app, requests, show, failures } = runtime()
  const home = show(0)
  home.choose({ index: 4 })
  home.choose({ index: 2 })
  home.choose({ index: 3 })
  assert.equal(requests.length, 1)
  const profile = show(4)
  requests[0].success()
  assert.equal(requests.length, 2)
  assert.equal(requests[1].url, '/pages/assistant/index')
  requests[0].fail()
  assert.equal(failures.length, 0)
  requests[1].fail()
  assert.equal(profile.data.pos, 400)
  assert.equal(failures.length, 1)
  profile.choose({ index: 2, from: 2.3 })
  profile.choose({ index: 0 })
  app.jyDock.suspend = true
  profile.updateDock()
  requests[2].success()
  assert.equal(requests.length, 3)
  assert.equal(show(4).data.pos, 400)
})

test('跳转未结束时取消新拖动不追加请求，目标页面后就绪也只追随最后一次选择', () => {
  const { requests, show, pages } = runtime()
  const home = show(0)
  home.choose({ index: 3 })
  const first = home.data.alternate
  home.choose({ index: 0, from: 1.7, cancelled: true })
  assert.notEqual(first, home.data.alternate)
  const assistant = show(3)
  requests[0].success()
  assert.equal(requests.length, 1)
  assistant.choose({ index: 1 })
  assistant.choose({ index: 4 })
  pages[0] = { route: manifest.list[1].pagePath }
  requests[1].success()
  assert.equal(requests.length, 2)
  show(1)
  assert.equal(requests.length, 3)
  assert.equal(requests[2].url, '/pages/profile')
})

test('底栏尺寸重算中断旧拖动和残余点击，下一次点击仍有效', () => {
  const { fire, events, reset, dataset } = gesture()
  fire('start', 42)
  fire('move', 170)
  reset()
  dataset.box.width = 640
  dataset.idx = 2
  fire('end', 330)
  fire('tap', 330)
  assert.deepEqual(events, [])
  fire('start', 330)
  fire('end', 330)
  fire('tap', 330)
  assert.deepEqual(events, [['choose', 2, undefined]])
})

test('未读和待审共用小红点，减少动态不覆盖小粤偏好，存储异常保留原设置', (t) => {
  const { app, pages, show } = runtime()
  const home = show(0)
  let saved = false
  let failed = false
  globalThis.getApp = () => app
  globalThis.getCurrentPages = () => pages
  globalThis.uni = {
    getStorageSync: () => saved,
    setStorageSync: (key, value) => {
      assert.equal(key, 'nanyue:reduce-motion')
      if (failed)
        throw new Error('out of storage')
      saved = value
    },
    showToast() {},
  }
  t.after(() => {
    saved = false
    syncMotion()
    delete globalThis.uni
    delete globalThis.getApp
    delete globalThis.getCurrentPages
  })
  syncMotion()
  assert.equal(updateDock({ dot: true }), true)
  assert.equal(home.data.dot, true)
  toggleMotion()
  assert.equal(home.data.quiet, true)
  const campus = show(1)
  assert.equal(campus.data.dot, true)
  assert.equal(campus.data.quiet, true)
  failed = true
  toggleMotion()
  assert.equal(reducedMotion.value, true)
  updateDock({ dot: false })
  assert.equal(show(0).data.dot, false)
})
