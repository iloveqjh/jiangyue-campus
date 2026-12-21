const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const test = require('node:test')
const { PNG } = require('pngjs')
const { createApi } = require('../lib/api')
const { userKey } = require('../lib/auth')
const { sha256 } = require('../lib/media/image-codec')
const { createMediaRuntime } = require('../lib/media/runtime')
const { createSubscriptionIntegration } = require('../lib/subscriptions/integration')
const { memoryDb } = require('../test-support/memory-db')

// These are the persisted A-D positions, not a copy of the new implementation.
// Inserting E before any entry would reinterpret already running deletion jobs.
const legacyFeatureStages = [
  'media_assets',
  'media_wait',
  'media_budgets',
  'media_reservations',
  'media_review_traces',
  'media_chunks',
  'media_finalize',
  'subscription_intents',
  'subscription_outbox',
  'subscription_quotas',
]
const environment = 'synthetic-abcde'
const appId = 'synthetic-abcde-app'
const prefix = `cloud://${environment}.bucket/`
const policy = {
  version: 'synthetic-abcde-policy',
  maxImages: 3,
  maxBytes: 1024,
  dailyBytes: 4096,
  dailyUploads: 100,
  dailyRequests: 10000,
  requestsPerMinute: 1000,
  dailyReadBytes: 4096,
  maxDecodeBytes: 1048576,
  mimes: ['image/png'],
  maxEdge: 100,
  maxPixels: 10000,
  timeZone: 'Asia/Shanghai',
  sessionMs: 60000,
  finishLeaseMs: 30000,
  reviewMs: 60000,
  unattachedMs: 120000,
  sourceRetentionMs: 30000,
  restoreMs: 120000,
  deleteLeaseMs: 10000,
  deleteRetryMs: 15000,
  deleteAttempts: 2,
  batchSize: 12,
}
const template = {
  enabled: true,
  env: environment,
  appid: appId,
  eventKind: 'post_comment',
  templateId: 'synthetic-comment-template',
  mode: 'once',
  version: 'synthetic-v1',
  pathPolicy: 'postDetail',
  fieldSchema: [{ key: 'thing1', source: 'commentLabel', maxLength: 20 }],
}

function data(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}

