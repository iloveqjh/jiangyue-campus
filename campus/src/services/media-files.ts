import type { MediaAbortSignal } from './media/cancellation'
import { cleanPhotoContainer } from './media/photo-metadata'

const ALBUM_RESULT_TIMEOUT_MS = 30_000
const PHOTO_PROCESS_TIMEOUT_MS = 15_000
const MAX_SOURCE_PIXELS = 24_000_000
const MAX_NATIVE_RESIZE_SOURCE_PIXELS = 64_000_000
const MAX_SOURCE_EDGE = 24_000
const MAX_OUTPUT_EDGE = 3072
const MAX_OUTPUT_PIXELS = 4_194_304
const PNG_SIGNATURE = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
const cleanedTempRoots = new Set<string>()

function mediaFailure(code: string) {
  return Object.assign(new Error(code), { code })
}

export function communityImageMime(bytes: Uint8Array) {
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF)
    return 'image/jpeg'
  if (PNG_SIGNATURE.every((byte, index) => bytes[index] === byte))
    return 'image/png'
  throw mediaFailure('MEDIA_INVALID_IMAGE')
}

type Orientation = WechatMiniprogram.GetImageInfoSuccessCallbackResult['orientation']
const quarterTurn = (orientation: Orientation) => orientation.startsWith('left') || orientation.startsWith('right')

function boundedPhotoSize(width: number, height: number, edge: number, maxPixels: number, sourceMaxPixels = MAX_SOURCE_PIXELS) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
    || Math.max(width, height) > MAX_SOURCE_EDGE || width * height > sourceMaxPixels) {
    throw mediaFailure('MEDIA_IMAGE_DIMENSIONS')
  }
  const ratio = Math.min(1, edge / Math.max(width, height))
  const output = { width: Math.max(1, Math.floor(width * ratio)), height: Math.max(1, Math.floor(height * ratio)) }
  if (output.width * output.height > maxPixels)
    throw mediaFailure('MEDIA_IMAGE_DIMENSIONS')
  return output
}

// WeChat may deliver a generated file after a page change. Its caller can
// release that file even though the user-facing operation already ended.
function waitForPhoto<T>(signal: MediaAbortSignal, start: (success: (result: T) => void, fail: (error: unknown) => void) => void, discardLate?: (result: T) => void) {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    let settled = false
    let delivered = false
    const timer = setTimeout(() => fail(mediaFailure('MEDIA_IMAGE_PROCESS_FAILED')), PHOTO_PROCESS_TIMEOUT_MS)
    function finish() {
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
    function fail(error: unknown) {
      if (settled)
        return
      finish()
      reject(error)
    }
    function abort() {
      try {
        signal.throwIfAborted()
      }
      catch (error) {
        fail(error)
      }
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      start((result) => {
        if (settled) {
          if (!delivered)
            discardLate?.(result)
          return
        }
        delivered = true
        finish()
        resolve(result)
      }, fail)
    }
    catch (error) {
      fail(error)
    }
  })
}

export function weChatMediaFailure(error: unknown) {
  const detail = error as { name?: unknown, errMsg?: unknown, message?: unknown } | null
  const message = typeof detail?.errMsg === 'string' ? detail.errMsg : typeof detail?.message === 'string' ? detail.message : ''
  if (detail?.name === 'AbortError' || /\bcancel(?:led|ed)?\b|取消/i.test(message))
    return 'cancelled'
  if (/privacy|隐私/i.test(message))
    return /not declared|未声明/i.test(message) ? 'undeclared' : 'privacy'
  if (/auth|deny|denied|permission|权限/i.test(message))
    return 'permission'
  return 'failed'
}

export async function saveWeChatAlbumPhoto(filePath: string, signal: MediaAbortSignal) {
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => finish(mediaFailure('MEDIA_ALBUM_UNKNOWN')), ALBUM_RESULT_TIMEOUT_MS)
    function finish(error?: Error) {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      if (error)
        reject(error)
      else
        resolve()
    }
    function fail(error: unknown) {
      const reason = weChatMediaFailure(error)
      if (reason === 'cancelled') {
        finish(Object.assign(new Error('已取消保存'), { name: 'AbortError' }))
        return
      }
      const code = reason === 'privacy' || reason === 'undeclared'
        ? 'MEDIA_ALBUM_PRIVACY'
        : reason === 'permission' ? 'MEDIA_ALBUM_DENIED' : 'MEDIA_SAVE_FAILED'
      finish(mediaFailure(code))
    }
    try {
      wx.saveImageToPhotosAlbum({
        filePath,
        success: () => finish(),
        fail,
      })
    }
    catch (error) {
      fail(error)
    }
  })
}

