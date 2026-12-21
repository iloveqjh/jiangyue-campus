const { Buffer } = require('node:buffer')
const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto')
const { mediaError, validId, validImsVerdict } = require('./common')

const INVOCATION_TIMEOUT_MS = 8000
const INVOCATION_TTL_MS = 20_000
const INVOCATION_CLOCK_SKEW_MS = 2000
const MAX_SEEN_INVOCATIONS = 256
const MAX_URL_LENGTH = 16_384
const MAX_SIGNED_URL_SECONDS = 330
const SIGNED_REQUEST_FIELDS = new Set(['url', 'issuedAt', 'nonce', 'signature'])
const COS_QUERY_FIELDS = new Set([
  'q-sign-algorithm',
  'q-ak',
  'q-sign-time',
  'q-key-time',
  'q-header-list',
  'q-url-param-list',
  'q-signature',
  'x-cos-security-token',
  'versionId',
])

function readImsRelaySettings(env) {
  const functionName = env.COMMUNITY_MEDIA_IMS_RELAY_FUNCTION
  const secret = env.COMMUNITY_MEDIA_IMS_RELAY_SECRET
  if ([functionName, secret].every(value => value === undefined || value === ''))
    return undefined
  const {
    COMMUNITY_MEDIA_ENV_ID: environment,
    COMMUNITY_MEDIA_REVIEW_URL_HOST: urlHost,
    COMMUNITY_MEDIA_COS_BUCKET: bucket,
    COMMUNITY_MEDIA_COS_REGION: region,
  } = env
  return { functionName, secret, environment, urlHost, expectedUrlHost: `${bucket}.cos.${region}.myqcloud.com` }
}

function validImsRelaySettings({ functionName, secret, environment, urlHost, expectedUrlHost = urlHost }) {
  return validId(functionName) && validId(environment)
    && typeof secret === 'string' && secret.length === 64 && /^[a-f\d]{64}$/i.test(secret)
    && typeof urlHost === 'string' && urlHost === expectedUrlHost
    && /^[a-z\d][a-z\d-]{1,60}-\d+\.cos\.ap-[a-z]+(?:-\d)?\.myqcloud\.com$/.test(urlHost)
}

function boundedUrl(value) {
  return typeof value === 'string' && !!value && value.length <= MAX_URL_LENGTH && !/[^\x21-\x7E]/.test(value)
}

function validSignedUrl(value, environment, urlHost, now) {
  if (!boundedUrl(value) || !Number.isSafeInteger(now))
    return false
  const origin = `https://${urlHost}`
  const prefix = `/media/${environment}/`
  const queryOffset = value.indexOf('?')
  if (!value.startsWith(origin + prefix) || queryOffset < 0 || value.includes('#'))
    return false

  let url
  try {
    url = new URL(value)
  }
  catch {
    return false
  }
  if (url.origin !== origin || !url.pathname.startsWith(prefix)
    || url.pathname !== value.slice(origin.length, queryOffset)) {
    return false
  }
  const [assetId, original, digest, ...extra] = url.pathname.slice(prefix.length).split('/')
  if (!validId(assetId) || original !== 'original' || !/^[a-f\d]{64}$/.test(digest || '') || extra.length)
    return false

  const query = url.searchParams
  const fields = [...query.keys()]
  if (fields.length !== COS_QUERY_FIELDS.size || new Set(fields).size !== fields.length
    || fields.some(field => !COS_QUERY_FIELDS.has(field))
    || [...query.values()].some(field => /[^\x20-\x7E]/.test(field))) {
    return false
  }
  const version = query.get('versionId')
  const signTime = query.get('q-sign-time')
  if (!version || version.length > 1024 || version === 'null' || !/^[\w+=/.-]+$/.test(version)
    || !/^\d{1,12};\d{1,12}$/.test(signTime) || query.get('q-key-time') !== signTime
    || query.get('q-sign-algorithm') !== 'sha1' || !/^[\w-]{8,128}$/.test(query.get('q-ak'))
    || query.get('q-header-list') !== 'host' || query.get('q-url-param-list') !== 'versionid'
    || !/^[a-f\d]{40}$/.test(query.get('q-signature')) || !query.get('x-cos-security-token')) {
    return false
  }
  const [start, end] = signTime.split(';').map(Number)
  const seconds = Math.floor(now / 1000)
  return start > 0 && start <= seconds + 5 && end > seconds + 10
    && end > start && end - start <= MAX_SIGNED_URL_SECONDS
}

