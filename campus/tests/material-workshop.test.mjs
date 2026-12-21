import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createWorkshopRepository, getWorkshopActor, setWorkshopActor } = await import('../src/repositories/materials/workshop.ts')
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { createMaterialsState } = await import('../src/stores/materials.ts')
const { searchCampus } = await import('../src/utils/search.ts')
const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const { materialInput } = await import('../cloudfunctions/communityApi/lib/materials.js')

test('two workshop students see their own receipts across a revision, withdrawal and return visit', async (t) => {
  const store = new Map()
  const prior = globalThis.uni
  t.after(() => {
    globalThis.uni = prior
  })
  globalThis.uni = { getStorageSync: key => structuredClone(store.get(key)), setStorageSync: (key, value) => store.set(key, JSON.parse(JSON.stringify(value))) }
  const base = createLocalMaterialsRepository([], CAMPUS_SERVICE_MATERIALS)
  const workshop = createWorkshopRepository(base)
  const directory = createMaterialsState(workshop)
  assert.equal(getWorkshopActor(), 'student-a')
  const { items } = await workshop.listPublished()
  const canteen = searchCampus(items, '饭堂什么时候开')[0]
  assert.equal(canteen.sourceId, searchCampus(items, '食堂什么时候开')[0].sourceId)
  assert.equal(canteen.sourceId, 'material_initial_campus-canteen')
  const affair = (await workshop.get('demo_material_competition')).material
  assert.equal(searchCampus(items, '演示比赛')[0].sourceId, affair.id)
  const note = await workshop.submitFeedback(affair.id, '演示日期有变化', 'report1')
  assert.equal((await workshop.submitFeedback(affair.id, '演示日期有变化', 'report1')).id, note.id)
  setWorkshopActor('student-b')
  assert.deepEqual((await workshop.listFeedback(false)).items, [])
  const other = await workshop.submitFeedback(affair.id, '希望核对原文', 'report1')
  assert.notEqual(other.id, note.id, 'request IDs are scoped to each submitter')
  assert.deepEqual((await workshop.listFeedback(false)).items.map(item => item.id), [other.id])
  await assert.rejects(workshop.listFeedback(true), /维护者/)
  await assert.rejects(workshop.resolveFeedback(note.id, '越权回复', note.revision, 'handled'), /维护者/)
  await assert.rejects(workshop.withdraw(affair.id, 1, 'withdraw'), /维护者/)
  await directory.enterDirectory()
  const revisedSummary = '合成样本延期说明'
  assert.deepEqual(searchCampus(directory.items.value, revisedSummary), [])
  setWorkshopActor('maintainer')
  assert.deepEqual((await workshop.listFeedback(true)).items.map(item => item.id), [other.id, note.id])
  await assert.rejects(workshop.withdraw(canteen.sourceId, 1, 'withdraw-author'))
  assert.equal((await base.get(canteen.sourceId)).state, 'published')
  const input = { kind: 'affair', materialId: affair.id, expectedRevision: affair.revision, applicableTo: affair.applicableTo, content: { ...affair.content, summary: revisedSummary, deadline: '2030-01-06' } }
  const updated = await workshop.save(input, 'date2')
  assert.equal(updated.revision, affair.revision + 1)
  assert.equal((await workshop.save(input, 'date2')).revision, updated.revision)
  await assert.rejects(workshop.save(input, 'stale'))
  await workshop.resolveFeedback(note.id, '演示已延期', note.revision, 'handled')
  setWorkshopActor('student-a')
  assert.deepEqual((await workshop.listFeedback(false)).items.map(item => [item.id, item.result]), [[note.id, '演示已延期']])
  await directory.enterDirectory()
  const match = searchCampus(directory.items.value, revisedSummary)[0]
  const detail = (await directory.detail(match.sourceId)).material
  assert.equal(detail.id, updated.id)
  assert.equal(detail.content.summary, revisedSummary)
  assert.equal(detail.content.deadline, '2030-01-06')
  setWorkshopActor('student-b')
  assert.deepEqual((await workshop.listFeedback(false)).items.map(item => [item.id, item.status]), [[other.id, 'open']])
  setWorkshopActor('maintainer')
  await workshop.withdraw(updated.id, updated.revision, 'withdraw1')
  await workshop.resolveFeedback(other.id, '已撤下旧资料', other.revision, 'handled2')
  const restored = createWorkshopRepository(base)
  setWorkshopActor('student-b')
  assert.deepEqual((await restored.listFeedback(false)).items.map(item => [item.id, item.result]), [[other.id, '已撤下旧资料']])
  await assert.rejects(restored.submitFeedback(affair.id, '撤下后再报', 'report2'), /已发布/)
  await directory.enterDirectory()
  assert.equal(searchCampus(directory.items.value, revisedSummary).length, 0)
  assert.deepEqual(await directory.detail(updated.id), { state: 'withdrawn' })
  assert.equal((await base.get(updated.id)).state, 'not-found')
})

test('legacy workshop feedback without an owner remains available to the maintainer alone', async (t) => {
  const prior = globalThis.uni
  t.after(() => {
    globalThis.uni = prior
  })
  const legacy = { id: 'demo_reply_legacy', materialId: 'demo_material_bookshop', materialTitle: '旧演示', content: '早期无实名纠错', status: 'open', revision: 1, createdAt: 1 }
  const storage = new Map([['nanyue:materials-workshop:v1', { version: 1, receipts: [], feedback: [legacy], materials: [] }]])
  globalThis.uni = { getStorageSync: key => structuredClone(storage.get(key)), setStorageSync: (key, value) => storage.set(key, structuredClone(value)) }
  const workshop = createWorkshopRepository(createLocalMaterialsRepository())
  for (const actor of ['student-a', 'student-b', 'maintainer']) {
    setWorkshopActor(actor)
    assert.deepEqual((await workshop.listFeedback(false)).items, [])
  }
  assert.deepEqual((await workshop.listFeedback(true)).items, [legacy])
  await workshop.resolveFeedback(legacy.id, '已补录处理结论', 1, 'legacy-resolve')
  setWorkshopActor('student-a')
  assert.deepEqual((await workshop.listFeedback(false)).items, [])
})

test('formal affair issuer and custom aliases survive the server write contract independently from demo data', () => {
  const source = { kind: 'affair', applicableTo: '样本', content: { title: '办事样本', category: 'procedure', summary: '办事流程', source: '正式测试原件', verifiedAt: '2026-11-28', publisher: '样本单位', aliases: ['样本叫法'] } }
  const saved = materialInput(source)
  assert.equal(saved.content.publisher, '样本单位')
  assert.deepEqual(saved.content.aliases, ['样本叫法'])
  assert.throws(() => materialInput({ ...source, content: { ...source.content, aliases: Array.from({ length: 26 }).fill('过多') } }))
})
