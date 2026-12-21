const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { memoryDb } = require('../test-support/memory-db')

function input(clientRequestId = 'nearby-create') {
  return { kind: 'nearby', applicableTo: '隔离测试，不适用于真实出行', clientRequestId, content: { name: '测试阅读点', category: 'weekend', summary: '隔离测试摘要', aliases: ['测试读书点', '测试阅览点'], suitableFor: '隔离测试人员', reason: '检查周边全文和选择理由', departurePoint: '隔离测试学校', locationVerified: false, evidence: 'public-source', source: '隔离合成来源，不是真实地点', verifiedAt: '2026-10-08' } }
}
function success(response) {
  assert.equal(response.ok, true, JSON.stringify(response))
  return response.data
}
async function fixture() {
  const db = memoryDb()
  let outcome = 'pass'
  const api = createApi(db, {
    now: () => 1_800_000_000_000,
    moderation: {
      async check({ content }) {
        return typeof outcome === 'function' ? outcome(content) : outcome
      },
    },
  })
  const call = (user, action, input = {}) => api({ action, input }, `isolated-${user}`)
  const maintainer = success(await call('maintainer', 'activateMyCommunityAccount', { confirm: true }))
  const [stored] = await db.list('users', { publicUserId: maintainer.publicUserId }, { limit: 1 })
  await db.set('users', stored._id, { ...stored, role: 'admin' })
  await call('A', 'activateMyCommunityAccount', { confirm: true })
  await call('B', 'activateMyCommunityAccount', { confirm: true })
  return {
    db,
    call,
    setOutcome(value) {
      outcome = value
    },
  }
}

test('nearby public detail, directory and stable edits share one record without pretending unknown travel or costs', async () => {
  const { call } = await fixture()
  const created = success(await call('maintainer', 'saveMaterial', input()))
  assert.equal(created.kind, 'nearby')
  assert.equal(created.content.locationVerified, false)
  assert.equal(created.content.outbound, '')
  assert.equal(created.content.budget, '')
  assert.equal(created.content.coordinates, undefined)
  assert.equal(created.actorUserId, undefined)
  const published = success(await call('A', 'listMaterials', { kind: 'nearby' }))
  assert.deepEqual(published.items, [created])
  assert.deepEqual(success(await call('B', 'getMaterial', { materialId: created.id })).material, created)
  const changed = success(await call('maintainer', 'saveMaterial', { ...input('nearby-edit'), materialId: created.id, expectedRevision: created.revision, content: { ...input().content, reason: '已更正的隔离测试选择理由' } }))
  assert.equal(changed.id, created.id)
  assert.equal(changed.revision, 2)
  assert.equal(changed.content.verifiedAt, created.content.verifiedAt)
  const stale = await call('maintainer', 'saveMaterial', { ...input('nearby-stale'), materialId: created.id, expectedRevision: created.revision })
  assert.equal(stale.error.code, 'CONFLICT')
  assert.equal(success(await call('A', 'getMaterial', { materialId: created.id })).material.content.reason, changed.content.reason)
  success(await call('maintainer', 'withdrawMaterial', { materialId: changed.id, expectedRevision: changed.revision, clientRequestId: 'nearby-withdraw' }))
  assert.deepEqual(success(await call('A', 'getMaterial', { materialId: changed.id })), { state: 'withdrawn' })
  assert.deepEqual(success(await call('A', 'listMaterials', { kind: 'nearby' })).items, [])
  assert.equal(success(await call('maintainer', 'saveMaterial', input())).state, 'withdrawn')
})

