const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { createHmac } = require('node:crypto')
const { test } = require('node:test')
const { createCosStorage } = require('../lib/media/cos-storage')
const { createImsClient } = require('../lib/media/ims-client')
const { createImsRelayClient, createImsRelayHandler } = require('../lib/media/ims-relay')

const environment = 'qa-campus'
const bucket = 'media-qa-1234567890'
const region = 'ap-shanghai'
const functionName = 'communityImsRelayQa'
const urlHost = `${bucket}.cos.${region}.myqcloud.com`
const secret = '0123456789abcdef'.repeat(4)
const digest = 'a'.repeat(64)
const objectKey = ['media', environment, 'asset', 'original', digest].join('/')
const identity = { secretId: 'AKIDSyntheticOnly', secretKey: 'synthetic-secret-key', token: 'synthetic-token' }
const unavailable = { code: 'MEDIA_REVIEW_UNAVAILABLE', message: 'MEDIA_REVIEW_UNAVAILABLE' }
const result = { requestId: 'synthetic-request', verdict: 'pass' }

async function signedUrl() {
  const storage = createCosStorage({
    environment,
    bucket,
    region,
    fileIDPrefix: `cloud://${environment}.${bucket}/`,
    verified: true,
    credentials: () => ({ TmpSecretId: identity.secretId, TmpSecretKey: identity.secretKey, SecurityToken: identity.token }),
  })
  const signed = await storage.reviewUrl({ key: objectKey, version: 'version+/A=', ttlSeconds: 300 })
  return signed.url
}

function envelope(url, now, options = {}) {
  const { environment: signedEnvironment = environment, functionName: signedName = functionName, ...overrides } = options
  const data = { url, issuedAt: now, nonce: 'a'.repeat(32), ...overrides }
  data.signature = createHmac('sha256', Buffer.from(secret, 'hex')).update(JSON.stringify([
    'community-media-ims-relay-v1',
    signedEnvironment,
    signedName,
    data.issuedAt,
    data.nonce,
    data.url,
  ])).digest('hex')
  return data
}

