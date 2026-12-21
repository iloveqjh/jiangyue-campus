import type { createWeChatMediaFiles } from './media-files'
import type { MediaAbortSignal } from './media/cancellation'
import type { MediaDisplayScope } from './media/display-capability-cache'
import type { MediaUploadPolicy, MediaUploadPort, PickedMedia } from './media/upload'
import { MAX_POST_IMAGES } from '../utils/community'
import { weChatMediaFailure } from './media-files'
import { createMediaAbortController } from './media/cancellation'
import { readScopedDisplayCapabilities } from './media/display-capability-cache'
import { mergePhotoOrder, movePhotoTo, queuedPhotoKey, retainedPhotoKey } from './media/photo-order'
import { createMediaUploadQueue, waitForMediaRetry } from './media/upload'

export interface CommunityMediaCapabilities {
  upload: boolean
  access: boolean
  privateThumbnails?: true
  policy?: MediaUploadPolicy
}

export function readDisplayCapabilities(context: MediaDisplayScope, request: () => Promise<unknown>) {
  // These are capabilities, not image grants; each file still needs authorization.
  return readScopedDisplayCapabilities(context, request, envelope => parseCommunityMediaCapabilities(envelope).privateThumbnails === true)
}

function mediaError(code: string): never {
  throw Object.assign(new Error(code), { code })
}
export function parseCommunityMediaCapabilities(raw: unknown): CommunityMediaCapabilities {
  const envelope = raw as { ok?: unknown, data?: Record<string, unknown> } | null
  if (envelope?.ok !== true || !envelope.data || typeof envelope.data !== 'object' || Array.isArray(envelope.data))
    return { upload: false, access: false }
  const value = envelope.data
  const validPolicy = Number.isSafeInteger(value.maxImages) && (value.maxImages as number) > 0 && (value.maxImages as number) <= 10
    && Number.isSafeInteger(value.maxBytes) && (value.maxBytes as number) > 0
    && Array.isArray(value.mimes) && value.mimes.length > 0
    && value.mimes.every(mime => mime === 'image/jpeg' || mime === 'image/png')
  const upload = value.upload === true && validPolicy
  const access = value.access === true
  const maxImageEdge = value.maxImageEdge as number
  const maxImagePixels = value.maxImagePixels as number
  const dimensions = Number.isSafeInteger(maxImageEdge) && maxImageEdge > 0 && Number.isSafeInteger(maxImagePixels) && maxImagePixels > 0
  const maxBytes = value.maxBytes as number
  const uploadMaxBytes = value.uploadMaxBytes as number
  const copyMaxBytes = Number.isSafeInteger(uploadMaxBytes) && uploadMaxBytes > 0 ? Math.min(maxBytes, uploadMaxBytes) : maxBytes
  const originalMaxBytes = value.originalUploadMaxBytes as number
  const originalLimit = Number.isSafeInteger(originalMaxBytes) && originalMaxBytes > 0 && originalMaxBytes <= maxBytes
  return {
    upload,
    access,
    ...(access && value.thumbnailMode === 'private-derived' && { privateThumbnails: true as const }),
    ...(upload && { policy: { maxImages: Math.min(MAX_POST_IMAGES, value.maxImages as number), maxBytes: copyMaxBytes, mimes: [...value.mimes as string[]], ...(dimensions && { maxImageEdge, maxImagePixels }), ...(originalLimit && { originalMaxBytes }) } }),
  }
}

export { communityImageMime } from './media-files'
const MAX_COMMUNITY_COPY_BYTES = 1_000_000
const PHOTO_EDGE = 2048
const LONG_SCREENSHOT_EDGE = 3072

type ImageCopyFiles = Pick<ReturnType<typeof createWeChatMediaFiles>, 'measure' | 'compressedCopy' | 'remove'>
  & Partial<Pick<ReturnType<typeof createWeChatMediaFiles>, 'sourceCopy'>>