async function fixture() {
  const db = memoryDb()
  let now = 1_800_000_000_000
  let sequence = 0
  const files = new Map()
  const sent = []
  // Every I/O port below is in memory. No SDK, credentials, or real cloud is used.
  const cloud = {
    async uploadFile({ cloudPath, fileContent }) {
      files.set(prefix + cloudPath, Buffer.from(fileContent))
      return { fileID: prefix + cloudPath }
    },
    async downloadFile({ fileID }) {
      if (!files.has(fileID))
        throw Object.assign(new Error('synthetic object absent'), { errCode: -503003 })
      return { fileContent: Buffer.from(files.get(fileID)) }
    },
  }
  const media = createMediaRuntime({
    db,
    cloud,
    environment,
    policy,
    fileIDPrefix: prefix,
    clock: () => now,
    accessKey: 'synthetic-abcde-key-not-a-production-secret',
    capabilities: { upload: true, review: true, access: true, privateNamespaceConfirmed: true, reviewTransportVerified: true },
    review: { submit: async () => 'synthetic-review', verifyCallback: async () => undefined },
  })
  const subscriptions = createSubscriptionIntegration(db, {
    enabled: true,
    dispatchEnabled: true,
    environment,
    appId,
    templates: [template],
    now: () => now,
    send: async (message) => {
      sent.push(structuredClone(message))
      return { kind: 'accepted', code: 0 }
    },
    listDue: async (status, until, limit) => (await db.scan('subscription_outbox', { limit: 100 }))
      .filter(row => row.status === status && row.nextAttemptAt <= until)
      .slice(0, limit)
      .map(row => row._id),
  })
  const api = createApi(db, {
    media,
    subscriptions,
    now: () => now,
    feedEnabled: true,
    feedKey: 'synthetic-abcde-feed-key-not-for-production',
    lifecycleEnabled: true,
    trashRetentionMs: 500,
    moderation: { check: async () => 'pass' },
  })
  async function raw(who, action, input = {}) {
    now++
    return api({ action, input }, `synthetic-${who}`)
  }
  const call = async (...args) => data(await raw(...args))
  const users = {}
  for (const who of ['owner', 'writer', 'reader', 'other']) {
    await call(who, 'activateMyCommunityAccount', { confirm: true })
    users[who] = await db.get('users', userKey(`synthetic-${who}`))
  }
  async function asset(id, who = 'owner') {
    // Seed an approved asset with actual valid PNG bytes. Upload/moderation
    // correctness belongs to the existing C suites; these tests exercise links.
    const bytes = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([40, 90, 130, 255]) })
    const original = { key: `media/${environment}/${id}/original`, digest: sha256(bytes), etag: 'synthetic-etag', version: 'synthetic-version', bytes: bytes.length, mime: 'image/png', width: 1, height: 1 }
    const path = `${original.key}/${original.digest}`
    files.set(prefix + path, bytes)
    await db.set('media_assets', id, {
      id,
      environment,
      scope: 'community_post',
      owner: media.actorFromUser(users[who]),
      state: 'ready',
      original,
      policyVersion: policy.version,
      expiresAt: now + 120000,
      quotaSettled: true,
      refCount: 0,
      accessGrants: {},
      keys: { source: `media/${environment}/${id}/source`, original: original.key },
      storage: { original: { fileID: prefix + path, path, bytes: bytes.length, digest: original.digest, record: original } },
    })
    return db.get('media_assets', id)
  }
  const post = (who = 'owner', ids) => call(who, 'createPost', {
    category: 'dynamic',
    content: '合成五线校园帖子',
    clientRequestId: `post-${++sequence}`,
    ...(ids && { mediaAssetIds: ids }),
  })
  const comment = (who, postId, extra = {}) => call(who, 'createComment', {
    postId,
    content: '合成公开评论',
    clientRequestId: `public-${++sequence}`,
    ...extra,
  })
  const privateComment = (who, postId, extra = {}) => call(who, 'createPrivateComment', {
    postId,
    content: 'synthetic-private-body',
    clientRequestId: `private-${++sequence}`,
    ...extra,
  })
  const change = (postId, action, expectedRevision) => call('owner', 'changePostLifecycle', {
    postId,
    action,
    expectedRevision,
    clientRequestId: `lifecycle-${++sequence}`,
  })
  async function consent(postId, who = 'owner') {
    const scope = { eventKind: 'post_comment', postId }
    const offer = await call(who, 'prepareSubscription', scope)
    assert.equal(offer.status, 'available')
    assert.equal((await call(who, 'recordSubscription', { ...scope, nonce: offer.challenge.nonce, outcome: 'accept' })).status, 'recorded')
  }
  async function legacyPrivate(postId, id = 'comment_synthetic_legacy_private') {
    await db.set('comments', id, {
      postId,
      authorUserId: users.writer.publicUserId,
      author: { publicUserId: users.writer.publicUserId },
      content: 'synthetic-legacy-private-body',
      audience: 'private',
      visibility: 'active',
      privateRecipientUserId: users.owner.publicUserId,
      privateRecipientAccountKey: users.owner._id,
      createdAt: now,
      updatedAt: now,
    })
    return id
  }
  const rows = name => [...(db.collections.get(name)?.values() || [])]
  async function finishDeletion(who) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const result = await call(who, 'processOwnDataDeletion')
      if (result.status === 'absent')
        return
    }
    assert.fail('synthetic account deletion did not finish within its bounded stages')
  }
  return { db, media, subscriptions, files, sent, users, raw, call, asset, post, comment, privateComment, change, consent, legacyPrivate, rows, finishDeletion, clock: () => now }
}

