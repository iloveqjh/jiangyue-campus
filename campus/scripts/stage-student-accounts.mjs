// Private local intake only. The school exports, key and SQLite file stay outside the repository.
import { Buffer } from 'node:buffer'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { accounts, isEligible, keysFor, links, onlineActivationScheme } from '../cloudfunctions/communityApi/lib/student-records.js'
import { createStudentRosterImport, maxOnlineRosterBytes } from '../cloudfunctions/communityApi/lib/student-roster-import.js'
import { ACADEMIC_TERM } from '../src/data/academic-schedule.ts'
import { openTimetableStore } from './persistent-timetable-store.mjs'
import { externalStudentDirectory } from './student-directory.mjs'

async function stage() {
  const lookupKey = process.env.JY_LOCAL_ROSTER_KEY
  delete process.env.JY_LOCAL_ROSTER_KEY
  if (!lookupKey || !/^[a-f0-9]{64}$/.test(lookupKey))
    throw new Error('Missing local key')
  const directory = await externalStudentDirectory(process.argv[2])
  const file = join(directory, 'admission-local.sqlite')
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const info = await lstat(file + suffix).catch((e) => {
      if (e.code !== 'ENOENT')
        throw e
    })
    if (info && (!info.isFile() || info.nlink !== 1))
      throw new Error('Invalid private file')
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > maxOnlineRosterBytes)
      throw new Error('Roster too large')
    chunks.push(chunk)
  }
  const { rows, termId } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (termId !== ACADEMIC_TERM.id || !Array.isArray(rows))
    throw new Error('Unexpected term')
  const config = { schoolId: 'local-admission-v2', lookupKey }
  const key = keysFor(config)
  const eligibleFrom = new Date(`${ACADEMIC_TERM.startDate}T00:00:00+08:00`).toISOString()
  const eligibleUntil = new Date(`${ACADEMIC_TERM.winterVacationStartDate}T00:00:00+08:00`).toISOString()
  const students = rows.map(({ studentNumber, name, birthDate }) => ({
    studentNumber,
    name,
    birthDate,
    candidateNumber: null,
    studentRef: key('school-ref', studentNumber),
    status: 'active',
    eligibleFrom,
    eligibleUntil,
  }))
  const batch = { schemaVersion: 1, termId, students }
  const membership = key('local-membership', termId, students.map(row => row.studentRef).sort())
  const db = openTimetableStore(file)
  try {
    const report = await db.transaction(async (tx) => {
      const fingerprint = key('local-intake', termId)
      const prior = tx.get('intake_info', 'v1')
      if (prior ? prior.fingerprint !== fingerprint : tx.hasAny(accounts) || tx.hasAny(links))
        throw new Error('Cannot mix stores')
      if (prior?.membership && prior.membership !== membership)
        throw new Error('Use a fresh store for another cohort')
      const ingest = createStudentRosterImport({ db: { get: tx.get, transaction: work => work(tx) }, config, termId })
      const check = await ingest(batch)
      const result = await ingest(batch, { apply: true })
      const replay = await ingest(batch, { apply: true })
      if (check.created !== result.created || replay.created !== 0 || replay.existing !== students.length)
        throw new Error('Import mismatch')
      let pending = 0
      for (const row of students) {
        const id = key('number', row.studentNumber)
        const account = tx.get(accounts, id)
        const link = tx.get(links, key('ref', row.studentRef))
        if (!account || link?.accountId !== id || account.nameKey !== key('name', row.studentNumber, row.name.normalize('NFC'))
          || !isEligible(account, Date.now()) || account.termId !== termId || account.candidateRecovery) {
          throw new Error('Account mismatch')
        }
        if (!account.password) {
          const proof = account.initial
          if (proof?.scheme !== onlineActivationScheme || proof.expiresAt !== account.eligibleUntil
            || proof.digest !== key(onlineActivationScheme, id, proof.salt, row.birthDate) || account.boundActor || account.session) {
            throw new Error('Incomplete account')
          }
          pending++
        }
      }
      tx.set('intake_info', 'v1', { fingerprint, termId, membership })
      return { termId, eligibleFrom, eligibleUntil, total: result.total, created: result.created, existing: result.existing, replayCreated: replay.created, pending }
    })
    process.stdout.write(`${JSON.stringify(report)}\n`)
  }
  finally {
    await db.close()
  }
}
stage().catch((error) => {
  const code = typeof error.code === 'string' && /^[A-Z_]{2,48}$/.test(error.code) ? error.code : 'INTAKE_FAILED'
  process.stderr.write(`${code}\n`)
  process.exitCode = 1
})
