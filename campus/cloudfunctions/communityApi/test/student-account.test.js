const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { createStudentProvisioning } = require('../lib/student-account')
const { memoryDb } = require('../test-support/memory-db')

const termId = '2026-2027-1'
const time = 1_800_000_000_000
const termEnd = time + 60 * 60 * 1000
const config = { schoolId: 'preview-school', appId: 'wx0000000000000001', lookupKey: 'synthetic-test-key-for-one-school-only' }
const a = { name: '合成甲', studentNumber: '000A', studentRef: 'demo-a', initialPassword: 'Synthetic-initial-A', termId, eligibleUntil: termEnd }
const b = { name: '合成乙', studentNumber: '000B', studentRef: 'demo-b', initialPassword: 'Synthetic-initial-B', termId, eligibleUntil: termEnd }

function setup(schoolConfig = config, db = memoryDb()) {
  let clock = time
  const now = () => clock
  const api = createApi(db, { studentAccounts: schoolConfig, now })
  const school = createStudentProvisioning(db, { ...schoolConfig, now })
  const call = (actor, action, input, appId = schoolConfig.appId) => api({ action, input }, actor, appId)
  const activate = (actor, { name, studentNumber, initialPassword }, newPassword = 'Synthetic-personal-1') =>
    call(actor, 'activateStudentAccount', { name, studentNumber, initialPassword, newPassword })
  const timetable = (actor, sessionToken, term = termId) => call(actor, 'getMyTimetable', { sessionToken, termId: term })
  function advance(ms) {
    clock += ms
  }
  return { db, api, school, call, activate, timetable, advance }
}

function publication(courseCode, revision = 1) {
  const stamp = '2026-11-01T00:00:00Z'
  return { state: 'ready', revision, termId, sourceExportedAt: stamp, verifiedAt: stamp, publishedAt: stamp, items: [{ courseCode, courseName: '合成课程', weekday: 3, sections: [3, 5], weeks: [1, 3], room: null }] }
}

test('online enrollment binds trusted WeChat only after birthday verification and setting a new password', async () => {
  const { db, call, activate, school, timetable } = setup()
  const { initialPassword: _initialPassword, ...roster } = a
  const birthDate = '20080409'
  const candidateNumber = '00000000000427'
  const issued = await school.provisionStudent({ ...roster, onlineVerification: { birthDate, candidateNumber } })
  assert.equal(Object.hasOwn(issued, 'initialPassword'), false)
  await school.publishTimetable({ studentRef: a.studentRef, termId, grantId: issued.grantId, publication: publication('A01') })
  const actor = 'online-student-one'
  const credentials = { name: a.name, studentNumber: a.studentNumber, initialPassword: birthDate }
  assert.equal((await call(actor, 'restoreStudentWechatSession', {})).error.code, 'BINDING_REQUIRED')
  assert.equal((await call(actor, 'loginStudentAccount', { name: a.name, studentNumber: a.studentNumber, password: birthDate })).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await activate(actor, { ...credentials, initialPassword: '20080410' })).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await activate(actor, credentials, birthDate)).error.code, 'INVALID_INPUT')
  assert.equal((await activate(actor, { ...credentials, name: b.name })).error.code, 'INVALID_CREDENTIALS')
  const joined = await Promise.all([activate(actor, credentials), activate('online-second-wechat', credentials)])
  assert.equal(joined.filter(result => result.ok).length, 1)
  const winnerIndex = joined.findIndex(result => result.ok)
  const currentActor = winnerIndex === 0 ? actor : 'online-second-wechat'
  const previousActor = winnerIndex === 0 ? 'online-second-wechat' : actor
  const { token, bindingId } = joined[winnerIndex].data
  assert.equal((await timetable(currentActor, token)).data.items[0].courseCode, 'A01')
  assert.equal((await timetable(previousActor, token)).error.code, 'BINDING_REQUIRED')
  assert.equal((await call(currentActor, 'logoutStudentAccount', { sessionToken: token })).ok, true)
  assert.equal((await timetable(currentActor, token)).error.code, 'BINDING_REQUIRED')
  assert.equal((await call(previousActor, 'restoreStudentWechatSession', {})).error.code, 'BINDING_REQUIRED')
  assert.equal((await call(currentActor, 'restoreStudentWechatSession', {}, 'other-school-app')).error.code, 'UNAUTHORIZED')
  const restored = await call(currentActor, 'restoreStudentWechatSession', {})
  assert.ok(restored.ok)
  assert.equal(restored.data.bindingId, bindingId)
  assert.notEqual(restored.data.token, token)
  assert.equal((await timetable(currentActor, restored.data.token)).data.items[0].courseCode, 'A01')
  const stored = JSON.stringify([...db.collections.get('student_accounts').values()])
  assert.ok(!stored.includes(birthDate) && !stored.includes(candidateNumber))
  assert.equal([...db.collections.get('student_accounts').values()][0].initial, null)
})

