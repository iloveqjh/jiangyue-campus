const assert = require('node:assert/strict')
const { test } = require('node:test')
const { attachMedia, markAccountMediaErasure, selectPostMedia, setMediaHold, transitionPostMedia } = require('../lib/media/attachments')
const { createMediaCleanup } = require('../lib/media/cleanup')
const { projectMediaCost, summarizeImageBytes } = require('../lib/media/cost')
const { createMediaService } = require('../lib/media/service')
const { createMemoryMediaPorts } = require('../test-support/media')

const MiB = 1024 * 1024
const policy = {
  version: 'fixture-v1',
  maxImages: 3,
  maxBytes: 10 * MiB,
  dailyBytes: 50 * MiB,
  dailyUploads: 100,
  dailyRequests: 10000,
  requestsPerMinute: 1000,
  mimes: ['image/jpeg', 'image/png'],
  maxEdge: 5000,
  maxPixels: 10_000_000,
  timeZone: 'Asia/Shanghai',
  sessionMs: 100,
  finishLeaseMs: 20,
  reviewMs: 50,
  unattachedMs: 100,
  sourceRetentionMs: 25,
  restoreMs: 200,
  deleteLeaseMs: 10,
  deleteRetryMs: 15,
  deleteAttempts: 2,
  batchSize: 20,
}
const owner = { userId: 'fixture-owner', generation: 'g1' }
const other = { userId: 'fixture-reader', generation: 'g2' }
const image = { bytes: 1024, mime: 'image/jpeg' }
const environment = 'isolated'
const trigger = {}

async function setup(overrides = {}, initialTime = 1000) {
  let now = initialTime
  let paused = false
  const clock = () => now
  const ports = createMemoryMediaPorts(clock)
  const config = {
    ...ports,
    environment,
    policy: { ...policy, ...overrides },
    clock,
    capabilities: { upload: true, inFlight: true, review: true, access: true, cleanup: true, erasureCleanup: true },
    verifyTrigger: value => value === trigger,
    stopRequested: () => paused,
  }
  const media = createMediaService(config)
  const cleanup = createMediaCleanup(config)
  const { objects, store, review } = ports
  await store.transact((tx) => {
    tx.setAccount(owner)
    tx.setAccount(other)
  })
  async function pending(requestId = 'request', fixture = image) {
    const grant = await media.reserveMediaUpload(owner, { requestId, ...fixture })
    objects.uploadFixture(grant.uploadTarget, owner, fixture)
    await media.finishMediaUpload(owner, grant)
    return grant.assetId
  }
  async function ready(requestId) {
    const id = await pending(requestId)
    assert.equal(await media.acceptReviewCallback(review.callback(id)), 'applied')
    return id
  }
  function publish(post, actor = owner) {
    return store.transact(async (tx) => {
      const previous = await tx.getPost(post.id)
      const nextRevision = (previous?.revision ?? 0) + 1
      const refs = await attachMedia(tx, {
        actor,
        environment,
        policy,
        enabled: true,
        postId: post.id,
        expectedRevision: previous?.revision ?? null,
        nextRevision,
        mediaAssetIds: post.mediaAssetIds,
        now,
      })
      const row = { ...previous, authorUserId: actor.userId, visibility: 'public', ...post, mediaAssetIds: refs, revision: nextRevision }
      await tx.putPost(row)
      return row
    })
  }
  function transition(postId, action) {
    const snapshot = store.snapshot()
    const old = snapshot.posts.get(postId)
    const restoreIds = old?.visibility === 'deleted' ? old.recoverableMediaAssetIds : old?.mediaAssetIds
    const verifiedOriginals = new Map((restoreIds ?? []).map(id => [id, objects.head(snapshot.assets.get(id).keys.original)]))
    return store.transact(async (tx) => {
      const post = await tx.getPost(postId)
      const nextRevision = post.revision + 1
      const refs = await transitionPostMedia(tx, { environment, policy, postId, expectedRevision: post.revision, nextRevision, action, now, verifiedOriginals })
      await tx.putPost({ ...post, ...refs, revision: nextRevision, visibility: { hide: 'hidden', delete: 'deleted', restore: 'public' }[action] })
    })
  }
  return {
    ...ports,
    config,
    media,
    cleanup,
    pending,
    ready,
    publish,
    transition,
    move: (amount) => { now += amount },
    pause: () => { paused = true },
    asset: id => store.snapshot().assets.get(id),
  }
}

