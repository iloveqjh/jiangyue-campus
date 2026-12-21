const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { publicMaterialAt } = require('../lib/materials')
const { pageInput } = require('../lib/validation')
const { memoryDb } = require('../test-support/memory-db')

function bus(name, clientRequestId, extra = {}) {
  return {
    kind: 'service',
    applicableTo: '隔离校区',
    content: { name, aliases: [name], category: 'transport', location: name, summary: '合成公交路线', source: '合成改站公告', verifiedAt: '2026-12-01' },
    clientRequestId,
    materialSchema: 2,
    ...extra,
  }
}

async function fixture() {
  const db = memoryDb()
  let now = Date.parse('2026-12-03T08:00:00+08:00')
  const admin = await activateUser(db, 'synthetic-material-admin', now)
  await db.set('users', admin._id, { ...admin, role: 'admin' })
  const student = await activateUser(db, 'synthetic-material-student', now)
  const api = createApi(db, { now: () => now, moderation: { check: async () => 'pass' } })
  const call = (action, input = {}, who = student) => api({ action, input }, who.openid)
  async function data(action, input, who) {
    const result = await call(action, input, who)
    assert.equal(result.ok, true, JSON.stringify(result.error))
    return result.data
  }
  return {
    db,
    call,
    data,
    admin,
    clock: () => now,
    setTime(local) { now = Date.parse(local) },
    save: (action, input) => data(action, input, admin),
    detail: materialId => data('getMaterial', { materialId, materialSchema: 2, materialAvailability: 1 }),
    list: (more = {}) => data('listMaterials', { kind: 'service', materialSchema: 2, materialAvailability: 1, ...more }),
  }
}

test('an old cursor reader rejects a changed catalog and can refresh without the withdrawn summary', async () => {
  const f = await fixture()
  const old = await f.save('saveMaterial', bus('合成旧候车点', 'catalog-first'))
  f.setTime('2026-12-03T08:01:00+08:00')
  const newer = await f.save('saveMaterial', bus('合成可用候车点', 'catalog-second'))
  const before = await f.data('listMaterials', { limit: 1 })
  assert.equal(before.items[0].id, newer.id)
  const anchor = pageInput({ cursor: before.cursor }).cursor
  assert.deepEqual(anchor, { time: newer.createdAt, id: newer.id })
  const legacy = Buffer.from(JSON.stringify(anchor)).toString('base64url')
  const continued = await f.data('listMaterials', { limit: 1, cursor: legacy })
  assert.equal(continued.items[0].id, old.id)

  const withdraw = { materialId: newer.id, expectedRevision: newer.revision, clientRequestId: 'catalog-withdraw' }
  await f.save('withdrawMaterial', withdraw)
  const stale = await f.call('listMaterials', { limit: 1, cursor: before.cursor })
  assert.equal(stale.ok, false)
  assert.equal(stale.error.code, 'CONFLICT')
  assert.equal(stale.data, undefined)
  assert.doesNotMatch(JSON.stringify(stale), /合成可用候车点/)
  const refreshed = await f.data('listMaterials', { limit: 1 })
  assert.deepEqual(refreshed.items.map(item => item.id), [old.id])
  assert.notEqual(refreshed.catalogVersion, before.catalogVersion)
  assert.deepEqual(await f.detail(newer.id), { state: 'withdrawn' })
  await f.save('withdrawMaterial', withdraw)
  assert.equal((await f.list()).catalogVersion, refreshed.catalogVersion)
})

test('a withdrawal after the first query buffers old rows returns a conflict without the old content', async () => {
  const f = await fixture()
  // An existing database without a directory record starts at version zero.
  await f.db.set('materials', 'legacy_service', { kind: 'service', state: 'published', revision: 1, createdAt: 1, updatedAt: 1, content: bus('中途撤下的合成内容', 'unused').content })
  assert.equal((await f.list()).catalogVersion, '2026-12-03:0')
  const list = f.db.list
  let withdrawn = false
  f.db.list = async (collection, filter, paging) => {
    const rows = await list(collection, filter, paging)
    if (collection === 'materials' && !withdrawn) {
      withdrawn = true
      await f.save('withdrawMaterial', { materialId: 'legacy_service', expectedRevision: 1, clientRequestId: 'withdraw-in-first-query' })
    }
    return rows
  }
  const stale = await f.call('listMaterials')
  assert.equal(stale.ok, false)
  assert.equal(stale.error.code, 'CONFLICT')
  assert.equal(stale.data, undefined)
  assert.doesNotMatch(JSON.stringify(stale), /中途撤下的合成内容/)
  assert.deepEqual((await f.list()).items, [])
})

