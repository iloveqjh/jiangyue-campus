/* eslint-disable test/no-import-node-test -- Local page captures and actual cleanup through isolated in-memory ports only. */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cleanupRoundInputLimit, cleanupRoundPageLimit, reportMediaCleanupRound } from '../scripts/report-media-cleanup-round.mjs'

const require = createRequire(import.meta.url)
const { createMediaCleanup } = require('../cloudfunctions/communityApi/lib/media/cleanup')
const { createScheduledRun } = require('../cloudfunctions/communityApi/lib/platform/scheduled')
const { createMemoryMediaPorts } = require('../cloudfunctions/communityApi/test-support/media')

const fingerprint = value => createHash('sha256').update(value).digest('hex')
const script = fileURLToPath(new URL('../scripts/report-media-cleanup-round.mjs', import.meta.url))
function capture() {
  const page = (sequence, input, output, counts) => ({ sequence, cursorInHash: input, cursorOutHash: output, report: { scope: 'page', mode: 'dry-run', status: 'completed', counts, outcomes: {}, hasMore: output !== null, stopped: false, reportedAt: 1800000000000 + sequence, policyVersionHash: fingerprint('synthetic-policy') } })
  const middle = fingerprint('synthetic-cursor')
  return { schemaVersion: 1, runRef: fingerprint('synthetic-run'), environmentRef: fingerprint('synthetic-environment'), synthetic: true, pages: [page(1, null, middle, { retained: 1 }), page(2, middle, null, { expired: 1 })] }
}
function fixture(t) {
  const base = mkdtempSync(path.join(tmpdir(), 'nanyue-cleanup-round-'))
  t.after(() => {
    const resolved = realpathSync(base)
    assert.equal(path.dirname(resolved), realpathSync(tmpdir()))
    assert.ok(path.basename(resolved).startsWith('nanyue-cleanup-round-'))
    rmSync(resolved, { recursive: true, force: true })
  })
  let sequence = 0
  return (value, name = `capture-${sequence++}.json`) => {
    const file = path.join(base, name)
    writeFileSync(file, Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value))
    return file
  }
}

test('a whole supplied page chain sums exact current-worker counts without approving deletion or a database snapshot', () => {
  const input = capture()
  const before = structuredClone(input)
  const result = reportMediaCleanupRound(input)
  assert.deepEqual(input, before)
  assert.equal(result.complete, true)
  assert.equal(result.observedAssets, 2)
  assert.equal(result.counts.retained, 1)
  assert.equal(result.counts.expired, 1)
  assert.equal(result.deletionApproved, false)
  assert.equal(result.approval, 'not-approved')
  assert.match(result.notice, /Does not authenticate.*frozen database snapshot/)
  assert.equal(JSON.stringify(result).includes(input.pages[0].cursorOutHash), false)
})

test('the latest terminal page, a missing terminal page and empty history cannot pass as a full round', () => {
  const input = capture()
  const latest = { ...input, pages: [{ ...input.pages[1], sequence: 1 }] }
  for (const value of [latest, { ...input, pages: input.pages.slice(0, 1) }, { ...input, pages: [] }]) {
    const result = reportMediaCleanupRound(value)
    assert.equal(result.complete, false)
    assert.equal(result.status, 'incomplete')
    assert.equal(result.counts, null)
    assert.equal(result.observedAssets, null)
    assert.equal(result.deletionApproved, false)
  }
})

test('replay, page gaps/reordering, cursor cycles, policy drift and stale timestamps remain incomplete', () => {
  const changes = [
    input => input.pages[1].sequence++,
    input => input.pages.reverse(),
    input => input.pages.splice(1, 0, structuredClone(input.pages[0])),
    input => input.pages[1].cursorInHash = fingerprint('missing-page'),
    input => input.pages[1].cursorOutHash = input.pages[1].cursorInHash,
    input => input.pages[0].report.hasMore = false,
    input => input.pages[1].report.policyVersionHash = fingerprint('different-policy'),
    input => delete input.pages[0].report.policyVersionHash,
    input => input.pages[1].report.reportedAt = input.pages[0].report.reportedAt,
    input => delete input.pages[0].report.reportedAt,
  ]
  for (const change of changes) {
    const input = capture()
    change(input)
    const result = reportMediaCleanupRound(input)
    assert.equal(result.complete, false)
    assert.ok(result.issues.length)
    assert.equal(result.counts, null)
  }
})

