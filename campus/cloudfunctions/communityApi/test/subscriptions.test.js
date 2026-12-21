const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { test } = require('node:test')
const { buildMessage, createRegistry } = require('../lib/subscriptions/registry')
const { createSubscriptionService, intents, outbox } = require('../lib/subscriptions/service')
const { createDueQuery, createSubscriptionWorker } = require('../lib/subscriptions/worker')
const { hash } = require('../lib/validation')
const { memoryDb } = require('../test-support/memory-db')

const actor = { recipientUserId: 'synthetic-user', accountGeneration: 'synthetic-generation' }
const scope = { eventKind: 'post_comment', postId: 'synthetic-post' }
const config = { enabled: true, env: 'synthetic-env', appid: 'synthetic-app' }
const template = {
  ...config,
  eventKind: scope.eventKind,
  version: 'v1',
  templateId: 'synthetic-template',
  mode: 'once',
  pathPolicy: 'postDetail',
  fieldSchema: [{ key: 'thing1', source: 'commentLabel', maxLength: 20 }, { key: 'time2', source: 'occurredAt', maxLength: 16 }],
}

function fixture(overrides = {}) {
  const memory = memoryDb()
  let now = Date.UTC(2026, 10, 7)
  let sendCalls = 0
  let failNextCommit = false
  let afterCommit
  const db = {
    async transaction(callback) {
      const result = await memory.transaction(async (tx) => {
        const result = await callback(tx)
        if (failNextCommit) {
          failNextCommit = false
          throw new Error('synthetic commit failure')
        }
        return result
      })
      if (afterCommit) {
        const hook = afterCommit
        afterCommit = null
        await hook()
      }
      return result
    },
  }
  const rowsIn = name => [...(memory.collections.get(name)?.values() ?? [])]
  const ctx = {
    registry: createRegistry({ ...config, templates: [template] }),
    dispatch: true,
    allowed: true,
    sent: [],
    scans: [],
    advance: ms => (now += ms),
    failCommit: () => (failNextCommit = true),
    afterNextCommit: callback => (afterCommit = callback),
    calls: () => sendCalls,
    rowsIn,
  }
  const clock = () => now
  const getRegistry = () => ctx.registry
  const service = createSubscriptionService({ db, clock, getRegistry, canSubscribe: () => ctx.allowed })
  const worker = createSubscriptionWorker({
    db,
    clock,
    getRegistry,
    isDispatchEnabled: () => ctx.dispatch,
    resolveRecipient: (_tx, event) => ctx.allowed && event.accountGeneration === actor.accountGeneration ? { openId: 'synthetic-openid', taskStatus: ctx.taskStatus } : null,
    listDue: async (status, until, limit) => {
      ctx.scans.push({ status, limit })
      return rowsIn(outbox)
        .filter(row => row.status === status && row.nextAttemptAt <= until)
        .sort((a, b) => a.nextAttemptAt - b.nextAttemptAt || a._id.localeCompare(b._id))
        .slice(0, limit)
        .map(row => row._id)
    },
    ...overrides,
    send: (message, signal) => {
      sendCalls++
      ctx.sent.push(message)
      return overrides.send ? overrides.send(message, signal, ctx) : { kind: 'accepted', code: 0 }
    },
  })
  async function consent(forScope = scope, forActor = actor, outcome = 'accept') {
    const { challenge } = await service.prepare(forActor, forScope)
    assert.ok(challenge)
    const input = { ...forScope, nonce: challenge.nonce, outcome }
    assert.deepEqual(await service.record(forActor, input), { status: 'recorded', outcome })
    return input
  }
  function enqueue(eventId = 'notification-id', forScope = scope, forActor = actor, occurredAt = now) {
    return db.transaction(async (tx) => {
      await tx.set('notifications', eventId, { _id: eventId })
      return service.enqueue(tx, { ...forActor, ...forScope, eventId, occurredAt, privateText: 'excluded' })
    })
  }
  async function queue() {
    await consent()
    ctx.advance(1)
    assert.equal(await enqueue(), true)
  }
  return Object.assign(ctx, { service, worker, consent, enqueue, queue })
}

