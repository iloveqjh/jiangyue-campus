const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { memoryDb } = require('../test-support/memory-db')

const question = '书屋怎么去？'
const lookup = { ok: true, data: { mode: 'lookup' } }
const tool = { finish_reason: 'tool_calls', message: { role: 'assistant', tool_calls: [
  { id: 'synthetic_search', type: 'function', function: { name: 'search_campus_materials', arguments: '{"terms":["书屋"]}' } },
] } }
const answer = { finish_reason: 'stop', message: { content: '{"mode":"answer","passages":[1]}' } }
const olderText = '合成现行正文，步行去甲栋。'
const futureText = '合成未来正文，步行去乙栋。'

async function fixture() {
  let now = Date.parse('2026-12-03T08:00:00+08:00')
  const db = memoryDb()
  const transaction = db.transaction.bind(db)
  let nextTransaction
  db.transaction = async (body) => {
    const gate = nextTransaction
    nextTransaction = undefined
    const result = await transaction((tx) => {
      if (gate?.phase === 'start')
        gate.callback()
      return body(gate && ['materials', 'assistant_quotas'].includes(gate.phase)
        ? {
            ...tx,
            async get(table, id) {
              if (table === gate.phase)
                gate.callback()
              return tx.get(table, id)
            },
          }
        : tx)
    })
    if (gate?.phase === 'committed')
      await gate.callback()
    return result
  }
  const admin = await activateUser(db, 'synthetic-maintainer', now)
  await db.set('users', admin._id, { ...admin, role: 'admin' })
  const options = { now: () => now, moderation: { check: async () => 'pass' } }
  const maintainer = createApi(db, options)
  const write = async (action, input) => {
    const result = await maintainer({ action, input }, admin.openid)
    assert.equal(result.ok, true, JSON.stringify(result.error))
    return result.data
  }
  async function save(summary, clientRequestId, dates = {}) {
    return write('saveDatedMaterial', {
      kind: 'service',
      applicableTo: '合成校区',
      content: { name: '书屋', category: 'living', summary, source: '合成原件', verifiedAt: '2026-12-01' },
      materialSchema: 2,
      clientRequestId,
      ...dates,
    })
  }
  function reader(materialId, revision, duringCall = () => {}) {
    const calls = []
    const api = createApi(db, {
      ...options,
      assistantApprovedSources: new Map([[materialId, revision]]),
      async assistantSelector(_question, title, passages) {
        calls.push({ title, passages })
        await duringCall('selector')
        return [1]
      },
      async assistantAgentCompletion(payload) {
        calls.push(payload)
        await duringCall(payload.response_format ? 'agent-reading' : 'agent-planning')
        return payload.response_format ? answer : tool
      },
    })
    const call = (action, input) => api({ action, input }, 'synthetic-student')
    return {
      calls,
      detail: () => call('getMaterial', { materialId, materialSchema: 2, materialAvailability: 1 }),
      directory: () => call('listMaterials', { materialSchema: 2, materialAvailability: 1 }),
      select: () => call('answerCampusQuestion', { question, materialId, revision }),
      ask: previous => call('askCampusAgent', { question, ...(previous && { previous }) }),
    }
  }
  return {
    save,
    write,
    reader,
    beforeNextTransaction(callback) { nextTransaction = { phase: 'start', callback } },
    onNextTransactionPhase(phase, callback) { nextTransaction = { phase, callback } },
    async quotaCount() { return (await db.get('assistant_quotas', 'pilot'))?.count ?? 0 },
    time(local) { now = Date.parse(local) },
  }
}

