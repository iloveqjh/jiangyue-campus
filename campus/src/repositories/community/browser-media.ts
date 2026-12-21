import type { MediaAccessRequest, MediaReadPort, PostMediaItem } from '../../services/media/view'
import { clientRequestId, CommunityApiError } from './contract'
import { activeGeneration, checkPhotoGeneration, COMMUNITY_STORAGE_KEY, localPhotoPolicy, readableLocalPhoto, referencedPhotoIds, storedSnapshot } from './local-media'

export function canUseBrowserPhotos() {
  // #ifdef H5
  return typeof window !== 'undefined' && typeof document !== 'undefined'
    && typeof indexedDB !== 'undefined' && typeof URL.createObjectURL === 'function'
    && !(typeof wx !== 'undefined' && wx.env?.USER_DATA_PATH && wx.getFileSystemManager)
  // #endif
  // #ifndef H5
  return false
  // #endif
}

interface StoredPhoto extends PostMediaItem {
  owner: string
  generation: number
  createdAt: number
  image: Blob
  preview?: Blob
}

const storeName = 'photos'
let opening: Promise<IDBDatabase> | undefined
const activeCopies = new Set<string>()

function unavailable(): never {
  throw new CommunityApiError('FORBIDDEN', '这张本机图片已不可用，请移除后重新选择。')
}

function openDatabase() {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('jiangyue-community-photos-v1', 1)
      request.onupgradeneeded = () => {
        request.result.createObjectStore(storeName, { keyPath: 'id' }).createIndex('owner', 'owner')
      }
      request.onsuccess = () => {
        const database = request.result
        database.onversionchange = () => {
          database.close()
          opening = undefined
        }
        resolve(database)
      }
      request.onerror = () => {
        opening = undefined
        reject(request.error)
      }
    })
  }
  return opening
}

async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>) {
  const database = await openDatabase()
  return new Promise<T>((resolve, reject) => {
    const transaction = database.transaction(storeName, mode)
    const request = work(transaction.objectStore(storeName))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onabort = () => reject(transaction.error ?? new Error('浏览器未能保存图片，请检查可用空间。'))
    transaction.onerror = () => reject(transaction.error ?? request.error)
  })
}

export function browserPhotoGeneration(owner: string) {
  return activeGeneration(owner, storedSnapshot())
}

function validContents({ image, preview, mime, width, height, originalAvailable }: StoredPhoto) {
  const policy = localPhotoPolicy
  return image instanceof Blob && image.type === mime && policy.mimes.includes(mime)
    && image.size >= 3 && image.size <= (preview ? policy.originalMaxBytes : policy.maxBytes)
    && Boolean(preview) === Boolean(originalAvailable)
    && (!preview || (preview instanceof Blob && policy.mimes.includes(preview.type) && preview.size >= 3 && preview.size <= policy.maxBytes))
    && Number.isInteger(width) && Number.isInteger(height) && Math.min(width, height) > 0
    && Math.max(width, height) <= policy.maxImageEdge && width * height <= policy.maxImagePixels
}
async function verifySignature(image: Blob) {
  const header = new Uint8Array(await image.slice(0, 8).arrayBuffer())
  const signature = image.type === 'image/png' ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255]
  if (!signature.every((byte, index) => header[index] === byte))
    unavailable()
}
async function readPhoto(owner: string, generation: number, id: string): Promise<StoredPhoto> {
  const record: StoredPhoto | undefined = await transact('readonly', store => store.get(id))
  if (!record || record.id !== id || record.owner !== owner || record.generation !== generation || !validContents(record))
    unavailable()
  return record
}
async function recordFor(owner: string, generation: number, id: string) {
  checkPhotoGeneration(owner, generation)
  const record = await readPhoto(owner, generation, id)
  checkPhotoGeneration(owner, generation)
  return record
}
function itemOf({ id, width, height, mime, originalAvailable }: StoredPhoto): PostMediaItem {
  return { id, width, height, mime, ...(originalAvailable && { originalAvailable }) }
}
export async function browserPhotoItem(id: string, owner: string, generation: number) {
  return itemOf(await recordFor(owner, generation, id))
}

export async function persistBrowserPhoto(owner: string, generation: number, image: Blob, width: number, height: number, preview?: Blob) {
  checkPhotoGeneration(owner, generation)
  const item: StoredPhoto = {
    id: `lp_${owner}_${generation}_web_${clientRequestId()}`,
    owner,
    generation,
    createdAt: Date.now(),
    image,
    width,
    height,
    mime: image.type,
    ...(preview && { preview, originalAvailable: true }),
  }
  if (!validContents(item))
    unavailable()
  await verifySignature(image)
  if (preview)
    await verifySignature(preview)
  checkPhotoGeneration(owner, generation)
  activeCopies.add(item.id)
  try {
    await transact('readwrite', store => store.add(item))
    checkPhotoGeneration(owner, generation)
    return itemOf(item)
  }
  catch (error) {
    activeCopies.delete(item.id)
    void cleanBrowserPhotos(owner, false, [item.id]).catch(() => {})
    throw error
  }
}

