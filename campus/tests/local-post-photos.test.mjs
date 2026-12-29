/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { localPhotoFixture as fixture } from './helpers/local-photo-fixture.mjs'
import './helpers/app-loader.mjs'

const { createLocalCommunityRepository, COMMUNITY_STORAGE_KEY } = await import('../src/repositories/community/local.ts')
const { LOCAL_ACCOUNT_STATE_KEY, cleanLocalPhotos, localPhotoReadPort, localPhotoSession, releaseLocalPhotos } = await import('../src/repositories/community/local-media.ts')
const { browserPhotoReadPort } = await import('../src/repositories/community/browser-media.ts')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { createMediaViewer } = await import('../src/services/media/view.ts')
const { postDraftKey } = await import('../src/repositories/community/post-draft.ts')

async function ninePhotos(t) {
  const f = await fixture(t)
  const images = Array.from({ length: 9 }, () => f.save())
  const post = await f.repo.createPost({ ...f.body, mediaAssetIds: images.map(i => i.id) }, 'batch')
  const inputs = images.map(i => ({ postId: post.id, assetId: i.id, variant: 'thumb' }))
  const reads = t.mock.method(uni, 'getStorageSync')
  const wallReads = () => reads.mock.calls.filter(c => c.arguments[0] === COMMUNITY_STORAGE_KEY).length
  return { ...f, images, inputs, wallReads, signal: new AbortController().signal }
}

test('nine native grid thumbnails use one fresh wall read per batch and stage, preserving file checks', async (t) => {
  const f = await ninePhotos(t)
  const viewer = createMediaViewer(localPhotoReadPort('me'))
  const paths = await Promise.all(f.inputs.map(input => viewer.load(input)))
  assert.deepEqual(paths, f.images.map(image => image.path))
  assert.equal(f.wallReads(), 7)
  paths.forEach(path => viewer.release(path))
  const port = localPhotoReadPort('me')
  const grants = await Promise.all(f.inputs.map(item => port.resolve(item, f.signal)))
  const downloads = grants.map(grant => port.download(grant.locator, f.signal))
  f.records.get(COMMUNITY_STORAGE_KEY).posts[0].media.shift()
  const results = await Promise.allSettled(downloads)
  assert.equal(results[0].reason?.code, 'FORBIDDEN')
  assert.deepEqual(results.slice(1).map(r => r.value), paths.slice(1))
  f.records.set(COMMUNITY_STORAGE_KEY, {})
  await assert.rejects(port.resolve(f.inputs[1], f.signal), { code: 'FORBIDDEN' })
})

test('browser gallery reuses only identical serialized walls and never memoizes permissions', async (t) => {
  const f = await ninePhotos(t)
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  t.after(() => {
    if (previous)
      Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  })
  const getItem = key => f.records.has(key) ? JSON.stringify({ type: 'object', data: f.records.get(key) }) : null
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: { getItem } } })
  const port = browserPhotoReadPort('me')
  const grants = await Promise.all(f.inputs.map(input => port.resolve(input, f.signal)))
  assert.equal(f.wallReads(), 1)
  const wall = f.records.get(COMMUNITY_STORAGE_KEY)
  const media = wall.posts[0].media
  const original = getItem(COMMUNITY_STORAGE_KEY)
  media[0].id = media[0].id.slice(0, -1) + (media[0].id.endsWith('x') ? 'y' : 'x')
  assert.equal(getItem(COMMUNITY_STORAGE_KEY).length, original.length)
  await assert.rejects(port.download(grants[0].locator, f.signal), { code: 'FORBIDDEN' })
  await port.resolve(f.inputs[1], f.signal)
  f.records.set(LOCAL_ACCOUNT_STATE_KEY, { generation: 1, status: 'active' })
  await assert.rejects(port.resolve(f.inputs[1], f.signal), { code: 'ACCOUNT_REQUIRED' })
  f.records.delete(LOCAL_ACCOUNT_STATE_KEY)
  f.records.set(COMMUNITY_STORAGE_KEY, { ...wall, version: -1 })
  await assert.rejects(port.resolve(f.inputs[1], f.signal), { code: 'FORBIDDEN' })
  f.records.delete(COMMUNITY_STORAGE_KEY)
  await assert.rejects(port.resolve(f.inputs[1], f.signal), { code: 'POST_HIDDEN' })
})