test('both assistant readers use the same approved effective version as public directory and detail', async () => {
  const f = await fixture()
  const v1 = await f.save(olderText, 'first-version', { effectiveThrough: '2026-12-04' })
  const v2 = await f.save(futureText, 'next-version', {
    materialId: v1.id,
    expectedRevision: v1.revision,
    effectiveFrom: '2026-12-06',
    effectiveThrough: '2026-12-08',
  })
  const oldReader = f.reader(v1.id, v1.revision)
  const futureReader = f.reader(v1.id, v2.revision)
  assert.equal((await oldReader.detail()).data.material.revision, v1.revision)
  assert.deepEqual((await oldReader.directory()).data.items.map(item => item.revision), [v1.revision])
  assert.deepEqual(await futureReader.select(), lookup)
  assert.deepEqual(await futureReader.ask(), lookup)
  assert.equal(futureReader.calls.length, 0)
  assert.equal((await oldReader.select()).data.text, olderText)
  const old = await oldReader.ask({ question, sourceIds: [v1.id] })
  assert.equal(old.data.text, olderText)
  assert.deepEqual(old.data.sources, [{ materialId: v1.id, revision: v1.revision }])
  assert.doesNotMatch(JSON.stringify(oldReader.calls), /合成未来正文|previousPublic/)

  f.time('2026-12-05T00:00:00+08:00')
  assert.deepEqual((await oldReader.detail()).data, { state: 'expired' })
  assert.deepEqual((await oldReader.directory()).data.items, [])
  assert.deepEqual(await oldReader.select(), lookup)
  assert.deepEqual(await futureReader.ask(), lookup)
  assert.equal(oldReader.calls.length, 3)
  assert.equal(futureReader.calls.length, 0)

  f.time('2026-12-06T00:00:00+08:00')
  assert.equal((await futureReader.detail()).data.material.revision, v2.revision)
  assert.deepEqual((await futureReader.directory()).data.items.map(item => item.revision), [v2.revision])
  assert.deepEqual(await oldReader.ask(), lookup)
  assert.equal((await futureReader.select()).data.text, futureText)
  assert.equal((await futureReader.ask()).data.text, futureText)
  assert.doesNotMatch(JSON.stringify(futureReader.calls), /合成现行正文|previousPublic/)

  await f.write('withdrawMaterial', { materialId: v1.id, expectedRevision: v2.revision, clientRequestId: 'withdraw-live' })
  assert.deepEqual((await futureReader.detail()).data, { state: 'withdrawn' })
  assert.deepEqual((await futureReader.directory()).data.items, [])
  assert.deepEqual(await futureReader.select(), lookup)
  assert.deepEqual(await futureReader.ask(), lookup)
  assert.equal(futureReader.calls.length, 3)
})

test('future-only and in-flight expiry or revision changes cannot send or return newer private text', async () => {
  const f = await fixture()
  const future = await f.save(futureText, 'first-future', { effectiveFrom: '2026-12-07' })
  const untouched = f.reader(future.id, future.revision)
  assert.deepEqual((await untouched.detail()).data, { state: 'not-yet-effective' })
  assert.deepEqual(await untouched.select(), lookup)
  assert.deepEqual(await untouched.ask(), lookup)
  assert.equal(untouched.calls.length, 0)

  const current = await f.save(olderText, 'extant', { effectiveThrough: '2026-12-03' })
  const planned = await f.save(futureText, 'planned', { materialId: current.id, expectedRevision: current.revision, effectiveFrom: '2026-12-04' })
  const readers = [
    ['selector', 'select', 1],
    ['agent-planning', 'ask', 1],
    ['agent-reading', 'ask', 2],
  ]
  for (const [phase, method, expectedCalls] of readers) {
    f.time('2026-12-03T23:59:59.999+08:00')
    const reader = f.reader(current.id, current.revision, (called) => {
      if (called === phase)
        f.time('2026-12-04T00:00:00+08:00')
    })
    assert.deepEqual(await reader[method](), lookup)
    assert.equal(reader.calls.length, expectedCalls)
    assert.doesNotMatch(JSON.stringify(reader.calls), /合成未来正文|previousPublic/)
    assert.equal((await reader.detail()).data.material.revision, planned.revision)
  }
})

test('crossing midnight while reserving a model request blocks the expired source before dispatch', async () => {
  const f = await fixture()
  const material = await f.save(olderText, 'expires-on-reservation', { effectiveThrough: '2026-12-03' })
  const end = () => f.time('2026-12-04T00:00:00+08:00')
  f.time('2026-12-03T23:59:59.999+08:00')
  const selector = f.reader(material.id, material.revision)
  f.beforeNextTransaction(end)
  assert.deepEqual(await selector.select(), lookup)
  assert.equal(selector.calls.length, 0)

  f.time('2026-12-03T23:59:59.999+08:00')
  const agent = f.reader(material.id, material.revision, (phase) => {
    if (phase === 'agent-planning')
      f.beforeNextTransaction(end)
  })
  assert.deepEqual(await agent.ask(), lookup)
  assert.equal(agent.calls.length, 1)
  assert.doesNotMatch(JSON.stringify(agent.calls), /合成现行正文/)
})