test('media capabilities fail closed and reservations are bounded, owner-scoped and idempotent across midnight', async () => {
  const f = await setup({}, Date.UTC(2026, 10, 6, 15, 59, 59, 950))
  const input = { ...image, bytes: policy.maxBytes, requestId: 'same-request' }
  await assert.rejects(createMediaService({ ...f.config, capabilities: {} }).reserveMediaUpload(owner, input), { code: 'MEDIA_DISABLED' })
  await assert.rejects(createMediaService({ ...f.config, policy: {} }).reserveMediaUpload(owner, input), { code: 'MEDIA_DISABLED' })
  await assert.rejects(f.media.reserveMediaUpload(undefined, input), { code: 'MEDIA_ACCOUNT_UNAVAILABLE' })
  await assert.rejects(f.media.reserveMediaUpload(owner, { ...input, bytes: policy.maxBytes + 1 }), { code: 'MEDIA_INVALID_IMAGE' })
  const [first, replay] = await Promise.all([f.media.reserveMediaUpload(owner, input), f.media.reserveMediaUpload(owner, input)])
  assert.deepEqual(first, replay)
  await assert.rejects(f.media.reserveMediaUpload(owner, { ...input, bytes: 99 }), { code: 'MEDIA_REQUEST_CONFLICT' })
  assert.throws(() => f.objects.uploadFixture(first.uploadTarget, other, input), { code: 'MEDIA_FIXTURE_UPLOAD_DENIED' })
  const results = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => f.media.reserveMediaUpload(owner, { ...input, requestId: `r-${i}` })))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 4)
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'MEDIA_QUOTA_EXCEEDED')
  f.move(55)
  assert.deepEqual(await f.media.reserveMediaUpload(owner, input), first)
  await f.media.reserveMediaUpload(owner, { ...input, requestId: 'next-day' })
  assert.equal([...f.store.snapshot().budgets.values()].filter(row => row.kind !== 'requests').length, 2)
  await f.media.cancelMediaUpload(owner, first.assetId)
  assert.deepEqual(f.store.snapshot().budgets.get(f.asset(first.assetId).budgetId), { reserved: 40 * MiB, confirmed: 10 * MiB, uploads: 5 })
})

test('finish waits for upload, rejects corrupt, oversized pixels and lowballed objects, and protects immutable revisions', async () => {
  const f = await setup()
  const grant = await f.media.reserveMediaUpload(owner, { ...image, requestId: 'missing' })
  await assert.rejects(f.media.finishMediaUpload(other, grant), { code: 'MEDIA_UNAVAILABLE' })
  await assert.rejects(f.media.finishMediaUpload(owner, grant), { code: 'MEDIA_UPLOAD_MISSING' })
  f.objects.uploadFixture(grant.uploadTarget, owner, image)
  assert.throws(() => f.objects.uploadFixture(grant.uploadTarget, owner, image), { code: 'MEDIA_FIXTURE_UPLOAD_DENIED' })
  assert.equal((await f.media.finishMediaUpload(owner, grant)).state, 'pending_review')
  assert.equal((await f.media.finishMediaUpload(owner, grant)).state, 'pending_review')
  for (const [index, fixture] of [{ corrupt: true }, { width: 5000, height: 5000 }, { bytes: 2048 }].entries()) {
    const next = await f.media.reserveMediaUpload(owner, { ...image, requestId: `bad-${index}` })
    f.objects.overwriteFixture(f.asset(next.assetId).keys.source, { ...image, ...fixture })
    assert.equal((await f.media.finishMediaUpload(owner, next)).state, 'quarantined')
  }
  assert.deepEqual([...f.store.snapshot().budgets.values()].filter(row => row.kind !== 'requests'), [{ reserved: 0, confirmed: 4 * image.bytes, uploads: 4 }])
})

