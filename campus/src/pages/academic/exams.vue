<script setup lang="ts">
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { WEEKDAYS } from '../../data/timetable'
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
    <view class="study-page">
      <text class="study-kicker">{{ previewTerm }}</text>
      <view class="exam-tabs">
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
          <WdIcon class="study-expand" :name="expanded === item.id ? 'arrow-up' : 'arrow-down'" size="24rpx" />
        </button>
        <view v-if="expanded === item.id" class="exam-info">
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

<style scoped>
.exam-tabs { display: flex; gap: 36rpx; margin: 20rpx 0 24rpx; border-bottom: 1rpx solid var(--ny-line); }
.exam-tab { margin: 0; padding: 17rpx 3rpx; border-bottom: 4rpx solid transparent; border-radius: 0; background: transparent; color: var(--ny-ink-secondary); font-size: 27rpx; line-height: 1.5; }
.exam-tab::after { border: 0; }
.exam-tab.active { border-color: var(--ny-purple); color: var(--ny-purple); }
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
