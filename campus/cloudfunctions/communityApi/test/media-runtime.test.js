const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { randomBytes } = require('node:crypto')
const { test } = require('node:test')
const jpeg = require('jpeg-js')
const { PNG } = require('pngjs')
const { createApi } = require('../lib/api')
const { postDto } = require('../lib/dto')
const { createMediaPostHooks } = require('../lib/media-posts')
const { selectPostMedia, transitionPostMedia } = require('../lib/media/attachments')
const { minimalExif, sanitizeImage, sha256 } = require('../lib/media/image-codec')
const { CHUNK_BYTES, createMediaObjects } = require('../lib/media/objects')
const { policy, runtimeFixture } = require('./media-runtime-fixture')

const pixels = Buffer.from([255, 0, 0, 255, 0, 128, 255, 255, 77, 155, 201, 255, 199, 111, 33, 255])
const jpg = jpeg.encode({ width: 2, height: 2, data: pixels }, 90).data
const png = PNG.sync.write({ width: 2, height: 2, data: pixels })
function sanitize(bytes, mime, overrides = {}) {
  return sanitizeImage(bytes, { bytes: bytes.length, mime }, { ...policy, ...overrides })
}
async function upload(fixture, bytes = jpg, mime = 'image/jpeg', requestId = 'request', scope) {
  const grant = await fixture.runtime.service.reserveMediaUpload(fixture.actor, { requestId, bytes: bytes.length, mime, scope })
  for (let index = 0; index * CHUNK_BYTES < bytes.length; index++) {
    const part = bytes.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES)
    await fixture.runtime.uploadChunk(fixture.actor, { assetId: grant.assetId, sessionId: grant.sessionId, index, base64: part.toString('base64'), sha256: sha256(part) })
  }
  return grant
}

test('media API keeps upload progress and cancellation with the owner and opens published photos to readers', async () => {
  const f = await runtimeFixture()
  const api = createApi(f.db, { media: f.runtime, now: f.clock })
  const call = (actor, action, input) => api({ action, input }, actor.openid)
  const { assetId, sessionId } = await upload(f)
  const session = { assetId, sessionId }
  const progress = await call(f.user, 'inspectMediaUpload', session)
  assert.equal(progress.data.chunks.length, 1)
  assert.equal(progress.data.chunks[0].bytes, jpg.length)
  for (const action of ['inspectMediaUpload', 'getMediaStatus', 'cancelMediaUpload']) {
    const denied = await call(f.reader, action, action === 'inspectMediaUpload' ? session : { assetId })
    assert.equal(denied.error.code, 'MEDIA_UNAVAILABLE')
  }
  const cancelled = await call(f.user, 'cancelMediaUpload', { assetId })
  assert.equal(cancelled.data.state, 'delete_pending')
  assert.deepEqual(await call(f.user, 'cancelMediaUpload', { assetId }), cancelled)

  const photo = await upload(f, png, 'image/png', 'approved-image')
  await f.runtime.service.finishMediaUpload(f.actor, photo)
  const input = { postId: 'synthetic-post', assetId: photo.assetId, variant: 'original' }
  assert.equal((await call(f.user, 'getMediaStatus', { assetId: photo.assetId })).data.state, 'pending_review')
  assert.equal((await call(f.reader, 'resolveMediaAccess', input)).error.code, 'MEDIA_UNAVAILABLE')
  await f.approve(photo.assetId)
  await f.publish(photo.assetId)
  const access = await call(f.reader, 'resolveMediaAccess', input)
  const chunk = await call(f.reader, 'readMediaChunk', { locator: access.data.locator, index: 0 })
  assert.deepEqual(Buffer.from(chunk.data.base64, 'base64'), png)
})

test('nine-image post reads each asset once per mutation and retains cover order and trash deadline', async () => {
  const f = await runtimeFixture({ policy: { maxImages: 9 } })
  const hooks = createMediaPostHooks(f.runtime)
  const ids = []
  for (let i = 0; i < 9; i++) {
    const grant = await upload(f, jpg, 'image/jpeg', `grid-${i}`)
    await f.runtime.service.finishMediaUpload(f.actor, grant)
    await f.approve(grant.assetId)
    ids.push(grant.assetId)
  }
  const { get, set } = f.db
  const reads = { users: 0, media_assets: 0 }
  const writes = { users: 0, media_assets: 0 }
  f.db.get = (name, id) => {
    if (Object.hasOwn(reads, name))
      reads[name]++
    return get(name, id)
  }
  f.db.set = (name, id, row) => {
    if (Object.hasOwn(writes, name))
      writes[name]++
    return set(name, id, row)
  }
  const attach = (post, order) => f.db.transaction(async (tx) => {
    const fields = await hooks.attach(tx, f.user, post, 'grid', order, f.clock())
    await tx.set('posts', 'grid', { authorUserId: f.user.publicUserId, visibility: 'active', ...fields })
    assert.deepEqual(fields.media.map(item => item.id), order)
  })
  await attach(undefined, ids)
  assert.deepEqual(reads, { users: 2, media_assets: 9 })
  assert.deepEqual(writes, { users: 1, media_assets: 9 })
  await attach(await get('posts', 'grid'), [...ids].reverse())
  const post = await get('posts', 'grid')
  const until = f.clock() + 80_000
  const deleted = await f.db.transaction(tx => hooks.transition(tx, post, { trash: { until } }, 'delete', f.clock()))
  assert.deepEqual(deleted.recoverableMediaAssetIds, [...ids].reverse())
  assert.deepEqual(reads, { users: 6, media_assets: 27 })
  assert.deepEqual(writes, { users: 3, media_assets: 27 })
  for (const id of ids)
    assert.equal((await get('media_assets', id)).expiresAt, until)
})

