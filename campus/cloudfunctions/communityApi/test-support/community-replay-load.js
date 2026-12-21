// Same command as community-load.js, using a distinct output file.
// Only the in-memory transaction adapter injects failures or retries.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { Socket } = require('node:net')
const { dirname, join, resolve } = require('node:path')
const process = require('node:process')
const { parseArgs } = require('node:util')
const { loadDb } = require('./community-load-db')
const { scenario } = require('./community-load-fixture')

const { values } = parseArgs({ options: { source: { type: 'string' }, out: { type: 'string' } } })
const lib = values.source ? resolve(values.source, 'cloudfunctions/communityApi/lib') : resolve(__dirname, '../lib')
const output = resolve(values.out)
assert.ok(output.endsWith('.json'))
function blocked() {
  throw new Error('Network disabled during local replay')
}
Socket.prototype.connect = blocked
globalThis.fetch = blocked

const { createApi } = require(join(lib, 'api.js'))
const { ApiError } = require(join(lib, 'validation.js'))
const { actorFromUser, createMediaStore } = require(join(lib, 'media/store.js'))
const digest = input => createHash('sha256').update(input).digest('hex')
const now = 1_800_000_000_000
const environment = 'local-replay'
const policy = { version: environment, maxImages: 9, maxBytes: 1024000, dailyBytes: 40960000, dailyUploads: 100, dailyRequests: 10000, requestsPerMinute: 1000, mimes: ['image/jpeg'], maxEdge: 2048, maxPixels: 4000000, timeZone: 'Asia/Shanghai', sessionMs: 100, finishLeaseMs: 20, reviewMs: 50, unattachedMs: 100, sourceRetentionMs: 25, restoreMs: 200, deleteLeaseMs: 10, deleteRetryMs: 15, deleteAttempts: 2, batchSize: 12 }

function prepare() {
  const { db, put, table, metrics } = loadDb()
  const { tasks } = scenario(lib, 2000)
  const origin = tasks[0].user
  const recipient = tasks[1].user
  const submissions = tasks.filter(task => task.event.action.startsWith('create'))
  const author = ({ publicUserId, displayName }) => ({ publicUserId, displayName })
  put('users', origin)
  put('users', recipient)
  put('posts', { _id: 'post_0', authorUserId: origin.publicUserId, author: author(origin), category: 'dynamic', content: '合成帖子', visibility: 'active', commentCount: 1, createdAt: now - 100, updatedAt: now - 100 })
  put('comments', { _id: 'reply_0_0', authorUserId: recipient.publicUserId, author: author(recipient), postId: 'post_0', visibility: 'active', content: '合成评论', audience: 'public', createdAt: now - 80 })
  for (const { user, event } of submissions) {
    put('users', user)
    // Scope the exact same request id to 200 independent owners.
    event.input.clientRequestId = 'shared-client-request-id'
    for (const id of event.input.mediaAssetIds ?? []) {
      const original = { key: `fixture/${id}`, width: 960, height: 720, mime: 'image/jpeg', bytes: 120000 }
      put('media_assets', { _id: id, id, original, environment, scope: 'community_post', owner: actorFromUser(user), state: 'ready', policyVersion: policy.version, expiresAt: now + 10000, quotaSettled: true, refCount: 0 })
    }
  }
  const media = { environment, store: createMediaStore({ db, environment }), actorFromUser, policy, capabilities: { upload: true } }
  let checks = 0
  const moderation = {
    async check() {
      checks++
      return 'pass'
    },
  }
  const api = createApi(db, { media, now: () => now, moderation, profileSetupRequired: true })
  return { db, api, submissions, recipient, table, metrics, checks: () => checks }
}

function inject(db) {
  const original = db.transaction
  const conflict = new Error('Synthetic transaction conflict')
  const retries = new Set()
  const counts = { afterFifthAsset: 0, afterNotification: 0, afterReceipt: 0, retried: 0 }
  let stage
  db.transaction = async (callback) => {
    let photos = 0
    try {
      return await original(tx => callback({
        get: tx.get,
        async set(name, id, row) {
          await tx.set(name, id, row)
          if (stage === 'middle') {
            if (name === 'media_assets' && ++photos === 5)
              counts.afterFifthAsset++
            else if (name === 'notifications')
              counts.afterNotification++
            else
              return
            throw new ApiError('SIMULATED_ABORT', '本地事务中断')
          }
          if (name !== 'requests')
            return
          if (stage === 'receipt') {
            counts.afterReceipt++
            throw new ApiError('SIMULATED_ABORT', '本地收据中断')
          }
          if (stage === 'retry' && !retries.has(id)) {
            retries.add(id)
            throw conflict
          }
        },
      }))
    }
    catch (error) {
      if (error !== conflict)
        throw error
      counts.retried++
      return original(callback)
    }
  }
  return { counts, setStage: value => (stage = value) }
}

