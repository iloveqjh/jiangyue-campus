/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as waitForImmediate, setTimeout as waitForTimer } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick, reactive } from 'vue'
import { h5Viewport, mountSetup } from './helpers/mount-setup.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { defaultLayout, homeTools, homeToolView, maxQuickTools, readHomePreferences, useHomePreferences } = await import('../src/stores/home-preferences.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const { agendaKey, agendaStorageKey } = await import('../src/services/agenda/local-book.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useAcademicSession } = await import('../src/stores/academic-preview-session.ts')
const { useCampusAccount } = await import('../src/stores/campus-account.ts')
const { useTimetableStore } = await import('../src/stores/timetable.ts')
const { default: Home } = await import('../src/pages/index.vue')
const { default: HomeQuickTools } = await import('../src/components/HomeQuickTools.vue')
const { default: HomeLayoutEditor } = await import('../src/components/HomeLayoutEditor.vue')
const { default: HomePinButton } = await import('../src/components/HomePinButton.vue')
const { default: CampusServices } = await import('../src/pages/services/index.vue')
const { default: FloatingAssistant } = await import('../src/components/FloatingAssistant.vue')

test('首页工具去重、常用区始终可编辑，旧布局能补上新增区块', () => {
  const recovered = readHomePreferences({
    tools: ['nearby', 'nearby', 'removed', 'table'],
    sections: ['posts', 'course', 'posts', 'removed'],
    hidden: ['tools', 'course', 'removed'],
    height: 2,
  })
  assert.deepEqual(recovered.tools, ['nearby', 'table'])
  assert.deepEqual(recovered.sections, ['posts', 'course', 'agenda', 'tools', 'affairs'])
  assert.deepEqual(recovered.hidden, ['course'])
  assert.equal(recovered.height, 1)
  assert.deepEqual(readHomePreferences({ sections: ['course', 'tools', 'affairs', 'posts'] }).sections, defaultLayout().sections)
  const rearranged = { sections: ['course', 'tools', 'posts', 'affairs', 'agenda'], hidden: ['agenda'] }
  assert.deepEqual(readHomePreferences(rearranged).sections, rearranged.sections)
  assert.deepEqual(readHomePreferences(rearranged).hidden, rearranged.hidden)
  assert.deepEqual(readHomePreferences({ tools: ['removed'] }).tools, defaultLayout().tools)
})
test('保存、重开和恢复首页时保留静态模式；写入失败可沿用旧偏好重试', () => {
  setActivePinia(createPinia())
  let saved
  let fail = false
  globalThis.uni = {
    getStorageSync: () => saved && structuredClone(saved),
    setStorageSync: (_key, value) => {
      if (fail)
        throw new Error('full')
      saved = structuredClone(value)
    },
  }
  const prefs = useHomePreferences()
  assert.equal(prefs.update({ tools: ['nearby', 'affairs'], hidden: ['course'] }), true)
  assert.equal(prefs.update({ motion: false, floating: true, side: 'left' }), true)
  setActivePinia(createPinia())
  const reloaded = useHomePreferences()
  reloaded.refresh()
  assert.deepEqual(reloaded.preferences.tools, ['nearby', { kind: 'affairs' }])
  assert.deepEqual(reloaded.preferences.hidden, ['course'])
  assert.equal(reloaded.preferences.motion, false)
  fail = true
  assert.equal(reloaded.update(defaultLayout()), false)
  assert.deepEqual(reloaded.preferences.hidden, ['course'])
  assert.ok(reloaded.error)
  fail = false
  assert.equal(reloaded.update(defaultLayout()), true)
  assert.deepEqual(reloaded.preferences.hidden, defaultLayout().hidden)
  assert.equal(reloaded.preferences.floating, true)
  assert.equal(reloaded.preferences.motion, false)
})

test('已隐藏动态的学生重开首页时不拉帖子，恢复显示后立即拉取', async (t) => {
  for (const feedV2Enabled of [false, true]) {
    setActivePinia(createPinia())
    const storage = new Map()
    globalThis.uni = {
      getStorageSync: key => structuredClone(storage.get(key) ?? ''),
      setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
      pageScrollTo() {},
      showToast() {},
    }
    globalThis.__campusTestCommunityRepository = { ...createLocalCommunityRepository(), feedV2Enabled }
    const community = useCommunityStore()
    const fetch = feedV2Enabled
      ? t.mock.method(community, 'fetchFeed', async () => ({ items: [] }))
      : t.mock.method(community, 'fetchHomeRecentPosts', async () => [])
    const prefs = useHomePreferences()
    prefs.update({ hidden: ['posts'] })
    const hooks = {}
    globalThis.__campusTestHooks = hooks
    const scope = effectScope()
    const page = mountSetup(scope, () => Home.setup({}, { expose() {} }))
    try {
      await hooks.onShow()
      assert.equal(fetch.mock.callCount(), 0)
      page.saveLayout(defaultLayout())
      assert.equal(fetch.mock.callCount(), 1)
      await nextTick()
      hooks.onHide()
      await hooks.onShow()
      assert.equal(fetch.mock.callCount(), 2)
    }
    finally {
      hooks.onUnload()
      scope.stop()
    }
  }
})

test('编辑首页期间切页，回到可见动态时才刷新一次，隐藏预览不拉取', async (t) => {
  for (const feedV2Enabled of [false, true]) {
    setActivePinia(createPinia())
    globalThis.uni = { getStorageSync: () => '', setStorageSync() {}, pageScrollTo() {}, showToast() {} }
    globalThis.__campusTestCommunityRepository = { ...createLocalCommunityRepository(), feedV2Enabled }
    const community = useCommunityStore()
    const fetch = feedV2Enabled
      ? t.mock.method(community, 'fetchFeed', async () => ({ items: [] }))
      : t.mock.method(community, 'fetchHomeRecentPosts', async () => [])
    const hooks = globalThis.__campusTestHooks = {}
    const scope = effectScope()
    const page = mountSetup(scope, () => Home.setup({}, { expose() {} }))
    try {
      await hooks.onShow()
      page.editHome()
      hooks.onHide()
      await hooks.onShow()
      assert.equal(fetch.mock.callCount(), 1)
      page.closeEditor()
      assert.equal(fetch.mock.callCount(), 2)
      await nextTick()
      page.editHome()
      hooks.onHide()
      await hooks.onShow()
      page.showPreview({ ...defaultLayout(), hidden: ['posts'] })
      assert.equal(fetch.mock.callCount(), 2)
      page.editHome()
      page.showPreview(defaultLayout())
      assert.equal(fetch.mock.callCount(), 3)
      await nextTick()
      page.saveLayout(defaultLayout())
      assert.equal(fetch.mock.callCount(), 3)
    }
    finally {
      hooks.onUnload()
      scope.stop()
    }
  }
})

test('首页动态请求挂起和返回时保留已加载的校园墙帖子与续页游标', async () => {
  setActivePinia(createPinia())
  globalThis.uni = { getStorageSync: () => '', setStorageSync() {} }
  const post = id => ({ id, authorId: 'synthetic-home-reader', content: id, createdAt: '2026-12-05T00:00:00.000Z', type: 'dynamic', likedBy: [], favoritedBy: [] })
  const homeRead = Promise.withResolvers()
  const started = Promise.withResolvers()
  const newerHomeRead = Promise.withResolvers()
  const newerStarted = Promise.withResolvers()
  const failedHomeRead = Promise.withResolvers()
  const failedStarted = Promise.withResolvers()
  const revokedHomeRead = Promise.withResolvers()
  const revokedStarted = Promise.withResolvers()
  const nextPage = { items: [post('c')], cursor: 'page-3', hasMore: true }
  let homeVisit = 0
  globalThis.__campusTestCommunityRepository = {
    ...createLocalCommunityRepository(),
    feedV2Enabled: false,
    listPosts(query) {
      if (homeVisit === 1) {
        started.resolve(query)
        return homeRead.promise
      }
      if (homeVisit === 2) {
        newerStarted.resolve(query)
        return newerHomeRead.promise
      }
      if (homeVisit === 3) {
        failedStarted.resolve(query)
        return failedHomeRead.promise
      }
      if (homeVisit === 4) {
        revokedStarted.resolve(query)
        return revokedHomeRead.promise
      }
      return Promise.resolve(query?.cursor ? nextPage : { items: [post('a'), post('b')], cursor: 'page-2', hasMore: true })
    },
  }
  const community = useCommunityStore()
  await community.load()
  await community.loadMore()
  const wall = community.getPostQuery()
  const beforeRefresh = community.publicCacheRevision
  const hooks = {}
  globalThis.__campusTestHooks = hooks
  const scope = effectScope()
  const page = mountSetup(scope, () => Home.setup({}, { expose() {} }))
  try {
    homeVisit = 1
    void hooks.onShow()
    const query = await started.promise
    assert.deepEqual(wall.items.map(item => item.id), ['a', 'b', 'c'])
    assert.equal(wall.nextCursor, 'page-3')
    assert.equal(community.publicCacheRevision, beforeRefresh)
    assert.equal(query.limit, 3)
    hooks.onHide()
    homeVisit = 2
    assert.equal(hooks.onShow(), undefined)
    assert.equal((await newerStarted.promise).limit, 3)
    newerHomeRead.resolve({ items: [post('e')], hasMore: false })
    await waitForImmediate()
    assert.deepEqual(page.recentPosts.value.map(item => item.id), ['e'])
    homeRead.resolve({ items: [post('d')], hasMore: false })
    await waitForImmediate()
    assert.deepEqual(page.recentPosts.value.map(item => item.id), ['e'])
    assert.deepEqual(wall.items.map(item => item.id), ['a', 'b', 'c'])
    assert.equal(wall.nextCursor, 'page-3')

    hooks.onHide()
    homeVisit = 3
    hooks.onShow()
    assert.deepEqual(page.recentPosts.value, [])
    await failedStarted.promise
    failedHomeRead.reject(new Error('合成刷新失联'))
    await waitForImmediate()
    assert.equal(page.feed.value.error, '合成刷新失联')
    assert.deepEqual(page.recentPosts.value, [])
    assert.equal(wall.nextCursor, 'page-3')

    hooks.onHide()
    homeVisit = 4
    hooks.onShow()
    await revokedStarted.promise
    community.handleAccountError({ code: 'ACCOUNT_REQUIRED' })
    assert.deepEqual(page.recentPosts.value, [])
    revokedHomeRead.resolve({ items: [post('revoked-id')], hasMore: false })
    await waitForImmediate()
    assert.deepEqual(page.recentPosts.value, [])
    await assert.rejects(community.fetchHomeRecentPosts(3), { code: 'ACCOUNT_REQUIRED' })
  }
  finally {
    homeRead.resolve({ items: [], hasMore: false })
    newerHomeRead.resolve({ items: [], hasMore: false })
    failedHomeRead.resolve({ items: [], hasMore: false })
    revokedHomeRead.resolve({ items: [], hasMore: false })
    hooks.onUnload()
    scope.stop()
  }
})

test('新设备默认七项，旧设备保留原序，搜索移入更多，旧版 907 与学生事务原位迁移', async () => {
  assert.equal(maxQuickTools, 7)
  assert.deepEqual(defaultLayout().tools, ['table', 'resources', 'calendar', 'services', 'nearby', 'academic', 'spark'])
  const original = ['table', 'resources', 'calendar', 'services']
  assert.deepEqual(readHomePreferences({ tools: original, hidden: [] }).tools, original)
  assert.deepEqual(readHomePreferences({ tools: original, hidden: [] }).hidden, [])
  for (let count = 1; count <= 7; count++) {
    const custom = defaultLayout().tools.slice(0, count).reverse()
    assert.deepEqual(readHomePreferences({ tools: custom }).tools, custom)
  }
  assert.deepEqual(readHomePreferences(null).hidden, ['affairs'])
  const bus = { kind: 'service', id: 'material_initial_campus-bus-907', title: '907 公交' }
  const layout = readHomePreferences({ tools: ['nearby', 'bus907', 'calendar', bus, 'affairs', { kind: 'affairs' }, 'bus907'] })
  assert.deepEqual(layout.tools, ['nearby', bus, 'calendar', { kind: 'affairs' }])
  assert.deepEqual(readHomePreferences(layout).tools, layout.tools)
  assert.deepEqual(readHomePreferences({ tools: [] }).tools, [])
  assert.deepEqual(readHomePreferences({ tools: ['search'] }).tools, [])
  assert.deepEqual(readHomePreferences({ tools: ['search', 'services', 'calendar'] }).tools, ['services', 'calendar'])
  const tool = homeToolView(layout.tools[1])
  const route = new URL(tool.url, 'https://campus.test')
  assert.equal(route.pathname, '/pages/services/detail')
  const repo = createLocalMaterialsRepository([], CAMPUS_SERVICE_MATERIALS)
  const stop = await repo.get(route.searchParams.get('id'))
  assert.equal(stop.state, 'published')
  assert.match(stop.material.content.summary, /三号门/)
})

test('工具区可早于微信下发属性，同一组件可显示 0–7 个自选入口', (t) => {
  const props = reactive({})
  const scope = effectScope()
  t.after(() => scope.stop())
  const quick = mountSetup(scope, () => HomeQuickTools.setup(props, { expose() {}, emit() {} }))
  assert.deepEqual(quick.shortcuts.value, [])
  for (let length = 0; length <= 7; length++) {
    props.tools = defaultLayout().tools.slice(0, length)
    assert.deepEqual(quick.shortcuts.value.map(item => item.id), props.tools)
  }
  quick.directoryOpen.value = true
  assert.equal(quick.directoryOpen.value, true)
})

test('首页保留默认七项，更多可打开新增工具，编辑器可移除最后一项', (t) => {
  const storage = new Map()
  const navigation = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, JSON.parse(JSON.stringify(value))),
    navigateTo: ({ url, success }) => {
      navigation.push(url)
      success?.()
    },
  }
  globalThis.__campusTestMaterialsRepository = createLocalMaterialsRepository()
  globalThis.__campusTestHooks = {}
  setActivePinia(createPinia())
  const prefs = useHomePreferences()
  const scope = effectScope()
  t.after(() => scope.stop())
  const events = []
  const setup = (component, props) => mountSetup(scope, () => component.setup(props, { expose() {}, emit: event => events.push(event) }))
  const quick = setup(HomeQuickTools, { tools: defaultLayout().tools })
  assert.deepEqual(quick.shortcuts.value.map(item => item.id), defaultLayout().tools)
  const routes = ['/pages/timetable/index', '/pages/course-resources/index', '/pages/calendar/index', '/pages/services/index', '/pages/nearby/index', '/pages/academic/index', '/pages/academic/spark', '/pages/assistant/query', '/pages/rooms/index', '/pages/availability/index', '/pages/agenda/index']
  const manifest = JSON.parse(readFileSync(new URL('../src/pages.json', import.meta.url), 'utf8'))
  const registered = new Set([
    ...manifest.pages.map(page => `/${page.path}`),
    ...manifest.subPackages.flatMap(pkg => pkg.pages.map(page => `/${pkg.root}/${page.path}`)),
  ])
  for (const path of routes) {
    assert.ok(registered.has(path))
    assert.ok(!manifest.tabBar.list.some(item => `/${item.pagePath}` === path))
  }
  for (const tool of quick.shortcuts.value)
    quick.openTool(tool.url)
  assert.deepEqual(navigation, routes.slice(0, 7))
  quick.directoryOpen.value = true
  quick.edit()
  assert.deepEqual(events, ['edit'])
  assert.equal(quick.directoryOpen.value, false)
  const bus = { kind: 'service', id: 'material_initial_campus-bus-907', title: '907 公交' }
  const editor = setup(HomeLayoutEditor, { layout: readHomePreferences({ tools: [bus, 'calendar'] }), error: '' })
  for (const forbidden of ['search', 'more', 'bus907', 'affairs', bus])
    editor.addTool(forbidden)
  assert.deepEqual(editor.draft.value.tools, [bus, 'calendar'])
  assert.equal(editor.selectedTools.value[0].title, bus.title)
  editor.move(editor.draft.value.tools, 0, 1)
  assert.deepEqual(editor.draft.value.tools, ['calendar', bus])
  for (const tool of homeTools)
    editor.addTool(tool.id)
  assert.equal(editor.draft.value.tools.length, maxQuickTools)
  assert.ok(!editor.draft.value.tools.includes('search'))
  const last = editor.draft.value.tools.at(-1)
  editor.move(editor.draft.value.tools, maxQuickTools - 1, 0)
  assert.equal(editor.draft.value.tools[0], last)
  assert.equal(prefs.update(editor.copy(editor.draft.value)), true)
  setActivePinia(createPinia())
  const reopened = useHomePreferences()
  reopened.refresh()
  assert.deepEqual(reopened.preferences.tools, [...editor.draft.value.tools])
  for (const tool of [...editor.selectedTools.value])
    editor.removeTool(tool.id)
  assert.equal(reopened.update(editor.copy(editor.draft.value)), true)
  assert.deepEqual(readHomePreferences([...storage.values()][0]).tools, [])
  assert.ok(!reopened.isPinned(bus))
  assert.ok(reopened.pin(bus))

  assert.deepEqual(homeTools.map(tool => tool.url), routes)
  for (const tool of homeTools) {
    quick.directoryOpen.value = true
    quick.openTool(tool.url)
    assert.equal(navigation.at(-1), tool.url)
    assert.equal(quick.directoryOpen.value, false)
  }
  const services = setup(CampusServices, {})
  services.openStudentAffairs()
  assert.equal(navigation.at(-1), '/pages/student-affairs/index')
})

