const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { memoryDb } = require('../test-support/memory-db')

function service(name, location, hours, clientRequestId, dates = {}) {
  return {
    kind: 'service',
    applicableTo: '合成校区',
    materialSchema: 2,
    clientRequestId,
    content: {
      name,
      category: 'dining',
      location,
      summary: '合成门店资料',
      source: '合成校内公告',
      verifiedAt: '2026-12-03',
      openingText: hours,
    },
    ...dates,
  }
}
const ref = materialId => ({ kind: 'service', materialId })

async function fixture() {
  const db = memoryDb()
  let now = Date.parse('2026-12-03T08:00:00+08:00')
  let request = 0
  const admin = await activateUser(db, 'synthetic-shop-material-admin', now)
  const student = await activateUser(db, 'synthetic-shop-material-student', now)
  await db.set('users', admin._id, { ...admin, role: 'admin' })
  const api = createApi(db, {
    now: () => now,
    moderation: { check: async () => 'pass' },
    shops: { enabled: true, writerAccountKeys: [student._id] },
    feedEnabled: true,
    feedKey: 'local-shop-material-projection-test-only',
  })
  const guest = 'synthetic-shop-material-guest'
  const action = (action, input, openid = guest) => api({ action, input }, openid)
  const shops = (op, input, openid) => action('shops', { op, requestId: `shop-material-${++request}`, ...input }, openid)
  const save = input => action('saveDatedMaterial', input, admin.openid)
  const bind = (materialRefs, details = {}) => shops('saveStore', {
    scope: 'campus',
    campus: '合成校区',
    category: '餐饮',
    materialRefs,
    state: 'published',
    expectedRevision: 0,
    verifiedShop: true,
    ...details,
  }, admin.openid)
  return {
    action,
    admin: admin.openid,
    bind,
    db,
    save,
    shops,
    student: student.openid,
    setTime(local) {
      now = Date.parse(local)
    },
  }
}

function data(result) {
  assert.equal(result.ok, true, result.error?.message)
  return result.data
}

test('directory rechecks only one page of stores and materials in batches, preserving order and continuation', async (t) => {
  const f = await fixture()
  const ids = Array.from({ length: 51 }, (_, i) => `shop_${100 + i}`)
  for (const [index, id] of ids.entries()) {
    const materialId = `material_${id}`
    await f.db.set('materials', materialId, { ...service(id, '合成北门', '08:00–18:00', id), state: 'published' })
    await f.db.set('shop_storefronts', id, {
      scope: 'campus',
      state: index % 2 ? 'published' : 'paused',
      createdAt: 1000,
      primaryMaterial: ref(materialId),
    })
  }
  const get = t.mock.method(f.db, 'get')
  const getMany = t.mock.method(f.db, 'getMany')
  const list = t.mock.method(f.db, 'list')
  const first = data(await f.shops('listStores', { scope: 'campus' }))
  const expected = ids.reverse()
  assert.deepEqual(first.items.map(row => row.name), expected.slice(0, 20))
  const lookups = get.mock.calls.filter(call => call.arguments[0] !== 'users').length
  t.diagnostic(`20 门店：目录 ${list.mock.callCount()} 次，按 ID 单查 ${lookups} 次，批查 ${getMany.mock.callCount()} 次`)
  assert.equal(lookups, 0)
  assert.equal(getMany.mock.callCount(), 2)
  assert.equal(list.mock.callCount(), 2)
  const second = data(await f.shops('listStores', { scope: 'campus', cursor: first.cursor }))
  assert.deepEqual(second.items.map(row => row.id), expected.slice(20, 40))
  await f.db.remove('materials', `material_${expected[49]}`)
  const large = data(await f.shops('listStores', { limit: 50 }))
  assert.deepEqual(large.items.map(row => row.id), expected.slice(0, 49))
  assert.ok(getMany.mock.calls.every(call => call.arguments[1].length <= 24))
  const last = data(await f.shops('listStores', { cursor: large.cursor }))
  assert.deepEqual(last.items.map(row => row.id), expected.slice(50))
  assert.equal(last.hasMore, false)
})

