const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { createCipheriv, createHash } = require('node:crypto')
const { test } = require('node:test')
const { PNG } = require('pngjs')
const { sha256 } = require('../lib/media/image-codec')
const { createMediaRuntime } = require('../lib/media/runtime')
const { createWechatMediaReview } = require('../lib/media/wechat-review')
const { createMediaWebhook } = require('../lib/platform/webhook')
const { createWechatPushVerifier, strictJson } = require('../lib/platform/wechat-push')
const { policy, runtimeFixture } = require('./media-runtime-fixture')

const appId = 'wx0000000000000001'
const token = 'synthetic-token'
const aes = Buffer.alloc(32, 7)
const encodingAESKey = aes.toString('base64').slice(0, -1)
const timestamp = 1794114000123
const prefix = 'cloud://isolated.bucket/'
const urlHost = 'synthetic.tcb.qcloud.la'
const png = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([12, 24, 36, 255]) })
const signature = parts => createHash('sha1').update(parts.sort().join('')).digest('hex')

function encrypted(message, overrides = {}) {
  const content = Buffer.from(typeof message === 'string' ? message : JSON.stringify(message))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(content.length)
  const data = Buffer.concat([Buffer.alloc(16, 3), length, content, Buffer.from(overrides.receiver || appId)])
  const pad = 32 - data.length % 32
  const cipher = createCipheriv('aes-256-cbc', aes, aes.subarray(0, 16))
  cipher.setAutoPadding(false)
  const payload = Buffer.concat([cipher.update(Buffer.concat([data, Buffer.alloc(pad, pad)])), cipher.final()]).toString('base64')
  const query = { timestamp: String(Math.floor((overrides.time || timestamp) / 1000)), nonce: 'synthetic-nonce' }
  query.msg_signature = signature([token, query.timestamp, query.nonce, payload])
  return { query, body: JSON.stringify({ Encrypt: payload }) }
}

async function fixture(options = {}) {
  const f = await runtimeFixture()
  f.move((options.startTime ?? timestamp) - f.clock())
  let posts = 0
  let pendingHook
  const sentOpenids = []
  const client = { configured: true, async post(path, input) {
    posts++
    assert.equal(path, '/wxa/media_check_async')
    sentOpenids.push(input.openid)
    if (!options.multiAccount)
      assert.equal(input.openid, f.user.openid)
    assert.equal(input.media_type, 2)
    assert.equal(input.version, 2)
    assert.equal(input.scene, 3)
    await pendingHook?.(input)
    if (options.providerError)
      return { ok: true, body: { errcode: options.providerError } }
    if (options.lostAck)
      throw new Error('response lost after WeChat accepted')
    return { ok: true, body: { errcode: 0, trace_id: posts === 1 ? 'synthetic-trace' : `synthetic-trace-${posts}` } }
  } }
  const cloud = { ...f.cloud, async getTempFileURL({ fileList }) {
    assert.equal(fileList.length, 1)
    assert.equal(fileList[0].maxAge, 600)
    const path = fileList[0].fileID.slice(prefix.length)
    return { fileList: [{ fileID: fileList[0].fileID, status: 0, maxAge: options.excessTTL ? 3600 : 600, tempFileURL: options.foreignURL || `https://${urlHost}/${path}?synthetic-signature=private` }] }
  } }
  const trialHost = 'isolated.api.tcloudbasegateway.com'
  const trialPath = key => `/v1/storages/object/sign/bucket/${key}/registered-object`
  const storage = options.pg
    ? {
        configured: true,
        async put({ key, bytes }) {
          f.files.set(key, bytes)
          return 'registered-version'
        },
        async reconcile(key) { return f.files.has(key) ? 'registered-version' : undefined },
        async read({ key }) { return f.files.get(key) },
        async reviewUrl({ key }) {
          return { maxAge: 599, url: `https://${trialHost}${trialPath(key)}${options.pgWrongObject ? '-changed' : ''}?token=synthetic` }
        },
        matchesReviewUrl(url, { key }) { return url.pathname === trialPath(key) },
      }
    : undefined
  const review = createWechatMediaReview({ db: f.db, cloud, storage, policy: { ...policy, ...options.policy }, environment: 'isolated', appId, token, encodingAESKey, fileIDPrefix: prefix, urlHost: options.pg ? trialHost : urlHost, transportVerified: true, clock: f.clock, client })
  const runtime = createMediaRuntime({ db: f.db, cloud, storage, environment: 'isolated', policy, capabilities: { upload: true, review: true, privateNamespaceConfirmed: true, reviewTransportVerified: true }, review, fileIDPrefix: prefix, clock: f.clock })
  const grant = await runtime.service.reserveMediaUpload(f.actor, { requestId: 'synthetic-upload', bytes: png.length, mime: 'image/png' })
  await runtime.uploadChunk(f.actor, { assetId: grant.assetId, sessionId: grant.sessionId, index: 0, base64: png.toString('base64'), sha256: sha256(png) })
  const message = changes => ({ appid: appId, Event: 'wxa_media_check', MsgType: 'event', version: 2, trace_id: 'synthetic-trace', CreateTime: Math.floor(f.clock() / 1000), errcode: 0, result: { suggest: 'pass', label: 100 }, detail: [{ strategy: 'content_model', errcode: 0, suggest: 'pass', label: 100 }], ...changes })
  const webhook = createMediaWebhook({ review, service: runtime.service })
  const receive = raw => webhook({ httpMethod: 'POST', headers: { 'content-type': 'application/json' }, queryStringParameters: raw.query, body: raw.body })
  return { ...f, runtime, review, grant, message, receive, sentOpenids, posts: () => posts, beforePost: fn => pendingHook = fn }
}

