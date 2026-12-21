/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { CAMPUS_SERVICE_INPUTS, CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const { importInitialServices, serviceOpeningFields } = await import('../src/pages/materials/form.ts')
const { createCloudMaterialsRepository } = await import('../src/repositories/materials/cloud.ts')
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { default: ManagePage } = await import('../src/pages/materials/manage.vue')
const { default: SearchPage } = await import('../src/pages/search/index.vue')

function storage() {
  const records = new Map()
  globalThis.uni = {
    getStorageInfoSync: () => ({ keys: [...records.keys()] }),
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    showModal: input => input.success?.({ confirm: true }),
    previewImage: () => {},
  }
}
async function fixture(admin = true) {
  storage()
  const db = memoryDb()
  let now = Date.UTC(2026, 9, 9)
  const api = createApi(db, { now: () => ++now, moderation: { check: async () => 'pass' } })
  const calls = []
  const call = async (action, input = {}) => {
    calls.push({ action, input: structuredClone(input) })
    return api({ action, input }, 'synthetic-service-admin')
  }
  assert.equal((await call('activateMyCommunityAccount', { confirm: true })).ok, true)
  const row = [...db.collections.get('users').values()][0]
  if (admin)
    await db.set('users', row._id, { ...row, role: 'admin' })
  return { db, calls, call, repo: createCloudMaterialsRepository(call), community: createCloudCommunityRepository(call, 'synthetic-admin-env') }
}
async function page(f, repository = f.repo) {
  setActivePinia(createPinia())
  globalThis.__campusTestCommunityRepository = f.community
  globalThis.__campusTestMaterialsRepository = repository
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => ManagePage.setup({}, { expose: () => {} }))
  await view.refresh()
  return { view, hooks: { ...globalThis.__campusTestHooks }, stop: () => scope.stop() }
}
function gate() {
  let release
  let entered
  const ready = new Promise(resolve => entered = resolve)
  const waiting = new Promise(resolve => release = resolve)
  return { ready, release, async hold() {
    entered()
    await waiting
  } }
}

test('author text preserves approximate times without creating weekday opening state', () => {
  assert.deepEqual(serviceOpeningFields('  约07:00开门\n约22:00–22:30关门  ', ''), {
    openingText: '约07:00开门\n约22:00–22:30关门',
    openingHours: undefined,
  })
  assert.throws(() => serviceOpeningFields('约07:00开门', '1 07:00-22:00'), /只能保留一种/)
  assert.deepEqual(serviceOpeningFields('', '1 08:00-12:00').openingHours, [{ weekdays: [1], periods: [{ start: '08:00', end: '12:00' }] }])
})

test('explicit Cloud first-import publishes all seven real snapshots through server validation and preserves later edits and withdrawals', async () => {
  const f = await fixture()
  const results = await importInitialServices(f.repo, CAMPUS_SERVICE_INPUTS)
  assert.equal(results.filter(result => result.status === 'published').length, 7)
  assert.equal(f.db.collections.get('materials').size, 7)
  const requests = f.calls.filter(call => call.action === 'saveMaterial')
  assert.deepEqual(requests.map(call => call.input.clientRequestId), CAMPUS_SERVICE_INPUTS.map(entry => `initial-service-v1-${entry.initialKey}`))
  const coffee = (await f.repo.get('material_initial_campus-coffee')).material
  await f.repo.save({ kind: coffee.kind, applicableTo: coffee.applicableTo, materialId: coffee.id, expectedRevision: coffee.revision, content: { ...coffee.content, openingText: '管理员后来核对的新时间' } }, 'synthetic-later-update')
  const bus = (await f.repo.get('material_initial_campus-bus-907')).material
  assert.deepEqual(bus.content.sections, CAMPUS_SERVICE_MATERIALS.at(-1).content.sections)
  assert.equal(bus.content.verifiedAt, undefined)
  assert.equal(bus.content.collectedAt, '2026-10-09')
  await f.repo.withdraw(bus.id, bus.revision, 'synthetic-withdraw')
  const before = f.calls.filter(call => call.action === 'saveMaterial').length
  assert.equal((await importInitialServices(f.repo, CAMPUS_SERVICE_INPUTS)).every(result => result.status === 'existing'), true)
  assert.equal(f.calls.filter(call => call.action === 'saveMaterial').length, before, 're-import must not issue an overwrite request')
  assert.equal((await f.repo.get(coffee.id)).material.content.openingText, '管理员后来核对的新时间')
  assert.deepEqual(await f.repo.get(bus.id), { state: 'withdrawn' })
})

