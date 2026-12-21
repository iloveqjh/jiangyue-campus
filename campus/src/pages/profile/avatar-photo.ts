import type { MediaAbortSignal } from '../../services/media/cancellation'
import { withMediaReadTimeout } from '../../services/media/cloud'

const avatarEdge = 160
export const avatarMaxBytes = 32 * 1024
const originalMaxBytes = 32 * 1024 * 1024
const originalMaxPixels = 32_000_000
const invalidPhoto = () => new Error('无法处理这张照片，请换一张头像。')

function crop(width: number, height: number) {
  if (width < 1 || height < 1 || width * height > originalMaxPixels)
    throw invalidPhoto()
  const side = Math.min(width, height)
  return [(width - side) / 2, (height - side) / 2, side, side] as const
}

function verifyAvatar(bytes: Uint8Array) {
  if (bytes.length < 5 || bytes.length > avatarMaxBytes || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255)
    throw invalidPhoto()
  return bytes
}

// #ifdef MP-WEIXIN
async function nativeAvatar(path: string, canvas: WechatMiniprogram.Canvas, signal: MediaAbortSignal) {
  const files = wx.getFileSystemManager()
  const sizeOf = (filePath: string) => withMediaReadTimeout(() => new Promise<number>((resolve, reject) => {
    files.getFileInfo({ filePath, success: result => resolve(result.size), fail: reject })
  }), signal)
  const size = await sizeOf(path)
  if (size < 1 || size > originalMaxBytes)
    throw invalidPhoto()
  const image = canvas.createImage()
  let encoded = ''
  try {
    await withMediaReadTimeout(() => new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = reject
      image.src = path
    }), signal)
    signal.throwIfAborted()
    const source = crop(image.width, image.height)
    canvas.width = canvas.height = avatarEdge
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, avatarEdge, avatarEdge)
    ctx.drawImage(image, ...source, 0, 0, avatarEdge, avatarEdge)
    const result = await withMediaReadTimeout(() => new Promise<string>((resolve, reject) => {
      wx.canvasToTempFilePath({
        canvas,
        width: avatarEdge,
        height: avatarEdge,
        destWidth: avatarEdge,
        destHeight: avatarEdge,
        fileType: 'jpg',
        quality: 0.84,
        success: ({ tempFilePath }) => resolve(tempFilePath),
        fail: reject,
      })
    }), signal)
    if (!result || result === path)
      throw invalidPhoto()
    encoded = result
    if (await sizeOf(encoded) > avatarMaxBytes)
      throw invalidPhoto()
    const imageBytes = await withMediaReadTimeout(() => new Promise<ArrayBuffer>((resolve, reject) => {
      files.readFile({ filePath: encoded, success: ({ data }) => typeof data === 'string' ? reject(invalidPhoto()) : resolve(data), fail: reject })
    }), signal)
    return verifyAvatar(new Uint8Array(imageBytes))
  }
  finally {
    image.onload = () => {}
    image.onerror = () => {}
    canvas.width = canvas.height = 1
    if (encoded)
      files.unlink({ filePath: encoded, fail: () => {} })
  }
}
// #endif

// #ifdef H5
async function browserAvatar(path: string, signal: MediaAbortSignal) {
  const image = new Image()
  await withMediaReadTimeout(() => new Promise<void>((resolve, reject) => {
    image.onload = () => resolve()
    image.onerror = reject
    image.src = path
  }), signal)
  signal.throwIfAborted()
  const source = crop(image.naturalWidth, image.naturalHeight)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = avatarEdge
  const ctx = canvas.getContext('2d')
  if (!ctx)
    throw invalidPhoto()
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, avatarEdge, avatarEdge)
  ctx.drawImage(image, ...source, 0, 0, avatarEdge, avatarEdge)
  const blob = await withMediaReadTimeout(() => new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(value => value ? resolve(value) : reject(invalidPhoto()), 'image/jpeg', 0.84)
  }), signal)
  return verifyAvatar(new Uint8Array(await blob.arrayBuffer()))
}
// #endif

export async function prepareProfileAvatar(path: string, findCanvas: () => Promise<WechatMiniprogram.Canvas | undefined>, signal: MediaAbortSignal) {
  // #ifdef MP-WEIXIN
  if (typeof wx !== 'undefined' && typeof wx.getFileSystemManager === 'function') {
    const canvas = await findCanvas()
    signal.throwIfAborted()
    if (!canvas)
      throw invalidPhoto()
    return nativeAvatar(path, canvas, signal)
  }
  // #endif
  // #ifdef H5
  if (typeof document !== 'undefined')
    return browserAvatar(path, signal)
  // #endif
  throw invalidPhoto()
}

export function profileAvatarSource(bytes: Uint8Array) {
  const encoded = typeof uni.arrayBufferToBase64 === 'function'
    ? uni.arrayBufferToBase64(bytes.slice().buffer as ArrayBuffer)
    : btoa(String.fromCharCode(...bytes))
  return `data:image/jpeg;base64,${encoded}`
}
