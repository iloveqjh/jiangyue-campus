const { Buffer } = require('node:buffer')
const { createHash } = require('node:crypto')
const jpeg = require('jpeg-js')
const { PNG } = require('pngjs')
const { mediaError } = require('./common')

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const pngKeep = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'sRGB', 'gAMA', 'cHRM'])
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const iccSignature = Buffer.from('ICC_PROFILE\0', 'binary')
const displayP3ProfileId = Buffer.from('ecfda38e388547c36db4bd4f7ada182f', 'hex')
function displayP3Variant(length, digest) {
  const header = Buffer.concat([Buffer.from([0xFF, 0xE2, 0, 0]), iccSignature, Buffer.from([1, 1])])
  header.writeUInt16BE(header.length - 2 + length, 2)
  return { digest, header, segmentSize: header.length + length }
}

// Apple reference profile from https://registry.color.org/rgb-registry/displayp3
const referenceP3 = displayP3Variant(536, '20789fdbea9835251a4f0796c8bf45cbd964896044886540da21ffc7457af0ab')
// The mobile profile has a different media white point. Keep its exact bytes.
const mobileP3 = displayP3Variant(548, 'e468e89239fc0493d5e8fb9b014e91b210c6caa73c81edf04c3d21a734f377cc')
const displayP3Variants = [referenceP3, mobileP3]

function canonicalDisplayP3(payload) {
  const variant = displayP3Variants.find(candidate => payload.length === candidate.segmentSize - 4)
  if (!variant || payload[12] !== 1 || payload[13] !== 1)
    mediaError('MEDIA_UNSUPPORTED_PROFILE')
  const profile = Buffer.from(payload.subarray(14))
  // ColorSync may rewrite the reference profile's ID. Only this variant
  // canonicalizes that field before checking all remaining bytes.
  if (variant === referenceP3)
    displayP3ProfileId.copy(profile, 84)
  if (sha256(profile) !== variant.digest)
    mediaError('MEDIA_UNSUPPORTED_PROFILE')
  return Buffer.concat([variant.header, profile])
}

function firstJpegMetadataOffset(bytes) {
  // Skip a leading JFIF segment when present.
  return bytes.length >= 20 && bytes[2] === 0xFF && bytes[3] === 0xE0
    ? 4 + bytes.readUInt16BE(4)
    : 2
}

function preserveJpegColor(source, thumbnail) {
  const start = firstJpegMetadataOffset(source)
  const variant = displayP3Variants.find(({ header }) => source.subarray(start, start + header.length).equals(header))
  if (!variant)
    return thumbnail
  const segment = source.subarray(start, start + variant.segmentSize)
  if (segment.length !== variant.segmentSize || sha256(segment.subarray(variant.header.length)) !== variant.digest)
    return thumbnail
  const insert = firstJpegMetadataOffset(thumbnail)
  return Buffer.concat([thumbnail.subarray(0, insert), segment, thumbnail.subarray(insert)])
}

function dimensions(width, height, limits) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
    || width > limits.maxEdge || height > limits.maxEdge || width * height > limits.maxPixels
    || width * height * 8 > limits.maxDecodeBytes) {
    mediaError('MEDIA_INVALID_IMAGE')
  }
}

function exifOrientation(bytes) {
  if (bytes.length < 14 || bytes.subarray(0, 6).toString('binary') !== 'Exif\0\0')
    mediaError('MEDIA_INVALID_IMAGE')
  const tiff = bytes.subarray(6)
  const little = tiff.subarray(0, 2).toString() === 'II'
  if (!little && tiff.subarray(0, 2).toString() !== 'MM')
    mediaError('MEDIA_INVALID_IMAGE')
  const u16 = offset => little ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset)
  const u32 = offset => little ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset)
  if (u16(2) !== 42)
    mediaError('MEDIA_INVALID_IMAGE')
  const start = u32(4)
  if (start < 8 || start + 2 > tiff.length)
    mediaError('MEDIA_INVALID_IMAGE')
  const count = u16(start)
  if (count > 1024 || start + 2 + count * 12 + 4 > tiff.length)
    mediaError('MEDIA_INVALID_IMAGE')
  let orientation = 1
  let seen = false
  for (let index = 0; index < count; index++) {
    const offset = start + 2 + index * 12
    if (u16(offset) === 0x112) {
      if (seen || u16(offset + 2) !== 3 || u32(offset + 4) !== 1)
        mediaError('MEDIA_INVALID_IMAGE')
      seen = true
      orientation = u16(offset + 8)
      if (orientation < 1 || orientation > 8)
        mediaError('MEDIA_INVALID_IMAGE')
    }
  }
  return orientation
}