test('八个旧入口全部保留，更多中的第八项可在编辑器上移，详情替换只改当前可见项', (t) => {
  const retained = { kind: 'nearby', id: 'old-place', title: '旧首页保存的地点' }
  const newService = { kind: 'service', id: 'new-service', title: '新存的服务' }
  const original = [...defaultLayout().tools, retained]
  let stored = { tools: original, look: 'frog', side: 'left', height: 0.4 }
  globalThis.uni = {
    getStorageSync: () => structuredClone(stored),
    setStorageSync: (_key, value) => { stored = structuredClone(value) },
  }
  setActivePinia(createPinia())
  const prefs = useHomePreferences()
  prefs.refresh()
  assert.deepEqual(prefs.preferences.tools, original)
  assert.equal(prefs.preferences.motion, true)
  assert.equal('look' in prefs.preferences, false, '忽略已退役的历史外观')
  assert.equal(prefs.preferences.side, 'left')
  assert.equal(prefs.preferences.height, 0.4)
  assert.ok(prefs.update({ floating: false }))
  assert.deepEqual(stored.tools, original, '修改其它偏好不切掉历史第八项')
  const scope = effectScope()
  t.after(() => scope.stop())
  const pin = mountSetup(scope, () => HomePinButton.setup({ target: newService }, { expose() {} }))
  pin.toggle()
  assert.equal(pin.choosing.value, true)
  assert.deepEqual(pin.choices.value.map(item => item.tool), original.slice(0, 7))
  const editor = mountSetup(scope, () => HomeLayoutEditor.setup({ layout: prefs.preferences, error: '' }, { expose() {}, emit() {} }))
  assert.equal(editor.selectedTools.value.at(-1).title, retained.title)
  editor.move(editor.draft.value.tools, 7, 0)
  assert.ok(prefs.update(editor.copy(editor.draft.value)))
  const reordered = [retained, ...original.slice(0, 7)]
  assert.deepEqual(stored.tools, reordered)
  assert.equal(prefs.replacePinned('spark', newService), false, '替换时跳过已被移到更多的原项')
  assert.deepEqual(stored.tools, reordered)
  assert.ok(prefs.replacePinned('calendar', newService))
  setActivePinia(createPinia())
  const reopened = useHomePreferences()
  reopened.refresh()
  assert.deepEqual(reopened.preferences.tools, [retained, 'table', 'resources', newService, 'services', 'nearby', 'academic', 'spark'])
  assert.equal(reopened.preferences.motion, true)
  assert.equal(reopened.preferences.side, 'left')
  assert.equal(reopened.preferences.height, 0.4)
})

