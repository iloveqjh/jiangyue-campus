const assert = require('node:assert/strict')
const { createHmac } = require('node:crypto')
const { test } = require('node:test')
const { createInternalWorker } = require('../lib/platform/worker')
const { memoryDb } = require('../test-support/memory-db')

const time = Date.parse('2026-11-08T05:00:00Z')
const config = { environment: 'synthetic-env', functionName: 'synthetic-worker', triggerName: 'synthetic-timer', secret: 'synthetic-worker-key-never-use-in-production', enabled: true, internalOnlyConfirmed: true }
const context = { namespace: config.environment, function_name: config.functionName, request_id: 'synthetic-runtime-id' }
const event = { Type: 'Timer', TriggerName: config.triggerName, Time: new Date(time).toISOString(), Message: JSON.stringify({ authorization: createHmac('sha256', config.secret).update(JSON.stringify([config.environment, config.functionName, config.triggerName])).digest('hex') }) }

test('internal worker authenticates, consumes a tick once and bounds replay state', async () => {
  const db = memoryDb()
  let calls = 0
  const handler = createInternalWorker({ db, config, clock: () => time, run: async () => calls++ })
  assert.deepEqual(await handler(event, context), { status: 'completed' })
  assert.deepEqual(await handler(event, context), { status: 'duplicate' })
  assert.equal(calls, 1)
  assert.equal((await db.scan('requests')).length, 1)
})

test('forged timer JSON, nested fake context, wrong job, stale time and disabled setup never run', async () => {
  let calls = 0
  for (const [input, native, changes, wx] of [
    [{ ...event, Message: '{}' }, context, {}, {}],
    [{ ...event, context }, {}, {}, {}],
    [event, { ...context, namespace: 'other' }, {}, {}],
    [event, { ...context, function_name: 'communityApi' }, {}, {}],
    [{ ...event, Time: new Date(time - 300001).toISOString() }, context, {}, {}],
    [{ ...event, Time: new Date(time + 30001).toISOString() }, context, {}, {}],
    [{ ...event, TriggerName: 'other' }, context, {}, {}],
    [event, context, {}, { OPENID: 'synthetic-user' }],
    [event, context, {}, { SOURCE: 'wx_client,scf' }],
    [event, context, {}, { FROM_APPID: 'synthetic-app' }],
    [event, context, { internalOnlyConfirmed: false }, {}],
    [event, context, { enabled: false }, {}],
  ]) {
    const handler = createInternalWorker({ db: memoryDb(), config: { ...config, ...changes }, clock: () => time, getWXContext: () => wx, run: async () => calls++ })
    await assert.rejects(handler(input, native), error => ['FORBIDDEN', 'WORKER_DISABLED'].includes(error.code))
  }
  assert.equal(calls, 0)
})

test('worker crash does not replay same tick and a later tick can progress', async () => {
  let calls = 0
  let now = time
  const handler = createInternalWorker({ db: memoryDb(), config, clock: () => now, run: async () => {
    if (++calls === 1)
      throw new Error('synthetic worker crash')
  } })
  await assert.rejects(handler(event, context))
  assert.deepEqual(await handler(event, context), { status: 'duplicate' })
  now += 120000
  assert.deepEqual(await handler({ ...event, Time: new Date(now).toISOString() }, context), { status: 'completed' })
  assert.equal(calls, 2)
})

test('worker checkpoint advances across pages and a concurrent newer tick cannot overlap', async () => {
  let now = time
  let release
  let started
  const ready = new Promise(resolve => started = resolve)
  const db = memoryDb()
  const handler = createInternalWorker({ db, config, clock: () => now, run: async (checkpoint) => {
    if (!checkpoint.mediaCursor) {
      await new Promise((resolve) => {
        release = resolve
        started()
      })
    }
    return { mediaCursor: checkpoint.mediaCursor ? undefined : 'next-asset' }
  } })
  const pending = handler(event, context)
  await ready
  now += 60000
  assert.deepEqual(await handler({ ...event, Time: new Date(now).toISOString() }, context), { status: 'busy' })
  release()
  await pending
  assert.equal((await db.scan('requests'))[0].checkpoint.mediaCursor, 'next-asset')
  assert.deepEqual(await handler({ ...event, Time: new Date(now).toISOString() }, context), { status: 'completed' })
  assert.deepEqual((await db.scan('requests'))[0].checkpoint, {})
})

