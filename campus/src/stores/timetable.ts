import type { ClassProfile, Course, CourseFields, DateSchedule, LocalOccurrenceAdjustment, LocalOccurrenceChange, TimetableBackup, TimetableSemester, TimetableSemesterBook, TimetableSettings, TimetableSnapshot } from '../types/timetable'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { CLASS_PROFILES, getTemplateCourses, isLawProfile, LAW_GROUP_NAMES, lawGroupFromClassName } from '../data/timetable'
import { dateKey } from '../utils/calendar'
import { BUNDLED_TIMETABLE_CALENDAR, courseForDateById, coursesForDate, currentWeek, emptySnapshot, findConflict, localDate, mergeCourses, nextCourse, normalizeFields, parseLocalOccurrenceChange, parseTimetableState, scheduleForDate, validFields, validLocalDateKey, weekDates } from '../utils/timetable'

export const TIMETABLE_STORAGE_KEY = 'nanyue:timetable:v1'
export const TIMETABLE_ARCHIVE_STORAGE_KEY = 'nanyue:timetable:v2'

type TimetableStorageKey = typeof TIMETABLE_STORAGE_KEY | typeof TIMETABLE_ARCHIVE_STORAGE_KEY

export class TimetableChangedError extends Error {
  constructor() {
    super('课表已被其他窗口更新，本次输入已保留；请重新读取并核对后保存。')
    this.name = 'TimetableChangedError'
  }
}

function storageFingerprint(raw: unknown) {
  return raw === '' || raw === null || raw === undefined ? '' : typeof raw === 'string' ? raw : JSON.stringify(raw)
}

export interface ScheduledDay {
  date: Date
  schedule: DateSchedule
  courses: Course[]
}

