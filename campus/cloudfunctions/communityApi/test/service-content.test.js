const assert = require('node:assert/strict')
const test = require('node:test')
const { activateUser } = require('../lib/auth')
const { createMaterialsActions, materialInput } = require('../lib/materials')
const { memoryDb } = require('../test-support/memory-db')

const code = expected => error => error.code === expected
function input(clientRequestId = 'initial-create') {
  return {
    kind: 'service',
    applicableTo: '隔离测试校园',
    content: {
      name: '隔离测试公交',
      category: 'transport',
      summary: '大致时段与现场观察，不代表官方核实。',
      dataStatus: 'collected',
      openingText: '约07:00开始，约22:00–22:30关门。',
      collectedAt: '2026-10-09',
      source: '资料于2026-10-09收到并整理，走访日期未单独提供。',
      aliases: ['测试907路', '测试三号门'],
      sections: [{ title: '测试候车指引', text: '先看方向，再在指定地标候车。', images: ['gate3', 'yield-sign'] }],
    },
    clientRequestId,
  }
}
async function fixture(moderation) {
  const db = memoryDb()
  let now = 1_800_000_000_000
  const admin = { ...await activateUser(db, 'service-admin', now), role: 'admin' }
  const anotherAdmin = { ...await activateUser(db, 'service-admin-b', now), role: 'admin' }
  const student = await activateUser(db, 'service-student', now)
  const other = await activateUser(db, 'service-other', now)
  await db.set('users', admin._id, admin)
  await db.set('users', anotherAdmin._id, anotherAdmin)
  const checked = []
  const actions = createMaterialsActions(db, {
    now: () => ++now,
    moderation: moderation || {
      async check({ content }) {
        checked.push(content)
        return 'pass'
      },
    },
  })
  return { db, actions, admin, anotherAdmin, student, other, checked }
}

test('collected services retain approximate times and collection provenance without inventing a verification date', async () => {
  const { actions, admin, student } = await fixture()
  const original = await actions.saveMaterial(input(), admin)
  assert.equal(original.content.dataStatus, 'collected')
  assert.equal(original.content.collectedAt, '2026-10-09')
  assert.equal(Object.hasOwn(original.content, 'verifiedAt'), false)
  assert.equal(Object.hasOwn(original.content, 'openingHours'), false)
  assert.equal(original.content.openingText, input().content.openingText)
  assert.deepEqual(original.content.aliases, input().content.aliases)
  assert.deepEqual(original.content.sections, input().content.sections)
  const updated = await actions.saveMaterial({
    ...input('edit-collected'),
    materialId: original.id,
    expectedRevision: original.revision,
    content: { ...input().content, openingText: '约07:00开始，晚间关门时间以现场为准。', sections: [{ title: '更正测试指引', text: '这是维护者新增的正文。', images: ['bus-board'] }] },
  }, admin)
  assert.equal(updated.id, original.id)
  assert.equal(updated.revision, 2)
  assert.equal(updated.content.collectedAt, '2026-10-09')
  assert.equal(Object.hasOwn(updated.content, 'verifiedAt'), false)
  assert.deepEqual((await actions.getMaterial({ materialId: original.id }, student)).material, updated)
  assert.deepEqual((await actions.listMaterials({}, student)).items, [updated])
  await assert.rejects(actions.saveMaterial({ ...input('stale'), materialId: original.id, expectedRevision: 1 }, admin), code('CONFLICT'))
})

