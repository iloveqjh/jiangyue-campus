const { Buffer } = require('node:buffer')
const { setTimeout: delay } = require('node:timers/promises')
const { addMediaUsage, chargeEnvironmentMedia, dayAt, digest, mediaError, positive, validId, validImsVerdict } = require('./common')
const { sha256 } = require('./image-codec')
const { MAX_IMS_IMAGE_BYTES, validImsDimensions } = require('./ims-client')
const { createMediaStore } = require('./store')

function sameStoredObject(original, other) {
  return !!other && original.path === other.path && original.versionId === other.versionId
    && original.digest === other.digest && original.bytes === other.bytes
}

function createImsReview({ db, storage, client, environment, policy = {}, fileIDPrefix, transportVerified = false, useSignedUrl = false, clock = Date.now }) {
  const dailyAttempts = policy.environmentDailyImsReviews ?? policy.environmentDailyUploads
  const store = createMediaStore({ db, environment })
  const configured = positive(dailyAttempts) && transportVerified === true && client?.configured === true
    && (useSignedUrl ? typeof client.reviewUrl === 'function' && typeof storage?.reviewUrl === 'function' : typeof client.review === 'function')
    && storage?.configured === true && typeof storage.read === 'function' && validId(environment)
    && typeof fileIDPrefix === 'string' && fileIDPrefix.startsWith(`cloud://${environment}.`)

  async function registered(tx, task, accountUsage) {
    const asset = await tx.get('media_assets', task.assetId)
    const original = asset?.storage?.original
    const owner = asset?.owner?.accountKey && await tx.get('users', asset.owner.accountKey)
    if (!asset || asset.environment !== environment || asset.state !== 'pending_review' || asset.suspension || asset.erasure || asset.hold
      || asset.review?.provider !== 'ims' || asset.review.attempt !== task.attempt || asset.review.expiresAt !== task.expiresAt
      || asset.review.expiresAt <= clock() || asset.original?.version !== task.version || original?.digest !== task.version
      || original.path !== `${asset.keys?.original}/${task.version}` || original.fileID !== `${fileIDPrefix}${original.path}`
      || typeof original.versionId !== 'string' || !original.versionId || !Number.isSafeInteger(original.bytes)
      || original.bytes < 1 || original.bytes > MAX_IMS_IMAGE_BYTES || !owner || owner.deletion
      || !validImsDimensions(asset.original?.width, asset.original?.height) || original.bytes !== asset.original.bytes
      || owner.publicUserId !== asset.owner.userId) {
      mediaError('MEDIA_REVIEW_UNAVAILABLE')
    }
    accountUsage?.(asset, original)
    await tx.set('users', owner._id, owner)
    await tx.set('media_assets', asset._id, asset)
    return { asset, original }
  }

  function priorResult(prior) {
    if (!prior)
      return undefined
    if (prior.status === 'completed' && validId(prior.requestId) && validImsVerdict(prior.verdict))
      return { requestId: prior.requestId, verdict: prior.verdict }
    mediaError('MEDIA_REVIEW_UNCERTAIN')
  }

  async function submit(task, readback) {
    if (!configured || task.environment !== environment || !validId(task.assetId) || !validId(task.idempotencyKey))
      mediaError('MEDIA_REVIEW_UNAVAILABLE')
    const key = `ims_submit_${digest([environment, task.assetId, task.attempt, task.version])}`
    const prepared = await db.transaction(async (tx) => {
      const prior = await tx.get('media_review_traces', key)
      let reuseReadback = false
      const { original } = await registered(tx, task, prior
        ? undefined
        : (current, descriptor) => {
            reuseReadback = sameStoredObject(descriptor, readback) && Buffer.isBuffer(readback.body)
              && readback.body.length === descriptor.bytes
            if (!reuseReadback)
              addMediaUsage(current, { originalReadRequests: 1, originalReadBytes: descriptor.bytes, nativeMetadataRequestUpperBound: 5 })
          })
      return { original, result: priorResult(prior), reuseReadback }
    })
    if (prepared.result)
      return prepared.result

    const original = prepared.original
    let bytes = prepared.reuseReadback ? readback.body : undefined
    if (!prepared.reuseReadback) {
      try {
        bytes = await storage.read({ key: original.path, version: original.versionId, digest: original.digest, bytes: original.bytes })
      }
      catch {
        mediaError('MEDIA_RETRY')
      }
    }
    if (!Buffer.isBuffer(bytes) || bytes.length !== original.bytes || sha256(bytes) !== original.digest)
      mediaError('MEDIA_REVIEW_UNAVAILABLE')

    let signedUrl
    if (useSignedUrl) {
      try {
        const signed = await storage.reviewUrl({ key: original.path, version: original.versionId, ttlSeconds: 300 })
        signedUrl = signed?.url
      }
      catch {
        mediaError('MEDIA_RETRY')
      }
      if (typeof signedUrl !== 'string' || !signedUrl)
        mediaError('MEDIA_RETRY')
    }

    // Reading storage may be retried before a paid request is claimed.
    const replay = await db.transaction(async (tx) => {
      const prior = await tx.get('media_review_traces', key)
      const chargeReview = (current, descriptor) => addMediaUsage(current, {
        imsReviewRequests: 1,
        // IMS can retry a timed-out download once. Count both possible reads.
        ...(useSignedUrl && { originalReadRequests: 2, originalReadBytes: 2 * descriptor.bytes }),
      })
      const registeredAsset = await registered(tx, task, prior ? undefined : chargeReview)
      const result = priorResult(prior)
      if (result)
        return result
      if (!sameStoredObject(registeredAsset.original, original))
        mediaError('MEDIA_REVIEW_CONFLICT')
      await chargeEnvironmentMedia(store.forTransaction(tx), {
        environment,
        day: dayAt(policy.timeZone, clock()),
        kind: 'ims-reviews',
        limits: [['count', dailyAttempts, 1]],
      })
      await tx.set('media_review_traces', key, {
        assetId: task.assetId,
        environment,
        ownerUserId: registeredAsset.asset.owner.userId,
        ownerAccountKey: registeredAsset.asset.owner.accountKey,
        status: 'submitting',
        expiresAt: task.expiresAt,
      })
      return undefined
    })
    if (replay)
      return replay

    let result
    try {
      result = useSignedUrl ? await client.reviewUrl(signedUrl) : await client.review(bytes)
      if (!validId(result?.requestId) || !validImsVerdict(result.verdict))
        mediaError('MEDIA_REVIEW_UNCERTAIN')
    }
    catch {
      await db.transaction(async (tx) => {
        const row = await tx.get('media_review_traces', key)
        if (row?.status === 'submitting')
          await tx.set('media_review_traces', key, { ...row, status: 'uncertain' })
      })
      mediaError('MEDIA_REVIEW_UNCERTAIN')
    }

    const recordResult = async (tx) => {
      const registeredAsset = await registered(tx, task)
      if (!sameStoredObject(registeredAsset.original, original))
        mediaError('MEDIA_REVIEW_CONFLICT')
      const row = await tx.get('media_review_traces', key)
      if (row?.status !== 'submitting')
        mediaError('MEDIA_REVIEW_CONFLICT')
      await tx.set('media_review_traces', key, { ...row, status: 'completed', requestId: result.requestId, verdict: result.verdict })
    }
    // The provider already returned. Retry only the result write if another
    // photo briefly holds the account lock; never repeat the paid request.
    for (let attempt = 0; ; attempt++) {
      try {
        await db.transaction(recordResult)
        break
      }
      catch (error) {
        if (error?.code !== 'DATABASE_TRANSACTION_CONFLICT' || attempt >= 2)
          throw error
        await delay(80 * 2 ** attempt + Math.floor(Math.random() * 80))
      }
    }
    return result
  }

  return { configured, provider: 'ims', submit }
}

module.exports = { createImsReview }
