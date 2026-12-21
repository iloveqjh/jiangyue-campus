/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick } from 'vue'
import { appVersionStamp } from '../src/data/app-version.ts'
import { byClass, compileComponent, element, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const runtime = new URL('../src/repositories/community/runtime.ts', import.meta.url).href
const fixtureRuntime = `data:text/javascript,${encodeURIComponent(`
  export { communityEnvId } from ${JSON.stringify(runtime)}
  export let communityBackend = 'local'
  export let cloudTransport
  export function setBackend(mode, transport) { communityBackend = mode; cloudTransport = transport }
`)}`
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(specifier, context, nextResolve) {
  if (context.parentURL?.endsWith('/src/stores/campus-account.ts') && specifier === '../repositories/community/runtime')
    return { url: ${JSON.stringify(fixtureRuntime)}, shortCircuit: true }
  return nextResolve(specifier, context)
}
export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context)
  if (!url.endsWith('/src/stores/campus-account.ts')) return result
  return { ...result, source: result.source.replaceAll('import.meta.env', 'globalThis.__homeGuideBuildEnv') }
}`)}`)
const { setBackend } = await import(fixtureRuntime)
const { default: Home } = await import('../src/pages/index.vue')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { useCampusAccount } = await import('../src/stores/campus-account.ts')

const accountKey = 'jiangyue:campus-account:session:v1:local-student-pilot'
const guideKey = 'jiangyue:home-login-guide:version:v1'

function fixture(t, storage, flags = { VITE_LOCAL_STUDENT_PILOT: 'true' }, mode = 'local', transport) {
  setActivePinia(createPinia())
  setBackend(mode, transport)
  globalThis.__homeGuideBuildEnv = flags
  const routes = []
  globalThis.uni = {
    getStorageSync: key => storage.get(key) ?? '',
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    navigateTo: ({ url }) => routes.push(url),
    redirectTo: ({ url }) => routes.push(url),
  }
  globalThis.__campusTestCommunityRepository = { ...createLocalCommunityRepository(), mode }
  const hooks = {}
  globalThis.__campusTestHooks = hooks
  const scope = effectScope()
  const view = scope.run(() => Home.setup({}, { expose() {} }))
  t.after(() => {
    hooks.onUnload()
    scope.stop()
  })
  return { view, hooks, routes, account: useCampusAccount() }
}

test('首页对齐整分钟切换日期，离页停止，返回立即校时', async (t) => {
  const start = Date.UTC(2026, 11, 12, 15, 59, 38)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: start })
  const { hooks, view } = fixture(t, new Map(), {})
  await hooks.onShow()
  await settle()
  const day = view.sparkToday.value
  t.mock.timers.tick(21999)
  assert.equal(view.sparkToday.value, day)
  t.mock.timers.tick(1)
  assert.equal(view.sparkToday.value, day + 1)
  t.mock.timers.tick(60000)
  assert.equal(view.now.value.getTime(), start + 82000)
  hooks.onHide()
  t.mock.timers.tick(65000)
  assert.equal(view.now.value.getTime(), start + 82000)
  await hooks.onShow()
  assert.equal(view.now.value.getTime(), start + 147000)
})

async function settle() {
  await setImmediate()
  await nextTick()
}

const { default: Hub } = await import(compileComponent('../src/pages/academic/index.vue'))
const { default: Identity } = await import(compileComponent('../src/pages/academic/identity.vue'))

async function mountAcademic(t, component) {
  const root = element('root')
  const app = renderer.createApp(component)
  const page = app.mount(root).$
  t.after(() => app.unmount())
  for (const load of page.onLoad ?? [])
    load({ date: '2026-11-25', view: 'week' })
  for (const show of page.onShow ?? [])
    show()
  await settle()
  return root
}

function displayedText(node) {
  return [typeof node.text === 'string' ? node.text : '', ...node.children.map(displayedText)].join(' ')
}

