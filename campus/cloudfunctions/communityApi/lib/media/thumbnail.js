const { Buffer } = require('node:buffer')
const jpeg = require('jpeg-js')
const { PNG } = require('pngjs')
const { mediaError } = require('./common')
const { minimalExif, preserveJpegColor, sha256 } = require('./image-codec')

const THUMB_EDGE = 224
const PREVIEW_EDGE = 1080
const MAX_DECODE_BYTES = 64 * 1024 * 1024
const MAX_CACHED_THUMB_BYTES = 48 * 1024

function readCachedThumbnail(asset) {
  const cache = asset.thumbnail
  const source = asset.storage?.original
  if (cache?.format !== 1 || !source?.versionId || cache.sourceVersion !== source.versionId
    || cache.sourceDigest !== source.digest || typeof cache.base64 !== 'string'
    || cache.base64.length > MAX_CACHED_THUMB_BYTES * 4 / 3) {
    return undefined
  }
  const bytes = Buffer.from(cache.base64, 'base64')
  if (!bytes.length || bytes.length > MAX_CACHED_THUMB_BYTES || sha256(bytes) !== cache.digest)
    return undefined
  return bytes
}

function cacheThumbnail(bytes, source) {
  if (bytes.length <= MAX_CACHED_THUMB_BYTES)
    return { format: 1, sourceVersion: source.versionId, sourceDigest: source.digest, digest: sha256(bytes), base64: bytes.toString('base64') }
}

function jpegOrientation(decoded) {
  if (!decoded.exifBuffer)
    return 1
  const exif = Buffer.from(decoded.exifBuffer)
  // jpeg-js skips five APP1 payload bytes; sanitized JPEGs only retain the
  // canonical segment produced by minimalExif, including the orientation.
  const orientation = exif.length === 27 ? exif.readUInt16LE(19) : 0
  if (orientation < 1 || orientation > 8 || !exif.equals(minimalExif(orientation).subarray(9)))
    mediaError('MEDIA_UNAVAILABLE')
  return orientation
}

function pixelOffset(x, y, { width, height }, orientation) {
  switch (orientation) {
    case 2: return (y * width + width - 1 - x) * 4
    case 3: return ((height - 1 - y) * width + width - 1 - x) * 4
    case 4: return ((height - 1 - y) * width + x) * 4
    case 5: return (x * width + y) * 4
    case 6: return ((height - 1 - x) * width + y) * 4
    case 7: return ((height - 1 - x) * width + width - 1 - y) * 4
    case 8: return (x * width + width - 1 - y) * 4
    default: return (y * width + x) * 4
  }
}

function resize(decoded, orientation, maxEdge) {
  const rotated = orientation >= 5
  const sourceWidth = rotated ? decoded.height : decoded.width
  const sourceHeight = rotated ? decoded.width : decoded.height
  const ratio = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight))
  const width = Math.max(1, Math.round(sourceWidth * ratio))
  const height = Math.max(1, Math.round(sourceHeight * ratio))
  const data = Buffer.alloc(width * height * 4)
  const origin = pixelOffset(0, 0, decoded, orientation)
  const columns = new Int32Array(width)
  for (let x = 0; x < width; x++) {
    const sourceX = Math.floor((x + 0.5) * sourceWidth / width)
    columns[x] = pixelOffset(sourceX, 0, decoded, orientation) - origin
  }
  for (let y = 0; y < height; y++) {
    const sourceY = Math.floor((y + 0.5) * sourceHeight / height)
    const row = pixelOffset(0, sourceY, decoded, orientation)
    for (let x = 0; x < width; x++) {
      const from = row + columns[x]
      const to = (y * width + x) * 4
      data[to] = decoded.data[from]
      data[to + 1] = decoded.data[from + 1]
      data[to + 2] = decoded.data[from + 2]
      data[to + 3] = decoded.data[from + 3]
    }
  }
  return { width, height, data }
}

function canDeriveThumbnail(original, policy) {
  const { bytes, width, height, mime } = original
  return (mime === 'image/jpeg' || mime === 'image/png')
    && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= policy.maxBytes
    && Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0
    && width <= policy.maxEdge && height <= policy.maxEdge && width * height <= policy.maxPixels
    && width * height * 8 <= Math.min(policy.maxDecodeBytes, MAX_DECODE_BYTES)
}

