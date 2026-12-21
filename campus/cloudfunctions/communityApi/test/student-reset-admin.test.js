const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { userKey } = require('../lib/auth')
const { createStudentProvisioning, keysFor } = require('../lib/student-records')
const { memoryDb } = require('../test-support/memory-db')

const time = 1_800_000_000_000
const termId = '2026-2027-1'
const config = { schoolId: 'reset-admin-school', appId: 'wx0000000000000001', lookupKey: 'synthetic-school-reset-test-hmac-key' }
const student = { studentNumber: '000RA001', studentRef: 'synthetic-reset-a', name: '虚拟重置甲', initialPassword: 'Synthetic-initial-password', termId, eligibleUntil: time + 3600000 }
const studentOpenId = 'synthetic-student-openid'
const operatorOpenId = 'synthetic-student-operator-openid'
const moderatorOpenId = 'synthetic-community-moderator-openid'
const password = 'Synthetic-student-password'
const changedPassword = 'Synthetic-recovered-password'
const lookup = 'getStudentAccountResetTarget'
const issue = 'issueStudentAccountResetCredential'
const recovery = { studentNumber: student.studentNumber, reason: 'forgot_password', requestId: 'synthetic-request-1' }
const audits = 'student_reset_audits'

function setup(db = memoryDb(), allowed = [userKey(operatorOpenId)]) {
  const now = () => time
  const api = createApi(db, { studentAccounts: config, studentResetAdminUserKeys: allowed, now })
  const school = createStudentProvisioning(db, { ...config, now })
  const call = (actor, action, input, appId = config.appId) => api({ action, input }, actor, appId)
  const activate = () => call(studentOpenId, 'activateStudentAccount', {
    studentNumber: student.studentNumber,
    name: student.name,
    initialPassword: student.initialPassword,
    newPassword: password,
  })
  const session = token => call(studentOpenId, 'getStudentAccountSession', { sessionToken: token })
  const { studentNumber } = student
  const accountId = keysFor(config)('number', studentNumber)
  return { db, api, school, call, activate, session, accountId }
}

test('student reset operations require an explicitly configured trusted school WeChat operator', async () => {
  const { db, api, school, call } = setup()
  await school.provisionStudent(student)
  const id = userKey(moderatorOpenId)
  await db.set('users', id, { openid: moderatorOpenId, role: 'admin' })

  const input = { studentNumber: student.studentNumber }
  assert.equal((await call(moderatorOpenId, lookup, input)).error.code, 'FORBIDDEN')
  assert.equal((await call(studentOpenId, issue, recovery)).error.code, 'FORBIDDEN')
  assert.equal((await call(operatorOpenId, lookup, input, 'different-app')).error.code, 'FORBIDDEN')
  assert.equal((await api({ action: lookup, input, openid: operatorOpenId }, undefined, config.appId)).error.code, 'UNAUTHORIZED')
  assert.equal((await setup(db, []).call(operatorOpenId, lookup, input)).error.code, 'FORBIDDEN')
  assert.equal((await setup(db, [userKey(operatorOpenId), 'malformed']).call(operatorOpenId, lookup, input)).error.code, 'FORBIDDEN')
  assert.equal((await call(operatorOpenId, lookup, { studentNumber: 'unknown01' })).error.code, 'NOT_FOUND')
  assert.equal((await call(operatorOpenId, issue, { ...recovery, allowRebind: 'true' })).error.code, 'INVALID_INPUT')
  assert.equal((await call(operatorOpenId, issue, { ...recovery, allowRebind: true })).error.code, 'BINDING_REQUIRED')
  assert.equal((await call(operatorOpenId, issue, { ...recovery, disabled: true })).error.code, 'INVALID_INPUT')
  assert.equal((await call(operatorOpenId, issue, { ...recovery, reason: student.name })).error.code, 'INVALID_INPUT')
  assert.deepEqual((await call(operatorOpenId, lookup, input)).data, { maskedStudentNumber: '00****01', state: 'not_activated', canReset: false, canRebind: false, canRevoke: true })
  assert.equal((await call(operatorOpenId, issue, recovery)).error.code, 'BINDING_REQUIRED')
})