test('review callback rejects forgery, early, mismatched, late and unknown results; replay cannot change a verdict', async () => {
  const f = await setup()
  const submit = f.review.submit
  f.review.submit = async (task) => {
    const trace = submit(task)
    assert.equal(await f.media.acceptReviewCallback(f.review.callback(task.assetId)), 'retry')
    assert.equal(f.asset(task.assetId).state, 'pending_review')
    return trace
  }
  const id = await f.pending('early')
  const event = f.review.callback(id)
  await assert.rejects(f.media.acceptReviewCallback({ ...event }), { code: 'MEDIA_INVALID_CALLBACK' })
  await assert.rejects(f.media.acceptReviewCallback(f.review.callback(id, { environment: 'other' })), { code: 'MEDIA_INVALID_CALLBACK' })
  for (const change of [{ version: 'wrong' }, { traceId: 'wrong' }, { attempt: 2 }, { occurredAt: 1 }, { occurredAt: 1001 }])
    assert.equal(await f.media.acceptReviewCallback(f.review.callback(id, change)), 'ignored')
  assert.equal(await f.media.acceptReviewCallback(f.review.callback(id, { verdict: 'unknown' })), 'applied')
  assert.equal(await f.media.acceptReviewCallback(event), 'ignored')
  assert.equal(f.asset(id).state, 'quarantined')
  const late = await f.pending('late')
  f.move(policy.reviewMs)
  assert.equal(await f.media.acceptReviewCallback(f.review.callback(late)), 'ignored')
  assert.equal((await f.media.getMediaStatus(owner, late)).state, 'quarantined')
})

test('attachment is exclusive and atomic; old clients preserve references and DTO projects only metadata', async () => {
  const f = await setup()
  const pending = await f.pending('pending')
  await assert.rejects(f.publish({ id: 'first', mediaAssetIds: [pending] }), { code: 'MEDIA_UNAVAILABLE' })
  const id = await f.ready('ready')
  await assert.rejects(f.publish({ id: 'first', mediaAssetIds: [id, id] }), { code: 'MEDIA_INVALID_ATTACHMENTS' })
  await assert.rejects(f.publish({ id: 'first', mediaAssetIds: [id] }, other), { code: 'MEDIA_UNAVAILABLE' })
  await assert.rejects(f.store.transact(async (tx) => {
    await attachMedia(tx, {
      actor: owner,
      environment,
      policy,
      enabled: true,
      postId: 'rollback',
      expectedRevision: null,
      nextRevision: 1,
      mediaAssetIds: [id],
      now: 1000,
    })
    throw new Error('post write failed')
  }), /post write failed/)
  assert.equal(f.asset(id).state, 'ready')
  const race = await Promise.allSettled(['first', 'second'].map(postId => f.publish({ id: postId, mediaAssetIds: [id] })))
  assert.equal(race.filter(result => result.status === 'fulfilled').length, 1)
  const { postId } = f.asset(id).attachment
  const edit = await f.publish({ id: postId })
  assert.deepEqual(edit.mediaAssetIds, [id])
  assert.equal(f.asset(id).attachment.postRevision, 2)
  assert.deepEqual(await f.store.transact(tx => selectPostMedia(tx, edit, environment)), [{ id, width: 10, height: 10, mime: image.mime }])
})

