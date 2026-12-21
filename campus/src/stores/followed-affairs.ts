import type { CampusMaterial } from '../types/materials'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useCommunityStore } from './community'

interface Follow { id: string, seen: number }
type AffairMaterial = Extract<CampusMaterial, { kind: 'affair' }>

export const useFollowedAffairs = defineStore('followed-affairs', () => {
  const community = useCommunityStore()
  const entries = ref<Follow[]>([])
  const issue = ref('')
  const key = computed(() => {
    const owner = community.backendMode === 'local' ? 'device' : community.accountState === 'active' ? community.currentUser.id : ''
    return owner ? `nanyue:affair-follows:v1:${encodeURIComponent(community.backendEnvironment || community.backendMode)}:${encodeURIComponent(owner)}` : ''
  })
  watch(key, (value) => {
    entries.value = []
    issue.value = ''
    if (!value)
      return
    try {
      const stored: unknown = uni.getStorageSync(value)
      if (stored === '' || stored == null)
        return
      if (!Array.isArray(stored) || !stored.every(row => row && typeof row.id === 'string' && Number.isSafeInteger(row.seen)))
        throw new Error('无法识别本机关注记录。')
      entries.value = stored
    }
    catch { issue.value = '本机关注记录读取失败，原记录已保留。' }
  }, { immediate: true, flush: 'sync' })
  function save(next: Follow[]) {
    if (!key.value || issue.value)
      throw new Error(issue.value || '请先开通社区账号以保存关注；仍可直接查看此事务。')
    try {
      uni.setStorageSync(key.value, next)
    }
    catch { throw new Error('本机未能保存，请重试。') }
    entries.value = next
  }
  async function toggle(item: AffairMaterial) {
    if (community.backendMode === 'cloud' && community.accountState === 'unknown')
      await community.initialize()
    const active = entries.value.some(row => row.id === item.id)
    save(active ? entries.value.filter(row => row.id !== item.id) : [...entries.value, { id: item.id, seen: item.revision }])
  }
  function acknowledge(item: AffairMaterial) {
    if (entries.value.some(row => row.id === item.id && row.seen < item.revision))
      save(entries.value.map(row => row.id === item.id ? { id: item.id, seen: item.revision } : row))
  }
  return { entries, issue, toggle, acknowledge }
})