test('candidate number recovery stays on the original WeChat and invalidates prior sessions and password', async () => {
  const { call, activate, school, timetable } = setup()
  const { initialPassword: _initialPassword, ...roster } = b
  const birthDate = '20040229'
  const candidateNumber = '00000000000142'
  const owned = 'online-original-wechat'
  const other = 'online-unrelated-wechat'
  const input = { name: b.name, studentNumber: b.studentNumber }
  await assert.rejects(school.provisionStudent({ ...roster, onlineVerification: { birthDate: '20030229', candidateNumber } }), { code: 'INVALID_INPUT' })
  await school.provisionStudent({ ...roster, onlineVerification: { birthDate, candidateNumber } })
  const reset = { ...input, method: 'candidateNumber', candidateNumber, newPassword: 'New-student-password' }
  assert.equal((await call(owned, 'resetStudentPassword', reset)).error.code, 'INVALID_CREDENTIALS')
  const activated = await activate(owned, { ...input, initialPassword: birthDate })
  assert.ok(activated.ok)
  assert.equal((await call(other, 'resetStudentPassword', reset)).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call(owned, 'resetStudentPassword', { ...reset, name: a.name })).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call(owned, 'resetStudentPassword', { ...reset, candidateNumber: candidateNumber.slice(1) })).error.code, 'INVALID_CREDENTIALS')
  const recovered = await call(owned, 'resetStudentPassword', reset)
  assert.ok(recovered.ok)
  assert.equal(recovered.data.bindingId, activated.data.bindingId)
  assert.equal((await timetable(owned, activated.data.token)).error.code, 'BINDING_REQUIRED')
  assert.equal((await call(owned, 'loginStudentAccount', { studentNumber: b.studentNumber, password: 'Synthetic-personal-1' })).error.code, 'INVALID_CREDENTIALS')
  const signedIn = await call(owned, 'loginStudentAccount', { studentNumber: b.studentNumber, password: reset.newPassword })
  assert.ok(signedIn.ok)
  assert.ok((await timetable(owned, signedIn.data.token)).ok)
})

test('candidate number can replace an expired ordinary reset, but a security hold still needs the administrator', async () => {
  const { advance, call, activate, school } = setup()
  const { initialPassword: _initialPassword, ...roster } = a
  const birthDate = '20080409'
  const candidateNumber = '00000000000318'
  const actor = 'online-original-wechat'
  const identity = { name: a.name, studentNumber: a.studentNumber }
  await school.provisionStudent({ ...roster, onlineVerification: { birthDate, candidateNumber } })
  assert.ok((await activate(actor, { ...identity, initialPassword: birthDate })).ok)
  const reset = { ...identity, method: 'candidateNumber', candidateNumber, newPassword: 'Next-student-password' }
  await school.issueCredential({ studentNumber: a.studentNumber })
  assert.equal((await call(actor, 'resetStudentPassword', reset)).error.code, 'INVALID_CREDENTIALS')
  advance(15 * 60 * 1000)
  assert.equal((await call(actor, 'restoreStudentWechatSession', {})).error.code, 'BINDING_REQUIRED')
  assert.ok((await call(actor, 'resetStudentPassword', reset)).ok)
  await school.issueCredential({ studentNumber: a.studentNumber, requireResetCredential: true })
  advance(15 * 60 * 1000)
  assert.equal((await call(actor, 'resetStudentPassword', { ...reset, newPassword: 'Another-student-password' })).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call(actor, 'restoreStudentWechatSession', {})).error.code, 'BINDING_REQUIRED')
})

