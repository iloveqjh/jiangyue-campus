/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { parseCommunityMediaCapabilities, communityCopyPolicy, communityImageMime, pickCommunityCopies, createCommunityMediaDraft, mediaPickerNotice } = await import('../src/services/community-media-ui.ts')
const policy = { maxImages: 3, maxBytes: 10000, mimes: ['image/jpeg', 'image/png'] }
const file = { path: 'user-selected-original', bytes: 1024, mime: 'image/jpeg' }
function fixture(state = 'ready') {
  const canceled = []
  const checked = []
  let sequence = 0
  const port = { reserve: async () => ({ assetId: 'new-asset', state: 'reserved', sessionId: 'session', uploadTarget: 'synthetic' }), upload: async () => {}, finish: async () => ({ state }), status: async (id) => {
    checked.push(id)
    return { state: id.startsWith('old') ? 'attached' : state }
  }, cancel: async id => canceled.push(id), releaseLocal: () => {} }
  return { port, canceled, checked, draft: createCommunityMediaDraft(port, policy, ['old-b', 'old-a'], () => String(++sequence)) }
}

test('media UI accepts only an explicit successful capability envelope and a real finite policy', () => {
  for (const raw of [null, {}, { ok: false }, { ok: true, data: { upload: true } }, { ok: true, data: { upload: true, ...policy, maxImages: 0 } }, { ok: true, data: { upload: true, ...policy, maxImages: 11 } }, { ok: true, data: { upload: true, ...policy, mimes: ['image/gif'] } }])
    assert.equal(parseCommunityMediaCapabilities(raw).upload, false)
  assert.deepEqual(parseCommunityMediaCapabilities({ ok: true, data: { upload: true, access: true, ...policy } }), { upload: true, access: true, policy })
  assert.deepEqual(parseCommunityMediaCapabilities({ ok: true, data: { access: true } }), { upload: false, access: true })
  assert.deepEqual(parseCommunityMediaCapabilities({ ok: true, data: { access: true, thumbnailMode: 'private-derived' } }), { upload: false, access: true, privateThumbnails: true })
  assert.deepEqual(parseCommunityMediaCapabilities({ ok: true, data: { access: false, thumbnailMode: 'private-derived' } }), { upload: false, access: false })
})

const jpeg = Uint8Array.from([0xFF, 0xD8, 0xFF, 0, 0, 0, 0, 0])
const png = Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

test('media upload limits apply to the generated copy and the header validates JPEG or PNG', () => {
  assert.equal(communityCopyPolicy({ ...policy, maxBytes: 5_000_000 }).maxBytes, 1_000_000)
  assert.equal(communityCopyPolicy(policy).maxBytes, policy.maxBytes)
  assert.equal(communityImageMime(jpeg), 'image/jpeg')
  assert.equal(communityImageMime(png), 'image/png')
  assert.throws(() => communityImageMime(Uint8Array.from([71, 73, 70, 56])))
})

test('a small photo retains its dimensions while only a new locally encoded copy enters the queue', async () => {
  const files = {
    measure: async () => ({ width: 600, height: 400 }),
    compressedCopy: async (path, edge, width, height) => {
      assert.deepEqual([path, edge, width, height], ['photo', 600, 600, 400])
      return { tempFilePath: 'derived', size: 900, mime: 'image/jpeg', width, height }
    },
    remove: () => assert.fail('successful derived file belongs to the upload queue'),
  }
  const selected = await pickCommunityCopies(files, policy, new AbortController().signal, 20, async (count) => {
    assert.equal(count, 3)
    return [{ tempFilePath: 'photo' }]
  })
  assert.deepEqual(selected, { files: [{ path: 'derived', bytes: 900, mime: 'image/jpeg', width: 600, height: 400, compressedCopy: true }], failed: 0 })
})

