import type { MediaAbortSignal } from '../../services/media/cancellation'
import type { PickedMedia } from '../../services/media/upload'
import type { MediaAccessRequest, MediaReadPort } from '../../services/media/view'
import type { CommunitySnapshot } from '../../types/community'
import { COMMUNITY_USERS } from '../../data/community'
import { saveWeChatAlbumPhoto } from '../../services/media-files'
import { MAX_POST_IMAGES, OPEN_POST_TYPES, parseCommunitySnapshot } from '../../utils/community'
import { clientRequestId, CommunityApiError } from './contract'
import { postDraftKey } from './post-draft'

export const COMMUNITY_STORAGE_KEY = 'nanyue:community:v1'
export const LOCAL_ACCOUNT_STATE_KEY = 'nanyue:community:local-account:v1'
export const localPhotoPolicy = { maxImages: MAX_POST_IMAGES, maxBytes: 1_000_000, originalMaxBytes: 5_000_000, maxImageEdge: 6000, maxImagePixels: 24_000_000, mimes: ['image/jpeg', 'image/png'] }
const photoId = /^lp_([a-z0-9]+)_(\d+)_(\d+)_(\d+)_(\d+)_([jp])_(?:o(\d+)([jp])_)?([a-z0-9-]+)$/
const activeCopies = new Set<string>()

