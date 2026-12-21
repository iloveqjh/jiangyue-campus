/* eslint-disable test/no-import-node-test -- Bounded local synthetic receipts and temporary files only. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { captureMediaCleanupRound } from '../scripts/capture-media-cleanup-round.mjs'

const script = fileURLToPath(new URL('../scripts/capture-media-cleanup-round.mjs', import.meta.url))
const hex = digit => digit.repeat(64)
function replies() {
  const cursors = [null, hex('c'), hex('d'), hex('e'), hex('f'), null]
  const reasons = ['retained', 'expired', 'hold', 'reference']
  return [1, 2, 3, 4, 5].map(sequence => ({ ok: true, code: 'QA_PAGE', synthetic: true, approval: 'not-approved', deletionApproved: false, runRef: hex('a'), environmentRef: hex('b'), sourceCommit: '1'.repeat(40), externalIo: 0, receipt: { sequence, cursorInHash: cursors[sequence - 1], cursorOutHash: cursors[sequence], report: { scope: 'page', mode: 'dry-run', status: 'completed', counts: sequence <= 4 ? { [reasons[sequence - 1]]: 1 } : {}, outcomes: {}, hasMore: sequence < 5, stopped: false, policyVersionHash: hex('9'), reportedAt: 1000 + sequence } }, ...(sequence === 5 && { fixtureBytesUnchanged: true }) }))
}

test('collector preserves strict existing report schema, true terminus and constant run/source identity', async () => {
  const rows = replies()
  const calls = []
  const result = await captureMediaCleanupRound({ nextPage: async (sequence, { signal }) => {
    calls.push(sequence)
    assert.equal(signal.aborted, false)
    return rows[sequence - 1]
  } })
  assert.deepEqual(calls, [1, 2, 3, 4, 5])
  assert.equal(result.complete, true)
  assert.equal(result.report.observedAssets, 4)
  assert.equal(result.scenarioVerified, true)
  assert.equal(result.cloudProvenanceVerified, false)
  assert.equal(result.scheduledTriggerVerified, false)
  assert.equal(result.deletionApproved, false)
  assert.equal(result.approval, 'not-approved')
})

test('identity substitution, raw cursor/unknown fields, unsafe mode, missing fixture proof and truncation never complete', async () => {
  for (const mutate of [
    rows => (rows[1].runRef = hex('e')),
    rows => (rows[1].sourceCommit = '2'.repeat(40)),
    rows => (rows[0].receipt.cursorOutHash = 'raw-asset-id'),
    rows => (rows[0].receipt.secret = 'private-marker'),
    rows => (rows[0].receipt.report.mode = 'apply'),
    rows => (rows.at(-1).fixtureBytesUnchanged = false),
    rows => rows.pop(),
    rows => (rows[0].rawDb = 'forbidden'),
    rows => (rows[0].deletionApproved = true),
  ]) {
    const rows = replies()
    mutate(rows)
    const result = await captureMediaCleanupRound({ nextPage: async sequence => rows[sequence - 1] })
    assert.equal(result.complete, false)
    assert.equal(JSON.stringify(result).includes('private-marker'), false)
    assert.equal(result.deletionApproved, false)
  }
})

test('failed earlier page and broken hash link remain incomplete after a successful terminal reply', async () => {
  for (const mutate of [rows => (rows[0].receipt.report.status = 'retry'), rows => (rows[1].receipt.cursorInHash = hex('e')), rows => (rows[0].receipt.report.counts = { error: 1 })]) {
    const rows = replies()
    mutate(rows)
    const result = await captureMediaCleanupRound({ nextPage: async sequence => rows[sequence - 1] })
    assert.equal(result.complete, false)
    assert.equal(result.report.counts, null)
  }
})

test('a complete but incorrect old-attached cleanup classification cannot pass the fixed QA scenario', async () => {
  const rows = replies()
  rows[0].receipt.report.counts = { expired: 1 }
  const result = await captureMediaCleanupRound({ nextPage: async sequence => rows[sequence - 1] })
  assert.equal(result.report.complete, true, 'chain syntax alone is insufficient')
  assert.equal(result.scenarioVerified, false)
  assert.equal(result.complete, false)
})

test('fixed scenario rejects swapped per-page classifications even when aggregate totals are unchanged', async () => {
  const rows = replies()
  ;
  [rows[0].receipt.report.counts, rows[1].receipt.report.counts] = [rows[1].receipt.report.counts, rows[0].receipt.report.counts]
  const result = await captureMediaCleanupRound({ nextPage: async sequence => rows[sequence - 1] })
  assert.equal(result.report.complete, true)
  assert.equal(result.report.counts.retained, 1)
  assert.equal(result.report.counts.expired, 1)
  assert.equal(result.scenarioVerified, false)
  assert.equal(result.complete, false)
})

test('fixed scenario requires four correctly classified nonempty pages and exactly the fifth empty terminal page', async () => {
  for (const mutate of [
    (rows) => {
      rows.length = 4
      rows[3].receipt.cursorOutHash = null
      rows[3].receipt.report.hasMore = false
      rows[3].fixtureBytesUnchanged = true
    },
    rows => (rows[1].receipt.report.counts = {}),
    rows => (rows[0].receipt.report.counts = { retained: 1, expired: 1 }),
    rows => (rows[0].receipt.report.counts = { retained: 1, expired: 0 }),
    rows => (rows[4].receipt.report.counts = { retained: 1 }),
    rows => (rows[4].receipt.report.counts = { retained: 0 }),
  ]) {
    const rows = replies()
    mutate(rows)
    const result = await captureMediaCleanupRound({ nextPage: async sequence => rows[sequence - 1] })
    assert.equal(result.scenarioVerified, false)
    assert.equal(result.complete, false)
    assert.equal(result.deletionApproved, false)
  }
})

test('a missing or late management response aborts capture, retains earlier evidence and never retries', async () => {
  let calls = 0
  let lateSignal
  const rows = replies()
  const result = await captureMediaCleanupRound({ pageTimeoutMs: 5, nextPage: async (sequence, { signal }) => {
    calls++
    if (sequence === 1)
      return rows[0]
    lateSignal = signal
    return new Promise(resolve => setTimeout(resolve, 15, rows[1]))
  } })
  assert.equal(result.complete, false)
  assert.equal(result.capture.pages.length, 1)
  assert.equal(lateSignal.aborted, true)
  assert.equal(calls, 2)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(result.capture.pages.length, 1)
  await assert.rejects(captureMediaCleanupRound({ nextPage: async () => ({}), pageTimeoutMs: 20001 }))
})

test('CLI is read-only, rejects extra/replayed/malformed/secret-bearing input and preserves existing bytes', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'cleanup-capture-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const input = path.join(directory, 'local.json')
  const save = value => writeFileSync(input, typeof value === 'string' ? value : JSON.stringify(value))
  save(replies())
  const before = readFileSync(input)
  const good = spawnSync(process.execPath, [script, input], { encoding: 'utf8' })
  assert.equal(good.status, 0, good.stderr)
  assert.equal(JSON.parse(good.stdout).complete, true)
  assert.deepEqual(readFileSync(input), before)
  for (const value of [[...replies(), replies()[1]], '"private-marker"', '[{"authorization":"private-marker"}]', '[{"ok":true,"ok":false}]', ' '.repeat(4 * 1024 * 1024 + 1)]) {
    save(value)
    const result = spawnSync(process.execPath, [script, input], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.equal((result.stdout + result.stderr).includes('private-marker'), false)
  }
  assert.equal(spawnSync(process.execPath, [script, input, 'extra'], { encoding: 'utf8' }).status, 1)
})
