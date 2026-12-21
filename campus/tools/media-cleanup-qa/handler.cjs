const { Buffer } = require('node:buffer')
const { createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto')

const tables = Object.freeze(['media_assets', 'posts', 'requests'])
const lifetimeMs = 30 * 60_000
const sha = value => createHash('sha256').update(value).digest('hex')
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)
const policy = Object.freeze({ ...Object.fromEntries(['maxImages', 'maxBytes', 'dailyBytes', 'dailyUploads', 'dailyRequests', 'requestsPerMinute', 'maxEdge', 'maxPixels', 'sessionMs', 'finishLeaseMs', 'reviewMs', 'unattachedMs', 'sourceRetentionMs', 'restoreMs', 'deleteLeaseMs', 'deleteRetryMs', 'deleteAttempts', 'batchSize'].map(key => [key, 1])), version: 'qa_cleanup_v1', mimes: ['image/png'], timeZone: 'UTC' })

function authorizationHash(config, authorization) {
  return sha(JSON.stringify([config.environment, config.functionName, config.prefix, config.sourceCommit, config.issuedAt, config.expiresAt, authorization]))
}

function fixtureRows(config) {
  const id = suffix => `${config.prefix}${suffix}`
  const assets = ['a_attached', 'b_expired', 'c_held', 'd_referenced'].map((suffix) => {
    const assetId = id(suffix)
    return { _id: assetId, id: assetId, environment: config.environment, scope: 'community_post', state: suffix === 'a_attached' ? 'attached' : 'ready', createdAt: config.issuedAt - 10 * 365 * 86400000, expiresAt: 0, sourceCleanupAt: 0, keys: { source: `media/${config.environment}/${assetId}/source`, original: `media/${config.environment}/${assetId}/original` }, original: { key: `media/${config.environment}/${assetId}/original` }, cleanup: { source: { done: suffix === 'a_attached' } }, ...(suffix === 'c_held' && { hold: true }), ...(['a_attached', 'd_referenced'].includes(suffix) && { lastPostId: id('post') }), _qaRun: config.prefix }
  })
  return { media_assets: assets, posts: [{ _id: id('post'), visibility: 'active', mediaAssetIds: [id('a_attached'), id('d_referenced')], mediaRevision: 0, _qaRun: config.prefix }] }
}

