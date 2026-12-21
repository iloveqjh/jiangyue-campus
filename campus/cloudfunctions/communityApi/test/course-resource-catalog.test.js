const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { createCourseResourceCatalogActions } = require('../lib/course-resource-catalog')
const { createMaterialsActions } = require('../lib/materials')
const { memoryDb } = require('../test-support/memory-db')

async function fixture(moderation) {
  const db = memoryDb()
  const now = () => Date.parse('2026-12-06T03:40:00Z')
  const student = await activateUser(db, 'student', now())
  const admin = { ...await activateUser(db, 'admin', now()), role: 'admin' }
  await db.set('users', admin._id, admin)
  const checks = []
  const actions = createCourseResourceCatalogActions(db, { now, moderation: {
    async check(input) {
      checks.push(input.content)
      return moderation ? moderation(input, db, admin) : 'pass'
    },
  } })
  return { db, actions, student, admin, checks, read: () => actions.getCourseResourceCatalog({ schemaVersion: 1 }) }
}

function createFields(overrides = {}) {
  return {
    groupId: 'example-programming',
    group: { canonicalName: '合成程序设计', aliases: ['合成编程入门'] },
    resource: {
      title: '合成的 C++ 基础案例',
      type: 'notes',
      source: '合成主办方',
      publisher: '示例学生社团',
      sourceUrl: 'https://campus.example.invalid/notice',
      url: 'https://campus.example.invalid/course',
      searchKeyword: '示例 C++ 入门',
      description: '合成资源摘要',
      verifiedAt: '2026-12-05',
    },
    expectedCatalogRevision: 1,
    clientRequestId: 'resource_first',
    ...overrides,
  }
}

const errorCode = code => error => error.code === code

test('existing static baseline is the initial public catalog and the legacy directory stays separate', async () => {
  const { db, read, actions } = await fixture()
  const baseline = await read()
  assert.equal(baseline.schemaVersion, 1)
  assert.equal(baseline.catalogRevision, 1)
  assert.equal(baseline.publishedAt, 0)
  assert.equal(baseline.groups.length, 7)
  assert.equal(baseline.groups.flatMap(group => group.resources).length, 14)
  assert.ok(baseline.groups.every(group => group.resources.every(resource => resource.status === 'pending')))
  assert.ok(baseline.groups.find(group => group.id === 'programming-foundation').aliases.includes('C++'))
  assert.deepEqual(baseline.tombstones, { groups: [], resources: [] })
  await assert.rejects(actions.getCourseResourceCatalog({ schemaVersion: 2 }), errorCode('INVALID_INPUT'))
  assert.deepEqual((await createMaterialsActions(db).listMaterials({})).items, [])
})

test('administrator publishes a public projection and retries never create another edit or audit', async () => {
  const { actions, read, db, admin, checks } = await fixture()
  const submission = createFields()
  submission.resource.actorUserId = 'untrusted'
  submission.resource.archived = true
  submission.resource.status = 'demo'
  const saved = await actions.saveCourseResource(submission, admin)
  assert.equal(saved.catalogRevision, 2)
  assert.equal(saved.state, 'published')
  const projection = (await read()).groups.find(group => group.id === submission.groupId).resources[0]
  assert.equal(projection.id, saved.resourceId)
  assert.equal(projection.status, 'verified')
  assert.equal(projection.sourceUrl, submission.resource.sourceUrl)
  assert.equal(projection.url, submission.resource.url)
  assert.equal(projection.publisher, '示例学生社团')
  assert.equal(projection.actorUserId, undefined)
  assert.equal(projection.archived, undefined)
  assert.equal(db.collections.get('materialAudit').size, 1)
  assert.equal(checks.length, 1)
  assert.match(checks[0], /合成主办方/)
  assert.deepEqual(await actions.saveCourseResource(submission, admin), saved)
  assert.equal(checks.length, 1)
  assert.equal(db.collections.get('materialAudit').size, 1)
  await assert.rejects(actions.saveCourseResource({ ...submission, resource: { ...submission.resource, title: '新标题' } }, admin), errorCode('CONFLICT'))
  await assert.rejects(actions.saveCourseResource({ ...submission, clientRequestId: 'stale' }, admin), errorCode('CONFLICT'))
  assert.equal(checks.length, 1)
})

test('role authorization, input checks and moderation failures leave the public catalog unmodified', async () => {
  const { actions, db, admin, student, read, checks } = await fixture(() => 'risky')
  const submission = createFields()
  await assert.rejects(actions.saveCourseResource(submission, student), errorCode('FORBIDDEN'))
  await assert.rejects(actions.withdrawCourseResource({ groupId: 'x', resourceId: 'y', expectedCatalogRevision: 1, clientRequestId: 'x' }, student), errorCode('FORBIDDEN'))
  for (const change of [
    { url: 'https://campus.example.invalid/?access_token=example' },
    { sourceUrl: 'https://user:pass@campus.example.invalid/notice' },
    { url: 'http://campus.example.invalid/' },
    { url: '', searchKeyword: '' },
    { verifiedAt: '' },
    { verifiedAt: '2026-02-30' },
    { verifiedAt: '2026-12-07' },
  ]) {
    await assert.rejects(actions.saveCourseResource({ ...submission, resource: { ...submission.resource, ...change } }, admin), errorCode('INVALID_INPUT'))
  }
  assert.equal(checks.length, 0)
  await assert.rejects(actions.saveCourseResource(submission, admin), errorCode('CONTENT_REJECTED'))
  assert.equal(checks.length, 1)
  assert.equal((await read()).catalogRevision, 1)
  assert.equal(db.collections.get('materialAudit')?.size || 0, 0)
})

