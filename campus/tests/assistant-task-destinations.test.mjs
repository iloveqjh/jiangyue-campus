import assert from 'node:assert/strict'
import { register } from 'node:module'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { beginAssistantTask, cancelAssistantTask, readAssistantCourseDraft, takeAssistantTaskReceipt } = await import('../src/pages/assistant/tool-state.ts')
const { useTimetableStore, TIMETABLE_STORAGE_KEY } = await import('../src/stores/timetable.ts')
const { useAcademicSession } = await import('../src/stores/academic-preview-session.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { ACADEMIC_CALENDAR_EVENTS } = await import('../src/data/calendar.ts')
const { default: Calendar } = await import('../src/pages/calendar/index.vue')
const { default: Editor } = await import('../src/pages/timetable/course-edit.vue')
const { default: Timetable } = await import('../src/pages/timetable/index.vue')

const course = { name: '合成实践课', weekday: 4, startPeriod: 3, endPeriod: 4, weeks: [3, 4], location: '合成甲室' }
function setup(t) {
  setActivePinia(createPinia())
  const storage = new Map()
  const navigation = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    navigateTo: ({ url }) => navigation.push(url),
    navigateBack: () => navigation.push('back'),
    showToast() {},
  }
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  async function open(component, query = {}) {
    const hooks = {}
    globalThis.__campusTestHooks = hooks
    const scope = effectScope()
    const page = scope.run(() => component.setup({}, { expose() {} }))
    t.after(() => {
      hooks.onUnload?.()
      scope.stop()
    })
    await hooks.onLoad(query)
    await hooks.onShow?.()
    await nextTick()
    return { page, ready: hooks.onReady }
  }
  return { open, store: useTimetableStore(), storage, navigation }
}

test('calendar confirms the selected day in the rendered month; invalid dates and unrelated event links cannot confirm it', async (t) => {
  const { open } = setup(t)
  const date = '2028-02-29'
  const plan = { mode: 'calendar', date }
  const id = beginAssistantTask(plan)
  const { page, ready } = await open(Calendar, { assistantTask: id, date })
  assert.equal(page.selectedDate.value, date)
  assert.equal(page.monthTitle.value, '2028年2月')
  assert.ok(page.days.value.some(day => day.key === date && day.inMonth))
  ready()
  assert.deepEqual(takeAssistantTaskReceipt(id), plan)

  const invalidId = beginAssistantTask(plan)
  const invalid = await open(Calendar, { assistantTask: invalidId, date: '2027-02-29' })
  invalid.ready()
  assert.equal(takeAssistantTaskReceipt(invalidId), undefined)
  const event = ACADEMIC_CALENDAR_EVENTS[0]
  const otherId = beginAssistantTask(plan)
  const original = await open(Calendar, { assistantTask: otherId, date, eventId: event.id })
  assert.equal(original.page.selectedDate.value, event.startDate)
  original.ready()
  assert.equal(takeAssistantTaskReceipt(otherId), undefined)
})

test('building the local timetable requires a separate student action; only saved fields and the stored course ID appear in the receipt', async (t) => {
  const { open, store, storage, navigation } = setup(t)
  const id = beginAssistantTask({ mode: 'course', draft: course })
  useAcademicSession().bindDemo('a')
  const { page } = await open(Editor, { assistantTask: id })
  assert.equal(page.form.room, course.location)
  page.save()
  assert.equal(storage.has(TIMETABLE_STORAGE_KEY), false)
  page.openLocalTimetable()
  assert.equal(navigation.at(-1), '/pages/timetable/index?source=legacy')
  const { page: table } = await open(Timetable, { source: 'legacy' })
  assert.equal(table.usePersonal.value, false)
  table.skip()
  assert.equal(store.settings.setupCompleted, true)
  assert.deepEqual(store.personalCourses, [])
  const { page: replay } = await open(Editor, { assistantTask: id })
  page.form.name = '  合成改名课  '
  page.selectWeekday({ detail: { value: 4 } })
  page.save()
  page.save()
  replay.save()
  assert.equal(replay.draftUnavailable.value, true)
  assert.equal(navigation.at(-1), 'back')
  const reloaded = useTimetableStore(createPinia())
  reloaded.load()
  assert.equal(reloaded.personalCourses.length, 1)
  const saved = reloaded.personalCourses[0]
  assert.equal(saved.name, '合成改名课')
  assert.equal(saved.room, course.location)
  assert.equal(saved.weekday, 5)
  assert.equal(saved.source, 'personal')
  assert.deepEqual(takeAssistantTaskReceipt(id), { mode: 'course', courseId: saved.id, name: saved.name, weekday: 5, startPeriod: 3, endPeriod: 4, weeks: [3, 4] })
  assert.equal(readAssistantCourseDraft(id), undefined)
})

