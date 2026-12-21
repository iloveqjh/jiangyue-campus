import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import * as fs from 'node:fs'
import { join } from 'node:path'
// eslint-disable-next-line test/no-import-node-test -- Uses the repository test runner.
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { h, nextTick, shallowReactive } from 'vue'
import { localPhotoFixture } from './helpers/local-photo-fixture.mjs'
import { byClass, compileGalleryComponent, element, gate, renderer } from './helpers/media-component-renderer.mjs'

const { createMediaViewer } = await import('../src/services/media/view.ts')
const { createWallMediaRecorder } = await import('../src/services/media/wall-diagnostics.ts')
const { localPhotoReadPort } = await import('../src/repositories/community/local-media.ts')
const { default: Gallery } = await import(compileGalleryComponent())

function findAll(node, name) {
  return [
    ...(node.props.class?.split(' ').includes(name) ? [node] : []),
    ...node.children.flatMap(child => findAll(child, name)),
  ]
}

async function tap(node) {
  assert.ok(node)
  assert.ok(!node.props.disabled)
  await node.props.onTap({ stopPropagation() {} })
  await tick()
}

// The component and native read port are real. Native decode events and the
// album callback are supplied here; this fixture has no screen or photo album.
function decoded(node) {
  assert.ok(node?.props.src)
  node.props.onLoad({ currentTarget: { dataset: { ticket: node.props['data-ticket'] } } })
}

async function galleryFixture(t, inline = false) {
  const f = await localPhotoFixture(t)
  const small = Uint8Array.from([255, 216, 255, 2, 3])
  const smallFile = join(f.root, 'preview.jpg')
  fs.writeFileSync(smallFile, small)
  const first = f.session.save({ ...f.input, originalAvailable: true }, 2200, 1400, { ...f.input, path: smallFile, bytes: small.length })
  const images = [first, f.save(), f.save()]
  const post = await f.repo.createPost({ ...f.body, mediaAssetIds: images.map(image => image.id) }, 'three-diagnostic-files')
  const native = localPhotoReadPort('me')
  const requested = []
  const album = []
  const events = []
  let paused
  globalThis.wx.saveImageToPhotosAlbum = ({ filePath, success }) => {
    album.push(fs.readFileSync(filePath))
    success({})
  }
  const viewer = createMediaViewer({
    ...native,
    async resolve(input, signal) {
      requested.push({ variant: input.variant, image: post.media.findIndex(item => item.id === input.assetId) + 1 })
      if (paused?.variant === input.variant) {
        const { wait } = paused
        paused = undefined
        await wait.hold()
      }
      return native.resolve(input, signal)
    },
  })
  const visit = createWallMediaRecorder(event => events.push(event))
  const props = shallowReactive({ postId: post.id, items: post.media, scopeKey: post.id, diagnostic: visit(post.id, inline ? 'wall' : 'detail'), viewer, privateThumbnails: true, local: true, inline })
  const root = element('root')
  const app = renderer.createApp({ render: () => h(Gallery, props) })
  app.mount(root)
  t.after(() => app.unmount())
  await tick()
  const thumbImages = () => findAll(root, 'post-media-image')
  assert.equal(thumbImages().length, 3)
  thumbImages().forEach(decoded)
  return {
    ...f,
    root,
    images,
    post,
    events,
    requested,
    album,
    small,
    thumbImages,
    cells: () => findAll(root, 'post-media-cell'),
    control: name => byClass(root, name),
    originalButton: () => findAll(root, 'media-viewer-button').find(node => node.text.trim() === '查看原图'),
    async repeat() {
      props.diagnostic = visit(post.id, 'detail')
      await nextTick()
    },
    pause(variant) {
      const wait = gate()
      paused = { variant, wait }
      return wait
    },
  }
}

test('wall previews mount an overlay only while open and never attach a native page container', async (t) => {
  const f = await galleryFixture(t, true)
  const contains = (node, tag) => node.tag === tag || node.children.some(child => contains(child, tag))
  const assertWallState = (opened) => {
    assert.equal(contains(f.root, 'page-container'), false)
    assert.equal(contains(f.root, 'root-portal'), opened)
    assert.equal(!!f.control('wall-image-viewer'), opened)
    assert.equal(f.cells().length, 3)
  }

  assertWallState(false)
  for (const index of [0, 1]) {
    await tap(f.cells()[index])
    assertWallState(true)
    assert.ok(f.control('media-viewer-movable'))
    await tap(f.control('media-viewer-close'))
    assertWallState(false)
  }
})

