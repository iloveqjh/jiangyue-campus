<script setup lang="ts">
import type { HomeShortcutTarget, HomeTool } from '../stores/home-preferences'
import WdPopup from '@wot-ui/ui/components/wd-popup/wd-popup.vue'
import { computed, ref, watch } from 'vue'
import { homeToolView, maxQuickTools, useHomePreferences } from '../stores/home-preferences'
import { reducedMotion } from '../utils/motion'

const props = defineProps<{ target?: HomeShortcutTarget, removeOnly?: boolean }>()
const prefs = useHomePreferences()
const pinned = computed(() => !!props.target && prefs.isPinned(props.target))
const canAdd = computed(() => {
  const target = props.target
  if (props.removeOnly || !target)
    return false
  return target.kind === 'affairs' || !!(target.id?.trim() && target.title?.trim())
})
const choosing = ref(false)
const choices = computed(() => prefs.preferences.tools.slice(0, maxQuickTools).map(tool => ({ tool, ...homeToolView(tool) })))
watch([() => props.target, canAdd], ([target, published]) => {
  if (target && target.kind !== 'affairs' && published)
    prefs.syncPinnedTitle(target)
}, { immediate: true })
watch([() => props.target?.kind, () => props.target && 'id' in props.target ? props.target.id : '', canAdd], () => {
  choosing.value = false
}, { flush: 'sync' })
function showError() {
  uni.showModal({ title: '首页入口未更新', content: prefs.error, showCancel: false })
}
function toggle() {
  const target = props.target
  if (!target)
    return
  const removing = pinned.value
  if (!removing && !canAdd.value)
    return
  prefs.refresh()
  if (prefs.error) {
    showError()
    return
  }
  if (!removing && !pinned.value && prefs.preferences.tools.length >= maxQuickTools) {
    choosing.value = true
    return
  }
  const saved = removing ? prefs.unpin(target) : prefs.pin(target)
  if (!saved) {
    showError()
    return
  }
  uni.showToast({ title: removing ? '已从首页移除' : '已添加到首页', icon: 'none' })
}
function replace(tool: HomeTool) {
  const target = props.target
  if (!choosing.value || !canAdd.value || !target)
    return
  if (!prefs.replacePinned(tool, target)) {
    showError()
    return
  }
  choosing.value = false
  uni.showToast({ title: '首页入口已替换', icon: 'none' })
}
</script>

<template>
  <button v-if="pinned || canAdd" class="home-pin" :aria-pressed="pinned" @click="toggle">
    {{ pinned ? '从首页移除' : '添加到首页' }}
  </button>
  <WdPopup v-if="choosing && canAdd" v-model="choosing" position="bottom" :duration="reducedMotion ? 0 : 220" safe-area-inset-bottom>
    <view class="sheet">
      <view class="sheet-heading">
        <text class="sheet-title">替换哪个首页入口？</text>
        <button class="cancel" @click="choosing = false">
          取消
        </button>
      </view>
      <scroll-view scroll-y class="choices">
        <button v-for="item in choices" :key="item.id" class="choice" @click="replace(item.tool)">
          {{ item.title }}
        </button>
      </scroll-view>
    </view>
  </WdPopup>
</template>

<style scoped>
.home-pin { display: flex; align-items: center; min-height: 76rpx; margin: 0; padding: 0 4rpx; background: transparent; color: var(--ny-purple); font-size: 24rpx; font-weight: 500; line-height: 1.4; }
.home-pin::after { border: 0; }
.sheet { padding: 16rpx 32rpx 28rpx; background: var(--ny-surface); color: var(--ny-ink); }
.sheet-heading { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; }
.sheet-title { font-size: 32rpx; font-weight: 650; }
.cancel, .choice { display: flex; align-items: center; margin: 0; min-height: 84rpx; padding: 0; border-radius: 0; color: var(--ny-ink); background: transparent; line-height: 1.5; }
.cancel { color: var(--ny-purple); font-size: 26rpx; }
.choices { height: 58vh; max-height: 588rpx; }
.choice { width: 100%; border-top: 1rpx solid var(--ny-line); font-size: 28rpx; text-align: left; }
.cancel::after, .choice::after { border: 0; }
</style>