test('media errors do not block subscriptions and exhausted pages restart the next sweep', async () => {
  const { createScheduledRun } = require('../lib/platform/scheduled')
  let sends = 0
  let cursor
  const run = createScheduledRun({ trusted: new WeakSet(), mode: 'dry-run', subscriptions: { drain: async () => sends++ }, media: { cleanup: { run: async (input) => {
    cursor = input.after
    throw new Error('synthetic inventory unavailable')
  } } } })
  assert.deepEqual(await run({ mediaCursor: 'prior' }), { mediaCursor: 'prior', mediaReport: { scope: 'page', mode: 'dry-run', status: 'retry', counts: {}, outcomes: {}, hasMore: true, stopped: false } })
  assert.equal(cursor, 'prior')
  assert.equal(sends, 1)
})

test('worker cleanup batching is opt-in, capped, and does not enlarge inventory pages', async () => {
  const { createScheduledRun } = require('../lib/platform/scheduled')
  const limits = []
  const cleanup = {
    async run(input) {
      limits.push(input.limit)
      return { counts: {} }
    },
    async auditInventory(input) {
      limits.push(input.limit)
      return { counts: {} }
    },
  }
  async function tick(cleanupBatchSize, batchSize, mode = 'dry-run') {
    const run = createScheduledRun({
      trusted: new WeakSet(),
      mode,
      cleanupBatchSize,
      subscriptions: { drain: async () => ({}) },
      media: { cleanup, policy: { batchSize } },
    })
    assert.equal((await run()).mediaReport.status, 'completed')
  }
  await tick(undefined, 4)
  await tick('', 4)
  await tick('0', 4)
  await tick('2.5', 4)
  await tick('9007199254740992', 4)
  await tick('3', undefined)
  await tick('3', 4, 'erasure-apply')
  await tick('6', 4, 'apply')
  await tick('20', 100)
  await tick('4', 4, 'inventory')
  assert.deepEqual(limits, [1, 1, 1, 1, 1, 1, 3, 4, 10, 1])
})

test('an Outbox query failure preserves completed media checkpoints across actual authenticated ticks', async () => {
  const { createScheduledRun } = require('../lib/platform/scheduled')
  const db = memoryDb()
  const after = []
  const reports = []
  let now = time
  const run = createScheduledRun({ trusted: new WeakSet(), mode: 'dry-run', report: value => reports.push(value), subscriptions: { drain: async () => {
    throw new Error('synthetic Outbox query outage')
  } }, media: { cleanup: { run: async (input) => {
    after.push(input.after ?? null)
    return { counts: { retained: 1 }, nextCursor: input.after ? undefined : 'second-asset' }
  } } } })
  const handler = createInternalWorker({ db, config, clock: () => now, run })
  assert.deepEqual(await handler(event, context), { status: 'completed', mediaReport: { scope: 'page', mode: 'dry-run', status: 'completed', counts: { retained: 1 }, outcomes: {}, hasMore: true, stopped: false, reportedAt: now } })
  now += 120001
  assert.deepEqual(await handler({ ...event, Time: new Date(now).toISOString() }, context), { status: 'completed', mediaReport: { scope: 'page', mode: 'dry-run', status: 'completed', counts: { retained: 1 }, outcomes: {}, hasMore: false, stopped: false, reportedAt: now } })
  assert.deepEqual(after, [null, 'second-asset'])
  assert.deepEqual((await db.scan('requests'))[0].checkpoint, {})
  assert.equal(reports.length, 2)
  assert.ok(reports.every(row => row.subscriptions === 'retry'))
})

