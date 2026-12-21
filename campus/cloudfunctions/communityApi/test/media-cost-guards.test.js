const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { test } = require('node:test')
const { PNG } = require('pngjs')
const { sha256 } = require('../lib/media/image-codec')
const { runtimeFixture } = require('./media-runtime-fixture')

async function published(options) {
  const f = await runtimeFixture(options)
  const bytes = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([1, 2, 3, 255]) })
  const grant = await f.runtime.service.reserveMediaUpload(f.actor, { requestId: 'upload', bytes: bytes.length, mime: 'image/png' })
  await f.runtime.uploadChunk(f.actor, { assetId: grant.assetId, sessionId: grant.sessionId, index: 0, base64: bytes.toString('base64'), sha256: sha256(bytes) })
  await f.runtime.service.finishMediaUpload(f.actor, grant)
  await f.approve(grant.assetId)
  await f.publish(grant.assetId)
  return { ...f, grant }
}

test('tiny reservations consume a configured count budget while idempotent replays do not create or charge twice', async () => {
  const f = await runtimeFixture({ policy: { dailyUploads: 2 } })
  const input = { requestId: 'tiny-one', bytes: 1, mime: 'image/png' }
  const first = await f.runtime.service.reserveMediaUpload(f.actor, input)
  assert.equal((await f.runtime.service.reserveMediaUpload(f.actor, input)).assetId, first.assetId)
  await f.runtime.service.reserveMediaUpload(f.actor, { ...input, requestId: 'tiny-two' })
  await assert.rejects(f.runtime.service.reserveMediaUpload(f.actor, { ...input, requestId: 'tiny-three' }), { code: 'MEDIA_QUOTA_EXCEEDED', message: 'MEDIA_DAILY_UPLOAD_LIMIT' })
  assert.equal((await f.db.scan('media_assets', { limit: 1000 })).length, 2)
  const budgets = await f.db.scan('media_budgets', { limit: 1000 })
  assert.equal(budgets.find(row => row.uploads !== undefined).uploads, 2)
})

