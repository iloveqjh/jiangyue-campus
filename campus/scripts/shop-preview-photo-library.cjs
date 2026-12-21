const { Buffer } = require('node:buffer')
const { createHash } = require('node:crypto')
const { createRequire } = require('node:module')
const path = require('node:path')

const cloudRequire = createRequire(path.resolve(__dirname, '../cloudfunctions/communityApi/package.json'))
const { PNG } = cloudRequire('pngjs')
const jpeg = cloudRequire('jpeg-js')
const maxFile = 2 * 1024 * 1024
const maxPixels = 16_000_000
const maxBytes = 48 * 1024 * 1024

function imageFile(base64) {
  if (typeof base64 !== 'string' || !base64.length || base64.length > Math.ceil(maxFile / 3) * 4 || !/^[\w+/]+={0,2}$/.test(base64))
    throw new Error('单张照片需为 2 MB 以内的 JPEG 或 PNG。')
  const raw = Buffer.from(base64, 'base64')
  if (raw.length > maxFile || raw.toString('base64') !== base64)
    throw new Error('图片数据不完整。')
  if (raw.length > 24 && raw.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    const w = raw.readUInt32BE(16)
    const h = raw.readUInt32BE(20)
    if (!w || !h || w * h > maxPixels)
      throw new Error('图片尺寸过大，请先缩小。')
    return { type: 'image/png', bytes: PNG.sync.write(PNG.sync.read(raw)) }
  }
  if (raw[0] === 0xFF && raw[1] === 0xD8) {
    const image = jpeg.decode(raw, { maxMemoryUsageInMB: 180, maxResolutionInMP: 16, tolerantDecoding: false })
    return { type: 'image/jpeg', bytes: jpeg.encode(image, 85).data }
  }
  throw new Error('暂支持 JPEG、PNG 照片。')
}

function createPhotoLibrary() {
  const files = new Map()
  let total = 0
  function put(base64, owner, storeId) {
    const file = imageFile(base64)
    if (file.bytes.length > maxFile)
      throw new Error('照片处理后仍超过 2 MB，请缩小再试。')
    const digest = createHash('sha256').update(JSON.stringify([owner, storeId])).update(file.bytes).digest('hex')
    const token = `shop_local_${digest}`
    if (!files.has(token)) {
      if (files.size >= 384 || total + file.bytes.length > maxBytes)
        throw new Error('本机图片体验空间已满，可重新启动体验服务。')
      files.set(token, { ...file, owner, storeId })
      total += file.bytes.length
    }
    return token
  }
  return {
    put,
    get: token => files.get(token),
    belongs(token, owner, storeId) {
      const row = files.get(token)
      return row?.owner === owner && row.storeId === storeId
    },
  }
}
module.exports = { createPhotoLibrary, maxFile }