test('default, empty, or wrong environment templates leave the station notification independent', async () => {
  const f = fixture()
  for (const options of [{}, config, { ...config, templates: [{ ...template, env: 'other-env' }] }]) {
    f.registry = createRegistry(options)
    assert.deepEqual(await f.service.prepare(actor, scope), { status: 'unavailable' })
    assert.equal(await f.enqueue(), false)
    assert.deepEqual(await f.worker.drain(), {})
  }
  assert.equal(f.rowsIn('notifications').length, 1)
  assert.equal(f.rowsIn(intents).length, 0)
  assert.equal(f.scans.length, 0)
})

test('registry rejects unsafe fields, duplicate mappings, long-term mode and arbitrary routes', () => {
  for (const changed of [
    { pathPolicy: 'pages/admin/index' },
    { mode: 'permanent' },
    { fieldSchema: [{ key: 'thing1', source: 'rawComment', maxLength: 20 }] },
    { fieldSchema: [{ key: 'thing1', source: 'commentLabel', maxLength: 4 }] },
    { fieldSchema: [template.fieldSchema[0], template.fieldSchema[0]] },
  ]) {
    assert.throws(() => createRegistry({ ...config, templates: [{ ...template, ...changed }] }), /subscription/i)
  }
  assert.throws(() => createRegistry({ ...config, templates: [template, template] }), /subscription/i)
})

test('challenge validates scope, account, generation, nonce, expiry and rejects extra fields', async () => {
  const f = fixture()
  assert.deepEqual(await f.service.prepare(null, scope), { status: 'unavailable' })
  assert.deepEqual(await f.service.prepare(actor, { ...scope, postId: 'post?id=evil' }), { status: 'unavailable' })
  f.allowed = false
  assert.deepEqual(await f.service.prepare(actor, scope), { status: 'unavailable' })
  f.allowed = true
  const { challenge } = await f.service.prepare(actor, scope)
  assert.deepEqual(await f.service.prepare(actor, scope), { status: 'available', challenge })
  const input = { ...scope, nonce: challenge.nonce, outcome: 'accept' }
  for (const changed of [{ templateId: 'evil' }, { balance: 100 }, { nonce: 'fake' }, { postId: 'other' }])
    assert.deepEqual(await f.service.record(actor, { ...input, ...changed }), { status: 'unavailable' })
  assert.deepEqual(await f.service.record({ ...actor, accountGeneration: 'new' }, input), { status: 'unavailable' })
  assert.deepEqual(await f.service.record({ ...actor, recipientUserId: 'other' }, input), { status: 'unavailable' })
  f.advance(300_000)
  assert.deepEqual(await f.service.record(actor, input), { status: 'unavailable' })
})

test('reject, ban, disabled and failed interactions cannot become accept on replay', async () => {
  for (const outcome of ['reject', 'ban', 'disabled', 'error']) {
    const f = fixture()
    const input = await f.consent(scope, actor, outcome)
    assert.deepEqual(await f.service.record(actor, input), { status: 'recorded', outcome })
    assert.deepEqual(await f.service.record(actor, { ...input, outcome: 'accept' }), { status: 'unavailable' })
    assert.deepEqual(await f.service.prepare(actor, scope), { status: 'unavailable' })
    f.advance(1)
    assert.equal(await f.enqueue(), false)
  }
})

