<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import WdPopup from '@wot-ui/ui/components/wd-popup/wd-popup.vue'
import { computed, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { SECTION_TIMES, WEEKDAYS } from '../../data/timetable'
import { courseResourceCatalog } from '../../repositories/course-resources'
import { useAcademicSession } from '../../stores/academic-preview-session'
import { useCampusAccount } from '../../stores/campus-account'
import { useCommunityStore } from '../../stores/community'
import { useTimetableStore } from '../../stores/timetable'
import { academicSettings } from '../../utils/academic-timetable'
import { dateKey } from '../../utils/calendar'
import { reducedMotion } from '../../utils/motion'
import { formatDate, localDate, sectionRange, teachingWeek, weekDates, weekdayOf } from '../../utils/timetable'
import TimetableSetup from './TimetableSetup.vue'
import { useCourseDetail } from './useCourseDetail'
import { courseColor, sectionSpan, useTimetableSchedule, weekBlockStyle } from './useTimetableSchedule'
import { useTimetableSettings } from './useTimetableSettings'

const store = useTimetableStore()
const timetableRoot = ref<ComponentPublicInstance | HTMLElement>()
const communityStore = useCommunityStore()
const academic = useAcademicSession()
const account = useCampusAccount()
const forceLegacy = ref(false)
const usePersonal = computed(() => !forceLegacy.value && academic.timetableSource !== 'legacy')
const personalEntryLabel = computed(() => {
  if (academic.bound)
    return academic.preview ? '查看演示课表' : '本机旧课表 · 查看个人教务课表'
  if (account.timetableLoginAvailable)
    return '登录并查看个人课表'
  return academic.preview ? '体验演示课表' : ''
})
const pendingPersonal = computed(() => usePersonal.value && academic.timetableSource === 'pending')
const {
  settings,
  now,
  clock,
  personalWeek,
  selectedWeek,
  outsideDate,
  outsideDateNotice,
  weekNow,
  inSemester,
  dates,
  days,
  courseCount,
  wholeWeekIsExam,
  wholeWeekIsHoliday,
  todaySchedule,
  coursesOn,
  weekPickerOpen,
  viewMode,
  occurrenceChangesOpen,
  selectedDay,
  selectedSchedule,
  selectedNotice,
  selectedDayCourses,
  selectedDayDate,
  localAdjustments,
  selectedDateLabel,
  selectedDayIsToday,
  weekRange,
  weekOptions,
  showDate,
  goToday,
  chooseWeek,
  courseStatus,
} = useTimetableSchedule(store, academic, usePersonal)
const weekMotion = ref('')
watch(selectedWeek, (next, previous) => {
  weekMotion.value = next > previous ? 'period-next' : 'period-prev'
})
const {
  detailOpen,
  detailDate,
  detailCourse,
  detailLocalOccurrence,
  detailSchedule,
  detailMetadata,
  detailCourseContext,
  detailDiscussionCount,
  detailResourceCount,
  overlappingOpen,
  overlappingDate,
  overlappingCourses,
  closeCoursePopups,
  openCourse,
  openWeekBlock,
  openOccurrenceEditor,
  editCourse,
  openCourseResources,
  openCourseDiscussions,
  removeCourse,
} = useCourseDetail(store, communityStore, usePersonal, coursesOn, message)
const {
  setupOpen,
  pendingLawProfile,
  settingsOpen,
  settingsSection,
  semesterStart,
  semesterWeeks,
  semesterError,
  semesterReloadRequired,
  currentSemesterLabel,
  settingsTitle,
  selectedProfileTitle,
  lawGroupRequired,
  showSettings,
  startSemester,
  applySemesterChange,
  createSemester,
  reloadSemesterStorage,
  chooseProfile,
  chooseLawGroup,
  openProfileSetup,
  skip,
  rebuild,
  restore,
  backupTime,
  saveBackup,
  restoreBackup,
} = useTimetableSettings(store, finishSemesterChange, message)
const emptyCustomSemester = computed(() => !usePersonal.value && !store.isBundledSemester && !store.mergedCourses.length)
let clockTimer: ReturnType<typeof setInterval> | undefined
let stopSourceWatch: (() => void) | undefined
let pendingLesson: { key: string, date: string, generation: number } | undefined

function stopClock() {
  if (clockTimer)
    clearInterval(clockTimer)
  clockTimer = undefined
}

function leaveTimetable() {
  pendingLesson = undefined
  stopClock()
}
onHide(leaveTimetable)
onUnload(() => {
  leaveTimetable()
  stopSourceWatch?.()
})
watch(() => dateKey(selectedDayDate.value), (date) => {
  if (pendingLesson && pendingLesson.date !== date)
    pendingLesson = undefined
}, { flush: 'sync' })

// Direct links resolve focus only against the requested day and current binding.
onLoad((query) => {
  pendingLesson = undefined
  closeCoursePopups()
  forceLegacy.value = query?.source === 'legacy'
  if (!usePersonal.value)
    store.load()
  viewMode.value = query?.view === 'week' ? 'week' : 'day'
  selectedDay.value = weekdayOf(clock.value)
  if (typeof query?.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(query.date))
    return
  const date = localDate(query.date)
  if (dateKey(date) !== query.date)
    return
  showDate(date)
  const lesson = query.lesson
  if (!outsideDate.value && typeof lesson === 'string' && (usePersonal.value || forceLegacy.value)) {
    const course = selectedDayCourses.value.find(course => course.id === lesson)
    if (course) {
      openCourse(course, date)
    }
    else if (usePersonal.value && pendingPersonal.value) {
      pendingLesson = { key: lesson, date: query.date, generation: academic.bindingGeneration }
    }
    else if (!usePersonal.value) {
      // Older H5 links can deliver an encoded course ID to the page hook.
      try {
        const id = decodeURIComponent(lesson)
        const localCourse = selectedDayCourses.value.find(item => item.id === id)
        if (localCourse)
          openCourse(localCourse, date)
      }
      catch { /* malformed IDs do not open a lesson */ }
    }
  }
})

function choosePersonal() {
  if (!personalEntryLabel.value)
    return
  forceLegacy.value = false
  if (!academic.bound)
    uni.navigateTo({ url: `/pages/academic/identity?from=timetable&date=${dateKey(outsideDate.value ?? selectedDayDate.value)}&view=${viewMode.value}` })
}

function showLegacy() {
  pendingLesson = undefined
  forceLegacy.value = true
}

function openAvailability() {
  uni.navigateTo({ url: `/pages/availability/index?date=${dateKey(outsideDate.value ?? selectedDayDate.value)}` })
}

function finishSemesterChange() {
  pendingLesson = undefined
  closeCoursePopups()
  const date = clock.value
  const start = localDate(store.settings.semesterStartDate)
  const week = teachingWeek(date, store.settings.semesterStartDate)
  showDate(week >= 1 && week <= store.settings.totalWeeks ? date : start)
  occurrenceChangesOpen.value = false
  weekPickerOpen.value = false
}

onShow(() => {
  if (detailOpen.value)
    void courseResourceCatalog.refresh()
  stopSourceWatch ??= watch([usePersonal, pendingPersonal, () => academic.bindingGeneration], ([personal], [wasPersonal]) => {
    closeCoursePopups()
    if (personal === wasPersonal)
      return
    const previousSettings = wasPersonal ? academicSettings : store.settings
    const previousWeek = wasPersonal ? personalWeek.value : store.selectedWeek
    const previousDate = outsideDate.value ?? weekDates(previousWeek, previousSettings.semesterStartDate)[selectedDay.value - 1]!
    if (!personal)
      store.load()
    showDate(previousDate)
    setupOpen.value = false
    settingsOpen.value = false
    pendingLawProfile.value = !personal && lawGroupRequired.value ? store.classProfile : null
  }, { flush: 'sync' })
  const refresh = academic.refresh()
  if (!usePersonal.value)
    store.load()
  now.value = new Date()
  stopClock()
  clockTimer = setInterval(() => {
    now.value = new Date()
  }, 30000)
  if (!usePersonal.value && lawGroupRequired.value && store.classProfile)
    pendingLawProfile.value = { ...store.classProfile }
  const requested = pendingLesson
  if (!requested)
    return refresh
  return refresh.then(() => {
    if (pendingLesson !== requested)
      return
    pendingLesson = undefined
    if (!usePersonal.value || outsideDate.value || academic.bindingGeneration !== requested.generation || dateKey(selectedDayDate.value) !== requested.date)
      return
    const course = selectedDayCourses.value.find(course => course.id === requested.key)
    if (course)
      openCourse(course, selectedDayDate.value)
  })
})

function message(error: unknown) {
  uni.showToast({ title: error instanceof Error ? error.message : '操作失败，请重试', icon: 'none', duration: 3000 })
}

function addCourse() {
  if (usePersonal.value)
    return
  const query = viewMode.value === 'day' ? `?date=${dateKey(outsideDate.value ?? selectedDayDate.value)}` : ''
  uni.navigateTo({ url: `/pages/timetable/course-edit${query}` })
}

// #ifdef H5
function activateTimetableControl(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (!target || (event.key !== 'Enter' && event.key !== ' ') || event.isComposing)
    return
  if (!target.matches('uni-button[role="button"]:not([disabled]), .semester-date-control[role="button"]'))
    return
  event.preventDefault()
  if (!event.repeat)
    target.click()
}

watch(timetableRoot, (root, _, cleanup) => {
  const keyboardRoot = root instanceof HTMLElement ? root : root?.$el
  if (!keyboardRoot)
    return
  keyboardRoot.addEventListener('keydown', activateTimetableControl)
  cleanup(() => keyboardRoot.removeEventListener('keydown', activateTimetableControl))
}, { flush: 'post' })

watch([settingsOpen, settingsSection], ([open, section]) => {
  if (!open || section !== 'new-semester')
    return
  const root = timetableRoot.value
  const element = root instanceof HTMLElement ? root : root?.$el as HTMLElement | undefined
  const input = element?.querySelector('.semester-weeks input')
  input?.setAttribute('aria-label', '教学周数')
  input?.closest('uni-input')?.removeAttribute('aria-label')
}, { flush: 'post' })
// #endif
</script>

<template>
  <view ref="timetableRoot" class="timetable" :class="{ 'motion-on': !reducedMotion }">
    <view class="timetable-top">
      <view class="source-row">
        <view class="source-copy">
          <text class="source-title">{{ usePersonal ? (academic.school ? '本人教务课表' : '教务课表 · 本机演示') : '本机课表' }}</text>
          <text v-if="!usePersonal && store.settings.setupCompleted && store.classProfile" class="source-profile">{{ selectedProfileTitle }}</text>
        </view>
        <button v-if="!usePersonal && !store.storageIssue && !setupOpen" class="icon-button source-settings" role="button" tabindex="0" aria-label="课表设置" @click="showSettings('settings')">
          <WdIcon name="settings" size="34rpx" />
        </button>
      </view>
      <view class="source-actions">
        <button v-if="usePersonal" class="academic-entry" role="button" tabindex="0" @click="showLegacy">
          查看本机旧课表
        </button>
        <button v-else-if="personalEntryLabel" class="academic-entry" role="button" tabindex="0" @click="choosePersonal">
          {{ personalEntryLabel }}
        </button>
        <button class="academic-entry" role="button" tabindex="0" hover-class="ny-pressed" @click="openAvailability">
          查共同空档
        </button>
      </view>
    </view>
    <view v-if="outsideDateNotice" class="schedule-note" role="status">
      {{ outsideDateNotice }}
    </view>

    <CampusState v-if="!usePersonal && store.storageIssue" title="课表暂时无法读取" :description="store.storageIssue" tone="error">
      <button class="ny-button" @click="store.retryLoad()">
        重新读取
      </button>
      <button class="ny-button-secondary" @click="rebuild">
        重建本地课表
      </button>
    </CampusState>

    <TimetableSetup
      v-else-if="!usePersonal && store.isBundledSemester && (!store.settings.setupCompleted || setupOpen || lawGroupRequired)"
      :pending-law-profile="pendingLawProfile"
      :can-skip="!lawGroupRequired && !store.classProfile"
      :can-cancel="store.settings.setupCompleted && !lawGroupRequired"
      @profile="chooseProfile"
      @group="chooseLawGroup"
      @back="pendingLawProfile = null"
      @skip="skip"
      @cancel="setupOpen = false"
    />

    <template v-else>
      <view class="calendar-controls">
        <view class="semester-line">
          <text>{{ usePersonal || store.isBundledSemester ? '2026—2027 · 第一学期' : currentSemesterLabel }}</text>
          <text v-if="!pendingPersonal" class="semester-count">所选周 {{ courseCount }} 门次</text>
        </view>
        <view class="week-navigation">
          <button class="icon-button" role="button" :tabindex="selectedWeek === 1 ? -1 : 0" aria-label="上一周" :disabled="selectedWeek === 1" @click="chooseWeek(selectedWeek - 1)">
            <WdIcon name="arrow-left" size="32rpx" />
          </button>
          <button class="week-center" role="button" tabindex="0" :aria-expanded="weekPickerOpen" @click="weekPickerOpen = true">
            <view class="week-title" :class="weekMotion" @animationend="weekMotion = ''">
              <text>第 {{ selectedWeek }} 周</text><WdIcon name="arrow-down" size="22rpx" />
            </view>
            <text class="week-range" :class="weekMotion">{{ weekRange }}</text>
          </button>
          <button class="icon-button" role="button" :tabindex="selectedWeek === settings.totalWeeks ? -1 : 0" aria-label="下一周" :disabled="selectedWeek === settings.totalWeeks" @click="chooseWeek(selectedWeek + 1)">
            <WdIcon name="arrow-right" size="32rpx" />
          </button>
        </view>
        <view class="view-toolbar">
          <view class="view-switch">
            <view class="mode-track" aria-hidden="true" :class="{ right: viewMode === 'week' }" />
            <button role="button" tabindex="0" :class="{ selected: viewMode === 'day' }" :aria-pressed="viewMode === 'day'" @click="viewMode = 'day'">
              日程
            </button>
            <button role="button" tabindex="0" :class="{ selected: viewMode === 'week' }" :aria-pressed="viewMode === 'week'" @click="viewMode = 'week'">
              周表
            </button>
          </view>
          <button v-if="inSemester" class="today-button" role="button" tabindex="0" @click="goToday">
            {{ selectedDayIsToday ? '今天' : '回到今天' }}
          </button>
          <text v-else class="outside-semester">{{ todaySchedule.winterVacation ? '当前为寒假，以下保留历史课表' : '当前不在教学周内' }}</text>
        </view>
        <view v-if="viewMode === 'day'" class="date-strip">
          <view class="date-track" aria-hidden="true" :style="{ transform: `translateX(${(selectedDay - 1) * 100}%)` }" />
          <button v-for="(day, index) in days" :key="day.name" class="date-option" role="button" tabindex="0" :class="{ active: selectedDay === index + 1, today: inSemester && index + 1 === weekdayOf(clock) && selectedWeek === weekNow }" :aria-label="`${day.name}，${day.date}${day.notice.label ? `，${day.notice.label}` : ''}`" :aria-pressed="selectedDay === index + 1" @click="selectedDay = index + 1">
            <text class="date-weekday">{{ day.name.slice(-1) }}</text>
            <text class="date-number">{{ dates[index]?.getDate() }}</text>
            <text v-if="day.notice.label" class="schedule-label">{{ day.notice.label }}</text>
            <view class="date-dot" :class="{ occupied: day.courses.length > 0 }" />
          </button>
        </view>
      </view>

      <CampusState v-if="pendingPersonal" :title="academic.unavailableTitle" :description="academic.unavailableDetail" icon="calendar-line">
        <button v-if="academic.school" class="ny-button-secondary" @click="academic.refresh()">
          重新读取
        </button>
      </CampusState>

      <view v-if="localAdjustments.length" class="occurrence-changes">
        <button class="occurrence-toggle" role="button" tabindex="0" :aria-expanded="occurrenceChangesOpen" :aria-controls="occurrenceChangesOpen ? 'timetable-occurrence-list' : undefined" @click="occurrenceChangesOpen = !occurrenceChangesOpen">
          <text>{{ viewMode === 'week' ? '本周' : '当天' }}调整 {{ localAdjustments.length }} 次</text>
          <text class="occurrence-toggle-action">{{ occurrenceChangesOpen ? '收起' : '查看变更' }}</text>
        </button>
        <view v-if="occurrenceChangesOpen" id="timetable-occurrence-list" class="occurrence-list">
          <view v-for="{ course, adjustment } in localAdjustments" :key="`${adjustment.originalDate}/${adjustment.courseId}`" class="occurrence-change">
            <view class="option-copy">
              <text class="row-title">{{ course.name }}</text>
              <text class="row-description">
                {{ formatDate(localDate(adjustment.originalDate)) }} 第 {{ sectionSpan(course) }} 节
                <template v-if="adjustment.change.kind === 'move'">
                  → {{ formatDate(localDate(adjustment.change.date)) }} 第 {{ sectionSpan(adjustment.change) }} 节 · {{ (adjustment.change.room ?? course.room) || '地点待定' }}
                </template>
                <template v-else> · 已停这次</template>
              </text>
            </view>
            <button class="occurrence-undo" role="button" tabindex="0" :aria-label="`撤销本次调整 ${course.name} ${adjustment.originalDate}`" @click="openOccurrenceEditor(adjustment.courseId, adjustment.originalDate, 'undo')">
              撤销本次调整
            </button>
          </view>
        </view>
      </view>

      <CampusState v-if="emptyCustomSemester" title="本学期暂无课程" icon="calendar-line" />
      <view v-else-if="viewMode === 'day'" class="agenda">
        <view class="section-heading">
          <view><text class="section-title">{{ selectedDayIsToday ? '今天的课程' : selectedDateLabel }}</text><text class="section-caption">{{ WEEKDAYS[selectedDay - 1] }}{{ pendingPersonal ? '' : ` · ${selectedDayCourses.length} 门次课程` }}</text></view>
        </view>
        <view v-if="selectedSchedule.schedule.kind === 'makeup'" class="schedule-note">
          {{ selectedNotice.title }} · {{ selectedNotice.description }}
        </view>
        <CampusState v-if="!pendingPersonal && !selectedDayCourses.length && selectedNotice.title" :title="selectedNotice.title" :description="selectedNotice.description" icon="calendar-line" />
        <CampusState v-else-if="!pendingPersonal && !selectedDayCourses.length" title="当天没有课程" icon="calendar-line" />
        <view v-else-if="selectedDayCourses.length" class="agenda-list">
          <button v-for="course in selectedDayCourses" :key="course.id" class="agenda-course" role="button" tabindex="0" :class="{ finished: courseStatus(course) === '已结束' }" @click="openCourse(course, selectedDayDate)">
            <view class="agenda-time">
              <text class="time-start">{{ sectionRange(course).start }}</text>
              <text class="time-end">{{ sectionRange(course).end }}</text>
            </view>
            <view class="agenda-content" :class="courseColor(course)">
              <view class="course-meta">
                <text>第 {{ sectionSpan(course) }} 节</text><text v-if="courseStatus(course)" class="course-status" :class="{ ongoing: courseStatus(course) === '进行中' }">{{ courseStatus(course) }}</text>
                <text v-if="course.localOccurrence" class="course-adjusted">本机调课</text>
              </view>
              <text class="agenda-name">{{ course.name }}</text>
              <view class="agenda-location">
                <WdIcon name="location" size="25rpx" /><text>{{ course.source === 'school' && course.previousRoom ? `${course.previousRoom} → ${course.room}` : course.room || '地点待定' }}</text>
              </view>
              <text v-if="course.teacher" class="agenda-teacher">{{ course.teacher }}</text>
            </view>
            <WdIcon name="arrow-right" size="25rpx" custom-class="agenda-arrow" />
          </button>
        </view>
      </view>

      <view v-else class="weekly">
        <text class="week-help">点课次看详情 · 点日期看日程</text>
        <view v-if="wholeWeekIsExam" class="schedule-note">
          集中考试周 · 正常课程停课。原课表和个人设置仍保留，具体考试安排请查看最新通知。
        </view>
        <view v-else-if="wholeWeekIsHoliday" class="schedule-note">
          学校假期 · 正常课程停课，周六、周日也在放假范围内。
        </view>
        <view v-else-if="!pendingPersonal && !courseCount" class="empty-week">
          {{ usePersonal ? '本周暂无课程。试试切换周次。' : '本周暂无课程。试试切换周次，或添加个人课程。' }}
        </view>
        <view class="grid-wrap">
          <view class="sections-head">
            <text>节次</text>
            <text class="section-head-time">时间</text>
          </view>
          <view v-for="section in SECTION_TIMES" :key="section.section" class="section-cell" :style="{ gridRow: section.section + 1 }">
            <text class="section-number">{{ section.section }}</text>
            <text class="section-time">{{ section.start }}</text>
            <text class="section-time section-end">{{ section.end }}</text>
          </view>
          <template v-for="(day, dayIndex) in days" :key="day.name">
            <button class="day-head" role="button" tabindex="0" :style="{ gridColumn: dayIndex + 2 }" :class="{ today: inSemester && dayIndex + 1 === weekdayOf(clock) && selectedWeek === weekNow }" :aria-label="`${day.name}，${day.date}${day.notice.label ? `，${day.notice.label}` : ''}，查看当日日程`" @click="selectedDay = dayIndex + 1; viewMode = 'day'">
              <text>{{ day.name }}</text><text class="day-date">{{ day.date }}</text>
              <text v-if="day.notice.label" class="schedule-label">{{ day.notice.label }}</text>
            </button>
            <view v-for="section in SECTION_TIMES" :key="section.section" class="track-cell" :style="{ gridColumn: dayIndex + 2, gridRow: section.section + 1 }" />
            <button v-for="block in day.blocks" :key="block.courses[0]!.id" class="course-block" role="button" tabindex="0" :class="[courseColor(block.courses[0]!), { 'overlapping-block': block.courses.length > 1, 'single-section': block.startSection === block.endSection }]" :style="weekBlockStyle(block, dayIndex)" :aria-label="block.courses.length > 1 ? `${block.courses.length}门重叠课程，点击选择查看` : `${block.courses[0]!.name}，${block.courses[0]!.room || '地点待定'}${block.courses[0]!.localOccurrence ? '，本机调课' : ''}`" @click="openWeekBlock(block, dates[dayIndex]!)">
              <template v-if="block.courses.length > 1">
                <text class="overlapping-count">{{ block.courses.length }}门重叠</text>
                <text v-for="course in block.courses.slice(0, 2)" :key="course.id" class="overlapping-name">{{ course.name }}</text>
                <text class="overlapping-hint">点击查看</text>
              </template>
              <template v-else>
                <text v-if="block.courses[0]!.localOccurrence" class="block-adjusted" aria-hidden="true">调</text>
                <text class="block-name">{{ block.courses[0]!.name }}</text>
                <text v-if="block.courses[0]!.weekDetails" class="block-room">{{ block.courses[0]!.teacher }}</text>
                <text v-if="block.endSection > block.startSection" class="block-room">{{ block.courses[0]!.room || '地点待定' }}</text>
              </template>
            </button>
          </template>
        </view>
      </view>

      <view v-if="!usePersonal" class="timetable-footer">
        <button class="ny-button-secondary" role="button" tabindex="0" @click="addCourse">
          <WdIcon name="plus" size="30rpx" />添加个人课程
        </button>
        <text class="footer-note">{{ store.isBundledSemester ? '专业课程为示例 · 点击课程可调整信息' : '点击课程可调整信息' }}</text>
      </view>
    </template>

    <WdPopup v-model="weekPickerOpen" position="bottom" :duration="reducedMotion ? 0 : 220" safe-area-inset-bottom>
      <view class="sheet">
        <view class="sheet-heading">
          <view><text class="sheet-title">跳转到教学周</text></view><button class="icon-button" role="button" tabindex="0" aria-label="关闭周次选择" @click="weekPickerOpen = false">
            <WdIcon name="close" size="32rpx" />
          </button>
        </view>
        <view class="week-grid">
          <button v-for="week in weekOptions" :key="week" class="week-option" role="button" tabindex="0" :class="{ active: selectedWeek === week }" :aria-pressed="selectedWeek === week" @click="chooseWeek(week)">
            <text>{{ week }}</text><text v-if="inSemester && week === weekNow" class="week-current">本周</text>
          </button>
        </view>
      </view>
    </WdPopup>

    <WdPopup v-model="overlappingOpen" position="bottom" :duration="reducedMotion ? 0 : 220" safe-area-inset-bottom>
      <view class="sheet">
        <view class="sheet-heading">
          <view><text class="sheet-title">同时段的课程</text><text class="overlapping-description">{{ usePersonal ? '以下课程的时间有重叠，选择一门查看详情。' : '以下课程的时间有重叠，选择一门查看详情或调整安排。' }}</text></view>
          <button class="icon-button" role="button" tabindex="0" aria-label="关闭重叠课程列表" @click="overlappingOpen = false">
            <WdIcon name="close" size="32rpx" />
          </button>
        </view>
        <button v-for="course in overlappingCourses" :key="course.id" class="setting-row" role="button" tabindex="0" @click="openCourse(course, overlappingDate!)">
          <view class="option-copy">
            <text class="row-title">{{ course.name }}</text>
            <text class="row-description">第 {{ sectionSpan(course) }} 节 · {{ course.room || '地点待定' }}</text>
          </view>
          <WdIcon name="arrow-right" size="26rpx" />
        </button>
      </view>
    </WdPopup>

    <WdPopup v-model="detailOpen" position="bottom" :duration="reducedMotion ? 0 : 220" safe-area-inset-bottom>
      <view v-if="detailCourse" class="sheet">
        <view class="sheet-heading">
          <view><text class="eyebrow">{{ detailCourse.source === 'school' ? '教务课程' : detailCourse.source === 'class-template' ? '专业课程' : '个人课程' }}</text><text class="sheet-title">{{ detailCourse.name }}</text></view><button class="icon-button" role="button" tabindex="0" aria-label="关闭课程详情" @click="detailOpen = false">
            <WdIcon name="close" size="32rpx" />
          </button>
        </view>
        <view v-if="detailCourse.topic" class="detail-line">
          <text class="detail-label">本周专题</text><text class="detail-value">{{ detailCourse.topic }}</text>
        </view>
        <view v-if="detailSchedule" class="detail-schedule">
          <text>{{ detailCourse.source !== 'school' && detailDate ? `${formatDate(detailDate)} · ` : '' }}{{ detailSchedule.weekday }} · 第 {{ detailSchedule.sections }} 节</text>
          <text v-for="time in detailSchedule.times" :key="time" class="detail-time">{{ time }}</text>
        </view>
        <view v-for="row in detailMetadata" :key="row.label" class="detail-line">
          <text class="detail-label">{{ row.label }}</text><text class="detail-value">{{ row.value }}</text>
        </view>
        <view v-if="detailLocalOccurrence" class="occurrence-actions">
          <text v-if="detailCourse.source !== 'school' && detailCourse.localOccurrence" class="row-description">本机单次调课 · 原日期 {{ formatDate(localDate(detailLocalOccurrence.originalDate)) }}</text>
          <view class="occurrence-action-row">
            <button class="ny-button" role="button" tabindex="0" @click="openOccurrenceEditor(detailLocalOccurrence.courseId, detailLocalOccurrence.originalDate, 'move')">
              只改这一次
            </button>
            <button class="ny-button-secondary" role="button" tabindex="0" @click="openOccurrenceEditor(detailLocalOccurrence.courseId, detailLocalOccurrence.originalDate, 'cancel')">
              停这一次
            </button>
          </view>
          <button v-if="detailCourse.source !== 'school' && detailCourse.localOccurrence" class="text-button" role="button" tabindex="0" @click="openOccurrenceEditor(detailLocalOccurrence.courseId, detailLocalOccurrence.originalDate, 'undo')">
            撤销本次调整
          </button>
        </view>
        <view class="related-entries">
          <button v-if="detailCourseContext" class="setting-row" @click="openCourseDiscussions">
            <view class="option-copy">
              <text class="row-title">同学讨论</text><text class="row-description">{{ detailDiscussionCount ? `${detailDiscussionCount} 条课程相关讨论` : '交流课堂上的问题与想法' }}</text>
            </view><WdIcon name="arrow-right" size="26rpx" />
          </button>
          <button class="setting-row" @click="openCourseResources">
            <view class="option-copy">
              <text class="row-title">学习资源</text><text class="row-description">{{ courseResourceCatalog.status === 'unavailable' ? '暂时无法确认资源' : detailResourceCount ? `${detailResourceCount} 项课程相关资源` : '查找这门课的学习资料' }}</text>
            </view><WdIcon name="arrow-right" size="26rpx" />
          </button>
        </view>
        <template v-if="detailCourse.source !== 'school'">
          <button class="ny-button-secondary" @click="editCourse">
            编辑课程
          </button>
          <button class="text-button danger" @click="removeCourse">
            {{ detailCourse.source === 'class-template' ? '从我的课表移除' : '删除个人课程' }}
          </button>
        </template>
      </view>
    </WdPopup>

    <WdPopup v-if="!usePersonal" v-model="settingsOpen" position="bottom" :duration="reducedMotion ? 0 : 220" safe-area-inset-bottom>
      <view class="sheet">
        <view class="sheet-heading">
          <button v-if="settingsSection !== 'settings'" class="icon-button settings-back" role="button" tabindex="0" :aria-label="settingsSection === 'semesters' ? '返回课表设置' : '返回学期管理'" @click="showSettings(settingsSection === 'semesters' ? 'settings' : 'semesters')">
            <WdIcon name="arrow-left" size="32rpx" />
          </button>
          <view><text class="sheet-title">{{ settingsTitle }}</text></view>
          <button class="icon-button" role="button" tabindex="0" aria-label="关闭课表设置" @click="settingsOpen = false">
            <WdIcon name="close" size="32rpx" />
          </button>
        </view>
        <template v-if="settingsSection === 'settings'">
          <button class="setting-row" role="button" tabindex="0" @click="showSettings('semesters')">
            <view class="option-copy">
              <text class="row-title">学期管理</text><text class="row-description">{{ currentSemesterLabel }}</text>
            </view><WdIcon name="arrow-right" size="26rpx" />
          </button>
          <button v-if="store.isBundledSemester" class="setting-row" role="button" tabindex="0" @click="openProfileSetup">
            <view class="option-copy">
              <text class="row-title">专业与分组</text><text class="row-description">{{ selectedProfileTitle }}</text>
            </view><WdIcon name="arrow-right" size="26rpx" />
          </button>
          <text class="settings-label">本学期备份</text>
          <button class="setting-row" role="button" tabindex="0" @click="saveBackup">
            <view class="option-copy">
              <text class="row-title">{{ store.backup ? '更新当前备份' : '保存一份备份' }}</text><text class="row-description">保留本学期的课程及单次调整</text>
            </view><WdIcon name="arrow-right" size="26rpx" />
          </button>
          <button v-if="store.backup" class="setting-row" role="button" tabindex="0" @click="restoreBackup">
            <view class="option-copy">
              <text class="row-title">恢复我的备份</text><text class="row-description">上次备份于 {{ backupTime(store.backup.createdAt) }}</text>
            </view><WdIcon name="arrow-right" size="26rpx" />
          </button>
          <template v-if="store.isBundledSemester && store.classProfile">
            <text class="settings-label">专业课程</text>
            <button class="setting-row" role="button" tabindex="0" @click="restore">
              <view class="option-copy">
                <text class="row-title">恢复专业课表</text><text class="row-description">撤销专业课程的个人调整，保留新增课程</text>
              </view><WdIcon name="arrow-right" size="26rpx" />
            </button>
          </template>
          <text class="settings-note">课表和备份保存在当前设备。恢复操作前会再次与你确认。</text>
        </template>
        <template v-else-if="settingsSection === 'semesters'">
          <view class="semester-current-card">
            <text class="semester-caption">当前学期</text>
            <text class="semester-start">{{ currentSemesterLabel }}</text>
            <text class="semester-note">首页按当前学期显示课程。</text>
          </view>
          <view v-if="store.semesterArchives.length" class="semester-history">
            <text class="settings-label">其他学期</text>
            <view v-for="term in store.semesterArchives" :key="term.id" class="semester-item">
              <view class="option-copy">
                <text class="row-title">{{ term.semesterStartDate }} 开课</text>
                <text class="row-description">{{ term.totalWeeks }} 周</text>
              </view>
              <button class="semester-switch" role="button" tabindex="0" :aria-label="`设为当前 ${term.semesterStartDate}`" @click="applySemesterChange(() => store.switchSemester(term.id))">
                设为当前
              </button>
            </view>
          </view>
          <text v-if="semesterError" class="semester-error" role="status" aria-live="polite">{{ semesterError }}</text>
          <button v-if="semesterReloadRequired" class="ny-button-secondary semester-submit" role="button" tabindex="0" @click="reloadSemesterStorage">
            重新读取课表
          </button>
          <button class="ny-button semester-submit" role="button" tabindex="0" @click="startSemester">
            新建学期
          </button>
        </template>
        <template v-else>
          <text class="semester-note">创建后进入空白课表，原学期的课程和调整会保留。</text>
          <view class="semester-field">
            <text class="row-title">开课日期</text>
            <picker class="semester-date-picker" mode="date" :value="semesterStart || dateKey(now)" @change="semesterStart = String($event.detail.value); semesterError = ''">
              <view class="semester-value semester-date-control" role="button" tabindex="0" :aria-label="semesterStart ? `开课日期 ${semesterStart}` : '开课日期'">
                <text>{{ semesterStart || '请选择周一' }}</text>
                <WdIcon name="arrow-right" size="25rpx" />
              </view>
            </picker>
          </view>
          <view class="semester-field semester-weeks">
            <text class="row-title">教学周数</text>
            <input v-model="semesterWeeks" class="semester-value" type="number" aria-label="教学周数" placeholder="1–52 周" @input="semesterError = ''">
          </view>
          <text v-if="semesterError" class="semester-error" role="status" aria-live="polite">{{ semesterError }}</text>
          <button v-if="semesterReloadRequired" class="ny-button-secondary semester-submit" role="button" tabindex="0" @click="reloadSemesterStorage">
            重新读取课表
          </button>
          <button class="ny-button semester-submit" role="button" tabindex="0" @click="createSemester">
            创建并设为当前
          </button>
        </template>
      </view>
    </WdPopup>
  </view>
</template>

<style scoped src="./period-motion.css"></style>

<style scoped>
.timetable { min-height: 100vh; padding-bottom: env(safe-area-inset-bottom); background: var(--ny-paper); color: var(--ny-ink); }
.timetable [tabindex="0"]:focus-visible { outline: 2px solid var(--ny-purple); outline-offset: -2px; }
.timetable-top { padding: 6px 16px 8px; border-bottom: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.source-row { display: flex; align-items: center; justify-content: space-between; min-height: 44px; gap: 8px; }
.source-copy { display: flex; flex-wrap: wrap; align-items: baseline; min-width: 0; gap: 2px 8px; line-height: 1.45; }
.source-title { color: var(--ny-ink); font-size: 16px; font-weight: 700; }
.source-profile { min-width: 0; color: var(--ny-ink-secondary); font-size: 12px; overflow-wrap: anywhere; }
.source-row .source-settings { width: 44px; height: 44px; margin-right: -10px; color: var(--ny-purple); }
.source-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.academic-entry { display: flex; align-items: center; box-sizing: border-box; min-width: 0; max-width: 100%; min-height: 44px; margin: 0; padding: 5px 9px; border: 1rpx solid var(--ny-line); border-radius: 8px; background: var(--ny-surface); color: var(--ny-purple); font-size: 12px; line-height: 1.45; text-align: left; white-space: normal; overflow-wrap: anywhere; }
.icon-button { display: flex; flex-shrink: 0; align-items: center; justify-content: center; width: 88rpx; height: 88rpx; margin: 0; padding: 0; background: transparent; color: var(--ny-ink-secondary); }
.eyebrow { display: block; color: var(--ny-purple); font-size: 12px; font-weight: 600; letter-spacing: 2rpx; }
.section-title { display: block; font-size: 34rpx; font-weight: 700; line-height: 1.45; }
.option-copy { flex: 1; min-width: 0; }
.text-button { display: flex; align-items: center; justify-content: center; min-height: 88rpx; margin: 12rpx 0 0; background: transparent; color: var(--ny-purple); font-size: 26rpx; font-weight: 500; }
.calendar-controls { padding: 8px 16px 10px; border-bottom: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.semester-line { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 5px 10px; color: var(--ny-ink-secondary); font-size: 12px; line-height: 1.4; }
.semester-count { color: var(--ny-purple); white-space: nowrap; }
.week-navigation { display: flex; align-items: center; justify-content: space-between; margin: 4px -8px; }
.week-navigation > .icon-button { width: 44px; height: 44px; }
.week-center { min-height: 44px; margin: 0; padding: 3px 8px; background: transparent; color: var(--ny-ink); line-height: 1.35; }
.week-title { display: flex; align-items: center; justify-content: center; gap: 6px; font-size: 20px; font-weight: 700; }
.week-range { display: block; margin-top: 2px; color: var(--ny-ink-secondary); font-size: 12px; font-weight: 400; }
.view-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.mode-track { position: absolute; top: 2px; bottom: 2px; left: 2px; width: calc(50% - 3px); border-radius: 6px; background: var(--ny-surface); pointer-events: none; }
.mode-track.right { transform: translateX(calc(100% + 2px)); }
.view-switch { position: relative; display: grid; grid-template-columns: repeat(2, 1fr); flex-shrink: 0; gap: 2px; padding: 2px; border-radius: 8px; background: var(--ny-surface-tint); }
.view-switch button, .today-button { display: flex; align-items: center; justify-content: center; }
.view-switch button { min-width: 44px; min-height: 44px; margin: 0; padding: 2px 6px; border-radius: 6px; background: transparent; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.4; font-weight: 500; }
.view-switch button.selected { color: var(--ny-purple); font-weight: 650; }
.today-button { min-height: 44px; margin: 0; padding: 4px 0 4px 8px; background: transparent; color: var(--ny-purple); font-size: 13px; line-height: 1.4; }
.outside-semester { min-width: 0; color: var(--ny-ink-secondary); font-size: 12px; line-height: 1.4; text-align: right; }
.date-strip { position: relative; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); margin-top: 10px; }
.date-option { display: flex; flex-direction: column; align-items: center; gap: 7rpx; margin: 0 3rpx; padding: 12rpx 0 11rpx; border: 1rpx solid transparent; border-radius: 14rpx; background: transparent; color: var(--ny-ink-secondary); line-height: 1.4; font-weight: 400; }
.date-weekday { font-size: 23rpx; }
.date-number { color: var(--ny-ink); font-size: 30rpx; font-weight: 650; }
.date-dot { width: 7rpx; height: 7rpx; border-radius: 50%; background: transparent; }
.date-dot.occupied { background: var(--ny-ink-tertiary); }
.date-option.today:not(.active) { border-color: var(--ny-line); }
.date-option.active, .date-option.active .date-number { color: var(--ny-purple); font-weight: 700; }
.date-option.active .date-dot.occupied { background: var(--ny-purple); }
.agenda { padding: 22rpx 32rpx 0; }
.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 20rpx; margin-bottom: 26rpx; }
.section-caption { display: block; color: var(--ny-ink-secondary); font-size: 23rpx; font-weight: 400; line-height: 1.6; }
.section-heading .section-caption { margin-top: 5rpx; }
.agenda-course { display: flex; align-items: center; gap: 22rpx; width: 100%; margin: 0; padding: 28rpx 0; border-top: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink); text-align: left; line-height: 1.5; font-weight: 400; }
.agenda-time { display: flex; flex-shrink: 0; flex-direction: column; align-self: flex-start; gap: 7rpx; width: 100rpx; padding-top: 4rpx; }
.time-start { font-size: 31rpx; font-weight: 650; letter-spacing: -.6rpx; }
.time-end { color: var(--ny-ink-secondary); font-size: 23rpx; }
.agenda-content { flex: 1; min-width: 0; padding: 0 0 0 24rpx; border-left: 5rpx solid var(--course-accent); background: transparent !important; color: var(--ny-ink) !important; }
.course-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 12rpx; color: var(--ny-ink-secondary); font-size: 22rpx; }
.course-status { font-size: 20rpx; }
.course-status.ongoing { padding: 2rpx 10rpx; border-radius: 5rpx; background: var(--ny-surface-tint); color: var(--ny-purple); }
.course-adjusted { display: inline-block; padding: 2rpx 8rpx; border-radius: 5rpx; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 20rpx; font-weight: 650; }
.agenda-name { display: block; margin-top: 10rpx; font-size: 31rpx; font-weight: 700; line-height: 1.55; overflow-wrap: anywhere; }
.agenda-location { display: flex; align-items: center; gap: 7rpx; margin-top: 12rpx; color: var(--ny-ink-secondary); font-size: 24rpx; }
.agenda-location > text { flex: 1; min-width: 0; overflow-wrap: anywhere; word-break: break-word; }
.agenda-location :deep(.wd-icon) { flex-shrink: 0; }
.agenda-teacher { display: block; margin-top: 5rpx; color: var(--ny-ink-secondary); font-size: 23rpx; overflow-wrap: anywhere; word-break: break-word; }
.finished .agenda-name { color: var(--ny-ink-secondary); }
.weekly { padding: 10px 10px 0; }
.week-help { display: block; margin: 0 4px 8px; color: var(--ny-ink-secondary); font-size: 12px; line-height: 1.4; }
.empty-week { padding: 22rpx 12rpx; color: var(--ny-ink-secondary); font-size: 24rpx; }
.grid-wrap { box-sizing: border-box; display: grid; grid-template-columns: 39px repeat(7, minmax(0, 1fr)); grid-template-rows: 48px repeat(12, 50px); width: 100%; max-width: 100%; border: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.sections-head, .day-head { box-sizing: border-box; height: 48px; border-bottom: 1rpx solid var(--ny-line); }
.schedule-label { display: block; font-size: 18rpx; line-height: 1.4; color: var(--ny-purple); }
.date-option.active .schedule-label { color: inherit; }
.schedule-note { padding: 18rpx 24rpx; margin-bottom: 22rpx; background: var(--ny-surface-tint); color: var(--ny-ink-secondary); font-size: 23rpx; line-height: 1.7; }
.sections-head { grid-column: 1; grid-row: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; background: var(--ny-paper); color: var(--ny-ink-secondary); font-size: 11px; white-space: nowrap; }
.section-head-time { color: var(--ny-ink-secondary); font-size: 9px; }
.section-cell { grid-column: 1; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2rpx; min-height: 0; border-bottom: 1rpx solid var(--ny-line); background: var(--ny-paper); color: var(--ny-ink-secondary); line-height: 1.3; }
.section-number { margin-bottom: 2px; font-size: 12px; font-weight: 650; }
.section-time { color: var(--ny-ink-secondary); font-size: 9px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.day-head { grid-row: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; width: 100%; min-width: 0; margin: 0; padding: 0; border-radius: 0; background: transparent; color: var(--ny-ink-secondary); font-size: 11px; line-height: 1.35; font-weight: 550; white-space: nowrap; }
.day-date { font-size: 9px; font-weight: 400; font-variant-numeric: tabular-nums; }
.day-head .schedule-label { font-size: 9px; }
.day-head.today { background: var(--ny-surface-tint); color: var(--ny-purple); font-weight: 650; }
.track-cell { box-sizing: border-box; min-width: 0; min-height: 0; border-bottom: 1rpx solid var(--ny-line); border-left: 1rpx solid var(--ny-line); }
.course-block { z-index: 1; align-self: stretch; box-sizing: border-box; width: auto; min-width: 0; min-height: 0; margin: 3px 1px; overflow: hidden; padding: 2px; border-left: 2px solid var(--course-accent); border-radius: 5px; text-align: left; white-space: normal; }
.block-name, .block-room { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; overflow-wrap: anywhere; word-break: break-all; }
.block-name { font-size: 11px; font-weight: 650; line-height: 1.3; -webkit-line-clamp: var(--course-lines); }
.block-room { margin-top: 3px; font-size: 9px; font-weight: 400; line-height: 1.35; -webkit-line-clamp: 2; }
.block-adjusted { display: block; width: fit-content; margin-bottom: 1px; padding: 0 2px; border: 1rpx solid currentColor; border-radius: 2px; font-size: 9px; line-height: 1.1; }
.overlapping-block { border-top: 2px solid var(--course-accent); }
.overlapping-count { display: block; font-size: 10px; font-weight: 700; line-height: 1.35; overflow-wrap: anywhere; }
.overlapping-name { display: -webkit-box; overflow: hidden; margin-top: 4px; font-size: 10px; font-weight: 500; line-height: 1.3; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow-wrap: anywhere; }
.overlapping-hint { display: block; margin-top: 4px; font-size: 9px; font-weight: 400; line-height: 1.3; }
.single-section .overlapping-name { display: none; }
.overlapping-description { display: block; margin-top: 12rpx; color: var(--ny-ink-secondary); font-size: 24rpx; line-height: 1.75; }
.tone-blue { --course-accent: #2363b4; background: #bdd7f5; color: #17436f; }
.tone-teal { --course-accent: #087e8d; background: #ade5e8; color: #15535a; }
.tone-amber { --course-accent: #ad6b0c; background: #f2d693; color: #6f470e; }
.tone-coral { --course-accent: #c65e48; background: #f3bfac; color: #813b30; }
.tone-green { --course-accent: #248953; background: #b5e4c3; color: #285c35; }
.tone-rose { --course-accent: #b63f7d; background: #ebbeda; color: #783050; }
.tone-violet { --course-accent: #7c4dc4; background: #d7bef1; color: #522d84; }
.tone-indigo { --course-accent: #5753b5; background: #c9c6ef; color: #383e78; }
.timetable-footer { padding: 28rpx 36rpx 44rpx; }
.footer-note { display: block; margin-top: 24rpx; color: var(--ny-ink-tertiary); font-size: 21rpx; line-height: 1.7; text-align: center; }
.sheet { box-sizing: border-box; overflow-y: auto; max-height: 82vh; padding: 32rpx 36rpx 40rpx; background: var(--ny-surface); color: var(--ny-ink); }
.sheet-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 12rpx; margin-bottom: 26rpx; }
.sheet-heading > view { flex: 1; min-width: 0; }
.sheet-heading .icon-button { margin: -10rpx -18rpx 0 0; }
.sheet-title { display: block; margin-top: 10rpx; font-size: 38rpx; font-weight: 700; line-height: 1.5; overflow-wrap: anywhere; }
.week-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 14rpx; }
.week-option { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 104rpx; width: 100%; margin: 0; padding: 12rpx 0; border: 1rpx solid var(--ny-line); border-radius: 12rpx; background: transparent; color: var(--ny-ink); font-size: 29rpx; line-height: 1.5; font-weight: 500; }
.week-option.active { border-color: var(--ny-purple); background: var(--ny-purple); color: #fff; }
.week-current { font-size: 18rpx; }
.detail-schedule { display: flex; flex-direction: column; gap: 5rpx; padding: 24rpx 26rpx; border-left: 5rpx solid var(--ny-purple); background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 25rpx; }
.detail-time { font-size: 33rpx; font-weight: 650; }
.detail-line { display: flex; justify-content: space-between; gap: 28rpx; padding: 22rpx 0; border-bottom: 1rpx solid var(--ny-line); font-size: 25rpx; }
.detail-label { flex-shrink: 0; color: var(--ny-ink-secondary); }
.detail-value { text-align: right; overflow-wrap: anywhere; }
.occurrence-actions { display: flex; flex-direction: column; gap: 12rpx; margin-top: 24rpx; }
.occurrence-action-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16rpx; }
.occurrence-action-row button { box-sizing: border-box; width: 100%; margin: 0; padding-left: 10rpx; padding-right: 10rpx; }
.occurrence-changes { margin: 8px 16px 0; border: 1rpx solid var(--ny-line); border-radius: 8px; background: var(--ny-surface); }
.occurrence-toggle { display: flex; align-items: center; justify-content: space-between; gap: 6px; box-sizing: border-box; width: 100%; min-height: 44px; margin: 0; padding: 4px 10px; background: transparent; color: var(--ny-ink); font-size: 13px; font-weight: 650; line-height: 1.4; text-align: left; }
.occurrence-toggle-action { flex-shrink: 0; color: var(--ny-purple); font-size: 12px; font-weight: 500; }
.occurrence-list { padding: 0 10px; border-top: 1rpx solid var(--ny-line); }
.occurrence-change { display: flex; align-items: center; gap: 10rpx; justify-content: space-between; padding: 12rpx 0; }
.occurrence-change + .occurrence-change { border-top: 1rpx solid var(--ny-line); }
.occurrence-change .option-copy { min-width: 0; overflow-wrap: anywhere; }
.occurrence-undo { flex-shrink: 0; min-height: 44px; margin: 0; padding: 0 8rpx; background: transparent; color: var(--ny-purple); font-size: 24rpx; line-height: 44px; }
.related-entries { margin: 22rpx 0 30rpx; }
.setting-row { display: flex; align-items: center; justify-content: space-between; gap: 24rpx; width: 100%; margin: 0; padding: 24rpx 0; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink-tertiary); text-align: left; line-height: 1.6; }
.row-title { display: block; color: var(--ny-ink); font-size: 28rpx; font-weight: 600; }
.row-description { display: block; margin-top: 5rpx; color: var(--ny-ink-secondary); font-size: 23rpx; font-weight: 400; }
.settings-label { display: block; margin-top: 28rpx; color: var(--ny-purple); font-size: 22rpx; font-weight: 600; }
.settings-note { display: block; margin-top: 28rpx; color: var(--ny-ink-secondary); font-size: 23rpx; line-height: 1.75; }
.sheet-heading .settings-back { margin: -10rpx 0 0 -18rpx; }
.semester-current-card { padding: 14px; border: 1rpx solid var(--ny-line); border-radius: 10px; background: var(--ny-surface-tint); }
.semester-caption { display: block; color: var(--ny-purple); font-size: 12px; font-weight: 650; }
.semester-start { display: block; margin: 5px 0; color: var(--ny-ink); font-size: 16px; font-weight: 700; line-height: 1.5; overflow-wrap: anywhere; }
.semester-note { display: block; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.5; }
.semester-item { display: flex; align-items: center; gap: 12px; justify-content: space-between; padding: 9px 0; border-bottom: 1rpx solid var(--ny-line); }
.semester-item .option-copy { min-width: 0; overflow-wrap: anywhere; }
.semester-switch { flex: none; min-height: 44px; margin: 0; padding: 6px 12px; border-radius: 8px; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 13px; line-height: 1.3; }
.semester-field { margin-top: 16px; }
.semester-value { box-sizing: border-box; min-height: 44px; margin-top: 5px; padding: 8px 12px; border: 1rpx solid var(--ny-line); border-radius: 8px; background: var(--ny-surface-tint); color: var(--ny-ink); font-size: 15px; line-height: 1.5; }
.semester-date-control { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.semester-error { display: block; margin-top: 12px; color: var(--ny-danger); font-size: 13px; line-height: 1.5; }
.semester-submit { width: 100%; margin-top: 16px; }
.danger { color: var(--ny-danger); }
@media (max-width: 360px) {
  .timetable-top, .calendar-controls { padding-left: 12px; padding-right: 12px; }
  .source-row .source-settings { margin-right: -6px; }
  .grid-wrap { grid-template-columns: 35px repeat(7, minmax(0, 1fr)); }
  .block-name { font-size: 10px; }
}
@media (prefers-color-scheme: dark) {
  .week-option.active { color: #241332; }
  .tone-blue { --course-accent: #82b5fa; background: #203955; color: #d4e7ff; }
  .tone-teal { --course-accent: #60c8d1; background: #21494f; color: #cdf6f4; }
  .tone-amber { --course-accent: #e3b24e; background: #4f3e22; color: #ffe9b0; }
  .tone-coral { --course-accent: #f09a83; background: #55342e; color: #ffe1d4; }
  .tone-green { --course-accent: #80d19b; background: #244432; color: #d8f5dc; }
  .tone-rose { --course-accent: #e394bd; background: #512c43; color: #ffe0f1; }
  .tone-violet { --course-accent: #b79be9; background: #3c2a53; color: #edddff; }
  .tone-indigo { --course-accent: #aaa5f3; background: #313456; color: #e3e1ff; }
}
</style>