export interface PhotoChoice { tempFilePath: string, size?: number, selectionOrder?: number }
type ImageCopy = PickedMedia & { width: number, height: number }
type CommunityImage = ImageCopy & { previewCopy?: ImageCopy, choice?: PhotoChoice }
type PhotoFailureReason = 'read' | 'size' | 'format' | 'process'
interface RejectedPhoto { photo: PhotoChoice, reason: PhotoFailureReason }
export interface CommunityImageSelection { files: CommunityImage[], failed: number, reduced?: number, rejected?: RejectedPhoto[] }

function photoFailureReason(error: unknown): PhotoFailureReason {
  switch ((error as { code?: string } | null)?.code) {
    case 'MEDIA_FILE_UNAVAILABLE': return 'read'
    case 'MEDIA_IMAGE_DIMENSIONS':
    case 'MEDIA_IMAGE_TOO_LARGE': return 'size'
    case 'MEDIA_INVALID_IMAGE':
    case 'MEDIA_IMAGE_ORIENTATION': return 'format'
    default: return 'process'
  }
}

export function communityCopyPolicy(policy: MediaUploadPolicy): MediaUploadPolicy {
  return { ...policy, maxBytes: Math.min(policy.maxBytes, MAX_COMMUNITY_COPY_BYTES) }
}

export function communityCopyLimits({ maxImages, maxBytes }: MediaUploadPolicy) {
  const size = maxBytes === MAX_COMMUNITY_COPY_BYTES ? '1 MB' : `${maxBytes} 字节`
  return `最多 ${maxImages} 张，每张普通图最多 ${size}。`
}

type MeasuredPhoto = Awaited<ReturnType<ImageCopyFiles['measure']>>
type PreparedPhoto = Awaited<ReturnType<ImageCopyFiles['compressedCopy']>>
const standardEdge = (width: number, height: number) => Math.max(width, height) / Math.min(width, height) >= 2.5 ? LONG_SCREENSHOT_EDGE : PHOTO_EDGE
function asCopy(copy: PreparedPhoto, protectedPaths: ReadonlySet<string>, policy: MediaUploadPolicy, signal: MediaAbortSignal): ImageCopy {
  signal.throwIfAborted()
  const { tempFilePath: path, size: bytes, mime, width, height } = copy
  if (!path || protectedPaths.has(path))
    mediaError('MEDIA_IMAGE_PROCESS_FAILED')
  if (!policy.mimes.includes(mime))
    mediaError('MEDIA_INVALID_IMAGE')
  return { path, bytes, mime, width, height, compressedCopy: true }
}

async function prepareCommunityImage(files: ImageCopyFiles, photo: PhotoChoice, measured: MeasuredPhoto, policy: MediaUploadPolicy, protectedPaths: ReadonlySet<string>, signal: MediaAbortSignal, maxDisplayEdge?: number): Promise<ImageCopy> {
  if (!photo.tempFilePath)
    mediaError('MEDIA_INVALID_IMAGE')
  // The byte limit applies only to the generated copy. Source dimensions still
  // bound local decoding before compression.
  const { width, height, orientation } = measured
  const longSide = Math.max(width, height)
  const shortSide = Math.min(width, height)
  const aspect = longSide / shortSide
  const maxPixels = policy.maxImagePixels ?? Infinity
  const isLocalPreview = maxDisplayEdge !== undefined
  const minEdge = Math.min(longSide, Math.ceil((isLocalPreview ? 1 : 51) * aspect))
  let edge = Math.min(longSide, policy.maxImageEdge ?? Infinity, maxDisplayEdge ?? standardEdge(width, height), Math.floor(Math.sqrt(maxPixels * aspect)))
  if (shortSide < 51 || edge < minEdge || aspect >= 90)
    mediaError('MEDIA_IMAGE_DIMENSIONS')
  // The ordinary picker already supplies a compressed image. Keep it if
  // the app can safely remove its metadata without another encoding pass.
  if (orientation === 'up' && edge === longSide) {
    const ready = await files.sourceCopy?.(photo.tempFilePath, width, height, signal, policy.maxBytes)
    if (ready && !protectedPaths.has(ready.tempFilePath)) {
      if (!signal.aborted && policy.mimes.includes(ready.mime))
        return asCopy(ready, protectedPaths, policy, signal)
      files.remove(ready.tempFilePath)
    }
  }
  for (const quality of [84, 76, 70]) {
    signal.throwIfAborted()
    const copy = await files.compressedCopy(photo.tempFilePath, edge, width, height, signal, quality, protectedPaths, orientation, policy.maxBytes)
    const path = copy.tempFilePath
    // Chooser paths are local inputs only, even when the platform reuses one.
    if (!path || protectedPaths.has(path))
      mediaError('MEDIA_IMAGE_PROCESS_FAILED')
    let keep = false
    try {
      signal.throwIfAborted()
      if (copy.size > policy.maxBytes) {
        // When only slightly over budget, first preserve text resolution and
        // reduce quality. Otherwise estimate the remaining pixel area from
        // the actual encoded byte count. Each retry starts from the input.
        if (quality !== 84 || copy.size > policy.maxBytes * 1.25)
          edge = Math.max(minEdge, Math.floor(edge * Math.sqrt(policy.maxBytes / copy.size) * 0.88))
        continue
      }
      const shortSide = Math.min(copy.width, copy.height)
      if (shortSide < 1 || (!isLocalPreview && (shortSide < 51 || Math.max(copy.width, copy.height) / shortSide >= 90))
        || copy.width * copy.height > maxPixels) {
        mediaError('MEDIA_IMAGE_DIMENSIONS')
      }
      const result = asCopy(copy, protectedPaths, policy, signal)
      keep = true
      return result
    }
    finally {
      if (!keep)
        files.remove(path)
    }
  }
  mediaError('MEDIA_IMAGE_TOO_LARGE')
}