test('independent students see only their own approved timetable; self-registration and a forged studentRef grant no access', async () => {
  const { api, db, call, activate, timetable, school } = setup()
  const [ga, gb] = await Promise.all([school.provisionStudent(a), school.provisionStudent(b)])
  const legacy = await call('wx-a', 'registerCampusAccount', { studentNumber: a.studentNumber, password: 'Legacy-only-test' })
  assert.equal((await timetable('wx-a', legacy.data.token)).error.code, 'BINDING_REQUIRED')
  assert.equal((await call('wx-a', 'provisionStudent', a)).error.code, 'INVALID_INPUT')
  const { name, studentNumber, initialPassword } = a
  const request = { action: 'activateStudentAccount', input: { name, studentNumber, initialPassword, newPassword: 'Synthetic-personal-1' } }
  assert.equal((await api({ ...request, openid: 'wx-a', appId: config.appId }, undefined, config.appId)).error.code, 'UNAUTHORIZED')
  assert.equal((await api(request, 'wx-a', 'other-wechat-app')).error.code, 'UNAUTHORIZED')
  assert.equal((await createApi(db)(request, 'wx-a', config.appId)).error.code, 'STUDENT_SERVICE_UNAVAILABLE')
  assert.equal((await activate('wx-a', { ...a, name: b.name })).error.code, 'INVALID_CREDENTIALS')
  const [ra, rb] = await Promise.all([activate('wx-a', a), activate('wx-b', b)])
  assert.ok(ra.ok && rb.ok)
  const ta = ra.data.token
  const tb = rb.data.token
  assert.deepEqual((await timetable('wx-a', ta)).data, { state: 'pending' })
  assert.equal((await timetable('wx-a', tb)).error.code, 'BINDING_REQUIRED')
  assert.equal((await timetable('wx-b', ta)).error.code, 'BINDING_REQUIRED')
  assert.equal((await timetable('wx-a', ta, 'another-term')).error.code, 'ACCESS_DENIED')
  assert.equal((await call('wx-a', 'getMyTimetable', { sessionToken: ta, termId, studentRef: b.studentRef })).error.code, 'INVALID_INPUT')
  await Promise.all([
    school.publishTimetable({ studentRef: a.studentRef, termId, grantId: ga.grantId, publication: publication('A01') }),
    school.publishTimetable({ studentRef: b.studentRef, termId, grantId: gb.grantId, publication: publication('B01') }),
  ])
  assert.deepEqual((await timetable('wx-a', ta)).data, publication('A01'))
  assert.deepEqual((await timetable('wx-b', tb)).data, publication('B01'))
  assert.deepEqual((await call('wx-a', 'getMyBinding', { sessionToken: ta })).data, { state: 'bound', bindingId: ra.data.bindingId })
  const stored = JSON.stringify([...db.collections.get('student_accounts').values()])
  for (const secret of [a.name, a.studentNumber, a.studentRef, a.initialPassword, b.initialPassword, ta, tb, 'Synthetic-personal-1'])
    assert.equal(stored.includes(secret), false)
})

