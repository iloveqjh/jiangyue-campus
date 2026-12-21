<script setup lang="ts">
import type { AgendaMode } from './useAgendaSchedule'
import { fullDate } from './useAgendaSchedule'

defineProps<{
  mode: AgendaMode
  date: string
  today: string
  weekTitle: string
  weekSummary: { day: string, weekday: string | undefined, count: number }[]
  canAdd: boolean
}>()

const emit = defineEmits<{
  pick: [date: string]
  day: [date: string]
  step: [amount: number]
  mode: [mode: AgendaMode]
  add: []
}>()
</script>

<template>
  <view class="week-planner agenda-controls">
    <view v-if="mode !== 'mine'" class="week-toolbar">
      <picker mode="date" :value="date" @change="emit('pick', $event.detail.value)">
        <view class="range picker-key" role="button" tabindex="0" :aria-label="`选择日期，${fullDate(date)}`">
          <text>{{ weekTitle }}</text>
          <text class="caret" aria-hidden="true">▾</text>
        </view>
      </picker>
      <button role="button" class="quiet today-button" :disabled="date === today && mode === 'day'" :tabindex="date === today && mode === 'day' ? -1 : 0" @click="emit('day', today)">
        今天
      </button>
      <view class="week-arrows">
        <button role="button" tabindex="0" class="quiet arrow arrow-back" aria-label="上一周" @click="emit('step', -1)" />
        <button role="button" tabindex="0" class="quiet arrow arrow-forward" aria-label="下一周" @click="emit('step', 1)" />
      </view>
    </view>
    <view v-if="mode !== 'mine'" class="week-strip">
      <button
        v-for="day in weekSummary" :key="day.day"
        role="button"
        tabindex="0"
        class="week-day"
        :class="{ selected: day.day === date, today: day.day === today }"
        :aria-label="fullDate(day.day) + (day.day === today ? '，今天' : '') + (day.count ? `，${day.count} 项日程` : '')"
        :aria-pressed="day.day === date"
        :aria-current="day.day === today ? 'date' : undefined"
        @click="emit('day', day.day)"
      >
        <text class="weekday">周{{ day.weekday }}</text>
        <text class="day-number">{{ Number(day.day.slice(8)) }}</text>
        <view aria-hidden="true" class="day-dot" :class="{ 'has-items': day.count > 0 }" />
      </button>
    </view>
    <view class="planner-actions">
      <view class="views" aria-label="日程范围">
        <button role="button" tabindex="0" class="view-button" :class="{ active: mode === 'day' }" :aria-pressed="mode === 'day'" @click="emit('mode', 'day')">
          当天
        </button>
        <button role="button" tabindex="0" class="view-button" :class="{ active: mode === 'week' }" :aria-pressed="mode === 'week'" @click="emit('mode', 'week')">
          本周
        </button>
        <button role="button" tabindex="0" class="view-button" :class="{ active: mode === 'mine' }" :aria-pressed="mode === 'mine'" @click="emit('mode', 'mine')">
          我的事项
        </button>
      </view>
      <button role="button" class="primary header-add" :disabled="!canAdd" :tabindex="canAdd ? 0 : -1" @click="emit('add')">
        <text aria-hidden="true">＋</text> 新建事项
      </button>
    </view>
  </view>
</template>

<style scoped src="./agenda-controls.css"></style>

<style scoped>
.week-planner .header-add { flex-shrink: 0; padding: 0 14rpx; border-radius: 10px; white-space: nowrap; }
.week-planner { box-sizing: border-box; max-width: 600px; margin: 0 auto; }
.week-planner {
  padding: 0 28rpx;
  background: var(--ny-surface);
  border-bottom: 1px solid var(--ny-line);
}
.week-toolbar, .week-arrows {
  display: flex;
  align-items: center;
}
.week-toolbar { min-height: 48px; gap: 6rpx; }
.week-toolbar picker { flex: 1; min-width: 0; }
.range {
  display: flex;
  align-items: center;
  gap: 8rpx;
  min-height: 44px;
  font-size: 14px;
  font-weight: 650;
  line-height: 1.35;
  color: var(--ny-ink);
}
.caret { color: var(--ny-purple); }
.week-planner .arrow {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  min-height: 44px;
  padding: 0;
}
.arrow::before {
  content: '';
  width: 7px;
  height: 7px;
  border-top: 1.5px solid currentColor;
  border-right: 1.5px solid currentColor;
}
.arrow-back::before { transform: rotate(-135deg); }
.arrow-forward::before { transform: rotate(45deg); }
.week-strip { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); margin: 4rpx 0 12rpx; }
.week-planner .week-day {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5rpx;
  width: 100%;
  min-height: 59px;
  padding: 5rpx 0;
  color: var(--ny-ink);
}
.weekday { color: var(--ny-ink-secondary); font-size: 12px; }
.day-number {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 29px;
  height: 29px;
  border: 1px solid transparent;
  border-radius: 100%;
  font-size: 16px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.today .day-number { color: var(--ny-purple); border-color: var(--ny-purple); }
.selected .day-number { color: var(--wot-button-main-color, #fff); border-color: var(--ny-purple); background: var(--ny-purple); }
.day-dot { width: 4px; height: 4px; border-radius: 100%; background: transparent; }
.day-dot.has-items { background: var(--ny-purple); }
.views { display: flex; gap: 22rpx; }
.planner-actions { display: flex; align-items: center; justify-content: space-between; gap: 8rpx; min-height: 52px; }
.week-planner .view-button {
  position: relative;
  min-height: 52px;
  padding: 0 12rpx;
  color: var(--ny-ink-secondary);
}
.week-planner .view-button.active { color: var(--ny-purple); font-weight: 700; }
.view-button.active::before {
  position: absolute;
  right: 12rpx;
  bottom: 0;
  left: 12rpx;
  height: 2px;
  border-radius: 2px;
  background: var(--ny-purple);
  content: '';
}
</style>