test('two nearby corrections keep separate receipts through a revision and withdrawal', async () => {
  const { call } = await fixture()
  const denied = await call('A', 'saveMaterial', input())
  assert.equal(denied.error.code, 'FORBIDDEN')
  const created = success(await call('maintainer', 'saveMaterial', input()))
  assert.equal((await call('B', 'withdrawMaterial', { materialId: created.id, expectedRevision: 1, clientRequestId: 'denied-withdraw' })).error.code, 'FORBIDDEN')
  const request = { materialId: created.id, clientRequestId: 'private-correction' }
  const first = success(await call('A', 'submitMaterialFeedback', { ...request, content: '演示阅读点的开放时间有误。' }))
  const second = success(await call('B', 'submitMaterialFeedback', { ...request, content: '演示阅读点即将关闭，请核实。' }))
  assert.notEqual(first.id, second.id)
  const mine = async student => success(await call(student, 'listMyMaterialFeedback')).items
  assert.deepEqual(await mine('A'), [first])
  assert.deepEqual(await mine('B'), [second])
  assert.equal((await call('B', 'listMaterialFeedback')).error.code, 'FORBIDDEN')
  const queue = success(await call('maintainer', 'listMaterialFeedback', { status: 'open' }))
  assert.deepEqual(new Set(queue.items.map(item => item.id)), new Set([first.id, second.id]))
  assert.equal((await call('B', 'resolveMaterialFeedback', { feedbackId: first.id, expectedRevision: 1, result: '越权', clientRequestId: 'denied-resolve' })).error.code, 'FORBIDDEN')

  const revised = success(await call('maintainer', 'saveMaterial', {
    ...input('correct-opening'),
    materialId: created.id,
    expectedRevision: created.revision,
    content: { ...input().content, summary: '演示阅读点周六下午开放。' },
  }))
  const resolve = async (entry, result) => success(await call('maintainer', 'resolveMaterialFeedback', {
    feedbackId: entry.id,
    expectedRevision: entry.revision,
    result,
    clientRequestId: `reply-${entry.id}`,
  }))
  const corrected = await resolve(first, '已把演示开放时间改为周六下午。')
  assert.equal(corrected.status, 'resolved')
  assert.equal(corrected.result, '已把演示开放时间改为周六下午。')
  assert.deepEqual(await mine('A'), [corrected])
  assert.deepEqual(await mine('B'), [second])
  assert.deepEqual(success(await call('A', 'listMaterials', { kind: 'nearby' })).items, [revised])
  assert.deepEqual(success(await call('B', 'getMaterial', { materialId: created.id })), { state: 'published', material: revised })

  success(await call('maintainer', 'withdrawMaterial', { materialId: revised.id, expectedRevision: revised.revision, clientRequestId: 'closed-reading-room' }))
  const closed = await resolve(second, '已确认演示阅读点关闭并撤下资料。')
  assert.equal(closed.status, 'resolved')
  assert.equal(closed.result, '已确认演示阅读点关闭并撤下资料。')
  assert.deepEqual(await mine('A'), [corrected])
  assert.deepEqual(await mine('B'), [closed])
  assert.deepEqual(success(await call('B', 'listMaterials', { kind: 'nearby' })).items, [])
  assert.deepEqual(success(await call('A', 'getMaterial', { materialId: created.id })), { state: 'withdrawn' })
})

test('nearby locations, evidence and custom sections validate before any public writes; moderation failure stays closed', async () => {
  const { db, call, setOutcome } = await fixture()
  for (const [name, fields] of [
    ['false-location', { locationVerified: true }],
    ['invalid-coordinate', { locationVerified: true, location: '隔离地址', coordinates: { latitude: 91, longitude: 110, system: 'gcj02' } }],
    ['unknown-coordinate-system', { locationVerified: true, location: '隔离地址', coordinates: { latitude: 22, longitude: 110, system: 'wgs84' } }],
    ['false-official', { evidence: 'school-official' }],
    ['missing-source', { source: ' ' }],
    ['category-too-long', { categoryLabel: '店'.repeat(33) }],
    ['injected-image', { sections: [{ title: '器材', text: '胶卷冲扫', images: ['gate3'] }] }],
    ['too-many-sections', { sections: Array.from({ length: 9 }, () => ({ title: '段', text: '内容' })) }],
    ['false-url', { sourceUrl: 'javascript:unsafe' }],
  ]) {
    const rejected = await call('maintainer', 'saveMaterial', { ...input(name), content: { ...input().content, ...fields } })
    assert.equal(rejected.error.code, 'INVALID_INPUT')
  }
  setOutcome('risky')
  assert.equal((await call('maintainer', 'saveMaterial', input('risky'))).error.code, 'CONTENT_REJECTED')
  assert.equal(db.collections.get('materials')?.size || 0, 0)
  assert.equal(db.collections.get('materialAudit')?.size || 0, 0)
  setOutcome('pass')
  const placed = success(await call('maintainer', 'saveMaterial', { ...input('with-location'), content: { ...input().content, location: '隔离地址', locationVerified: true, coordinates: { latitude: 22, longitude: 110, system: 'gcj02' } } }))
  assert.equal(placed.content.coordinates.system, 'gcj02')
})

test('custom category, section heading and section body all undergo text moderation', async () => {
  const { db, call, setOutcome } = await fixture()
  const marker = '合成拦截词'
  setOutcome(content => content.includes(marker) ? 'risky' : 'pass')
  for (const [i, extra] of [
    { categoryLabel: marker },
    { sections: [{ title: marker, text: '合成营业安排' }] },
    { sections: [{ title: '预约方式', text: marker }] },
  ].entries()) {
    const fields = input(`moderated-custom-${i}`)
    const outcome = await call('maintainer', 'saveMaterial', { ...fields, materialSchema: 2, content: { ...fields.content, ...extra } })
    assert.equal(outcome.error.code, 'CONTENT_REJECTED')
  }
  assert.equal(db.collections.get('materials')?.size || 0, 0)
})
