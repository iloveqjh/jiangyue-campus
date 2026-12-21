const { createHash, randomUUID } = require('node:crypto')
const { fail } = require('../validation')

const variants = ['thumb', 'preview', 'original']
const supportedMimes = ['image/jpeg', 'image/png']
const environmentLimits = ['environmentDailyRequests', 'environmentDailyUploads', 'environmentDailyUploadBytes', 'environmentDailyReadBytes']
const CHUNK_BYTES = 256 * 1024
const UPLOAD_CHUNK_BYTES = 90 * 1024
const MAX_COMPRESSED_UPLOAD_BYTES = 1_000_000
const MAX_UPLOAD_CHUNKS = 80
const MAX_POST_IMAGES = 9
const AVATAR_UPLOAD_MAX_BYTES = 32 * 1024
const AVATAR_UPLOAD_MAX_EDGE = 256

function mediaError(code, message = code) {
  fail(code, message)
}

function assetUploadChunkBytes(asset) {
  if (asset.uploadChunkBytes === undefined)
    return CHUNK_BYTES
  if (asset.uploadChunkBytes !== UPLOAD_CHUNK_BYTES)
    mediaError('MEDIA_UNAVAILABLE')
  return asset.uploadChunkBytes
}

function digest(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function opaqueId() {
  return randomUUID().replace(/-/g, '')
}

function validId(id) {
  return typeof id === 'string' && /^[\w-]{1,128}$/.test(id)
}

// Older IMS relays and persisted attempts merged Review and Block into "risky".
function validImsVerdict(value) {
  return ['pass', 'review', 'block', 'risky', 'failed'].includes(value)
}

function positive(value) {
  return Number.isSafeInteger(value) && value > 0
}

function validPolicy(policy) {
  return !!policy && validId(policy.version)
    && ['maxImages', 'maxBytes', 'dailyBytes', 'dailyUploads', 'dailyRequests', 'requestsPerMinute', 'maxEdge', 'maxPixels', 'sessionMs', 'finishLeaseMs', 'reviewMs', 'unattachedMs', 'sourceRetentionMs', 'restoreMs', 'deleteLeaseMs', 'deleteRetryMs', 'deleteAttempts', 'batchSize'].every(key => positive(policy[key]))
    && environmentLimits.every(key => policy[key] === undefined || positive(policy[key]))
    && policy.finishLeaseMs <= policy.sessionMs
    && Array.isArray(policy.mimes) && policy.mimes.length > 0
    && policy.mimes.every(mime => supportedMimes.includes(mime))
    && typeof policy.timeZone === 'string' && !!policy.timeZone
}

function dayAt(timeZone, time) {
  const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(time)
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-')
}

function assertPolicy(policy) {
  if (!validPolicy(policy))
    mediaError('MEDIA_DISABLED')
  try {
    dayAt(policy.timeZone, 0)
  }
  catch {
    mediaError('MEDIA_DISABLED')
  }
}

function validActor(actor) {
  return validId(actor?.userId) && validId(actor?.generation)
}

async function requireActor(tx, actor, write = false) {
  if (!validActor(actor) || await tx.isActive(actor, { write }) !== true)
    mediaError('MEDIA_ACCOUNT_UNAVAILABLE')
}

// These daily rows are shared by the environment and survive account erasure.
// Reservations consume the budget even if the transfer is later abandoned.
async function chargeEnvironmentMedia(tx, { environment, day, kind, limits }) {
  const enabled = limits.filter(([, limit]) => limit !== undefined)
  if (!enabled.length)
    return
  const key = digest(['environment-media', environment, day, kind])
  const row = await tx.getBudget(key) ?? { environment, day, kind: `environment-${kind}` }
  for (const [field, limit, amount] of enabled) {
    const used = row[field] ?? 0
    if (!Number.isSafeInteger(used) || used < 0)
      mediaError('MEDIA_QUOTA_INCONSISTENT')
    if (amount > limit - used)
      mediaError('MEDIA_QUOTA_EXCEEDED', 'MEDIA_ENV_DAILY_LIMIT')
    row[field] = used + amount
  }
  await tx.putBudget(key, row)
}

// Commit before business validation or external I/O: failed attempts still cost
// requests. One per-person/day row holds the fixed-minute and daily counters.
// These are operator-supplied limits, not invented production defaults.
async function chargeMediaRequest({ store, policy, environment, actor, clock }) {
  assertPolicy(policy)
  return store.transact(async (tx) => {
    await requireActor(tx, actor, true)
    const time = clock()
    const window = Math.floor(time / 60000)
    const day = dayAt(policy.timeZone, time)
    const key = digest(['requests', environment, actor.userId, actor.generation, day])
    const prior = await tx.getBudget(key)
    const count = prior?.count ?? 0
    const minuteCount = prior?.window === window ? prior.minuteCount : 0
    if (![count, minuteCount].every(value => Number.isSafeInteger(value) && value >= 0))
      mediaError('MEDIA_QUOTA_INCONSISTENT')
    if (count >= policy.dailyRequests)
      mediaError('MEDIA_QUOTA_EXCEEDED', 'MEDIA_DAILY_REQUEST_LIMIT')
    if (minuteCount >= policy.requestsPerMinute)
      mediaError('MEDIA_QUOTA_EXCEEDED', 'MEDIA_MINUTE_REQUEST_LIMIT')
    await chargeEnvironmentMedia(tx, { environment, day, kind: 'requests', limits: [['count', policy.environmentDailyRequests, 1]] })
    await tx.putBudget(key, { kind: 'requests', environment, ownerUserId: actor.userId, ...(actor.accountKey && { ownerAccountKey: actor.accountKey }), count: count + 1, window, minuteCount: minuteCount + 1 })
  })
}

function isOwner(asset, actor) {
  return asset?.owner?.userId === actor.userId && asset.owner.generation === actor.generation
}

async function settleQuota(tx, asset) {
  if (asset.quotaSettled)
    return
  const budget = await tx.getBudget(asset.budgetId)
  if (!budget || budget.reserved < asset.expected.bytes)
    mediaError('MEDIA_QUOTA_INCONSISTENT')
  await tx.putBudget(asset.budgetId, {
    ...budget,
    reserved: budget.reserved - asset.expected.bytes,
    confirmed: budget.confirmed + asset.expected.bytes,
  })
  asset.quotaSettled = true
}

function addMediaUsage(asset, changes) {
  asset.usage = { ...asset.usage }
  for (const [name, amount] of Object.entries(changes))
    asset.usage[name] = (asset.usage[name] ?? 0) + amount
}

function mediaMetadata(asset) {
  const { id, original } = asset
  return { id, width: original.width, height: original.height, mime: original.mime, ...(asset.originalAvailable === true && { originalAvailable: true }) }
}

function objectMatches(expected, actual) {
  return !!expected && !!actual && actual.key === expected.key && actual.etag === expected.etag
    && actual.version === expected.version && actual.digest === expected.digest
}

module.exports = {
  AVATAR_UPLOAD_MAX_BYTES,
  AVATAR_UPLOAD_MAX_EDGE,
  MAX_POST_IMAGES,
  CHUNK_BYTES,
  MAX_UPLOAD_CHUNKS,
  MAX_COMPRESSED_UPLOAD_BYTES,
  UPLOAD_CHUNK_BYTES,
  addMediaUsage,
  assetUploadChunkBytes,
  assertPolicy,
  chargeEnvironmentMedia,
  chargeMediaRequest,
  dayAt,
  digest,
  isOwner,
  mediaError,
  mediaMetadata,
  objectMatches,
  opaqueId,
  positive,
  requireActor,
  settleQuota,
  validActor,
  validId,
  validImsVerdict,
  variants,
}
