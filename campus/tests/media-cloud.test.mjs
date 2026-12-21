import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
/* eslint-disable-next-line test/no-import-node-test -- The repository runs this suite with node --test. */
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import './helpers/app-loader.mjs'

const { createCloudMediaPorts, sha256Bytes, withMediaReadTimeout } = await import('../src/services/media/cloud.ts')
const { createMediaAbortController } = await import('../src/services/media/cancellation.ts')
const { createMediaViewer } = await import('../src/services/media/view.ts')

const require = createRequire(new URL('../cloudfunctions/communityApi/package.json', import.meta.url))
const { PNG } = require('pngjs')
const { runtimeFixture } = require('./test/media-runtime-fixture')

const hash = value => createHash('sha256').update(value).digest('hex')

const syntheticReceipt = 'X'.repeat(43)
function readFixture(size = 262145, initialCapability = false, directRead = false, extraPolicy = {}) {
  const bytes = Uint8Array.from({ length: size }, (_, index) => index % 251)
  const paths = new Map()
  const requests = []
  const removed = []
  const locators = new Map()
  const album = []
  let sequence = 0
  let allowed = true
  let patch = value => value
  const capability = { ok: true, data: { access: true, chunkBytes: 262144, maxBytes: bytes.length, ...(directRead && { directRead: true }), ...extraPolicy } }
  const { read } = createCloudMediaPorts(async (action, input) => {
    requests.push({ action, input })
    if (!allowed)
      return { ok: false, error: { code: 'MEDIA_UNAVAILABLE' } }
    if (action === 'getMediaCapabilities')
      return capability
    if (action === 'verifyMediaFile') {
      assert.equal(input.receipt, syntheticReceipt)
      assert.equal(input.imageSha256, hash(bytes))
      return { ok: true, data: await patch({ verified: true }) }
    }
    if (action === 'resolveMediaAccess') {
      const locator = `synthetic-locator-${++sequence}`
      locators.set(locator, { ...input })
      return { ok: true, data: { locator } }
    }
    if (action === 'readMediaFirstChunk') {
      assert.ok(directRead)
      const part = input.fullOriginal && bytes.length <= extraPolicy.singleOriginalMaxBytes ? bytes : bytes.slice(0, 262144)
      const done = part.length === bytes.length
      const locator = done ? undefined : `synthetic-locator-${++sequence}`
      if (locator)
        locators.set(locator, { ...input })
      return { ok: true, data: await patch({ index: 0, offset: 0, bytes: bytes.length, mime: 'image/png', base64: Buffer.from(part).toString('base64'), sha256: hash(part), imageSha256: hash(bytes), done, variant: input.variant, ...(locator && { locator }), ...(done && extraPolicy.verifyMediaFile && { receipt: syntheticReceipt }) }) }
    }
    assert.equal(action, 'readMediaChunk')
    const part = bytes.slice(input.index * 262144, (input.index + 1) * 262144)
    const data = { index: input.index, offset: input.index * 262144, bytes: bytes.length, mime: 'image/png', base64: Buffer.from(part).toString('base64'), sha256: hash(part), imageSha256: hash(bytes), done: (input.index + 1) * 262144 >= bytes.length, variant: locators.get(input.locator)?.variant ?? 'original' }
    return { ok: true, data: await patch({ ...data, ...(data.done && extraPolicy.verifyMediaFile && { receipt: syntheticReceipt }) }) }
  }, {
    read: async () => assert.fail('read tests never open selected source files'),
    writeVerified: async (bytes) => {
      const path = `synthetic-owned-${++sequence}`
      paths.set(path, bytes.slice())
      return path
    },
    remove: (path) => {
      removed.push(path)
      paths.delete(path)
    },
    saveToAlbum: async (path) => {
      assert.equal(paths.has(path), true)
      album.push(path)
    },
  }, initialCapability ? capability : undefined)
  return { read, paths, requests, removed, album, deny: () => allowed = false, patch: value => patch = value }
}

test('mini-program SHA-256 matches independent Node digest for padding boundaries and full chunk', () => {
  for (const length of [0, 1, 55, 56, 63, 64, 65, 65537, 262144]) {
    const source = Uint8Array.from({ length: length + 9 }, (_, index) => index % 251)
    const bytes = source.subarray(5, 5 + length)
    assert.equal(sha256Bytes(bytes), hash(bytes))
  }
})

test('quota details pass only through the recognized media reason codes', async () => {
  const { signal } = createMediaAbortController()
  const input = { requestId: 'quota-test', bytes: 1234, mime: 'image/jpeg' }
  for (const [code, message, expected] of [
    ['MEDIA_QUOTA_EXCEEDED', 'MEDIA_DAILY_UPLOAD_LIMIT', 'MEDIA_DAILY_UPLOAD_LIMIT'],
    ['MEDIA_QUOTA_EXCEEDED', 'MEDIA_DAILY_WECHAT_REVIEW_LIMIT', 'MEDIA_DAILY_WECHAT_REVIEW_LIMIT'],
    ['MEDIA_QUOTA_EXCEEDED', 'MEDIA_MINUTE_REQUEST_LIMIT', 'MEDIA_MINUTE_REQUEST_LIMIT'],
    ['MEDIA_QUOTA_EXCEEDED', 'opaque provider details', 'MEDIA_QUOTA_EXCEEDED'],
    ['MEDIA_QUOTA_EXCEEDED', undefined, 'MEDIA_QUOTA_EXCEEDED'],
    ['MEDIA_UNAVAILABLE', 'MEDIA_DAILY_UPLOAD_LIMIT', 'MEDIA_UNAVAILABLE'],
  ]) {
    const { upload } = createCloudMediaPorts(async () => ({ ok: false, error: { code, message } }), {})
    await assert.rejects(upload.reserve(input, signal), { code: expected, message: expected })
  }
})

