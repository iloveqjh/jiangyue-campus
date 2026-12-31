<script setup lang="ts">
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { WEEKDAYS } from '../../data/timetable'
import { reducedMotion } from '../../utils/motion'
import { nextShanghaiMidnight, shanghaiDay } from '../../utils/spark-days'
import { dateStamp, localDate, weekdayOf } from '../../utils/timetable'
import { previewTerm } from './academic-data'
import AcademicGate from './AcademicGate.vue'
import { useAcademicRecords, useAcademicSession } from './session'

const session = useAcademicSession()
const records = useAcademicRecords(session)
const mode = ref<'upcoming' | 'past'>('upcoming')
const expanded = ref('')
const today = ref(shanghaiDay(Date.now()))
let midnightTimer: ReturnType<typeof setTimeout> | undefined
function stopClock() {
  clearTimeout(midnightTimer)
}
function refreshDay() {
  stopClock()
  const now = Date.now()
  today.value = shanghaiDay(now)
  midnightTimer = setTimeout(refreshDay, nextShanghaiMidnight(now) - now)
}
onShow(() => {
  refreshDay()
  void session.refreshRecords()
})
onHide(() => {
  stopClock()
  expanded.value = ''
})
onUnload(stopClock)
function daysUntil(date: string) {
  return dateStamp(localDate(date)) / 86400000 - today.value
}
const ownExams = computed(() => records.value?.exams ?? [])
const timeline = computed(() => ownExams.value.filter(item => mode.value === 'upcoming'
  ? daysUntil(item.date) >= 0
  : daysUntil(item.date) < 0).sort((a, b) => mode.value === 'upcoming' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)))

const upcomingCount = computed(() => ownExams.value.filter(item => daysUntil(item.date) >= 0).length)
const next = computed(() => timeline.value[0])
watch(() => session.bindingGeneration, () => setMode('upcoming'))

function setMode(value: 'upcoming' | 'past') {
  mode.value = value
  expanded.value = ''
}

function weekday(date: string) {
  return WEEKDAYS[weekdayOf(localDate(date)) - 1]
}
</script>

<template>
  <AcademicGate>
    <view class="study-page" :class="{ 'motion-on': !reducedMotion }">
      <text class="study-kicker">{{ previewTerm }}</text>
      <view class="exam-tabs">
        <view class="mode-track" :class="{ past: mode === 'past' }" aria-hidden="true" />
        <button class="exam-tab" :class="{ active: mode === 'upcoming' }" :aria-pressed="mode === 'upcoming'" @click="setMode('upcoming')">
          待考 {{ upcomingCount }}
        </button>
        <button class="exam-tab" :class="{ active: mode === 'past' }" :aria-pressed="mode === 'past'" @click="setMode('past')">
          已结束 {{ ownExams.length - upcomingCount }}
        </button>
      </view>
      <view v-if="mode === 'upcoming' && next" class="exam-countdown">
        <view class="countdown-main">
          <text class="countdown-label">距下一场考试</text>
          <view class="countdown-value">
            <text class="study-num">{{ daysUntil(next.date) }}</text><text>天</text>
          </view>
        </view>
        <view class="countdown-details">
          <text class="countdown-title">{{ next.course }}</text>
          <text>{{ weekday(next.date) }} · {{ next.start }} 开考</text>
        </view>
      </view>
      <view v-for="item in timeline" :key="item.id" class="study-card exam-card">
        <button class="study-row-button exam-toggle" :aria-expanded="expanded === item.id" @click="expanded = expanded === item.id ? '' : item.id">
          <view class="exam-date">
            <text class="date-month">{{ Number(item.date.slice(5, 7)) }} 月</text>
            <text class="date-number study-num">{{ item.date.slice(8) }}</text>
          </view>
          <view class="exam-body">
            <text class="study-name">{{ item.course }}</text>
            <text class="exam-sub">{{ weekday(item.date) }} · {{ item.start }}–{{ item.end }}</text>
            <text class="exam-sub">{{ item.room }}</text>
          </view>
          <view class="study-expand" :class="{ open: expanded === item.id }" aria-hidden="true">
            <WdIcon name="arrow-down" size="24rpx" />
          </view>
        </button>
        <view v-if="expanded === item.id" class="exam-info" :class="{ 'ny-enter': !reducedMotion }">
          <view><text>座位号</text><text>{{ item.seat }} 号</text></view>
          <view><text>考核方式</text><text>{{ item.method }}</text></view>
          <view><text>考前须知</text><text>{{ item.note }}</text></view>
        </view>
      </view>
      <view v-if="!timeline.length" class="study-empty">
        <CampusState :title="session.student === 'b' ? '这位演示学生暂无考试数据' : '暂无该类考试'" icon="calendar-line" />
      </view>
    </view>
  </AcademicGate>
