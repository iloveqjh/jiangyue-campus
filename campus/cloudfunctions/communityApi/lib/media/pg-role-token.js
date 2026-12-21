const process = require('node:process')
const { sign } = require('@cloudbase/signature-nodejs')

// CloudBase Storage API expects an environment access token, not the SCF
// session token. Exchange the function role credentials at the same gateway.
function createPgRoleToken({ environment, env = process.env, fetchResponse = globalThis.fetch, now = Date.now }) {
  const host = `${environment}.api.tcloudbasegateway.com`
  let cached
  let pending

  async function exchange() {
    const runtimeEnvironment = env.TCB_ENV || env.SCF_NAMESPACE
    const secretId = env.TENCENTCLOUD_SECRETID
    const secretKey = env.TENCENTCLOUD_SECRETKEY
    const sessionToken = env.TENCENTCLOUD_SESSIONTOKEN
    if (!/^[a-z0-9-]{6,80}$/.test(environment || '') || environment !== runtimeEnvironment || !secretId || !secretKey || !sessionToken)
      throw new Error('PG_STORAGE_ROLE_UNAVAILABLE')

    const url = `https://${host}/auth/v1/token/clientCredential`
    const body = { grant_type: 'client_credentials' }
    const headers = { 'Host': host, 'Content-Type': 'application/json' }
    const { authorization, timestamp } = sign({
      secretId,
      secretKey,
      method: 'POST',
      url,
      params: body,
      headers,
      timestamp: Math.floor(now() / 1000) - 1,
      withSignedParams: false,
      isCloudApi: true,
    })
    try {
      const response = await fetchResponse(url, {
        method: 'POST',
        headers: { ...headers, Authorization: `${authorization}, Timestamp=${timestamp}, Token=${sessionToken}` },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(1500),
      })
      if (response.ok !== true)
        throw new Error('PG_STORAGE_TOKEN_UNAVAILABLE')
      const received = await response.json()
      if (typeof received?.access_token !== 'string' || !received.access_token || received.access_token.length > 16384)
        throw new Error('PG_STORAGE_TOKEN_UNAVAILABLE')
      const lifetime = Number.isSafeInteger(received.expires_in) ? Math.min(received.expires_in, 300) : 0
      cached = { value: received.access_token, until: now() + Math.max(0, lifetime - 30) * 1000 }
      return cached.value
    }
    catch {
      throw new Error('PG_STORAGE_TOKEN_UNAVAILABLE')
    }
  }

  return async function getAccessToken() {
    if (cached?.until > now())
      return cached.value
    pending ||= exchange().finally(() => {
      pending = undefined
    })
    return pending
  }
}

module.exports = { createPgRoleToken }