test('account change during first-import stops further writes and lost-response verification', async () => {
  for (const loseReply of [true, false]) {
    const f = await fixture()
    const barrier = gate()
    const wrapper = { ...f.repo, async save(input, requestId) {
      const saved = await f.repo.save(input, requestId)
      await barrier.hold()
      if (loseReply)
        throw new Error('synthetic-lost-reply')
      return saved
    } }
    const p = await page(f, wrapper)
    const pending = p.view.confirmImport()
    await barrier.ready
    p.view.community.accountRevision++
    const calls = f.calls.length
    barrier.release()
    await pending
    assert.equal(f.calls.length, calls, 'no more calls in the new account')
    assert.equal(f.calls.filter(call => call.action === 'saveMaterial').length, 1)
    assert.deepEqual(p.view.importResults.value, [])
    assert.equal(p.view.busy.value, false)
    const retried = await importInitialServices(f.repo, CAMPUS_SERVICE_INPUTS)
    assert.deepEqual(retried.map(item => item.status), ['existing', ...Array.from({ length: 6 }).fill('published')])
    p.stop()
  }
})

test('actual search page pages every matching record and resets the visible window on new input', async () => {
  setActivePinia(createPinia())
  const rows = Array.from({ length: 57 }, (_, index) => ({
    ...CAMPUS_SERVICE_MATERIALS[0],
    id: `match-${index}`,
    content: { ...CAMPUS_SERVICE_MATERIALS[0].content, name: `样例校园 ${index}` },
  }))
  globalThis.__campusTestHooks = {}
  globalThis.__campusTestMaterialsRepository = {
    mode: 'cloud',
    async listPublished() { return { items: rows, hasMore: false } },
  }
  const scope = effectScope()
  try {
    const view = scope.run(() => SearchPage.setup({}, { expose: () => {} }))
    globalThis.__campusTestHooks.onLoad({ browse: '1' })
    globalThis.__campusTestHooks.onShow()
    await tick()
    assert.equal(view.visibleAnswers.value.length, 8)
    view.query.value = '样例'
    await nextTick()
    assert.equal(view.visibleAnswers.value.length, 24)
    view.shown.value += view.pageSize
    assert.equal(view.visibleAnswers.value.length, 48)
    view.shown.value += view.pageSize
    assert.deepEqual(view.visibleAnswers.value.map(row => row.sourceId), rows.map(row => row.id))
    view.query.value = '样例校园'
    await nextTick()
    assert.equal(view.visibleAnswers.value.length, 24)
    view.materials.invalidate()
    assert.equal(view.answers.value.length, 0)
  }
  finally {
    scope.stop()
  }
})

test('first-import reads every managed page including withdrawn entries before deciding which records are new', async () => {
  const target = { ...CAMPUS_SERVICE_MATERIALS[0], state: 'withdrawn', revision: 5 }
  const seen = []
  const repository = {
    mode: 'cloud',
    async listManaged(cursor) {
      seen.push(cursor)
      return cursor ? { items: [target], hasMore: false } : { items: Array.from({ length: 50 }, (_, index) => ({ ...target, id: `synthetic-other-${index}` })), hasMore: true, cursor: 'second' }
    },
    async save() { assert.fail('existing withdrawn target must be skipped') },
  }
  assert.equal((await importInitialServices(repository, [CAMPUS_SERVICE_INPUTS[0]]))[0].status, 'existing')
  assert.deepEqual(seen, [undefined, 'second'])
})

test('lost response is confirmed by rereading, while partial failure remains visible and retry never overwrites completed rows', async () => {
  const f = await fixture()
  let lost = true
  let reject = true
  const calls = []
  const wrapper = { ...f.repo, async save(input, requestId) {
    calls.push([input.initialKey, requestId])
    if (input.initialKey === 'yihetang' && reject)
      throw new Error('synthetic-offline-before-save')
    const result = await f.repo.save(input, requestId)
    if (input.initialKey === 'campus-coffee' && lost) {
      lost = false
      throw new Error('synthetic-response-lost-after-save')
    }
    return result
  } }
  const initial = CAMPUS_SERVICE_INPUTS.slice(0, 3)
  const result = await importInitialServices(wrapper, initial)
  assert.deepEqual(result.map(item => item.status), ['existing', 'failed', 'published'])
  assert.match(result[1].message, /offline/)
  reject = false
  const retry = await importInitialServices(wrapper, initial)
  assert.deepEqual(retry.map(item => item.status), ['existing', 'published', 'existing'])
  assert.equal(f.db.collections.get('materials').size, 3)
  assert.equal(calls.filter(([key]) => key === 'campus-coffee').length, 1)
  assert.deepEqual(calls.filter(([key]) => key === 'yihetang').map(([, id]) => id), ['initial-service-v1-yihetang', 'initial-service-v1-yihetang'])
})