test('service provenance, status and bounded text/image fields reject fabricated precision or malformed arrays', () => {
  const c = input().content
  const invalid = [
    { collectedAt: undefined },
    { collectedAt: '2026-02-30' },
    { verifiedAt: '2026-02-30' },
    { source: ' ' },
    { dataStatus: 'demo' },
    { dataStatus: 'pending' },
    { dataStatus: 'verified' },
    { category: 'unknown' },
    { openingText: 'x'.repeat(1001) },
    { openingHours: [] },
    { aliases: [] },
    { aliases: [' '] },
    { aliases: Array.from({ length: 26 }).fill('alias') },
    { aliases: ['x'.repeat(101)] },
    { sections: [] },
    { sections: Array.from({ length: 9 }, () => ({ title: 'title', text: 'text' })) },
    { sections: [{ title: ' ', text: 'text' }] },
    { sections: [{ title: 'title', text: 'x'.repeat(2001) }] },
    { sections: [{ title: 'title', text: 'text', images: [] }] },
    { sections: [{ title: 'title', text: 'text', images: ['gate3', 'gate3'] }] },
    { sections: [{ title: 'title', text: 'text', images: ['file:///private-file'] }] },
    { sections: [{ title: 'title', text: 'text', images: [{ src: 'https://invalid.example/image' }] }] },
  ]
  for (const patch of invalid)
    assert.throws(() => materialInput({ ...input(), content: { ...c, ...patch } }), code('INVALID_INPUT'))
  const legacy = materialInput({ ...input(), content: { name: '旧资料', category: 'study', summary: '旧资料说明', source: '旧资料来源', verifiedAt: '2026-10-01' } })
  assert.equal(legacy.content.dataStatus, 'verified')
  assert.equal(legacy.content.verifiedAt, '2026-10-01')
  const verified = materialInput({ ...input(), content: { ...c, dataStatus: 'verified', verifiedAt: '2026-10-08' } })
  assert.equal(verified.content.collectedAt, '2026-10-09')
  assert.equal(verified.content.verifiedAt, '2026-10-08', 'collection and actual verification dates are distinct and both preserved')
  for (const kind of ['affair', 'nearby'])
    assert.throws(() => materialInput({ ...input(), kind }), code('INVALID_INPUT'), 'other material kinds still require their actual verification date')
})

test('service public section text, opening text and aliases pass moderation and rejected section content cannot be persisted', async () => {
  const { actions, admin, checked } = await fixture()
  await actions.saveMaterial(input(), admin)
  const publicText = checked.join('')
  assert.ok(publicText.includes(input().content.openingText))
  assert.ok(publicText.includes(input().content.aliases[0]))
  assert.ok(publicText.includes(input().content.sections[0].title))
  assert.ok(publicText.includes(input().content.sections[0].text))
  const rejected = await fixture({
    async check({ content }) {
      return content.includes('隔离测试拒绝段落') ? 'risky' : 'pass'
    },
  })
  await assert.rejects(rejected.actions.saveMaterial({
    ...input(),
    content: { ...input().content, sections: [{ title: '测试段落', text: `${'正文'.repeat(800)}隔离测试拒绝段落` }] },
  }, rejected.admin), code('CONTENT_REJECTED'))
  assert.equal(rejected.db.collections.get('materials')?.size || 0, 0)
  assert.equal(rejected.db.collections.get('materialAudit')?.size || 0, 0)
  assert.equal(rejected.db.collections.get('requests')?.size || 0, 0)
})

test('deterministic first import is create-only across retries, edits, withdrawal and different administrators', async () => {
  const { actions, admin, anotherAdmin, db } = await fixture()
  const initial = { ...input(), initialKey: 'service-transit' }
  const created = await actions.saveMaterial(initial, admin)
  assert.equal(created.id, 'material_initial_service-transit')
  assert.deepEqual(await actions.saveMaterial(initial, admin), created)
  const updated = await actions.saveMaterial({
    ...input('edit-initial'),
    materialId: created.id,
    expectedRevision: created.revision,
    content: { ...input().content, notes: '管理员已经更新，不可被首批材料覆盖。' },
  }, admin)
  assert.deepEqual(await actions.saveMaterial(initial, admin), updated, 'retry reads the current record instead of the old initial snapshot')
  await assert.rejects(actions.saveMaterial({ ...initial, clientRequestId: 'different-import' }, admin), code('CONFLICT'))
  await assert.rejects(actions.saveMaterial(initial, anotherAdmin), code('CONFLICT'))
  const withdrawn = await actions.withdrawMaterial({ materialId: created.id, expectedRevision: 2, clientRequestId: 'withdraw-initial' }, admin)
  assert.deepEqual(await actions.saveMaterial(initial, admin), withdrawn)
  await assert.rejects(actions.saveMaterial({ ...initial, clientRequestId: 'import-after-withdraw' }, anotherAdmin), code('CONFLICT'))
  assert.equal(db.collections.get('materials').size, 1)
  assert.equal(db.collections.get('materialAudit').size, 3)
  assert.deepEqual((await actions.listMaterials({})).items, [])
})

