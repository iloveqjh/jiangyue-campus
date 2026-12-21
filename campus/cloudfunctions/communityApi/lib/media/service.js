const { hasFeedbackAsset } = require('../product-feedback-media')
const {
  AVATAR_UPLOAD_MAX_BYTES,
  AVATAR_UPLOAD_MAX_EDGE,
  MAX_COMPRESSED_UPLOAD_BYTES,
  MAX_UPLOAD_CHUNKS,
  UPLOAD_CHUNK_BYTES,
  assetUploadChunkBytes,
  assertPolicy,
  chargeEnvironmentMedia,
  chargeMediaRequest,
  dayAt,
  digest,
  isOwner,
  mediaError,
  opaqueId,
  positive,
  requireActor,
  settleQuota,
  validId,
  validImsVerdict,
  variants,
} = require('./common')
const { MAX_IMS_IMAGE_BYTES, validImsDimensions } = require('./ims-client')
const { MAX_WECHAT_IMAGE_BYTES } = require('./wechat-review')

function checkObject(row, key, expected, policy) {
  return row?.key === key && validId(row.etag) && validId(row.version)
    && /^[a-f\d]{64}$/.test(row.digest) && row.mime === expected.mime && positive(row.bytes)
    && row.bytes <= policy.maxBytes && positive(row.width) && positive(row.height)
    && row.width <= policy.maxEdge && row.height <= policy.maxEdge && row.width * row.height <= policy.maxPixels
}

function objectRecord(row) {
  const { key, etag, version, digest, bytes, mime, width, height } = row
  return { key, etag, version, digest, bytes, mime, width, height }
}

function viewStatus(asset, time) {
  const state = asset.state === 'ready' && time >= asset.expiresAt
    ? 'expired'
    : asset.state === 'pending_review' && time >= asset.review.expiresAt ? 'quarantined' : asset.state
  const reviewOutcome = asset.state === 'pending_review' && state === 'quarantined' ? 'timeout' : asset.review?.outcome
  return { assetId: asset.id, state, ...(state === 'ready' && { expiresAt: asset.expiresAt }), ...(state === 'quarantined' && reviewOutcome && { reviewOutcome }) }
}

// Keep old ambiguous "risky" traces unavailable without attributing an explicit block.
function applyReview(asset, verdict) {
  asset.state = verdict === 'pass' ? 'ready' : 'quarantined'
  if (['review', 'block', 'failed'].includes(verdict))
    asset.review.outcome = verdict === 'block' ? 'risky' : verdict
}

