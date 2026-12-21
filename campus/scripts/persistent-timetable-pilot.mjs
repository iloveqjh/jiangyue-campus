import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { TextDecoder } from 'node:util'
import { createApi } from '../cloudfunctions/communityApi/lib/api.js'
import { normalizedStudentNumber } from '../cloudfunctions/communityApi/lib/campus-account.js'
import { accounts, createStudentProvisioning, identifier, isEligible, keysFor } from '../cloudfunctions/communityApi/lib/student-records.js'
import { createStudentRosterImport, maxOnlineRosterBytes } from '../cloudfunctions/communityApi/lib/student-roster-import.js'
import academicFixtures from '../src/data/academic-demo-records.json' with { type: 'json' }
import { createLoopbackAccountServer, studentActions } from './loopback-account-server.mjs'
import { openTimetableStore } from './persistent-timetable-store.mjs'
import { externalStudentDirectory } from './student-directory.mjs'
import { createRosterManager, rejectPilot as reject, rosterAccount } from './student-roster-batch.mjs'

const termId = '2026-2027-1'
const academicRecordsAction = 'getMyAcademicRecords'
const students = [
  { name: '试点甲', studentNumber: 'JYFIX001', studentRef: 'fixture-student-a', initialPassword: 'Fixture-A7p9q2m4k6t8' },
  { name: '试点乙', studentNumber: 'JYFIX002', studentRef: 'fixture-student-b', initialPassword: 'Fixture-B8r3n5h7s9v2' },
]
const fixtureRecords = new Map([
  ['fixture-student-a', academicFixtures.a],
  ['fixture-student-b', academicFixtures.b],
])

function report(error) {
  // SQLite and filesystem messages may contain file paths. Only return codes.
  const code = [5, 6].includes(error?.errcode & 255) ? 'DATABASE_BUSY' : error?.code
  const row = Number.isSafeInteger(error?.row) ? ` row=${error.row}` : ''
  process.stdout.write(`ERROR ${/^[A-Z][A-Z0-9_]*$/.test(code ?? '') ? code : 'INVALID_INPUT'}${row}\n`)
}

async function optionalStat(path) {
  try {
    return await lstat(path, { bigint: true })
  }
  catch (error) {
    if (error.code !== 'ENOENT')
      throw error
  }
}

async function storeIn(directory, rosterMode) {
  if (await optionalStat(join(directory, 'owner.json')))
    reject('SEPARATE_PILOT_DIRECTORY_REQUIRED')
  const filename = join(directory, rosterMode ? 'roster-pilot.sqlite' : 'fixture-pilot.sqlite')
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const info = await optionalStat(filename + suffix)
    if (info && (!info.isFile() || info.nlink !== 1n))
      reject('INVALID_FILE')
  }
  return openTimetableStore(filename)
}

async function readBatch(directory, name, maxBytes = 256 * 1024) {
  if (!/^[^/\\:<>"|?*]+\.json$/iu.test(name) || /\p{Cc}/u.test(name) || name.toLowerCase() === 'owner.json')
    reject('INVALID_FILENAME')
  const path = join(directory, name)
  const expected = await lstat(path, { bigint: true })
  if (!expected.isFile() || expected.nlink !== 1n || relative(directory, dirname(await realpath(path))) !== '')
    reject('INVALID_FILE')
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const info = await file.stat({ bigint: true })
    if (!info.isFile() || info.dev !== expected.dev || info.ino !== expected.ino || info.nlink !== 1n)
      reject('INVALID_FILE')
    if (info.size > maxBytes)
      reject('TOO_LARGE')
    const bytes = Buffer.alloc(Number(info.size) + 1)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length)
      if (!bytesRead)
        break
      length += bytesRead
    }
    if (length !== Number(info.size) || (await file.stat({ bigint: true })).mtimeNs !== info.mtimeNs)
      reject('FILE_CHANGED')
    const body = bytes.subarray(0, length)
    return { data: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)), bodyHash: digest(body) }
  }
  finally {
    await file.close()
  }
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function contentDigest(items) {
  const rows = items.map(item => Buffer.from(JSON.stringify(item, Object.keys(item).sort())))
  rows.sort(Buffer.compare)
  return digest(`[${rows.map(row => row.toString()).join(',')}]`)
}

async function configure(db, rosterMode) {
  const lookupKey = await db.transaction((tx) => {
    const saved = tx.get('pilot_config', 'lookup')
    if (saved)
      return saved.key
    if (tx.hasAny(accounts))
      reject('LOOKUP_KEY_MISSING')
    const key = randomBytes(32).toString('hex')
    tx.set('pilot_config', 'lookup', { key })
    return key
  })
  return rosterMode
    ? { schoolId: 'batch-roster-pilot', appId: 'local-batch-roster-pilot', lookupKey }
    : { schoolId: 'fixture-pilot', appId: 'local-fixture-pilot', lookupKey }
}