test('Local and malformed managed pagination cannot trigger first-import writes', async () => {
  await assert.rejects(importInitialServices(createLocalMaterialsRepository(), CAMPUS_SERVICE_INPUTS), /仅可由云端管理员/)
  let writes = 0
  await assert.rejects(importInitialServices({ mode: 'cloud', listManaged: async () => ({ items: [], hasMore: true }), save: async () => {
    writes++
  } }, CAMPUS_SERVICE_INPUTS), /分页返回异常/)
  assert.equal(writes, 0)
})

test('real admin page has no automatic import, edits all bus paragraphs and images, and clears stale fields when selecting another kind', async () => {
  const f = await fixture()
  await importInitialServices(f.repo, CAMPUS_SERVICE_INPUTS)
  const writes = f.calls.filter(call => call.action === 'saveMaterial').length
  const p = await page(f)
  assert.equal(f.calls.filter(call => call.action === 'saveMaterial').length, writes)
  const bus = p.view.entries.value.find(entry => entry.content.category === 'transport')
  p.view.select(bus)
  assert.equal(p.view.form.dataStatus, 'collected')
  assert.equal(p.view.form.verifiedAt, '')
  assert.deepEqual(p.view.sections.value.map(section => section.title), bus.content.sections.map(section => section.title))
  assert.ok(p.view.sections.value.some(section => section.title === '怎样查车' && section.text.includes('掌上公交')))
  p.view.sections.value[0].text = '管理员新增的候车说明'
  p.view.toggleImage(p.view.sections.value[0], 'bus-board')
  p.view.form.notes = '管理员补充文字'
  await p.view.save()
  const saved = (await f.repo.get(bus.id)).material
  assert.equal(saved.content.sections[0].text, '管理员新增的候车说明')
  assert.deepEqual(saved.content.sections[0].images, ['gate3', 'yield-sign', 'bus-board'])
  assert.equal(saved.content.notes, '管理员补充文字')
  const create = f.calls.filter(call => call.action === 'saveMaterial').at(-1).input
  assert.equal(create.expectedRevision, 1)
  assert.equal(create.initialKey, undefined)
  const affair = { ...saved, kind: 'affair', content: { id: 'synthetic-affair', title: '测试事务', category: 'other', summary: '隔离资料', source: '隔离来源', verifiedAt: '2026-10-01' } }
  p.view.select(affair)
  assert.equal(p.view.form.collectedAt, '')
  assert.equal(p.view.form.openingText, '')
  assert.equal(p.view.sections.value.length, 0)
  p.stop()
})

test('actual admin save preserves failed input and does not clear a newer draft after a delayed success', async () => {
  const f = await fixture()
  const delayed = gate()
  let reject = true
  const wrapper = { ...f.repo, async save(input, requestId) {
    if (reject)
      throw new Error('synthetic-save-failure')
    await delayed.hold()
    return f.repo.save(input, requestId)
  } }
  const p = await page(f, wrapper)
  Object.assign(p.view.form, { title: '测试服务', summary: '隔离说明', applicableTo: '测试对象', source: '测试材料', collectedAt: '2026-10-09', openingText: '约07:00开门' })
  await p.view.save()
  assert.equal(p.view.form.openingText, '约07:00开门')
  assert.match(p.view.actionMessage.value, /表单已保留/)
  reject = false
  const pending = p.view.save()
  await delayed.ready
  assert.equal(p.view.busy.value, true)
  p.view.form.notes = '提交之后的新输入'
  delayed.release()
  await pending
  assert.equal(p.view.form.notes, '提交之后的新输入')
  assert.equal(p.view.form.openingText, '约07:00开门')
  assert.match(p.view.actionMessage.value, /输入已保留/)
  const saved = (await f.repo.listManaged()).items[0]
  assert.equal(saved.content.notes, '')
  assert.equal(saved.content.verifiedAt, undefined)
  assert.equal(saved.content.openingHours, undefined)
  assert.equal(saved.content.sections, undefined)
  p.stop()
})

