const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { userKey } = require('../lib/auth')
const { memoryDb } = require('../test-support/memory-db')

const input = { studentNumber: '00demo0123', password: '虚构平台密码 abc' }

function setup() {
  const db = memoryDb()
  let time = 1_800_000_000_000
  const api = createApi(db, { now: () => time })
  const call = (actor, action, input = {}) => api({ action, input }, actor)
  const get = async (actor, token) => (await call(actor, 'getCampusAccountSession', { token })).data
  function advance(ms) {
    time += ms
  }
  return { db, api, call, get, advance }
}

test('two WeChat users may register the same self-reported number, without creating a school binding or community identity', async () => {
  const { db, api, call, get } = setup()
  const actor = 'synthetic-account-a'
  const other = 'synthetic-account-b'
  assert.equal((await api({ action: 'registerCampusAccount', openid: actor, input }, undefined)).error.code, 'UNAUTHORIZED')
  assert.equal((await call(actor, 'registerCampusAccount', { ...input, verified: true })).error.code, 'INVALID_INPUT')
  const first = await call(actor, 'registerCampusAccount', input)
  const second = await call(other, 'registerCampusAccount', input)
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(first.data.maskedStudentNumber, '00****23')
  assert.match(first.data.token, /^[a-f0-9]{64}$/)
  assert.notEqual(first.data.token, second.data.token)
  assert.deepEqual([...db.collections.keys()], ['campus_accounts'])
  const row = await db.get('campus_accounts', userKey(actor))
  const otherRow = await db.get('campus_accounts', userKey(other))
  assert.notEqual(row.salt, otherRow.salt)
  assert.notEqual(row.passwordHash, otherRow.passwordHash)
  for (const secret of [actor, input.studentNumber.toUpperCase(), input.password, first.data.token])
    assert.equal(JSON.stringify(row).includes(secret), false)
  assert.deepEqual(await get(other, first.data.token), { authenticated: false })
  assert.deepEqual((await api({ action: 'getCampusAccountSession', openid: actor, input: { token: first.data.token } }, other)).data, { authenticated: false })
  assert.equal((await call(other, 'logoutCampusAccount', { token: first.data.token })).ok, true)
  assert.deepEqual(await get(actor, first.data.token), { authenticated: true, expiresAt: first.data.expiresAt, maskedStudentNumber: '00****23' })
  assert.deepEqual(Object.keys(first.data).sort(), ['expiresAt', 'maskedStudentNumber', 'token'])
})

test('registration is exclusive per trusted user, two concurrent registrations cannot replace credentials', async () => {
  const { call } = setup()
  const actor = 'synthetic-contended'
  const contenders = [input, { ...input, password: '另一个虚构平台密码' }]
  const results = await Promise.all(contenders.map(data => call(actor, 'registerCampusAccount', data)))
  const winner = results.findIndex(response => response.ok)
  assert.notEqual(winner, -1)
  assert.equal(results[1 - winner].error.code, 'CAMPUS_ACCOUNT_EXISTS')
  assert.equal((await call(actor, 'loginCampusAccount', contenders[1 - winner])).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call(actor, 'loginCampusAccount', contenders[winner])).ok, true)
})

test('session rotates, stale logout preserves the new session, valid logout revokes, expiry is server enforced', async () => {
  const { call, get, advance } = setup()
  const actor = 'synthetic-session'
  const original = (await call(actor, 'registerCampusAccount', input)).data
  assert.equal((await call(actor, 'loginCampusAccount', { ...input, studentNumber: 'wrong0123' })).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call(actor, 'loginCampusAccount', { ...input, password: `${input.password} ` })).error.code, 'INVALID_CREDENTIALS')
  const next = (await call(actor, 'loginCampusAccount', { ...input, studentNumber: ` ${input.studentNumber.toUpperCase()} ` })).data
  assert.notEqual(next.token, original.token)
  assert.deepEqual(await get(actor, original.token), { authenticated: false })
  await call(actor, 'logoutCampusAccount', { token: original.token })
  assert.equal((await get(actor, next.token)).authenticated, true)
  await call(actor, 'logoutCampusAccount', { token: next.token })
  assert.deepEqual(await get(actor, next.token), { authenticated: false })
  assert.equal((await call(actor, 'logoutCampusAccount', { token: next.token })).ok, true)
  const last = (await call(actor, 'loginCampusAccount', input)).data
  advance(7 * 24 * 60 * 60 * 1000)
  assert.deepEqual(await get(actor, last.token), { authenticated: false })
})

