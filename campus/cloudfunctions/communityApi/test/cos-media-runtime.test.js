const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const process = require('node:process')
const { test } = require('node:test')
const jpeg = require('jpeg-js')
const { PNG } = require('pngjs')
const { createApi } = require('../lib/api')
const { attachMedia } = require('../lib/media/attachments')
const { createCosStorage } = require('../lib/media/cos-storage')
const { sha256 } = require('../lib/media/image-codec')
const { createImsReview } = require('../lib/media/ims-review')
const { createMediaRuntime } = require('../lib/media/runtime')
const { createPrivacyActions } = require('../lib/privacy')
const { policy, runtimeFixture } = require('./media-runtime-fixture')

const fileIDPrefix = 'cloud://isolated.synthetic-123/'
const png = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([1, 2, 3, 255]) })

function cosFixture(options = {}) {
  const files = new Map()
  const calls = []
  let sequence = 0
  let status = 'Enabled'
  const client = {
    getBucketVersioning(input, callback) {
      calls.push({ method: 'getBucketVersioning', input })
      callback(null, { VersioningConfiguration: { Status: status } })
    },
    listObjectVersions(input, callback) {
      calls.push({ method: 'listObjectVersions', input })
      callback(null, { Versions: [...files].filter(([, row]) => row.Key.startsWith(input.Prefix)).map(([VersionId, row]) => ({ Key: row.Key, VersionId, Size: String(row.bytes.length) })), DeleteMarkers: [], IsTruncated: 'false' })
    },
    async putObject(input, callback) {
      calls.push({ method: 'putObject', input })
      assert.equal(typeof input.Body.pipe, 'function', 'stream body prevents automatic SDK PUT retries')
      const parts = []
      for await (const part of input.Body) parts.push(part)
      const version = `synthetic-version-${++sequence}`
      files.set(version, { Key: input.Key, bytes: Buffer.concat(parts), headers: { 'x-cos-meta-sha256': input['x-cos-meta-sha256'], 'x-cos-meta-operation-id': input['x-cos-meta-operation-id'], 'content-length': String(input.ContentLength) } })
      if (options.lostAck)
        callback(new Error('synthetic response lost'))
      else callback(null, { VersionId: version })
    },
    headObject(input, callback) {
      calls.push({ method: 'headObject', input })
      const row = files.get(input.VersionId)
      if (!row || row.Key !== input.Key)
        callback({ statusCode: 404, code: 'NoSuchVersion' })
      else callback(null, { headers: row.headers, VersionId: input.VersionId })
    },
    getObject(input, callback) {
      const call = { method: 'getObject', input }
      calls.push(call)
      const row = files.get(input.VersionId)
      let body = Buffer.from(row.bytes)
      let headers = { ...row.headers, 'x-cos-version-id': input.VersionId }
      let statusCode = 200
      if (input.Range) {
        const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(input.Range)
        body = body.subarray(Number(start), Number(end) + 1)
        headers = { ...headers, 'content-length': String(body.length), 'content-range': `bytes ${start}-${end}/${row.bytes.length}` }
        statusCode = 206
      }
      const result = options.rangeTransform?.({ body, headers, statusCode }) ?? { body, headers, statusCode }
      call.returnedBytes = result.body.length
      if (input.Output) {
        input.Output.once('error', callback)
        input.Output.end(result.body, () => callback(null, { headers: result.headers, statusCode: result.statusCode }))
      }
      else {
        callback(null, { Body: result.body, headers: result.headers, statusCode: result.statusCode })
      }
    },
    deleteObject(input, callback) {
      calls.push({ method: 'deleteObject', input })
      assert.ok(input.VersionId, 'never issue unversioned delete')
      options.beforeDelete?.(files, input)
      files.delete(input.VersionId)
      callback(null, { VersionId: input.VersionId })
    },
  }
  return { client, files, calls, suspend: () => status = 'Suspended' }
}

async function fixture(options = {}) {
  const f = await runtimeFixture()
  if (options.startTime)
    f.move(options.startTime - f.clock())
  const cos = cosFixture(options)
  const storage = createCosStorage({ environment: 'isolated', bucket: 'synthetic-123', region: 'ap-shanghai', fileIDPrefix, verified: true, client: cos.client, clock: f.clock })
  const trigger = {}
  const review = options.createReview?.(f, storage) ?? { submit: async task => `trace_${task.assetId}`, verifyCallback: async () => null }
  const runtime = createMediaRuntime({ db: f.db, cloud: f.cloud, storage, environment: 'isolated', fileIDPrefix, clock: f.clock, policy, review, capabilities: { upload: true, review: true, access: true, cleanup: true, erasureCleanup: true, privateNamespaceConfirmed: true, reviewTransportVerified: true, imsTransportVerified: true }, verifyTrigger: value => value === trigger, stopRequested: async () => false })
  const image = options.image ?? png
  const grant = await runtime.service.reserveMediaUpload(f.actor, { requestId: 'synthetic-upload', bytes: image.length, mime: options.mime ?? 'image/png' }, { includeCreationHint: options.includeCreationHint === true })
  for (let index = 0, offset = 0; offset < image.length; index++, offset += 262144) {
    const part = image.subarray(offset, offset + 262144)
    await runtime.uploadChunk(f.actor, { assetId: grant.assetId, sessionId: grant.sessionId, index, base64: part.toString('base64'), sha256: sha256(part) })
  }
  return { ...f, runtime, storage, cos, trigger, grant }
}

const imsImage = PNG.sync.write({ width: 64, height: 64, data: Buffer.alloc(64 * 64 * 4, 255) })

function imsAdapter(f, storage, review, dailyAttempts = 25) {
  return createImsReview({
    db: f.db,
    storage,
    policy: { ...policy, environmentDailyImsReviews: dailyAttempts },
    environment: 'isolated',
    fileIDPrefix,
    clock: f.clock,
    transportVerified: true,
    client: { configured: true, review },
  })
}

test('IMS relay signs the exact persisted version before claiming a billable review', async () => {
  let signingAvailable = false
  const signed = []
  const reviewed = []
  const url = 'https://synthetic-123.cos.ap-shanghai.myqcloud.com/synthetic-signed-image'
  const f = await fixture({ image: imsImage, createReview: (state, storage) => createImsReview({
    db: state.db,
    policy: { ...policy, environmentDailyImsReviews: 25 },
    storage: {
      ...storage,
      async reviewUrl(input) {
        signed.push(input)
        if (!signingAvailable)
          throw new Error('synthetic signing failure')
        return { url }
      },
    },
    environment: 'isolated',
    fileIDPrefix,
    clock: state.clock,
    transportVerified: true,
    useSignedUrl: true,
    client: { configured: true, async reviewUrl(value) {
      reviewed.push(value)
      return { requestId: 'synthetic-ims-relay-pass', verdict: 'pass' }
    } },
  }) })
  await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, f.grant), { code: 'MEDIA_RETRY' })
  assert.deepEqual(reviewed, [])
  const before = await f.db.get('media_assets', f.grant.assetId)
  assert.equal(before.usage.imsReviewRequests, undefined)
  signingAvailable = true
  assert.equal((await f.runtime.service.finishMediaUpload(f.actor, f.grant)).state, 'ready')
  assert.deepEqual(signed, [0, 1].map(() => ({ key: before.storage.original.path, version: before.storage.original.versionId, ttlSeconds: 300 })))
  assert.deepEqual(reviewed, [url])
  const after = await f.db.get('media_assets', f.grant.assetId)
  assert.equal(after.usage.imsReviewRequests, 1)
  assert.equal(after.usage.originalReadRequests - before.usage.originalReadRequests, 3, 'one retry readback plus up to two IMS fetches')
  assert.equal(after.usage.originalReadBytes - before.usage.originalReadBytes, 3 * after.original.bytes)
})

