/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import { createPinia, setActivePinia } from 'pinia'
import ts from 'typescript'
import * as vue from 'vue'
import { mountSetup } from './helpers/mount-setup.mjs'
import './helpers/app-loader.mjs'

let pages
test.beforeEach(() => {
  pages = vue.effectScope()
})
test.afterEach(() => pages.stop())

const timetableData = await import('../src/data/timetable.ts')
const timetableUtils = await import('../src/utils/timetable.ts')
const { academicSettings, schoolClock } = await import('../src/utils/academic-timetable.ts')
const { useAcademicSession } = await import('../src/stores/academic-preview-session.ts')
const { useCampusAccount } = await import('../src/stores/campus-account.ts')
const { appVersionStamp } = await import('../src/data/app-version.ts')
const { dateKey } = await import('../src/utils/calendar.ts')
const homePreferences = await import('../src/stores/home-preferences.ts')
const { MAKEUP_SCHEDULES } = await import('../src/data/academic-schedule.ts')
const { useTimetableStore } = await import('../src/stores/timetable.ts')
const { useCourseDetail } = await import('../src/pages/timetable/useCourseDetail.ts')
const { useTimetableSchedule } = await import('../src/pages/timetable/useTimetableSchedule.ts')
const { useTimetableSettings } = await import('../src/pages/timetable/useTimetableSettings.ts')
const communityData = await import('../src/data/community.ts')
const { LatestRequest } = await import('../src/utils/latest-request.ts')
const { useDayRefresh } = await import('../src/utils/day-refresh.ts')
const sparkDays = await import('../src/utils/spark-days.ts')
register('./helpers/store-integration-loader.mjs', import.meta.url)
const { useCommunityStore } = await import('../src/stores/community.ts')

function communityStore(repository) {
  setActivePinia(createPinia())
  globalThis.__campusTestCommunityRepository = repository
  return useCommunityStore()
}