test('negotiated Cloud upload resumes a lost acknowledgement and downloads the verified original in one response', async () => {
  const f = await runtimeFixture()
  let seed = 7
  const pixels = Buffer.alloc(300 * 300 * 4)
  for (let index = 0; index < pixels.length; index++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    pixels[index] = seed >>> 24
  }
  const original = PNG.sync.write({ width: 300, height: 300, data: pixels })
  assert.ok(original.length > 262144)
  const paths = new Map([['picked', Uint8Array.from(original)]])
  const removed = []
  let loseChunk = true
  let uploadCalls = 0
  let capabilityCalls = 0
  let inspectCalls = 0
  const sentChunkSizes = []
  const downloadActions = []
  const transport = async (action, input) => {
    try {
      if (action === 'getMediaCapabilities')
        capabilityCalls++
      if (action === 'inspectMediaUpload')
        inspectCalls++
      if (action === 'reserveMediaUpload')
        assert.equal(input.chunkBytes, 92160)
      if (action === 'uploadMediaChunk') {
        assert.ok(Buffer.byteLength(JSON.stringify({ action, input })) < 128 * 1024)
        sentChunkSizes.push(Buffer.from(input.base64, 'base64').length)
      }
      if (['resolveMediaAccess', 'readMediaFirstChunk', 'readMediaChunk'].includes(action))
        downloadActions.push(action)
      const data = await f.runtime.actions[action](input, f.user)
      if (action === 'uploadMediaChunk') {
        uploadCalls++
        if (loseChunk) {
          loseChunk = false
          throw Object.assign(new Error('synthetic lost transport response'), { code: 'NETWORK_ERROR' })
        }
      }
      return { ok: true, data }
    }
    catch (error) { return { ok: false, error: { code: error.code } } }
  }
  const files = {
    read: async (path, offset, length) => paths.get(path).slice(offset, offset + length),
    writeVerified: async (bytes) => {
      const path = `download-${paths.size}`
      assert.deepEqual(downloadActions, ['readMediaFirstChunk'])
      paths.set(path, bytes.slice())
      return path
    },
    remove: (path) => {
      removed.push(path)
      paths.delete(path)
    },
    saveToAlbum: async () => {},
  }
  const initialCapability = await transport('getMediaCapabilities', {})
  assert.equal(initialCapability.data.uploadChunkBytes, 92160)
  assert.equal(initialCapability.data.chunkBytes, 262144)
  const { upload } = createCloudMediaPorts(transport, files, initialCapability)
  const signal = new AbortController().signal
  const reservation = await upload.reserve({ requestId: 'port-roundtrip', bytes: original.length, mime: 'image/png' }, signal)
  await assert.rejects(upload.upload(reservation.uploadTarget, 'picked', () => {}, signal), { code: 'NETWORK_ERROR' })
  const progress = []
  await upload.upload(reservation.uploadTarget, 'picked', value => progress.push(value), signal)
  assert.equal(uploadCalls, Math.ceil(original.length / 92160), 'replayed manifest avoids rewriting acknowledged first chunk')
  assert.deepEqual(sentChunkSizes, Array.from({ length: uploadCalls }, (_, index) => Math.min(92160, original.length - index * 92160)))
  assert.equal(inspectCalls, 1, 'only the retry needs a real manifest inspection')
  assert.equal(capabilityCalls, 1, 'upload uses the existing capability response without fetching it again')
  assert.equal(progress.at(-1), 100)
  assert.equal((await upload.finish(reservation, signal)).state, 'pending_review')
  await f.approve(reservation.assetId)
  await f.publish(reservation.assetId)
  const capability = await transport('getMediaCapabilities', {})
  assert.equal(capability.data.directRead, true)
  const { read } = createCloudMediaPorts(transport, files, capability)
  const { locator } = await read.resolve({ postId: 'synthetic-post', assetId: reservation.assetId, variant: 'original' }, signal)
  const path = await read.download(locator, signal)
  assert.ok(Buffer.from(paths.get(path)).equals(original))
  assert.deepEqual(downloadActions, ['readMediaFirstChunk'])
  read.release(path)
  assert.deepEqual(removed, [path])
})