function unavailable(): never {
  throw new CommunityApiError('FORBIDDEN', '这张本机图片已不可用，请移除后重新选择。')
}
export function storedSnapshot(raw: unknown = uni.getStorageSync(COMMUNITY_STORAGE_KEY)): CommunitySnapshot {
  if (raw == null || raw === '')
    return { version: 1, currentUserId: 'me', posts: [], comments: [] }
  return parseCommunitySnapshot(raw) ?? unavailable()
}
function directory(owner: string) {
  if (!COMMUNITY_USERS.some(user => user.id === owner))
    unavailable()
  return `${wx.env.USER_DATA_PATH}/jy-wall-images-${owner}`
}
function metadata(id: string, owner: string, generation?: number) {
  const match = typeof id === 'string' && photoId.exec(id)
  if (!match || match[1] !== owner || (generation !== undefined && Number(match[2]) !== generation))
    unavailable()
  const width = Number(match[3])
  const height = Number(match[4])
  const bytes = Number(match[5])
  const originalAvailable = match[7] !== undefined
  const previewBytes = Number(match[7])
  if (bytes < 3 || bytes > (originalAvailable ? localPhotoPolicy.originalMaxBytes : localPhotoPolicy.maxBytes)
    || Math.min(width, height) < 1 || Math.max(width, height) > localPhotoPolicy.maxImageEdge || width * height > localPhotoPolicy.maxImagePixels
    || (originalAvailable && (previewBytes < 3 || previewBytes > localPhotoPolicy.maxBytes))) {
    unavailable()
  }
  const png = match[6] === 'p'
  const base = `${directory(owner)}/${id}`
  const previewPng = match[8] === 'p'
  const preview = originalAvailable ? { path: `${base}.preview.${previewPng ? 'png' : 'jpg'}`, bytes: previewBytes, png: previewPng } : undefined
  return { item: { id, width, height, mime: png ? 'image/png' : 'image/jpeg', ...(originalAvailable && { originalAvailable: true as const }) }, source: { path: `${base}.${png ? 'png' : 'jpg'}`, bytes, png }, preview }
}
export function activeGeneration(owner: string, snapshot: CommunitySnapshot) {
  const account = uni.getStorageSync(LOCAL_ACCOUNT_STATE_KEY)
  if (account?.status === 'deleting')
    throw new CommunityApiError('ACCOUNT_DELETING', '本机社区数据正在删除。')
  if (snapshot.currentUserId !== owner || (account && (account.status !== 'active' || !Number.isSafeInteger(account.generation ?? 0))))
    throw new CommunityApiError('ACCOUNT_REQUIRED', '当前账号无法查看这张本机图片。')
  return Number(account?.generation ?? 0)
}
export function checkPhotoGeneration(owner: string, generation: number, snapshot = storedSnapshot()) {
  if (activeGeneration(owner, snapshot) !== generation)
    throw new CommunityApiError('ACCOUNT_REQUIRED', '本机账号已变化，请重新打开帖子。')
}
export function readableLocalPhoto(owner: string, generation: number, { postId, assetId }: MediaAccessRequest, snapshot = storedSnapshot()) {
  checkPhotoGeneration(owner, generation, snapshot)
  const post = snapshot.posts.find(entry => entry.id === postId)
  if (snapshot.removedPosts?.[postId] === 'deleted')
    throw new CommunityApiError('POST_DELETED', '这条帖子已被作者删除。')
  if (snapshot.removedPosts?.[postId] === 'hidden' || !post || post.authorId !== owner)
    throw new CommunityApiError('POST_HIDDEN', '这条帖子当前不可查看。')
  return post.media?.find(item => item.id === assetId) ?? unavailable()
}
function verifyPhoto({ path, bytes, png }: { path: string, bytes: number, png: boolean }) {
  try {
    const fs = wx.getFileSystemManager()
    const stat = fs.statSync(path, false) as WechatMiniprogram.Stats
    if (stat.isFile() && stat.size === bytes) {
      const header = new Uint8Array(fs.readFileSync(path, undefined, 0, Math.min(8, bytes)) as ArrayBuffer)
      const signature = png ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255]
      if (signature.every((byte, index) => header[index] === byte))
        return
    }
  }
  catch { /* A missing local copy can still have a readable sibling. */ }
  throw new CommunityApiError('INVALID_INPUT', '这张本机图片已不可用，请移除后重新选择。')
}
function verifiedCopies(id: string, owner: string, generation: number) {
  const photo = metadata(id, owner, generation)
  verifyPhoto(photo.source)
  if (photo.preview)
    verifyPhoto(photo.preview)
  return photo
}
export function localPhotoItem(id: string, owner: string, generation: number) {
  return verifiedCopies(id, owner, generation).item
}
function verifiedPath(id: string, owner: string, generation: number, variant: MediaAccessRequest['variant'], allowOriginal: boolean) {
  const photo = metadata(id, owner, generation)
  // Older single-copy files use the same compressed bytes for every variant.
  if (variant === 'original' && photo.preview && !allowOriginal)
    unavailable()
  const copy = variant === 'original' ? photo.source : photo.preview ?? photo.source
  verifyPhoto(copy)
  return copy.path
}
function exists(fs: WechatMiniprogram.FileSystemManager, path: string) {
  try {
    fs.accessSync(path)
    return true
  }
  catch (error) {
    const detail = error as { errMsg?: string, message?: string, code?: string }
    if (detail.code === 'ENOENT' || /no such file|not exist|不存在/i.test(detail.errMsg ?? detail.message ?? ''))
      return false
    throw error
  }
}
export function referencedPhotoIds(owner: string) {
  const keep = new Set<string>()
  const snapshot = storedSnapshot()
  const posts = [...snapshot.posts, ...Object.values(snapshot.trashedPosts ?? {}).map(entry => entry.post)]
  for (const post of posts) {
    for (const item of post.media ?? []) keep.add(item.id)
  }
  for (const channel of [undefined, ...OPEN_POST_TYPES]) {
    const draft = uni.getStorageSync(postDraftKey('local', '', owner, channel))
    for (const id of draft?.input?.mediaAssetIds ?? []) keep.add(id)
  }
  return keep
}
// Only files in this feature's directory can be removed, including after an interrupted edit.
export function cleanLocalPhotos(owner: string, eraseAccount = false) {
  if (typeof wx === 'undefined' || !wx.env?.USER_DATA_PATH || !wx.getFileSystemManager)
    return
  const fs = wx.getFileSystemManager()
  const dir = directory(owner)
  if (!exists(fs, dir))
    return
  const keep = eraseAccount ? new Set<string>() : referencedPhotoIds(owner)
  for (const file of fs.readdirSync(dir)) {
    const id = file.replace(/(?:\.preview)?\.(jpg|png)$/, '')
    if (photoId.exec(id)?.[1] !== owner || (!eraseAccount && (keep.has(id) || activeCopies.has(id))))
      continue
    const { source, preview } = metadata(id, owner)
    const path = `${dir}/${file}`
    if (path === source.path || path === preview?.path)
      fs.unlinkSync(path)
  }
}
export function releaseLocalPhotos(owner: string, ids: string[] = []) {
  for (const id of ids) activeCopies.delete(id)
  // A committed post must stay successful if a later cleanup needs to retry.
  try {
    cleanLocalPhotos(owner)
  }
  catch { /* Retry at the next editor session. Account deletion calls the strict cleanup. */ }
}
export function localPhotoSession(owner: string) {
  const generation = activeGeneration(owner, storedSnapshot())
  function check() {
    checkPhotoGeneration(owner, generation)
  }
  function path(id: string, variant: MediaAccessRequest['variant'] = 'preview') {
    check()
    // Editing retains the entire attachment, unlike reading one gallery variant.
    const photo = verifiedCopies(id, owner, generation)
    return variant === 'original' ? photo.source.path : photo.preview?.path ?? photo.source.path
  }
  function save(file: PickedMedia, width: number, height: number, previewCopy?: PickedMedia) {
    check()
    if (file.compressedCopy !== true || !localPhotoPolicy.mimes.includes(file.mime))
      unavailable()
    if (Boolean(file.originalAvailable) !== Boolean(previewCopy)
      || (previewCopy && (previewCopy.compressedCopy !== true || !localPhotoPolicy.mimes.includes(previewCopy.mime)))) {
      unavailable()
    }
    const previewId = previewCopy ? `o${previewCopy.bytes}${previewCopy.mime === 'image/png' ? 'p' : 'j'}_` : ''
    const id = `lp_${owner}_${generation}_${width}_${height}_${file.bytes}_${file.mime === 'image/png' ? 'p' : 'j'}_${previewId}${clientRequestId()}`
    const photo = metadata(id, owner, generation)
    const dest = photo.source.path
    const dir = directory(owner)
    const fs = wx.getFileSystemManager()
    if (exists(fs, dest) || (photo.preview && exists(fs, photo.preview.path)))
      unavailable()
    try {
      if (!exists(fs, dir))
        fs.mkdirSync(dir, true)
      fs.copyFileSync(file.path, dest)
      if (photo.preview && previewCopy)
        fs.copyFileSync(previewCopy.path, photo.preview.path)
    }
    catch {
      releaseLocalPhotos(owner)
      throw new Error('图片未能保存到本机，请检查小程序存储空间后重新选图。')
    }
    activeCopies.add(id)
    try {
      localPhotoItem(id, owner, generation)
      return { id, path: photo.preview?.path ?? dest }
    }
    catch (error) {
      releaseLocalPhotos(owner, [id])
      throw error
    }
  }
  return { owner, path, save }
}
export function localPhotoReadPort(owner: string): MediaReadPort {
  const generation = activeGeneration(owner, storedSnapshot())
  const grants = new Map<string, MediaAccessRequest>()
  function readable(input: MediaAccessRequest, snapshot = storedSnapshot()) {
    const item = readableLocalPhoto(owner, generation, input, snapshot)
    return verifiedPath(input.assetId, owner, generation, input.variant, item.originalAvailable === true)
  }
  // Share only synchronous work within a wave of thumbnails. Never carry a
  // snapshot across resolve → download or into a later save.
  const pending: Array<{ check: (wall: CommunitySnapshot) => void, reject: (error: unknown) => void }> = []
  function flush() {
    const batch = pending.splice(0)
    try {
      const wall = storedSnapshot()
      for (const job of batch)
        job.check(wall)
    }
    catch (error) {
      for (const job of batch)
        job.reject(error)
    }
  }
  function read(input: MediaAccessRequest, signal: MediaAbortSignal) {
    return new Promise<string>((resolve, reject) => {
      pending.push({
        check(wall) {
          try {
            signal.throwIfAborted()
            resolve(readable(input, wall))
          }
          catch (error) { reject(error) }
        },
        reject,
      })
      if (pending.length === 1)
        void Promise.resolve().then(flush)
    })
  }
  return {
    async resolve(input, signal) {
      signal.throwIfAborted()
      const grant = { ...input }
      const locator = await read(grant, signal)
      grants.set(locator, grant)
      return { locator }
    },
    async download(locator, signal) {
      signal.throwIfAborted()
      const grant = grants.get(locator)
      return grant ? read(grant, signal) : unavailable()
    },
    release() { /* Published copies remain on disk between page visits. */ },
    async saveToAlbum(path, signal) {
      const grant = grants.get(path)
      if (!grant)
        unavailable()
      const filePath = readable(grant)
      await saveWeChatAlbumPhoto(filePath, signal)
    },
  }
}