async function prepareOriginal(files: ImageCopyFiles, photo: PhotoChoice, { width, height, orientation }: MeasuredPhoto, policy: MediaUploadPolicy, protectedPaths: ReadonlySet<string>, signal: MediaAbortSignal): Promise<ImageCopy> {
  const edge = Math.max(width, height)
  const shortSide = Math.min(width, height)
  const byteLimit = policy.originalMaxBytes
  if (!byteLimit || shortSide < 51 || edge / shortSide >= 90 || edge > Math.min(policy.maxImageEdge ?? Infinity, 24_000)
    || width * height > Math.min(policy.maxImagePixels ?? Infinity, 24_000_000)) {
    mediaError('MEDIA_IMAGE_DIMENSIONS')
  }
  const intact = orientation === 'up' ? await files.sourceCopy?.(photo.tempFilePath, width, height, signal, byteLimit) : undefined
  const copy = intact ?? await files.compressedCopy(photo.tempFilePath, edge, width, height, signal, 100, protectedPaths, orientation, byteLimit, true)
  let keep = false
  try {
    const result = asCopy(copy, protectedPaths, policy, signal)
    if (copy.size > byteLimit || Math.max(copy.width, copy.height) !== edge || Math.min(copy.width, copy.height) !== shortSide)
      mediaError('MEDIA_IMAGE_DIMENSIONS')
    keep = true
    return result
  }
  finally {
    if (!keep && !protectedPaths.has(copy.tempFilePath))
      files.remove(copy.tempFilePath)
  }
}