test('admin form rejects invented verified date and server still rejects an ordinary user first-import', async () => {
  const f = await fixture()
  const p = await page(f)
  Object.assign(p.view.form, { title: '测试服务', summary: '隔离说明', applicableTo: '测试对象', source: '测试材料', collectedAt: '2026-10-09', dataStatus: 'verified' })
  const before = f.calls.filter(call => call.action === 'saveMaterial').length
  await p.view.save()
  assert.match(p.view.actionMessage.value, /真实核实日期/)
  assert.equal(f.calls.filter(call => call.action === 'saveMaterial').length, before)
  p.stop()
  const other = await fixture(false)
  const ordinary = await page(other)
  assert.equal(ordinary.view.canManage.value, false)
  await ordinary.view.confirmImport()
  await ordinary.view.save()
  assert.equal(other.calls.some(call => call.action === 'saveMaterial'), false)
  await assert.rejects(importInitialServices(other.repo, CAMPUS_SERVICE_INPUTS), error => error.code === 'FORBIDDEN')
  ordinary.stop()
})

test('actual admin directory ignores an older refresh result and leaves the latest response and draft intact', async () => {
  const f = await fixture()
  const waiting = []
  let block = false
  const p = await page(f, { ...f.repo, listManaged: cursor => block
    ? new Promise((resolve, reject) => waiting.push({ resolve, reject }))
    : f.repo.listManaged(cursor) })
  p.view.form.notes = '未提交的管理员草稿'
  block = true
  const older = p.view.refresh()
  await tick()
  const latest = p.view.refresh()
  await tick()
  assert.equal(waiting.length, 2)
  const current = { ...CAMPUS_SERVICE_MATERIALS[0], revision: 2, content: { ...CAMPUS_SERVICE_MATERIALS[0].content, name: '较新的管理员修改' } }
  waiting[1].resolve({ items: [current], hasMore: false })
  await latest
  assert.equal(p.view.entries.value[0].revision, 2)
  waiting[0].resolve({ items: [CAMPUS_SERVICE_MATERIALS[0]], hasMore: false })
  await older
  assert.equal(p.view.entries.value[0].content.name, '较新的管理员修改')
  assert.equal(p.view.loading.value, false)
  assert.equal(p.view.form.notes, '未提交的管理员草稿')
  p.stop()
})

test('obsolete admin refresh failure cannot replace a current refresh error or stop its loading state', async () => {
  const f = await fixture()
  const waiting = []
  let block = false
  const p = await page(f, { ...f.repo, listManaged: cursor => block
    ? new Promise((resolve, reject) => waiting.push({ resolve, reject }))
    : f.repo.listManaged(cursor) })
  block = true
  const older = p.view.refresh()
  await tick()
  const latest = p.view.refresh()
  await tick()
  waiting[0].reject(new Error('synthetic-old-failure'))
  await older
  assert.equal(p.view.loading.value, true, 'old finally cannot finish a newer request')
  assert.equal(p.view.error.value, '')
  waiting[1].reject(new Error('synthetic-current-failure'))
  await latest
  assert.equal(p.view.loading.value, false)
  assert.equal(p.view.error.value, 'synthetic-current-failure')
  p.stop()
})

test('leaving the actual admin page invalidates its outstanding refresh without clearing editor input', async () => {
  const f = await fixture()
  let resolveList
  let block = false
  const p = await page(f, { ...f.repo, listManaged: cursor => block
    ? new Promise(resolve => resolveList = resolve)
    : f.repo.listManaged(cursor) })
  p.view.form.notes = '离页仍保留的草稿'
  block = true
  const pending = p.view.refresh()
  await tick()
  p.hooks.onHide()
  assert.equal(p.view.loading.value, false)
  resolveList({ items: [CAMPUS_SERVICE_MATERIALS[0]], hasMore: false })
  await pending
  assert.deepEqual(p.view.entries.value, [])
  assert.equal(p.view.error.value, '')
  assert.equal(p.view.form.notes, '离页仍保留的草稿')
  p.stop()
})

test('late initialization after leaving admin page does not begin another directory read', async () => {
  const f = await fixture()
  const p = await page(f)
  const delayed = gate()
  const before = f.calls.filter(call => call.action === 'listManagedMaterials').length
  p.view.community.initialize = () => delayed.hold()
  const pending = p.view.refresh()
  await delayed.ready
  p.hooks.onHide()
  delayed.release()
  await pending
  assert.equal(f.calls.filter(call => call.action === 'listManagedMaterials').length, before)
  assert.equal(p.view.loading.value, false)
  p.stop()
})