test('E x A x C: trash preserves private rows and image recovery, permanent deletion erases only its private copies', async () => {
  const f = await fixture()
  await f.asset('owner-image')
  await f.asset('foreign-image', 'other')
  const own = await f.post('owner', ['owner-image'])
  const foreign = await f.post('other', ['foreign-image'])
  const privateRow = await f.privateComment('writer', own.id)
  const unrelated = await f.privateComment('writer', foreign.id, { content: 'synthetic-unrelated-private-body' })
  const foreignAsset = await f.db.get('media_assets', 'foreign-image')
  const publicRow = await f.comment('reader', own.id)
  assert.equal((await f.db.get('posts', own.id)).commentCount, 1)

  await f.change(own.id, 'trash', 0)
  assert.equal((await f.db.get('private_comments', privateRow.id)).content, 'synthetic-private-body')
  assert.deepEqual((await f.db.get('posts', own.id)).recoverableMediaAssetIds, ['owner-image'])
  assert.equal((await f.raw('writer', 'getComment', { commentId: privateRow.id, includePrivate: true })).ok, false)
  await f.change(own.id, 'restore', 1)
  assert.equal((await f.call('writer', 'getComment', { commentId: privateRow.id, includePrivate: true })).content, 'synthetic-private-body')
  assert.equal((await f.db.get('media_assets', 'owner-image')).state, 'attached')

  await f.change(own.id, 'trash', 2)
  await f.call('owner', 'deletePost', { postId: own.id })
  assert.equal((await f.db.get('private_comments', privateRow.id)).content, '')
  assert.equal((await f.db.get('private_comments', privateRow.id)).visibility, 'deleted')
  assert.equal((await f.db.get('comments', publicRow.id)).content, '合成公开评论')
  const erasedImage = await f.db.get('media_assets', 'owner-image')
  assert.equal(erasedImage.erasure, true)
  assert.equal(erasedImage.attachment, undefined)
  assert.equal(erasedImage.refCount, 0)
  assert.equal((await f.db.get('private_comments', unrelated.id)).content, 'synthetic-unrelated-private-body')
  assert.deepEqual(await f.db.get('media_assets', 'foreign-image'), foreignAsset)
})

for (const scenario of ['top-level', 'under-public-comment', 'private-followup', 'legacy-private-followup']) {
  test(`E x D: ${scenario} remains station-only while a subsequent public comment still sends once`, async () => {
    const f = await fixture()
    const post = await f.post()
    let target
    if (scenario === 'under-public-comment')
      target = (await f.comment('reader', post.id)).id
    else if (scenario === 'private-followup')
      target = (await f.privateComment('writer', post.id)).id
    else if (scenario === 'legacy-private-followup')
      target = await f.legacyPrivate(post.id)
    for (const who of ['owner', 'writer', 'reader'])
      await f.consent(post.id, who)
    const who = scenario.endsWith('followup') ? 'owner' : 'writer'
    const created = await f.privateComment(who, post.id, target ? { replyToCommentId: target } : {})
    assert.equal(await f.db.get('comments', created.id), undefined)
    assert.equal((await f.db.get('private_comments', created.id)).audience, 'private')
    const notice = f.rows('notifications').find(row => row.commentId === created.id)
    assert.ok(notice)
    assert.equal(notice.privateComment, true)
    assert.equal(notice.preview, undefined)
    assert.equal(notice.subscriptionComment, undefined)
    assert.equal(f.rows('subscription_outbox').length, 0)
    assert.deepEqual(await f.subscriptions.drain(), {})
    assert.equal(f.sent.length, 0)

    const publicRow = await f.comment('writer', post.id)
    const publicNotice = f.rows('notifications').find(row => row.commentId === publicRow.id)
    assert.equal(publicNotice.subscriptionComment?.pending, true)
    assert.equal(f.rows('subscription_outbox').length, 0)
    assert.deepEqual(await f.subscriptions.drain(), { accepted: 1 })
    assert.deepEqual(await f.subscriptions.drain(), {})
    assert.equal(f.sent.length, 1)
    assert.equal(f.sent[0].touser, f.users.owner.openid)
    assert.deepEqual(f.sent[0].data, { thing1: { value: '有新的评论' } })
    assert.ok(f.sent[0].page.endsWith(encodeURIComponent(post.id)))
    assert.equal(f.rows('subscription_outbox')[0].eventId, publicNotice._id)
    assert.equal((await f.db.get('notifications', publicNotice._id)).subscriptionComment, undefined)
    assert.doesNotMatch(JSON.stringify(f.sent), /synthetic-private-body|synthetic-legacy-private-body|合成公开评论|privateRecipient/)
  })
}