test('phone photos retry from the same input and long screenshots keep more pixels within the same byte cap', async () => {
  const bounded = communityCopyPolicy({ ...policy, maxBytes: 5_000_000, maxImageEdge: 6000, maxImagePixels: 8_388_608 })
  const attempts = []
  const removed = []
  const files = {
    read: async () => jpeg,
    measure: async (path) => {
      if (path === 'phone')
        return { width: 4032, height: 3024 }
      if (path === 'screenshot')
        return { width: 1080, height: 5200 }
      return path === 'screenshot-copy' ? { width: 638, height: 3072 } : { width: 1638, height: 1228 }
    },
    compressedCopy: async (path, edge, _width, _height, _signal, quality) => {
      attempts.push([path, edge, quality])
      if (path === 'phone' && quality === 84)
        return { tempFilePath: 'oversized-copy', size: 1_000_001 }
      return { tempFilePath: `${path}-copy`, size: 900_000, width: path === 'phone' ? 2048 : 638, height: path === 'phone' ? 1536 : 3072, mime: 'image/jpeg' }
    },
    remove: path => removed.push(path),
  }
  const result = await pickCommunityCopies(files, bounded, new AbortController().signal, 2, async () => [{ tempFilePath: 'phone' }, { tempFilePath: 'screenshot' }])
  assert.deepEqual(attempts, [['phone', 2048, 84], ['phone', 2048, 76], ['screenshot', 3072, 84]])
  assert.deepEqual(removed, ['oversized-copy'])
  assert.equal(result.failed, 0)
  assert.deepEqual(result.files.map(file => file.path), ['phone-copy', 'screenshot-copy'])
})

test('an invalid or reused source path is never uploaded and another valid photo can still be processed', async () => {
  const removed = []
  const files = {
    read: async () => jpeg,
    measure: async path => path === 'new-b' ? { width: 499, height: 399 } : { width: 500, height: 400 },
    compressedCopy: async path => ({ tempFilePath: path === 'a' ? 'b' : 'new-b', size: 500, width: 500, height: 400, mime: 'image/jpeg' }),
    remove: path => removed.push(path),
  }
  const result = await pickCommunityCopies(files, policy, new AbortController().signal, 2, async () => [{ tempFilePath: 'a' }, { tempFilePath: 'b' }])
  assert.equal(result.failed, 1)
  assert.deepEqual(result.files.map(file => file.path), ['new-b'])
  assert.deepEqual(removed, [])
})

test('scope cancellation releases previously prepared copies and preserves local input files', async () => {
  const active = new AbortController()
  const removed = []
  const files = {
    read: async () => jpeg,
    measure: async (path) => {
      if (path === 'second')
        active.abort()
      return path.endsWith('-copy') ? { width: 499, height: 399 } : { width: 500, height: 400 }
    },
    compressedCopy: async path => ({ tempFilePath: `${path}-copy`, size: 500, width: 500, height: 400, mime: 'image/jpeg' }),
    remove: path => removed.push(path),
  }
  await assert.rejects(pickCommunityCopies(files, policy, active.signal, 2, async () => [{ tempFilePath: 'first' }, { tempFilePath: 'second' }]), { name: 'AbortError' })
  assert.deepEqual(removed, ['first-copy'])
})

test('picker cancellation stays quiet and WeChat authorization failures explain what happened', () => {
  assert.equal(mediaPickerNotice({ errMsg: 'chooseMedia:fail cancel' }), '')
  assert.equal(mediaPickerNotice({ name: 'AbortError' }), '')
  assert.match(mediaPickerNotice({ errMsg: 'chooseMedia:fail api scope is not declared in the privacy agreement' }), /当前版本/)
  assert.match(mediaPickerNotice({ errMsg: 'chooseMedia:fail privacy permission is not authorized' }), /隐私保护指引/)
  assert.match(mediaPickerNotice({ errMsg: 'chooseMedia:fail auth deny' }), /检查权限/)
  assert.match(mediaPickerNotice({ code: 'MEDIA_IMAGE_LIMIT' }), /张数上限/)
  assert.match(mediaPickerNotice({ code: 'MEDIA_INVALID_IMAGE' }), /JPEG 或 PNG/)
  assert.match(mediaPickerNotice({ errMsg: 'chooseMedia:fail system error' }), /重新选择/)
})