test('concurrent events and workers consume one intent and send one minimal payload', async () => {
  const f = fixture()
  const input = await f.consent()
  assert.equal(await f.enqueue('old'), false)
  f.advance(1)
  assert.deepEqual(await Promise.all([f.enqueue('first'), f.enqueue('first'), f.enqueue('second')]), [true, false, false])
  assert.equal(f.rowsIn('notifications').length, 3)
  await Promise.all([f.worker.drain(), f.worker.drain()])
  assert.deepEqual(f.sent, [{
    touser: 'synthetic-openid',
    templateId: 'synthetic-template',
    page: 'pages/community/post-detail?id=synthetic-post',
    data: { thing1: { value: '有新的评论' }, time2: { value: '2026-11-07 08:00' } },
  }])
  const pages = JSON.parse(readFileSync(resolve(__dirname, '../../../src/pages.json'), 'utf8'))
  const registeredRoutes = [
    ...pages.pages.map(page => page.path),
    ...pages.subPackages.flatMap(({ root, pages }) => pages.map(page => `${root}/${page.path}`)),
  ]
  assert.ok(registeredRoutes.includes(f.sent[0].page.split('?')[0]))
  assert.equal(f.rowsIn(outbox)[0].status, 'accepted')
  assert.doesNotMatch(JSON.stringify(f.rowsIn(outbox)), /excluded|synthetic-openid|delivered/)
  assert.deepEqual(await f.service.record(actor, input), { status: 'recorded', outcome: 'accept' })
  f.advance(1)
  assert.equal(await f.enqueue('third'), false)
  await f.consent()
  f.advance(1)
  assert.equal(await f.enqueue('first'), false)
  assert.equal(await f.enqueue('fourth'), true)
})

test('revoke, deleted account, ineligible content and generation change stop dispatch', async () => {
  for (const action of ['revoke', 'ineligible', 'generation', 'expired']) {
    const f = fixture()
    if (action === 'generation') {
      const older = { ...actor, accountGeneration: 'old-generation' }
      await f.consent(scope, older)
      f.advance(1)
      await f.enqueue('old-notification', scope, older)
    }
    else {
      await f.queue()
      if (action === 'revoke')
        assert.deepEqual(await f.service.revoke(actor, scope), { status: 'revoked' })
      if (action === 'ineligible')
        f.allowed = false
      if (action === 'expired')
        f.advance(86_400_000)
    }
    await f.worker.drain()
    assert.equal(f.calls(), 0)
    assert.equal(f.rowsIn(outbox)[0].status, 'cancelled')
  }
})

test('version changes close old queued work and invalidate old challenges', async () => {
  const f = fixture()
  await f.queue()
  const other = { ...scope, postId: 'other-post' }
  const { challenge } = await f.service.prepare(actor, other)
  f.registry = createRegistry({ ...config, templates: [{ ...template, version: 'v2' }] })
  assert.deepEqual(await f.service.record(actor, { ...other, nonce: challenge.nonce, outcome: 'accept' }), { status: 'unavailable' })
  await f.worker.drain()
  assert.equal(f.rowsIn(outbox)[0].reason, 'template-changed')
  assert.equal(f.calls(), 0)
  await f.consent()
})

test('operator switch freezes due work with no queue polling', async () => {
  const f = fixture()
  await f.queue()
  f.dispatch = false
  assert.deepEqual(await f.worker.drain(), {})
  assert.equal(f.scans.length, 0)
  assert.equal(f.rowsIn(outbox)[0].status, 'queued')
})

test('a paused claim cannot requeue a concurrently revoked intent', async () => {
  const f = fixture()
  await f.queue()
  f.afterNextCommit(async () => {
    f.dispatch = false
    await f.service.revoke(actor, scope)
  })
  assert.deepEqual(await f.worker.drain(), { cancelled: 1 })
  assert.equal(f.calls(), 0)
  assert.equal(f.rowsIn(outbox)[0].status, 'cancelled')
})

test('only explicitly unsent transient failures retry and preserve the same intent', async () => {
  let call = 0
  const f = fixture({ send: () => ++call === 1 ? { kind: 'not-sent', reason: 'transient', code: -1 } : { kind: 'accepted', code: 0 } })
  await f.queue()
  assert.deepEqual(await f.worker.drain(), { deferred: 1 })
  assert.equal(f.rowsIn(intents)[0].status, 'reserved')
  f.advance(59_999)
  assert.deepEqual(await f.worker.drain(), {})
  f.advance(1)
  assert.deepEqual(await f.worker.drain(), { accepted: 1 })
  assert.equal(f.calls(), 2)
})