test('synchronous review checks the exact stored COS version and charges only one provider request on concurrent finish', async () => {
  let begin
  let complete
  const started = new Promise((resolve) => {
    begin = resolve
  })
  const result = new Promise((resolve) => {
    complete = resolve
  })
  let calls = 0
  const f = await fixture({
    image: imsImage,
    includeCreationHint: true,
    createReview: (state, storage) => imsAdapter(state, storage, async (bytes) => {
      calls++
      assert.equal(sha256(bytes), sha256(imsImage))
      begin()
      return result
    }),
  })
  assert.equal(f.grant.created, true)
  const resumed = await f.runtime.service.reserveMediaUpload(f.actor, { requestId: 'synthetic-upload', bytes: imsImage.length, mime: 'image/png' }, { includeCreationHint: true })
  assert.equal(resumed.assetId, f.grant.assetId)
  assert.equal(resumed.created, undefined)
  const first = f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await Promise.race([started, first])
  try {
    await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, f.grant), { code: 'MEDIA_REVIEW_UNCERTAIN' })
  }
  finally {
    complete({ requestId: 'synthetic-ims-pass', verdict: 'pass' })
  }
  assert.equal((await first).state, 'ready')
  const asset = await f.db.get('media_assets', f.grant.assetId)
  assert.equal(asset.review.provider, 'ims')
  assert.equal(asset.review.traceId, 'synthetic-ims-pass')
  assert.equal(asset.usage.imsReviewRequests, 1)
  assert.equal(asset.usage.originalReadRequests, 1)
  assert.equal(asset.usage.originalReadBytes, asset.original.bytes)
  const reads = f.cos.calls.filter(call => call.method === 'getObject')
  assert.deepEqual(reads.map(call => call.input.VersionId), [asset.storage.original.versionId], 'IMS reuses the exact COS readback')
  assert.equal(f.cos.calls.filter(call => call.method === 'headObject').length, 2)
  assert.equal((await f.runtime.service.finishMediaUpload(f.actor, f.grant)).state, 'ready')
  assert.equal(calls, 1)
  await assert.rejects(f.runtime.service.acceptReviewCallback({}), { code: 'MEDIA_INVALID_CALLBACK' })
})

test('an exhausted transaction conflict while recording an IMS result retries the write without another review', async () => {
  let reviews = 0
  let writeConflicts = 0
  const f = await fixture({
    image: imsImage,
    createReview: (state, storage) => imsAdapter(state, storage, async () => {
      reviews++
      return { requestId: 'synthetic-ims-completion-retry', verdict: 'pass' }
    }),
  })
  const transaction = f.db.transaction
  f.db.transaction = callback => transaction(tx => callback({
    ...tx,
    async set(collection, id, row) {
      if (collection === 'media_review_traces' && row.status === 'completed' && writeConflicts < 1) {
        writeConflicts++
        throw Object.assign(new Error('synthetic commit conflict'), { code: 'DATABASE_TRANSACTION_CONFLICT' })
      }
      return tx.set(collection, id, row)
    },
  }))
  assert.equal((await f.runtime.actions.finishMediaUpload(f.grant, f.user)).state, 'ready')
  assert.equal((await f.runtime.actions.getMediaStatus(f.grant, f.user)).state, 'ready')
  assert.equal(writeConflicts, 1)
  assert.equal(reviews, 1)
})

test('synchronous review denies risk and keeps ambiguous responses unpublished without resending', async () => {
  for (const uncertain of [false, true]) {
    let calls = 0
    const f = await fixture({
      image: imsImage,
      createReview: (state, storage) => imsAdapter(state, storage, async () => {
        calls++
        if (uncertain)
          throw new Error('synthetic provider timeout')
        return { requestId: 'synthetic-ims-risky', verdict: 'risky' }
      }),
    })
    for (let attempt = 0; attempt < 2; attempt++) {
      if (uncertain)
        await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, f.grant), { code: 'MEDIA_REVIEW_UNCERTAIN' })
      else
        assert.equal((await f.runtime.service.finishMediaUpload(f.actor, f.grant)).state, 'quarantined')
    }
    assert.equal(calls, 1)
    const asset = await f.db.get('media_assets', f.grant.assetId)
    assert.equal(asset.state, uncertain ? 'pending_review' : 'quarantined')
  }
})

test('IMS records review, explicit block and provider failure separately and never repeats the request', async () => {
  for (const [verdict, reviewOutcome] of [['review', 'review'], ['block', 'risky'], ['failed', 'failed'], ['risky', undefined]]) {
    let calls = 0
    const f = await fixture({ image: imsImage, createReview: (state, storage) => imsAdapter(state, storage, async () => {
      calls++
      return { requestId: 'synthetic-reviewed-image', verdict }
    }) })
    const status = { assetId: f.grant.assetId, state: 'quarantined', ...(reviewOutcome && { reviewOutcome }) }
    assert.deepEqual(await f.runtime.service.finishMediaUpload(f.actor, f.grant), status)
    assert.deepEqual(await f.runtime.service.finishMediaUpload(f.actor, f.grant), status)
    assert.deepEqual(await f.runtime.service.getMediaStatus(f.actor, f.grant.assetId), status)
    const attempt = (await f.db.scan('media_review_traces')).find(row => row.status === 'completed')
    assert.equal(attempt.verdict, verdict)
    assert.equal(attempt.requestId, 'synthetic-reviewed-image')
    assert.equal(calls, 1)
  }
})

test('concurrent images share the IMS submission-day limit and a lost acknowledgement keeps its slot', async () => {
  let calls = 0
  const f = await fixture({
    image: imsImage,
    startTime: Date.parse('2026-11-17T23:59:58+08:00'),
    createReview: (state, storage) => imsAdapter(state, storage, async () => {
      calls++
      throw new Error('lost response')
    }, 1),
  })
  const second = await f.runtime.service.reserveMediaUpload(f.actor, { requestId: 'other-photo', bytes: imsImage.length, mime: 'image/png' })
  await f.runtime.uploadChunk(f.actor, { assetId: second.assetId, sessionId: second.sessionId, index: 0, base64: imsImage.toString('base64'), sha256: sha256(imsImage) })
  f.move(3000)
  const grants = [f.grant, second]
  const results = await Promise.allSettled(grants.map(g => f.runtime.service.finishMediaUpload(f.actor, g)))
  assert.deepEqual(results.map(row => row.reason?.code).sort(), ['MEDIA_QUOTA_EXCEEDED', 'MEDIA_REVIEW_UNCERTAIN'])
  const claimed = grants[results.findIndex(row => row.reason?.code === 'MEDIA_REVIEW_UNCERTAIN')]
  await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, claimed), { code: 'MEDIA_REVIEW_UNCERTAIN' })
  assert.equal(calls, 1)
  const budget = (await f.db.scan('media_budgets')).filter(row => row.kind === 'environment-ims-reviews')
  assert.deepEqual(budget.map(({ day, count }) => ({ day, count })), [{ day: '2026-11-18', count: 1 }])
  assert.equal((await f.db.scan('media_review_traces')).filter(row => row.status === 'uncertain').length, 1)
  f.move(policy.reviewMs)
  assert.deepEqual(await f.runtime.service.getMediaStatus(f.actor, claimed.assetId), { assetId: claimed.assetId, state: 'quarantined', reviewOutcome: 'timeout' })
})

test('IMS reads the original on recovery from a lost PUT acknowledgement and can retry the read', async () => {
  let reads = 0
  let sent = 0
  const f = await fixture({
    image: imsImage,
    lostAck: true,
    createReview: (state, storage) => imsAdapter(state, { ...storage, async read(request) {
      if (++reads === 1)
        throw new Error('synthetic read timeout')
      return storage.read(request)
    } }, async () => {
      sent++
      return { requestId: 'synthetic-retry-pass', verdict: 'pass' }
    }),
  })
  await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, f.grant), { code: 'MEDIA_RETRY' })
  assert.equal(sent, 0)
  assert.equal((await f.runtime.service.finishMediaUpload(f.actor, f.grant)).state, 'ready')
  assert.equal(reads, 2)
  assert.equal(sent, 1)
  assert.equal(f.cos.calls.filter(call => call.method === 'putObject').length, 1)
  assert.equal((await f.db.get('media_assets', f.grant.assetId)).usage.imsReviewRequests, 1)
})

test('IMS reads the persisted COS version when the local readback names another version', async () => {
  const f = await fixture({
    image: imsImage,
    createReview(state, storage) {
      const adapter = imsAdapter(state, storage, async (bytes) => {
        assert.ok(bytes.equals(imsImage))
        return { requestId: 'synthetic-fallback-pass', verdict: 'pass' }
      })
      return { ...adapter, submit(task, readback) {
        assert.ok(readback?.versionId)
        return adapter.submit(task, { ...readback, versionId: 'other-object-version' })
      } }
    },
  })
  assert.equal((await f.runtime.service.finishMediaUpload(f.actor, f.grant)).state, 'ready')
  const asset = await f.db.get('media_assets', f.grant.assetId)
  const reads = f.cos.calls.filter(call => call.method === 'getObject')
  assert.deepEqual(reads.map(call => call.input.VersionId), [asset.storage.original.versionId, asset.storage.original.versionId])
  assert.equal(asset.usage.originalReadRequests, 2)
  assert.equal(asset.usage.imsReviewRequests, 1)
})