async function publish(db, pilot, expectedStudentRef, sourceSeq, batch, confirmReduction) {
  const { data, bodyHash } = batch
  if (data?.termId !== termId || !pilot.permitted(data.studentRef) || !Array.isArray(data.items) || data.items.length > 128
    || Object.keys(data).length !== 3) {
    reject('INVALID_INPUT')
  }
  const studentRef = data.studentRef
  if (studentRef !== expectedStudentRef)
    reject('SCOPE_MISMATCH')
  const contentHash = contentDigest(data.items)
  return db.transaction(async (tx) => {
    const account = pilot.locate(tx, studentRef)
    if (!account)
      reject('INVALID_INPUT')
    if (!isEligible(account, Date.now()) || account.termId !== termId)
      reject('ACCESS_DENIED')
    const { grantId } = account
    const scope = JSON.stringify([studentRef, termId, grantId])
    const receiptId = `${scope}:${sourceSeq}`
    const seen = tx.get('pilot_receipts', receiptId)
    if (seen) {
      if (seen.bodyHash !== bodyHash)
        reject('SOURCE_CONFLICT')
      return seen.receipt
    }
    const previous = tx.get('pilot_heads', scope)
    if (previous && sourceSeq <= previous.sourceSeq)
      reject('STALE_SOURCE')
    const changed = previous?.contentHash !== contentHash
    const revision = (previous?.revision ?? 0) + Number(changed)
    // No school clock is supplied. These are local file acceptance times.
    const observedAt = new Date().toISOString()
    const publishedAt = changed ? observedAt : previous.publishedAt
    const receipt = {
      studentRef,
      termId,
      sourceSeq,
      revision,
      contentHash,
      status: changed ? 'published' : 'unchanged',
      operator: 'local-pilot-terminal',
      sourceObservedAt: observedAt,
      sourceExportedAt: observedAt,
      verifiedAt: observedAt,
      publishedAt,
    }
    // The existing school writer runs in this exact SQLite transaction. Its
    // validation, publication, local high-water mark and receipt commit together.
    const school = createStudentProvisioning({ transaction: callback => callback(tx) }, pilot.config)
    await school.publishTimetable({
      studentRef,
      termId,
      grantId,
      confirmReduction,
      publication: { state: 'ready', termId, revision, sourceExportedAt: observedAt, verifiedAt: observedAt, publishedAt, items: data.items },
    })
    tx.set('pilot_heads', scope, receipt)
    tx.set('pilot_receipts', receiptId, { bodyHash, receipt })
    return receipt
  })
}

function serveArguments(args, allowSyntheticAcademics = false) {
  const flagIndex = args.indexOf('--synthetic-academics')
  const syntheticAcademics = flagIndex >= 0
  if (syntheticAcademics) {
    if (!allowSyntheticAcademics)
      reject('USAGE')
    args = args.toSpliced(flagIndex, 1)
  }
  const ephemeral = args.length === 3 && args[0] === '--ports' && args[1] === '0' && args[2] === '0'
  if (args.length && !ephemeral)
    reject('USAGE')
  return { ephemeral, syntheticAcademics }
}

function numberMatches(input, key, accountId) {
  try {
    return key('number', normalizedStudentNumber(input?.studentNumber)) === accountId
  }
  catch {
    return false
  }
}

