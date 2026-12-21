const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { randomBytes } = require('node:crypto')
const { test } = require('node:test')
const { PNG } = require('pngjs')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { sha256 } = require('../lib/media/image-codec')
const { CHUNK_BYTES } = require('../lib/media/objects')
const { runtimeFixture } = require('./media-runtime-fixture')

async function fixture(options) {
  const f = await runtimeFixture(options)
  const maintainer = await activateUser(f.db, 'feedback-assigned-reviewer', f.clock())
  await f.db.set('users', maintainer._id, { ...maintainer, role: 'admin' })
  const otherAdmin = await activateUser(f.db, 'feedback-other-reviewer', f.clock())
  await f.db.set('users', otherAdmin._id, { ...otherAdmin, role: 'admin' })
  const api = createApi(f.db, { media: f.runtime, now: f.clock, moderation: { check: async () => 'pass' } })
  const call = (who, action, input = {}) => api({ action, input }, who.openid)
  return { ...f, maintainer, otherAdmin, call }
}

function data(result) {
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result.data
}

const submit = {
  category: 'bug',
  contact: 'synthetic@example.invalid',
  sourcePage: '/pages/profile',
  appVersion: '2.0.0',
  content: '隔离合成反馈，便于验收私有截图。',
  clientRequestId: 'feedback-integration-submit',
}

test('verified screenshot is bound only to feedback and available to owner or currently assigned maintainer', async () => {
  const f = await fixture()
  const bytes = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([60, 30, 100, 255]) })
  const reserve = { requestId: 'feedback-reserve', mime: 'image/png', bytes: bytes.length, scope: 'product_feedback' }
  const asset = data(await f.call(f.user, 'reserveMediaUpload', reserve))
  assert.equal((await f.call(f.user, 'reserveMediaUpload', { ...reserve, scope: 'community_post' })).error?.code, 'MEDIA_REQUEST_CONFLICT')
  data(await f.call(f.user, 'uploadMediaChunk', { assetId: asset.assetId, sessionId: asset.sessionId, index: 0, base64: bytes.toString('base64'), sha256: sha256(bytes) }))
  assert.equal(data(await f.call(f.user, 'finishMediaUpload', { assetId: asset.assetId, sessionId: asset.sessionId })).state, 'pending_review')
  const input = { ...submit, mediaAssetIds: [asset.assetId] }
  assert.equal((await f.call(f.user, 'submitProductFeedback', input)).error?.code, 'MEDIA_UNAVAILABLE')
  assert.equal(await f.approve(asset.assetId), 'applied')
  const saved = data(await f.call(f.user, 'submitProductFeedback', input))
  assert.equal((await f.db.get('media_assets', asset.assetId)).scope, 'product_feedback')
  const request = { postId: saved.id, assetId: asset.assetId, variant: 'preview' }
  const read = who => f.call(who, 'readMediaFirstChunk', request)
  assert.equal((await read(f.reader)).error?.code, 'MEDIA_UNAVAILABLE')
  assert.equal((await read(f.maintainer)).error?.code, 'MEDIA_UNAVAILABLE')
  assert.equal((await f.call(f.user, 'readMediaFirstChunk', { ...request, postId: 'unrelated-feedback-or-post' })).error?.code, 'MEDIA_UNAVAILABLE')
  assert.equal(data(await read(f.user)).imageSha256, sha256(bytes))
  const assigned = data(await f.call(f.maintainer, 'assignProductFeedback', {
    feedbackId: saved.id,
    expectedRevision: saved.revision,
    assigneeUserId: f.maintainer.publicUserId,
    clientRequestId: 'feedback-assign-self',
  }))
  assert.equal(data(await read(f.maintainer)).imageSha256, sha256(bytes))
  assert.equal((await read(f.otherAdmin)).error?.code, 'MEDIA_UNAVAILABLE')
  data(await f.call(f.maintainer, 'assignProductFeedback', {
    feedbackId: saved.id,
    expectedRevision: assigned.revision,
    assigneeUserId: f.otherAdmin.publicUserId,
    clientRequestId: 'feedback-reassign',
  }))
  assert.equal((await read(f.maintainer)).error?.code, 'MEDIA_UNAVAILABLE')
  assert.equal(data(await read(f.otherAdmin)).imageSha256, sha256(bytes))
})