test('worker keeps erasure dry-run, apply and ordinary cursors separate across authenticated ticks', async () => {
  const { createScheduledRun } = require('../lib/platform/scheduled')
  const db = memoryDb()
  let now = time
  const visited = []
  async function tick(mode) {
    const trusted = new WeakSet()
    const run = createScheduledRun({
      trusted,
      mode,
      subscriptions: { drain: async () => ({}) },
      media: { cleanup: { run: async (input) => {
        assert.equal(trusted.has(input.trigger), true)
        visited.push([mode, input.dryRun, input.erasureOnly, input.after])
        return { counts: { erasure_unverified: 1 }, outcomes: { done: 1 }, nextCursor: input.after ? undefined : 'next-asset' }
      } } },
    })
    const handler = createInternalWorker({ db, config, clock: () => now, run })
    const result = await handler({ ...event, Time: new Date(now).toISOString() }, context)
    now += 120001
    return result.mediaReport
  }
  assert.deepEqual((await tick('dry-run')).outcomes, {})
  const dry = await tick('erasure-dry-run')
  assert.equal(dry.status, 'attention')
  assert.deepEqual(dry.outcomes, {})
  const apply = await tick('erasure-apply')
  assert.deepEqual(apply.outcomes, { done: 1 })
  assert.equal((await tick('erasure-dry-run')).hasMore, false)
  assert.equal((await tick('erasure-apply')).hasMore, false)
  assert.deepEqual(visited, [
    ['dry-run', true, false, undefined],
    ['erasure-dry-run', true, true, undefined],
    ['erasure-apply', false, true, undefined],
    ['erasure-dry-run', true, true, 'next-asset'],
    ['erasure-apply', false, true, 'next-asset'],
  ])
  assert.deepEqual((await db.scan('requests'))[0].checkpoint, { mediaCursor: 'next-asset' })
})

test('subscription error outcomes are reported as bounded aggregates without identities or payloads', async () => {
  const { createScheduledRun } = require('../lib/platform/scheduled')
  const reports = []
  const run = createScheduledRun({ trusted: new WeakSet(), mode: 'off', report: value => reports.push(value), media: {}, subscriptions: { drain: async () => ({ accepted: 1, uncertain: 2, error: 1, failed: 1, recipient: 'synthetic-private-recipient', payload: { text: 'synthetic-private-content' } }) } })
  await run()
  assert.deepEqual(reports, [{ media: 'disabled', subscriptions: 'attention', subscriptionCounts: { accepted: 1, uncertain: 2, failed: 1, error: 1 } }])
})

test('authenticated dry-run retains a bounded page report without cursors or private payloads', async () => {
  const { createScheduledRun } = require('../lib/platform/scheduled')
  const db = memoryDb()
  const reports = []
  let calls = 0
  const run = createScheduledRun({ trusted: new WeakSet(), mode: 'dry-run', report: value => reports.push(value), subscriptions: { drain: async () => ({}) }, media: { cleanup: { run: async (input) => {
    calls++
    assert.equal(input.dryRun, true)
    return { policyVersion: 'synthetic-private-policy', dryRun: true, counts: { expired: 1, hold: 2, reference: 1001, error: 0, privateUser: 'synthetic-private-user' }, outcomes: {}, stopped: false, nextCursor: 'synthetic-private-cursor', assetId: 'synthetic-private-asset' }
  } } } })
  const handler = createInternalWorker({ db, config, clock: () => time, run })
  const expected = { scope: 'page', mode: 'dry-run', status: 'completed', counts: { hold: 2, reference: 1000, expired: 1 }, outcomes: {}, hasMore: true, stopped: false, policyVersionHash: require('../lib/validation').hash('synthetic-private-policy') }
  assert.deepEqual(await handler(event, context), { status: 'completed', mediaReport: { ...expected, reportedAt: time } })
  const rows = await db.scan('requests')
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].lastMediaReport, { ...expected, reportedAt: time })
  assert.deepEqual(rows[0].checkpoint, { mediaCursor: 'synthetic-private-cursor' })
  assert.deepEqual(reports[0].mediaReport, expected)
  assert.equal(JSON.stringify(rows[0].lastMediaReport).includes('synthetic-private'), false)
  assert.deepEqual(await handler(event, context), { status: 'duplicate' })
  assert.equal(calls, 1)
})

