<script setup lang="ts">
import type { StudentAffair } from '../types/student-affairs'
import { computed, ref, watch } from 'vue'
import { useFollowedAffairs } from '../stores/followed-affairs'
import { useMaterialsStore } from '../stores/materials'
import { affairDeadlineHint, affairTimeStatus, formatAffairDate, sortStudentAffairs } from '../utils/student-affairs'

const props = defineProps<{ refreshTick?: number, nowMs: number }>()
const materials = useMaterialsStore()
const follows = useFollowedAffairs()
const now = computed(() => new Date(props.nowMs))
const affairs = ref<StudentAffair[]>([])
const failed = ref(false)
const retry = ref(0)
const candidates = computed(() => sortStudentAffairs(affairs.value.filter((item) => {
  const status = affairTimeStatus(item, now.value)
  return !!item.deadline && (status === 'upcoming' || status === 'open') && item.verificationStatus !== 'pending'
}), now.value))
const next = computed(() => candidates.value.find(item => follows.entries.some(entry => entry.id === item.id)) || candidates.value[0])
watch([() => props.refreshTick, retry], async (_value, _previous, onCleanup) => {
  let current = true
  onCleanup(() => {
    current = false
  })
  affairs.value = []
  failed.value = false
  try {
    const result = await materials.readPublishedAffairs(() => current)
    if (current)
      affairs.value = result
  }
  catch {
    if (current)
      failed.value = true
  }
}, { immediate: true })
function open(id: string) {
  uni.navigateTo({ url: `/pages/student-affairs/detail?id=${encodeURIComponent(id)}` })
}
</script>

<template>
  <view v-if="next || failed" class="recent-affairs">
    <text class="recent-heading">近期事务</text>
    <button v-if="next" class="recent-link" @click="open(next.id)">
      <text>{{ next.title }}</text>
      <text class="recent-date">{{ affairDeadlineHint(next, now) }} · {{ formatAffairDate(next.deadline) }}</text>
    </button>
    <button v-else class="recent-link" @click="retry++">
      近期事务加载失败，点此重试
    </button>
  </view>
</template>

<style scoped>
.recent-affairs { padding: 26rpx 32rpx; color: var(--ny-ink); background: var(--ny-surface); }
.recent-heading { font-size: 28rpx; font-weight: 650; }
.recent-link { display: flex; flex-direction: column; align-items: flex-start; margin: 8rpx 0 0; padding: 12rpx 0; background: transparent; color: var(--ny-ink); font-size: 28rpx; text-align: left; line-height: 1.5; }
.recent-link::after { border: 0; }
.recent-date { margin-top: 8rpx; color: var(--ny-ink-secondary); font-size: 24rpx; }
</style>
