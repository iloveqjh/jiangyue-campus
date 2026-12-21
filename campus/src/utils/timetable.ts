import type { ClassProfile, Course, CourseFields, CourseOccurrence, CourseOverride, DateSchedule, LocalOccurrenceAdjustment, LocalOccurrenceChange, NextCourseState, TimetableAcademicCalendar, TimetableBackup, TimetableSemester, TimetableSemesterBook, TimetableSettings, TimetableSnapshot } from '../types/timetable'
import { ACADEMIC_TERM, MAKEUP_SCHEDULES, NO_CLASS_RANGES } from '../data/academic-schedule'
import { ARTIFICIAL_INTELLIGENCE_PROFILE_ID, CLASS_PROFILES, defaultSettings, getAllTemplateCourses, isLawProfile, lawGroupFromClassName, SECTION_TIMES, TOTAL_WEEKS } from '../data/timetable'

export function localDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year!, month! - 1, day!)
}

export function dateStamp(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
}

export function weekdayOf(date: Date): number {
  return date.getDay() || 7
}

export function teachingWeek(date: Date, startDate: string): number {
  return Math.floor((dateStamp(date) - dateStamp(localDate(startDate))) / 604800000) + 1
}

export function currentWeek(date: Date, settings: TimetableSettings): number {
  const week = teachingWeek(date, settings.semesterStartDate)
  return Number.isFinite(week) ? Math.max(1, Math.min(settings.totalWeeks, week)) : 1
}

export function timeToMinutes(time: string): number {
  const [hour, minute] = time.split(':').map(Number)
  return hour! * 60 + minute!
}

export function sectionRange(course: Pick<Course, 'startSection' | 'endSection'>): { start: string, end: string } {
  return {
    start: SECTION_TIMES.find(item => item.section === course.startSection)?.start ?? '--:--',
    end: SECTION_TIMES.find(item => item.section === course.endSection)?.end ?? '--:--',
  }
}

export function weekDates(week: number, startDate: string): Date[] {
  return Array.from({ length: 7 }, (_, day) => {
    const date = localDate(startDate)
    date.setDate(date.getDate() + (week - 1) * 7 + day)
    return date
  })
}

export function formatDate(date: Date): string {
  return `${date.getMonth() + 1}/${date.getDate()}`
}

export function formatWeeks(weeks: number[]): string {
  const sorted = [...new Set(weeks)].sort((a, b) => a - b)
  const ranges: string[] = []
  let start = sorted[0]
  let end = start
  for (const week of sorted.slice(1)) {
    if (end !== undefined && week === end + 1) {
      end = week
    }
    else {
      ranges.push(start === end ? `${start}` : `${start}-${end}`)
      start = end = week
    }
  }
  if (start !== undefined)
    ranges.push(start === end ? `${start}` : `${start}-${end}`)
  return ranges.length ? `第 ${ranges.join('、')} 周` : '未选择周次'
}

export function mergeCourses(templates: Course[], overrides: CourseOverride[], personal: Course[]): Course[] {
  const courses = templates.flatMap((template) => {
    const override = overrides.find(item => item.courseId === template.id)
    if (override?.hidden)
      return []
    const changes = override?.changes
    return [{
      ...template,
      ...changes,
      ...(changes?.name !== undefined && changes.name !== template.name && { credits: undefined }),
      weeks: [...(changes?.weeks ?? template.weeks)],
    }]
  })
  return [...courses, ...personal.map(course => ({ ...course, weeks: [...course.weeks] }))]
    .sort((a, b) => a.weekday - b.weekday || a.startSection - b.startSection || a.id.localeCompare(b.id))
}

// Display copies retain the editable template and storage contract.
export function courseForWeek(course: Course, week: number): Course {
  const detail = course.weeks.includes(week) ? course.weekDetails?.[week] : undefined
  return detail ? { ...course, topic: detail.topic, teacher: course.teacher || detail.teacher } : course
}

export function coursesForWeek(courses: Course[], week: number): Course[] {
  return courses.filter(course => course.weeks.includes(week)).map(course => courseForWeek(course, week))
}