test('inventory reports expose only fixed counters and continuation flags, including errors', async () => {
  const { createScheduledRun } = require('../lib/platform/scheduled')
  const reports = []
  const run = createScheduledRun({ trusted: new WeakSet(), mode: 'inventory', report: value => reports.push(value), subscriptions: { drain: async () => ({}) }, media: { cleanup: { auditInventory: async () => ({ counts: { unregistered: 1, missing: 1001, assetId: 9 }, assetCursor: 'private-asset-cursor', objectCursor: undefined }) } } })
  const result = await run()
  const expected = { scope: 'page', mode: 'inventory', status: 'attention', counts: { unregistered: 1, missing: 1000 }, outcomes: {}, hasMoreAssets: true, hasMoreObjects: false }
  assert.deepEqual(result.mediaReport, expected)
  assert.deepEqual(reports[0].mediaReport, expected)
  assert.equal(JSON.stringify(result.mediaReport).includes('cursor'), false)
  const failure = createScheduledRun({ trusted: new WeakSet(), mode: 'dry-run', subscriptions: { drain: async () => ({}) }, media: { cleanup: { run: async () => {
    throw new Error('private storage failure')
  } } } })
  assert.deepEqual((await failure()).mediaReport, { scope: 'page', mode: 'dry-run', status: 'retry', counts: {}, outcomes: {}, hasMore: false, stopped: false })
})

test('apply reports retain only bounded deletion outcomes and invalid reports never enter durable state', async () => {
  const { createScheduledRun } = require('../lib/platform/scheduled')
  const run = createScheduledRun({ trusted: new WeakSet(), mode: 'apply', subscriptions: { drain: async () => ({}) }, media: { cleanup: { run: async () => ({ counts: { expired: 1 }, outcomes: { done: 1, retry: 1001, blocked: 2, lease_lost: 3, privateObject: 8 }, stopped: true }) } } })
  assert.deepEqual((await run()).mediaReport, { scope: 'page', mode: 'apply', status: 'attention', counts: { expired: 1 }, outcomes: { done: 1, blocked: 2, retry: 1000, lease_lost: 3 }, hasMore: false, stopped: true })
  for (const mediaReport of [null, { mode: 'private', status: 'completed' }, { mode: 'dry-run', status: 'private' }]) {
    const db = memoryDb()
    const handler = createInternalWorker({ db, config, clock: () => time, run: async () => ({ mediaReport }) })
    assert.deepEqual(await handler(event, context), { status: 'completed' })
    assert.equal((await db.scan('requests'))[0].lastMediaReport, undefined)
  }
})

test('lost or malformed media results report retry without advancing cursors or reusing successful data', async () => {
  const { createScheduledRun } = require('../lib/platform/scheduled')
  for (const result of [undefined, {}, { counts: [] }, { counts: { expired: -1 } }, { counts: { error: Number.NaN } }, { counts: {}, nextCursor: 'x'.repeat(4097) }, { counts: {}, dryRun: false }, { counts: {}, stopped: 'private' }]) {
    const run = createScheduledRun({ trusted: new WeakSet(), mode: 'dry-run', subscriptions: { drain: async () => ({}) }, media: { cleanup: { run: async () => result } } })
    const value = await run({ mediaCursor: 'prior', mediaReport: { mode: 'dry-run', status: 'completed', counts: { expired: 9 } } })
    assert.equal(value.mediaCursor, 'prior')
    assert.deepEqual(value.mediaReport, { scope: 'page', mode: 'dry-run', status: 'retry', counts: {}, outcomes: {}, hasMore: true, stopped: false })
  }
  for (const result of [undefined, {}, { counts: { missing: Number.POSITIVE_INFINITY } }, { counts: {}, assetCursor: null }]) {
    const run = createScheduledRun({ trusted: new WeakSet(), mode: 'inventory', subscriptions: { drain: async () => ({}) }, media: { cleanup: { auditInventory: async () => result } } })
    const value = await run({ inventoryAssetCursor: 'prior-asset', inventoryObjectCursor: 'prior-object' })
    assert.equal(value.inventoryAssetCursor, 'prior-asset')
    assert.equal(value.inventoryObjectCursor, 'prior-object')
    assert.equal(value.mediaReport.status, 'retry')
    assert.deepEqual(value.mediaReport.counts, {})
    assert.equal(value.mediaReport.policyVersionHash, undefined)
  }
})

