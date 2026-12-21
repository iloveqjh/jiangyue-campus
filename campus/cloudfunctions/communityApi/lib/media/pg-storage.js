const { Buffer } = require('node:buffer')
const { randomUUID } = require('node:crypto')
const { CHUNK_BYTES, mediaError, validId } = require('./common')

const TRIAL_ENV = 'registered-dinosaur-d4bqbe0d3b99'
const TRIAL_BUCKET = 'jy-pg-media-trial'
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/
const hash = /^[\da-f]{64}$/
const maxBytes = 80 * CHUNK_BYTES
const changed = () => mediaError('MEDIA_OBJECT_CHANGED')
const retry = () => mediaError('MEDIA_STORAGE_RETRY')

// The trial bucket is private and has no application-client write or delete policies.
// A new physical name per actual POST prevents an old signed URL addressing a later upload,
// even after deletion. The database's registered operation identifies an ambiguous POST.
function createPgStorage({ environment, bucket, fileIDPrefix, verified = false, getAccessToken, fetchImpl = globalThis.fetch, clock = Date.now }) {
  const { sha256 } = require('./image-codec')
  const configured = environment === TRIAL_ENV && bucket === TRIAL_BUCKET && verified === true
    && fileIDPrefix === `cloud://${environment}.${bucket}/` && typeof getAccessToken === 'function' && typeof fetchImpl === 'function'
  const origin = `https://${TRIAL_ENV}.api.tcloudbasegateway.com`
  const api = '/v1/storages'
  const prefix = `media/${TRIAL_ENV}/`
  function checkKey(key) {
    const parts = typeof key === 'string' && key.startsWith(prefix) ? key.slice(prefix.length).split('/') : []
    if (parts.length !== 3 || !validId(parts[0]) || parts[1] !== 'original' || !hash.test(parts[2]))
      mediaError('MEDIA_INVALID_OBJECT_KEY')
    return parts[2]
  }
  function checkDigest(key, digest) {
    if (checkKey(key) !== digest)
      changed()
  }
  function ref(key, version) {
    checkKey(key)
    const [op, nonce, id, ...rest] = typeof version === 'string' ? version.split('.') : []
    if (!validId(op) || !uuid.test(nonce) || !uuid.test(id) || rest.length)
      changed()
    return { name: `${key}/${op}.${nonce}`, id, op }
  }
  function record(row) {
    if (!row || row.bucket_id !== bucket || typeof row.name !== 'string' || !uuid.test(row.id))
      changed()
    const split = row.name.lastIndexOf('/')
    const key = row.name.slice(0, split)
    const version = `${row.name.slice(split + 1)}.${row.id}`
    ref(key, version)
    return { key, version }
  }
  function checkSize(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxBytes)
      changed()
  }
  async function request(path, { method = 'GET', headers = {}, body, optional = false } = {}) {
    if (!configured)
      mediaError('MEDIA_DISABLED')
    let response
    try {
      const token = await getAccessToken()
      if (typeof token !== 'string' || !token || /\s/.test(token))
        retry()
      response = await fetchImpl(origin + api + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(2450),
        headers: { ...headers, authorization: `Bearer ${token}` },
        body,
      })
    }
    catch { retry() }
    if (response.ok)
      return response
    if (optional && [400, 404].includes(response.status)) {
      const failure = await json(response)
      if ((failure?.code || failure?.Code) === 'STORAGE_OBJECT_NOT_FOUND')
        return null
    }
    retry()
  }
  const post = body => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  async function json(response) {
    try {
      return await response.json()
    }
    catch { retry() }
  }
  async function requireVersioning() {
    const info = await json(await request(`/bucket/${bucket}`))
    if (info.id !== bucket || info.public !== false)
      mediaError('MEDIA_VERSIONING_REQUIRED')
  }
  async function list(matchPrefix, limit, cursor) {
    const page = await json(await request(`/object/list/${bucket}`, post({ prefix: matchPrefix, limit, with_delimiter: false, ...(cursor && { cursor }) })))
    if (!page || !Array.isArray(page.objects) || page.objects.length > limit || !Array.isArray(page.folders) || page.folders.length
      || typeof page.hasNext !== 'boolean' || page.objects.some(row => !row.name?.startsWith(matchPrefix))) {
      mediaError('MEDIA_INVENTORY_UNAVAILABLE')
    }
    if (page.hasNext && (!validCursor(page.nextCursor) || page.nextCursor === cursor || !page.objects.length))
      mediaError('MEDIA_INVENTORY_UNAVAILABLE')
    return { entries: page.objects.map(record), nextCursor: page.hasNext ? page.nextCursor : undefined }
  }
  function validCursor(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 2048
  }
  async function versions(key) {
    checkKey(key)
    const page = await list(`${key}/`, 2)
    if (page.nextCursor || page.entries.length > 1 || page.entries.some(row => row.key !== key))
      changed()
    return page.entries.map(row => ({ Key: key, VersionId: row.version }))
  }
  async function metadata(key, version) {
    const { name, id, op } = ref(key, version)
    const response = await request(`/object/info/authenticated/${bucket}/${name}`, { optional: true })
    if (!response)
      return null
    const info = await json(response)
    if (info.id !== id || info.name !== name || info.bucket_id !== bucket
      || info.metadata?.sha256 !== key.slice(key.lastIndexOf('/') + 1) || info.metadata.operation !== op) {
      changed()
    }
    checkSize(info.size)
    return info
  }
  async function stat({ key, version, digest, bytes }) {
    checkDigest(key, digest)
    checkSize(bytes)
    const info = await metadata(key, version)
    if (!info || info.size !== bytes)
      changed()
    return true
  }
  async function reconcile(key, operationId, digest, bytes) {
    checkDigest(key, digest)
    const [row] = await versions(key)
    if (!row)
      return undefined
    if (ref(key, row.VersionId).op !== operationId)
      changed()
    await stat({ key, version: row.VersionId, bytes, digest })
    return row.VersionId
  }
  function matchesReviewUrl(url, { key, version }) {
    if (!configured || !(url instanceof URL))
      return false
    const { name } = ref(key, version)
    return url.origin === origin && !url.username && !url.password && !url.hash
      && url.pathname === `${api}/object/sign/${bucket}/${name}`
      && url.searchParams.size === 1 && !!url.searchParams.get('token')
  }
  async function readBody(response, length) {
    if (response.headers.get('content-length') !== String(length) || !response.body)
      changed()
    const parts = []
    let total = 0
    try {
      for await (const part of response.body) {
        total += part.length
        if (total > length)
          break
        parts.push(part)
      }
    }
    catch { retry() }
    if (total !== length)
      changed()
    return Buffer.concat(parts)
  }
  async function getBytes(input, part, knownInfo) {
    const { key, version, digest, bytes } = input
    checkDigest(key, digest)
    checkSize(bytes)
    const { name } = ref(key, version)
    const info = knownInfo || await metadata(key, version)
    if (!info)
      return null
    if (info.size !== bytes)
      changed()
    const range = part && `bytes=${part.offset}-${part.offset + part.length - 1}`
    const response = await request(`/object/authenticated/${bucket}/${name}`, {
      optional: true,
      headers: { 'accept-encoding': 'identity', ...(range && { range }) },
    })
    if (!response)
      return null
    if (response.status !== (part ? 206 : 200) || (part && response.headers.get('content-range') !== `${range.replace('=', ' ')}/${bytes}`))
      changed()
    const body = await readBody(response, part ? part.length : bytes)
    if (sha256(body) !== (part ? part.chunkDigest : digest))
      changed()
    return body
  }
  return {
    configured,
    requireVersioning,
    versions,
    stat,
    reconcile,
    matchesReviewUrl,
    async put({ key, bytes, digest, operationId, mime, until }) {
      checkDigest(key, digest)
      if (!Number.isSafeInteger(until) || clock() >= until || !validId(operationId) || !Buffer.isBuffer(bytes)
        || !['image/png', 'image/jpeg'].includes(mime) || sha256(bytes) !== digest) {
        retry()
      }
      checkSize(bytes.length)
      await requireVersioning()
      const previous = await reconcile(key, operationId, digest, bytes.length)
      if (previous)
        return previous
      if (clock() >= until)
        retry()
      const suffix = `${operationId}.${randomUUID()}`
      const response = await request(`/object/${bucket}/${key}/${suffix}`, {
        method: 'POST',
        headers: {
          'content-type': mime,
          'cache-control': 'no-store',
          'x-metadata': Buffer.from(JSON.stringify({ sha256: digest, operation: operationId })).toString('base64'),
        },
        body: bytes,
      })
      const result = await json(response)
      if (!uuid.test(result?.Id) || result.Key !== `${bucket}/${key}/${suffix}`)
        retry()
      return `${suffix}.${result.Id}`
    },
    read: input => getBytes(input),
    async readRange(input) {
      const { offset, length, chunkDigest, bytes } = input
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length)
        || length < 1 || length > CHUNK_BYTES || offset + length > bytes || !hash.test(chunkDigest)) {
        changed()
      }
      return getBytes(input, input)
    },
    async reviewUrl({ key, version, ttlSeconds }) {
      if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 300 || ttlSeconds > 1800)
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      await requireVersioning()
      const { name } = ref(key, version)
      const object = await metadata(key, version)
      if (!object)
        changed()
      const digest = key.slice(key.lastIndexOf('/') + 1)
      if (!await getBytes({ key, version, digest, bytes: object.size }, undefined, object))
        changed()
      const started = clock()
      const info = await json(await request(`/object/sign/${bucket}/${name}`, post({ expiresIn: ttlSeconds })))
      if (typeof info?.signedURL !== 'string')
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      const url = new URL(info.signedURL, origin)
      const maxAge = ttlSeconds - Math.ceil((clock() - started) / 1000)
      if (!matchesReviewUrl(url, { key, version }) || maxAge < 1 || maxAge > ttlSeconds)
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      return { url: url.href, maxAge }
    },
    async remove({ key, version, digest, bytes, until }) {
      if (!Number.isSafeInteger(until) || clock() >= until)
        retry()
      await stat({ key, version, digest, bytes })
      const { name } = ref(key, version)
      if (clock() >= until)
        retry()
      await request(`/object/${bucket}/${name}`, { method: 'DELETE' })
      if (await metadata(key, version))
        retry()
    },
    async listInventory({ after, limit }) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || (after !== undefined && !validCursor(after)))
        mediaError('MEDIA_INVALID_INPUT')
      return list(prefix, limit, after)
    },
  }
}

module.exports = { createPgStorage, PG_MEDIA_TRIAL_ENV: TRIAL_ENV }
