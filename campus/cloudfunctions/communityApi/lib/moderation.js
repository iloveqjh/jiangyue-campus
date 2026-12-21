const process = require('node:process')
const { readWechatJson } = require('./subscriptions/wechat-client')
const { ApiError, fail } = require('./validation')

const tokenRejectedCodes = [40001, 40014, 42001]
const forceRefreshIntervalMs = 30_000
const tokenLifetimeMs = 7_200_000

// Adapter contract: check({ kind: 'post' | 'comment' | 'reply' | 'profile', content, openid })
// resolves to 'pass' | 'review' | 'risky' | 'error'. No provider payload escapes.
async function assertPublishable(adapter, request) {
  let result
  try {
    result = await adapter.check(request)
  }
  catch { result = 'error' }
  if (result === 'pass')
    return
  if (result === 'review' || result === 'risky')
    fail('CONTENT_REJECTED', '这段内容暂时无法发布，请调整后再试。')
  fail('MODERATION_UNAVAILABLE', '暂时无法检查内容，请稍后重试。')
}

// Bound the whole public-text check, not merely each 5-second provider call.
// At most two checks run together. Late results cannot start another chunk or
// proceed to persistence after the overall budget has expired.
async function assertPublishableText(adapter, request, { budgetMs = 12000 } = {}) {
  const characters = Array.from(request.content)
  const chunks = []
  for (let offset = 0; offset < characters.length; offset += 1200)
    chunks.push(characters.slice(offset, offset + 1200).join(''))
  let next = 0
  let closed = false
  let timer
  async function worker() {
    while (next < chunks.length) {
      if (closed)
        return
      const content = chunks[next++]
      await assertPublishable(adapter, { ...request, content })
    }
  }
  try {
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(2, chunks.length) }, worker)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new ApiError('MODERATION_UNAVAILABLE', '暂时无法检查内容，请稍后重试。')), budgetMs)
      }),
    ])
  }
  finally {
    closed = true
    clearTimeout(timer)
  }
}

// Check every public, user-supplied text field, not just the body.
// Current validated post limits keep this comfortably below WeChat's 2500 characters.
function postText(fields) {
  return [fields.content, fields.location, fields.eventTime, fields.reward, fields.deadline, fields.context?.title].filter(Boolean).join('\n')
}

function parseWechatResult(response) {
  if (!response || typeof response !== 'object' || Array.isArray(response))
    return 'error'
  // wx-server-sdk 4.0.2 drops upstream errcode and synthesizes errCode: 0
  // for any falsy code. Only the original provider envelope proves success.
  const { errcode, errmsg, result, trace_id: traceId, detail } = response
  if (!Object.hasOwn(response, 'errcode') || errcode !== 0 || errmsg !== 'ok'
    || typeof traceId !== 'string' || !traceId.trim() || !Array.isArray(detail)
    || !result || typeof result !== 'object' || Array.isArray(result)) {
    return 'error'
  }
  const { suggest, label } = result
  if (!Number.isSafeInteger(label) || label < 0)
    return 'error'
  if (suggest === 'pass') {
    if (label !== 100)
      return 'error'
    const explicitPass = entry => entry && typeof entry.strategy === 'string'
      && entry.errcode === 0 && entry.suggest === 'pass' && entry.label === 100
    const unresolved = detail.filter(entry => !explicitPass(entry))
    if (!unresolved.length)
      return 'pass'
    const [keyword] = unresolved
    // WeChat can acknowledge the keyword strategy with just these two fields.
    // Require a complete model verdict alongside that exact neutral entry.
    if (unresolved.length === 1 && keyword?.strategy === 'keyword' && keyword.errcode === 0
      && Object.hasOwn(keyword, 'strategy') && Object.hasOwn(keyword, 'errcode') && Object.keys(keyword).length === 2
      && detail.some(entry => entry?.strategy === 'content_model' && explicitPass(entry))) {
      return 'pass'
    }
    return 'error'
  }
  return suggest === 'review' || suggest === 'risky' ? suggest : 'error'
}

