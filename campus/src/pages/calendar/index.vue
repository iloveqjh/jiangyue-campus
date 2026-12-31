<script setup lang="ts">
import type { CalendarDay, CalendarEventType } from '../../types/calendar'
import { onHide, onLoad, onReady, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { ACADEMIC_CALENDAR_EVENTS, CALENDAR_EVENT_LABELS } from '../../data/calendar'
import { WEEKDAYS } from '../../data/timetable'
import { useAcademicSession } from '../../stores/academic-preview-session'
import { useTimetableStore } from '../../stores/timetable'
import { academicSettings, schoolClock } from '../../utils/academic-timetable'
import { academicTermName, calendarEventDays, countdownLabel, dateKey, displayDate, eventDateLabel, eventsOnDate, termProgress, upcomingEvents } from '../../utils/calendar'
import { useDayRefresh } from '../../utils/day-refresh'
import { reducedMotion } from '../../utils/motion'
import { localDate, scheduleForDate, scheduleNotice } from '../../utils/timetable'
import { finishAssistantTask } from '../assistant/tool-state'

const timetable = useTimetableStore()
const academic = useAcademicSession()
const settings = computed(() => academic.timetableSource === 'legacy' ? timetable.settings : academicSettings)
function useDeviceDate() {
  return academic.timetableSource === 'legacy'
}
function calendarToday() {
  return useDeviceDate() ? new Date() : schoolClock(new Date())
}
const today = ref(calendarToday())
const visibleMonth = ref(new Date(today.value.getFullYear(), today.value.getMonth(), 1))
const selectedDate = ref(dateKey(today.value))
const term = computed(() => academicTermName(settings.value.semesterStartDate))
const progress = computed(() => termProgress(today.value, settings.value))
const weekStatus = computed(() => {
  const notice = scheduleNotice(scheduleForDate(today.value, settings.value))
  return !progress.value.valid ? '学期信息待设置' : notice.label || (progress.value.week ? `第 ${progress.value.week} 教学周` : '学期外')
})
const days = computed(() => calendarEventDays(visibleMonth.value.getFullYear(), visibleMonth.value.getMonth(), ACADEMIC_CALENDAR_EVENTS))
const monthTitle = computed(() => `${visibleMonth.value.getFullYear()}年${visibleMonth.value.getMonth() + 1}月`)
const selectedEvents = computed(() => eventsOnDate(ACADEMIC_CALENDAR_EVENTS, selectedDate.value))
const recentEvents = computed(() => upcomingEvents(ACADEMIC_CALENDAR_EVENTS, today.value))
const todayKey = computed(() => dateKey(today.value))
const monthKey = computed(() => dateKey(visibleMonth.value).slice(0, 7))
const selectedIndex = computed(() => days.value.findIndex(day => day.key === selectedDate.value))
const monthMotion = ref('')
watch(monthKey, (next, previous) => {
  monthMotion.value = next > previous ? 'period-next' : 'period-prev'
})
const selectedWeekday = computed(() => WEEKDAYS[(localDate(selectedDate.value).getDay() + 6) % 7])
const selectedInTerm = computed(() => scheduleForDate(localDate(selectedDate.value), settings.value).kind !== 'outside-term')

const dayLessons = computed(() => academic.lessonsForDay(localDate(selectedDate.value)).blocks)
const openOldWhenPending = computed(() => !academic.school && academic.timetableSource === 'pending')

let requestedLanding: { taskId: string, date: string } | undefined

// Only the default view and “回到今天” follow the clock. A link can
// explicitly target today's date and must keep pointing at that day.
let followToday = true
function selectDate(value: string) {
  followToday = false
  const date = localDate(value)
  selectedDate.value = value
  visibleMonth.value = new Date(date.getFullYear(), date.getMonth(), 1)
}

onLoad((query) => {
  if (typeof query?.eventId === 'string') {
    const event = ACADEMIC_CALENDAR_EVENTS.find(item => item.id === query.eventId)
    if (event && eventsOnDate([event], event.startDate).length)
      selectDate(event.startDate)
    else
      uni.showToast({ title: '校历安排不存在或日期无效', icon: 'none' })
    return
  }
  if (query?.date === undefined)
    return
  const value = query.date
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || dateKey(localDate(value)) !== value) {
    uni.showToast({ title: '校历日期无效', icon: 'none' })
    return
  }
  selectDate(value)
  if (typeof query.assistantTask === 'string')
    requestedLanding = { taskId: query.assistantTask, date: value }
})