test('policy fingerprints follow only supplied valid versions and never expose raw policy text', async () => {
  const { createScheduledRun } = require('../lib/platform/scheduled')
  const { hash } = require('../lib/validation')
  let policyVersion
  const run = createScheduledRun({ trusted: new WeakSet(), mode: 'dry-run', subscriptions: { drain: async () => ({}) }, media: { cleanup: { run: async () => ({ policyVersion, counts: { retained: 1 } }) } } })
  for (policyVersion of [undefined, 'invalid version', 'x'.repeat(129)])
    assert.equal((await run()).mediaReport.policyVersionHash, undefined)
  const reports = []
  for (policyVersion of ['synthetic-policy-a', 'synthetic-policy-b']) {
    const { mediaReport } = await run()
    assert.equal(mediaReport.policyVersionHash, hash(policyVersion))
    assert.equal(JSON.stringify(mediaReport).includes(policyVersion), false)
    reports.push(mediaReport)
  }
  assert.notEqual(reports[0].policyVersionHash, reports[1].policyVersionHash)
})

test('a crashed later tick preserves the last completed report and newer leases fence stale reports', async () => {
  const db = memoryDb()
  let now = time
  let release
  let began
  let count = 0
  const ready = new Promise(resolve => began = resolve)
  const handler = createInternalWorker({ db, config, clock: () => now, run: async () => {
    const current = ++count
    if (current === 2)
      throw new Error('synthetic crash')
    if (current === 3) {
      began()
      await new Promise(resolve => release = resolve)
    }
    return { mediaReport: { mode: 'dry-run', status: 'completed', counts: { retained: current, privateUser: 5 }, outcomes: { privateObject: 7 }, hasMore: false, stopped: false, cursor: 'synthetic-private-cursor', policyVersionHash: 'synthetic-private-hash' } }
  } })
  await handler(event, context)
  const original = (await db.scan('requests'))[0].lastMediaReport
  now += 120001
  await assert.rejects(handler({ ...event, Time: new Date(now).toISOString() }, context))
  assert.deepEqual((await db.scan('requests'))[0].lastMediaReport, original)
  now += 120001
  const stale = handler({ ...event, Time: new Date(now).toISOString() }, context)
  await ready
  now += 120001
  const latest = await handler({ ...event, Time: new Date(now).toISOString() }, context)
  release()
  assert.deepEqual(await stale, { status: 'completed' })
  const row = (await db.scan('requests'))[0]
  assert.deepEqual(row.lastMediaReport, latest.mediaReport)
  assert.equal(row.lastMediaReport.counts.retained, 4)
  assert.equal(row.lastMediaReport.reportedAt, now)
  assert.equal(JSON.stringify(row.lastMediaReport).includes('private'), false)
  assert.equal((await db.scan('requests')).length, 1)
})

test('dry-run assessment keeps old attached originals and never claims or deletes expired candidates', async () => {
  const { createMediaCleanup } = require('../lib/media/cleanup')
  const { createMemoryMediaPorts } = require('../test-support/media')
  const { policy } = require('./media-runtime-fixture')
  const ports = createMemoryMediaPorts(() => time)
  const asset = (id, state) => ({ id, environment: 'isolated', scope: 'community_post', state, createdAt: time - 10 * 365 * 86400000, expiresAt: 0, sourceCleanupAt: 0, keys: { source: `media/isolated/${id}/source`, original: `media/isolated/${id}/original` }, original: { key: `media/isolated/${id}/original` }, cleanup: { source: { done: state === 'attached' } } })
  await ports.store.transact(async (tx) => {
    await tx.putAsset(asset('old-attached', 'attached'))
    await tx.putAsset(asset('expired-ready', 'ready'))
  })
  const before = ports.store.snapshot()
  let deletes = 0
  ports.objects.deleteVersion = () => {
    deletes++
  }
  const cleanup = createMediaCleanup({ ...ports, policy, environment: 'isolated', capabilities: {}, clock: () => time, verifyTrigger: () => true, stopRequested: () => true })
  const result = await cleanup.run({ trigger: {}, dryRun: true })
  assert.equal(result.counts.retained, 1)
  assert.equal(result.counts.expired, 1)
  assert.equal(deletes, 0)
  assert.deepEqual(ports.store.snapshot(), before)
})