test('persistent local photo survives reopening and duplicate publication, image-only editing keeps order and permanent deletion releases only the copies', async (t) => {
  const f = await fixture(t)
  const first = f.save()
  const second = f.save()
  const input = { ...f.body, mediaAssetIds: [first.id, second.id] }
  const [post, replay] = await Promise.all([f.repo.createPost(input, 'req1'), f.repo.createPost(input, 'req1')])
  assert.equal(post.id, replay.id)
  releaseLocalPhotos('me', input.mediaAssetIds)
  const reopened = createLocalCommunityRepository()
  assert.deepEqual((await reopened.listPosts()).items.map(p => p.media.map(item => item.id)), [[first.id, second.id]])
  assert.ok(!JSON.stringify(f.records.get(COMMUNITY_STORAGE_KEY)).includes(f.root))
  const viewer = createMediaViewer(localPhotoReadPort('me'))
  for (const variant of ['thumb', 'original']) {
    const path = await viewer.load({ postId: post.id, assetId: first.id, variant })
    assert.equal(path, first.path)
    viewer.release(path)
  }
  const edited = await reopened.updatePost(post.id, { ...f.body, mediaAssetIds: [second.id] }, 0)
  assert.deepEqual(edited.media.map(item => item.id), [second.id])
  assert.equal(edited.editRevision, 1)
  assert.equal(fs.existsSync(first.path), false)
  await assert.rejects(viewer.load({ postId: post.id, assetId: first.id, variant: 'thumb' }))
  await reopened.deletePost(post.id)
  assert.equal(fs.existsSync(second.path), false)
  assert.ok(fs.existsSync(f.temp))
})

test('a nine-photo draft reopens in order, rejects an old truncated edit and releases only the selected removals', async (t) => {
  const f = await fixture(t)
  const images = Array.from({ length: 9 }, () => f.save())
  const ids = images.map(image => image.id)
  const input = { ...f.body, mediaAssetIds: ids }
  const draftKey = postDraftKey('local', '', 'me')
  uni.setStorageSync(draftKey, { input })
  releaseLocalPhotos('me', ids)
  assert.ok(images.every(image => fs.existsSync(image.path)))
  const post = await f.repo.createPost(uni.getStorageSync(draftKey).input, 'post-nine')
  uni.removeStorageSync(draftKey)
  const reopened = createLocalCommunityRepository()
  assert.deepEqual((await reopened.getPost(post.id)).media.map(item => item.id), ids)
  await assert.rejects(reopened.updatePost(post.id, { ...f.body, mediaAssetIds: ids.slice(0, 3) }, 0), { code: 'CONFLICT' })
  assert.deepEqual((await reopened.getPost(post.id)).media.map(item => item.id), ids)
  const after = await reopened.updatePost(post.id, { ...f.body, mediaAssetIds: ids.slice(1) }, 0, ids)
  assert.deepEqual(after.media.map(item => item.id), ids.slice(1))
  assert.equal(fs.existsSync(images[0].path), false)
  assert.ok(images.slice(1).every(image => fs.existsSync(image.path)))
})

test('a local post reopens with a distinct preview and original and both are reclaimed together', async (t) => {
  const f = await fixture(t)
  const previewTemp = join(f.root, 'preview-temp.jpg')
  fs.writeFileSync(previewTemp, Uint8Array.from([255, 216, 255, 2, 3]))
  const photo = f.session.save({ ...f.input, originalAvailable: true }, 4032, 3024, { ...f.input, path: previewTemp, bytes: 5 })
  const created = await f.repo.createPost({ ...f.body, mediaAssetIds: [photo.id] }, 'pair')
  releaseLocalPhotos('me', [photo.id])
  const reopened = createLocalCommunityRepository()
  const stored = (await reopened.listPosts()).items.find(post => post.id === created.id)
  assert.equal(stored.media[0].originalAvailable, true)
  const viewer = createMediaViewer(localPhotoReadPort('me'))
  const request = { postId: created.id, assetId: photo.id }
  const preview = await viewer.load({ ...request, variant: 'preview' })
  const original = await viewer.load({ ...request, variant: 'original' })
  assert.equal(preview, photo.path)
  assert.notEqual(original, preview)
  assert.deepEqual(fs.readFileSync(preview), fs.readFileSync(previewTemp))
  assert.deepEqual(fs.readFileSync(original), fs.readFileSync(f.temp))
  await reopened.deletePost(created.id)
  assert.equal(fs.existsSync(preview), false)
  assert.equal(fs.existsSync(original), false)
  await assert.rejects(viewer.load({ ...request, variant: 'original' }))
})