onReady(() => {
  if (requestedLanding && selectedDate.value === requestedLanding.date && monthKey.value === requestedLanding.date.slice(0, 7))
    finishAssistantTask(requestedLanding.taskId, { mode: 'calendar', date: selectedDate.value })
  requestedLanding = undefined
})

function refreshToday() {
  today.value = calendarToday()
  if (followToday && selectedDate.value !== todayKey.value) {
    selectedDate.value = todayKey.value
    visibleMonth.value = new Date(today.value.getFullYear(), today.value.getMonth(), 1)
  }
}
const dayRefresh = useDayRefresh(refreshToday, useDeviceDate)
onShow(() => {
  void academic.refresh()
  timetable.load()
  refreshToday()
  dayRefresh.start()
})
onHide(dayRefresh.stop)
onUnload(dayRefresh.stop)

function changeMonth(offset: number) {
  const next = new Date(visibleMonth.value.getFullYear(), visibleMonth.value.getMonth() + offset, 1)
  selectDate(dateKey(next))
}

function selectMonth(event: { detail: { value: string } }) {
  if (!/^\d{4}-\d{2}$/.test(event.detail.value))
    return
  const next = localDate(`${event.detail.value}-01`)
  if (!Number.isFinite(next.getTime()))
    return
  selectDate(dateKey(next))
}

function focusEvent(startDate: string) {
  selectDate(startDate)
  uni.pageScrollTo({ scrollTop: 0, duration: reducedMotion.value ? 0 : 180 })
}

function chooseDay(day: CalendarDay) {
  selectDate(day.key)
}

function openDayTimetable(lessonKey?: string) {
  if (openOldWhenPending.value) {
    uni.navigateTo({ url: `/pages/timetable/index?source=legacy&date=${selectedDate.value}` })
    return
  }
  if (academic.timetableSource !== 'legacy') {
    const focus = typeof lessonKey === 'string' ? `&lesson=${encodeURIComponent(lessonKey)}` : ''
    uni.navigateTo({ url: `/pages/timetable/index?source=personal&date=${selectedDate.value}${focus}` })
    return
  }
  uni.navigateTo({ url: `/pages/timetable/index?date=${selectedDate.value}` })
}

function goToday() {
  followToday = true
  refreshToday()
}

function openAgenda() {
  uni.navigateTo({ url: `/pages/agenda/index?date=${selectedDate.value}` })
}

function eventTypeTone(type: CalendarEventType) {
  if (type === 'exam' || type === 'adjustment')
    return type
  return type === 'holiday' || type === 'vacation' ? 'holiday' : 'other'
}
</script>