</template>

<style scoped src="./study.css"></style>

<style scoped src="../timetable/period-motion.css"></style>

<style scoped>
.exam-tabs { position: relative; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); margin: 20rpx 0 24rpx; border-bottom: 1rpx solid var(--ny-line); }
.exam-tab { min-height: 44px; margin: 0; padding: 17rpx 3rpx; border-radius: 0; background: transparent; color: var(--ny-ink-secondary); font-size: 27rpx; line-height: 1.5; }
.exam-tab::after { border: 0; }
.exam-tab.active { color: var(--ny-purple); font-weight: 650; }
.mode-track { position: absolute; left: 0; bottom: 0; width: 50%; pointer-events: none; }
.mode-track::before { content: ''; display: block; width: 44%; height: 3px; margin: auto; border-radius: 3px; background: var(--ny-purple); }
.mode-track.past { transform: translateX(100%); }
.study-expand { display: flex; align-items: center; }
.study-expand.open { transform: rotate(180deg); }
.motion-on .study-expand { transition: transform var(--ny-motion-slide, 165ms) var(--ny-motion-ease, cubic-bezier(.22,.75,.25,1)); }
@media (prefers-reduced-motion: reduce) {
  .motion-on .study-expand { transition: none; }
}
.exam-countdown { display: flex; justify-content: space-between; align-items: flex-end; gap: 14rpx; margin-bottom: 24rpx; padding: 26rpx 30rpx; border-radius: 20rpx; background: var(--ny-brand-purple); color: #fff; }
.countdown-label { color: #f3eafa; font-size: 23rpx; }
.countdown-value { display: flex; align-items: baseline; gap: 10rpx; margin-top: 6rpx; font-size: 26rpx; line-height: 1; }
.countdown-value .study-num { font-size: 82rpx; }
.countdown-details { flex: 1; display: flex; flex-direction: column; gap: 7rpx; align-items: flex-end; color: #f3eafa; font-size: 23rpx; text-align: right; }
.countdown-title { color: #fff; font-size: 34rpx; font-weight: 650; }
.exam-card { margin-bottom: 16rpx; }
.exam-toggle { gap: 23rpx; padding: 24rpx; }
.exam-date { flex: 0 0 82rpx; display: flex; flex-direction: column; align-items: center; justify-content: center; border-right: 1rpx solid var(--ny-line); padding-right: 16rpx; }
.date-month { color: var(--ny-ink-secondary); font-size: 23rpx; }
.date-number { color: var(--ny-purple-deep); font-size: 52rpx; line-height: 1.15; }
.exam-body { flex: 1; min-width: 0; }
.exam-sub { display: block; margin-top: 4rpx; color: var(--ny-ink-secondary); font-size: 24rpx; }
.exam-info { margin: 0 24rpx; padding: 15rpx 0 20rpx; border-top: 1rpx solid var(--ny-line); }
.exam-info > view { display: flex; justify-content: space-between; align-items: baseline; gap: 20rpx; padding: 6rpx 0; font-size: 25rpx; }
.exam-info > view > text:first-child { flex-shrink: 0; color: var(--ny-ink-secondary); }
.exam-info > view > text:last-child { text-align: right; }
</style>