function inDateRange(date: Date, start: string, end: string): boolean {
  const stamp = dateStamp(date)
  return dateStamp(localDate(start)) <= stamp && stamp <= dateStamp(localDate(end))
}

export const BUNDLED_TIMETABLE_CALENDAR: TimetableAcademicCalendar = {
  examStartDate: ACADEMIC_TERM.examStartDate,
  examEndDate: ACADEMIC_TERM.examEndDate,
  winterVacationStartDate: ACADEMIC_TERM.winterVacationStartDate,
  winterVacationEndDate: ACADEMIC_TERM.winterVacationEndDate,
  makeup: MAKEUP_SCHEDULES,
  noClass: NO_CLASS_RANGES,
}

function academicCalendarFor(settings: TimetableSettings): TimetableAcademicCalendar | null {
  if (settings.academicCalendar !== undefined)
    return settings.academicCalendar
  return settings.semesterStartDate === ACADEMIC_TERM.startDate && settings.totalWeeks === ACADEMIC_TERM.totalWeeks
    ? BUNDLED_TIMETABLE_CALENDAR
    : null
}

export function usesAcademicSchedule(settings: TimetableSettings): boolean {
  return academicCalendarFor(settings) !== null
}

export function scheduleForDate(date: Date, settings: TimetableSettings): DateSchedule {
  const actualDate = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const actualWeek = teachingWeek(actualDate, settings.semesterStartDate)
  const normal: DateSchedule = { actualDate, scheduleDate: new Date(actualDate), week: actualWeek, weekday: weekdayOf(actualDate), kind: 'normal' }
  const calendar = academicCalendarFor(settings)
  if (!Number.isFinite(actualWeek) || actualWeek < 1 || actualWeek > settings.totalWeeks) {
    return { ...normal, kind: 'outside-term', week: null, beforeTerm: actualWeek < 1, winterVacation: !!calendar && inDateRange(actualDate, calendar.winterVacationStartDate, calendar.winterVacationEndDate) }
  }
  if (!calendar)
    return normal
  const makeup = calendar.makeup.find(item => dateStamp(localDate(item.actualDate)) === dateStamp(actualDate))
  if (makeup) {
    // sourceDate 只取基础周次与星期，即使源日期在假期内也照常补课。
    const scheduleDate = localDate(makeup.sourceDate)
    const week = teachingWeek(scheduleDate, settings.semesterStartDate)
    return { actualDate, scheduleDate, week: week >= 1 && week <= settings.totalWeeks ? week : null, weekday: weekdayOf(scheduleDate), kind: 'makeup' }
  }
  if (inDateRange(actualDate, calendar.examStartDate, calendar.examEndDate))
    return { ...normal, kind: 'exam', week: null }
  if (calendar.noClass.some(range => inDateRange(actualDate, range.startDate, range.endDate)))
    return { ...normal, kind: 'no-class', week: null }
  return normal
}

export function coursesForSchedule(courses: Course[], schedule: DateSchedule): Course[] {
  const week = schedule.week
  if (week === null)
    return []
  return courses.filter(course => course.weekday === schedule.weekday && course.weeks.includes(week)).map(course => courseForWeek(course, week))
}

export function coursesForDate(courses: Course[], date: Date, settings: TimetableSettings, adjustments: LocalOccurrenceAdjustment[] = []): Course[] {
  const schedule = scheduleForDate(date, settings)
  const base = coursesForSchedule(courses, schedule)
  if (schedule.week === null || !adjustments.length)
    return base
  const key = localDateKey(date)
  const replaced = new Set(adjustments.filter(item => item.originalDate === key).map(item => item.courseId))
  const moved = adjustments.flatMap(({ courseId, originalDate, change }) => {
    if (change.kind !== 'move' || change.date !== key)
      return []
    const original = courseForDateById(courses, courseId, localDate(originalDate), settings)
    if (!original)
      return []
    return [{
      ...original,
      id: `local-move:${originalDate}:${courseId}`,
      localOccurrence: { courseId, originalDate },
      ...(original.source === 'class-template' ? { templateCourseId: original.templateCourseId ?? courseId } : {}),
      weekday: weekdayOf(date),
      startSection: change.startSection,
      endSection: change.endSection,
      room: change.room ?? original.room,
    }]
  })
  return [...base.filter(course => !replaced.has(course.id)), ...moved]
    .sort((a, b) => a.startSection - b.startSection || a.endSection - b.endSection)
}