test('published writes advance the catalog atomically and correction handling leaves it unchanged', async (t) => {
  const f = await fixture()
  t.mock.method(console, 'error', () => {})
  const [a, b] = await Promise.all([
    f.save('saveMaterial', bus('合成首批', 'catalog-initial', { initialKey: 'catalog-initial' })),
    f.save('saveDatedMaterial', bus('合成排期', 'catalog-dated', { effectiveFrom: '2026-12-05' })),
  ])
  assert.equal(a.id, 'material_initial_catalog-initial')
  assert.notEqual(a.id, b.id)
  const baseline = await f.list()
  assert.equal(baseline.catalogVersion, '2026-12-03:2')
  const correction = await f.data('submitMaterialFeedback', { materialId: a.id, content: '私密合成纠错', clientRequestId: 'catalog-correction' })
  await f.save('resolveMaterialFeedback', { feedbackId: correction.id, result: '合成处理', expectedRevision: correction.revision, clientRequestId: 'catalog-resolve' })
  assert.equal((await f.list()).catalogVersion, baseline.catalogVersion)

  const pending = bus('故障时未获准的内容', 'catalog-generation-error', { materialId: a.id, expectedRevision: a.revision })
  const set = f.db.set
  f.db.set = async (collection, id, row) => {
    if (collection === 'requests' && row.kind === 'material-directory-generation')
      throw new Error('isolated generation write failure')
    return set(collection, id, row)
  }
  assert.equal((await f.call('saveMaterial', pending, f.admin)).error.code, 'INTERNAL_ERROR')
  f.db.set = set
  assert.deepEqual(await f.list(), baseline)
  assert.equal(f.db.collections.get('materialAudit').size, 2)
  const retried = await f.save('saveMaterial', pending)
  assert.equal(retried.revision, a.revision + 1)
  assert.equal((await f.list()).catalogVersion, '2026-12-03:3')
})

test('the original bus link, search catalog and correction form use the same approved version at China-day boundaries', async () => {
  const f = await fixture()
  const original = await f.save('saveDatedMaterial', bus('演示北站', 'original', { effectiveThrough: '2026-12-04' }))
  const id = original.id
  const revision = { materialId: id, expectedRevision: 1, effectiveFrom: '2026-12-06', effectiveThrough: '2026-12-08' }
  const next = bus('演示东站', 'next', revision)
  assert.equal((await f.call('saveDatedMaterial', next)).error.code, 'FORBIDDEN')
  assert.equal((await f.call('saveMaterial', next, f.admin)).error.code, 'INVALID_INPUT')
  const approved = await f.save('saveDatedMaterial', next)
  assert.equal(approved.id, id)
  assert.equal(approved.revision, 2)
  assert.deepEqual(await f.save('saveDatedMaterial', next), approved, 'retry preserves the scheduled revision')
  assert.equal((await f.save('getManagedMaterial', { materialId: id })).content.name, '演示东站')
  const privateEdit = await f.call('saveMaterial', bus('老表单改写', 'legacy', { materialId: id, expectedRevision: 2 }), f.admin)
  assert.equal(privateEdit.error.code, 'CONFLICT')

  async function published(expected) {
    assert.deepEqual(await f.detail(id), { state: 'published', material: expected })
    assert.deepEqual((await f.list()).items, [expected])
    const projected = publicMaterialAt(await f.db.get('materials', id), f.clock())
    assert.equal(projected.material._id, id)
    assert.equal(projected.material.revision, expected.revision)
    assert.equal(projected.material.previousPublic, undefined)
  }
  async function unavailable(state) {
    assert.deepEqual((await f.list()).items, [])
    assert.deepEqual(await f.detail(id), { state })
    assert.deepEqual(await f.data('getMaterial', { materialId: id }), { state: 'withdrawn' })
    const report = await f.call('submitMaterialFeedback', { materialId: id, content: '隔离纠错', clientRequestId: 'inactive-report' })
    assert.equal(report.error.code, 'NOT_FOUND')
  }
  await published(original)
  const receipt = await f.data('submitMaterialFeedback', { materialId: id, content: '标志位置需核对', clientRequestId: 'old-report' })
  assert.equal(receipt.materialTitle, '演示北站')
  f.setTime('2026-12-04T23:59:59.999+08:00')
  await published(original)
  f.setTime('2026-12-05T00:00:00+08:00')
  await unavailable('expired')
  f.setTime('2026-12-05T23:59:59.999+08:00')
  await unavailable('expired')
  f.setTime('2026-12-06T00:00:00+08:00')
  await published(approved)
  f.setTime('2026-12-08T23:59:59.999+08:00')
  await published(approved)
  f.setTime('2026-12-09T00:00:00+08:00')
  await unavailable('expired')
  assert.equal((await f.data('listMyMaterialFeedback', {})).items[0].materialTitle, '演示北站')
})

