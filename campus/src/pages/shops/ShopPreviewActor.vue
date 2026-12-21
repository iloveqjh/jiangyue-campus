<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { getShopPreviewActor, setShopPreviewActor, shopPreviewActorEvent, shopPreviewActors, shopPreviewEnabled } from '../../repositories/shops'

const selected = ref(getShopPreviewActor())
function sync() {
  selected.value = getShopPreviewActor()
}
onMounted(() => {
  if (shopPreviewEnabled)
    uni.$on(shopPreviewActorEvent, sync)
})
onUnmounted(() => {
  if (shopPreviewEnabled)
    uni.$off(shopPreviewActorEvent, sync)
})
</script>

<template>
  <view v-if="shopPreviewEnabled" class="preview">
    <text>本机合成体验</text>
    <view class="actors" aria-label="切换合成身份">
      <button v-for="actor in shopPreviewActors" :key="actor.id" class="actor" :class="{ selected: selected === actor.id }" :aria-pressed="selected === actor.id" @click="setShopPreviewActor(actor.id)">
        {{ actor.label }}
      </button>
    </view>
  </view>
</template>

<style scoped>
.preview { display: grid; gap: 12rpx; margin: 20rpx 0; padding: 16rpx; border: 1rpx solid var(--ny-line); border-radius: 12rpx; color: var(--ny-ink-secondary); background: var(--ny-surface-tint); font-size: 24rpx; }
.actors { display: flex; flex-wrap: wrap; gap: 8rpx; }
.actor { margin: 0; padding: 4rpx 16rpx; border-radius: 12rpx; color: var(--ny-ink); background: var(--ny-surface); font-size: 24rpx; line-height: 1.8; }
.actor::after { border: 1rpx solid var(--ny-line); }
.selected { background: var(--ny-brand-purple); color: var(--ny-on-brand); }
</style>
