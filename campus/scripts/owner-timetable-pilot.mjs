import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { TextDecoder } from 'node:util'
import { createApi } from '../cloudfunctions/communityApi/lib/api.js'
import { createStudentProvisioning } from '../cloudfunctions/communityApi/lib/student-records.js'
import { memoryDb } from '../cloudfunctions/communityApi/test-support/memory-db.js'
import { createLoopbackAccountServer, studentActions } from './loopback-account-server.mjs'
import { externalStudentDirectory } from './student-directory.mjs'

function reject(code) {
  throw Object.assign(new Error(code), { code })
}

function report(error) {
  // Native FS/JSON errors can contain a full path or source text.
  const code = /^[A-Z][A-Z0-9_]*$/.test(error?.code ?? '') ? error.code : 'INVALID_INPUT'
  process.stdout.write(`ERROR ${code}\n`)
}

async function readLocalJson(directory, name, maxBytes) {
  if (!/^[^/\\:<>"|?*]+\.json$/iu.test(name) || /\p{Cc}/u.test(name))
    reject('INVALID_FILENAME')
  const file = join(directory, name)
  const expected = await lstat(file, { bigint: true })
  if (!expected.isFile() || expected.nlink !== 1n || relative(directory, dirname(await realpath(file))) !== '')
    reject('INVALID_FILE')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const actual = await handle.stat({ bigint: true })
    if (!actual.isFile() || actual.ino !== expected.ino || actual.dev !== expected.dev || actual.nlink !== 1n)
      reject('INVALID_FILE')
    if (actual.size > maxBytes)
      reject('TOO_LARGE')
    const buffer = Buffer.alloc(Number(actual.size) + 1)
    let used = 0
    while (used < buffer.length) {
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used)
      if (!bytesRead)
        break
      used += bytesRead
    }
    if (used !== Number(actual.size))
      reject('FILE_CHANGED')
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, used)))
  }
  finally {
    await handle.close()
  }
}

async function run() {
  const args = process.argv.slice(2)
  const ephemeral = args.length === 3 && args[1] === '--port' && args[2] === '0'
  if (args.length !== 1 && !ephemeral)
    reject('USAGE')
  const directory = await externalStudentDirectory(args[0])
  const owner = await readLocalJson(directory, 'owner.json', 8192)
  const fields = ['name', 'studentNumber', 'studentRef', 'termId', 'initialPassword', 'eligibleUntil']
  if (!owner || typeof owner !== 'object' || fields.length !== Object.keys(owner).length || !fields.every(k => Object.hasOwn(owner, k))
    || typeof owner.initialPassword !== 'string') {
    reject('INVALID_OWNER')
  }
  if (typeof owner.eligibleUntil === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(owner.eligibleUntil)
    const civilTime = match && `${match[1]}${match[2] ?? '.000'}Z`
    if (!civilTime || !Number.isFinite(Date.parse(civilTime)) || new Date(civilTime).toISOString() !== civilTime)
      reject('INVALID_OWNER')
    owner.eligibleUntil = Date.parse(owner.eligibleUntil)
  }
  const db = memoryDb()
  const config = { schoolId: 'owner-pilot', appId: 'local-owner-pilot', lookupKey: randomBytes(32).toString('hex') }
  const school = createStudentProvisioning(db, config)
  const { grantId } = await school.provisionStudent(owner)
  const { studentRef, termId } = owner
  delete owner.initialPassword
  const api = createApi(db, { studentAccounts: config })
  const server = createLoopbackAccountServer(studentActions, event => api(event, 'local-owner', config.appId))
  const port = ephemeral ? 0 : 41792
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false })
  process.stdout.write(`READY http://127.0.0.1:${server.address().port}/campus-account\n`)
  try {
    for await (const line of lines) {
      if (line === 'quit')
        break
      try {
        if (line === 'revoke') {
          await school.setEligibility({ studentRef, termId, disabled: true })
          process.stdout.write('REVOKED\n')
          continue
        }
        const command = /^(publish|publish-confirmed) (.+)$/.exec(line)
        if (!command || command[2].toLowerCase() === 'owner.json')
          reject('INVALID_COMMAND')
        const publication = await readLocalJson(directory, command[2], 256 * 1024)
        const { revision } = await school.publishTimetable({
          studentRef,
          termId,
          grantId,
          publication,
          confirmReduction: command[1] === 'publish-confirmed',
        })
        process.stdout.write(`PUBLISHED r${revision}\n`)
      }
      catch (error) {
        report(error)
      }
    }
  }
  finally {
    lines.close()
    server.close()
    server.closeAllConnections()
  }
}

run().catch((error) => {
  report(error)
  process.exitCode = 1
})