test('failed/stopped pages, multiple-asset/clamped pages and unsafe counts never manufacture totals', () => {
  for (const patch of [{ status: 'retry' }, { status: 'attention' }, { stopped: true }, { counts: { error: 1 } }, { counts: { retained: 2 } }, { counts: { reference: 1000 } }, { counts: {} }]) {
    const input = capture()
    Object.assign(input.pages[0].report, patch)
    const result = reportMediaCleanupRound(input)
    assert.equal(result.complete, false)
    assert.equal(result.counts, null)
  }
  for (const count of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER]) {
    const input = capture()
    input.pages[0].report.counts.retained = count
    assert.throws(() => reportMediaCleanupRound(input))
  }
})

test('bounded schema refuses raw cursors, unknown private fields, apply/inventory modes and excess pages', () => {
  const changes = [
    input => input.AppSecret = 'synthetic-secret',
    input => input.pages[0].nextCursor = 'synthetic-private-cursor',
    input => input.pages[0].report.assetId = 'synthetic-private-user-asset',
    input => input.pages[0].report.counts.privateUser = 1,
    input => input.pages[0].report.outcomes.done = 1,
    input => input.pages[0].report.mode = 'apply',
    input => input.pages[0].report.mode = 'inventory',
    input => input.pages[0].cursorInHash = 'raw-private-cursor',
    input => input.pages[0].sequence = 0,
    input => input.pages = Array.from({ length: cleanupRoundPageLimit + 1 }).fill(input.pages[0]),
  ]
  for (const change of changes) {
    const input = capture()
    change(input)
    assert.throws(() => reportMediaCleanupRound(input))
  }
})