// Resolve the clicked occurrence from its actual date, including makeup schedules.
export function courseForDateById(courses: Course[], id: string, date: Date, settings: TimetableSettings): Course | undefined {
  return coursesForDate(courses, date, settings).find(course => course.id === id)
}

export function scheduleNotice(schedule: DateSchedule) {
  if (schedule.kind === 'exam') {
    return { label: '考试周', title: '集中考试周 · 正常课程停课', description: '考试时间和考场请查看最新考试通知。' }
  }
  if (schedule.kind === 'no-class')
    return { label: '假期', title: '学校假期 · 正常课程停课', description: '学校放假范围包含周六、周日。模板、个人课程及覆盖设置仍保留。' }
  if (schedule.kind === 'makeup')
    return { label: '补课', title: '调休补课', description: `按 ${formatDate(schedule.scheduleDate)} 的基础课表补课；具体安排以教务处、各二级学院最新通知为准。` }
  if (schedule.kind === 'outside-term') {
    if (schedule.beforeTerm)
      return { label: '学期外', title: '学期尚未开始', description: '可先查看本学期课表，正式上课后按当天安排显示课程。' }
    return { label: schedule.winterVacation ? '寒假' : '学期外', title: schedule.winterVacation ? '寒假 · 本学期普通课程已结束' : '当前在学期之外', description: '本学期暂无后续普通课程。历史课表、个人课程和修改仍可查看。' }
  }
  return { label: '', title: '', description: '' }
}

export function findConflict(course: CourseFields, courses: Course[], excludeId?: string): Course | undefined {
  return courses.find(other => other.id !== excludeId
    && other.weekday === course.weekday
    && course.startSection <= other.endSection
    && course.endSection >= other.startSection
    && course.weeks.some(week => other.weeks.includes(week)))
}

// 切换专业或恢复模板可能与个人课程重叠，以并列小栏展示，避免课程互相覆盖。
export function layoutDay<T extends Pick<Course, 'startSection' | 'endSection'>>(courses: T[]): { course: T, lane: number, lanes: number }[] {
  const sorted = [...courses].sort((a, b) => a.startSection - b.startSection || a.endSection - b.endSection)
  const result: { course: T, lane: number, lanes: number }[] = []
  let group: typeof result = []
  let ends: number[] = []
  function flush() {
    result.push(...group.map(item => ({ ...item, lanes: ends.length })))
    group = []
    ends = []
  }
  for (const course of sorted) {
    if (ends.length && course.startSection > Math.max(...ends))
      flush()
    let lane = ends.findIndex(end => end < course.startSection)
    if (lane < 0)
      lane = ends.length
    ends[lane] = course.endSection
    group.push({ course, lane, lanes: 1 })
  }
  flush()
  return result
}

function occurrencesOn(course: Course, date: Date): CourseOccurrence[] {
  return SECTION_TIMES
    .filter(item => item.section >= course.startSection && item.section <= course.endSection)
    .map((item) => {
      const start = new Date(date.getFullYear(), date.getMonth(), date.getDate())
      const end = new Date(start)
      start.setMinutes(timeToMinutes(item.start))
      end.setMinutes(timeToMinutes(item.end))
      return { course, date: new Date(date), start, end }
    })
}

