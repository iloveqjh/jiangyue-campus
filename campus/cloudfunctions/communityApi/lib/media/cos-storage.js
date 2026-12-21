const { Buffer } = require('node:buffer')
const process = require('node:process')
const { Readable, Writable } = require('node:stream')
const COS = require('cos-nodejs-sdk-v5')
const { mediaError, validId } = require('./common')
const { sha256 } = require('./image-codec')

const versionId = value => typeof value === 'string' && value.length <= 1024 && value !== 'null' && /^[\w+=/.-]+$/.test(value)
// Same hard bound as the runtime's existing eighty-chunk configuration gate.
const MAX_ORIGINAL_BYTES = 80 * 262144

function createCosStorage({ environment, bucket, region, fileIDPrefix, verified = false, clock = Date.now, client, credentials = () => ({
  TmpSecretId: process.env.TENCENTCLOUD_SECRETID,
  TmpSecretKey: process.env.TENCENTCLOUD_SECRETKEY,
  SecurityToken: process.env.TENCENTCLOUD_SESSIONTOKEN,
}) }) {
  let identityReady = !!client
  if (!identityReady) {
    try {
      const identity = credentials()
      identityReady = [identity.TmpSecretId, identity.TmpSecretKey, identity.SecurityToken].every(value => typeof value === 'string' && !!value.trim())
    }
    catch { identityReady = false }
  }
  const configured = identityReady && verified === true && validId(environment) && /^[a-z\d][a-z\d-]{1,60}-\d+$/.test(bucket || '') && /^ap-[a-z]+(?:-\d)?$/.test(region || '')
    && fileIDPrefix === `cloud://${environment}.${bucket}/`
  const prefix = `media/${environment}/`
  const sdk = client || new COS({
    Timeout: 5000,
    ChunkRetryTimes: 0,
    getAuthorization(_options, callback) {
      const identity = credentials()
      // Refresh from runtime role credentials per request; never capture them
      // at build time, serialize them or read management-plugin credentials.
      callback({ ...identity, StartTime: Math.floor(clock() / 1000) - 30, ExpiredTime: Math.floor(clock() / 1000) + 300 })
    },
  })
  function path(key) {
    const parts = typeof key === 'string' && key.startsWith(prefix) ? key.slice(prefix.length).split('/') : []
    if (parts.length !== 3 || !validId(parts[0]) || parts[1] !== 'original' || !/^[a-f\d]{64}$/.test(parts[2]))
      mediaError('MEDIA_INVALID_OBJECT_KEY')
  }
  async function call(method, input = {}) {
    if (!configured)
      mediaError('MEDIA_DISABLED')
    try {
      return await new Promise((resolve, reject) => sdk[method]({ Bucket: bucket, Region: region, ...input }, (error, result) => error ? reject(error) : resolve(result)))
    }
    catch (error) {
      if (error?.statusCode === 404 && (['NoSuchKey', 'NoSuchVersion'].includes(error.code)
        || (method === 'headObject' && error.code === '404'))) {
        return null
      }
      // Native exceptions may include signed URLs and credentials.
      mediaError('MEDIA_STORAGE_RETRY')
    }
  }
  async function requireVersioning() {
    const result = await call('getBucketVersioning')
    if (result?.VersioningConfiguration?.Status !== 'Enabled')
      mediaError('MEDIA_VERSIONING_REQUIRED')
  }
  async function versions(key) {
    path(key)
    await requireVersioning()
    const result = await call('listObjectVersions', { Prefix: key, MaxKeys: '2' })
    if (!result || !Array.isArray(result.Versions) || !Array.isArray(result.DeleteMarkers)
      || !['true', 'false', true, false].includes(result.IsTruncated) || [true, 'true'].includes(result.IsTruncated)
      || result.Versions.length > 2 || result.DeleteMarkers.some(row => row.Key === key)) {
      mediaError('MEDIA_OBJECT_CHANGED')
    }
    const rows = result.Versions.filter(row => row.Key === key)
    if (rows.length > 1 || rows.some(row => !versionId(row.VersionId)))
      mediaError('MEDIA_OBJECT_CHANGED')
    return rows
  }
  async function metadata(key, id) {
    path(key)
    if (!versionId(id))
      mediaError('MEDIA_OBJECT_CHANGED')
    return call('headObject', { Key: key, VersionId: id })
  }
  async function readBody(input, limit) {
    const parts = []
    let received = 0
    const output = new Writable({ write(part, _encoding, callback) {
      received += part.length
      if (received > limit) {
        callback(new Error('MEDIA_STORAGE_READ_EXCEEDED'))
        return
      }
      parts.push(Buffer.from(part))
      callback()
    } })
    // The locked SDK disables automatic GET retries when Output is a stream.
    // On an output error it aborts a still-active response, including overrun.
    output.on('error', () => {})
    try {
      const result = await call('getObject', { ...input, Output: output })
      return { result, body: Buffer.concat(parts) }
    }
    finally { output.destroy() }
  }
  return {
    configured,
    requireVersioning,
    versions,
    async stat({ key, version, digest, bytes }) {
      const head = await metadata(key, version)
      if (!head || Number(head.headers?.['content-length']) !== bytes || head.headers?.['x-cos-meta-sha256'] !== digest)
        mediaError('MEDIA_OBJECT_CHANGED')
      return true
    },
    async reviewUrl({ key, version, ttlSeconds }) {
      path(key)
      if (!versionId(version) || !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 300 || ttlSeconds > 1800)
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      const result = await call('getObjectUrl', { Key: key, Method: 'GET', Protocol: 'https:', Sign: true, Query: { versionId: version }, Expires: ttlSeconds })
      const url = new URL(result?.Url || 'invalid:')
      const times = (url.searchParams.get('q-sign-time') || '').split(';').map(Number)
      if (url.protocol !== 'https:' || url.hostname !== `${bucket}.cos.${region}.myqcloud.com`
        || url.searchParams.get('versionId') !== version || !url.searchParams.get('q-url-param-list')?.split(';').includes('versionid')
        || times.length !== 2 || !times.every(Number.isSafeInteger) || times[1] <= Math.floor(clock() / 1000)
        || times[1] - times[0] > ttlSeconds + 1) {
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      }
      return { url: url.href, maxAge: Math.min(ttlSeconds, times[1] - Math.floor(clock() / 1000)) }
    },
    async reconcile(key, operationId, digest, bytes) {
      const rows = await versions(key)
      let found
      for (const row of rows) {
        const head = await metadata(key, row.VersionId)
        if (!head || head.headers?.['x-cos-meta-operation-id'] !== operationId || head.headers?.['x-cos-meta-sha256'] !== digest
          || Number(head.headers?.['content-length']) !== bytes) {
          mediaError('MEDIA_OBJECT_CHANGED')
        }
        if (found)
          mediaError('MEDIA_OBJECT_CHANGED')
        found = row.VersionId
      }
      return found
    },
    async put({ key, bytes, digest, operationId, mime, until }) {
      path(key)
      await requireVersioning()
      if (clock() >= until || !validId(operationId) || !Buffer.isBuffer(bytes) || sha256(bytes) !== digest)
        mediaError('MEDIA_STORAGE_RETRY')
      // A readable body deliberately prevents the COS SDK's automatic retry of
      // an ambiguous PUT (sdk/base.js). One operation creates at most one version.
      const result = await call('putObject', { 'Key': key, 'Body': Readable.from([bytes]), 'ContentLength': bytes.length, 'ContentType': mime, 'CacheControl': 'no-store', 'x-cos-meta-sha256': digest, 'x-cos-meta-operation-id': operationId })
      if (!versionId(result?.VersionId))
        mediaError('MEDIA_STORAGE_RETRY')
      return result.VersionId
    },
    async read({ key, version, digest, bytes }) {
      if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_ORIGINAL_BYTES || typeof digest !== 'string' || !/^[a-f\d]{64}$/.test(digest))
        mediaError('MEDIA_OBJECT_CHANGED')
      const head = await metadata(key, version)
      if (head === null)
        return null
      if (Number(head.headers?.['content-length']) !== bytes || head.headers?.['x-cos-meta-sha256'] !== digest)
        mediaError('MEDIA_OBJECT_CHANGED')
      const { result, body } = await readBody({ Key: key, VersionId: version }, bytes)
      if (result === null)
        return null
      if (result.statusCode !== 200 || result.headers?.['x-cos-version-id'] !== version || body.length !== bytes || sha256(body) !== digest)
        mediaError('MEDIA_OBJECT_CHANGED')
      return body
    },
    async readRange({ key, version, digest, bytes, offset, length, chunkDigest }) {
      if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_ORIGINAL_BYTES || !Number.isSafeInteger(offset) || offset < 0
        || !Number.isSafeInteger(length) || length < 1 || length > 262144 || offset + length > bytes
        || typeof digest !== 'string' || !/^[a-f\d]{64}$/.test(digest) || typeof chunkDigest !== 'string' || !/^[a-f\d]{64}$/.test(chunkDigest)) {
        mediaError('MEDIA_OBJECT_CHANGED')
      }
      const head = await metadata(key, version)
      if (head === null)
        return null
      if (Number(head.headers?.['content-length']) !== bytes || head.headers?.['x-cos-meta-sha256'] !== digest)
        mediaError('MEDIA_OBJECT_CHANGED')
      const { result, body: part } = await readBody({ Key: key, VersionId: version, Range: `bytes=${offset}-${offset + length - 1}` }, length)
      if (result === null)
        return null
      const headers = result?.headers
      if (result?.statusCode !== 206 || headers?.['content-range'] !== `bytes ${offset}-${offset + length - 1}/${bytes}`
        || headers?.['x-cos-version-id'] !== version || headers?.['content-length'] !== String(length)
        || part.length !== length || sha256(part) !== chunkDigest) {
        mediaError('MEDIA_OBJECT_CHANGED')
      }
      return part
    },
    async remove({ key, version, digest, bytes, until }) {
      path(key)
      if (clock() >= until || !versionId(version))
        mediaError('MEDIA_STORAGE_RETRY')
      await requireVersioning()
      const rows = await versions(key)
      if (rows.length !== 1 || rows[0].VersionId !== version)
        mediaError('MEDIA_OBJECT_CHANGED')
      const head = await metadata(key, version)
      if (!head || head.headers?.['x-cos-meta-sha256'] !== digest || Number(head.headers?.['content-length']) !== bytes || clock() >= until)
        mediaError('MEDIA_OBJECT_CHANGED')
      // Never issue an unversioned delete: that would create only a delete marker.
      await call('deleteObject', { Key: key, VersionId: version })
      if ((await versions(key)).length || await metadata(key, version) !== null)
        mediaError('MEDIA_STORAGE_RETRY')
    },
    async listInventory({ after, limit }) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
        mediaError('MEDIA_INVALID_INPUT')
      await requireVersioning()
      let marker
      if (after) {
        try {
          marker = JSON.parse(after)
        }
        catch { mediaError('MEDIA_INVALID_INPUT') }
        if (typeof marker?.key !== 'string' || !marker.key.startsWith(prefix) || !versionId(marker.version))
          mediaError('MEDIA_INVALID_INPUT')
      }
      const result = await call('listObjectVersions', { Prefix: prefix, MaxKeys: String(limit), ...(marker && { KeyMarker: marker.key, VersionIdMarker: marker.version }) })
      if (!result || !Array.isArray(result.Versions) || !Array.isArray(result.DeleteMarkers)
        || !['true', 'false', true, false].includes(result.IsTruncated)) {
        mediaError('MEDIA_INVENTORY_UNAVAILABLE')
      }
      const rows = [...result.Versions, ...result.DeleteMarkers]
      if (rows.length > limit || rows.some(row => typeof row.Key !== 'string' || !row.Key.startsWith(prefix)))
        mediaError('MEDIA_INVENTORY_UNAVAILABLE')
      const more = [true, 'true'].includes(result.IsTruncated)
      if (more && (typeof result.NextKeyMarker !== 'string' || !result.NextKeyMarker.startsWith(prefix) || !versionId(result.NextVersionIdMarker)
        || (marker && result.NextKeyMarker === marker.key && result.NextVersionIdMarker === marker.version))) {
        mediaError('MEDIA_INVENTORY_UNAVAILABLE')
      }
      return { entries: rows.map(row => ({ key: row.Key, version: row.VersionId })), nextCursor: more ? JSON.stringify({ key: result.NextKeyMarker, version: result.NextVersionIdMarker }) : undefined }
    },
  }
}

module.exports = { createCosStorage }