test('a confirmed fresh reservation skips inspect only once, and an uncertain write inspects before resuming', async () => {
  const bytes = Uint8Array.of(1, 2, 3, 4)
  const assetId = 'a'.repeat(32)
  const sessionId = 'b'.repeat(32)
  const uploadTarget = `${assetId}.${sessionId}`
  const calls = []
  let reserved = false
  let manifest = []
  const { upload } = createCloudMediaPorts(async (action, input) => {
    calls.push(action)
    if (action === 'reserveMediaUpload') {
      assert.equal(Object.hasOwn(input, 'chunkBytes'), false, 'a legacy server receives its original request shape')
      const data = { assetId, sessionId, uploadTarget, state: 'reserved', ...(!reserved && { created: true, chunkBytes: 262144 }) }
      reserved = true
      return { ok: true, data }
    }
    assert.equal(input.assetId, assetId)
    assert.equal(input.sessionId, sessionId)
    if (action === 'inspectMediaUpload')
      return { ok: true, data: { bytes: bytes.length, chunkBytes: 262144, chunks: manifest } }
    assert.equal(action, 'uploadMediaChunk')
    assert.equal(input.sha256, hash(bytes))
    assert.equal(input.index, 0)
    manifest = [{ index: 0, bytes: bytes.length, sha256: input.sha256 }]
    return { ok: false, error: { code: 'NETWORK_ERROR' } }
  }, {
    read: async (_path, offset, length) => bytes.slice(offset, offset + length),
    writeVerified: async () => assert.fail('upload must not write a download file'),
    remove: () => {},
    saveToAlbum: async () => assert.fail('upload must not save to album'),
  })
  const signal = new AbortController().signal
  const input = { requestId: 'synthetic-fresh', bytes: bytes.length, mime: 'image/png' }
  const reserve = await upload.reserve(input, signal)
  await assert.rejects(upload.upload(reserve.uploadTarget, 'picked', () => {}, signal), { code: 'NETWORK_ERROR' })
  assert.deepEqual(calls, ['reserveMediaUpload', 'uploadMediaChunk'])
  await upload.upload(reserve.uploadTarget, 'picked', () => {}, signal)
  const replay = await upload.reserve(input, signal)
  await upload.upload(replay.uploadTarget, 'picked', () => {}, signal)
  assert.deepEqual(calls.slice(2), ['inspectMediaUpload', 'reserveMediaUpload', 'inspectMediaUpload'])
})

test('an explicit chunk conflict retries only that same chunk with identical bytes', async () => {
  const bytes = new Uint8Array(92161).fill(7)
  const assetId = 'a'.repeat(32)
  const sessionId = 'b'.repeat(32)
  const uploadTarget = `${assetId}.${sessionId}`
  const chunks = []
  const progress = []
  const { upload } = createCloudMediaPorts(async (action, input) => {
    if (action === 'reserveMediaUpload')
      return { ok: true, data: { assetId, sessionId, uploadTarget, created: true, state: 'reserved', chunkBytes: 92160 } }
    assert.equal(action, 'uploadMediaChunk')
    chunks.push(input)
    return chunks.length === 2 ? { ok: false, error: { code: 'MEDIA_RETRY' } } : { ok: true, data: {} }
  }, { read: async (_path, offset, length) => bytes.slice(offset, offset + length) }, { ok: true, data: { upload: true, uploadChunkBytes: 92160 } })
  const { signal } = createMediaAbortController()
  await upload.reserve({ requestId: 'synthetic', bytes: bytes.length, mime: 'image/png' }, signal)
  await upload.upload(uploadTarget, 'picked', value => progress.push(value), signal)
  assert.deepEqual(chunks.map(chunk => chunk.index), [0, 1, 1])
  assert.deepEqual(chunks[1], chunks[2])
  assert.deepEqual(progress, [99, 100])
})

test('removing a photo during reservation exposes the late grant for cancellation', async () => {
  const controller = createMediaAbortController()
  const assetId = 'a'.repeat(32)
  const sessionId = 'b'.repeat(32)
  const uploadTarget = `${assetId}.${sessionId}`
  const { upload } = createCloudMediaPorts(async (action) => {
    assert.equal(action, 'reserveMediaUpload')
    controller.abort()
    return { ok: true, data: { assetId, sessionId, uploadTarget, created: true, state: 'reserved', chunkBytes: 92160 } }
  }, {})
  const reserve = await upload.reserve({ requestId: 'synthetic', bytes: 3, mime: 'image/png' }, controller.signal)
  assert.equal(reserve.assetId, assetId)
  assert.equal(controller.signal.aborted, true)
})

test('cloud writes take turns across photos while an earlier photo is still in review', async () => {
  const signal = new AbortController().signal
  const bytes = new Uint8Array(92161).fill(7)
  let activeWrites = 0
  let releaseReview
  const review = new Promise((resolve) => {
    releaseReview = resolve
  })
  const operations = []
  const { upload } = createCloudMediaPorts(async (action, input) => {
    operations.push(action)
    if (action === 'finishMediaUpload') {
      await review
      return { ok: true, data: { state: 'ready' } }
    }
    assert.equal(++activeWrites, 1)
    await tick()
    activeWrites--
    if (action === 'reserveMediaUpload') {
      const assetId = input.requestId.repeat(32)
      const sessionId = 'f'.repeat(32)
      return { ok: true, data: { assetId, sessionId, uploadTarget: `${assetId}.${sessionId}`, created: true, state: 'reserved', chunkBytes: 92160 } }
    }
    assert.equal(action, 'uploadMediaChunk')
    return { ok: true, data: {} }
  }, { read: async (_path, offset, length) => bytes.slice(offset, offset + length) }, { ok: true, data: { upload: true, uploadChunkBytes: 92160 } })
  const first = await upload.reserve({ requestId: 'a', bytes: bytes.length, mime: 'image/png' }, signal)
  await upload.upload(first.uploadTarget, 'first', () => {}, signal)
  const pending = upload.finish({ assetId: first.assetId, sessionId: first.sessionId }, signal)
  try {
    const [second, third] = await Promise.all(['b', 'c'].map(requestId => upload.reserve({ requestId, bytes: bytes.length, mime: 'image/png' }, signal)))
    await Promise.all([second, third].map(({ uploadTarget }) => upload.upload(uploadTarget, 'other', () => {}, signal)))
    assert.deepEqual(operations.slice(3), ['finishMediaUpload', 'reserveMediaUpload', 'reserveMediaUpload', ...Array.from({ length: 4 }).fill('uploadMediaChunk')])
  }
  finally {
    releaseReview()
  }
  assert.equal((await pending).state, 'ready')
})

