const { Buffer } = require('node:buffer')
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto')
const { isolate, tables, optionalTables } = require('./namespace.cjs')
const { cleanup, controlId, missingCollection, runScenario } = require('./scenarios.cjs')

const scenarios = ['health', 'database', 'feedLifecycle', 'copyRevocation', 'taskContacts', 'accountErasure', 'privateSeed', 'privateRead', 'privateErasure', 'cleanup']
const safeCodes = new Set(['DATABASE_COLLECTION_NOT_EXIST', 'DATABASE_TRANSACTION_CONFLICT', 'DATABASE_PERMISSION_DENIED', 'INTERNAL_ERROR', 'FORBIDDEN', 'CONFLICT', 'POST_HIDDEN', 'NOT_FOUND', 'RATE_LIMITED'])

function createQaHandler({ rawDb, createApi, createDatabase, config = {}, getWXContext, clock = Date.now }) {
  const started = clock()
  const configured = /^[\w-]{6,128}$/.test(config.environment || '') && /^[\w-]{1,128}$/.test(config.functionName || '')
    && /^qa_ab_[a-f\d]{12,24}_$/.test(config.prefix || '') && /^[a-f\d]{64}$/.test(config.tokenHash || '')
    && Number.isSafeInteger(config.expiresAt) && config.expiresAt > started && config.expiresAt <= started + 86400000
    && typeof getWXContext === 'function' && typeof createApi === 'function' && typeof createDatabase === 'function' && typeof rawDb?.collection === 'function'
  const owner = createHash('sha256').update(JSON.stringify([config.environment, config.functionName, config.prefix, config.tokenHash])).digest('hex')
  return async (event, context) => {
    const state = { now: clock(), stage: 'authorization', checks: 0, operations: 0 }
    const response = (ok, code, details = {}) => ({ ok, scenario: scenarios.includes(event?.scenario) ? event.scenario : 'invalid', status: ok ? 'passed' : code === 'QA_SCENARIO_UNAVAILABLE' ? 'unavailable' : 'failed', code, passedAssertions: state.checks, elapsedMs: Math.max(0, clock() - state.now), moderation: 'simulation', realWeChatOrStorageVerified: false, ...details })
    let db
    let lease
    let stopped = false
    function guard(operation = false) {
      if (stopped || clock() >= config.expiresAt || clock() - state.now >= 19000)
        throw new Error('QA_DEADLINE')
      if (operation && ++state.operations > 350)
        throw new Error('QA_OPERATION_LIMIT')
    }
    const check = (value, stage) => {
      state.stage = stage
      guard()
      if (!value)
        throw new Error('QA_ASSERTION_FAILED')
      state.checks++
    }
    const execute = async () => {
      try {
        if (!configured || clock() >= config.expiresAt)
          return response(false, 'QA_DISABLED_OR_EXPIRED')
        const wx = getWXContext() || {}
        if (wx.OPENID || wx.UNIONID || wx.APPID || wx.FROM_OPENID || wx.FROM_APPID || /wx_|client|http/i.test(wx.SOURCE || '')
          || context?.namespace !== config.environment || context?.function_name !== config.functionName || typeof context?.request_id !== 'string' || !context.request_id.trim() || context.request_id.length > 128
          || (wx.ENV && wx.ENV !== config.environment)) {
          return response(false, 'QA_FORBIDDEN')
        }
        if (!event || typeof event !== 'object' || Array.isArray(event) || Object.keys(event).some(key => !['authorization', 'scenario'].includes(key))
          || !scenarios.includes(event.scenario) || typeof event.authorization !== 'string' || !/^[a-f\d]{64}$/.test(event.authorization)
          || !timingSafeEqual(createHash('sha256').update(event.authorization).digest(), Buffer.from(config.tokenHash, 'hex'))) {
          return response(false, 'QA_FORBIDDEN')
        }
        db = createDatabase(isolate(rawDb, config.prefix, guard))
        const prior = await db.get('requests', controlId)
        if (!prior) {
          for (const table of tables) {
            try {
              check(await db.count(table, {}) === 0, 'NEW_NAMESPACE_EMPTY')
            }
            catch (error) {
              if (!optionalTables.includes(table) || !missingCollection(error))
                throw error
            }
          }
        }
        lease = randomBytes(12).toString('hex')
        await db.transaction(async (tx) => {
          const row = await tx.get('requests', controlId)
          check(!row || (row.owner === owner && row._qaRun === config.prefix), 'NAMESPACE_OWNER')
          if (row?.leaseUntil > clock())
            throw new Error('QA_BUSY')
          const runs = row?.runs || 0
          if (!Number.isSafeInteger(runs) || runs < 0)
            throw new Error('QA_ASSERTION_FAILED')
          if (!['health', 'cleanup'].includes(event.scenario) && runs >= 20)
            throw new Error('QA_RUN_LIMIT')
          await tx.set('requests', controlId, { owner, lease, leaseUntil: clock() + 60000, runs: runs + (['health', 'cleanup'].includes(event.scenario) ? 0 : 1) })
        })
        const result = await (event.scenario === 'cleanup' ? cleanup(db, config.prefix, check) : runScenario({ db, createApi, config, state, check, scenario: event.scenario }))
        guard()
        const incomplete = ['accountErasure', 'privateErasure'].includes(event.scenario) && result.completed !== true
        return response(true, incomplete ? 'QA_PROGRESS' : 'QA_PASS', { ...(incomplete && { status: 'in_progress' }), details: result })
      }
      catch (error) {
        const known = new Set(['QA_ASSERTION_FAILED', 'QA_NAMESPACE_NOT_EMPTY', 'QA_BUSY', 'QA_DEADLINE', 'QA_OPERATION_LIMIT', 'QA_RUN_LIMIT', 'QA_TABLE_FORBIDDEN', 'QA_BUSINESS_REJECTED'])
        return response(false, known.has(error?.message) ? error.message : 'QA_DATABASE_ERROR', { stage: state.stage, ...(safeCodes.has(error?.code) && { sdkCode: error.code }), ...(safeCodes.has(state.businessCode) && { businessCode: state.businessCode }) })
      }
      finally {
        if (db && lease && !stopped) {
          try {
            await db.transaction(async (tx) => {
              const row = await tx.get('requests', controlId)
              if (row?.lease === lease)
                await tx.set('requests', controlId, { ...row, leaseUntil: 0 })
            })
          }
          catch { /* A failed release leaves a short bounded lease; never reset another invocation. */ }
        }
      }
    }
    let timer
    try {
      return await Promise.race([execute(), new Promise((resolve) => {
        timer = setTimeout(() => {
          stopped = true
          resolve(response(false, 'QA_DEADLINE', { stage: state.stage }))
        }, 19000)
      })])
    }
    finally { clearTimeout(timer) }
  }
}

module.exports = { createQaHandler }
