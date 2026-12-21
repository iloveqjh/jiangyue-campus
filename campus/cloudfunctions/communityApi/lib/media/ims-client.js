const { Buffer } = require('node:buffer')
const { createHash, createHmac } = require('node:crypto')
const process = require('node:process')
const { TextDecoder } = require('node:util')
const { strictJson } = require('../platform/wechat-push')
const { mediaError, validId } = require('./common')

const MAX_IMS_IMAGE_BYTES = 5_000_000
const MAX_RESPONSE_BYTES = 65_536
const HOST = 'ims.tencentcloudapi.com'
const ENDPOINT = `https://${HOST}/`
const ACTION = 'ImageModeration'
const CONTENT_TYPE = 'application/json; charset=utf-8'
const ALGORITHM = 'TC3-HMAC-SHA256'
const REGIONS = new Set(['ap-beijing', 'ap-guangzhou', 'ap-nanjing', 'ap-shanghai', 'ap-singapore', 'eu-frankfurt', 'na-ashburn', 'na-siliconvalley'])

function validImsSettings(region, bizType) {
  return REGIONS.has(region) && validId(bizType)
}

function validImsDimensions(width, height) {
  return [width, height].every(edge => Number.isSafeInteger(edge) && edge > 50 && edge < 10000)
    && Math.max(width, height) < 90 * Math.min(width, height)
}

function roleCredentials() {
  return {
    secretId: process.env.TENCENTCLOUD_SECRETID,
    secretKey: process.env.TENCENTCLOUD_SECRETKEY,
    token: process.env.TENCENTCLOUD_SESSIONTOKEN,
  }
}

function readCredentials(credentials) {
  try {
    const identity = credentials()
    if (identity && typeof identity.secretId === 'string' && /^[\w-]{8,128}$/.test(identity.secretId)
      && typeof identity.secretKey === 'string' && /^[\x21-\x7E]{1,256}$/.test(identity.secretKey)
      && typeof identity.token === 'string' && /^[\x21-\x7E]{1,8192}$/.test(identity.token)) {
      return identity
    }
  }
  catch {}
  return null
}

const sha256 = value => createHash('sha256').update(value).digest('hex')
const hmac = (key, value) => createHmac('sha256', key).update(value).digest()

function signedHeaders(identity, region, timestamp, body) {
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const scope = `${date}/ims/tc3_request`
  const headerNames = 'content-type;host;x-tc-action'
  const canonicalHeaders = `content-type:${CONTENT_TYPE}\nhost:${HOST}\nx-tc-action:${ACTION.toLowerCase()}\n`
  const canonical = ['POST', '/', '', canonicalHeaders, headerNames, sha256(body)].join('\n')
  const stringToSign = [ALGORITHM, timestamp, scope, sha256(canonical)].join('\n')
  const dateKey = hmac(`TC3${identity.secretKey}`, date)
  const serviceKey = hmac(dateKey, 'ims')
  const signingKey = hmac(serviceKey, 'tc3_request')
  const signature = hmac(signingKey, stringToSign).toString('hex')
  return {
    'content-type': CONTENT_TYPE,
    'host': HOST,
    'authorization': `${ALGORITHM} Credential=${identity.secretId}/${scope}, SignedHeaders=${headerNames}, Signature=${signature}`,
    'x-tc-action': ACTION,
    'x-tc-region': region,
    'x-tc-timestamp': String(timestamp),
    'x-tc-token': identity.token,
    'x-tc-version': '2020-12-29',
  }
}

async function readImsJson(response, signal) {
  const reader = response.body.getReader()
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    const chunks = []
    let bytes = 0
    for (;;) {
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      if (done)
        break
      bytes += value.byteLength
      if (bytes > MAX_RESPONSE_BYTES)
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      chunks.push(value)
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes))
    return strictJson(text, MAX_RESPONSE_BYTES)
  }
  catch (error) {
    cancel()
    throw error
  }
  finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

function createImsClient({ region, bizType, credentials = roleCredentials, fetchResponse = globalThis.fetch, clock = Date.now, timeoutMs = 4500 } = {}) {
  const settingsValid = validImsSettings(region, bizType)
    && typeof credentials === 'function' && typeof fetchResponse === 'function' && typeof clock === 'function'
    && Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 15_000

  async function fetchReview(image, identity, signal) {
    const timestamp = Math.floor(clock() / 1000)
    if (!Number.isSafeInteger(timestamp) || timestamp <= 0)
      mediaError('MEDIA_REVIEW_UNAVAILABLE')
    const body = JSON.stringify({ BizType: bizType, Type: 'IMAGE', ...image })
    const response = await fetchResponse(ENDPOINT, {
      method: 'POST',
      headers: signedHeaders(identity, region, timestamp, body),
      body,
      redirect: 'error',
      signal,
    })
    signal.throwIfAborted()
    if (response?.ok !== true || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300 || response.redirected === true
      || (response.url && response.url !== ENDPOINT) || !response.body) {
      mediaError('MEDIA_REVIEW_UNAVAILABLE')
    }
    const envelope = await readImsJson(response, signal)
    const result = envelope.Response
    // A provider-declared request failure is final for this billed attempt.
    if (validId(result?.RequestId) && typeof result.Error?.Code === 'string' && result.Error.Code.length > 0
      && !Object.hasOwn(result, 'Suggestion')) {
      return { requestId: result.RequestId, verdict: 'failed' }
    }
    if (!result || typeof result !== 'object' || Array.isArray(result) || Object.hasOwn(result, 'Error')
      || !validId(result.RequestId)
      || (Object.hasOwn(result, 'BizType') && result.BizType !== bizType)
      || !['Pass', 'Review', 'Block'].includes(result.Suggestion)) {
      mediaError('MEDIA_REVIEW_UNAVAILABLE')
    }
    return { requestId: result.RequestId, verdict: result.Suggestion.toLowerCase() }
  }

  async function reviewImage(image) {
    const identity = settingsValid && readCredentials(credentials)
    if (!identity)
      mediaError('MEDIA_REVIEW_UNAVAILABLE')

    const controller = new AbortController()
    let timer
    try {
      const timeout = new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error('IMS timeout'))
        }, timeoutMs)
      })
      return await Promise.race([fetchReview(image, identity, controller.signal), timeout])
    }
    catch {
      mediaError('MEDIA_REVIEW_UNAVAILABLE')
    }
    finally {
      clearTimeout(timer)
      controller.abort()
    }
  }

  return {
    get configured() { return settingsValid && !!readCredentials(credentials) },
    async review(bytes) {
      if (!Buffer.isBuffer(bytes) || bytes.length < 16 || bytes.length > MAX_IMS_IMAGE_BYTES)
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      return reviewImage({ FileContent: bytes.toString('base64') })
    },
    async reviewUrl(value) {
      if (typeof value !== 'string' || !value || value.length > 16_384 || /[^\x21-\x7E]/.test(value))
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      let url
      try {
        url = new URL(value)
      }
      catch {
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      }
      if (url.protocol !== 'https:' || url.username || url.password || url.hash)
        mediaError('MEDIA_REVIEW_UNAVAILABLE')
      return reviewImage({ FileUrl: value })
    },
  }
}

module.exports = { createImsClient, MAX_IMS_IMAGE_BYTES, validImsDimensions, validImsSettings }
