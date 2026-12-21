const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { test } = require('node:test')
const jpeg = require('jpeg-js')
const { minimalExif, sanitizeImage } = require('../lib/media/image-codec')
const { CHUNK_BYTES } = require('../lib/media/objects')
const { deriveThumbnail } = require('../lib/media/thumbnail')
const { policy } = require('./media-runtime-fixture')

// Public reference profile, https://registry.color.org/rgb-registry/displayp3
const reference = Buffer.from([
  '000002186170706c040000006d6e74725247422058595a2007e600010001000000000000616373704150504c00000000',
  '4150504c000000000000000000000000000000000000f6d6000100000000d32d6170706cecfda38e388547c36db4bd4f',
  '7ada182f000000000000000000000000000000000000000000000000000000000000000a64657363000000fc00000030',
  '637072740000012c00000050777470740000017c000000147258595a00000190000000146758595a000001a400000014',
  '6258595a000001b80000001472545243000001cc0000002063686164000001ec0000002c62545243000001cc00000020',
  '67545243000001cc000000206d6c756300000000000000010000000c656e5553000000140000001c0044006900730070',
  '006c006100790020005000336d6c756300000000000000010000000c656e5553000000340000001c0043006f00700079',
  '007200690067006800740020004100700070006c006500200049006e0063002e002c0020003200300032003258595a20',
  '000000000000f6d5000100000000d32c58595a2000000000000083df00003dbfffffffbb58595a200000000000004abf',
  '0000b13700000ab958595a2000000000000028380000110b0000c8b9706172610000000000030000000266660000f2a7',
  '00000d59000013d000000a5b736633320000000000010c42000005defffff326000007930000fd90fffffba2fffffda3',
  '000003dc0000c06e',
].join(''), 'hex')
// Generic ICC profile from the repository's gate3.jpg, without its image data.
const mobileProfile = Buffer.from([
  'AAACJGFwcGwEAAAAbW50clJHQiBYWVogB+EABwAHAA0AFgAgYWNzcEFQUEwAAAAAQVBQTAAAAAAAAAAAAAAAAAAAAAAAAPbW',
  'AAEAAAAA0y1hcHBsyhqVgiV/EE04mRPV0eoVggAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKZGVzYwAAAPwAAABl',
  'Y3BydAAAAWQAAAAjd3RwdAAAAYgAAAAUclhZWgAAAZwAAAAUZ1hZWgAAAbAAAAAUYlhZWgAAAcQAAAAUclRSQwAAAdgAAAAg',
  'Y2hhZAAAAfgAAAAsYlRSQwAAAdgAAAAgZ1RSQwAAAdgAAAAgZGVzYwAAAAAAAAALRGlzcGxheSBQMwAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB0ZXh0',
  'AAAAAENvcHlyaWdodCBBcHBsZSBJbmMuLCAyMDE3AABYWVogAAAAAAAA81EAAQAAAAEWzFhZWiAAAAAAAACD3wAAPb////+7',
  'WFlaIAAAAAAAAEq/AACxNwAACrlYWVogAAAAAAAAKDgAABELAADIuXBhcmEAAAAAAAMAAAACZmYAAPKnAAANWQAAE9AAAApb',
  'c2YzMgAAAAAAAQxCAAAF3v//8yYAAAeTAAD9kP//+6L///2jAAAD3AAAwG4=',
].join(''), 'base64')
const palette = Buffer.alloc(8 * 4 * 4)
for (let i = 0; i < palette.length; i += 4)
  palette.set(i % 16 ? [22, 189, 156, 255] : [240, 30, 25, 255], i)
const jpegBytes = jpeg.encode({ width: 8, height: 4, data: palette }, 90).data

function icc(profile, sequence = 1, count = 1) {
  const segment = Buffer.concat([Buffer.from([0xFF, 0xE2, 0, 0]), Buffer.from('ICC_PROFILE\0', 'binary'), Buffer.from([sequence, count]), profile])
  segment.writeUInt16BE(segment.length - 2, 2)
  return segment
}

function withSegments(...segments) {
  return Buffer.concat([jpegBytes.subarray(0, 2), ...segments, jpegBytes.subarray(2)])
}

function clean(bytes) {
  return sanitizeImage(bytes, { bytes: bytes.length, mime: 'image/jpeg' }, policy)
}