// All writable paths are newly created app-owned temporary files. Picked source
// paths are read-only and are never unlinked by this adapter.
export function createWeChatMediaFiles(getCanvas?: () => Promise<WechatMiniprogram.Canvas | undefined>) {
  const owned = new Set<string>()
  const fs = () => {
    if (typeof wx === 'undefined' || !wx.getFileSystemManager)
      throw new Error('MEDIA_DISABLED')
    return wx.getFileSystemManager()
  }
  const check = (signal: MediaAbortSignal) => signal.throwIfAborted()
  async function measure(path: string, signal: MediaAbortSignal) {
    check(signal)
    const { width, height, orientation } = await waitForPhoto<WechatMiniprogram.GetImageInfoSuccessCallbackResult>(signal, (success, fail) => {
      wx.getImageInfo({
        src: path,
        success,
        fail: error => fail(weChatMediaFailure(error) === 'failed' ? mediaFailure('MEDIA_FILE_UNAVAILABLE') : error),
      })
    })
    check(signal)
    if (width === 0 || height === 0)
      throw mediaFailure('MEDIA_FILE_UNAVAILABLE')
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
      throw mediaFailure('MEDIA_INVALID_IMAGE')
    return { width, height, orientation: orientation || 'up' }
  }
  async function read(path: string, offset: number, length: number, signal: MediaAbortSignal): Promise<Uint8Array> {
    check(signal)
    const data = await waitForPhoto<ArrayBuffer>(signal, (resolve, reject) => fs().readFile({ filePath: path, position: offset, length, success: value => typeof value.data === 'string' ? reject(new Error('MEDIA_INVALID_IMAGE')) : resolve(value.data), fail: () => reject(new Error('MEDIA_FILE_UNAVAILABLE')) }))
    check(signal)
    return new Uint8Array(data)
  }
  function unlink(path: string) {
    try {
      fs().unlink({ filePath: path, fail: () => {} })
    }
    catch { /* Temporary files also expire with the WeChat session. */ }
  }
  function remove(path: string) {
    if (owned.delete(path))
      unlink(path)
  }
  // A force-quit can leave copies behind before normal draft cleanup runs.
  // Published local images live in another directory.
  const root = typeof wx !== 'undefined' ? wx.env?.USER_DATA_PATH : undefined
  if (root && !cleanedTempRoots.has(root)) {
    try {
      const cutoff = Date.now() - 24 * 60 * 60 * 1000
      for (const file of fs().readdirSync(root)) {
        const temp = /^campus-media-(\d{13})-[a-z0-9]+\.(?:jpg|png)$/.exec(file)
        if (temp && Number(temp[1]) < cutoff)
          unlink(`${root}/${file}`)
      }
      cleanedTempRoots.add(root)
    }
    catch { /* A later session can retry local temporary file cleanup. */ }
  }
  const fileSize = (path: string, signal: MediaAbortSignal) => waitForPhoto<number>(signal, (resolve, reject) => {
    fs().getFileInfo({ filePath: path, success: value => resolve(value.size), fail: reject })
  })
  async function writeCopy(data: Uint8Array, mime: string, signal: MediaAbortSignal) {
    const dest = `${wx.env.USER_DATA_PATH}/campus-media-${Date.now()}-${Math.random().toString(36).slice(2)}.${mime === 'image/png' ? 'png' : 'jpg'}`
    await waitForPhoto<string>(signal, (success, fail) => fs().writeFile({
      filePath: dest,
      data: data.slice().buffer,
      success: () => success(dest),
      fail: (error) => {
        unlink(dest)
        fail(error)
      },
    }), unlink)
    owned.add(dest)
    if (signal.aborted) {
      remove(dest)
      check(signal)
    }
    return dest
  }
  async function sourceCopy(path: string, width: number, height: number, signal: MediaAbortSignal, byteLimit: number) {
    try {
      const bytes = await fileSize(path, signal)
      if (!Number.isSafeInteger(bytes) || bytes < 3 || bytes > byteLimit)
        return
      const contents = await read(path, 0, bytes, signal)
      if (contents.length !== bytes)
        return
      const mime = communityImageMime(contents)
      const clean = cleanPhotoContainer(contents, mime, 'upright-jpeg')
      if (!clean)
        return
      return { tempFilePath: await writeCopy(clean, mime, signal), size: clean.length, mime, width, height }
    }
    catch {
      check(signal)
    }
  }
  return {
    measure,
    sourceCopy,
    async compressedCopy(path: string, maxEdge: number, width: number, height: number, signal: MediaAbortSignal, quality = 80, protectedPaths: ReadonlySet<string> = new Set(), orientation: Orientation = 'up', byteLimit = 1_000_000, fullSize = false) {
      check(signal)
      const maxPixels = fullSize ? MAX_SOURCE_PIXELS : MAX_OUTPUT_PIXELS
      if (!Number.isSafeInteger(maxEdge) || maxEdge < 1 || maxEdge > (fullSize ? MAX_SOURCE_EDGE : MAX_OUTPUT_EDGE) || !Number.isFinite(quality))
        throw mediaFailure('MEDIA_IMAGE_DIMENSIONS')
      const size = boundedPhotoSize(width, height, maxEdge, maxPixels, fullSize ? MAX_SOURCE_PIXELS : MAX_NATIVE_RESIZE_SOURCE_PIXELS)
      const jpegQuality = Math.max(1, Math.min(100, Math.round(quality)))
      const safeCopy = (candidate: string) => !!candidate && candidate !== path && !protectedPaths.has(candidate) && !owned.has(candidate)
      const discard = (candidate: string) => {
        if (safeCopy(candidate))
          unlink(candidate)
      }
      const maxCopyBytes = fullSize ? byteLimit : Math.min(byteLimit, 1_000_000)
      const produce = async (start: (success: (result: string) => void, fail: (error: unknown) => void) => void, rendered = false) => {
        const candidate = await waitForPhoto<string>(signal, start, discard)
        if (!safeCopy(candidate))
          throw mediaFailure('MEDIA_IMAGE_PROCESS_FAILED')
        owned.add(candidate)
        try {
          check(signal)
          const bytes = await fileSize(candidate, signal)
          if (!Number.isSafeInteger(bytes) || bytes < 3)
            throw mediaFailure('MEDIA_INVALID_IMAGE')
          // Oversize copies are discarded by the caller. Only read a full
          // container if it stays within the applicable upload limit.
          const inspect = bytes <= maxCopyBytes
          const contents = await read(candidate, 0, inspect ? bytes : Math.min(bytes, 8), signal)
          const mime = communityImageMime(contents)
          if (inspect && contents.length !== bytes)
            throw mediaFailure('MEDIA_IMAGE_PROCESS_FAILED')
          const converted = await measure(candidate, signal)
          const rotated = quarterTurn(converted.orientation)
          const outputWidth = rotated ? converted.height : converted.width
          const outputHeight = rotated ? converted.width : converted.height
          if (Math.max(outputWidth, outputHeight) > maxEdge || outputWidth * outputHeight > maxPixels)
            throw mediaFailure('MEDIA_IMAGE_DIMENSIONS')
          const displayWidth = quarterTurn(orientation) ? height : width
          const displayHeight = quarterTurn(orientation) ? width : height
          if ((converted.orientation !== 'up' && converted.orientation !== orientation)
            || Math.abs(outputWidth * displayHeight - outputHeight * displayWidth) > Math.max(displayWidth, displayHeight) * 2) {
            throw mediaFailure('MEDIA_IMAGE_ORIENTATION')
          }
          const cleanupMode = rendered ? 'rendered' : converted.orientation === 'up' ? 'upright-jpeg' : 'strict'
          const clean = inspect ? cleanPhotoContainer(contents, mime, cleanupMode) : contents
          if (!clean)
            throw mediaFailure('MEDIA_IMAGE_PROCESS_FAILED')
          let tempFilePath = candidate
          if (clean !== contents) {
            if (converted.orientation !== 'up')
              throw mediaFailure('MEDIA_IMAGE_ORIENTATION')
            tempFilePath = await writeCopy(clean, mime, signal)
            remove(candidate)
          }
          return { tempFilePath, size: inspect ? clean.length : bytes, mime, width: outputWidth, height: outputHeight }
        }
        catch (error) {
          remove(candidate)
          throw error
        }
      }
      try {
        return await produce((success, fail) => wx.compressImage({
          src: path,
          quality: jpegQuality,
          compressedWidth: size.width,
          compressedHeight: size.height,
          success: value => success(value.tempFilePath),
          fail,
        }))
      }
      catch (error) {
        check(signal)
        // Native resizing can accept large photos without decoding them into
        // the app's canvas at full resolution.
        if (width * height > MAX_SOURCE_PIXELS)
          throw mediaFailure('MEDIA_IMAGE_DIMENSIONS')
        // Small, upright JPEGs can be saved directly as an app-owned sanitized
        // copy when native compression fails or hands back the source path.
        if (!fullSize && orientation === 'up' && size.width === width && size.height === height) {
          const copy = await sourceCopy(path, width, height, signal, maxCopyBytes)
          if (copy)
            return copy
        }
        if (!getCanvas)
          throw error
      }
      // The native compressor only supports JPEG on iOS. The component's
      // canvas provides a local JPEG conversion for other decodable sources.
      const canvas = await waitForPhoto<WechatMiniprogram.Canvas | undefined>(signal, (success, fail) => {
        void getCanvas().then(success, fail)
      })
      check(signal)
      if (!canvas)
        throw mediaFailure('MEDIA_IMAGE_PROCESS_FAILED')
      const image = canvas.createImage()
      try {
        await waitForPhoto<void>(signal, (success, fail) => {
          image.onload = () => success()
          image.onerror = fail
          image.src = path
        })
        check(signal)
        const dimensions = boundedPhotoSize(image.width, image.height, maxEdge, maxPixels)
        // Some wx decoders already orient the drawable. A non-square quarter
        // turn can be distinguished from raw pixels by its decoded dimensions.
        const swap = quarterTurn(orientation)
        const decodedRaw = image.width === width && image.height === height
        const needsRotation = swap && decodedRaw && width !== height
        if (orientation !== 'up' && (!swap || width === height || (!decodedRaw && !(image.width === height && image.height === width))))
          throw mediaFailure('MEDIA_IMAGE_ORIENTATION')
        canvas.width = needsRotation ? dimensions.height : dimensions.width
        canvas.height = needsRotation ? dimensions.width : dimensions.height
        const context = canvas.getContext('2d')
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        if (needsRotation) {
          if (orientation === 'right')
            context.transform(0, 1, -1, 0, canvas.width, 0)
          else if (orientation === 'left')
            context.transform(0, -1, 1, 0, 0, canvas.height)
          else if (orientation === 'left-mirrored')
            context.transform(0, 1, 1, 0, 0, 0)
          else
            context.transform(0, -1, -1, 0, canvas.width, canvas.height)
        }
        context.drawImage(image, 0, 0, dimensions.width, dimensions.height)
        return await produce((success, fail) => wx.canvasToTempFilePath({
          canvas,
          width: canvas.width,
          height: canvas.height,
          destWidth: canvas.width,
          destHeight: canvas.height,
          fileType: 'jpg',
          quality: jpegQuality / 100,
          success: value => success(value.tempFilePath),
          fail,
        }), true)
      }
      finally {
        image.onload = () => {}
        image.onerror = () => {}
        canvas.width = 1
        canvas.height = 1
      }
    },
    read,
    writeVerified: writeCopy,
    remove,
    async saveToAlbum(path: string, signal: MediaAbortSignal) {
      check(signal)
      if (!owned.has(path))
        throw new Error('MEDIA_FILE_UNAVAILABLE')
      await saveWeChatAlbumPhoto(path, signal)
    },
  }
}