test('media provider cutover refuses new references approved under the previous provider', async () => {
  const f = await fixture()
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  const attach = reviewProvider => f.db.transaction(tx => attachMedia(f.runtime.store.forTransaction(tx), {
    actor: f.actor,
    environment: 'isolated',
    policy,
    reviewProvider,
    enabled: true,
    postId: 'synthetic-post',
    expectedRevision: null,
    nextRevision: 1,
    mediaAssetIds: [f.grant.assetId],
    now: f.clock(),
  }))
  await assert.rejects(attach('ims'), { code: 'MEDIA_UNAVAILABLE' })
  assert.deepEqual(await attach('wechat'), [f.grant.assetId])
})

test('IMS marks small images unavailable before a paid review request', async () => {
  let calls = 0
  const f = await fixture({
    createReview: (state, storage) => imsAdapter(state, storage, async () => {
      calls++
      return { requestId: 'unexpected-ims-request', verdict: 'pass' }
    }),
  })
  assert.equal((await f.runtime.service.finishMediaUpload(f.actor, f.grant)).state, 'quarantined')
  assert.equal(calls, 0)
})

test('provider switch keeps an earlier pending WeChat attempt from being resubmitted to IMS', async () => {
  const f = await fixture({
    image: imsImage,
    createReview: () => ({
      submit: async () => { throw Object.assign(new Error('uncertain WeChat response'), { code: 'MEDIA_REVIEW_UNCERTAIN' }) },
      verifyCallback: async () => null,
    }),
  })
  await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, f.grant), { code: 'MEDIA_REVIEW_UNCERTAIN' })
  let calls = 0
  const runtime = createMediaRuntime({
    db: f.db,
    cloud: f.cloud,
    storage: f.storage,
    environment: 'isolated',
    fileIDPrefix,
    clock: f.clock,
    policy,
    review: imsAdapter(f, f.storage, async () => {
      calls++
      return { requestId: 'unexpected', verdict: 'pass' }
    }),
    capabilities: { upload: true, review: true, privateNamespaceConfirmed: true, imsTransportVerified: true },
  })
  assert.equal((await runtime.service.finishMediaUpload(f.actor, f.grant)).state, 'pending_review')
  assert.equal(calls, 0)
})

function largePng(edge = 300) {
  let seed = 7
  const pixels = Buffer.alloc(edge * edge * 4)
  for (let index = 0; index < pixels.length; index++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    pixels[index] = seed >>> 24
  }
  return PNG.sync.write({ width: edge, height: edge, data: pixels })
}

function coldReader(f, thumbnailRuntimeVerified = false, readPolicy = policy) {
  return createMediaRuntime({ db: f.db, cloud: f.cloud, storage: f.storage, environment: 'isolated', fileIDPrefix, clock: f.clock, policy: readPolicy, accessKey: 'synthetic-key-for-cold-range-tests-only', capabilities: { access: true, privateNamespaceConfirmed: true, thumbnailRuntimeVerified } })
}