test('concurrent retries write one audit, return one reset credential, and revoke the previous session', async () => {
  const { db, school, call, activate, session, accountId } = setup()
  await school.provisionStudent(student)
  const activated = await activate()
  assert.equal(activated.ok, true)
  const input = { studentNumber: student.studentNumber }
  assert.deepEqual((await call(operatorOpenId, lookup, input)).data, { maskedStudentNumber: '00****01', state: 'ready', canReset: true, canRebind: true, canRevoke: true })

  const results = await Promise.all([
    call(operatorOpenId, issue, recovery),
    call(operatorOpenId, issue, { ...recovery, studentNumber: student.studentNumber.toLowerCase() }),
  ])
  assert.ok(results.every(result => result.ok))
  const [initial] = results.filter(result => !result.data.alreadyIssued)
  assert.equal(results.filter(result => !result.data.alreadyIssued).length, 1)
  const { resetCredential, ...receipt } = initial.data
  assert.match(resetCredential, /^[\w-]{24}$/)
  assert.equal(receipt.expiresAt, time + 15 * 60 * 1000)
  assert.deepEqual(results.find(result => result.data.alreadyIssued).data, { ...receipt, alreadyIssued: true })

  assert.deepEqual((await session(activated.data.token)).data, { authenticated: false })
  assert.equal((await call(studentOpenId, 'loginStudentAccount', { ...input, password })).error.code, 'INVALID_CREDENTIALS')
  const stored = await db.get('student_accounts', accountId)
  assert.equal(stored.session, null)
  assert.equal(stored.reset.allowRebind, false)
  assert.equal((await call(operatorOpenId, issue, { ...recovery, reason: 'suspected_compromise' })).error.code, 'CONFLICT')
  assert.equal((await call(operatorOpenId, issue, { ...recovery, studentNumber: 'ANOTHER1' })).error.code, 'CONFLICT')
  assert.deepEqual(await db.get('student_accounts', accountId), stored)
  assert.equal(db.collections.get(audits).size, 1)
  const audit = await db.get(audits, receipt.receiptId)
  const { alreadyIssued, ...recordedReceipt } = receipt
  assert.deepEqual(audit, { _id: receipt.receiptId, operator: userKey(operatorOpenId), accountId, reason: recovery.reason, receipt: recordedReceipt })
  for (const secret of [student.studentNumber, student.name, operatorOpenId, activated.data.token, resetCredential, password])
    assert.equal(JSON.stringify(audit).includes(secret), false)

  const reset = { ...input, resetCredential, newPassword: changedPassword }
  assert.equal((await call(operatorOpenId, 'resetStudentPassword', reset)).error.code, 'INVALID_CREDENTIALS')
  const restored = await call(studentOpenId, 'resetStudentPassword', reset)
  assert.equal(restored.ok, true)
  assert.equal((await session(restored.data.token)).data.authenticated, true)
  assert.equal((await call(studentOpenId, 'resetStudentPassword', reset)).error.code, 'INVALID_CREDENTIALS')
  assert.deepEqual((await call(operatorOpenId, issue, recovery)).data, { ...receipt, alreadyIssued: true })
  assert.equal((await session(restored.data.token)).data.authenticated, true)
})

test('reset expiry is capped by student eligibility and unbound or disabled students cannot be reset', async () => {
  const { school, call, activate } = setup()
  const eligibleUntil = time + 60 * 1000
  await school.provisionStudent({ ...student, eligibleUntil })
  assert.equal((await activate()).ok, true)
  const issued = await call(operatorOpenId, issue, recovery)
  assert.equal(issued.ok, true)
  assert.equal(issued.data.expiresAt, eligibleUntil)
  const reset = { studentNumber: student.studentNumber, resetCredential: issued.data.resetCredential, newPassword: changedPassword }
  const recovered = await call(studentOpenId, 'resetStudentPassword', reset)
  assert.equal(recovered.ok, true)
  const { token, bindingId } = recovered.data
  assert.equal((await call(studentOpenId, 'unbindMe', { sessionToken: token, bindingId })).ok, true)
  assert.equal((await call(operatorOpenId, lookup, { studentNumber: student.studentNumber })).data.state, 'unbound')
  assert.equal((await call(operatorOpenId, issue, { ...recovery, requestId: 'unbound' })).error.code, 'BINDING_REQUIRED')
  await school.setEligibility({ studentRef: student.studentRef, termId, disabled: true })
  assert.equal((await call(operatorOpenId, lookup, { studentNumber: student.studentNumber })).data.state, 'ineligible')
  assert.equal((await call(operatorOpenId, issue, { ...recovery, requestId: 'disabled' })).error.code, 'ACCESS_DENIED')
})