test('详情入口用栏目和稳定编号定位，同名和特殊编号独立，移除后可重加，异常数据不生成外部链接', (t) => {
  let stored = { tools: ['nearby'] }
  const navigations = []
  globalThis.uni = {
    getStorageSync: () => structuredClone(stored),
    setStorageSync: (_key, value) => { stored = structuredClone(value) },
    navigateTo: ({ url }) => navigations.push(new URL(url, 'https://campus.test')),
  }
  setActivePinia(createPinia())
  const prefs = useHomePreferences()
  const original = { kind: 'service', id: '资料/A?x&ref=1', title: '同名地点' }
  const otherService = { ...original, id: '资料/B' }
  const place = { ...original, kind: 'nearby' }
  assert.ok(prefs.pin({ ...original, url: '/pages/profile/data' }))
  assert.ok(prefs.pin({ ...original, title: '同一条资料改名' }))
  assert.ok(prefs.pin(otherService))
  assert.ok(prefs.pin(place))
  assert.ok(prefs.pin({ kind: 'affairs' }))
  setActivePinia(createPinia())
  const reopened = useHomePreferences()
  reopened.refresh()
  assert.deepEqual(reopened.preferences.tools, ['nearby', original, otherService, place, { kind: 'affairs' }])
  const scope = effectScope()
  t.after(() => scope.stop())
  const quick = mountSetup(scope, () => HomeQuickTools.setup({ tools: reopened.preferences.tools }, { expose() {}, emit() {} }))
  for (const tool of quick.shortcuts.value)
    quick.openTool(tool.url)
  assert.deepEqual(navigations.map(route => [route.pathname, [...route.searchParams]]), [
    ['/pages/nearby/index', []],
    ['/pages/services/detail', [['id', original.id]]],
    ['/pages/services/detail', [['id', otherService.id]]],
    ['/pages/nearby/detail', [['id', place.id]]],
    ['/pages/student-affairs/index', []],
  ])
  assert.equal(prefs.isPinned({ ...original, title: '' }), true)
  assert.ok(prefs.unpin({ ...original, title: '' }))
  assert.equal(prefs.isPinned(original), false)
  assert.equal(prefs.isPinned(place), true)
  assert.ok(prefs.pin(original))
  assert.deepEqual(stored.tools.at(-1), original)
  for (const invalid of [{ kind: 'external', url: 'https://example.test' }, { ...original, title: ' ' }, { ...place, id: '' }]) {
    assert.equal(prefs.pin(invalid), false)
    assert.ok(prefs.error)
  }
  const filtered = readHomePreferences({ tools: ['academic', { kind: 'external', url: '/pages/profile' }, { ...place, id: String.fromCharCode(0xD800) }, place] })
  assert.deepEqual(filtered.tools, ['academic', place])
})