test('real runtime submits registered original once, handles early encrypted callback then accepts a retry', async () => {
  const f = await fixture()
  f.beforePost(async () => assert.equal((await f.receive(encrypted(f.message()))).statusCode, 503))
  assert.equal((await f.runtime.service.finishMediaUpload(f.actor, f.grant)).state, 'pending_review')
  assert.equal((await f.receive(encrypted(f.message()))).body, 'success')
  assert.equal((await f.runtime.service.getMediaStatus(f.actor, f.grant.assetId)).state, 'ready')
  assert.equal((await f.receive(encrypted(f.message()))).statusCode, 200)
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  assert.equal(f.posts(), 1)
  const traces = await f.db.scan('media_review_traces')
  assert.ok(traces.every(row => row.ownerUserId === f.user.publicUserId && row.ownerAccountKey === f.user._id))
  assert.equal(JSON.stringify(traces).includes('synthetic-signature'), false)
})

test('ambiguous submit response stays pending and never repeats a provider POST', async () => {
  const f = await fixture({ lostAck: true })
  await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, f.grant), { code: 'MEDIA_REVIEW_UNCERTAIN' })
  await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, f.grant), { code: 'MEDIA_REVIEW_UNCERTAIN' })
  assert.equal(f.posts(), 1)
  assert.equal((await f.runtime.service.getMediaStatus(f.actor, f.grant.assetId)).state, 'pending_review')
  f.move(policy.reviewMs)
  assert.equal((await f.runtime.service.getMediaStatus(f.actor, f.grant.assetId)).state, 'quarantined')
})

test('foreign, unsigned, wrong-path or overlong review URLs are never submitted', async () => {
  for (const options of [{ foreignURL: 'http://synthetic.tcb.qcloud.la/image?x=1' }, { foreignURL: 'https://foreign.example/image?x=1' }, { foreignURL: 'https://synthetic.tcb.qcloud.la/other?x=1' }, { excessTTL: true }]) {
    const f = await fixture(options)
    await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, f.grant), { code: 'MEDIA_RETRY' })
    assert.equal((await f.db.scan('media_review_traces')).length, 0)
    assert.equal((await f.db.scan('media_budgets')).some(row => row.kind === 'account-wechat-reviews'), false)
    assert.equal(f.posts(), 0)
  }
})

test('a trial gateway URL must identify the exact registered PG object', async () => {
  const trial = await fixture({ pg: true })
  assert.equal((await trial.runtime.service.finishMediaUpload(trial.actor, trial.grant)).state, 'pending_review')
  assert.equal(trial.posts(), 1)
  const wrong = await fixture({ pg: true, pgWrongObject: true })
  await assert.rejects(wrong.runtime.service.finishMediaUpload(wrong.actor, wrong.grant), { code: 'MEDIA_RETRY' })
  assert.equal(wrong.posts(), 0)
})

test('an explicit rejected WeChat submission is a technical failure; status and retries never send it again', async () => {
  const f = await fixture({ providerError: 40001, policy: { environmentDailyWechatReviews: 1 } })
  await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, f.grant), { code: 'MEDIA_REVIEW_FAILED' })
  assert.deepEqual(await f.runtime.service.finishMediaUpload(f.actor, f.grant), { assetId: f.grant.assetId, state: 'quarantined', reviewOutcome: 'failed' })
  const [trace] = await f.db.scan('media_review_traces')
  assert.equal(trace.status, 'failed')
  assert.equal(trace.providerCode, 40001)
  assert.equal(f.posts(), 1)
})

