import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs, TextDecoder } from 'node:util'
import { createApi } from '../../campus/cloudfunctions/communityApi/lib/api.js'
import { createStudentProvisioning } from '../../campus/cloudfunctions/communityApi/lib/student-records.js'
import { openTimetableStore } from '../../campus/scripts/persistent-timetable-store.mjs'
import { createRosterManager } from '../../campus/scripts/student-roster-batch.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const workspace = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
const decoder = new TextDecoder('utf-8', { fatal: true })

function requireThat(condition, code) {
  if (!condition)
    throw Object.assign(new Error(code), { code })
}

function privatePath(path) {
  const location = relative(workspace, path)
  requireThat(location === '..' || location.startsWith(`..${sep}`) || isAbsolute(location), 'PRIVATE_FILES_REQUIRED')
}

async function readJsonFile(filename, maxBytes) {
  const info = await lstat(filename, { bigint: true })
  requireThat(info.isFile() && info.nlink === 1n && info.size <= BigInt(maxBytes), 'INVALID_SOURCE_FILE')
  const file = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await file.stat({ bigint: true })
    requireThat(opened.dev === info.dev && opened.ino === info.ino && opened.nlink === 1n, 'SOURCE_FILE_CHANGED')
    const raw = Buffer.alloc(Number(info.size) + 1)
    let offset = 0
    while (offset < raw.length) {
      const { bytesRead } = await file.read(raw, offset, raw.length - offset)
      if (!bytesRead)
        break
      offset += bytesRead
    }
    requireThat(offset === Number(info.size) && (await file.stat({ bigint: true })).mtimeNs === info.mtimeNs, 'SOURCE_FILE_CHANGED')
    const contents = raw.subarray(0, offset)
    return { data: JSON.parse(decoder.decode(contents)), bodyHash: sha256(contents) }
  }
  finally {
    await file.close()
  }
}

function hasKeys(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field))
}

async function verifyInputs(options) {
  const [intakePath, approvalPath, rosterPath, timetableDirectory] = await Promise.all(
    ['intake', 'handoff-receipt', 'approved-roster', 'handoff-dir'].map(key => realpath(options[key])),
  )
  for (const path of [intakePath, approvalPath, rosterPath, timetableDirectory])
    privatePath(path)
  const [intakeFile, approvalFile, rosterFile] = await Promise.all([
    readJsonFile(intakePath, 4 * 1024 * 1024),
    readJsonFile(approvalPath, 4 * 1024 * 1024),
    readJsonFile(rosterPath, 16 * 1024 * 1024),
  ])
  const intake = intakeFile.data
  const approval = approvalFile.data
  const roster = rosterFile.data
  const termId = intake?.termId
  const preview = intake?.preview
  const count = preview?.summary?.rosterStudents
  requireThat(intake?.status === 'READY_FOR_LOCAL_REHEARSAL' && typeof termId === 'string' && /^[0-9]{4}-[0-9]{4}-[0-9]$/.test(termId)
    && preview?.status === 'PREVIEW' && preview.termId === termId && preview.scheduleScopeVerified === true
    && hasKeys(preview.issues, []) && hasKeys(preview.handoffIssues, [])
    && Number.isSafeInteger(count) && count >= 2 && count <= 30000
    && preview.summary.mappedStudents === count && preview.summary.candidateHandoffs === count
    && hasKeys(intake.approvedRosterStatusCounts, ['active']) && intake.approvedRosterStatusCounts.active === count
    && intake.missingMembershipRows === 0 && Array.isArray(intake.refused) && intake.refused.length === 0, 'INTAKE_NOT_READY')
  requireThat(validDigest(intake.sourceSha256?.approvedRoster) && intake.sourceSha256.approvedRoster === rosterFile.bodyHash, 'APPROVED_ROSTER_DIGEST_MISMATCH')
  requireThat(approval?.status === 'HANDOFF_READY' && approval.termId === termId && validDigest(preview.previewId)
    && approval.previewId === preview.previewId && validDigest(intake.handoffSetSha256)
    && approval.handoffSetSha256 === intake.handoffSetSha256
    && isDeepStrictEqual(approval.summary, preview.summary), 'HANDOFF_APPROVAL_MISMATCH')
  requireThat(hasKeys(roster, ['schemaVersion', 'termId', 'students']) && roster.schemaVersion === 1
    && roster.termId === termId && Array.isArray(roster.students) && roster.students.length === count, 'APPROVED_ROSTER_COUNT_MISMATCH')
  const expectedFiles = new Set()
  const now = Date.now()
  for (const student of roster.students) {
    const ref = student?.studentRef
    requireThat(typeof ref === 'string' && /^[a-z0-9_-]{1,80}$/i.test(ref)
      && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(ref) && !expectedFiles.has(`${ref.toLowerCase()}.json`), 'INVALID_STUDENT_REFERENCE')
    requireThat(student.status === 'active' && Date.parse(student.eligibleFrom) <= now
      && Date.parse(student.eligibleUntil) > now, 'ROSTER_ELIGIBILITY_CHANGED')
    expectedFiles.add(`${ref.toLowerCase()}.json`)
  }
  const entries = await readdir(timetableDirectory, { withFileTypes: true })
  requireThat(entries.length === count && entries.every(entry => entry.isFile() && expectedFiles.has(entry.name.toLowerCase())), 'HANDOFF_DIRECTORY_MISMATCH')
  const courseLists = new Map()
  const fileDigests = []
  const students = roster.students.toSorted((a, b) => a.studentRef < b.studentRef ? -1 : Number(a.studentRef > b.studentRef))
  const fileNames = new Set(entries.map(entry => entry.name))
  for (const { studentRef } of students) {
    const filename = `${studentRef}.json`
    requireThat(fileNames.has(filename), 'HANDOFF_DIRECTORY_MISMATCH')
    const { data, bodyHash } = await readJsonFile(join(timetableDirectory, filename), 65537)
    requireThat(hasKeys(data, ['studentRef', 'termId', 'items']) && data.studentRef === studentRef && data.termId === termId
      && Array.isArray(data.items) && data.items.length >= 1 && data.items.length <= 128, 'HANDOFF_STUDENT_OR_TERM_MISMATCH')
    fileDigests.push([filename, bodyHash])
    courseLists.set(studentRef, data.items)
  }
  // Compare complete names so a short ref and a ref containing '-' sort correctly.
  fileDigests.sort(([a], [b]) => a < b ? -1 : Number(a > b))
  requireThat(sha256(JSON.stringify(fileDigests)) === intake.handoffSetSha256, 'HANDOFF_FILE_DIGEST_MISMATCH')
  return { termId, rosterFile, courseLists, previewId: preview.previewId, handoffSetSha256: intake.handoffSetSha256 }
}

