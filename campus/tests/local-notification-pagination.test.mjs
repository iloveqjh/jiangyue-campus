import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- This project uses Node's built-in test runner.
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createLocalNotifications, MESSAGES_STORAGE_KEY } = await import('../src/repositories/community/local-notifications.ts')

function noticeSeries(recipientUserId, total, sameTime = false) {
  return Array.from({ length: total }, (_, index) => ({
    id: `${recipientUserId}-${String(index + 1).padStart(2, '0')}`,
    recipientUserId,
    type: 'system',
    content: '合成站内通知',
    createdAt: new Date(Date.UTC(2026, 11, 1) + (sameTime ? 0 : index)).toISOString(),
  }))
}

function inboxes(notifications) {
  const storage = new Map([[MESSAGES_STORAGE_KEY, { version: 1, notifications }]])
  globalThis.uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
  }
  return {
    first: createLocalNotifications(() => 'me'),
    second: createLocalNotifications(() => 'me'),
    peer: createLocalNotifications(() => 'u1'),
  }
}

const ids = items => items.map(item => item.id)

test('40 条本机通知中先看 20 条，另一个实例删掉头 3 条，仍能读完原来的后 20 条', () => {
  const rows = noticeSeries('me', 40).reverse()
  const { first, second } = inboxes(rows)
  const head = first.list()
  assert.deepEqual(ids(head.items), ids(rows.slice(0, 20)))
  second.remove(ids(head.items.slice(0, 3)))
  const tail = first.list(head.cursor)
  assert.deepEqual(ids(tail.items), ids(rows.slice(20)))
  assert.equal(tail.unreadCount, 37)
  assert.equal(tail.hasMore, false)
  assert.deepEqual(ids(first.list(head.cursor).items), ids(tail.items))
})

test('同毫秒通知删掉锚点、新增头部通知后，两位收件人均可重试各自的游标', () => {
  const mine = noticeSeries('me', 45, true)
  const others = noticeSeries('u1', 45, true)
  const { first, second, peer } = inboxes([...mine, ...others])
  const head = first.list()
  const peerHead = peer.list()
  const myOrder = mine.toReversed()
  const peerOrder = others.toReversed()
  assert.deepEqual(ids(head.items), ids(myOrder.slice(0, 20)))
  assert.deepEqual(ids(peerHead.items), ids(peerOrder.slice(0, 20)))
  second.remove([head.items.at(-1).id, peerHead.items.at(-1).id])
  second.add({ ...mine.at(-1), id: 'me-46' })
  assert.throws(() => peer.list(head.cursor), { code: 'INVALID_INPUT' })
  const next = first.list(head.cursor)
  const last = first.list(next.cursor)
  assert.deepEqual(ids(next.items), ids(myOrder.slice(20, 40)))
  assert.deepEqual(ids(last.items), ids(myOrder.slice(40)))
  assert.deepEqual(ids(second.list(head.cursor).items), ids(next.items))
  assert.equal(last.hasMore, false)
  assert.equal(peer.list().unreadCount, 45)
  assert.deepEqual(ids(peer.list(peerHead.cursor).items), ids(peerOrder.slice(20, 40)))
})

test('旧数字 offset 可续读一次，以后按新锚点翻页', () => {
  const rows = noticeSeries('me', 45).reverse()
  const { first, second } = inboxes(rows)
  const middle = first.list('20')
  assert.deepEqual(ids(middle.items), ids(rows.slice(20, 40)))
  assert.ok(middle.cursor && !/^\d+$/.test(middle.cursor))
  second.remove(ids(rows.slice(0, 5)))
  assert.deepEqual(ids(first.list(middle.cursor).items), ids(rows.slice(40)))
  assert.deepEqual(first.list('100').items, [])
})

test('排序等价但 ID 不同的两条同毫秒消息跨页时都能读到', () => {
  const [sample, ...later] = noticeSeries('me', 20)
  const composed = { ...sample, id: 'notice-é' }
  const decomposed = { ...sample, id: 'notice-e\u0301' }
  const { first, second } = inboxes([decomposed, composed, ...later])
  const head = first.list()
  assert.equal(head.items.at(-1).id, composed.id)
  second.remove([composed.id])
  assert.deepEqual(ids(first.list(head.cursor).items), [decomposed.id])
  assert.throws(() => first.list('bad-cursor'), { code: 'INVALID_INPUT' })
})