test('a scoped capability response saves a round trip but does not authorize delivery', async () => {
  const f = readFixture(1966, true)
  const signal = new AbortController().signal
  const input = { postId: 'synthetic-post', assetId: 'synthetic-image', variant: 'original' }
  const { locator } = await f.read.resolve(input, signal)
  f.deny()
  await assert.rejects(f.read.download(locator, signal), { code: 'MEDIA_UNAVAILABLE' })
  assert.deepEqual(f.requests.map(request => request.action), ['resolveMediaAccess', 'readMediaChunk'])
  assert.equal(f.paths.size, 0)
})

test('direct single-chunk read uses one request and keeps its local handle single-use and signal-bound', async () => {
  const f = readFixture(1966, true, true)
  const signal = new AbortController().signal
  const input = { postId: 'synthetic-post', assetId: 'synthetic-image', variant: 'original' }
  const { locator } = await f.read.resolve(input, signal)
  assert.deepEqual(f.requests, [])
  await assert.rejects(f.read.download(locator, new AbortController().signal), { code: 'MEDIA_UNAVAILABLE' })
  assert.deepEqual(f.requests, [])
  const path = await f.read.download(locator, signal)
  assert.deepEqual(f.requests, [{ action: 'readMediaFirstChunk', input }])
  assert.equal(f.paths.get(path).length, 1966)
  await assert.rejects(f.read.download(locator, signal), { code: 'MEDIA_UNAVAILABLE' })
  assert.equal(f.requests.length, 1)
  f.read.release(path)
})

test('direct multi-chunk read uses the server continuation and reauthorizes the first chunk on cache use', async () => {
  const f = readFixture(262145, true, true)
  const viewer = createMediaViewer(f.read)
  const input = { postId: 'synthetic-post', assetId: 'synthetic-image', variant: 'original' }
  const path = await viewer.load(input)
  assert.equal(f.paths.get(path).length, 262145)
  assert.deepEqual(f.requests, [
    { action: 'readMediaFirstChunk', input },
    { action: 'readMediaChunk', input: { locator: 'synthetic-locator-1', index: 1 } },
  ])
  await viewer.save(input.postId, input.assetId)
  assert.deepEqual(f.requests.slice(2), [{ action: 'readMediaFirstChunk', input }])
  assert.deepEqual(f.album, [path])
  f.deny()
  await assert.rejects(viewer.save(input.postId, input.assetId), { code: 'MEDIA_UNAVAILABLE' })
  assert.deepEqual(f.requests.slice(3), [{ action: 'readMediaFirstChunk', input }])
  assert.deepEqual(f.album, [path])
  assert.deepEqual(f.removed, [path])
})

test('direct read rejects invalid continuation or first-chunk bytes before creating a file or falling back', async () => {
  const input = { postId: 'synthetic-post', assetId: 'synthetic-image', variant: 'original' }
  for (const change of [part => ({ ...part, locator: undefined }), part => ({ ...part, locator: 'local-media:2' }), part => ({ ...part, index: 1 }), part => ({ ...part, sha256: '0'.repeat(64) })]) {
    const f = readFixture(262145, true, true)
    f.patch(change)
    const viewer = createMediaViewer(f.read)
    await assert.rejects(viewer.load(input), { code: 'MEDIA_INVALID_RESPONSE' })
    assert.deepEqual(f.requests, [{ action: 'readMediaFirstChunk', input }])
    assert.equal(f.paths.size, 0)
    assert.deepEqual(f.removed, [])
  }
})

test('legacy full-picture reads reuse a displayed, identical preview only after fresh original authorization', async () => {
  for (const size of [510518, 561082, 593547]) {
    const f = readFixture(size, true, true)
    const viewer = createMediaViewer(f.read)
    const image = { postId: 'post', assetId: 'asset' }
    const preview = await viewer.load({ ...image, variant: 'preview' })
    const previewChunks = Math.ceil(size / 262144)
    const original = await viewer.load({ ...image, variant: 'original' })
    assert.deepEqual(f.requests.slice(previewChunks), [{ action: 'readMediaFirstChunk', input: { ...image, variant: 'original' } }])
    assert.equal(original, preview)
    viewer.release(preview)
    await viewer.save(image.postId, image.assetId)
    assert.equal(f.requests.length, previewChunks + 2)
    assert.deepEqual(f.album, [original])
    f.deny()
    await assert.rejects(viewer.save(image.postId, image.assetId), { code: 'MEDIA_UNAVAILABLE' })
    assert.deepEqual(f.album, [original])
    assert.deepEqual(f.removed, [original], 'revocation unlinks the shared file before the gallery releases it')
    viewer.reset()
    assert.deepEqual(f.removed, [original])
  }
})