test('recycle hides a picture immediately, restoration reuses the file, identity deletion is retryable and invalidates old sessions', async (t) => {
  const f = await fixture(t)
  const image = f.save()
  const post = await f.repo.createPost({ ...f.body, mediaAssetIds: [image.id] }, 'req2')
  releaseLocalPhotos('me', [image.id])
  const viewer = createMediaViewer(localPhotoReadPort('me'))
  const request = { postId: post.id, assetId: image.id, variant: 'thumb' }
  await f.repo.changePostLifecycle({ postId: post.id, action: 'trash', expectedRevision: 0, clientRequestId: 'trash' })
  cleanLocalPhotos('me')
  assert.ok(fs.existsSync(image.path))
  await assert.rejects(viewer.load(request))
  await f.repo.changePostLifecycle({ postId: post.id, action: 'restore', expectedRevision: 1, clientRequestId: 'restore' })
  assert.equal(await viewer.load(request), image.path)
  assert.throws(() => localPhotoSession('u1'))
  await f.repo.startOwnDataDeletion()
  await assert.rejects(viewer.load(request))
  f.fileSystem.unlinkSync = () => {
    throw new Error('synthetic file in use')
  }
  await assert.rejects(f.repo.processOwnDataDeletion())
  assert.equal((await f.repo.getOwnDataDeletionStatus()).status, 'deleting')
  f.fileSystem.unlinkSync = fs.unlinkSync
  assert.equal((await f.repo.processOwnDataDeletion()).status, 'absent')
  assert.equal(fs.existsSync(image.path), false)
  await f.repo.activateAccount()
  assert.throws(f.save)
  await assert.rejects(f.repo.createPost({ ...f.body, mediaAssetIds: [image.id] }, 'req3'))
  assert.ok(fs.existsSync(f.temp))
})

test('reopened paired attachments validate each local copy independently and still enforce post access', async (t) => {
  const f = await fixture(t)
  const previewTemp = join(f.root, 'small.jpg')
  fs.writeFileSync(previewTemp, Uint8Array.from([255, 216, 255, 1]))
  const pair = f.session.save({ ...f.input, originalAvailable: true }, 4032, 3024, { ...f.input, path: previewTemp, bytes: 4 })
  const post = await f.repo.createPost({ ...f.body, mediaAssetIds: [pair.id] }, 'independent-copies')
  releaseLocalPhotos('me', [pair.id])
  const viewer = createMediaViewer(localPhotoReadPort('me'))
  const load = variant => viewer.load({ postId: post.id, assetId: pair.id, variant })
  const source = await load('original')
  const preview = await load('preview')
  fs.unlinkSync(source)
  await assert.rejects(load('original'), { code: 'INVALID_INPUT' })
  assert.equal(await load('thumb'), preview)
  assert.equal(await load('preview'), preview)
  fs.copyFileSync(f.temp, source)
  fs.writeFileSync(preview, new Uint8Array(4))
  await assert.rejects(load('preview'), { code: 'INVALID_INPUT' })
  assert.equal(await load('original'), source)
  fs.unlinkSync(preview)
  await assert.rejects(load('thumb'), { code: 'INVALID_INPUT' })
  assert.equal(await load('original'), source)
  await f.repo.changePostLifecycle({ postId: post.id, action: 'trash', expectedRevision: 0, clientRequestId: 'trash-pair' })
  for (const variant of ['thumb', 'preview', 'original'])
    await assert.rejects(load(variant), { code: 'POST_HIDDEN' })
  viewer.reset()
})