test('school keys are unique in both directions; double activation and a second student on the same WeChat account cannot overwrite a binding', async () => {
  const { call, activate, school } = setup()
  const provision = await school.provisionStudent(a)
  await assert.rejects(school.provisionStudent({ ...a, studentRef: 'different' }), { code: 'ROSTER_CONFLICT' })
  await assert.rejects(school.provisionStudent({ ...a, studentNumber: b.studentNumber }), { code: 'ROSTER_CONFLICT' })
  const result = await Promise.all([activate('wx-1', a), activate('wx-2', a)])
  assert.equal(result.filter(r => r.ok).length, 1)
  assert.equal(result.find(r => !r.ok).error.code, 'INVALID_CREDENTIALS')
  const actor = result[0].ok ? 'wx-1' : 'wx-2'
  const other = result[0].ok ? 'wx-2' : 'wx-1'
  assert.deepEqual(await school.provisionStudent({ ...a, initialPassword: 'Not-a-rotation' }), { created: false, grantId: provision.grantId })
  assert.equal((await activate(other, { ...a, initialPassword: 'Not-a-rotation' })).error.code, 'INVALID_CREDENTIALS')
  await school.provisionStudent(b)
  assert.equal((await activate(actor, b)).error.code, 'BINDING_CONFLICT')
  assert.ok((await activate(other, b)).ok)
  assert.equal((await call(other, 'loginStudentAccount', { studentNumber: a.studentNumber, password: 'Synthetic-personal-1' })).error.code, 'INVALID_CREDENTIALS')
})

test('first sign-in requires name, number and initial password even for students with the same name', async () => {
  const { advance, call, db, school, timetable } = setup()
  await school.provisionStudent({ ...a, initialExpiresAt: time + 1000 })
  await school.provisionStudent({ ...b, name: a.name })
  const input = { studentNumber: a.studentNumber, password: a.initialPassword }
  const verifiedInput = { ...input, name: a.name }
  assert.deepEqual((await call('owner', 'loginStudentAccount', input)).error, {
    code: 'INVALID_CREDENTIALS',
    message: '学号、密码或当前微信不匹配，请核对后重试。',
  })
  assert.equal((await call('owner', 'loginStudentAccount', { ...verifiedInput, name: b.name })).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call('owner', 'loginStudentAccount', { ...verifiedInput, password: b.initialPassword })).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call('owner', 'loginStudentAccount', { name: a.name, studentNumber: a.studentNumber })).error.code, 'INVALID_INPUT')
  assert.ok([...db.collections.get('student_accounts').values()].every(row => row.initial && !row.password && !row.boundActor))

  const signedIn = await call('owner', 'loginStudentAccount', verifiedInput)
  assert.ok(signedIn.ok)
  assert.deepEqual((await timetable('owner', signedIn.data.token)).data, { state: 'pending' })
  assert.equal((await call('other', 'loginStudentAccount', input)).error.code, 'INVALID_CREDENTIALS')
  const verifiedB = { name: a.name, studentNumber: b.studentNumber, password: b.initialPassword }
  assert.equal((await call('owner', 'loginStudentAccount', verifiedB)).error.code, 'BINDING_CONFLICT')
  const signedInB = await call('other', 'loginStudentAccount', verifiedB)
  assert.ok(signedInB.ok)
  assert.notEqual(signedInB.data.bindingId, signedIn.data.bindingId)
  const account = [...db.collections.get('student_accounts').values()].find(row => row.bindingId === signedIn.data.bindingId)
  assert.equal(account.initial, null)
  assert.deepEqual(Object.keys(account.password).sort(), ['digest', 'salt'])
  assert.equal(JSON.stringify(account).includes(a.initialPassword), false)

  await call('owner', 'logoutStudentAccount', { sessionToken: signedIn.data.token })
  advance(1001)
  const second = await call('owner', 'loginStudentAccount', input)
  assert.ok(second.ok)
  assert.equal(second.data.bindingId, signedIn.data.bindingId)
  const newPassword = 'Synthetic-changed-after-login'
  const changed = await call('owner', 'changeStudentPassword', { sessionToken: second.data.token, currentPassword: a.initialPassword, newPassword })
  assert.ok(changed.ok)
  assert.equal((await timetable('owner', second.data.token)).error.code, 'BINDING_REQUIRED')
  assert.equal((await call('owner', 'loginStudentAccount', input)).error.code, 'INVALID_CREDENTIALS')
  assert.ok((await call('owner', 'loginStudentAccount', { ...input, password: newPassword })).ok)

  const reset = await school.issueCredential({ studentRef: a.studentRef })
  assert.equal(reset.kind, 'reset')
  assert.equal((await call('owner', 'loginStudentAccount', { ...input, password: newPassword })).error.code, 'INVALID_CREDENTIALS')
})

