const assert = require('node:assert/strict')
const test = require('node:test')
const {
  activateUser,
} = require('../lib/auth')
const {
  createMaterialsActions,
} = require('../lib/materials')
const {
  memoryDb,
} = require('../test-support/memory-db')

function input(clientRequestId = 'create') {
  return {
    kind: 'service',
    applicableTo: '隔离测试对象',
    content: {
      name: '测试服务',
      category: 'study',
      summary: '测试说明',
      source: '隔离测试来源',
      verifiedAt: '2026-10-01',
    },
    clientRequestId,
  }
}
async function fixture() {
  const db = memoryDb()
  let now = 1_800_000_000_000
  const admin = {
    ...await activateUser(db, 'admin-openid', now),
    role: 'admin',
  }
  const author = await activateUser(db, 'author-openid', now)
  const other = await activateUser(db, 'other-openid', now)
  await db.set('users', admin._id, admin)
  let decision = 'pass'
  const actions = createMaterialsActions(db, {
    now: () => ++now,
    moderation: {
      async check() {
        return decision
      },
    },
  })
  return {
    db,
    admin,
    author,
    other,
    actions,
    reject: value => decision = value,
  }
}
const code = expected => error => error.code === expected

test('an old maintenance form preserves notice originals, issuer and aliases; the updated form can clear them', async () => {
  const { actions, admin } = await fixture()
  const input = { kind: 'affair', applicableTo: '演示用户', content: { title: '示例竞赛', category: 'competition', summary: '测试说明', source: '测试来源', verifiedAt: '2026-11-28' } }
  const original = await actions.saveMaterial({
    ...input,
    content: { ...input.content, publisher: '示例学院', originalText: '示例公告全文', aliases: ['示例项目'] },
    clientRequestId: 'new-form',
    affairEdition: 1,
    materialSchema: 2,
  }, admin)
  const olderEdit = await actions.saveMaterial({ ...input, materialId: original.id, expectedRevision: 1, clientRequestId: 'old-form', materialSchema: 2 }, admin)
  assert.equal(olderEdit.content.originalText, original.content.originalText)
  assert.equal(olderEdit.content.publisher, original.content.publisher)
  assert.deepEqual(olderEdit.content.aliases, original.content.aliases)
  const cleared = await actions.saveMaterial({ ...input, materialId: original.id, expectedRevision: 2, clientRequestId: 'clear-form', affairEdition: 1, materialSchema: 2 }, admin)
  assert.equal(cleared.content.originalText, undefined)
  assert.equal(cleared.content.publisher, undefined)
  assert.equal(cleared.content.aliases, undefined)
})

test('same stable material updates all public reads and edits keep the real verification date and original publish order', async () => {
  const {
    actions,
    admin,
    author,
    db,
  } = await fixture()
  const original = await actions.saveMaterial(input(), admin)
  const updated = await actions.saveMaterial({
    ...input('update'),
    materialId: original.id,
    expectedRevision: original.revision,
    content: {
      ...input().content,
      summary: '已更正的测试说明',
    },
  }, admin)
  assert.equal(updated.id, original.id)
  assert.equal(updated.createdAt, original.createdAt)
  assert.ok(updated.updatedAt > original.updatedAt)
  assert.equal(updated.content.verifiedAt, '2026-10-01')
  assert.deepEqual((await actions.getMaterial({
    materialId: original.id,
  }, author)).material, updated)
  assert.deepEqual((await actions.listMaterials({}, author)).items, [updated])
  assert.equal(db.collections.get('materialAudit').size, 2)
  await assert.rejects(actions.saveMaterial({
    ...input('stale-update'),
    materialId: original.id,
    expectedRevision: 1,
  }, admin), code('CONFLICT'))
  assert.equal(db.collections.get('materialAudit').size, 2)
})

test('withdrawal removes search/list facts and old shares expose only withdrawn state and old request retry returns current version', async () => {
  const {
    actions,
    admin,
    author,
  } = await fixture()
  const original = await actions.saveMaterial(input(), admin)
  await actions.withdrawMaterial({
    materialId: original.id,
    expectedRevision: original.revision,
    clientRequestId: 'withdraw',
  }, admin)
  assert.deepEqual(await actions.getMaterial({
    materialId: original.id,
  }, author), {
    state: 'withdrawn',
  })
  assert.deepEqual((await actions.listMaterials({}, author)).items, [])
  const retried = await actions.saveMaterial(input(), admin)
  assert.equal(retried.state, 'withdrawn')
  assert.equal(retried.revision, 2)
  assert.deepEqual(await actions.getMaterial({
    materialId: 'missing',
  }, author), {
    state: 'not-found',
  })
  await assert.rejects(actions.submitMaterialFeedback({
    materialId: original.id,
    content: '测试纠错',
    clientRequestId: 'withdrawn-feedback',
  }, author), code('NOT_FOUND'))
})