test('a cross-variant denial purges that asset and prevents an earlier in-flight save from recreating its file', async () => {
  const f = readFixture(1000, true, true, { thumbnailMode: 'private-derived' })
  const viewing = createMediaViewer(f.read)
  const saving = createMediaViewer(f.read)
  const checking = createMediaViewer(f.read)
  const image = { postId: 'post', assetId: 'asset' }
  f.patch(part => ({ ...part, ...(part.variant === 'thumb' && { derived: true }) }))
  const thumb = await viewing.load({ ...image, variant: 'thumb' })
  const preview = await viewing.load({ ...image, variant: 'preview' })
  const original = await viewing.load({ ...image, variant: 'original' })
  assert.equal(original, preview)
  const other = await viewing.load({ ...image, assetId: 'another', variant: 'preview' })
  let finish
  f.patch(part => new Promise(resolve => finish = () => resolve(part)))
  const pendingSave = assert.rejects(saving.save(image.postId, image.assetId), { code: 'MEDIA_UNAVAILABLE' })
  await tick()
  assert.equal(typeof finish, 'function')
  f.deny()
  await assert.rejects(checking.load({ ...image, variant: 'thumb' }), { code: 'MEDIA_UNAVAILABLE' })
  assert.deepEqual([...f.paths.keys()], [other])
  finish()
  await pendingSave
  assert.deepEqual(f.album, [])
  assert.deepEqual([...f.paths.keys()], [other])
  viewing.reset()
  assert.deepEqual(f.removed.sort(), [thumb, preview, other].sort())
})

test('a distinct preview, a changed first block, or another post cannot substitute for the requested original', async () => {
  for (const mode of ['different-image', 'changed-block', 'different-post']) {
    const f = readFixture(561082, true, true)
    const viewer = createMediaViewer(f.read)
    const preview = await viewer.load({ postId: 'post', assetId: 'asset', variant: 'preview' })
    const full = Buffer.from(f.paths.get(preview))
    full[0] ^= 1
    if (mode !== 'different-post') {
      f.patch((part) => {
        const data = full.subarray(part.offset, part.offset + 262144)
        return { ...part, base64: data.toString('base64'), sha256: hash(data), ...(mode === 'different-image' && { imageSha256: hash(full) }) }
      })
    }
    const result = viewer.load({ postId: mode === 'different-post' ? 'another-post' : 'post', assetId: 'asset', variant: 'original' })
    if (mode === 'changed-block') {
      await assert.rejects(result, { code: 'MEDIA_INVALID_RESPONSE' })
      assert.deepEqual([...f.paths.keys()], [preview])
    }
    else {
      const original = await result
      assert.notEqual(original, preview)
      assert.equal(f.requests.length, 6)
      if (mode === 'different-image')
        assert.deepEqual(Buffer.from(f.paths.get(original)), full)
    }
    assert.deepEqual(f.album, [])
    viewer.reset()
  }
})

test('full original still supports an ordinary first-chunk recheck for servers without receipts', async () => {
  const f = readFixture(700000, true, true, { singleOriginalMaxBytes: 700000 })
  const input = { postId: 'post', assetId: 'asset', variant: 'original' }
  const viewer = createMediaViewer(f.read)
  const path = await viewer.load(input)
  await viewer.save('post', 'asset')
  assert.deepEqual(f.requests.map(row => row.input), [{ ...input, fullOriginal: true }, input])
  assert.deepEqual(f.album, [path])
  viewer.reset()
  assert.deepEqual(f.removed, [path])
})

test('save verifies the exact displayed file on the server with no image download and honors revocation', async () => {
  for (const [variant, size] of [['preview', 262145], ['original', 700000], ['original', 700001]]) {
    const f = readFixture(size, true, true, { singleOriginalMaxBytes: 700000, verifyMediaFile: true })
    const input = { postId: 'post', assetId: 'asset', variant }
    const viewer = createMediaViewer(f.read)
    const path = await viewer.load(input)
    assert.equal(f.requests[0].input.fullOriginal, variant === 'original' ? true : undefined)
    const chunks = variant === 'preview' ? 2 : size <= 700000 ? 1 : 3
    assert.equal(f.requests.length, chunks)
    await viewer.save('post', 'asset', variant)
    const check = { action: 'verifyMediaFile', input: { ...input, imageSha256: hash(f.paths.get(path)), receipt: syntheticReceipt } }
    assert.deepEqual(f.requests.slice(chunks), [check])
    f.deny()
    await assert.rejects(viewer.save('post', 'asset', variant), { code: 'MEDIA_UNAVAILABLE' })
    assert.deepEqual(f.requests.slice(chunks), [check, check])
    assert.deepEqual(f.album, [path])
    assert.deepEqual(f.removed, [path])
  }
})