test('explicit permanent failure is terminal and leaves station history intact', async () => {
  for (const reason of ['template', 'permission', 'no-quota', 'refused', 'disabled']) {
    const f = fixture({ send: () => ({ kind: 'not-sent', reason, code: 101 }) })
    await f.queue()
    assert.deepEqual(await f.worker.drain(), { failed: 1 })
    f.advance(3_600_000)
    await f.worker.drain()
    assert.equal(f.rowsIn(outbox)[0].reason, reason)
    assert.equal(f.calls(), 1)
    assert.equal(f.rowsIn('notifications').length, 1)
  }
})

test('timeout, invalid response, or transport failure stay uncertain without automatic retry', async () => {
  let signal
  for (const send of [
    (_message, abortSignal) => {
      signal = abortSignal
      return new Promise(() => {})
    },
    () => ({ kind: 'accepted', code: '0', detail: 'raw secret' }),
    () => ({ kind: 'not-sent', reason: 'transient' }),
    () => ({ kind: 'not-sent', reason: 'transient', code: '101' }),
    () => ({ kind: 'not-sent', reason: 'transient', code: 0 }),
    () => { throw new Error('raw secret') },
  ]) {
    const f = fixture({ send, sendTimeoutMs: 5 })
    await f.queue()
    assert.deepEqual(await f.worker.drain(), { uncertain: 1 })
    f.advance(3_600_000)
    await f.worker.drain()
    assert.equal(f.calls(), 1)
    assert.equal(f.rowsIn(outbox)[0].status, 'uncertain')
    assert.doesNotMatch(JSON.stringify(f.rowsIn(outbox)), /raw secret/)
  }
  assert.equal(signal.aborted, true)
})

test('lost write after provider acceptance recovers expired dispatch lease as uncertain', async () => {
  const f = fixture({
    send: (_message, _signal, ctx) => {
      assert.equal(ctx.rowsIn(outbox)[0].status, 'dispatching')
      ctx.failCommit()
      return { kind: 'accepted', code: 0 }
    },
  })
  await f.queue()
  assert.deepEqual(await f.worker.drain(), { error: 1 })
  assert.equal(f.rowsIn(outbox)[0].status, 'dispatching')
  await f.worker.drain()
  assert.equal(f.calls(), 1)
  f.advance(30_000)
  assert.deepEqual(await f.worker.drain(), { uncertain: 1 })
  assert.equal(f.calls(), 1)
})

test('station notification, outbox and reservation roll back and commit together', async () => {
  const f = fixture()
  await f.consent()
  f.advance(1)
  f.failCommit()
  await assert.rejects(f.enqueue(), /synthetic commit failure/)
  assert.equal(f.rowsIn('notifications').length, 0)
  assert.equal(f.rowsIn(outbox).length, 0)
  assert.equal(f.rowsIn(intents)[0].status, 'ready')
  assert.equal(await f.enqueue(), true)
})

test('per-person rolling cap defers extra posts across overlapping drains', async () => {
  const f = fixture()
  for (let i = 1; i <= 3; i++) {
    const other = { ...scope, postId: `post-${i}` }
    await f.consent(other)
    f.advance(1)
    await f.enqueue(`event-${i}`, other)
    f.advance(1)
  }
  await Promise.all([f.worker.drain(), f.worker.drain()])
  assert.equal(f.calls(), 2)
  assert.equal(f.rowsIn(outbox).filter(row => row.status === 'queued').length, 1)
  f.advance(3_600_000)
  assert.deepEqual(await f.worker.drain(), { accepted: 1 })
})

