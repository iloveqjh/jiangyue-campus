const assert = require('node:assert/strict')
const http = require('node:http')
const https = require('node:https')
const { createRequire } = require('node:module')
const test = require('node:test')
const { createDatabase } = require('../lib/db')

// Exercise the installed, locked SDK at its provider request boundary. These
// tests never acquire credentials or access a real CloudBase environment.
test('privacy scan and transactional remove keep the actual wx SDK contract', async (t) => {
  let externalCalls = 0
  const refuseNetwork = () => {
    externalCalls++
    throw new Error('Privacy SDK contract test must not use external requests')
  }
  for (const transport of [http, https]) {
    t.mock.method(transport, 'request', refuseNetwork)
    t.mock.method(transport, 'get', refuseNetwork)
  }
  if (typeof globalThis.fetch === 'function')
    t.mock.method(globalThis, 'fetch', refuseNetwork)

  const previousRuntime = process.env.TENCENTCLOUD_RUNENV
  process.env.TENCENTCLOUD_RUNENV = 'SCF'
  const cloud = require('wx-server-sdk')
  try {
    cloud.init({ env: 'synthetic-privacy-contract' })
    await new Promise(resolve => setImmediate(resolve))
  }
  finally {
    if (previousRuntime === undefined)
      delete process.env.TENCENTCLOUD_RUNENV
    else
      process.env.TENCENTCLOUD_RUNENV = previousRuntime
  }
  const sdkDb = cloud.database()
  const sdkRequire = createRequire(require.resolve('wx-server-sdk'))
  const nodeRequire = createRequire(sdkRequire.resolve('@cloudbase/node-sdk'))
  const databaseRequire = createRequire(nodeRequire.resolve('@cloudbase/database'))
  const { EJSON } = databaseRequire('bson')
  const { Db } = nodeRequire('@cloudbase/database')
  const originalRequest = Db.reqClass
  const calls = []
  let transactionNumber = 0
  let removeFailure
  let queryFailure
  let conflictsRemaining = 0
  Db.reqClass = class {
    async send(action, input = {}) {
      calls.push({ action, input })
      if (action === 'database.startTransaction')
        return { transactionId: `synthetic-privacy-tx-${++transactionNumber}` }
      if (['database.commitTransaction', 'database.abortTransaction'].includes(action))
        return { requestId: 'synthetic-request' }
      if (action === 'database.removeDocument') {
        if (conflictsRemaining-- > 0)
          return { code: 'DATABASE_TRANSACTION_CONFLICT', message: 'Transaction conflict. Request failed with code DATABASE_TRANSACTION_CONFLICT' }
        if (removeFailure)
          return removeFailure
        return { data: { deleted: 1 }, requestId: 'synthetic-request' }
      }
      if (action === 'database.getDocument') {
        if (queryFailure)
          return queryFailure
        return { data: { list: [JSON.stringify({ _id: 'legacy_01', ownerUserId: 'synthetic-owner' })] }, requestId: 'synthetic-request' }
      }
      throw new Error(`Unexpected privacy SDK request: ${action}`)
    }
  }
  try {
    const db = createDatabase(sdkDb)
    await t.test('author lookup distinguishes visibility from displayed public profiles in the installed SDK', async () => {
      const ids = Array.from({ length: 24 }, (_, i) => `synthetic_author_${i}`)
      const visibility = { publicUserId: 1, deletion: 1 }
      const publicProfile = { ...visibility, displayName: 1, usesDefaultNickname: 1, major: 1, className: 1, avatar: 1 }
      for (const [includeProfiles, expected] of [[undefined, visibility], [true, publicProfile]]) {
        await db.accountsByPublicIds(ids, 49, includeProfiles)
        const request = calls.filter(call => call.action === 'database.getDocument').at(-1)
        assert.equal(request.input.limit, 49)
        assert.deepEqual(EJSON.parse(request.input.query), { publicUserId: { $in: ids } })
        assert.deepEqual(EJSON.parse(request.input.projection), expected)
      }
    })
    await t.test('comment query excludes unrelated private legacy rows before pagination in the actual SDK', async () => {
      for (const ascending of [false, true]) {
        for (const includePrivate of [false, true]) {
          await db.commentRows('synthetic-post', 'synthetic-user', { cursor: { time: 123, id: 'comment_x' }, limit: 17, ascending, includePrivate })
          const request = calls.filter(call => call.action === 'database.getDocument').at(-1)
          assert.deepEqual(EJSON.parse(request.input.order), { createdAt: ascending ? 1 : -1, _id: ascending ? 1 : -1 })
          assert.equal(request.input.limit, 17)
          const query = EJSON.parse(request.input.query)
          const serialized = JSON.stringify(query)
          assert.ok(serialized.includes('synthetic-post'))
          assert.ok(serialized.includes('"$exists":false'))
          assert.ok(serialized.includes('"audience":"public"'))
          assert.equal(serialized.includes('"authorUserId":"synthetic-user"'), includePrivate)
          assert.equal(serialized.includes('"privateRecipientUserId":"synthetic-user"'), includePrivate)
          const comparison = ascending ? '$gt' : '$lt'
          assert.ok(serialized.includes(`"${comparison}":123`))
          assert.ok(serialized.includes(`"${comparison}":"comment_x"`))
          assert.equal(request.input.transactionId, undefined)
        }
      }
    })
    await t.test('recycle query serializes the author fence and compound descending keyset in the real SDK', async () => {
      await db.recyclePosts('synthetic-owner', { until: 1000, cursor: { time: 500, id: 'trash-key' }, limit: 21 })
      const request = calls.filter(call => call.action === 'database.getDocument').at(-1)
      assert.deepEqual(EJSON.parse(request.input.order), { 'trash.at': -1, '_id': -1 })
      assert.equal(request.input.limit, 21)
      assert.deepEqual(EJSON.parse(request.input.query), { $and: [
        { authorUserId: 'synthetic-owner', visibility: { $in: ['trashed', 'hidden'] }, $and: [{ 'trash.at': { $gte: 0 } }, { 'trash.at': { $lte: 1000 } }] },
        { $or: [{ 'trash.at': { $lt: 500 } }, { 'trash.at': 500, '_id': { $lt: 'trash-key' } }] },
      ] })
      assert.equal(request.input.transactionId, undefined)
    })
    await t.test('scan uses only the document id and includes records without createdAt', async () => {
      const rows = await db.scan('requests', { after: 'legacy_00', limit: 12 })
      assert.deepEqual(rows, [{ _id: 'legacy_01', ownerUserId: 'synthetic-owner' }])
      const request = calls.filter(call => call.action === 'database.getDocument').at(-1)
      assert.deepEqual(EJSON.parse(request.input.order), { _id: 1 })
      assert.equal(request.input.limit, 12)
      const query = EJSON.parse(request.input.query)
      assert.equal(JSON.stringify(query).includes('createdAt'), false)
      assert.equal(JSON.stringify(query).includes('legacy_00'), true)
      assert.equal(request.input.transactionId, undefined)
    })

    await t.test('remove is a single document in the same committed transaction', async () => {
      await db.transaction(async (tx) => {
        assert.equal('scan' in tx, false)
        assert.equal('list' in tx, false)
        await tx.remove('requests', 'synthetic-owned-request')
      })
      const request = calls.filter(call => call.action === 'database.removeDocument').at(-1)
      assert.equal(request.input.multi, false)
      assert.deepEqual(EJSON.parse(request.input.query), { _id: 'synthetic-owned-request' })
      assert.ok(request.input.transactionId)
      assert.ok(calls.some(call => call.action === 'database.commitTransaction' && call.input.transactionId === request.input.transactionId))
    })

    await t.test('explicit remove conflicts reach bounded SDK retry', async () => {
      conflictsRemaining = 1
      let attempts = 0
      await db.transaction(async (tx) => {
        attempts++
        await tx.remove('requests', 'synthetic-conflict')
      })
      assert.equal(attempts, 2)
      conflictsRemaining = 10
      attempts = 0
      await assert.rejects(db.transaction(async (tx) => {
        attempts++
        await tx.remove('requests', 'synthetic-exhausted-conflict')
      }), { code: 'DATABASE_TRANSACTION_CONFLICT' })
      assert.equal(attempts, 4)
      conflictsRemaining = 0
    })

    await t.test('ordinary deletion and scan failures abort without claiming success', async () => {
      removeFailure = { code: 'DATABASE_REQUEST_FAILED', message: 'Synthetic ordinary remove failure' }
      let attempts = 0
      const beforeAborts = calls.filter(call => call.action === 'database.abortTransaction').length
      await assert.rejects(db.transaction(async (tx) => {
        attempts++
        await tx.remove('requests', 'synthetic-failure')
      }), error => error.errCode === -502001)
      assert.equal(attempts, 1)
      assert.equal(calls.filter(call => call.action === 'database.abortTransaction').length, beforeAborts + 1)
      removeFailure = undefined
      queryFailure = { code: 'DATABASE_COLLECTION_NOT_EXIST', message: 'Synthetic absent collection' }
      await assert.rejects(db.scan('requests', { limit: 12 }), error => error.errCode === -502005 || error.code === 'DATABASE_COLLECTION_NOT_EXIST')
      queryFailure = undefined
    })

    await t.test('query remove cannot provide a bounded deletion batch', async () => {
      const warnings = []
      t.mock.method(console, 'warn', message => warnings.push(String(message)))
      await sdkDb.collection('requests').where({ ownerUserId: 'synthetic-owner' }).limit(1).remove()
      const request = calls.filter(call => call.action === 'database.removeDocument').at(-1)
      assert.equal(request.input.multi, true)
      assert.equal('limit' in request.input, false)
      assert.ok(warnings.some(message => message.includes('not supported in remove()')))
    })
    assert.equal(externalCalls, 0)
  }
  finally {
    Db.reqClass = originalRequest
  }
})
