<script setup lang="ts">
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, ref } from 'vue'
import { useCampusAccount } from '../../stores/campus-account'
import { academicSettings, schoolClock } from '../../utils/academic-timetable'
import { academicTermName, dateKey } from '../../utils/calendar'
import { useDayRefresh } from '../../utils/day-refresh'
import { reducedMotion } from '../../utils/motion'
import { formatDate, localDate, teachingWeek, weekDates, weekdayOf } from '../../utils/timetable'
import { previewTerm } from './academic-data'
import { useAcademicRecords, useAcademicSession } from './session'

const session = useAcademicSession()
const account = useCampusAccount()
const records = useAcademicRecords(session)
const showAgenda = computed(() => session.school || session.preview)
const closedToGuest = computed(() => !showAgenda.value && !account.timetableLoginAvailable)
const openOldWhenPending = computed(() => !session.school && session.timetableSource === 'pending')
const schoolTerm = academicTermName(academicSettings.semesterStartDate)
const today = ref(schoolClock(new Date()))
const todayKey = computed(() => dateKey(today.value))
const anchor = ref(today.value)
const week = computed(() => teachingWeek(anchor.value, academicSettings.semesterStartDate))
const currentWeek = computed(() => teachingWeek(today.value, academicSettings.semesterStartDate))
const dates = computed(() => weekDates(week.value, academicSettings.semesterStartDate))
const weekRange = computed(() => `${formatDate(dates.value[0]!)} — ${formatDate(dates.value[6]!)}`)
const labels = ['一', '二', '三', '四', '五', '六', '日']
const selected = ref(weekdayOf(anchor.value) - 1)
const followToday = ref(true)
function chooseDay(index: number) {
  followToday.value = false
  selected.value = index
}
function refreshToday() {
  today.value = schoolClock(new Date())
  if (followToday.value) {
    anchor.value = today.value
    selected.value = weekdayOf(today.value) - 1
  }
}
function goToday() {
  followToday.value = true
  refreshToday()
}
const dayRefresh = useDayRefresh(refreshToday)
let viewParam = ''
onLoad((query) => {
  viewParam = query?.view === 'week' ? '&view=week' : ''
  if (typeof query?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.date) && dateKey(localDate(query.date)) === query.date) {
    anchor.value = localDate(query.date)
    chooseDay(weekdayOf(anchor.value) - 1)
  }
})
onShow(() => {
  void session.refresh().then(() => {
    if (session.recordsScope === 'fixture')
      return session.refreshRecords()
  })
  dayRefresh.start()
  refreshToday()
})
onHide(dayRefresh.stop)
onUnload(dayRefresh.stop)
const selectedDate = computed(() => dates.value[selected.value]!)
const daySchedule = computed(() => session.lessonsForDay(selectedDate.value))
const showTeachingWeek = computed(() => session.timetableSource !== 'legacy' && daySchedule.value.schedule.kind !== 'outside-term')
const heading = computed(() => {
  if (!showAgenda.value) {
    return {
      source: '学校教务服务',
      title: '我的学业',
      detail: closedToGuest.value ? '个人教务暂未开放' : '启用学生账号后可查看个人课表',
    }
  }
  if (session.timetableSource === 'legacy')
    return { source: '本机课表', title: '选择日期', detail: weekRange.value }
  if (!showTeachingWeek.value)
    return { source: session.school ? '本人教务课表' : '本机演示', title: '选择日期', detail: weekRange.value }
  return {
    source: session.school ? schoolTerm : previewTerm,
    title: week.value === currentWeek.value ? '本周课程' : '所选周课程',
    detail: session.preview ? `${weekRange.value} · 本机演示` : session.publicationTime ? `课表更新于 ${session.publicationTime}` : weekRange.value,
  }
})
const lessons = computed(() => daySchedule.value.blocks)
const nextExam = computed(() => records.value?.exams.filter(exam => exam.date >= todayKey.value).sort((a, b) => a.date.localeCompare(b.date))[0])
function open(page: 'exams' | 'grades' | 'spark' | 'identity') {
  const path = page === 'identity' ? `identity?date=${dateKey(selectedDate.value)}${viewParam}` : page
  uni.navigateTo({ url: `/pages/academic/${path}` })
}
function timetable(lessonKey?: string) {
  const stamp = dateKey(selectedDate.value)
  if (session.timetableSource === 'legacy' || openOldWhenPending.value) {
    uni.navigateTo({ url: `/pages/timetable/index?source=legacy&date=${stamp}${viewParam}` })
    return
  }
  const focus = typeof lessonKey === 'string' ? `&lesson=${encodeURIComponent(lessonKey)}` : ''
  uni.navigateTo({ url: `/pages/timetable/index?source=personal&date=${stamp}${viewParam}${focus}` })
}
</script>

