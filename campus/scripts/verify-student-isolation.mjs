// This runner creates only synthetic identities, local actors and an in-memory SQLite store.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { createApi } from '../cloudfunctions/communityApi/lib/api.js'
import { accounts, createStudentProvisioning, keysFor } from '../cloudfunctions/communityApi/lib/student-records.js'
import { createStudentRosterImport } from '../cloudfunctions/communityApi/lib/student-roster-import.js'
import { openTimetableStore } from './persistent-timetable-store.mjs'

const total = Number(process.argv[2] || 12)
assert(Number.isInteger(total) && total >= 2 && total <= 5000)
const workers = Math.min(total, 12)
const termId = '2026-2027-1'
const now = () => Date.parse('2026-12-12T02:00:00Z')
const stamp = '2026-11-01T00:00:00Z'
const config = { schoolId: 'synthetic-only', appId: 'wx0000000000000001', lookupKey: randomBytes(32).toString('hex'), now }
const key = keysFor(config)
const db = openTimetableStore(':memory:')
const school = createStudentProvisioning(db, config)
const api = createApi(db, { studentAccounts: config, now })
const students = Array.from({ length: total }, (_, i) => ({
  studentNumber: `SYN${i + 10000}`,
  studentRef: `syn-${i}`,
  name: `合成学生${i % 50}`,
  birthDate: '20080101',
  candidateNumber: null,
  status: 'active',
  eligibleFrom: '2026-09-13T16:00:00.000Z',
  eligibleUntil: '2027-01-24T16:00:00.000Z',
}))
const credentials = students.map(() => randomBytes(20).toString('hex'))
const actor = i => `synthetic-wechat-${i}`
const times = new Map()
async function call(i, action, input, expected = null) {
  const start = performance.now()
  const result = await api({ action, input }, actor(i), config.appId)
  if (expected) {
    assert.equal(result.ok, false)
    assert.equal(result.error.code, expected)
    assert.equal(result.data, undefined)
  }
  else {
    assert.equal(result.ok, true, `${action} ${result.error?.code}`)
  }
  const step = expected ? `${action}Denied` : action
  if (!times.has(step))
    times.set(step, [])
  times.get(step).push(performance.now() - start)
  return result.data
}

async function checkRead(i, sessionToken) {
  const result = await call(i, 'getMyTimetable', { sessionToken, termId })
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].courseCode, `C${i}`)
}

async function prepare() {
  const batch = { schemaVersion: 1, termId, students }
  await db.transaction(async (tx) => {
    const ingest = createStudentRosterImport({ db: { get: tx.get, transaction: work => work(tx) }, config, termId })
    assert.equal((await ingest(batch, { apply: true })).created, total)
    assert.equal((await ingest(batch, { apply: true })).existing, total)
  })
  for (const [i, student] of students.entries()) {
    const { grantId } = await db.readTransaction(tx => tx.get(accounts, key('number', student.studentNumber)))
    await school.publishTimetable({
      studentRef: student.studentRef,
      termId,
      grantId,
      publication: {
        state: 'ready',
        revision: 1,
        termId,
        sourceExportedAt: stamp,
        verifiedAt: stamp,
        publishedAt: stamp,
        items: [{ courseCode: `C${i}`, courseName: '合成课程', weekday: 3, sections: [3, 5], weeks: [1, 3], room: null }],
      },
    })
  }
}

async function parallel(fn, size = total) {
  let next = 0
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < size)
      await fn(next++)
  }))
}

function stats(values) {
  values.sort((a, b) => a - b)
  const percentile = p => Number(values[Math.ceil(values.length * p) - 1].toFixed(2))
  return { count: values.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99) }
}

async function run() {
  const begin = performance.now()
  await prepare()
  const prepared = performance.now()
  const sessions = []
  let completed = 0
  await parallel(async (i) => {
    const { studentNumber, name, birthDate } = students[i]
    sessions[i] = await call(i, 'activateStudentAccount', { studentNumber, name, initialPassword: birthDate, newPassword: credentials[i] })
    if (++completed % 500 === 0)
      process.stderr.write(`activated ${completed}/${total}\n`)
  })
  const activated = performance.now()
  assert.equal(new Set(sessions.map(s => s.bindingId)).size, total)
  assert.equal(new Set(sessions.map(s => s.token)).size, total)
  await parallel(async (i) => {
    const { token, bindingId } = sessions[i]
    await checkRead(i, token)
    await call((i + 1) % total, 'getMyTimetable', { sessionToken: token, termId }, 'BINDING_REQUIRED')
    const current = await call(i, 'restoreStudentWechatSession', {})
    assert.equal(current.bindingId, bindingId)
    assert.notEqual(current.token, token)
    await call(i, 'getMyTimetable', { sessionToken: token, termId }, 'BINDING_REQUIRED')
    await checkRead(i, current.token)
    sessions[i] = current
  })
  const sample = Math.min(50, total)
  await parallel(async (i) => {
    const { studentNumber, studentRef } = students[i]
    const password = randomBytes(20).toString('hex')
    const sessionToken = sessions[i].token
    await call(i, 'changeStudentPassword', { sessionToken, currentPassword: credentials[i], newPassword: password })
    await call(i, 'getMyTimetable', { sessionToken, termId }, 'BINDING_REQUIRED')
    const login = await call(i, 'loginStudentAccount', { studentNumber, password })
    await checkRead(i, login.token)
    await school.setEligibility({ studentRef, termId, disabled: true })
    await call(i, 'getMyTimetable', { sessionToken: login.token, termId }, 'BINDING_REQUIRED')
  }, sample)
  return {
    mode: 'synthetic SQLite memory, local API',
    total,
    workers,
    pool: Number(process.env.UV_THREADPOOL_SIZE || 4),
    prepMs: Math.round(prepared - begin),
    activationMs: Math.round(activated - prepared),
    durationMs: Math.round(performance.now() - begin),
    uniqueBindings: total,
    otherActorDenied: total,
    expiredSessionDenied: total,
    changedAndRevoked: sample,
    steps: Object.fromEntries([...times].map(([name, values]) => [name, stats(values)])),
  }
}

try {
  process.stdout.write(`${JSON.stringify(await run())}\n`)
}
finally {
  await db.close()
}