test('only the student receives a red-dot-compatible generic notification and legacy inboxes leave it unread', async () => {
  const f = await fixture()
  const saved = data(await f.call(f.user, 'submitProductFeedback', submit))
  const assigned = data(await f.call(f.maintainer, 'assignProductFeedback', {
    feedbackId: saved.id,
    expectedRevision: saved.revision,
    assigneeUserId: f.maintainer.publicUserId,
    clientRequestId: 'feedback-assign',
  }))
  const update = {
    feedbackId: saved.id,
    expectedRevision: assigned.revision,
    status: 'replied',
    content: '仅在原反馈可查看的合成答复。',
    clientRequestId: 'feedback-reply',
  }
  data(await f.call(f.maintainer, 'updateProductFeedback', update))
  data(await f.call(f.maintainer, 'updateProductFeedback', update))
  assert.equal(data(await f.call(f.reader, 'listNotifications', { includeFeedback: true })).unreadCount, 0)
  assert.deepEqual(data(await f.call(f.user, 'listNotifications')).items, [])
  data(await f.call(f.user, 'markNotificationsRead'))
  const current = data(await f.call(f.user, 'listNotifications', { includeFeedback: true }))
  assert.equal(current.unreadCount, 1)
  assert.equal(current.items[0].feedbackId, saved.id)
  assert.equal(current.items[0].type, 'system')
  assert.equal(current.items[0].preview, '你的意见反馈有新回复。')
  assert.equal(JSON.stringify(current).includes(update.content), false)
  assert.equal(JSON.stringify(current).includes(submit.contact), false)
  assert.equal((await f.call(f.reader, 'getProductFeedback', { feedbackId: saved.id })).ok, false)
  data(await f.call(f.user, 'markNotificationsRead', { includeFeedback: true }))
  assert.equal(data(await f.call(f.user, 'listNotifications', { includeFeedback: true })).unreadCount, 0)
})

test('reassignment during a feedback screenshot download invalidates both the waiting chunk and its continuation', async () => {
  let duringRead
  const f = await fixture({ beforeDownload: async () => {
    const change = duringRead
    duringRead = undefined
    if (change)
      await change()
  } })
  const width = 320
  const bytes = PNG.sync.write({ width, height: width, data: randomBytes(width * width * 4) })
  assert.ok(bytes.length > CHUNK_BYTES && bytes.length <= CHUNK_BYTES * 2)
  const asset = data(await f.call(f.user, 'reserveMediaUpload', { requestId: 'feedback-multipart', mime: 'image/png', bytes: bytes.length, scope: 'product_feedback' }))
  const upload = { assetId: asset.assetId, sessionId: asset.sessionId }
  for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
    const part = bytes.subarray(offset, offset + CHUNK_BYTES)
    data(await f.call(f.user, 'uploadMediaChunk', { ...upload, index: offset / CHUNK_BYTES, base64: part.toString('base64'), sha256: sha256(part) }))
  }
  data(await f.call(f.user, 'finishMediaUpload', upload))
  await f.approve(asset.assetId)
  const posted = data(await f.call(f.user, 'submitProductFeedback', { ...submit, mediaAssetIds: [asset.assetId] }))
  const feedbackId = posted.id
  const assigned = data(await f.call(f.maintainer, 'assignProductFeedback', { feedbackId, expectedRevision: posted.revision, clientRequestId: 'claim-screenshot' }))
  const request = { postId: feedbackId, assetId: asset.assetId, variant: 'preview' }
  const first = data(await f.call(f.maintainer, 'readMediaFirstChunk', request))
  assert.equal(first.done, false)
  const next = { locator: first.locator, index: 1 }
  f.move(30_001) // The authorized continuation is still live; force a storage read.
  duringRead = () => f.call(f.maintainer, 'assignProductFeedback', { feedbackId, expectedRevision: assigned.revision, assigneeUserId: f.otherAdmin.publicUserId, clientRequestId: 'handoff-during-download' }).then(data)
  const waiting = await f.call(f.maintainer, 'readMediaChunk', next)
  assert.equal(duringRead, undefined, 'the transfer must commit during this chunk')
  assert.equal(waiting.error?.code, 'MEDIA_UNAVAILABLE')
  assert.equal(waiting.data, undefined)
  assert.equal((await f.call(f.maintainer, 'getProductFeedback', { feedbackId })).error?.code, 'FORBIDDEN')
  assert.equal((await f.call(f.maintainer, 'readMediaFirstChunk', request)).error?.code, 'MEDIA_UNAVAILABLE')
  assert.equal((await f.call(f.maintainer, 'readMediaChunk', next)).error?.code, 'MEDIA_UNAVAILABLE')
  assert.equal((await f.call(f.otherAdmin, 'readMediaChunk', next)).error?.code, 'MEDIA_UNAVAILABLE')
  for (const who of [f.otherAdmin, f.user]) {
    assert.equal(data(await f.call(who, 'getProductFeedback', { feedbackId })).id, feedbackId)
    const start = data(await f.call(who, 'readMediaFirstChunk', request))
    const end = data(await f.call(who, 'readMediaChunk', { locator: start.locator, index: 1 }))
    assert.equal(end.done, true)
    assert.equal(sha256(Buffer.concat([Buffer.from(start.base64, 'base64'), Buffer.from(end.base64, 'base64')])), sha256(bytes))
  }
})