test('a failed material batch cannot masquerade as an empty directory or resurrect an old post link', async (t) => {
  const f = await fixture()
  const material = data(await f.save(service('合成门店', '合成东门', '08:00–18:00', 'shop-batch-failure')))
  const shop = data(await f.bind([ref(material.id)]))
  const getMany = f.db.getMany
  const reads = t.mock.method(f.db, 'getMany', (collection, ...args) => {
    if (collection === 'materials')
      throw new Error('合成资料读取中断')
    return getMany(collection, ...args)
  })
  t.mock.method(console, 'error', () => {})
  const failed = await f.shops('listStores', {})
  assert.equal(failed.error?.code, 'INTERNAL_ERROR')
  assert.deepEqual(data(await f.shops('listStoreReferences', { storeIds: [shop.id] })).items, [])
  reads.mock.restore()
  assert.deepEqual(data(await f.shops('listStores', {})).items.map(row => row.id), [shop.id])
})

test('scheduled primary keeps the active edition across details, lookup, binding and campus posts until the China-day boundary', async () => {
  const f = await fixture()
  const current = data(await f.save(service('合成北店', '合成北门', '08:00–18:00', 'shop-north-edition', { effectiveThrough: '2026-12-04' })))
  const materialRef = ref(current.id)
  const shop = data(await f.bind([materialRef]))
  const vote = data(await f.shops('submit', { storeId: shop.id, score: 4, expectedRevision: 0, content: '合成用餐体验' }, f.student))
  assert.equal(vote.status, 'public')
  const next = data(await f.save(service('合成东店', '合成东门', '09:00–17:00', 'shop-east-edition', {
    materialId: current.id,
    expectedRevision: current.revision,
    effectiveFrom: '2026-12-06',
    effectiveThrough: '2026-12-08',
  })))
  assert.equal((await f.db.get('materials', current.id)).content.name, next.content.name)

  async function assertEdition(expected) {
    const detail = data(await f.shops('getStore', { storeId: shop.id }))
    assert.deepEqual([detail.store.name, detail.store.location, detail.store.hours], [expected.content.name, expected.content.location, expected.content.openingText])
    assert.equal(detail.reviews[0].id, vote.id)
    assert.deepEqual(detail.rating, { count: 1 })
    assert.deepEqual(data(await f.shops('findStore', materialRef)), { storeId: shop.id })
    assert.equal(data(await f.shops('listStores', { scope: 'campus' })).items[0].name, expected.content.name)
    const managed = data(await f.shops('listManagedStores', {}, f.admin)).items[0]
    assert.equal(managed.name, expected.content.name)
    assert.equal(managed.public, true)
    const material = data(await f.action('getMaterial', { materialId: current.id, materialSchema: 2, materialAvailability: 1 }))
    assert.equal(material.material.revision, expected.revision)
  }
  f.setTime('2026-12-04T23:59:59+08:00')
  await assertEdition(current)
  data(await f.bind([materialRef], { storeId: shop.id, expectedRevision: shop.revision }))
  assert.equal((await f.db.get('shop_storefronts', shop.id)).name, current.content.name)
  const oldPost = { category: 'dynamic', storeId: shop.id, content: '合成北门探店', clientRequestId: 'shop-post-old-edition' }
  const linked = data(await f.action('createPost', oldPost, f.student))
  assert.deepEqual(linked.linkedStore, { id: shop.id, name: current.content.name })

  async function assertLinkedHistory(expectedName) {
    const expectedLink = expectedName && { id: shop.id, name: expectedName }
    const direct = data(await f.action('getPost', { postId: linked.id }, f.student))
    const retried = data(await f.action('createPost', oldPost, f.student))
    const oldFeed = data(await f.action('listPosts', { storeId: shop.id }, f.student))
    const newFeed = data(await f.action('listFeedV2', { storeId: shop.id }, f.student))
    for (const post of [direct, retried, oldFeed.items.find(post => post.id === linked.id), newFeed.items.find(post => post.id === linked.id)]) {
      assert.equal(post.content, linked.content)
      assert.equal(post.storeId, shop.id)
      assert.deepEqual(post.linkedStore, expectedLink)
    }
  }
  await assertLinkedHistory(current.content.name)

  f.setTime('2026-12-05T00:00:00+08:00')
  assert.deepEqual(data(await f.shops('findStore', materialRef)), {})
  assert.deepEqual(data(await f.shops('listStores', { scope: 'campus' })).items, [])
  assert.equal((await f.shops('getStore', { storeId: shop.id })).error.code, 'NOT_FOUND')
  assert.equal((await f.shops('listManagedStores', {}, f.admin)).data.items[0].public, false)
  const expiredLink = await f.action('createPost', { category: 'dynamic', storeId: shop.id, content: '合成过期关联', clientRequestId: 'shop-post-gap' }, f.student)
  assert.equal(expiredLink.error.code, 'NOT_FOUND')
  await assertLinkedHistory()

  f.setTime('2026-12-06T00:00:00+08:00')
  await assertEdition(next)
  await assertLinkedHistory(next.content.name)
  const currentLink = data(await f.action('createPost', { category: 'dynamic', storeId: shop.id, content: '合成东门探店', clientRequestId: 'shop-post-new-edition' }, f.student))
  assert.deepEqual(currentLink.linkedStore, { id: shop.id, name: next.content.name })
  data(await f.action('withdrawMaterial', { materialId: current.id, expectedRevision: next.revision, clientRequestId: 'shop-withdraw-linked-history' }, f.admin))
  await assertLinkedHistory()
})

