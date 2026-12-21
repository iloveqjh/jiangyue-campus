import type { MaterialsRepository } from '../repositories/materials/contract'
import type {
  CampusMaterial,
  MaterialDetail,
} from '../types/materials'
import {
  defineStore,
} from 'pinia'
import {
  computed,
  ref,
} from 'vue'
import { campusMaterialDay } from '../repositories/materials/availability'
import {
  materialsRepository,
} from '../repositories/materials/index'
import {
  currentMaterialPages,
  materialDateChangedNotice,
} from '../repositories/materials/load-all'
import { confirmedRead } from '../utils/confirmed-read'

export function createMaterialsState(repository: MaterialsRepository = materialsRepository) {
  const items = ref<CampusMaterial[]>([])
  const loading = ref(false)
  const error = ref('')
  const offline = ref(false)
  const loaded = ref(false)
  let request = 0
  let directoryDay = ''
  let directoryRead: Promise<void> | undefined
  let detailGeneration = 0
  let detailVersionSequence = 0
  const detailVersions = new Map<string, number>()
  const services = computed(() => items.value.flatMap(item => item.kind === 'service' ? [item.content] : []))
  const affairs = computed(() => items.value.flatMap(item => item.kind === 'affair' ? [item.content] : []))
  const nearby = computed(() => items.value.flatMap(item => item.kind === 'nearby' ? [item.content] : []))
  function invalidate(id?: string) {
    ++request
    directoryRead = undefined
    if (id)
      detailVersions.set(id, ++detailVersionSequence)
    else
      detailGeneration = ++detailVersionSequence
    items.value = id ? items.value.filter(item => item.id !== id) : []
    loaded.value = false
    loading.value = false
    offline.value = false
  }
  function enterDirectory(): Promise<void> {
    if (directoryRead)
      return directoryRead
    if (loaded.value && repository.mode === 'local' && !repository.workshop && directoryDay === campusMaterialDay())
      return Promise.resolve()
    return refresh()
  }
  async function readPublishedAffairs(isCurrent: () => boolean) {
    const { items, day } = await currentMaterialPages(cursor => repository.listPublished(cursor, 'affair'), isCurrent)
    if (!isCurrent())
      return []
    if (campusMaterialDay() !== day)
      throw new Error(materialDateChangedNotice)
    return items.flatMap(item => item.kind === 'affair' && item.state === 'published' ? [item.content] : [])
  }
  function refresh() {
    directoryRead = readDirectory(++request)
    return directoryRead
  }
  async function readDirectory(token: number) {
    // A complete directory refresh is also newer evidence than pending details.
    detailGeneration = ++detailVersionSequence
    // No persisted or offline fallback can resurrect a withdrawn fact.
    items.value = []
    loaded.value = false
    loading.value = true
    error.value = ''
    offline.value = false
    try {
      const { items: all, day } = await currentMaterialPages(cursor => repository.listPublished(cursor), () => token === request)
      if (token === request) {
        if (campusMaterialDay() !== day)
          throw new Error(materialDateChangedNotice)
        detailGeneration = ++detailVersionSequence
        const current = new Map(items.value.map(item => [item.id, item]))
        items.value = all.filter(item => item.state === 'published').map((item) => {
          const newer = current.get(item.id)
          return newer && newer.revision > item.revision ? newer : item
        })
        directoryDay = day
        loaded.value = true
      }
    }
    catch (cause) {
      if (token === request) {
        error.value = cause instanceof Error ? cause.message : '资料读取失败'
        if (typeof uni !== 'undefined' && typeof uni.getNetworkType === 'function') {
          uni.getNetworkType({
            success: (network) => {
              if (token === request)
                offline.value = network.networkType === 'none'
            },
          })
        }
      }
      throw cause
    }
    finally {
      if (token === request) {
        loading.value = false
        directoryRead = undefined
      }
    }
  }
  async function detail(id: string, publish?: (result: MaterialDetail) => void): Promise<MaterialDetail> {
    // Invalidate the cached summary before checking the latest public state.
    detailVersions.set(id, ++detailVersionSequence)
    const previousIndex = items.value.findIndex(item => item.id === id)
    items.value = items.value.filter(item => item.id !== id)
    return confirmedRead(() => Math.max(detailGeneration, detailVersions.get(id) || 0), () => repository.get(id), (result) => {
      if (result.state === 'published') {
        detailVersions.set(id, ++detailVersionSequence)
        // Only the certified current response may restore its shared summary.
        // A withdrawal or newer full refresh invalidates an older response before
        // this callback, so returning from detail cannot resurrect stale facts.
        const currentIndex = items.value.findIndex(item => item.id === id)
        if (currentIndex >= 0)
          items.value.splice(currentIndex, 1, result.material)
        else
          items.value.splice(previousIndex < 0 ? items.value.length : Math.min(previousIndex, items.value.length), 0, result.material)
      }
      else {
        invalidate(id)
      }
      publish?.(result)
    })
  }
  return {
    backendMode: repository.mode,
    workshop: Boolean(repository.workshop),
    items,
    services,
    affairs,
    nearby,
    loading,
    error,
    offline,
    loaded,
    enterDirectory,
    readPublishedAffairs,
    refresh,
    detail,
    invalidate,
  }
}

export const useMaterialsStore = defineStore('materials', () => createMaterialsState())
