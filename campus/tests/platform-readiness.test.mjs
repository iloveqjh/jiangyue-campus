/* eslint-disable test/no-import-node-test -- Fixed synthetic transport and identity only; no database or real network. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { createWechatModeration } = require('../cloudfunctions/communityApi/lib/moderation')
const { createWechatRawClient } = require('../cloudfunctions/communityApi/lib/subscriptions/wechat-client')
const { envelope } = require('../cloudfunctions/communityApi/test-support/wechat-moderation')
const { createPlatformReadinessHandler, scopeAuthorizationHash } = require('../tools/platform-readiness/handler.cjs')

function fixture(options = {}) {
  let time = 1_800_000_000_000
  const authorization = 'a'.repeat(64)
  const config = { environment: 'synthetic-env', appId: 'wx0000000000000001', functionName: 'syntheticReadiness', scope: 'abcdef012345', issuedAt: time, expiresAt: time + 1_800_000, ...options.config }
  config.tokenHash = scopeAuthorizationHash(config, authorization)
  const wx = { APPID: config.appId, OPENID: 'synthetic-native-operator', ENV: config.environment, ...options.wx }
  const context = { namespace: config.environment, function_name: config.functionName, request_id: 'synthetic-request', ...options.context }
  const calls = []
  const handler = createPlatformReadinessHandler({
    cloud: { getWXContext: () => wx },
    config,
    appSecret: options.appSecret ?? 'synthetic-secret',
    createClient: createWechatRawClient,
    createModeration: createWechatModeration,
    clock: () => time,
    async fetchResponse(url, init) {
      const parsed = new URL(url)
      assert.equal(parsed.origin, 'https://api.weixin.qq.com')
      assert.ok(['/cgi-bin/stable_token', '/wxaapi/newtmpl/getcategory', '/wxaapi/newtmpl/gettemplate', '/wxa/msg_sec_check'].includes(parsed.pathname))
      assert.equal(init.redirect, 'error')
      calls.push({ path: parsed.pathname, method: init.method, payload: init.body ? JSON.parse(init.body) : undefined })
      if (options.fetchResponse)
        return options.fetchResponse(parsed, init)
      if (parsed.pathname === '/cgi-bin/stable_token')
        return Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
      if (parsed.pathname === '/wxa/msg_sec_check')
        return Response.json(envelope())
      return Response.json({ errcode: 0, errmsg: 'ok', data: [] })
    },
  })
  return { handler, calls, config, context, authorization, wx, advance: ms => time += ms, call: (scenario, extra = {}, native = context) => handler({ scenario, authorization, ...extra }, native) }
}

test('fixed metadata GET uses one private token and returns only bounded mapping metadata without examples or eligibility claims', async () => {
  const f = fixture({ fetchResponse: async (url, init) => {
    if (url.pathname === '/cgi-bin/stable_token')
      return Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
    assert.equal(init.method, 'GET')
    assert.equal(init.body, undefined)
    assert.equal(url.searchParams.size, 1)
    assert.equal(url.searchParams.get('access_token'), 'synthetic-token')
    return Response.json({ errcode: 0, errmsg: 'ok', data: url.pathname.endsWith('getcategory')
      ? [{ id: 616, name: '合成订阅类目', OPENID: 'must-not-return' }]
      : [{ priTmplId: 'synthetic-template', title: '合成模板', content: '说明:{{thing1.DATA}}\n状态:{{phrase2.DATA}}', type: 3, example: 'must-not-return', keywordEnumValueList: [{ keywordCode: 'phrase2.DATA', enumValueList: ['完成'] }] }] })
  } })
  const category = await f.call('subscriptionCategories')
  const templates = await f.call('selectedTemplates')
  assert.equal(category.ok, true)
  assert.equal(category.categoryMeaning, 'subscription-public-template-categories')
  assert.deepEqual(category.items, [{ id: 616, name: '合成订阅类目' }])
  assert.equal(templates.ok, true)
  assert.deepEqual(templates.items, [{ templateId: 'synthetic-template', title: '合成模板', content: '说明:{{thing1.DATA}}\n状态:{{phrase2.DATA}}', type: 3, keywordEnums: [{ keywordCode: 'phrase2.DATA', enumValueList: ['完成'] }] }])
  for (const result of [category, templates]) {
    assert.equal(result.eligibility, 'not-assessed')
    assert.equal(result.releaseApproved, false)
    assert.equal(result.subscriptionSent, false)
    assert.equal(result.databaseAccess, false)
    assert.doesNotMatch(JSON.stringify(result), /must-not-return|synthetic-token|synthetic-secret|synthetic-native-operator|example/)
  }
  assert.deepEqual(f.calls.map(row => row.path), ['/cgi-bin/stable_token', '/wxaapi/newtmpl/getcategory', '/wxaapi/newtmpl/gettemplate'])
})

test('text scenario runs the existing strict HTTPS adapter with fixed content and the native operator only', async () => {
  const f = fixture()
  const result = await f.call('textModeration')
  assert.equal(result.code, 'TEXT_MODERATION_PASS')
  assert.equal(result.ok, true)
  assert.equal(f.calls.length, 2)
  assert.deepEqual(f.calls[1], { path: '/wxa/msg_sec_check', method: 'POST', payload: { openid: 'synthetic-native-operator', scene: 3, version: 2, content: '校园联调合成内容，仅检查不发布。' } })
  assert.doesNotMatch(JSON.stringify(result), /synthetic-native-operator|synthetic-token|synthetic-secret/)
})

test('invalid tickets, inputs and native contexts fail before any provider request', async () => {
  const f = fixture()
  for (const extra of [{ authorization: 'b'.repeat(64) }, { url: 'https://example.invalid' }, { content: 'custom' }, { openid: 'fake' }, { templateId: 'fake' }])
    assert.equal((await f.call('textModeration', extra)).code, 'PROBE_FORBIDDEN')
  for (const scenario of ['https://example.invalid', 'send', 'getToken', '__proto__', 'toString'])
    assert.equal((await f.call(scenario)).code, 'PROBE_FORBIDDEN')
  assert.equal((await f.handler(Object.create({ scenario: 'textModeration', authorization: f.authorization }), f.context)).code, 'PROBE_FORBIDDEN')
  for (const context of [{}, { ...f.context, namespace: 'foreign' }, { ...f.context, function_name: 'foreign' }, { ...f.context, request_id: '' }])
    assert.equal((await f.call('selectedTemplates', {}, context)).code, 'PROBE_CONTEXT_REQUIRED')
  for (const wx of [{ APPID: 'wx0000000000000002' }, { OPENID: '' }, { ENV: 'foreign' }]) {
    const bad = fixture({ wx })
    assert.equal((await bad.call('selectedTemplates', { userInfo: { OPENID: 'fabricated' }, tcbContext: { OPENID: 'fabricated' } })).code, 'PROBE_CONTEXT_REQUIRED')
    assert.equal(bad.calls.length, 0)
  }
  assert.equal(f.calls.length, 0)
})

test('injected metadata is ignored while scope, TTL and missing server credentials remain binding', async () => {
  const f = fixture()
  const event = { scenario: 'selectedTemplates', authorization: f.authorization }
  Object.defineProperty(event, 'userInfo', {
    enumerable: true,
    get() { assert.fail('never read event identity') },
  })
  Object.defineProperty(event, 'tcbContext', {
    enumerable: true,
    get() { assert.fail('never read event identity') },
  })
  assert.equal((await f.handler(event, f.context)).ok, true)
  f.config.scope = '123456abcdef'
  assert.equal((await f.call('selectedTemplates')).code, 'PROBE_FORBIDDEN')
  const expired = fixture()
  expired.advance(1_800_000)
  assert.equal((await expired.call('selectedTemplates')).code, 'PROBE_DISABLED_OR_EXPIRED')
  const tooLong = fixture({ config: { expiresAt: 1_800_001_800_001 } })
  assert.equal((await tooLong.call('selectedTemplates')).code, 'PROBE_DISABLED_OR_EXPIRED')
  const absent = fixture({ appSecret: '' })
  assert.equal((await absent.call('selectedTemplates')).code, 'PROBE_CREDENTIALS_UNAVAILABLE')
  assert.equal(absent.calls.length, 0)
})

test('provider failures preserve only safe numeric codes, never replay metadata GET or expose provider messages', async () => {
  for (const [body, status, code, providerCode] of [
    [{ errcode: 48001, errmsg: 'private token URL and identity' }, 200, 'PROVIDER_REJECTED', 48001],
    [{ errcode: 0, errmsg: 'ok', data: [] }, 503, 'PROVIDER_HTTP_ERROR', 0],
    [{ errCode: 0, errMsg: 'synthetic SDK success', data: [] }, 200, 'PROVIDER_INVALID_RESPONSE', undefined],
    [{ errcode: '0', errmsg: 'ok', data: [] }, 200, 'PROVIDER_INVALID_RESPONSE', undefined],
  ]) {
    const f = fixture({ fetchResponse: async url => url.pathname === '/cgi-bin/stable_token' ? Response.json({ access_token: 'synthetic-token', expires_in: 7200 }) : Response.json(body, { status }) })
    const result = await f.call('selectedTemplates')
    assert.equal(result.code, code)
    assert.equal(result.providerCode, providerCode)
    assert.equal(f.calls.length, 2)
    assert.doesNotMatch(JSON.stringify(result), /private|identity|URL|errMsg|errmsg|synthetic-token/)
  }
  for (const body of ['{"errcode":48001,"errcode":0,"errmsg":"ok","data":[]}', '{invalid']) {
    const f = fixture({ fetchResponse: async url => url.pathname === '/cgi-bin/stable_token' ? Response.json({ access_token: 'synthetic-token', expires_in: 7200 }) : new Response(body) })
    assert.equal((await f.call('selectedTemplates')).code, 'PROVIDER_CALL_UNAVAILABLE')
    assert.equal(f.calls.length, 2)
  }
  const disconnected = fixture({ fetchResponse: async (url) => {
    if (url.pathname === '/cgi-bin/stable_token')
      return Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
    throw new Error('https://private.invalid/?access_token=sensitive-identity')
  } })
  const result = await disconnected.call('selectedTemplates')
  assert.equal(result.code, 'PROVIDER_CALL_UNAVAILABLE')
  assert.doesNotMatch(JSON.stringify(result), /private|access_token|identity/)
  assert.equal(disconnected.calls.length, 2)
})

test('metadata record counts, strings and aggregate output are bounded without silently truncating evidence', async () => {
  const valid = { priTmplId: 'synthetic-template', title: '合成模板', content: '说明:{{thing1.DATA}}', type: 2 }
  for (const data of [Array.from({ length: 31 }).fill(valid), [{ ...valid, type: 4 }], [{ ...valid, content: 'x'.repeat(4097) }], Array.from({ length: 12 }, () => ({ ...valid, content: '校'.repeat(1000) }))]) {
    const f = fixture({ fetchResponse: async url => url.pathname === '/cgi-bin/stable_token' ? Response.json({ access_token: 'synthetic-token', expires_in: 7200 }) : Response.json({ errcode: 0, errmsg: 'ok', data }) })
    assert.equal((await f.call('selectedTemplates')).code, 'PROVIDER_INVALID_RESPONSE')
  }
})

test('enum metadata accepts only plain or DATA-suffixed keys present in content and rejects normalized duplicates', async () => {
  const template = { priTmplId: 'synthetic-template', title: '合成模板', content: '状态:{{phrase5.DATA}}', type: 2 }
  for (const keywordCode of ['phrase5', 'phrase5.DATA']) {
    const f = fixture({ fetchResponse: async url => url.pathname === '/cgi-bin/stable_token'
      ? Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
      : Response.json({ errcode: 0, errmsg: 'ok', data: [{ ...template, keywordEnumValueList: [{ keywordCode, enumValueList: ['完成'] }] }] }) })
    const result = await f.call('selectedTemplates')
    assert.equal(result.ok, true)
    assert.deepEqual(result.items[0].keywordEnums, [{ keywordCode: 'phrase5.DATA', enumValueList: ['完成'] }])
  }
  for (const keywords of [['phrase6'], ['phrase6.DATA'], ['phrase5.DATA.DATA'], ['arbitrary'], ['phrase5', 'phrase5.DATA']]) {
    const f = fixture({ fetchResponse: async url => url.pathname === '/cgi-bin/stable_token'
      ? Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
      : Response.json({ errcode: 0, errmsg: 'ok', data: [{ ...template, keywordEnumValueList: keywords.map(keywordCode => ({ keywordCode, enumValueList: ['完成'] })) }] }) })
    assert.equal((await f.call('selectedTemplates')).code, 'PROVIDER_INVALID_RESPONSE')
  }
})

test('expiry during a successful provider response cannot produce a late success', async () => {
  const f = fixture({ fetchResponse: async (url) => {
    if (url.pathname === '/cgi-bin/stable_token')
      return Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
    f.advance(1_800_000)
    return Response.json({ errcode: 0, errmsg: 'ok', data: [] })
  } })
  assert.equal((await f.call('selectedTemplates')).code, 'PROBE_DISABLED_OR_EXPIRED')
  assert.equal((await f.call('textModeration')).code, 'PROBE_DISABLED_OR_EXPIRED')
  assert.equal(f.calls.length, 2)
})

test('expiry during token acquisition cannot start a subsequent metadata GET or text check', async () => {
  for (const scenario of ['selectedTemplates', 'textModeration']) {
    const f = fixture({ fetchResponse: async () => {
      f.advance(1_800_000)
      return Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
    } })
    assert.equal((await f.call(scenario)).code, 'PROBE_DISABLED_OR_EXPIRED')
    assert.deepEqual(f.calls.map(row => row.path), ['/cgi-bin/stable_token'])
  }
})