<template>
  <view class="calendar-page" :class="{ 'motion-on': !reducedMotion }">
    <view class="month-panel">
      <view class="month-heading">
        <picker mode="date" fields="month" :value="monthKey" @change="selectMonth">
          <view class="month-title-control" role="button" aria-label="选择月份">
            <text class="month-title" :class="monthMotion" @animationend="monthMotion = ''">{{ monthTitle }}</text>
            <WdIcon name="arrow-down" size="24rpx" />
          </view>
        </picker>
        <view class="month-actions">
          <button class="today-button" hover-class="ny-pressed" @click="goToday">
            回到今天
          </button>
          <button class="month-arrow" aria-label="上个月" hover-class="ny-pressed" @click="changeMonth(-1)">
            <WdIcon name="arrow-left" size="30rpx" />
          </button>
          <button class="month-arrow" aria-label="下个月" hover-class="ny-pressed" @click="changeMonth(1)">
            <WdIcon name="arrow-right" size="30rpx" />
          </button>
        </view>
      </view>
      <view class="calendar-weekdays">
        <text v-for="weekday in WEEKDAYS" :key="weekday" class="weekday">{{ weekday }}</text>
      </view>
      <view class="calendar-grid">
        <view
          v-if="selectedIndex >= 0" :key="monthKey" class="date-track" aria-hidden="true"
          :style="{ transform: `translate(${(selectedIndex % 7) * 100}%, ${Math.floor(selectedIndex / 7) * 100}%)` }"
        />
        <button
          v-for="day in days" :key="day.key" class="day"
          :class="{ outside: !day.inMonth, today: day.key === todayKey, selected: day.key === selectedDate }"
          :aria-label="`${displayDate(day.key)}${day.key === todayKey ? '，今天' : ''}${day.eventTone ? '，有校历安排' : ''}`"
          :aria-current="day.key === todayKey ? 'date' : undefined" :aria-pressed="day.key === selectedDate" hover-class="ny-pressed" @click="chooseDay(day)"
        >
          <text class="day-number">{{ day.day }}</text>
          <view class="day-marker">
            <view v-if="day.eventTone" class="event-dot" :class="`tone-${day.eventTone}`" />
          </view>
        </button>
      </view>
      <view class="event-legend">
        <view class="legend-item">
          <view class="event-dot tone-holiday" /><text>假期</text>
        </view>
        <view class="legend-item">
          <view class="event-dot tone-exam" /><text>考试</text>
        </view>
        <view class="legend-item">
          <view class="event-dot tone-adjustment" /><text>调整</text>
        </view>
        <view class="legend-item">
          <view class="event-dot tone-other" /><text>其他</text>
        </view>
      </view>
    </view>

    <view class="schedule-section selected-section">
      <view class="section-heading">
        <view>
          <text class="section-kicker">{{ selectedDate === todayKey ? '今天' : '所选日期' }} · {{ selectedWeekday }}</text>
          <text class="section-title">{{ displayDate(selectedDate) }}</text>
        </view>
        <button class="day-timetable" hover-class="ny-pressed" @click="openAgenda">
          我的日程 <WdIcon name="arrow-right" size="22rpx" />
        </button>
        <button v-if="selectedInTerm" class="day-timetable" hover-class="ny-pressed" @click="openDayTimetable()">
          {{ openOldWhenPending ? '查看本机旧课表' : '当天课表' }} <WdIcon name="arrow-right" size="22rpx" />
        </button>
      </view>
      <view v-if="selectedInTerm && academic.timetableSource !== 'legacy'" class="personal-agenda">
        <text class="section-aside">{{ academic.school ? '个人教务课表' : '个人课表 · 教务演示' }}</text>
        <text v-if="academic.timetableSource === 'pending'" class="event-note">{{ academic.unavailableTitle }}</text>
        <template v-else-if="dayLessons.length">
          <button v-for="lesson in dayLessons" :key="lesson.key" class="personal-lesson" @click="openDayTimetable(lesson.key)">
            <text>{{ lesson.start }} · {{ lesson.courseName }}</text><text class="section-aside">{{ lesson.previousRoom ? `${lesson.previousRoom} → ${lesson.room}` : lesson.room || '地点待定' }}</text>
          </button>
        </template>
        <text v-else class="event-note">当天没有排课</text>
      </view>
      <view v-if="selectedEvents.length" class="event-list">
        <view v-for="event in selectedEvents" :key="event.id" class="event-row">
          <view class="event-line" :class="`tone-${eventTypeTone(event.type)}`" />
          <view class="event-main">
            <view class="event-topline">
              <text class="event-type">{{ CALENDAR_EVENT_LABELS[event.type] }}</text>
              <text class="countdown">{{ countdownLabel(event, today) }}</text>
            </view>
            <text class="event-title">{{ event.title }}</text>
            <text class="event-date">{{ eventDateLabel(event) }}{{ event.location ? ` · ${event.location}` : '' }}</text>
            <text v-if="event.note" class="event-note">{{ event.note }}</text>
            <text v-if="event.source" class="event-source">来源：{{ event.source }}</text>
            <text v-if="event.lastVerifiedAt" class="event-source">资料核对：{{ event.lastVerifiedAt }}</text>
          </view>
        </view>
      </view>
      <text v-else class="no-event">当天暂无已收录的校历安排</text>
      <text class="source-notice">根据校历与校发通知整理，以学校最新通知为准。</text>
    </view>

    <view class="schedule-section recent-section">
      <view class="section-heading">
        <text class="section-title">接下来</text>
        <text class="section-aside">未来 60 天</text>
      </view>
      <view v-if="recentEvents.length" class="recent-list">
        <button v-for="event in recentEvents" :key="event.id" class="recent-event" hover-class="ny-pressed" @click="focusEvent(event.startDate)">
          <view class="event-date-block">
            <text class="date-month">{{ localDate(event.startDate).getMonth() + 1 }} 月</text>
            <text class="date-number">{{ localDate(event.startDate).getDate() }}</text>
          </view>
          <view class="event-main">
            <text class="event-title">{{ event.title }}</text>
            <text class="event-date">{{ eventDateLabel(event) }} · {{ CALENDAR_EVENT_LABELS[event.type] }}</text>
            <text class="countdown">{{ countdownLabel(event, today) }}</text>
          </view>
          <WdIcon name="arrow-right" size="26rpx" />
        </button>
      </view>
      <CampusState v-else title="近期暂无已整理的安排" description="可在月历中选择其他月份，查看已有日程。" icon="calendar-line" />
    </view>

    <view class="term-summary">
      <view class="term-heading">
        <text class="section-kicker">学期概览</text>
        <text class="term-percent">{{ progress.valid ? `${progress.percent}%` : '待设置' }}</text>
      </view>
      <text class="term-name">{{ term }}</text>
      <view class="progress-track">
        <view class="progress-fill" :style="{ width: `${progress.percent}%` }" />
      </view>
      <view class="term-footer">
        <text>{{ weekStatus }}</text>
        <text>共 {{ settings.totalWeeks }} 周</text>
      </view>
      <text class="progress-note">根据你的课表学期设置计算</text>
      <text v-if="timetable.storageIssue" class="settings-warning">课表设置读取异常，当前按已整理的学校学期配置显示，原存储未被覆盖。</text>
    </view>
  </view>