test('attempts are reserved across concurrent requests even for unknown accounts, then expire', async () => {
  const { call, advance } = setup()
  const actor = 'synthetic-budget'
  const results = await Promise.all(Array.from({ length: 12 }, () => call(actor, 'loginCampusAccount', input)))
  assert.equal(results.filter(result => result.error.code === 'INVALID_CREDENTIALS').length, 8)
  assert.equal(results.filter(result => result.error.code === 'RATE_LIMITED').length, 4)
  assert.equal((await call(actor, 'registerCampusAccount', input)).error.code, 'RATE_LIMITED')
  const reset = { studentNumber: input.studentNumber, newPassword: '新的虚构平台密码' }
  assert.equal((await call(actor, 'resetCampusPassword', reset)).error.code, 'RATE_LIMITED')
  assert.equal((await call('synthetic-independent', 'registerCampusAccount', input)).ok, true)
  advance(10 * 60 * 1000)
  assert.equal((await call(actor, 'registerCampusAccount', input)).ok, true)
  const failures = await Promise.all(Array.from({ length: 8 }, () => call(actor, 'loginCampusAccount', { ...input, password: '虚构的不正确平台密码' })))
  assert.equal(failures.filter(result => result.error.code === 'INVALID_CREDENTIALS').length, 7)
  assert.equal(failures.filter(result => result.error.code === 'RATE_LIMITED').length, 1)
})

test('only the original WeChat owner and matching full number can replace the password and invalidate existing sessions', async () => {
  const { call, get, db } = setup()
  const actor = 'synthetic-forgotten'
  const original = (await call(actor, 'registerCampusAccount', input)).data
  const newPassword = '新的虚构平台密码 🔑'
  const reset = { studentNumber: input.studentNumber, newPassword }
  const numberWithSameMask = '00TEST0123'
  const unknown = await call('synthetic-other-wx', 'resetCampusPassword', reset)
  const mismatch = await call(actor, 'resetCampusPassword', { ...reset, studentNumber: numberWithSameMask })
  assert.deepEqual(unknown.error, mismatch.error)
  assert.equal(mismatch.error.code, 'INVALID_CREDENTIALS')
  assert.equal((await get(actor, original.token)).authenticated, true)
  const fresh = await call(actor, 'resetCampusPassword', reset)
  assert.equal(fresh.ok, true)
  assert.notEqual(fresh.data.token, original.token)
  assert.deepEqual(await get(actor, original.token), { authenticated: false })
  assert.equal((await get(actor, fresh.data.token)).authenticated, true)
  assert.equal((await call(actor, 'loginCampusAccount', input)).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await call(actor, 'loginCampusAccount', { ...input, password: newPassword })).ok, true)
  const persisted = JSON.stringify(await db.get('campus_accounts', userKey(actor)))
  for (const secret of [input.studentNumber.toUpperCase(), input.password, newPassword, original.token, fresh.data.token])
    assert.equal(persisted.includes(secret), false)
})

test('invalid field lengths, control characters and unsupported data are rejected before account writes', async () => {
  const { call, db } = setup()
  for (const bad of [
    { ...input, password: '短密码' },
    { ...input, password: '🔑'.repeat(73) },
    { ...input, password: '1234567\n' },
    { ...input, studentNumber: '１２３４' },
    { ...input, studentNumber: 'abc' },
    { ...input, studentNumber: 'Z'.repeat(33) },
    { ...input, schoolPassword: '学校凭证不应被接收' },
  ]) {
    assert.equal((await call('synthetic-input', 'registerCampusAccount', bad)).error.code, 'INVALID_INPUT')
  }
  assert.equal(db.collections.size, 0)
})

test('a login verified just before a password reset cannot publish a stale session after the reset commits', async () => {
  const { db, call, get } = setup()
  const actor = 'synthetic-in-flight-login'
  await call(actor, 'registerCampusAccount', input)
  let announceCommit
  let resumeCommit
  const atCommit = new Promise((resolve) => {
    announceCommit = resolve
  })
  const resetFinished = new Promise((resolve) => {
    resumeCommit = resolve
  })
  let transactionCount = 0
  const delayedLoginApi = createApi({
    ...db,
    async transaction(callback) {
      if (++transactionCount === 2) {
        announceCommit()
        await resetFinished
      }
      return db.transaction(callback)
    },
  }, { now: () => 1_800_000_000_000 })
  const delayedLogin = delayedLoginApi({ action: 'loginCampusAccount', input }, actor)
  await atCommit
  const reset = await call(actor, 'resetCampusPassword', { studentNumber: input.studentNumber, newPassword: '重设后使用的虚构密码' })
  resumeCommit()
  assert.equal(reset.ok, true)
  assert.equal((await delayedLogin).error.code, 'INVALID_CREDENTIALS')
  assert.equal((await get(actor, reset.data.token)).authenticated, true)
})