async function main() {
  const { db, api, submissions, recipient, table, metrics, checks } = prepare()
  const fault = inject(db)
  const rows = name => [...table(name).values()]
  const state = () => digest(JSON.stringify(['posts', 'comments', 'requests', 'notifications', 'media_assets'].map(rows)))
  const initial = state()
  const expected = new Map()
  const stages = []
  async function send(stage, copies, expectedCode, modify = input => input) {
    fault.setStage(stage)
    const calls = Array.from({ length: copies }).fill(submissions).flat()
    const results = await Promise.all(calls.map(({ event, user }) => api({ action: event.action, input: modify(event.input) }, user.openid)))
    results.forEach((result, i) => {
      const { user, event } = calls[i]
      if (expectedCode) {
        assert.equal(result.ok, false)
        assert.equal(result.error.code, expectedCode)
        return
      }
      assert.equal(result.ok, true, result.error?.code)
      const row = result.data
      assert.equal(row.author.publicUserId, user.publicUserId)
      assert.equal(row.content, event.input.content)
      if (event.action === 'createPost')
        assert.deepEqual(row.media.map(item => item.id), event.input.mediaAssetIds)
      else
        assert.equal(row.replyToUserId, recipient.publicUserId)
      if (expected.has(user.publicUserId))
        assert.deepEqual(row, expected.get(user.publicUserId))
      else
        expected.set(user.publicUserId, row)
    })
    stages.push({ stage, calls: calls.length, expected: expectedCode ?? 'OK', verified: results.length })
  }
  for (const stage of ['middle', 'receipt']) {
    await send(stage, 1, 'SIMULATED_ABORT')
    assert.equal(state(), initial, 'No partial content, asset, receipt, or notice should survive')
    for (const { user, event } of submissions) {
      const limits = table('users').get(user._id).limits
      const kind = event.action === 'createPost' ? 'post' : 'comment'
      // Review attempts are intentionally charged in their own transaction.
      assert.equal(limits[`moderation-${kind}`].count, stages.length)
      assert.equal(limits[kind], undefined)
    }
  }
  await send('retry', 8)
  assert.deepEqual(fault.counts, { afterFifthAsset: 100, afterNotification: 100, afterReceipt: 200, retried: 200 })
  const published = state()
  const checkCount = checks()
  await send('lostAck', 1)
  await send('changedBody', 1, 'CONFLICT', input => ({ ...input, content: '不同正文' }))
  assert.equal(state(), published)
  assert.equal(checks(), checkCount)
  assert.equal(expected.size, 200)
  assert.equal(new Set([...expected.values()].map(row => row.id)).size, 200)
  assert.equal(table('requests').size, 200)
  assert.equal(table('posts').size, 101)
  assert.equal(table('comments').size, 101)
  assert.equal(table('posts').get('post_0').commentCount, 101)
  assert.equal(table('media_assets').size, 900)
  for (const asset of rows('media_assets')) {
    assert.equal(asset.state, 'attached')
    assert.equal(asset.refCount, 1)
    assert.equal(asset.attachment.postId, expected.get(asset.owner.userId).id)
  }
  for (const { user, event } of submissions) {
    const kind = event.action === 'createPost' ? 'post' : 'comment'
    assert.equal(table('users').get(user._id).limits[kind].count, 1)
  }
  assert.equal(table('notifications').size, 100)
  const seen = new Set()
  let cursor
  let pages = 0
  do {
    const response = await api({ action: 'listNotifications', input: { cursor, includeFeedback: true } }, recipient.openid)
    assert.equal(response.ok, true)
    const data = response.data
    assert.ok(++pages <= 5)
    assert.equal(data.unreadCount, 100)
    for (const item of data.items) {
      assert.equal(item.recipientUserId, recipient.publicUserId)
      assert.equal(item.type, 'comment_reply')
      assert.equal(item.commentId, expected.get(item.actor.publicUserId).id)
      assert.equal(item.preview, expected.get(item.actor.publicUserId).content)
      assert.equal(item.postPreview, '合成帖子')
      assert.ok(!item.commentUnavailable && !item.targetUnavailable && !seen.has(item.commentId))
      seen.add(item.commentId)
    }
    cursor = data.cursor
  } while (cursor)
  assert.equal(seen.size, 100)
  const files = ['api.js', 'comment-storage.js', 'media-posts.js', 'media/attachments.js', 'media/store.js', 'rate-limit.js']
  const report = {
    time: new Date().toISOString(),
    node: process.version,
    mode: 'local createApi, synthetic database failures and automatic retry, 200 actors sharing a request id, simulated approvals',
    hashes: Object.fromEntries(files.map(file => [file, digest(readFileSync(join(lib, file)))])),
    harness: digest(readFileSync(__filename)),
    stages,
    injected: fault.counts,
    moderationAttempts: checks(),
    rollbackStateUnchanged: true,
    replayStateUnchanged: true,
    verifiedSubmissions: stages.reduce((n, s) => n + s.verified, 0),
    persisted: { posts: 100, replies: 100, boundPhotos: 900, receipts: 200, inboxPages: pages, distinctNotices: seen.size },
    maxTransactionOps: metrics().maxTransactionOps,
  }
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' })
  console.warn(report)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