// Fixed, management-only synthetic scenarios. The prepared entry injects only
// committed factories; event input cannot provide a DB, policy, cursor or port.
function createCleanupQaHandler({ rawDb, createDatabase, createMediaStore, createMediaCleanup, createScheduledRun, createInternalWorker, hash, getWXContext, config = {}, clock = Date.now }) {
  const configured = /^[\w-]{6,128}$/.test(config.environment || '') && /^communityMediaCleanupQa[a-f\d]{12}$/.test(config.functionName || '')
    && /^qa_media_[a-f\d]{12}_$/.test(config.prefix || '') && /^[a-f\d]{40}$/.test(config.sourceCommit || '') && /^[a-f\d]{64}$/.test(config.tokenHash || '')
    && Number.isSafeInteger(config.issuedAt) && Number.isSafeInteger(config.expiresAt) && config.issuedAt > 0 && config.expiresAt > config.issuedAt && config.expiresAt - config.issuedAt <= lifetimeMs
    && typeof rawDb?.collection === 'function' && [createDatabase, createMediaStore, createMediaCleanup, createScheduledRun, createInternalWorker, hash, getWXContext].every(value => typeof value === 'function')
  return async (event, context) => {
    let stopped = false
    let operations = 0
    const started = clock()
    const fail = () => {
      throw new Error('QA_REJECTED')
    }
    const guard = () => {
      if (stopped || clock() < config.issuedAt || clock() >= config.expiresAt || clock() - started >= 18000 || ++operations > 180)
        fail()
    }
    let runRef
    let environmentRef
    const response = (ok, code, extra = {}) => {
      if (ok)
        guard()
      return { ok, code, synthetic: true, approval: 'not-approved', deletionApproved: false, ...(runRef && { runRef, environmentRef, sourceCommit: config.sourceCommit }), ...extra }
    }
    const execute = async () => {
      try {
        if (!configured || started < config.issuedAt || started >= config.expiresAt)
          return response(false, 'QA_DISABLED_OR_EXPIRED')
        const wx = getWXContext() || {}
        if (wx.OPENID || wx.APPID || wx.UNIONID || wx.FROM_OPENID || wx.FROM_APPID || /wx_|client|http/i.test(wx.SOURCE || '')
          || (wx.ENV && wx.ENV !== config.environment) || context?.namespace !== config.environment || context?.function_name !== config.functionName
          || typeof context?.request_id !== 'string' || !context.request_id.trim() || context.request_id.length > 128) {
          return response(false, 'QA_FORBIDDEN')
        }
        if (!event || typeof event !== 'object' || Array.isArray(event) || Object.keys(event).some(key => !['scenario', 'authorization', 'sequence'].includes(key))
          || !['health', 'seed', 'next', 'cleanup'].includes(event.scenario) || typeof event.authorization !== 'string' || !/^[a-f\d]{64}$/.test(event.authorization)
          || !timingSafeEqual(Buffer.from(authorizationHash(config, event.authorization)), Buffer.from(config.tokenHash))
          || (event.scenario === 'next' ? !Number.isSafeInteger(event.sequence) || event.sequence < 1 || event.sequence > 5 : event.sequence !== undefined)) {
          return response(false, 'QA_FORBIDDEN')
        }
        const hmac = value => createHmac('sha256', event.authorization).update(canonical([config.prefix, value])).digest('hex')
        runRef = hmac(['run', config.functionName, config.sourceCommit])
        environmentRef = hmac(['environment', config.environment])
        const cursorHash = value => value === undefined ? null : hmac(['cursor', value])
        if (event.scenario === 'health')
          return response(true, 'QA_READY', { databaseOperations: 0, externalIo: 0 })

        // Every SDK collection route is fixed and physically prefixed before
        // the real application DB adapter sees it. No ambient cloud DB handle.
        function wrap(value) {
          const result = {}
          for (const method of ['doc', 'where', 'orderBy', 'limit']) {
            if (typeof value[method] === 'function') {
              result[method] = (...args) => {
                guard()
                return wrap(value[method](...args))
              }
            }
          }
          for (const method of ['get', 'set', 'remove', 'count']) {
            if (typeof value[method] === 'function') {
              result[method] = async (...args) => {
                guard()
                const output = await value[method](...args)
                guard()
                return output
              }
            }
          }
          return result
        }
        const source = value => ({ collection(name) {
          guard()
          if (!tables.includes(name))
            fail()
          return wrap(value.collection(config.prefix + name))
        } })
        const scoped = { command: rawDb.command, ...source(rawDb), async runTransaction(callback) {
          guard()
          const result = await rawDb.runTransaction(tx => callback(source(tx)))
          // The commit may already be durable. Refuse a late success without
          // pretending the transaction was rolled back or safe to replay.
          guard()
          return result
        } }
        const base = createDatabase(scoped)
        const owned = (row) => {
          if (row && row._qaRun !== config.prefix)
            fail()
          return row
        }
        const adapter = value => ({
          async get(name, id) {
            return owned(await value.get(name, id))
          },
          async set(name, id, row) {
            owned(await value.get(name, id))
            return value.set(name, id, { ...row, _qaRun: config.prefix })
          },
          async remove(name, id) {
            owned(await value.get(name, id))
            return value.remove(name, id)
          },
        })
        const db = { ...adapter(base), async scan(name, options) {
          return (await base.scan(name, options)).map(owned)
        }, transaction: callback => base.transaction(tx => callback(adapter(tx))) }
        const controlId = `${config.prefix}control`
        const triggerName = `${config.prefix}tick`
        const workerId = `internal_worker_${hash(config.environment, config.functionName, triggerName)}`
        const rows = fixtureRows(config)
        const expectedHash = sha(canonical(rows))
        async function checkFixtures() {
          const actual = { media_assets: await db.scan('media_assets', { limit: 5 }), posts: await db.scan('posts', { limit: 2 }) }
          if (sha(canonical(actual)) !== expectedHash)
            fail()
          for (const row of await db.scan('requests', { limit: 3 })) {
            if (![controlId, workerId].includes(row._id) || (row._id === controlId && (row.owner !== runRef || row.fixtureHash !== expectedHash))
              || (row._id === workerId && (row.kind !== 'internal_worker' || row.environment !== config.environment))) {
              fail()
            }
          }
        }
        if (event.scenario === 'seed') {
          for (const table of tables) {
            if ((await db.scan(table, { limit: 1 })).length)
              fail()
          }
          await db.transaction(async (tx) => {
            if (await tx.get('requests', controlId))
              fail()
            for (const table of ['media_assets', 'posts']) {
              for (const row of rows[table]) {
                if (await tx.get(table, row._id))
                  fail()
                await tx.set(table, row._id, row)
              }
            }
            await tx.set('requests', controlId, { owner: runRef, sequence: 0, attempts: 0, receipts: [], fixtureHash: expectedHash, leaseUntil: 0 })
          })
          await checkFixtures()
          return response(true, 'QA_SEEDED', { expectedAssets: 4, maximumPages: 5, externalIo: 0 })
        }
        if (event.scenario === 'cleanup') {
          // No sweep/delete-by-query: refuse any unexpected row, even tagged.
          const allowed = { media_assets: rows.media_assets.map(row => row._id), posts: rows.posts.map(row => row._id), requests: [controlId, workerId] }
          for (const table of tables) {
            for (const row of await db.scan(table, { limit: 8 })) {
              if (!allowed[table].includes(row._id) || (table === 'requests' && row.leaseUntil > clock()))
                fail()
              if (table !== 'requests' && canonical(row) !== canonical(rows[table].find(expected => expected._id === row._id)))
                fail()
              if (table === 'requests' && row._id === workerId && (row.kind !== 'internal_worker' || row.environment !== config.environment))
                fail()
            }
          }
          const control = await db.get('requests', controlId)
          if (control && (control.owner !== runRef || control.fixtureHash !== expectedHash))
            fail()
          await db.transaction(async (tx) => {
            for (const table of tables) {
              for (const id of allowed[table]) {
                const row = await tx.get(table, id)
                if (row?.leaseUntil > clock())
                  fail()
                if (row && table !== 'requests' && canonical(row) !== canonical(rows[table].find(expected => expected._id === id)))
                  fail()
                if (row && table === 'requests' && (id === controlId ? row.owner !== runRef || row.fixtureHash !== expectedHash : row.kind !== 'internal_worker' || row.environment !== config.environment))
                  fail()
                if (row)
                  await tx.remove(table, id)
              }
            }
          })
          for (const table of tables) {
            if ((await db.scan(table, { limit: 1 })).length)
              fail()
          }
          return response(true, 'QA_SYNTHETIC_ROWS_REMOVED', { externalIo: 0, collectionsDropped: false })
        }

        await checkFixtures()
        const lease = randomBytes(12).toString('hex')
        const claimed = await db.transaction(async (tx) => {
          const row = await tx.get('requests', controlId)
          if (!row || row.owner !== runRef || row.fixtureHash !== expectedHash || !Number.isSafeInteger(row.attempts) || row.attempts >= 20 || !Array.isArray(row.receipts) || row.receipts.length !== row.sequence)
            fail()
          if (row.receipts[event.sequence - 1])
            return { receipt: row.receipts[event.sequence - 1] }
          if (row.sequence + 1 !== event.sequence || row.complete || row.leaseUntil > clock())
            fail()
          const job = await tx.get('requests', workerId)
          const incoming = cursorHash(job?.checkpoint?.mediaCursor)
          const expectedIncoming = row.receipts.at(-1)?.cursorOutHash ?? null
          if (!row.pending && incoming !== expectedIncoming)
            fail()
          const pending = row.pending || { sequence: event.sequence, time: Math.max(clock(), (job?.lastTime ?? 0) + 1), cursorInHash: incoming }
          if (pending.sequence !== event.sequence || pending.cursorInHash !== expectedIncoming || (pending.cursorInHash !== incoming && job?.lastTime !== pending.time))
            fail()
          await tx.set('requests', controlId, { ...row, pending, attempts: row.attempts + 1, lease, leaseUntil: clock() + 60000 })
          return { pending, job }
        })
        if (claimed.receipt)
          return response(true, 'QA_PAGE', { receipt: claimed.receipt, ...(claimed.receipt.cursorOutHash === null && { fixtureBytesUnchanged: true }), externalIo: 0 })
        const trusted = new WeakSet()
        const denyIo = () => {
          throw new Error('QA_EXTERNAL_IO_FORBIDDEN')
        }
        const objects = new Proxy({}, { get: () => denyIo })
        const store = createMediaStore({ db, environment: config.environment })
        const cleanup = createMediaCleanup({ environment: config.environment, policy, capabilities: { cleanup: false, erasureCleanup: false }, store, objects, verifyTrigger: value => trusted.has(value), stopRequested: async () => true, clock })
        const run = createScheduledRun({ media: { cleanup }, subscriptions: { drain: async () => ({}) }, mode: 'dry-run', trusted })
        const secret = hmac(['internal-worker'])
        const worker = createInternalWorker({ db, run, config: { enabled: true, internalOnlyConfirmed: true, environment: config.environment, functionName: config.functionName, triggerName, secret }, getWXContext, clock })
        const time = claimed.pending.time
        // Resume an already persisted page after a lost outer response. Never
        // replay an ambiguous claimed worker or silently skip its report.
        if (claimed.job?.lastTime !== time) {
          const authorization = createHmac('sha256', secret).update(JSON.stringify([config.environment, config.functionName, triggerName])).digest('hex')
          await worker({ Type: 'Timer', TriggerName: triggerName, Time: new Date(time).toISOString(), Message: JSON.stringify({ authorization }) }, context)
        }
        const job = await db.get('requests', workerId)
        if (job?.lastTime !== time || job.leaseUntil !== 0 || job.lastMediaReport?.reportedAt !== time || job.lastMediaReport?.mode !== 'dry-run')
          fail()
        const receipt = { sequence: event.sequence, cursorInHash: claimed.pending.cursorInHash, cursorOutHash: cursorHash(job.checkpoint.mediaCursor), report: job.lastMediaReport }
        const complete = receipt.cursorOutHash === null
        if (complete)
          await checkFixtures()
        await db.transaction(async (tx) => {
          const row = await tx.get('requests', controlId)
          if (row?.lease !== lease || row.pending?.time !== time)
            fail()
          await tx.set('requests', controlId, { ...row, pending: null, sequence: event.sequence, receipts: [...row.receipts, receipt], complete, leaseUntil: 0 })
        })
        return response(true, 'QA_PAGE', { receipt, ...(complete && { fixtureBytesUnchanged: true }), externalIo: 0 })
      }
      catch {
        return response(false, 'QA_INCOMPLETE_OR_REJECTED')
      }
    }
    let timer
    try {
      return await Promise.race([execute(), new Promise((resolve) => {
        timer = setTimeout(() => {
          stopped = true
          resolve(response(false, 'QA_DEADLINE'))
        }, 18000)
      })])
    }
    finally {
      clearTimeout(timer)
      stopped = true
    }
  }
}

module.exports = { authorizationHash, createCleanupQaHandler, fixtureRows, lifetimeMs, tables }