export async function browserDraftPreview(id: string, owner: string, generation: number) {
  const record = await recordFor(owner, generation, id)
  return { item: itemOf(record), blob: record.preview ?? record.image }
}

// Compare the *entire* current storage value, even after an IndexedDB read.
// Only parsing and validation are shared. Account and attachment checks still
// run on every access. Discard the large value shortly after the gallery opens.
let recentWall: { encoded: string, snapshot: ReturnType<typeof storedSnapshot> } | undefined
let releaseWall: ReturnType<typeof setTimeout> | undefined
function forgetWall() {
  recentWall = undefined
  clearTimeout(releaseWall)
  releaseWall = undefined
}
function readGalleryWall() {
  if (typeof window === 'undefined')
    return storedSnapshot()
  const encoded = window.localStorage.getItem(COMMUNITY_STORAGE_KEY)
  if (recentWall && recentWall.encoded === encoded)
    return recentWall.snapshot
  forgetWall()
  const raw: unknown = uni.getStorageSync(COMMUNITY_STORAGE_KEY)
  const snapshot = storedSnapshot(raw)
  // Unknown uni storage formats and concurrent writes use the uncached path.
  if (encoded && encoded === JSON.stringify({ type: 'object', data: raw })) {
    recentWall = { encoded, snapshot }
    releaseWall = setTimeout(forgetWall, 1000)
  }
  return snapshot
}

export async function cleanBrowserPhotos(owner: string, eraseAccount = false, released: string[] = [], beforeGeneration = Infinity) {
  forgetWall()
  for (const id of released) activeCopies.delete(id)
  const database = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite')
    const keep = eraseAccount ? new Set<string>() : referencedPhotoIds(owner)
    const request = transaction.objectStore(storeName).index('owner').openCursor(IDBKeyRange.only(owner))
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('清理浏览器图片失败。'))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor)
        return
      const item = cursor.value as StoredPhoto
      // A different open tab may have saved the bytes and not its draft yet.
      const expired = Date.now() - item.createdAt > 86400000
      if ((eraseAccount && item.generation < beforeGeneration) || (!eraseAccount && (expired || released.includes(item.id)) && !activeCopies.has(item.id) && !keep.has(item.id))) {
        cursor.delete()
        activeCopies.delete(item.id)
      }
      cursor.continue()
    }
  })
}

export function browserPhotoReadPort(owner: string): MediaReadPort {
  const generation = activeGeneration(owner, readGalleryWall())
  const grants = new Map<string, MediaAccessRequest>()
  const downloads = new Map<string, { grant: MediaAccessRequest, mime: string }>()
  function assertReadable(input: MediaAccessRequest) {
    const item = readableLocalPhoto(owner, generation, input, readGalleryWall())
    if (input.variant === 'original' && !item.originalAvailable)
      unavailable()
  }
  return {
    async resolve(input, signal) {
      signal.throwIfAborted()
      assertReadable(input)
      const locator = JSON.stringify([input.postId, input.assetId, input.variant])
      grants.set(locator, { ...input })
      return { locator }
    },
    async download(locator, signal) {
      signal.throwIfAborted()
      const grant = grants.get(locator) ?? unavailable()
      assertReadable(grant)
      // Both readability checks already verify the current account generation.
      // Avoid parsing the entire local wall twice more for every image.
      const record = await readPhoto(owner, generation, grant.assetId)
      signal.throwIfAborted()
      assertReadable(grant)
      const blob = grant.variant === 'original' ? record.image : record.preview ?? record.image
      const path = URL.createObjectURL(blob)
      downloads.set(path, { grant, mime: blob.type })
      return path
    },
    release(path) {
      if (downloads.delete(path))
        URL.revokeObjectURL(path)
    },
    async saveToAlbum(path, signal) {
      signal.throwIfAborted()
      const item = downloads.get(path) ?? unavailable()
      assertReadable(item.grant)
      const link = document.createElement('a')
      link.download = `校园照片-${item.grant.assetId}${item.mime === 'image/png' ? '.png' : '.jpg'}`
      link.href = path
      document.body.appendChild(link)
      try {
        link.click()
      }
      finally { link.remove() }
    },
  }
}