function sign({ secret, environment, functionName }, { issuedAt, nonce, url }) {
  const message = JSON.stringify(['community-media-ims-relay-v1', environment, functionName, issuedAt, nonce, url])
  return createHmac('sha256', Buffer.from(secret, 'hex')).update(message).digest('hex')
}

function safeResult(value) {
  return validId(value?.requestId) && validImsVerdict(value.verdict)
}

function createImsRelayClient({ cloud, clock = Date.now, ...settings } = {}) {
  const { functionName, environment, urlHost } = settings
  const configured = validImsRelaySettings(settings) && typeof clock === 'function' && typeof cloud?.callFunction === 'function'
  return {
    configured,
    async reviewUrl(url) {
      if (!configured)
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      let timer
      try {
        const issuedAt = clock()
        if (!validSignedUrl(url, environment, urlHost, issuedAt))
          mediaError('MEDIA_REVIEW_UNAVAILABLE')
        const mediaReviewRequest = { url, issuedAt, nonce: randomBytes(16).toString('hex') }
        mediaReviewRequest.signature = sign(settings, mediaReviewRequest)
        const timeout = new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('IMS relay timeout')), INVOCATION_TIMEOUT_MS)
        })
        const invocation = cloud.callFunction({
          name: functionName,
          config: { env: environment },
          data: { mediaReviewRequest },
          timeout: INVOCATION_TIMEOUT_MS,
          retryOptions: { retries: 0 },
        })
        const response = await Promise.race([invocation, timeout])
        const result = response?.result
        if (result?.ok !== true || !safeResult(result))
          mediaError('MEDIA_REVIEW_UNAVAILABLE')
        return { requestId: result.requestId, verdict: result.verdict }
      }
      catch {
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      }
      finally {
        clearTimeout(timer)
      }
    },
  }
}

function createImsRelayHandler({ client, functionName, secret, environment, urlHost, clock = Date.now } = {}) {
  const settings = { functionName, secret, environment, urlHost }
  const configured = validImsRelaySettings(settings) && typeof clock === 'function' && typeof client?.reviewUrl === 'function'
  const seen = new Map()
  function authorizedUrl(event) {
    if (!configured || client.configured !== true || !event || typeof event !== 'object'
      || Array.isArray(event) || !Object.hasOwn(event, 'mediaReviewRequest')) {
      return false
    }
    // CloudBase can inject outer event metadata even on server calls.
    const request = event.mediaReviewRequest
    if (!request || typeof request !== 'object' || Array.isArray(request))
      return false
    const fields = Object.keys(request)
    if (fields.length !== SIGNED_REQUEST_FIELDS.size || fields.some(field => !SIGNED_REQUEST_FIELDS.has(field))) {
      return false
    }
    const now = clock()
    const { issuedAt, nonce, signature, url } = request
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(issuedAt) || issuedAt <= 0
      || issuedAt > now + INVOCATION_CLOCK_SKEW_MS || now - issuedAt >= INVOCATION_TTL_MS
      || typeof nonce !== 'string' || nonce.length !== 32 || !/^[a-f\d]{32}$/.test(nonce)
      || typeof signature !== 'string' || signature.length !== 64 || !/^[a-f\d]{64}$/.test(signature)
      || !validSignedUrl(url, environment, urlHost, now)
      || !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(sign(settings, request), 'hex'))) {
      return false
    }

    // The caller claims each paid review durably before invoking. Block
    // duplicates on a warm relay instance without giving it database access.
    for (const [key, expiresAt] of seen) {
      if (expiresAt <= now)
        seen.delete(key)
    }
    if (seen.has(nonce) || seen.size >= MAX_SEEN_INVOCATIONS)
      return false
    seen.set(nonce, issuedAt + INVOCATION_TTL_MS)
    return url
  }

  return async (event) => {
    try {
      const url = authorizedUrl(event)
      if (url) {
        const result = await client.reviewUrl(url)
        if (safeResult(result))
          return { ok: true, requestId: result.requestId, verdict: result.verdict }
      }
    }
    catch {}
    return { ok: false }
  }
}

module.exports = { createImsRelayClient, createImsRelayHandler, readImsRelaySettings, validImsRelaySettings }
