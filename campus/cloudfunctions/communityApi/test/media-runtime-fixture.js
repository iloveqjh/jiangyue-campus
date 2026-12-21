const { Buffer } = require('node:buffer')
const { activateUser } = require('../lib/auth')
const { attachMedia } = require('../lib/media/attachments')
const { createMediaRuntime } = require('../lib/media/runtime')
const { memoryDb } = require('../test-support/memory-db')

const policy = {
  version: 'runtime-fixture',
  maxImages: 3,
  maxBytes: 1024 * 1024,
  dailyBytes: 50 * 1024 * 1024,
  dailyUploads: 100,
  dailyRequests: 10000,
  requestsPerMinute: 1000,
  dailyReadBytes: 100 * 1024 * 1024,
  maxDecodeBytes: 64 * 1024 * 1024,
  mimes: ['image/jpeg', 'image/png'],
  maxEdge: 5000,
  maxPixels: 10_000_000,
  timeZone: 'Asia/Shanghai',
  sessionMs: 60_000,
  finishLeaseMs: 30_000,
  reviewMs: 60_000,
  unattachedMs: 120_000,
  sourceRetentionMs: 30_000,
  restoreMs: 120_000,
  deleteLeaseMs: 10_000,
  deleteRetryMs: 15_000,
  deleteAttempts: 2,
  batchSize: 20,
}

async function runtimeFixture(options = {}) {
  let time = 1000
  const db = memoryDb()
  const user = await activateUser(db, 'synthetic-owner', time)
  const reader = await activateUser(db, 'synthetic-reader', time)
  const files = new Map()
  const prefix = 'cloud://isolated.bucket/'
  const calls = { upload: 0, download: 0, review: 0 }
  const trusted = new WeakSet()
  const cloud = {
    async uploadFile({ cloudPath, fileContent }) {
      calls.upload++
      files.set(prefix + cloudPath, Buffer.from(fileContent))
      if (options.lostAck)
        throw new Error('synthetic response lost after storage write')
      return { fileID: prefix + cloudPath }
    },
    async downloadFile({ fileID }) {
      calls.download++
      if (!files.has(fileID))
        throw Object.assign(new Error('missing'), { errCode: -503003 })
      await options.beforeDownload?.()
      return { fileContent: Buffer.from(files.get(fileID)) }
    },
    async deleteFile({ fileList }) {
      fileList.forEach(id => files.delete(id))
      return { fileList: fileList.map(fileID => ({ fileID, status: 0 })) }
    },
  }
  const review = {
    async submit(task) {
      calls.review++
      return `trace_${task.assetId}`
    },
    verifyCallback: async value => trusted.has(value) ? value : undefined,
  }
  function createRuntime(capabilities = {}) {
    return createMediaRuntime({
      db,
      cloud,
      environment: 'isolated',
      policy: { ...policy, ...options.policy },
      capabilities: { upload: true, review: true, access: true, privateNamespaceConfirmed: true, reviewTransportVerified: true, ...options.capabilities, ...capabilities },
      review: options.noReview ? undefined : review,
      fileIDPrefix: prefix,
      accessKey: 'synthetic-key-for-isolated-test-only-32bytes',
      clock: () => time,
    })
  }
  const runtime = createRuntime()
  const actor = runtime.actorFromUser(user)
  async function approve(assetId, target = runtime) {
    const asset = await db.get('media_assets', assetId)
    const event = { environment: 'isolated', assetId, traceId: asset.review.traceId, attempt: asset.review.attempt, version: asset.original.version, occurredAt: time, succeeded: true, verdict: 'pass' }
    trusted.add(event)
    return target.service.acceptReviewCallback(event)
  }
  async function publish(assetId) {
    await db.transaction(async (tx) => {
      const refs = await attachMedia(runtime.store.forTransaction(tx), { actor, environment: 'isolated', policy, enabled: true, postId: 'synthetic-post', expectedRevision: null, nextRevision: 1, mediaAssetIds: [assetId], now: time })
      await tx.set('posts', 'synthetic-post', { authorUserId: user.publicUserId, visibility: 'active', mediaAssetIds: refs, mediaRevision: 1 })
    })
  }
  return { db, cloud, clock: () => time, user, reader, actor, runtime, createRuntime, files, calls, approve, publish, move: (amount) => {
    time += amount
  } }
}

module.exports = { policy, runtimeFixture }