test('读到已固定详情的新名称后更新首页，旧布局草稿、撤回和并发移除均保留学生选择', async (t) => {
  setActivePinia(createPinia())
  const service = { kind: 'service', id: 'east', title: '旧服务名' }
  const nearby = { kind: 'nearby', id: 'east', title: '旧周边名' }
  let stored = { ...defaultLayout(), tools: [service, 'table', nearby] }
  let writes = 0
  globalThis.uni = {
    getStorageSync: () => structuredClone(stored),
    setStorageSync: (_key, value) => {
      stored = structuredClone(value)
      writes++
    },
  }
  const prefs = useHomePreferences()
  prefs.refresh()
  const oldDraft = structuredClone(stored)
  const props = reactive({ target: { ...service, title: '' }, removeOnly: true })
  const scope = effectScope()
  t.after(() => scope.stop())
  mountSetup(scope, () => HomePinButton.setup(props, { expose() {} }))
  assert.equal(writes, 0)

  props.target = { ...service, title: '东门办事点' }
  props.removeOnly = false
  await nextTick()
  const namedService = { ...props.target }
  assert.deepEqual(stored.tools, [namedService, 'table', nearby])
  props.target = { ...nearby, title: '东门文具店' }
  await nextTick()
  const namedPlace = { ...props.target }
  assert.deepEqual(stored.tools, [namedService, 'table', namedPlace])
  props.target = { ...namedPlace }
  await nextTick()
  assert.equal(writes, 2)

  oldDraft.tools.reverse()
  assert.equal(prefs.saveEditedLayout(oldDraft), 'saved')
  setActivePinia(createPinia())
  const reopened = useHomePreferences()
  reopened.refresh()
  assert.deepEqual(reopened.preferences.tools, [namedPlace, 'table', namedService])

  props.removeOnly = true
  props.target = { ...nearby, title: '已撤回' }
  await nextTick()
  assert.equal(stored.tools[0].title, namedPlace.title)
  stored.tools = ['table']
  props.removeOnly = false
  props.target = { ...nearby, title: '后续名称' }
  await nextTick()
  assert.deepEqual(stored.tools, ['table'])
})