async function serve(db, config, readJson, roster, refs, { ephemeral, syntheticAcademics }) {
  const servers = []
  const key = keysFor(config)
  const school = createStudentProvisioning(db, config)
  if (!roster) {
    for (const student of students)
      await school.provisionStudent({ ...student, termId, eligibleUntil: Date.now() + 30 * 86400000 })
  }
  const allowed = new Set(refs)
  const locate = roster?.locate ?? ((tx, ref) => rosterAccount(tx, key, ref))
  const permitted = roster
    ? ref => typeof ref === 'string' && /^[\w-]{1,80}$/.test(ref)
    : ref => allowed.has(ref)
  const pilot = { config, locate, permitted }
  const accountIds = await db.transaction(tx => refs.map(ref => locate(tx, ref)?._id))
  if (accountIds.some(id => !id))
    reject('INVALID_INPUT')
  const api = createApi(db, { studentAccounts: config })
  const actions = syntheticAcademics ? [...studentActions, academicRecordsAction] : studentActions
  const numberActions = new Set(['activateStudentAccount', 'loginStudentAccount', 'resetStudentPassword'])
  try {
    for (const [i, ref] of refs.entries()) {
      const actor = `wechat-${ref}`
      const server = createLoopbackAccountServer(actions, async (event) => {
        if (roster && numberActions.has(event.action) && !numberMatches(event.input, key, accountIds[i]))
          return { ok: false, error: { code: 'INVALID_CREDENTIALS', message: '学生信息与本试点入口不匹配。' } }
        if (event.action !== academicRecordsAction)
          return api(event, actor, config.appId)
        // Reuse timetable validation for the same student session, grant and
        // term. Its publication state does not affect the exam or grade fixtures.
        const access = await api({ action: 'getMyTimetable', input: event.input }, actor, config.appId)
        return access.ok ? { ok: true, data: { termId, ...fixtureRecords.get(ref) } } : access
      })
      servers.push(server)
      server.listen(ephemeral ? 0 : 41920 + i, '127.0.0.1')
      await once(server, 'listening')
    }
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false })
    const endpoints = servers.map(s => `http://127.0.0.1:${s.address().port}/campus-account`)
    process.stdout.write(`READY ${endpoints.join(' ')}\n`)
    try {
      for await (const line of lines) {
        if (line === 'quit')
          break
        try {
          if (line.startsWith('revoke ')) {
            const studentRef = line.slice('revoke '.length)
            if (!permitted(studentRef) || !await db.transaction(tx => locate(tx, studentRef)))
              reject('INVALID_INPUT')
            await school.setEligibility({ studentRef, termId, disabled: true })
            process.stdout.write(`REVOKED ${studentRef}\n`)
            continue
          }
          const command = /^(publish|publish-confirmed) (\S+) ([1-9]\d*) (.+)$/.exec(line)
          if (!command || !Number.isSafeInteger(Number(command[3])))
            reject('INVALID_COMMAND')
          const [, action, expectedStudentRef, sequence, filename] = command
          if (!permitted(expectedStudentRef))
            reject('INVALID_INPUT')
          const batch = await readJson(filename)
          const receipt = await publish(db, pilot, expectedStudentRef, Number(sequence), batch, action === 'publish-confirmed')
          process.stdout.write(`RECEIPT ${JSON.stringify(receipt)}\n`)
        }
        catch (error) {
          report(error)
        }
      }
    }
    finally {
      lines.close()
    }
  }
  finally {
    await Promise.all(servers.filter(server => server.listening).map(server => new Promise((resolve) => {
      server.close(resolve)
      // The synthetic restart check keeps both browser pages open. Edge may
      // preconnect without sending a request, which blocks server.close().
      if (syntheticAcademics)
        server.closeAllConnections()
    })))
  }
}

async function run() {
  const [path, command, ...args] = process.argv.slice(2)
  if (!path)
    reject('USAGE')
  const onlineRoster = command === '--online-roster-check' || command === '--online-roster-import'
  const rosterMode = onlineRoster || ['--roster-check', '--roster-import', '--roster-issue', '--roster-serve'].includes(command)
  let refs = students.map(student => student.studentRef)
  let options
  if (!rosterMode) {
    options = serveArguments(command ? [command, ...args] : [])
  }
  else if (command === '--roster-serve') {
    refs = args.slice(0, 2).map(identifier)
    if (refs.length !== 2 || refs[0] === refs[1])
      reject('USAGE')
    options = serveArguments(args.slice(2), true)
    if (options.syntheticAcademics && !refs.every(ref => fixtureRecords.has(ref)))
      reject('INVALID_INPUT')
  }
  else if ((command === '--roster-issue' && args.length < 2) || (command !== '--roster-issue' && args.length !== 1)) {
    reject('USAGE')
  }

  process.umask(0o077)
  const directory = await externalStudentDirectory(path)
  const db = await storeIn(directory, rosterMode)
  const readJson = (name, maxBytes) => readBatch(directory, name, maxBytes)
  try {
    const config = await configure(db, rosterMode)
    const roster = rosterMode ? createRosterManager({ db, config, directory, readJson, termId }) : null
    if (onlineRoster) {
      const apply = command === '--online-roster-import'
      const { data } = await readJson(args[0], maxOnlineRosterBytes)
      const result = await db.transaction(tx => createStudentRosterImport({
        db: { get: tx.get, transaction: callback => callback(tx) },
        config,
        termId,
      })(data, { apply }))
      process.stdout.write(`${apply ? 'ONLINE_ROSTER_IMPORTED' : 'ONLINE_ROSTER_CHECK'} ${JSON.stringify(result)}\n`)
    }
    else if (command === '--roster-check' || command === '--roster-import') {
      const apply = command === '--roster-import'
      const result = await roster.importRoster(args[0], apply)
      process.stdout.write(`${apply ? 'ROSTER_IMPORTED' : 'ROSTER_CHECK'} ${JSON.stringify(result)}\n`)
    }
    else if (command === '--roster-issue') {
      const result = await roster.issue(args[0], args.slice(1))
      process.stdout.write(`ROSTER_ISSUED ${JSON.stringify(result)}\n`)
    }
    else {
      await serve(db, config, readJson, roster, refs, options)
    }
  }
  finally {
    await db.close()
  }
}

run().catch((error) => {
  report(error)
  process.exitCode = 1
})