</template>

<style scoped src="../timetable/period-motion.css"></style>

<style scoped>
.personal-agenda { display: grid; gap: 12rpx; margin-bottom: 22rpx; padding: 16rpx 0; border-bottom: 1rpx solid var(--ny-line); }
.personal-lesson { display: flex; align-items: center; min-height: 44px; line-height: 1.5; overflow-wrap: anywhere; justify-content: space-between; gap: 12rpx; width: 100%; margin: 0; padding: 10rpx 0; background: transparent; color: var(--ny-ink); text-align: left; font-size: 26rpx; }
.calendar-page { min-height: 100vh; padding-bottom: calc(52rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.today-button { display: flex; align-items: center; justify-content: center; min-height: 44px; margin: 0; padding: 0 10px; border-radius: 10px; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 13px; font-weight: 600; line-height: 1.4; }
.source-notice { display: block; margin: 8px 0; color: var(--ny-ink-secondary); font-size: 12px; line-height: 1.6; }
.no-event { display: block; font-size: 14px; color: var(--ny-ink); }
.event-source { display: block; margin-top: 10rpx; color: var(--ny-ink-tertiary); font-size: 12px; line-height: 1.7; overflow-wrap: anywhere; }
.month-panel { padding: 14rpx 24rpx 24rpx; background: var(--ny-surface); }
.month-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px; padding-left: 4px; }
.month-title-control { display: flex; align-items: center; gap: 12rpx; min-height: 44px; color: var(--ny-ink); }
.month-title { font-size: 18px; font-weight: 700; letter-spacing: -1rpx; }
.month-actions { display: flex; }
.month-arrow { display: flex; align-items: center; justify-content: center; width: 44px; height: 44px; margin: 0; padding: 0; border-radius: 12rpx; background: transparent; color: var(--ny-ink-secondary); }
.calendar-weekdays, .calendar-grid { position: relative; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }
.calendar-weekdays { margin-top: 12rpx; }
.calendar-grid .date-track { height: 44px; }
.calendar-grid .date-track::before { inset: auto; top: calc(6px - 9rpx); left: calc(50% - 16px); width: 32px; height: 32px; box-sizing: border-box; border-radius: 50%; }
.weekday { padding: 10rpx 0 16rpx; color: var(--ny-ink-tertiary); font-size: 12px; text-align: center; }
.day { display: flex; flex-direction: column; align-items: center; justify-content: center; box-sizing: border-box; width: 100%; min-width: 0; height: 44px; margin: 0; padding: 0; border-radius: 12rpx; background: transparent; color: var(--ny-ink); font-weight: 500; line-height: 1; }
.day-number { display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: 32px; height: 32px; border: 2rpx solid transparent; border-radius: 50%; font-size: 14px; }
.day.outside { color: var(--ny-ink-tertiary); opacity: .8; }
.day.today:not(.selected) .day-number { border-color: var(--ny-purple); color: var(--ny-purple); }
.day.selected .day-number { color: var(--ny-purple); font-weight: 700; }
.day-marker { display: flex; align-items: center; justify-content: center; height: 18rpx; }
.event-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--ny-ink-tertiary); }
.tone-holiday { background: var(--ny-purple); }
.tone-exam { background: var(--ny-magenta); }
.tone-adjustment { background: var(--ny-warning); }
.event-legend { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px 16px; margin: 10px 4px 0; padding-top: 10px; border-top: 1rpx solid var(--ny-line); }
.legend-item { display: flex; align-items: center; gap: 10rpx; color: var(--ny-ink-secondary); font-size: 12px; }
.schedule-section { margin-top: 18rpx; padding: 14px 16px 6px; background: var(--ny-surface); }
.section-heading { display: flex; justify-content: space-between; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding-bottom: 12px; }
.section-kicker { display: block; color: var(--ny-purple); font-size: 12px; font-weight: 600; }
.section-title { display: block; color: var(--ny-ink); font-size: 16px; font-weight: 700; line-height: 1.5; }
.selected-section .section-title { margin-top: 6rpx; }
.day-timetable { display: inline-flex; align-items: center; gap: 2px; min-height: 44px; margin: 0; padding: 0 2px; background: transparent; color: var(--ny-purple); font-size: 13px; }
.day-timetable::after { border: 0; }
.personal-lesson .section-aside { max-width: 40%; }
.section-aside { flex-shrink: 0; color: var(--ny-ink-secondary); font-size: 12px; }
.event-row { display: flex; gap: 20rpx; padding: 24rpx 0 28rpx; border-top: 1rpx solid var(--ny-line); }
.event-line { flex-shrink: 0; width: 5rpx; align-self: stretch; border-radius: 4rpx; background: var(--ny-purple); }
.event-line.tone-exam { background: var(--ny-magenta); }
.event-line.tone-adjustment { background: var(--ny-warning); }
.event-line.tone-other { background: var(--ny-ink-tertiary); }
.event-main { flex: 1; min-width: 0; }
.event-topline { display: flex; align-items: baseline; justify-content: space-between; gap: 16rpx; margin-bottom: 8rpx; }
.event-type, .countdown { color: var(--ny-purple); font-size: 23rpx; font-weight: 500; }
.event-title, .event-date, .event-note { display: block; }
.event-title { color: var(--ny-ink); font-size: 15px; font-weight: 650; line-height: 1.5; overflow-wrap: anywhere; }
.event-date { margin-top: 6rpx; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.6; }
.event-note { margin-top: 12rpx; color: var(--ny-ink-secondary); font-size: 26rpx; line-height: 1.65; }
.recent-event { display: flex; align-items: center; gap: 24rpx; width: 100%; margin: 0; padding: 26rpx 0; border-top: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink-tertiary); text-align: left; line-height: 1.5; font-weight: 400; }
.event-date-block { display: flex; flex-direction: column; align-items: center; flex-shrink: 0; width: 74rpx; color: var(--ny-purple); }
.date-month { font-size: 22rpx; }
.date-number { font-size: 40rpx; font-weight: 600; line-height: 1.2; letter-spacing: -1rpx; }
.recent-event .countdown { display: block; margin-top: 8rpx; }
.term-summary { margin: 28rpx 16px 0; padding-top: 26rpx; border-top: 1rpx solid var(--ny-line); }
.term-heading, .term-footer { display: flex; align-items: center; justify-content: space-between; gap: 20rpx; }
.term-percent { color: var(--ny-purple); font-size: 26rpx; font-weight: 650; }
.term-name { display: block; margin-top: 6rpx; font-size: 28rpx; font-weight: 600; }
.progress-track { height: 6rpx; margin: 22rpx 0 14rpx; border-radius: 6rpx; background: var(--ny-line); overflow: hidden; }
.progress-fill { height: 100%; background: var(--ny-purple); }
.term-footer { color: var(--ny-ink-secondary); font-size: 24rpx; }
.progress-note { display: block; margin-top: 12rpx; color: var(--ny-ink-tertiary); font-size: 22rpx; }
.settings-warning { display: block; margin-top: 16rpx; color: var(--ny-danger); font-size: 24rpx; line-height: 1.6; }
</style>
