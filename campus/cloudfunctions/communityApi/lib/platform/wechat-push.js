const { Buffer } = require('node:buffer')
const { createDecipheriv, createHash, timingSafeEqual } = require('node:crypto')

function strictJson(text, maxBytes = 65536) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxBytes)
    throw new Error('WECHAT_INVALID_MESSAGE')
  // JSON.parse silently accepts duplicate keys. Track keys per object first,
  // including nested result/detail, without confusing escaped string content.
  const stack = []
  const tokens = /"(?:\\.|[^"\\])*"|[{}[\]]/g
  for (const match of text.matchAll(tokens)) {
    const token = match[0]
    if (token === '{') {
      stack.push(new Set())
    }
    else if (token === '[') {
      stack.push(null)
    }
    else if (token === '}' || token === ']') {
      stack.pop()
    }
    else if (/^\s*:/.test(text.slice(match.index + token.length))) {
      const keys = stack.at(-1)
      const key = JSON.parse(token)
      if (!keys || keys.has(key))
        throw new Error('WECHAT_INVALID_MESSAGE')
      keys.add(key)
    }
  }
  const value = JSON.parse(text)
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('WECHAT_INVALID_MESSAGE')
  return value
}

function createWechatPushVerifier({ appId, token, encodingAESKey, clock = Date.now }) {
  const configured = /^wx[\da-f]{16}$/i.test(appId || '') && typeof token === 'string' && /^[\w-]{3,128}$/.test(token)
    && typeof encodingAESKey === 'string' && /^[\w+/]{43}$/.test(encodingAESKey)
  const key = configured ? Buffer.from(`${encodingAESKey}=`, 'base64') : null
  function verify(query, encrypted) {
    if (!configured || !key || key.length !== 32 || typeof query?.timestamp !== 'string' || !/^\d{10}$/.test(query.timestamp)
      || Math.abs(clock() - Number(query.timestamp) * 1000) > 300000
      || typeof query.nonce !== 'string' || !/^[\w-]{1,128}$/.test(query.nonce)) {
      throw new Error('WECHAT_INVALID_MESSAGE')
    }
    const signature = encrypted === undefined ? query.signature : query.msg_signature
    const parts = [token, query.timestamp, query.nonce, ...(encrypted === undefined ? [] : [encrypted])]
    const expected = createHash('sha1').update(parts.sort().join('')).digest('hex')
    if (typeof signature !== 'string' || !/^[\da-f]{40}$/.test(signature)
      || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
      throw new Error('WECHAT_INVALID_MESSAGE')
    }
  }
  function decode(encrypted) {
    if (typeof encrypted !== 'string' || encrypted.length > 90000 || !/^[\w+/]+={0,2}$/.test(encrypted))
      throw new Error('WECHAT_INVALID_MESSAGE')
    const bytes = Buffer.from(encrypted, 'base64')
    if (bytes.toString('base64') !== encrypted || !bytes.length || bytes.length % 16)
      throw new Error('WECHAT_INVALID_MESSAGE')
    const cipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
    cipher.setAutoPadding(false)
    const padded = Buffer.concat([cipher.update(bytes), cipher.final()])
    const padding = padded.at(-1)
    if (padding < 1 || padding > 32 || padded.length < padding + 20
      || !padded.subarray(-padding).every(byte => byte === padding)) {
      throw new Error('WECHAT_INVALID_MESSAGE')
    }
    const plain = padded.subarray(0, -padding)
    const size = plain.readUInt32BE(16)
    if (size > 65536 || 20 + size >= plain.length || plain.subarray(20 + size).toString('utf8') !== appId)
      throw new Error('WECHAT_INVALID_MESSAGE')
    return new TextDecoder('utf-8', { fatal: true }).decode(plain.subarray(20, 20 + size))
  }
  return {
    configured,
    handshake(query) {
      if (typeof query?.echostr !== 'string' || query.echostr.length > 256)
        throw new Error('WECHAT_INVALID_MESSAGE')
      verify(query)
      return query.echostr
    },
    message({ query, body }) {
      const envelope = strictJson(body)
      if (typeof envelope.Encrypt !== 'string')
        throw new Error('WECHAT_INVALID_MESSAGE')
      verify(query, envelope.Encrypt)
      return strictJson(decode(envelope.Encrypt))
    },
  }
}

module.exports = { createWechatPushVerifier, strictJson }