test('a generated initial password uses an account-scoped proof until the student chooses a password', async () => {
  const { advance, call, db, school } = setup()
  const generated = await school.provisionStudent({ ...a, initialPassword: undefined, initialExpiresAt: time + 1000 })
  const manualPassword = 'M'.repeat(24)
  await school.provisionStudent({ ...b, initialPassword: manualPassword })
  assert.match(generated.initialPassword, /^[\w-]{24}$/)
  const [generatedRow, manualRow] = db.collections.get('student_accounts').values()
  const { scheme, salt, digest } = generatedRow.initial
  assert.equal(scheme, 'issued-hmac-sha256-v1')
  assert.deepEqual(Object.keys(manualRow.initial).sort(), ['digest', 'expiresAt', 'salt'])

  await db.set('student_accounts', manualRow._id, { ...manualRow, initial: generatedRow.initial })
  const wrongAccount = await call('manual', 'loginStudentAccount', { name: b.name, studentNumber: b.studentNumber, password: generated.initialPassword })
  assert.equal(wrongAccount.error.code, 'INVALID_CREDENTIALS')
  await db.set('student_accounts', manualRow._id, manualRow)
  assert.ok((await call('manual', 'loginStudentAccount', { name: b.name, studentNumber: b.studentNumber, password: manualPassword })).ok)

  const loginGenerated = () => call('owner', 'loginStudentAccount', { studentNumber: a.studentNumber, password: generated.initialPassword })
  const first = await call('owner', 'loginStudentAccount', { name: a.name, studentNumber: a.studentNumber, password: generated.initialPassword })
  assert.ok(first.ok)
  const active = await db.get('student_accounts', generatedRow._id)
  assert.equal(active.initial, null)
  assert.deepEqual(active.password, { scheme, salt, digest })

  await call('owner', 'logoutStudentAccount', { sessionToken: first.data.token })
  advance(1001)
  const second = await loginGenerated()
  assert.ok(second.ok)
  assert.equal(second.data.bindingId, first.data.bindingId)
  const newPassword = 'N'.repeat(24)
  const changed = await call('owner', 'changeStudentPassword', { sessionToken: second.data.token, currentPassword: generated.initialPassword, newPassword })
  assert.ok(changed.ok)
  assert.deepEqual(Object.keys((await db.get('student_accounts', generatedRow._id)).password).sort(), ['digest', 'salt'])
  assert.equal((await loginGenerated()).error.code, 'INVALID_CREDENTIALS')
  assert.ok((await call('owner', 'loginStudentAccount', { studentNumber: a.studentNumber, password: newPassword })).ok)
})

test('ordinary initial login rejects replaced, expired and revoked credentials and allows only one concurrent WeChat binding', async () => {
  const { advance, call, school, timetable } = setup()
  await school.provisionStudent(a)
  await school.provisionStudent(b)
  const issued = await school.issueCredential({ studentRef: a.studentRef, expiresAt: time + 1000 })
  const loginA = (actor, password) => call(actor, 'loginStudentAccount', { name: a.name, studentNumber: a.studentNumber, password })
  assert.equal((await loginA('wx-1', a.initialPassword)).error.code, 'INVALID_CREDENTIALS')
  advance(1000)
  assert.equal((await loginA('wx-1', issued.credential)).error.code, 'INVALID_CREDENTIALS')
  const renewed = await school.issueCredential({ studentRef: a.studentRef })
  const outcomes = await Promise.all(['wx-1', 'wx-2'].map(actor => loginA(actor, renewed.credential)))
  assert.equal(outcomes.filter(row => row.ok).length, 1)
  const winner = outcomes[0].ok ? 0 : 1
  const loser = 1 - winner
  const winningActor = `wx-${winner + 1}`
  const losingActor = `wx-${loser + 1}`
  assert.equal(outcomes[loser].error.code, 'INVALID_CREDENTIALS')
  assert.deepEqual((await timetable(winningActor, outcomes[winner].data.token)).data, { state: 'pending' })
  assert.equal((await loginA(losingActor, renewed.credential)).error.code, 'INVALID_CREDENTIALS')

  const inputB = { name: b.name, studentNumber: b.studentNumber, password: b.initialPassword }
  await school.setEligibility({ studentRef: b.studentRef, termId, disabled: true })
  assert.equal((await call(losingActor, 'loginStudentAccount', inputB)).error.code, 'INVALID_CREDENTIALS')
  await school.setEligibility({ studentRef: b.studentRef, termId, eligibleUntil: termEnd })
  assert.equal((await call(losingActor, 'loginStudentAccount', inputB)).error.code, 'INVALID_CREDENTIALS')
})

