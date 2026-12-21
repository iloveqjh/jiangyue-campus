/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import './helpers/app-loader.mjs'

const { createWeChatMediaFiles } = await import('../src/services/media-files.ts')
const { cleanPhotoContainer } = await import('../src/services/media/photo-metadata.ts')
const { communityCopyLimits, communityCopyPolicy, pickCommunityCopies } = await import('../src/services/community-media-ui.ts')
const jpeg = Uint8Array.of(0xFF, 0xD8, 0xFF, 0xDA, 0, 8, 1, 1, 0, 0, 63, 0, 17, 0xFF, 0xD9)
const unsupported = Uint8Array.from([0, 0, 0, 0, 1, 2, 3, 4])

function platform(t, originals = [], canvasImage = { width: 4032, height: 3024 }) {
  const previous = globalThis.wx
  const outputs = new Map(originals)
  const removed = []
  const calls = { native: [], canvas: [], draw: [], size: [], transform: [], reads: [] }
  let native = options => options.success({ tempFilePath: 'compressed.jpg' })
  globalThis.wx = {
    getImageInfo({ src, success, fail }) {
      const file = outputs.get(src)
      if (file)
        success(file)
      else
        fail(new Error('missing image'))
    },
    getFileSystemManager() {
      return {
        getFileInfo({ filePath, success, fail }) {
          calls.size.push(filePath)
          const file = outputs.get(filePath)
          if (file)
            success({ size: file.bytes.length })
          else
            fail(new Error('missing file'))
        },
        readFile({ filePath, position, length, success, fail }) {
          calls.reads.push({ filePath, length })
          const file = outputs.get(filePath)
          if (file)
            success({ data: file.bytes.slice(position, position + length).buffer })
          else
            fail(new Error('missing file'))
        },
        unlink({ filePath }) { removed.push(filePath) },
      }
    },
    compressImage(options) {
      calls.native.push(options)
      native(options)
    },
    canvasToTempFilePath(options) {
      calls.canvas.push(options)
      outputs.set('canvas.jpg', { width: options.destWidth, height: options.destHeight, bytes: jpeg })
      options.success({ tempFilePath: 'canvas.jpg' })
    },
  }
  t.after(() => {
    globalThis.wx = previous
  })
  const canvas = {
    width: 1,
    height: 1,
    createImage() {
      return {
        ...canvasImage,
        get src() { return '' },
        set src(_path) { this.onload() },
      }
    },
    getContext() {
      return {
        fillRect() {},
        transform(...matrix) { calls.transform.push(matrix) },
        drawImage(...args) { calls.draw.push(args.slice(1)) },
      }
    },
  }
  return {
    calls,
    canvas,
    removed,
    outputs,
    setNative(callback) {
      native = callback
    },
    putCopy(path, width, height, length) {
      const bytes = new Uint8Array(length)
      bytes.set(jpeg.slice(0, -2))
      bytes.set(jpeg.slice(-2), length - 2)
      outputs.set(path, { width, height, bytes })
    },
  }
}

test('native compression keeps the original local and releases only its validated copy', async (t) => {
  const mock = platform(t, [['compressed.jpg', { width: 2048, height: 1536, bytes: jpeg }]])
  const files = createWeChatMediaFiles()
  const result = await files.compressedCopy('album.jpeg', 2048, 4032, 3024, new AbortController().signal, 82)
  assert.deepEqual(result, { tempFilePath: 'compressed.jpg', size: jpeg.length, mime: 'image/jpeg', width: 2048, height: 1536 })
  assert.equal(mock.calls.native[0].compressedWidth, 2048)
  assert.equal(mock.calls.native[0].compressedHeight, 1536)
  assert.equal(mock.calls.native[0].quality, 82)
  files.remove('album.jpeg')
  files.remove(result.tempFilePath)
  assert.deepEqual(mock.removed, ['compressed.jpg'])
})

test('a native result aliasing any chosen file falls back to bounded canvas JPEG', async (t) => {
  const mock = platform(t)
  mock.setNative(options => options.success({ tempFilePath: 'other-album-image.png' }))
  const files = createWeChatMediaFiles(async () => mock.canvas)
  const result = await files.compressedCopy('album.png', 2048, 4032, 3024, new AbortController().signal, 80, new Set(['other-album-image.png']))
  assert.deepEqual(result, { tempFilePath: 'canvas.jpg', size: jpeg.length, mime: 'image/jpeg', width: 2048, height: 1536 })
  assert.deepEqual(mock.calls.draw, [[0, 0, 2048, 1536]])
  assert.equal(mock.calls.canvas[0].fileType, 'jpg')
  assert.equal(mock.calls.canvas[0].quality, 0.8)
  assert.equal(mock.canvas.width, 1)
  files.remove(result.tempFilePath)
  assert.deepEqual(mock.removed, ['canvas.jpg'])
})

