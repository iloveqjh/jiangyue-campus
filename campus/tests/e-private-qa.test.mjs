/* eslint-disable test/no-import-node-test -- Isolated SDK substitute, real product API and database factory. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { createApi } = require('../cloudfunctions/communityApi/lib/api')
const { createDatabase } = require('../cloudfunctions/communityApi/lib/db')
const { createQaHandler } = require('../tools/same-env-ab/handler.cjs')
const { tables } = require('../tools/same-env-ab/namespace.cjs')

const prefix = 'qa_ab_e123456789ab_'
const token = 'a'.repeat(64)
const context = { namespace: 'synthetic-e-env', function_name: 'syntheticEPrivateQa', request_id: 'synthetic-native-request' }
const fixtureId = '_qa_private_replies_v1'

// Only the SDK boundary is simulated. Queries, transactions, createApi,
// comment-storage and privacy stages all execute the actual product modules.
function sdk() {
  const data = new Map(tables.map(name => [prefix + name, new Map()]))
  data.set('users', new Map([['protected', { _id: 'protected', body: 'synthetic-protected-data' }]]))
  const calls = []
  let queue = Promise.resolve()
  let failNext
  let after
  const field = (row, key) => key.split('.').reduce((value, part) => value?.[part], row)
  const match = (row, filter) => typeof filter === 'function' ? filter(row) : Object.entries(filter).every(([key, value]) => typeof value === 'function' ? value(field(row, key)) : field(row, key) === value)
  const predicate = callback => Object.assign(callback, { and: other => predicate(value => callback(value) && other(value)) })
  const command = {
    exists: value => predicate(item => (item !== undefined) === value),
    lt: value => predicate(item => item < value),
    gt: value => predicate(item => item > value),
    lte: value => predicate(item => item <= value),
    gte: value => predicate(item => item >= value),
    in: values => predicate(item => values.includes(item)),
    and: values => row => values.every(value => match(row, value)),
    or: values => row => values.some(value => match(row, value)),
  }
  function collection(name, transactional = false) {
    assert.ok(name.startsWith(prefix), 'no unprefixed collection may reach the SDK')
    if (!data.has(name))
      throw Object.assign(new Error('synthetic missing collection'), { code: 'DATABASE_COLLECTION_NOT_EXIST' })
    function operation(method, row, projection) {
      calls.push({ name, method, transactional, projection })
      if (failNext) {
        const error = failNext
        failNext = undefined
        throw error
      }
      after?.({ name, method, row })
    }
    function query(filter = {}, orders = [], limit = 100, projection) {
      function rows() {
        return [...data.get(name).values()].filter(row => match(row, filter)).sort((a, b) => {
          for (const [key, direction] of orders) {
            const x = field(a, key)
            const y = field(b, key)
            if (x !== y)
              return (x < y ? -1 : 1) * (direction === 'asc' ? 1 : -1)
          }
          return 0
        }).slice(0, limit)
      }
      return {
        where: value => query(value, orders, limit, projection),
        orderBy: (key, direction) => query(filter, [...orders, [key, direction]], limit, projection),
        field: value => query(filter, orders, limit, value),
        limit: value => query(filter, orders, value, projection),
        async get() {
          operation('query.get', undefined, projection)
          const selected = projection
            ? rows().map(row => Object.fromEntries(Object.entries(row).filter(([key]) => key === '_id' ? projection._id !== false : projection[key])))
            : rows()
          return { data: structuredClone(selected) }
        },
        async count() {
          operation('count')
          return { total: rows().length }
        },
        doc(id) {
          return {
            async get() {
              operation('doc.get')
              return { data: structuredClone(data.get(name).get(id) || []) }
            },
            async set({ data: value }) {
              operation('before.set')
              data.get(name).set(id, structuredClone({ ...value, _id: id }))
              after?.({ name, method: 'after.set', row: data.get(name).get(id) })
              return {}
            },
            async remove() {
              operation('remove')
              data.get(name).delete(id)
              return {}
            },
          }
        },
      }
    }
    return query()
  }
  const rawDb = {
    command,
    collection,
    runTransaction(callback) {
      calls.push({ name: `${prefix}requests`, method: 'transaction', transactional: true })
      const work = queue.then(async () => {
        const snapshot = structuredClone(data)
        try {
          return await callback({ collection: name => collection(name, true) })
        }
        catch (error) {
          data.clear()
          for (const [name, rows] of snapshot) data.set(name, rows)
          throw error
        }
      })
      queue = work.catch(() => {})
      return work
    },
  }
  return { rawDb, calls, data, fail: error => failNext = error, after: callback => after = callback }
}

function fixture(options = {}) {
  const db = sdk()
  let now = 1800000000000
  const config = { environment: context.namespace, functionName: context.function_name, prefix, tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: now + 3600000 }
  const apiFactory = (database, settings) => {
    assert.equal(settings.media, undefined)
    assert.equal(settings.subscriptions, undefined)
    assert.equal(settings.cloud, undefined)
    const api = createApi(database, settings)
    return options.intercept ? options.intercept(api) : api
  }
  const handler = createQaHandler({ rawDb: db.rawDb, createApi: apiFactory, createDatabase, config, getWXContext: options.getWXContext || (() => ({})), clock: () => now })
  return { ...db, config, handler, move: amount => now += amount, expire: () => now = config.expiresAt, call: scenario => handler({ authorization: token, scenario }, context) }
}

function assertSafe(result) {
  assert.equal(result.moderation, 'simulation')
  assert.equal(result.realWeChatOrStorageVerified, false)
  assert.doesNotMatch(JSON.stringify(result), /qa_private_[a-f\d]{18}|合成E验收|synthetic-protected-data|"openid"|"authorization"|private_comment_[a-f\d]+|accountKeys|userIds/)
}

test('E QA executes real private storage, participant/admin queries, same-time pages, report preview and bounded account erasure', async (context) => {
  const f = fixture()
  const measurements = []
  for (const scenario of ['privateSeed', 'privateRead']) {
    const before = f.calls.length
    const result = await f.call(scenario)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.ok(result.passedAssertions > 10)
    assert.ok(f.calls.length - before <= 350)
    if (scenario === 'privateRead') {
      assert.equal(result.details.sameTimePages, 4)
      assert.equal(result.details.legacyContinuationPages, 2)
    }
    measurements.push({ scenario, sdkOperations: f.calls.length - before })
    assertSafe(result)
  }
  const job = f.data.get(`${prefix}requests`).get(fixtureId)
  const projectedReads = f.calls.filter(call => call.projection)
  const visibility = { publicUserId: true, deletion: true }
  const publicProfile = { ...visibility, displayName: true, usesDefaultNickname: true, major: true, className: true, avatar: true }
  assert.ok(projectedReads.length > 0)
  assert.ok(projectedReads.some(call => call.projection.displayName === true))
  const postStatus = { _id: true, visibility: true, trash: true, authorUserId: true }
  assert.ok(projectedReads.some(call => call.name === `${prefix}posts`))
  for (const call of projectedReads) {
    if (call.name === `${prefix}posts`) {
      assert.deepEqual(call.projection, postStatus)
      continue
    }
    assert.equal(call.name, `${prefix}users`)
    assert.deepEqual(call.projection, call.projection.displayName ? publicProfile : visibility)
  }
  assert.equal(f.data.get(`${prefix}comments`).size, 1)
  assert.equal(f.data.get(`${prefix}private_comments`).size, 3)
  assert.ok([...f.data.get(`${prefix}reports`).values()].every(row => row.targetPreview === ''))
  let result
  let rounds = 0
  const beforeErasure = f.calls.length
  do {
    const before = f.calls.length
    result = await f.call('privateErasure')
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.ok(result.details.batches <= 4)
    assert.ok(f.calls.length - before <= 350)
    measurements.push({ scenario: 'privateErasure', sdkOperations: f.calls.length - before, batches: result.details.batches })
    assertSafe(result)
    if (!result.details.completed) {
      assert.equal(result.code, 'QA_PROGRESS')
      assert.equal(result.status, 'in_progress')
      assert.equal(result.details.hasMore, true)
    }
    assert.ok(++rounds < 10)
  } while (!result.details.completed)
  for (const call of f.calls.slice(beforeErasure).filter(call => call.projection))
    assert.deepEqual(call.projection, visibility)
  assert.ok(rounds > 1)
  assert.equal(f.data.get(`${prefix}users`).has(job.accountKeys[1]), false)
  assert.ok([...f.data.get(`${prefix}private_comments`).values()].every(row => row.visibility === 'deleted' && row.content === ''))
  assert.equal(f.data.get(`${prefix}posts`).get(job.postId).commentCount, 1)
  assert.equal(f.data.get(`${prefix}comments`).get(job.rootId).visibility, 'active')
  const count = f.data.get(`${prefix}users`).size
  const repeated = await f.call('privateErasure')
  assert.equal(repeated.details.completed, true)
  assert.equal(repeated.details.batches, 0)
  assert.equal(f.data.get(`${prefix}users`).size, count)
  assert.equal(f.data.get('users').get('protected').body, 'synthetic-protected-data')
  assert.ok(f.calls.every(call => call.name.startsWith(prefix)))
  let cleaned
  for (let pass = 0; pass < 6; pass++) {
    cleaned = await f.call('cleanup')
    assert.equal(cleaned.ok, true, JSON.stringify(cleaned))
    if (!cleaned.details.remaining)
      break
  }
  assert.equal(cleaned.details.remaining, 0)
  assert.equal([...f.data].filter(([name]) => name.startsWith(prefix)).reduce((sum, [, rows]) => sum + rows.size, 0), 1)
  context.diagnostic(JSON.stringify({ syntheticSdkOperations: measurements }))
})

test('completed seed reentry only validates and a partial or corrupted seed never recreates synthetic users', async () => {
  const good = fixture()
  assert.equal((await good.call('privateSeed')).ok, true)
  const before = [...good.data].map(([name, rows]) => [name, [...rows].filter(([id]) => id !== '_qa_control')])
  assert.equal((await good.call('privateSeed')).details.reentered, true)
  assert.deepEqual([...good.data].map(([name, rows]) => [name, [...rows].filter(([id]) => id !== '_qa_control')]), before)
  let activations = 0
  const partial = fixture({ intercept: real => (event, who) => {
    if (event.action === 'activateMyCommunityAccount')
      activations++
    return event.action === 'createPrivateComment' ? { ok: false, error: { code: 'INTERNAL_ERROR' } } : real(event, who)
  } })
  assert.equal((await partial.call('privateSeed')).ok, false)
  assert.equal(activations, 3)
  const rejected = await partial.call('privateSeed')
  assert.equal(rejected.ok, false)
  assert.equal(rejected.stage, 'E_SEED_INCOMPLETE_NO_REPLAY')
  assert.equal(activations, 3)
  const job = good.data.get(`${prefix}requests`).get(fixtureId)
  job.scope = 'wrong-scope'
  assert.equal((await good.call('privateRead')).stage, 'E_FIXTURE_SCOPE')
})

test('forged identity, custom inputs, missing tables, permission failures and writes cannot become E QA passes', async () => {
  for (const event of [{ authorization: token, scenario: 'privateSeed', actor: 'chosen-user' }, { authorization: token, scenario: 'privateRead', params: {} }, { authorization: 'b'.repeat(64), scenario: 'privateSeed' }]) {
    const f = fixture()
    assert.equal((await f.handler(event, context)).ok, false)
    assert.equal(f.calls.length, 0)
  }
  const identity = fixture({ getWXContext: () => ({ OPENID: 'synthetic-client' }) })
  assert.equal((await identity.call('privateSeed')).ok, false)
  assert.equal(identity.calls.length, 0)
  const missing = fixture()
  missing.data.delete(`${prefix}private_comments`)
  assert.equal((await missing.call('privateSeed')).ok, false)
  for (const code of ['DATABASE_PERMISSION_DENIED', 'NETWORK_ERROR']) {
    const f = fixture()
    f.fail(Object.assign(new Error('synthetic-secret'), { code }))
    const result = await f.call('privateSeed')
    assert.equal(result.ok, false)
    assert.doesNotMatch(JSON.stringify(result), /synthetic-secret/)
  }
})

test('incomplete or falsely successful erasure cannot bypass raw private/request/notification verification', async () => {
  const stalled = fixture({ intercept: real => (event, who) => event.action === 'processOwnDataDeletion' ? { ok: true, data: { status: 'deleting', hasMore: true } } : real(event, who) })
  for (const scenario of ['privateSeed', 'privateRead']) assert.equal((await stalled.call(scenario)).ok, true)
  const progress = await stalled.call('privateErasure')
  assert.equal(progress.code, 'QA_PROGRESS')
  assert.equal(progress.details.completed, false)
  const forged = fixture({ intercept: real => (event, who) => event.action === 'processOwnDataDeletion' ? { ok: true, data: { status: 'absent', hasMore: false } } : real(event, who) })
  for (const scenario of ['privateSeed', 'privateRead']) assert.equal((await forged.call(scenario)).ok, true)
  const invalid = await forged.call('privateErasure')
  assert.equal(invalid.ok, false)
  assert.equal(invalid.stage, 'E_ERASURE_ACCOUNT_REMOVED')
})

test('unknown deletion-start outcome is observed on the next explicit call without repeating the start or seed', async () => {
  let starts = 0
  const f = fixture({ intercept: real => async (event, who) => {
    const result = await real(event, who)
    if (event.action === 'startOwnDataDeletion') {
      starts++
      return { ok: false, error: { code: 'INTERNAL_ERROR' } }
    }
    return result
  } })
  for (const scenario of ['privateSeed', 'privateRead']) assert.equal((await f.call(scenario)).ok, true)
  assert.equal((await f.call('privateErasure')).ok, false)
  const next = await f.call('privateErasure')
  assert.equal(next.code, 'QA_PROGRESS')
  assert.equal(starts, 1)
  assert.equal((await f.call('privateSeed')).ok, false)
})

test('mid-operation expiry and expiry after the final committed fixture write never return a pass', async () => {
  const expired = fixture()
  expired.expire()
  assert.equal((await expired.call('privateSeed')).ok, false)
  assert.equal(expired.calls.length, 0)
  const middle = fixture()
  middle.after(({ name, method }) => {
    if (name === `${prefix}posts` && method === 'after.set')
      middle.expire()
  })
  const stopped = await middle.call('privateSeed')
  assert.equal(stopped.ok, false)
  // createApi can sanitize an internal deadline before the fixed QA caller
  // receives it; neither failure may be presented as a completed acceptance.
  assert.ok(['QA_DEADLINE', 'QA_BUSINESS_REJECTED'].includes(stopped.code))
  assert.equal(middle.data.get(`${prefix}private_comments`).size, 0)
  const final = fixture()
  final.after(({ name, method, row }) => {
    if (name === `${prefix}requests` && method === 'after.set' && row._id === fixtureId && row.phase === 'seeded')
      final.expire()
  })
  const late = await final.call('privateSeed')
  assert.equal(late.ok, false)
  assert.equal(late.code, 'QA_DEADLINE')
  assert.equal(final.data.get(`${prefix}requests`).get(fixtureId).phase, 'seeded', 'already committed state is not claimed rolled back')
})