test('关期访客从学业中心与教务身份直达本机课表，保留原日期和周视图', async (t) => {
  const f = fixture(t, new Map(), {}, 'cloud')
  for (const [component, button] of [[Hub, 'service'], [Identity, 'action']]) {
    const root = await mountAcademic(t, component)
    const text = displayedText(root)
    assert.match(text, /个人教务暂未开放/)
    assert.doesNotMatch(text, /初始密码|接入个人课表|启用学生账号|登录江粤校园|体验演示/)
    const link = byClass(root, button)
    assert.match(displayedText(link), /查看本机课表/)
    link.props.onClick()
    assert.equal(f.routes.at(-1), '/pages/timetable/index?source=legacy&date=2026-11-25&view=week')
  }
})

test('演示身份只展示本机演示；显式开放的云试点可从学业中心进入账号页', async (t) => {
  fixture(t, new Map(), {}, 'local')
  const demo = await mountAcademic(t, Identity)
  assert.match(displayedText(demo), /本机课表演示/)
  assert.doesNotMatch(displayedText(demo), /初始密码|登录江粤校园/)
  const f = fixture(t, new Map(), { VITE_CAMPUS_TIMETABLE_LOGIN_GUIDE: 'true' }, 'cloud')
  const hub = await mountAcademic(t, Hub)
  byClass(hub, 'service').props.onClick()
  assert.equal(f.routes.at(-1), '/pages/academic/identity?date=2026-11-25&view=week')
  const identity = await mountAcademic(t, Identity)
  const login = byClass(identity, 'action')
  assert.match(displayedText(login), /登录江粤校园/)
  login.props.onClick()
  assert.equal(f.routes.at(-1), '/pages/account/index')
})

test('关闭新登录引导时，已获学校授权的云会话仍可在两页打开本人教务', async (t) => {
  const storage = new Map([['jiangyue:campus-account:session:v1:cloud:', { kind: 'student', token: 'test-student-token' }]])
  const f = fixture(t, storage, {}, 'cloud', async (action, input) => {
    assert.equal(input.sessionToken, 'test-student-token')
    if (action === 'getMyTimetable')
      return { ok: true, data: { state: 'pending' } }
    assert.equal(action, 'getStudentAccountSession')
    return { ok: true, data: { authenticated: true, bindingId: 'test-binding', maskedStudentNumber: '00****01', expiresAt: Date.now() + 60000 } }
  })
  const hub = await mountAcademic(t, Hub)
  assert.match(displayedText(hub), /本周日程/)
  assert.doesNotMatch(displayedText(hub), /个人教务暂未开放/)
  byClass(hub, 'identity-link').props.onClick()
  assert.equal(f.routes.at(-1), '/pages/academic/identity?date=2026-11-25&view=week')
  const identity = await mountAcademic(t, Identity)
  assert.match(displayedText(identity), /学生账号已启用/)
  assert.doesNotMatch(displayedText(identity), /个人教务暂未开放|初始密码/)
})

test('waits for the original intro, remembers the current build, and lets guests continue', async (t) => {
  const storage = new Map()
  const first = fixture(t, storage)
  await first.hooks.onShow()
  await settle()
  assert.equal(first.view.loginGuideVisible.value, false)
  assert.equal(storage.has(guideKey), false)

  first.view.finishFirstVisitGuide()
  await nextTick()
  assert.equal(first.view.loginGuideVisible.value, true)
  assert.equal(storage.get(guideKey), first.view.loginGuideVersion)
  first.view.dismissLoginGuide()
  first.hooks.onHide()
  await first.hooks.onShow()
  await settle()
  assert.equal(first.view.loginGuideVisible.value, false)
  assert.deepEqual(first.routes, [])

  const reopened = fixture(t, storage)
  reopened.view.finishFirstVisitGuide()
  await reopened.hooks.onShow()
  await settle()
  assert.equal(reopened.view.loginGuideVisible.value, false)
})

test('after an upgrade the login invitation opens the original account page once', async (t) => {
  const storage = new Map([[guideKey, '199:1.9.9']])
  const upgraded = fixture(t, storage)
  upgraded.view.finishFirstVisitGuide()
  await upgraded.hooks.onShow()
  await settle()
  assert.equal(upgraded.view.loginGuideVisible.value, true)
  assert.notEqual(storage.get(guideKey), '199:1.9.9')
  upgraded.view.openLoginGuide()
  assert.deepEqual(upgraded.routes, ['/pages/account/index'])
  upgraded.hooks.onHide()
  await upgraded.hooks.onShow()
  await settle()
  assert.equal(upgraded.view.loginGuideVisible.value, false)
})

