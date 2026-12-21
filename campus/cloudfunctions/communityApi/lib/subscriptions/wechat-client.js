const { Buffer } = require('node:buffer')
const process = require('node:process')
const { TextDecoder } = require('node:util')
const { strictJson } = require('../platform/wechat-push')

const tokenErrors = new Set([40001, 40014, 42001])
const permittedPaths = new Set(['/cgi-bin/message/subscribe/send', '/wxa/media_check_async'])
const metadataPaths = {
  subscriptionCategories: '/wxaapi/newtmpl/getcategory',
  selectedTemplates: '/wxaapi/newtmpl/gettemplate',
}

async function readWechatJson(response, signal) {
  const reader = response.body?.getReader()
  if (!reader)
    throw new Error('WECHAT_INVALID_RESPONSE')
  // Bound the incoming bytes before concatenation/JSON parsing. Reuse the
  // per-object duplicate-key check, including escaped names and nested data.
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted()
    const chunks = []
    let bytes = 0
    for (;;) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done)
        break
      bytes += value.byteLength
      if (bytes > 65_536)
        throw new Error('WECHAT_INVALID_RESPONSE')
      chunks.push(value)
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes))
    return strictJson(text, 65_536)
  }
  catch {
    cancel()
    throw new Error('WECHAT_INVALID_RESPONSE')
  }
  finally {
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

function createWechatRawClient({
  appId = process.env.COMMUNITY_WECHAT_APP_ID,
  appSecret = process.env.COMMUNITY_WECHAT_APP_SECRET,
  fetchResponse = globalThis.fetch,
  now = Date.now,
  timeoutMs = 4500,
} = {}) {
  const configured = /^wx[0-9a-f]{16}$/i.test(appId || '') && typeof appSecret === 'string' && !!appSecret.trim() && typeof fetchResponse === 'function'
  let token
  let pending
  let forceRefresh = false
  let nextForceRefreshAt = 0

  async function fetchJson(path, payload, signal, method = 'POST') {
    const response = await fetchResponse(`https://api.weixin.qq.com${path}`, {
      method,
      ...(method === 'POST' && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }),
      redirect: 'error',
      signal,
    })
    return { ok: response.ok === true, status: response.status, body: await readWechatJson(response, signal) }
  }

  async function acquire() {
    if (forceRefresh && now() < nextForceRefreshAt)
      throw new Error('WECHAT_TOKEN_UNAVAILABLE')
    if (forceRefresh)
      nextForceRefreshAt = now() + 30_000
    const result = await fetchJson('/cgi-bin/stable_token', {
      grant_type: 'client_credential',
      appid: appId,
      secret: appSecret,
      ...(forceRefresh && { force_refresh: true }),
    }, AbortSignal.timeout(timeoutMs))
    const { body } = result
    if (!result.ok || (Object.hasOwn(body, 'errcode') && body.errcode !== 0)
      || typeof body.access_token !== 'string' || !body.access_token.trim()
      || !Number.isSafeInteger(body.expires_in) || body.expires_in <= 60 || body.expires_in > 7200) {
      throw new Error('WECHAT_TOKEN_UNAVAILABLE')
    }
    token = { value: body.access_token, expiresAt: now() + (body.expires_in - 60) * 1000 }
    forceRefresh = false
    return token
  }

  async function authorizedRequest(path, payload, signal, method) {
    try {
      signal.throwIfAborted()
      if (!token || token.expiresAt <= now()) {
        pending ||= acquire().finally(() => {
          pending = undefined
        })
        await pending
      }
      signal.throwIfAborted()
      const used = token
      if (!used)
        throw new Error('WECHAT_TOKEN_UNAVAILABLE')
      const result = await fetchJson(`${path}?access_token=${encodeURIComponent(used.value)}`, payload, signal, method)
      signal.throwIfAborted()
      if (result.ok && tokenErrors.has(result.body.errcode) && token?.value === used.value) {
        token = undefined
        forceRefresh = true
      }
      return result
    }
    catch {
      // Never expose transport errors: URLs contain tokens and payloads contain
      // identities. Neither POST nor metadata GET is automatically replayed.
      throw new Error('WECHAT_TRANSPORT_UNAVAILABLE')
    }
  }

  async function post(path, payload, signal = AbortSignal.timeout(timeoutMs)) {
    if (!configured || !permittedPaths.has(path))
      throw new Error('WECHAT_UNAVAILABLE')
    return authorizedRequest(path, payload, signal, 'POST')
  }

  async function getSubscriptionMetadata(kind, signal = AbortSignal.timeout(timeoutMs)) {
    if (!configured || typeof kind !== 'string' || !Object.hasOwn(metadataPaths, kind))
      throw new Error('WECHAT_UNAVAILABLE')
    return authorizedRequest(metadataPaths[kind], undefined, signal, 'GET')
  }

  return { configured, post, getSubscriptionMetadata }
}

function createWechatSubscriptionSender(options = {}) {
  const client = options.client || createWechatRawClient(options)
  const state = options.miniprogramState || 'formal'
  const configured = client.configured === true && ['formal', 'trial', 'developer'].includes(state)
  const terminal = new Map([[43101, 'no-quota'], [40037, 'template'], [47003, 'template'], [41030, 'template'], [40003, 'permission'], [40013, 'permission'], [48001, 'permission'], [48002, 'permission']])
  return {
    configured,
    async send(message, signal) {
      if (!configured)
        return { kind: 'unknown' }
      try {
        const response = await client.post('/cgi-bin/message/subscribe/send', {
          touser: message.touser,
          template_id: message.templateId,
          page: message.page,
          data: message.data,
          miniprogram_state: state,
          lang: 'zh_CN',
        }, signal)
        const code = response.body?.errcode
        if (!response.ok || !Number.isSafeInteger(code))
          return { kind: 'unknown' }
        if (code === 0)
          return { kind: 'accepted', code: 0 }
        if (terminal.has(code))
          return { kind: 'not-sent', reason: terminal.get(code), code }
        if (tokenErrors.has(code) || code === 45009)
          return { kind: 'not-sent', reason: 'transient', code }
      }
      catch {
        // The worker records uncertain and never automatically replays it.
      }
      return { kind: 'unknown' }
    },
  }
}

module.exports = { createWechatRawClient, createWechatSubscriptionSender, readWechatJson }