test('cold instances deliver exact-version ranges instead of repeatedly reading the complete original', async () => {
  const f = await fixture({ image: largePng() })
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  const actor = f.runtime.actorFromUser(f.reader)
  const access = await coldReader(f).service.resolveMediaAccess(actor, { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original' })
  const asset = await f.db.get('media_assets', f.grant.assetId)
  const before = f.cos.calls.length
  const parts = []
  for (let index = 0; index < Math.ceil(asset.original.bytes / 262144); index++) {
    const part = await coldReader(f).readChunk(actor, { locator: access.locator, index })
    parts.push(Buffer.from(part.base64, 'base64'))
  }
  assert.equal(sha256(Buffer.concat(parts)), asset.original.digest)
  const gets = f.cos.calls.slice(before).filter(row => row.method === 'getObject')
  assert.deepEqual(gets.map(row => row.input.Range), ['bytes=0-262143', `bytes=262144-${asset.original.bytes - 1}`])
  assert.ok(gets.every(row => row.input.VersionId === asset.storage.original.versionId))
  assert.equal(gets.reduce((sum, row) => sum + row.returnedBytes, 0), asset.original.bytes)
  const current = await f.db.get('media_assets', f.grant.assetId)
  assert.equal(current.usage.rangeExpectedBytes, asset.original.bytes)
  assert.equal(current.usage.rangeValidatedBytes, asset.original.bytes)
  assert.equal(current.usage.originalReadBytes - asset.usage.originalReadBytes, asset.original.bytes * gets.length, 'upper bounds do not claim measured or free source traffic')
  const budget = (await f.db.scan('media_budgets')).find(row => row.kind === 'read')
  assert.equal(budget.confirmed, (gets.length + 1) * asset.original.bytes, 'each range still allows a full source read plus its response')
})

test('a small image fits a small read budget and a second delivery still stops before COS', async () => {
  const f = await fixture()
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  const asset = await f.db.get('media_assets', f.grant.assetId)
  const actor = f.runtime.actorFromUser(f.reader)
  const runtime = coldReader(f, false, { ...policy, dailyReadBytes: asset.original.bytes * 2 })
  const access = await runtime.service.resolveMediaAccess(actor, { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original' })
  assert.equal((await runtime.readChunk(actor, { ...access, index: 0 })).bytes, asset.original.bytes)
  const before = f.cos.calls.length
  await assert.rejects(runtime.readChunk(actor, { ...access, index: 0 }), { code: 'MEDIA_QUOTA_EXCEEDED' })
  assert.equal(f.cos.calls.length, before)
})

test('direct first read sends a complete small original without creating a locator', async () => {
  const f = await fixture()
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  const runtime = coldReader(f)
  const input = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original' }
  const part = await runtime.actions.readMediaFirstChunk(input, f.reader)
  const asset = await f.db.get('media_assets', f.grant.assetId)
  assert.equal(part.done, true)
  assert.equal(part.locator, undefined)
  assert.equal(part.imageSha256, asset.original.digest)
  assert.equal(asset.accessGrants, undefined)
  assert.equal(asset.usage.deliveredChunks, 1)
  await assert.rejects(runtime.actions.readMediaFirstChunk({ ...input, variant: 'thumb' }, f.reader), { code: 'MEDIA_UNAVAILABLE' })
})

test('direct first read issues a caller-bound continuation for a large original', async () => {
  const f = await fixture({ image: largePng() })
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  const runtime = coldReader(f)
  const input = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original' }
  const first = await runtime.actions.readMediaFirstChunk(input, f.reader)
  assert.equal(first.done, false)
  assert.match(first.locator, /^[a-f\d]{32}_[a-f\d]{24}_[\w-]{43}$/)
  const next = { locator: first.locator, index: 1 }
  await assert.rejects(runtime.actions.readMediaChunk(next, f.user), { code: 'MEDIA_UNAVAILABLE' })
  const second = await runtime.actions.readMediaChunk(next, f.reader)
  assert.equal(second.done, true)
  assert.equal(sha256(Buffer.concat([first, second].map(part => Buffer.from(part.base64, 'base64')))), first.imageSha256)
  const post = await f.db.get('posts', input.postId)
  await f.db.set('posts', post._id, { ...post, visibility: 'hidden' })
  await assert.rejects(runtime.actions.readMediaChunk(next, f.reader), { code: 'MEDIA_UNAVAILABLE' })
})

test('legacy originals without a chunk manifest retain full digest verification and conservative cold-read costs', async () => {
  const f = await fixture({ image: largePng() })
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  const asset = await f.db.get('media_assets', f.grant.assetId)
  delete asset.storage.original.chunkManifest
  await f.db.set('media_assets', asset._id, asset)
  const actor = f.runtime.actorFromUser(f.reader)
  const access = await coldReader(f).service.resolveMediaAccess(actor, { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original' })
  const before = f.cos.calls.length
  for (let index = 0; index < 2; index++) await coldReader(f).readChunk(actor, { locator: access.locator, index })
  const gets = f.cos.calls.slice(before).filter(row => row.method === 'getObject')
  assert.deepEqual(gets.map(row => row.input.Range), [undefined, undefined])
  assert.equal(gets.reduce((sum, row) => sum + row.returnedBytes, 0), asset.original.bytes * 2)
  assert.equal(Object.hasOwn((await f.db.get('media_assets', asset._id)).storage.original, 'chunkManifest'), false, 'reading never migrates or invents trusted hashes')
})

test('stored oversized legacy descriptors are refused before native I/O, allocation or restore metadata checks', async () => {
  const f = await fixture()
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  const asset = await f.db.get('media_assets', f.grant.assetId)
  const large = Buffer.alloc(policy.maxBytes + 1, 37)
  const descriptor = asset.storage.original
  descriptor.bytes = large.length
  descriptor.digest = sha256(large)
  delete descriptor.chunkManifest
  const physical = f.cos.files.get(descriptor.versionId)
  physical.bytes = large
  physical.headers['content-length'] = String(large.length)
  physical.headers['x-cos-meta-sha256'] = descriptor.digest
  await f.db.set('media_assets', asset._id, asset)
  const before = f.cos.calls.length
  const reader = coldReader(f)
  await assert.rejects(reader.objects.readOriginal(await f.db.get('media_assets', asset._id), { fresh: true }), { code: 'MEDIA_OBJECT_CHANGED' })
  assert.equal(f.cos.calls.length, before, 'a malformed stored size must not start even HEAD or GET')
  await assert.rejects(reader.objects.head(asset.original.key), { code: 'MEDIA_OBJECT_CHANGED' })
  assert.equal(f.cos.calls.length, before)
})

test('invalid stored size/digest and a lowered current policy fail before cold or warm reads and native restore I/O', async () => {
  const changes = [
    descriptor => descriptor.bytes = 0,
    descriptor => descriptor.bytes = 1,
    descriptor => descriptor.bytes = -1,
    descriptor => descriptor.bytes = 1.5,
    descriptor => descriptor.bytes = Number.MAX_SAFE_INTEGER,
    descriptor => descriptor.digest = 'bad-digest',
    descriptor => descriptor.digest = 'A'.repeat(64),
    descriptor => descriptor.digest = '0'.repeat(64),
    descriptor => descriptor.record.bytes++,
    (descriptor) => {
      descriptor.path = descriptor.path.replace(/\/[a-f\d]{64}$/, `/${'0'.repeat(64)}`)
      descriptor.fileID = fileIDPrefix + descriptor.path
    },
  ]
  for (const change of changes) {
    const f = await fixture()
    await f.runtime.service.finishMediaUpload(f.actor, f.grant)
    const asset = await f.db.get('media_assets', f.grant.assetId)
    change(asset.storage.original)
    await f.db.set('media_assets', asset._id, asset)
    const before = f.cos.calls.length
    for (const reader of [f.runtime, coldReader(f)]) {
      await assert.rejects(reader.objects.readOriginal(await f.db.get('media_assets', asset._id)), { code: 'MEDIA_OBJECT_CHANGED' })
      await assert.rejects(reader.objects.head(asset.original.key), { code: 'MEDIA_OBJECT_CHANGED' })
    }
    assert.equal(f.cos.calls.length, before)
  }
  const f = await fixture()
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  const asset = await f.db.get('media_assets', f.grant.assetId)
  const reader = createMediaRuntime({ db: f.db, cloud: f.cloud, storage: f.storage, environment: 'isolated', fileIDPrefix, clock: f.clock, policy: { ...policy, maxBytes: asset.storage.original.bytes - 1 } })
  const before = f.cos.calls.length
  await assert.rejects(reader.objects.readOriginal(asset), { code: 'MEDIA_OBJECT_CHANGED' })
  await assert.rejects(reader.objects.head(asset.original.key), { code: 'MEDIA_OBJECT_CHANGED' })
  assert.equal(f.cos.calls.length, before)
})

test('the native storage port refuses an object above the existing eighty-chunk hard bound before HEAD', async () => {
  const f = await fixture()
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  const asset = await f.db.get('media_assets', f.grant.assetId)
  const descriptor = asset.storage.original
  const input = { key: descriptor.path, version: descriptor.versionId, digest: descriptor.digest, bytes: 80 * 262144 + 1 }
  const before = f.cos.calls.length
  await assert.rejects(f.storage.read(input), { code: 'MEDIA_OBJECT_CHANGED' })
  await assert.rejects(f.storage.readRange({ ...input, offset: 0, length: 1, chunkDigest: descriptor.digest }), { code: 'MEDIA_OBJECT_CHANGED' })
  assert.equal(f.cos.calls.length, before)
})

test('present but malformed, mismatched or corrupted chunk manifests fail closed without full-read fallback', async () => {
  const changes = [
    () => undefined,
    () => null,
    manifest => ({ ...manifest, hashes: [] }),
    manifest => ({ ...manifest, hashes: Array.from({ length: 81 }, () => '0'.repeat(64)) }),
    manifest => ({ ...manifest, hashes: ['bad-hash'] }),
    manifest => ({ ...manifest, digest: '0'.repeat(64) }),
    manifest => ({ ...manifest, bytes: manifest.bytes + 1 }),
    manifest => ({ ...manifest, chunkBytes: 1 }),
    manifest => ({ ...manifest, extra: true }),
  ]
  for (const change of changes) {
    const f = await fixture()
    await f.runtime.service.finishMediaUpload(f.actor, f.grant)
    await f.approve(f.grant.assetId)
    await f.publish(f.grant.assetId)
    const asset = await f.db.get('media_assets', f.grant.assetId)
    asset.storage.original.chunkManifest = change(asset.storage.original.chunkManifest)
    await f.db.set('media_assets', asset._id, asset)
    const actor = f.runtime.actorFromUser(f.reader)
    const access = await coldReader(f).service.resolveMediaAccess(actor, { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original' })
    const before = f.cos.calls.length
    await assert.rejects(coldReader(f).readChunk(actor, { locator: access.locator, index: 0 }), { code: 'MEDIA_OBJECT_CHANGED' })
    assert.equal(f.cos.calls.length, before)
  }
  const f = await fixture()
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  const asset = await f.db.get('media_assets', f.grant.assetId)
  asset.storage.original.chunkManifest.hashes[0] = '0'.repeat(64)
  await assert.rejects(coldReader(f).objects.readOriginalChunk(asset, 0), { code: 'MEDIA_OBJECT_CHANGED' })
  assert.equal((await f.db.get('media_assets', asset._id)).usage.rangeValidatedBytes, undefined)
})

test('range delivery rejects unknown response version, wrong range, short body, ignored Range and changed chunk bytes', async () => {
  for (const transform of [
    result => ({ ...result, headers: { ...result.headers, 'x-cos-version-id': 'different-version' } }),
    result => ({ ...result, headers: { ...result.headers, 'x-cos-version-id': undefined } }),
    result => ({ ...result, headers: { ...result.headers, 'content-range': 'bytes 1-2/3' } }),
    result => ({ ...result, headers: { ...result.headers, 'content-length': '0' } }),
    result => ({ ...result, statusCode: 200 }),
    result => ({ ...result, body: result.body.subarray(1) }),
    result => ({ ...result, body: Buffer.alloc(result.body.length) }),
    result => ({ ...result, body: Buffer.concat([result.body, Buffer.from([0])]) }),
  ]) {
    const f = await fixture({ rangeTransform: result => result.statusCode === 206 ? transform(result) : result })
    await f.runtime.service.finishMediaUpload(f.actor, f.grant)
    const asset = await f.db.get('media_assets', f.grant.assetId)
    await assert.rejects(coldReader(f).objects.readOriginalChunk(asset, 0), error => ['MEDIA_OBJECT_CHANGED', 'MEDIA_STORAGE_RETRY'].includes(error.code))
    const current = await f.db.get('media_assets', asset._id)
    assert.equal(current.usage.rangeValidatedBytes, undefined)
    assert.equal(current.usage.originalReadBytes - asset.usage.originalReadBytes, asset.original.bytes)
  }
})

test('a hide or account erasure during a versioned Range cannot deliver even a valid verified chunk', async () => {
  for (const change of ['hide', 'account']) {
    const f = await fixture()
    await f.runtime.service.finishMediaUpload(f.actor, f.grant)
    await f.approve(f.grant.assetId)
    await f.publish(f.grant.assetId)
    const actor = f.runtime.actorFromUser(f.reader)
    const access = await coldReader(f).service.resolveMediaAccess(actor, { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original' })
    const get = f.cos.client.getObject
    f.cos.client.getObject = (input, callback) => get(input, async (error, result) => {
      if (change === 'hide') {
        const post = await f.db.get('posts', 'synthetic-post')
        await f.db.set('posts', post._id, { ...post, visibility: 'hidden' })
      }
      else {
        const user = await f.db.get('users', f.reader._id)
        await f.db.set('users', user._id, { ...user, deletion: { status: 'pending' } })
      }
      callback(error, result)
    })
    await assert.rejects(coldReader(f).readChunk(actor, { locator: access.locator, index: 0 }), { code: change === 'hide' ? 'MEDIA_UNAVAILABLE' : 'MEDIA_ACCOUNT_UNAVAILABLE' })
    assert.equal((await f.db.get('media_assets', f.grant.assetId)).usage.deliveredChunks, undefined)
  }
})

test('versioned real runtime reconciles lost PUT ACK and physically deletes exact version after dry-run', async () => {
  const f = await fixture({ lostAck: true })
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  assert.equal(f.cos.calls.filter(row => row.method === 'putObject').length, 1)
  const asset = await f.db.get('media_assets', f.grant.assetId)
  assert.equal(asset.storage.original.write.status, 'confirmed')
  assert.equal(asset.storage.original.versionId, 'synthetic-version-1')
  await f.runtime.service.cancelMediaUpload(f.actor, f.grant.assetId)
  f.move(250000)
  await f.runtime.cleanup.run({ trigger: f.trigger })
  assert.equal(f.cos.files.size, 1)
  await f.runtime.cleanup.run({ trigger: f.trigger, dryRun: false })
  assert.equal((await f.db.get('media_assets', f.grant.assetId)).state, 'deleting')
  await f.runtime.cleanup.run({ trigger: f.trigger, dryRun: false })
  assert.equal((await f.db.get('media_assets', f.grant.assetId)).state, 'deleted')
  assert.equal(f.cos.files.size, 0)
  assert.equal(f.cos.calls.filter(row => row.method === 'deleteObject').length, 1)
})

test('account erasure during native deletion preserves the in-flight state and finishes its ledger and budget cleanup', async () => {
  const f = await fixture()
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.runtime.service.cancelMediaUpload(f.actor, f.grant.assetId)
  f.move(250000)
  await f.runtime.cleanup.run({ trigger: f.trigger, dryRun: false })
  assert.equal((await f.db.get('media_assets', f.grant.assetId)).cleanup.source.done, true)
  assert.ok((await f.db.scan('media_budgets')).some(row => row.kind === 'requests'))
  const privacy = createPrivacyActions(f.db, { media: f.runtime, now: f.clock })
  await privacy.startOwnDataDeletion({ confirm: true }, 'synthetic-owner')
  let phase
  for (let index = 0; index < 40; index++) {
    phase = await privacy.getOwnDataDeletionStatus({}, 'synthetic-owner')
    if (phase.stage === 'media_assets')
      break
    await privacy.processOwnDataDeletion({}, 'synthetic-owner')
  }
  assert.equal(phase.stage, 'media_assets')
  const states = []
  const remove = f.cos.client.deleteObject
  f.cos.client.deleteObject = (input, callback) => {
    // Interrupt the real COS adapter at its destructive SDK boundary. The
    // privacy workflow must retain the worker's state while marking erasure.
    ;(async () => {
      states.push((await f.db.get('media_assets', f.grant.assetId)).state)
      await privacy.processOwnDataDeletion({}, 'synthetic-owner')
      states.push((await f.db.get('media_assets', f.grant.assetId)).state)
      remove(input, callback)
    })().catch(callback)
  }
  await f.runtime.cleanup.run({ trigger: f.trigger, dryRun: false })
  assert.deepEqual(states, ['deleting', 'deleting'])
  assert.equal(f.cos.files.size, 0)
  assert.equal((await f.db.get('media_assets', f.grant.assetId)).state, 'deleted')
  let final
  for (let index = 0; index < 40; index++) {
    final = await privacy.processOwnDataDeletion({}, 'synthetic-owner')
    if (final.status === 'absent')
      break
  }
  assert.equal(final.status, 'absent')
  assert.equal(await f.db.get('media_assets', f.grant.assetId), undefined)
  assert.equal(await f.db.get('users', f.user._id), undefined)
  assert.equal((await f.db.scan('media_budgets')).length, 0)
  assert.equal((await f.db.scan('media_reservations')).length, 0)
  assert.equal((await f.db.scan('media_chunks')).length, 0)
})

test('attached originals survive arbitrary age; inventory maps physical digest paths into the single ledger', async () => {
  const f = await fixture()
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  f.move(10 * 365 * 24 * 3600000)
  await f.runtime.cleanup.run({ trigger: f.trigger, dryRun: false })
  await f.runtime.cleanup.run({ trigger: f.trigger, dryRun: false })
  assert.equal(f.cos.files.size, 1)
  const inventory = await f.runtime.cleanup.auditInventory({ trigger: f.trigger })
  assert.equal(inventory.counts.unregistered, 0)
  assert.equal(inventory.counts.foreign, 0)
  assert.equal(f.cos.calls.filter(row => row.method === 'deleteObject').length, 0)
  const before = await f.db.get('media_assets', f.grant.assetId)
  await f.runtime.cleanup.auditInventory({ trigger: f.trigger })
  assert.deepEqual(await f.db.get('media_assets', f.grant.assetId), before, 'inventory must not mutate asset usage or state')
  f.cos.files.set('orphan-version', { ...f.cos.files.values().next().value, Key: `${before.keys.original}/${'f'.repeat(64)}` })
  const orphan = await f.runtime.cleanup.auditInventory({ trigger: f.trigger })
  assert.equal(orphan.counts.unregistered, 1, 'a different digest under the same asset must not be adopted')
})

test('suspended versioning, unknown version and late foreign object never result in ledger deleted', async () => {
  const f = await fixture({ beforeDelete: files => files.set('late-version', { Key: [...files.values()][0].Key, bytes: png, headers: {} }) })
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.runtime.service.cancelMediaUpload(f.actor, f.grant.assetId)
  f.move(250000)
  await f.runtime.cleanup.run({ trigger: f.trigger, dryRun: false })
  await f.runtime.cleanup.run({ trigger: f.trigger, dryRun: false })
  assert.notEqual((await f.db.get('media_assets', f.grant.assetId)).state, 'deleted')
  assert.equal(f.cos.files.has('late-version'), true)
  f.cos.suspend()
  await assert.rejects(f.storage.versions([...f.cos.files.values()][0].Key), { code: 'MEDIA_VERSIONING_REQUIRED' })
  assert.equal(f.cos.calls.filter(row => row.method === 'deleteObject').length, 1)
})

test('unknown write without a version cannot be retried into a second upload or erased', async () => {
  const f = await fixture()
  f.cos.client.putObject = (_input, callback) => callback(new Error('uncertain without observable object'))
  await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, f.grant), { code: 'MEDIA_WRITE_UNCERTAIN' })
  f.move(policy.finishLeaseMs)
  await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, f.grant), { code: 'MEDIA_WRITE_UNCERTAIN' })
  f.move(250000)
  await f.runtime.cleanup.run({ trigger: f.trigger, dryRun: false })
  await f.runtime.cleanup.run({ trigger: f.trigger, dryRun: false })
  assert.notEqual((await f.db.get('media_assets', f.grant.assetId)).state, 'deleted')
})

test('cleanup keeps the ledger and original when a wrong bucket or incomplete descriptor would report absence', async () => {
  const f = await fixture()
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.runtime.service.cancelMediaUpload(f.actor, f.grant.assetId)
  f.move(250000)
  await f.runtime.cleanup.run({ trigger: f.trigger, dryRun: false })
  const asset = await f.db.get('media_assets', f.grant.assetId)
  assert.equal(asset.cleanup.source.done, true)

  const emptyBucket = cosFixture()
  const wrongPrefix = 'cloud://isolated.different-123/'
  const wrongStorage = createCosStorage({
    environment: 'isolated',
    bucket: 'different-123',
    region: 'ap-shanghai',
    fileIDPrefix: wrongPrefix,
    verified: true,
    client: emptyBucket.client,
    clock: f.clock,
  })
  const wrongRuntime = createMediaRuntime({
    db: f.db,
    cloud: f.cloud,
    storage: wrongStorage,
    environment: 'isolated',
    fileIDPrefix: wrongPrefix,
    clock: f.clock,
    policy,
    capabilities: { cleanup: true, erasureCleanup: true, privateNamespaceConfirmed: true },
    verifyTrigger: value => value === f.trigger,
    stopRequested: async () => false,
  })
  assert.equal(wrongRuntime.capabilities.cleanup, true)
  const mismatch = await wrongRuntime.cleanup.run({ trigger: f.trigger, dryRun: false })
  assert.deepEqual(mismatch.outcomes, { retry: 1 })
  assert.deepEqual(emptyBucket.calls, [])
  assert.equal((await f.db.get('media_assets', f.grant.assetId)).state, 'deleting')

  const stored = await f.db.get('media_assets', f.grant.assetId)
  await f.db.set('media_assets', stored._id, { ...stored, storage: {} })
  await assert.rejects(f.runtime.objects.head(asset.keys.original), { code: 'MEDIA_OBJECT_CHANGED' })
  assert.equal(f.cos.files.size, 1)
  assert.equal(f.cos.calls.filter(row => row.method === 'deleteObject').length, 0)
})

test('COS namespace and version guards reject unsafe configuration and deletion arguments', async () => {
  const cos = cosFixture()
  const storage = createCosStorage({ environment: 'isolated', bucket: 'synthetic-123', region: 'ap-shanghai', fileIDPrefix, verified: true, client: cos.client })
  await assert.rejects(storage.versions('other/prefix'), { code: 'MEDIA_INVALID_OBJECT_KEY' })
  await assert.rejects(storage.remove({ key: `media/isolated/id/original/${'a'.repeat(64)}`, version: 'null', until: Date.now() + 1000 }), { code: 'MEDIA_STORAGE_RETRY' })
  const disabled = createCosStorage({ environment: 'isolated', bucket: 'synthetic-123', region: 'ap-shanghai', fileIDPrefix: 'cloud://other.bucket/', verified: true, client: cos.client })
  assert.equal(disabled.configured, false)
  assert.equal(cos.calls.length, 0)
})

test('installed COS SDK really serializes VersionId and does not retry an ambiguous streaming PUT', () => {
  const output = execFileSync(process.execPath, [path.join(__dirname, '../test-support/cos-sdk-probe.js')], { timeout: 20000, stdio: 'pipe', encoding: 'utf8' })
  assert.equal(output.trim(), 'COS_SDK_PROBE_VERIFIED')
})

test('locked COS SDK streams bounded Range and full reads with exact version and no failed GET retries', () => {
  const source = String.raw`
    const assert = require('node:assert/strict')
    const http = require('node:http')
    const https = require('node:https')
    const Module = require('node:module')
    const { Duplex } = require('node:stream')
    const { createHash } = require('node:crypto')
    const bytes = Buffer.alloc(262145, 37)
    const digest = createHash('sha256').update(bytes).digest('hex')
    const chunkDigest = createHash('sha256').update(bytes.subarray(0, 262144)).digest('hex')
    const key = 'media/isolated/asset/original/' + digest
    let external = 0
    const refuse = () => { external++; throw new Error('External network forbidden') }
    http.request = http.get = https.request = https.get = globalThis.fetch = refuse
    let mode = 'valid'
    let gets = 0
    let aborted = 0
    const load = Module._load
    Module._load = function(name, ...args) {
      if (name !== 'cos-request') return load.call(this, name, ...args)
      return input => {
        assert.equal(new URL(input.url).hostname, 'synthetic-123.cos.ap-shanghai.myqcloud.com')
        assert.equal(input.qs.versionId, 'physical-v1')
        assert.ok(input.headers.Authorization)
        assert.match(input.headers.Authorization, /q-url-param-list=[^&]*versionid/)
        const sender = new Duplex({ read() {}, write(_data, _encoding, done) { done() } })
        sender.abort = () => { aborted++; sender.destroy() }
        queueMicrotask(() => {
          let body = Buffer.alloc(0)
          const headers = { 'content-length': String(bytes.length), 'x-cos-meta-sha256': digest, 'x-cos-version-id': 'physical-v1' }
          let statusCode = 200
          if (input.method === 'GET') {
            gets++
            if (input.headers.Range) {
              assert.equal(input.headers.Range, 'bytes=0-262143')
              assert.match(input.headers.Authorization, /q-header-list=[^&]*range/)
            }
            else assert.ok(mode.endsWith('-full'))
            if (mode.startsWith('timeout')) {
              sender.emit('error', Object.assign(new Error('synthetic lost GET'), { code: 'ETIMEDOUT' }))
              return
            }
            body = mode === 'ignored' || mode.endsWith('-full') ? bytes : bytes.subarray(0, 262144)
            if (mode === 'overlong-full') body = Buffer.concat([body, Buffer.from([0])])
            if (mode === 'corrupt-full') body = Buffer.alloc(bytes.length)
            if (mode === 'server-full') {
              body = Buffer.from('<Error><Code>InternalError</Code><Message>synthetic</Message></Error>')
              statusCode = 500
            }
            headers['content-length'] = String(body.length)
            if (mode === 'version-full') headers['x-cos-version-id'] = 'wrong-version'
            if (input.headers.Range) {
              headers['content-range'] = 'bytes 0-262143/' + bytes.length
              statusCode = mode === 'ignored' ? 200 : 206
            }
          }
          else assert.equal(input.method, 'HEAD')
          sender.emit('response', { statusCode, headers })
          sender.push(body)
          if (!['ignored', 'overlong-full'].includes(mode) || input.method !== 'GET') sender.push(null)
        })
        return sender
      }
    }
    const { createCosStorage } = require('./lib/media/cos-storage')
    const storage = createCosStorage({ environment: 'isolated', bucket: 'synthetic-123', region: 'ap-shanghai', fileIDPrefix: 'cloud://isolated.synthetic-123/', verified: true, credentials: () => ({ TmpSecretId: 'synthetic-id', TmpSecretKey: 'synthetic-key', SecurityToken: 'synthetic-token' }) })
    const input = { key, version: 'physical-v1', digest, bytes: bytes.length, offset: 0, length: 262144, chunkDigest }
    ;(async () => {
      assert.deepEqual(await storage.readRange(input), bytes.subarray(0, 262144))
      mode = 'ignored'
      await assert.rejects(storage.readRange(input), { code: 'MEDIA_STORAGE_RETRY' })
      assert.ok(aborted > 0)
      mode = 'timeout'
      await assert.rejects(storage.readRange(input), { code: 'MEDIA_STORAGE_RETRY' })
      mode = 'valid-full'
      assert.deepEqual(await storage.read(input), bytes)
      for (const scenario of ['timeout-full', 'overlong-full', 'version-full', 'corrupt-full', 'server-full']) {
        mode = scenario
        await assert.rejects(storage.read(input), { code: ['version-full', 'corrupt-full'].includes(mode) ? 'MEDIA_OBJECT_CHANGED' : 'MEDIA_STORAGE_RETRY' })
      }
      assert.equal(gets, 9, 'each Range or full GET is issued once, including otherwise-retryable 5xx and unknown outcomes')
      assert.equal(external, 0)
      process.stdout.write('COS_RANGE_SDK_PROBE_VERIFIED\n')
    })().catch(error => { console.error(error.message); process.exitCode = 1 })
  `
  const output = execFileSync(process.execPath, ['-e', source], { cwd: path.join(__dirname, '..'), timeout: 20000, stdio: 'pipe', encoding: 'utf8' })
  assert.equal(output.trim(), 'COS_RANGE_SDK_PROBE_VERIFIED')
})

test('opted-in thumbnail reads one verified version, preserve the sole original, and retain the legacy fallback', async () => {
  const f = await fixture({ image: largePng() })
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  const reader = coldReader(f, true)
  const fallback = coldReader(f)
  assert.equal(reader.clientPolicy().thumbnailMode, 'private-derived')
  assert.equal(fallback.clientPolicy().thumbnailMode, 'original-fallback')
  const nonVersioned = await runtimeFixture({ capabilities: { thumbnailRuntimeVerified: true } })
  assert.equal(nonVersioned.runtime.clientPolicy().thumbnailMode, 'original-fallback')
  const actor = f.runtime.actorFromUser(f.reader)
  const input = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'thumb' }
  const access = await reader.service.resolveMediaAccess(actor, input)
  const asset = await f.db.get('media_assets', f.grant.assetId)
  const { versionId } = asset.storage.original
  const source = Buffer.from(f.cos.files.get(versionId).bytes)
  const before = f.cos.calls.length
  await assert.rejects(reader.readChunk(f.actor, { ...access, index: 0 }), { code: 'MEDIA_UNAVAILABLE' })
  await assert.rejects(reader.readChunk(actor, { ...access, index: 1 }), { code: 'MEDIA_UNAVAILABLE' })
  assert.equal(f.cos.calls.length, before)
  const part = await reader.readChunk(actor, { ...access, index: 0 })
  const thumbnail = Buffer.from(part.base64, 'base64')
  const decoded = PNG.sync.read(thumbnail)
  assert.deepEqual([decoded.width, decoded.height], [224, 224])
  assert.equal(part.done, true)
  assert.equal(part.offset, 0)
  assert.equal(part.variant, 'thumb')
  assert.equal(part.derived, true)
  assert.equal(part.bytes, thumbnail.length)
  assert.equal(part.imageSha256, sha256(thumbnail))
  assert.equal(part.sha256, part.imageSha256)
  assert.notEqual(part.imageSha256, asset.original.digest)
  const gets = f.cos.calls.slice(before).filter(row => row.method === 'getObject')
  assert.deepEqual(gets.map(row => [row.input.VersionId, row.input.Range]), [[versionId, undefined]])
  assert.equal(f.cos.files.size, 1)
  assert.deepEqual(f.cos.files.get(versionId).bytes, source)
  const budget = (await f.db.scan('media_budgets')).find(row => row.kind === 'read')
  assert.equal(budget.confirmed, asset.original.bytes + Math.min(policy.maxBytes, 262144))
  const legacyAccess = await fallback.service.resolveMediaAccess(actor, input)
  const legacy = await fallback.readChunk(actor, { ...legacyAccess, index: 0 })
  assert.equal(legacy.variant, 'thumb')
  assert.equal(legacy.imageSha256, asset.original.digest)
  const originalAccess = await reader.service.resolveMediaAccess(actor, { ...input, variant: 'original' })
  const original = await reader.readChunk(actor, { ...originalAccess, index: 0 })
  assert.equal(original.imageSha256, asset.original.digest)
  assert.deepEqual(Buffer.from(original.base64, 'base64'), source.subarray(0, 262144))
})

test('direct previews of existing large images fit one response while original and in-flight reads retain all bytes', async () => {
  const f = await fixture({ image: largePng() })
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  const actor = f.runtime.actorFromUser(f.reader)
  const input = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'preview' }
  const asset = await f.db.get('media_assets', input.assetId)
  const source = f.cos.files.get(asset.storage.original.versionId).bytes
  assert.notEqual(asset.originalAvailable, true)
  assert.ok(source.length > 262144)

  const previous = await coldReader(f).actions.readMediaFirstChunk(input, f.reader)
  assert.equal(previous.done, false)
  assert.ok(previous.locator)

  const reader = coldReader(f, true)
  const before = f.cos.calls.length
  const preview = await reader.actions.readMediaFirstChunk(input, f.reader)
  const bytes = Buffer.from(preview.base64, 'base64')
  assert.equal(preview.done, true)
  assert.equal(preview.derived, true)
  assert.equal(preview.variant, 'preview')
  assert.equal(preview.locator, undefined)
  assert.equal(preview.bytes, bytes.length)
  assert.equal(preview.imageSha256, sha256(bytes))
  assert.ok(bytes.length <= 262144)
  const decoded = PNG.sync.read(bytes)
  assert.ok(decoded.width > 224 && decoded.width < 300)
  assert.deepEqual(f.cos.calls.slice(before).filter(call => call.method === 'getObject').map(call => [call.input.VersionId, call.input.Range]), [[asset.storage.original.versionId, undefined]])

  const continuation = await reader.readChunk(actor, { locator: previous.locator, index: 1 })
  assert.equal(continuation.done, true)
  assert.equal(continuation.imageSha256, asset.original.digest)
  assert.deepEqual(Buffer.concat([Buffer.from(previous.base64, 'base64'), Buffer.from(continuation.base64, 'base64')]), source)
  const original = await reader.actions.readMediaFirstChunk({ ...input, variant: 'original' }, f.reader)
  assert.equal(original.derived, undefined)
  assert.equal(original.done, false)
  assert.equal(original.imageSha256, asset.original.digest)
  assert.deepEqual(Buffer.from(original.base64, 'base64'), source.subarray(0, 262144))

  // A historical metadata record may still verify against its immutable
  // source while being rejected by the preview codec.
  const legacyAsset = await f.db.get('media_assets', input.assetId)
  legacyAsset.original.width--
  legacyAsset.storage.original.record.width--
  await f.db.set('media_assets', input.assetId, legacyAsset)
  const legacyFirst = await reader.actions.readMediaFirstChunk(input, f.reader)
  assert.equal(legacyFirst.derived, undefined)
  assert.equal(legacyFirst.done, false)
  assert.ok(legacyFirst.locator)
  const legacyLast = await reader.readChunk(actor, { locator: legacyFirst.locator, index: 1 })
  assert.equal(legacyLast.done, true)
  assert.deepEqual(Buffer.concat([Buffer.from(legacyFirst.base64, 'base64'), Buffer.from(legacyLast.base64, 'base64')]), source)

  const post = await f.db.get('posts', input.postId)
  await f.db.set('posts', input.postId, { ...post, visibility: 'hidden' })
  await assert.rejects(reader.actions.readMediaFirstChunk(input, f.reader), { code: 'MEDIA_UNAVAILABLE' })
})

test('ordinary originals can negotiate one response below the WeChat limit and retain the legacy path above it', async () => {
  for (const edge of [300, 440]) {
    const f = await fixture({ image: largePng(edge) })
    await f.runtime.service.finishMediaUpload(f.actor, f.grant)
    await f.approve(f.grant.assetId)
    await f.publish(f.grant.assetId)
    const reader = coldReader(f, true)
    const input = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original', fullOriginal: true }
    assert.equal(reader.clientPolicy().singleOriginalMaxBytes, 700000)
    await assert.rejects(reader.actions.readMediaFirstChunk({ ...input, variant: 'preview' }, f.reader), { code: 'MEDIA_INVALID_INPUT' })
    const source = (await f.db.get('media_assets', input.assetId)).storage.original
    const bytes = f.cos.files.get(source.versionId).bytes
    const start = f.cos.calls.length
    const part = await reader.actions.readMediaFirstChunk(input, f.reader)
    if (edge === 300) {
      assert.ok(bytes.length > 262144 && bytes.length <= 700000)
      assert.equal(part.done, true)
      assert.equal(part.locator, undefined)
      assert.equal(part.imageSha256, source.digest)
      assert.deepEqual(Buffer.from(part.base64, 'base64'), bytes)
      assert.ok(Buffer.byteLength(JSON.stringify({ ok: true, data: part })) < 1_000_000)
      assert.deepEqual(f.cos.calls.slice(start).filter(call => call.method === 'getObject').map(call => call.input.Range), [undefined])
    }
    else {
      assert.ok(bytes.length > 700000)
      assert.equal(part.done, false)
      assert.ok(part.locator)
      assert.deepEqual(Buffer.from(part.base64, 'base64'), bytes.subarray(0, 262144))
    }
  }
})

test('a repeated private thumbnail verifies its source version without transferring the source body', async () => {
  const f = await fixture({ image: imsImage })
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  const input = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'thumb' }
  const first = await coldReader(f, true).actions.readMediaFirstChunk(input, f.reader)
  const asset = await f.db.get('media_assets', input.assetId)
  assert.equal(asset.thumbnail.digest, first.imageSha256)
  const charged = async () => (await f.db.scan('media_budgets')).find(row => row.kind === 'read').confirmed
  const before = await charged()
  const start = f.cos.calls.length
  const readPolicy = { ...policy, dailyReadBytes: before + first.bytes }
  const repeat = await coldReader(f, true, readPolicy).actions.readMediaFirstChunk(input, f.reader)
  assert.equal(repeat.base64, first.base64)
  assert.equal(await charged(), before + first.bytes)
  const requests = f.cos.calls.slice(start)
  assert.equal(requests.filter(row => row.method === 'getObject').length, 0)
  assert.equal(requests.filter(row => row.method === 'headObject' && row.input.VersionId === asset.storage.original.versionId).length, 1)
  const post = await f.db.get('posts', input.postId)
  await f.db.set('posts', input.postId, { ...post, visibility: 'hidden' })
  const beforeHidden = f.cos.calls.length
  await assert.rejects(coldReader(f, true).actions.readMediaFirstChunk(input, f.reader), { code: 'MEDIA_UNAVAILABLE' })
  assert.equal(f.cos.calls.length, beforeHidden)
  await f.db.set('posts', input.postId, post)
  f.cos.files.delete(asset.storage.original.versionId)
  await assert.rejects(coldReader(f, true).actions.readMediaFirstChunk(input, f.reader))
})

test('reopening a private preview rechecks the source version without downloading or decoding it again', async () => {
  const f = await fixture({ image: largePng(440) })
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  const reader = coldReader(f, true)
  const input = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'preview' }
  const first = await reader.actions.readMediaFirstChunk(input, f.reader)
  assert.equal(first.derived, true)
  const asset = await f.db.get('media_assets', input.assetId)

  f.move(31_000)
  const start = f.cos.calls.length
  const repeat = await reader.actions.readMediaFirstChunk(input, f.reader)
  assert.deepEqual(repeat, first)
  assert.deepEqual(f.cos.calls.slice(start).map(call => [call.method, call.input.VersionId]), [
    ['headObject', asset.storage.original.versionId],
  ])

  const post = await f.db.get('posts', input.postId)
  const head = f.cos.client.headObject
  f.cos.client.headObject = (params, callback) => head(params, async (error, response) => {
    await f.db.set('posts', input.postId, { ...post, visibility: 'hidden' })
    callback(error, response)
  })
  await assert.rejects(reader.actions.readMediaFirstChunk(input, f.reader), { code: 'MEDIA_UNAVAILABLE' })
  f.cos.client.headObject = head
  await f.db.set('posts', input.postId, post)

  f.move(30_000)
  const expired = f.cos.calls.length
  assert.deepEqual(await reader.actions.readMediaFirstChunk(input, f.reader), first)
  assert.equal(f.cos.calls.slice(expired).filter(call => call.method === 'getObject').length, 1)
})

function legacyPhoto() {
  const width = 1600
  const height = 1200
  const data = Buffer.alloc(width * height * 4)
  let seed = 17
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const offset = (row * width + col) * 4
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const texture = (seed >>> 24) * 19 / 256
      data[offset] = 128 + Math.sin(col / 49) * 57 + Math.cos(row / 43) * 44 + texture
      data[offset + 1] = 118 + Math.cos(col / 40) * 41 + Math.sin(row / 42) * 61 + texture
      data[offset + 2] = 108 + Math.sin((col + row) / 58) * 67 + texture
      data[offset + 3] = 255
    }
  }
  return jpeg.encode({ width, height, data }, 93).data
}