test('comment and station notification still roll back together when the station write fails', async (t) => {
  const f = await fixture()
  const post = await f.post()
  await f.consent(post.id, 'owner')
  const write = f.db.set
  t.mock.method(console, 'error', () => {})
  t.mock.method(f.db, 'set', async (name, id, value) => {
    if (name === 'notifications')
      throw new Error('Synthetic station write failure')
    return write(name, id, value)
  })
  const result = await f.raw('writer', 'createComment', { postId: post.id, content: 'Synthetic comment', clientRequestId: 'station-write-fails' })
  assert.equal(result.error.code, 'INTERNAL_ERROR')
  assert.equal(f.rows('comments').length, 0)
  assert.equal(f.rows('notifications').length, 0)
  assert.equal(f.rows('subscription_outbox').length, 0)
  assert.equal((await f.db.get('posts', post.id)).commentCount, 0)
  assert.deepEqual(await f.subscriptions.drain(), {})
})

test('E x C: image wait and finalizer survive private-account erasure without deleting a foreign attached asset', async () => {
  const f = await fixture()
  await f.asset('owner-image')
  await f.asset('foreign-image', 'other')
  const post = await f.post('owner', ['owner-image'])
  const foreignPost = await f.post('other', ['foreign-image'])
  const privateRow = await f.privateComment('writer', post.id)
  const unrelated = await f.privateComment('writer', foreignPost.id, { content: 'synthetic-unrelated-private-body' })
  const foreignAsset = await f.db.get('media_assets', 'foreign-image')
  await f.call('owner', 'startOwnDataDeletion', { confirm: true })
  let blocked
  for (let attempt = 0; attempt < 30; attempt++) {
    blocked = await f.raw('owner', 'processOwnDataDeletion')
    if (!blocked.ok)
      break
  }
  assert.equal(blocked.error?.code, 'DELETION_IN_PROGRESS')
  assert.equal((await f.call('owner', 'getOwnDataDeletionStatus')).stage, 'media_wait')
  assert.ok(await f.db.get('users', f.users.owner._id))
  assert.equal((await f.db.get('media_assets', 'owner-image')).erasure, true)
  assert.equal((await f.db.get('media_assets', 'owner-image')).owner.userId, f.users.owner.publicUserId)
  assert.deepEqual(await f.db.get('media_assets', 'foreign-image'), foreignAsset)

  // Explicit synthetic physical-delete acknowledgement, not a real COS result.
  const image = await f.db.get('media_assets', 'owner-image')
  await f.db.set('media_assets', image.id, { ...image, state: 'deleted' })
  for (let attempt = 0; attempt < 20; attempt++) {
    if ((await f.call('owner', 'getOwnDataDeletionStatus')).stage === 'media_finalize')
      break
    await f.call('owner', 'processOwnDataDeletion')
  }
  assert.equal((await f.call('owner', 'getOwnDataDeletionStatus')).stage, 'media_finalize')
  // Sort after owner-image so its failed check rolls back an earlier removal.
  const late = await f.asset('zz-late-owned-image')
  await f.db.set('media_assets', late.id, { ...late, erasure: true, state: 'deleting' })
  assert.equal((await f.raw('owner', 'processOwnDataDeletion')).error?.code, 'DELETION_IN_PROGRESS')
  assert.ok(await f.db.get('users', f.users.owner._id))
  assert.ok(await f.db.get('media_assets', 'owner-image'), 'failed finalization must roll back partial ledger removal')
  await f.db.set('media_assets', late.id, { ...late, erasure: true, state: 'deleted' })
  await f.finishDeletion('owner')
  assert.equal(await f.db.get('users', f.users.owner._id), undefined)
  assert.equal(await f.db.get('media_assets', 'owner-image'), undefined)
  assert.equal(await f.db.get('media_assets', late.id), undefined)
  assert.equal((await f.db.get('private_comments', privateRow.id)).content, '')
  assert.equal((await f.db.get('private_comments', unrelated.id)).content, 'synthetic-unrelated-private-body')
  assert.deepEqual(await f.db.get('media_assets', 'foreign-image'), foreignAsset)
  assert.equal((await f.db.get('posts', foreignPost.id)).visibility, 'active')
})

