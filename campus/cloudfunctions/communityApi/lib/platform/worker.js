const { Buffer } = require('node:buffer')
const { createHmac, timingSafeEqual } = require('node:crypto')
const { validId } = require('../media/common')
const { fail, hash } = require('../validation')
const { mediaCheckpointKeys, sanitizeMediaReport } = require('./scheduled')

// A timer's JSON shape is not authentication. Its unguessable, scoped token is
// installed out-of-band in CustomArgument; runtime identity is a second fence.
// Never return/log the event, context, token or verifier configuration.
function createInternalWorker({ db, run, config = {}, getWXContext = () => ({}), clock = Date.now }) {
  const { environment, functionName, triggerName, secret } = config
  const configured = config.enabled === true && config.internalOnlyConfirmed === true
    && [environment, functionName, triggerName].every(validId)
    && typeof secret === 'string' && Buffer.byteLength(secret) >= 32 && typeof run === 'function'
  function authorize(event, context) {
    if (!configured)
      fail('WORKER_DISABLED', '后台任务尚未启用。')
    const wx = getWXContext()
    if (wx?.OPENID || wx?.UNIONID || wx?.APPID || wx?.FROM_OPENID || wx?.FROM_APPID
      || /wx_|client|http/i.test(wx?.SOURCE || '')
      || context?.namespace !== environment || context?.function_name !== functionName
      || typeof context?.request_id !== 'string' || !context.request_id.trim()
      || (wx?.ENV && wx.ENV !== environment)) {
      fail('FORBIDDEN', '内部任务不可从客户端调用。')
    }
    if (event?.Type !== 'Timer' || event.TriggerName !== triggerName || typeof event.Time !== 'string'
      || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(event.Time)) {
      fail('FORBIDDEN', '后台触发信息无效。')
    }
    const time = Date.parse(event.Time)
    if (!Number.isSafeInteger(time) || time > clock() + 30_000 || clock() - time > 5 * 60_000)
      fail('FORBIDDEN', '后台触发已过期。')
    let message
    try {
      if (typeof event.Message !== 'string' || event.Message.length > 512)
        throw new Error('invalid')
      message = JSON.parse(event.Message)
    }
    catch { fail('FORBIDDEN', '后台触发凭据无效。') }
    const expected = createHmac('sha256', secret).update(JSON.stringify([environment, functionName, triggerName])).digest('hex')
    if (typeof message?.authorization !== 'string' || !/^[a-f\d]{64}$/.test(message.authorization)
      || !timingSafeEqual(Buffer.from(message.authorization), Buffer.from(expected))) {
      fail('FORBIDDEN', '后台触发凭据无效。')
    }
    return time
  }
  return async (event, context) => {
    const time = authorize(event, context)
    // One bounded row per job, not one permanent nonce row per invocation.
    // Claim before work: a crash is recovered by the next tick/Outbox lease,
    // never by replaying an ambiguously completed send.
    const id = `internal_worker_${hash(environment, functionName, triggerName)}`
    const claimed = await db.transaction(async (tx) => {
      const prior = await tx.get('requests', id)
      if (prior && (!Number.isSafeInteger(prior.lastTime) || prior.lastTime >= time))
        return { status: 'duplicate' }
      if (prior?.leaseUntil > clock())
        return { status: 'busy' }
      const lastMediaReport = sanitizeMediaReport(prior?.lastMediaReport)
      await tx.set('requests', id, { kind: 'internal_worker', environment, lastTime: time, leaseUntil: clock() + 120000, checkpoint: prior?.checkpoint || {}, ...(lastMediaReport && { lastMediaReport }) })
      return { checkpoint: prior?.checkpoint || {} }
    })
    if (claimed.status)
      return { status: claimed.status }
    const result = await run(claimed.checkpoint)
    const mediaReport = sanitizeMediaReport(result?.mediaReport)
    if (mediaReport)
      mediaReport.reportedAt = time
    const checkpoint = {}
    for (const key of mediaCheckpointKeys) {
      if (typeof result?.[key] === 'string' && result[key].length <= 4096)
        checkpoint[key] = result[key]
    }
    const stored = await db.transaction(async (tx) => {
      const row = await tx.get('requests', id)
      if (row?.lastTime !== time)
        return false
      await tx.set('requests', id, { ...row, leaseUntil: 0, checkpoint, ...(mediaReport && { lastMediaReport: mediaReport }) })
      return true
    })
    return { status: 'completed', ...(stored && mediaReport && { mediaReport }) }
  }
}

module.exports = { createInternalWorker }
