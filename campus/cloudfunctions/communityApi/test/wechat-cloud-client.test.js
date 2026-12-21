const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createWechatCloudMediaClient } = require('../lib/media/wechat-cloud-client')

const endpoint = '/wxa/media_check_async'
const input = { media_url: 'https://assets.example.invalid/synthetic', media_type: 2, version: 2, scene: 3, openid: 'synthetic-user' }

function client(mediaCheckAsync) {
  return createWechatCloudMediaClient({ cloud: { openapi: { security: { mediaCheckAsync } } } })
}

test('only sends the five WeChat media arguments and normalizes the SDK acknowledgement', async () => {
  const sent = []
  const adapter = client(async (args) => {
    sent.push(args)
    return { errCode: 0, traceId: 'synthetic-trace', errMsg: 'openapi.security.mediaCheckAsync:ok' }
  })
  assert.equal(adapter.configured, true)
  await assert.rejects(adapter.post('/cgi-bin/stable_token', input))
  assert.deepEqual(await adapter.post(endpoint, { ...input, access_token: 'ignored' }), { ok: true, body: { errcode: 0, trace_id: 'synthetic-trace' } })
  assert.deepEqual(sent, [{ mediaUrl: input.media_url, mediaType: 2, version: 2, scene: 3, openid: input.openid }])
  const unavailable = createWechatCloudMediaClient({ cloud: {} })
  assert.equal(unavailable.configured, false)
  await assert.rejects(unavailable.post(endpoint, input))
})

test('preserves matching camelCase and raw provider fields and rejects conflicts', async () => {
  const expected = { ok: true, body: { errcode: 0, trace_id: 'sdk-id' } }
  for (const result of [expected.body, { ...expected.body, errCode: 0, traceId: 'sdk-id' }])
    assert.deepEqual(await client(() => result).post(endpoint, input), expected)
  for (const conflicts of [{ errCode: 40003 }, { traceId: 'other-id' }]) {
    const adapter = client(() => ({ ...expected.body, ...conflicts }))
    await assert.rejects(adapter.post(endpoint, input), /WECHAT_CONFLICTING_RESPONSE/)
  }
})

test('retains explicit provider rejection and SDK permission denial, including rejected promises', async () => {
  for (const rejection of [{ errCode: 61010 }, { errcode: 45009 }, { errCode: -604101 }, { errCode: -604104 }]) {
    const body = { errcode: rejection.errCode ?? rejection.errcode }
    assert.deepEqual(await client(() => rejection).post(endpoint, input), { ok: true, body })
    const adapter = client(() => {
      throw Object.assign(new Error('private detail'), rejection)
    })
    assert.deepEqual(await adapter.post(endpoint, input), { ok: true, body })
  }
})

test('timeout and ambiguous evidence never fabricate a rejection or a usable acknowledgement', async () => {
  for (const [result, body] of [
    [undefined, {}],
    [{ traceId: 'trace-only' }, { trace_id: 'trace-only' }],
    [{ errCode: 0 }, { errcode: 0 }],
    [{ errCode: 0, traceId: 'bad id' }, { errcode: 0 }],
    [{ errCode: '0', traceId: 'trace' }, { trace_id: 'trace' }],
    [{ errCode: 45009, traceId: 'ambiguous-id' }, { errcode: 45009, trace_id: 'ambiguous-id' }],
    [{ errCode: -604102 }, { errcode: -604102 }],
    [{ errCode: -1 }, { errcode: -1 }],
  ]) {
    assert.deepEqual(await client(() => result).post(endpoint, input), { ok: false, body })
  }
  let calls = 0
  const timeout = client(() => {
    calls++
    throw Object.assign(new Error('private URL timed out'), { errCode: -604102 })
  })
  assert.deepEqual(await timeout.post(endpoint, input), { ok: false, body: { errcode: -604102 } })
  assert.equal(calls, 1)
  const lost = client(() => {
    throw new Error('request failed; 45009 appears only in text')
  })
  assert.deepEqual(await lost.post(endpoint, input), { ok: false, body: {} })
  const thrownAck = client(() => {
    throw Object.assign(new Error('contradictory acknowledgement'), { errCode: 0, traceId: 'contradictory-id' })
  })
  assert.equal((await thrownAck.post(endpoint, input)).ok, false)
})