test('native unsupported bytes are discarded before trying canvas conversion', async (t) => {
  const mock = platform(t, [['compressed.jpg', { width: 2048, height: 1536, bytes: unsupported }]])
  const files = createWeChatMediaFiles(async () => mock.canvas)
  const result = await files.compressedCopy('album.heic', 2048, 4032, 3024, new AbortController().signal)
  assert.equal(result.tempFilePath, 'canvas.jpg')
  assert.deepEqual(mock.removed, ['compressed.jpg'])
})

test('a late native result after cancellation is released while the source remains untouched', async (t) => {
  const mock = platform(t)
  let callback
  mock.setNative((options) => {
    callback = options.success
  })
  const controller = new AbortController()
  const files = createWeChatMediaFiles()
  const pending = files.compressedCopy('album.jpg', 2048, 4032, 3024, controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  callback({ tempFilePath: 'album.jpg' })
  callback({ tempFilePath: 'late-copy.jpg' })
  assert.deepEqual(mock.removed, ['late-copy.jpg'])
})

test('a pathological source is rejected before allocating a canvas or invoking native compression', async (t) => {
  const mock = platform(t)
  const files = createWeChatMediaFiles(async () => mock.canvas)
  await assert.rejects(files.compressedCopy('album.jpeg', 2048, 16000, 16000, new AbortController().signal), { code: 'MEDIA_IMAGE_DIMENSIONS' })
  assert.equal(mock.calls.native.length, 0)
  assert.equal(mock.calls.canvas.length, 0)
})

test('long screenshot preserves its aspect ratio within the bounded 3072px canvas', async (t) => {
  const mock = platform(t, [], { width: 1080, height: 6000 })
  mock.setNative(options => options.fail(new Error('PNG requires canvas on iOS')))
  const files = createWeChatMediaFiles(async () => mock.canvas)
  const result = await files.compressedCopy('screenshot.png', 3072, 1080, 6000, new AbortController().signal)
  assert.equal(result.tempFilePath, 'canvas.jpg')
  assert.deepEqual(mock.calls.draw, [[0, 0, 552, 3072]])
  assert.equal(mock.calls.canvas[0].destHeight, 3072)
  assert.equal(mock.canvas.height, 1)
  await assert.rejects(files.compressedCopy('large-square.png', 3072, 4000, 4000, new AbortController().signal), { code: 'MEDIA_IMAGE_DIMENSIONS' })
})

const cloudCopyPolicy = { maxImages: 3, maxBytes: 5_000_000, mimes: ['image/jpeg'] }
const sourceBytes = 4_000_000

test('a 4 MB local input is compressed again and the exact 1 MB copy is accepted', async (t) => {
  const mock = platform(t)
  mock.putCopy('album.jpg', 4032, 3024, sourceBytes)
  mock.setNative((options) => {
    const output = mock.calls.native.length === 1 ? 'oversized.jpg' : 'within-limit.jpg'
    const length = mock.calls.native.length === 1 ? 1_000_001 : 1_000_000
    mock.putCopy(output, options.compressedWidth, options.compressedHeight, length)
    options.success({ tempFilePath: output })
  })
  const policy = communityCopyPolicy(cloudCopyPolicy)
  assert.equal(communityCopyLimits(policy), '最多 3 张，每张普通图最多 1 MB。')
  const choose = async () => [{ tempFilePath: 'album.jpg', size: sourceBytes }]
  const result = await pickCommunityCopies(createWeChatMediaFiles(), policy, new AbortController().signal, 1, choose)
  assert.deepEqual(result, { failed: 0, files: [{ path: 'within-limit.jpg', bytes: 1_000_000, mime: 'image/jpeg', width: 2048, height: 1536, compressedCopy: true }] })
  assert.deepEqual(mock.calls.size, ['oversized.jpg', 'within-limit.jpg'])
  assert.deepEqual(mock.calls.reads.map(({ length }) => length), [8, 1_000_000])
  assert.deepEqual(mock.calls.native.map(call => call.src), ['album.jpg', 'album.jpg'])
  assert.deepEqual(mock.removed, ['oversized.jpg'])
})

test('compressed copies above the limit are removed after bounded retries', async (t) => {
  const mock = platform(t)
  mock.putCopy('album.jpg', 4032, 3024, sourceBytes)
  mock.setNative((options) => {
    const output = `oversized-${mock.calls.native.length}.jpg`
    mock.putCopy(output, options.compressedWidth, options.compressedHeight, 1_000_001)
    options.success({ tempFilePath: output })
  })
  const choose = async () => [{ tempFilePath: 'album.jpg', size: sourceBytes }]
  const policy = communityCopyPolicy(cloudCopyPolicy)
  const result = await pickCommunityCopies(createWeChatMediaFiles(), policy, new AbortController().signal, 1, choose)
  assert.deepEqual(result, { failed: 1, files: [], rejected: [{ photo: { tempFilePath: 'album.jpg', size: sourceBytes }, reason: 'size' }] })
  assert.deepEqual(mock.removed, ['oversized-1.jpg', 'oversized-2.jpg', 'oversized-3.jpg'])
  assert.equal(communityCopyLimits(communityCopyPolicy({ ...cloudCopyPolicy, maxBytes: 950_000 })), '最多 3 张，每张普通图最多 950000 字节。')
})

test('the ordinary picker keeps a small compliant image without encoding again', async (t) => {
  const mock = platform(t)
  mock.putCopy('small.jpg', 153, 51, 4000)
  globalThis.wx.env = { USER_DATA_PATH: 'wxfile://usr' }
  const fs = globalThis.wx.getFileSystemManager()
  fs.writeFile = ({ filePath, data, success }) => {
    mock.outputs.set(filePath, { bytes: new Uint8Array(data) })
    success()
  }
  globalThis.wx.getFileSystemManager = () => fs
  const result = await pickCommunityCopies(createWeChatMediaFiles(), communityCopyPolicy(cloudCopyPolicy), new AbortController().signal, 1, async () => [{ tempFilePath: 'small.jpg' }])
  assert.equal(result.failed, 0)
  assert.equal(mock.calls.native.length, 0)
  assert.deepEqual([result.files[0].width, result.files[0].height], [153, 51])
  assert.deepEqual(mock.outputs.get(result.files[0].path).bytes, mock.outputs.get('small.jpg').bytes)
  assert.deepEqual(mock.calls.reads, [{ filePath: 'small.jpg', length: 4000 }])
})

test('a batch adds three originals in order even if two native image-info reads need a second attempt', async (t) => {
  const mock = platform(t)
  const paths = ['first.jpg', 'second.jpg', 'third.jpg']
  for (const path of paths) mock.putCopy(path, 3000, 2250, 4000)
  globalThis.wx.env = { USER_DATA_PATH: 'wxfile://original-batch-test' }
  const fs = globalThis.wx.getFileSystemManager()
  fs.writeFile = ({ filePath, data, success }) => {
    mock.outputs.set(filePath, { bytes: new Uint8Array(data) })
    success()
  }
  globalThis.wx.getFileSystemManager = () => fs
  const readInfo = globalThis.wx.getImageInfo
  const attempts = {}
  globalThis.wx.getImageInfo = (options) => {
    const { src, success, fail } = options
    attempts[src] = (attempts[src] ?? 0) + 1
    if (attempts[src] === 1 && src === paths[0])
      fail({ errMsg: 'getImageInfo:fail file not ready' })
    else if (attempts[src] === 1 && src === paths[2])
      success({ width: 0, height: 0 })
    else
      readInfo(options)
  }
  let pickerCalls = 0
  const choose = async () => {
    pickerCalls++
    return paths.map(tempFilePath => ({ tempFilePath }))
  }
  const policy = { ...communityCopyPolicy(cloudCopyPolicy), originalMaxBytes: 5_000_000 }
  const result = await pickCommunityCopies(createWeChatMediaFiles(), policy, new AbortController().signal, 3, choose)
  assert.equal(pickerCalls, 1)
  assert.equal(result.failed, 0)
  assert.equal(result.files.length, 3)
  assert.ok(result.files.every(file => file.originalAvailable && file.width === 3000))
  assert.deepEqual(attempts, { 'first.jpg': 2, 'second.jpg': 1, 'third.jpg': 2 })
  assert.deepEqual(mock.calls.reads.map(read => read.filePath), paths)
  assert.equal(mock.calls.native.length, 0)
})

test('native resizing can add high resolution photos as regular copies without decoding a full size canvas', async (t) => {
  const mock = platform(t)
  mock.putCopy('photo-24mp.jpg', 5712, 4284, 4000)
  mock.putCopy('photo-48mp.jpg', 8064, 6048, 4000)
  mock.setNative((options) => {
    const path = `native-${options.src}`
    mock.putCopy(path, options.compressedWidth, options.compressedHeight, 800)
    options.success({ tempFilePath: path })
  })
  let canvasOpened = false
  const files = createWeChatMediaFiles(async () => {
    canvasOpened = true
    return mock.canvas
  })
  const policy = { ...communityCopyPolicy(cloudCopyPolicy), originalMaxBytes: 5_000_000 }
  const signal = new AbortController().signal
  const chosen = ['photo-24mp.jpg', 'photo-48mp.jpg'].map(tempFilePath => ({ tempFilePath }))
  const result = await pickCommunityCopies(files, policy, signal, 2, async () => chosen, { localPreview: true })
  assert.equal(result.failed, 0)
  assert.equal(result.reduced, 2)
  assert.deepEqual(result.files.map(file => [file.width, file.height, file.originalAvailable]), [[2048, 1536, undefined], [2048, 1536, undefined]])
  assert.equal(mock.calls.native.length, 2)
  assert.equal(canvasOpened, false)
  mock.setNative(options => options.fail({ errMsg: 'compressImage:fail unsupported source' }))
  const failure = await pickCommunityCopies(files, policy, signal, 1, async () => chosen.slice(1))
  assert.equal(failure.rejected[0].reason, 'size')
  assert.equal(canvasOpened, false)
})

test('a much larger actual encoded output reduces pixels on the second attempt', async (t) => {
  const mock = platform(t)
  mock.putCopy('phone.jpg', 4000, 3000, 3_000_000)
  mock.setNative((options) => {
    const path = `copy-${mock.calls.native.length}.jpg`
    mock.putCopy(path, options.compressedWidth, options.compressedHeight, mock.calls.native.length === 1 ? 2_000_000 : 860_000)
    options.success({ tempFilePath: path })
  })
  const result = await pickCommunityCopies(createWeChatMediaFiles(), communityCopyPolicy(cloudCopyPolicy), new AbortController().signal, 1, async () => [{ tempFilePath: 'phone.jpg' }])
  assert.equal(result.failed, 0)
  assert.deepEqual(mock.calls.native.map(call => [call.compressedWidth, call.quality]), [[2048, 84], [1274, 76]])
  assert.deepEqual(mock.removed, ['copy-1.jpg'])
})

test('GPS, comments, embedded thumbnails and trailing bytes cannot pass as clean source copies', () => {
  const segment = (marker, payload) => [255, marker, 0, payload.length + 2, ...payload]
  const tags = [...segment(0xE1, [...Buffer.from('Exif\0\0GPS')]), ...segment(0xE0, [...Buffer.from('JFXX\0thumbnail')]), ...segment(0xFE, [...Buffer.from('importer comment')])]
  const annotated = Uint8Array.from([...jpeg.slice(0, 2), ...tags, ...jpeg.slice(2)])
  assert.equal(cleanPhotoContainer(annotated, 'image/jpeg'), undefined)
  assert.deepEqual(cleanPhotoContainer(annotated, 'image/jpeg', 'upright-jpeg'), jpeg)
  const rotated = Buffer.from('45786966000049492a0008000000010012010300010000000600000000000000', 'hex')
  assert.equal(cleanPhotoContainer(Uint8Array.from([...jpeg.slice(0, 2), ...segment(0xE1, rotated), ...jpeg.slice(2)]), 'image/jpeg', 'upright-jpeg'), undefined)
  assert.equal(cleanPhotoContainer(Uint8Array.from([...jpeg, 65, 66]), 'image/jpeg', 'rendered'), undefined)
  for (const prefix of [[0xC2, 0x8B, 0xFC, 0x05], [0x55, 0xFB, 0xF4, 0x09]]) {
    const footer = [...prefix, 0, 0, 0, 0, ...Array.from({ length: 16 }).fill(24)]
    const withFooter = Uint8Array.from([...jpeg, ...footer])
    assert.deepEqual(cleanPhotoContainer(withFooter, 'image/jpeg', 'upright-jpeg'), jpeg)
    assert.equal(cleanPhotoContainer(withFooter, 'image/jpeg'), undefined)
    assert.equal(cleanPhotoContainer(Uint8Array.from([...withFooter, 1]), 'image/jpeg', 'upright-jpeg'), undefined)
  }
  const png = [137, 80, 78, 71, 13, 10, 26, 10]
  const chunk = (type, data) => [0, 0, 0, data.length, ...Buffer.from(type), ...data, 0, 0, 0, 0]
  const base = [...png, ...chunk('IHDR', Array.from({ length: 13 }).fill(1)), ...chunk('IDAT', [42])]
  const privatePng = Uint8Array.from([...base, ...chunk('iTXt', [...Buffer.from('XMP')]), ...chunk('eXIf', [1, 2]), ...chunk('IEND', [])])
  assert.equal(cleanPhotoContainer(privatePng, 'image/png'), undefined)
  assert.deepEqual(cleanPhotoContainer(privatePng, 'image/png', 'rendered'), Uint8Array.from([...base, ...chunk('IEND', [])]))
})

test('a large file from the picker keeps full size or becomes a clearly reported regular image from the same selection', async () => {
  const source = { tempFilePath: 'phone.jpg' }
  const policy = { ...communityCopyPolicy(cloudCopyPolicy), originalMaxBytes: 5_000_000 }
  const calls = []
  const released = []
  const files = {
    measure: async () => ({ width: 4032, height: 3024, orientation: 'up' }),
    compressedCopy: async (_path, edge, _width, _height, _signal, quality) => {
      calls.push([edge, quality])
      const fullSize = edge === 4032
      return { tempFilePath: fullSize ? 'full.jpg' : 'ordinary.jpg', size: fullSize ? 2_000_000 : 600_000, width: edge, height: edge * 0.75, mime: 'image/jpeg' }
    },
    remove: path => released.push(path),
  }
  const choose = async () => [source]
  const signal = new AbortController().signal
  const preserved = await pickCommunityCopies(files, policy, signal, 1, choose, { localPreview: true })
  assert.equal(preserved.files[0].originalAvailable, true)
  assert.deepEqual([preserved.files[0].width, preserved.files[0].height], [4032, 3024])
  assert.equal(preserved.files[0].previewCopy.width, 1280)
  assert.deepEqual(calls, [[4032, 100], [1280, 84]])
  calls.length = 0
  const limited = await pickCommunityCopies(files, { ...policy, originalMaxBytes: 1_500_000 }, signal, 1, choose)
  assert.equal(limited.failed, 0)
  assert.equal(limited.reduced, 1)
  assert.equal(limited.files[0].originalAvailable, undefined)
  assert.deepEqual(calls, [[4032, 100], [2048, 84]])
  assert.deepEqual(released, ['full.jpg'])
})

test('an eligible narrow screenshot keeps its original even when the local preview is thinner than 51 pixels', async () => {
  const policy = { ...communityCopyPolicy(cloudCopyPolicy), originalMaxBytes: 5_000_000 }
  const files = {
    measure: async () => ({ width: 64, height: 4096, orientation: 'up' }),
    sourceCopy: async () => ({ tempFilePath: 'original.jpg', size: 800_000, width: 64, height: 4096, mime: 'image/jpeg' }),
    compressedCopy: async (_path, height) => ({ tempFilePath: 'preview.jpg', size: 40_000, width: 20, height, mime: 'image/jpeg' }),
    remove: () => {},
  }
  const result = await pickCommunityCopies(files, policy, new AbortController().signal, 1, async () => [{ tempFilePath: 'wide-source.jpg' }], { localPreview: true })
  assert.equal(result.failed, 0)
  assert.equal(result.files[0].originalAvailable, true)
  assert.deepEqual([result.files[0].width, result.files[0].height], [64, 4096])
  assert.deepEqual([result.files[0].previewCopy.width, result.files[0].previewCopy.height], [20, 1280])
})

for (const [label, decoded, matrix] of [
  ['raw decoder', { width: 400, height: 300 }, [0, 1, -1, 0, 300, 0]],
  ['already rotated decoder', { width: 300, height: 400 }, null],
]) {
  test(`a native output that lost rotation falls back without double-rotating a ${label}`, async (t) => {
    const mock = platform(t, [], decoded)
    mock.putCopy('source.jpg', 400, 300, 2000)
    mock.outputs.get('source.jpg').orientation = 'right'
    mock.putCopy('compressed.jpg', 400, 300, 1000)
    const result = await pickCommunityCopies(createWeChatMediaFiles(async () => mock.canvas), communityCopyPolicy(cloudCopyPolicy), new AbortController().signal, 1, async () => [{ tempFilePath: 'source.jpg' }])
    assert.equal(result.failed, 0)
    assert.deepEqual([result.files[0].width, result.files[0].height], [300, 400])
    assert.deepEqual(mock.calls.transform, matrix ? [matrix] : [])
    assert.deepEqual(mock.removed, ['compressed.jpg'])
    assert.equal(mock.canvas.width, 1)
  })
}

test('cancellation ends an image-info read even if the native callback never returns', async (t) => {
  platform(t)
  globalThis.wx.getImageInfo = () => {}
  const controller = new AbortController()
  const pending = createWeChatMediaFiles().measure('synthetic.jpg', controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})

test('a canvas retaining exporter tags is copied without private segments and releases only owned files', async (t) => {
  const tagged = Uint8Array.from([...jpeg.slice(0, 2), 255, 226, 0, 9, ...Buffer.from('unknown'), 255, 225, 0, 9, ...Buffer.from('private'), ...jpeg.slice(2)])
  const mock = platform(t, [['compressed.jpg', { width: 400, height: 300, bytes: tagged }]], { width: 400, height: 300 })
  const originalExport = globalThis.wx.canvasToTempFilePath
  globalThis.wx.canvasToTempFilePath = (options) => {
    originalExport({ ...options, success: (result) => {
      mock.outputs.get(result.tempFilePath).bytes = tagged
      options.success(result)
    } })
  }
  globalThis.wx.env = { USER_DATA_PATH: 'wxfile://usr' }
  const fs = globalThis.wx.getFileSystemManager()
  let written
  fs.writeFile = ({ filePath, data, success }) => {
    written = { filePath, bytes: new Uint8Array(data) }
    success()
  }
  globalThis.wx.getFileSystemManager = () => fs
  const files = createWeChatMediaFiles(async () => mock.canvas)
  const copy = await files.compressedCopy('source.jpg', 400, 400, 300, new AbortController().signal)
  assert.deepEqual(written.bytes, jpeg)
  assert.equal(copy.tempFilePath, written.filePath)
  assert.equal(copy.size, jpeg.length)
  assert.deepEqual(mock.removed, ['compressed.jpg', 'canvas.jpg'])
  files.remove(copy.tempFilePath)
  assert.deepEqual(mock.removed, ['compressed.jpg', 'canvas.jpg', written.filePath])
})

test('a small upright JPEG can be copied safely when compression and canvas are unavailable', async (t) => {
  const tagged = Uint8Array.from([...jpeg.slice(0, 2), 255, 225, 0, 9, ...Buffer.from('private'), ...jpeg.slice(2)])
  const mock = platform(t, [['album.jpg', { width: 960, height: 1280, bytes: tagged }]])
  mock.setNative(options => options.success({ tempFilePath: 'album.jpg' }))
  globalThis.wx.env = { USER_DATA_PATH: 'wxfile://usr' }
  const fs = globalThis.wx.getFileSystemManager()
  let written
  fs.writeFile = ({ filePath, data, success }) => {
    written = { filePath, bytes: new Uint8Array(data) }
    success()
  }
  globalThis.wx.getFileSystemManager = () => fs
  const result = await pickCommunityCopies(createWeChatMediaFiles(), communityCopyPolicy(cloudCopyPolicy), new AbortController().signal, 1, async () => [{ tempFilePath: 'album.jpg' }])
  assert.deepEqual(written.bytes, jpeg)
  assert.deepEqual(result, { failed: 0, files: [{ path: written.filePath, bytes: jpeg.length, mime: 'image/jpeg', width: 960, height: 1280, compressedCopy: true }] })
  assert.deepEqual(mock.removed, [])
})

test('startup reclaims only stale temporary media copies from an interrupted session', (t) => {
  const mock = platform(t)
  const stale = `campus-media-${Date.now() - 25 * 60 * 60 * 1000}-old.jpg`
  const recent = `campus-media-${Date.now()}-fresh.jpg`
  const root = 'wxfile://photo-cleanup-test'
  globalThis.wx.env = { USER_DATA_PATH: root }
  const fs = globalThis.wx.getFileSystemManager()
  fs.readdirSync = () => [stale, recent, 'jy-wall-images-me', 'profile.png']
  globalThis.wx.getFileSystemManager = () => fs
  createWeChatMediaFiles()
  createWeChatMediaFiles()
  assert.deepEqual(mock.removed, [`${root}/${stale}`])
})