export function nextCourse(courses: Course[], settings: TimetableSettings, now = new Date(), adjustments: LocalOccurrenceAdjustment[] = []): NextCourseState {
  if (!courses.length)
    return { status: 'empty' }
  if (!Number.isFinite(now.getTime()))
    return { status: 'finished' }
  const today = coursesForDate(courses, now, settings, adjustments)
    .flatMap(course => occurrencesOn(course, now))
    .sort((a, b) => +a.start - +b.start)
  const ongoing = today.find(item => +item.start <= +now && +now < +item.end)
  if (ongoing)
    return { status: 'ongoing', occurrence: ongoing, minutes: Math.ceil((+ongoing.end - +now) / 60000) }
  const upcoming = today.find(item => +item.start > +now)
  if (upcoming)
    return { status: 'upcoming', occurrence: upcoming, minutes: Math.ceil((+upcoming.start - +now) / 60000) }

  // 在学期范围内按日期寻找后续课程，不能把查看中的 selectedWeek 当作真实教学周。
  const termStart = localDate(settings.semesterStartDate)
  const end = new Date(termStart)
  end.setDate(end.getDate() + settings.totalWeeks * 7)
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const date = tomorrow > termStart ? tomorrow : termStart
  for (; date.getTime() < end.getTime(); date.setDate(date.getDate() + 1)) {
    const course = coursesForDate(courses, date, settings, adjustments)
      .sort((a, b) => a.startSection - b.startSection)[0]
    const occurrence = course ? occurrencesOn(course, date)[0] : undefined
    if (occurrence)
      return { status: 'finished', occurrence }
  }
  return { status: 'finished' }
}

