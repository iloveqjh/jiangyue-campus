const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const http = require('node:http')
const https = require('node:https')
const { createRequire } = require('node:module')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { createDatabase } = require('../lib/db')
const { parseWechatResult } = require('../lib/moderation')
const { envelope, fakeWechat } = require('../test-support/wechat-moderation')

// Run the actual installed cloud-package dependency graph. Missing SDK
// dependencies fail this gate rather than silently skipping it. Only the
// request/provider boundary is replaced: no Cloud authorization/network claim.
const sdkEntry = require.resolve('wx-server-sdk')
const nodeRequire = createRequire(createRequire(sdkEntry).resolve('@cloudbase/node-sdk'))

test('installed wx SDK keeps document/query/transaction and moderation contracts compatible', async (t) => {
  const escapedRequests = []
  const refuseNetwork = () => {
    escapedRequests.push('unexpected external request')
    throw new Error('SDK surface test must not make external requests')
  }
  for (const transport of [http, https]) {
    t.mock.method(transport, 'request', refuseNetwork)
    t.mock.method(transport, 'get', refuseNetwork)
  }
  if (typeof globalThis.fetch === 'function')
    t.mock.method(globalThis, 'fetch', refuseNetwork)
  const cloud = require('wx-server-sdk')
  assert.equal(require('wx-server-sdk/package.json').version, require('../package.json').dependencies['wx-server-sdk'])
  // Initialization performs an asynchronous runtime preflight. Supply a
  // synthetic SCF runtime so it cannot probe Tencent's metadata host; the real
  // HTTP metadata implementation is exercised by the loopback test below.
  const previousRuntime = process.env.TENCENTCLOUD_RUNENV
  process.env.TENCENTCLOUD_RUNENV = 'SCF'
  try {
    cloud.init({ env: 'synthetic-sdk-compatibility' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(nodeRequire('./utils/cloudplatform').hasPreflight(), true)
  }
  finally {
    if (previousRuntime === undefined)
      delete process.env.TENCENTCLOUD_RUNENV
    else
      process.env.TENCENTCLOUD_RUNENV = previousRuntime
  }
  assert.equal(typeof cloud.getWXContext, 'function')
  assert.equal(typeof cloud.getWXContext(), 'object')
  assert.ok(cloud.DYNAMIC_CURRENT_ENV)
  const sdkDb = cloud.database()
  const protobuf = createRequire(sdkEntry)('protobufjs/minimal')
  const { Db } = nodeRequire('@cloudbase/database')
  const requestClass = Db.reqClass
  const provider = sdkDb.cloud.provider.api
  const openApi = provider.callWXOpenAPI
  const requests = []
  const checks = []
  const campusAccountDocuments = new Map()
  let empty = false
  let readError
  let writeError
  let commitConflict = false
  let documentConflict
  let transactionCount = 0
  let moderationResponse = envelope()
  let providerError
  let providerDelay
  Db.reqClass = class {
    async send(action, input = {}) {
      requests.push({ action, input })
      if (action === 'database.startTransaction')
        return { transactionId: `synthetic-tx-${++transactionCount}` }
      if (action === 'database.commitTransaction' && commitConflict) {
        commitConflict = false
        return { code: 'DATABASE_TRANSACTION_CONFLICT', message: 'synthetic commit conflict' }
      }
      if (['database.commitTransaction', 'database.abortTransaction'].includes(action))
        return { requestId: 'synthetic-request' }
      if (input.transactionId && action === documentConflict?.action && documentConflict.remaining-- > 0) {
        return { code: documentConflict.code || 'DATABASE_TRANSACTION_CONFLICT', message: documentConflict.message }
      }
      if (input.collectionName === 'campus_accounts') {
        const { _id } = JSON.parse(input.query)
        assert.match(_id, /^u_[0-9a-f]{64}$/)
        if (action === 'database.getDocument') {
          const row = campusAccountDocuments.get(_id)
          return { data: { list: row ? [JSON.stringify({ ...row, _id })] : [] }, requestId: 'synthetic-account-read' }
        }
        assert.equal(action, 'database.modifyDocument')
        assert.ok(input.transactionId)
        assert.equal(input.merge, false)
        assert.equal(input.upsert, true)
        const data = JSON.parse(input.data)
        assert.equal(Object.hasOwn(data, '_id'), false)
        campusAccountDocuments.set(_id, data)
        return { data: { updated: 1, upsert_id: _id }, requestId: 'synthetic-account-set' }
      }
      if (action === 'database.getDocument') {
        if (readError) {
          if (readError instanceof Error)
            throw readError
          return readError
        }
        const query = typeof input.query === 'string' ? JSON.parse(input.query) : input.query
        return { data: { list: empty ? [] : [JSON.stringify({ _id: query?._id || 'post', createdAt: 100, visibility: 'active' })] }, requestId: 'synthetic-request' }
      }
      if (action === 'database.modifyDocument' && writeError)
        return writeError
      if (action === 'database.modifyDocument')
        return { data: { updated: 1, upsert_id: 'synthetic' }, requestId: 'synthetic-request' }
      if (action === 'database.calculateDocument')
        return { data: { total: 0 }, requestId: 'synthetic-request' }
      throw new Error(`Unstubbed SDK request: ${action}`)
    }
  }
  provider.callWXOpenAPI = async (input) => {
    checks.push(input)
    if (providerError)
      throw providerError
    if (providerDelay)
      await providerDelay
    return { contentType: 'application/json', respData: Buffer.from(JSON.stringify(moderationResponse)) }
  }
  try {
    const db = createDatabase(sdkDb)
    assert.equal((await db.get('posts', 'post'))._id, 'post')
    empty = true
    assert.equal(await db.get('posts', 'missing'), undefined)
    empty = false
    readError = new Error('synthetic transport timeout')
    await assert.rejects(db.get('posts', 'post'), /synthetic transport timeout/)
    readError = undefined
    readError = { code: 'DATABASE_COLLECTION_NOT_EXIST', message: 'synthetic missing collection' }
    await assert.rejects(db.get('posts', 'post'), error => error.errCode === -502005)
    readError = undefined
    await db.set('posts', 'post', { _id: 'post', content: '合成公开内容' })
    writeError = { code: 'DATABASE_REQUEST_FAILED', message: 'synthetic write failure' }
    await assert.rejects(db.set('posts', 'post', { _id: 'post', content: '不得虚报成功' }), error => error.errCode === -502001)
    await assert.rejects(db.transaction(tx => tx.set('posts', 'post', { _id: 'post', content: '不得虚报提交' })), error => error.errCode === -502001)
    assert.ok(requests.some(request => request.action === 'database.abortTransaction'))
    writeError = undefined
    const page = await db.list('posts', { visibility: 'active' }, { fields: { _id: true, authorUserId: true }, limit: 21, cursor: { time: 101, id: 'post_z' } })
    assert.equal(page[0]._id, 'post')
    assert.ok(JSON.stringify(requests.at(-1).input).includes('authorUserId'))
    const feed = await db.feedPosts({ 'visibility': 'active', 'context.id': 'course:synthetic' }, {
      fields: { editHistory: false },
      since: 1,
      until: 150,
      cursor: { time: 120, id: 'post_z' },
      newer: { time: 5, id: 'post_a' },
      limit: 24,
    })
    assert.equal(feed[0]._id, 'post')
    const feedQuery = JSON.stringify(requests.at(-1).input)
    for (const token of ['editHistory', 'course:synthetic', 'post_z', 'post_a', '$gte', '$lte', '$lt', '$gt'])
      assert.ok(feedQuery.includes(token), `SDK feed query includes ${token}`)
    assert.equal((await db.getMany('posts', ['post'], { editHistory: false })).length, 1)
    assert.ok(JSON.stringify(requests.at(-1).input).includes('editHistory'))
    assert.equal(await db.count('posts', {}), 0)
    await db.markAllRead('recipient', 100)
    await db.updateNotifications('recipient', ['notice'], { deleted: true })
    await db.transaction(async (tx) => {
      assert.equal('list' in tx, false)
      assert.equal((await tx.get('users', 'user'))._id, 'user')
      await tx.set('users', 'user', { _id: 'user', role: 'user' })
    })
    const commits = requests.filter(request => request.action === 'database.commitTransaction')
    assert.equal(commits.length, 1)
    assert.equal(commits[0].input.transactionId, 'synthetic-tx-2')
    const txRequests = requests.filter(request => request.input.transactionId === commits[0].input.transactionId && request.action.includes('Document'))
    assert.equal(txRequests.length, 2)
    for (const request of txRequests)
      assert.equal(typeof request.input.query, 'string', 'transaction must construct document operations')
    const writes = requests.filter(request => request.action === 'database.modifyDocument')
    assert.ok(writes.some(request => request.input.merge === false && request.input.upsert === true))
    assert.ok(writes.some(request => request.input.merge === true && request.input.upsert === false))
    commitConflict = true
    let callbacks = 0
    await db.transaction(async (tx) => {
      callbacks++
      await tx.get('users', 'user')
    })
    assert.equal(callbacks, 2, 'the real installed SDK must retry its commit-conflict code')
    for (const operation of ['get', 'set']) {
      for (const message of ['database transaction conflict', 'Transaction conflict. Request failed with code DATABASE_TRANSACTION_CONFLICT']) {
        documentConflict = { action: operation === 'get' ? 'database.getDocument' : 'database.modifyDocument', remaining: 1, message }
        let documentAttempts = 0
        await db.transaction(async (tx) => {
          documentAttempts++
          if (operation === 'get')
            await tx.get('users', 'user')
          else
            await tx.set('users', 'user', { _id: 'user', role: 'user' })
        })
        assert.equal(documentAttempts, 2, `document conflicts must reach transaction retry: ${operation}, ${message}`)
      }
    }
    for (const failure of [
      { message: 'synthetic generic system error' },
      { message: 'DATABASE_TRANSACTION_CONFLICT', code: 'DATABASE_REQUEST_FAILED' },
    ]) {
      documentConflict = { action: 'database.modifyDocument', remaining: 1, ...failure }
      let attempts = 0
      await assert.rejects(db.transaction(async (tx) => {
        attempts++
        await tx.set('users', 'user', { _id: 'user', role: 'user' })
      }))
      assert.equal(attempts, 1, 'generic errors and a different provider code must not be retried')
    }
    documentConflict = { action: 'database.modifyDocument', remaining: 10, message: 'Transaction conflict. Request failed with code DATABASE_TRANSACTION_CONFLICT' }
    let exhaustedAttempts = 0
    await assert.rejects(db.transaction(async (tx) => {
      exhaustedAttempts++
      await tx.set('users', 'user', { _id: 'user', role: 'user' })
    }), { code: 'DATABASE_TRANSACTION_CONFLICT' })
    assert.equal(exhaustedAttempts, 4, 'retry remains bounded by the installed SDK default')
    documentConflict = undefined

    // Exercise the shipped credential/session document through the installed
    // SDK's real serialization and transaction surfaces, using only synthetic identities.
    const api = createApi(db, { now: () => 1_800_000_000_000 })
    const invoke = (owner, action, input) => api({ action, input }, owner)
    const credentials = { studentNumber: '00TEST123', password: 'SDK synthetic password' }
    const a = (await invoke('sdk-account-a', 'registerCampusAccount', credentials)).data
    const b = (await invoke('sdk-account-b', 'registerCampusAccount', credentials)).data
    assert.equal(campusAccountDocuments.size, 2)
    const change = { studentNumber: credentials.studentNumber, newPassword: 'SDK changed password' }
    const reset = (await invoke('sdk-account-b', 'resetCampusPassword', change)).data
    assert.ok(reset.token)
    assert.deepEqual((await invoke('sdk-account-b', 'getCampusAccountSession', { token: b.token })).data, { authenticated: false })
    assert.deepEqual((await invoke('sdk-account-a', 'getCampusAccountSession', { token: reset.token })).data, { authenticated: false })
    const originalSession = await invoke('sdk-account-a', 'getCampusAccountSession', { token: a.token })
    assert.deepEqual(originalSession.data, { authenticated: true, expiresAt: a.expiresAt, maskedStudentNumber: '00****23' })
    assert.equal((await invoke('sdk-account-a', 'loginCampusAccount', { ...credentials, password: change.newPassword })).error.code, 'INVALID_CREDENTIALS')
    assert.equal((await invoke('sdk-account-a', 'loginCampusAccount', credentials)).ok, true)
    const input = { openid: 'synthetic-openid', content: '合成审核文本', version: 2 }
    const callSdk = scene => cloud.openapi.security.msgSecCheck({ ...input, scene })
    for (const scene of [1, 2, 3]) {
      assert.deepEqual(await callSdk(scene), {
        errCode: 0,
        errMsg: 'openapi.security.msgSecCheck:ok',
        traceId: 'synthetic-trace',
        detail: [{ strategy: 'synthetic-strategy', errcode: 0, suggest: 'pass', label: 100 }],
        result: { suggest: 'pass', label: 100 },
      })
    }
    const bodies = checks.map((check) => {
      assert.equal(check.api, 'security.msgSecCheck')
      const message = protobuf.roots.default.CommApiData.decode(check.data)
      return Object.fromEntries(message.openapiData.pairs.map(pair => [pair.key, JSON.parse(Buffer.from(pair.value).toString())]))
    })
    assert.deepEqual(bodies.map(body => body.scene), [1, 2, 3])
    assert.ok(bodies.every(body => body.openid === 'synthetic-openid' && body.version === 2))
    const noCaseConversion = await cloud.openapi({ convertCase: false }).security.msgSecCheck({ ...input, scene: 3 })
    assert.equal(noCaseConversion.trace_id, 'synthetic-trace')
    assert.equal(noCaseConversion.errCode, 0)
    assert.equal(Object.hasOwn(noCaseConversion, 'errcode'), false, 'disabling case conversion does not preserve errcode')
    const rawCheck = { kind: 'post', content: input.content, openid: input.openid }
    const rawAdapter = fakeWechat(() => moderationResponse)
    for (const [response, expected] of [
      [envelope(), 'pass'],
      [envelope('review'), 'review'],
      [envelope('risky'), 'risky'],
      [{ ...envelope(), errcode: undefined }, 'error'],
      [{ ...envelope(), errcode: null }, 'error'],
      [{ ...envelope(), errcode: false }, 'error'],
      [envelope('unknown'), 'error'],
      [{ ...envelope(), result: { suggest: 'pass' } }, 'error'],
      [{ ...envelope(), trace_id: undefined }, 'error'],
      [{ ...envelope(), result: undefined }, 'error'],
    ]) {
      moderationResponse = response
      const sdkResponse = await callSdk(3)
      assert.equal(sdkResponse.errCode, 0, 'SDK normalizes every falsy code')
      assert.equal(Object.hasOwn(sdkResponse, 'errcode'), false)
      assert.equal(Object.hasOwn(sdkResponse, 'trace_id'), false)
      assert.equal(sdkResponse.traceId, response.trace_id)
      assert.deepEqual(sdkResponse.result, response.result)
      assert.equal(parseWechatResult(sdkResponse), 'error', 'normalized envelopes are never evidence of pass')
      assert.equal(await rawAdapter.check(rawCheck), expected, JSON.stringify(response))
    }
    moderationResponse = { ...envelope(), errcode: 45009 }
    await assert.rejects(callSdk(3), error => error.errCode === 45009)
    assert.equal(await rawAdapter.check(rawCheck), 'error')
    moderationResponse = { ...envelope(), errcode: 48001 }
    await assert.rejects(callSdk(3), error => error.errCode === 48001)
    assert.equal(await rawAdapter.check(rawCheck), 'error')

    // The locked SDK can leave its promise pending on a stalled provider.
    let finish
    providerDelay = new Promise((resolve) => {
      finish = resolve
    })
    moderationResponse = envelope()
    const sdkPending = callSdk(3)
    const timeoutAdapter = fakeWechat(() => providerDelay.then(() => moderationResponse), { timeoutMs: 10 })
    assert.equal(await timeoutAdapter.check(rawCheck), 'error')
    finish()
    assert.equal((await sdkPending).errCode, 0)

    providerError = { errCode: -604101, errMsg: 'synthetic cloud permission error' }
    await assert.rejects(callSdk(3), error => error.errCode === -604101)
    assert.deepEqual(escapedRequests, [], 'SDK construction and stubbed calls must not escape to real HTTP/HTTPS or fetch')
  }
  finally {
    Db.reqClass = requestClass
    provider.callWXOpenAPI = openApi
  }
})

test('the installed Axios override preserves CloudBase metadata text/JSON reads, HTTP errors and timeouts', async () => {
  const expected = require('../package.json').overrides['@cloudbase/node-sdk'].axios
  assert.equal(nodeRequire('axios/package.json').version, expected)
  const metadata = nodeRequire('./utils/metadata')
  const previousBase = metadata.kMetadataBaseUrl
  const requests = []
  const server = http.createServer((request, response) => {
    requests.push(request.url)
    if (request.url.endsWith('/meta-data/app-id')) {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('123456789')
    }
    else if (request.url.includes('/security-credentials/')) {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ Code: 'Success', Token: 'synthetic-token' }))
    }
    else if (request.url.endsWith('/failure')) {
      response.writeHead(503)
      response.end('synthetic failure')
    }
    else if (!request.url.endsWith('/timeout')) {
      response.writeHead(404)
      response.end()
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  metadata.kMetadataBaseUrl = `http://127.0.0.1:${server.address().port}`
  try {
    const appId = await metadata.lookup(metadata.kAppIdPath, { timeout: 1000, proxy: false })
    // Axios parses numeric text as a number; CloudBase's real validator accepts it.
    assert.equal(appId, 123456789)
    assert.equal(metadata.isAppId(appId), true)
    assert.deepEqual(await metadata.lookup(`${metadata.kSecurityCredentialsPath}/SyntheticRole`, { timeout: 1000, proxy: false }), { Code: 'Success', Token: 'synthetic-token' })
    await assert.rejects(metadata.lookup('failure', { timeout: 1000, proxy: false }), error => error.response?.status === 503)
    await assert.rejects(metadata.lookup('timeout', { timeout: 100, proxy: false }), error => error.code === 'ECONNABORTED')
    assert.deepEqual(requests, ['/latest/meta-data/app-id', '/latest/meta-data/cam/security-credentials/SyntheticRole', '/latest/failure', '/latest/timeout'])
  }
  finally {
    metadata.kMetadataBaseUrl = previousBase
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
})

test('the installed lodash.unset override preserves ordinary deletions and refuses prototype traversal paths', () => {
  const databaseRequire = createRequire(nodeRequire.resolve('@cloudbase/database'))
  const expected = require('../package.json').overrides['@cloudbase/database']['lodash.unset']
  assert.equal(databaseRequire('lodash.unset/package.json').version, expected)
  const unset = databaseRequire('lodash.unset')
  const ordinary = { group: { items: [{ keep: 1, remove: 2 }] } }
  assert.equal(unset(ordinary, 'group.items[0].remove'), true)
  assert.deepEqual(ordinary, { group: { items: [{ keep: 1 }] } })
  assert.equal(unset(ordinary, ['group', 'items', '0', 'keep']), true)
  assert.deepEqual(ordinary, { group: { items: [{}] } })
  // Use private synthetic prototypes, so even a security regression does not
  // mutate Object.prototype or affect another test's native object behaviour.
  for (const path of ['__proto__.sentinel', ['__proto__', 'sentinel'], [['__proto__'], 'sentinel']]) {
    const prototype = { sentinel: 'protected' }
    const target = Object.create(prototype)
    assert.equal(unset(target, path), false)
    assert.equal(prototype.sentinel, 'protected')
  }
  for (const path of ['constructor.prototype.sentinel', ['constructor', 'prototype', 'sentinel'], [['constructor'], ['prototype'], 'sentinel']]) {
    const prototype = { sentinel: 'protected' }
    const target = { constructor: { prototype } }
    assert.equal(unset(target, path), false)
    assert.equal(prototype.sentinel, 'protected')
  }
})

test('the installed CloudBase setter preserves field paths while blocking prototype pollution', () => {
  const databaseRequire = createRequire(nodeRequire.resolve('@cloudbase/database'))
  const set = databaseRequire('lodash.set')
  const setRequire = createRequire(databaseRequire.resolve('lodash.set'))
  assert.equal(setRequire('lodash/package.json').version, '4.18.1')
  assert.equal(typeof set, 'function')
  const document = {}
  assert.equal(set(document, 'group.items[0].name', '合成字段'), document)
  set(document, ['group', 'items', 0, 'count'], 2)
  set(document, 'literal.with.dots', 3)
  set(document, 'literal.with.dots', 4)
  assert.deepEqual(document, { group: { items: [{ name: '合成字段', count: 2 }] }, literal: { with: { dots: 4 } } })
  const literal = { 'literal.with.dots': 1 }
  set(literal, 'literal.with.dots', 2)
  assert.deepEqual(literal, { 'literal.with.dots': 2 })
  for (const path of ['__proto__.sentinel', '["__proto__"].sentinel', ['__proto__', 'sentinel'], [['__proto__'], 'sentinel']]) {
    const prototype = { sentinel: 'protected' }
    const target = Object.create(prototype)
    assert.equal(set(target, path, 'unsafe'), target)
    assert.equal(prototype.sentinel, 'protected')
  }
  for (const path of ['constructor.prototype.sentinel', ['constructor', 'prototype', 'sentinel'], [['constructor'], ['prototype'], 'sentinel']]) {
    const prototype = { sentinel: 'protected' }
    const target = { constructor: { prototype } }
    assert.equal(set(target, path, 'unsafe'), target)
    assert.equal(prototype.sentinel, 'protected')
  }
})
