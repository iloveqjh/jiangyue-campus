const assert = require('node:assert/strict')
const { createWechatModeration } = require('../lib/moderation')

function envelope(suggest = 'pass') {
  return {
    errcode: 0,
    errmsg: 'ok',
    trace_id: 'synthetic-trace',
    detail: [{ strategy: 'synthetic-strategy', errcode: 0, suggest, label: suggest === 'pass' ? 100 : 20003 }],
    result: { suggest, label: suggest === 'pass' ? 100 : 20003 },
  }
}

function fakeWechat(check, options = {}) {
  const appId = 'synthetic-appid'
  return createWechatModeration({ getWXContext: () => ({ APPID: appId }) }, {
    appId,
    appSecret: 'synthetic-credential',
    async fetchResponse(url, request) {
      const endpoint = new URL(url)
      const input = JSON.parse(request.body)
      assert.equal(endpoint.origin, 'https://api.weixin.qq.com')
      assert.equal(request.method, 'POST')
      assert.equal(request.redirect, 'error')
      if (endpoint.pathname === '/cgi-bin/stable_token') {
        assert.deepEqual(input, { grant_type: 'client_credential', appid: appId, secret: 'synthetic-credential' })
        return Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
      }
      assert.equal(endpoint.pathname, '/wxa/msg_sec_check')
      assert.equal(endpoint.searchParams.get('access_token'), 'synthetic-token')
      return Response.json(await check(input, request.signal))
    },
    ...options,
  })
}

module.exports = { envelope, fakeWechat }
