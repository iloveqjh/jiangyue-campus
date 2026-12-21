const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { accounts, createStudentProvisioning, keysFor, links } = require('../lib/student-records')
const { createStudentRosterImport } = require('../lib/student-roster-import')
const { memoryDb } = require('../test-support/memory-db')

const time = 1_800_000_000_000
const config = { schoolId: 'synthetic-import-school', appId: 'wx0000000000000001', lookupKey: 'synthetic-roster-import-test-key-for-names', now: () => time }
const termId = '2026-2027-1'
const key = keysFor(config)
const template = {
  name: '合成重名学生',
  status: 'active',
  birthDate: '20080229',
  eligibleFrom: new Date(time - 60000).toISOString(),
  eligibleUntil: new Date(time + 60000).toISOString(),
}
const studentA = { ...template, studentRef: 'demo-import-a', studentNumber: '000IM01', candidateNumber: '00000317462982' }
const studentB = { ...template, studentRef: 'demo-import-b', studentNumber: '000IM02', candidateNumber: null, status: 'inactive' }
const studentC = { ...template, studentRef: 'demo-import-c', studentNumber: '000IM03', candidateNumber: '00000317462983' }
const roster = (...students) => ({ schemaVersion: 1, termId, students })
const accountId = student => key('number', student.studentNumber)

function provision(db, student) {
  return createStudentProvisioning(db, config).provisionStudent({
    studentRef: student.studentRef,
    studentNumber: student.studentNumber,
    name: student.name,
    termId,
    eligibleUntil: time + 60000,
    deferInitial: true,
  })
}

test('online roster validates all rows before touching storage and preserves leading zeroes', async () => {
  const storage = { get: () => assert.fail('must validate before reading'), transaction: () => assert.fail('must validate before writing') }
  const importRoster = createStudentRosterImport({ db: storage, config, termId })
  const invalidRows = [
    { ...studentB, birthDate: '20070229' },
    { ...studentB, candidateNumber: 123456 },
    { ...studentB, candidateNumber: undefined },
    { ...studentB, studentNumber: 7312 },
    { ...studentB, eligibleUntil: studentB.eligibleFrom },
    { ...studentB, unrequested: 'field' },
    { ...studentB, status: 'unknown' },
  ]
  for (const row of invalidRows)
    await assert.rejects(importRoster(roster(studentA, row), { apply: true }), { code: 'INVALID_INPUT', row: 2 })
  for (const row of [
    { ...studentB, studentNumber: studentA.studentNumber.toLowerCase() },
    { ...studentB, studentRef: studentA.studentRef },
    { ...studentB, candidateNumber: studentA.candidateNumber },
  ]) {
    await assert.rejects(importRoster(roster(studentA, row), { apply: true }), { code: 'ROSTER_DUPLICATE', row: 2 })
  }
  await assert.rejects(importRoster({ ...roster(studentA), termId: 'another-term' }), { code: 'INVALID_INPUT' })
})

test('online enrollment rejects a future birth date using the injected Shanghai civil day', async () => {
  const clock = Date.parse('2026-12-02T16:00:00.000Z')
  const localConfig = { ...config, now: () => clock }
  const db = memoryDb()
  const importRoster = createStudentRosterImport({ db, config: localConfig, termId })
  const school = createStudentProvisioning(db, localConfig)
  const today = { ...studentA, birthDate: '20261203' }
  const tomorrow = { ...studentC, birthDate: '20261204' }
  await assert.rejects(importRoster(roster(today, tomorrow)), { code: 'INVALID_INPUT', row: 2 })
  await assert.rejects(importRoster(roster(today, { ...studentC, birthDate: '99991231' }), { apply: true }), { code: 'INVALID_INPUT', row: 2 })
  await assert.rejects(school.provisionStudent({
    studentRef: tomorrow.studentRef,
    studentNumber: tomorrow.studentNumber,
    name: tomorrow.name,
    termId,
    eligibleUntil: Date.parse(tomorrow.eligibleUntil),
    onlineVerification: { birthDate: tomorrow.birthDate, candidateNumber: null },
  }), { code: 'INVALID_INPUT' })
  assert.equal(db.collections.get(accounts)?.size ?? 0, 0)
  assert.equal((await importRoster(roster(today), { apply: true })).created, 1)
  assert.equal((await importRoster(roster(today), { apply: true })).existing, 1)
})

test('online roster eligibility timestamps require canonical four-digit UTC years', async () => {
  const db = memoryDb()
  const importRoster = createStudentRosterImport({ db, config, termId })
  const extended = '+010000-01-01T00:00:00.000Z'
  for (const dates of [
    { eligibleUntil: extended },
    { eligibleFrom: extended, eligibleUntil: '+010001-01-01T00:00:00.000Z' },
    { eligibleUntil: '2028-01-01T08:00:00.000+08:00' },
    { eligibleUntil: '2028-02-30T00:00:00.000Z' },
  ]) {
    await assert.rejects(importRoster(roster({ ...studentA, ...dates }), { apply: true }), { code: 'INVALID_INPUT', row: 1 })
  }
  assert.equal(db.collections.get(accounts)?.size ?? 0, 0)
  const withinFormat = { ...studentA, eligibleUntil: '9999-12-31T00:00:00.000Z' }
  assert.equal((await importRoster(roster(withinFormat))).created, 1)
  assert.equal(db.collections.get(accounts)?.size ?? 0, 0)
})