test('满七项可原位替换，失败及并发变更保留原序，重试后可删去最后一个', () => {
  setActivePinia(createPinia())
  const prefs = useHomePreferences()
  const service = { kind: 'service', id: '907', title: '907 公交' }
  const place = { kind: 'nearby', id: 'store', title: '校门商店' }
  let stored = defaultLayout()
  let readFails = false
  let writeFails = false
  globalThis.uni = {
    getStorageSync: () => {
      if (readFails)
        throw new Error('read')
      return structuredClone(stored)
    },
    setStorageSync: (_key, value) => {
      if (writeFails)
        throw new Error('write')
      stored = structuredClone(value)
    },
  }
  assert.equal(prefs.pin(service), false)
  assert.match(prefs.error, /七个|7个|7 个/)
  assert.equal(prefs.update({ tools: [...defaultLayout().tools, service] }), false, '新布局不能借保存写入第八项')
  assert.deepEqual(stored.tools, defaultLayout().tools)
  writeFails = true
  assert.equal(prefs.replacePinned('calendar', service), false)
  assert.match(prefs.error, /未能保存/)
  assert.deepEqual(prefs.preferences.tools, defaultLayout().tools)
  assert.deepEqual(stored.tools, defaultLayout().tools)
  writeFails = false
  assert.ok(prefs.replacePinned('calendar', service))
  const expected = defaultLayout().tools
  expected[2] = service
  assert.deepEqual(stored.tools, expected)
  assert.ok(prefs.pin(service))
  assert.deepEqual(stored.tools, expected)
  assert.equal(prefs.replacePinned('calendar', place), false)
  assert.match(prefs.error, /已更改/)
  assert.deepEqual(stored.tools, expected)
  assert.ok(prefs.replacePinned(service, place))
  expected[2] = place
  assert.deepEqual(stored.tools, expected)
  readFails = true
  assert.equal(prefs.unpin(place), false)
  assert.match(prefs.error, /读取/)
  readFails = false
  assert.ok(prefs.update({ tools: [place] }))
  assert.ok(prefs.pin(service))
  writeFails = true
  assert.equal(prefs.unpin(place), false)
  assert.deepEqual(stored.tools, [place, service])
  writeFails = false
  assert.ok(prefs.unpin(place))
  assert.deepEqual(stored.tools, [service])
  assert.ok(prefs.unpin(service))
  assert.deepEqual(stored.tools, [])
})