test('a cold private preview accounts for object IO inside its authorized read transaction', async () => {
  const f = await fixture({ image: legacyPhoto(), mime: 'image/jpeg' })
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  const input = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'preview' }
  const asset = await f.db.get('media_assets', input.assetId)
  const originalReadRequests = asset.usage.originalReadRequests ?? 0
  const transaction = f.db.transaction
  let transactions = 0
  f.db.transaction = (callback) => {
    transactions++
    return transaction(callback)
  }
  const getObject = f.cos.client.getObject
  let accountedBeforeDownload = false
  f.cos.client.getObject = async (params, callback) => {
    const current = await f.db.get('media_assets', input.assetId)
    accountedBeforeDownload = current.usage.originalReadRequests === originalReadRequests + 1
    getObject(params, callback)
  }
  const start = f.cos.calls.length
  const preview = await coldReader(f, true).actions.readMediaFirstChunk(input, f.reader)
  assert.equal(preview.derived, true)
  assert.equal(preview.done, true)
  assert.ok(asset.original.bytes > 700_000)
  assert.equal(jpeg.decode(Buffer.from(preview.base64, 'base64')).width, 1080)
  assert.ok(accountedBeforeDownload)
  assert.deepEqual(f.cos.calls.slice(start).filter(call => call.method === 'getObject').map(call => call.input.VersionId), [asset.storage.original.versionId])
  assert.equal(transactions, 3)
})