test('media account reuse is scoped to one transaction and keeps the write conflict fence', async () => {
  const f = await runtimeFixture()
  const { set } = f.db
  let fences = 0
  f.db.set = (name, id, row) => {
    if (name === 'users')
      fences++
    return set(name, id, row)
  }
  await f.runtime.store.transact(async (tx) => {
    assert.equal(await tx.isActive(f.actor), true)
    assert.equal(await tx.isActive({ ...f.actor, userId: 'new', generation: 'new' }), false)
    assert.equal(await tx.isActive({ ...f.actor, generation: 'new' }), false)
    assert.equal(fences, 0)
    assert.equal(await tx.isActive(f.actor, { write: true }), true)
    assert.equal(await tx.isActive(f.actor, { write: true }), true)
    assert.equal(fences, 1)
  })
  await set('users', f.user._id, { ...f.user, deletion: { status: 'pending' } })
  assert.equal(await f.runtime.store.transact(tx => tx.isActive(f.actor)), false)
})

test('reviewed account avatar updates historical author views without adding image copies to posts or comments', async () => {
  const f = await runtimeFixture()
  const api = createApi(f.db, { media: f.runtime, now: f.clock, moderation: { check: async () => 'pass' } })
  const call = (action, input, openid = f.user.openid) => api({ action, input }, openid)
  const profile = avatarAssetId => ({ displayName: '棠', avatarAssetId })
  const post = (await call('createPost', { category: 'dynamic', content: '校园合成帖子', clientRequestId: 'older-post' })).data
  const comment = (await call('createComment', { postId: post.id, content: '校园合成评论', clientRequestId: 'older-comment' })).data
  const originalUser = (await call('bootstrapCurrentUser', {})).data
  assert.equal(originalUser.displayName, '资料待完善')
  assert.equal(originalUser.usesDefaultNickname, true)
  assert.equal(originalUser.profileSetupRequired, undefined)
  assert.equal((await call('getMediaCapabilities', {})).data.avatarUpload, true)

  const grant = await upload(f, jpg, 'image/jpeg', 'avatar-upload', 'community_avatar')
  assert.equal((await f.runtime.service.finishMediaUpload(f.actor, grant)).state, 'pending_review')
  assert.equal((await call('updateMyCommunityProfile', profile(grant.assetId))).error.code, 'MEDIA_UNAVAILABLE')
  assert.equal(await f.approve(grant.assetId), 'applied')
  assert.equal((await call('updateMyCommunityProfile', profile(grant.assetId), f.reader.openid)).error.code, 'MEDIA_UNAVAILABLE')

  const saved = await call('updateMyCommunityProfile', profile(grant.assetId))
  assert.equal(saved.ok, true, JSON.stringify(saved))
  const avatar = saved.data.avatar
  assert.match(avatar, /^data:image\/jpeg;base64,\/9j\//)
  assert.equal(jpeg.decode(Buffer.from(avatar.split(',')[1], 'base64')).width, 2)
  assert.equal(saved.data.displayName, '棠')
  assert.equal(saved.data.usesDefaultNickname, undefined)
  assert.equal(saved.data.avatarAssetId, undefined)
  assert.equal((await f.db.get('media_assets', grant.assetId)).state, 'delete_pending')
  assert.equal((await call('updateMyCommunityProfile', profile(grant.assetId))).data.avatar, avatar)
  assert.equal((await call('getPost', { postId: post.id }, f.reader.openid)).data.author.avatar, avatar)
  assert.equal((await call('listPosts', {}, f.reader.openid)).data.items[0].author.displayName, '棠')
  assert.equal((await call('listComments', { postId: post.id }, f.reader.openid)).data.items[0].author.avatar, avatar)
  assert.equal((await call('getComment', { commentId: comment.id }, f.reader.openid)).data.author.displayName, '棠')
  assert.equal((await f.db.get('posts', post.id)).author.avatar, undefined)
  assert.equal((await f.db.get('comments', comment.id)).author.avatar, undefined)
  assert.equal((await call('updateMyCommunityProfile', { displayName: '一棠' })).data.avatar, avatar)
  assert.equal((await call('updateMyCommunityProfile', { displayName: '一棠', avatarAssetId: null })).data.avatar, undefined)
  assert.equal((await call('getPost', { postId: post.id }, f.reader.openid)).data.author.avatar, undefined)
})

test('required community setup gates public writes and reuses reviewed media and historical author projection', async () => {
  const f = await runtimeFixture()
  const options = { media: f.runtime, now: f.clock, moderation: { check: async () => 'pass' } }
  const previous = createApi(f.db, options)
  const api = createApi(f.db, { ...options, profileSetupRequired: true })
  const call = (action, input, openid = f.user.openid) => api({ action, input }, openid)
  const postInput = { category: 'dynamic', content: '候选切换前的帖子', clientRequestId: 'before-profile' }
  const legacyName = `江粤同学${f.user.publicUserId.slice(-6)}`
  const legacyFour = `江粤同学 ${String(Number.parseInt(f.user.publicUserId.slice(-6), 16) % 10000).padStart(4, '0')}`
  await f.db.set('users', f.user._id, { ...f.user, displayName: legacyFour, usesDefaultNickname: undefined })
  const post = (await previous({ action: 'createPost', input: postInput }, f.user.openid)).data
  await f.db.set('users', f.user._id, { ...f.user, displayName: legacyName, usesDefaultNickname: undefined })
  assert.equal(post.author.displayName, '资料待完善')
  assert.equal((await call('bootstrapCurrentUser', {})).data.profileSetupRequired, true)
  const opened = await call('activateMyCommunityAccount', { confirm: true }, 'synthetic-new-account')
  assert.equal(opened.data.displayName, '资料待完善')
  assert.equal(opened.data.profileSetupRequired, true)
  assert.equal((await call('createPost', postInput)).data.id, post.id)
  assert.equal((await call('createPost', { ...postInput, clientRequestId: 'public-gate' })).error.code, 'PROFILE_SETUP_REQUIRED')
  const reply = { postId: post.id, content: '候选公开评论', clientRequestId: 'comment-gate' }
  assert.equal((await call('createComment', reply)).error.code, 'PROFILE_SETUP_REQUIRED')
  const direct = await call('createPrivateComment', { ...reply, clientRequestId: 'private-still-allowed' }, f.reader.openid)
  assert.equal(direct.data.audience, 'private')

  const avatar = await upload(f, jpg, 'image/jpeg', 'setup-avatar', 'community_avatar')
  await f.runtime.service.finishMediaUpload(f.actor, avatar)
  const profile = { displayName: '候选新昵称', avatarAssetId: avatar.assetId, completeProfileSetup: true }
  assert.equal((await call('updateMyCommunityProfile', { ...profile, displayName: legacyName })).error.code, 'INVALID_INPUT')
  assert.equal((await call('updateMyCommunityProfile', { ...profile, displayName: '微信用户' })).error.code, 'INVALID_INPUT')
  assert.equal((await call('updateMyCommunityProfile', { ...profile, avatarAssetId: undefined })).error.code, 'INVALID_INPUT')
  assert.equal((await call('updateMyCommunityProfile', profile)).error.code, 'MEDIA_UNAVAILABLE')
  assert.equal((await f.db.get('users', f.user._id)).displayName, legacyName)
  assert.equal(await f.approve(avatar.assetId), 'applied')
  assert.equal((await call('updateMyCommunityProfile', profile, f.reader.openid)).error.code, 'MEDIA_UNAVAILABLE')
  const saved = (await call('updateMyCommunityProfile', profile)).data
  assert.equal(saved.displayName, profile.displayName)
  assert.equal(saved.profileSetupComplete, true)
  assert.equal(saved.profileSetupRequired, undefined)
  assert.equal((await call('updateMyCommunityProfile', profile)).data.avatar, saved.avatar)
  assert.equal((await call('createPost', { ...postInput, clientRequestId: 'public-gate' })).data.author.displayName, profile.displayName)
  const comment = (await call('createComment', reply)).data
  const historical = (await call('getPost', { postId: post.id }, f.reader.openid)).data.author
  assert.equal(historical.displayName, profile.displayName)
  assert.equal(historical.avatar, saved.avatar)
  assert.equal(historical.profileSetupComplete, undefined)
  assert.equal(historical.profileSetupRequired, undefined)
  assert.equal((await call('getComment', { commentId: comment.id }, f.reader.openid)).data.author.avatar, saved.avatar)

  const edited = (await call('updateMyCommunityProfile', { displayName: '自行改名' })).data
  assert.equal(edited.displayName, '自行改名')
  assert.equal(edited.profileSetupComplete, true)
  assert.equal(edited.profileSetupRequired, undefined)
  const cleared = (await call('updateMyCommunityProfile', { displayName: '自行改名', avatarAssetId: null })).data
  assert.equal(cleared.profileSetupComplete, true)
  assert.equal(cleared.profileSetupRequired, true)
  assert.equal((await call('createPost', { ...postInput, clientRequestId: 'avatar-cleared' })).error.code, 'PROFILE_SETUP_REQUIRED')
})

test('real JPEG metadata strip preserves exact decoded pixels, orientation and compressed scan', () => {
  const comment = Buffer.from('GPS=synthetic-location camera-time=2001-01-01')
  const com = Buffer.alloc(comment.length + 4)
  com.writeUInt16BE(0xFFFE)
  com.writeUInt16BE(comment.length + 2, 2)
  comment.copy(com, 4)
  const bytes = Buffer.concat([jpg.subarray(0, 2), minimalExif(6), com, jpg.subarray(2)])
  const result = sanitize(bytes, 'image/jpeg')
  assert.equal(result.orientation, 6)
  assert.equal(result.bytes.includes(comment), false)
  assert.deepEqual(jpeg.decode(result.bytes).data, jpeg.decode(jpg).data)
  const scan = jpg.indexOf(Buffer.from([255, 218]))
  assert.ok(result.bytes.subarray(result.bytes.indexOf(Buffer.from([255, 218]))).equals(jpg.subarray(scan)))
  assert.equal(sanitize(result.bytes, 'image/jpeg').bytes.equals(result.bytes), true)
})

test('real PNG retains exact compressed bytes and pixels; invalid CRC, profile and bounds fail closed', () => {
  const clean = sanitize(png, 'image/png')
  assert.ok(clean.bytes.equals(png))
  assert.deepEqual(PNG.sync.read(clean.bytes).data, pixels)
  const broken = Buffer.from(png)
  broken[29] ^= 1
  assert.throws(() => sanitize(broken, 'image/png'), { code: 'MEDIA_INVALID_IMAGE' })
  assert.throws(() => sanitize(png, 'image/png', { maxPixels: 1 }), { code: 'MEDIA_INVALID_IMAGE' })
  const icc = Buffer.concat([Buffer.from([255, 226, 0, 14]), Buffer.from('ICC_PROFILE\0', 'binary')])
  assert.throws(() => sanitize(Buffer.concat([jpg.subarray(0, 2), icc, jpg.subarray(2)]), 'image/jpeg'), { code: 'MEDIA_UNSUPPORTED_PROFILE' })
  assert.throws(() => sanitize(jpg.subarray(0, jpg.length - 2), 'image/jpeg'), { code: 'MEDIA_INVALID_IMAGE' })
  const interlace = Buffer.from(png)
  interlace[28] = 1
  assert.throws(() => sanitize(interlace, 'image/png'), { code: 'MEDIA_UNSUPPORTED_IMAGE' })
})

test('real runtime assembles chunks, reconciles lost SDK acknowledgement once and requires trusted approval', async () => {
  const f = await runtimeFixture({ lostAck: true })
  const grant = await upload(f)
  const inspected = await f.runtime.inspectUpload(f.actor, { assetId: grant.assetId, sessionId: grant.sessionId })
  assert.equal(inspected.bytes, jpg.length)
  assert.equal(inspected.chunks.length, 1)
  assert.equal((await f.runtime.service.finishMediaUpload(f.actor, grant)).state, 'pending_review')
  assert.equal(f.calls.upload, 1)
  await assert.rejects(f.runtime.service.acceptReviewCallback({ assetId: grant.assetId, succeeded: true, verdict: 'pass' }), { code: 'MEDIA_INVALID_CALLBACK' })
  assert.equal(await f.approve(grant.assetId), 'applied')
  assert.equal((await f.runtime.service.getMediaStatus(f.actor, grant.assetId)).state, 'ready')
  assert.equal((await f.db.get('media_assets', grant.assetId)).owner.accountKey, f.user._id)
  const stored = [...f.files.values()][0]
  assert.deepEqual(jpeg.decode(stored).data, jpeg.decode(jpg).data)
  assert.equal(f.runtime.capabilities.cleanup, false)
  assert.equal(f.runtime.capabilities.erasureCleanup, false)
})

test('chunk immutable replay, session, ownership and canonical encoding checks', async () => {
  const f = await runtimeFixture()
  const grant = await upload(f)
  const input = { assetId: grant.assetId, sessionId: grant.sessionId, index: 0, base64: jpg.toString('base64'), sha256: sha256(jpg) }
  assert.equal((await f.runtime.uploadChunk(f.actor, input)).status, 'stored')
  const changed = Buffer.from(jpg)
  changed[10] ^= 1
  await assert.rejects(f.runtime.uploadChunk(f.actor, { ...input, base64: changed.toString('base64'), sha256: sha256(changed) }), { code: 'MEDIA_REQUEST_CONFLICT' })
  await assert.rejects(f.runtime.uploadChunk(f.runtime.actorFromUser(f.reader), input), { code: 'MEDIA_UNAVAILABLE' })
  await assert.rejects(f.runtime.uploadChunk(f.actor, { ...input, base64: `${input.base64}\n` }), { code: 'MEDIA_INVALID_INPUT' })
  await assert.rejects(f.runtime.uploadChunk(f.actor, { ...input, index: 1 }), { code: 'MEDIA_INVALID_INPUT' })
  await assert.rejects(f.runtime.uploadChunk(f.actor, { ...input, sessionId: 'wrong' }), { code: 'MEDIA_UNAVAILABLE' })
  f.move(policy.sessionMs)
  await assert.rejects(f.runtime.uploadChunk(f.actor, input), { code: 'MEDIA_SESSION_EXPIRED' })
})

test('negotiated upload accepts a photo larger than the legacy chunk and keeps 256 KiB downloads', async () => {
  const f = await runtimeFixture()
  const width = 320
  const height = 320
  const photo = PNG.sync.write({ width, height, data: randomBytes(width * height * 4) })
  const { actions } = f.runtime
  const { uploadChunkBytes: chunkBytes, chunkBytes: downloadChunkBytes } = await actions.getMediaCapabilities({}, f.user)
  assert.equal(chunkBytes, 92160)
  assert.equal(downloadChunkBytes, 262144)
  assert.ok(photo.length > downloadChunkBytes)
  const input = { requestId: 'negotiated', bytes: photo.length, mime: 'image/png', chunkBytes }
  const grant = await actions.reserveMediaUpload(input, f.user)
  const session = { assetId: grant.assetId, sessionId: grant.sessionId }
  assert.equal(grant.created, true)
  assert.equal(grant.chunkBytes, chunkBytes)
  assert.equal((await f.db.get('media_assets', grant.assetId)).uploadChunkBytes, chunkBytes)
  assert.deepEqual(await actions.reserveMediaUpload(input, f.user), { ...session, state: 'reserved', chunkBytes, expiresAt: grant.expiresAt, uploadTarget: grant.uploadTarget })
  await assert.rejects(actions.reserveMediaUpload({ ...input, chunkBytes: undefined }, f.user), { code: 'MEDIA_REQUEST_CONFLICT' })
  await assert.rejects(actions.reserveMediaUpload({ ...input, chunkBytes: downloadChunkBytes }, f.user), { code: 'MEDIA_INVALID_INPUT' })
  const chunkInput = (index, bytes) => ({ ...session, index, base64: bytes.toString('base64'), sha256: sha256(bytes) })
  await assert.rejects(actions.uploadMediaChunk(chunkInput(0, photo.subarray(0, downloadChunkBytes)), f.user), { code: 'MEDIA_INVALID_INPUT' })
  const receipts = []
  for (let offset = 0, index = 0; offset < photo.length; offset += chunkBytes, index++) {
    const part = chunkInput(index, photo.subarray(offset, offset + chunkBytes))
    const receipt = await actions.uploadMediaChunk(part, f.user)
    if (index === 0)
      assert.deepEqual(await actions.uploadMediaChunk(part, f.user), receipt)
    receipts.push({ index, bytes: receipt.bytes, sha256: receipt.sha256 })
  }
  const inspected = await actions.inspectMediaUpload(session, f.user)
  assert.equal(inspected.chunkBytes, chunkBytes)
  assert.deepEqual(inspected.chunks, receipts)
  const { getMany } = f.db
  const batches = []
  f.db.getMany = async (name, ids) => {
    if (name === 'media_chunks')
      batches.push(ids.length)
    return (await getMany(name, ids)).reverse()
  }
  assert.equal((await actions.finishMediaUpload(session, f.user)).state, 'pending_review')
  assert.deepEqual(batches, [4, 1])
  await f.approve(grant.assetId)
  await f.publish(grant.assetId)
  const read = await actions.readMediaFirstChunk({ postId: 'synthetic-post', assetId: grant.assetId, variant: 'original' }, f.reader)
  assert.equal(Buffer.from(read.base64, 'base64').length, downloadChunkBytes)
  assert.equal(read.imageSha256, sha256(photo))
  assert.equal(read.done, false)
  const asset = await f.db.get('media_assets', grant.assetId)
  assert.equal(asset.storage.original.chunkManifest.chunkBytes, downloadChunkBytes)
  assert.equal((await f.db.scan('media_chunks')).length, receipts.length)
  f.move(policy.sessionMs)
  const until = f.clock() + policy.deleteLeaseMs
  await f.db.set('media_assets', asset.id, { ...asset, lease: { role: 'source', until } })
  const source = await f.runtime.objects.head(asset.keys.source)
  await f.runtime.objects.deleteVersion(source, { until })
  assert.equal((await f.db.scan('media_chunks')).length, 0)
})

test('legacy original recovers a missing middle chunk and a partial batch without duplicate upload or review', async () => {
  const f = await runtimeFixture()
  const photo = PNG.sync.write({ width: 400, height: 400, data: randomBytes(400 * 400 * 4) })
  const grant = await upload(f, photo, 'image/png', 'legacy-resume')
  const middle = (await f.db.scan('media_chunks')).find(row => row.index === 1)
  await f.db.remove('media_chunks', middle._id)
  const finish = () => f.runtime.service.finishMediaUpload(f.actor, grant)
  await assert.rejects(finish(), { code: 'MEDIA_UPLOAD_MISSING' })
  assert.equal(f.calls.upload, 0)
  assert.equal(f.calls.review, 0)
  await f.runtime.uploadChunk(f.actor, { assetId: grant.assetId, sessionId: grant.sessionId, index: 1, base64: middle.data, sha256: middle.digest })
  const { getMany } = f.db
  const batches = []
  f.db.getMany = async (name, ids) => {
    const rows = await getMany(name, ids)
    if (name !== 'media_chunks')
      return rows
    batches.push(ids.length)
    return rows.filter(row => row._id !== middle._id)
  }
  assert.equal((await finish()).state, 'pending_review')
  assert.equal((await finish()).state, 'pending_review')
  assert.deepEqual(batches, [2, 1])
  assert.equal(f.calls.upload, 1)
  assert.equal(f.calls.review, 1)
})

test('legacy sessions keep their original wire format and only known upload transaction conflicts are retryable', async () => {
  const f = await runtimeFixture()
  const { actions } = f.runtime
  const bytes = Buffer.alloc(CHUNK_BYTES + 1)
  const input = { requestId: 'legacy', bytes: bytes.length, mime: 'image/jpeg' }
  const grant = await actions.reserveMediaUpload(input, f.user)
  const session = { assetId: grant.assetId, sessionId: grant.sessionId }
  assert.equal(grant.chunkBytes, CHUNK_BYTES)
  assert.equal(Object.hasOwn(await f.db.get('media_assets', grant.assetId), 'uploadChunkBytes'), false)
  await assert.rejects(actions.reserveMediaUpload({ ...input, chunkBytes: 92160 }, f.user), { code: 'MEDIA_REQUEST_CONFLICT' })
  const part = bytes.subarray(0, CHUNK_BYTES)
  const upload = { ...session, index: 0, base64: part.toString('base64'), sha256: sha256(part) }
  assert.equal((await actions.uploadMediaChunk(upload, f.user)).bytes, CHUNK_BYTES)
  assert.equal((await actions.inspectMediaUpload(session, f.user)).chunkBytes, CHUNK_BYTES)
  const transaction = f.db.transaction
  f.db.transaction = async () => {
    throw Object.assign(new Error('synthetic conflict'), { code: 'DATABASE_TRANSACTION_CONFLICT' })
  }
  for (const [method, params] of [
    ['reserveMediaUpload', input],
    ['inspectMediaUpload', session],
    ['uploadMediaChunk', upload],
    ['finishMediaUpload', session],
    ['getMediaStatus', session],
    ['cancelMediaUpload', session],
  ]) {
    await assert.rejects(actions[method](params, f.user), { code: 'MEDIA_RETRY' })
  }
  f.db.transaction = async () => {
    throw Object.assign(new Error('synthetic provider error'), { code: 'DATABASE_TIMEOUT' })
  }
  await assert.rejects(actions.uploadMediaChunk(upload, f.user), { code: 'DATABASE_TIMEOUT' })
  f.db.transaction = transaction
})

test('negotiated upload reserves actual copy bytes at 1 MB and rejects one extra byte without lowering the legacy policy', async () => {
  const f = await runtimeFixture()
  const { actions } = f.runtime
  const advertised = await actions.getMediaCapabilities({}, f.user)
  assert.equal(advertised.uploadMaxBytes, 1_000_000)
  assert.equal(advertised.maxBytes, policy.maxBytes)
  const input = { bytes: 1_000_000, mime: 'image/jpeg', chunkBytes: advertised.uploadChunkBytes }
  const limit = await actions.reserveMediaUpload({ ...input, requestId: 'at-limit' }, f.user)
  await assert.rejects(actions.reserveMediaUpload({ ...input, bytes: input.bytes + 1, requestId: 'over-limit' }, f.user), { code: 'MEDIA_IMAGE_TOO_LARGE' })
  const asset = await f.db.get('media_assets', limit.assetId)
  const budget = await f.db.get('media_budgets', asset.budgetId)
  assert.equal(budget.reserved, input.bytes)
  assert.equal(budget.uploads, 1)
  assert.equal((await actions.reserveMediaUpload({ bytes: input.bytes + 1, mime: input.mime, requestId: 'legacy-higher-limit' }, f.user)).chunkBytes, CHUNK_BYTES)
})

test('private delivery checks current post and account on every chunk including cached original', async () => {
  const f = await runtimeFixture()
  const grant = await upload(f, png, 'image/png')
  await f.runtime.service.finishMediaUpload(f.actor, grant)
  await f.approve(grant.assetId)
  await f.publish(grant.assetId)
  const reader = f.runtime.actorFromUser(f.reader)
  const access = await f.runtime.service.resolveMediaAccess(reader, { postId: 'synthetic-post', assetId: grant.assetId, variant: 'original' })
  const part = await f.runtime.readChunk(reader, { locator: access.locator, index: 0 })
  assert.ok(Buffer.from(part.base64, 'base64').equals(png))
  assert.equal(part.done, true)
  await assert.rejects(f.runtime.readChunk(f.actor, { locator: access.locator, index: 0 }), { code: 'MEDIA_UNAVAILABLE' })
  const post = await f.db.get('posts', 'synthetic-post')
  await f.db.set('posts', post._id, { ...post, visibility: 'hidden' })
  await assert.rejects(f.runtime.readChunk(reader, { locator: access.locator, index: 0 }), { code: 'MEDIA_UNAVAILABLE' })
  await f.db.set('posts', post._id, post)
  await f.db.set('users', f.user._id, { ...f.user, deletion: { state: 'deleting' } })
  await assert.rejects(f.runtime.readChunk(reader, { locator: access.locator, index: 0 }), { code: 'MEDIA_UNAVAILABLE' })
  assert.ok((await f.db.get('media_assets', grant.assetId)).usage.deliveredChunks === 1)
})

test('original upload is explicit, immutable on retry, and bounded independently of compressed uploads', async () => {
  const f = await runtimeFixture()
  const { actions } = f.runtime
  const caps = await actions.getMediaCapabilities({}, f.user)
  assert.equal(caps.originalUploadMaxBytes, policy.maxBytes)
  const params = { bytes: 1_000_001, mime: 'image/jpeg', requestId: 'original-size', chunkBytes: caps.uploadChunkBytes }
  await assert.rejects(actions.reserveMediaUpload(params, f.user), { code: 'MEDIA_IMAGE_TOO_LARGE' })
  await assert.rejects(actions.reserveMediaUpload({ ...params, originalAvailable: 'true' }, f.user), { code: 'MEDIA_INVALID_INPUT' })
  const explicit = { ...params, originalAvailable: true }
  const created = await actions.reserveMediaUpload(explicit, f.user)
  assert.equal((await actions.reserveMediaUpload(explicit, f.user)).assetId, created.assetId)
  await assert.rejects(actions.reserveMediaUpload(params, f.user), { code: 'MEDIA_REQUEST_CONFLICT' })
  await assert.rejects(actions.reserveMediaUpload({ ...explicit, requestId: 'too-big', bytes: caps.originalUploadMaxBytes + 1 }, f.user), { code: 'MEDIA_IMAGE_TOO_LARGE' })
  const legacy = { ...params, bytes: 99, requestId: 'old-photo' }
  const old = await actions.reserveMediaUpload(legacy, f.user)
  assert.equal((await actions.reserveMediaUpload({ ...legacy, originalAvailable: false }, f.user)).assetId, old.assetId)
  assert.equal((await f.db.get('media_assets', old.assetId)).originalAvailable, undefined)
  await assert.rejects(actions.reserveMediaUpload({ ...legacy, originalAvailable: true }, f.user), { code: 'MEDIA_REQUEST_CONFLICT' })
  assert.equal((await f.db.scan('media_assets')).length, 2)
})

test('a published explicit original has a bounded preview, exact sanitized full image, and renewed authorization', async () => {
  const f = await runtimeFixture()
  const { actions } = f.runtime
  const photo = jpeg.encode({ width: 1440, height: 720, data: Buffer.alloc(1440 * 720 * 4, 220) }, 95).data
  const comment = Buffer.from('private camera location')
  const source = Buffer.concat([photo.subarray(0, 2), minimalExif(6), Buffer.from([255, 254, 0, comment.length + 2]), comment, photo.subarray(2)])
  const grant = await actions.reserveMediaUpload({ requestId: 'full-photo', bytes: source.length, mime: 'image/jpeg', originalAvailable: true }, f.user)
  const session = { assetId: grant.assetId, sessionId: grant.sessionId }
  await actions.uploadMediaChunk({ ...session, index: 0, base64: source.toString('base64'), sha256: sha256(source) }, f.user)
  assert.equal((await actions.finishMediaUpload(session, f.user)).state, 'pending_review')
  const request = { postId: 'synthetic-post', assetId: grant.assetId, variant: 'preview' }
  await assert.rejects(actions.readMediaFirstChunk(request, f.reader), { code: 'MEDIA_UNAVAILABLE' })
  await f.approve(grant.assetId)
  await f.publish(grant.assetId)
  const asset = await f.db.get('media_assets', grant.assetId)
  const post = await f.db.get('posts', request.postId)
  const media = await f.runtime.store.transact(async tx => selectPostMedia(tx, await tx.getPost(request.postId), 'isolated'))
  const dto = postDto({ ...post, media, author: f.user, createdAt: 1, updatedAt: 1 })
  assert.deepEqual(dto.media, [{ id: grant.assetId, width: 1440, height: 720, mime: 'image/jpeg', originalAvailable: true }])
  const preview = await actions.readMediaFirstChunk(request, f.reader)
  assert.equal(preview.originalAvailable, true)
  assert.equal(preview.derived, true)
  assert.equal(preview.done, true)
  assert.ok(preview.bytes <= CHUNK_BYTES)
  assert.notEqual(preview.imageSha256, asset.original.digest)
  const decoded = jpeg.decode(Buffer.from(preview.base64, 'base64'))
  assert.deepEqual([decoded.width, decoded.height], [540, 1080])
  const original = await actions.readMediaFirstChunk({ ...request, variant: 'original' }, f.reader)
  assert.equal(original.imageSha256, asset.original.digest)
  assert.deepEqual(Buffer.from(original.base64, 'base64'), sanitize(source, 'image/jpeg').bytes)
  assert.equal(Buffer.from(original.base64, 'base64').includes(comment), false)
  assert.equal(f.calls.upload, 1)
  assert.equal(f.files.size, 1)
  await f.db.set('posts', request.postId, { ...post, visibility: 'hidden' })
  await assert.rejects(actions.readMediaFirstChunk(request, f.reader), { code: 'MEDIA_UNAVAILABLE' })
  await assert.rejects(actions.readMediaFirstChunk({ ...request, variant: 'original' }, f.reader), { code: 'MEDIA_UNAVAILABLE' })
})

test('accounting for a cached original cannot change the image returned by that read', async () => {
  const f = await runtimeFixture()
  const first = await upload(f, png, 'image/png', 'first-original')
  const second = await upload(f, jpg, 'image/jpeg', 'second-original')
  for (const grant of [first, second])
    await f.runtime.service.finishMediaUpload(f.actor, grant)
  const imageA = await f.db.get('media_assets', first.assetId)
  const imageB = await f.db.get('media_assets', second.assetId)
  const accountingStarted = Promise.withResolvers()
  const resumeAccounting = Promise.withResolvers()
  let hold = false
  const objects = createMediaObjects({
    cloud: f.cloud,
    store: {
      async transact(callback) {
        const wait = hold
        hold = false
        const result = await f.runtime.store.transact(callback)
        if (wait) {
          accountingStarted.resolve()
          await resumeAccounting.promise
        }
        return result
      },
    },
    environment: 'isolated',
    policy,
    fileIDPrefix: 'cloud://isolated.bucket/',
    clock: f.clock,
  })
  const expected = await objects.readOriginal(imageA)
  hold = true
  const cachedRead = objects.readOriginal(imageA)
  await accountingStarted.promise
  try {
    const otherImage = await objects.readOriginal(imageB)
    assert.notDeepEqual(otherImage, expected)
  }
  finally {
    resumeAccounting.resolve()
  }
  assert.deepEqual(await cachedRead, expected)
})

test('unverified review, missing privacy confirmation and oversized manifest cannot enable uploads', async () => {
  for (const options of [{ noReview: true }, { capabilities: { reviewTransportVerified: false } }, { capabilities: { review: false } }, { capabilities: { privateNamespaceConfirmed: false } }, { policy: { maxBytes: CHUNK_BYTES * 81 } }, { policy: { maxImages: 11 } }]) {
    const f = await runtimeFixture(options)
    assert.equal(f.runtime.clientPolicy().upload, false)
    await assert.rejects(f.runtime.service.reserveMediaUpload(f.actor, { requestId: 'r', bytes: jpg.length, mime: 'image/jpeg' }), { code: 'MEDIA_DISABLED' })
  }
})

test('pausing new images preserves owner recovery, submitted review callbacks and authorized old images', async () => {
  const f = await runtimeFixture()
  const published = await upload(f, png, 'image/png', 'published-image')
  await f.runtime.service.finishMediaUpload(f.actor, published)
  await f.approve(published.assetId)
  await f.publish(published.assetId)

  const staged = await upload(f, jpg, 'image/jpeg', 'staged-image')
  const pending = await upload(f, jpg, 'image/jpeg', 'pending-review')
  const cancelled = await upload(f, jpg, 'image/jpeg', 'cancelled-review')
  await f.runtime.service.finishMediaUpload(f.actor, pending)
  await f.runtime.service.finishMediaUpload(f.actor, cancelled)
  const reviewCalls = f.calls.review
  const storageWrites = f.calls.upload
  const paused = f.createRuntime({ upload: false })
  assert.equal(paused.clientPolicy().upload, false)
  assert.equal(paused.clientPolicy().access, true)
  assert.equal(paused.clientPolicy().uploadChunkBytes, undefined)

  const session = { assetId: staged.assetId, sessionId: staged.sessionId }
  await assert.rejects(paused.actions.reserveMediaUpload({ requestId: 'stopped', bytes: jpg.length, mime: 'image/jpeg' }, f.user), { code: 'MEDIA_DISABLED' })
  await assert.rejects(paused.actions.uploadMediaChunk({ ...session, index: 0, base64: jpg.toString('base64'), sha256: sha256(jpg) }, f.user), { code: 'MEDIA_DISABLED' })
  await assert.rejects(paused.actions.finishMediaUpload(session, f.user), { code: 'MEDIA_DISABLED' })
  assert.equal(f.calls.upload, storageWrites)
  assert.equal(f.calls.review, reviewCalls)

  const inspected = await paused.actions.inspectMediaUpload(session, f.user)
  assert.deepEqual(inspected.chunks, [{ index: 0, bytes: jpg.length, sha256: sha256(jpg) }])
  await assert.rejects(paused.actions.inspectMediaUpload({ ...session, sessionId: 'wrong-session' }, f.user), { code: 'MEDIA_UNAVAILABLE' })
  await assert.rejects(paused.actions.inspectMediaUpload(session, f.reader), { code: 'MEDIA_UNAVAILABLE' })
  const awaitingResult = { assetId: pending.assetId }
  assert.equal((await paused.actions.getMediaStatus(awaitingResult, f.user)).state, 'pending_review')
  await assert.rejects(paused.actions.getMediaStatus(awaitingResult, f.reader), { code: 'MEDIA_UNAVAILABLE' })
  await assert.rejects(paused.actions.cancelMediaUpload(awaitingResult, f.reader), { code: 'MEDIA_UNAVAILABLE' })
  const cancelInput = { assetId: cancelled.assetId }
  assert.equal((await paused.actions.cancelMediaUpload(cancelInput, f.user)).state, 'delete_pending')
  assert.equal((await paused.actions.cancelMediaUpload(cancelInput, f.user)).state, 'delete_pending')
  assert.equal(await f.approve(cancelled.assetId, paused), 'ignored')
  await assert.rejects(paused.service.acceptReviewCallback({ assetId: pending.assetId }), { code: 'MEDIA_INVALID_CALLBACK' })
  assert.equal(await f.approve(pending.assetId, paused), 'applied')
  assert.equal((await paused.actions.getMediaStatus(awaitingResult, f.user)).state, 'ready')
  assert.equal(f.calls.review, reviewCalls)

  const publishedInput = { assetId: published.assetId }
  await assert.rejects(paused.actions.cancelMediaUpload(publishedInput, f.user), { code: 'MEDIA_UNAVAILABLE' })
  const first = await paused.actions.readMediaFirstChunk({ ...publishedInput, postId: 'synthetic-post', variant: 'original' }, f.reader)
  assert.ok(Buffer.from(first.base64, 'base64').equals(png))

  const missingPrivacyConfirmation = f.createRuntime({ upload: false, privateNamespaceConfirmed: false })
  await assert.rejects(missingPrivacyConfirmation.actions.getMediaStatus(awaitingResult, f.user), { code: 'MEDIA_DISABLED' })
  await assert.rejects(missingPrivacyConfirmation.actions.cancelMediaUpload(awaitingResult, f.user), { code: 'MEDIA_DISABLED' })

  const checked = []
  const moderation = { async check({ content }) {
    checked.push(content)
    return content.includes('应拒绝') ? 'risky' : 'pass'
  } }
  const api = createApi(f.db, { media: paused, now: f.clock, moderation })
  const createPost = input => api({ action: 'createPost', input: { category: 'dynamic', ...input } }, f.user.openid)
  assert.equal((await createPost({ content: '合成图文', clientRequestId: 'paused-attachment', mediaAssetIds: [pending.assetId] })).error?.code, 'MEDIA_DISABLED')
  assert.equal((await f.db.get('media_assets', pending.assetId)).state, 'ready')
  assert.ok((await createPost({ content: '合成纯文字', clientRequestId: 'normal-text' })).data?.id)
  assert.equal((await createPost({ content: '应拒绝的合成正文', clientRequestId: 'blocked-text' })).error?.code, 'CONTENT_REJECTED')
  assert.deepEqual(checked, ['合成图文', '合成纯文字', '应拒绝的合成正文'])
  assert.equal(f.db.collections.get('posts').size, 2)
})

test('a post hidden during a cold storage read cannot return an authorized response', async () => {
  let hideOnRead = false
  const f = await runtimeFixture({ beforeDownload: async () => {
    if (hideOnRead) {
      const post = await f.db.get('posts', 'synthetic-post')
      await f.db.set('posts', post._id, { ...post, visibility: 'hidden' })
    }
  } })
  const grant = await upload(f)
  await f.runtime.service.finishMediaUpload(f.actor, grant)
  await f.approve(grant.assetId)
  await f.publish(grant.assetId)
  const access = await f.runtime.service.resolveMediaAccess(f.actor, { postId: 'synthetic-post', assetId: grant.assetId, variant: 'original' })
  f.move(30_001)
  hideOnRead = true
  await assert.rejects(f.runtime.readChunk(f.actor, { locator: access.locator, index: 0 }), { code: 'MEDIA_UNAVAILABLE' })
  assert.equal((await f.db.get('media_assets', grant.assetId)).usage.deliveredChunks, undefined)
})

test('account erasure preserves object tombstone and owner until physical deletion is verified', async () => {
  const f = await runtimeFixture()
  const grant = await upload(f)
  await f.runtime.service.finishMediaUpload(f.actor, grant)
  const row = await f.db.get('media_assets', grant.assetId)
  await f.db.transaction(tx => f.runtime.eraseRow(tx, 'media_assets', row, f.user))
  const after = await f.db.get('media_assets', grant.assetId)
  assert.equal(after.state, 'delete_pending')
  assert.equal(after.erasure, true)
  assert.equal(after.owner.accountKey, f.user._id)
  assert.deepEqual(after.storage, row.storage)
  assert.equal(f.files.size, 1)
})

test('A trash normalization preserves recovery references and C restores after original verification', async () => {
  const f = await runtimeFixture()
  const grant = await upload(f)
  await f.runtime.service.finishMediaUpload(f.actor, grant)
  await f.approve(grant.assetId)
  await f.publish(grant.assetId)
  await f.db.transaction(async (tx) => {
    const refs = await transitionPostMedia(f.runtime.store.forTransaction(tx), { environment: 'isolated', policy, postId: 'synthetic-post', expectedRevision: 1, nextRevision: 2, action: 'delete', now: 1000 })
    const raw = await tx.get('posts', 'synthetic-post')
    await tx.set('posts', raw._id, { ...raw, ...refs, visibility: 'trashed', mediaRevision: 2, trash: { recoverUntil: 1000 + policy.restoreMs } })
  })
  const raw = await f.db.get('posts', 'synthetic-post')
  assert.deepEqual(raw.recoverableMediaAssetIds, [grant.assetId])
  const verifiedOriginals = await f.runtime.verifyOriginalsForRestore(raw)
  await f.db.transaction(async (tx) => {
    const refs = await transitionPostMedia(f.runtime.store.forTransaction(tx), { environment: 'isolated', policy, postId: raw._id, expectedRevision: 2, nextRevision: 3, action: 'restore', now: 1000, verifiedOriginals })
    await tx.set('posts', raw._id, { ...raw, ...refs, visibility: 'active', trash: undefined, mediaRevision: 3 })
  })
  const restored = await f.db.get('posts', raw._id)
  assert.deepEqual(restored.mediaAssetIds, [grant.assetId])
  assert.equal((await f.db.get('media_assets', grant.assetId)).attachment.postRevision, 3)
})
