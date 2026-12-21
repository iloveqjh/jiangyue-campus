/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { default: Timetable } = await import('../src/pages/timetable/index.vue')
const { default: CourseEditor } = await import('../src/pages/timetable/course-edit.vue')
const { useAcademicSession } = await import('../src/stores/academic-preview-session.ts')
const { useTimetableStore, TIMETABLE_STORAGE_KEY } = await import('../src/stores/timetable.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { dateKey } = await import('../src/utils/calendar.ts')
const { localDate } = await import('../src/utils/timetable.ts')
const wednesday = '2026-11-25'

function setup(t) {
  setActivePinia(createPinia())
  const storage = new Map()
  const navigation = []
  const modals = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    navigateTo: ({ url }) => navigation.push(url),
    redirectTo: ({ url }) => navigation.push(url),
    navigateBack() {},
    showToast() {},
    showModal: options => modals.push(options),
  }
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  async function openPage(component, query) {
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
    return page
  }
  return { session: useAcademicSession(), store: useTimetableStore(), storage, navigation, modals, openPage }
}

test('同节学校排课在日程、周格和已打开的详情一起换馆，教务详情只读', async (t) => {
  const f = setup(t)
  f.session.bindDemo('a')
  const page = await f.openPage(Timetable, { date: wednesday, view: 'day' })
  assert.equal(page.usePersonal.value, true)
  assert.equal(page.viewMode.value, 'day')
  assert.equal(dateKey(page.selectedDayDate.value), wednesday)
  assert.deepEqual(f.navigation, [])
  const sport = page.selectedDayCourses.value.find(course => course.name === '羽毛球')
  assert.equal(sport.source, 'school')
  assert.equal(sport.room, '体育馆 A 场')
  page.openCourse(sport, page.selectedDayDate.value)
  assert.equal(page.detailCourse.value.id, sport.id)
  f.session.setDemoScheduleState('moved')
  await nextTick()
  assert.equal(page.detailOpen.value, true)
  page.viewMode.value = 'week'
  const block = page.days.value[2].blocks.find(block => block.courses.some(course => course.id === sport.id))
  for (const course of [
    page.selectedDayCourses.value.find(course => course.id === sport.id),
    block.courses.find(course => course.id === sport.id),
    page.detailCourse.value,
  ]) {
    assert.equal(course.room, '体育馆 B 场')
    assert.equal(course.previousRoom, '体育馆 A 场')
    assert.equal(course.courseCode, 'PE101')
  }
  page.detailOpen.value = false
  page.openWeekBlock(block, page.selectedDayDate.value)
  assert.equal(page.detailOpen.value, true)
  assert.equal(page.detailCourse.value.id, sport.id)
  page.editCourse()
  page.removeCourse()
  page.addCourse()
  assert.deepEqual(f.navigation, [])
  assert.deepEqual(f.modals, [])
  assert.equal(f.storage.has(TIMETABLE_STORAGE_KEY), false)
})

test('合成发布的 30607 连排 6、7 节，30305 留空第 4 节，两格详情都列全节次和时间', async (t) => {
  const f = setup(t)
  f.session.bindDemo('a')
  const page = await f.openPage(Timetable, { source: 'personal', date: wednesday, view: 'week' })
  const lesson = '交互原型实验'
  const blocks = page.days.value[2].blocks
  const split = blocks.filter(block => block.courses.some(course => course.name === lesson))
  assert.deepEqual(split.map(block => [block.startSection, block.endSection]), [[3, 3], [5, 5]])
  assert.ok(blocks.every(block => block.startSection > 4 || block.endSection < 4))
  assert.deepEqual(page.selectedDayCourses.value.filter(row => row.name === lesson).map(row => row.startSection), [3, 5])
  for (const block of split) {
    page.openWeekBlock(block, page.selectedDayDate.value)
    assert.equal(page.detailCourse.value.id, block.courses[0].id)
    assert.equal(page.detailCourse.value.courseCode, 'IN205')
    assert.equal(page.detailCourse.value.room, undefined)
    assert.deepEqual(page.detailCourse.value.weeks, [1, 3, 5, 7, 9, 11, 13, 15])
    assert.deepEqual(page.detailSchedule.value, { weekday: '周三', sections: '3、5', times: ['09:55 — 10:40', '11:35 — 12:20'] })
  }
  const pair = blocks.find(block => block.courses.some(course => course.courseCode === 'PE101'))
  assert.deepEqual([pair.startSection, pair.endSection], [6, 7])
  page.openWeekBlock(pair, page.selectedDayDate.value)
  assert.equal(page.detailCourse.value.room, '体育馆 A 场')
  assert.deepEqual(page.detailSchedule.value, { weekday: '周三', sections: '6—7', times: ['14:00 — 15:35'] })

  const even = await f.openPage(Timetable, { source: 'personal', date: '2026-11-18' })
  assert.ok(even.selectedDayCourses.value.every(row => row.name !== lesson))
  const makeup = await f.openPage(Timetable, { source: 'personal', date: '2026-10-31', view: 'week' })
  const madeUp = makeup.days.value[5].blocks.find(block => block.startSection === 5)
  makeup.openWeekBlock(madeUp, makeup.selectedDayDate.value)
  assert.equal(makeup.detailCourse.value.name, lesson)
  assert.equal(makeup.detailSchedule.value.weekday, '周六（按周三课表）')
  assert.equal(makeup.detailSchedule.value.sections, '3、5')
})