test('concurrent WeChat submissions use the dispatch day even for yesterday’s reservations; a lost receipt retains its slot', async () => {
  const f = await fixture({ lostAck: true, startTime: Date.parse('2026-11-17T23:59:58+08:00'), policy: { environmentDailyUploads: 1 } })
  const second = await f.runtime.service.reserveMediaUpload(f.actor, { requestId: 'second-image', bytes: png.length, mime: 'image/png' })
  await f.runtime.uploadChunk(f.actor, { assetId: second.assetId, sessionId: second.sessionId, index: 0, base64: png.toString('base64'), sha256: sha256(png) })
  f.move(3000)
  const grants = [f.grant, second]
  const results = await Promise.allSettled(grants.map(grant => f.runtime.service.finishMediaUpload(f.actor, grant)))
  assert.deepEqual(results.map(row => row.reason?.code).sort(), ['MEDIA_QUOTA_EXCEEDED', 'MEDIA_REVIEW_UNCERTAIN'])
  const claimed = grants[results.findIndex(row => row.reason?.code === 'MEDIA_REVIEW_UNCERTAIN')]
  await assert.rejects(f.runtime.service.finishMediaUpload(f.actor, claimed), { code: 'MEDIA_REVIEW_UNCERTAIN' })
  assert.equal(f.posts(), 1)
  const budgets = await f.db.scan('media_budgets')
  assert.equal(budgets.find(row => row.kind === 'account-wechat-reviews').count, 1)
  const rows = budgets.filter(row => row.kind === 'environment-wechat-reviews')
  assert.deepEqual(rows.map(({ day, count }) => ({ day, count })), [{ day: '2026-11-18', count: 1 }])
})

