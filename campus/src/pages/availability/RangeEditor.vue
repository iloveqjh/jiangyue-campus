<script setup lang="ts">
import type { Range } from './slots'
import { computed, ref } from 'vue'
import { reducedMotion } from '../../utils/motion'
import { durations } from './slots'

const props = defineProps<{ range: Range, validation: string }>()
const emit = defineEmits<{
  date: [field: 'date' | 'through', value: string]
  time: [field: 'start' | 'end', value: string]
  duration: [value: number]
}>()

const expanded = ref(false)
const dates = [{ id: 'date', label: '开始日期' }, { id: 'through', label: '结束日期' }] as const
const times = [{ id: 'start', label: '每天开始' }, { id: 'end', label: '每天结束' }] as const
const durationLabels = durations.map(n => `${n} 分钟`)

function shortDate(value: string) {
  const [, month, day] = value.split('-')
  return `${Number(month)}月${Number(day)}日`
}

const dateLabel = computed(() => props.range.date === props.range.through
  ? shortDate(props.range.date)
  : `${shortDate(props.range.date)} – ${shortDate(props.range.through)}`)
</script>

<template>
  <view class="range-editor" :class="{ 'motion-on': !reducedMotion }">
    <button class="summary" role="button" tabindex="0" :aria-expanded="expanded" @click="expanded = !expanded">
      <view class="summary-main">
        <text class="range-label">时间范围</text>
        <text class="range-date">{{ dateLabel }}</text>
        <text class="range-time">{{ range.start }}–{{ range.end }} · {{ range.duration }} 分钟</text>
      </view>
      <text class="range-action">{{ expanded ? '收起' : '修改' }}</text>
    </button>
    <view v-if="expanded" class="range-fields study-reveal">
      <picker v-for="field in dates" :key="field.id" mode="date" :value="range[field.id]" @change="emit('date', field.id, String($event.detail.value))">
        <view class="control picker-key" role="button" tabindex="0" :aria-label="`${field.label}，${range[field.id]}`">
          <text>{{ field.label }}</text><text>{{ range[field.id] }} ›</text>
        </view>
      </picker>
      <picker v-for="field in times" :key="field.id" mode="time" :value="range[field.id]" @change="emit('time', field.id, String($event.detail.value))">
        <view class="control picker-key" role="button" tabindex="0" :aria-label="`${field.label}，${range[field.id]}`">
          <text>{{ field.label }}</text><text>{{ range[field.id] }} ›</text>
        </view>
      </picker>
      <picker class="duration" :range="durationLabels" :value="durations.indexOf(range.duration)" @change="emit('duration', durations[Number($event.detail.value)])">
        <view class="control control-inline picker-key" role="button" tabindex="0" :aria-label="`活动时长，${range.duration} 分钟`">
          <text>活动时长</text><text>{{ range.duration }} 分钟 ›</text>
        </view>
      </picker>
    </view>
    <text v-if="validation" class="range-issue" role="status">{{ validation }}</text>
  </view>
</template>

<style scoped src="../timetable/section-motion.css"></style>

<style scoped>
.range-editor {
  overflow: hidden;
  border: 1px solid var(--ny-line);
  border-radius: 15px;
  background: var(--ny-surface);
}
.summary {
  display: flex;
  width: 100%;
  justify-content: space-between;
  align-items: center;
  gap: 14rpx;
  margin: 0;
  padding: 22rpx 24rpx;
  border: 0;
  background: transparent;
  color: var(--ny-ink);
  line-height: 1.4;
  text-align: left;
}
.summary::after { border: 0; }
.summary-main {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3rpx;
}
.range-label, .range-time {
  color: var(--ny-ink-secondary);
  font-size: 13px;
  font-weight: 400;
}
.range-date {
  font-size: 17px;
  font-weight: 700;
}
.range-action {
  flex-shrink: 0;
  color: var(--ny-purple);
  font-size: 14px;
  font-weight: 650;
}
.range-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12rpx;
  padding: 0 24rpx 22rpx;
}
.control {
  display: flex;
  min-height: 44px;
  box-sizing: border-box;
  flex-direction: column;
  justify-content: center;
  gap: 4rpx;
  padding: 10rpx 14rpx;
  border-radius: 12rpx;
  background: var(--ny-surface-tint);
  color: var(--ny-ink);
  font-size: 14px;
  line-height: 1.35;
}
.control text:first-child {
  color: var(--ny-ink-secondary);
  font-size: 13px;
}
.control-inline {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
}
.duration { grid-column: 1 / -1; }
.range-issue {
  display: block;
  padding: 0 24rpx 22rpx;
  color: var(--ny-danger);
  font-size: 13px;
  line-height: 1.45;
}
</style>