test('周表链接按日期和课时定位，换人和隔天重开旧链接都不能展开上一节详情', async (t) => {
  const f = setup(t)
  f.session.bindDemo('a')
  const lesson = f.session.lessonsForDay(localDate(wednesday)).blocks.find(block => block.courseName === '羽毛球')
  const query = { view: 'week', date: wednesday, lesson: encodeURIComponent(lesson.key) }
  const page = await f.openPage(Timetable, query)
  assert.equal(page.viewMode.value, 'week')
  assert.equal(dateKey(page.selectedDayDate.value), wednesday)
  assert.equal(page.detailOpen.value, true)
  assert.equal(page.detailCourse.value.id, lesson.key)
  f.session.bindDemo('b')
  await nextTick()
  assert.equal(page.detailOpen.value, false)
  assert.equal(page.detailCourse.value, undefined)
  assert.ok(page.selectedDayCourses.value.some(course => course.name === '篮球' && course.room === '篮球场 2 号场'))
  const otherStudent = await f.openPage(Timetable, query)
  assert.equal(otherStudent.detailOpen.value, false)
  assert.equal(otherStudent.detailCourse.value, undefined)
  f.session.bindDemo('a')
  const otherDay = await f.openPage(Timetable, { ...query, date: '2026-12-02' })
  assert.equal(dateKey(otherDay.selectedDayDate.value), '2026-12-02')
  assert.equal(otherDay.detailOpen.value, false)
  assert.equal(otherDay.detailCourse.value, undefined)
  assert.deepEqual(f.navigation, [])
})

test('待同步与已发布空日可辨，本机旧表保留所选日期、周视图和编辑能力', async (t) => {
  const f = setup(t)
  f.store.skipSetup()
  const id = f.store.addCourse({ name: '本机手填课', room: '原地点', weekday: 3, startSection: 6, endSection: 7, weeks: [11] })
  f.store.saveBackup()
  const before = structuredClone(f.storage.get(TIMETABLE_STORAGE_KEY))
  f.session.bindDemo('a')
  const sunday = await f.openPage(Timetable, { date: '2026-11-29' })
  assert.equal(sunday.pendingPersonal.value, false)
  assert.deepEqual(sunday.selectedDayCourses.value, [])
  f.session.setDemoScheduleState('pending')
  const page = await f.openPage(Timetable, { date: wednesday, view: 'week' })
  assert.equal(page.pendingPersonal.value, true)
  assert.deepEqual(page.selectedDayCourses.value, [])
  assert.ok(page.days.value.every(day => day.blocks.length === 0))
  page.showLegacy()
  assert.equal(page.usePersonal.value, false)
  assert.equal(dateKey(page.selectedDayDate.value), wednesday)
  assert.equal(page.viewMode.value, 'week')
  assert.deepEqual(page.selectedDayCourses.value.map(course => course.id), [id])
  assert.deepEqual(f.storage.get(TIMETABLE_STORAGE_KEY), before)

  const legacy = await f.openPage(Timetable, { source: 'legacy', date: wednesday, view: 'week' })
  assert.equal(legacy.usePersonal.value, false)
  assert.equal(dateKey(legacy.selectedDayDate.value), wednesday)
  legacy.openCourse(legacy.selectedDayCourses.value[0], legacy.selectedDayDate.value)
  legacy.editCourse()
  const target = new URL(f.navigation.at(-1), 'https://example.test')
  assert.equal(target.pathname, '/pages/timetable/course-edit')
  assert.equal(target.searchParams.get('id'), id)
  const editor = await f.openPage(CourseEditor, Object.fromEntries(target.searchParams))
  assert.equal(editor.form.room, '原地点')
  editor.form.room = '本机新地点'
  editor.save()
  assert.equal(editor.saveError.value, '')
  assert.equal(legacy.selectedDayCourses.value[0].room, '本机新地点')
  assert.deepEqual(f.storage.get(TIMETABLE_STORAGE_KEY).backup, before.backup)
  f.session.setDemoScheduleState('published')
  assert.equal(legacy.usePersonal.value, false)
  assert.equal(legacy.selectedDayCourses.value[0].source, 'personal')
})

test('学校课表按北京时间选择今天，本机存储异常只在切到旧表时读取', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 24, 16, 1) })
  const f = setup(t)
  f.storage.set(TIMETABLE_STORAGE_KEY, '{invalid-local-json')
  f.session.bindDemo('a')
  const table = await f.openPage(Timetable, { source: 'personal' })
  assert.equal(dateKey(table.selectedDayDate.value), wednesday)
  assert.equal(table.selectedDayIsToday.value, true)
  assert.ok(table.selectedDayCourses.value.some(course => course.name === '羽毛球'))
  assert.equal(f.store.storageIssue, '')
  table.showLegacy()
  assert.equal(dateKey(table.selectedDayDate.value), wednesday)
  assert.match(f.store.storageIssue, /本地课表数据格式异常/)
  assert.equal(f.storage.get(TIMETABLE_STORAGE_KEY), '{invalid-local-json')
})

test('学期外链接保留所选日期的提示，按同一周表显示最近有效教学周', async (t) => {
  const f = setup(t)
  f.session.bindDemo('a')
  const page = await f.openPage(Timetable, { date: '2026-09-09', view: 'week' })
  assert.match(page.outsideDateNotice.value, /9月9日在本学期之外.*第 1 教学周/)
  assert.equal(dateKey(page.selectedDayDate.value), '2026-09-16')
  assert.equal(page.detailOpen.value, false)
  page.chooseWeek(2)
  assert.equal(page.outsideDateNotice.value, '')
  assert.equal(page.viewMode.value, 'week')
})