test('post and template caps apply across distinct recipients', async () => {
  for (const [dimension, cap] of [['post', 3], ['template', 10]]) {
    const f = fixture()
    for (let i = 0; i <= cap; i++) {
      const target = dimension === 'post' ? scope : { ...scope, postId: `post-${i}` }
      await f.consent(target, { ...actor, recipientUserId: `user-${i}` })
      f.advance(1)
      await f.enqueue(`event-${i}`, target, { ...actor, recipientUserId: `user-${i}` })
    }
    for (let i = 0; i <= cap; i++)
      await f.worker.drain()
    assert.equal(f.calls(), cap)
    assert.equal(f.rowsIn(outbox).filter(row => row.status === 'queued').length, 1)
  }
})

test('revoke during a dispatch prevents a later retry after confirmed non-send', async () => {
  const f = fixture({
    send: async () => {
      assert.deepEqual(await f.service.revoke(actor, scope), { status: 'revoked' })
      return { kind: 'not-sent', reason: 'transient', code: -1 }
    },
  })
  await f.queue()
  assert.deepEqual(await f.worker.drain(), { cancelled: 1 })
  f.advance(3_600_000)
  await f.worker.drain()
  assert.equal(f.calls(), 1)
  assert.equal(f.rowsIn(outbox)[0].reason, 'revoked')
})

test('role-specific task registry requires distinct templates and two exact field types', () => {
  const task = { ...template, eventKind: 'task_update', fieldSchema: [
    { key: 'character_string1', source: 'taskReference', maxLength: 32 },
    { key: 'phrase3', source: 'taskStatus', maxLength: 5, values: { completed: '已完成' } },
  ] }
  const owner = { ...task, taskRole: 'owner' }
  const participant = { ...task, taskRole: 'participant', templateId: 'synthetic-participant' }
  const registry = createRegistry({ ...config, templates: [owner, participant] })
  assert.equal(registry.hasTemplateFor('task_update'), true)
  assert.equal(registry.templateFor('task_update'), null)
  assert.equal(registry.templateFor('task_update', 'unrelated'), null)
  assert.equal(registry.templateFor('task_update', 'participant').templateId, participant.templateId)
  const ownerTemplate = registry.templateFor('task_update', 'owner')
  assert.notEqual(ownerTemplate.binding, createRegistry({ ...config, templates: [task] }).templateFor('task_update').binding)
  assert.equal(createRegistry({ ...config, templates: [owner] }).templateFor('task_update', 'participant'), null)
  assert.throws(() => createRegistry({ ...config, templates: [owner, task] }), /Invalid subscription template registry/)
  assert.throws(() => createRegistry({ ...config, templates: [owner, { ...participant, templateId: owner.templateId }] }), /Invalid subscription template registry/)
  assert.throws(() => createRegistry({ ...config, templates: [{ ...owner, fieldSchema: owner.fieldSchema.slice(1) }] }), /Invalid subscription template fields/)
  assert.throws(() => createRegistry({ ...config, templates: [{ ...template, taskRole: 'owner' }] }), /Invalid subscription template registry/)
  const legacyTask = { eventKind: 'task_update', postId: 'synthetic-legacy-id', taskRole: 'owner' }
  const recipient = { openId: 'synthetic-openid', taskRole: 'owner', taskStatus: 'completed' }
  const reference = hash('subscription-task-reference', config.env, config.appid, legacyTask.postId).slice(0, 32)
  assert.deepEqual(buildMessage(ownerTemplate, legacyTask, recipient).data, { character_string1: { value: reference }, phrase3: { value: '已完成' } })
  assert.match(reference, /^[a-f\d]{32}$/)
  assert.equal(buildMessage(ownerTemplate, legacyTask, { ...recipient, taskRole: 'participant' }), null)
  assert.equal(buildMessage(ownerTemplate, { ...legacyTask, taskRole: 'participant' }, recipient), null)
  assert.equal(buildMessage(ownerTemplate, legacyTask, { ...recipient, taskStatus: 'unmapped' }), null)
})