function minimalExif(orientation) {
  const result = Buffer.alloc(36)
  result.writeUInt16BE(0xFFE1, 0)
  result.writeUInt16BE(34, 2)
  result.write('Exif\0\0', 4, 'binary')
  result.write('II', 10)
  result.writeUInt16LE(42, 12)
  result.writeUInt32LE(8, 14)
  result.writeUInt16LE(1, 18)
  result.writeUInt16LE(0x112, 20)
  result.writeUInt16LE(3, 22)
  result.writeUInt32LE(1, 24)
  result.writeUInt16LE(orientation, 28)
  return result
}

function cleanJpeg(source, limits) {
  if (source.readUInt16BE(0) !== 0xFFD8)
    mediaError('MEDIA_INVALID_IMAGE')
  const output = [source.subarray(0, 2)]
  let offset = 2
  let width
  let height
  let components
  let orientation = 1
  let exif = false
  let colorProfile
  let app2Count = 0
  let ended = false
  let scans = 0
  while (offset < source.length) {
    const begin = offset
    if (source[offset++] !== 0xFF)
      mediaError('MEDIA_INVALID_IMAGE')
    while (source[offset] === 0xFF) offset++
    const marker = source[offset++]
    if (marker === 0xD9) {
      if (offset !== source.length || !scans)
        mediaError('MEDIA_INVALID_IMAGE')
      output.push(Buffer.from([255, 217]))
      ended = true
      break
    }
    if (offset + 2 > source.length || marker === 0 || marker === 0xD8 || marker < 0xC0)
      mediaError('MEDIA_INVALID_IMAGE')
    const size = source.readUInt16BE(offset)
    if (size < 2 || offset + size > source.length)
      mediaError('MEDIA_INVALID_IMAGE')
    const end = offset + size
    const payload = source.subarray(offset + 2, end)
    const segment = source.subarray(begin, end)
    if (marker === 0xE2)
      app2Count++
    if ([0xC0, 0xC2].includes(marker)) {
      if (width || payload.length < 6 || payload[0] !== 8 || ![1, 3].includes(payload[5]))
        mediaError('MEDIA_UNSUPPORTED_IMAGE')
      height = payload.readUInt16BE(1)
      width = payload.readUInt16BE(3)
      components = payload[5]
      dimensions(width, height, limits)
    }
    else if (marker >= 0xC0 && marker <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(marker)) {
      mediaError('MEDIA_UNSUPPORTED_IMAGE')
    }
    if (marker === 0xE1 && payload.subarray(0, 6).toString('binary') === 'Exif\0\0') {
      if (exif)
        mediaError('MEDIA_INVALID_IMAGE')
      exif = true
      orientation = exifOrientation(payload)
      output.push(minimalExif(orientation))
    }
    else if (marker === 0xE2 && payload.subarray(0, iccSignature.length).equals(iccSignature)) {
      if (colorProfile || scans)
        mediaError('MEDIA_UNSUPPORTED_PROFILE')
      colorProfile = canonicalDisplayP3(payload)
    }
    else if (marker === 0xE2 && payload.subarray(0, 4).toString('binary') === 'MPF\0') {
      mediaError('MEDIA_UNSUPPORTED_PROFILE')
    }
    else if (marker === 0xE0 && payload.subarray(0, 5).toString('binary') === 'JFIF\0') {
      if (payload.length < 14)
        mediaError('MEDIA_INVALID_IMAGE')
      const jfif = Buffer.alloc(18)
      jfif.writeUInt16BE(0xFFE0, 0)
      jfif.writeUInt16BE(16, 2)
      payload.copy(jfif, 4, 0, 14)
      jfif[jfif.length - 2] = 0
      jfif[jfif.length - 1] = 0
      output.push(jfif)
    }
    else if (marker === 0xEE && payload.length === 12 && payload.subarray(0, 5).toString() === 'Adobe') {
      output.push(segment)
    }
    else if (!(marker >= 0xE0 && marker <= 0xEF) && marker !== 0xFE) {
      output.push(segment)
    }
    offset = end
    if (marker === 0xDA) {
      scans++
      const entropyStart = offset
      while (offset < source.length) {
        if (source[offset] !== 255) {
          offset++
          continue
        }
        let next = offset + 1
        while (source[next] === 255) next++
        if (source[next] === 0 || (source[next] >= 0xD0 && source[next] <= 0xD7)) {
          offset = next + 1
          continue
        }
        break
      }
      output.push(source.subarray(entropyStart, offset))
    }
  }
  if (!ended || !width)
    mediaError('MEDIA_INVALID_IMAGE')
  if (colorProfile) {
    if (components !== 3 || (colorProfile.length === mobileP3.segmentSize && app2Count !== 1))
      mediaError('MEDIA_UNSUPPORTED_PROFILE')
    output.splice(output[1]?.[1] === 0xE0 ? 2 : 1, 0, colorProfile)
  }
  jpeg.decode(source, { tolerantDecoding: false, maxResolutionInMP: limits.maxPixels / 1_000_000, maxMemoryUsageInMB: Math.floor(limits.maxDecodeBytes / 1048576), useTArray: true })
  return { bytes: Buffer.concat(output), width, height, orientation, mime: 'image/jpeg' }
}