<template>
  <view class="hub" :class="{ 'motion-on': !reducedMotion }">
    <view class="mast">
      <view class="identity-line">
        <text class="term">{{ heading.source }}</text>
        <button v-if="session.school || session.bound" class="identity-link" @click="open('identity')">
          <WdIcon name="user" size="24rpx" />教务身份
          <WdIcon name="arrow-right" size="19rpx" />
        </button>
      </view>
      <view class="mast-body">
        <view>
          <text class="mast-title">{{ heading.title }}</text>
          <text class="mast-sub">{{ heading.detail }}</text>
        </view>
        <view v-if="showTeachingWeek" class="week-count">
          <text class="week-digit">{{ week }}</text><text class="week-caption">教学周</text>
        </view>
      </view>
    </view>
    <view v-if="showAgenda" class="agenda">
      <view class="week-strip" aria-label="选择日期">
        <view class="date-track" aria-hidden="true" :style="{ transform: `translateX(${selected * 100}%)` }" />
        <button v-for="(date, index) in dates" :key="index" class="date-button" :class="{ selected: selected === index }" :aria-label="`周${labels[index]}，${formatDate(date)}${dateKey(date) === todayKey ? '，今天' : ''}`" :aria-pressed="selected === index" @click="chooseDay(index)">
          <text class="dow">{{ dateKey(date) === todayKey ? '今' : labels[index] }}</text><text class="date-num">{{ date.getDate() }}</text>
        </button>
      </view>
      <view class="agenda-head">
        <text class="section-title">周{{ labels[selected] }}的课</text>
        <button v-if="!followToday" class="small-link" @click="goToday">
          回到今天
        </button>
        <button class="small-link" @click="timetable()">
          {{ openOldWhenPending ? '查看本机旧课表' : '完整课表' }} <WdIcon name="arrow-right" size="20rpx" />
        </button>
      </view>
      <view v-if="session.preview && !session.bound" class="bind-panel">
        <text class="bind-lead">虚构学生的教务课表</text>
        <button class="bind-button" @click="open('identity')">
          体验演示
        </button>
      </view>
      <view v-else-if="daySchedule.schedule.kind === 'outside-term'" class="empty-day">
        所选日期超出{{ session.school ? schoolTerm : previewTerm }}的课表范围
      </view>
      <view v-else-if="session.timetableSource === 'pending'" class="empty-day">
        {{ session.unavailableTitle }}
      </view>
      <template v-else-if="lessons.length">
        <button v-for="item in lessons" :key="item.key" class="lesson" @click="timetable(item.key)">
          <view class="time-col">
            <text class="start-time">{{ item.start }}</text><text class="end-time">{{ item.end }}</text>
          </view>
          <view class="lesson-body">
            <text class="course">{{ item.courseName }}</text><text class="meta">{{ item.slot }} · {{ item.room || '地点未提供' }}</text>
            <text v-if="item.previousRoom" class="room-change">场地变更 · {{ item.previousRoom }} → {{ item.room }}</text>
          </view>
        </button>
      </template>
      <view v-else class="empty-day">
        当天没有排课
      </view>
    </view>
    <view class="services">
      <view v-if="!showAgenda" class="service-row">
        <button class="service" @click="closedToGuest ? timetable() : open('identity')">
          <WdIcon name="calendar-line" size="34rpx" /><text class="service-name">{{ closedToGuest ? '查看本机课表' : '个人教务课表' }}</text><WdIcon name="arrow-right" size="22rpx" />
        </button>
      </view>
      <view v-if="session.recordsScope" class="exam-links">
        <button class="tile" @click="open('exams')">
          <WdIcon name="edit" size="36rpx" /><text class="tile-title">考试安排</text>
          <text class="sub">{{ nextExam ? `最近一场 · ${nextExam.date.slice(5).replace('-', '/')}` : records?.exams.length ? '暂无待考' : '时间与考场' }}</text>
        </button>
        <button class="tile" @click="open('grades')">
          <WdIcon name="list" size="36rpx" /><text class="tile-title">考试成绩</text>
          <text class="sub">按学期查询</text>
        </button>
      </view>
      <button class="spark-row" @click="open('spark')">
        <view class="spark-icon">
          <WdIcon name="star-fill" size="32rpx" />
        </view>
        <view class="spark-copy">
          <text class="tile-title">校园火花</text><text class="sub">签到与称号</text>
        </view>
        <WdIcon name="arrow-right" size="23rpx" />
      </button>
    </view>
  </view>
</template>

<style scoped src="../timetable/period-motion.css"></style>

