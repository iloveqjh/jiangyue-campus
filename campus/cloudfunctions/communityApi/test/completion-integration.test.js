const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { userKey } = require('../lib/auth')
const { createFeatures } = require('../lib/features')
const { actorFromUser, createMediaStore } = require('../lib/media/store')
const { memoryDb } = require('../test-support/memory-db')

function data(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}
const policy = { version: 'integration-fixture', maxImages: 3, maxBytes: 1024, dailyBytes: 4096, dailyUploads: 100, dailyRequests: 10000, requestsPerMinute: 1000, mimes: ['image/png'], maxEdge: 100, maxPixels: 10000, timeZone: 'Asia/Shanghai', sessionMs: 100, finishLeaseMs: 20, reviewMs: 50, unattachedMs: 100, sourceRetentionMs: 25, restoreMs: 200, deleteLeaseMs: 10, deleteRetryMs: 15, deleteAttempts: 2, batchSize: 12 }
async function fixture(maxImages = policy.maxImages) {
  const db = memoryDb()
  const now = 1800000000000
  const environment = 'integration-fixture'
  const store = createMediaStore({ db, environment })
  const originals = new Map()
  const media = { environment, store, policy: { ...policy, maxImages }, actorFromUser, capabilities: { upload: true }, objects: { head: async key => originals.get(key) } }
  const api = createApi(db, { media, now: () => now, feedEnabled: true, feedKey: 'integration-only-not-a-production-secret', lifecycleEnabled: true, trashRetentionMs: 500, moderation: { check: async () => 'pass' } })
  const call = (action, input = {}, name = 'owner') => api({ action, input }, name)
  for (const name of ['owner', 'other', 'admin'])
    data(await call('activateMyCommunityAccount', { confirm: true }, name))
  const owner = await db.get('users', userKey('owner'))
  const admin = await db.get('users', userKey('admin'))
  await db.set('users', admin._id, { ...admin, role: 'admin' })
  async function asset(id, user = owner) {
    const original = { key: `fixture/${id}`, etag: 'synthetic-etag', version: 'synthetic-version', digest: 'synthetic-digest', width: 1, height: 1, mime: 'image/png', bytes: 10 }
    originals.set(original.key, original)
    await db.set('media_assets', id, { id, environment, scope: 'community_post', owner: actorFromUser(user), state: 'ready', original, policyVersion: policy.version, expiresAt: now + 1000, quotaSettled: true, refCount: 0 })
  }
  const create = (ids, request = 'create') => call('createPost', { category: 'dynamic', content: '合成图片帖子', clientRequestId: request, ...(ids !== undefined && { mediaAssetIds: ids }) })
  const change = (postId, action, expectedRevision, request = action) => call('changePostLifecycle', { postId, action, expectedRevision, clientRequestId: request })
  return { db, media, owner, asset, call, create, change, now }
}

test('media post create/edit/trash/restore share one transaction and an independent media revision', async () => {
  const f = await fixture()
  await f.asset('image-one')
  const post = data(await f.create(['image-one']))
  assert.deepEqual(post.media, [{ id: 'image-one', width: 1, height: 1, mime: 'image/png' }])
  const published = await f.db.get('posts', post.id)
  assert.equal(published.mediaRevision, 1)
  data(await f.call('updatePost', { postId: post.id, category: 'dynamic', content: '旧客户端仅编辑正文', expectedRevision: 0 }))
  const edited = await f.db.get('posts', post.id)
  assert.equal(edited.createdAt, published.createdAt)
  assert.deepEqual(edited.mediaAssetIds, ['image-one'])
  assert.equal(edited.mediaRevision, 1)
  data(await f.change(post.id, 'trash', 0))
  const trashed = await f.db.get('posts', post.id)
  assert.equal(trashed.visibility, 'trashed')
  assert.deepEqual(trashed.mediaAssetIds, [])
  assert.deepEqual(trashed.recoverableMediaAssetIds, ['image-one'])
  assert.equal((await f.db.get('media_assets', 'image-one')).expiresAt, trashed.trash.until)
  assert.equal((await f.call('getPost', { postId: post.id }, 'other')).ok, false)
  const restored = data(await f.change(post.id, 'restore', 1))
  assert.equal(restored.post.media[0].id, 'image-one')
  assert.equal((await f.db.get('posts', post.id)).createdAt, published.createdAt)
  assert.equal((await f.db.get('media_assets', 'image-one')).state, 'attached')
})

test('foreign assets and failed updates cannot leave partial media ownership or lose current refs', async () => {
  const f = await fixture()
  await f.asset('owned')
  await f.asset('foreign', await f.db.get('users', userKey('other')))
  const denied = await f.create(['foreign'])
  assert.equal(denied.ok, false)
  assert.equal((await f.db.get('media_assets', 'foreign')).state, 'ready')
  const post = data(await f.create(['owned'], 'create-owned'))
  const result = await f.call('updatePost', { postId: post.id, category: 'dynamic', content: '不应提交', expectedRevision: 0, mediaAssetIds: ['foreign'] })
  assert.equal(result.ok, false)
  assert.deepEqual((await f.db.get('posts', post.id)).mediaAssetIds, ['owned'])
  assert.equal((await f.db.get('media_assets', 'owned')).state, 'attached')
})