test('saving verified preview bytes rechecks the stored version and post permission without another download', async () => {
  const f = await fixture({ image: largePng() })
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  await f.approve(f.grant.assetId)
  await f.publish(f.grant.assetId)
  const reader = coldReader(f, true)
  const request = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'preview' }
  const { imageSha256, receipt } = await reader.actions.readMediaFirstChunk(request, f.reader)
  assert.equal(reader.clientPolicy().verifyMediaFile, true)
  assert.match(receipt, /^[\w-]{43}$/)
  const input = { ...request, imageSha256, receipt }
  const start = f.cos.calls.length
  await assert.rejects(reader.actions.verifyMediaFile({ ...input, variant: 'original' }, f.reader), { code: 'MEDIA_UNAVAILABLE' })
  await assert.rejects(reader.actions.verifyMediaFile(input, f.user), { code: 'MEDIA_UNAVAILABLE' })
  assert.equal(f.cos.calls.length, start)
  const asset = await f.db.get('media_assets', input.assetId)
  const metadataRequests = asset.usage.nativeMetadataRequestUpperBound ?? 0
  const transaction = f.db.transaction
  let transactions = 0
  f.db.transaction = (callback) => {
    transactions++
    return transaction(callback)
  }
  const headObject = f.cos.client.headObject
  let accountedBeforeHead = false
  f.cos.client.headObject = async (params, callback) => {
    const current = await f.db.get('media_assets', input.assetId)
    accountedBeforeHead = current.usage.nativeMetadataRequestUpperBound === metadataRequests + 1
    headObject(params, callback)
  }
  const api = createApi(f.db, { media: reader, now: f.clock })
  const verify = () => api({ action: 'verifyMediaFile', input }, f.reader.openid)
  assert.deepEqual(await verify(), { ok: true, data: { verified: true } })
  assert.deepEqual(f.cos.calls.slice(start).map(row => row.method), ['headObject'])
  assert.equal(accountedBeforeHead, true)
  assert.equal(transactions, 3)

  f.cos.client.headObject = (params, callback) => headObject(params, async (error, response) => {
    const post = await f.db.get('posts', input.postId)
    await f.db.set('posts', input.postId, { ...post, visibility: 'hidden' })
    callback(error, response)
  })
  assert.equal((await verify()).error.code, 'MEDIA_UNAVAILABLE')
})