test('a malformed verification response or released lease cannot authorize an album write', async () => {
  for (const mode of ['malformed', 'released']) {
    const f = readFixture(1204, true, true, { verifyMediaFile: true })
    const viewer = createMediaViewer(f.read)
    const path = await viewer.load({ postId: 'post', assetId: 'asset', variant: 'original' })
    f.patch((proof) => {
      if (mode === 'malformed')
        return { verified: 'true' }
      viewer.release(path)
      return proof
    })
    await assert.rejects(viewer.save('post', 'asset'), { code: mode === 'malformed' ? 'MEDIA_INVALID_RESPONSE' : 'MEDIA_UNAVAILABLE' })
    assert.deepEqual(f.album, [])
    assert.deepEqual(f.removed, [path])
  }
})

test('a save recheck timeout preserves the displayed lease and requires fresh authorization on either server version', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  for (const verifyMediaFile of [true, false]) {
    const f = readFixture(320, true, true, { verifyMediaFile })
    const viewer = createMediaViewer(f.read)
    const path = await viewer.load({ postId: 'post', assetId: 'asset', variant: 'preview' })
    let finish
    f.patch(proof => new Promise(resolve => finish = () => resolve(proof)))
    const stalled = assert.rejects(viewer.save('post', 'asset', 'preview'), { code: 'MEDIA_READ_TIMEOUT' })
    await tick()
    context.mock.timers.tick(15000)
    await stalled
    assert.deepEqual([...f.paths.keys()], [path])
    finish()
    await tick()
    assert.deepEqual(f.album, [])
    f.patch(value => value)
    await viewer.save('post', 'asset', 'preview')
    const recheck = verifyMediaFile ? 'verifyMediaFile' : 'readMediaFirstChunk'
    assert.deepEqual(f.requests.map(row => row.action), ['readMediaFirstChunk', recheck, recheck])
    assert.deepEqual(f.album, [path])
    viewer.reset()
    assert.deepEqual(f.removed, [path])
  }
})

test('only a negotiated complete first original can exceed the usual chunk size and never exceeds 700000 bytes', async () => {
  for (const variant of ['preview', 'original']) {
    const f = readFixture(700001, true, true, { singleOriginalMaxBytes: 800000 })
    if (variant === 'preview') {
      f.patch((part) => {
        const bytes = Buffer.alloc(300000)
        return { ...part, done: true, bytes: bytes.length, base64: bytes.toString('base64'), sha256: hash(bytes), imageSha256: hash(bytes) }
      })
    }
    const viewer = createMediaViewer(f.read)
    await assert.rejects(viewer.load({ postId: 'post', assetId: 'asset', variant }), { code: 'MEDIA_INVALID_RESPONSE' })
    assert.equal(f.requests.length, 1)
    assert.equal(f.paths.size, 0)
  }
})

test('a stalled foreground read frees the viewer and its late response cannot write a file', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const f = readFixture(240, true, true)
  const viewer = createMediaViewer(f.read)
  let resume
  f.patch(part => new Promise(resolve => resume = () => resolve(part)))
  const input = { postId: 'post', assetId: 'asset', variant: 'preview' }
  const stalled = assert.rejects(viewer.load(input), { code: 'MEDIA_READ_TIMEOUT' })
  await tick()
  assert.equal(typeof resume, 'function')
  f.patch(value => value)
  const queued = viewer.load({ ...input, assetId: 'next' })
  context.mock.timers.tick(15000)
  await stalled
  const path = await queued
  resume()
  await tick()
  assert.deepEqual([...f.paths.keys()], [path])
  assert.deepEqual(f.album, [])
  viewer.reset()
})

test('shared media status limits waiting, preserves retries and never repeats a write', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const stalled = Promise.withResolvers()
  const { upload } = createCloudMediaPorts(async (action) => {
    calls.push(action)
    return calls.length === 1 ? stalled.promise : { ok: true, data: { state: 'ready' } }
  }, {})
  const { signal } = createMediaAbortController()
  let error
  const first = upload.status('photo', signal).catch((cause) => {
    error = cause.code
  })
  t.mock.timers.tick(15000)
  await tick()
  assert.equal(error, 'MEDIA_READ_TIMEOUT')
  await first
  assert.equal((await upload.status('photo', signal)).state, 'ready')
  stalled.resolve({ ok: true, data: { state: 'pending_review' } })
  await tick()
  assert.deepEqual(calls, ['getMediaStatus', 'getMediaStatus'])
})

test('a capability request has the same deadline without a viewer signal and may be retried', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let lateFailure
  const first = assert.rejects(withMediaReadTimeout(() => new Promise((_resolve, reject) => lateFailure = reject)), { code: 'MEDIA_READ_TIMEOUT' })
  context.mock.timers.tick(15000)
  await first
  lateFailure(new Error('late transport error'))
  assert.equal(await withMediaReadTimeout(async () => 'fresh'), 'fresh')
})

