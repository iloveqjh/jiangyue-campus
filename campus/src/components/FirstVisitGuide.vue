<script setup lang="ts">
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import WdPopup from '@wot-ui/ui/components/wd-popup/wd-popup.vue'
import { onMounted, ref } from 'vue'

defineProps<{ assistantAvailable: boolean }>()
const emit = defineEmits<{ finished: [] }>()

const guideKey = 'jiangyue:first-visit-guide:v1'
const visible = ref(false)

onMounted(() => {
  try {
    visible.value = uni.getStorageSync(guideKey) !== true
  }
  catch {
    // The home page remains usable if local storage is unavailable.
  }
  if (!visible.value)
    emit('finished')
})

function dismiss() {
  visible.value = false
  try {
    uni.setStorageSync(guideKey, true)
  }
  catch {
    // Dismiss for this visit even if the preference cannot be saved.
  }
  emit('finished')
}
</script>

<template>
  <WdPopup :model-value="visible" position="center" :z-index="100" :close-on-click-modal="false" custom-style="background: transparent" lock-scroll>
    <view class="first-guide" aria-label="首次使用指引">
      <text class="first-guide-title">第一次用江粤校园？</text>
      <view class="first-guide-row">
        <WdIcon name="search-line" size="34rpx" />
        <view><text class="first-guide-label">查校园资料</text><text class="first-guide-copy">点首页右上角的放大镜。</text></view>
      </view>
      <view v-if="assistantAvailable" class="first-guide-row">
        <WdIcon name="robot" size="34rpx" />
        <view><text class="first-guide-label">问校园助手</text><text class="first-guide-copy">点底栏「助手」，直接提问。</text></view>
      </view>
      <view class="first-guide-row">
        <WdIcon name="notification" size="34rpx" />
        <view><text class="first-guide-label">看帖子和回复</text><text class="first-guide-copy">在「校园」看帖子，在「我的 → 我的消息」看回复。</text></view>
      </view>
      <button class="first-guide-action" hover-class="ny-pressed" @click="dismiss">
        开始使用
      </button>
    </view>
  </WdPopup>
</template>

<style scoped>
.first-guide {
  box-sizing: border-box;
  width: 332px;
  max-height: 84vh;
  overflow-y: auto;
  max-width: calc(100vw - 64rpx);
  padding: 22px;
  border-radius: var(--ny-radius-lg);
  background: var(--ny-surface);
  color: var(--ny-ink);
}
.first-guide-title { display: block; margin-bottom: 24rpx; font-size: 20px; font-weight: 700; line-height: 1.32; }
.first-guide-row { display: grid; grid-template-columns: 36rpx minmax(0, 1fr); align-items: start; gap: 18rpx; padding: 13rpx 0; color: var(--ny-purple); }
.first-guide-label { display: block; color: var(--ny-ink); font-size: 15px; font-weight: 650; line-height: 1.35; }
.first-guide-copy { display: block; margin-top: 5rpx; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.5; }
.first-guide-action { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 46px; margin: 24rpx 0 0; padding: 12rpx; border: 0; border-radius: var(--ny-radius-md); background: var(--ny-brand-purple); color: var(--ny-on-brand); font-size: 15px; line-height: 1.4; }
</style>
