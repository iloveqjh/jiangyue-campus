const { Buffer } = require('node:buffer')
const { createHash, timingSafeEqual } = require('node:crypto')

const scenarios = ['subscriptionCategories', 'selectedTemplates', 'textModeration']
const lifetimeMs = 30 * 60_000
const fixedText = '校园联调合成内容，仅检查不发布。'

function scopeAuthorizationHash(config, authorization) {
  return createHash('sha256').update(JSON.stringify([
    config.environment,
    config.functionName,
    config.appId,
    config.scope,
    config.issuedAt,
    config.expiresAt,
    authorization,
  ])).digest('hex')
}

function summarizeMetadata(scenario, data) {
  const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max
  if (!Array.isArray(data) || data.length > 30)
    throw new Error('PROVIDER_INVALID_RESPONSE')
  const items = data.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row))
      throw new Error('PROVIDER_INVALID_RESPONSE')
    if (scenario === 'subscriptionCategories') {
      if (!Number.isSafeInteger(row.id) || row.id < 0 || !text(row.name, 100))
        throw new Error('PROVIDER_INVALID_RESPONSE')
      return { id: row.id, name: row.name }
    }
    if (!text(row.priTmplId, 256) || !/^[\w-]+$/.test(row.priTmplId) || !text(row.title, 128)
      || !text(row.content, 4096) || ![2, 3].includes(row.type)) {
      throw new Error('PROVIDER_INVALID_RESPONSE')
    }
    const enums = row.keywordEnumValueList ?? []
    if (!Array.isArray(enums) || enums.length > 20)
      throw new Error('PROVIDER_INVALID_RESPONSE')
    const contentKeys = new Set([...row.content.matchAll(/\{\{([a-z][a-z_]*\d+)\.DATA\}\}/g)].map(match => match[1]))
    const seenEnumKeys = new Set()
    const keywordEnums = enums.map((entry) => {
      const key = entry && text(entry.keywordCode, 64) ? /^([a-z][a-z_]*\d+)(?:\.DATA)?$/.exec(entry.keywordCode)?.[1] : undefined
      if (!key || !contentKeys.has(key) || seenEnumKeys.has(key)
        || !Array.isArray(entry.enumValueList) || entry.enumValueList.length > 30
        || entry.enumValueList.some(value => !text(value, 100))) {
        throw new Error('PROVIDER_INVALID_RESPONSE')
      }
      seenEnumKeys.add(key)
      return { keywordCode: `${key}.DATA`, enumValueList: entry.enumValueList }
    })
    return { templateId: row.priTmplId, title: row.title, content: row.content, type: row.type, keywordEnums }
  })
  if (Buffer.byteLength(JSON.stringify(items)) > 32_768)
    throw new Error('PROVIDER_INVALID_RESPONSE')
  return items
}