test('missing course fields stay blank, conflicts and failed storage preserve the draft, and cancellation writes nothing', async (t) => {
  const { open, store } = setup(t)
  store.skipSetup()
  const firstId = beginAssistantTask({ mode: 'course', draft: { name: course.name } })
  const { page: partial } = await open(Editor, { assistantTask: firstId })
  assert.deepEqual([partial.form.weekday, partial.form.startSection, partial.form.endSection, ...partial.form.weeks], [0, 0, 0])
  partial.save()
  assert.ok(partial.saveError.value)
  partial.cancelDraft()
  assert.equal(takeAssistantTaskReceipt(firstId), undefined)
  assert.deepEqual(store.personalCourses, [])

  store.addCourse({ name: '已有合成课', weekday: 4, startSection: 4, endSection: 5, weeks: [4] })
  const id = beginAssistantTask({ mode: 'course', draft: course })
  const { page } = await open(Editor, { assistantTask: id })
  page.save()
  assert.match(page.saveError.value, /冲突/)
  page.form.weekday = 3
  const write = uni.setStorageSync
  uni.setStorageSync = () => {
    throw new Error('synthetic storage failure')
  }
  page.save()
  assert.match(page.saveError.value, /保存失败/)
  assert.deepEqual(readAssistantCourseDraft(id), course)
  assert.equal(store.personalCourses.length, 1)
  uni.setStorageSync = write
  page.save()
  assert.equal(store.personalCourses.length, 2)
  assert.equal(takeAssistantTaskReceipt(id).courseId, store.personalCourses[1].id)
})

test('a cancelled or expired handoff and an injected edit ID cannot write an existing or new course', async (t) => {
  const { open, store } = setup(t)
  store.skipSetup()
  const id = beginAssistantTask({ mode: 'course', draft: course })
  const { page } = await open(Editor, { assistantTask: id })
  cancelAssistantTask(id)
  page.save()
  assert.equal(page.draftUnavailable.value, true)
  const forgedId = beginAssistantTask({ mode: 'course', draft: course })
  const forged = await open(Editor, { assistantTask: forgedId, id: 'personal:unrelated' })
  forged.page.save()
  assert.equal(forged.page.draftUnavailable.value, true)
  assert.equal(takeAssistantTaskReceipt(forgedId), undefined)
  const lateId = beginAssistantTask({ mode: 'course', draft: course })
  const late = await open(Editor, { assistantTask: lateId })
  const later = Date.now() + 16 * 60_000
  t.mock.method(Date, 'now', () => later)
  late.page.save()
  assert.equal(late.page.draftUnavailable.value, true)
  assert.deepEqual(store.personalCourses, [])
  assert.equal(takeAssistantTaskReceipt(lateId), undefined)
})

async function addFromCalendarDay(f, date, view = 'day') {
  const { page: table } = await f.open(Timetable, { source: 'legacy', date, view })
  table.addCourse()
  const target = new URL(f.navigation.at(-1), 'https://example.test')
  assert.equal(target.pathname, '/pages/timetable/course-edit')
  const { page } = await f.open(Editor, Object.fromEntries(target.searchParams))
  return { table, page }
}

