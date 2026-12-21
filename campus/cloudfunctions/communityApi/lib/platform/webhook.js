const { Buffer } = require('node:buffer')

function createMediaWebhook({ review, service }) {
  const response = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }, body, isBase64Encoded: false })
  return async (event) => {
    if (review?.pushConfigured !== true)
      return response(503, 'unavailable')
    try {
      const query = event?.queryStringParameters
      if (event?.httpMethod === 'GET')
        return response(200, review.handshake(query))
      if (event?.httpMethod !== 'POST')
        return response(405, 'method not allowed')
      const headers = event.headers || {}
      const types = Object.entries(headers).filter(([key]) => key.toLowerCase() === 'content-type')
      if (types.length !== 1 || !/^application\/json(?:\s*;|$)/i.test(types[0][1]) || typeof event.body !== 'string'
        || Buffer.byteLength(event.body) > 90000 || ![undefined, false].includes(event.isBase64Encoded)) {
        return response(400, 'invalid request')
      }
      const raw = { query, body: event.body }
      // Verify the platform's transport probe before business review is enabled.
      if (review.configured !== true)
        return review.verifyDebugPush(raw) ? response(200, 'success') : response(503, 'unavailable')
      const result = await service.acceptReviewCallback(raw)
      return result === 'retry' ? response(503, 'retry') : response(200, 'success')
    }
    catch (error) {
      if (['MEDIA_REVIEW_EARLY', 'MEDIA_RETRY'].includes(error?.code))
        return response(503, 'retry')
      if (['MEDIA_INVALID_CALLBACK', 'WECHAT_INVALID_MESSAGE'].includes(error?.code || error?.message))
        return response(403, 'invalid message')
      // Database/transport failures need a provider retry, never a false ACK.
      return response(503, 'unavailable')
    }
  }
}

module.exports = { createMediaWebhook }
