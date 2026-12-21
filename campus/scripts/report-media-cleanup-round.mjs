import { Buffer } from 'node:buffer'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { strictJson } = require('../cloudfunctions/communityApi/lib/platform/wechat-push.js')

export const cleanupRoundInputLimit = 4 * 1024 * 1024
export const cleanupRoundPageLimit = 5000
const reasons = ['inactive', 'hold', 'lease', 'erasure_gate', 'reference', 'retained', 'retry_or_review', 'invalid_key', 'erasure', 'expired', 'source', 'error']
const fingerprint = value => typeof value === 'string' && /^[a-f\d]{64}$/.test(value)
const cursor = value => value === null || fingerprint(value)

function invalid() {
  throw new Error('Invalid captured cleanup round')
}

function record(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)))
    invalid()
}

// Usage: node scripts/report-media-cleanup-round.mjs <local-capture-json>
// Envelope: schemaVersion=1, runRef/environmentRef=SHA256 fingerprints,
// synthetic=boolean, pages=[{sequence,cursorInHash,cursorOutHash,report}].
// The current worker returns only sanitized pages, not cursors. A trusted
// management-side collector must capture its own job checkpoints and hash them
// consistently (prefer a local per-run HMAC); never invent production captures,
// submit raw cursors, user rows, paths or tokens. This tool makes no cloud calls.
// Current scheduled cleanup processes at most one asset per page; therefore a
// capped multi-asset report cannot masquerade as an exact count here.
export function reportMediaCleanupRound(input) {
  record(input, ['schemaVersion', 'runRef', 'environmentRef', 'synthetic', 'pages'])
  if (input.schemaVersion !== 1 || !fingerprint(input.runRef) || !fingerprint(input.environmentRef)
    || typeof input.synthetic !== 'boolean' || !Array.isArray(input.pages) || input.pages.length > cleanupRoundPageLimit) {
    invalid()
  }
  const issues = new Set()
  const counts = Object.fromEntries(reasons.map(reason => [reason, 0]))
  const seen = new Set()
  let previousCursor = null
  let previousTime = -1
  let policy
  let ended = false
  if (!input.pages.length)
    issues.add('NO_CAPTURED_PAGES')
  for (const [index, page] of input.pages.entries()) {
    record(page, ['sequence', 'cursorInHash', 'cursorOutHash', 'report'])
    if (!Number.isSafeInteger(page.sequence) || page.sequence < 1 || !cursor(page.cursorInHash) || !cursor(page.cursorOutHash))
      invalid()
    record(page.report, ['scope', 'mode', 'status', 'counts', 'outcomes', 'hasMore', 'stopped', 'policyVersionHash', 'reportedAt'])
    const report = page.report
    if (report.scope !== 'page' || report.mode !== 'dry-run' || !['completed', 'retry', 'attention'].includes(report.status)
      || typeof report.hasMore !== 'boolean' || typeof report.stopped !== 'boolean'
      || (report.policyVersionHash !== undefined && !fingerprint(report.policyVersionHash))
      || (report.reportedAt !== undefined && (!Number.isSafeInteger(report.reportedAt) || report.reportedAt < 0))) {
      invalid()
    }
    record(report.counts, reasons)
    record(report.outcomes, [])
    if (Object.values(report.counts).some(count => !Number.isSafeInteger(count) || count < 0 || count > 1000))
      invalid()
    if (page.sequence !== index + 1)
      issues.add('SEQUENCE_GAP_OR_REORDER')
    if (page.cursorInHash !== previousCursor)
      issues.add('CURSOR_CHAIN_OR_START_MISMATCH')
    if (ended)
      issues.add('PAGE_AFTER_TERMINAL')
    const key = page.cursorInHash ?? 'start'
    if (seen.has(key))
      issues.add('REPLAYED_OR_CYCLIC_PAGE')
    seen.add(key)
    if (page.cursorOutHash !== null && (page.cursorOutHash === page.cursorInHash || seen.has(page.cursorOutHash)))
      issues.add('REPLAYED_OR_CYCLIC_PAGE')
    if (report.hasMore !== (page.cursorOutHash !== null))
      issues.add('CURSOR_END_FLAG_MISMATCH')
    if (report.status !== 'completed' || report.stopped || report.counts.error)
      issues.add('PAGE_FAILED_OR_STOPPED')
    if (!report.policyVersionHash)
      issues.add('POLICY_FINGERPRINT_MISSING')
    else if (policy && policy !== report.policyVersionHash)
      issues.add('POLICY_CHANGED_DURING_ROUND')
    policy ??= report.policyVersionHash
    if (report.reportedAt === undefined)
      issues.add('PAGE_TIME_MISSING')
    else if (report.reportedAt <= previousTime)
      issues.add('PAGE_TIME_REPLAY_OR_REORDER')
    previousTime = report.reportedAt ?? previousTime
    let scanned = 0
    for (const [reason, count] of Object.entries(report.counts)) {
      const total = counts[reason] + count
      if (!Number.isSafeInteger(total) || !Number.isSafeInteger(scanned + count))
        invalid()
      counts[reason] = total
      scanned += count
    }
    if (scanned > 1 || (scanned === 0 && report.hasMore))
      issues.add('PAGE_COUNTS_DO_NOT_MATCH_CURRENT_WORKER_BOUND')
    ended = page.cursorOutHash === null && !report.hasMore
    previousCursor = page.cursorOutHash
  }
  if (!ended)
    issues.add('TERMINAL_PAGE_MISSING')
  const complete = issues.size === 0
  return {
    reportKind: 'offline-cleanup-round-input-consistency',
    synthetic: input.synthetic,
    status: complete ? 'complete-observed-chain' : 'incomplete',
    complete,
    pages: input.pages.length,
    counts: complete ? counts : null,
    observedAssets: complete ? Object.values(counts).reduce((sum, count) => sum + count, 0) : null,
    issues: [...issues],
    policyVersionHash: policy ?? null,
    approval: 'not-approved',
    deletionApproved: false,
    cloudCalls: 0,
    notice: 'Checks only the supplied ordered page/checkpoint fingerprints. Does not authenticate a collector, prove a frozen database snapshot, reconstruct missing worker history, authorize deletion, or establish production capture. Cursor hashes, timestamps and full-round provenance must come from the controlled collector.',
  }
}

function main() {
  const [file, ...extra] = process.argv.slice(2)
  if (!file || file.startsWith('-') || extra.length)
    invalid()
  const handle = openSync(file, 'r')
  let bytes
  try {
    const info = fstatSync(handle)
    if (!info.isFile() || info.size <= 0 || info.size > cleanupRoundInputLimit)
      invalid()
    const buffer = Buffer.alloc(cleanupRoundInputLimit + 1)
    let size = 0
    while (size <= cleanupRoundInputLimit) {
      const count = readSync(handle, buffer, size, buffer.length - size, null)
      if (!count)
        break
      size += count
    }
    if (size > cleanupRoundInputLimit)
      invalid()
    bytes = buffer.subarray(0, size)
  }
  finally { closeSync(handle) }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const report = reportMediaCleanupRound(strictJson(text, cleanupRoundInputLimit))
  console.log(JSON.stringify(report, null, 2))
  if (!report.complete)
    process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  }
  catch {
    console.error('Cleanup round unavailable. Supply one bounded local capture with checkpoint fingerprints and sanitized pages. No input, path, token or cursor values printed; no deletion performed.')
    process.exitCode = 1
  }
}
