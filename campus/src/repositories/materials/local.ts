import type { CampusMaterial } from '../../types/materials'
import type {
  MaterialsRepository,
} from './contract'
import { campusMaterialDay, materialAvailability } from './availability'

// Local reads an explicitly supplied author-collected snapshot separately from
// synthetic fixtures. It never persists changes or claims a shared inbox.
export function createLocalMaterialsRepository(preview: readonly CampusMaterial[] = [], sources: readonly CampusMaterial[] = [], clock = Date.now): MaterialsRepository {
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
  const seeds = [
    ...sources.filter(item => item.kind === 'service' && item.id.startsWith('material_initial_')),
    ...preview.filter(item => item.kind === 'nearby' && item.id.startsWith('preview_')),
  ]
  const entries = new Map<string, CampusMaterial>()
  for (const item of seeds) {
    if (!entries.has(item.id))
      entries.set(item.id, clone(item))
  }
  const unavailable = async (): Promise<never> => {
    throw new Error('本地模式没有共享资料或维护收件箱，请在配置完成的微信云端使用。')
  }
  return {
    mode: 'local',
    async listPublished(_cursor, kind) {
      const today = campusMaterialDay(clock())
      return {
        items: clone([...entries.values()].filter(item => (!kind || item.kind === kind) && materialAvailability(item, today) === 'published')),
        hasMore: false,
      }
    },
    async get(id) {
      const material = entries.get(id)
      if (!material)
        return { state: 'not-found' }
      const state = materialAvailability(material, campusMaterialDay(clock()))
      return state === 'published' ? { state, material: clone(material) } : { state }
    },
    listManaged: unavailable,
    getCreatedByRequestId: unavailable,
    save: unavailable,
    withdraw: unavailable,
    submitFeedback: unavailable,
    listFeedback: unavailable,
    resolveFeedback: unavailable,

  }
}