test('old locator is tied to viewer, audience, attachment, exact object and current account generation', async () => {
  const f = await setup()
  const id = await f.ready('private')
  const post = await f.publish({ id: 'post', visibility: 'private', audience: [other.userId], mediaAssetIds: [id] })
  const request = { postId: post.id, assetId: id, variant: 'original' }
  const { locator } = await f.media.resolveMediaAccess(other, request)
  const deliver = actor => f.access.deliver(actor, locator, f.media.authorizeMediaAccess)
  assert.deepEqual(await deliver(other), { variant: 'original', cacheControl: 'no-store' })
  await assert.rejects(deliver(owner), { code: 'MEDIA_UNAVAILABLE' })
  await assert.rejects(f.media.resolveMediaAccess(undefined, request), { code: 'MEDIA_ACCOUNT_UNAVAILABLE' })
  await assert.rejects(f.media.resolveMediaAccess(other, { ...request, postId: 'wrong' }), { code: 'MEDIA_UNAVAILABLE' })
  await f.publish({ id: post.id, visibility: 'private', audience: [] })
  await assert.rejects(deliver(other), { code: 'MEDIA_UNAVAILABLE' })
  await f.publish({ id: post.id })
  await f.transition(post.id, 'hide')
  await assert.rejects(deliver(other), { code: 'MEDIA_UNAVAILABLE' })
  await f.transition(post.id, 'restore')
  await deliver(other)
  await f.store.transact(tx => tx.setAccount({ ...owner, generation: 'g3' }))
  await assert.rejects(deliver(other), { code: 'MEDIA_UNAVAILABLE' })
  await f.store.transact(tx => tx.setAccount(owner))
  f.objects.overwriteFixture(f.asset(id).keys.original, image)
  await assert.rejects(deliver(other), { code: 'MEDIA_UNAVAILABLE' })
})

test('dry-run leaves ledger and objects intact; actual fixture cleanup respects references, holds and restoration', async () => {
  const f = await setup()
  const id = await f.ready('post')
  const orphan = await f.ready('orphan')
  await f.publish({ id: 'post', mediaAssetIds: [id] })
  await f.transition('post', 'delete')
  await assert.rejects(f.media.resolveMediaAccess(owner, { postId: 'post', assetId: id, variant: 'thumb' }), { code: 'MEDIA_UNAVAILABLE' })
  f.move(150)
  await f.transition('post', 'restore')
  await f.store.transact(tx => setMediaHold(tx, { environment, assetId: orphan, now: 1150, reason: 'appeal' }))
  f.move(70)
  const before = f.store.snapshot()
  const key = f.asset(orphan).keys.original
  const head = f.objects.head(key)
  const report = await f.cleanup.run({ trigger })
  assert.deepEqual(report.counts, { hold: 1, source: 1 })
  assert.deepEqual(f.store.snapshot(), before)
  assert.deepEqual(f.objects.head(key), head)
  await assert.rejects(f.cleanup.run({ trigger: {} }), { code: 'MEDIA_INTERNAL_ONLY' })
  await assert.rejects(createMediaCleanup({ ...f.config, capabilities: {} }).run({ trigger, dryRun: false }), { code: 'MEDIA_CLEANUP_DISABLED' })
  await f.cleanup.run({ trigger, dryRun: false })
  assert.ok(f.objects.head(f.asset(id).keys.original))
  assert.equal(f.objects.head(f.asset(id).keys.source), null)
  assert.ok(f.objects.head(key))
  f.pause()
  await assert.rejects(f.cleanup.run({ trigger, dryRun: false }), { code: 'MEDIA_CLEANUP_DISABLED' })
})