// The generated server entry supplies only the committed real adapters. No
// database, sender, user-provided URL/content, or event identity is used here.
function createPlatformReadinessHandler({ cloud, config = {}, appSecret, createClient, createModeration, fetchResponse = globalThis.fetch, clock = Date.now }) {
  const configured = /^[\w-]{6,128}$/.test(config.environment || '') && /^[\w-]{1,64}$/.test(config.functionName || '')
    && /^wx[\da-f]{16}$/i.test(config.appId || '') && /^[a-f\d]{12}$/.test(config.scope || '')
    && /^[a-f\d]{64}$/.test(config.tokenHash || '') && Number.isSafeInteger(config.issuedAt) && Number.isSafeInteger(config.expiresAt)
    && config.issuedAt > 0 && config.expiresAt > config.issuedAt && config.expiresAt - config.issuedAt <= lifetimeMs
    && typeof cloud?.getWXContext === 'function' && typeof createClient === 'function' && typeof createModeration === 'function'
  let client
  let moderation
  const scopedFetch = (url, options) => {
    if (clock() < config.issuedAt || clock() >= config.expiresAt)
      throw new Error('PROBE_DISABLED_OR_EXPIRED')
    return fetchResponse(url, options)
  }
  return async (event, context) => {
    const started = clock()
    const scenario = scenarios.includes(event?.scenario) ? event.scenario : 'invalid'
    const response = (ok, code, details = {}) => ({ ok, code, scenario, transport: 'https', databaseAccess: false, subscriptionSent: false, releaseApproved: false, eligibility: 'not-assessed', ...details })
    if (!configured || started < config.issuedAt || started >= config.expiresAt)
      return response(false, 'PROBE_DISABLED_OR_EXPIRED')
    if (!event || typeof event !== 'object' || Array.isArray(event) || !Object.hasOwn(event, 'scenario') || !Object.hasOwn(event, 'authorization')
      || Object.keys(event).some(key => !['scenario', 'authorization', 'userInfo', 'tcbContext'].includes(key))
      || scenario === 'invalid' || typeof event.authorization !== 'string' || !/^[a-f\d]{64}$/.test(event.authorization)
      || !timingSafeEqual(Buffer.from(scopeAuthorizationHash(config, event.authorization), 'hex'), Buffer.from(config.tokenHash, 'hex'))) {
      return response(false, 'PROBE_FORBIDDEN')
    }
    let wx
    try {
      wx = cloud.getWXContext()
    }
    catch { return response(false, 'PROBE_CONTEXT_REQUIRED') }
    if (wx?.APPID !== config.appId || wx?.ENV !== config.environment || typeof wx?.OPENID !== 'string' || !wx.OPENID.trim() || wx.OPENID.length > 128
      || context?.namespace !== config.environment || context?.function_name !== config.functionName
      || typeof context?.request_id !== 'string' || !context.request_id.trim() || context.request_id.length > 128) {
      return response(false, 'PROBE_CONTEXT_REQUIRED')
    }
    if (typeof appSecret !== 'string' || !appSecret.trim() || typeof fetchResponse !== 'function')
      return response(false, 'PROBE_CREDENTIALS_UNAVAILABLE')
    const controller = new AbortController()
    let timer
    let stopped = false
    const execute = async () => {
      try {
        if (scenario === 'textModeration') {
          moderation ||= createModeration(cloud, { appId: config.appId, appSecret, transport: 'https', fetchResponse: scopedFetch, now: clock })
          const decision = await moderation.check({ kind: 'post', openid: wx.OPENID, content: fixedText })
          if (stopped || clock() >= config.expiresAt)
            return response(false, 'PROBE_DISABLED_OR_EXPIRED')
          return response(decision === 'pass', decision === 'pass' ? 'TEXT_MODERATION_PASS' : decision === 'review' || decision === 'risky' ? 'TEXT_MODERATION_REJECTED' : 'TEXT_MODERATION_UNAVAILABLE', { decision })
        }
        client ||= createClient({ appId: config.appId, appSecret, fetchResponse: scopedFetch, now: clock })
        const result = await client.getSubscriptionMetadata(scenario, controller.signal)
        if (stopped || clock() >= config.expiresAt)
          return response(false, 'PROBE_DISABLED_OR_EXPIRED')
        const providerCode = Number.isSafeInteger(result.body?.errcode) ? result.body.errcode : undefined
        if (!result.ok)
          return response(false, 'PROVIDER_HTTP_ERROR', { ...(providerCode !== undefined && { providerCode }) })
        if (providerCode === undefined)
          return response(false, 'PROVIDER_INVALID_RESPONSE')
        if (providerCode !== 0)
          return response(false, 'PROVIDER_REJECTED', { providerCode })
        if (result.body.errmsg !== 'ok')
          return response(false, 'PROVIDER_INVALID_RESPONSE')
        const items = summarizeMetadata(scenario, result.body.data)
        return response(true, 'METADATA_READ', { items, providerCode: 0, categoryMeaning: scenario === 'subscriptionCategories' ? 'subscription-public-template-categories' : undefined })
      }
      catch (error) {
        if (stopped || clock() >= config.expiresAt)
          return response(false, 'PROBE_DISABLED_OR_EXPIRED')
        return response(false, error?.message === 'PROVIDER_INVALID_RESPONSE' ? 'PROVIDER_INVALID_RESPONSE' : 'PROVIDER_CALL_UNAVAILABLE')
      }
    }
    try {
      return await Promise.race([
        execute(),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(response(false, clock() >= config.expiresAt ? 'PROBE_DISABLED_OR_EXPIRED' : 'PROBE_DEADLINE')), Math.max(0, Math.min(8000, config.expiresAt - clock())))
        }),
      ])
    }
    finally {
      stopped = true
      controller.abort()
      clearTimeout(timer)
    }
  }
}

module.exports = { createPlatformReadinessHandler, scopeAuthorizationHash }
