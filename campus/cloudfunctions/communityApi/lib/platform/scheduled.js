const { positive, validId } = require('../media/common')
const { hash } = require('../validation')

const cleanupReasons = ['inactive', 'hold', 'lease', 'erasure_gate', 'erasure_unverified', 'outside_scope', 'reference', 'retained', 'retry_or_review', 'invalid_key', 'erasure', 'expired', 'source', 'error']
const inventoryReasons = ['unregistered', 'unconfirmed', 'missing', 'changed', 'foreign']
const cleanupOutcomes = ['done', 'blocked', 'retry', 'lease_lost']
const MAX_CLEANUP_BATCH_SIZE = 10
const cleanupModes = Object.freeze({
  'dry-run': { dryRun: true, cursor: 'mediaCursor' },
  'apply': { dryRun: false, cursor: 'mediaCursor' },
  'erasure-dry-run': { dryRun: true, erasureOnly: true, cursor: 'erasureDryRunCursor' },
  'erasure-apply': { dryRun: false, erasureOnly: true, cursor: 'erasureApplyCursor' },
})
const mediaModes = Object.freeze(['off', 'inventory', ...Object.keys(cleanupModes)])
const mediaCheckpointKeys = Object.freeze([...new Set(Object.values(cleanupModes).map(({ cursor }) => cursor)), 'inventoryAssetCursor', 'inventoryObjectCursor'])

function validCounts(value, allowed) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && allowed.every(key => !Object.hasOwn(value, key) || (Number.isSafeInteger(value[key]) && value[key] >= 0))
}

const validCursor = value => value === undefined || (typeof value === 'string' && value.length > 0 && value.length <= 4096)

function sanitizeMediaReport(value) {
  if (!value || value.mode === 'off' || !mediaModes.includes(value.mode)
    || !['completed', 'retry', 'attention'].includes(value.status)) {
    return undefined
  }
  function counts(input, allowed) {
    return Object.fromEntries(allowed.filter(key => Number.isSafeInteger(input?.[key]) && input[key] > 0)
      .map(key => [key, Math.min(input[key], 1000)]))
  }
  // A report is one bounded page, not a full-sweep total. Never carry cursors,
  // asset IDs, policy text, object paths, error messages or caller payloads.
  return {
    scope: 'page',
    mode: value.mode,
    status: value.status,
    counts: counts(value.counts, value.mode === 'inventory' ? inventoryReasons : cleanupReasons),
    outcomes: cleanupModes[value.mode]?.dryRun === false ? counts(value.outcomes, cleanupOutcomes) : {},
    ...(value.mode === 'inventory'
      ? { hasMoreAssets: value.hasMoreAssets === true, hasMoreObjects: value.hasMoreObjects === true }
      : { hasMore: value.hasMore === true, stopped: value.stopped === true }),
    ...(Number.isSafeInteger(value.reportedAt) && value.reportedAt >= 0 && { reportedAt: value.reportedAt }),
    ...(typeof value.policyVersionHash === 'string' && /^[a-f\d]{64}$/.test(value.policyVersionHash) && { policyVersionHash: value.policyVersionHash }),
  }
}

function createScheduledRun(options) {
  const { mode, trusted, cleanupBatchSize, report = () => {} } = options
  const cleanupMode = Object.hasOwn(cleanupModes, mode) ? cleanupModes[mode] : undefined
  const requestedBatch = typeof cleanupBatchSize === 'string' && /^\d+$/.test(cleanupBatchSize) ? Number(cleanupBatchSize) : 0
  return async (checkpoint = {}) => {
    const next = { ...checkpoint }
    const trigger = Object.freeze({})
    trusted.add(trigger)
    let mediaStatus = 'disabled'
    let mediaResult
    try {
      if (cleanupMode) {
        // Start media only inside its own error boundary after worker authorization.
        const media = options.media
        const policyBatch = media.policy?.batchSize
        const cleanupLimit = positive(requestedBatch) && positive(policyBatch) ? Math.min(requestedBatch, policyBatch, MAX_CLEANUP_BATCH_SIZE) : 1
        const { cursor, dryRun, erasureOnly = false } = cleanupMode
        const result = await media.cleanup.run({ trigger, dryRun, erasureOnly, after: checkpoint[cursor], limit: cleanupLimit })
        if (!validCounts(result?.counts, cleanupReasons) || !validCursor(result?.nextCursor)
          || (result.outcomes !== undefined && !validCounts(result.outcomes, cleanupOutcomes))
          || (result.dryRun !== undefined && result.dryRun !== dryRun)
          || (result.stopped !== undefined && typeof result.stopped !== 'boolean')) {
          throw new Error('Invalid cleanup page')
        }
        mediaResult = result
        next[cursor] = result.nextCursor
        if (result.counts.error)
          mediaStatus = 'retry'
        else if (result.counts.erasure_unverified || ['blocked', 'retry', 'lease_lost'].some(key => result.outcomes?.[key] > 0))
          mediaStatus = 'attention'
        else
          mediaStatus = 'completed'
      }
      else if (mode === 'inventory') {
        const result = await options.media.cleanup.auditInventory({ trigger, assetCursor: checkpoint.inventoryAssetCursor, objectCursor: checkpoint.inventoryObjectCursor, limit: 1 })
        if (!validCounts(result?.counts, inventoryReasons) || !validCursor(result?.assetCursor) || !validCursor(result?.objectCursor))
          throw new Error('Invalid inventory page')
        mediaResult = result
        next.inventoryAssetCursor = result.assetCursor
        next.inventoryObjectCursor = result.objectCursor
        mediaStatus = Object.values(result.counts).some(value => value > 0) ? 'attention' : 'completed'
      }
    }
    catch { mediaStatus = 'retry' }
    finally { trusted.delete(trigger) }
    // Each subsystem owns durable retry/lease state. An Outbox query failure
    // must not discard a media page that has already completed successfully.
    let subscriptionStatus = 'completed'
    const subscriptionCounts = {}
    try {
      const result = await options.subscriptions.drain({ limit: 3 })
      for (const key of ['accepted', 'uncertain', 'failed', 'error', 'cancelled', 'deferred']) {
        if (Number.isSafeInteger(result?.[key]) && result[key] > 0)
          subscriptionCounts[key] = Math.min(result[key], 1000)
      }
      if (['uncertain', 'failed', 'error'].some(key => subscriptionCounts[key] > 0))
        subscriptionStatus = 'attention'
    }
    catch { subscriptionStatus = 'retry' }
    const mediaReport = sanitizeMediaReport({
      mode,
      status: mediaStatus,
      counts: mediaResult?.counts,
      outcomes: mediaResult?.outcomes,
      hasMore: !!next[cleanupMode?.cursor],
      stopped: mediaResult?.stopped,
      hasMoreAssets: !!next.inventoryAssetCursor,
      hasMoreObjects: !!next.inventoryObjectCursor,
      ...(validId(mediaResult?.policyVersion) && { policyVersionHash: hash(mediaResult.policyVersion) }),
    })
    report({ media: mediaStatus, subscriptions: subscriptionStatus, subscriptionCounts, ...(mediaReport && { mediaReport }) })
    return { ...next, ...(mediaReport && { mediaReport }) }
  }
}

module.exports = { createScheduledRun, mediaCheckpointKeys, mediaModes, sanitizeMediaReport }