test('two simultaneous first imports create one shared row and invalid initial identifiers cannot turn updates into re-imports', async () => {
  const { actions, admin, anotherAdmin, db } = await fixture()
  for (const initialKey of ['', 'Bad-Key', '-bad', 'bad-', 'x'.repeat(61), '../path'])
    await assert.rejects(actions.saveMaterial({ ...input(), initialKey }, admin), code('INVALID_INPUT'))
  const results = await Promise.allSettled([
    actions.saveMaterial({ ...input('first-a'), initialKey: 'simultaneous' }, admin),
    actions.saveMaterial({ ...input('first-b'), initialKey: 'simultaneous' }, anotherAdmin),
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const failed = results.find(result => result.status === 'rejected')
  assert.equal(failed.reason.code, 'CONFLICT')
  assert.equal(db.collections.get('materials').size, 1)
  assert.equal(db.collections.get('materialAudit').size, 1)
  await assert.rejects(actions.saveMaterial({ ...input('invalid-update'), initialKey: 'simultaneous', materialId: 'material_initial_simultaneous', expectedRevision: 1 }, admin), code('INVALID_INPUT'))
  await assert.rejects(actions.saveMaterial({ ...input('non-service'), kind: 'nearby', content: { name: '地点', summary: '说明', source: '来源', verifiedAt: '2026-10-09', category: 'food', suitableFor: '测试', reason: '测试', departurePoint: '测试校门', locationVerified: false, evidence: 'public-source' }, initialKey: 'not-service' }, admin), code('INVALID_INPUT'))
})

test('collected service creation and feedback keep server admin checks and private outcomes', async () => {
  const { actions, admin, student, other } = await fixture()
  await assert.rejects(actions.saveMaterial({ ...input(), initialKey: 'private-test' }, student), code('FORBIDDEN'))
  const service = await actions.saveMaterial({ ...input(), initialKey: 'private-test' }, admin)
  await assert.rejects(actions.saveMaterial({ ...input('student-update'), materialId: service.id, expectedRevision: 1 }, student), code('FORBIDDEN'))
  const feedback = await actions.submitMaterialFeedback({ materialId: service.id, content: '测试时间有变，请维护者核对。', clientRequestId: 'private-feedback' }, student)
  assert.deepEqual((await actions.listMyMaterialFeedback({}, other)).items, [])
  await assert.rejects(actions.listMaterialFeedback({}, other), code('FORBIDDEN'))
  await assert.rejects(actions.resolveMaterialFeedback({ feedbackId: feedback.id, result: '试图冒充维护者', expectedRevision: 1, clientRequestId: 'fake-result' }, other), code('FORBIDDEN'))
  const result = await actions.resolveMaterialFeedback({ feedbackId: feedback.id, result: '已核对并更新。', expectedRevision: 1, clientRequestId: 'private-result' }, admin)
  assert.deepEqual((await actions.listMyMaterialFeedback({}, student)).items, [result])
  assert.deepEqual((await actions.listMyMaterialFeedback({}, other)).items, [])
  assert.equal(Object.hasOwn(result, 'submitterUserId'), false)
})