function createWechatModeration(cloud, {
  transport = process.env.COMMUNITY_WECHAT_MODERATION_TRANSPORT || 'https',
  timeoutMs = 5000,
  appId = process.env.COMMUNITY_WECHAT_APP_ID,
  appSecret = process.env.COMMUNITY_WECHAT_APP_SECRET,
  fetchResponse = globalThis.fetch,
  now = Date.now,
} = {}) {
  let cachedToken
  let pendingToken
  let refreshRequired = false
  let nextForcedRefreshAt = 0
  const rejectedTokens = new Map()

  async function postJson(path, payload, signal) {
    const response = await fetchResponse(`https://api.weixin.qq.com${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal,
    })
    return { ok: response.ok, body: await readWechatJson(response, signal) }
  }

  async function requestToken(forceRefresh) {
    const signal = AbortSignal.timeout(timeoutMs)
    const { ok, body } = await postJson('/cgi-bin/stable_token', {
      grant_type: 'client_credential',
      appid: appId,
      secret: appSecret,
      ...(forceRefresh ? { force_refresh: true } : {}),
    }, signal)
    signal.throwIfAborted()
    if (!ok || !body || (Object.hasOwn(body, 'errcode') && body.errcode !== 0)
      || typeof body.access_token !== 'string' || !body.access_token.trim()
      || !Number.isSafeInteger(body.expires_in) || body.expires_in <= 0) {
      throw new Error('WeChat moderation token unavailable')
    }
    const time = now()
    for (const [value, until] of rejectedTokens) {
      if (until <= time)
        rejectedTokens.delete(value)
    }
    if (rejectedTokens.has(body.access_token)) {
      refreshRequired = true
      if (forceRefresh)
        throw new Error('WeChat returned a rejected moderation token')
      // An ordinary request can already be in flight when another check rejects its token.
      return undefined
    }
    cachedToken = { value: body.access_token, expiresAt: time + (body.expires_in - 60) * 1000 }
    refreshRequired = false
    return cachedToken
  }

  async function getToken(signal) {
    signal.throwIfAborted()
    if (cachedToken?.expiresAt > now())
      return cachedToken
    if (!pendingToken) {
      if (refreshRequired) {
        const time = now()
        if (time < nextForcedRefreshAt)
          throw new Error('WeChat moderation token refresh cooling down')
        nextForcedRefreshAt = time + forceRefreshIntervalMs
      }
      pendingToken = requestToken(refreshRequired).finally(() => {
        pendingToken = undefined
      })
    }
    const token = await pendingToken
    // Only an ordinary request returning a known rejected value can fall through.
    // The next acquisition shares a forced refresh or fails under the cooldown.
    return token ?? getToken(signal)
  }

  async function checkText(request, signal) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await getToken(signal)
      signal.throwIfAborted()
      if (rejectedTokens.has(token.value))
        continue
      const { ok, body } = await postJson(`/wxa/msg_sec_check?access_token=${encodeURIComponent(token.value)}`, request, signal)
      signal.throwIfAborted()
      if (!Object.hasOwn(body ?? {}, 'errcode') || !tokenRejectedCodes.includes(body.errcode))
        return ok ? parseWechatResult(body) : 'error'

      rejectedTokens.set(token.value, now() + tokenLifetimeMs)
      // A late response for an older value cannot evict a newly issued token.
      if (cachedToken?.value === token.value) {
        cachedToken = undefined
        refreshRequired = true
      }
    }
    return 'error'
  }

  return {
    async check({ kind, content, openid }) {
      if (!['post', 'comment', 'reply', 'profile'].includes(kind) || typeof openid !== 'string' || !openid
        || typeof content !== 'string' || !content.trim() || content.length > 2500) {
        return 'error'
      }
      let timer
      const controller = new AbortController()
      try {
        // The raw SDK route did not pass the actual platform check and is not
        // equivalent to official cloud.openapi. Reject it without fallback.
        if (transport !== 'https')
          return 'error'
        const context = cloud.getWXContext()
        if (!appId || context.APPID !== appId || !appSecret) {
          return 'error'
        }
        const scene = kind === 'profile' ? 1 : kind === 'post' ? 3 : 2
        const request = { openid, scene, version: 2, content }
        return await Promise.race([
          checkText(request, controller.signal),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              reject(new Error('moderation timeout'))
              controller.abort()
            }, timeoutMs)
          }),
        ])
      }
      catch {
        // Transport errors can contain the access token, content or identity.
        return 'error'
      }
      finally { clearTimeout(timer) }
    },
  }
}

module.exports = { assertPublishable, assertPublishableText, postText, parseWechatResult, createWechatModeration }