test('unchanged retained images preserve omission; explicit removal and undo preserve ordered references', async () => {
  const f = fixture()
  assert.equal(await f.draft.submission(), undefined)
  assert.deepEqual(f.checked, ['old-b', 'old-a'])
  f.draft.removeRetained('old-b')
  assert.deepEqual(await f.draft.submission(), ['old-a'])
  f.draft.restoreRetained('old-b')
  assert.deepEqual(f.draft.retained(), ['old-b', 'old-a'])
  assert.equal(await f.draft.submission(), undefined)
})

test('new images require readiness and merge after existing ordered references', async () => {
  const ready = fixture()
  const id = ready.draft.queue.add([file]).added[0]
  await ready.draft.queue.run(id)
  assert.deepEqual(await ready.draft.submission(), ['old-b', 'old-a', 'new-asset'])
  const pending = fixture('pending_review')
  await pending.draft.queue.run(pending.draft.queue.add([file]).added[0])
  await assert.rejects(pending.draft.submission(), /MEDIA_NOT_READY/)
  assert.deepEqual(pending.checked, [])
})

test('restoring a retained image after rearranging the visible photos reopens its original slot', async () => {
  const { draft } = fixture()
  const [id] = draft.queue.add([file]).added
  await draft.queue.run(id)
  draft.removeRetained('old-a')
  assert.equal(draft.movePhoto(`upload:${id}`, 'saved:old-b'), true)
  assert.deepEqual(draft.draftPhotos(), ['new-asset', 'old-b'])
  draft.restoreRetained('old-a')
  assert.deepEqual(draft.draftPhotos(), ['new-asset', 'old-a', 'old-b'])
  assert.deepEqual(await draft.submission(), ['new-asset', 'old-a', 'old-b'])
})

test('text-only requires confirmation and removes only the new queue, keeping existing references', async () => {
  const f = fixture()
  await f.draft.queue.run(f.draft.queue.add([file]).added[0])
  assert.equal(await f.draft.textOnly(async () => false), false)
  assert.equal(f.draft.queue.snapshot().length, 1)
  assert.equal(await f.draft.textOnly(async () => true), true)
  assert.deepEqual(f.canceled, ['new-asset'])
  assert.deepEqual(f.draft.retained(), ['old-b', 'old-a'])
  assert.equal(await f.draft.submission(), undefined)
})

test('scope disposal cancels uncommitted assets; committing never cancels attached assets and a new draft remains usable', async () => {
  const canceled = fixture()
  await canceled.draft.queue.run(canceled.draft.queue.add([file]).added[0])
  canceled.draft.dispose()
  assert.deepEqual(canceled.canceled, ['new-asset'])
  await assert.rejects(canceled.draft.submission(), { code: 'MEDIA_UNAVAILABLE' })
  const accepted = fixture()
  await accepted.draft.queue.run(accepted.draft.queue.add([file]).added[0])
  accepted.draft.committed()
  accepted.draft.dispose()
  assert.deepEqual(accepted.canceled, [])
  const next = fixture()
  assert.equal(await next.draft.submission(), undefined)
})

test('scope disposal during retained-status validation discards the late result', async () => {
  const f = fixture()
  let release
  f.port.status = async () => new Promise(resolve => release = resolve)
  const draft = createCommunityMediaDraft(f.port, policy, ['old'], () => 'request')
  const pending = draft.submission()
  draft.dispose()
  release({ state: 'attached' })
  await assert.rejects(pending, { code: 'MEDIA_UNAVAILABLE' })
})