export async function pickCommunityCopies(files: ImageCopyFiles, policy: MediaUploadPolicy, signal: MediaAbortSignal, count: number, choose: (count: number) => Promise<PhotoChoice[]>, options?: { localPreview: boolean, confirmReduction?: () => Promise<boolean> }): Promise<CommunityImageSelection> {
  signal.throwIfAborted()
  if (!Number.isSafeInteger(count) || count < 1)
    mediaError('MEDIA_IMAGE_LIMIT')
  const limit = Math.min(MAX_POST_IMAGES, count, policy.maxImages)
  const selected = await choose(limit)
  signal.throwIfAborted()
  const protectedPaths = new Set(selected.map(photo => photo.tempFilePath))
  const result: CommunityImage[] = []
  const rejected: RejectedPhoto[] = []
  let reduced = 0
  let useSmallerCopy: boolean | undefined
  try {
    for (const photo of selected.slice(0, limit)) {
      try {
        const measured = await files.measure(photo.tempFilePath, signal).catch(async (error: unknown) => {
          if ((error as { code?: string } | null)?.code !== 'MEDIA_FILE_UNAVAILABLE')
            throw error
          // Try the selected temporary path again if it is not readable yet.
          await waitForMediaRetry(250, signal)
          return files.measure(photo.tempFilePath, signal)
        })
        const { width, height } = measured
        const exceedsRegularDimensions = Math.max(width, height) > standardEdge(width, height)
        // WeChat returns the selected file but no original-checkbox state.
        // A separate full-size version is useful only if the selected file
        // would otherwise be reduced by our regular preview limits.
        const preserveLargerFile = !!policy.originalMaxBytes && (exceedsRegularDimensions || (photo.size ?? 0) > policy.maxBytes)
        let copy: CommunityImage | undefined
        if (preserveLargerFile) {
          try {
            copy = await prepareOriginal(files, photo, measured, policy, protectedPaths, signal)
            if (exceedsRegularDimensions || copy.bytes > policy.maxBytes)
              copy.originalAvailable = true
            if (copy.originalAvailable && options?.localPreview) {
              protectedPaths.add(copy.path)
              const previewCopy = await prepareCommunityImage(files, { tempFilePath: copy.path }, { width: copy.width, height: copy.height, orientation: 'up' }, policy, protectedPaths, signal, 1280)
              copy.previewCopy = previewCopy
              protectedPaths.add(previewCopy.path)
            }
          }
          catch {
            if (copy) {
              protectedPaths.delete(copy.path)
              files.remove(copy.path)
            }
            copy = undefined
            signal.throwIfAborted()
          }
        }
        const willReduce = preserveLargerFile && !copy
        if (willReduce && options?.confirmReduction) {
          useSmallerCopy ??= await options.confirmReduction()
          signal.throwIfAborted()
          if (!useSmallerCopy)
            mediaError('MEDIA_IMAGE_TOO_LARGE')
        }
        copy ??= await prepareCommunityImage(files, photo, measured, policy, protectedPaths, signal)
        if (willReduce)
          reduced++
        protectedPaths.add(copy.path)
        if (photo.selectionOrder !== undefined) {
          copy.selectionOrder = photo.selectionOrder
          if (options?.localPreview)
            copy.choice = photo
        }
        result.push(copy)
      }
      catch (error) {
        signal.throwIfAborted()
        rejected.push({ photo, reason: photoFailureReason(error) })
      }
    }
    signal.throwIfAborted()
    return {
      files: result,
      failed: rejected.length + Math.max(0, selected.length - limit),
      ...(reduced > 0 && { reduced }),
      ...(rejected.length > 0 && { rejected }),
    }
  }
  catch (error) {
    for (const copy of result) {
      files.remove(copy.path)
      if (copy.previewCopy)
        files.remove(copy.previewCopy.path)
    }
    throw error
  }
}

export function mediaPickerNotice(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'MEDIA_IMAGE_LIMIT')
    return '已达到图片张数上限，移除一张后可继续添加。'
  if (code === 'MEDIA_INVALID_IMAGE')
    return '无法识别这张图片，请换一张 JPEG 或 PNG。'
  if (code === 'MEDIA_IMAGE_PROCESS_FAILED')
    return '手机暂时无法处理这张照片，请重新选图。'
  if (code === 'MEDIA_IMAGE_DIMENSIONS')
    return '照片尺寸或大小超过限制，可以换一张较小的图片。'
  switch (weChatMediaFailure(error)) {
    case 'cancelled': return ''
    case 'undeclared': return '当前版本的选图权限暂不可用，仍可发布文字。'
    case 'privacy': return '添加图片需要同意小程序隐私保护指引，仍可发布文字。'
    case 'permission': return '无法访问相册或相机，请检查权限后重试。'
    default: return '无法读取选中的图片，请重新选择。'
  }
}