export const useTimetableStore = defineStore('timetable', () => {
  const storage = ref<TimetableSnapshot | TimetableSemesterBook>(emptySnapshot())
  const activeSemester = computed(() => {
    const state = storage.value
    return state.version === 2 ? state.semesters.find(term => term.id === state.activeSemesterId)! : undefined
  })
  const data = computed(() => storage.value.version === 1 ? storage.value : activeSemester.value!.snapshot)
  const loaded = ref(false)
  let readAt: { key: TimetableStorageKey, fingerprint: string } | undefined
  const storageIssue = ref('')
  const selectedWeek = ref(currentWeek(new Date(), data.value.settings))
  const classProfile = computed(() => data.value.classProfile)
  const settings = computed(() => data.value.settings)
  const activeSemesterId = computed(() => activeSemester.value?.id ?? settings.value.semesterStartDate)
  const isBundledSemester = computed(() => activeSemester.value?.bundled ?? true)
  const semesterArchives = computed(() => {
    const state = storage.value
    if (state.version === 1)
      return []
    return state.semesters.filter(term => term.id !== state.activeSemesterId)
      .map(({ id, snapshot: { settings } }) => ({ id, semesterStartDate: settings.semesterStartDate, totalWeeks: settings.totalWeeks }))
      .sort((a, b) => b.semesterStartDate.localeCompare(a.semesterStartDate))
  })
  const personalCourses = computed(() => data.value.personalCourses)
  const overrides = computed(() => data.value.overrides)
  const localAdjustments = computed(() => data.value.localAdjustments ?? [])
  const backup = computed(() => data.value.backup)
  function templateCoursesFor(profile: ClassProfile | null) {
    const semester = activeSemester.value
    return semester
      ? semester.templates?.find(item => item.classId === profile?.classId && item.className === profile.className)?.courses ?? []
      : getTemplateCourses(profile)
  }
  const templateCourses = computed(() => templateCoursesFor(classProfile.value))
  const mergedCourses = computed(() => mergeCourses(templateCourses.value, overrides.value, personalCourses.value))
  const scheduledDays = computed<ScheduledDay[]>(() => weekDates(selectedWeek.value, settings.value.semesterStartDate).map((date) => {
    const schedule = scheduleForDate(date, settings.value)
    return { date, schedule, courses: coursesForDate(mergedCourses.value, date, settings.value, localAdjustments.value) }
  }))
  const weeklyCourses = computed(() => scheduledDays.value.flatMap(day => day.courses))

  function load() {
    if (loaded.value)
      return
    try {
      const archived: unknown = uni.getStorageSync(TIMETABLE_ARCHIVE_STORAGE_KEY)
      const archiveFingerprint = storageFingerprint(archived)
      const key = archiveFingerprint ? TIMETABLE_ARCHIVE_STORAGE_KEY : TIMETABLE_STORAGE_KEY
      const raw: unknown = archiveFingerprint ? archived : uni.getStorageSync(key)
      const fingerprint = archiveFingerprint || storageFingerprint(raw)
      readAt = { key, fingerprint }
      if (fingerprint) {
        const parsed = parseTimetableState(raw)
        if (parsed && (key === TIMETABLE_STORAGE_KEY || parsed.version === 2))
          storage.value = parsed
        else
          storageIssue.value = '本地课表数据格式异常或版本不兼容。原数据未被覆盖，请在课表设置中确认重建。'
      }
    }
    catch {
      readAt = undefined
      storageIssue.value = '无法读取本地课表。请先重试读取。'
    }
    selectedWeek.value = currentWeek(new Date(), settings.value)
    loaded.value = true
  }

  function readFingerprint(key: TimetableStorageKey) {
    try {
      return storageFingerprint(uni.getStorageSync(key))
    }
    catch {
      throw new Error('保存前无法核对当前课表，未写入任何修改；输入已保留，请重试读取。')
    }
  }

  function assertStorageCurrent() {
    if (!readAt)
      throw new Error('无法核对当前课表，原数据已保留，请先重试读取。')
    // This prevents a long-lived snapshot from undoing another window's
    // completed write. It is not an atomic cross-process storage transaction.
    if (readFingerprint(readAt.key) !== readAt.fingerprint
      || (readAt.key === TIMETABLE_STORAGE_KEY && readFingerprint(TIMETABLE_ARCHIVE_STORAGE_KEY))) {
      throw new TimetableChangedError()
    }
  }

  // 先落盘再更新响应式状态；存储写入失败时不展示虚假的保存成功。
  function persist(next: TimetableSnapshot | TimetableSemesterBook) {
    assertStorageCurrent()
    const key = next.version === 2 ? TIMETABLE_ARCHIVE_STORAGE_KEY : TIMETABLE_STORAGE_KEY
    const serialized = JSON.stringify(next)
    try {
      uni.setStorageSync(key, JSON.parse(serialized))
    }
    catch {
      throw new Error('保存失败，请检查设备存储空间后重试。当前修改尚未保存。')
    }
    readAt = { key, fingerprint: serialized }
    storage.value = next
  }

  function assertWritable() {
    load()
    if (storageIssue.value)
      throw new Error('本地数据异常，已暂停写入。请先在课表页处理存储问题。')
  }

  function save(next?: TimetableSnapshot) {
    assertWritable()
    const state = storage.value
    const snapshot = next ?? data.value
    if (state.version === 1) {
      persist(snapshot)
      return
    }
    const semesters = state.semesters.map(term => term.id === state.activeSemesterId ? { ...term, snapshot } : term)
    persist({ ...state, semesters })
  }

  function bundledSemester(snapshot: TimetableSnapshot): TimetableSemester {
    const templates = CLASS_PROFILES.flatMap(profile => (isLawProfile(profile) ? ['', ...LAW_GROUP_NAMES] : ['']).map(className => ({
      classId: profile.classId,
      className,
      courses: getTemplateCourses({ ...profile, className }),
    })))
    const withCalendar = (settings: TimetableSettings): TimetableSettings => ({
      ...settings,
      academicCalendar: BUNDLED_TIMETABLE_CALENDAR,
    })
    const backup = snapshot.backup
      ? { ...snapshot.backup, settings: withCalendar(snapshot.backup.settings) }
      : undefined
    return {
      id: snapshot.settings.semesterStartDate,
      bundled: true,
      templates,
      snapshot: { ...snapshot, settings: withCalendar(snapshot.settings), backup },
    }
  }

  function createSemester({ semesterStartDate, totalWeeks }: Pick<TimetableSettings, 'semesterStartDate' | 'totalWeeks'>) {
    assertWritable()
    if (!validLocalDateKey(semesterStartDate) || localDate(semesterStartDate).getDay() !== 1)
      throw new Error('请选择教学第一周的周一作为学期起始日期。')
    if (!Number.isInteger(totalWeeks) || totalWeeks < 1 || totalWeeks > 52)
      throw new Error('教学周数须为 1–52 的整数。')
    const state = storage.value
    const semesters = state.version === 2 ? state.semesters : [bundledSemester(state)]
    if (semesters.some(term => term.id === semesterStartDate))
      throw new Error('这个起始日期已有学期，可在课表设置中切换。')
    const snapshot = emptySnapshot()
    snapshot.settings = { semesterStartDate, totalWeeks, setupCompleted: true, academicCalendar: null }
    persist({
      version: 2,
      activeSemesterId: semesterStartDate,
      semesters: [...semesters, { id: semesterStartDate, bundled: false, snapshot }],
    })
    selectedWeek.value = currentWeek(new Date(), settings.value)
  }

  function switchSemester(id: string) {
    assertWritable()
    if (id === activeSemesterId.value)
      return
    const state = storage.value
    if (state.version !== 2 || !state.semesters.some(term => term.id === id))
      throw new Error('这个学期已不存在，请重新读取课表。')
    persist({ ...state, activeSemesterId: id })
    selectedWeek.value = currentWeek(new Date(), settings.value)
  }

  function retryLoad() {
    loaded.value = false
    storageIssue.value = ''
    storage.value = emptySnapshot()
    load()
  }

  // 仅由页面二次确认后调用，不能在读取异常时自动覆盖旧数据。
  function rebuildStorage() {
    load()
    const empty = emptySnapshot()
    if (readAt?.key === TIMETABLE_ARCHIVE_STORAGE_KEY || storage.value.version === 2) {
      const semester = bundledSemester(empty)
      persist({ version: 2, activeSemesterId: semester.id, semesters: [semester] })
    }
    else {
      persist(empty)
    }
    storageIssue.value = ''
    loaded.value = true
    selectedWeek.value = currentWeek(new Date(), settings.value)
  }

  function setProfile(profile: ClassProfile) {
    load()
    if (!isBundledSemester.value)
      throw new Error('该学期使用个人课表，请在课表中手动添加课程。')
    const known = CLASS_PROFILES.find(item => item.classId === profile.classId)
    if (!known)
      throw new Error('请选择有效的专业。')
    const className = isLawProfile(known) && lawGroupFromClassName(profile.className) ? profile.className : ''
    if (isLawProfile(known) && !className)
      throw new Error('请选择法学课表分组。')
    if (activeSemester.value && !activeSemester.value.templates?.some(item => item.classId === known.classId && item.className === className))
      throw new Error('这份归档没有该分组的模板，请在课表设置中重新选择。')
    // 切换专业时保留个人课程与模板覆盖，切回有模板的专业后继续生效。
    save({ ...data.value, classProfile: { ...known, className }, settings: { ...settings.value, setupCompleted: true } })
  }

  function skipSetup() {
    load()
    save({ ...data.value, settings: { ...settings.value, setupCompleted: true } })
  }

  function validate(fields: CourseFields, excludeId?: string): CourseFields {
    const existing = excludeId ? mergedCourses.value.find(item => item.id === excludeId) : undefined
    const unchangedWeeks = existing && fields.weeks.length === existing.weeks.length && fields.weeks.every(week => existing.weeks.includes(week))
    // Older snapshots retain weeks beyond this semester. Unrelated edits may
    // keep those exact weeks, while creating/changing weeks uses today's range.
    if (!validFields(fields, unchangedWeeks ? Math.max(52, settings.value.totalWeeks) : settings.value.totalWeeks))
      throw new Error('请填写课程名称，选择有效星期、节次和至少一个教学周。结束节次不能早于开始节次。')
    const normalized = normalizeFields(fields)
    const conflict = findConflict(normalized, mergedCourses.value, excludeId)
    if (conflict)
      throw new Error(`该时间与「${conflict.name}」存在冲突，请调整星期、节次或周次。`)
    // A moved lesson keeps its original weeks. Recheck actual target dates,
    // including makeup days, using the same projection as the weekly grid.
    const targets = new Set(localAdjustments.value.flatMap(({ change }) => change.kind === 'move' ? [change.date] : []))
    if (targets.size) {
      const course: Course = { ...normalized, id: excludeId ?? '', source: existing?.source ?? 'personal' }
      const courses = [...mergedCourses.value.filter(item => item.id !== excludeId), course]
      for (const day of targets) {
        const rows = coursesForDate(courses, localDate(day), settings.value, localAdjustments.value)
        for (const row of rows) {
          if (row.id !== course.id && row.localOccurrence?.courseId !== course.id)
            continue
          const overlap = rows.find(other => other !== row && other.startSection <= row.endSection && other.endSection >= row.startSection)
          if (overlap)
            throw new Error(`${day} 与「${overlap.name}」调课时段冲突，请调整节次或周次。`)
        }
      }
    }
    return normalized
  }

  function addCourse(fields: CourseFields) {
    load()
    const normalized = validate(fields)
    let id = ''
    do {
      id = `personal:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    } while (personalCourses.value.some(item => item.id === id))
    save({ ...data.value, personalCourses: [...personalCourses.value, { ...normalized, id, source: 'personal' }], settings: { ...settings.value, setupCompleted: true } })
    return id
  }

  function updateCourse(id: string, fields: CourseFields) {
    load()
    const course = mergedCourses.value.find(item => item.id === id)
    if (!course)
      throw new Error('课程不存在或已移除，请返回课表刷新。')
    const normalized = validate(fields, id)
    if (course.source === 'personal') {
      save({ ...data.value, personalCourses: personalCourses.value.map(item => item.id === id ? { ...item, ...normalized } : item) })
    }
    else {
      save({ ...data.value, overrides: [...overrides.value.filter(item => item.courseId !== id), { courseId: id, changes: normalized }] })
    }
  }

  function removeCourse(id: string) {
    load()
    const course = mergedCourses.value.find(item => item.id === id)
    if (!course)
      throw new Error('课程已不存在。')
    if (course.source === 'personal') {
      save({
        ...data.value,
        personalCourses: personalCourses.value.filter(item => item.id !== id),
        ...(data.value.localAdjustments ? { localAdjustments: localAdjustments.value.filter(item => item.courseId !== id) } : {}),
      })
    }
    else {
      const old = overrides.value.find(item => item.courseId === id)
      save({ ...data.value, overrides: [...overrides.value.filter(item => item.courseId !== id), { ...old, courseId: id, hidden: true }] })
    }
  }

  function restoreTemplates() {
    load()
    save({ ...data.value, overrides: [] })
  }

  function coursesOnDate(date: Date) {
    load()
    return coursesForDate(mergedCourses.value, date, settings.value, localAdjustments.value)
  }

  function getLocalOccurrence(courseId: string, originalDate: string) {
    load()
    if (!validLocalDateKey(originalDate))
      return
    const course = courseForDateById(mergedCourses.value, courseId, localDate(originalDate), settings.value)
    if (!course)
      return
    const adjustment = localAdjustments.value.find(item => item.courseId === courseId && item.originalDate === originalDate)
    return { course, adjustment }
  }

  function getLocalAdjustmentsForDate(date: Date) {
    load()
    const key = dateKey(date)
    return localAdjustments.value.flatMap((adjustment) => {
      if (adjustment.originalDate !== key && (adjustment.change.kind !== 'move' || adjustment.change.date !== key))
        return []
      const course = courseForDateById(mergedCourses.value, adjustment.courseId, localDate(adjustment.originalDate), settings.value)
      return course ? [{ course, adjustment }] : []
    })
  }

  function occurrenceConflict(date: Date, sections: Pick<Course, 'startSection' | 'endSection'>, adjustments: LocalOccurrenceAdjustment[], excludeId?: string) {
    return coursesForDate(mergedCourses.value, date, settings.value, adjustments)
      .find(course => course.id !== excludeId && course.startSection <= sections.endSection && course.endSection >= sections.startSection)
  }

  function setLocalOccurrenceAdjustment(courseId: string, originalDate: string, change: LocalOccurrenceChange) {
    const occurrence = getLocalOccurrence(courseId, originalDate)
    if (!occurrence)
      throw new Error('原日期找不到这一次课程，请返回课表核对。')
    if (change.kind === 'move' && !validLocalDateKey(change.date))
      throw new Error('请选择有效的上课日期。')
    const normalized = parseLocalOccurrenceChange(change)
    if (!normalized)
      throw new Error('请检查节次和教室。开始节次不能晚于结束节次，教室最多 60 字。')
    if (JSON.stringify(occurrence.adjustment?.change) === JSON.stringify(normalized)) {
      assertStorageCurrent()
      return
    }
    const remaining = localAdjustments.value.filter(item => item !== occurrence.adjustment)
    if (normalized.kind === 'move') {
      const date = localDate(normalized.date)
      if (scheduleForDate(date, settings.value).week === null)
        throw new Error('请选择本学期可排普通课的日期，放假、考试或学期外日期不能调课。')
      const conflict = occurrenceConflict(date, normalized, remaining, originalDate === normalized.date ? courseId : undefined)
      if (conflict)
        throw new Error(`该时段与「${conflict.name}」冲突，请选择其他日期或节次。`)
    }
    save({ ...data.value, localAdjustments: [...remaining, { courseId, originalDate, change: normalized }] })
  }

  function undoLocalOccurrenceAdjustment(courseId: string, originalDate: string) {
    const occurrence = getLocalOccurrence(courseId, originalDate)
    if (!occurrence?.adjustment) {
      assertStorageCurrent()
      return
    }
    const remaining = localAdjustments.value.filter(item => item !== occurrence.adjustment)
    const conflict = occurrenceConflict(localDate(originalDate), occurrence.course, remaining, courseId)
    if (conflict)
      throw new Error(`原时段与「${conflict.name}」冲突，无法恢复。请先处理这节冲突课程。`)
    save({ ...data.value, localAdjustments: remaining })
  }

  function copyUserState(state: TimetableSnapshot | TimetableBackup) {
    return {
      classProfile: state.classProfile ? { ...state.classProfile } : null,
      personalCourses: state.personalCourses.map(course => ({ ...course, weeks: [...course.weeks] })),
      overrides: state.overrides.map(item => ({
        ...item,
        changes: item.changes ? { ...item.changes, weeks: item.changes.weeks ? [...item.changes.weeks] : undefined } : undefined,
      })),
      localAdjustments: state.localAdjustments?.map(item => ({ ...item, change: { ...item.change } })),
      settings: { ...state.settings },
    }
  }

  function saveBackup() {
    load()
    const snapshot: TimetableBackup = { createdAt: new Date().toISOString(), ...copyUserState(data.value) }
    save({ ...data.value, backup: snapshot })
  }

  function restoreBackup() {
    load()
    if (!backup.value)
      throw new Error('尚未保存我的课表备份。')
    const restored = copyUserState(backup.value)
    if (storage.value.version === 2)
      restored.settings = { ...settings.value, setupCompleted: restored.settings.setupCompleted }
    save({ ...data.value, ...restored })
    selectedWeek.value = currentWeek(new Date(), settings.value)
  }

  function selectWeek(week: number) {
    if (Number.isInteger(week))
      selectedWeek.value = Math.max(1, Math.min(settings.value.totalWeeks, week))
  }

  function getNextCourse(now = new Date()) {
    load()
    return nextCourse(mergedCourses.value, settings.value, now, localAdjustments.value)
  }

  return {
    classProfile,
    personalCourses,
    overrides,
    backup,
    settings,
    activeSemesterId,
    isBundledSemester,
    semesterArchives,
    templateCoursesFor,
    selectedWeek,
    loaded,
    storageIssue,
    mergedCourses,
    scheduledDays,
    weeklyCourses,
    load,
    save,
    retryLoad,
    rebuildStorage,
    createSemester,
    switchSemester,
    setProfile,
    skipSetup,
    addCourse,
    updateCourse,
    removeCourse,
    restoreTemplates,
    coursesOnDate,
    getLocalOccurrence,
    getLocalAdjustmentsForDate,
    setLocalOccurrenceAdjustment,
    undoLocalOccurrenceAdjustment,
    saveBackup,
    restoreBackup,
    selectWeek,
    getNextCourse,
  }
})