test('E x C: deleting a private comment or its author preserves the recipient post and image', async () => {
  const f = await fixture()
  await f.asset('recipient-image')
  const post = await f.post('owner', ['recipient-image'])
  const first = await f.privateComment('writer', post.id)
  const second = await f.privateComment('writer', post.id, { content: 'synthetic-private-author-residual' })
  const image = await f.db.get('media_assets', 'recipient-image')
  await f.call('writer', 'deleteComment', { commentId: first.id })
  assert.equal((await f.db.get('private_comments', first.id)).content, '')
  assert.deepEqual(await f.db.get('media_assets', 'recipient-image'), image)
  await f.call('writer', 'startOwnDataDeletion', { confirm: true })
  await f.finishDeletion('writer')
  assert.equal(await f.db.get('users', f.users.writer._id), undefined)
  const erased = await f.db.get('private_comments', second.id)
  assert.equal(erased.content, '')
  assert.notEqual(erased.authorUserId, f.users.writer.publicUserId)
  assert.equal((await f.db.get('posts', post.id)).visibility, 'active')
  assert.deepEqual((await f.db.get('posts', post.id)).mediaAssetIds, ['recipient-image'])
  assert.deepEqual(await f.db.get('media_assets', 'recipient-image'), image)
  assert.ok(await f.db.get('users', f.users.owner._id))
  assert.equal(f.sent.length, 0)
})

for (let offset = 0; offset <= legacyFeatureStages.length; offset++) {
  const stage = 11 + offset
  const expected = legacyFeatureStages[offset] || 'private_comments'
  test(`E x C x D: persisted A-D deletion stage ${stage} resumes as ${expected} and eventually erases E`, async () => {
    const f = await fixture()
    const post = await f.post()
    // The old workflow already erased its posts/comments before reaching C/D.
    await f.db.set('posts', post.id, { ...await f.db.get('posts', post.id), visibility: 'deleted', content: '' })
    await f.db.set('private_comments', 'private_comment_a_before_old_cursor', {
      postId: post.id,
      authorUserId: f.users.writer.publicUserId,
      privateRecipientUserId: f.users.owner.publicUserId,
      audience: 'private',
      visibility: 'active',
      content: 'synthetic-new-private-residual',
      createdAt: f.clock(),
    })
    await f.db.set('users', f.users.owner._id, {
      ...f.users.owner,
      deletion: { stage, processed: 17, ...(offset < legacyFeatureStages.length && { after: 'z_old_feature_cursor' }) },
    })
    const resumed = await f.call('owner', 'getOwnDataDeletionStatus')
    assert.equal(resumed.stage, expected, 'E must append after all persisted A-D feature stages, including the former finalizer')
    await f.finishDeletion('owner')
    assert.equal(await f.db.get('users', f.users.owner._id), undefined)
    const privateRow = await f.db.get('private_comments', 'private_comment_a_before_old_cursor')
    assert.equal(privateRow.content, '')
    assert.equal(privateRow.visibility, 'deleted')
    assert.notEqual(privateRow.privateRecipientUserId, f.users.owner.publicUserId)
    assert.equal(f.sent.length, 0)
  })
}