test('concurrent new reservations cannot exceed the same configured daily count', async () => {
  const f = await runtimeFixture({ policy: { dailyUploads: 1 } })
  const result = await Promise.allSettled(['first', 'second'].map(requestId => f.runtime.service.reserveMediaUpload(f.actor, { requestId, bytes: 1, mime: 'image/png' })))
  assert.equal(result.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(result.find(row => row.status === 'rejected').reason.code, 'MEDIA_QUOTA_EXCEEDED')
  assert.equal((await f.db.scan('media_assets')).length, 1)
})

test('daily environment upload and request ceilings are shared across accounts and reset the next day', async () => {
  const f = await runtimeFixture({ policy: { environmentDailyRequests: 4, environmentDailyUploads: 2, environmentDailyUploadBytes: 10 } })
  const reader = f.runtime.actorFromUser(f.reader)
  const first = { requestId: 'shared-one', bytes: 6, mime: 'image/png' }
  const reserved = await f.runtime.service.reserveMediaUpload(f.actor, first)
  assert.equal((await f.runtime.service.reserveMediaUpload(f.actor, first)).assetId, reserved.assetId)
  await assert.rejects(f.runtime.service.reserveMediaUpload(reader, { ...first, requestId: 'shared-over-bytes', bytes: 5 }), { code: 'MEDIA_QUOTA_EXCEEDED', message: 'MEDIA_ENV_DAILY_LIMIT' })
  await f.runtime.service.reserveMediaUpload(reader, { ...first, requestId: 'shared-exact', bytes: 4 })
  await assert.rejects(f.runtime.actions.getMediaCapabilities({}, f.reader), { code: 'MEDIA_QUOTA_EXCEEDED' })
  const budgets = await f.db.scan('media_budgets')
  const shared = budgets.find(row => row.kind === 'environment-uploads')
  assert.deepEqual([shared.count, shared.bytes, shared.ownerAccountKey], [2, 10, undefined])
  f.move(24 * 3600000)
  assert.ok((await f.runtime.service.reserveMediaUpload(reader, { ...first, requestId: 'shared-next-day' })).assetId)
})

test('environment read quota rejects another account before any further object I/O', async () => {
  const f = await published({ policy: { environmentDailyReadBytes: 200 } })
  const input = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original' }
  assert.equal((await f.runtime.actions.readMediaFirstChunk(input, f.user)).done, true)
  f.move(30001)
  const downloads = f.calls.download
  await assert.rejects(f.runtime.actions.readMediaFirstChunk(input, f.reader), { code: 'MEDIA_QUOTA_EXCEEDED', message: 'MEDIA_ENV_DAILY_LIMIT' })
  assert.equal(f.calls.download, downloads)
})

test('resolve is a budgeted pure authorization operation and does not repeatedly read the original', async () => {
  const f = await published()
  const reader = f.runtime.actorFromUser(f.reader)
  f.runtime.policy.requestsPerMinute = 3
  const before = f.calls.download
  const input = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original' }
  for (let i = 0; i < 3; i++)
    await f.runtime.service.resolveMediaAccess(reader, input)
  await assert.rejects(f.runtime.service.resolveMediaAccess(reader, input), { code: 'MEDIA_QUOTA_EXCEEDED' })
  assert.equal(f.calls.download, before)
})

test('finish/status/inspect/upload/read rejected attempts all consume the independent daily request budget', async () => {
  const operations = [
    f => f.runtime.actions.finishMediaUpload({ assetId: 'missing', sessionId: 'missing' }, f.user),
    f => f.runtime.actions.getMediaStatus({ assetId: 'missing' }, f.user),
    f => f.runtime.actions.inspectMediaUpload({ assetId: 'missing', sessionId: 'missing' }, f.user),
    f => f.runtime.actions.uploadMediaChunk({}, f.user),
    f => f.runtime.actions.readMediaChunk({ locator: 'invalid', index: 0 }, f.user),
    f => f.runtime.actions.cancelMediaUpload({ assetId: 'missing' }, f.user),
  ]
  for (const operation of operations) {
    const f = await runtimeFixture({ policy: { dailyRequests: 2 } })
    await assert.rejects(operation(f), error => error.code !== 'MEDIA_QUOTA_EXCEEDED')
    await assert.rejects(operation(f), error => error.code !== 'MEDIA_QUOTA_EXCEEDED')
    await assert.rejects(operation(f), { code: 'MEDIA_QUOTA_EXCEEDED' })
  }
})

test('registered capability queries share the same request ceiling without extra storage reads', async () => {
  const f = await runtimeFixture({ policy: { dailyRequests: 2 } })
  for (let i = 0; i < 2; i++)
    assert.equal((await f.runtime.actions.getMediaCapabilities({}, f.user)).upload, true)
  await assert.rejects(f.runtime.actions.reserveMediaUpload({ requestId: 'blocked', bytes: 1, mime: 'image/png' }, f.user), { code: 'MEDIA_QUOTA_EXCEEDED' })
  assert.equal(f.calls.download, 0)
  assert.equal((await f.db.scan('media_assets')).length, 0)
})

test('read delivery performs only one original read and still rejects a hide committed during it', async () => {
  let hide = false
  const f = await runtimeFixture({ beforeDownload: async () => {
    if (hide) {
      const post = await f.db.get('posts', 'synthetic-post')
      await f.db.set('posts', post._id, { ...post, visibility: 'hidden' })
    }
  } })
  const bytes = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([1, 2, 3, 255]) })
  const grant = await f.runtime.service.reserveMediaUpload(f.actor, { requestId: 'upload', bytes: bytes.length, mime: 'image/png' })
  await f.runtime.uploadChunk(f.actor, { assetId: grant.assetId, sessionId: grant.sessionId, index: 0, base64: bytes.toString('base64'), sha256: sha256(bytes) })
  await f.runtime.service.finishMediaUpload(f.actor, grant)
  await f.approve(grant.assetId)
  await f.publish(grant.assetId)
  f.move(30001)
  const reader = f.runtime.actorFromUser(f.reader)
  const access = await f.runtime.service.resolveMediaAccess(reader, { postId: 'synthetic-post', assetId: grant.assetId, variant: 'original' })
  const before = f.calls.download
  hide = true
  await assert.rejects(f.runtime.readChunk(reader, { locator: access.locator, index: 0 }), { code: 'MEDIA_UNAVAILABLE' })
  assert.equal(f.calls.download - before, 1)
})