function cleanPng(source, limits) {
  if (!source.subarray(0, 8).equals(pngSignature))
    mediaError('MEDIA_INVALID_IMAGE')
  const output = [pngSignature]
  let offset = 8
  let width
  let height
  let ended = false
  while (offset < source.length) {
    if (offset + 12 > source.length)
      mediaError('MEDIA_INVALID_IMAGE')
    const size = source.readUInt32BE(offset)
    if (size > source.length - offset - 12)
      mediaError('MEDIA_INVALID_IMAGE')
    const type = source.subarray(offset + 4, offset + 8).toString('ascii')
    if (!/^[A-Z]{4}$/i.test(type))
      mediaError('MEDIA_INVALID_IMAGE')
    if (!width) {
      if (type !== 'IHDR' || size !== 13)
        mediaError('MEDIA_INVALID_IMAGE')
      width = source.readUInt32BE(offset + 8)
      height = source.readUInt32BE(offset + 12)
      dimensions(width, height, limits)
      if (source[offset + 16] !== 8 || source[offset + 18] !== 0 || source[offset + 19] !== 0 || source[offset + 20] !== 0)
        mediaError('MEDIA_UNSUPPORTED_IMAGE')
    }
    else if (type === 'IHDR') {
      mediaError('MEDIA_INVALID_IMAGE')
    }
    if (['acTL', 'fcTL', 'fdAT', 'iCCP'].includes(type))
      mediaError('MEDIA_UNSUPPORTED_PROFILE')
    if (pngKeep.has(type))
      output.push(source.subarray(offset, offset + size + 12))
    else if (type[0] === type[0].toUpperCase())
      mediaError('MEDIA_UNSUPPORTED_IMAGE')
    offset += size + 12
    if (type === 'IEND') {
      ended = size === 0 && offset === source.length
      break
    }
  }
  if (!ended)
    mediaError('MEDIA_INVALID_IMAGE')
  PNG.sync.read(source, { checkCRC: true })
  return { bytes: Buffer.concat(output), width, height, orientation: 1, mime: 'image/png' }
}

function sanitizeImage(source, expected, limits) {
  if (!Buffer.isBuffer(source) || source.length < 8 || source.length !== expected.bytes || source.length > limits.maxBytes
    || !Number.isSafeInteger(limits.maxDecodeBytes) || limits.maxDecodeBytes < 1048576) {
    mediaError('MEDIA_INVALID_IMAGE')
  }
  try {
    const result = expected.mime === 'image/jpeg'
      ? cleanJpeg(source, limits)
      : expected.mime === 'image/png' ? cleanPng(source, limits) : mediaError('MEDIA_UNSUPPORTED_IMAGE')
    return { ...result, digest: sha256(result.bytes) }
  }
  catch (error) {
    if (error.code?.startsWith('MEDIA_'))
      throw error
    mediaError('MEDIA_INVALID_IMAGE')
  }
}

module.exports = { minimalExif, preserveJpegColor, sanitizeImage, sha256 }