test('browser and native readers distinguish one removed attachment, a revoked original, a hidden or deleted post and a retired account', async (t) => {
  const f = await fixture(t)
  const pair = f.session.save({ ...f.input, originalAvailable: true }, 1200, 900, f.input)
  const sibling = f.save()
  const post = await f.repo.createPost({ ...f.body, mediaAssetIds: [pair.id, sibling.id] }, 'read-scope')
  const ports = [localPhotoReadPort('me'), browserPhotoReadPort('me')]
  const signal = new AbortController().signal
  const preview = { postId: post.id, assetId: pair.id, variant: 'preview' }
  const original = { ...preview, variant: 'original' }
  const next = { ...preview, assetId: sibling.id }
  const stored = uni.getStorageSync(COMMUNITY_STORAGE_KEY)
  const remaining = structuredClone(stored)
  const changed = remaining.posts.find(item => item.id === post.id)
  changed.media = changed.media.filter(item => item.id === pair.id)
  delete changed.media[0].originalAvailable
  const [nativeOriginal] = await Promise.all(ports.map(port => port.resolve(original, signal)))
  uni.setStorageSync(COMMUNITY_STORAGE_KEY, remaining)
  for (const port of ports) {
    await assert.rejects(port.resolve(next, signal), { code: 'FORBIDDEN' })
    await port.resolve(preview, signal)
    await assert.rejects(port.resolve(original, signal), { code: 'FORBIDDEN' })
  }
  await assert.rejects(ports[0].download(nativeOriginal.locator, signal), { code: 'FORBIDDEN' })
  await assert.rejects(ports[0].saveToAlbum(nativeOriginal.locator, signal), { code: 'FORBIDDEN' })
  uni.setStorageSync(COMMUNITY_STORAGE_KEY, stored)
  await f.repo.changePostLifecycle({ postId: post.id, action: 'trash', expectedRevision: 0, clientRequestId: 'scope-hide' })
  for (const port of ports)
    await assert.rejects(port.resolve(preview, signal), { code: 'POST_HIDDEN' })
  const restored = await f.repo.changePostLifecycle({ postId: post.id, action: 'restore', expectedRevision: 1, clientRequestId: 'scope-restore' })
  for (const port of ports) await port.resolve(preview, signal)
  await assert.rejects(f.repo.deletePost(post.id), { code: 'CONFLICT' })
  await assert.rejects(f.repo.deletePost(post.id, { source: 'trash', lifecycleRevision: 1 }), { code: 'CONFLICT' })
  for (const port of ports) {
    await port.resolve(preview, signal)
    await port.resolve(original, signal)
    await port.resolve(next, signal)
  }
  await f.repo.deletePost(post.id, { source: 'detail', lifecycleRevision: restored.revision, editRevision: restored.post.editRevision, status: null })
  for (const port of ports)
    await assert.rejects(port.resolve(preview, signal), { code: 'POST_DELETED' })
  await f.repo.startOwnDataDeletion()
  for (const port of ports)
    await assert.rejects(port.resolve(preview, signal), { code: 'ACCOUNT_DELETING' })
  await f.repo.processOwnDataDeletion()
  await f.repo.activateAccount()
  for (const port of ports)
    await assert.rejects(port.resolve(preview, signal), { code: 'ACCOUNT_REQUIRED' })
})

test('interrupted drafts retain their files, corrupt or full storage gives an actionable error and cloud transport never receives local paths or IDs', async (t) => {
  const f = await fixture(t)
  const image = f.save()
  const draftKey = postDraftKey('local', '', 'me', 'help')
  f.records.set(draftKey, { input: { mediaAssetIds: [image.id] } })
  releaseLocalPhotos('me', [image.id])
  assert.ok(fs.existsSync(image.path))
  fs.writeFileSync(image.path, new Uint8Array(f.input.bytes))
  await assert.rejects(f.repo.createPost({ ...f.body, mediaAssetIds: [image.id] }, 'bad'), /移除后重新选择/)
  assert.equal((await f.repo.listPosts()).items.length, 0)
  f.records.delete(draftKey)
  cleanLocalPhotos('me')
  assert.equal(fs.existsSync(image.path), false)
  f.fileSystem.copyFileSync = () => {
    throw new Error('synthetic quota full')
  }
  assert.throws(f.save, /存储空间/)
  assert.ok(fs.existsSync(f.temp))
  const calls = []
  const cloud = createCloudCommunityRepository(async (...args) => {
    calls.push(args)
  }, 'synthetic')
  for (const id of [image.id, image.path, 'wxfile://tmp/synthetic.jpg']) {
    await assert.rejects(cloud.createPost({ ...f.body, mediaAssetIds: [id] }, 'no-network'), { code: 'INVALID_INPUT' })
    await assert.rejects(cloud.updatePost('post', { ...f.body, mediaAssetIds: [id] }, 0), { code: 'INVALID_INPUT' })
  }
  assert.deepEqual(calls, [])
})