test('预览离开首页时在详情替换入口，保存保留详情修改；两边都改时可带着原草稿其它设置重新编辑', async (t) => {
  setActivePinia(createPinia())
  let stored = defaultLayout()
  const messages = []
  globalThis.uni = {
    getStorageSync: () => structuredClone(stored),
    setStorageSync: (_key, value) => { stored = structuredClone(value) },
    pageScrollTo() {},
    showToast() {},
    showModal: options => messages.push(options.content),
  }
  globalThis.__campusTestHooks = {}
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  const scope = effectScope()
  t.after(() => scope.stop())
  const page = mountSetup(scope, () => Home.setup({}, { expose() {} }))
  const prefs = useHomePreferences()
  prefs.refresh()
  const bus = { kind: 'service', id: '907', title: '907 公交' }
  const place = { kind: 'nearby', id: 'west', title: '西门' }
  page.editHome()
  page.showPreview({ ...defaultLayout(), hidden: ['course'] })
  assert.ok(prefs.replacePinned('spark', bus))
  page.saveLayout(page.draft.value)
  assert.equal(page.editMode.value, 'home')
  assert.deepEqual(stored.tools.at(-1), bus)
  assert.deepEqual(stored.hidden, ['course'])
  assert.deepEqual(messages, [])

  page.editHome()
  const latest = structuredClone(stored)
  page.showPreview({ ...latest, tools: [...latest.tools].reverse(), floating: false })
  assert.ok(prefs.replacePinned('nearby', place))
  const afterDetail = structuredClone(stored)
  page.saveLayout(page.draft.value)
  assert.equal(messages.length, 1)
  assert.match(messages[0], /已载入最新工具/)
  assert.equal(page.editMode.value, 'edit')
  assert.deepEqual(stored, afterDetail)
  assert.deepEqual(page.draft.value.tools, afterDetail.tools)
  assert.equal(page.draft.value.floating, false)

  const props = reactive({ error: '' })
  const editor = mountSetup(scope, () => HomeLayoutEditor.setup(props, { expose() {}, emit() {} }))
  props.layout = page.draft.value
  await nextTick()
  assert.deepEqual(editor.draft.value.tools, afterDetail.tools)
  editor.move(editor.draft.value.tools, 0, 1)
  page.saveLayout(editor.copy(editor.draft.value))
  assert.equal(page.editMode.value, 'home')
  assert.deepEqual(stored.tools.slice(0, 2), ['resources', 'table'])
  assert.ok(prefs.isPinned(place))
  assert.equal(stored.floating, false)
})

test('首页课程卡带新同学、本机课程和校方个人课程进入同一课表入口', (t) => {
  setActivePinia(createPinia())
  const saved = new Map()
  const routes = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(saved.get(key) ?? ''),
    setStorageSync: (key, value) => saved.set(key, structuredClone(value)),
    navigateTo: ({ url }) => routes.push(new URL(url, 'https://campus.test')),
  }
  globalThis.__campusTestHooks = {}
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  const scope = effectScope()
  t.after(() => scope.stop())
  const home = mountSetup(scope, () => Home.setup({}, { expose() {} }))
  const table = useTimetableStore()
  home.now.value = new Date(2026, 8, 14, 7)
  assert.equal(home.needsCourseSetup.value, true)
  assert.equal(home.courseAction.value, '选择专业')
  assert.equal(home.nextClass.value.title, '设置我的课表')
  assert.equal(home.nextClass.value.subtitle, '在首页查看下一节课的时间和教室。')
  home.openHomeCourse()
  assert.equal(routes.at(-1).search, '')
  const writingId = table.addCourse({ name: '写作', room: 'A102', weeks: [1], weekday: 2, startSection: 1, endSection: 2 })
  assert.equal(home.needsCourseSetup.value, false)
  assert.equal(home.courseAction.value, '查看课表')
  assert.equal(home.featuredCourse.value.name, '写作')
  home.openHomeCourse()
  assert.equal(routes.at(-1).searchParams.get('date'), '2026-09-15')
  assert.equal(routes.at(-1).searchParams.get('source'), 'legacy')
  assert.equal(routes.at(-1).searchParams.get('lesson'), writingId)
  const session = useAcademicSession()
  session.bindDemo('a')
  home.now.value = new Date('2026-11-25T05:55:00Z')
  session.setDemoScheduleState('moved')
  assert.equal(home.featuredCourse.value.room, '体育馆 B 场')
  home.openHomeCourse()
  assert.equal(routes.at(-1).searchParams.get('lesson'), home.personalNext.value.block.key)
  assert.equal(routes.at(-1).searchParams.get('source'), 'personal')
  assert.equal(routes.at(-1).searchParams.get('date'), '2026-11-25')
  session.setDemoScheduleState('pending')
  assert.equal(home.nextClass.value.title, '个人课表待同步')
  home.openHomeCourse()
  assert.equal(routes.at(-1).searchParams.has('lesson'), false)
  assert.equal(routes.length, 4)
  assert.ok(routes.every(route => route.pathname === '/pages/timetable/index'))
})