test('the fiftieth WeChat submission is per trusted account, concurrent excess is rejected, and midnight resets only today’s count', async () => {
  const f = await fixture({ policy: { dailyWechatReviews: 50 }, startTime: Date.parse('2026-11-17T23:59:58+08:00'), multiAccount: true })
  const reader = f.runtime.actorFromUser(f.reader)
  async function stage(actor, requestId) {
    const grant = await f.runtime.service.reserveMediaUpload(actor, { requestId, bytes: png.length, mime: 'image/png' })
    await f.runtime.uploadChunk(actor, { assetId: grant.assetId, sessionId: grant.sessionId, index: 0, base64: png.toString('base64'), sha256: sha256(png) })
    return grant
  }
  const finish = (actor, grant) => f.runtime.service.finishMediaUpload(actor, grant)
  await finish(f.actor, f.grant)
  for (let i = 2; i <= 49; i++)
    await finish(f.actor, await stage(f.actor, `photo-${i}`))
  const lastTwo = [await stage(f.actor, 'photo-50'), await stage(f.actor, 'photo-51')]
  const last = await Promise.allSettled(lastTwo.map(grant => finish(f.actor, grant)))
  const denied = last.findIndex(row => row.status === 'rejected')
  assert.equal(last.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(last[denied].reason.code, 'MEDIA_QUOTA_EXCEEDED')
  assert.equal(last[denied].reason.message, 'MEDIA_DAILY_WECHAT_REVIEW_LIMIT')
  await finish(f.actor, f.grant)
  await f.runtime.service.getMediaStatus(f.actor, f.grant.assetId)
  await finish(reader, await stage(reader, 'other-account'))
  assert.deepEqual(f.sentOpenids, [...Array.from({ length: 50 }).fill(f.user.openid), f.reader.openid])

  f.move(3000)
  assert.equal((await finish(f.actor, lastTwo[denied])).state, 'pending_review')
  const budgets = await f.db.scan('media_budgets', { limit: 1000 })
  assert.equal(budgets.filter(row => row.kind === 'environment-wechat-reviews').length, 0)
  const counts = budgets.filter(row => row.kind === 'account-wechat-reviews')
    .map(row => [row.day, row.ownerAccountKey === f.user._id ? 'owner' : 'reader', row.count])
    .sort()
  assert.deepEqual(counts, [['2026-11-17', 'owner', 50], ['2026-11-17', 'reader', 1], ['2026-11-18', 'owner', 1]])
})

test('bad signature, wrong app, duplicate keys, plain text and stale callbacks cannot approve', async () => {
  const f = await fixture()
  await f.runtime.service.finishMediaUpload(f.actor, f.grant)
  const valid = encrypted(f.message())
  for (const raw of [
    { ...valid, query: { ...valid.query, msg_signature: '0'.repeat(40) } },
    encrypted(f.message(), { receiver: 'wx0000000000000002' }),
    encrypted(f.message({ appid: 'wx0000000000000002' })),
    encrypted(JSON.stringify(f.message()).replace('"errcode":0', '"errcode":1,"errcode":0')),
    { ...valid, body: JSON.stringify(f.message()) },
    encrypted(f.message(), { time: timestamp - 300001 }),
  ]) {
    assert.equal((await f.receive(raw)).statusCode, 403)
    assert.equal((await f.runtime.service.getMediaStatus(f.actor, f.grant.assetId)).state, 'pending_review')
  }
  assert.equal((await f.receive(encrypted(f.message({ errcode: -1008 })))).statusCode, 200)
  assert.equal((await f.runtime.service.getMediaStatus(f.actor, f.grant.assetId)).state, 'quarantined')
})

test('revoked account and incomplete provider verdict quarantine even a cryptographically valid callback', async () => {
  for (const deletion of [true, false]) {
    const f = await fixture()
    await f.runtime.service.finishMediaUpload(f.actor, f.grant)
    if (deletion)
      await f.db.set('users', f.user._id, { ...f.user, deletion: { status: 'pending' } })
    assert.equal((await f.receive(encrypted(f.message(deletion ? {} : { detail: [] })))).statusCode, 200)
    assert.equal((await f.db.get('media_assets', f.grant.assetId)).state, 'quarantined')
  }
})

test('authenticated callbacks distinguish review, explicit risk and technical failure without allowing publication', async () => {
  for (const [change, reviewOutcome] of [
    [{ result: { suggest: 'review', label: 20001 } }, 'review'],
    [{ result: { suggest: 'risky', label: 20001 } }, 'risky'],
    [{ detail: [{ strategy: 'content_model', errcode: 0, suggest: 'review', label: 20001 }] }, 'review'],
    [{ errcode: -1008 }, 'failed'],
    [{ detail: [] }, 'failed'],
  ]) {
    const f = await fixture()
    await f.runtime.service.finishMediaUpload(f.actor, f.grant)
    assert.equal((await f.receive(encrypted(f.message(change)))).body, 'success')
    assert.equal((await f.receive(encrypted(f.message()))).body, 'success')
    assert.deepEqual(await f.runtime.service.getMediaStatus(f.actor, f.grant.assetId), { assetId: f.grant.assetId, state: 'quarantined', reviewOutcome })
    assert.equal(f.posts(), 1)
  }
})

test('push handshake matches documented SHA1 protocol; duplicate nested JSON is rejected', () => {
  const verifier = createWechatPushVerifier({ appId, token, encodingAESKey, clock: () => timestamp })
  const query = { timestamp: String(Math.floor(timestamp / 1000)), nonce: 'synthetic-nonce', echostr: 'synthetic-echo' }
  query.signature = signature([token, query.timestamp, query.nonce])
  assert.equal(verifier.handshake(query), query.echostr)
  assert.throws(() => strictJson('{"result":{"suggest":"risky","suggest":"pass"}}'))
  assert.deepEqual(strictJson('{"a":{"errcode":0},"b":{"errcode":0}}'), { a: { errcode: 0 }, b: { errcode: 0 } })
})

test('gateway handshake and encrypted debug push work before media review is configured', async () => {
  const review = createWechatMediaReview({ appId, token, encodingAESKey, clock: () => timestamp })
  assert.equal(review.configured, false)
  const service = { acceptReviewCallback: () => assert.fail('transport verification must not reach media storage') }
  const webhook = createMediaWebhook({ review, service })
  const query = { timestamp: String(Math.floor(timestamp / 1000)), nonce: 'synthetic-nonce', echostr: 'synthetic-echo' }
  query.signature = signature([token, query.timestamp, query.nonce])
  const handshake = queryStringParameters => webhook({ httpMethod: 'GET', queryStringParameters })
  assert.equal((await handshake(query)).body, 'synthetic-echo')
  assert.equal((await handshake({ ...query, signature: '0'.repeat(40) })).statusCode, 403)

  const receive = ({ query, body }) => webhook({
    httpMethod: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    queryStringParameters: query,
    body,
    isBase64Encoded: false,
  })
  const message = { MsgType: 'event', Event: 'debug_demo', CreateTime: Number(query.timestamp) }
  const debug = encrypted(message)
  assert.equal((await receive(debug)).body, 'success')
  assert.equal((await receive({ ...debug, query: { ...debug.query, msg_signature: '0'.repeat(40) } })).statusCode, 403)
  assert.equal((await receive(encrypted(message, { receiver: 'wx0000000000000002' }))).statusCode, 403)
  assert.equal((await receive(encrypted({ ...message, Event: 'wxa_media_check' }))).statusCode, 503)

  const missingKey = createWechatMediaReview({ appId, token, clock: () => timestamp })
  assert.equal((await createMediaWebhook({ review: missingKey, service })({ httpMethod: 'GET', queryStringParameters: query })).statusCode, 503)
})