test('日视图新增沿用选中的星期，保留每周规则和手动调整；周表无指定日', async (t) => {
  const f = setup(t)
  f.store.skipSetup()
  const { table, page } = await addFromCalendarDay(f, '2026-11-01')
  assert.equal(page.form.weekday, 7)
  assert.equal(page.form.weeks.length, f.store.settings.totalWeeks)
  page.form.name = '周日读书会'
  page.save()
  assert.equal(table.selectedDayCourses.value[0].name, '周日读书会')
  assert.equal(f.storage.get(TIMETABLE_STORAGE_KEY).personalCourses[0].weekday, 7)
  const { page: weekday } = await addFromCalendarDay(f, '2026-11-04')
  assert.equal(weekday.form.weekday, 3)
  weekday.selectWeekday({ detail: { value: '4' } })
  weekday.form.name = '改成周五'
  weekday.save()
  assert.equal(f.store.personalCourses[1].weekday, 5)
  const { page: weekly } = await addFromCalendarDay(f, '2026-11-04', 'week')
  assert.equal(weekly.form.weekday, 1)
  assert.equal(f.navigation.at(-1), '/pages/timetable/course-edit')
})

test('补课日新增按源教学周与星期说明，假日、考试周不承诺当天能排课', async (t) => {
  const f = setup(t)
  f.store.skipSetup()
  const { table, page } = await addFromCalendarDay(f, '2026-09-20')
  assert.equal(page.form.weekday, 5)
  assert.match(page.dateHint.value, /第 2 周.*周五/)
  page.form.name = '周五实践'
  page.save()
  assert.equal(table.selectedDayCourses.value[0].name, '周五实践')
  for (const day of ['2026-09-25', '2027-01-11']) {
    const { table, page } = await addFromCalendarDay(f, day)
    assert.equal(table.selectedDayCourses.value.length, 0)
    assert.match(page.dateHint.value, /不排普通课/)
  }
})

test('新增入口的日期不覆盖已有课程和小粤草稿，切学期后按对应日历判断', async (t) => {
  const f = setup(t)
  f.store.skipSetup()
  const id = f.store.addCourse({ name: '原有课程', weekday: 2, startSection: 1, endSection: 2, weeks: [3] })
  const edit = await f.open(Editor, { id, date: '2026-11-01' })
  assert.equal(edit.page.form.weekday, 2)
  const task = beginAssistantTask({ mode: 'course', draft: course })
  const draft = await f.open(Editor, { assistantTask: task, date: '2026-11-01' })
  assert.equal(draft.page.form.weekday, course.weekday)
  assert.deepEqual(draft.page.form.weeks, course.weeks)
  cancelAssistantTask(task)
  f.store.createSemester({ semesterStartDate: '2027-03-01', totalWeeks: 18 })
  const { page } = await addFromCalendarDay(f, '2027-03-14')
  assert.equal(page.form.weekday, 7)
  assert.equal(page.form.weeks.length, 18)
})

test('课程编辑使用当前学期的周数，并阻止切换学期前的表单写入新学期', async (t) => {
  const { open, store } = setup(t)
  store.skipSetup()
  const originalSemester = store.activeSemesterId
  const { page: previous } = await open(Editor)
  previous.form.name = '旧学期未保存课程'

  store.createSemester({ semesterStartDate: '2027-03-01', totalWeeks: 22 })
  const nextSemester = store.activeSemesterId
  previous.save()
  assert.match(previous.saveError.value, /当前学期已切换/)
  assert.equal(previous.form.name, '旧学期未保存课程')
  assert.deepEqual(store.personalCourses, [])

  const { page } = await open(Editor)
  assert.equal(page.form.weeks.length, 22)
  page.setWeeks('even')
  assert.deepEqual(page.form.weeks, [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22])
  page.form.name = '新学期课程'
  page.save()
  assert.equal(store.personalCourses[0].weeks.at(-1), 22)

  store.switchSemester(originalSemester)
  assert.deepEqual(store.personalCourses, [])
  store.switchSemester(nextSemester)
  assert.equal(store.personalCourses[0].name, '新学期课程')
})