test('ordinary users cannot maintain shared material or read/resolve another user private feedback', async () => {
  const {
    actions,
    admin,
    author,
    other,
  } = await fixture()
  const original = await actions.saveMaterial(input(), admin)
  for (const [name, fields] of [
    ['saveMaterial', input('unauthorized')],
    ['withdrawMaterial', {
      materialId: original.id,
      expectedRevision: 1,
      clientRequestId: 'unauthorized',
    }],
    ['getManagedMaterial', {
      materialId: original.id,
    }],
    ['listManagedMaterials', {}],
    ['listMaterialFeedback', {}],
    ['resolveMaterialFeedback', {
      feedbackId: 'feedback_unknown',
      result: '测试结果',
      expectedRevision: 1,
      clientRequestId: 'unauthorized',
    }],
  ]) await assert.rejects(actions[name](fields, other), code('FORBIDDEN'))
  const submitted = await actions.submitMaterialFeedback({
    materialId: original.id,
    content: '测试资料变化',
    clientRequestId: 'feedback',
  }, author)
  assert.deepEqual((await actions.listMyMaterialFeedback({}, other)).items, [])
  assert.deepEqual((await actions.listMyMaterialFeedback({
    submitterUserId: author.publicUserId,
  }, other)).items, [], 'client identity selector cannot bypass current user')
  assert.equal((await actions.listMaterialFeedback({}, admin)).items[0].id, submitted.id)
  const resolved = await actions.resolveMaterialFeedback({
    feedbackId: submitted.id,
    expectedRevision: submitted.revision,
    result: '已核对并更正测试资料',
    clientRequestId: 'resolve',
  }, admin)
  assert.deepEqual((await actions.listMyMaterialFeedback({}, author)).items, [resolved])
  assert.equal(resolved.status, 'resolved')
  assert.equal(resolved.result, '已核对并更正测试资料')
  const replay = await actions.submitMaterialFeedback({
    materialId: original.id,
    content: '测试资料变化',
    clientRequestId: 'feedback',
  }, author)
  assert.deepEqual(replay, resolved, 'an ambiguous retry returns latest outcome and no second inbox item')
})

test('moderation rejects and unavailable providers write no material, inbox, audit or request result and bad input is refused', async () => {
  const {
    actions,
    admin,
    author,
    reject,
    db,
  } = await fixture()
  reject('risky')
  await assert.rejects(actions.saveMaterial(input(), admin), code('CONTENT_REJECTED'))
  assert.equal(db.collections.get('materials')?.size || 0, 0)
  assert.equal(db.collections.get('materialAudit')?.size || 0, 0)
  assert.equal(db.collections.get('requests')?.size || 0, 0)
  reject('pass')
  const original = await actions.saveMaterial(input(), admin)
  reject('error')
  await assert.rejects(actions.submitMaterialFeedback({
    materialId: original.id,
    content: '测试变化',
    clientRequestId: 'not-sent',
  }, author), code('MODERATION_UNAVAILABLE'))
  assert.equal(db.collections.get('materialFeedback')?.size || 0, 0)
  reject('pass')
  await assert.rejects(actions.saveMaterial({
    ...input('bad-date'),
    content: {
      ...input().content,
      verifiedAt: '2026-02-30',
    },
  }, admin), code('INVALID_INPUT'))
  await assert.rejects(actions.saveMaterial({
    ...input('bad-hours'),
    content: {
      ...input().content,
      openingHours: [{
        weekdays: [1],
        periods: [{
          start: '10:00',
          end: '09:00',
        }],
      }],
    },
  }, admin), code('INVALID_INPUT'))
})

test('publish transaction failure leaves no partial fact or audit and retry safely succeeds', async () => {
  const {
    actions,
    admin,
    db,
  } = await fixture()
  const set = db.set
  let failing = true
  db.set = async (collection, id, row) => {
    await set(collection, id, row)
    if (failing && collection === 'materialAudit')
      throw new Error('isolated write failure')
  }
  await assert.rejects(actions.saveMaterial(input(), admin), /isolated write failure/)
  assert.equal(db.collections.get('materials')?.size || 0, 0)
  assert.equal(db.collections.get('materialAudit')?.size || 0, 0)
  failing = false
  const saved = await actions.saveMaterial(input(), admin)
  assert.equal((await actions.listMaterials({}, admin)).items[0].id, saved.id)
  assert.equal(db.collections.get('materialAudit').size, 1)
})