test('cleanup fences concurrent workers and restore, reconciles timeout and blocks unknown replacement versions', async () => {
  const f = await setup()
  const id = await f.ready('delete')
  await f.publish({ id: 'post', mediaAssetIds: [id] })
  await f.transition('post', 'delete')
  f.move(policy.restoreMs)
  const originalDelete = f.objects.deleteVersion
  let calls = 0
  let notify
  let release
  const started = new Promise((resolve) => {
    notify = resolve
  })
  const barrier = new Promise((resolve) => {
    release = resolve
  })
  f.objects.deleteVersion = async (row, opts) => {
    calls++
    notify()
    await barrier
    originalDelete(row, opts)
    throw new Error('simulated timeout after deletion')
  }
  const first = f.cleanup.run({ trigger, dryRun: false })
  await started
  await assert.rejects(f.transition('post', 'restore'), { code: 'MEDIA_RESTORE_UNAVAILABLE' })
  assert.deepEqual((await f.cleanup.run({ trigger, dryRun: false })).counts, { lease: 1 })
  release()
  assert.deepEqual((await first).outcomes, { done: 1 })
  assert.equal(calls, 1)
  const key = f.asset(id).keys.original
  f.objects.overwriteFixture(key, image)
  assert.deepEqual((await f.cleanup.auditInventory({ trigger })).counts, { unregistered: 0, unconfirmed: 0, missing: 0, changed: 1, foreign: 0 })
  assert.deepEqual((await f.cleanup.run({ trigger, dryRun: false })).outcomes, { blocked: 1 })
  assert.ok(f.objects.head(key))
  assert.equal(calls, 1)
})

test('recoverable deletion cannot restore a missing original before the retention window ends', async () => {
  const f = await setup()
  const id = await f.ready('missing-original')
  await f.publish({ id: 'post', mediaAssetIds: [id] })
  await f.transition('post', 'delete')
  f.objects.deleteVersion(f.asset(id).original, { until: 1100 })
  await assert.rejects(f.transition('post', 'restore'), { code: 'MEDIA_RESTORE_UNAVAILABLE' })
  assert.equal(f.asset(id).state, 'delete_pending')
})

test('erasure only marks a frozen generation and waits for real references to clear', async () => {
  const f = await setup()
  const id = await f.ready('erasure')
  const post = await f.publish({ id: 'erase-post', mediaAssetIds: [id] })
  const mark = () => f.store.transact(tx => markAccountMediaErasure(tx, { environment, assetId: id, owner, now: 1200 }))
  await assert.rejects(mark(), { code: 'MEDIA_ACCOUNT_ACTIVE' })
  await f.store.transact(tx => tx.setAccount({ ...owner, generation: 'g9' }))
  assert.equal(await mark(), true)
  f.move(201)
  assert.deepEqual((await f.cleanup.run({ trigger })).counts, { reference: 1 })
  await f.store.transact(tx => tx.putPost({ ...post, mediaAssetIds: [] }))
  assert.deepEqual((await createMediaCleanup({ ...f.config, capabilities: {} }).run({ trigger })).counts, { erasure_gate: 1 })
  assert.deepEqual((await f.cleanup.run({ trigger })).counts, { erasure: 1 })
  await f.cleanup.run({ trigger, dryRun: false })
  await f.cleanup.run({ trigger, dryRun: false })
  assert.equal(f.asset(id).state, 'deleted')
  assert.equal(f.objects.head(f.asset(id).keys.original), null)
})

test('erasure-scoped dry run and apply protect live, held, active-owner and unrelated expired assets', async () => {
  const f = await setup()
  const target = await f.ready('erasure-scope-target')
  const active = await f.ready('erasure-scope-active')
  const orphan = await f.ready('erasure-scope-orphan')
  const held = await f.ready('erasure-scope-held')
  const post = await f.publish({ id: 'erasure-scope-post', mediaAssetIds: [target] })
  const frozenOwner = { userId: 'erasure-frozen', generation: 'erasure-frozen', accountKey: 'frozen-account' }
  const activeOwner = { userId: 'erasure-active', generation: 'erasure-active', accountKey: 'active-account' }
  f.move(201)
  await f.store.transact(async (tx) => {
    await tx.setAccount(activeOwner)
    await tx.putAsset({ ...await tx.getAsset(target), owner: frozenOwner })
    await tx.putAsset({ ...await tx.getAsset(held), owner: frozenOwner, hold: true })
    await tx.putAsset({ ...await tx.getAsset(active), owner: activeOwner, erasure: true, state: 'delete_pending', expiresAt: 1200 })
    for (const assetId of [target, held])
      await markAccountMediaErasure(tx, { environment, assetId, owner: frozenOwner, now: 1200 })
  })
  const head = f.objects.head
  const seen = []
  f.objects.head = (key) => {
    seen.push(key)
    return head(key)
  }
  const snapshot = f.store.snapshot()
  const dry = await f.cleanup.run({ trigger, erasureOnly: true })
  assert.deepEqual(dry.counts, { erasure_unverified: 1, hold: 1, outside_scope: 1, reference: 1 })
  assert.deepEqual(f.store.snapshot(), snapshot)
  assert.deepEqual(seen, [])
  await assert.rejects(createMediaCleanup({ ...f.config, capabilities: { cleanup: true } })
    .run({ trigger, erasureOnly: true, dryRun: false }), { code: 'MEDIA_CLEANUP_DISABLED' })
  await f.store.transact(tx => tx.putPost({ ...post, mediaAssetIds: [] }))
  for (let pass = 0; pass < 2; pass++)
    assert.deepEqual((await f.cleanup.run({ trigger, erasureOnly: true, dryRun: false })).outcomes, { done: 1 })
  assert.equal(f.asset(target).state, 'deleted')
  assert.ok(seen.every(key => Object.values(f.asset(target).keys).includes(key)))
  for (const id of [active, orphan, held])
    assert.ok(head(f.asset(id).keys.original))
})