function deriveThumbnail(source, original, policy, chunkBytes, variant = 'thumb') {
  const { width, height, mime } = original
  const decodeBytes = Math.min(policy.maxDecodeBytes, MAX_DECODE_BYTES)
  if (!Buffer.isBuffer(source) || source.length !== original.bytes || !canDeriveThumbnail(original, policy))
    mediaError('MEDIA_UNAVAILABLE')
  try {
    let decoded
    let orientation = 1
    if (mime === 'image/jpeg') {
      // The decoder converts decimal megapixels back to pixels. One pixel
      // of headroom avoids rounding below the exact dimensions checked here.
      decoded = jpeg.decode(source, { tolerantDecoding: false, maxResolutionInMP: (width * height + 1) / 1_000_000, maxMemoryUsageInMB: Math.floor(decodeBytes / 1048576), useTArray: true })
      orientation = jpegOrientation(decoded)
    }
    else {
      // Bound the decoder using the actual PNG header before allocating RGBA.
      if (source.length < 33 || source.readUInt32BE(8) !== 13 || source.toString('ascii', 12, 16) !== 'IHDR'
        || source.readUInt32BE(16) !== width || source.readUInt32BE(20) !== height) {
        mediaError('MEDIA_UNAVAILABLE')
      }
      decoded = PNG.sync.read(source, { checkCRC: true })
    }
    if (decoded.width !== width || decoded.height !== height || decoded.data.length !== width * height * 4)
      mediaError('MEDIA_UNAVAILABLE')
    const limit = Math.min(chunkBytes, policy.maxBytes)
    const targetBytes = variant === 'preview' ? Math.min(limit, source.length) : limit
    let edge = variant === 'preview' ? PREVIEW_EDGE : THUMB_EDGE
    // Most previews fit on the first encode. For a dense image, estimate a
    // smaller edge from its encoded size, then fall back to the grid size.
    for (let attempt = 0; attempt < 3; attempt++) {
      const image = resize(decoded, orientation, edge)
      const bytes = mime === 'image/jpeg' ? preserveJpegColor(source, jpeg.encode(image, 75).data) : PNG.sync.write(image)
      const small = Math.max(image.width, image.height) <= THUMB_EDGE
      if (bytes.length > 0 && bytes.length <= limit && (bytes.length <= targetBytes || small))
        return bytes
      if (edge === THUMB_EDGE)
        break
      edge = attempt === 0
        ? Math.max(THUMB_EDGE, Math.floor(Math.max(image.width, image.height) * Math.sqrt(targetBytes / bytes.length) * 0.9))
        : THUMB_EDGE
    }
    mediaError('MEDIA_UNAVAILABLE')
  }
  catch {
    mediaError('MEDIA_UNAVAILABLE')
  }
}

function deriveAvatar(source, original, policy, maxBytes) {
  if (!Buffer.isBuffer(source) || source.length !== original.bytes || original.mime !== 'image/jpeg'
    || !canDeriveThumbnail(original, policy)) {
    mediaError('MEDIA_UNAVAILABLE')
  }
  try {
    const { width, height } = original
    const decoded = jpeg.decode(source, { tolerantDecoding: false, maxResolutionInMP: (width * height + 1) / 1_000_000, maxMemoryUsageInMB: 4, useTArray: true })
    if (decoded.width !== width || decoded.height !== height || decoded.data.length !== width * height * 4) {
      mediaError('MEDIA_UNAVAILABLE')
    }
    const orientation = jpegOrientation(decoded)
    for (const edge of [144, 112, 88, 64, 48]) {
      const bytes = Buffer.from(jpeg.encode(resize(decoded, orientation, edge), 70).data)
      if (bytes.length <= maxBytes)
        return bytes
    }
  }
  catch { /* Reject malformed or undecodable images. */ }
  mediaError('MEDIA_UNAVAILABLE', '头像无法生成，请重新选择一张图片。')
}

module.exports = { canDeriveThumbnail, deriveAvatar, deriveThumbnail, readCachedThumbnail, cacheThumbnail }
