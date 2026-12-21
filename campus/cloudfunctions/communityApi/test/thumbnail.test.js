const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { randomBytes } = require('node:crypto')
const { test } = require('node:test')
const jpeg = require('jpeg-js')
const { PNG } = require('pngjs')
const { minimalExif } = require('../lib/media/image-codec')
const { CHUNK_BYTES } = require('../lib/media/objects')
const { deriveThumbnail } = require('../lib/media/thumbnail')
const { policy } = require('./media-runtime-fixture')

const colors = [[230, 15, 20], [10, 230, 15], [10, 20, 230], [225, 210, 10], [220, 15, 215], [10, 218, 215]]
const block = 24

function paint(width, height, color) {
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(color(x, y), (y * width + x) * 4)
  }
  return { width, height, data }
}

test('JPEG thumbnails physically apply each EXIF direction without retaining the tag', () => {
  const image = paint(block * 3, block * 2, (x, y) => [...colors[Math.floor(y / block) * 3 + Math.floor(x / block)], 255])
  const jpegBytes = jpeg.encode(image, 100).data
  const layouts = ['ABC DEF', 'CBA FED', 'FED CBA', 'DEF ABC', 'AD BE CF', 'DA EB FC', 'FC EB DA', 'CF BE AD']
  for (const [index, layout] of layouts.entries()) {
    const source = Buffer.concat([jpegBytes.subarray(0, 2), minimalExif(index + 1), jpegBytes.subarray(2)])
    const bytes = deriveThumbnail(source, { width: image.width, height: image.height, bytes: source.length, mime: 'image/jpeg' }, policy, CHUNK_BYTES)
    const decoded = jpeg.decode(bytes)
    assert.equal(decoded.exifBuffer, undefined)
    const rows = layout.split(' ')
    assert.deepEqual([decoded.width, decoded.height], [rows[0].length * block, rows.length * block])
    for (const [y, row] of rows.entries()) {
      for (const [x, character] of [...row].entries()) {
        const expected = colors[character.charCodeAt(0) - 65]
        const offset = ((y * block + block / 2) * decoded.width + x * block + block / 2) * 4
        const rgb = decoded.data.subarray(offset, offset + 3)
        assert.ok(expected.every((channel, c) => Math.abs(channel - rgb[c]) <= 12), `EXIF ${index + 1}, block ${x},${y}`)
      }
    }
  }
})

test('PNG thumbnails fit one chunk, retain alpha, and reject forged dimensions or output limits', () => {
  const source = PNG.sync.write(paint(448, 224, () => [10, 30, 90, 82]))
  const original = { width: 448, height: 224, bytes: source.length, mime: 'image/png' }
  const bytes = deriveThumbnail(source, original, policy, CHUNK_BYTES)
  assert.ok(bytes.length <= CHUNK_BYTES)
  const decoded = PNG.sync.read(bytes)
  assert.deepEqual([decoded.width, decoded.height], [224, 112])
  assert.deepEqual([...decoded.data.subarray(0, 4)], [10, 30, 90, 82])
  assert.throws(() => deriveThumbnail(source, { ...original, width: 224 }, policy, CHUNK_BYTES), { code: 'MEDIA_UNAVAILABLE' })
  assert.throws(() => deriveThumbnail(source, original, { ...policy, maxDecodeBytes: 1024 }, CHUNK_BYTES), { code: 'MEDIA_UNAVAILABLE' })
  assert.throws(() => deriveThumbnail(source, original, policy, 32), { code: 'MEDIA_UNAVAILABLE' })
})

test('JPEG thumbnails accept exact small dimensions despite megapixel rounding', () => {
  const image = paint(7, 3, () => [20, 30, 40, 255])
  const source = jpeg.encode(image, 100).data
  const bytes = deriveThumbnail(source, { width: 7, height: 3, bytes: source.length, mime: 'image/jpeg' }, policy, CHUNK_BYTES)
  const decoded = jpeg.decode(bytes)
  assert.deepEqual([decoded.width, decoded.height], [7, 3])
})

test('a dense transparent PNG preview adjusts its dimensions to one response chunk and preserves alpha', () => {
  const width = 720
  const height = 360
  const pixels = randomBytes(width * height * 4)
  for (let offset = 3; offset < pixels.length; offset += 4)
    pixels[offset] = 70
  const source = PNG.sync.write({ width, height, data: pixels })
  assert.ok(source.length > CHUNK_BYTES)
  const bytes = deriveThumbnail(source, { width, height, bytes: source.length, mime: 'image/png' }, policy, CHUNK_BYTES, 'preview')
  assert.ok(bytes.length <= CHUNK_BYTES)
  const decoded = PNG.sync.read(bytes)
  assert.ok(decoded.width > 224 && decoded.width < width)
  assert.ok(Math.abs(decoded.width - 2 * decoded.height) <= 1)
  assert.equal(decoded.data[3], 70)
})
