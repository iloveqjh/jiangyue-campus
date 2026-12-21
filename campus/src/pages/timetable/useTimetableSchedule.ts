import type { ComputedRef } from 'vue'
import type { useAcademicSession } from '../../stores/academic-preview-session'
import type { ScheduledDay, useTimetableStore } from '../../stores/timetable'
import type { Course } from '../../types/timetable'
import { computed, ref, watch } from 'vue'
import { SECTION_TIMES, WEEKDAYS } from '../../data/timetable'
import { academicSettings, schoolClock } from '../../utils/academic-timetable'
import { currentWeek, formatDate, layoutDay, scheduleForDate, scheduleNotice, sectionRange, teachingWeek, weekDates, weekdayOf } from '../../utils/timetable'

// These dated school occurrences are only used for display. The local store
// still owns the editable course type and its on-device snapshots.
export type TimetableCourse = Course | (Omit<Course, 'source'> & {
  source: 'school'
  previousRoom: string | null
  courseCode: string
  sections: number[]
})

export interface WeekBlock {
  courses: TimetableCourse[]
  startSection: number
  endSection: number
}

function groupWeekCourses(items: { course: TimetableCourse }[]): WeekBlock[] {
  const blocks: WeekBlock[] = []
  for (const { course } of items) {
    const previous = blocks[blocks.length - 1]
    if (previous && course.startSection <= previous.endSection) {
      previous.courses.push(course)
      previous.endSection = Math.max(previous.endSection, course.endSection)
    }
    else {
      blocks.push({ courses: [course], startSection: course.startSection, endSection: course.endSection })
    }
  }
  return blocks
}

const courseColors = ['blue', 'teal', 'amber', 'coral', 'green', 'rose', 'violet', 'indigo'] as const
export function courseColor(course: TimetableCourse) {
  const key = course.name.trim() || course.templateCourseId || course.id
  let hash = 0
  for (let index = 0; index < key.length; index++)
    hash = (hash * 31 + key.charCodeAt(index)) >>> 0
  return `tone-${courseColors[hash % courseColors.length]}`
}

export function sectionSpan(range: Pick<Course, 'startSection' | 'endSection'>) {
  return range.startSection === range.endSection ? String(range.startSection) : `${range.startSection}—${range.endSection}`
}

export function weekBlockStyle(block: WeekBlock, dayIndex: number) {
  return {
    // The header occupies row 1; courses share the section rows with the time labels.
    'gridColumn': dayIndex + 2,
    'gridRow': `${block.startSection + 1} / ${block.endSection + 2}`,
    '--course-lines': Math.min(6, (block.endSection - block.startSection + 1) * 2),
  }
}