test('thumbnail delivery rejects COS version/digest mismatches and revocation during the source read', async () => {
  for (const change of ['wrong-version', 'wrong-digest', 'hide', 'account']) {
    let attemptRead = false
    const f = await fixture({ rangeTransform: (result) => {
      if (!attemptRead)
        return result
      if (change === 'wrong-version')
        return { ...result, headers: { ...result.headers, 'x-cos-version-id': 'another-version' } }
      if (change === 'wrong-digest')
        return { ...result, body: Buffer.alloc(result.body.length) }
      return result
    } })
    await f.runtime.service.finishMediaUpload(f.actor, f.grant)
    await f.approve(f.grant.assetId)
    await f.publish(f.grant.assetId)
    const reader = coldReader(f, true)
    const actor = f.runtime.actorFromUser(f.reader)
    const access = await reader.service.resolveMediaAccess(actor, { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'thumb' })
    const get = f.cos.client.getObject
    f.cos.client.getObject = (input, callback) => get(input, async (error, result) => {
      if (change === 'hide') {
        const post = await f.db.get('posts', 'synthetic-post')
        await f.db.set('posts', post._id, { ...post, visibility: 'hidden' })
      }
      else if (change === 'account') {
        const user = await f.db.get('users', f.reader._id)
        await f.db.set('users', user._id, { ...user, deletion: { status: 'pending' } })
      }
      callback(error, result)
    })
    attemptRead = true
    const expected = { 'wrong-version': 'MEDIA_RETRY', 'wrong-digest': 'MEDIA_RETRY', 'hide': 'MEDIA_UNAVAILABLE', 'account': 'MEDIA_ACCOUNT_UNAVAILABLE' }
    await assert.rejects(reader.readChunk(actor, { ...access, index: 0 }), { code: expected[change] })
    assert.equal((await f.db.get('media_assets', f.grant.assetId)).usage.deliveredChunks, undefined)
  }
})