export function homeCourseView(state: NextCourseState, now: Date) {
  const occurrence = state.occurrence
  const occurrenceStart = occurrence
    ? `${String(occurrence.start.getHours()).padStart(2, '0')}:${String(occurrence.start.getMinutes()).padStart(2, '0')}`
    : ''
  if (state.status === 'empty')
    return { title: '还没有课表', subtitle: '去选择专业，也可以添加个人课程', time: '', name: '', room: '', reminder: '点击设置我的课表' }
  if (state.status === 'finished') {
    const tomorrow = occurrence && dateStamp(occurrence.date) - dateStamp(now) === 86400000
    return {
      title: '今天课程结束啦',
      subtitle: occurrence ? `下一节 · ${tomorrow ? '明天' : formatDate(occurrence.date)} ${occurrenceStart} · ${occurrence.course.name}` : '本学期暂无后续普通课程',
      time: '',
      name: '',
      room: '',
      reminder: '查看我的课表',
    }
  }
  return {
    title: state.status === 'ongoing' ? '正在上课' : '下一节课',
    subtitle: '',
    time: occurrenceStart,
    name: occurrence?.course.name ?? '',
    room: occurrence?.course.room || '地点待定',
    reminder: state.status === 'ongoing' ? `还有 ${state.minutes ?? 0} 分钟下课` : `距离上课还有 ${state.minutes ?? 0} 分钟`,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function integerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function validLocalDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false
  const date = localDate(value)
  return localDateKey(date) === value
}

export function parseLocalOccurrenceChange(value: unknown): LocalOccurrenceChange | undefined {
  if (!isRecord(value))
    return
  if (value.kind === 'cancel')
    return { kind: 'cancel' }
  if (value.kind !== 'move' || !validLocalDateKey(value.date)
    || !integerIn(value.startSection, 1, SECTION_TIMES.length)
    || !integerIn(value.endSection, value.startSection, SECTION_TIMES.length)
    || (value.room !== undefined && (typeof value.room !== 'string' || value.room.length > 60))) {
    return
  }
  return {
    kind: 'move',
    date: value.date,
    startSection: value.startSection,
    endSection: value.endSection,
    ...(value.room !== undefined ? { room: value.room.trim() } : {}),
  }
}

export function validFields(value: unknown, maxWeeks: number = TOTAL_WEEKS): value is CourseFields {
  if (!isRecord(value))
    return false
  return typeof value.name === 'string' && value.name.trim().length > 0 && value.name.length <= 60
    && (value.teacher === undefined || (typeof value.teacher === 'string' && value.teacher.length <= 40))
    && (value.room === undefined || (typeof value.room === 'string' && value.room.length <= 60))
    && integerIn(value.weekday, 1, 7)
    && integerIn(value.startSection, 1, SECTION_TIMES.length)
    && integerIn(value.endSection, 1, SECTION_TIMES.length) && value.startSection <= value.endSection
    && Array.isArray(value.weeks) && value.weeks.length > 0 && value.weeks.length <= maxWeeks
    && value.weeks.every(week => integerIn(week, 1, maxWeeks))
    && new Set(value.weeks).size === value.weeks.length
}

export function normalizeFields(fields: CourseFields): CourseFields {
  return {
    name: fields.name.trim(),
    teacher: fields.teacher?.trim() ?? '',
    room: fields.room?.trim() ?? '',
    weekday: fields.weekday,
    startSection: fields.startSection,
    endSection: fields.endSection,
    weeks: [...new Set(fields.weeks)].sort((a, b) => a - b),
  }
}

export function emptySnapshot(): TimetableSnapshot {
  return { version: 1, classProfile: null, personalCourses: [], overrides: [], settings: defaultSettings() }
}

const LEGACY_AI_PROFILE_ID = /^mock-ai-[1-8]$/
const LEGACY_AI_COURSE_ID = /^(mock-ai-[1-8]):(lesson-\d+)$/

function storedClassProfile(value: unknown): ClassProfile | null {
  if (!isRecord(value) || typeof value.classId !== 'string' || !value.classId
    || typeof value.className !== 'string' || typeof value.college !== 'string' || typeof value.major !== 'string') {
    return null
  }
  return { classId: value.classId, className: value.className, college: value.college, major: value.major }
}

function datePair(value: unknown, start: string, end: string): boolean {
  return isRecord(value) && validLocalDateKey(value[start]) && validLocalDateKey(value[end])
}

function validAcademicCalendar(value: unknown): value is TimetableAcademicCalendar | null {
  return value === null || (isRecord(value)
    && datePair(value, 'examStartDate', 'examEndDate')
    && datePair(value, 'winterVacationStartDate', 'winterVacationEndDate')
    && Array.isArray(value.makeup) && value.makeup.every(item => datePair(item, 'actualDate', 'sourceDate'))
    && Array.isArray(value.noClass) && value.noClass.every(item => datePair(item, 'startDate', 'endDate')))
}

// 保留 V1 storage key，验证旧快照并将学校学期配置归一到当前配置；个人课程不因配置变化而丢失。
// 历史 20 周等合法课程、覆盖及备份仍完整保留；新建和修改周次使用当前范围，其他编辑可保留原周次。
// 旧人工智能 1～8 班均为演示 profile，读取时迁移到当前人工智能专业；备份会通过同一解析流程迁移。
function parseTermSnapshot(raw: unknown, termTemplates?: Course[]): TimetableSnapshot | null {
  try {
    const value: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!isRecord(value) || value.version !== 1 || !isRecord(value.settings))
      return null
    const settings = value.settings
    if (!validLocalDateKey(settings.semesterStartDate)
      || !integerIn(settings.totalWeeks, 1, Math.max(52, TOTAL_WEEKS)) || typeof settings.setupCompleted !== 'boolean') {
      return null
    }
    if (value.classProfile !== null && (!isRecord(value.classProfile) || typeof value.classProfile.classId !== 'string' || !value.classProfile.classId))
      return null
    const storedProfileId = value.classProfile === null ? null : value.classProfile.classId as string
    const legacy = termTemplates === undefined
    if (!legacy && !validAcademicCalendar(settings.academicCalendar))
      return null
    const legacyProfileId = legacy && storedProfileId && LEGACY_AI_PROFILE_ID.test(storedProfileId) ? storedProfileId : null
    let profileId = legacyProfileId ? ARTIFICIAL_INTELLIGENCE_PROFILE_ID : storedProfileId
    // 旧国际班与法学共用课程模板，保留已有分组和个人课程。
    if (profileId === 'law-international')
      profileId = 'law'
    const profile = legacy
      ? CLASS_PROFILES.find(item => item.classId === profileId)
      : storedClassProfile(value.classProfile)
    const missingProfile = value.classProfile !== null && !profile
    if (!legacy && missingProfile)
      return null
    if (!Array.isArray(value.personalCourses) || !Array.isArray(value.overrides))
      return null
    const personalCourses: Course[] = []
    for (const item of value.personalCourses) {
      if (!isRecord(item) || !validFields(item, Math.max(52, TOTAL_WEEKS)) || typeof item.id !== 'string' || !item.id.startsWith('personal:') || item.source !== 'personal')
        return null
      personalCourses.push({ ...normalizeFields(item), id: item.id, source: 'personal' })
    }
    if (new Set(personalCourses.map(item => item.id)).size !== personalCourses.length)
      return null
    const templates = termTemplates ?? (value.overrides.length ? getAllTemplateCourses() : [])
    const overrides: CourseOverride[] = []
    for (const item of value.overrides) {
      if (!isRecord(item) || typeof item.courseId !== 'string')
        return null
      const legacyCourse = item.courseId.match(LEGACY_AI_COURSE_ID)
      if (legacyCourse && legacyCourse[1] !== legacyProfileId)
        continue
      const courseId = legacyCourse ? `${ARTIFICIAL_INTELLIGENCE_PROFILE_ID}:${legacyCourse[2]}` : item.courseId
      const template = templates.find(course => course.id === courseId)
      if (!template) {
        if (!legacy)
          return null
        continue
      }
      if ((item.hidden !== undefined && typeof item.hidden !== 'boolean') || (item.changes !== undefined && !isRecord(item.changes)))
        return null
      if (isRecord(item.changes) && Object.keys(item.changes).some(key => !['name', 'teacher', 'room', 'weekday', 'startSection', 'endSection', 'weeks'].includes(key)))
        return null
      const merged = { ...template, ...(isRecord(item.changes) ? item.changes : {}) }
      if (!validFields(merged, Math.max(52, TOTAL_WEEKS)))
        return null
      overrides.push({ courseId, hidden: item.hidden === true, changes: item.changes ? normalizeFields(merged) : undefined })
    }
    if (new Set(overrides.map(item => item.courseId)).size !== overrides.length)
      return null
    let localAdjustments: LocalOccurrenceAdjustment[] | undefined
    if (value.localAdjustments !== undefined) {
      if (!Array.isArray(value.localAdjustments))
        return null
      localAdjustments = []
      const seen = new Set<string>()
      for (const item of value.localAdjustments) {
        if (!isRecord(item) || typeof item.courseId !== 'string' || !item.courseId || !validLocalDateKey(item.originalDate))
          return null
        const change = parseLocalOccurrenceChange(item.change)
        const key = `${item.originalDate}:${item.courseId}`
        if (!change || seen.has(key))
          return null
        seen.add(key)
        localAdjustments.push({ courseId: item.courseId, originalDate: item.originalDate, change })
      }
    }
    let backup: TimetableBackup | undefined
    if (value.backup !== undefined) {
      if (!isRecord(value.backup) || typeof value.backup.createdAt !== 'string')
        return null
      const createdAt = value.backup.createdAt
      if (!Number.isFinite(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt)
        return null
      const saved = parseTermSnapshot({
        version: 1,
        classProfile: value.backup.classProfile,
        personalCourses: value.backup.personalCourses,
        overrides: value.backup.overrides,
        localAdjustments: value.backup.localAdjustments,
        settings: value.backup.settings,
      }, termTemplates)
      if (!saved)
        return null
      if (!legacy && (saved.settings.semesterStartDate !== settings.semesterStartDate || saved.settings.totalWeeks !== settings.totalWeeks))
        return null
      backup = {
        createdAt,
        classProfile: saved.classProfile,
        personalCourses: saved.personalCourses,
        overrides: saved.overrides,
        ...(saved.localAdjustments ? { localAdjustments: saved.localAdjustments } : {}),
        settings: saved.settings,
      }
    }
    const storedClassName = value.classProfile !== null && typeof value.classProfile.className === 'string' ? value.classProfile.className : ''
    const className = legacy
      ? profile && isLawProfile(profile) && lawGroupFromClassName(storedClassName) ? storedClassName : ''
      : storedClassName
    const missingLawGroup = Boolean(legacy && profile && isLawProfile(profile) && !className)
    const termSettings: TimetableSettings = legacy
      ? defaultSettings()
      : { semesterStartDate: settings.semesterStartDate, totalWeeks: settings.totalWeeks, setupCompleted: settings.setupCompleted, academicCalendar: settings.academicCalendar as TimetableAcademicCalendar | null }
    return {
      version: 1,
      classProfile: profile ? { ...profile, className } : null,
      personalCourses,
      overrides,
      ...(localAdjustments ? { localAdjustments } : {}),
      settings: { ...termSettings, setupCompleted: missingProfile || missingLawGroup ? false : settings.setupCompleted },
      ...(backup ? { backup } : {}),
    }
  }
  catch {
    return null
  }
}

function validTemplateCourse(value: unknown): value is Course {
  return isRecord(value) && value.source === 'class-template' && typeof value.id === 'string' && !!value.id
    && validFields(value, 52)
    && (value.credits === undefined || (typeof value.credits === 'number' && Number.isFinite(value.credits) && value.credits >= 0))
    && (value.weekDetails === undefined || (isRecord(value.weekDetails)
      && Object.entries(value.weekDetails).every(([week, detail]) => integerIn(Number(week), 1, 52)
        && isRecord(detail) && typeof detail.topic === 'string' && typeof detail.teacher === 'string')))
}

function validSemesterTemplates(value: unknown): value is NonNullable<TimetableSemester['templates']> {
  if (!Array.isArray(value))
    return false
  const profiles = new Set<string>()
  for (const item of value) {
    if (!isRecord(item) || typeof item.classId !== 'string' || !item.classId || typeof item.className !== 'string'
      || !Array.isArray(item.courses) || !item.courses.every(validTemplateCourse)) {
      return false
    }
    const key = `${item.classId}/${item.className}`
    if (profiles.has(key) || new Set(item.courses.map(course => course.id)).size !== item.courses.length)
      return false
    profiles.add(key)
  }
  return true
}

export function parseTimetableState(raw: unknown): TimetableSnapshot | TimetableSemesterBook | null {
  try {
    const value: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!isRecord(value))
      return null
    if (value.version === 1)
      return parseTermSnapshot(value)
    if (value.version !== 2 || typeof value.activeSemesterId !== 'string' || !Array.isArray(value.semesters))
      return null
    const semesters: TimetableSemester[] = []
    const ids = new Set<string>()
    for (const term of value.semesters) {
      if (!isRecord(term) || !validLocalDateKey(term.id) || ids.has(term.id) || typeof term.bundled !== 'boolean')
        return null
      if (term.bundled ? !validSemesterTemplates(term.templates) : term.templates !== undefined)
        return null
      const templates = term.templates as TimetableSemester['templates']
      const snapshot = parseTermSnapshot(term.snapshot, templates?.flatMap(item => item.courses) ?? [])
      if (!snapshot || snapshot.settings.semesterStartDate !== term.id
        || term.bundled !== (snapshot.settings.academicCalendar !== null)) {
        return null
      }
      const profiles = [snapshot.classProfile, snapshot.backup?.classProfile]
      if (profiles.some(profile => profile && !templates?.some(template => template.classId === profile.classId && template.className === profile.className))) {
        return null
      }
      semesters.push({ id: term.id, bundled: term.bundled, snapshot, ...(templates ? { templates } : {}) })
      ids.add(term.id)
    }
    if (!ids.has(value.activeSemesterId))
      return null
    return { version: 2, activeSemesterId: value.activeSemesterId, semesters }
  }
  catch {
    return null
  }
}

export function parseSnapshot(raw: unknown): TimetableSnapshot | null {
  const state = parseTimetableState(raw)
  if (state?.version === 2)
    return state.semesters.find(term => term.id === state.activeSemesterId)!.snapshot
  return state
}