test('two school rosters in one database can reuse student numbers and references with independent credentials, grants and sessions', async () => {
  const first = setup()
  const second = setup({ ...config, schoolId: 'second-preview-school' }, first.db)
  const otherRoster = { ...a, initialPassword: b.initialPassword }
  const ga = await first.school.provisionStudent(a)
  const gb = await second.school.provisionStudent(otherRoster)
  assert.notEqual(ga.grantId, gb.grantId)
  assert.equal((await first.activate('wx', otherRoster)).error.code, 'INVALID_CREDENTIALS')
  const ta = (await first.activate('wx', a)).data.token
  const tb = (await second.activate('wx', otherRoster)).data.token
  await first.school.publishTimetable({ studentRef: a.studentRef, termId, grantId: ga.grantId, publication: publication('FIRST') })
  assert.deepEqual((await first.timetable('wx', ta)).data, publication('FIRST'))
  assert.equal((await second.timetable('wx', ta)).error.code, 'BINDING_REQUIRED')
  assert.equal((await first.timetable('wx', tb)).error.code, 'BINDING_REQUIRED')
  assert.deepEqual((await second.timetable('wx', tb)).data, { state: 'pending' })
})

test('password changes revoke prior tokens and passwords; old logouts cannot clear a newer login', async () => {
  const { call, activate, timetable, school } = setup()
  await school.provisionStudent(a)
  const { token } = (await activate('owner', a)).data
  const change = { sessionToken: token, currentPassword: 'Synthetic-personal-1', newPassword: 'Synthetic-changed-2' }
  assert.equal((await call('other', 'changeStudentPassword', change)).error.code, 'BINDING_REQUIRED')
  assert.equal((await call('owner', 'changeStudentPassword', { ...change, currentPassword: 'Incorrect-test-password' })).error.code, 'INVALID_CREDENTIALS')
  assert.deepEqual((await timetable('owner', token)).data, { state: 'pending' })
  const changed = await call('owner', 'changeStudentPassword', change)
  assert.ok(changed.ok)
  assert.equal((await timetable('owner', token)).error.code, 'BINDING_REQUIRED')
  assert.equal((await call('owner', 'loginStudentAccount', { studentNumber: a.studentNumber, password: change.currentPassword })).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call('owner', 'loginStudentAccount', { studentNumber: a.studentNumber, password: a.initialPassword })).error.code, 'INVALID_CREDENTIALS')
  const login = (await call('owner', 'loginStudentAccount', { studentNumber: a.studentNumber, password: change.newPassword })).data
  await call('owner', 'logoutStudentAccount', { sessionToken: changed.data.token })
  assert.equal((await call('owner', 'getStudentAccountSession', { sessionToken: login.token })).data.authenticated, true)
  await call('owner', 'logoutStudentAccount', { sessionToken: login.token })
  assert.deepEqual((await call('owner', 'getStudentAccountSession', { sessionToken: login.token })).data, { authenticated: false })
})

