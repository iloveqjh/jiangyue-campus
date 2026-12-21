const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const test = require('node:test')
const { setImmediate: tick } = require('node:timers/promises')
const { createApi } = require('../lib/api')
const { createWechatModeration } = require('../lib/moderation')
const { memoryDb } = require('../test-support/memory-db')
const { envelope } = require('../test-support/wechat-moderation')

const input = { kind: 'post', openid: 'synthetic-user', content: '合成审核文字' }
const stable = value => Response.json({ access_token: value, expires_in: 7200 })
const expired = () => Response.json({ errcode: 42001 })

function gate() {
  let release
  const promise = new Promise((resolve) => {
    release = resolve
  })
  return { promise, release }
}

function transport({ acquire, check, timeoutMs }) {
  const appId = 'synthetic-app'
  const acquisitions = []
  const checks = []
  let time = 1_800_000_000_000
  const adapter = createWechatModeration({ getWXContext: () => ({ APPID: appId }) }, {
    appId,
    appSecret: 'synthetic-credential',
    now: () => time,
    timeoutMs,
    async fetchResponse(url, request) {
      const endpoint = new URL(url)
      const body = JSON.parse(request.body)
      assert.equal(endpoint.origin, 'https://api.weixin.qq.com')
      assert.equal(request.method, 'POST')
      assert.equal(request.redirect, 'error')
      if (endpoint.pathname === '/cgi-bin/stable_token') {
        const { force_refresh: force, ...credentials } = body
        assert.deepEqual(credentials, { grant_type: 'client_credential', appid: appId, secret: 'synthetic-credential' })
        assert.ok(force === undefined || force === true)
        acquisitions.push(force)
        return acquire(force, acquisitions.length, request.signal)
      }
      assert.equal(endpoint.pathname, '/wxa/msg_sec_check')
      const token = endpoint.searchParams.get('access_token')
      checks.push({ token, body, signal: request.signal })
      return check(token, checks.length)
    },
  })
  function advance(ms) {
    time += ms
  }
  return { adapter, acquisitions, checks, advance }
}

for (const [errcode, status] of [[40001, 200], [40014, 401], [42001, 200]]) {
  test(`P1-3 explicit token rejection ${errcode} on HTTP ${status} forces a new token and retries the same check once`, async () => {
    const f = transport({
      acquire: force => stable(force ? 'replacement' : 'initial'),
      check: token => token === 'initial' ? Response.json({ errcode }, { status }) : Response.json(envelope()),
    })
    assert.equal(await f.adapter.check(input), 'pass')
    assert.deepEqual(f.acquisitions, [undefined, true])
    assert.deepEqual(f.checks.map(check => check.token), ['initial', 'replacement'])
    assert.deepEqual(f.checks[0].body, { openid: input.openid, scene: 3, version: 2, content: input.content })
    assert.deepEqual(f.checks[0].body, f.checks[1].body)
    assert.equal(f.checks[0].signal, f.checks[1].signal, 'retry uses the original deadline')
    assert.equal(await f.adapter.check(input), 'pass')
    assert.deepEqual(f.acquisitions, [undefined, true])
  })
}

test('P1-3 concurrent rejections share a forced acquisition and late old responses preserve the new cache', async () => {
  const received = gate()
  const oldChecks = [gate(), gate(), gate()]
  const refreshing = gate()
  const refreshed = gate()
  const f = transport({
    acquire(force) {
      if (!force)
        return stable('initial')
      refreshing.release()
      return refreshed.promise
    },
    check(token, number) {
      if (token !== 'initial')
        return Response.json(envelope())
      if (number === 3)
        received.release()
      return oldChecks[number - 1].promise
    },
  })
  const checks = oldChecks.map(() => f.adapter.check(input))
  await received.promise
  oldChecks[0].release(expired())
  await refreshing.promise
  oldChecks[1].release(expired())
  await tick()
  assert.deepEqual(f.acquisitions, [undefined, true])
  refreshed.release(stable('replacement'))
  assert.deepEqual(await Promise.all(checks.slice(0, 2)), ['pass', 'pass'])
  oldChecks[2].release(expired())
  assert.equal(await checks[2], 'pass')
  assert.equal(await f.adapter.check(input), 'pass')
  assert.deepEqual(f.acquisitions, [undefined, true])
  assert.deepEqual(f.checks.map(check => check.token), ['initial', 'initial', 'initial', 'replacement', 'replacement', 'replacement', 'replacement'])
})

test('P1-3 a same-value forced response is never sent for review and later recovery respects the cooldown', async () => {
  const f = transport({
    acquire: (_, number) => stable(number < 3 ? 'initial' : 'replacement'),
    check: token => token === 'initial' ? expired() : Response.json(envelope()),
  })
  assert.equal(await f.adapter.check(input), 'error')
  f.advance(29_999)
  assert.deepEqual(await Promise.all([f.adapter.check(input), f.adapter.check(input)]), ['error', 'error'])
  assert.deepEqual(f.acquisitions, [undefined, true])
  assert.deepEqual(f.checks.map(check => check.token), ['initial'])
  f.advance(1)
  assert.equal(await f.adapter.check(input), 'pass')
  assert.deepEqual(f.acquisitions, [undefined, true, true])
  assert.deepEqual(f.checks.map(check => check.token), ['initial', 'replacement'])
})