// Execute the page's actual computed state with the real store and date resolver.
// Lifecycle hooks stay idle so no timers or network requests run in this test.
function pageState(file, store, names, onLoad = () => {}) {
  const source = readFileSync(new URL(`../src/pages/${file}`, import.meta.url), 'utf8')
  const script = source.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '')
  const bindings = {
    computed: vue.computed,
    reactive: vue.reactive,
    ref: vue.ref,
    watch: vue.watch,
    watchEffect: vue.watchEffect,
    LatestRequest,
    ...sparkDays,
    useDayRefresh,
    ...timetableData,
    ...timetableUtils,
    ...homePreferences,
    academicSettings,
    schoolClock,
    useAcademicSession,
    useCampusAccount,
    appVersionStamp,
    dateKey,
    useTimetableStore: () => store,
    useCourseDetail,
    useTimetableSchedule,
    useTimetableSettings,
    useCommunityStore: () => ({ getPostQuery: () => ({ items: [] }), getPostsByContext: () => [] }),
    useMessagesStore: () => ({ syncBadge: () => {} }),
    onLoad,
    onReady: () => {},
    onShow: () => {},
    onHide: () => {},
    onUnload: () => {},
    onShareAppMessage: () => {},
    onShareTimeline: () => {},
  }
  const code = ts.transpileModule(`${script}\nreturn { ${names.join(', ')} }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  return mountSetup(pages, () => compileFunction(code, Object.keys(bindings))(...Object.values(bindings)))
}

function setup({ empty = false } = {}) {
  const storage = new Map()
  globalThis.uni = {
    getStorageSync: key => storage.has(key) ? structuredClone(storage.get(key)) : '',
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
  }
  setActivePinia(createPinia())
  const store = useTimetableStore()
  if (empty)
    return store
  store.skipSetup()
  store.addCourse({ name: '恢复教学', weekday: 4, startSection: 1, endSection: 2, weeks: [4] })
  for (const { sourceDate } of MAKEUP_SCHEDULES) {
    const source = timetableUtils.localDate(sourceDate)
    store.addCourse({
      name: sourceDate,
      room: '测试地点',
      weekday: timetableUtils.weekdayOf(source),
      startSection: 1,
      endSection: 2,
      weeks: [timetableUtils.teachingWeek(source, store.settings.semesterStartDate)],
    })
  }
  return store
}

test('rescued home shows no holiday classes and next class uses the actual post-holiday date', () => {
  const store = setup()
  const home = pageState('index.vue', store, ['now', 'todayCourses', 'courseSummary', 'featuredCourse', 'courseState', 'nextClass'])
  for (const date of ['2026-09-25', '2026-10-02', '2026-10-07']) {
    home.now.value = timetableUtils.localDate(date)
    assert.deepEqual(home.todayCourses.value, [])
    assert.match(home.courseSummary.value, /假期.*停课/)
    assert.equal(home.courseState.value.occurrence.date.getDate(), 8)
    assert.equal(home.featuredCourse.value, undefined)
    assert.match(home.nextClass.value.title, /假期.*停课/)
  }
  home.now.value = timetableUtils.localDate('2026-10-08')
  assert.equal(home.todayCourses.value.length, 1)
  assert.equal(home.featuredCourse.value.date, '今天 · 周四')
})

test('rescued home selects all five source schedules while presenting the actual makeup date', () => {
  const store = setup()
  const home = pageState('index.vue', store, ['now', 'todayCourses', 'courseSummary', 'featuredCourse', 'courseState'])
  for (const { actualDate, sourceDate } of MAKEUP_SCHEDULES) {
    home.now.value = timetableUtils.localDate(actualDate)
    assert.deepEqual(home.todayCourses.value.map(course => course.name), [sourceDate])
    assert.equal(home.featuredCourse.value.name, sourceDate)
    assert.equal(timetableUtils.dateStamp(home.courseState.value.occurrence.date), timetableUtils.dateStamp(home.now.value))
    assert.equal(home.courseSummary.value, `补课日 · 按 ${timetableUtils.formatDate(timetableUtils.localDate(sourceDate))} 基础课表`)
    assert.match(home.featuredCourse.value.date, /^今天/)
  }
})

test('rescued agenda and seven-column week table both use actual scheduled days', () => {
  const store = setup()
  const page = pageState('timetable/index.vue', store, ['days', 'selectedDay', 'selectedSchedule', 'selectedDayCourses', 'weekOptions'])
  assert.equal(page.weekOptions.value.length, 19)
  for (const { actualDate, sourceDate } of MAKEUP_SCHEDULES) {
    const actual = timetableUtils.localDate(actualDate)
    store.selectWeek(timetableUtils.teachingWeek(actual, store.settings.semesterStartDate))
    page.selectedDay.value = timetableUtils.weekdayOf(actual)
    assert.equal(page.days.value.length, 7)
    const day = page.days.value[page.selectedDay.value - 1]
    assert.equal(page.selectedSchedule.value.schedule.kind, 'makeup')
    assert.equal(day.notice.label, '补课')
    assert.deepEqual(day.blocks.flatMap(block => block.courses.map(course => course.name)), [sourceDate])
    assert.deepEqual(page.selectedDayCourses.value.map(course => course.name), [sourceDate])
    assert.equal(timetableUtils.dateStamp(page.selectedSchedule.value.date), timetableUtils.dateStamp(actual))
  }
  store.selectWeek(3)
  for (let day = 1; day <= 7; day++) {
    page.selectedDay.value = day
    assert.equal(page.selectedSchedule.value.schedule.kind, 'no-class')
    assert.deepEqual(page.selectedDayCourses.value, [])
    assert.deepEqual(page.days.value[day - 1].blocks, [])
  }
})

test('校历的当天课表保留选定日期，首次选专业与法学分组后仍查看同一天', () => {
  const target = '2026-10-08'
  for (const grouped of [false, true]) {
    const store = setup({ empty: true })
    const calendar = pageState('calendar/index.vue', store, ['chooseDay', 'selectedInTerm', 'openDayTimetable'])
    calendar.chooseDay({ key: '2027-03-08', inMonth: true })
    assert.equal(calendar.selectedInTerm.value, false)
    calendar.chooseDay({ key: target, inMonth: true })
    assert.equal(calendar.selectedInTerm.value, true)
    let destination
    globalThis.uni.navigateTo = ({ url }) => {
      destination = url
    }
    calendar.openDayTimetable()
    assert.equal(destination, `/pages/timetable/index?date=${target}`)

    let loadPage
    const page = pageState('timetable/index.vue', store, ['now', 'selectedDayDate', 'chooseProfile', 'chooseLawGroup'], (callback) => {
      loadPage = callback
    })
    page.now.value = timetableUtils.localDate('2026-12-07')
    loadPage({ date: new URLSearchParams(destination.split('?')[1]).get('date') })
    assert.equal(store.settings.setupCompleted, false)
    const index = timetableData.CLASS_PROFILES.findIndex(profile => timetableData.isLawProfile(profile) === grouped)
    assert.ok(index >= 0)
    page.chooseProfile(index)
    if (grouped)
      page.chooseLawGroup(timetableData.LAW_GROUP_NAMES[0])
    assert.equal(store.settings.setupCompleted, true)
    assert.equal(dateKey(page.selectedDayDate.value), target)
  }
})

test('first feed query updates a mounted loading view, including failure and retry', async () => {
  let fail = true
  const store = communityStore({
    mode: 'local',
    initialize: async () => communityData.COMMUNITY_USERS[0],
    listPosts: async () => {
      if (fail)
        throw new Error('测试失败')
      return { items: [{ id: 'first', authorId: 'me' }], hasMore: false }
    },
  })
  // The first load creates the query before the page mounts its computed view.
  const loading = store.load()
  const view = []
  const stop = vue.watchEffect(() => {
    const state = store.getPostQuery()
    view.push({ loading: state.loading, error: state.error, ids: state.items.map(item => item.id) })
  })
  await assert.rejects(loading, /测试失败/)
  await vue.nextTick()
  assert.deepEqual(view.at(-1), { loading: false, error: '测试失败', ids: [] })
  fail = false
  await store.load()
  await vue.nextTick()
  assert.deepEqual(view.at(-1), { loading: false, error: '', ids: ['first'] })
  stop()
})

test('first comment query updates a mounted comment list after its request completes', async () => {
  let complete
  const store = communityStore({
    mode: 'local',
    listComments: () => new Promise((resolve) => { complete = resolve }),
  })
  const loading = store.loadComments('first')
  const view = []
  const stop = vue.watchEffect(() => {
    const state = store.getCommentQuery('first')
    view.push({ loading: state.loading, ids: state.items.map(item => item.id) })
  })
  complete({ items: [{ id: 'comment', postId: 'first' }], hasMore: false })
  await loading
  await vue.nextTick()
  assert.deepEqual(view.at(-1), { loading: false, ids: ['comment'] })
  stop()
})