<style scoped>
.hub { box-sizing: border-box; max-width: 880rpx; min-height: 100vh; margin: 0 auto; padding: 12px 0 calc(24px + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.hub button { margin: 0; font-weight: 500; line-height: 1.35; }
.hub button::after { border: 0; }
.mast { margin: 0 16px 12px; padding: 14px 16px 18px; border-radius: 16px; background: var(--ny-surface-tint); color: var(--ny-ink); }
.identity-line, .mast-body, .agenda-head, .spark-row, .service { display: flex; align-items: center; justify-content: space-between; }
.term { color: var(--ny-purple); font-weight: 600; font-size: 13px; }
.identity-link { display: flex; align-items: center; gap: 8rpx; min-height: 44px; padding: 0 0 0 16rpx; background: transparent; color: var(--ny-purple); font-size: 13px; }
.mast-body { align-items: flex-end; margin-top: 8px; }
.mast-title, .mast-sub, .week-caption, .week-digit, .dow, .date-num, .start-time, .end-time, .course, .meta, .sub, .tile-title { display: block; }
.mast-title { font-size: 24px; font-weight: 680; line-height: 1.2; letter-spacing: -1rpx; }
.mast-sub { margin-top: 6px; color: var(--ny-ink-secondary); font-size: 13px; overflow-wrap: anywhere; }
.week-count { padding-left: 12px; flex-shrink: 0; color: var(--ny-purple); text-align: right; }
.week-digit { font-family: Georgia, 'Times New Roman', serif; font-size: 87rpx; line-height: .82; font-variant-numeric: lining-nums; }
.week-caption { margin-top: 10rpx; color: var(--ny-purple); font-size: 12px; }
.agenda { margin: 0 16px; padding: 12px; border-radius: 16px; background: var(--ny-surface); }
.week-strip { position: relative; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); padding-bottom: 19rpx; border-bottom: 1px solid var(--ny-line); }
.week-strip .date-track { height: calc(100% - 19rpx); }
.date-button { display: flex; width: 100%; flex-direction: column; align-items: center; justify-content: center; min-height: 104rpx; padding: 6rpx 0; border-radius: 10rpx; background: transparent; color: var(--ny-ink); }
.dow { color: var(--ny-ink-secondary); font-size: 12px; }
.date-num { margin-top: 7rpx; font-size: 32rpx; font-weight: 650; line-height: 1.1; }
.date-button.selected { color: var(--ny-purple-deep); font-weight: 700; }
.selected .dow { color: inherit; }
.agenda-head { min-height: 90rpx; }
.section-title, .tile-title { font-size: 31rpx; font-weight: 650; }
.small-link { display: inline-flex; align-items: center; gap: 5rpx; min-height: 44px; padding: 0 0 0 16rpx; background: transparent; color: var(--ny-purple); font-size: 13px; }
.bind-panel { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 10px; border-top: 1px solid var(--ny-line); }
.bind-lead { color: var(--ny-ink-secondary); font-size: 13px; }
.bind-button { display: flex; align-items: center; min-height: 44px; flex-shrink: 0; padding: 8px 12px; border-radius: 10px; background: var(--ny-purple-deep); color: var(--ny-surface); font-size: 14px; }
.lesson { display: flex; width: 100%; border-radius: 0; background: transparent; text-align: left; align-items: center; gap: 25rpx; padding: 15rpx 0; }
.time-col { flex: 0 0 90rpx; padding-right: 15rpx; border-right: 4rpx solid var(--ny-purple); }
.start-time { color: var(--ny-ink); font-weight: 650; font-size: 29rpx; line-height: 1.25; }
.end-time, .meta, .sub { color: var(--ny-ink-secondary); font-size: 12px; }
.lesson-body { min-width: 0; overflow-wrap: anywhere; }
.course { font-size: 15px; font-weight: 630; }
.empty-day { padding: 22rpx 0 28rpx; color: var(--ny-ink-secondary); }
.services { margin: 12px 16px 0; }
.exam-links { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border: 1px solid var(--ny-line); border-radius: 15px; background: var(--ny-surface); }
.tile { display: flex; flex-direction: column; align-items: flex-start; padding: 23rpx 24rpx; border-radius: 0; background: transparent; color: var(--ny-purple); text-align: left; }
.tile + .tile { border-left: 1px solid var(--ny-line); }
.tile .tile-title { margin: 14rpx 0 4rpx; color: var(--ny-ink); }
.spark-row, .service { width: 100%; padding: 14px; border-radius: 15px; background: var(--ny-surface); color: var(--ny-ink); text-align: left; }
.spark-icon { display: grid; width: 72rpx; height: 72rpx; margin-right: 18rpx; flex: 0 0 auto; place-items: center; border-radius: 50%; background: var(--ny-magenta-tint); color: var(--ny-magenta); }
.spark-copy { flex: 1; }
.spark-copy .tile-title, .service { font-size: 15px; }
.service { justify-content: flex-start; gap: 10px; }
.service-name { flex: 1; }
.exam-links + .spark-row { margin-top: 12px; }
.spark-row .sub { margin-top: 3rpx; }
.room-change { display: block; color: var(--ny-warning); font-size: 24rpx; }
.service-row { margin-bottom: 20rpx; }
</style>
