import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const require = createRequire(import.meta.url)
const { createApi } = require('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = require('../cloudfunctions/communityApi/test-support/memory-db.js')

const { createCloudMaterialsRepository } = await import('../src/repositories/materials/cloud.ts')
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { createMaterialsState } = await import('../src/stores/materials.ts')
const { NEARBY_PREVIEW_MATERIALS } = await import('../src/data/nearby-preview.ts')
const { searchCampus, searchResultDestination } = await import('../src/utils/search.ts')
const { nearbyRouteSummary } = await import('../src/utils/nearby.ts')

function input() {
  return {
    kind: 'nearby',
    applicableTo: '隔离测试，不适用于真实出行',
    content: {
      name: '隔离阅读点',
      category: 'weekend',
      summary: '合成资料，用于真实读取链路测试',
      aliases: ['隔离书屋', '隔离阅览点'],
      suitableFor: '测试阅读布局的人员',
      reason: '检查选择理由与名称别名指向同一对象',
      departurePoint: '隔离学校出发范围',
      locationVerified: false,
      evidence: 'public-source',
      source: '合成测试来源，不代表真实地点',
      verifiedAt: '2026-10-08',
    },
  }
}

async function fixture() {
  const db = memoryDb()
  let decision = 'pass'
  const api = createApi(db, {
    now: () => 1_800_000_000_000,
    moderation: { async check() { return decision } },
  })
  const transport = actor => (action, input = {}) => api({ action, input }, `isolated-${actor}`)
  const adminResponse = await transport('admin')('activateMyCommunityAccount', { confirm: true })
  assert.equal(adminResponse.ok, true)
  const [admin] = await db.list('users', { publicUserId: adminResponse.data.publicUserId }, { limit: 1 })
  await db.set('users', admin._id, { ...admin, role: 'admin' })
  await transport('student')('activateMyCommunityAccount', { confirm: true })
  await transport('other')('activateMyCommunityAccount', { confirm: true })
  return {
    raw: transport('admin'),
    admin: createCloudMaterialsRepository(transport('admin')),
    student: createCloudMaterialsRepository(transport('student')),
    other: createCloudMaterialsRepository(transport('other')),
    reject: () => { decision = 'risky' },
  }
}

test('both generations of directory clients can read sparse stores, and editing in the old form preserves new information', async () => {
  for (const kind of ['nearby', 'service']) {
    const { admin, student, raw } = await fixture()
    const content = {
      name: '合成照相馆',
      category: kind === 'nearby' ? 'errands' : 'living',
      source: '合成来源',
      verifiedAt: '2026-11-25',
      categoryLabel: '胶片冲扫',
      sections: [{ title: '交付方式', text: '隔日取件' }],
      ...(kind === 'nearby' ? { evidence: 'maintainer-visit', locationVerified: false } : {}),
    }
    const saved = await admin.save({ kind, content }, 'sparse-new')
    assert.equal(saved.applicableTo, '')
    assert.equal(saved.content.summary, '')
    assert.deepEqual((await student.listPublished()).items, [saved])
    assert.deepEqual((await student.get(saved.id)).material, saved)
    assert.deepEqual((await admin.listManaged()).items, [saved])
    await assert.rejects(student.getCreatedByRequestId('sparse-new'), error => error.code === 'FORBIDDEN')
    await assert.rejects(admin.getCreatedByRequestId('never-committed'), error => error.code === 'NOT_FOUND')
    assert.deepEqual(await admin.getCreatedByRequestId('sparse-new'), saved)

    const legacy = (await raw('getManagedMaterial', { materialId: saved.id })).data
    assert.deepEqual((await raw('listMaterials', {})).data.items, [legacy])
    assert.deepEqual((await raw('listManagedMaterials', {})).data.items, [legacy])
    assert.deepEqual((await raw('getMaterial', { materialId: saved.id })).data.material, legacy)
    const before = { ...legacy.content }
    for (const key of kind === 'nearby' ? ['suitableFor', 'reason', 'departurePoint'] : ['summary'])
      assert.ok(before[key].trim(), key)
    delete before.categoryLabel
    if (kind === 'nearby')
      delete before.sections
    const oldUpdate = { kind, materialId: saved.id, expectedRevision: 1, clientRequestId: 'old-form-edit', applicableTo: '', content: { ...before, notes: '补充待取时间' } }
    const edited = await raw('saveMaterial', oldUpdate)
    assert.equal(edited.ok, true)
    assert.deepEqual(await raw('saveMaterial', oldUpdate), edited)
    const current = (await student.get(saved.id)).material
    assert.equal(current.revision, 2)
    assert.deepEqual(await admin.getCreatedByRequestId('sparse-new'), current)
    await assert.rejects(admin.getCreatedByRequestId('old-form-edit'), error => error.code === 'NOT_FOUND')
    assert.deepEqual(current.content.sections, content.sections)
    assert.equal(current.content.categoryLabel, content.categoryLabel)
    assert.equal(current.content.summary, '')
    if (kind === 'nearby') {
      for (const field of ['suitableFor', 'reason', 'departurePoint'])
        assert.equal(current.content[field], '')
    }

    await assert.rejects(admin.save({ kind, materialId: saved.id, expectedRevision: 1, content }, 'stale-edit'), error => error.code === 'CONFLICT')
    const cleared = await admin.save({ kind, materialId: saved.id, expectedRevision: 2, content: { ...content, categoryLabel: '', sections: undefined } }, 'clear-optional')
    assert.equal(cleared.content.categoryLabel, undefined)
    assert.equal(cleared.content.sections, undefined)
  }
})

test('nearby Cloud repository, store, aliases and stable share route read the actual material lifecycle', async () => {
  const { admin, student } = await fixture()
  const saved = await admin.save(input(), 'nearby-integration-create')
  const state = createMaterialsState(student)
  await state.refresh()
  assert.deepEqual(state.nearby.value, [saved.content])
  for (const query of ['隔离阅读点', '隔离书屋', '隔离阅览点', '选择理由', '周末去哪']) {
    const results = searchCampus(state.items.value, query).filter(item => item.type === 'nearby-place')
    assert.equal(results.length, 1, query)
    assert.equal(results[0].sourceId, saved.id)
    assert.deepEqual(searchResultDestination(results[0]), { url: `/pages/nearby/detail?id=${saved.id}` })
  }
  assert.equal(saved.content.coordinates, undefined)
  assert.equal(saved.content.budget, '')
  const updated = await admin.save({ ...input(), materialId: saved.id, expectedRevision: saved.revision, content: { ...input().content, reason: '更正后的隔离理由' } }, 'nearby-integration-update')
  assert.equal(updated.id, saved.id)
  await assert.rejects(admin.save({ ...input(), materialId: saved.id, expectedRevision: saved.revision }, 'nearby-integration-stale'), error => error.code === 'CONFLICT')
  assert.equal((await state.detail(saved.id)).material.content.reason, updated.content.reason)
  await admin.withdraw(saved.id, updated.revision, 'nearby-integration-withdraw')
  assert.deepEqual(await state.detail(saved.id), { state: 'withdrawn' })
  await state.refresh()
  assert.deepEqual(state.items.value, [])
  assert.deepEqual(searchCampus(state.items.value, '隔离书屋'), [])
  assert.equal((await admin.save(input(), 'nearby-integration-create')).state, 'withdrawn')
})

test('actual nearby Cloud payloads preserve admin authority, private feedback isolation and moderation failure', async () => {
  const { admin, student, other, reject } = await fixture()
  await assert.rejects(student.save(input(), 'nearby-unauthorized-save'), error => error.code === 'FORBIDDEN')
  const saved = await admin.save(input(), 'nearby-private-create')
  const feedback = await student.submitFeedback(saved.id, '隔离纠错说明', 'nearby-private-submit')
  assert.deepEqual((await other.listFeedback(false)).items, [])
  await assert.rejects(other.listFeedback(true), error => error.code === 'FORBIDDEN')
  const resolved = await admin.resolveFeedback(feedback.id, '隔离纠错已核对', feedback.revision, 'nearby-private-resolve')
  assert.deepEqual((await student.listFeedback(false)).items, [resolved])
  reject()
  await assert.rejects(admin.save(input(), 'nearby-moderation-reject'), error => error.code === 'CONTENT_REJECTED')
  assert.equal((await student.get(saved.id)).material.content.reason, saved.content.reason)
})

test('Local nearby preview is explicit, isolated and read-only; default repository remains empty', async () => {
  const normal = createLocalMaterialsRepository()
  assert.deepEqual((await normal.listPublished()).items, [])
  assert.deepEqual(await normal.get('preview_nearby_reading'), { state: 'not-found' })
  const preview = createLocalMaterialsRepository(NEARBY_PREVIEW_MATERIALS)
  const first = await preview.listPublished()
  assert.equal(first.items.length, 2)
  assert.ok(first.items.every(item => item.id.startsWith('preview_') && item.content.source.includes('合成')))
  first.items[0].content.name = '外部修改'
  assert.notEqual((await preview.get(first.items[0].id)).material.content.name, '外部修改')
  await assert.rejects(preview.save(input(), 'preview-write'), /本地模式/)
  await assert.rejects(preview.submitFeedback(first.items[0].id, '预览反馈', 'preview-feedback'), /没有共享资料或维护收件箱/)
})

test('nearby malformed navigation, evidence and text DTOs fail explicitly before display or search', async () => {
  const example = NEARBY_PREVIEW_MATERIALS[0]
  for (const fields of [
    { locationVerified: true },
    { locationVerified: true, location: '合成地址', coordinates: { latitude: 91, longitude: 110, system: 'gcj02' } },
    { evidence: 'school-official' },
    { budget: { amount: 9 } },
    { sourceUrl: 'javascript:unsafe' },
    { aliases: [123] },
  ]) {
    const repo = createCloudMaterialsRepository(async () => ({ ok: true, data: { state: 'published', material: { ...example, content: { ...example.content, ...fields } } } }))
    await assert.rejects(repo.get(example.id), error => error.code === 'INVALID_RESPONSE')
  }
})

test('自定义类别及文字段落可检索，精简店铺不会产生空标签、假路线或营业时间', () => {
  const base = { ...NEARBY_PREVIEW_MATERIALS[0], applicableTo: '' }
  const nearby = {
    ...base,
    content: {
      ...base.content,
      summary: '',
      suitableFor: '',
      reason: '',
      departurePoint: '',
      categoryLabel: '单车维修',
      sections: [{ title: '轮胎更换', text: '可自带内胎' }],
    },
  }
  const service = {
    ...base,
    id: 'test-coffee',
    kind: 'service',
    content: {
      id: 'test-coffee',
      name: '校内合成店铺',
      category: 'dining',
      categoryLabel: '手冲咖啡',
      dataStatus: 'collected',
      source: '测试来源',
      collectedAt: '2026-11-25',
      summary: '',
      sections: [{ title: '豆单', text: '每周更换' }],
    },
  }
  const items = [nearby, service]
  for (const [item, terms] of [[nearby, ['周末去哪', '单车维修', '轮胎更换', '可自带内胎']], [service, ['手冲咖啡', '豆单', '每周更换']]]) {
    for (const term of terms) {
      const [found] = searchCampus(items, term)
      assert.equal(found.sourceId, item.id)
      assert.equal(found.metadata[0], item.content.categoryLabel)
      assert.ok(found.metadata.every(Boolean))
    }
  }
  assert.equal(nearbyRouteSummary(nearby.content), '')
  assert.equal(nearbyRouteSummary({ ...nearby.content, travelTime: '约十五分钟' }), '约十五分钟')
  assert.equal(nearbyRouteSummary({ ...nearby.content, departurePoint: '东门', outbound: '步行' }), '从东门出发 · 步行')
  assert.deepEqual(searchCampus(items, '校内合成店铺几点开门'), [])
})
