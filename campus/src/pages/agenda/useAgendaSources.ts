import type { ComputedRef, Ref } from 'vue'
import type { useCommunityStore } from '../../stores/community'
import type { StudentAffair } from '../../types/student-affairs'
import type { AgendaBook, AgendaRow } from './local'
import { computed, ref } from 'vue'
import { activityRow, followedRows } from '../../services/agenda/sources'
import { useFollowedAffairs } from '../../stores/followed-affairs'
import { useMaterialsStore } from '../../stores/materials'

export function useAgendaSources(
  community: ReturnType<typeof useCommunityStore>,
  book: Ref<AgendaBook>,
  scope: ComputedRef<string>,
  viewReady: ComputedRef<boolean>,
) {
  const materials = useMaterialsStore()
  const follows = useFollowedAffairs()
  const sourcesError = ref('')
  const affairs = ref<StudentAffair[]>([])
  const emptyPosts = (): Record<string, AgendaRow> => Object.create(null)
  const activePosts = ref(emptyPosts())
  const unavailable = ref<string[]>([])
  const requestedId = ref('')
  const refreshing = ref(false)
  let readRevision = 0

  const requested = computed(() => requestedId.value && activePosts.value[requestedId.value])
  const ownRows = computed<AgendaRow[]>(() => book.value.items.map(item => ({ ...item, label: item.seriesId ? '每周事项' : '个人事项' })))
  const attended = computed(() => {
    const activities = book.value.activities.flatMap(id => activePosts.value[id] ? [activePosts.value[id]!] : [])
    return [...ownRows.value, ...activities, ...followedRows(affairs.value, follows.entries)]
  })

  function clearSources() {
    readRevision++
    refreshing.value = false
    affairs.value = []
    activePosts.value = emptyPosts()
    unavailable.value = []
    sourcesError.value = ''
  }

  async function refreshSources() {
    const revision = ++readRevision
    const key = scope.value
    const current = () => revision === readRevision && key === scope.value && viewReady.value
    const target = requestedId.value
    const ids = [...new Set([...(target ? [target] : []), ...book.value.activities])]
    const queue = ids.values()
    const active = emptyPosts()
    const missing = new Set<string>()
    let failed = false
    refreshing.value = true
    sourcesError.value = ''
    activePosts.value = emptyPosts()
    affairs.value = []
    unavailable.value = []
    const loadAffairs = async () => {
      if (follows.entries.length) {
        const result = await materials.readPublishedAffairs(current)
        if (current())
          affairs.value = result
      }
    }
    const loadActivities = async () => {
      for (const id of queue) {
        if (!current())
          return
        try {
          const row = activityRow(await community.loadPost(id))
          if (!current())
            return
          if (!row)
            missing.add(id)
          else if (id === target)
            activePosts.value[id] = row
          else
            active[id] = row
        }
        catch (error) {
          const code = error && typeof error === 'object' && 'code' in error ? error.code : ''
          if (['NOT_FOUND', 'POST_DELETED', 'POST_HIDDEN', 'FORBIDDEN'].includes(String(code)))
            missing.add(id)
          else
            failed = true
        }
      }
    }
    // Let the activity being opened show immediately. Batch the rest for one UI update.
    const result = await Promise.allSettled([loadAffairs(), ...Array.from({ length: Math.min(ids.length, 3) }, loadActivities)])
    if (!current())
      return
    activePosts.value = Object.assign(active, activePosts.value)
    unavailable.value = [...unavailable.value, ...ids.filter(id => missing.has(id))]
    if (failed || result.some(part => part.status === 'rejected'))
      sourcesError.value = '部分来源暂时无法读取，请重试。'
    refreshing.value = false
  }

  // An empty result means the request expired or failed. A null row means the activity is no longer available.
  async function recheckActivity(id: string, current: () => boolean) {
    try {
      const latest = activityRow(await community.loadPost(id))
      if (!current())
        return
      if (!latest) {
        delete activePosts.value[id]
        unavailable.value = [...new Set([...unavailable.value, id])]
        return null
      }
      activePosts.value[id] = latest
      return latest
    }
    catch {
      if (current()) {
        delete activePosts.value[id]
        sourcesError.value = '无法确认活动安排，请重新读取。'
      }
    }
  }

  return { requestedId, requested, activePosts, unavailable, sourcesError, refreshing, attended, refreshSources, clearSources, recheckActivity }
}
