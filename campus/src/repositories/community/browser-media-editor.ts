import type { CommunityImageSelection, PhotoChoice } from '../../services/community-media-ui'
import type { MediaAbortSignal } from '../../services/media/cancellation'
import type { PickedMedia } from '../../services/media/upload'
import { cleanPhotoContainer } from '../../services/media/photo-metadata'
import { browserDraftPreview, browserPhotoGeneration, browserPhotoItem, cleanBrowserPhotos, persistBrowserPhoto } from './browser-media'
import { clientRequestId } from './contract'
import { localPhotoPolicy as policy } from './local-media'

type Reason = 'read' | 'size' | 'format' | 'process'
function fail(reason: Reason): never {
  throw Object.assign(new Error('图片处理失败'), { reason })
}

function pickBrowserFiles(signal: MediaAbortSignal) {
  return new Promise<File[]>((resolve, reject) => {
    signal.throwIfAborted()
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.accept = 'image/jpeg,image/png'
    input.hidden = true
    function close() {
      signal.removeEventListener('abort', cancel)
      input.remove()
    }
    function cancel() {
      close()
      reject(new DOMException('取消选图', 'AbortError'))
    }
    input.oncancel = cancel
    input.onchange = () => {
      const files = Array.from(input.files ?? [])
      close()
      resolve(files)
    }
    signal.addEventListener('abort', cancel, { once: true })
    document.body.appendChild(input)
    try {
      input.click()
    }
    catch (error) {
      close()
      reject(error)
    }
  })
}

async function mimeOf(file: File) {
  if (file.size > 32_000_000 || !file.size)
    fail('size')
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  const mime = [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => b === header[i])
    ? 'image/png'
    : [255, 216, 255].every((b, i) => b === header[i]) ? 'image/jpeg' : ''
  if (!mime || (file.type && file.type !== mime))
    fail('format')
  return mime
}

function draw(image: HTMLImageElement, width: number, height: number, mime: string, quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context)
      return reject(new Error('无法准备图片'))
    context.drawImage(image, 0, 0, width, height)
    canvas.toBlob((blob) => {
      canvas.width = canvas.height = 1
      if (blob?.size)
        resolve(blob)
      else reject(new Error('无法编码图片'))
    }, mime, quality)
  })
}

async function prepare(file: File, original: boolean, signal: MediaAbortSignal) {
  const mime = await mimeOf(file)
  if (original && file.size > policy.originalMaxBytes)
    fail('size')
  const image = new Image()
  const sourceUrl = URL.createObjectURL(file)
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(Object.assign(new Error('无法读取图片'), { reason: 'read' }))
      image.src = sourceUrl
    })
    const { naturalWidth: width, naturalHeight: height } = image
    const edge = Math.max(width, height)
    if (!width || !height || width * height > 80_000_000 || (original && (edge > policy.maxImageEdge || width * height > policy.maxImagePixels)))
      fail('size')
    let scale = Math.min(1, (edge / Math.min(width, height) > 3 ? 3072 : 1920) / edge)
    let preview: Blob | undefined
    let displayWidth = 0
    let displayHeight = 0
    for (let i = 0; i < 8; i++) {
      signal.throwIfAborted()
      displayWidth = Math.max(1, Math.round(width * scale))
      displayHeight = Math.max(1, Math.round(height * scale))
      preview = await draw(image, displayWidth, displayHeight, mime, 0.85)
      if (preview.size <= policy.maxBytes)
        break
      scale *= 0.72
    }
    if (!preview || preview.size > policy.maxBytes)
      fail('size')
    if (!original)
      return { image: preview, width: displayWidth, height: displayHeight }
    signal.throwIfAborted()
    const cleaned = cleanPhotoContainer(new Uint8Array(await file.arrayBuffer()), mime, 'upright-jpeg')
    const full = cleaned ? new Blob([new Uint8Array(cleaned)], { type: mime }) : await draw(image, width, height, mime, 0.96)
    if (full.size > policy.originalMaxBytes)
      fail('size')
    return { image: full, width, height, preview }
  }
  finally { URL.revokeObjectURL(sourceUrl) }
}

export function browserPhotoSession(owner: string) {
  const generation = browserPhotoGeneration(owner)
  const sources = new Map<string, File>()
  const prepared = new Map<string, Awaited<ReturnType<typeof prepare>>>()
  const paths = new Map<string, string>()
  let selectionOrder = 0
  let disposed = false
  function check() {
    if (disposed || generation !== browserPhotoGeneration(owner))
      throw new DOMException('当前账号或编辑页面已变化', 'AbortError')
  }
  function previewPath(id: string, blob: Blob) {
    check()
    let path = paths.get(id)
    if (!path) {
      path = URL.createObjectURL(blob)
      paths.set(id, path)
    }
    return path
  }
  return {
    owner,
    async pick(count: number, original: boolean, signal: MediaAbortSignal, retry?: PhotoChoice[]): Promise<CommunityImageSelection> {
      check()
      let choices = retry
      if (!choices) {
        const files = await pickBrowserFiles(signal)
        if (files.length > count)
          throw Object.assign(new Error('已超过图片数量上限'), { code: 'MEDIA_IMAGE_LIMIT' })
        choices = files.map((file) => {
          const tempFilePath = clientRequestId()
          sources.set(tempFilePath, file)
          return { tempFilePath, size: file.size, selectionOrder: ++selectionOrder }
        })
      }
      const deferred = choices.slice(count)
      const result: CommunityImageSelection = { files: [], failed: deferred.length, rejected: deferred.map(photo => ({ photo, reason: 'process' })) }
      for (const choice of choices.slice(0, count)) {
        signal.throwIfAborted()
        check()
        try {
          const source = sources.get(choice.tempFilePath) ?? fail('read')
          const data = await prepare(source, original, signal)
          signal.throwIfAborted()
          check()
          const path = clientRequestId()
          prepared.set(path, data)
          result.files.push({ path, bytes: data.image.size, width: data.width, height: data.height, mime: data.image.type, compressedCopy: true, ...(data.preview && { originalAvailable: true }), choice, selectionOrder: choice.selectionOrder })
        }
        catch (error) {
          signal.throwIfAborted()
          check()
          result.failed++
          result.rejected!.push({ photo: choice, reason: (error as { reason?: Reason }).reason ?? 'process' })
        }
      }
      return result
    },
    async save(file: PickedMedia) {
      check()
      const data = prepared.get(file.path) ?? fail('read')
      const { id } = await persistBrowserPhoto(owner, generation, data.image, data.width, data.height, data.preview)
      if (disposed) {
        void cleanBrowserPhotos(owner, false, [id]).catch(() => {})
        check()
      }
      const choice = (file as { choice?: PhotoChoice }).choice
      if (choice)
        sources.delete(choice.tempFilePath)
      return { id, path: previewPath(id, data.preview ?? data.image) }
    },
    async path(id: string) {
      check()
      const result = await browserDraftPreview(id, owner, generation)
      return previewPath(id, result.blob)
    },
    item: (id: string) => browserPhotoItem(id, owner, generation),
    releaseCopy(path: string) { prepared.delete(path) },
    dropSources() { sources.clear() },
    release(ids: string[]) {
      for (const id of ids) {
        const path = paths.get(id)
        if (path)
          URL.revokeObjectURL(path)
        paths.delete(id)
      }
      void cleanBrowserPhotos(owner, false, ids).catch(() => {})
    },
    dispose() {
      disposed = true
      for (const path of paths.values()) URL.revokeObjectURL(path)
      paths.clear()
      prepared.clear()
      sources.clear()
    },
  }
}