test('catalog API withdraws once and removes the public group from the student view', async () => {
  const { db, actions, admin, student } = await fixture()
  const saved = await actions.saveCourseResource(createFields(), admin)
  const api = createApi(db)
  const input = { groupId: saved.groupId, resourceId: saved.resourceId, expectedCatalogRevision: 2, clientRequestId: 'withdraw' }
  const event = { action: 'withdrawCourseResource', input }
  assert.equal((await api(event, student.openid)).error.code, 'FORBIDDEN')
  const result = await api(event, admin.openid)
  assert.equal(result.data.state, 'withdrawn')
  assert.deepEqual(await api(event, admin.openid), result)
  const visible = await api({ action: 'getCourseResourceCatalog', input: { schemaVersion: 1 } }, student.openid)
  assert.equal(visible.data.catalogRevision, 3)
  assert.ok(!visible.data.groups.some(group => group.id === saved.groupId))
})

test('renames preserve old course names and withdrawal leaves no public links or description', async () => {
  const { actions, admin, read } = await fixture()
  const submission = createFields()
  const saved = await actions.saveCourseResource(submission, admin)
  const updated = await actions.saveCourseResource({ ...submission, group: { canonicalName: '合成程序设计新名' }, resourceId: saved.resourceId, expectedCatalogRevision: 2, clientRequestId: 'rename' }, admin)
  assert.equal(updated.resourceId, saved.resourceId)
  const group = (await read()).groups.find(group => group.id === submission.groupId)
  assert.equal(group.canonicalName, '合成程序设计新名')
  assert.deepEqual(group.aliases, ['合成程序设计', '合成编程入门'])
  await assert.rejects(actions.saveCourseResource({ ...submission, groupId: 'new_group', expectedCatalogRevision: 3, clientRequestId: 'alias_collision' }, admin), errorCode('CONFLICT'))
  const withdraw = { groupId: saved.groupId, resourceId: saved.resourceId, expectedCatalogRevision: 3, clientRequestId: 'remove' }
  const withdrawn = await actions.withdrawCourseResource(withdraw, admin)
  assert.equal(withdrawn.catalogRevision, 4)
  assert.equal(withdrawn.state, 'withdrawn')
  assert.deepEqual(await actions.withdrawCourseResource(withdraw, admin), withdrawn)
  const snapshot = await read()
  assert.equal(snapshot.groups.some(group => group.id === saved.groupId), false)
  assert.deepEqual(snapshot.tombstones.groups, [{ id: saved.groupId, canonicalName: group.canonicalName, aliases: group.aliases }])
  assert.deepEqual(snapshot.tombstones.resources, [{ groupId: saved.groupId, resourceId: saved.resourceId }])
  assert.doesNotMatch(JSON.stringify(snapshot), /campus\.example\.invalid|合成资源摘要/)
  await assert.rejects(actions.saveCourseResource({ ...submission, groupId: 'replace_group', expectedCatalogRevision: 4, clientRequestId: 'reuse_old_name' }, admin), errorCode('CONFLICT'))
})

test('concurrent distinct requests with one expected revision can commit only once', async () => {
  const { actions, admin, db, read } = await fixture()
  const concurrent = [createFields(), createFields({ clientRequestId: 'other_request' })]
  const outcomes = await Promise.allSettled(concurrent.map(fields => actions.saveCourseResource(fields, admin)))
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(outcomes.find(result => result.status === 'rejected').reason.code, 'CONFLICT')
  assert.equal(db.collections.get('materialAudit').size, 1)
  assert.equal((await read()).catalogRevision, 2)
})

test('revoking administrator during moderation stops publication; an audit write failure rolls it back', async () => {
  const revoked = await fixture(async (input, db, admin) => {
    const current = await db.get('users', admin._id)
    await db.set('users', admin._id, { ...current, role: 'user' })
    return 'pass'
  })
  await assert.rejects(revoked.actions.saveCourseResource(createFields(), revoked.admin), errorCode('FORBIDDEN'))
  assert.equal((await revoked.read()).catalogRevision, 1)

  const { actions, admin, db, read } = await fixture()
  const set = db.set.bind(db)
  db.set = async (collection, id, row) => {
    if (collection === 'materialAudit')
      throw new Error('synthetic audit failure')
    return set(collection, id, row)
  }
  await assert.rejects(actions.saveCourseResource(createFields(), admin), /synthetic audit failure/)
  assert.equal((await read()).catalogRevision, 1)
  db.set = set
  assert.equal((await actions.saveCourseResource(createFields(), admin)).catalogRevision, 2)
})