test('actual cleanup/scheduler through all in-memory pages retains old attached originals and never writes/deletes', async () => {
  const now = 1800000000000
  const ports = createMemoryMediaPorts(() => now)
  const policy = Object.fromEntries(['maxImages', 'maxBytes', 'dailyBytes', 'dailyUploads', 'dailyRequests', 'requestsPerMinute', 'maxEdge', 'maxPixels', 'sessionMs', 'finishLeaseMs', 'reviewMs', 'unattachedMs', 'sourceRetentionMs', 'restoreMs', 'deleteLeaseMs', 'deleteRetryMs', 'deleteAttempts', 'batchSize'].map(key => [key, 1]))
  Object.assign(policy, { version: 'synthetic-policy', mimes: ['image/jpeg'], timeZone: 'Asia/Shanghai' })
  const asset = (id, state) => ({ id, environment: 'isolated', scope: 'community_post', state, createdAt: now - 10 * 365 * 86400000, expiresAt: 0, sourceCleanupAt: 0, keys: { source: `media/isolated/${id}/source`, original: `media/isolated/${id}/original` }, original: { key: `media/isolated/${id}/original` }, cleanup: { source: { done: state === 'attached' } } })
  await ports.store.transact(async (tx) => {
    await tx.putAsset(asset('a-old-attached', 'attached'))
    await tx.putAsset(asset('b-expired-ready', 'ready'))
    await tx.putAsset({ ...asset('c-held', 'ready'), hold: true })
    await tx.putAsset(asset('d-referenced', 'ready'))
    await tx.putPost({ id: 'synthetic-post', mediaAssetIds: ['d-referenced'] })
  })
  const before = ports.store.snapshot()
  let deletes = 0
  ports.objects.deleteVersion = async () => deletes++
  const trusted = new WeakSet()
  const cleanup = createMediaCleanup({ ...ports, environment: 'isolated', policy, capabilities: {}, verifyTrigger: trigger => trusted.has(trigger), stopRequested: () => true, clock: () => now })
  const run = createScheduledRun({ media: { cleanup }, subscriptions: { drain: async () => ({}) }, mode: 'dry-run', trusted })
  const input = { ...capture(), pages: [] }
  let checkpoint = {}
  for (let sequence = 1; sequence <= 10; sequence++) {
    const result = await run(checkpoint)
    input.pages.push({ sequence, cursorInHash: checkpoint.mediaCursor ? fingerprint(checkpoint.mediaCursor) : null, cursorOutHash: result.mediaCursor ? fingerprint(result.mediaCursor) : null, report: { ...result.mediaReport, reportedAt: now + sequence } })
    checkpoint = { mediaCursor: result.mediaCursor }
    if (!result.mediaCursor)
      break
  }
  const result = reportMediaCleanupRound(input)
  assert.equal(result.complete, true, JSON.stringify(result))
  assert.equal(result.pages, 4)
  assert.equal(result.observedAssets, 4)
  assert.equal(result.counts.retained, 1)
  assert.equal(result.counts.expired, 1)
  assert.equal(result.counts.hold, 1)
  assert.equal(result.counts.reference, 1)
  assert.equal(deletes, 0)
  assert.deepEqual(ports.store.snapshot(), before)
  assert.equal(JSON.stringify(input).includes('a-old-attached'), false)
  assert.equal(result.deletionApproved, false)

  // A failed earlier page may advance to a healthy final page. Preserve the
  // whole observation so the latest successful page cannot erase that failure.
  const transact = ports.store.transact
  ports.store.transact = callback => transact(tx => callback({ ...tx, getAsset: (id) => {
    if (id === 'b-expired-ready')
      throw new Error('synthetic uncertain reference read')
    return tx.getAsset(id)
  } }))
  checkpoint = {}
  const partial = { ...input, pages: [] }
  for (let sequence = 1; sequence <= 10; sequence++) {
    const page = await run(checkpoint)
    partial.pages.push({ sequence, cursorInHash: checkpoint.mediaCursor ? fingerprint(checkpoint.mediaCursor) : null, cursorOutHash: page.mediaCursor ? fingerprint(page.mediaCursor) : null, report: { ...page.mediaReport, reportedAt: now + sequence } })
    checkpoint = { mediaCursor: page.mediaCursor }
    if (!page.mediaCursor)
      break
  }
  assert.equal(partial.pages.at(-1).report.status, 'completed')
  assert.equal(partial.pages.at(-1).report.hasMore, false)
  assert.equal(reportMediaCleanupRound(partial).complete, false)
  assert.ok(reportMediaCleanupRound(partial).issues.includes('PAGE_FAILED_OR_STOPPED'))
  assert.equal(reportMediaCleanupRound(partial).counts, null)
  assert.deepEqual(ports.store.snapshot(), before)
  assert.equal(deletes, 0)
})

test('CLI succeeds only for complete local input and leaves bytes intact; incomplete returns a bounded report and failure', (t) => {
  const save = fixture(t)
  const file = save(capture())
  const before = readFileSync(file)
  const complete = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
  assert.equal(complete.status, 0, complete.stderr)
  assert.equal(JSON.parse(complete.stdout).complete, true)
  assert.deepEqual(readFileSync(file), before)
  const partial = capture()
  partial.pages.pop()
  const incomplete = spawnSync(process.execPath, [script, save(partial)], { encoding: 'utf8' })
  assert.equal(incomplete.status, 1)
  assert.equal(JSON.parse(incomplete.stdout).status, 'incomplete')
  assert.equal(JSON.parse(incomplete.stdout).counts, null)
})

test('CLI rejects duplicates, oversized/invalid bytes, private details and excess arguments without echo', (t) => {
  const save = fixture(t)
  const marker = 'synthetic-private-cursor-do-not-print'
  const invalid = capture()
  invalid.pages[0].rawCursor = marker
  const duplicate = JSON.stringify(capture()).replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":2')
  for (const file of [save(invalid, `${marker}.json`), save(duplicate), save(Buffer.from([0xFF])), save(' '.repeat(cleanupRoundInputLimit + 1)), path.join(path.dirname(save(capture())), `${marker}-missing.json`)]) {
    const result = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr.includes(marker), false)
    assert.equal(result.stderr.includes(file), false)
  }
  assert.equal(spawnSync(process.execPath, [script, save(capture()), 'extra'], { encoding: 'utf8' }).status, 1)
})
