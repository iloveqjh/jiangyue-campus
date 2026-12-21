const { validId } = require('./common')

// SDK errors for an unknown API, denied permission, or a disallowed invocation source.
const rejectedBeforeDispatch = new Set([-601004, -604100, -604101, -604104])

function readAlias(result, camel, snake) {
  if (Object.hasOwn(result, camel)) {
    if (Object.hasOwn(result, snake) && result[camel] !== result[snake])
      throw new Error('WECHAT_CONFLICTING_RESPONSE')
    return result[camel]
  }
  if (Object.hasOwn(result, snake))
    return result[snake]
}

function response(result, rejected) {
  const body = {}
  if (!result || typeof result !== 'object')
    return { ok: false, body }
  const code = readAlias(result, 'errCode', 'errcode')
  const trace = readAlias(result, 'traceId', 'trace_id')
  if (Number.isSafeInteger(code))
    body.errcode = code
  const hasTrace = validId(trace)
  if (hasTrace)
    body.trace_id = trace
  if (code === 0)
    return { ok: !rejected && hasTrace, body }
  // The SDK also uses -1 for generic transport errors. A timeout or a trace
  // alongside a rejection leaves delivery uncertain, so it must not be retried.
  const definitive = Number.isSafeInteger(code) && (code > 0 || rejectedBeforeDispatch.has(code))
  return { ok: definitive && trace === undefined, body }
}

function createWechatCloudMediaClient({ cloud } = {}) {
  const security = cloud?.openapi?.security
  const configured = typeof security?.mediaCheckAsync === 'function'
  return {
    configured,
    async post(path, input) {
      if (path !== '/wxa/media_check_async' || !configured)
        throw new Error('WECHAT_CLOUD_MEDIA_UNAVAILABLE')
      const { media_url: mediaUrl, media_type: mediaType, version, scene, openid } = input
      let result
      try {
        result = await security.mediaCheckAsync({ mediaUrl, mediaType, version, scene, openid })
      }
      catch (error) {
        return response(error, true)
      }
      return response(result, false)
    },
  }
}

module.exports = { createWechatCloudMediaClient }