test('dry run is read-only and imported online accounts bind and recover without storing raw verification fields', async () => {
  const db = memoryDb()
  const importRoster = createStudentRosterImport({ db, config, termId })
  const batch = roster(studentA, studentB)
  const expected = { total: 2, created: 2, existing: 0, active: 1, inactive: 1, withoutCandidateNumber: 1 }
  assert.deepEqual(await importRoster(batch), expected)
  assert.equal(db.collections.get(accounts)?.size, 0)
  assert.equal(db.collections.get(links)?.size, 0)
  assert.deepEqual(await importRoster(batch, { apply: true }), expected)
  assert.equal(db.collections.get(accounts).size, 2)
  const stored = JSON.stringify([...db.collections.get(accounts).values()])
  for (const secret of [studentA.studentNumber, studentA.name, studentA.birthDate, studentA.candidateNumber])
    assert.ok(!stored.includes(secret))
  const api = createApi(db, { studentAccounts: config, now: config.now })
  const action = (name, input, actor = 'synthetic-student-a') => api({ action: name, input }, actor, config.appId)
  const firstInput = { name: studentA.name, studentNumber: studentA.studentNumber, initialPassword: studentA.birthDate, newPassword: 'Synthetic-private-password' }
  const ordinary = await action('loginStudentAccount', { name: studentA.name, studentNumber: studentA.studentNumber, password: studentA.birthDate })
  assert.equal(ordinary.error.code, 'INVALID_CREDENTIALS')
  const first = await action('activateStudentAccount', firstInput)
  assert.equal(first.ok, true)
  const button = await action('restoreStudentWechatSession', {})
  assert.equal(button.ok, true)
  assert.equal(button.data.bindingId, first.data.bindingId)
  const inactive = await action('activateStudentAccount', { ...firstInput, studentNumber: studentB.studentNumber }, 'synthetic-student-b')
  assert.equal(inactive.error.code, 'INVALID_CREDENTIALS')
  const recovery = { method: 'candidateNumber', name: studentA.name, studentNumber: studentA.studentNumber, candidateNumber: studentA.candidateNumber, newPassword: 'Synthetic-next-password' }
  const refused = await action('resetStudentPassword', recovery, 'synthetic-student-b')
  assert.equal(refused.error.code, 'INVALID_CREDENTIALS')
  const recovered = await action('resetStudentPassword', recovery)
  assert.equal(recovered.ok, true)
  assert.equal((await action('getStudentAccountSession', { sessionToken: button.data.token })).data.authenticated, false)
  assert.deepEqual(await importRoster(batch, { apply: true }), { ...expected, created: 0, existing: 2 })
  assert.equal((await action('getStudentAccountSession', { sessionToken: recovered.data.token })).data.authenticated, true)
})

test('batch preflight rejects a later conflict and a repeated original roster does not restore revoked eligibility', async () => {
  const db = memoryDb()
  const importRoster = createStudentRosterImport({ db, config, termId })
  await provision(db, studentB)
  await assert.rejects(importRoster(roster(studentA, studentB), { apply: true }), { code: 'ROSTER_CONFLICT', row: 2 })
  assert.equal(await db.get(accounts, accountId(studentA)), undefined)
  await importRoster(roster(studentA), { apply: true })
  const school = createStudentProvisioning(db, config)
  await school.setEligibility({ studentRef: studentA.studentRef, termId, disabled: true })
  const revoked = await db.get(accounts, accountId(studentA))
  await importRoster(roster(studentA), { apply: true })
  assert.deepEqual(await db.get(accounts, accountId(studentA)), revoked)
  const edited = { ...studentA, candidateNumber: '00000317462984' }
  await assert.rejects(importRoster(roster(studentC, edited), { apply: true }), { code: 'ROSTER_CONFLICT', row: 2 })
  assert.equal(await db.get(accounts, accountId(studentC)), undefined)
})

test('an interrupted write rolls back its account and index while repeating the same batch resumes safely', async () => {
  const db = memoryDb()
  const { set } = db
  db.set = (collection, id, document) => {
    if (collection === accounts && id === accountId(studentB))
      throw new Error(studentB.name)
    return set(collection, id, document)
  }
  const importRoster = createStudentRosterImport({ db, config, termId })
  const batch = roster(studentA, studentB, studentC)
  const failed = await importRoster(batch, { apply: true }).catch(error => error)
  assert.equal(failed.message, 'ROSTER_IMPORT_INTERRUPTED')
  assert.equal(failed.row, 2)
  assert.equal(failed.committedRows, 1)
  assert.equal(await db.get(links, key('ref', studentB.studentRef)), undefined)
  assert.equal(await db.get(accounts, accountId(studentC)), undefined)
  db.set = set
  assert.deepEqual(await importRoster(batch, { apply: true }), { total: 3, created: 2, existing: 1, active: 2, inactive: 1, withoutCandidateNumber: 1 })
})
