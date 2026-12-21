import type { DemoScheduleState, DemoStudent } from '../data/academic-demo-schedule'
import type { AcademicRecords, AcademicRecordsState } from '../types/academic'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { readDemoTimetable } from '../data/academic-demo-schedule'
import { ACADEMIC_TERM } from '../data/academic-schedule'
import { nextPublishedLesson, publishedDay, schoolClock } from '../utils/academic-timetable'
import { dateKey } from '../utils/calendar'
import { useCampusAccount } from './campus-account'

export const useAcademicSession = defineStore('academic-preview', () => {
  const account = useCampusAccount()
  const preview = computed(() => account.demoAccountsEnabled && !account.schoolSession)
  const school = computed(() => account.schoolSession)
  const demoActor = ref<DemoStudent>('a')
  const student = ref<DemoStudent | null>(null)
  const bindingGeneration = ref(0)
  // Navigation can outlive a page or a binding. Keep course names out of URLs
  // and resolve focus tokens only against lessons the current student can see.
  const focusKeys = new Map<string, string>()
  let focusPrefix = ''
  function slotKey(slot: string) {
    let key = focusKeys.get(slot)
    if (key === undefined) {
      key = `${focusPrefix}-${focusKeys.size}`
      focusKeys.set(slot, key)
    }
    return key
  }
  watch(() => account.generation, () => {
    student.value = null
    changeFocus()
  }, { flush: 'sync' })
  function changeFocus() {
    bindingGeneration.value++
    focusKeys.clear()
    focusPrefix = `${Math.random().toString(36).slice(2)}-${bindingGeneration.value}`
  }
  const bound = computed(() => school.value ? !!account.identity?.bindingId : preview.value && student.value !== null)
  const recordsScope = computed(() => {
    if (!bound.value)
      return ''
    if (preview.value)
      return 'demo'
    return school.value && account.syntheticAcademicsEnabled ? 'fixture' : ''
  })
  const academicRecords = computed<AcademicRecords | undefined>(() => account.academicRecords)
  const academicRecordsState = computed<AcademicRecordsState>(() => account.academicRecordsState)
  const academicRecordsIssue = computed(() => account.academicRecordsIssue)
  const states = ref<Record<DemoStudent, DemoScheduleState>>({ a: 'published', b: 'published' })
  const demoScheduleState = computed(() => student.value ? states.value[student.value] : 'pending')
  const publication = computed(() => {
    if (school.value)
      return account.publication
    if (!preview.value || !student.value)
      return
    const result = readDemoTimetable({ student: student.value, state: demoScheduleState.value }, ACADEMIC_TERM.id)
    return result.state === 'ready' ? result : undefined
  })
  // The preview has two consecutive full publications for one student. Read the
  // earlier copy in the same scope so a reopened revised day can show its old room.
  const previous = computed(() => {
    if (school.value)
      return account.previousPublication
    if (!student.value || !publication.value || publication.value.revision <= 1)
      return
    const first = readDemoTimetable({ student: student.value, state: 'published' }, publication.value.termId)
    return first.state === 'ready' && first.revision === publication.value.revision - 1 ? first : undefined
  })
  const timetableSource = computed(() => !school.value && !bound.value ? 'legacy' : publication.value ? 'published' : 'pending')
  const unavailableTitle = computed(() => {
    if (!school.value)
      return '个人课表待同步'
    return { loading: '正在读取个人课表', ready: '', pending: '个人课表待同步', denied: '本学期课表未获授权', error: '个人课表暂时无法读取' }[account.timetableState]
  })
  const unavailableDetail = computed(() => school.value && (account.statusIssue || account.timetableIssue)
    ? account.statusIssue || account.timetableIssue
    : '课表同步后，这里会显示你的下一节课。')
  const timetableRevision = computed(() => publication.value ? `r${publication.value.revision}` : '')
  const publicationTime = computed(() => {
    const value = publication.value?.publishedAt
    if (!value)
      return ''
    const clock = schoolClock(new Date(value))
    return `${dateKey(clock)} ${String(clock.getHours()).padStart(2, '0')}:${String(clock.getMinutes()).padStart(2, '0')}`
  })
  function bindDemo(account: DemoStudent = 'a') {
    if (preview.value && account !== student.value) {
      changeFocus()
      demoActor.value = account
      student.value = account
    }
  }
  function unbindDemo(expectedGeneration = bindingGeneration.value) {
    if (!student.value || expectedGeneration !== bindingGeneration.value)
      return false
    changeFocus()
    student.value = null
    return true
  }
  function setDemoScheduleState(state: DemoScheduleState) {
    if (preview.value && student.value && (state !== 'moved' || student.value === 'a'))
      states.value[student.value] = state
  }
  function lessonsForDay(date: Date) {
    return publishedDay(publication.value, date, previous.value, slotKey)
  }
  function nextLesson(now: Date) {
    return nextPublishedLesson(publication.value, now, previous.value, slotKey)
  }
  async function refreshRecords({ keepCurrent = false } = {}) {
    if (!account.syntheticAcademicsEnabled)
      return
    if (!bound.value && !keepCurrent)
      await account.refresh()
    await account.refreshAcademicRecords({ keepCurrent })
  }
  return {
    preview,
    school,
    bound,
    demoActor,
    student,
    bindingGeneration,
    timetableSource,
    timetableRevision,
    publicationTime,
    unavailableTitle,
    unavailableDetail,
    demoScheduleState,
    bindDemo,
    unbindDemo,
    setDemoScheduleState,
    lessonsForDay,
    nextLesson,
    refresh: account.refresh,
    syntheticAcademicsEnabled: account.syntheticAcademicsEnabled,
    recordsScope,
    academicRecords,
    academicRecordsState,
    academicRecordsIssue,
    refreshRecords,
  }
})