test('P1-3 an invalid replacement stops after one retry and previously rejected values stay quarantined', async () => {
  const f = transport({
    acquire: (_, number) => stable(['first', 'second', 'first', 'third'][number - 1]),
    check: token => token === 'third' ? Response.json(envelope('review')) : expired(),
  })
  assert.equal(await f.adapter.check(input), 'error')
  assert.deepEqual(f.checks.map(check => check.token), ['first', 'second'])
  f.advance(30_000)
  assert.equal(await f.adapter.check(input), 'error')
  assert.deepEqual(f.checks.map(check => check.token), ['first', 'second'])
  f.advance(30_000)
  assert.equal(await f.adapter.check(input), 'review')
  assert.deepEqual(f.acquisitions, [undefined, true, true, true])
  assert.deepEqual(f.checks.map(check => check.token), ['first', 'second', 'third'])
})

test('P1-3 an ordinary acquisition already in flight cannot reinstall a rejected value', async () => {
  const checking = gate()
  const oldCheck = gate()
  const acquiring = gate()
  const ordinary = gate()
  const f = transport({
    acquire(force, number) {
      if (number === 1)
        return stable('initial')
      if (force)
        return stable('replacement')
      acquiring.release()
      return ordinary.promise
    },
    check(token) {
      if (token !== 'initial')
        return Response.json(envelope())
      checking.release()
      return oldCheck.promise
    },
  })
  const first = f.adapter.check(input)
  await checking.promise
  f.advance(7_200_000)
  const second = f.adapter.check(input)
  await acquiring.promise
  oldCheck.release(expired())
  await tick()
  ordinary.release(stable('initial'))
  assert.deepEqual(await Promise.all([first, second]), ['pass', 'pass'])
  assert.deepEqual(f.acquisitions, [undefined, undefined, true])
  assert.deepEqual(f.checks.map(check => check.token), ['initial', 'replacement', 'replacement'])
})

test('P1-3 network, timeout-shaped, non-token and malformed review failures preserve the token and never refresh', async () => {
  const failures = [
    () => Promise.reject(new Error('synthetic network failure')),
    () => Promise.reject(new DOMException('synthetic timeout', 'TimeoutError')),
    () => new Response('Unauthorized', { status: 401 }),
    () => Response.json({ errcode: 45009 }, { status: 429 }),
    () => Response.json({ errcode: 48001 }),
    () => Response.json({ errcode: '42001' }),
    () => Response.json(envelope(), { status: 503 }),
    () => new Response('{invalid JSON'),
    () => Response.json(envelope('risky')),
  ]
  const f = transport({
    acquire: () => stable('initial'),
    check: (_, number) => failures[number - 1]?.() ?? Response.json(envelope()),
  })
  for (let index = 0; index < failures.length - 1; index++)
    assert.equal(await f.adapter.check(input), 'error')
  assert.equal(await f.adapter.check(input), 'risky')
  assert.equal(await f.adapter.check(input), 'pass')
  assert.deepEqual(f.acquisitions, [undefined])
  assert.equal(f.checks.length, failures.length + 1)
  assert.ok(f.checks.every(check => check.token === 'initial'))
})

test('P1-3 forced token transport, HTTP, JSON and credential failures block without replaying review', async () => {
  for (const bad of [
    () => Promise.reject(new Error('synthetic network failure')),
    () => new Response('Unavailable', { status: 503 }),
    () => new Response('{invalid JSON'),
    () => Response.json({ errcode: 40001 }),
    () => Response.json({ access_token: '', expires_in: 7200 }),
  ]) {
    const f = transport({ acquire: force => force ? bad() : stable('initial'), check: expired })
    assert.equal(await f.adapter.check(input), 'error')
    assert.equal(await f.adapter.check(input), 'error')
    assert.deepEqual(f.acquisitions, [undefined, true])
    assert.deepEqual(f.checks.map(check => check.token), ['initial'])
  }
})

test('P1-3 timed-out forced acquisition cannot trigger a late review or install a late token', async () => {
  const late = gate()
  let refreshSignal
  const f = transport({
    timeoutMs: 25,
    acquire(force, _, signal) {
      if (!force)
        return stable('initial')
      refreshSignal = signal
      return late.promise
    },
    check: expired,
  })
  assert.equal(await f.adapter.check(input), 'error')
  assert.ok(refreshSignal)
  // The shared acquisition has an independent deadline. Simulate a transport ignoring it.
  if (!refreshSignal.aborted) {
    await new Promise((resolve) => {
      const keepAlive = setTimeout(resolve, 50)
      refreshSignal.addEventListener('abort', () => {
        clearTimeout(keepAlive)
        resolve()
      }, { once: true })
    })
  }
  assert.equal(refreshSignal.aborted, true)
  late.release(stable('late'))
  await tick()
  assert.equal(await f.adapter.check(input), 'error')
  assert.deepEqual(f.acquisitions, [undefined, true])
  assert.deepEqual(f.checks.map(check => check.token), ['initial'])
})