test('normal cold delivery has one physical read and a missing original cannot be delivered', async () => {
  const f = await published()
  const reader = f.runtime.actorFromUser(f.reader)
  const input = { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original' }
  const access = await f.runtime.service.resolveMediaAccess(reader, input)
  f.move(30001)
  const before = f.calls.download
  assert.equal((await f.runtime.readChunk(reader, { locator: access.locator, index: 0 })).done, true)
  assert.equal(f.calls.download - before, 1)
  f.move(30001)
  f.files.clear()
  await assert.rejects(f.runtime.readChunk(reader, { locator: access.locator, index: 0 }), { code: 'MEDIA_UNAVAILABLE' })
})

test('out-of-range media indices are rejected before any cold original storage I/O', async () => {
  const f = await published()
  const reader = f.runtime.actorFromUser(f.reader)
  const access = await f.runtime.service.resolveMediaAccess(reader, { postId: 'synthetic-post', assetId: f.grant.assetId, variant: 'original' })
  f.move(30001)
  const before = f.calls.download
  for (const index of [1, 80, Number.MAX_SAFE_INTEGER])
    await assert.rejects(f.runtime.readChunk(reader, { locator: access.locator, index }), { code: 'MEDIA_UNAVAILABLE' })
  assert.equal(f.calls.download, before)
})

test('minute and daily request windows recover independently and upload count follows the configured timezone day', async () => {
  const f = await runtimeFixture({ policy: { dailyUploads: 1, dailyRequests: 4, requestsPerMinute: 2 } })
  const input = { requestId: 'day-one', bytes: 1, mime: 'image/png' }
  await f.runtime.service.reserveMediaUpload(f.actor, input)
  await f.runtime.service.reserveMediaUpload(f.actor, input)
  await assert.rejects(f.runtime.service.getMediaStatus(f.actor, 'missing'), { code: 'MEDIA_QUOTA_EXCEEDED', message: 'MEDIA_MINUTE_REQUEST_LIMIT' })
  f.move(60000)
  await assert.rejects(f.runtime.service.getMediaStatus(f.actor, 'missing'), { code: 'MEDIA_UNAVAILABLE' })
  await assert.rejects(f.runtime.service.reserveMediaUpload(f.actor, { ...input, requestId: 'still-day-one' }), { code: 'MEDIA_QUOTA_EXCEEDED', message: 'MEDIA_DAILY_UPLOAD_LIMIT' })
  f.move(60000)
  await assert.rejects(f.runtime.service.getMediaStatus(f.actor, 'missing'), { code: 'MEDIA_QUOTA_EXCEEDED', message: 'MEDIA_DAILY_REQUEST_LIMIT' })
  f.move(24 * 3600000)
  assert.ok((await f.runtime.service.reserveMediaUpload(f.actor, { ...input, requestId: 'day-two' })).assetId)
})

test('the personal upload byte budget has a distinct reason and a rejected request leaves no asset', async () => {
  const f = await runtimeFixture({ policy: { dailyBytes: 100, dailyUploads: 12 } })
  const input = { requestId: 'first', bytes: 70, mime: 'image/png' }
  const existing = await f.runtime.service.reserveMediaUpload(f.actor, input)
  await assert.rejects(f.runtime.service.reserveMediaUpload(f.actor, { ...input, requestId: 'second', bytes: 31 }), { code: 'MEDIA_QUOTA_EXCEEDED', message: 'MEDIA_DAILY_UPLOAD_BYTES' })
  assert.equal((await f.runtime.service.reserveMediaUpload(f.actor, input)).assetId, existing.assetId)
  assert.equal((await f.db.scan('media_assets')).length, 1)
})

test('raising the personal limit lets an account at six resume without changing its ledger or shared ceiling', async () => {
  const f = await runtimeFixture({ policy: { dailyUploads: 6, environmentDailyUploads: 13 } })
  const reserve = (actor, requestId) => f.runtime.service.reserveMediaUpload(actor, { requestId, bytes: 1, mime: 'image/png' })
  for (let index = 0; index < 6; index++)
    await reserve(f.actor, `before-${index}`)
  await assert.rejects(reserve(f.actor, 'blocked'), { code: 'MEDIA_QUOTA_EXCEEDED', message: 'MEDIA_DAILY_UPLOAD_LIMIT' })
  f.runtime.policy.dailyUploads = 12
  for (let index = 0; index < 6; index++)
    await reserve(f.actor, `after-${index}`)
  await assert.rejects(reserve(f.actor, 'personal-limit'), { code: 'MEDIA_QUOTA_EXCEEDED', message: 'MEDIA_DAILY_UPLOAD_LIMIT' })
  const other = f.runtime.actorFromUser(f.reader)
  await reserve(other, 'shared-last')
  await assert.rejects(reserve(other, 'shared-limit'), { code: 'MEDIA_QUOTA_EXCEEDED', message: 'MEDIA_ENV_DAILY_LIMIT' })
  const budgets = await f.db.scan('media_budgets')
  assert.equal(budgets.find(row => row.kind === 'environment-uploads').count, 13)
})

test('missing explicit count or request thresholds disables media rather than inventing production quotas', async () => {
  for (const key of ['dailyUploads', 'dailyRequests', 'requestsPerMinute']) {
    const f = await runtimeFixture({ policy: { [key]: undefined } })
    assert.equal(f.runtime.clientPolicy().available, false)
    await assert.rejects(f.runtime.service.reserveMediaUpload(f.actor, { requestId: 'disabled', bytes: 1, mime: 'image/png' }), { code: 'MEDIA_DISABLED' })
    assert.equal((await f.db.scan('media_assets')).length, 0)
  }
})