for (const method of ['select', 'ask']) {
  test(`midnight during the quota read blocks expired evidence before ${method} dispatch`, async () => {
    const f = await fixture()
    const material = await f.save(olderText, 'expires-during-quota-read', { effectiveThrough: '2026-12-03' })
    f.time('2026-12-03T23:59:59.950+08:00')
    let gateReached = false
    const crossMidnight = () => f.onNextTransactionPhase('assistant_quotas', () => {
      gateReached = true
      f.time('2026-12-04T00:00:00.001+08:00')
    })
    const reader = f.reader(material.id, material.revision, (phase) => {
      if (phase === 'agent-planning')
        crossMidnight()
    })
    if (method === 'select')
      crossMidnight()
    assert.deepEqual(await reader[method](), lookup)
    assert.equal(gateReached, true)
    const expectedPlanningCalls = method === 'ask' ? 1 : 0
    assert.equal(reader.calls.length, expectedPlanningCalls)
    assert.equal(await f.quotaCount(), expectedPlanningCalls)
    assert.doesNotMatch(JSON.stringify(reader.calls), /合成现行正文/)
  })
}

test('an hourly notice deadline during source reservation blocks the Agent evidence request', async () => {
  const f = await fixture()
  const material = await f.write('saveDatedMaterial', {
    kind: 'affair',
    applicableTo: '合成校区',
    content: {
      title: '书屋办事通知',
      category: 'other',
      summary: olderText,
      originalText: olderText,
      source: '合成原件',
      verifiedAt: '2026-12-03',
      deadline: '2026-12-03T12:30:00+08:00',
    },
    materialSchema: 2,
    clientRequestId: 'expires-during-notice-reservation',
  })
  f.time('2026-12-03T12:29:59.950+08:00')
  let gateReached = false
  const reader = f.reader(material.id, material.revision, (phase) => {
    if (phase === 'agent-planning') {
      f.onNextTransactionPhase('materials', () => {
        gateReached = true
        f.time('2026-12-03T12:30:00.001+08:00')
      })
    }
  })
  assert.deepEqual(await reader.ask(), lookup)
  assert.equal(gateReached, true)
  assert.equal(reader.calls.length, 1)
  assert.equal(await f.quotaCount(), 1)
  assert.doesNotMatch(JSON.stringify(reader.calls), /合成现行正文/)
  assert.equal((await reader.detail()).data.state, 'published')
})

test('a committed reservation keeps its quota when a subsequent expiry blocks dispatch', async () => {
  const f = await fixture()
  const material = await f.save(olderText, 'expires-after-commit', { effectiveThrough: '2026-12-03' })
  f.time('2026-12-03T23:59:59.950+08:00')
  const reader = f.reader(material.id, material.revision)
  f.onNextTransactionPhase('committed', () => f.time('2026-12-04T00:00:00.001+08:00'))
  assert.deepEqual(await reader.select(), lookup)
  assert.equal(reader.calls.length, 0)
  assert.equal(await f.quotaCount(), 1)
  assert.deepEqual((await reader.detail()).data, { state: 'expired' })
})

for (const method of ['select', 'ask']) {
  for (const change of ['withdrawal', 'revision']) {
    test(`a confirmed ${change} after the quota commit blocks old evidence before ${method} dispatch`, async () => {
      const f = await fixture()
      const material = await f.save(olderText, 'publish-before-quota')
      const expectedPlanningCalls = method === 'ask' ? 1 : 0
      let confirmed
      const reader = f.reader(material.id, material.revision, (phase) => {
        if (phase === 'agent-planning')
          updateBeforeDispatch()
      })
      function updateBeforeDispatch() {
        f.onNextTransactionPhase('committed', async () => {
          assert.equal(await f.quotaCount(), expectedPlanningCalls + 1)
          if (change === 'withdrawal') {
            await f.write('withdrawMaterial', { materialId: material.id, expectedRevision: material.revision, clientRequestId: 'withdraw-after-quota' })
          }
          else {
            await f.save(futureText, 'revise-after-quota', { materialId: material.id, expectedRevision: material.revision })
          }
          confirmed = (await reader.detail()).data
        })
      }
      if (method === 'select')
        updateBeforeDispatch()
      assert.deepEqual(await reader[method](), lookup)
      assert.equal(confirmed.state, change === 'withdrawal' ? 'withdrawn' : 'published')
      if (change === 'revision')
        assert.equal(confirmed.material.revision, material.revision + 1)
      assert.equal(reader.calls.length, expectedPlanningCalls)
      assert.doesNotMatch(JSON.stringify(reader.calls), /合成现行正文|合成未来正文/)
      assert.equal(await f.quotaCount(), expectedPlanningCalls + 1)
    })
  }
}