function readDenied(result) {
  return result?.ok === false && result.error?.code === 'BINDING_REQUIRED' && !Object.hasOwn(result, 'data')
}

function validNewSession(result, tokens) {
  const token = result?.data?.token
  return result?.ok === true && typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) && !tokens.has(token)
}

async function rehearse(input, result, interrupted) {
  const tempRoot = await realpath(tmpdir())
  const directory = await mkdtemp(join(tempRoot, 'jy-academic-rehearsal-'))
  let db
  try {
    db = openTimetableStore(join(directory, 'rehearsal.sqlite'))
    const { termId, rosterFile, courseLists } = input
    const students = rosterFile.data.students
    const rosterName = 'approved-roster.json'
    const readJson = (name, maxBytes = 1024 * 1024) => name === rosterName
      ? Promise.resolve(rosterFile)
      : readJsonFile(join(directory, name), maxBytes)
    const config = { schoolId: 'local-rehearsal', appId: 'local-rehearsal-app', lookupKey: randomBytes(32).toString('hex') }
    const roster = createRosterManager({ db, config, directory, readJson, termId })
    const school = createStudentProvisioning(db, config)
    const api = createApi(db, { studentAccounts: config })
    const call = (actor, action, payload) => api({ action, input: payload }, actor, config.appId)
    const counts = { students: students.length, imported: 0, published: 0, initialPasswords: 0, signedIn: 0, verifiedTimetables: 0, verifiedLessons: 0 }
    result.counts = counts
    result.phase = 'import'
    const imported = await roster.importRoster(rosterName, true)
    requireThat(imported.created === students.length && imported.existing === 0, 'ROSTER_IMPORT_MISMATCH')
    counts.imported = imported.created
    const replay = await roster.importRoster(rosterName, true)
    requireThat(replay.created === 0 && replay.existing === students.length, 'ROSTER_REPLAY_MISMATCH')
    const grants = await db.transaction(tx => students.map(row => roster.locate(tx, row.studentRef).grantId))
    const stamp = new Date().toISOString()
    const publication = studentRef => ({
      state: 'ready', termId, revision: 1, sourceExportedAt: stamp, verifiedAt: stamp, publishedAt: stamp, items: courseLists.get(studentRef),
    })
    result.phase = 'publish'
    for (const [index, { studentRef }] of students.entries()) {
      requireThat(!interrupted(), 'INTERRUPTED')
      const published = await school.publishTimetable({ studentRef, termId, grantId: grants[index], publication: publication(studentRef) })
      requireThat(published.revision === 1, 'PUBLICATION_MISMATCH')
      counts.published++
    }
    result.phase = 'login-and-own-timetable'
    const sessions = []
    const tokens = new Set()
    for (let offset = 0; offset < students.length; offset += 16) {
      requireThat(!interrupted(), 'INTERRUPTED')
      const group = students.slice(offset, offset + 16)
      const delivery = await roster.issue(`rehearsal-${offset}`, group.map(row => row.studentRef))
      const { data: packet } = await readJson(delivery.file)
      for (const [index, student] of group.entries()) {
        const { studentRef, studentNumber, name } = student
        const { studentRef: issuedRef, initialPassword: password } = packet.credentials[index]
        requireThat(issuedRef === studentRef, 'INITIAL_CREDENTIAL_MISMATCH')
        counts.initialPasswords++
        const actor = `rehearsal-wx-${offset + index}`
        const login = await call(actor, 'loginStudentAccount', { name, studentNumber, password })
        requireThat(validNewSession(login, tokens), 'SIGN_IN_OR_SESSION_MISMATCH')
        const { token } = login.data
        tokens.add(token)
        counts.signedIn++
        const table = await call(actor, 'getMyTimetable', { termId, sessionToken: token })
        requireThat(table.ok === true && isDeepStrictEqual(table.data, publication(studentRef)), 'OWN_TIMETABLE_MISMATCH')
        counts.verifiedTimetables++
        counts.verifiedLessons += table.data.items.length
        if (sessions.length < 2)
          sessions.push({ actor, studentRef, studentNumber, password, token })
      }
    }
    result.phase = 'isolation'
    const [first, second] = sessions
    const read = (actor, sessionToken) => call(actor, 'getMyTimetable', { termId, sessionToken })
    requireThat(readDenied(await read(second.actor, first.token)) && readDenied(await read(first.actor, second.token)), 'CROSS_ACCOUNT_READ_NOT_DENIED')
    const newPassword = randomBytes(18).toString('base64url')
    const changed = await call(first.actor, 'changeStudentPassword', {
      currentPassword: first.password, newPassword, sessionToken: first.token,
    })
    requireThat(validNewSession(changed, tokens), 'CHANGE_PASSWORD_FAILED')
    tokens.add(changed.data.token)
    requireThat(readDenied(await read(first.actor, first.token)), 'OLD_SESSION_NOT_DENIED')
    const oldLogin = await call(first.actor, 'loginStudentAccount', { studentNumber: first.studentNumber, password: first.password })
    requireThat(oldLogin?.ok === false && oldLogin.error?.code === 'INVALID_CREDENTIALS' && !Object.hasOwn(oldLogin, 'data'), 'OLD_PASSWORD_NOT_DENIED')
    const renewed = await call(first.actor, 'loginStudentAccount', { studentNumber: first.studentNumber, password: newPassword })
    requireThat(validNewSession(renewed, tokens), 'NEW_PASSWORD_SIGN_IN_FAILED')
    requireThat(readDenied(await read(first.actor, changed.data.token)), 'SESSION_ROTATION_FAILED')
    requireThat(isDeepStrictEqual((await read(first.actor, renewed.data.token)).data, publication(first.studentRef)), 'NEW_SESSION_READ_FAILED')
    await school.setEligibility({ studentRef: first.studentRef, termId, disabled: true })
    requireThat(readDenied(await read(first.actor, renewed.data.token)), 'REVOKED_SESSION_NOT_DENIED')
    requireThat(isDeepStrictEqual((await read(second.actor, second.token)).data, publication(second.studentRef)), 'UNAFFECTED_SESSION_READ_FAILED')
    result.isolation = {
      crossAccountDenied: true, passwordChanged: true, oldPasswordDenied: true, newPasswordSignIn: true,
      oldSessionDenied: true, revokedSessionDenied: true, otherAccountUnchanged: true,
    }
  }
  finally {
    try {
      await db?.close()
    }
    finally {
      const scratch = await realpath(directory)
      requireThat(dirname(scratch) === tempRoot && basename(scratch).startsWith('jy-academic-rehearsal-'), 'SCRATCH_DIRECTORY_MISMATCH')
      await rm(scratch, { recursive: true, force: true })
    }
  }
}