test('locked COS URL goes through authenticated CloudBase invocation and signed IMS FileUrl without exposing input', async () => {
  const url = await signedUrl()
  let request
  const provider = createImsClient({
    region,
    bizType: 'SyntheticQa',
    credentials: () => identity,
    async fetchResponse(endpoint, options) {
      assert.equal(endpoint, 'https://ims.tencentcloudapi.com/')
      assert.equal(options.method, 'POST')
      assert.equal(options.redirect, 'error')
      assert.match(options.headers.authorization, /^TC3-HMAC-SHA256 Credential=AKIDSyntheticOnly\//)
      assert.equal(options.headers['x-tc-token'], identity.token)
      assert.deepEqual(JSON.parse(options.body), { BizType: 'SyntheticQa', Type: 'IMAGE', FileUrl: url })
      return new Response(JSON.stringify({ Response: { RequestId: result.requestId, Suggestion: 'Pass', FileUrl: url } }))
    },
  })
  const handler = createImsRelayHandler({ client: provider, functionName, secret, environment, urlHost })
  const relay = createImsRelayClient({
    cloud: { async callFunction(options) {
      request = options
      return { result: await handler({
        ...options.data,
        userInfo: { openId: 'synthetic-platform-metadata' },
        platformExtra: true,
        signature: '0'.repeat(64),
        url: 'https://example.test',
      }) }
    } },
    functionName,
    secret,
    environment,
    urlHost,
  })

  assert.equal(relay.configured, true)
  assert.deepEqual(await relay.reviewUrl(url), result)
  assert.equal(request.name, functionName)
  assert.deepEqual(request.config, { env: environment })
  assert.equal(request.timeout, 8000)
  assert.deepEqual(request.retryOptions, { retries: 0 })
  assert.deepEqual(Object.keys(request.data), ['mediaReviewRequest'])
  assert.equal(request.data.mediaReviewRequest.url, url)
  assert.deepEqual(await handler(request.data), { ok: false })
})

test('rejects altered, expired, future, foreign, unsigned or ambiguous requests before IMS', async () => {
  const url = await signedUrl()
  const now = Date.now()
  let calls = 0
  const handler = createImsRelayHandler({
    client: { configured: true, async reviewUrl() {
      calls++
      return result
    } },
    functionName,
    secret,
    environment,
    urlHost,
    clock: () => now,
  })
  const mutateUrl = (field, value) => {
    const changed = new URL(url)
    if (value === undefined)
      changed.searchParams.delete(field)
    else
      changed.searchParams.set(field, value)
    return changed.href
  }
  const invalidUrls = [
    url.replace(urlHost, 'example.test'),
    url.replace(urlHost, `${urlHost}:443`),
    url.replace(urlHost, `${urlHost}@example.test`),
    url.replace(`/media/${environment}`, '/media/other-env'),
    url.replace('/asset/original/', '/asset/%2e%2e/asset/original/'),
    url.replace('/asset/original/', '/asset/thumb/'),
    `${url}&versionId=second`,
    `${url}&response-content-type=image/png`,
    `${url}#`,
    `${url}\n`,
    mutateUrl('versionId'),
    mutateUrl('versionId', 'null'),
    mutateUrl('versionId', 'invalid\n'),
    mutateUrl('q-url-param-list', 'other'),
    mutateUrl('q-signature', ''),
    mutateUrl('q-sign-time', '1;999999999999'),
  ]
  const valid = envelope(url, now)
  assert.deepEqual(await handler(valid), { ok: false })
  assert.deepEqual(await handler(Object.create({ mediaReviewRequest: valid })), { ok: false })
  for (const invalid of [
    null,
    { ...valid, signature: '0'.repeat(64) },
    { ...valid, issuedAt: now + 1 },
    { ...valid, context: 'unexpected' },
    { ...valid, userInfo: {} },
    Object.assign(Object.create({ signature: valid.signature }), {
      url: valid.url,
      issuedAt: valid.issuedAt,
      nonce: valid.nonce,
    }),
    envelope(url, now - 20_000),
    envelope(url, now + 2001),
    envelope(url, now, { environment: 'other-env' }),
    envelope(url, now, { functionName: 'otherRelay' }),
    ...invalidUrls.map(value => envelope(value, now)),
  ]) {
    assert.deepEqual(await handler({ mediaReviewRequest: invalid, signature: valid.signature }), { ok: false })
  }
  assert.equal(calls, 0)
  assert.deepEqual(await handler({ mediaReviewRequest: valid }), { ok: true, ...result })
  assert.equal(calls, 1)
})

test('closed or failed relay returns a fixed response and transport failures use one sanitized attempt', async () => {
  const url = await signedUrl()
  const now = Date.now()
  const event = envelope(url, now)
  for (const client of [
    { configured: false, async reviewUrl() { throw new Error('must not be invoked') } },
    { configured: true, async reviewUrl() { throw new Error(url) } },
    { configured: true, async reviewUrl() { return { requestId: result.requestId, verdict: 'unknown', url } } },
  ]) {
    const handler = createImsRelayHandler({ client, functionName, secret, environment, urlHost, clock: () => now })
    assert.deepEqual(await handler({ mediaReviewRequest: event }), { ok: false })
  }

  let calls = 0
  const relay = createImsRelayClient({
    cloud: { async callFunction() {
      calls++
      throw new Error(url)
    } },
    functionName,
    secret,
    environment,
    urlHost,
    clock: () => now,
  })
  await assert.rejects(relay.reviewUrl(url.replace(urlHost, 'example.test')), unavailable)
  assert.equal(calls, 0)
  await assert.rejects(relay.reviewUrl(url), unavailable)
  assert.equal(calls, 1)
})

test('stalled CloudBase invocation has a local deadline without an automatic retry', async (context) => {
  const url = await signedUrl()
  const now = Date.now()
  let calls = 0
  const relay = createImsRelayClient({
    cloud: { callFunction() {
      calls++
      return new Promise(() => {})
    } },
    functionName,
    secret,
    environment,
    urlHost,
    clock: () => now,
  })
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = relay.reviewUrl(url)
  context.mock.timers.tick(8000)
  await assert.rejects(pending, unavailable)
  assert.equal(calls, 1)
})