function createMediaService({ environment, policy, capabilities = {}, store, objects, review, access, clock = Date.now }) {
  const provider = review?.provider === 'ims' ? 'ims' : 'wechat'
  const originalUploadMaxBytes = Math.min(policy.maxBytes, MAX_UPLOAD_CHUNKS * UPLOAD_CHUNK_BYTES, provider === 'ims' ? MAX_IMS_IMAGE_BYTES : MAX_WECHAT_IMAGE_BYTES)
  const charge = actor => chargeMediaRequest({ store, policy, environment, actor, clock })
  function enabled(capability) {
    if (!validId(environment) || capabilities[capability] !== true)
      mediaError('MEDIA_DISABLED')
    assertPolicy(policy)
  }

  async function ownerAsset(tx, actor, assetId, write = false) {
    await requireActor(tx, actor, write)
    const asset = validId(assetId) && await tx.getAsset(assetId)
    if (!isOwner(asset, actor) || asset.environment !== environment)
      mediaError('MEDIA_UNAVAILABLE')
    return asset
  }

  async function reserveMediaUpload(actor, input, { includeCreationHint = false } = {}) {
    enabled('upload')
    enabled('review')
    await charge(actor)
    const { requestId, bytes, mime, chunkBytes, originalAvailable, scope = 'community_post' } = input || {}
    if (!['community_post', 'product_feedback', 'community_avatar'].includes(scope))
      mediaError('MEDIA_INVALID_INPUT')
    if (scope === 'community_avatar' && (originalAvailable || mime !== 'image/jpeg' || bytes > AVATAR_UPLOAD_MAX_BYTES))
      mediaError('MEDIA_INVALID_IMAGE')
    if (originalAvailable !== undefined && typeof originalAvailable !== 'boolean')
      mediaError('MEDIA_INVALID_INPUT')
    if (originalAvailable && bytes > originalUploadMaxBytes)
      mediaError('MEDIA_IMAGE_TOO_LARGE')
    if (chunkBytes !== undefined && chunkBytes !== UPLOAD_CHUNK_BYTES)
      mediaError('MEDIA_INVALID_INPUT')
    if (!validId(requestId) || !positive(bytes) || bytes > policy.maxBytes || !policy.mimes.includes(mime))
      mediaError('MEDIA_INVALID_IMAGE')
    if (chunkBytes !== undefined && Math.ceil(bytes / chunkBytes) > MAX_UPLOAD_CHUNKS)
      mediaError('MEDIA_INVALID_IMAGE')
    const id = opaqueId()
    const sessionId = opaqueId()
    const requestKey = digest([environment, actor?.userId, actor?.generation, requestId])
    const requestFields = chunkBytes === undefined ? [bytes, mime] : [bytes, mime, chunkBytes]
    if (originalAvailable)
      requestFields.push('original')
    if (scope !== 'community_post')
      requestFields.push(scope)
    const requestDigest = digest(requestFields)
    const asset = await store.transact(async (tx) => {
      await requireActor(tx, actor, true)
      const existing = await tx.getReservation(requestKey)
      if (existing) {
        if (existing.digest !== requestDigest)
          mediaError('MEDIA_REQUEST_CONFLICT')
        return ownerAsset(tx, actor, existing.assetId)
      }
      if (!originalAvailable && chunkBytes !== undefined && bytes > MAX_COMPRESSED_UPLOAD_BYTES)
        mediaError('MEDIA_IMAGE_TOO_LARGE')
      const now = clock()
      const day = dayAt(policy.timeZone, now)
      const budgetId = digest([environment, actor.userId, actor.generation, day])
      const budget = await tx.getBudget(budgetId) || { reserved: 0, confirmed: 0, ...(actor.accountKey && { ownerUserId: actor.userId, ownerAccountKey: actor.accountKey, environment }) }
      const uploads = budget.uploads ?? 0
      if (!Number.isSafeInteger(uploads) || uploads < 0)
        mediaError('MEDIA_QUOTA_INCONSISTENT')
      if (uploads >= policy.dailyUploads)
        mediaError('MEDIA_QUOTA_EXCEEDED', 'MEDIA_DAILY_UPLOAD_LIMIT')
      if (bytes > policy.dailyBytes - budget.confirmed - budget.reserved)
        mediaError('MEDIA_QUOTA_EXCEEDED', 'MEDIA_DAILY_UPLOAD_BYTES')
      await chargeEnvironmentMedia(tx, { environment, day, kind: 'uploads', limits: [['count', policy.environmentDailyUploads, 1], ['bytes', policy.environmentDailyUploadBytes, bytes]] })
      const uploadUntil = now + policy.sessionMs
      const row = {
        id,
        environment,
        owner: { userId: actor.userId, generation: actor.generation, ...(actor.accountKey && { accountKey: actor.accountKey }) },
        scope,
        sessionId,
        state: 'reserved',
        expected: { bytes, mime },
        ...(originalAvailable && { originalAvailable: true }),
        ...(chunkBytes !== undefined && { uploadChunkBytes: chunkBytes }),
        budgetId,
        keys: { source: `media/${environment}/${id}/source`, original: `media/${environment}/${id}/original` },
        uploadUntil,
        expiresAt: uploadUntil + policy.unattachedMs,
        refCount: 0,
        policyVersion: policy.version,
      }
      await tx.putBudget(budgetId, { ...budget, reserved: budget.reserved + bytes, uploads: uploads + 1 })
      await tx.putAsset(row)
      await tx.putReservation(requestKey, { assetId: id, digest: requestDigest })
      return row
    })
    const status = viewStatus(asset, clock())
    if (!['reserved', 'uploading'].includes(asset.state))
      return status
    if (asset.uploadUntil <= clock() || asset.policyVersion !== policy.version)
      mediaError('MEDIA_SESSION_EXPIRED')
    // The port can only issue the same bounded write-once grant for this session.
    const uploadTarget = await objects.issueUpload({
      key: asset.keys.source,
      sessionId: asset.sessionId,
      owner: asset.owner,
      expiresAt: asset.uploadUntil,
      ...asset.expected,
    })
    return {
      ...status,
      sessionId: asset.sessionId,
      expiresAt: asset.uploadUntil,
      uploadTarget,
      ...(includeCreationHint && { chunkBytes: assetUploadChunkBytes(asset) }),
      ...(includeCreationHint && asset.id === id && { created: true }),
    }
  }

  async function submitReview(actor, assetId, reviewReadback) {
    enabled('review')
    const asset = await store.transact(async (tx) => {
      const current = await ownerAsset(tx, actor, assetId, true)
      const now = clock()
      if (current.policyVersion !== policy.version || current.expiresAt <= now)
        return current
      if (current.state === 'uploaded') {
        current.review = { attempt: 1, startedAt: now, expiresAt: Math.min(current.expiresAt, now + policy.reviewMs), ...(provider === 'ims' && { provider }) }
        current.state = 'pending_review'
        await tx.putAsset(current)
      }
      return current
    })
    const task = asset.review
    if (asset.state !== 'pending_review' || task.traceId || task.expiresAt <= clock() || asset.policyVersion !== policy.version
      || (task.provider ?? 'wechat') !== provider) {
      return viewStatus(asset, clock())
    }
    const version = asset.original.version
    const result = await review.submit({
      environment,
      assetId,
      attempt: task.attempt,
      version,
      original: asset.original,
      expiresAt: task.expiresAt,
      idempotencyKey: digest([environment, assetId, task.attempt, version]),
    }, reviewReadback)
    const synchronous = provider === 'ims'
    const traceId = synchronous ? result?.requestId : result
    if (!validId(traceId) || (synchronous && !validImsVerdict(result.verdict)))
      mediaError('MEDIA_REVIEW_UNAVAILABLE')
    return store.transact(async (tx) => {
      const current = await ownerAsset(tx, actor, assetId, true)
      if (current.state !== 'pending_review' || clock() >= task.expiresAt || current.review.attempt !== task.attempt
        || (current.review.provider ?? 'wechat') !== provider || current.original.version !== version) {
        return viewStatus(current, clock())
      }
      if (current.review.traceId && current.review.traceId !== traceId)
        mediaError('MEDIA_REVIEW_CONFLICT')
      if (!current.review.traceId) {
        const traceKey = digest([environment, traceId])
        if (await tx.getReviewTrace(traceKey))
          mediaError('MEDIA_REVIEW_CONFLICT')
        await tx.putReviewTrace(traceKey, assetId)
        current.review.traceId = traceId
        if (synchronous)
          applyReview(current, result.verdict)
        await tx.putAsset(current)
      }
      return viewStatus(current, clock())
    })
  }

  async function finishMediaUpload(actor, { assetId, sessionId } = {}) {
    enabled('upload')
    enabled('review')
    await charge(actor)
    const token = opaqueId()
    const asset = await store.transact(async (tx) => {
      const current = await ownerAsset(tx, actor, assetId, true)
      if (current.sessionId !== sessionId)
        mediaError('MEDIA_UNAVAILABLE')
      if (!['reserved', 'uploading'].includes(current.state))
        return current
      const now = clock()
      if (current.uploadUntil <= now || current.policyVersion !== policy.version)
        mediaError('MEDIA_SESSION_EXPIRED')
      if (current.finish?.until > now)
        mediaError('MEDIA_RETRY')
      current.state = 'uploading'
      current.finish = { token, until: Math.min(current.uploadUntil, now + policy.finishLeaseMs) }
      await tx.putAsset(current)
      return current
    })
    let reviewReadback
    if (asset.finish?.token === token) {
      // The adapter fences writes at until, checks the actual immutable version,
      // decodes under bounds and strips metadata without changing visible pixels.
      const result = await objects.prepareOriginal({
        keys: asset.keys,
        owner: asset.owner,
        sessionId,
        expected: asset.expected,
        limits: asset.scope === 'community_avatar'
          ? { maxBytes: Math.min(policy.maxBytes, AVATAR_UPLOAD_MAX_BYTES), maxEdge: Math.min(policy.maxEdge, AVATAR_UPLOAD_MAX_EDGE), maxPixels: Math.min(policy.maxPixels, AVATAR_UPLOAD_MAX_EDGE ** 2) }
          : { maxBytes: policy.maxBytes, maxEdge: policy.maxEdge, maxPixels: policy.maxPixels },
        until: asset.finish.until,
        captureReviewReadback: provider === 'ims',
      })
      await store.transact(async (tx) => {
        const current = await ownerAsset(tx, actor, assetId, true)
        const now = clock()
        if (current.state !== 'uploading' || current.finish?.token !== token || now >= current.finish.until)
          mediaError('MEDIA_RETRY')
        delete current.finish
        if (result?.kind === 'missing') {
          await tx.putAsset(current)
          return
        }
        const { source, original } = result || {}
        if (result?.kind === 'verified' && source.bytes === current.expected.bytes
          && checkObject(source, current.keys.source, current.expected, policy)
          && checkObject(original, current.keys.original, current.expected, policy)
          && source.width === original.width && source.height === original.height
          && (asset.scope !== 'community_avatar' || (original.width <= AVATAR_UPLOAD_MAX_EDGE && original.height <= AVATAR_UPLOAD_MAX_EDGE))) {
          current.source = objectRecord(source)
          current.original = objectRecord(original)
          current.sourceCleanupAt = now + policy.sourceRetentionMs
          current.state = provider === 'ims' && !validImsDimensions(original.width, original.height) ? 'quarantined' : 'uploaded'
        }
        else {
          current.state = 'quarantined'
        }
        await settleQuota(tx, current)
        await tx.putAsset(current)
      })
      if (result?.kind === 'missing')
        mediaError('MEDIA_UPLOAD_MISSING')
      reviewReadback = result?.reviewReadback
    }
    return submitReview(actor, assetId, reviewReadback)
  }

  async function acceptReviewCallback(raw) {
    enabled('review')
    // Only the trusted provider verifier can derive this envelope. It must
    // verify source authenticity and normalize provider success and verdict.
    if (provider === 'ims' || typeof review?.verifyCallback !== 'function')
      mediaError('MEDIA_INVALID_CALLBACK')
    const event = await review.verifyCallback(raw)
    if (!event || event.environment !== environment || !validId(event.assetId) || !validId(event.traceId)
      || !Number.isSafeInteger(event.occurredAt)) {
      mediaError('MEDIA_INVALID_CALLBACK')
    }
    return store.transact(async (tx) => {
      const asset = await tx.getAsset(event.assetId)
      const task = asset?.review
      const now = clock()
      if (asset?.state !== 'pending_review' || asset.environment !== environment
        || asset.policyVersion !== policy.version || (task.provider ?? 'wechat') !== 'wechat' || event.attempt !== task.attempt
        || event.version !== asset.original.version || event.occurredAt < task.startedAt
        || event.occurredAt > now || now >= task.expiresAt) {
        return 'ignored'
      }
      if (!task.traceId)
        return 'retry'
      if (task.traceId !== event.traceId)
        return 'ignored'
      const active = await tx.isActive(asset.owner, { write: true })
      applyReview(asset, active === true && event.succeeded === true ? event.verdict : 'failed')
      await tx.putAsset(asset)
      return 'applied'
    })
  }

  async function cancelMediaUpload(actor, assetId) {
    enabled('inFlight')
    await charge(actor)
    return store.transact(async (tx) => {
      const asset = await ownerAsset(tx, actor, assetId, true)
      if (asset.attachment || asset.state === 'attached')
        mediaError('MEDIA_UNAVAILABLE')
      if (!['delete_pending', 'deleting', 'deleted'].includes(asset.state)) {
        asset.state = 'delete_pending'
        asset.expiresAt = clock()
        await settleQuota(tx, asset)
        await tx.putAsset(asset)
      }
      return viewStatus(asset, clock())
    })
  }

  async function getMediaStatus(actor, assetId) {
    enabled('inFlight')
    await charge(actor)
    return store.transact(async tx => viewStatus(await ownerAsset(tx, actor, assetId), clock()))
  }

  async function authorizeMediaAccess(actor, input = {}, { tx, asset: loadedAsset, write = false } = {}) {
    enabled('access')
    const { postId, assetId, variant } = input
    if (!validId(postId) || !validId(assetId) || !variants.includes(variant))
      mediaError('MEDIA_UNAVAILABLE')
    if (!tx)
      return store.transact(transaction => authorizeMediaAccess(actor, input, { tx: transaction }))
    await requireActor(tx, actor, write)
    const asset = loadedAsset ?? await tx.getAsset(assetId)
    if (!asset || asset.id !== assetId || asset.environment !== environment || asset.state !== 'attached'
      || asset.hold || asset.suspension || asset.erasure || asset.original?.key !== `media/${environment}/${assetId}/original`
      || await tx.isActive(asset.owner, { write: false }) !== true) {
      mediaError('MEDIA_UNAVAILABLE')
    }
    if (asset.scope === 'product_feedback') {
      if (asset.attachment?.feedbackId !== postId)
        mediaError('MEDIA_UNAVAILABLE')
      const feedback = await tx.getProductFeedback(postId)
      if (!feedback || feedback.ownerUserId !== asset.owner.userId || feedback.ownerAccountKey !== asset.owner.accountKey
        || !hasFeedbackAsset(feedback, assetId) || await tx.canReadProductFeedback(actor, feedback) !== true) {
        mediaError('MEDIA_UNAVAILABLE')
      }
      return { original: asset.original, variant }
    }
    const post = await tx.getPost(postId)
    if (!post || post.id !== postId || post.visibility === 'hidden' || post.visibility === 'deleted'
      || await tx.canReadPost(actor, post) !== true || !post.mediaAssetIds?.includes(assetId)) {
      mediaError('MEDIA_UNAVAILABLE')
    }
    if (asset.scope !== 'community_post' || asset.attachment?.postId !== postId
      || asset.attachment.postRevision !== post.revision || asset.owner.userId !== post.authorUserId) {
      mediaError('MEDIA_UNAVAILABLE')
    }
    // Pure business authorization only. Actual byte delivery verifies the
    // immutable object/digest after reserving its I/O budget, then calls this
    // authorization again. Resolving a locator must not bypass read budgets.
    return { original: asset.original, variant }
  }

  async function resolveMediaAccess(actor, input) {
    enabled('access')
    await charge(actor)
    await authorizeMediaAccess(actor, input)
    // Issue only an authenticated gateway locator, never a storage bearer URL.
    // The gateway calls authorizeMediaAccess again on every delivery.
    const { postId, assetId, variant } = input
    const grant = await access.issue({ actor, postId, assetId, variant })
    if (!validId(grant?.locator))
      mediaError('MEDIA_UNAVAILABLE')
    return { locator: grant.locator }
  }

  return {
    originalUploadMaxBytes,
    reserveMediaUpload,
    finishMediaUpload,
    cancelMediaUpload,
    getMediaStatus,
    acceptReviewCallback,
    authorizeMediaAccess,
    resolveMediaAccess,
  }
}

module.exports = { createMediaService }