test('issued school recovery is short-lived, single-use, and cross-WeChat recovery requires explicit school authorization', async () => {
  const { call, activate, school, advance } = setup()
  await school.provisionStudent(a)
  const initial = await school.issueCredential({ studentRef: a.studentRef, expiresAt: time + 1000 })
  assert.equal(initial.kind, 'initial')
  assert.equal((await activate('old', a)).error.code, 'INVALID_CREDENTIALS')
  advance(1001)
  assert.equal((await activate('old', { ...a, initialPassword: initial.credential })).error.code, 'INVALID_CREDENTIALS')
  const reissued = await school.issueCredential({ studentRef: a.studentRef })
  const active = (await activate('old', { ...a, initialPassword: reissued.credential })).data
  const ordinary = await school.issueCredential({ studentRef: a.studentRef })
  const reset = { studentNumber: a.studentNumber, resetCredential: ordinary.credential, newPassword: 'Recovered-pass-2' }
  assert.equal((await call('new', 'resetStudentPassword', reset)).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call('old', 'resetStudentPassword', { ...reset, newPassword: 'Synthetic-personal-1' })).error.code, 'INVALID_INPUT')
  assert.deepEqual((await call('old', 'getStudentAccountSession', { sessionToken: active.token })).data, { authenticated: false })
  const transfer = await school.issueCredential({ studentRef: a.studentRef, allowRebind: true })
  assert.equal((await call('old', 'resetStudentPassword', reset)).error.code, 'INVALID_CREDENTIALS')
  const transferred = await call('new', 'resetStudentPassword', { ...reset, resetCredential: transfer.credential })
  assert.ok(transferred.ok)
  assert.notEqual(transferred.data.bindingId, active.bindingId)
  assert.equal((await call('old', 'loginStudentAccount', { studentNumber: a.studentNumber, password: reset.newPassword })).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call('new', 'resetStudentPassword', { ...reset, resetCredential: transfer.credential })).error.code, 'INVALID_CREDENTIALS')
  await call('new', 'unbindMe', { sessionToken: transferred.data.token, bindingId: transferred.data.bindingId })
  assert.deepEqual((await call('new', 'getStudentAccountSession', { sessionToken: transferred.data.token })).data, { authenticated: false })
  await assert.rejects(school.issueCredential({ studentRef: a.studentRef }), { code: 'BINDING_REQUIRED' })
})

test('unbind writes one audit per binding and rolls back when that audit cannot be written', async () => {
  const { db, school, activate, call, timetable, advance } = setup()
  const audits = 'student_reset_audits'
  const transaction = db.transaction
  let rejectAudit = true
  db.transaction = callback => transaction(tx => callback({
    ...tx,
    set(collection, id, row) {
      if (rejectAudit && collection === audits && row.event === 'student_unbound')
        throw new Error('Synthetic unbind audit write failure')
      return tx.set(collection, id, row)
    },
  }))

  await school.provisionStudent(a)
  const { token, bindingId } = (await activate('owner', a)).data
  const input = { sessionToken: token, bindingId }
  const [account] = db.collections.get('student_accounts').values()
  const auditRows = () => [...(db.collections.get(audits)?.values() ?? [])]
  assert.equal((await call('owner', 'unbindMe', { ...input, bindingId: 'previous-binding' })).error.code, 'BINDING_CHANGED')
  assert.equal((await call('owner', 'unbindMe', input)).error.code, 'INTERNAL_ERROR')
  assert.deepEqual(auditRows(), [])
  assert.deepEqual(await db.get('student_accounts', account._id), account)
  assert.deepEqual((await call('owner', 'getMyBinding', { sessionToken: token })).data, { state: 'bound', bindingId })

  rejectAudit = false
  advance(1000)
  const outcomes = await Promise.all([call('owner', 'unbindMe', input), call('owner', 'unbindMe', input)])
  assert.deepEqual(outcomes.filter(result => result.ok).map(result => result.data), [{ state: 'unbound' }])
  assert.deepEqual(outcomes.filter(result => !result.ok).map(result => result.error.code), ['BINDING_REQUIRED'])
  assert.equal((await timetable('owner', token)).error.code, 'BINDING_REQUIRED')
  const entries = auditRows()
  assert.equal(entries.length, 1)
  const [{ _id, ...audit }] = entries
  assert.match(_id, /^[0-9a-f]{64}$/)
  assert.deepEqual(audit, { event: 'student_unbound', accountId: account._id, bindingId, occurredAt: time + 1000 })
})

