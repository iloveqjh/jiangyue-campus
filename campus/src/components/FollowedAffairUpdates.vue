<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { useFollowedAffairs } from '../stores/followed-affairs'
import { useMaterialsStore } from '../stores/materials'

const props = defineProps<{ refreshTick?: number }>()
const emit = defineEmits<{ count: [number] }>()
const follows = useFollowedAffairs()
const materials = useMaterialsStore()
const updated = computed(() => materials.items.filter(item => item.kind === 'affair' && follows.entries.some(row => row.id === item.id && row.seen < item.revision)))
watch(() => materials.loading || materials.error ? 0 : updated.value.length, count => emit('count', count), { immediate: true })
function refresh() {
  if (follows.entries.length)
    void materials.enterDirectory().catch(() => {})
}
onMounted(refresh)
watch(() => props.refreshTick, refresh)
watch(() => follows.entries.length, refresh)
function open(id: string) {
  uni.navigateTo({ url: `/pages/student-affairs/detail?id=${encodeURIComponent(id)}` })
}
</script>

<template>
  <view v-if="updated.length && !materials.loading && !materials.error" class="updates">
    <text class="heading">已关注事务有更新</text>
    <button v-for="item in updated" :key="item.id" class="update" @click="open(item.id)">
      {{ item.kind === 'affair' ? item.content.title : '' }} · 查看修订
    </button>
  </view>
</template>

<style scoped>
.updates { margin: 16rpx 32rpx; padding: 20rpx; border-left: 5rpx solid var(--ny-purple); background: var(--ny-surface); }
.heading { font-size: 26rpx; font-weight: 650; }
.update { margin: 8rpx 0 0; padding: 12rpx 0; background: transparent; color: var(--ny-purple); font-size: 26rpx; line-height: 1.6; text-align: left; }
.update::after { border: 0; }
</style>
