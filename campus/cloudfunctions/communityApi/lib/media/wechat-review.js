const { createWechatPushVerifier } = require('../platform/wechat-push')
const { createWechatRawClient } = require('../subscriptions/wechat-client')
const { chargeEnvironmentMedia, dayAt, digest, mediaError, positive, validId } = require('./common')
const { createMediaStore } = require('./store')

// Conservative byte bound for the provider's documented 10M input limit;
// this is not a product upload quota or a claim that 10MiB is accepted.
const MAX_WECHAT_IMAGE_BYTES = 10_000_000

function callbackVerdict(message) {
  if (message.errcode !== 0)
    return 'failed'
  const result = message.result?.suggest
  const details = Array.isArray(message.detail) ? message.detail : []
  const hasSuggestion = value => details.some(row => row?.errcode === 0 && row.suggest === value)
  if (result === 'risky' || hasSuggestion('risky'))
    return 'block'
  if (result === 'review' || hasSuggestion('review'))
    return 'review'
  if (result === 'pass' && message.result.label === 100 && details.length
    && details.every(row => row && typeof row.strategy === 'string' && row.errcode === 0 && row.suggest === 'pass' && row.label === 100)) {
    return 'pass'
  }
  return 'failed'
}

// Source URL and OPENID are derived from registered server records only.
// Submit intent and trace share the existing media_review_traces collection.
// A lost POST response is uncertain and never automatically submitted again.
function createWechatMediaReview({ db, cloud = {}, storage, environment, policy = {}, appId, appSecret, token, encodingAESKey, fileIDPrefix, urlHost, ttlSeconds = 600, transportVerified = false, clock = Date.now, client = createWechatRawClient({ appId, appSecret, now: clock }) }) {
  const dailyAttempts = policy.dailyWechatReviews ?? policy.dailyUploads
  const environmentAttempts = policy.environmentDailyWechatReviews ?? policy.environmentDailyUploads
  const store = createMediaStore({ db, environment })
  const push = createWechatPushVerifier({ appId, token, encodingAESKey, clock })
  const pgReviewUrls = typeof storage?.matchesReviewUrl === 'function'
  const reviewHostAllowed = pgReviewUrls
    ? urlHost === `${environment}.api.tcloudbasegateway.com`
    : /^[\w.-]+\.(?:tcb\.qcloud\.la|myqcloud\.com)$/.test(urlHost || '')
  const configured = positive(dailyAttempts) && (environmentAttempts === undefined || positive(environmentAttempts))
    && transportVerified === true && client.configured === true && push.configured
    && validId(environment) && typeof fileIDPrefix === 'string' && fileIDPrefix.startsWith(`cloud://${environment}.`)
    && reviewHostAllowed
    && Number.isSafeInteger(ttlSeconds) && ttlSeconds >= 300 && ttlSeconds <= 1800
    && (storage ? storage.configured === true && typeof storage.reviewUrl === 'function' : typeof cloud.getTempFileURL === 'function')
  function verifiedMessage(raw) {
    try {
      return push.message(raw)
    }
    catch { mediaError('MEDIA_INVALID_CALLBACK') }
  }
  async function registered(tx, task) {
    const asset = await tx.get('media_assets', task.assetId)
    const original = asset?.storage?.original
    const account = asset?.owner?.accountKey && await tx.get('users', asset.owner.accountKey)
    if (!asset || asset.environment !== environment || asset.state !== 'pending_review' || asset.suspension || asset.erasure || asset.hold
      || asset.review?.attempt !== task.attempt || asset.review.expiresAt !== task.expiresAt || task.expiresAt <= clock()
      || asset.original?.version !== task.version || original?.digest !== task.version
      || original.path !== `${asset.keys?.original}/${task.version}` || original.fileID !== `${fileIDPrefix}${original.path}`
      || (storage && !original.versionId) || original.bytes > MAX_WECHAT_IMAGE_BYTES || !account || account.deletion || account.publicUserId !== asset.owner.userId) {
      mediaError('MEDIA_REVIEW_UNAVAILABLE')
    }
    await tx.set('users', account._id, account)
    await tx.set('media_assets', asset._id, asset)
    return { asset, account, original }
  }
  function priorTrace(row) {
    if (!row)
      return undefined
    if (row.status === 'submitted' && validId(row.traceId))
      return row.traceId
    mediaError(row.status === 'failed' ? 'MEDIA_REVIEW_FAILED' : 'MEDIA_REVIEW_UNCERTAIN')
  }

  return {
    configured,
    pushConfigured: push.configured,
    handshake: query => push.handshake(query),
    verifyDebugPush(raw) {
      const message = verifiedMessage(raw)
      return message.MsgType === 'event' && message.Event === 'debug_demo' && Number.isSafeInteger(message.CreateTime)
    },
    async submit(task) {
      if (!configured || task.environment !== environment || !validId(task.assetId) || !validId(task.idempotencyKey))
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      const key = `submit_${digest([environment, task.assetId, task.attempt, task.version])}`
      const claim = await db.transaction(async (tx) => {
        const verified = await registered(tx, task)
        return { ...verified, traceId: priorTrace(await tx.get('media_review_traces', key)) }
      })
      if (claim.traceId)
        return claim.traceId
      let url
      try {
        const signed = storage && await storage.reviewUrl({ key: claim.original.path, version: claim.original.versionId, ttlSeconds })
        const response = signed
          ? { fileList: [{ fileID: claim.original.fileID, status: 0, maxAge: signed.maxAge, tempFileURL: signed.url }] }
          : await cloud.getTempFileURL({ fileList: [{ fileID: claim.original.fileID, maxAge: ttlSeconds }] })
        const entry = response?.fileList?.length === 1 && response.fileList[0]
        if (!entry || entry.status !== 0 || entry.fileID !== claim.original.fileID || !Number.isSafeInteger(entry.maxAge)
          || entry.maxAge <= 0 || entry.maxAge > ttlSeconds || typeof entry.tempFileURL !== 'string') {
          throw new Error('invalid source')
        }
        url = new URL(entry.tempFileURL)
        const matchesOriginal = pgReviewUrls
          ? storage.matchesReviewUrl(url, { key: claim.original.path, version: claim.original.versionId }) === true
          : decodeURIComponent(url.pathname.slice(1)) === claim.original.path
        if (url.protocol !== 'https:' || url.hostname !== urlHost || url.username || url.password || url.port || !url.search
          || !matchesOriginal) {
          throw new Error('invalid source')
        }
      }
      catch {
        // No review POST has been attempted, so preflight may safely be retried.
        mediaError('MEDIA_RETRY')
      }
      const replay = await db.transaction(async (tx) => {
        const { asset, account } = await registered(tx, task)
        const prior = priorTrace(await tx.get('media_review_traces', key))
        if (prior)
          return prior
        const day = dayAt(policy.timeZone, clock())
        const budgets = store.forTransaction(tx)
        // account._id is derived server-side from the WeChat OPENID, independently of student bindings.
        const accountKey = digest(['wechat-review-account', environment, day, account._id])
        const previous = await budgets.getBudget(accountKey)
        const count = previous?.count ?? 0
        if (!Number.isSafeInteger(count) || count < 0)
          mediaError('MEDIA_QUOTA_INCONSISTENT')
        if (count >= dailyAttempts)
          mediaError('MEDIA_QUOTA_EXCEEDED', 'MEDIA_DAILY_WECHAT_REVIEW_LIMIT')
        await chargeEnvironmentMedia(budgets, {
          environment,
          day,
          kind: 'wechat-reviews',
          limits: [['count', environmentAttempts, 1]],
        })
        await budgets.putBudget(accountKey, { environment, day, kind: 'account-wechat-reviews', count: count + 1, ownerAccountKey: account._id, ownerUserId: account.publicUserId })
        await tx.set('media_review_traces', key, { assetId: task.assetId, environment, ownerUserId: asset.owner.userId, ownerAccountKey: asset.owner.accountKey, status: 'submitting', expiresAt: task.expiresAt })
        return undefined
      })
      if (replay)
        return replay
      let result
      try {
        result = await client.post('/wxa/media_check_async', { media_url: url.href, media_type: 2, version: 2, scene: 3, openid: claim.account.openid })
        if (!result.ok || !Number.isSafeInteger(result.body?.errcode) || (result.body.errcode === 0 && !validId(result.body.trace_id)))
          throw new Error('ambiguous provider response')
      }
      catch {
        await db.transaction(async (tx) => {
          const row = await tx.get('media_review_traces', key)
          if (row?.status === 'submitting')
            await tx.set('media_review_traces', key, { ...row, status: 'uncertain' })
        })
        mediaError('MEDIA_REVIEW_UNCERTAIN')
      }
      const traceId = result.body.trace_id
      await db.transaction(async (tx) => {
        const row = await tx.get('media_review_traces', key)
        const { asset } = await registered(tx, task)
        if (row?.status !== 'submitting')
          mediaError('MEDIA_REVIEW_CONFLICT')
        if (result.body.errcode !== 0) {
          asset.state = 'quarantined'
          asset.review.outcome = 'failed'
          await tx.set('media_assets', asset._id, asset)
          await tx.set('media_review_traces', key, { ...row, status: 'failed', providerCode: result.body.errcode })
          return
        }
        const traceKey = digest([environment, traceId])
        const prior = await tx.get('media_review_traces', traceKey)
        if (prior && prior.assetId !== task.assetId)
          mediaError('MEDIA_REVIEW_CONFLICT')
        if (asset.review.traceId && asset.review.traceId !== traceId)
          mediaError('MEDIA_REVIEW_CONFLICT')
        // Atomically bind before the service's idempotent follow-up transaction.
        asset.review.traceId = traceId
        await tx.set('media_assets', asset._id, asset)
        await tx.set('media_review_traces', traceKey, { assetId: task.assetId, environment, ownerUserId: asset.owner.userId, ownerAccountKey: asset.owner.accountKey })
        await tx.set('media_review_traces', key, { ...row, status: 'submitted', traceId })
      })
      if (result.body.errcode !== 0)
        mediaError('MEDIA_REVIEW_FAILED')
      return traceId
    },
    async verifyCallback(raw) {
      if (!configured)
        mediaError('MEDIA_DISABLED')
      const message = verifiedMessage(raw)
      if (message.appid !== appId || message.Event !== 'wxa_media_check' || message.MsgType !== 'event'
        || message.version !== 2 || !validId(message.trace_id) || !Number.isSafeInteger(message.CreateTime)) {
        mediaError('MEDIA_INVALID_CALLBACK')
      }
      return db.transaction(async (tx) => {
        const trace = await tx.get('media_review_traces', digest([environment, message.trace_id]))
        if (!trace || trace.environment !== environment)
          mediaError('MEDIA_REVIEW_EARLY')
        const asset = await tx.get('media_assets', trace.assetId)
        if (!asset || asset.environment !== environment || !asset.original || !asset.review)
          mediaError('MEDIA_INVALID_CALLBACK')
        const time = message.CreateTime * 1000
        if (!Number.isSafeInteger(time) || time < asset.review.startedAt - 999 || time > clock() + 999)
          mediaError('MEDIA_INVALID_CALLBACK')
        return { environment, assetId: asset.id, traceId: message.trace_id, attempt: asset.review.attempt, version: asset.original.version, occurredAt: Math.max(asset.review.startedAt, Math.min(time, clock())), succeeded: message.errcode === 0, verdict: callbackVerdict(message) }
      })
    },
  }
}

module.exports = { createWechatMediaReview, MAX_WECHAT_IMAGE_BYTES }