test('three-image detail records the first and retained grid, only requests an original on tap, saves the displayed variant and cancels a late original', async (t) => {
  const f = await galleryFixture(t)
  assert.deepEqual(f.requested, [1, 2, 3].map(image => ({ image, variant: 'thumb' })))
  assert.deepEqual(f.events.map(entry => [entry.stage, entry.visit, entry.render]), [['first-grid-image', 'first', 'decoded']])

  const openFirst = async () => {
    await tap(f.cells()[0])
    decoded(f.control('media-viewer-preview'))
    await nextTick()
  }
  await openFirst()
  assert.equal(f.requested.some(entry => entry.variant === 'original'), false)
  await tap(f.control('media-viewer-save'))
  assert.deepEqual(f.album[0], Buffer.from(f.small))

  const paused = f.pause('original')
  const demand = tap(f.originalButton())
  await paused.ready
  await tap(f.control('media-viewer-close'))
  paused.release()
  await demand
  assert.equal(f.control('media-viewer'), undefined)

  await f.repeat()
  assert.equal(f.requested.filter(entry => entry.variant === 'thumb').length, 3)
  await openFirst()
  await tap(f.originalButton())
  const original = f.control('media-viewer-original').children[0]
  decoded(original)
  await nextTick()
  await tap(f.control('media-viewer-save'))
  assert.deepEqual(f.album[1], fs.readFileSync(f.temp))
  assert.deepEqual(f.events.map(entry => [entry.run, entry.stage, entry.outcome]), [
    [1, 'first-grid-image', 'ok'],
    [1, 'clear-preview', 'ok'],
    [1, 'save', 'ok'],
    [1, 'original', 'cancelled'],
    [2, 'first-grid-image', 'ok'],
    [2, 'clear-preview', 'ok'],
    [2, 'original', 'ok'],
    [2, 'save', 'ok'],
  ])
  assert.equal(f.events[4].render, 'retained')
  assert.equal(f.events[4].visit, 'repeat')
  assert.ok(f.events.every(entry => entry.sample === 1 && entry.ms >= 0))
  assert.ok(f.events.filter(entry => entry.readyMs !== undefined).every(entry => entry.ms >= entry.readyMs))
  t.diagnostic(JSON.stringify({ nativePortRequests: f.requested, stages: f.events }))
})

test('native album cancellation keeps the current image, missing callback settles as unknown and a late success cannot complete the retry', async (t) => {
  const f = await galleryFixture(t)
  await tap(f.cells()[2])
  decoded(f.control('media-viewer-preview'))
  await nextTick()
  function startSave() {
    const { promise: request, resolve } = Promise.withResolvers()
    globalThis.wx.saveImageToPhotosAlbum = resolve
    return { request, settled: tap(f.control('media-viewer-save')) }
  }

  const cancelled = startSave()
  const first = await cancelled.request
  first.fail({ errMsg: 'saveImageToPhotosAlbum:fail cancel' })
  await cancelled.settled
  assert.equal(f.events.at(-1).outcome, 'cancelled')
  assert.ok(f.control('media-viewer-preview'))
  assert.ok(!f.control('media-viewer-save').props.disabled)

  // Only the missing native callback needs the fake clock. Wait for each
  // request to reach the platform before advancing its deadline or settling it.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const unknown = startSave()
  const stale = await unknown.request
  t.mock.timers.tick(30_000)
  await unknown.settled
  assert.equal(f.events.at(-1).outcome, 'failed')
  assert.equal(f.control('media-viewer-notice').text.trim(), '未收到保存结果，请先查看相册。')

  const retry = startSave()
  const active = await retry.request
  stale.success({})
  await tick()
  assert.ok(f.control('media-viewer-save').props.disabled)
  assert.equal(f.events.at(-1).outcome, 'failed')
  active.success({})
  await retry.settled
  assert.equal(f.events.at(-1).outcome, 'ok')
  assert.ok(!f.control('media-viewer-save').props.disabled)

  globalThis.wx.saveImageToPhotosAlbum = () => {
    throw new Error('saveImageToPhotosAlbum:fail cancel')
  }
  await tap(f.control('media-viewer-save'))
  assert.equal(f.events.at(-1).outcome, 'cancelled')
  assert.ok(!f.control('media-viewer-save').props.disabled)
  t.diagnostic(JSON.stringify({ albumCallbacks: ['cancelled', 'missing', 'success', 'cancelled'], stages: f.events }))
})

for (const revoke of ['post', 'account', 'reactivated-account']) {
  test(`missing single local file remains retryable, then ${revoke} revocation clears all three images and the open viewer`, async (t) => {
    const f = await galleryFixture(t)
    fs.unlinkSync(f.images[1].path)
    await tap(f.cells()[1])
    assert.ok(f.control('media-viewer-retry'))
    assert.deepEqual(f.events.at(-1).outcome, 'failed')
    assert.equal(f.events.at(-1).image, 2)
    assert.equal(f.thumbImages().length, 3, 'a missing preview does not discard already decoded siblings')
    await tap(f.control('media-viewer-close'))
    await tap(f.cells()[2])
    decoded(f.control('media-viewer-preview'))
    assert.equal(f.events.at(-1).image, 3)
    assert.equal(f.events.at(-1).outcome, 'ok')
    await tap(f.control('media-viewer-close'))
    fs.copyFileSync(f.temp, f.images[1].path)
    await tap(f.cells()[1])
    decoded(f.control('media-viewer-preview'))
    assert.equal(f.events.at(-1).outcome, 'ok')
    if (revoke === 'post') {
      await f.repo.changePostLifecycle({ postId: f.post.id, action: 'trash', expectedRevision: 0, clientRequestId: 'retire-post' })
    }
    else {
      await f.repo.startOwnDataDeletion()
      if (revoke === 'reactivated-account') {
        await f.repo.processOwnDataDeletion()
        await f.repo.activateAccount()
      }
    }
    await tap(f.control('media-viewer-save'))
    assert.equal(f.events.at(-1).stage, 'save')
    assert.equal(f.events.at(-1).outcome, 'failed')
    assert.equal(f.album.length, 0)
    assert.equal(f.control('media-viewer'), undefined)
    assert.equal(f.thumbImages().length, 0)
    assert.equal(findAll(f.cells()[0].parent, 'post-media-placeholder').length, 3)
    t.diagnostic(JSON.stringify({ revoke, stages: f.events }))
  })
}