async function main() {
  let reportPath
  const result = { status: 'REJECTED', environment: 'local-temporary-sqlite', phase: 'inputs' }
  const start = performance.now()
  let cancelled = false
  const interrupt = () => { cancelled = true }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  try {
    const { values } = parseArgs({ options: {
      intake: { type: 'string' },
      'approved-roster': { type: 'string' },
      'handoff-receipt': { type: 'string' },
      'handoff-dir': { type: 'string' },
      report: { type: 'string' },
    } })
    requireThat(['intake', 'approved-roster', 'handoff-receipt', 'handoff-dir'].every(key => values[key]), 'MISSING_INPUT_OPTION')
    if (values.report) {
      const directory = await realpath(dirname(resolve(values.report)))
      privatePath(directory)
      const candidate = join(directory, basename(values.report))
      requireThat(!await lstat(candidate).catch(error => {
        if (error.code !== 'ENOENT')
          throw error
      }), 'REPORT_ALREADY_EXISTS')
      reportPath = candidate
    }
    const input = await verifyInputs(values)
    Object.assign(result, { status: 'FAILED', phase: 'start', termId: input.termId, previewId: input.previewId, handoffSetSha256: input.handoffSetSha256, approvedRosterSha256: input.rosterFile.bodyHash })
    await rehearse(input, result, () => cancelled)
    Object.assign(result, { status: 'PASSED', phase: 'complete' })
  }
  catch (error) {
    result.code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,60}$/.test(error.code) ? error.code : 'REHEARSAL_ERROR'
    process.exitCode = result.status === 'REJECTED' ? 2 : 1
  }
  finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
  }
  result.wallMs = Math.round(performance.now() - start)
  const receipt = `${JSON.stringify(result, null, 2)}\n`
  if (reportPath)
    await writeFile(reportPath, receipt, { flag: 'wx', mode: 0o600 })
  process.stdout.write(receipt)
}

await main()
