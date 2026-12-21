const { Buffer } = require('node:buffer')
const { CHUNK_BYTES, addMediaUsage, assetUploadChunkBytes, digest, mediaError, objectMatches, opaqueId, validId } = require('./common')
const { sanitizeImage, sha256 } = require('./image-codec')

const chunkId = (environment, asset, index) => digest([environment, asset.id, asset.sessionId, index])
const missing = error => error?.errCode === -503003 || error?.code === 'STORAGE_FILE_NONEXIST'

function createMediaObjects({ cloud, storage, store, environment, policy, fileIDPrefix, clock, maxFunctionMs = 60_000, lateWriteGraceMs = 120_000 }) {
  const prefixValid = typeof fileIDPrefix === 'string' && /^cloud:\/\/[\w.-]+\/$/.test(fileIDPrefix)
    && (fileIDPrefix.startsWith(`cloud://${environment}.`) || fileIDPrefix === `cloud://${environment}/`)
  let cached
  const versioned = storage?.configured === true
  async function assetForKey(key) {
    const parts = typeof key === 'string' ? key.split('/') : []
    if (parts.length !== 4 || parts[0] !== 'media' || parts[1] !== environment || !validId(parts[2]) || !['source', 'original'].includes(parts[3]))
      mediaError('MEDIA_UNAVAILABLE')
    const asset = await store.transact(tx => tx.getAsset(parts[2]))
    if (!asset || asset.keys?.[parts[3]] !== key)
      mediaError('MEDIA_UNAVAILABLE')
    return { asset, role: parts[3] }
  }
  async function usage(id, changes) {
    await store.transact(async (tx) => {
      const asset = await tx.getAsset(id)
      if (!asset)
        return
      addMediaUsage(asset, changes)
      await tx.putAsset(asset)
    })
  }
  function validateOriginal(descriptor, asset) {
    if (!Number.isSafeInteger(policy.maxBytes) || policy.maxBytes < 1 || Math.ceil(policy.maxBytes / CHUNK_BYTES) > 80)
      mediaError('MEDIA_DISABLED')
    if (!Number.isSafeInteger(descriptor.bytes) || descriptor.bytes < 1 || descriptor.bytes > policy.maxBytes
      || typeof descriptor.digest !== 'string' || !/^[a-f\d]{64}$/.test(descriptor.digest)
      || !prefixValid || descriptor.path !== `${asset.keys?.original}/${descriptor.digest}`
      || descriptor.fileID !== `${fileIDPrefix}${descriptor.path}`) {
      mediaError('MEDIA_OBJECT_CHANGED')
    }
    // During upload confirmation asset.original is intentionally not set yet.
    // Existing published/recoverable originals must retain their exact record.
    const original = asset.original
    if (original && (descriptor.bytes !== original.bytes || descriptor.digest !== original.digest
      || descriptor.path !== `${original.key}/${original.digest}` || !objectMatches(original, descriptor.record)
      || descriptor.record.bytes !== original.bytes || descriptor.record.mime !== original.mime
      || descriptor.record.width !== original.width || descriptor.record.height !== original.height)) {
      mediaError('MEDIA_OBJECT_CHANGED')
    }
  }
  async function chunks(asset) {
    const chunkBytes = assetUploadChunkBytes(asset)
    const count = Math.ceil(asset.expected.bytes / chunkBytes)
    // Session chunks are immutable. Bound base64 per query for both protocols.
    const batchSize = chunkBytes === CHUNK_BYTES ? 2 : 4
    const rows = []
    for (let index = 0; index < count; index += batchSize) {
      const keys = Array.from({ length: Math.min(batchSize, count - index) }, (_, offset) => chunkId(environment, asset, index + offset))
      rows.push(...await store.readChunks(keys))
    }
    return rows
  }
  async function sourceBytes(asset) {
    const rows = await chunks(asset)
    if (rows.some(row => !row))
      return null
    const buffers = rows.map((row, index) => {
      const bytes = Buffer.from(row.data, 'base64')
      if (row.assetId !== asset.id || row.sessionId !== asset.sessionId || row.index !== index || row.bytes !== bytes.length || row.digest !== sha256(bytes))
        mediaError('MEDIA_INVALID_IMAGE')
      return bytes
    })
    const bytes = Buffer.concat(buffers)
    if (bytes.length !== asset.expected.bytes)
      mediaError('MEDIA_INVALID_IMAGE')
    await usage(asset.id, { stagingReadBytes: bytes.length, stagingReadOperations: rows.length })
    return bytes
  }
  async function readOriginal(asset, { fresh = false, onVerified } = {}) {
    let descriptor = asset?.storage?.original
    if (!descriptor)
      return null
    validateOriginal(descriptor, asset)
    if (descriptor.versionId && !versioned)
      mediaError('MEDIA_DISABLED')
    if (versioned && !descriptor.versionId) {
      if (!descriptor.write?.id)
        mediaError('MEDIA_OBJECT_CHANGED')
      await usage(asset.id, { nativeMetadataRequestUpperBound: 15 })
      const id = await storage.reconcile(descriptor.path, descriptor.write.id, descriptor.digest, descriptor.bytes)
      if (!id) {
        if (descriptor.write.status === 'prepared')
          return null
        // A crash between intent and PUT, or an unknown PUT, is not proof that
        // no object can arrive later. Keep the owner/tombstone for investigation.
        mediaError('MEDIA_WRITE_UNCERTAIN')
      }
      descriptor = await store.transact(async (tx) => {
        const current = await tx.getAsset(asset.id)
        if (current?.storage?.original?.write?.id !== descriptor.write.id)
          mediaError('MEDIA_OBJECT_CHANGED')
        current.storage.original.versionId = id
        current.storage.original.write.status = 'confirmed'
        await tx.putAsset(current)
        return current.storage.original
      })
    }
    // Reconciliation re-reads persisted metadata; validate that newer snapshot
    // before cache lookup, source accounting, or any object-body request.
    validateOriginal(descriptor, asset)
    const cachedOriginal = !fresh && cachedOriginalFor(descriptor)
    if (cachedOriginal) {
      await usage(asset.id, { cacheHits: 1 })
      return cachedOriginal.bytes
    }
    // Charge worst-case source bytes before the SDK request, including timeout.
    await usage(asset.id, originalReadUsage(descriptor))
    return downloadOriginal(descriptor, onVerified)
  }
  function cachedOriginalFor(descriptor) {
    const candidate = cached
    return candidate?.fileID === descriptor.fileID && candidate.versionId === descriptor.versionId
      && candidate.digest === descriptor.digest && candidate.bytes.length === descriptor.bytes && candidate.until > clock()
      ? candidate
      : undefined
  }
  function originalReadUsage(descriptor) {
    return { originalReadRequests: 1, originalReadBytes: descriptor.bytes, ...(versioned && { nativeMetadataRequestUpperBound: 5 }) }
  }
  async function downloadOriginal(descriptor, onVerified) {
    let result
    try {
      result = versioned
        ? { fileContent: await storage.read({ key: descriptor.path, version: descriptor.versionId, digest: descriptor.digest, bytes: descriptor.bytes }) }
        : await cloud.downloadFile({ fileID: descriptor.fileID })
    }
    catch (error) {
      if (missing(error))
        return null
      mediaError('MEDIA_RETRY')
    }
    const bytes = result?.fileContent
    if (versioned && bytes === null)
      return null
    if (!Buffer.isBuffer(bytes) || bytes.length !== descriptor.bytes || bytes.length > policy.maxBytes || sha256(bytes) !== descriptor.digest)
      mediaError('MEDIA_OBJECT_CHANGED')
    // One bounded object per instance. Cache never stores authorization.
    cached = { fileID: descriptor.fileID, versionId: descriptor.versionId, digest: descriptor.digest, bytes, until: clock() + 30_000 }
    onVerified?.({ path: descriptor.path, versionId: descriptor.versionId, digest: descriptor.digest, bytes: descriptor.bytes, body: bytes })
    return bytes
  }
  function planOriginalDelivery(asset, metadataOnly) {
    const descriptor = asset.storage?.original
    if (!versioned || !descriptor?.versionId || descriptor.write?.status !== 'confirmed')
      mediaError('MEDIA_UNAVAILABLE')
    validateOriginal(descriptor, asset)
    if (metadataOnly) {
      return {
        usage: { nativeMetadataRequestUpperBound: 1 },
        read: () => storage.stat({ key: descriptor.path, version: descriptor.versionId, digest: descriptor.digest, bytes: descriptor.bytes }),
      }
    }
    const cachedOriginal = cachedOriginalFor(descriptor)
    return cachedOriginal
      ? { usage: { cacheHits: 1 }, read: () => cachedOriginal.bytes }
      : { usage: originalReadUsage(descriptor), read: () => downloadOriginal(descriptor) }
  }
  async function readOriginalChunk(asset, index) {
    const descriptor = asset?.storage?.original
    const original = asset?.original
    if (!descriptor)
      return null
    validateOriginal(descriptor, asset)
    if (!Number.isSafeInteger(original?.bytes) || original.bytes < 1 || original.bytes > policy.maxBytes
      || !Number.isSafeInteger(index) || index < 0 || index >= Math.ceil(original.bytes / CHUNK_BYTES)) {
      mediaError('MEDIA_UNAVAILABLE')
    }
    const manifest = descriptor.chunkManifest
    const hasManifest = Object.hasOwn(descriptor, 'chunkManifest')
    if (hasManifest && (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
      || Object.keys(manifest).some(key => !['digest', 'bytes', 'chunkBytes', 'hashes'].includes(key))
      || manifest.digest !== descriptor.digest || manifest.digest !== original.digest || !/^[a-f\d]{64}$/.test(manifest.digest)
      || manifest.bytes !== descriptor.bytes || manifest.bytes !== original.bytes || manifest.chunkBytes !== CHUNK_BYTES
      || descriptor.path !== `${original.key}/${original.digest}` || !objectMatches(original, descriptor.record)
      || descriptor.record.bytes !== original.bytes || descriptor.record.mime !== original.mime
      || !Array.isArray(manifest.hashes) || manifest.hashes.length > 80 || manifest.hashes.length !== Math.ceil(original.bytes / CHUNK_BYTES)
      || !Array.from(manifest.hashes).every(hash => typeof hash === 'string' && /^[a-f\d]{64}$/.test(hash)))) {
      mediaError('MEDIA_OBJECT_CHANGED')
    }
    const offset = index * CHUNK_BYTES
    const length = Math.min(CHUNK_BYTES, original.bytes - offset)
    if (!versioned || !hasManifest) {
      // No implicit data migration or trust in metadata-only chunk hashes.
      // Legacy objects keep full-image verification and its conservative cost.
      await usage(asset.id, { fullReadFallbackChunks: 1 })
      const bytes = await readOriginal(asset)
      return bytes ? bytes.subarray(offset, offset + length) : null
    }
    if (!descriptor.versionId || descriptor.write?.status !== 'confirmed' || typeof storage.readRange !== 'function')
      mediaError('MEDIA_OBJECT_CHANGED')
    if (cached?.fileID === descriptor.fileID && cached.versionId === descriptor.versionId && cached.digest === descriptor.digest
      && cached.bytes.length === descriptor.bytes && cached.until > clock()) {
      const part = cached.bytes.subarray(offset, offset + length)
      if (sha256(part) !== manifest.hashes[index])
        mediaError('MEDIA_OBJECT_CHANGED')
      await usage(asset.id, { cacheHits: 1 })
      return part
    }
    // Keep the full-object byte reservation even for Range. A timeout or an
    // ignored Range is not proof of cheap egress; validated bytes are separate.
    await usage(asset.id, { originalReadRequests: 1, originalReadBytes: descriptor.bytes, nativeMetadataRequestUpperBound: 5, rangeReadRequests: 1, rangeExpectedBytes: length })
    const part = await storage.readRange({ key: descriptor.path, version: descriptor.versionId, digest: descriptor.digest, bytes: descriptor.bytes, offset, length, chunkDigest: manifest.hashes[index] })
    if (part === null)
      return null
    if (!Buffer.isBuffer(part) || part.length !== length || sha256(part) !== manifest.hashes[index])
      mediaError('MEDIA_OBJECT_CHANGED')
    await usage(asset.id, { rangeValidatedBytes: part.length })
    return part
  }
  function record(key, image, bytes) {
    const hash = sha256(bytes)
    return { key, version: hash, etag: hash, digest: hash, bytes: bytes.length, mime: image.mime, width: image.width, height: image.height }
  }
  async function head(key, { audit = false } = {}) {
    const { asset, role } = await assetForKey(key)
    if (role === 'original') {
      if (asset.storage?.original)
        validateOriginal(asset.storage.original, asset)
      else if (asset.original)
        mediaError('MEDIA_OBJECT_CHANGED')
      if (versioned && asset.storage?.original?.versionId) {
        if (!audit)
          await usage(asset.id, { nativeMetadataRequestUpperBound: 15 })
        const rows = await storage.versions(asset.storage.original.path)
        if (rows.length === 0)
          return null
        if (rows.length !== 1 || rows[0].VersionId !== asset.storage.original.versionId)
          mediaError('MEDIA_OBJECT_CHANGED')
        const descriptor = asset.storage.original
        await storage.stat({ key: descriptor.path, version: descriptor.versionId, digest: descriptor.digest, bytes: descriptor.bytes })
        return { ...descriptor.record }
      }
      const bytes = await readOriginal(asset, { fresh: true })
      return bytes ? { ...asset.storage.original.record } : null
    }
    const rows = (await chunks(asset)).filter(Boolean)
    if (!rows.length)
      return null
    if (asset.source)
      return asset.source
    const hash = digest(rows.map(row => [row.index, row.digest, row.bytes]))
    return { key, version: hash, etag: hash, digest: hash, bytes: rows.reduce((sum, row) => sum + row.bytes, 0), mime: asset.expected.mime, width: 1, height: 1 }
  }
  async function prepareOriginal({ keys, owner, sessionId, expected, limits, until, captureReviewReadback = false }) {
    const { asset } = await assetForKey(keys.source)
    if (asset.sessionId !== sessionId || asset.owner.userId !== owner.userId || clock() >= until)
      mediaError('MEDIA_RETRY')
    const source = await sourceBytes(asset)
    if (!source)
      return { kind: 'missing' }
    let image
    try {
      image = sanitizeImage(source, expected, { ...limits, maxDecodeBytes: policy.maxDecodeBytes })
    }
    catch (error) {
      if (['MEDIA_INVALID_IMAGE', 'MEDIA_UNSUPPORTED_IMAGE', 'MEDIA_UNSUPPORTED_PROFILE'].includes(error.code))
        return { kind: 'invalid' }
      throw error
    }
    const original = record(keys.original, image, image.bytes)
    const chunkManifest = { digest: original.digest, bytes: image.bytes.length, chunkBytes: CHUNK_BYTES, hashes: [] }
    for (let offset = 0; offset < image.bytes.length; offset += CHUNK_BYTES)
      chunkManifest.hashes.push(sha256(image.bytes.subarray(offset, offset + CHUNK_BYTES)))
    const sourceRecord = record(keys.source, image, source)
    const path = `${keys.original}/${original.digest}`
    if (!prefixValid)
      mediaError('MEDIA_DISABLED')
    const { current, firstWrite } = await store.transact(async (tx) => {
      const current = await tx.getAsset(asset.id)
      if (!current || current.sessionId !== sessionId || current.finish?.until !== until || clock() >= until || current.state !== 'uploading')
        mediaError('MEDIA_RETRY')
      const previous = current.storage?.original
      if (previous) {
        validateOriginal(previous, current)
        if (previous.digest !== original.digest)
          mediaError('MEDIA_OBJECT_CHANGED')
      }
      if (versioned && previous && !previous.write)
        mediaError('MEDIA_OBJECT_CHANGED')
      current.storage = { ...current.storage, original: { ...previous, path, fileID: `${fileIDPrefix}${path}`, digest: original.digest, bytes: image.bytes.length, record: original, chunkManifest, candidateUntil: Math.max(previous?.candidateUntil ?? 0, until + maxFunctionMs + lateWriteGraceMs), ...(versioned && { write: previous?.write || { id: opaqueId(), status: 'prepared' } }) } }
      await tx.putAsset(current)
      return { current, firstWrite: !previous }
    })
    const prior = await readOriginal(current)
    let reviewReadback
    if (!prior) {
      if (clock() >= until)
        mediaError('MEDIA_RETRY')
      const writeUsage = { originalWriteRequests: 1, originalWriteBytes: image.bytes.length }
      let writing
      if (versioned) {
        writing = await store.transact(async (tx) => {
          const row = await tx.getAsset(asset.id)
          if (row?.state !== 'uploading' || row.finish?.until !== until || clock() >= until || row.storage?.original?.write?.status !== 'prepared')
            mediaError('MEDIA_WRITE_UNCERTAIN')
          row.storage.original.write.status = 'inflight'
          addMediaUsage(row, writeUsage)
          await tx.putAsset(row)
          return row
        })
      }
      else {
        await usage(asset.id, writeUsage)
      }
      let acknowledgedVersion
      try {
        if (versioned) {
          acknowledgedVersion = await storage.put({ key: path, bytes: image.bytes, digest: original.digest, operationId: writing.storage.original.write.id, mime: image.mime, until })
        }
        else {
          const uploaded = await cloud.uploadFile({ cloudPath: path, fileContent: image.bytes })
          if (uploaded?.fileID !== `${fileIDPrefix}${path}`)
            mediaError('MEDIA_OBJECT_CHANGED')
        }
      }
      catch {
        // No second upload on an ambiguous acknowledgement. Reconcile the
        // pre-registered immutable digest path; a later retry does the same.
      }
      // Only pass a fresh physical read of this invocation's acknowledged PUT.
      // Recovery, ambiguous acknowledgements and cache hits use IMS's own read.
      const onVerified = captureReviewReadback && firstWrite && acknowledgedVersion
        ? (readback) => {
            if (readback.versionId === acknowledgedVersion)
              reviewReadback = readback
          }
        : undefined
      const stored = await readOriginal(writing ?? await store.transact(tx => tx.getAsset(asset.id)), { fresh: !!onVerified, onVerified })
      if (!stored)
        mediaError('MEDIA_RETRY')
    }
    return { kind: 'verified', source: sourceRecord, original, ...(reviewReadback && { reviewReadback }) }
  }
  async function deleteVersion(recorded, { until }) {
    const { asset, role } = await assetForKey(recorded.key)
    if (clock() >= until || !objectMatches(recorded, await head(recorded.key)))
      mediaError('MEDIA_RETRY')
    if (role === 'source') {
      const count = Math.ceil(asset.expected.bytes / assetUploadChunkBytes(asset))
      for (let index = 0; index < count; index += 16) {
        await store.transact(async (tx) => {
          const current = await tx.getAsset(asset.id)
          if (!current || current.lease?.until !== until || clock() >= until || current.uploadUntil > clock())
            mediaError('MEDIA_RETRY')
          for (let offset = index; offset < Math.min(count, index + 16); offset++)
            await tx.removeChunk(chunkId(environment, asset, offset))
        })
      }
      return
    }
    if (asset.storage.original.candidateUntil > clock())
      mediaError('MEDIA_RETRY')
    cached = undefined
    if (versioned) {
      const descriptor = (await store.transact(tx => tx.getAsset(asset.id))).storage.original
      if (descriptor.write?.status !== 'confirmed' || !descriptor.versionId)
        mediaError('MEDIA_WRITE_UNCERTAIN')
      await usage(asset.id, { nativeMetadataRequestUpperBound: 40, nativeDeleteRequestUpperBound: 5 })
      await storage.remove({ key: descriptor.path, version: descriptor.versionId, digest: descriptor.digest, bytes: descriptor.bytes, until })
      return
    }
    const result = await cloud.deleteFile({ fileList: [asset.storage.original.fileID] })
    if (result?.fileList?.some(row => row.status !== 0 && row.status !== -503003))
      mediaError('MEDIA_RETRY')
    // Preserve the candidate address/tombstone for delayed-write reconciliation.
    await store.transact(async (tx) => {
      const current = await tx.getAsset(asset.id)
      current.storage.original.deletedAt = clock()
      await tx.putAsset(current)
    })
  }
  return {
    configured: prefixValid && typeof cloud?.uploadFile === 'function' && typeof cloud?.downloadFile === 'function',
    cleanupSafe: versioned,
    issueUpload: async grant => `${grant.key.split('/')[2]}.${grant.sessionId}`,
    prepareOriginal,
    head,
    deleteVersion,
    readOriginal,
    planOriginalDelivery,
    readOriginalChunk,
    sourceBytes,
    usage,
    async listInventory({ prefix, after, limit }) {
      if (!versioned || prefix !== `media/${environment}/`)
        mediaError('MEDIA_INVENTORY_UNAVAILABLE')
      const page = await storage.listInventory({ after, limit })
      return { ...page, entries: page.entries.map((row) => {
        const parts = row.key.slice(prefix.length).split('/')
        const logical = parts.length === 3 && validId(parts[0]) && parts[1] === 'original' && /^[a-f\d]{64}$/.test(parts[2])
        return { ...row, physicalKey: row.key, key: logical ? `${prefix}${parts[0]}/original` : row.key }
      }) }
    },
  }
}

module.exports = { CHUNK_BYTES, chunkId, createMediaObjects }
