/* eslint-disable test/no-import-node-test -- Real production factories through an isolated SDK substitute; never cloud I/O. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { captureMediaCleanupRound } from '../scripts/capture-media-cleanup-round.mjs'
import { prepareMediaCleanupQa } from '../scripts/prepare-media-cleanup-qa.mjs'

const require = createRequire(import.meta.url)
const { createDatabase } = require('../cloudfunctions/communityApi/lib/db')
const { createMediaCleanup } = require('../cloudfunctions/communityApi/lib/media/cleanup')
const { createMediaStore } = require('../cloudfunctions/communityApi/lib/media/store')
const { createScheduledRun } = require('../cloudfunctions/communityApi/lib/platform/scheduled')
const { createInternalWorker } = require('../cloudfunctions/communityApi/lib/platform/worker')
const { hash } = require('../cloudfunctions/communityApi/lib/validation')
const { authorizationHash, createCleanupQaHandler, fixtureRows, tables } = require('../tools/media-cleanup-qa/handler.cjs')

function fixture(overrides = {}) {
  let time = 1800000000000
  const authorization = 'a'.repeat(64)
  const config = { environment: 'synthetic-env', functionName: 'communityMediaCleanupQa123456789abc', prefix: 'qa_media_123456789abc_', sourceCommit: '1'.repeat(40), issuedAt: time, expiresAt: time + 1800000, ...overrides.config }
  config.tokenHash = authorizationHash(config, authorization)
  const data = new Map(tables.map(name => [config.prefix + name, new Map()]))
  data.set('media_assets', new Map([['sentinel', { _id: 'sentinel', secret: 'synthetic-protected-row' }]]))
  data.set('posts', new Map([['sentinel', { _id: 'sentinel', secret: 'synthetic-protected-row' }]]))
  data.set('requests', new Map())
  const calls = []
  let queue = Promise.resolve()
  let hook
  let afterCommit
  const match = (row, value) => typeof value === 'function' ? value(row) : Object.entries(value).every(([key, expected]) => typeof expected === 'function' ? expected(row[key]) : row[key] === expected)
  const command = { gt: min => value => value > min, and: values => row => values.every(value => match(row, value)) }
  function collection(name) {
    assert.ok(tables.some(table => name === config.prefix + table), 'all real SDK calls must be to the exact three QA collections')
    const table = data.get(name)
    function operation(method, id) {
      calls.push({ name, method, id })
      hook?.({ name, method, id })
    }
    function query(filter = {}, limit = 100, direction = 'asc') {
      return {
        where: value => query(value, limit, direction),
        orderBy: (_, value) => query(filter, limit, value),
        limit: value => query(filter, value, direction),
        async get() {
          operation('scan')
          return { data: structuredClone([...table.values()].filter(row => match(row, filter)).sort((a, b) => (a._id < b._id ? -1 : 1) * (direction === 'asc' ? 1 : -1)).slice(0, limit)) }
        },
        doc(id) {
          return {
            async get() {
              operation('get', id)
              return { data: structuredClone(table.get(id) ?? []) }
            },
            async set({ data: row }) {
              operation('set', id)
              table.set(id, structuredClone({ ...row, _id: id }))
              return {}
            },
            async remove() {
              operation('remove', id)
              table.delete(id)
              return {}
            },
          }
        },
      }
    }
    return query()
  }
  const rawDb = { command, collection, runTransaction(callback) {
    const task = queue.then(async () => {
      const snapshot = structuredClone(data)
      let result
      try {
        result = await callback({ collection })
      }
      catch (error) {
        for (const [name, rows] of snapshot) {
          const target = data.get(name)
          target.clear()
          for (const [id, row] of rows) target.set(id, row)
        }
        ;
        throw error
      }
      afterCommit?.()
      return result
    })
    queue = task.catch(() => {})
    return task
  } }
  const context = { namespace: config.environment, function_name: config.functionName, request_id: 'synthetic-management-request', ...overrides.context }
  const args = { rawDb, createDatabase, createMediaStore, createMediaCleanup, createScheduledRun, createInternalWorker, hash, getWXContext: () => ({ ENV: config.environment, ...overrides.wx }), config, clock: () => time, ...overrides.factories }
  const handler = createCleanupQaHandler(args)
  const call = (scenario, extra = {}) => handler({ scenario, authorization, ...extra }, context)
  return { call, handler, config, data, calls, context, authorization, setTime: value => (time = value), hook: value => (hook = value), afterCommit: value => (afterCommit = value), regenerate: extra => createCleanupQaHandler({ ...args, ...extra }) }
}

test('complete controlled capture uses actual DB/store/cleanup/scheduled/worker factories, preserves four fixtures, and removes only tagged synthetic rows', async () => {
  const f = fixture()
  assert.equal((await f.call('health')).databaseOperations, 0)
  assert.equal((await f.call('seed')).code, 'QA_SEEDED')
  const before = structuredClone([f.data.get(`${f.config.prefix}media_assets`), f.data.get(`${f.config.prefix}posts`)])
  const oldAttached = before[0].get(`${f.config.prefix}a_attached`)
  assert.equal(oldAttached.state, 'attached')
  assert.equal(oldAttached.createdAt, f.config.issuedAt - 10 * 365 * 86400000)
  const attachedPost = before[1].get(oldAttached.lastPostId)
  assert.ok(attachedPost.mediaAssetIds.includes(oldAttached.id), 'ten-year-old attached image must have an actual synthetic post reference')
  assert.ok(attachedPost.mediaAssetIds.includes(`${f.config.prefix}d_referenced`))
  const callsBefore = f.calls.length
  const result = await captureMediaCleanupRound({ nextPage: sequence => f.call('next', { sequence }) })
  assert.equal(result.complete, true, JSON.stringify(result))
  assert.equal(result.report.pages, 5, 'the real DB scan requires an additional empty terminal page at limit=1')
  assert.equal(result.report.observedAssets, 4)
  assert.deepEqual(Object.fromEntries(Object.entries(result.report.counts).filter(([, value]) => value > 0)), { hold: 1, reference: 1, retained: 1, expired: 1 })
  assert.equal(result.fixtureBytesUnchanged, true)
  assert.equal(result.cloudProvenanceVerified, false)
  assert.equal(result.deletionApproved, false)
  assert.deepEqual([f.data.get(`${f.config.prefix}media_assets`), f.data.get(`${f.config.prefix}posts`)], before)
  assert.equal(f.calls.slice(callsBefore).filter(row => row.method === 'set' && !row.name.endsWith('requests')).length, 0)
  const job = [...f.data.get(`${f.config.prefix}requests`).values()].find(row => row.kind === 'internal_worker')
  assert.deepEqual(job.checkpoint, {})
  assert.equal(job.lastMediaReport.hasMore, false)
  assert.equal(job.lastMediaReport.reportedAt, result.capture.pages.at(-1).report.reportedAt)
  for (const id of fixtureRows(f.config).media_assets.map(row => row.id)) assert.equal(JSON.stringify(result).includes(id), false)
  assert.equal(JSON.stringify(result).includes(f.authorization), false)
  assert.equal((await f.call('cleanup')).code, 'QA_SYNTHETIC_ROWS_REMOVED')
  for (const table of tables) assert.equal(f.data.get(f.config.prefix + table).size, 0)
  assert.equal(f.data.get('media_assets').get('sentinel').secret, 'synthetic-protected-row')
  assert.equal(f.data.get('posts').size, 1)
})

test('wrong management identity, ticket, context, TTL and arbitrary fields fail before any SDK calls', async () => {
  for (const override of [{ wx: { OPENID: 'user' } }, { wx: { APPID: 'wx0000000000000001' } }, { wx: { SOURCE: 'http' } }, { wx: { ENV: 'another-env' } }, { context: { namespace: 'another-env' } }, { context: { request_id: '' } }, { context: { function_name: 'other' } }, { config: { expiresAt: 1800001800001 } }]) {
    const f = fixture(override)
    assert.equal((await f.call('seed')).ok, false)
    assert.equal(f.calls.length, 0)
  }
  for (const extra of [{ authorization: 'b'.repeat(64) }, { action: 'apply' }, { sequence: 1 }, { scenario: 'apply' }, { cursor: 'raw-id' }]) {
    const f = fixture()
    assert.equal((await f.call('seed', extra)).ok, false)
    assert.equal(f.calls.length, 0)
  }
  const expired = fixture()
  expired.setTime(expired.config.expiresAt)
  assert.equal((await expired.call('seed')).ok, false)
  assert.equal(expired.calls.length, 0)
})

test('ticket binding covers function, environment, prefix, source commit and exact TTL', async () => {
  const f = fixture()
  for (const config of [{ prefix: 'qa_media_abcdefabcdef_' }, { sourceCommit: '2'.repeat(40) }, { issuedAt: f.config.issuedAt - 1 }, { expiresAt: f.config.expiresAt - 1 }]) {
    const handler = f.regenerate({ config: { ...f.config, ...config } })
    assert.equal((await handler({ scenario: 'health', authorization: f.authorization }, f.context)).ok, false)
  }
  assert.equal(f.calls.length, 0)
})

test('idempotent response replay does not advance worker and sequence gaps or extra pages are denied', async () => {
  const f = fixture()
  await f.call('seed')
  assert.equal((await f.call('next', { sequence: 2 })).ok, false)
  const first = await f.call('next', { sequence: 1 })
  assert.equal(first.ok, true)
  const writes = f.calls.filter(row => row.method === 'set').length
  assert.deepEqual((await f.call('next', { sequence: 1 })).receipt, first.receipt)
  assert.equal(f.calls.filter(row => row.method === 'set').length, writes)
  assert.equal((await f.call('next', { sequence: 6 })).ok, false)
})

test('lost outer commit recovers the already persisted worker checkpoint without a second cleanup invocation', async () => {
  const f = fixture()
  await f.call('seed')
  let lost = false
  f.hook(({ method, id }) => {
    const job = [...f.data.get(`${f.config.prefix}requests`).values()].find(row => row.kind === 'internal_worker')
    if (!lost && method === 'set' && id === `${f.config.prefix}control` && job?.leaseUntil === 0) {
      lost = true
      throw new Error('synthetic lost outer response')
    }
  })
  assert.equal((await f.call('next', { sequence: 1 })).ok, false)
  const workerWrites = f.calls.filter(row => row.method === 'set' && row.id.startsWith('internal_worker_')).length
  f.setTime(f.config.issuedAt + 60001)
  const page = await f.call('next', { sequence: 1 })
  assert.equal(page.ok, true)
  assert.equal(page.receipt.cursorInHash, null)
  assert.equal(page.receipt.report.counts.retained, 1)
  assert.equal(f.calls.filter(row => row.method === 'set' && row.id.startsWith('internal_worker_')).length, workerWrites)
})

test('competing next requests cannot claim the same job twice', async () => {
  const f = fixture()
  await f.call('seed')
  const pages = await Promise.all([f.call('next', { sequence: 1 }), f.call('next', { sequence: 1 })])
  assert.ok(pages.some(page => page.ok))
  const writes = f.calls.filter(row => row.method === 'set' && row.id.startsWith('internal_worker_'))
  assert.equal(writes.length, 2, 'exactly one worker claim and completion')
  const replay = await f.call('next', { sequence: 1 })
  assert.equal(replay.ok, true)
  assert.equal(replay.receipt.report.counts.retained, 1)
})

test('unknown or foreign-tag rows prevent seed, capture and cleanup without deleting anything', async () => {
  for (const tagged of [false, true]) {
    const f = fixture()
    await f.call('seed')
    f.data.get(`${f.config.prefix}media_assets`).set('foreign', { _id: 'foreign', ...(tagged && { _qaRun: f.config.prefix }) })
    assert.equal((await f.call('next', { sequence: 1 })).ok, false)
    assert.equal((await f.call('cleanup')).ok, false)
    assert.equal(f.calls.filter(row => row.method === 'remove').length, 0)
  }
  const f = fixture()
  f.data.get(`${f.config.prefix}requests`).set('foreign', { _id: 'foreign' })
  assert.equal((await f.call('seed')).ok, false)
  assert.equal(f.calls.filter(row => row.method === 'set').length, 0)
  const late = fixture()
  await late.call('seed')
  late.data.get(`${late.config.prefix}requests`).set('foreign', { _id: 'foreign', _qaRun: late.config.prefix })
  assert.equal((await late.call('next', { sequence: 1 })).ok, false)
  assert.equal((await late.call('cleanup')).ok, false)
})

test('mutated synthetic bytes, active worker leases and SDK failures cannot report complete', async () => {
  const changed = fixture()
  await changed.call('seed')
  changed.data.get(`${changed.config.prefix}posts`).values().next().value.visibility = 'hidden'
  assert.equal((await changed.call('next', { sequence: 1 })).ok, false)
  const f = fixture()
  await f.call('seed')
  await f.call('next', { sequence: 1 })
  const job = [...f.data.get(`${f.config.prefix}requests`).values()].find(row => row.kind === 'internal_worker')
  job.leaseUntil = f.config.issuedAt + 120000
  assert.equal((await f.call('cleanup')).ok, false)
  const broken = fixture()
  broken.hook(() => {
    throw new Error('synthetic-secret-error')
  })
  const result = await broken.call('seed')
  assert.equal(result.ok, false)
  assert.equal(JSON.stringify(result).includes('synthetic-secret-error'), false)
})

test('failure in an earlier actual cleanup page survives a healthy terminal page', async () => {
  const f = fixture()
  await f.call('seed')
  let failed = false
  f.hook(({ method, id }) => {
    // Preflight checks use scan; fail only the actual transactional asset read.
    if (!failed && method === 'get' && id === `${f.config.prefix}b_expired`) {
      failed = true
      throw new Error('synthetic uncertain read')
    }
  })
  const result = await captureMediaCleanupRound({ nextPage: sequence => f.call('next', { sequence }) })
  assert.equal(result.complete, false)
  assert.equal(result.capture.pages.at(-1).report.status, 'completed')
  assert.equal(result.report.counts, null)
  assert.ok(result.report.issues.includes('PAGE_FAILED_OR_STOPPED'))
})

test('no application feature factory, storage or subscription capability is required; clocks expiring mid-I/O fail closed', async () => {
  const f = fixture()
  f.hook(() => f.setTime(f.config.expiresAt))
  const result = await f.call('seed')
  assert.equal(result.ok, false)
  assert.equal(f.calls.filter(row => row.method === 'set').length, 0)
  assert.throws(() => prepareMediaCleanupQa('synthetic-env', '/missing'), /TRUSTED_PACKAGE/)
})

test('a receipt committed at ticket expiry is retained as ambiguous evidence but never returned as success', async () => {
  const f = fixture()
  await f.call('seed')
  let committed = false
  f.afterCommit(() => {
    const control = f.data.get(`${f.config.prefix}requests`).get(`${f.config.prefix}control`)
    if (control?.sequence === 1) {
      committed = true
      f.setTime(f.config.expiresAt)
    }
  })
  const result = await f.call('next', { sequence: 1 })
  assert.equal(committed, true)
  assert.equal(f.data.get(`${f.config.prefix}requests`).get(`${f.config.prefix}control`).receipts.length, 1, 'already committed cloud transaction cannot be undone by an expired response guard')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'QA_INCOMPLETE_OR_REJECTED')
  assert.equal(Object.hasOwn(result, 'receipt'), false)
  assert.equal(result.deletionApproved, false)
})

test('offline preparation binds committed handler, Git source and every dependency byte; raw ticket stays outside package', (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'cleanup-qa-prepare-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const repository = path.join(base, 'repository')
  const source = path.join(repository, 'cloudfunctions/communityApi')
  const candidate = path.join(base, 'candidate')
  mkdirSync(source, { recursive: true })
  mkdirSync(candidate)
  const root = fileURLToPath(new URL('../', import.meta.url))
  for (const entry of ['index.js', 'worker.js', 'media-webhook.js', 'config.json', 'package.json', 'package-lock.json', 'lib', 'vendor']) {
    cpSync(path.join(root, 'cloudfunctions/communityApi', entry), path.join(source, entry), { recursive: true })
    cpSync(path.join(source, entry), path.join(candidate, entry), { recursive: true })
  }
  const put = (file, value) => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, value)
  }
  const handler = readFileSync(path.join(root, 'tools/media-cleanup-qa/handler.cjs'))
  put(path.join(repository, 'tools/media-cleanup-qa/handler.cjs'), handler)
  put(path.join(repository, '.gitignore'), 'output/same-env-ab.local/\n')
  const git = args => execFileSync('git', ['-C', repository, '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'user.name=Synthetic QA', '-c', 'user.email=synthetic@example.invalid', ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
  git(['init', '-q'])
  git(['add', '.'])
  git(['commit', '-qm', 'synthetic package fixture'])
  const sourceCommit = git(['rev-parse', 'HEAD']).toString().trim()
  const product = JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8'))
  const setter = JSON.parse(readFileSync(path.join(source, 'vendor/lodash-set/package.json'), 'utf8'))
  const versions = { ...product.dependencies, '@cloudbase/node-sdk': '0.0.0', '@cloudbase/database': '0.0.0', 'axios': product.overrides['@cloudbase/node-sdk'].axios, 'lodash.unset': product.overrides['@cloudbase/database']['lodash.unset'], 'lodash.set': setter.version, 'lodash': setter.dependencies.lodash }
  const marker = path.join(base, 'NEVER-EXECUTE')
  for (const [name, version] of Object.entries(versions)) {
    put(path.join(candidate, 'node_modules', name, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }))
    put(path.join(candidate, 'node_modules', name, 'index.js'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'must not execute')`)
  }
  const digest = value => createHash('sha256').update(value).digest('hex')
  function files(directory, prefix = '') {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(path.join(directory, entry.name), `${prefix}${entry.name}/`) : [{ path: prefix + entry.name, sha256: digest(readFileSync(path.join(directory, entry.name))) }]).sort((a, b) => a.path.localeCompare(b.path))
  }
  const manifest = `${JSON.stringify(files(candidate))}\n`
  const manifestPath = path.join(base, 'trusted-manifest.json')
  writeFileSync(manifestPath, manifest)
  const settings = { repository, sourceCommit, manifestPath, manifestSha256: digest(manifest), clock: () => 1800000000000 }
  const result = prepareMediaCleanupQa('synthetic-env', candidate, settings)
  assert.equal(result.approval, 'not-approved')
  assert.equal(result.deployed, false)
  assert.deepEqual(readFileSync(path.join(result.directory, 'cleanup-handler.cjs')), handler)
  const token = JSON.parse(readFileSync(path.join(result.run, 'operator-secret.json'), 'utf8')).authorization
  for (const row of files(result.directory)) assert.equal(readFileSync(path.join(result.directory, row.path), 'utf8').includes(token), false)
  assert.equal(existsSync(marker), false)
  const plan = JSON.parse(readFileSync(result.planPath, 'utf8'))
  assert.deepEqual(plan.resources.map(row => row.logical), tables)
  assert.deepEqual(plan.requiredServerEnvironmentVariables, [])
  assert.equal(plan.function.clientInvoke, false)
  assert.deepEqual(plan.function.triggers, [])
  assert.equal(plan.sourceCommit, sourceCommit)
  writeFileSync(path.join(candidate, 'node_modules/wx-server-sdk/index.js'), 'tampered')
  assert.throws(() => prepareMediaCleanupQa('synthetic-env', candidate, settings), /FULLY_VERIFIED/)
  assert.equal(existsSync(marker), false)
})