test('direct cache reuse refuses changed first bytes even if the reported full image digest is unchanged', async () => {
  const f = readFixture(262145, true, true)
  const viewer = createMediaViewer(f.read)
  const input = { postId: 'synthetic-post', assetId: 'synthetic-image', variant: 'original' }
  const path = await viewer.load(input)
  f.patch((part) => {
    const bytes = Buffer.from(part.base64, 'base64')
    bytes[0] ^= 1
    return { ...part, base64: bytes.toString('base64'), sha256: hash(bytes) }
  })
  await assert.rejects(viewer.save(input.postId, input.assetId), { code: 'MEDIA_INVALID_RESPONSE' })
  assert.deepEqual(f.removed, [path])
  assert.deepEqual(f.album, [])
})

test('a large original retries only the failed continuation, with a single retry budget per photo', async () => {
  for (const twice of [false, true]) {
    const f = readFixture(2 * 262144 + 70, true, true)
    const viewer = createMediaViewer(f.read)
    const interruptions = new Set(twice ? [1, 2] : [1])
    f.patch((part) => {
      if (interruptions.delete(part.index))
        throw Object.assign(new Error('连接中断'), { code: 'NETWORK_ERROR' })
      return part
    })
    const read = viewer.load({ postId: 'p', assetId: 'a', variant: 'original' })
    if (twice) {
      await assert.rejects(read, { code: 'NETWORK_ERROR' })
      assert.equal(f.paths.size, 0)
    }
    else {
      assert.equal(f.paths.get(await read).length, 2 * 262144 + 70)
    }
    assert.deepEqual(f.requests.map(row => row.input.index ?? 0), [0, 1, 1, 2])
    viewer.reset()
  }
})

test('download rejects a corrupt continuation before opening any local file', async () => {
  const bytes = new Uint8Array(262145)
  const { read } = createCloudMediaPorts(async (action, input) => {
    if (action === 'getMediaCapabilities')
      return { ok: true, data: { access: true, chunkBytes: 262144, maxBytes: bytes.length } }
    const part = bytes.slice(input.index * 262144, (input.index + 1) * 262144)
    return { ok: true, data: { index: input.index, offset: input.index * 262144, bytes: bytes.length, mime: 'image/png', base64: Buffer.from(part).toString('base64'), sha256: input.index ? 'bad-digest' : hash(part), imageSha256: hash(bytes), done: input.index === 1 } }
  }, {
    read: async () => bytes,
    writeVerified: async () => assert.fail('must not persist any part of a corrupt download'),
    remove: () => assert.fail('no file has been created'),
    saveToAlbum: async () => {},
  })
  await assert.rejects(read.download('locator', new AbortController().signal), { code: 'MEDIA_INVALID_RESPONSE' })
})

test('malformed size policy fails before local reads, allocation or chunk requests', async () => {
  for (const maxBytes of [undefined, 0, -1, NaN, Infinity, 262144 * 80 + 1]) {
    let chunks = 0
    const ports = createCloudMediaPorts(async (action) => {
      if (action === 'getMediaCapabilities')
        return { ok: true, data: { upload: true, access: true, chunkBytes: 262144, maxBytes } }
      if (action === 'inspectMediaUpload')
        return { ok: true, data: { bytes: 1, chunks: [] } }
      chunks++
      assert.fail('malformed size policy must stop transport')
    }, {
      read: async () => assert.fail('must not read selected source'),
      writeVerified: async () => assert.fail('must not write a local file'),
      remove: () => {},
      saveToAlbum: async () => {},
    })
    const signal = new AbortController().signal
    await assert.rejects(ports.read.download('locator', signal), { code: 'MEDIA_DISABLED' })
    await assert.rejects(ports.upload.upload(`${'a'.repeat(32)}.${'b'.repeat(32)}`, 'picked', () => {}, signal), { code: 'MEDIA_DISABLED' })
    assert.equal(chunks, 0)
  }
})

test('repeated original preview and save reauthorize and verify the first chunk instead of transferring the rest again', async () => {
  const f = readFixture()
  const viewer = createMediaViewer(f.read)
  const input = { postId: 'synthetic-post', assetId: 'synthetic-asset', variant: 'original' }
  const first = await viewer.load(input)
  const second = await viewer.load(input)
  assert.equal(second, first)
  await viewer.save(input.postId, input.assetId)
  assert.deepEqual(f.album, [first])
  assert.equal(f.requests.filter(row => row.action === 'resolveMediaAccess').length, 3)
  assert.deepEqual(f.requests.filter(row => row.action === 'readMediaChunk').map(row => row.input.index), [0, 1, 0, 0])
  assert.equal(f.paths.size, 1)
  viewer.release(first)
  assert.equal(f.paths.has(first), true)
  viewer.reset()
  assert.deepEqual(f.removed, [first])
})

test('two viewers sharing the same Cloud read port keep independent leases on one temporary original', async () => {
  const f = readFixture()
  const one = createMediaViewer(f.read)
  const two = createMediaViewer(f.read)
  const input = { postId: 'synthetic-post', assetId: 'synthetic-asset', variant: 'original' }
  const first = await one.load(input)
  assert.equal(await two.load(input), first)
  one.reset()
  assert.equal(f.paths.has(first), true)
  assert.deepEqual(f.removed, [])
  await two.save(input.postId, input.assetId)
  assert.deepEqual(f.album, [first])
  assert.equal(f.paths.has(first), true)
  two.reset()
  assert.deepEqual(f.removed, [first])
})