test('failed audit commit rolls back credential issuance and session revocation', async () => {
  const db = memoryDb()
  const transact = db.transaction
  let rejectAudit = true
  db.transaction = callback => transact(tx => callback({
    ...tx,
    set(collection, ...args) {
      if (rejectAudit && collection === audits)
        throw new Error('Synthetic audit write failure')
      return tx.set(collection, ...args)
    },
  }))
  const { school, call, activate, session, accountId } = setup(db)
  await school.provisionStudent(student)
  const activated = await activate()
  const previous = await db.get('student_accounts', accountId)
  const failed = await call(operatorOpenId, issue, recovery)
  assert.equal(failed.error.code, 'INTERNAL_ERROR')
  assert.equal(Object.hasOwn(failed, 'data'), false)
  assert.deepEqual(await db.get('student_accounts', accountId), previous)
  assert.equal((await session(activated.data.token)).data.authenticated, true)

  rejectAudit = false
  const retried = await call(operatorOpenId, issue, recovery)
  assert.equal(retried.ok, true)
  assert.equal(retried.data.alreadyIssued, false)
  assert.equal(db.collections.get(audits).size, 1)
  assert.deepEqual((await session(activated.data.token)).data, { authenticated: false })
})

test('admin access, rebind and revocation use the dedicated operator gate and one-time receipts', async () => {
  const { db, school, call, activate, session, accountId } = setup()
  const access = 'getStudentAccountAdminAccess'
  const revoke = 'revokeStudentAccountAccess'
  const target = { studentNumber: student.studentNumber }
  const revocation = { ...target, reason: 'authorization_withdrawn', requestId: 'revoke-1' }
  await school.provisionStudent(student)
  await db.set('users', userKey(moderatorOpenId), { openid: moderatorOpenId, role: 'admin' })
  assert.deepEqual((await call(operatorOpenId, access, {})).data, { canManage: true })
  assert.deepEqual((await call(moderatorOpenId, access, {})).data, { canManage: false })
  assert.deepEqual((await call(operatorOpenId, access, {}, 'other-app')).data, { canManage: false })
  assert.equal((await call(moderatorOpenId, revoke, revocation)).error.code, 'FORBIDDEN')
  const activated = await activate()
  const otherActor = 'synthetic-replacement-openid'
  const issuance = await call(operatorOpenId, issue, { ...recovery, allowRebind: true })
  assert.ok(issuance.ok)
  assert.equal((await call(operatorOpenId, issue, recovery)).error.code, 'CONFLICT')
  assert.equal((await session(activated.data.token)).data.authenticated, false)
  const reset = { ...target, resetCredential: issuance.data.resetCredential, newPassword: changedPassword }
  const restored = await call(otherActor, 'resetStudentPassword', reset)
  assert.ok(restored.ok)
  assert.equal((await call(otherActor, 'resetStudentPassword', reset)).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call(studentOpenId, 'restoreStudentWechatSession', {})).error.code, 'BINDING_REQUIRED')
  const before = await db.get('student_accounts', accountId)

  const joined = await Promise.all([call(operatorOpenId, revoke, revocation), call(operatorOpenId, revoke, revocation)])
  assert.deepEqual(joined.map(result => result.data.alreadyRevoked).sort(), [false, true])
  assert.equal((await call(otherActor, 'getStudentAccountSession', { sessionToken: restored.data.token })).data.authenticated, false)
  assert.equal((await call(otherActor, 'restoreStudentWechatSession', {})).error.code, 'BINDING_REQUIRED')
  const after = await db.get('student_accounts', accountId)
  assert.ok(after.disabled && after.grantId !== before.grantId && after.session === null)
  assert.equal((await call(operatorOpenId, lookup, target)).data.canRevoke, false)
  assert.equal((await call(operatorOpenId, revoke, { ...revocation, reason: 'left_school' })).error.code, 'CONFLICT')
  const recorded = [...db.collections.get(audits).values()].find(row => row.event === 'student_access_revoked')
  assert.ok(recorded)
  assert.equal(JSON.stringify(recorded).includes(student.studentNumber), false)
})