test('首页首屏就绪后才读日程，回页更新，切号同步清空并取消旧账号待执行的读取', async (t) => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const saved = new Map()
  const reads = []
  const routes = []
  globalThis.uni = {
    getStorageSync: (key) => {
      if (key.startsWith('jiangyue:agenda:'))
        reads.push(key)
      return structuredClone(saved.get(key) ?? '')
    },
    setStorageSync: (key, value) => saved.set(key, structuredClone(value)),
    navigateTo: ({ url }) => routes.push(new URL(url, 'https://campus.test')),
  }
  const hooks = {}
  globalThis.__campusTestHooks = hooks
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  const scope = effectScope()
  t.after(() => {
    hooks.onUnload()
    scope.stop()
  })
  const home = mountSetup(scope, () => Home.setup({}, { expose() {} }))
  const community = useCommunityStore()
  const academic = useAcademicSession()
  const account = useCampusAccount()
  await community.initialize()
  const activeKey = agendaStorageKey(community, academic, account)
  const demoKey = actor => agendaKey('local', `demo:${actor}:${community.currentUser.id}`)
  const row = (id, title, date, time) => ({ id, title, date, time, place: '', done: false })
  const save = (key, ...items) => saved.set(key, { items, activities: [], exports: {} })
  const original = row('personal#1', '当前账号事项', '2098-12-30', '09:10')
  const later = row('personal-2', '下一条', '2098-12-31', '')
  save(activeKey, later, original)
  save(demoKey('a'), row('a-1', '甲账号事项', '2098-12-30', '10:00'))
  save(demoKey('b'), row('b-1', '乙账号事项', '2098-12-30', '11:00'))

  hooks.onShow()
  await waitForTimer(0)
  assert.deepEqual(reads, [])
  hooks.onReady()
  await waitForTimer(0)
  assert.deepEqual(reads, [activeKey])
  assert.equal(home.upcomingAgenda.value.title, original.title)
  home.openHomeAgenda()
  assert.equal(routes[0].pathname, '/pages/agenda/index')
  assert.equal(routes[0].searchParams.get('personalId'), original.id)
  assert.equal(routes[0].searchParams.get('date'), original.date)

  hooks.onHide()
  assert.equal(home.upcomingAgenda.value, undefined)
  save(activeKey, { ...original, done: true }, later)
  hooks.onShow()
  await waitForImmediate()
  await waitForTimer(0)
  assert.equal(home.upcomingAgenda.value.title, later.title)

  academic.bindDemo('a')
  assert.equal(home.upcomingAgenda.value, undefined)
  home.openHomeAgenda()
  assert.equal(routes.length, 1)
  academic.bindDemo('b')
  await waitForTimer(0)
  assert.deepEqual(reads, [activeKey, activeKey, demoKey('b')])
  assert.equal(home.upcomingAgenda.value.title, '乙账号事项')

  const prefs = useHomePreferences(pinia)
  assert.equal(prefs.update({ hidden: ['affairs', 'agenda'] }), true)
  assert.equal(home.visibleSections.value.includes('agenda'), false)
  assert.equal(home.upcomingAgenda.value, undefined)
  hooks.onHide()
  hooks.onShow()
  await waitForImmediate()
  await waitForTimer(0)
  assert.deepEqual(reads, [activeKey, activeKey, demoKey('b')])
})

