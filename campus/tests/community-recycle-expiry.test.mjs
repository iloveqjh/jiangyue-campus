/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { nextTick, reactive } from 'vue'
import { byClass, compileComponent, dataModule, element, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

const hooks = ['onShow', 'onHide', 'onUnload', 'onReachBottom', 'onPullDownRefresh']
const { default: Recycle } = await import(compileComponent('../src/pages/community/recycle.vue', {
  '@dcloudio/uni-app': dataModule(hooks.map(name => `export const ${name} = f => globalThis.__campusTestHooks.${name} = f`).join('\n')),
  '../../stores/community': dataModule('export const useCommunityStore = () => globalThis.__campusTestStore'),
}))
const start = new Date(2026, 11, 29, 17, 13, 34).getTime()
function entry(id, ms, blockedReason) {
  const createdAt = new Date(start - 60_000).toISOString()
  return { id, content: id, createdAt, trashedAt: createdAt, restoreUntil: new Date(start + ms).toISOString(), lifecycleRevision: 1, canRestore: !blockedReason, blockedReason }
}

async function page(t, first, more = []) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const modals = []
  globalThis.uni = { showModal: input => modals.push(input) }
  const events = globalThis.__campusTestHooks = {}
  const store = globalThis.__campusTestStore = reactive({
    accountState: 'active',
    accountRevision: 1,
    postTrashEnabled: true,
    submitting: false,
    ownDataBusy: false,
    initialize() {},
    loadMyTrashedPosts: t.mock.fn(async ({ cursor } = {}) => cursor
      ? { items: more, hasMore: false }
      : { items: first, hasMore: !!more.length, cursor: more.length ? 'more' : undefined }),
    changePostLifecycle: t.mock.fn(),
    deletePost: t.mock.fn(),
  })
  const root = element('root')
  const app = renderer.createApp(Recycle)
  app.mount(root)
  t.after(() => {
    app.unmount()
    delete globalThis.uni
    delete globalThis.__campusTestHooks
    delete globalThis.__campusTestStore
  })
  events.onShow()
  await settle()
  function row(id) {
    const item = byClass(root, 'recycle-list').children.find(node => byClass(node, 'body')?.text === id)
    const [restore, erase] = byClass(item, 'actions').children.filter(node => node.tag === 'button')
    return { status: byClass(item, 'availability').text, restore: restore.props, erase: erase.props }
  }
  return { row, store, modals, events, root }
}

test('回收站显示恢复截止的当地日期和时分秒', async (t) => {
  const { row } = await page(t, [entry('伞', 30_000)])
  assert.equal(row('伞').status, '可恢复至 2026/12/29 17:14:04')
})

test('追加页里先到期的两条同时禁用，前页随后到期，保留处置、删除和分页结果', async (t) => {
  const { row, store, events } = await page(t, [entry('晚', 60_000), entry('处置', 5000, 'moderated')], [entry('早', 30_000), entry('同刻', 30_000)])
  events.onReachBottom()
  await settle()
  t.mock.timers.tick(29_999)
  await nextTick()
  assert.equal(row('早').restore.disabled, false)
  t.mock.timers.tick(1)
  await nextTick()
  for (const id of ['早', '同刻']) {
    assert.equal(row(id).restore.disabled, true)
    assert.match(row(id).status, /已过恢复期限/)
    assert.equal(row(id).erase.disabled, false)
  }
  assert.equal(row('晚').restore.disabled, false)
  assert.match(row('处置').status, /处置状态/)
  assert.equal(row('处置').restore.disabled, true)
  t.mock.timers.tick(30_000)
  await nextTick()
  assert.equal(row('晚').restore.disabled, true)
  assert.equal(store.loadMyTrashedPosts.mock.callCount(), 2)
})

test('确认窗跨过截止，定时回调尚未执行时也不发恢复请求', async (t) => {
  const { row, store, modals, root } = await page(t, [entry('伞', 30_000)])
  const pending = row('伞').restore.onClick()
  t.mock.timers.setTime(start + 30_000)
  modals.shift().success({ confirm: true })
  await pending
  await nextTick()
  assert.equal(store.changePostLifecycle.mock.callCount(), 0)
  assert.equal(store.loadMyTrashedPosts.mock.callCount(), 1)
  assert.match(byClass(root, 'notice').children[0].text, /已过恢复期限/)
  assert.equal(row('伞').restore.disabled, true)
  assert.equal(row('伞').erase.disabled, false)
})

test('点击时已过期，定时回调尚未执行也不弹窗或重读列表', async (t) => {
  const { row, store, modals } = await page(t, [entry('伞', 30_000)])
  t.mock.timers.setTime(start + 30_000)
  await row('伞').restore.onClick()
  await nextTick()
  assert.equal(modals.length, 0)
  assert.equal(store.loadMyTrashedPosts.mock.callCount(), 1)
  assert.equal(row('伞').restore.disabled, true)
})

test('恢复确认期间换号或离页，旧确认不写入，新页面按当前时间判定', async (t) => {
  const { row, store, modals, events, root } = await page(t, [entry('伞', 30_000)])
  for (const leave of [() => store.accountRevision++, events.onHide]) {
    const pending = row('伞').restore.onClick()
    leave()
    modals.shift().success({ confirm: true })
    await pending
    await nextTick()
    assert.equal(byClass(root, 'recycle-item'), undefined)
    assert.equal(store.changePostLifecycle.mock.callCount(), 0)
    t.mock.timers.tick(15_000)
    events.onShow()
    await settle()
  }
  assert.equal(row('伞').restore.disabled, true)
  events.onUnload()
  await nextTick()
  assert.equal(byClass(root, 'recycle-item'), undefined)
})

test('超过单次计时上限时分段等待，隐藏和卸载立即取消计时', async (t) => {
  const month = 30 * 86_400_000
  const { row, events, store } = await page(t, [entry('伞', month), entry('笔', month + 1000)])
  const schedule = t.mock.method(globalThis, 'setTimeout')
  const cancel = t.mock.method(globalThis, 'clearTimeout')
  events.onHide()
  assert.ok(cancel.mock.calls.some(call => call.arguments[0] != null))
  events.onShow()
  await settle()
  assert.equal(schedule.mock.callCount(), 1)
  assert.ok(schedule.mock.calls[0].arguments[1] <= 2_147_483_647)
  t.mock.timers.tick(month - 1)
  await nextTick()
  assert.equal(row('伞').restore.disabled, false)
  t.mock.timers.tick(1)
  await nextTick()
  assert.equal(row('伞').restore.disabled, true)
  assert.equal(row('笔').restore.disabled, false)
  assert.equal(store.loadMyTrashedPosts.mock.callCount(), 2)
  events.onUnload()
  assert.equal(cancel.mock.calls.at(-1).arguments[0], schedule.mock.calls.at(-1).result)
})
