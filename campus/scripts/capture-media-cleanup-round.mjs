import { Buffer } from 'node:buffer'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { cleanupRoundInputLimit, reportMediaCleanupRound } from './report-media-cleanup-round.mjs'

const require = createRequire(import.meta.url)
const { strictJson } = require('../cloudfunctions/communityApi/lib/platform/wechat-push')

const fingerprint = value => typeof value === 'string' && /^[a-f\d]{64}$/.test(value)

// nextPage is a trusted management adapter fixed to the prepared QA function,
// not an event-supplied module/URL. No retries or cloud SDK are implemented here.
// CLI alternatively validates already captured sanitized QA replies offline.
export async function captureMediaCleanupRound({ nextPage, pageTimeoutMs = 20000 } = {}) {
  if (typeof nextPage !== 'function' || !Number.isSafeInteger(pageTimeoutMs) || pageTimeoutMs < 1 || pageTimeoutMs > 20000)
    throw new Error('QA_CAPTURE_ADAPTER_REQUIRED')
  let capture
  let sourceCommit
  let fixtureBytesUnchanged = false
  let failure
  for (let sequence = 1; sequence <= 5; sequence++) {
    let reply
    try {
      const controller = new AbortController()
      let timer
      try {
        reply = await Promise.race([Promise.resolve().then(() => nextPage(sequence, { signal: controller.signal })), new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort()
            reject(new Error('QA_CAPTURE_TIMEOUT'))
          }, pageTimeoutMs)
        })])
      }
      finally {
        clearTimeout(timer)
      }
      if (!reply || typeof reply !== 'object' || Array.isArray(reply)
        || Object.keys(reply).some(key => !['ok', 'code', 'synthetic', 'approval', 'deletionApproved', 'runRef', 'environmentRef', 'sourceCommit', 'receipt', 'fixtureBytesUnchanged', 'externalIo'].includes(key))
        || reply.ok !== true || reply.code !== 'QA_PAGE' || reply.synthetic !== true || reply.approval !== 'not-approved' || reply.deletionApproved !== false || reply.externalIo !== 0
        || !fingerprint(reply.runRef) || !fingerprint(reply.environmentRef) || !/^[a-f\d]{40}$/.test(reply.sourceCommit || '') || reply.receipt?.sequence !== sequence) {
        throw new Error('QA_CAPTURE_REPLY_INVALID')
      }
      if (!capture) {
        capture = { schemaVersion: 1, runRef: reply.runRef, environmentRef: reply.environmentRef, synthetic: true, pages: [] }
        sourceCommit = reply.sourceCommit
      }
      if (reply.runRef !== capture.runRef || reply.environmentRef !== capture.environmentRef || reply.sourceCommit !== sourceCommit)
        throw new Error('QA_CAPTURE_IDENTITY_CHANGED')
      // Validate every prefix with the existing strict report parser. It is
      // expected to be incomplete until the true terminal receipt arrives.
      const candidate = { ...capture, pages: [...capture.pages, reply.receipt] }
      reportMediaCleanupRound(candidate)
      capture = structuredClone(candidate)
      if (reply.receipt.cursorOutHash === null) {
        if (reply.fixtureBytesUnchanged !== true)
          throw new Error('QA_CAPTURE_FIXTURES_UNVERIFIED')
        fixtureBytesUnchanged = true
        break
      }
    }
    catch {
      failure = 'QA_CAPTURE_INCOMPLETE'
      break
    }
  }
  const report = capture ? reportMediaCleanupRound(capture) : null
  // This collector is only for this fixed four-asset QA scenario. A syntactically
  // complete chain with a regressed business classification is not acceptance.
  const expectedReasons = ['retained', 'expired', 'hold', 'reference']
  const scenarioVerified = report?.complete === true && report.pages === 5 && report.observedAssets === 4
    && capture.pages.every((page, index) => {
      const terminal = index === 4
      const counts = Object.entries(page.report.counts)
      return page.sequence === index + 1 && page.report.status === 'completed' && page.report.stopped === false
        && page.report.hasMore === !terminal && (page.cursorOutHash === null) === terminal
        && (terminal ? counts.length === 0 : counts.length === 1 && counts[0][0] === expectedReasons[index] && counts[0][1] === 1)
    })
  return { capture: capture ?? null, report, sourceCommit: sourceCommit ?? null, fixtureBytesUnchanged, scenarioVerified, complete: !failure && fixtureBytesUnchanged && scenarioVerified, ...(failure && { failure }), synthetic: true, cloudProvenanceVerified: false, scheduledTriggerVerified: false, approval: 'not-approved', deletionApproved: false }
}

async function main() {
  if (process.argv.length !== 3)
    throw new Error('QA_CAPTURE_INPUT_REQUIRED')
  const handle = openSync(process.argv[2], 'r')
  let bytes
  try {
    if (!fstatSync(handle).isFile() || fstatSync(handle).size > cleanupRoundInputLimit)
      throw new Error('QA_CAPTURE_INPUT_INVALID')
    const buffer = Buffer.alloc(cleanupRoundInputLimit + 1)
    let size = 0
    while (size < buffer.length) {
      const count = readSync(handle, buffer, size, buffer.length - size, null)
      if (!count)
        break
      size += count
    }
    if (size > cleanupRoundInputLimit)
      throw new Error('QA_CAPTURE_INPUT_INVALID')
    bytes = buffer.subarray(0, size)
  }
  finally {
    closeSync(handle)
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const envelope = strictJson(`{"replies":${text}}`, cleanupRoundInputLimit + 16)
  if (Object.keys(envelope).length !== 1)
    throw new Error('QA_CAPTURE_INPUT_INVALID')
  const replies = envelope.replies
  if (!Array.isArray(replies) || replies.length > 5)
    throw new Error('QA_CAPTURE_INPUT_INVALID')
  let calls = 0
  const result = await captureMediaCleanupRound({ nextPage: async () => replies[calls++] })
  if (calls !== replies.length || !result.complete)
    result.complete = false
  console.log(JSON.stringify(result, null, 2))
  if (!result.complete)
    process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  }
  catch {
    console.error('QA_CAPTURE_FAILED: supply bounded sanitized replies from the one prepared synthetic function; no input, path, token or cursor printed.')
    process.exitCode = 1
  }
}
