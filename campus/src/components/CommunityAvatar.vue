<script setup lang="ts">
import type { CommunityUser } from '../types/community'
import { computed, ref } from 'vue'

const props = defineProps<{ user?: Pick<CommunityUser, 'id' | 'nickname' | 'avatar'>, lazy?: boolean }>()
const failed = ref('')
const initial = computed(() => Array.from(props.user?.nickname.trim() || '同')[0])
const tone = computed(() => {
  const id = props.user?.id || '0'
  return (id.charCodeAt(id.length - 1) + id.charCodeAt(Math.max(0, id.length - 2))) % 4
})
</script>

<template>
  <view class="community-avatar" :class="`tone-${tone}`" aria-hidden="true">
    <text>{{ initial }}</text>
    <image v-if="user?.avatar && failed !== user.avatar" :key="user.avatar" class="photo" :src="user.avatar" :lazy-load="lazy" mode="aspectFill" @error="failed = user?.avatar || ''" />
  </view>
</template>

<style scoped>
.community-avatar { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; overflow: hidden; border-radius: 50%; background: var(--ny-surface-tint); color: var(--ny-purple); }
.tone-1 { background: #e3ebe6; color: #37644c; }
.tone-2 { background: #e7eaf4; color: #4e5d8c; }
.tone-3 { background: #f2e6da; color: #785238; }
@media (prefers-color-scheme: dark) {
  .tone-1 { background: #203a32; color: #a0dac6; }
  .tone-2 { background: #263247; color: #bbcdf9; }
  .tone-3 { background: #403127; color: #efc6a1; }
}
.photo { position: absolute; inset: 0; width: 100%; height: 100%; }
</style>
