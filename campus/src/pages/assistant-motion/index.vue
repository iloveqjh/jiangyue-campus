<script setup lang="ts">
import type { MotionAction } from './motion'
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, ref, watch } from 'vue'
import { useHomePreferences } from '../../stores/home-preferences'
import { reducedMotion } from '../../utils/motion'
import AssistantMotion from './AssistantMotion.vue'
import { motionActions } from './motion'

const prefs = useHomePreferences()
const current = ref<MotionAction>('idle')
const portraitReady = ref(false)
const imageFailed = ref(false)
const sequence = ref(0)
const ticket = computed(() => `${current.value}-${sequence.value}`)
const choices = (Object.keys(motionActions) as MotionAction[]).filter(action => action !== 'still')
let timer: ReturnType<typeof setTimeout> | undefined
function preview(action: MotionAction) {
  clearTimeout(timer)
  current.value = action
  sequence.value++
}
function restingAction() {
  return prefs.preferences.motion && !reducedMotion.value ? 'idle' : 'still'
}
watch(reducedMotion, () => preview(restingAction()))
function ready(active: string) {
  if (active !== ticket.value)
    return
  portraitReady.value = true
  imageFailed.value = false
  const { duration } = motionActions[current.value]
  if (duration)
    timer = setTimeout(() => preview(restingAction()), duration)
}
function toggleMotion() {
  if (prefs.update({ motion: !prefs.preferences.motion }))
    preview(restingAction())
}
onShow(() => {
  prefs.refresh()
  preview(restingAction())
})
onHide(() => preview('still'))
onUnload(() => clearTimeout(timer))
</script>

<template>
  <view class="motion-preview">
    <view class="portrait">
      <image v-if="!portraitReady || imageFailed" class="portrait-fallback" src="/static/assistant/xiaoyue-portrait.png" mode="aspectFit" alt="" />
      <AssistantMotion :action="current" :ticket="ticket" @ready="ready" @unavailable="imageFailed = true" />
    </view>
    <text v-if="reducedMotion" class="quiet-note" role="status">已减少动态效果。可在“我的”或系统设置中恢复。</text>
    <button v-else class="motion-toggle" role="switch" :aria-checked="prefs.preferences.motion" @click="toggleMotion">
      <text>使用动效</text><view class="motion-switch" :class="{ enabled: prefs.preferences.motion }" aria-hidden="true" />
    </button>
    <text v-if="prefs.error" class="motion-error" role="alert">{{ prefs.error }}</text>
    <text v-if="imageFailed" class="motion-error" role="status">动作加载失败，点下方动作重试。</text>
    <view v-if="!reducedMotion" class="motion-choices">
      <button v-for="action in choices" :key="action" class="motion-choice" :aria-pressed="current === action" @click="preview(action)">
        {{ motionActions[action].label }}
      </button>
    </view>
  </view>
</template>

<style scoped>
.motion-preview { box-sizing: border-box; min-height: 100vh; padding: 38rpx 36rpx calc(40rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
/* Use an even box and align the centre on odd-width screens where supported. */
.portrait { position: relative; left: calc(round(nearest, 50vw, 1px) - 50vw); width: 232px; height: 232px; margin: 0 auto 26rpx; }
.portrait-fallback { width: 100%; height: 100%; }
.motion-toggle, .motion-choice { display: flex; align-items: center; justify-content: center; min-height: 44px; margin: 0; padding: 8rpx 13rpx; border: 1rpx solid var(--ny-line); border-radius: 16rpx; background: var(--ny-surface); color: var(--ny-ink); line-height: 1.3; font-size: 14px; }
.motion-toggle { width: 100%; justify-content: space-between; padding-inline: 23rpx; margin-bottom: 24rpx; }
.motion-switch { display: flex; align-items: center; width: 42px; padding: 3px; border-radius: 20px; background: var(--ny-ink-tertiary); }
.motion-switch.enabled { justify-content: flex-end; background: var(--ny-brand-purple); }
.quiet-note { display: block; text-align: center; color: var(--ny-ink-secondary); }
.motion-switch::before { content: ''; width: 22px; height: 22px; border-radius: 50%; background: #fff; }
.motion-choice[aria-pressed=true] { color: var(--ny-purple); font-weight: 700; }
.motion-choice[aria-pressed=true] { background: var(--ny-surface-tint); border-color: var(--ny-purple); }
.motion-toggle::after, .motion-choice::after { border: 0; }
.motion-error { color: var(--ny-danger); }
.motion-choices { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; }
.motion-choice { grid-column: span 2; }
.motion-choice:nth-last-child(-n+2) { grid-column: span 3; }
@media (max-width: 350px) { .portrait { width: 196px; height: 196px; } }
</style>
