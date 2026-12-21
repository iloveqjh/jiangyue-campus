/* eslint-disable test/no-import-node-test -- Runs the candidate pages and Local repositories with synthetic accounts. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { compile, effectScope, proxyRefs } from 'vue'
import { parse } from 'vue/compiler-sfc'
import { dataModule } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
globalThis.__messageBuild = { VITE_COMMUNITY_BACKEND: 'local', VITE_PRODUCT_FEEDBACK_DEMO: '1' }
register(dataModule(`export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context)
  if (url.endsWith('/community/runtime.ts') || url.endsWith('/product-feedback-session.ts'))
    return { ...result, source: result.source.replaceAll('import.meta.env', 'globalThis.__messageBuild') }
  return result
}`))

const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { createLocalNotifications } = await import('../src/repositories/community/local-notifications.ts')
const { setProductFeedbackDemoActor } = await import('../src/repositories/product-feedback-session.ts')
const { useMessagesStore } = await import('../src/stores/messages.ts')
const { default: Profile } = await import('../src/pages/profile.vue')
const { default: Inbox } = await import('../src/pages/messages.vue')

function buttonTemplate(file, label) {
  const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
  function find(node) {
    if (node.tag === 'button' && node.props.some(prop => prop.loc.source.includes('aria-label') && prop.loc.source.includes(label)))
      return node
    return node.children?.map(find).find(Boolean)
  }
  const button = find(descriptor.template.ast)
  assert.ok(button, label)
  const render = compile(button.loc.source, { isCustomElement: () => true })
  return view => render(proxyRefs(view), []).props
}
const profileEntry = buttonTemplate('../src/pages/profile.vue', '我的消息')
const markButton = buttonTemplate('../src/pages/messages.vue', '一键已读')

async function fixture(t) {
  const storage = new Map()
  const dots = []
  const routes = []
  const toasts = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    showTabBarRedDot: ({ index }) => dots.push([index, true]),
    hideTabBarRedDot: ({ index }) => dots.push([index, false]),
    navigateTo: ({ url }) => routes.push(url),
    getNetworkType: input => input.success?.({ networkType: 'wifi' }),
    showToast: ({ title }) => toasts.push(title),
  }
  setProductFeedbackDemoActor('student-a')
  const repo = createLocalCommunityRepository()
  await repo.activateAccount()
  globalThis.__campusTestCommunityRepository = repo
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useMessagesStore()
  t.after(() => disposePinia(pinia))
  function mount(component) {
    const hooks = globalThis.__campusTestHooks = {}
    const scope = effectScope()
    const view = scope.run(() => component.setup({}, { expose() {}, emit() {} }))
    t.after(() => scope.stop())
    return { view, hooks }
  }
  const time = Date.UTC(2026, 11, 3, 8)
  t.mock.method(Date, 'now', () => time)
  const writer = createLocalNotifications(() => 'me')
  function add(id, createdAt = time, recipientUserId = 'me', feedbackId) {
    writer.add({ id, createdAt: new Date(createdAt).toISOString(), type: 'system', recipientUserId, content: '合成通知', feedbackId })
  }
  function unread() {
    return writer.list().items.filter(item => !item.readAt).map(item => item.id)
  }
  const profile = mount(Profile)
  function open() {
    profileEntry(profile.view).onClick()
    assert.equal(routes.at(-1), '/pages/messages')
    profile.hooks.onHide()
    return mount(Inbox)
  }
  return { repo, store, dots, toasts, routes, profile, open, add, unread, time }
}

function delayFirstMark(repo, afterWrite = false) {
  const mark = repo.markNotificationsRead
  const entered = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const writes = []
  repo.markNotificationsRead = async (...args) => {
    writes.push(args)
    if (writes.length !== 1)
      return mark(...args)
    if (afterWrite)
      await mark(...args)
    entered.resolve()
    await pending.promise
    if (!afterWrite)
      await mark(...args)
  }
  return { writes, entered: entered.promise, release: pending.resolve }
}

for (const remount of [false, true]) {
  test(`消息自动标读中同毫秒到达，${remount ? '从个人页重新进入' : '同页隐藏再显示'}保留红点并可一键已读`, async (t) => {
    const f = await fixture(t)
    for (let i = 0; i < 24; i++)
      f.add(`old-${i}`, f.time - 1 - i)
    f.add('at-boundary')
    f.add('other-inbox', f.time, 'u1')
    await f.profile.hooks.onShow()
    assert.equal(f.profile.view.unread.value, 25)
    assert.deepEqual(f.dots.at(-1), [4, true])
    const original = f.open()
    const ack = delayFirstMark(f.repo, true)
    const first = original.hooks.onShow()
    await ack.entered
    f.add('arrived')
    let active = original
    if (remount) {
      original.hooks.onUnload()
      await f.profile.hooks.onShow()
      assert.equal(f.profile.view.unread.value, 1)
      active = f.open()
    }
    else {
      original.hooks.onHide()
    }
    const second = active.hooks.onShow()
    await tick()
    ack.release()
    await Promise.all([first, second])
    assert.equal(ack.writes.length, 1, 're-entry must not acknowledge a newer inbox snapshot while its previous receipt is pending')
    assert.deepEqual(f.unread(), ['arrived'])
    assert.deepEqual(f.dots.at(-1), [4, true])
    assert.equal(markButton(active.view).disabled, false)
    await markButton(active.view).onClick()
    assert.equal(f.profile.view.unread.value, 0)
    assert.deepEqual(f.dots.at(-1), [4, false])
    assert.equal(markButton(active.view).disabled, true)
    assert.equal(createLocalNotifications(() => 'u1').list().unreadCount, 1)
  })
}

test('手动一键已读按点击前摘要确认，点击后同毫秒再来的通知仍能单独标读', async (t) => {
  const f = await fixture(t)
  await f.profile.hooks.onShow()
  const inbox = f.open()
  await inbox.hooks.onShow()
  f.add('seen')
  await f.store.refreshOnResume()
  const ack = delayFirstMark(f.repo)
  const marking = inbox.view.markAll()
  await ack.entered
  f.add('after-click')
  ack.release()
  await marking
  assert.deepEqual(f.unread(), ['after-click'])
  assert.equal(inbox.view.canMarkAll.value, true)
  assert.deepEqual(f.dots.at(-1), [4, true])
  await inbox.view.markAll()
  assert.equal(f.store.unreadCount, 0)
  assert.deepEqual(f.dots.at(-1), [4, false])
})

test('从详情返回后收到上一次进页的迟到回执，仍能一次标读当前页确认过的跨页新通知', async (t) => {
  const f = await fixture(t)
  f.add('feedback', f.time - 1, 'feedback-demo-student-a', 'ticket-a')
  await f.profile.hooks.onShow()
  const inbox = f.open()
  const ack = delayFirstMark(f.repo, true)
  const opening = inbox.hooks.onShow()
  await ack.entered
  try {
    await inbox.view.openNotice(f.store.notifications[0])
    assert.equal(f.routes.at(-1), '/pages/feedback/index?id=ticket-a')
    inbox.hooks.onHide()
    for (let i = 0; i < 32; i++)
      f.add(`arrived-${i}`)
    await inbox.hooks.onShow()
  }
  finally {
    ack.release()
  }
  await opening
  assert.equal(f.store.unreadCount, 32)
  assert.deepEqual(f.dots.at(-1), [4, true])
  await inbox.view.markAll()
  assert.equal(f.store.unreadCount, 0)
  assert.deepEqual(f.dots.at(-1), [4, false])
})

test('首轮回执完成再退出，个人页与重开的消息页保留途中到达的未读，处理后恢复平常的进页标读', async (t) => {
  const f = await fixture(t)
  f.add('old')
  await f.profile.hooks.onShow()
  const original = f.open()
  const ack = delayFirstMark(f.repo)
  const first = original.hooks.onShow()
  await ack.entered
  f.add('arrived')
  ack.release()
  await first
  original.hooks.onUnload()
  await f.profile.hooks.onShow()
  assert.equal(f.profile.view.unread.value, 1)
  const next = f.open()
  await next.hooks.onShow()
  assert.deepEqual(f.unread(), ['arrived'])
  assert.equal(next.view.canMarkAll.value, true)
  await next.view.markAll()
  next.hooks.onUnload()
  f.add('next-visit')
  await f.profile.hooks.onShow()
  assert.equal(f.profile.view.unread.value, 1)
  await f.open().hooks.onShow()
  assert.equal(f.profile.view.unread.value, 0)
})

test('手动确认已翻页的 61 条同毫秒消息，分两批，期间新增的第 62 条留在红点', async (t) => {
  const f = await fixture(t)
  await f.profile.hooks.onShow()
  const inbox = f.open()
  await inbox.hooks.onShow()
  for (let i = 0; i < 61; i++)
    f.add(`seen-${i}`)
  await f.store.load()
  while (f.store.hasMore)
    await f.store.loadMore()
  assert.equal(f.store.notifications.length, 61)
  const ack = delayFirstMark(f.repo)
  const marking = inbox.view.markAll()
  await ack.entered
  f.add('newest')
  ack.release()
  await marking
  assert.deepEqual(ack.writes.map(([ids]) => ids.length), [50, 11])
  assert.equal(f.store.unreadCount, 1)
  assert.equal(f.store.notifications.find(item => item.id === 'newest')?.readAt, undefined)
  assert.deepEqual(f.dots.at(-1), [4, true])
  await inbox.view.markAll()
  assert.equal(f.store.unreadCount, 0)
})

test('反馈演示甲乙甲切换期间，旧甲标读回执不能重刷新一轮甲的收件箱', async (t) => {
  const f = await fixture(t)
  f.add('a-old', f.time, 'feedback-demo-student-a', 'a-thread')
  f.add('b-only', f.time, 'feedback-demo-student-b', 'b-thread')
  await f.profile.hooks.onShow()
  const ack = delayFirstMark(f.repo, true)
  const inbox = f.open()
  const marking = inbox.hooks.onShow()
  await ack.entered
  setProductFeedbackDemoActor('student-b')
  await f.store.load()
  assert.deepEqual(f.unread(), ['b-only'])
  setProductFeedbackDemoActor('student-a')
  f.add('a-new', f.time, 'feedback-demo-student-a', 'a-thread-2')
  assert.equal(f.store.loaded, false)
  ack.release()
  await marking
  assert.equal(f.store.loaded, false, 'the old receipt must not hydrate the replacement session')
  assert.deepEqual(f.unread(), ['a-new'])
  await f.profile.hooks.onShow()
  assert.equal(f.profile.view.unread.value, 1)
})

test('首屏与同毫秒尾页之间插入低排序 ID：自动回执不收它，手动点击只收点击前批次', async (t) => {
  const f = await fixture(t)
  await f.profile.hooks.onShow()
  for (let i = 0; i < 21; i++)
    f.add(`older-${String(i).padStart(2, '0')}`)
  const list = f.repo.listNotifications
  let inserted = false
  f.repo.listNotifications = async (cursor) => {
    if (cursor && !inserted) {
      inserted = true
      f.add('a-in-tail')
    }
    return list(cursor)
  }
  const inbox = f.open()
  const auto = delayFirstMark(f.repo)
  const first = inbox.hooks.onShow()
  await auto.entered
  assert.equal(inserted, true)
  assert.ok(!auto.writes[0][0].includes('a-in-tail'))
  assert.equal(f.store.unreadCount, 22, 'the displayed count includes arrivals actually observed in the boundary tail')
  auto.release()
  await first
  assert.equal(f.store.unreadCount, 2)
  assert.equal(inbox.view.canMarkAll.value, true)
  const manual = delayFirstMark(f.repo)
  const marking = inbox.view.markAll()
  await manual.entered
  f.add('a-after-click')
  manual.release()
  await marking
  assert.ok(manual.writes[0][0].includes('a-in-tail'))
  assert.ok(!manual.writes[0][0].includes('a-after-click'))
  assert.equal(f.store.unreadCount, 1)
  assert.deepEqual(f.dots.at(-1), [4, true])
})

test('演示甲的失败回执跨过甲乙甲不弹错，乙的首轮进页可标读自己的消息', async (t) => {
  const f = await fixture(t)
  f.add('notice-a', f.time, 'feedback-demo-student-a', 'thread-a')
  f.add('notice-b', f.time, 'feedback-demo-student-b', 'thread-b')
  await f.profile.hooks.onShow()
  const entered = Promise.withResolvers()
  const receipt = Promise.withResolvers()
  const mark = f.repo.markNotificationsRead
  f.repo.markNotificationsRead = () => {
    entered.resolve()
    return receipt.promise
  }
  const inbox = f.open()
  const first = inbox.hooks.onShow()
  await entered.promise
  setProductFeedbackDemoActor('student-b')
  setProductFeedbackDemoActor('student-a')
  receipt.reject(new Error('旧甲回执失败'))
  await first
  assert.deepEqual(f.toasts, [])
  f.repo.markNotificationsRead = mark
  await inbox.hooks.onShow()
  assert.deepEqual(f.unread(), [])
  inbox.hooks.onHide()
  setProductFeedbackDemoActor('student-b')
  assert.deepEqual(f.unread(), ['notice-b'])
  await inbox.hooks.onShow()
  assert.deepEqual(f.unread(), [])
  assert.deepEqual(f.dots.at(-1), [4, false])
})

test('前台摘要只读首屏，消息页等确切跨页批次就绪才允许一键已读', async (t) => {
  const f = await fixture(t)
  for (let i = 0; i < 121; i++)
    f.add(`known-${String(i).padStart(3, '0')}`)
  const list = f.repo.listNotifications
  const tailStarted = Promise.withResolvers()
  const tailReady = Promise.withResolvers()
  const reads = []
  f.repo.listNotifications = async (cursor) => {
    reads.push(cursor)
    if (cursor && reads.length === 3) {
      tailStarted.resolve()
      await tailReady.promise
    }
    return list(cursor)
  }
  await f.profile.hooks.onShow()
  assert.deepEqual(reads, [undefined])
  assert.equal(f.store.unreadCount, 121)
  const inbox = f.open()
  const opening = inbox.hooks.onShow()
  try {
    await tailStarted.promise
    assert.equal(inbox.view.canMarkAll.value, false)
  }
  finally {
    tailReady.resolve()
  }
  await opening
  assert.equal(f.store.unreadCount, 101)
  assert.equal(inbox.view.canMarkAll.value, true)
  await inbox.view.markAll()
  assert.equal(f.store.unreadCount, 0)
})

test('一键已读第二批失败可重试，触底发现的新项不会加入在途批次', async (t) => {
  const f = await fixture(t)
  await f.profile.hooks.onShow()
  const inbox = f.open()
  await inbox.hooks.onShow()
  const old = Array.from({ length: 111 }, (_, i) => `known-${String(i).padStart(3, '0')}`)
  for (const id of old)
    f.add(id)
  await f.store.load()
  const mark = f.repo.markNotificationsRead
  const secondBatch = Promise.withResolvers()
  const failure = Promise.withResolvers()
  const writes = []
  f.repo.markNotificationsRead = async (ids, cutoff) => {
    assert.equal(cutoff, undefined)
    writes.push(ids)
    if (writes.length === 2) {
      secondBatch.resolve()
      await failure.promise
      throw new Error('合成第二批标读失败')
    }
    return mark(ids)
  }
  const firstClick = inbox.view.markAll()
  try {
    await secondBatch.promise
    f.add('known-080-partial-arrival')
    await f.store.loadMore()
    assert.ok(f.store.notifications.some(item => item.id === 'known-080-partial-arrival'))
    assert.equal(inbox.view.canMarkAll.value, false)
    await inbox.view.markAll()
    assert.equal(writes.length, 2)
    f.add('known-079-after-tail')
  }
  finally {
    failure.resolve()
  }
  await firstClick
  assert.ok(f.toasts.includes('合成第二批标读失败'))
  assert.deepEqual(writes.map(ids => ids.length), [50, 50])
  assert.ok(writes.flat().every(id => old.includes(id)))
  assert.equal(f.store.unreadCount, 63, 'the visible inbox reloads after a failed batch')
  assert.equal(inbox.view.canMarkAll.value, true)

  inbox.hooks.onHide()
  await f.profile.hooks.onShow()
  const reopened = f.open()
  await reopened.hooks.onShow()
  assert.equal(writes.length, 2, 're-entry must not silently finish or expand the failed action')
  assert.equal(f.store.unreadCount, 63)
  assert.equal(reopened.view.canMarkAll.value, true)
  await reopened.view.markAll()
  assert.deepEqual(writes.slice(2).map(ids => ids.length), [50, 13])
  assert.equal(f.store.unreadCount, 0)
})
