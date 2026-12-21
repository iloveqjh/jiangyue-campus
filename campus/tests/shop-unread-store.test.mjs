/* eslint-disable test/no-import-node-test -- Runs against the actual Pinia store with a synthetic provider. */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const shopStub = [
  'export const shopPreviewEnabled = true',
  'export const shopPreviewActorEvent = "test-shop-actor"',
  'export const shopFeatureAvailable = () => globalThis.__shopBadgeFixture.enabled',
  'export const getShopPreviewActor = () => globalThis.__shopBadgeFixture.actor',
  'export const shopRepository = new Proxy({}, { get: (_, key) => globalThis.__shopBadgeFixture.repo[key] })',
].join('\n')
const loader = `
export function resolve(specifier, context, nextResolve) {
  if (specifier === '../repositories/shops' && context.parentURL?.endsWith('/src/stores/messages.ts'))
    return { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(shopStub)}`)}, shortCircuit: true }
  return nextResolve(specifier, context)
}
`
register(`data:text/javascript,${encodeURIComponent(loader)}`)
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useMessagesStore } = await import('../src/stores/messages.ts')

function fixture(t, enabled = true) {
  const dot = []
  const calls = []
  const events = new Map()
  globalThis.uni = {
    $on: (event, call) => events.set(event, call),
    $off: event => events.delete(event),
    showTabBarRedDot: () => dot.push(true),
    hideTabBarRedDot: () => dot.push(false),
  }
  const ordinary = [{ id: 'feedback-notice', type: 'system', feedbackId: 'synthetic-feedback', createdAt: '2026-12-02T00:00:00Z' }]
  const markCommunity = async (ids) => {
    for (const item of ordinary) {
      if (!ids || ids.includes(item.id))
        item.readAt = '2026-12-02T01:00:00Z'
    }
  }
  globalThis.__campusTestCommunityRepository = {
    listNotifications: async () => ({ items: ordinary.map(item => ({ ...item })), unreadCount: ordinary.filter(item => !item.readAt).length, hasMore: false }),
    markNotificationsRead: markCommunity,
  }
  const reply = value => ({ items: [], hasMore: false, unreadCount: value })
  const state = {
    enabled,
    actor: 'a',
    count: 1,
    read: async () => reply(state.count),
    markAll: async () => { state.count = 0 },
    repo: {
      listNotifications: (query) => {
        calls.push({ actor: state.actor, ...query })
        return state.read()
      },
      markAllNotificationsRead: () => state.markAll(),
    },
  }
  globalThis.__shopBadgeFixture = state
  const pinia = createPinia()
  setActivePinia(pinia)
  const community = useCommunityStore()
  community.loaded = true
  community.accountState = 'active'
  community.currentUser = { id: 'synthetic-community', nickname: '合成学生' }
  const store = useMessagesStore()
  t.after(() => disposePinia(pinia))
  function switchActor(actor) {
    state.actor = actor
    events.get('test-shop-actor')()
  }
  return { store, state, dot, calls, reply, switchActor }
}

test('点评与产品反馈计数相加，各自标读保留另一来源的点', async (t) => {
  const { store, state, dot } = fixture(t)
  await store.load()
  await tick()
  assert.equal(store.totalUnreadCount, 2)
  assert.equal(dot.at(-1), true)

  state.count = 0
  await store.refreshShopUnreadAfterRead()
  assert.equal(store.totalUnreadCount, 1)
  assert.equal(dot.at(-1), true)
  await store.markAsRead('feedback-notice')
  assert.equal(store.totalUnreadCount, 0)
  assert.equal(dot.at(-1), false)
})

test('接口故障保留红点，旧读回包不能复活刚读过的点评红点', async (t) => {
  const { store, state, dot, reply } = fixture(t)
  await store.load()
  await tick()
  state.read = () => Promise.reject(new Error('点评网络失败'))
  await store.refreshShopUnreadAfterRead()
  assert.equal(store.shopUnreadCount, 1)
  assert.equal(dot.at(-1), true)
  assert.equal(store.storageIssue, '')

  let finishOld
  state.read = () => new Promise((resolve) => {
    finishOld = resolve
  })
  await store.load()
  state.read = async () => reply(0)
  await store.refreshShopUnreadAfterRead()
  finishOld(reply(1))
  await tick()
  assert.equal(store.shopUnreadCount, 0)
  assert.equal(store.totalUnreadCount, 1)
})

test('预览甲乙甲只接受最新一轮，访客与默认关闭不查询点评', async (t) => {
  const f = fixture(t)
  let finishOld
  f.state.read = () => new Promise((resolve) => {
    finishOld = resolve
  })
  await f.store.load()
  f.state.read = async () => f.reply(2)
  f.switchActor('b')
  await tick()
  assert.equal(f.store.shopUnreadCount, 2)

  f.state.read = async () => f.reply(1)
  f.switchActor('a')
  await tick()
  finishOld(f.reply(9))
  await tick()
  assert.equal(f.store.shopUnreadCount, 1)
  f.switchActor('guest')
  assert.equal(f.store.shopUnreadCount, 0)
  await f.store.load()
  assert.deepEqual(f.calls.map(call => call.actor), ['a', 'b', 'a'])
  assert.equal(f.store.totalUnreadCount, 1)
})

test('默认关闭保留原消息加载和标读', async (t) => {
  const f = fixture(t, false)
  await f.store.load()
  assert.equal(f.calls.length, 0)
  assert.equal(f.store.totalUnreadCount, 1)
  await f.store.markAllAsRead()
  assert.equal(f.store.totalUnreadCount, 0)
})

test('一键已读同时提交两来源，失败侧保留红点供重试', async (t) => {
  const { store, state, dot } = fixture(t)
  await store.load()
  await tick()
  state.markAll = () => Promise.reject(new Error('点评已读接口失败'))
  await assert.rejects(store.markAllAsRead(), /点评已读接口失败/)
  assert.equal(store.unreadCount, 0)
  assert.equal(store.shopUnreadCount, 1)
  assert.equal(dot.at(-1), true)

  state.markAll = async () => {
    state.count = 0
  }
  await store.markAllAsRead()
  assert.equal(store.totalUnreadCount, 0)
  assert.equal(dot.at(-1), false)
})