test('cost reports independently include CDN requests, egress, storage, review and usage percentiles', () => {
  const fields = ['storageGbMonths', 'cdnEgressGb', 'originEgressGb', 'cdnRequests', 'transforms', 'reviews', 'storageRequests', 'functionGbSeconds', 'functionCalls', 'dbReads', 'dbWrites', 'backupGbMonths']
  const usage = Object.fromEntries(fields.map(field => [field, 2]))
  const rates = Object.fromEntries(fields.map(field => [field, 0.5]))
  assert.equal(projectMediaCost(usage, rates, 10).total, 12)
  assert.equal(projectMediaCost(usage, rates, 10).overBudget, true)
  assert.throws(() => projectMediaCost({ ...usage, cdnRequests: undefined }, rates, 10), { code: 'MEDIA_BUDGET_INVALID' })
  assert.deepEqual(summarizeImageBytes([90, 10, 20, 40, 80]), { count: 5, p50: 40, p95: 90 })
})

test('review C01: expired unattached readiness is never presented as ready and attached originals survive age', async () => {
  const f = await setup()
  const expired = await f.ready('expired-ready')
  const attached = await f.ready('attached')
  await f.publish({ id: 'durable-post', mediaAssetIds: [attached] })
  f.move(201)
  assert.equal((await f.media.getMediaStatus(owner, expired)).state, 'expired')
  await assert.rejects(f.publish({ id: 'too-late', mediaAssetIds: [expired] }), { code: 'MEDIA_UNAVAILABLE' })
  await f.cleanup.run({ trigger, dryRun: false })
  assert.ok(f.objects.head(f.asset(attached).keys.original))
})
test('review C03: a failing reference lookup cannot delete the asset or starve the healthy next asset', async () => {
  const f = await setup()
  const bad = await f.ready('bad-reference')
  const good = await f.ready('good-reference')
  f.move(201)
  f.store.scanAssets = () => ({ ids: [bad, good] })
  const transact = f.store.transact.bind(f.store)
  f.store.transact = callback => transact((tx) => {
    const check = tx.hasLiveReference
    tx.hasLiveReference = (asset) => {
      if (asset.id === bad)
        throw new Error('synthetic reference outage')
      return check(asset)
    }
    return callback(tx)
  })
  const before = f.store.snapshot()
  assert.equal((await f.cleanup.run({ trigger })).counts.error, 1)
  assert.deepEqual(f.store.snapshot(), before)
  const run = await f.cleanup.run({ trigger, dryRun: false })
  assert.equal(run.counts.error, 1)
  assert.equal(run.outcomes.done, 1)
  assert.ok(f.objects.head(f.asset(bad).keys.original))
  assert.equal(f.objects.head(f.asset(good).keys.source), null)
})