test('task payload uses only the approved status, and unknown states never send', async () => {
  const task = { ...scope, eventKind: 'task_update' }
  for (const state of ['completed', 'not-confirmed']) {
    const f = fixture()
    f.registry = createRegistry({
      ...config,
      templates: [{ ...template, eventKind: task.eventKind, fieldSchema: [{ key: 'phrase1', source: 'taskStatus', maxLength: 5, values: { completed: '已完成' } }] }],
    })
    f.taskStatus = state
    await f.consent(task)
    f.advance(1)
    await f.enqueue('task-notification', task)
    await f.worker.drain()
    if (state === 'completed')
      assert.deepEqual(f.sent[0].data, { phrase1: { value: '已完成' } })
    else
      assert.equal(f.calls(), 0)
  }
})

test('CloudBase adapter queries the bounded due index in deterministic order', async () => {
  const calls = []
  const query = {
    where: (...args) => {
      calls.push(['where', ...args])
      return query
    },
    orderBy: (...args) => {
      calls.push(['orderBy', ...args])
      return query
    },
    limit: (...args) => {
      calls.push(['limit', ...args])
      return query
    },
    get: async () => ({ data: [{ _id: 'due-id' }] }),
  }
  const list = createDueQuery({
    collection: (name) => {
      calls.push(['collection', name])
      return query
    },
    command: { lte: value => ({ lte: value }) },
  })
  assert.deepEqual(await list('queued', 50, 3), ['due-id'])
  assert.deepEqual(calls, [
    ['collection', outbox],
    ['where', { status: 'queued', nextAttemptAt: { lte: 50 } }],
    ['orderBy', 'nextAttemptAt', 'asc'],
    ['orderBy', '_id', 'asc'],
    ['limit', 3],
  ])
})

test('review D01: a failing recipient backs off and does not block a healthy queued message', async () => {
  const f = fixture({
    resolveRecipient: (_tx, event) => {
      if (event.postId === 'bad-post')
        throw new Error('synthetic recipient outage')
      return { openId: 'synthetic-openid' }
    },
    listDue: async (status, now, limit) => f.rowsIn(outbox)
      .filter(row => row.status === status && row.nextAttemptAt <= now)
      .sort((a, b) => a.eventId.localeCompare(b.eventId))
      .slice(0, limit)
      .map(row => row._id),
  })
  const bad = { ...scope, postId: 'bad-post' }
  const good = { ...scope, postId: 'good-post' }
  await f.consent(bad)
  await f.consent(good)
  f.advance(1)
  await f.enqueue('a-bad', bad)
  await f.enqueue('b-good', good)
  assert.deepEqual(await f.worker.drain(), { error: 1, accepted: 1 })
  assert.equal(f.calls(), 1)
  const row = f.rowsIn(outbox).find(row => row.postId === bad.postId)
  assert.equal(row.status, 'queued')
  assert.equal(row.preflightFailures, 1)
  assert.ok(row.nextAttemptAt > row.updatedAt)
  assert.deepEqual(await f.worker.drain(), {})
  f.advance(60_000)
  assert.deepEqual(await f.worker.drain(), { error: 1 })
  f.advance(120_000)
  assert.deepEqual(await f.worker.drain(), { error: 1 })
  assert.equal(f.rowsIn(outbox).find(row => row.postId === bad.postId).status, 'failed')
  assert.equal(f.calls(), 1)
})
test('review D02/D03: lost preparation is idempotent, temporary prompt errors cool down and cannot forge accept', async () => {
  const f = fixture()
  const first = await f.service.prepare(actor, scope)
  assert.deepEqual(await f.service.prepare(actor, scope), first)
  await f.service.record(actor, { ...scope, nonce: first.challenge.nonce, outcome: 'error' })
  assert.deepEqual(await f.service.record(actor, { ...scope, nonce: first.challenge.nonce, outcome: 'accept' }), { status: 'unavailable' })
  assert.deepEqual(await f.service.prepare(actor, scope), { status: 'unavailable' })
  f.advance(60_000)
  const second = await f.service.prepare(actor, scope)
  assert.equal(second.status, 'available')
  assert.notEqual(second.challenge.nonce, first.challenge.nonce)
})