test('nine approved photos remain ordered on publish and require a full original set to change in an old editor', async () => {
  const f = await fixture(9)
  const ids = Array.from({ length: 10 }, (_, i) => `ready-${i}`)
  for (const id of ids)
    await f.asset(id)
  assert.equal((await f.create(ids, 'too-many')).error.code, 'INVALID_INPUT')
  const initial = ids.slice(0, 9)
  const post = data(await f.create(initial, 'nine'))
  assert.deepEqual(post.media.map(item => item.id), initial)
  const input = { postId: post.id, category: 'dynamic', content: '编辑合成九图', expectedRevision: 0 }
  assert.equal((await f.call('updatePost', { ...input, mediaAssetIds: initial.slice(0, 3) })).error.code, 'CONFLICT')
  assert.equal((await f.call('updatePost', { ...input, mediaAssetIds: [], expectedMediaAssetIds: initial.slice(1) })).error.code, 'CONFLICT')
  assert.deepEqual(data(await f.call('updatePost', input)).media.map(item => item.id), initial)
  const edited = data(await f.call('updatePost', { ...input, expectedRevision: 1, mediaAssetIds: initial.slice(1), expectedMediaAssetIds: initial }))
  assert.deepEqual(edited.media.map(item => item.id), initial.slice(1))
  assert.equal((await f.db.get('media_assets', initial[0])).state, 'delete_pending')
})

test('permanent trash deletion is author-only and removes refs before deferred physical cleanup', async () => {
  const f = await fixture()
  await f.asset('erase-image')
  const post = data(await f.create(['erase-image']))
  data(await f.change(post.id, 'trash', 0))
  assert.equal((await f.call('deletePost', { postId: post.id }, 'admin')).error.code, 'FORBIDDEN')
  data(await f.call('deletePost', { postId: post.id }))
  const erased = await f.db.get('posts', post.id)
  assert.equal(erased.content, '')
  assert.equal(erased.mediaAssetIds, undefined)
  assert.equal(erased.recoverableMediaAssetIds, undefined)
  const asset = await f.db.get('media_assets', 'erase-image')
  assert.equal(asset.erasure, true)
  assert.equal(asset.refCount, 0)
  assert.equal(asset.attachment, undefined)
  assert.equal(asset.owner.userId, f.owner.publicUserId)
})

test('account erasure retains accounting and ownership until confirmed physical deletion', async () => {
  const f = await fixture()
  await f.asset('account-image')
  await f.db.set('media_budgets', 'budget', { ownerUserId: f.owner.publicUserId, ownerAccountKey: f.owner._id, reserved: 0, confirmed: 10 })
  data(await f.call('startOwnDataDeletion', { confirm: true }))
  let result
  for (let index = 0; index < 30; index++) {
    result = await f.call('processOwnDataDeletion')
    if (!result.ok)
      break
  }
  assert.equal(result.error.code, 'DELETION_IN_PROGRESS')
  assert.ok(await f.db.get('media_budgets', 'budget'))
  assert.equal((await f.db.get('media_assets', 'account-image')).erasure, true)
  const asset = await f.db.get('media_assets', 'account-image')
  await f.db.set('media_assets', asset.id, { ...asset, state: 'deleted' })
  for (let index = 0; index < 30; index++) {
    const state = data(await f.call('processOwnDataDeletion'))
    if (state.status === 'absent')
      break
  }
  assert.equal(await f.db.get('users', f.owner._id), undefined)
  assert.equal(await f.db.get('media_assets', asset.id), undefined)
  assert.equal(await f.db.get('media_budgets', 'budget'), undefined)
})

test('real optional feature bootstrap remains fail-closed without platform configuration', async () => {
  const db = memoryDb()
  const features = createFeatures({ db, cloud: {}, env: {} })
  assert.equal(features.subscriptions.isEnabled(), false)
  assert.equal(features.media.clientPolicy().upload, false)
  assert.equal(features.media.clientPolicy().access, false)
  assert.equal(features.media.capabilities.cleanup, false)
  assert.equal(db.collections.size, 0)
})

test('account erasure stays within real transaction operation limits when more than three images are configured', async () => {
  const f = await fixture()
  for (let index = 0; index < 12; index++) {
    const ids = []
    for (let image = 0; image < 10; image++) {
      const id = `batch-${index}-${image}`
      await f.asset(id)
      ids.push(id)
    }
    await f.db.set('posts', `post-${index}`, { authorUserId: f.owner.publicUserId, visibility: 'active', content: '合成多图历史帖', mediaAssetIds: ids, mediaRevision: 1, createdAt: f.now })
  }
  data(await f.call('startOwnDataDeletion', { confirm: true }))
  for (let index = 0; index < 4; index++)
    data(await f.call('processOwnDataDeletion'))
  const posts = [...f.db.collections.get('posts').values()]
  assert.equal(posts.length, 12)
  assert.ok(posts.every(row => row.visibility === 'deleted' && row.mediaAssetIds === undefined))
  assert.ok([...f.db.collections.get('media_assets').values()].every(row => row.erasure && row.refCount === 0))
})

test('default-off optional tables do not break legacy account deletion, but storage failures remain blocking', async () => {
  for (const code of [-502005, -502001]) {
    const db = memoryDb()
    const scan = db.scan
    db.scan = (collection, options) => {
      if (collection.startsWith('media_') || collection.startsWith('subscription_'))
        throw Object.assign(new Error('synthetic storage response'), { errCode: code })
      return scan(collection, options)
    }
    const features = createFeatures({ db, cloud: {}, env: {} })
    const api = createApi(db, features)
    const call = (action, input = {}) => api({ action, input }, 'synthetic-default-off')
    data(await call('activateMyCommunityAccount', { confirm: true }))
    data(await call('startOwnDataDeletion', { confirm: true }))
    let result
    for (let index = 0; index < 35; index++) {
      result = await call('processOwnDataDeletion')
      if (!result.ok || result.data.status === 'absent')
        break
    }
    if (code === -502005) {
      assert.equal(data(result).status, 'absent')
    }
    else {
      assert.equal(result.ok, false)
      assert.ok(await db.get('users', userKey('synthetic-default-off')))
    }
  }
})