test('启用新版微信学生账号后，曾见同版本旧登录引导的访客只再收到一次邀请', async (t) => {
  const storage = new Map([[guideKey, appVersionStamp]])
  const flags = { VITE_LOCAL_STUDENT_PILOT: 'true', VITE_CAMPUS_TIMETABLE_LOGIN_GUIDE: 'true' }
  const upgraded = fixture(t, storage, flags)
  upgraded.view.finishFirstVisitGuide()
  await upgraded.hooks.onShow()
  await settle()
  assert.equal(upgraded.view.loginGuideVisible.value, true)
  assert.equal(storage.get(guideKey), `${appVersionStamp}:student-wechat-v1`)
  upgraded.view.dismissLoginGuide()
  upgraded.hooks.onHide()

  const reopened = fixture(t, storage, flags)
  reopened.view.finishFirstVisitGuide()
  await reopened.hooks.onShow()
  await settle()
  assert.equal(reopened.view.loginGuideVisible.value, false)
})

test('closed builds preserve the invitation for an accepted pilot in the same version', async (t) => {
  const storage = new Map()
  for (const [flags, mode] of [
    [{}, 'local'],
    [{ VITE_CAMPUS_TIMETABLE_LOGIN_GUIDE: 'true' }, 'local'],
    [{ VITE_LOCAL_STUDENT_PILOT: 'true', VITE_LOCAL_ROSTER_PILOT: 'b' }, 'local'],
    [{}, 'cloud'],
    [{ VITE_LOCAL_STUDENT_PILOT: 'true' }, 'cloud'],
  ]) {
    const closed = fixture(t, storage, flags, mode)
    closed.view.finishFirstVisitGuide()
    await closed.hooks.onShow()
    await settle()
    assert.equal(closed.view.loginGuideVisible.value, false)
    assert.equal(storage.has(guideKey), false)
  }
  for (const [flags, mode] of [
    [{ VITE_LOCAL_ROSTER_PILOT: 'a' }, 'local'],
    [{ VITE_CAMPUS_TIMETABLE_LOGIN_GUIDE: 'true' }, 'cloud'],
  ]) {
    const opened = fixture(t, storage, flags, mode)
    opened.view.finishFirstVisitGuide()
    await opened.hooks.onShow()
    await settle()
    assert.equal(opened.view.loginGuideVisible.value, true)
    assert.equal(storage.get(guideKey), opened.view.loginGuideVersion)
    storage.delete(guideKey)
  }
})

test('does not prompt during restoration, after a restored student login, or while the account service fails', async (t) => {
  const storedSession = { kind: 'student', token: 'mock-existing-student-token' }
  const storage = new Map([[accountKey, storedSession]])
  const restored = fixture(t, storage)
  let resolveAccount
  globalThis.uni.request = ({ data }) => {
    if (data.action === 'getMyTimetable')
      return Promise.resolve({ data: { ok: true, data: { state: 'pending' } } })
    return new Promise((resolve) => {
      resolveAccount = resolve
    })
  }
  restored.view.finishFirstVisitGuide()
  await restored.hooks.onShow()
  await settle()
  assert.equal(restored.account.checking, true)
  assert.equal(restored.view.loginGuideVisible.value, false)
  assert.equal(storage.has(guideKey), false)
  resolveAccount({ data: { ok: true, data: { authenticated: true, bindingId: 'synthetic-1', maskedStudentNumber: '01****22', expiresAt: Date.now() + 30000 } } })
  await settle()
  assert.ok(restored.account.identity)
  assert.equal(restored.view.loginGuideVisible.value, false)
  assert.equal(storage.get(guideKey), restored.view.loginGuideVersion)

  const offlineStorage = new Map([[accountKey, storedSession]])
  const offline = fixture(t, offlineStorage)
  globalThis.uni.request = async () => {
    throw new Error('offline fixture')
  }
  offline.view.finishFirstVisitGuide()
  await offline.hooks.onShow()
  await settle()
  assert.ok(offline.account.statusIssue)
  assert.equal(offline.view.loginGuideVisible.value, false)
  assert.equal(offlineStorage.has(guideKey), false)
})
