const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { userKey } = require('../lib/auth')
const { createDeepSeekSelector, reserveCall } = require('../lib/campus-assistant')
const { hash } = require('../lib/validation')
const { memoryDb } = require('../test-support/memory-db')

const input = { question: '书屋怎么去？', materialId: 'bookshop', revision: 2 }
const source = {
  state: 'published',
  revision: 2,
  kind: 'nearby',
  content: { name: '书屋', summary: '同学可阅读。', location: '未核实的地址', locationVerified: false, outbound: '从南门向东步行。' },
  maintainerId: 'private-maintainer-id',
}
const fallback = { ok: true, data: { mode: 'lookup' } }
function fixture(select, now) {
  const db = memoryDb()
  const api = createApi(db, { assistantSelector: select, now })
  return {
    db,
    ask: (data = input, actor = 'demo-student') => api({ action: 'answerCampusQuestion', input: data }, actor),
  }
}

test('public visitor gets exact server text, one record and no community account; client references and staff fields never reach provider', async () => {
  const { db, ask } = fixture(async (question, title, passages) => {
    assert.equal(question, input.question)
    assert.equal(title, '书屋')
    assert.deepEqual(passages, [{ label: '简介', body: '同学可阅读。' }, { label: '去程', body: '从南门向东步行。' }])
    return [2]
  })
  await db.set('materials', input.materialId, source)
  assert.deepEqual(await ask({ ...input, body: '伪造的文章', materialUrl: 'https://example.invalid' }), {
    ok: true,
    data: { mode: 'model', text: '从南门向东步行。', materialId: 'bookshop', revision: 2 },
  })
  assert.equal(await db.count('users', {}), 0)
  assert.equal((await ask(input, '')).error.code, 'UNAUTHORIZED')
})

test('unconfigured, withdrawn, stale, wrong kind and exact fact questions do not spend provider calls', async () => {
  assert.deepEqual(await fixture().ask(), fallback)
  let calls = 0
  const { db, ask } = fixture(async () => {
    calls++
    return [1]
  })
  assert.deepEqual(await ask(), fallback)
  for (const change of [{ state: 'withdrawn' }, { revision: 3 }, { kind: 'affair' }]) {
    await db.set('materials', input.materialId, { ...source, ...change })
    assert.deepEqual(await ask(), fallback)
  }
  await db.set('materials', input.materialId, source)
  for (const question of ['公交几点开', '这家有 A3 彩色打印吗', '本学期能报名吗']) {
    assert.deepEqual(await ask({ ...input, question }), fallback)
  }
  assert.equal(calls, 0)
  assert.equal(await db.count('assistant_quotas', {}), 0)
})

test('malformed selections, out-of-range references, exceptions and in-flight withdrawals return the directory answer', async () => {
  for (const result of [[], [0], [3], [1, 1], [1, 2, 3], ['1'], { text: '虚构答案', sourceId: 'bookshop' }, null]) {
    const { db, ask } = fixture(async () => result)
    await db.set('materials', input.materialId, source)
    assert.deepEqual(await ask(), fallback)
  }
  const failed = fixture(async () => {
    throw new Error('provider timeout')
  })
  await failed.db.set('materials', input.materialId, source)
  assert.deepEqual(await failed.ask(), fallback)
  const changed = fixture(async () => {
    await changed.db.set('materials', input.materialId, { ...source, state: 'withdrawn', revision: 3 })
    return [1]
  })
  await changed.db.set('materials', input.materialId, source)
  assert.deepEqual(await changed.ask(), fallback)
})

test('direct callers cannot forward individual records, contacts, obvious identifiers or weekday schedules to the provider', async () => {
  let calls = 0
  const { db, ask } = fixture(async () => {
    calls++
    return [1]
  })
  await db.set('materials', input.materialId, source)
  for (const question of [
    '帮我查室友的绩点',
    '查一下我的课表',
    '李同学的联系方式',
    '我的学号是20260111',
    '老师微信号是什么？',
    '在书屋等我，１３８－００００－００００',
    '发给 demo.person+test@example.invalid',
    '查看 11010119900101001X',
    '书屋周末呢',
    '晴窗书屋星期二呢',
    '907 礼拜天呢',
    '周三去呢',
    '明天呢',
  ]) {
    assert.deepEqual(await ask({ ...input, question }), fallback)
  }
  assert.equal(calls, 0)
  assert.equal(await db.count('assistant_quotas', {}), 0)
})

test('paid calls share atomic rolling and daily caps, retain legacy counts, and warn once per threshold', async (context) => {
  const warnings = []
  context.mock.method(console, 'warn', message => warnings.push(JSON.parse(message)))
  let time = Date.parse('2026-11-28T10:00:00+08:00')
  const day = Math.floor((time + 8 * 3600_000) / 86400_000)
  let calls = 0
  const { db, ask } = fixture(async () => {
    calls++
    return [1]
  }, () => time)
  await db.set('materials', input.materialId, source)
  const visitor = hash(day, userKey('demo-student'))
  await db.set('assistant_quotas', 'pilot', { day, count: 6, actors: { [visitor]: 6 } })
  const batch = size => Promise.all(Array.from({ length: size }, () => ask()))
  const accepted = rows => rows.filter(row => row.data?.mode === 'model').length
  assert.equal(accepted(await batch(16)), 12)
  for (let window = 1; window < 4; window++) {
    time += 60_000
    assert.equal(accepted(await batch(12)), 12)
  }
  time += 60_000
  assert.equal(accepted(await batch(12)), 6)
  assert.deepEqual(await ask(), fallback)
  assert.equal(calls, 54)
  const others = await Promise.all(Array.from({ length: 543 }, (_, i) => ask(input, `guest-${i}`)))
  assert.equal(accepted(others), 540)
  assert.equal(calls, 594)
  assert.equal((await db.get('assistant_quotas', 'pilot')).count, 600)
  assert.equal(await db.count('assistant_quotas', {}), 1)
  assert.deepEqual(warnings, [
    ['actor_minute', 'throttled', 12, 12],
    ['actor_day', 'near_limit', 48, 60],
    ['actor_day', 'limit_reached', 60, 60],
    ['pilot_day', 'near_limit', 480, 600],
    ['pilot_day', 'limit_reached', 600, 600],
  ].map(([scope, state, used, limit]) => ({ event: 'campus_assistant_usage', day, scope, state, used, limit })))
})