const validIds = (ids: readonly string[]) => ids.every(id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)) && new Set(ids).size === ids.length
export function createCommunityMediaDraft(port: MediaUploadPort, policy: MediaUploadPolicy, retainedIds: readonly string[], requestId: () => string) {
  if (!validIds(retainedIds) || retainedIds.length > policy.maxImages)
    mediaError('MEDIA_INVALID_ATTACHMENTS')
  const original = [...retainedIds]
  let retained = [...retainedIds]
  let photoOrder: string[] = []
  let committed = false
  let savedOnDispose: readonly string[] = []
  let disposed = false
  const controller = createMediaAbortController()
  const queue = createMediaUploadQueue({ ...port, cancel: id => committed || (disposed && savedOnDispose.includes(id)) ? Promise.resolve() : port.cancel(id) }, policy, requestId)
  const current = () => {
    if (disposed)
      mediaError('MEDIA_UNAVAILABLE')
  }
  function removeRetained(id: string) {
    current()
    retained = retained.filter(value => value !== id)
  }
  function restoreRetained(id: string) {
    current()
    if (original.includes(id))
      retained = original.filter(value => value === id || retained.includes(value))
  }
  function fullPhotoOrder(rows: ReturnType<typeof queue.snapshot>) {
    return mergePhotoOrder(photoOrder, [...original.map(retainedPhotoKey), ...rows.map(row => queuedPhotoKey(row.id))])
  }
  function orderedPhotos(rows = queue.snapshot()) {
    const removed = new Set(original.filter(id => !retained.includes(id)).map(retainedPhotoKey))
    return fullPhotoOrder(rows).filter(key => !removed.has(key))
  }
  function movePhoto(from: string, to: string) {
    current()
    const rows = queue.snapshot()
    const visible = orderedPhotos(rows)
    const next = movePhotoTo(visible, from, to)
    if (!next)
      return false
    const visibleKeys = new Set(visible)
    let index = 0
    // Preserve the vacant slots of retained photos that can still be restored.
    photoOrder = fullPhotoOrder(rows).map(key => visibleKeys.has(key) ? next[index++]! : key)
    return true
  }
  function draftPhotos(rows = queue.snapshot()) {
    const ids = new Map(retained.map(id => [retainedPhotoKey(id), id]))
    for (const row of rows) {
      const id = queue.draftAssetId(row.id)
      if (id)
        ids.set(queuedPhotoKey(row.id), id)
    }
    return orderedPhotos(rows).flatMap(key => ids.has(key) ? [ids.get(key)!] : [])
  }
  async function submission(): Promise<string[] | undefined> {
    current()
    const fresh = queue.submission()
    const rows = queue.snapshot()
    const ids = new Map(retained.map(id => [retainedPhotoKey(id), id]))
    rows.forEach((row, index) => ids.set(queuedPhotoKey(row.id), fresh[index]!))
    const combined = orderedPhotos(rows).map(key => ids.get(key)!)
    if (!validIds(combined) || combined.length > policy.maxImages)
      mediaError('MEDIA_INVALID_ATTACHMENTS')
    for (let offset = 0; offset < retained.length; offset += 3) {
      const statuses = await Promise.all(retained.slice(offset, offset + 3).map(id => port.status(id, controller.signal)))
      current()
      if (statuses.some(result => result.state === 'pending_review'))
        mediaError('MEDIA_REVIEW_PENDING')
      if (statuses.some(result => !['ready', 'attached'].includes(result.state)))
        mediaError('MEDIA_UNAVAILABLE')
    }
    const unchanged = combined.length === original.length && combined.every((id, index) => id === original[index])
    return unchanged ? undefined : combined
  }
  async function textOnly(confirm: () => Promise<boolean>) {
    current()
    if (!queue.snapshot().length || !await confirm())
      return false
    current()
    await Promise.all(queue.snapshot().map(row => queue.remove(row.id)))
    current()
    return true
  }
  function dispose(saved: readonly string[] = []) {
    if (disposed)
      return
    savedOnDispose = saved
    disposed = true
    controller.abort()
    if (!committed)
      void Promise.all(queue.snapshot().map(row => queue.remove(row.id))).catch(() => {})
    queue.dispose()
  }
  function acceptCommit() {
    committed = true
    dispose()
  }
  return { queue, retained: () => [...retained], removeRetained, restoreRetained, orderedPhotos, movePhoto, draftPhotos, submission, textOnly, dispose, committed: acceptCommit }
}