test('overwriting a future stop and withdrawing the record never restores the superseded stop or publishes the private draft', async () => {
  const f = await fixture()
  const base = await f.save('saveMaterial', bus('已启用站', 'live'))
  const update = (name, request, number, from) => bus(name, request, { materialId: base.id, expectedRevision: number, effectiveFrom: from })
  const planned = await f.save('saveDatedMaterial', update('原计划站', 'plan-one', base.revision, '2026-12-06'))
  const draft = { ...update('私密草稿站', 'draft', planned.revision, '2026-12-08'), state: 'draft' }
  assert.equal((await f.call('saveDatedMaterial', draft, f.admin)).error.code, 'INVALID_INPUT')
  const stale = await f.call('saveDatedMaterial', update('旧维护表单', 'stale', base.revision, '2026-12-08'), f.admin)
  assert.equal(stale.error.code, 'CONFLICT')
  const corrected = await f.save('saveDatedMaterial', update('重新排期站', 'plan-two', planned.revision, '2026-12-08'))
  const stored = await f.db.get('materials', base.id)
  assert.equal(stored.previousPublic.revision, base.revision)
  assert.equal(stored.previousPublic.previousPublic, undefined)
  f.setTime('2026-12-06T10:00:00+08:00')
  assert.deepEqual((await f.list()).items, [base])
  assert.equal((await f.detail(base.id)).material.content.name, '已启用站')
  const withdrawn = await f.save('withdrawMaterial', { materialId: base.id, expectedRevision: corrected.revision, clientRequestId: 'withdraw' })
  assert.equal(withdrawn.revision, corrected.revision + 1)
  assert.equal((await f.db.get('materials', base.id)).previousPublic, undefined)
  for (const date of ['2026-12-06', '2026-12-08', '2026-12-10']) {
    f.setTime(`${date}T12:00:00+08:00`)
    assert.deepEqual(await f.detail(base.id), { state: 'withdrawn' })
    assert.deepEqual((await f.list()).items, [])
  }
})

test('future first publication has no public content and a fully hidden page can advance to an older current record', async () => {
  const f = await fixture()
  const old = await f.save('saveMaterial', bus('常设样本站', 'always'))
  f.setTime('2026-12-03T10:00:00+08:00')
  const future = await f.save('saveDatedMaterial', bus('未来首发站', 'future', { effectiveFrom: '2026-12-07' }))
  assert.deepEqual(await f.detail(future.id), { state: 'not-yet-effective' })
  assert.deepEqual(await f.data('getMaterial', { materialId: future.id }), { state: 'not-found' })
  const first = await f.list({ limit: 1 })
  assert.deepEqual(first.items, [])
  assert.equal(first.hasMore, true)
  assert.deepEqual((await f.list({ limit: 1, cursor: first.cursor })).items, [old])
  for (const dates of [{ effectiveFrom: '2026-02-30' }, { effectiveThrough: 'yesterday' }, { effectiveFrom: '2026-12-07', effectiveThrough: '2026-12-06' }]) {
    const edit = bus('日期无效', 'bad', { ...dates, materialId: future.id, expectedRevision: future.revision })
    assert.equal((await f.call('saveDatedMaterial', edit, f.admin)).error.code, 'INVALID_INPUT')
  }
  const cleared = await f.save('saveDatedMaterial', bus('立即开放站', 'clear-window', { materialId: future.id, expectedRevision: future.revision }))
  assert.equal(cleared.effectiveFrom, undefined)
  assert.deepEqual(await f.detail(future.id), { state: 'published', material: cleared })
  assert.deepEqual((await f.list()).items, [cleared, old])
})
