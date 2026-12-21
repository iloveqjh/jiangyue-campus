const assert = require('node:assert/strict')
const test = require('node:test')
const { createPgRoleToken } = require('../lib/media/pg-role-token')

const environment = 'synthetic-local'
const env = {
  TCB_ENV: environment,
  TENCENTCLOUD_SECRETID: 'fixture-id',
  TENCENTCLOUD_SECRETKEY: 'fixture-key',
  TENCENTCLOUD_SESSIONTOKEN: 'fixture-session',
}

test('simultaneous local storage calls share the exchange and refresh before the bounded expiry', async () => {
  let clock = 1_800_000_000_000
  let calls = 0
  const read = createPgRoleToken({
    environment,
    env,
    now: () => clock,
    async fetchResponse(url, options) {
      calls++
      assert.equal(new URL(url).hostname, 'synthetic-local.api.tcloudbasegateway.com')
      assert.equal(options.method, 'POST')
      assert.equal(options.redirect, 'error')
      assert.deepEqual(JSON.parse(options.body), { grant_type: 'client_credentials' })
      return { ok: true, json: async () => ({ access_token: `fixture-${calls}`, expires_in: 3600 }) }
    },
  })
  const values = await Promise.all(Array.from({ length: 20 }, () => read()))
  assert.deepEqual([...new Set(values)], ['fixture-1'])
  clock += 269_999
  assert.equal(await read(), 'fixture-1')
  clock++
  assert.equal(await read(), 'fixture-2')
  assert.equal(calls, 2)
})

test('no transport for mismatched local environment, failed exchanges are not cached or echoed', async () => {
  let calls = 0
  async function fetchResponse() {
    calls++
    if (calls === 1)
      throw new Error('sensitive fixture detail')
    if (calls === 2)
      return { ok: true, json: async () => ({}) }
    return { ok: true, json: async () => ({ access_token: 'fixture-ok', expires_in: 60 }) }
  }
  const wrong = createPgRoleToken({ environment, env: { ...env, TCB_ENV: 'other-local' }, fetchResponse })
  await assert.rejects(wrong(), { message: 'PG_STORAGE_ROLE_UNAVAILABLE' })
  assert.equal(calls, 0)
  const read = createPgRoleToken({ environment, env, fetchResponse })
  for (let i = 0; i < 2; i++)
    await assert.rejects(read(), { message: 'PG_STORAGE_TOKEN_UNAVAILABLE' })
  assert.equal(await read(), 'fixture-ok')
  assert.equal(calls, 3)
})