export function useTimetableSchedule(
  store: ReturnType<typeof useTimetableStore>,
  academic: ReturnType<typeof useAcademicSession>,
  usePersonal: ComputedRef<boolean>,
) {
  const settings = computed(() => usePersonal.value ? academicSettings : store.settings)
  const now = ref(new Date())
  const clock = computed(() => usePersonal.value ? schoolClock(now.value) : now.value)
  const personalWeek = ref(currentWeek(schoolClock(now.value), academicSettings))
  const selectedWeek = computed(() => usePersonal.value ? personalWeek.value : store.selectedWeek)
  const outsideDate = ref<Date>()
  const outsideDateNotice = computed(() => {
    const date = outsideDate.value
    if (!date)
      return ''
    const schedule = scheduleForDate(date, settings.value)
    return `${date.getMonth() + 1}月${date.getDate()}日${schedule.winterVacation ? ' · 寒假' : ''}在本学期之外，当日无普通课程。以下显示第 ${selectedWeek.value} 教学周。`
  })
  const weekNow = computed(() => currentWeek(clock.value, settings.value))
  const inSemester = computed(() => {
    const week = teachingWeek(clock.value, settings.value.semesterStartDate)
    return week >= 1 && week <= settings.value.totalWeeks
  })

  function personalDay(date: Date) {
    const { schedule, blocks } = academic.lessonsForDay(date)
    const courses = blocks.map((block): TimetableCourse => ({
      id: block.key,
      source: 'school',
      courseCode: block.courseCode,
      name: block.courseName,
      credits: block.credits,
      weekday: block.weekday,
      sections: block.sections,
      startSection: block.first,
      endSection: block.last,
      room: block.room ?? undefined,
      previousRoom: block.previousRoom,
      weeks: block.weeks,
    }))
    return { date, schedule, courses }
  }

  function coursesOn(date: Date): TimetableCourse[] {
    return usePersonal.value ? personalDay(date).courses : store.coursesOnDate(date)
  }

  const scheduledDays = computed<(Omit<ScheduledDay, 'courses'> & { courses: TimetableCourse[] })[]>(() => usePersonal.value
    ? weekDates(selectedWeek.value, settings.value.semesterStartDate).map(personalDay)
    : store.scheduledDays)
  const dates = computed(() => scheduledDays.value.map(day => day.date))
  const days = computed(() => scheduledDays.value.map((day) => {
    const courses = layoutDay(day.courses)
    return { name: WEEKDAYS[(day.date.getDay() + 6) % 7]!, date: formatDate(day.date), notice: scheduleNotice(day.schedule), courses, blocks: groupWeekCourses(courses) }
  }))
  const courseCount = computed(() => scheduledDays.value.reduce((total, day) => total + day.courses.length, 0))
  const wholeWeekIsExam = computed(() => scheduledDays.value.every(day => day.schedule.kind === 'exam'))
  const wholeWeekIsHoliday = computed(() => scheduledDays.value.every(day => day.schedule.kind === 'no-class'))
  const todaySchedule = computed(() => scheduleForDate(clock.value, settings.value))

  const weekPickerOpen = ref(false)
  const viewMode = ref<'day' | 'week'>('day')
  const occurrenceChangesOpen = ref(false)
  const selectedDay = ref(weekdayOf(clock.value))
  const selectedSchedule = computed(() => scheduledDays.value[selectedDay.value - 1]!)
  const selectedNotice = computed(() => scheduleNotice(selectedSchedule.value.schedule))
  const selectedDayCourses = computed(() => selectedSchedule.value.courses)
  const selectedDayDate = computed(() => dates.value[selectedDay.value - 1]!)
  watch([selectedWeek, selectedDay, viewMode, usePersonal], () => {
    occurrenceChangesOpen.value = false
  })
  const localAdjustments = computed(() => {
    if (usePersonal.value || outsideDate.value)
      return []
    const days = viewMode.value === 'week' ? dates.value : [selectedDayDate.value]
    const records = days.flatMap(date => store.getLocalAdjustmentsForDate(date))
    return [...new Map(records.map(({ course, adjustment }) => [
      `${adjustment.originalDate}/${adjustment.courseId}`,
      { course, adjustment },
    ])).values()]
  })
  const selectedDateLabel = computed(() => `${selectedDayDate.value.getMonth() + 1}月${selectedDayDate.value.getDate()}日`)
  const selectedDayIsToday = computed(() => inSemester.value && selectedWeek.value === weekNow.value && selectedDay.value === weekdayOf(clock.value))
  const weekRange = computed(() => `${formatDate(dates.value[0]!)} — ${formatDate(dates.value[6]!)}`)
  const weekOptions = computed(() => Array.from({ length: settings.value.totalWeeks }, (_, index) => index + 1))

  function selectWeek(week: number) {
    if (usePersonal.value)
      personalWeek.value = Math.max(1, Math.min(academicSettings.totalWeeks, week))
    else
      store.selectWeek(week)
  }

  function showDate(date: Date) {
    const week = teachingWeek(date, settings.value.semesterStartDate)
    outsideDate.value = week < 1 || week > settings.value.totalWeeks ? date : undefined
    selectWeek(week)
    selectedDay.value = weekdayOf(date)
  }

  function goToday() {
    now.value = new Date()
    showDate(clock.value)
  }

  function chooseWeek(week: number) {
    selectWeek(week)
    outsideDate.value = undefined
    weekPickerOpen.value = false
  }

  function courseStatus(course: TimetableCourse) {
    if (!selectedDayIsToday.value)
      return ''
    const minutes = clock.value.getHours() * 60 + clock.value.getMinutes()
    const range = sectionRange(course)
    const toMinutes = (time: string) => {
      const [hour = 0, minute = 0] = time.split(':').map(Number)
      return hour * 60 + minute
    }
    if (minutes >= toMinutes(range.end))
      return '已结束'
    if (minutes < toMinutes(range.start))
      return '待上课'
    const activeSection = SECTION_TIMES.some(section => section.section >= course.startSection
      && section.section <= course.endSection
      && minutes >= toMinutes(section.start)
      && minutes < toMinutes(section.end))
    return activeSection ? '进行中' : '课间'
  }

  return {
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
  }
}
