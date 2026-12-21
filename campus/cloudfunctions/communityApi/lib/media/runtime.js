const { Buffer } = require('node:buffer')
const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto')
const { createMediaCleanup } = require('./cleanup')
const { CHUNK_BYTES, MAX_COMPRESSED_UPLOAD_BYTES, MAX_POST_IMAGES, MAX_UPLOAD_CHUNKS, UPLOAD_CHUNK_BYTES, addMediaUsage, assetUploadChunkBytes, assertPolicy, chargeEnvironmentMedia, chargeMediaRequest, dayAt, digest, isOwner, mediaError, requireActor, validId } = require('./common')
const { sha256 } = require('./image-codec')
const { createMediaObjects, chunkId } = require('./objects')
const { createMediaService } = require('./service')
const { actorFromUser, collections, createMediaStore } = require('./store')
const { cacheThumbnail, canDeriveThumbnail, deriveThumbnail, readCachedThumbnail } = require('./thumbnail')

// A 700,000-byte image encodes to at most 933,336 Base64 bytes, leaving room
// for the response envelope under the WeChat mini-program's 1 MB limit.
const SINGLE_ORIGINAL_MAX_BYTES = 700_000
const PREVIEW_CACHE_LIMIT = MAX_POST_IMAGES
const PREVIEW_CACHE_TTL_MS = 60_000

function keys(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key)))
    mediaError('MEDIA_INVALID_INPUT')
}

async function retryUploadConflict(operation) {
  try {
    return await operation()
  }
  catch (error) {
    if (error?.code === 'DATABASE_TRANSACTION_CONFLICT')
      mediaError('MEDIA_RETRY')
    throw error
  }
}