test('本机下一节课卡按单次调课、停课和撤销更新并打开实际课次', (t) => {
  setActivePinia(createPinia())
  const saved = new Map()
  const routes = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(saved.get(key) ?? ''),
    setStorageSync: (key, value) => saved.set(key, structuredClone(value)),
    navigateTo: ({ url }) => routes.push(new URL(url, 'https://campus.test')),
  }
  globalThis.__campusTestHooks = {}
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  const scope = effectScope()
  t.after(() => scope.stop())
  const home = mountSetup(scope, () => Home.setup({}, { expose() {} }))
  const table = useTimetableStore()
  home.now.value = new Date(2026, 8, 14, 7)
  const first = table.addCourse({ name: '写作', room: 'A102', weeks: [1], weekday: 2, startSection: 1, endSection: 2 })
  const later = table.addCourse({ name: '实验', room: 'B105', weeks: [1], weekday: 5, startSection: 1, endSection: 2 })
  const original = '2026-09-15'
  assert.equal(home.featuredCourse.value.room, 'A102')

  table.setLocalOccurrenceAdjustment(first, original, { kind: 'move', date: '2026-09-17', startSection: 5, endSection: 6, room: 'C206' })
  assert.equal(home.featuredCourse.value.room, 'C206')
  home.openHomeCourse()
  const moved = home.courseState.value.occurrence.course
  assert.notEqual(moved.id, first)
  assert.equal(routes.at(-1).searchParams.get('lesson'), moved.id)
  assert.equal(routes.at(-1).searchParams.get('date'), '2026-09-17')

  table.setLocalOccurrenceAdjustment(first, original, { kind: 'cancel' })
  assert.equal(home.featuredCourse.value.room, 'B105')
  home.openHomeCourse()
  assert.equal(routes.at(-1).searchParams.get('lesson'), later)
  assert.equal(routes.at(-1).searchParams.get('date'), '2026-09-18')

  table.undoLocalOccurrenceAdjustment(first, original)
  assert.equal(home.featuredCourse.value.room, 'A102')
  home.openHomeCourse()
  assert.equal(routes.at(-1).searchParams.get('lesson'), first)
  assert.equal(routes.at(-1).searchParams.get('date'), original)
})

test('悬浮助手展开前收起，切页失败后恢复，连点只发起一次切页', (t) => {
  setActivePinia(createPinia())
  const prefs = useHomePreferences()
  assert.equal(prefs.preferences.floating, true)
  assert.equal(readHomePreferences({ floating: false }).floating, false)
  const navigation = []
  globalThis.uni = {
    getWindowInfo: () => ({ windowWidth: 360, windowHeight: 640 }),
    getStorageSync: () => '',
    switchTab: request => navigation.push(request),
    showToast() {},
  }
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  t.after(() => scope.stop())
  const { visualViewport, document } = h5Viewport(t)
  const widget = mountSetup(scope, () => FloatingAssistant.setup({}, { expose() {} }))
  assert.equal(getEventListeners(visualViewport, 'resize').length, 1)
  assert.equal(getEventListeners(document, 'pointerdown').length, 1)
  widget.tap()
  assert.equal(widget.expanded.value, true)
  widget.expand()
  widget.expand()
  assert.equal(widget.expanded.value, false)
  assert.equal(navigation.length, 1)
  assert.equal(navigation[0].url, '/pages/assistant/index')
  navigation[0].fail()
  navigation[0].complete()
  assert.equal(widget.expanded.value, true)
  assert.equal(prefs.assistantQuestion, '')
  widget.expand()
  navigation[1].complete()
  assert.equal(widget.expanded.value, false)
  widget.tap()
  assert.equal(widget.expanded.value, true)
  widget.close()
  assert.equal(widget.expanded.value, false)
  scope.stop()
  assert.equal(getEventListeners(visualViewport, 'resize').length, 0)
  assert.equal(getEventListeners(document, 'pointerdown').length, 0)
})

test('悬浮助手在上一次没有抬起或被第二指打断后，拖动不会打开，独立轻点可继续', (t) => {
  setActivePinia(createPinia())
  const saved = []
  globalThis.uni = {
    getWindowInfo: () => ({ windowWidth: 360, windowHeight: 640 }),
    getStorageSync: () => saved.at(-1),
    setStorageSync: (_, value) => saved.push(value),
  }
  h5Viewport(t)
  const scope = effectScope()
  t.after(() => scope.stop())
  const widget = mountSetup(scope, () => FloatingAssistant.setup({}, { expose() {} }))
  const point = (identifier, clientX) => ({ identifier, clientX, clientY: 460 })
  const first = point(1, 319)
  widget.touchStart({ touches: [first, point(2, 290)] })
  widget.touchEnd({ touches: [] })
  widget.tap()
  assert.equal(widget.expanded.value, false, '双指同时触碰不打开')
  widget.touchStart({ touches: [first] })
  // No end or cancel. Only the new finger is present in the next start.
  widget.touchStart({ touches: [point(2, 319)] })
  widget.touchMove({ touches: [point(2, 43)] })
  widget.touchEnd({ touches: [] })
  widget.tap()
  assert.equal(widget.expanded.value, false)
  assert.equal(saved.length, 1)
  assert.equal(saved[0].side, 'left')

  const left = point(3, 41)
  widget.touchStart({ touches: [left] })
  widget.touchMove({ touches: [point(3, 242)] })
  widget.touchStart({ touches: [point(3, 242), point(4, 270)] })
  widget.touchEnd({ touches: [left] })
  widget.touchEnd({ touches: [] })
  widget.tap()
  assert.equal(saved.length, 1, '多指中断不提交半途位置')
  assert.equal(widget.expanded.value, false)
  widget.touchStart({ touches: [left] })
  widget.touchCancel()
  widget.tap()
  assert.equal(widget.expanded.value, false)

  widget.touchStart({ touches: [point(5, 41)] })
  widget.touchEnd({ touches: [] })
  widget.tap()
  assert.equal(widget.expanded.value, true)
})