test('the rolling minute crosses Beijing midnight while the daily counters reset', async (context) => {
  const warn = context.mock.method(console, 'warn', () => {})
  const db = memoryDb()
  const midnight = Date.parse('2026-11-29T00:00:00+08:00')
  const reserve = (time, actor = 'guest') => reserveCall(db, actor, midnight + time)
  for (let i = 0; i < 7; i++)
    assert.equal(await reserve(-45_000), true)
  for (let i = 0; i < 5; i++)
    assert.equal(await reserve(-5_000), true)
  assert.equal(await reserve(10_000), false)
  assert.equal(await reserve(10_000, 'other'), true)
  assert.equal(await reserve(14_999), false)
  for (let i = 0; i < 7; i++)
    assert.equal(await reserve(15_000), true)
  assert.equal(await reserve(15_000), false)
  assert.equal((await db.get('assistant_quotas', 'pilot')).count, 8)
  assert.equal(warn.mock.callCount(), 1)
})

test('only committed reservations log warnings and a logging error does not invalidate a reservation', async (context) => {
  const db = memoryDb()
  const now = Date.parse('2026-11-28T12:00:00+08:00')
  const day = Math.floor((now + 8 * 3600_000) / 86400_000)
  await db.set('assistant_quotas', 'pilot', { day, count: 479, actors: {} })
  const warn = context.mock.method(console, 'warn', () => {
    throw new Error('mock log sink unavailable')
  })
  const retryingDb = {
    async transaction(callback) {
      await assert.rejects(db.transaction(async (tx) => {
        await callback(tx)
        assert.equal(warn.mock.callCount(), 0)
        throw new Error('mock transaction conflict')
      }), /mock transaction conflict/)
      return db.transaction(callback)
    },
  }
  assert.equal(await reserveCall(retryingDb, 'guest', now), true)
  assert.equal(warn.mock.callCount(), 1)
  assert.equal((await db.get('assistant_quotas', 'pilot')).count, 480)
})

test('provider token accounting records only measured counts and tolerates missing usage or an unavailable log', async (context) => {
  const entries = []
  const logger = context.mock.method(console, 'info', line => entries.push(JSON.parse(line)))
  let usage = { prompt_tokens: 280, completion_tokens: 18, prompt_cache_hit_tokens: 64, other: 'ignored' }
  const select = createDeepSeekSelector({ CAMPUS_ASSISTANT_MODEL_ENABLED: '1', DEEPSEEK_API_KEY: 'mock' }, async () => ({
    ok: true,
    json: async () => ({ usage, choices: [{ finish_reason: 'stop', message: { content: '{"passages":[1]}' } }] }),
  }))
  const ask = () => select('资料室怎么走？', '资料室', [{ label: '位置', body: '在一楼。' }])
  assert.deepEqual(await ask(), [1])
  assert.deepEqual(entries, [{ event: 'campus_assistant_tokens', input: 280, output: 18, cachedInput: 64 }])
  usage = undefined
  assert.deepEqual(await ask(), [1])
  assert.equal(entries.length, 1)
  usage = { prompt_tokens: 281, completion_tokens: 18 }
  logger.mock.mockImplementation(() => {
    throw new Error('log unavailable')
  })
  assert.deepEqual(await ask(), [1])
})

test('DeepSeek provider uses an opt-in server credential and one bounded JSON request; blank and truncated output fall back', async () => {
  let calls = 0
  let content = '{"passages":[1]}'
  let finish = 'stop'
  const env = { CAMPUS_ASSISTANT_MODEL_ENABLED: '1', DEEPSEEK_API_KEY: 'mock-key' }
  const send = async (url, opts) => {
    calls++
    assert.equal(url, 'https://api.deepseek.com/chat/completions')
    assert.equal(opts.headers.Authorization, 'Bearer mock-key')
    const body = JSON.parse(opts.body)
    assert.equal(body.response_format.type, 'json_object')
    assert.equal(body.max_tokens, 64)
    assert.equal(body.tools, undefined)
    assert.ok(opts.signal)
    return { ok: true, json: async () => ({ choices: [{ finish_reason: finish, message: { content } }] }) }
  }
  assert.equal(createDeepSeekSelector({ ...env, CAMPUS_ASSISTANT_MODEL_ENABLED: '0' }, send), undefined)
  assert.equal(createDeepSeekSelector({ ...env, DEEPSEEK_API_KEY: '' }, send), undefined)
  const { db, ask } = fixture(createDeepSeekSelector(env, send))
  await db.set('materials', input.materialId, source)
  assert.equal((await ask()).data.mode, 'model')
  content = ' '
  assert.deepEqual(await ask(), fallback)
  finish = 'length'
  content = '{"passages":[1]}'
  assert.deepEqual(await ask(), fallback)
  assert.equal(calls, 3)
})