test('future first publication and raw drafts cannot bind; withdrawn secondary references no longer redirect the original link', async () => {
  const f = await fixture()
  const future = data(await f.save(service('合成未来门店', '合成东门', '09:00–20:00', 'shop-future-first', { effectiveFrom: '2026-12-05' })))
  assert.equal((await f.bind([ref(future.id)])).error.code, 'CONFLICT')
  await f.db.set('materials', 'synthetic-shop-draft', { kind: 'service', state: 'draft', content: { name: '合成草稿', category: 'dining' } })
  assert.equal((await f.bind([ref('synthetic-shop-draft')])).error.code, 'CONFLICT')

  const active = data(await f.save(service('合成当前门店', '合成西门', '08:00–22:00', 'shop-active-alias')))
  f.setTime('2026-12-05T00:00:00+08:00')
  const shop = data(await f.bind([ref(future.id), ref(active.id)]))
  assert.deepEqual(data(await f.shops('findStore', ref(active.id))), { storeId: shop.id })
  data(await f.action('withdrawMaterial', { materialId: active.id, expectedRevision: active.revision, clientRequestId: 'shop-withdraw-secondary' }, f.admin))
  assert.deepEqual(data(await f.shops('findStore', ref(active.id))), {})
  assert.deepEqual(data(await f.shops('findStore', ref(future.id))), { storeId: shop.id })
  assert.equal(data(await f.shops('getStore', { storeId: shop.id })).store.name, future.content.name)

  const change = service('合成公交站', '合成东门', '09:00–20:00', 'shop-becomes-transport', {
    materialId: future.id,
    expectedRevision: future.revision,
    effectiveFrom: '2026-12-06',
  })
  change.content.category = 'transport'
  data(await f.save(change))
  assert.deepEqual(data(await f.shops('findStore', ref(future.id))), { storeId: shop.id })
  f.setTime('2026-12-06T00:00:00+08:00')
  assert.deepEqual(data(await f.shops('findStore', ref(future.id))), {})
  assert.equal((await f.shops('getStore', { storeId: shop.id })).error.code, 'NOT_FOUND')
})
