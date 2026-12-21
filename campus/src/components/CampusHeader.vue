<script setup lang="ts">
defineProps<{ title: string, eyebrow?: string, description?: string }>()
</script>

<template>
  <view class="campus-header">
    <text v-if="eyebrow" class="header-eyebrow">{{ eyebrow }}</text>
    <view class="header-row">
      <text class="header-title">{{ title }}</text>
      <view v-if="$slots.action" class="header-action">
        <slot name="action" />
      </view>
    </view>
    <text v-if="description" class="header-description">{{ description }}</text>
  </view>
</template>

<style scoped>
.campus-header { padding: 14px var(--ny-page-gutter) 12px; background: var(--ny-surface); }
.header-eyebrow { display: block; margin-bottom: 5px; color: var(--ny-purple); font-size: 12px; font-weight: 600; letter-spacing: 1px; }
.header-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.header-title { flex: 1; min-width: 0; color: var(--ny-ink); font-size: 21px; font-weight: 700; line-height: 1.35; overflow-wrap: anywhere; }
.header-action { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 6px; max-width: 66%; }
.header-description { display: block; margin-top: 6px; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
</style>