test('term eligibility, empty publication review, stale imports and grant changes keep the previous or pending authorized result', async () => {
  const { activate, call, school, timetable, advance } = setup()
  const { grantId } = await school.provisionStudent(a)
  const { token } = (await activate('a', a)).data
  const write = (publication, extra = {}) => school.publishTimetable({ publication, termId, grantId, studentRef: a.studentRef, ...extra })
  await write(publication('A01'))
  await write(publication('A01'))
  const original = publication('A01')
  const equivalent = { ...original, publishedAt: '2026-11-01T00:00:00.000Z' }
  await write(equivalent)
  const earlier = '2026-10-31T23:59:00Z'
  await assert.rejects(write({ ...publication('A02', 2), publishedAt: earlier }), { code: 'STALE_PUBLICATION' })
  await assert.rejects(write({ ...publication('A02', 2), verifiedAt: earlier }), { code: 'INVALID_INPUT' })
  const empty = { ...publication('A01', 2), items: [] }
  await assert.rejects(write(empty), { code: 'REVIEW_REQUIRED' })
  await assert.rejects(write(publication('wrong', 1)), { code: 'STALE_PUBLICATION' })
  assert.deepEqual((await timetable('a', token)).data, equivalent)
  await write(empty, { confirmReduction: true })
  await write(empty)
  assert.deepEqual((await timetable('a', token)).data, empty)
  advance(termEnd - time)
  assert.equal((await timetable('a', token)).error.code, 'ACCESS_DENIED')
  await school.setEligibility({ studentRef: a.studentRef, termId, disabled: true })
  await assert.rejects(write(publication('stale', 3)), { code: 'ACCESS_DENIED' })
  const restored = await school.setEligibility({ studentRef: a.studentRef, termId, eligibleUntil: termEnd + 10000 })
  assert.notEqual(restored.grantId, grantId)
  await assert.rejects(write(publication('late', 3)), { code: 'ACCESS_DENIED' })
  const fresh = (await call('a', 'loginStudentAccount', { studentNumber: a.studentNumber, password: 'Synthetic-personal-1' })).data
  assert.deepEqual((await timetable('a', fresh.token)).data, { state: 'pending' })
})

test('course credits preserve zero and fractional values in the authorized timetable and its revision check', async () => {
  const { activate, school, timetable } = setup()
  const { grantId } = await school.provisionStudent(a)
  const { token } = (await activate('a', a)).data
  const write = publication => school.publishTimetable({ publication, termId, grantId, studentRef: a.studentRef })
  const original = publication('A01')
  const [lesson] = original.items
  const items = [lesson, { ...lesson, courseCode: 'A02', credits: 0 }, { ...lesson, courseCode: 'A03', credits: 2.5 }]
  await write({ ...original, items })
  assert.deepEqual((await timetable('a', token)).data.items, items)
  assert.equal((await timetable('other-wechat', token)).error.code, 'BINDING_REQUIRED')
  const update = credits => ({ ...original, items: [lesson, { ...items[1], credits }, items[2]] })
  for (const invalid of [null, '2.5', -1, Number.POSITIVE_INFINITY])
    await assert.rejects(write(update(invalid)), { code: 'INVALID_INPUT' })
  await assert.rejects(write({ ...original, items: [lesson, { ...lesson, credits: 1 }] }), { code: 'INVALID_INPUT' })
  await assert.rejects(write(update(1)), { code: 'STALE_PUBLICATION' })
  await write({ ...update(1), revision: 2 })
  assert.equal((await timetable('a', token)).data.items[1].credits, 1)
})

test('concurrent bad attempts are bounded by trusted actor and by school target', async () => {
  const { call, activate, school } = setup()
  await school.provisionStudent(a)
  const unknown = { studentNumber: '000X', password: 'Invalid-synthetic' }
  const byActor = await Promise.all(Array.from({ length: 12 }, () => call('one', 'loginStudentAccount', unknown)))
  assert.equal(byActor.filter(r => r.error?.code === 'RATE_LIMITED').length, 2)
  const byTarget = await Promise.all(Array.from({ length: 18 }, (_, i) => activate(`wx-${i}`, { ...a, name: '合成错误名' })))
  assert.equal(byTarget.filter(r => r.error?.code === 'RATE_LIMITED').length, 3)
})
