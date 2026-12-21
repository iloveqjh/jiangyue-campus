import { isPlacePhotoThumbnail, placePhotoPreviewLimit } from '../../repositories/materials/place-photo-format.mjs'

export { isPlacePhotoThumbnail, materialPlacePhotoLimit, placePhotoPreviewLimit, placePhotoThumbnailBytes } from '../../repositories/materials/place-photo-format.mjs'
export const placePhotoThumbnailEdge = 480

function localPhoto(path: unknown, wechat: boolean): path is string {
  if (typeof path !== 'string')
    return false
  if (wechat)
    return /^(?:wxfile:\/\/|https?:\/\/tmp\/)\S+$/u.test(path)
  return /^blob:(?:https?:\/\/[^/\s]+\/|null\/)\S+$/u.test(path)
}

export function placePhotoPreviewPaths(value: unknown, wechat: boolean, limit = placePhotoPreviewLimit): string[] {
  const candidates = Array.isArray(value) ? value : [value]
  return [...new Set(candidates.filter(path => localPhoto(path, wechat)))].slice(0, Math.max(0, limit))
}

export function updatePlacePhotoPreview(current: readonly string[], selection: unknown, wechat: boolean, limit = placePhotoPreviewLimit): string[] {
  return placePhotoPreviewPaths([...current, ...placePhotoPreviewPaths(selection, wechat, Infinity)], wechat, limit)
}

type WorkshopActor = 'student-a' | 'student-b' | 'maintainer'
type Owner = Exclude<WorkshopActor, 'maintainer'>
interface PhotoRecord { id: string, owner: Owner, expiresAt: number, photos: string[] }
interface PhotoStorePort {
  enabled: boolean
  actor: () => WorkshopActor
  owner: (id: string) => Owner | undefined
  read: () => unknown
  write: (records: PhotoRecord[]) => void
  now?: () => number
}

const storageBudget = 800 * 1024
const maxRecords = 8
const retentionMs = 24 * 60 * 60 * 1000
const proposalId = /^proposal_\d{13}_[a-z0-9]{1,10}$/u

function isStoredPhotoRecord(row: unknown, now: number): row is PhotoRecord {
  if (!row || typeof row !== 'object')
    return false
  const photo = row as Partial<PhotoRecord>
  return typeof photo.id === 'string' && proposalId.test(photo.id)
    && (photo.owner === 'student-a' || photo.owner === 'student-b')
    && Number.isFinite(photo.expiresAt) && (photo.expiresAt ?? 0) > now && (photo.expiresAt ?? 0) <= now + retentionMs
    && Array.isArray(photo.photos) && photo.photos.length > 0 && photo.photos.length <= placePhotoPreviewLimit
    && photo.photos.every(isPlacePhotoThumbnail)
}

export function createPlacePhotoWorkshopStore(port: PhotoStorePort) {
  const now = port.now ?? Date.now
  const clearMessage = '校园投稿已提交，照片未能保存在这台设备。'
  function get() {
    const raw = port.read()
    if (!Array.isArray(raw))
      return [] as PhotoRecord[]
    const time = now()
    const records = raw.filter(row => isStoredPhotoRecord(row, time))
    if (raw.length !== records.length)
      port.write(records)
    return records
  }
  return {
    save(id: string, expectedOwner: WorkshopActor, photos: readonly string[]) {
      const actor = port.actor()
      if (!port.enabled || actor === 'maintainer' || actor !== expectedOwner || !proposalId.test(id) || port.owner(id) !== actor
        || photos.length > placePhotoPreviewLimit || !photos.every(isPlacePhotoThumbnail)) {
        throw new Error(clearMessage)
      }
      if (!photos.length)
        return
      const rows = get()
      const prior = rows.find(row => row.id === id)
      if (prior && prior.owner !== actor)
        throw new Error(clearMessage)
      const next = [...rows.filter(row => row.id !== id), { id, owner: actor, photos: [...photos], expiresAt: now() + retentionMs }]
      if (next.length > maxRecords || JSON.stringify(next).length > storageBudget)
        throw new Error(clearMessage)
      port.write(next)
    },
    read(id: string): string[] {
      if (!port.enabled || !proposalId.test(id))
        return []
      const actor = port.actor()
      const owner = port.owner(id)
      if (!owner || (owner !== actor && actor !== 'maintainer'))
        return []
      const row = get().find(row => row.id === id && row.owner === owner)
      return row ? [...row.photos] : []
    },
    remove(id: string) {
      if (!port.enabled || !proposalId.test(id))
        return
      const actor = port.actor()
      const rows = get()
      const next = rows.filter(row => row.id !== id || (row.owner !== actor && actor !== 'maintainer'))
      if (next.length !== rows.length)
        port.write(next)
    },
  }
}