test('iPhone Display P3 JPEG keeps compressed pixels and canonicalizes the profile in stored and thumbnail images', () => {
  const phoneProfile = Buffer.from(reference)
  phoneProfile.fill(0xAB, 84, 100)
  const privateMetadata = Buffer.from('synthetic GPS and camera time')
  const comment = Buffer.concat([Buffer.from([0xFF, 0xFE, 0, privateMetadata.length + 2]), privateMetadata])
  const source = withSegments(icc(phoneProfile), minimalExif(6), comment)
  assert.ok(clean(withSegments(icc(reference))).bytes.includes(icc(reference)))
  const prepared = clean(source)
  assert.equal(prepared.orientation, 6)
  assert.ok(prepared.bytes.includes(icc(reference)))
  assert.equal(prepared.bytes.includes(icc(phoneProfile)), false)
  assert.equal(prepared.bytes.includes(privateMetadata), false)
  assert.deepEqual(jpeg.decode(prepared.bytes).data, jpeg.decode(jpegBytes).data)
  const sos = Buffer.from([0xFF, 0xDA])
  assert.deepEqual(prepared.bytes.subarray(prepared.bytes.indexOf(sos)), jpegBytes.subarray(jpegBytes.indexOf(sos)))
  assert.deepEqual(clean(prepared.bytes).bytes, prepared.bytes)

  const stored = { ...prepared, bytes: prepared.bytes.length }
  const thumbnail = deriveThumbnail(prepared.bytes, stored, policy, CHUNK_BYTES)
  assert.ok(thumbnail.includes(icc(reference)))
  assert.deepEqual(clean(thumbnail).bytes, thumbnail)
  const { width, height, exifBuffer } = jpeg.decode(thumbnail)
  assert.deepEqual([width, height, exifBuffer], [4, 8, undefined])
})

test('ICC or MPO segments outside the verified Apple profile fail closed', () => {
  const changed = Buffer.from(reference)
  changed[300] ^= 1
  const mpf = Buffer.from([0xFF, 0xE2, 0, 6, 0x4D, 0x50, 0x46, 0])
  for (const segments of [
    [icc(changed)],
    [icc(reference.subarray(0, -1))],
    [icc(reference, 2, 2)],
    [icc(reference, 1, 2)],
    [icc(reference), icc(reference)],
    [icc(reference), mpf],
  ]) {
    assert.throws(() => clean(withSegments(...segments)), { code: 'MEDIA_UNSUPPORTED_PROFILE' })
  }
})

test('the 548-byte mobile Display P3 profile survives sanitization and thumbnail generation unchanged', () => {
  const profileSegment = icc(mobileProfile)
  const source = withSegments(profileSegment, minimalExif(6))
  const prepared = clean(source)
  const sos = Buffer.from([0xFF, 0xDA])
  assert.ok(prepared.bytes.includes(profileSegment))
  assert.deepEqual(prepared.bytes.subarray(prepared.bytes.indexOf(sos)), jpegBytes.subarray(jpegBytes.indexOf(sos)))
  assert.deepEqual(clean(prepared.bytes).bytes, prepared.bytes)

  const thumbnail = deriveThumbnail(prepared.bytes, { ...prepared, bytes: prepared.bytes.length }, policy, CHUNK_BYTES)
  assert.ok(thumbnail.includes(profileSegment))
  assert.deepEqual(clean(thumbnail).bytes, thumbnail)
  const { width, height } = jpeg.decode(thumbnail)
  assert.deepEqual([width, height], [4, 8])
})

test('mobile Display P3 requires its exact profile and a single pre-scan APP2 in a three-component JPEG', () => {
  const changedId = Buffer.from(mobileProfile)
  changedId[84] ^= 1
  const changedTag = Buffer.from(mobileProfile)
  changedTag[320] ^= 1
  const mobile = icc(mobileProfile)
  const otherApp2 = Buffer.from([0xFF, 0xE2, 0, 3, 1])
  const mpf = Buffer.from([0xFF, 0xE2, 0, 6, 0x4D, 0x50, 0x46, 0])
  const gray = withSegments(mobile)
  const sof = gray.indexOf(Buffer.from([0xFF, 0xC0]))
  assert.ok(sof > 0)
  gray[sof + 9] = 1
  for (const source of [
    withSegments(icc(changedId)),
    withSegments(icc(changedTag)),
    withSegments(icc(mobileProfile, 1, 2)),
    withSegments(icc(mobileProfile, 2, 1)),
    withSegments(mobile, mobile),
    withSegments(mobile, icc(reference)),
    withSegments(mobile, mpf),
    withSegments(otherApp2, mobile),
    withSegments(mobile, otherApp2),
    Buffer.concat([jpegBytes.subarray(0, -2), mobile, jpegBytes.subarray(-2)]),
    gray,
  ]) {
    assert.throws(() => clean(source), { code: 'MEDIA_UNSUPPORTED_PROFILE' })
  }
  assert.ok(clean(withSegments(otherApp2, icc(reference))).bytes.includes(icc(reference)))
})
