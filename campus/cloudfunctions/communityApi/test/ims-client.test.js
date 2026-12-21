const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { test } = require('node:test')
const { createImsClient, MAX_IMS_IMAGE_BYTES, validImsSettings } = require('../lib/media/ims-client')

const bytes = Buffer.from('synthetic-image-verified')
const requestId = 'd636333a-0d14-4962-8287-e6e8af0a10f2'
const unavailable = { code: 'MEDIA_REVIEW_UNAVAILABLE', message: 'MEDIA_REVIEW_UNAVAILABLE' }
const identity = { secretId: 'AKIDSyntheticOnly', secretKey: 'synthetic-secret-key', token: 'synthetic-token' }
const base = {
  region: 'ap-shanghai',
  bizType: 'SyntheticQa',
  credentials: () => identity,
  clock: () => Date.parse('2026-11-11T14:00:00Z'),
}

function response(result, status = 200) {
  return new Response(JSON.stringify({ Response: result }), { status })
}

test('signs fixed IMS endpoint, action, exact bytes and current temporary role token', async () => {
  let calls = 0
  const client = createImsClient({ ...base, async fetchResponse(url, options) {
    calls++
    assert.equal(url, 'https://ims.tencentcloudapi.com/')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.signal.aborted, false)
    assert.deepEqual(JSON.parse(options.body), { BizType: 'SyntheticQa', Type: 'IMAGE', FileContent: bytes.toString('base64') })
    assert.deepEqual(options.headers, {
      'content-type': 'application/json; charset=utf-8',
      'host': 'ims.tencentcloudapi.com',
      // Calculated separately with .NET SHA256/HMACSHA256 from the TC3 specification.
      'authorization': 'TC3-HMAC-SHA256 Credential=AKIDSyntheticOnly/2026-11-11/ims/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=88d1eec713cce2029223314509d6a4883df37018e61d2ef00edc3dd32018c932',
      'x-tc-action': 'ImageModeration',
      'x-tc-region': 'ap-shanghai',
      'x-tc-timestamp': '1794405600',
      'x-tc-token': 'synthetic-token',
      'x-tc-version': '2020-12-29',
    })
    return response({ RequestId: requestId, Suggestion: 'Pass', BizType: 'SyntheticQa', Extra: 'sensitive provider detail' })
  } })
  assert.equal(client.configured, true)
  assert.deepEqual(await client.review(bytes), { requestId, verdict: 'pass' })
  assert.equal(calls, 1)
})

test('Review and Block remain unavailable for publication and raw provider details are discarded', async () => {
  for (const Suggestion of ['Review', 'Block']) {
    const client = createImsClient({ ...base, fetchResponse: async () => response({ RequestId: requestId, Suggestion, Reason: 'synthetic private content' }) })
    assert.deepEqual(await client.review(bytes), { requestId, verdict: Suggestion.toLowerCase() })
  }
})

test('settings, temporary credentials and transport size bounds fail before a provider request', async () => {
  assert.equal(validImsSettings('ap-shanghai', 'SyntheticQa'), true)
  assert.equal(validImsSettings('ap-invalid', 'SyntheticQa'), false)
  assert.equal(validImsSettings('ap-shanghai', ''), false)
  const fetchResponse = async () => assert.fail('unexpected provider request')
  for (const options of [
    { region: 'ap-invalid' },
    { bizType: ' ' },
    { credentials: () => ({ ...identity, token: undefined }) },
    { credentials: () => ({ ...identity, token: 'injected\r\nheader' }) },
    { timeoutMs: 0 },
  ]) {
    const client = createImsClient({ ...base, fetchResponse, ...options })
    assert.equal(client.configured, false)
    await assert.rejects(client.review(bytes), unavailable)
  }
  const client = createImsClient({ ...base, fetchResponse })
  for (const invalid of [Buffer.alloc(15), Buffer.alloc(MAX_IMS_IMAGE_BYTES + 1), new Uint8Array(20)])
    await assert.rejects(client.review(invalid), unavailable)
})

test('a provider-declared failure retains its request id for reconciliation without any raw detail', async () => {
  const client = createImsClient({ ...base, fetchResponse: async () => response({ RequestId: requestId, Error: { Code: 'InternalError', Message: 'private' } }) })
  assert.deepEqual(await client.review(bytes), { requestId, verdict: 'failed' })
})

test('reads temporary role credentials for every request and accepts the exact five-megabyte ceiling', async () => {
  let token = 'role-token-first'
  const seen = []
  const client = createImsClient({ ...base, credentials: () => ({ ...identity, token }), fetchResponse: async (_url, options) => {
    const payload = JSON.parse(options.body)
    assert.equal(Buffer.from(payload.FileContent, 'base64').length, MAX_IMS_IMAGE_BYTES)
    seen.push(options.headers['x-tc-token'])
    return response({ RequestId: requestId, Suggestion: 'Pass' })
  } })
  const limit = Buffer.alloc(MAX_IMS_IMAGE_BYTES, 4)
  await client.review(limit)
  token = 'role-token-second'
  await client.review(limit)
  assert.deepEqual(seen, ['role-token-first', 'role-token-second'])
})

test('rejects non-2xx, unknown or ambiguous verdict, provider errors and malformed or oversized JSON without retry', async () => {
  const bodies = [
    () => response({ RequestId: requestId, Suggestion: 'Pass' }, 503),
    () => response({ RequestId: requestId, Suggestion: 'pass' }),
    () => response({ RequestId: requestId, Suggestion: 'Allow' }),
    () => response({ RequestId: requestId, Suggestion: 'Pass', BizType: 'OtherPolicy' }),
    () => response({ RequestId: requestId, Suggestion: 'Pass', Error: { Code: 'UnauthorizedOperation', Message: 'private provider error' } }),
    () => response({ Suggestion: 'Pass' }),
    () => new Response('{"Response":{"RequestId":"id","Suggestion":"Block","Suggestion":"Pass"}}'),
    () => new Response('{invalid JSON'),
    () => new Response(' '.repeat(65_537)),
    () => new Response(null, { status: 204 }),
  ]
  for (const body of bodies) {
    let calls = 0
    const client = createImsClient({ ...base, fetchResponse: async () => {
      calls++
      return body()
    } })
    await assert.rejects(client.review(bytes), unavailable)
    assert.equal(calls, 1)
  }
})

test('aborts a stalled provider response and returns a sanitized error after one attempt', async () => {
  let calls = 0
  let signal
  let cancelled = false
  const client = createImsClient({ ...base, timeoutMs: 25, fetchResponse: async (_url, options) => {
    calls++
    signal = options.signal
    return new Response(new ReadableStream({
      cancel() {
        cancelled = true
      },
    }))
  } })
  await assert.rejects(client.review(bytes), unavailable)
  assert.equal(signal.aborted, true)
  assert.equal(cancelled, true)
  assert.equal(calls, 1)
})