test('P1-3 retry timeout stays inside the overall deadline and a late pass cannot change the result', async () => {
  const late = gate()
  const f = transport({
    timeoutMs: 25,
    acquire: force => stable(force ? 'replacement' : 'initial'),
    check: token => token === 'initial' ? expired() : late.promise,
  })
  assert.equal(await f.adapter.check(input), 'error')
  assert.deepEqual(f.checks.map(check => check.token), ['initial', 'replacement'])
  assert.equal(f.checks[0].signal, f.checks[1].signal)
  assert.equal(f.checks[1].signal.aborted, true)
  late.release(Response.json(envelope()))
  await tick()
  assert.deepEqual(f.acquisitions, [undefined, true])
})

test('P1-3 repeated invalid token blocks publish, edit and restore without content, request or notification writes', async () => {
  let healthy = true
  const f = transport({
    acquire: () => stable('initial'),
    check: () => healthy ? Response.json(envelope()) : expired(),
  })
  const db = memoryDb()
  const api = createApi(db, { moderation: f.adapter })
  const call = (action, input) => api({ action, input }, 'synthetic-user')
  assert.equal((await call('activateMyCommunityAccount', { confirm: true })).ok, true)
  const [user] = db.collections.get('users').values()
  await db.set('users', user._id, { ...user, role: 'admin' })
  const publish = clientRequestId => call('createPost', { category: 'dynamic', content: '合成校园内容', clientRequestId })
  const active = (await publish('active')).data
  const hidden = (await publish('hidden')).data
  assert.equal((await call('moderateContent', { targetType: 'post', targetId: hidden.id, visibility: 'hidden' })).ok, true)
  const collections = ['posts', 'comments', 'requests', 'notifications']
  const before = collections.map(name => structuredClone(db.collections.get(name)))
  healthy = false
  assert.equal((await publish('blocked')).error.code, 'MODERATION_UNAVAILABLE')
  const edit = { postId: active.id, category: 'dynamic', content: '合成编辑', expectedRevision: active.editRevision }
  assert.equal((await call('updatePost', edit)).error.code, 'MODERATION_UNAVAILABLE')
  assert.equal((await call('moderateContent', { targetType: 'post', targetId: hidden.id, visibility: 'active' })).error.code, 'MODERATION_UNAVAILABLE')
  assert.deepEqual(collections.map(name => db.collections.get(name)), before)
  assert.deepEqual(f.acquisitions, [undefined, true])
})

test('raw HTTPS moderation rejects duplicate, escaped and nested verdict keys before a pass can be accepted', async () => {
  const normal = JSON.stringify(envelope())
  const responses = [
    normal.replace('"errcode":0', '"errcode":87014,"errcode":0'),
    normal.replace('"errcode":0', '"err\\u0063ode":87014,"errcode":0'),
    normal.replace('"strategy":"synthetic-strategy","errcode":0', '"strategy":"synthetic-strategy","errcode":87014,"errcode":0'),
    normal.replace('"suggest":"pass"', '"suggest":"risky","suggest":"pass"'),
    normal.replace('"suggest":"pass"', '"sugge\\u0073t":"risky","suggest":"pass"'),
  ]
  for (const body of responses) {
    assert.notEqual(body, normal)
    const f = transport({ acquire: () => stable('initial'), check: () => new Response(body) })
    assert.equal(await f.adapter.check(input), 'error')
    assert.equal(f.checks.length, 1, 'ambiguous responses never retry or refresh')
    assert.deepEqual(f.acquisitions, [undefined])
  }
})

test('raw HTTPS moderation rejects ambiguous token fields before sending content', async () => {
  for (const body of [
    '{"access_token":"first","access_token":"last","expires_in":7200}',
    '{"access_to\\u006ben":"first","access_token":"last","expires_in":7200}',
    '{"access_token":"initial","expires_in":60,"expires_in":7200}',
  ]) {
    const f = transport({ acquire: () => new Response(body), check: () => assert.fail('ambiguous credentials must not send content') })
    assert.equal(await f.adapter.check(input), 'error')
    assert.equal(f.checks.length, 0)
    assert.deepEqual(f.acquisitions, [undefined])
  }
})

test('raw HTTPS moderation rejects UTF-8 byte overflow and preserves valid provider decisions', async () => {
  const oversized = JSON.stringify({ ...envelope(), padding: '校'.repeat(22_000) })
  assert.ok(oversized.length < 65_536)
  assert.ok(Buffer.byteLength(oversized) > 65_536)
  const f = transport({ acquire: () => stable('initial'), check: (_, number) => number === 1
    ? new Response(oversized)
    : Response.json(envelope(['pass', 'review', 'risky'][number - 2])) })
  assert.equal(await f.adapter.check(input), 'error')
  for (const decision of ['pass', 'review', 'risky'])
    assert.equal(await f.adapter.check(input), decision)
  assert.deepEqual(f.acquisitions, [undefined])
})
