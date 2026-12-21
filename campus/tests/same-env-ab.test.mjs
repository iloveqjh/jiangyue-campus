/* eslint-disable test/no-import-node-test -- Existing Node runner; isolated SDK substitute, never cloud I/O. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { createApi } = require('../cloudfunctions/communityApi/lib/api')
const { createDatabase } = require('../cloudfunctions/communityApi/lib/db')
const { createQaHandler } = require('../tools/same-env-ab/handler.cjs')
const { isolate, tables } = require('../tools/same-env-ab/namespace.cjs')

const prefix = 'qa_ab_123456789abc_'
const token = 'a'.repeat(64)
const context = { namespace: 'synthetic-env', function_name: 'qa-ab-test', request_id: 'synthetic-request' }

function sdk() {
  const data = new Map(tables.map(name => [`${prefix}${name}`, new Map()]))
  data.set('users', new Map([['protected', { _id: 'protected', content: 'synthetic-protected-record' }]]))
  const calls = []
  let queue = Promise.resolve()
  let failNext
  const field = (row, key) => key.split('.').reduce((value, part) => value?.[part], row)
  const match = (row, filter) => typeof filter === 'function' ? filter(row) : Object.entries(filter).every(([key, value]) => typeof value === 'function' ? value(field(row, key)) : field(row, key) === value)
  const predicate = fn => Object.assign(fn, { and: other => predicate(value => fn(value) && other(value)) })
  const command = {
    lt: value => predicate(item => item < value),
    gt: value => predicate(item => item > value),
    lte: value => predicate(item => item <= value),
    gte: value => predicate(item => item >= value),
    in: values => predicate(item => values.includes(item)),
    and: values => row => values.every(value => match(row, value)),
    or: values => row => values.some(value => match(row, value)),
  }
  function collection(name, transactional = false) {
    assert.ok(name.startsWith(prefix), 'an SDK call must never reach any unprefixed or old QA table')
    if (!data.has(name))
      throw Object.assign(new Error('synthetic missing collection'), { code: 'DATABASE_COLLECTION_NOT_EXIST' })
    function operation(method) {
      calls.push({ name, method, transactional })
      if (failNext) {
        const error = failNext
        failNext = undefined
        throw error
      }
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
          operation('query.get')
          const includeByDefault = projection && !Object.values(projection).includes(true)
          const selected = projection
            ? rows().map(row => Object.fromEntries(Object.entries(row).filter(([key]) => projection[key] ?? (key === '_id' || includeByDefault))))
            : rows()
          return { data: structuredClone(selected) }
        },
        async count() {
          operation('count')
          return { total: rows().length }
        },
        async update({ data: changes }) {
          operation('update')
          for (const row of rows()) data.get(name).set(row._id, { ...row, ...changes })
          return { stats: { updated: rows().length } }
        },
        doc(id) {
          return {
            async get() {
              operation('doc.get')
              return { data: structuredClone(data.get(name).get(id) || []) }
            },
            async set({ data: value }) {
              operation('set')
              data.get(name).set(id, structuredClone({ ...value, _id: id }))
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
  return { rawDb, data, calls, fail: error => (failNext = error) }
}

function fixture(overrides = {}) {
  const db = sdk()
  let now = 1800000000000
  const config = { environment: context.namespace, functionName: context.function_name, prefix, tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: now + 3600000, ...overrides.config }
  const handler = createQaHandler({ rawDb: db.rawDb, createApi: overrides.createApi || createApi, createDatabase, config, clock: () => now, getWXContext: overrides.getWXContext || (() => ({})) })
  return { ...db, handler, config, move: value => (now += value), call: scenario => handler({ authorization: token, scenario }, context) }
}

test('QA namespace covers top-level and transaction collections and refuses unknown tables before SDK access', async () => {
  const f = sdk()
  const isolated = isolate(f.rawDb, prefix, () => {})
  await isolated.collection('requests').doc('synthetic').set({ data: { value: 1 } })
  await isolated.runTransaction(async tx => tx.collection('requests').doc('synthetic').set({ data: { value: 2 } }))
  assert.throws(() => isolated.collection('outside'), /QA_TABLE_FORBIDDEN/)
  await assert.rejects(isolated.runTransaction(tx => tx.collection('outside')), /QA_TABLE_FORBIDDEN/)
  assert.ok(f.calls.some(call => call.transactional))
  assert.ok(f.calls.every(call => call.name.startsWith(prefix)))
  assert.equal(f.data.get('users').get('protected').content, 'synthetic-protected-record')
  assert.equal(f.data.get(`${prefix}requests`).get('synthetic')._qaRun, prefix)
  const selected = await isolated.collection('requests').where({ value: 2 }).field({ value: true }).limit(1).get()
  assert.deepEqual(selected.data, [{ value: 2, _id: 'synthetic' }])
})

test('wrong context, client identity, unknown fields, bad token and expired setup fail before database access', async () => {
  for (const [event, ctx, setup] of [
    [{ authorization: token, scenario: 'health' }, { ...context, namespace: 'production' }, {}],
    [{ authorization: token, scenario: 'health' }, context, { getWXContext: () => ({ OPENID: 'synthetic-user' }) }],
    [{ authorization: token, scenario: 'arbitraryCRUD' }, context, {}],
    [{ authorization: token, scenario: 'health', collection: 'users' }, context, {}],
    [{ authorization: 'b'.repeat(64), scenario: 'health' }, context, {}],
    [{ authorization: token, scenario: 'health' }, context, { config: { expiresAt: 1800000000000 + 86400001 } }],
  ]) {
    const f = fixture(setup)
    const result = await f.handler(event, ctx)
    assert.equal(result.ok, false)
    assert.equal(f.calls.length, 0)
    assert.equal(JSON.stringify(result).includes(token), false)
  }
  const f = fixture()
  f.move(3600001)
  assert.equal((await f.call('health')).code, 'QA_DISABLED_OR_EXPIRED')
  assert.equal(f.calls.length, 0)
})

test('real API database, frozen feed lifecycle and revoked read scenarios pass only inside the new namespace', async () => {
  const f = fixture()
  for (const scenario of ['health', 'database', 'feedLifecycle', 'feedLifecycle', 'copyRevocation']) {
    const result = await f.call(scenario)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.ok(result.passedAssertions > 0)
    assert.equal(result.moderation, 'simulation')
    assert.equal(result.realWeChatOrStorageVerified, false)
    assert.doesNotMatch(JSON.stringify(result), /合成校园验收内容|synthetic-protected-record|"openid"|"authorization"/)
  }
  assert.ok(f.calls.every(call => call.name.startsWith(prefix)))
  assert.equal(f.data.get('users').get('protected').content, 'synthetic-protected-record')
  for (let i = 0; i < 15; i++) {
    const result = await f.call('cleanup')
    assert.equal(result.ok, true, JSON.stringify(result))
    if (!result.details.remaining)
      break
    assert.notEqual(i, 14, 'bounded cleanup must make progress')
  }
  assert.equal([...f.data].filter(([name]) => name.startsWith(prefix)).reduce((sum, [, rows]) => sum + rows.size, 0), 1, 'only the own control row is retained')
})

test('real task selection, consent, contact revocation and stale share replay stay inside the namespace', async () => {
  const f = fixture()
  for (let run = 0; run < 2; run++) {
    const result = await f.call('taskContacts')
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.status, 'passed')
    assert.equal(result.details.revocationVerified, true)
    assert.equal(result.details.replayVerified, true)
    assert.equal(result.details.clipboardDeviceVerified, false)
    assert.doesNotMatch(JSON.stringify(result), /合成校园任务验收|申请说明|"openid"|"authorization"|qa_[a-f\d]{18}/)
  }
  assert.ok([...f.data.get(`${prefix}task_contacts`).values()].every(row => row.revoked === true && row.value === ''))
  assert.ok(f.calls.every(call => call.name.startsWith(prefix)))
  assert.equal(f.data.get('users').get('protected').content, 'synthetic-protected-record')
})

test('account erasure reports bounded progress and proves final removal only after all real API stages finish', async () => {
  const f = fixture()
  assert.equal((await f.call('feedLifecycle')).ok, true)
  let result
  let rounds = 0
  do {
    const before = f.calls.length
    result = await f.call('accountErasure')
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.ok(result.details.batches <= 4)
    assert.ok(f.calls.length - before <= 350, 'each invocation must remain bounded')
    assert.equal(result.details.mediaAndSubscriptionsVerified, false)
    assert.doesNotMatch(JSON.stringify(result), /qa_erasure_|targetUserId|targetAccountKey|postId|"openid"|"authorization"/)
    if (!result.details.completed) {
      assert.equal(result.code, 'QA_PROGRESS')
      assert.equal(result.status, 'in_progress')
      assert.equal(result.details.hasMore, true)
      assert.equal(f.data.get(`${prefix}requests`).get('_qa_account_erasure').completed, false)
    }
    assert.ok(++rounds < 12, 'small synthetic workflow must finish within the configured run limit')
  } while (!result.details.completed)
  assert.ok(rounds > 1)
  assert.equal(result.code, 'QA_PASS')
  assert.equal(result.status, 'passed')
  const job = f.data.get(`${prefix}requests`).get('_qa_account_erasure')
  assert.equal(f.data.get(`${prefix}users`).has(job.targetAccountKey), false)
  assert.equal(f.data.get(`${prefix}posts`).get(job.postId).content, '')
  assert.equal(f.data.get(`${prefix}comments`).get(job.commentId).content, '')
  assert.equal(f.data.get(`${prefix}posts`).get(job.retainedPostId).content, '合成验收中应保留的其他作者内容')
  const userCount = f.data.get(`${prefix}users`).size
  const replay = await f.call('accountErasure')
  assert.equal(replay.ok, true, JSON.stringify(replay))
  assert.equal(replay.details.completed, true)
  assert.equal(replay.details.batches, 0)
  assert.equal(f.data.get(`${prefix}users`).size, userCount, 'completed replay must not recreate a deleted account')
  assert.ok(f.calls.every(call => call.name.startsWith(prefix)))
  assert.equal(f.data.get('users').get('protected').content, 'synthetic-protected-record')
})

test('task rejection and unfinished or falsified deletion evidence cannot become a passing acceptance', async () => {
  const rejected = fixture({ createApi(db, options) {
    const real = createApi(db, options)
    assert.equal(options.media, undefined)
    assert.equal(options.subscriptions, undefined)
    return (event, who) => event.action === 'mutateTask' && event.input.action === 'revoke_contact'
      ? { ok: false, error: { code: 'CONFLICT', message: 'synthetic-private-value' } }
      : real(event, who)
  } })
  const taskResult = await rejected.call('taskContacts')
  assert.equal(taskResult.ok, false)
  assert.equal(taskResult.code, 'QA_BUSINESS_REJECTED')
  assert.equal(taskResult.businessCode, 'CONFLICT')
  assert.doesNotMatch(JSON.stringify(taskResult), /synthetic-private-value/)
  const stalled = fixture({ createApi(db, options) {
    const real = createApi(db, options)
    return (event, who) => event.action === 'processOwnDataDeletion'
      ? { ok: true, data: { status: 'deleting', hasMore: true } }
      : real(event, who)
  } })
  const pending = await stalled.call('accountErasure')
  assert.equal(pending.ok, true)
  assert.equal(pending.status, 'in_progress')
  assert.equal(pending.details.completed, false)
  const forged = fixture({ createApi(db, options) {
    const real = createApi(db, options)
    return (event, who) => event.action === 'processOwnDataDeletion'
      ? { ok: true, data: { status: 'absent', hasMore: false } }
      : real(event, who)
  } })
  const falseCompletion = await forged.call('accountErasure')
  assert.equal(falseCompletion.ok, false)
  assert.equal(falseCompletion.stage, 'ERASURE_ACCOUNT_REMOVED')
  assert.equal(falseCompletion.code, 'QA_ASSERTION_FAILED')
})

test('lost deletion-start response resumes the same synthetic job without re-enrolling or claiming completion', async () => {
  let dropOnce = true
  const f = fixture({ createApi(db, options) {
    const real = createApi(db, options)
    return async (event, who) => {
      const result = await real(event, who)
      if (event.action === 'startOwnDataDeletion' && result.ok && dropOnce) {
        dropOnce = false
        return { ok: false, error: { code: 'INTERNAL_ERROR', message: 'synthetic-lost-response' } }
      }
      return result
    }
  } })
  const lost = await f.call('accountErasure')
  assert.equal(lost.ok, false)
  assert.equal(lost.code, 'QA_BUSINESS_REJECTED')
  const originalJob = f.data.get(`${prefix}requests`).get('_qa_account_erasure')
  assert.equal(f.data.get(`${prefix}users`).get(originalJob.targetAccountKey).deletion.stage, 0)
  assert.equal(originalJob.started, false)
  let result
  for (let round = 0; round < 10; round++) {
    result = await f.call('accountErasure')
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(f.data.get(`${prefix}requests`).get('_qa_account_erasure').postId, originalJob.postId)
    if (result.details.completed)
      break
  }
  assert.equal(result.details.completed, true)
  assert.equal(f.data.get(`${prefix}users`).has(originalJob.targetAccountKey), false)
  assert.doesNotMatch(JSON.stringify(result), /synthetic-lost-response|targetAccountKey/)
  for (let pass = 0; pass < 12; pass++) {
    const cleaned = await f.call('cleanup')
    assert.equal(cleaned.ok, true, JSON.stringify(cleaned))
    if (cleaned.details.remaining === 0)
      break
  }
  assert.equal([...f.data].filter(([name]) => name.startsWith(prefix)).reduce((sum, [, rows]) => sum + rows.size, 0), 1)
  assert.equal(f.data.get('users').get('protected').content, 'synthetic-protected-record')
})

test('pre-existing unknown namespace data is refused and cleanup never deletes an unowned row', async () => {
  const occupied = fixture()
  occupied.data.get(`${prefix}posts`).set('unknown', { _id: 'unknown', content: 'synthetic-private-marker' })
  assert.equal((await occupied.call('health')).ok, false)
  assert.equal(occupied.data.get(`${prefix}posts`).has('unknown'), true)
  const f = fixture()
  assert.equal((await f.call('health')).ok, true)
  f.data.get(`${prefix}posts`).set('unknown', { _id: 'unknown', content: 'synthetic-private-marker' })
  const result = await f.call('cleanup')
  assert.equal(result.ok, false)
  assert.equal(result.stage, 'CLEANUP_OWNERSHIP')
  assert.equal(f.data.get(`${prefix}posts`).has('unknown'), true)
  assert.equal(JSON.stringify(result).includes('synthetic-private-marker'), false)
})

test('database exceptions are summarized without raw messages, identity, stack or credentials', async () => {
  const f = fixture()
  f.fail(Object.assign(new Error('synthetic-secret-contact-and-signed-url'), { code: 'PRIVATE_ERROR_CONTENT' }))
  const result = await f.call('health')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'QA_DATABASE_ERROR')
  assert.doesNotMatch(JSON.stringify(result), /synthetic-secret|PRIVATE_ERROR_CONTENT|stack|signed-url/)
})

test('persisted busy lease and run ceiling are respected without overwriting another invocation', async () => {
  const f = fixture()
  assert.equal((await f.call('health')).ok, true)
  const table = f.data.get(`${prefix}requests`)
  const prior = table.get('_qa_control')
  table.set('_qa_control', { ...prior, lease: 'synthetic-other-lease', leaseUntil: 1800000000000 + 60000 })
  assert.equal((await f.call('health')).code, 'QA_BUSY')
  assert.equal(f.data.get(`${prefix}requests`).get('_qa_control').lease, 'synthetic-other-lease')
  f.data.get(`${prefix}requests`).set('_qa_control', { ...prior, runs: 20 })
  assert.equal((await f.call('database')).code, 'QA_RUN_LIMIT')
  assert.equal(f.data.get(`${prefix}requests`).size, 1)
})

test('a crossed invocation deadline refuses the first SDK request instead of beginning later writes', async () => {
  const f = sdk()
  let calls = 0
  const start = 1800000000000
  const handler = createQaHandler({ rawDb: f.rawDb, createApi, createDatabase, getWXContext: () => ({}), clock: () => start + (calls++ < 3 ? 0 : 19001), config: { environment: context.namespace, functionName: context.function_name, prefix, tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: start + 3600000 } })
  const result = await handler({ authorization: token, scenario: 'database' }, context)
  assert.equal(result.code, 'QA_DEADLINE')
  assert.equal(f.calls.length, 0)
})
