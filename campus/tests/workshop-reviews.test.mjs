/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createWorkshopReviews } = await import('../src/pages/nearby/workshop-reviews.ts')
function setup() {
  const storage = new Map()
  const device = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
  }
  return (actor, shop = 'bookshop') => createWorkshopReviews(device, shop, actor)
}

test('一人一店一条，公开满三人才算均分，编辑保留首次顺序且修改和撤回即时重算', async () => {
  const session = setup()
  const a = session('a')
  await a.save(4, '有安静的座位。', 0)
  await session('b').save(5, '可以坐下来慢慢挑。', 0)
  assert.equal((await a.view()).average, undefined)
  await session('c').save(3, '周末可能要等。', 0)
  const initial = await a.view()
  assert.equal(initial.average, '4.0')
  await a.save(3, '更新等候时间。', 1)
  const edited = await a.view()
  assert.equal(edited.own.created, initial.own.created)
  assert.equal(edited.reviews.length, 3)
  assert.equal(edited.average, '3.7')
  await assert.rejects(a.save(1, '过期更新', 1), /已更新/)
  await a.withdraw(2)
  assert.equal((await a.view()).average, undefined)
  assert.equal((await a.view()).reviews.length, 2)
  await a.save(2, '第二次到访。', 3)
  assert.equal((await a.view()).reviews.length, 3)
  const otherShop = session('a', 'second')
  assert.deepEqual((await otherShop.view()).reviews, [])
  await otherShop.save(5, '另一家店', 0)
  assert.equal((await a.view()).own.score, 2)
})
test('换演示角色隔离作者操作和举报理由，维护者只处理对应店铺、对应版本', async () => {
  const session = setup()
  const a = session('a')
  const b = session('b')
  const guest = session('guest')
  const admin = session('moderator')
  await a.save(4, '第一版', 0)
  await assert.rejects(guest.save(5, '测试', 0), /选择一位/)
  await assert.rejects(b.withdraw(1), /已更新/)
  await assert.rejects(a.report('a', 1, '自己'), /其他同学/)
  await b.report('a', 1, '含无关广告')
  await b.report('a', 1, '含无关广告')
  let reports = (await admin.view()).reports
  assert.equal(reports.length, 1)
  assert.deepEqual((await b.view()).reported, ['a'])
  assert.deepEqual((await guest.view()).reports, [])
  assert.equal((await b.view()).own, undefined)
  await assert.rejects(b.resolve(reports[0], 'hidden'), /维护者/)
  await assert.rejects(session('moderator', 'elsewhere').resolve(reports[0], 'hidden'), /维护者/)
  await a.save(4, '第二版', 1)
  await assert.rejects(admin.resolve(reports[0], 'hidden'), /已更新/)
  await admin.resolve(reports[0], 'dismissed')
  assert.deepEqual((await b.view()).reported, [])
  await b.report('a', 2, '关联第二版')
  reports = (await admin.view()).reports
  await admin.resolve(reports[0], 'hidden')
  assert.equal((await guest.view()).reviews.length, 0)
  assert.equal((await admin.view()).reports.length, 0)
  assert.equal((await a.view()).own.state, 'hidden')
  await assert.rejects(a.save(3, '旧隐藏状态直接重现', 3), /隐藏/)
})
test('演示点评读取损坏或写满不会覆盖原记录', async () => {
  let value = 'broken'
  let writes = 0
  const api = createWorkshopReviews({
    getStorageSync: () => value,
    setStorageSync: () => {
      writes++
      throw new Error('full')
    },
  }, 'demo', 'a')
  await assert.rejects(api.save(4, '文字', 0), /保留原数据/)
  assert.equal(writes, 0)
  value = ''
  await assert.rejects(api.save(0, '分数越界', 0), /1–5/)
  await assert.rejects(api.save(4, '  ', 0), /1–300/)
  await assert.rejects(api.save(4, '文字', 0), /full/)
  assert.equal(writes, 1)
})