test('canceling a second viewer during fresh authorization does not remove another viewer\'s original', async () => {
  const f = readFixture()
  const one = createMediaViewer(f.read)
  const two = createMediaViewer(f.read)
  const input = { postId: 'synthetic-post', assetId: 'synthetic-asset', variant: 'original' }
  const path = await one.load(input)
  let finish
  let entered = false
  f.patch(async (part) => {
    entered = true
    await new Promise(resolve => finish = resolve)
    return part
  })
  const pending = assert.rejects(two.load(input), { name: 'AbortError' })
  for (let attempt = 0; attempt < 20; attempt++) {
    if (entered)
      break
    await tick()
  }
  assert.equal(entered, true)
  two.reset()
  assert.equal(f.paths.has(path), true)
  finish()
  await pending
  assert.equal(f.paths.has(path), true)
  assert.deepEqual(f.removed, [])
  one.reset()
  assert.deepEqual(f.removed, [path])
})

test('concurrent viewers settle each acquired lease and discard only the duplicate temporary file', async () => {
  const f = readFixture()
  const one = createMediaViewer(f.read)
  const two = createMediaViewer(f.read)
  const input = { postId: 'synthetic-post', assetId: 'synthetic-asset', variant: 'original' }
  const arrivals = []
  f.patch(async (part) => {
    if (part.index === 1)
      await new Promise(resolve => arrivals.push(resolve))
    return part
  })
  const first = one.load(input)
  const second = two.load(input)
  for (let attempt = 0; arrivals.length < 2 && attempt < 20; attempt++) await tick()
  assert.equal(arrivals.length, 2)
  arrivals[0]()
  const path = await first
  arrivals[1]()
  assert.equal(await second, path)
  assert.equal(f.paths.size, 1)
  assert.equal(f.removed.length, 1, 'the losing completed file is removed without deleting the shared original')
  one.reset()
  assert.equal(f.paths.has(path), true)
  two.reset()
  assert.equal(f.paths.size, 0)
  assert.equal(f.removed.filter(value => value === path).length, 1)
})

test('changed first-chunk identity or an unknown authorization clears the matching cache and cannot save cached bytes', async () => {
  for (const change of [part => ({ ...part, imageSha256: '0'.repeat(64) }), part => ({ ...part, bytes: part.bytes - 1 }), part => ({ ...part, mime: 'image/jpeg' }), part => ({ ...part, variant: 'thumb' })]) {
    const f = readFixture()
    const viewer = createMediaViewer(f.read)
    const path = await viewer.load({ postId: 'synthetic-post', assetId: 'synthetic-asset', variant: 'original' })
    f.patch(change)
    await assert.rejects(viewer.save('synthetic-post', 'synthetic-asset'), { code: 'MEDIA_INVALID_RESPONSE' })
    assert.deepEqual(f.album, [])
    assert.deepEqual(f.removed, [path])
    assert.equal(f.paths.size, 0)
    viewer.reset()
    assert.deepEqual(f.removed, [path])
  }
  const f = readFixture()
  const viewer = createMediaViewer(f.read)
  const path = await viewer.load({ postId: 'synthetic-post', assetId: 'synthetic-asset', variant: 'original' })
  f.deny()
  await assert.rejects(viewer.save('synthetic-post', 'synthetic-asset'), { code: 'MEDIA_UNAVAILABLE' })
  assert.deepEqual(f.album, [])
  assert.deepEqual(f.removed, [path])
})

test('Cloud read locator hints and retained temporary files are bounded and can be released without affecting selected sources', async () => {
  const f = readFixture(32)
  const controllers = []
  let listeners = 0
  for (let index = 0; index < 80; index++) {
    const controller = new AbortController()
    controllers.push(controller)
    const add = controller.signal.addEventListener.bind(controller.signal)
    const remove = controller.signal.removeEventListener.bind(controller.signal)
    controller.signal.addEventListener = (...args) => {
      if (args[0] === 'abort')
        listeners++
      return add(...args)
    }
    controller.signal.removeEventListener = (...args) => {
      if (args[0] === 'abort')
        listeners--
      return remove(...args)
    }
    await f.read.resolve({ postId: 'synthetic-post', assetId: `synthetic-asset-${index}`, variant: 'original' }, controller.signal)
  }
  assert.ok(listeners > 0 && listeners <= 64)
  controllers.forEach(controller => controller.abort())
  assert.equal(listeners, 0)
  const paths = []
  for (let index = 0; index < 10; index++) {
    const signal = new AbortController().signal
    const { locator } = await f.read.resolve({ postId: 'synthetic-post', assetId: `synthetic-file-${index}`, variant: 'original' }, signal)
    paths.push(await f.read.download(locator, signal))
  }
  const signal = new AbortController().signal
  const { locator } = await f.read.resolve({ postId: 'synthetic-post', assetId: 'synthetic-extra', variant: 'original' }, signal)
  await assert.rejects(f.read.download(locator, signal), { code: 'MEDIA_BUSY' })
  assert.equal(f.paths.size, 10)
  paths.forEach(path => f.read.release(path))
  assert.equal(f.paths.size, 0)
  assert.equal(f.removed.length, 10)
  f.read.release('selected-source-must-not-be-removed')
  assert.equal(f.removed.length, 10)
})
