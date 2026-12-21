const assert = require('node:assert/strict')
const test = require('node:test')
const { createWechatModeration } = require('../lib/moderation')
const { envelope } = require('../test-support/wechat-moderation')

const appId = 'wx0000000000000001'
const input = { kind: 'post', openid: 'synthetic-original-author', content: '合成校园审核文字' }

test('unverified raw selectors fail closed without an SDK call or silent HTTPS fallback', async (t) => {
  let nativeCalls = 0
  let httpsCalls = 0
  const cloud = {
    getWXContext: () => ({ APPID: appId, OPENID: 'synthetic-admin-caller' }),
    async callOpenAPI() {
      nativeCalls++
      return { result: envelope() }
    },
  }
  const options = {
    appId,
    appSecret: 'synthetic-https-secret',
    async fetchResponse() {
      httpsCalls++
      throw new Error('Unexpected fallback')
    },
  }
  for (const transport of ['cloud', 'unknown', 'CLOUD', '', null])
    assert.equal(await createWechatModeration(cloud, { ...options, transport }).check(input), 'error')
  const previous = process.env.COMMUNITY_WECHAT_MODERATION_TRANSPORT
  t.after(() => {
    if (previous === undefined)
      delete process.env.COMMUNITY_WECHAT_MODERATION_TRANSPORT
    else
      process.env.COMMUNITY_WECHAT_MODERATION_TRANSPORT = previous
  })
  process.env.COMMUNITY_WECHAT_MODERATION_TRANSPORT = 'cloud'
  assert.equal(await createWechatModeration(cloud, options).check(input), 'error')
  assert.equal(nativeCalls, 0)
  assert.equal(httpsCalls, 0)
})

test('verified HTTPS remains usable and preserves the business-selected original author', async () => {
  const requests = []
  const cloud = { getWXContext: () => ({ APPID: appId, OPENID: 'synthetic-admin-caller' }) }
  const adapter = createWechatModeration(cloud, {
    transport: 'https',
    appId,
    appSecret: 'synthetic-https-secret',
    async fetchResponse(url, options) {
      const pathname = new URL(url).pathname
      requests.push({ pathname, body: JSON.parse(options.body) })
      return Response.json(pathname === '/cgi-bin/stable_token'
        ? { access_token: 'synthetic-only-token', expires_in: 7200 }
        : envelope())
    },
  })
  assert.equal(await adapter.check(input), 'pass')
  assert.equal(requests.length, 2)
  assert.equal(requests[1].pathname, '/wxa/msg_sec_check')
  assert.equal(requests[1].body.openid, input.openid)
  assert.equal(requests[1].body.version, 2)
})
