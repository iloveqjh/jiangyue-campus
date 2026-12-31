<script setup lang="ts">
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { reducedMotion } from '../utils/motion'

withDefaults(defineProps<{ title: string, description?: string, icon?: string, tone?: 'empty' | 'error' | 'loading' }>(), { description: '', icon: '', tone: 'empty' })
</script>

<template>
  <view class="campus-state" :class="[tone, { 'ny-await': tone === 'loading', 'quiet': reducedMotion }]" role="status" aria-live="polite">
    <view class="state-symbol" aria-hidden="true">
      <WdIcon :name="icon || (tone === 'error' ? 'exclamation-circle' : tone === 'loading' ? 'refresh' : 'message')" size="26px" />
    </view>
    <text class="state-title">{{ title }}</text>
    <text v-if="description" class="state-description">{{ description }}</text>
    <view v-if="$slots.default" class="state-actions">
      <slot />
    </view>
  </view>
</template>

<style scoped>
.campus-state { display: flex; flex-direction: column; align-items: center; padding: 40px 16px; text-align: center; }
.state-symbol { display: flex; align-items: center; justify-content: center; width: 54px; height: 54px; margin-bottom: 14px; border-radius: 18px; background: var(--ny-surface-tint); color: var(--ny-purple); }
.state-title { max-width: 100%; font-size: 16px; font-weight: 650; line-height: 1.5; overflow-wrap: anywhere; }
.state-description { max-width: 30em; margin-top: 6px; color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; }
.state-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 18px; max-width: 100%; }
.error .state-symbol { color: var(--ny-danger); }
.loading .state-symbol { animation: state-breathe 1.4s 155ms ease-in-out 3; }
.quiet .state-symbol { animation: none; }
@keyframes state-breathe { 50% { opacity: .4; } }
@media (prefers-reduced-motion: reduce) { .loading .state-symbol { animation: none; } }
</style>