function createMediaRuntime({ db, cloud = {}, storage, environment, policy = {}, capabilities: requested = {}, review, fileIDPrefix, accessKey, now = Date.now, clock = now, verifyTrigger, stopRequested, maxFunctionMs, lateWriteGraceMs }) {
  const store = createMediaStore({ db, environment })
  const objects = createMediaObjects({ cloud, storage, store, environment, policy, fileIDPrefix, clock, maxFunctionMs, lateWriteGraceMs })
  let configured = false
  try {
    assertPolicy(policy)
    configured = validId(environment) && policy.maxImages <= 10 && Number.isSafeInteger(policy.maxDecodeBytes) && policy.maxDecodeBytes >= 1048576
      && policy.maxBytes <= policy.maxDecodeBytes && Math.ceil(policy.maxBytes / CHUNK_BYTES) <= 80
  }
  catch {}
  const verifiedReview = typeof review?.submit === 'function' && (review.provider === 'ims'
    ? requested.imsTransportVerified === true
    : requested.reviewTransportVerified === true && typeof review.verifyCallback === 'function')
  const privateNamespace = configured && requested.privateNamespaceConfirmed === true
  const privateStorage = privateNamespace && objects.configured
  const capabilities = Object.freeze({
    upload: privateStorage && verifiedReview && requested.review === true && requested.upload === true,
    inFlight: privateNamespace,
    review: configured && verifiedReview && requested.review === true,
    access: privateStorage && requested.access === true && typeof accessKey === 'string' && Buffer.byteLength(accessKey) >= 32
      && Number.isSafeInteger(policy.dailyReadBytes) && policy.dailyReadBytes > 0,
    // The legacy wx storage port still cannot grant deletion. The versioned
    // COS port also needs separate operational gates and a trusted worker.
    cleanup: privateStorage && objects.cleanupSafe === true && requested.cleanup === true && typeof verifyTrigger === 'function' && typeof stopRequested === 'function',
    erasureCleanup: privateStorage && objects.cleanupSafe === true && requested.cleanup === true && requested.erasureCleanup === true && typeof verifyTrigger === 'function' && typeof stopRequested === 'function',
  })
  const versionedRead = capabilities.access && storage?.configured === true
  const privateThumbnail = versionedRead && requested.thumbnailRuntimeVerified === true
  const previewCache = new Map()
  const charge = actor => chargeMediaRequest({ store, policy, environment, actor, clock })
  function enabled(name) {
    if (capabilities[name] !== true)
      mediaError('MEDIA_DISABLED')
  }
  async function uploadAsset(tx, actor, input, write = false) {
    await requireActor(tx, actor, write)
    const asset = validId(input.assetId) && await tx.getAsset(input.assetId)
    if (!isOwner(asset, actor) || asset.sessionId !== input.sessionId || asset.environment !== environment)
      mediaError('MEDIA_UNAVAILABLE')
    return asset
  }
  async function uploadChunk(actor, input) {
    enabled('upload')
    await charge(actor)
    keys(input, ['assetId', 'sessionId', 'index', 'base64', 'sha256'])
    if (!Number.isSafeInteger(input.index) || input.index < 0 || typeof input.base64 !== 'string' || input.base64.length > Math.ceil(CHUNK_BYTES / 3) * 4
      || !/^[a-f\d]{64}$/.test(input.sha256)) {
      mediaError('MEDIA_INVALID_INPUT')
    }
    const bytes = Buffer.from(input.base64, 'base64')
    if (!bytes.length || bytes.toString('base64') !== input.base64 || sha256(bytes) !== input.sha256)
      mediaError('MEDIA_INVALID_INPUT')
    return store.transact(async (tx) => {
      const asset = await uploadAsset(tx, actor, input, true)
      const chunkBytes = assetUploadChunkBytes(asset)
      const count = Math.ceil(asset.expected.bytes / chunkBytes)
      if (asset.uploadUntil <= clock() || !['reserved', 'uploading'].includes(asset.state))
        mediaError('MEDIA_SESSION_EXPIRED')
      if (asset.finish?.until > clock())
        mediaError('MEDIA_RETRY')
      const expected = Math.min(chunkBytes, asset.expected.bytes - input.index * chunkBytes)
      if (input.index >= count || bytes.length !== expected)
        mediaError('MEDIA_INVALID_INPUT')
      const id = chunkId(environment, asset, input.index)
      const existing = await tx.getChunk(id)
      if (existing) {
        if (existing.digest !== input.sha256 || existing.bytes !== bytes.length || existing.data !== input.base64)
          mediaError('MEDIA_REQUEST_CONFLICT')
        return { index: input.index, bytes: bytes.length, sha256: input.sha256, status: 'stored' }
      }
      await tx.putChunk(id, { assetId: asset.id, sessionId: asset.sessionId, environment, ownerUserId: actor.userId, ownerAccountKey: actor.accountKey, index: input.index, data: input.base64, digest: input.sha256, bytes: bytes.length, createdAt: clock(), expiresAt: asset.expiresAt })
      asset.stagingChunks = (asset.stagingChunks ?? 0) + 1
      await tx.putAsset(asset)
      return { index: input.index, bytes: bytes.length, sha256: input.sha256, status: 'stored' }
    })
  }
  async function inspectUpload(actor, input) {
    enabled('inFlight')
    await charge(actor)
    keys(input, ['assetId', 'sessionId'])
    return store.transact(async (tx) => {
      const asset = await uploadAsset(tx, actor, input)
      if (asset.expected.bytes > policy.maxBytes || !policy.mimes.includes(asset.expected.mime) || asset.policyVersion !== policy.version)
        mediaError('MEDIA_SESSION_EXPIRED')
      if (asset.uploadUntil <= clock() && ['reserved', 'uploading'].includes(asset.state))
        mediaError('MEDIA_SESSION_EXPIRED')
      const chunks = []
      // Query-free bounded point reads; split large manifests outside one tx
      // is unnecessary here because the response includes only metadata.
      const chunkBytes = assetUploadChunkBytes(asset)
      const count = Math.ceil(asset.expected.bytes / chunkBytes)
      if (count > MAX_UPLOAD_CHUNKS)
        mediaError('MEDIA_DISABLED')
      for (let index = 0; index < count; index++) {
        const chunk = await tx.getChunk(chunkId(environment, asset, index))
        if (chunk)
          chunks.push({ index, bytes: chunk.bytes, sha256: chunk.digest })
      }
      return { assetId: asset.id, state: asset.state, bytes: asset.expected.bytes, chunks, chunkBytes }
    })
  }
  const sign = value => createHmac('sha256', accessKey).update(value).digest('base64url')
  async function issueGrant(tx, actor, { postId, assetId, variant }, asset) {
    const nonce = randomBytes(12).toString('hex')
    const unsigned = `${assetId}_${nonce}`
    const locator = `${unsigned}_${sign(unsigned)}`
    const grants = Object.fromEntries(Object.entries(asset.accessGrants ?? {}).filter(([, grant]) => grant.expiresAt > clock() && grant.userId !== actor.userId))
    if (Object.keys(grants).length >= 128)
      mediaError('MEDIA_RETRY')
    grants[nonce] = { userId: actor.userId, generation: actor.generation, postId, assetId, variant, expiresAt: clock() + 120_000 }
    asset.accessGrants = grants
    await tx.putAsset(asset)
    return locator
  }
  let service
  const access = {
    async issue({ actor, postId, assetId, variant }) {
      enabled('access')
      const locator = await store.transact(async (tx) => {
        const asset = await tx.getAsset(assetId)
        await service.authorizeMediaAccess(actor, { postId, assetId, variant }, { tx, asset, write: true })
        return issueGrant(tx, actor, { postId, assetId, variant }, asset)
      })
      return { locator }
    },
  }
  service = createMediaService({ environment, policy, capabilities, store, objects, review, access, clock })
  function fileReceipt(actor, { postId, assetId, variant }, descriptor, imageSha256) {
    const receiptType = variant === 'thumb' ? 'cached-thumbnail-v1' : 'cached-file-v1'
    return sign(JSON.stringify([receiptType, environment, actor.userId, actor.generation, postId, assetId, variant, descriptor.versionId, descriptor.digest, imageSha256]))
  }
  async function verifyMediaFile(actor, input) {
    enabled('access')
    await charge(actor)
    keys(input, ['postId', 'assetId', 'variant', 'imageSha256', 'receipt'])
    const allowedVariant = input.variant === 'thumb' ? privateThumbnail : ['preview', 'original'].includes(input.variant)
    if (!versionedRead || !allowedVariant || typeof input.assetId !== 'string' || !/^[a-f\d]{32}$/.test(input.assetId)
      || typeof input.imageSha256 !== 'string' || !/^[a-f\d]{64}$/.test(input.imageSha256)
      || typeof input.receipt !== 'string' || !/^[\w-]{43}$/.test(input.receipt)) {
      mediaError('MEDIA_UNAVAILABLE')
    }
    const { asset, delivery } = await store.transact(async (tx) => {
      const asset = await tx.getAsset(input.assetId)
      const { original } = await service.authorizeMediaAccess(actor, input, { tx, asset })
      const source = asset.storage?.original
      if (!source?.versionId || source.digest !== original.digest || source.write?.status !== 'confirmed'
        || !timingSafeEqual(Buffer.from(fileReceipt(actor, input, source, input.imageSha256)), Buffer.from(input.receipt))) {
        mediaError('MEDIA_UNAVAILABLE')
      }
      const delivery = objects.planOriginalDelivery(asset, true)
      // Persist the object request count before I/O, in the same transaction as permission.
      addMediaUsage(asset, delivery.usage)
      await tx.putAsset(asset)
      return { asset, delivery }
    })
    await delivery.read()
    await store.transact(async (tx) => {
      const current = await tx.getAsset(input.assetId)
      const { original } = await service.authorizeMediaAccess(actor, input, { tx, asset: current })
      const source = current.storage?.original
      if (original.digest !== asset.original.digest || source?.versionId !== asset.storage.original.versionId
        || source?.digest !== asset.storage.original.digest || source?.write?.status !== 'confirmed') {
        mediaError('MEDIA_UNAVAILABLE')
      }
    })
    return { verified: true }
  }
  async function deliverChunk(actor, { assetId, index, nonce, firstRequest }) {
    const offset = index * CHUNK_BYTES
    const { request, asset, original, derived, reducePreview, wholeOriginal, locator, cachedDerivative, previewKey, sourceDelivery } = await store.transact(async (tx) => {
      const asset = await tx.getAsset(assetId)
      let request = firstRequest
      if (!request) {
        const grant = asset?.accessGrants?.[nonce]
        if (!grant || grant.userId !== actor.userId || grant.generation !== actor.generation)
          mediaError('MEDIA_UNAVAILABLE')
        if (grant.expiresAt <= clock())
          mediaError('MEDIA_LOCATOR_EXPIRED')
        request = { postId: grant.postId, assetId, variant: grant.variant }
      }
      const { original } = await service.authorizeMediaAccess(actor, request, { tx, asset, write: true })
      const descriptor = asset.storage?.original
      // Existing preview locators may already have delivered bytes from the
      // source, so only select a new representation on a direct first read.
      const reducePreview = privateThumbnail && firstRequest && request.variant === 'preview'
        && asset.originalAvailable !== true && original.bytes > CHUNK_BYTES && descriptor?.versionId
        && descriptor.write?.status === 'confirmed' && canDeriveThumbnail(original, policy)
      const derived = (privateThumbnail && request.variant === 'thumb')
        || (asset.originalAvailable === true && request.variant !== 'original') || reducePreview
      const wholeOriginal = firstRequest?.fullOriginal === true && request.variant === 'original'
        && original.bytes > CHUNK_BYTES && original.bytes <= SINGLE_ORIGINAL_MAX_BYTES
      const partCount = derived || wholeOriginal ? 1 : Math.ceil(original.bytes / CHUNK_BYTES)
      if (!Number.isSafeInteger(original.bytes) || original.bytes < 1 || original.bytes > policy.maxBytes || index >= partCount)
        mediaError('MEDIA_UNAVAILABLE')
      let cachedDerivative
      let previewKey
      if (derived && privateThumbnail && descriptor?.versionId && descriptor.write?.status === 'confirmed'
        && descriptor.digest === original.digest) {
        if (request.variant === 'thumb') {
          cachedDerivative = readCachedThumbnail(asset)
        }
        else {
          previewKey = JSON.stringify([descriptor.path, descriptor.versionId, descriptor.digest, original.bytes, original.mime, original.width, original.height])
          const cached = previewCache.get(previewKey)
          if (cached?.until > clock())
            cachedDerivative = cached.bytes
          else
            previewCache.delete(previewKey)
        }
      }
      // A cache hit only sends the derivative. Cold reads still reserve the
      // whole source size and response allowance before any storage read.
      const responseLimit = wholeOriginal ? original.bytes : Math.min(CHUNK_BYTES, derived ? policy.maxBytes : original.bytes - offset)
      const amount = cachedDerivative?.length ?? original.bytes + responseLimit
      const day = dayAt(policy.timeZone, clock())
      const key = digest(['read', environment, actor.userId, actor.generation, day])
      const budget = await tx.getBudget(key) ?? { confirmed: 0, reserved: 0, ownerUserId: actor.userId, ownerAccountKey: actor.accountKey, environment, kind: 'read' }
      if (budget.confirmed + amount > policy.dailyReadBytes)
        mediaError('MEDIA_QUOTA_EXCEEDED', 'MEDIA_DAILY_READ_LIMIT')
      await chargeEnvironmentMedia(tx, { environment, day, kind: 'read', limits: [['bytes', policy.environmentDailyReadBytes, amount]] })
      await tx.putBudget(key, { ...budget, confirmed: budget.confirmed + amount })
      const sourceDelivery = derived && privateThumbnail ? objects.planOriginalDelivery(asset, !!cachedDerivative) : undefined
      if (sourceDelivery) {
        // Keep storage accounting durable before IO without a second transaction.
        addMediaUsage(asset, sourceDelivery.usage)
        await tx.putAsset(asset)
      }
      const locator = firstRequest && partCount > 1 ? await issueGrant(tx, actor, request, asset) : undefined
      return { request, asset, original, derived, reducePreview, wholeOriginal, locator, cachedDerivative, previewKey, sourceDelivery }
    })
    let chunk = cachedDerivative
    let previewFallback = false
    let newThumbnail
    let newPreview
    const requestSourceVersion = asset.storage?.original?.versionId
    if (derived) {
      const descriptor = asset?.storage?.original
      if (descriptor?.digest !== original.digest || (privateThumbnail && (!descriptor.versionId || descriptor.write?.status !== 'confirmed')))
        mediaError('MEDIA_UNAVAILABLE')
      if (chunk)
        await sourceDelivery.read()
      if (!chunk) {
        const source = await (sourceDelivery ? sourceDelivery.read() : objects.readOriginal(asset))
        if (!source)
          mediaError('MEDIA_UNAVAILABLE')
        try {
          chunk = deriveThumbnail(source, original, policy, CHUNK_BYTES, request.variant)
          if (privateThumbnail && request.variant === 'thumb')
            newThumbnail = cacheThumbnail(chunk, descriptor)
          newPreview = previewKey && chunk
        }
        catch (error) {
          if (!reducePreview || error?.code !== 'MEDIA_UNAVAILABLE')
            throw error
          // Keep previously readable images available if the codec cannot
          // produce a preview from a verified source.
          previewFallback = true
          chunk = source.subarray(0, CHUNK_BYTES)
        }
      }
    }
    else {
      chunk = wholeOriginal ? await objects.readOriginal(asset) : await objects.readOriginalChunk(asset, index)
    }
    if (!chunk)
      mediaError('MEDIA_UNAVAILABLE')
    // The second check blocks a hide/erase committed during storage I/O.
    const deliveredDerivative = derived && !previewFallback
    const fallbackLocator = await store.transact(async (tx) => {
      const asset = await tx.getAsset(assetId)
      const current = await service.authorizeMediaAccess(actor, request, { tx, asset })
      if (current.original.digest !== original.digest
        || (requestSourceVersion && asset.storage?.original?.versionId !== requestSourceVersion)) {
        mediaError('MEDIA_UNAVAILABLE')
      }
      if (newThumbnail && asset.storage?.original?.versionId === newThumbnail.sourceVersion)
        asset.thumbnail = newThumbnail
      addMediaUsage(asset, { deliveredBytes: chunk.length, deliveredChunks: 1, ...(deliveredDerivative && request.variant === 'thumb' && { thumbnailDeliveries: 1, thumbnailBytes: chunk.length }), ...(deliveredDerivative && request.variant === 'preview' && { previewDeliveries: 1, previewBytes: chunk.length }) })
      if (previewFallback)
        return issueGrant(tx, actor, request, asset)
      await tx.putAsset(asset)
    })
    // Keep at most one grid of derived bytes per warm instance. Every reuse
    // still checks the source version and the current actor and post.
    if (newPreview) {
      if (previewCache.size >= PREVIEW_CACHE_LIMIT)
        previewCache.delete(previewCache.keys().next().value)
      previewCache.set(previewKey, { bytes: newPreview, until: clock() + PREVIEW_CACHE_TTL_MS })
    }
    const totalBytes = deliveredDerivative ? chunk.length : original.bytes
    const hash = sha256(chunk)
    const imageSha256 = deliveredDerivative ? hash : original.digest
    const done = offset + chunk.length === totalBytes
    const source = asset.storage?.original
    const mayVerifyFile = request.variant !== 'thumb' || (privateThumbnail && deliveredDerivative)
    const receipt = versionedRead && done && mayVerifyFile && source?.versionId && source.write?.status === 'confirmed'
      ? fileReceipt(actor, request, source, imageSha256)
      : undefined
    const continuation = locator ?? fallbackLocator
    return { index, offset, bytes: totalBytes, mime: original.mime, sha256: hash, imageSha256, base64: chunk.toString('base64'), done, variant: request.variant, ...(receipt && { receipt }), ...(deliveredDerivative && { derived: true }), ...(asset.originalAvailable === true && { originalAvailable: true }), ...(continuation && { locator: continuation }) }
  }
  async function readChunk(actor, input) {
    enabled('access')
    await charge(actor)
    keys(input, ['locator', 'index'])
    if (typeof input.locator !== 'string' || !/^[a-f\d]{32}_[a-f\d]{24}_[\w-]{43}$/.test(input.locator) || !Number.isSafeInteger(input.index) || input.index < 0)
      mediaError('MEDIA_UNAVAILABLE')
    const unsigned = input.locator.slice(0, 57)
    if (!timingSafeEqual(Buffer.from(sign(unsigned)), Buffer.from(input.locator.slice(58))))
      mediaError('MEDIA_UNAVAILABLE')
    return deliverChunk(actor, { assetId: input.locator.slice(0, 32), index: input.index, nonce: input.locator.slice(33, 57) })
  }
  async function readFirstChunk(actor, input) {
    enabled('access')
    await charge(actor)
    keys(input, ['postId', 'assetId', 'variant', 'fullOriginal'])
    if (input.fullOriginal !== undefined && (input.fullOriginal !== true || input.variant !== 'original'))
      mediaError('MEDIA_INVALID_INPUT')
    if (!/^[a-f\d]{32}$/.test(input.assetId) || (input.variant === 'thumb' && !privateThumbnail))
      mediaError('MEDIA_UNAVAILABLE')
    return deliverChunk(actor, { assetId: input.assetId, index: 0, firstRequest: input })
  }
  function clientPolicy() {
    return { available: capabilities.upload || capabilities.access, upload: capabilities.upload, access: capabilities.access, directRead: capabilities.access, ...(capabilities.upload && policy.mimes.includes('image/jpeg') && { avatarUpload: true }), ...(capabilities.access && { singleOriginalMaxBytes: SINGLE_ORIGINAL_MAX_BYTES }), ...(versionedRead && { verifyMediaFile: true }), ...(privateThumbnail && { verifyMediaThumbnail: true }), maxImages: configured ? Math.min(policy.maxImages, MAX_POST_IMAGES) : 0, maxBytes: configured ? policy.maxBytes : 0, ...(configured && { maxImageEdge: policy.maxEdge, maxImagePixels: Math.min(policy.maxPixels, Math.floor(policy.maxDecodeBytes / 8)) }), mimes: configured ? policy.mimes : [], chunkBytes: CHUNK_BYTES, ...(capabilities.upload && { uploadChunkBytes: UPLOAD_CHUNK_BYTES, uploadMaxBytes: Math.min(policy.maxBytes, MAX_COMPRESSED_UPLOAD_BYTES), originalUploadMaxBytes: service.originalUploadMaxBytes }), thumbnailMode: privateThumbnail ? 'private-derived' : 'original-fallback' }
  }
  async function verifyOriginalsForRestore(post) {
    const ids = post.recoverableMediaAssetIds?.length ? post.recoverableMediaAssetIds : post.mediaAssetIds ?? []
    const result = new Map()
    for (const id of ids) {
      const asset = await store.transact(tx => tx.getAsset(id))
      if (asset?.original)
        result.set(id, await objects.head(asset.original.key))
    }
    return result
  }
  async function eraseRow(tx, collection, row, user, time = clock()) {
    if (!Object.values(collections).includes(collection))
      return
    if (collection === collections.assets) {
      const asset = { ...row }
      asset.accessGrants = Object.fromEntries(Object.entries(asset.accessGrants ?? {}).filter(([, grant]) => grant.userId !== user.publicUserId))
      if (asset.owner?.userId === user.publicUserId) {
        asset.erasure = true
        asset.accessGrants = {}
        delete asset.thumbnail
        if (asset.state !== 'deleted') {
          // An in-flight cleanup worker finalizes only from `deleting`. Keep
          // that fence so its confirmed physical result can close this ledger.
          if (asset.state !== 'deleting')
            asset.state = 'delete_pending'
          asset.expiresAt = time
        }
        // Keep ownership and candidate descriptors until a verified physical
        // cleanup has settled. The finalizer must not report completion early.
      }
      await tx.set(collection, row._id, asset)
    }
    else if (row.ownerUserId === user.publicUserId) {
      if (collection === collections.chunks) {
        const asset = await tx.get(collections.assets, row.assetId)
        if (asset && asset.state !== 'deleted')
          return
      }
      await tx.remove(collection, row._id)
    }
  }
  const cleanup = createMediaCleanup({ environment, policy, capabilities, store, objects, verifyTrigger, stopRequested, clock })
  const methods = {
    reserveMediaUpload: (actor, input) => retryUploadConflict(() => service.reserveMediaUpload(actor, input, { includeCreationHint: true })),
    finishMediaUpload: (actor, input) => retryUploadConflict(() => service.finishMediaUpload(actor, input)),
    getMediaStatus: (actor, input) => retryUploadConflict(() => service.getMediaStatus(actor, input.assetId)),
    cancelMediaUpload: (actor, input) => retryUploadConflict(() => service.cancelMediaUpload(actor, input.assetId)),
    resolveMediaAccess: service.resolveMediaAccess,
    uploadMediaChunk: (actor, input) => retryUploadConflict(() => uploadChunk(actor, input)),
    inspectMediaUpload: (actor, input) => retryUploadConflict(() => inspectUpload(actor, input)),
    readMediaChunk: readChunk,
    readMediaFirstChunk: readFirstChunk,
    verifyMediaFile,
  }
  const actions = Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, (input, user) => method(actorFromUser(user), input)]))
  actions.getMediaCapabilities = async (_input, user) => {
    if (configured)
      await charge(actorFromUser(user))
    return clientPolicy()
  }
  return { environment, policy, reviewProvider: review?.provider === 'ims' ? 'ims' : 'wechat', capabilities, objects, service, cleanup, store, actorFromUser, uploadChunk, inspectUpload, readChunk, actions, clientPolicy, verifyOriginalsForRestore, eraseRow, privacyStages: Object.values(collections) }
}

module.exports = { createMediaRuntime }
