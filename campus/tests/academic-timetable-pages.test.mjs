/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { useAcademicSession } = await import('../src/stores/academic-preview-session.ts')
const { useCampusAccount } = await import('../src/stores/campus-account.ts')
const { TIMETABLE_STORAGE_KEY, useTimetableStore } = await import('../src/stores/timetable.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { CLASS_PROFILES } = await import('../src/data/timetable.ts')
const { REAL_TIMETABLE_TEMPLATES } = await import('../src/data/timetable-demo.ts')
const { currentWeek, localDate } = await import('../src/utils/timetable.ts')
const { dateKey } = await import('../src/utils/calendar.ts')
const { default: Home } = await import('../src/pages/index.vue')
const { default: Calendar } = await import('../src/pages/calendar/index.vue')
const { default: Timetable } = await import('../src/pages/timetable/index.vue')
const { default: OldPersonalLink } = await import('../src/pages/academic/timetable.vue')
const { default: Hub } = await import('../src/pages/academic/index.vue')
const { default: Identity } = await import('../src/pages/academic/identity.vue')
const { default: Exams } = await import('../src/pages/academic/exams.vue')

function setup(t) {
  setActivePinia(createPinia())
  const database = new Map()
  const navigation = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(database.get(key) ?? ''),
    setStorageSync: (key, value) => database.set(key, structuredClone(value)),
    navigateTo: ({ url }) => navigation.push(url),
    redirectTo: ({ url }) => navigation.push(url),
  }
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  function page(component) {
    const hooks = {}
    globalThis.__campusTestHooks = hooks
    const scope = effectScope()
    const page = scope.run(() => component.setup({}, { expose() {} }))
    t.after(() => {
      hooks.onUnload?.()
      scope.stop()
    })
    return { page, hooks }
  }
  return { page, navigation, database }
}

test('home, calendar, personal week and academic center read the same dated lesson after a move or account change', async (t) => {
  const f = setup(t)
  const session = useAcademicSession()
  const { page: home, hooks: homeHooks } = f.page(Home)
  const calendar = f.page(Calendar).page
  const hub = f.page(Hub).page
  const table = f.page(Timetable)
  const identity = f.page(Identity).page
  const day = '2026-11-25'
  home.now.value = new Date('2026-11-25T05:55:00Z')
  calendar.selectedDate.value = day
  hub.anchor.value = localDate(day)
  hub.selected.value = 2
  session.bindDemo('a')
  await nextTick()
  table.hooks.onLoad({ source: 'personal', date: day })
  table.hooks.onShow()
  const displayed = () => [
    [home.featuredCourse.value?.name, home.featuredCourse.value?.room],
    ...[calendar.dayLessons.value, hub.lessons.value].map((items) => {
      const sport = items.find(item => item.courseCode === 'PE101')
      return [sport?.courseName, sport?.room]
    }),
    ...table.page.selectedDayCourses.value.filter(item => item.courseCode === 'PE101').map(item => [item.name, item.room]),
  ]
  assert.deepEqual(displayed(), Array.from({ length: 4 }, () => ['羽毛球', '体育馆 A 场']))
  const originalKey = home.personalNext.value.block.key
  assert.doesNotMatch(originalKey, /羽毛球|PE101|体育馆/)
  session.setDemoScheduleState('moved')
  assert.deepEqual(displayed(), Array.from({ length: 4 }, () => ['羽毛球', '体育馆 B 场']))
  assert.equal(home.featuredCourse.value.previousRoom, '体育馆 A 场')
  for (const items of [calendar.dayLessons.value, hub.lessons.value]) {
    assert.deepEqual(items.filter(item => item.key === originalKey).map(item => item.previousRoom), ['体育馆 A 场'])
  }
  assert.equal(table.page.selectedDayCourses.value.find(item => item.id === originalKey)?.previousRoom, '体育馆 A 场')
  const card = homeHooks.onShareAppMessage()
  assert.deepEqual(card, { path: '/pages/index', title: '江粤校园 · 连接你与江粤的每一天', imageUrl: '/static/campus-share.png' })
  assert.deepEqual(homeHooks.onShareTimeline(), { title: card.title, query: '', imageUrl: card.imageUrl })
  home.openHomeCourse()
  const clicked = new URL(f.navigation.at(-1), 'https://example.test')
  calendar.openDayTimetable(originalKey)
  hub.timetable(originalKey)
  const target = clicked.pathname + clicked.search
  assert.deepEqual(f.navigation.slice(-3), [target, target, target])
  assert.equal(clicked.pathname, '/pages/timetable/index')
  assert.equal(clicked.searchParams.get('source'), 'personal')
  table.hooks.onLoad(Object.fromEntries(clicked.searchParams))
  assert.equal(table.page.detailCourse.value?.id, originalKey)
  assert.equal(table.page.detailOpen.value, true)
  const invalidLink = f.page(Timetable)
  invalidLink.hooks.onLoad({ source: 'personal', date: day, lesson: 'unknown%ID' })
  assert.equal(invalidLink.page.detailOpen.value, false)
  table.hooks.onLoad({ date: day, lesson: originalKey })
  identity.selectStudent('b')
  await nextTick()
  assert.deepEqual(displayed(), Array.from({ length: 4 }, () => ['篮球', '篮球场 2 号场']))
  assert.equal(table.page.detailCourse.value, undefined)
  assert.equal(table.page.detailOpen.value, false)
  table.hooks.onLoad({ date: day, lesson: originalKey })
  assert.equal(table.page.detailCourse.value, undefined)
  assert.equal(table.page.detailOpen.value, false)
  session.setDemoScheduleState('pending')
  assert.equal(home.featuredCourse.value, undefined)
  assert.equal(home.nextClass.value.title, '个人课表待同步')
  assert.equal(table.page.pendingPersonal.value, true)
  assert.deepEqual(calendar.dayLessons.value, [])
  assert.deepEqual(hub.lessons.value, [])
  calendar.openDayTimetable()
  hub.timetable()
  const oldDay = `/pages/timetable/index?source=legacy&date=${day}`
  assert.deepEqual(f.navigation.slice(-2), [oldDay, oldDay])
  session.setDemoScheduleState('published')
  calendar.selectedDate.value = '2026-11-29'
  hub.selected.value = 6
  table.page.selectedDay.value = 7
  assert.equal(table.page.pendingPersonal.value, false)
  assert.deepEqual([calendar.dayLessons.value, hub.lessons.value, table.page.selectedDayCourses.value], [[], [], []])
  hub.timetable()
  assert.equal(f.navigation.at(-1), '/pages/timetable/index?source=personal&date=2026-11-29')
  session.unbindDemo()
  assert.equal(home.personal.value, false)
  assert.deepEqual(hub.lessons.value, [])
})

test('课表只在学校教务开放时邀请登录，游客演示有自己的入口', (t) => {
  const cases = [
    { open: true, demo: false, label: '登录并查看个人课表' },
    { open: false, demo: false, label: '' },
    { open: false, demo: true, label: '体验演示课表' },
  ]
  for (const { open, demo, label } of cases) {
    const f = setup(t)
    const account = useCampusAccount()
    account.timetableLoginAvailable = open
    account.demoAccountsEnabled = demo
    const table = f.page(Timetable)
    table.hooks.onLoad({ date: '2026-11-25', view: 'week' })
    assert.equal(table.page.personalEntryLabel.value, label)
    table.page.choosePersonal()
    assert.deepEqual(f.navigation, label ? ['/pages/academic/identity?from=timetable&date=2026-11-25&view=week'] : [])
    if (demo) {
      const session = useAcademicSession()
      session.bindDemo('a')
      table.page.showLegacy()
      assert.equal(table.page.personalEntryLabel.value, '查看演示课表')
      table.page.choosePersonal()
      assert.equal(table.page.usePersonal.value, true)
      assert.equal(f.navigation.length, 1)
    }
  }
})

test('binding from a calendar-selected legacy date keeps the date and week mode, leaving local courses and backups intact', async (t) => {
  const f = setup(t)
  const initialize = t.mock.method(globalThis.__campusTestCommunityRepository, 'initialize')
  const store = useTimetableStore()
  store.skipSetup()
  store.addCourse({ name: '本机自建', weekday: 3, startSection: 6, endSection: 7, weeks: [11] })
  store.saveBackup()
  const before = structuredClone(f.database.get(TIMETABLE_STORAGE_KEY))
  const day = '2026-11-25'
  const entry = f.page(Timetable)
  entry.hooks.onLoad({ date: day, view: 'week' })
  await entry.hooks.onShow()
  assert.equal(initialize.mock.callCount(), 0)
  entry.hooks.onHide()
  entry.page.choosePersonal()
  assert.equal(f.navigation.at(-1), '/pages/academic/identity?from=timetable&date=2026-11-25&view=week')
  const identity = f.page(Identity).page
  identity.selectStudent('b')
  identity.bind()
  await entry.hooks.onShow()
  assert.equal(entry.page.usePersonal.value, true)
  assert.equal(entry.page.viewMode.value, 'week')
  assert.equal(entry.page.selectedDayDate.value.getDate(), 25)
  assert.ok(entry.page.selectedDayCourses.value.some(item => item.name === '篮球'))
  assert.equal(entry.page.selectedDayCourses.value.some(item => item.name === '本机自建'), false)
  assert.equal(f.navigation.length, 1)
  entry.page.showLegacy()
  assert.equal(entry.page.usePersonal.value, false)
  assert.equal(entry.page.viewMode.value, 'week')
  assert.deepEqual(entry.page.selectedDayCourses.value.map(item => item.name), ['本机自建'])
  uni.showModal = async () => ({ confirm: true })
  await identity.unbind()
  assert.equal(useAcademicSession().bound, false)
  const reopened = f.page(Timetable)
  reopened.hooks.onLoad({ date: day })
  reopened.hooks.onShow()
  assert.equal(reopened.page.usePersonal.value, false)
  assert.deepEqual(reopened.page.selectedDayCourses.value.map(item => item.name), ['本机自建'])
  assert.equal(reopened.page.selectedDayCourses.value.some(item => item.source === 'school'), false)
  assert.deepEqual(f.database.get(TIMETABLE_STORAGE_KEY), before)
})

for (const stop of [undefined, 'different day', 'page hidden', 'different student']) {
  test(`课程链接等本人的课表读完后再定位${stop ? `，离开时放弃（${stop}）` : ''}`, async (t) => {
    const f = setup(t)
    const session = useAcademicSession()
    const day = '2026-11-25'
    session.bindDemo('a')
    const lesson = session.lessonsForDay(localDate(day)).blocks.find(item => item.courseCode === 'PE101')
    assert.ok(lesson)
    session.setDemoScheduleState('pending')
    const gate = Promise.withResolvers()
    t.mock.method(session, 'refresh', async () => {
      await gate.promise
      session.setDemoScheduleState('published')
    })
    const table = f.page(Timetable)
    table.hooks.onLoad({ source: 'personal', date: day, lesson: lesson.key })
    assert.equal(table.page.detailOpen.value, false)
    const incoming = table.hooks.onShow()
    if (stop === 'different day')
      table.page.chooseWeek(1)
    if (stop === 'page hidden')
      table.hooks.onHide()
    if (stop === 'different student')
      session.bindDemo('b')
    gate.resolve()
    await incoming
    assert.equal(table.page.detailOpen.value, !stop)
    assert.equal(table.page.detailCourse.value?.id, stop ? undefined : lesson.key)
  })
}

test('本机专业课表的详情显示已确认学分，改地点照常显示，改名不套用原学分', async (t) => {
  const f = setup(t)
  const store = useTimetableStore()
  const profile = CLASS_PROFILES.find(item => item.classId === 'artificial-intelligence')
  store.setProfile(profile)
  const { page, hooks } = f.page(Timetable)
  hooks.onLoad({ source: 'legacy', date: '2026-11-24' })
  hooks.onShow()
  const course = page.selectedDayCourses.value.find(item => item.id === 'ai-programming-tue-10')
  assert.equal(course?.name, '程序设计基础及应用')
  page.openCourse(course, page.selectedDayDate.value)
  assert.equal(page.detailCourse.value.credits, 3)
  assert.deepEqual(page.detailMetadata.value.map(row => row.label), ['上课地点', '授课教师', '学分', '教学周次'])

  store.updateCourse(course.id, { ...course, room: '本机备注地点' })
  await nextTick()
  assert.equal(page.detailCourse.value.room, '本机备注地点')
  assert.equal(page.detailCourse.value.credits, 3)

  store.updateCourse(course.id, { ...course, name: '本机自定义课程' })
  await nextTick()
  assert.equal(page.detailCourse.value.name, '本机自定义课程')
  assert.equal(page.detailCourse.value.credits, undefined)
  assert.ok(page.detailMetadata.value.every(row => row.label !== '学分'))
})

test('原解绑确认迟到时，即使学生切回同一人也保留新的绑定与排课', async (t) => {
  const f = setup(t)
  const identity = f.page(Identity).page
  const session = useAcademicSession()
  identity.bind()
  const table = f.page(Timetable)
  table.hooks.onLoad({ date: '2026-11-25' })
  table.hooks.onShow()
  table.page.openCourse(table.page.selectedDayCourses.value[0], table.page.selectedDayDate.value)
  assert.equal(table.page.detailOpen.value, true)
  const modal = Promise.withResolvers()
  uni.showModal = () => modal.promise
  const pending = identity.unbind()
  identity.showScenario.value = true
  identity.selectStudent('b')
  identity.selectStudent('a')
  await nextTick()
  assert.equal(table.page.detailCourse.value, undefined)
  assert.equal(table.page.detailOpen.value, false)
  modal.resolve({ confirm: true })
  await pending
  assert.equal(session.student, 'a')
  assert.equal(identity.showScenario.value, true)
  assert.ok(table.page.selectedDayCourses.value.some(item => item.name === '羽毛球'))
})

test('校历跨月格与连续点选都以最终日期定位，打开日程无需等待动画', (t) => {
  const f = setup(t)
  const { page, hooks } = f.page(Calendar)
  hooks.onLoad({ date: '2026-11-01' })
  // November spans six rows. Selecting the adjoining month's cell rebuilds the grid.
  assert.equal(page.days.value.length, 42)
  for (const key of ['2026-11-30', '2026-12-01', '2026-11-30', '2026-11-12']) {
    const day = page.days.value.find(d => d.key === key)
    assert.ok(day)
    page.chooseDay(day)
    assert.equal(page.days.value[page.selectedIndex.value].key, key)
    assert.equal(page.monthKey.value, key.slice(0, 7))
  }
  page.openAgenda()
  assert.equal(f.navigation.at(-1), '/pages/agenda/index?date=2026-11-12')
})

test('校历在教务慢读时能跨年翻月、选择日期，迟到的课表不会改回旧日期', async (t) => {
  const f = setup(t)
  const session = useAcademicSession()
  const gate = Promise.withResolvers()
  const pending = gate.promise.then(() => session.bindDemo('a'))
  t.mock.method(session, 'refresh', () => pending)
  const calendar = f.page(Calendar)
  calendar.hooks.onLoad({ date: '2026-12-31' })
  assert.equal(calendar.hooks.onShow(), undefined)
  calendar.page.changeMonth(1)
  const day = calendar.page.days.value.find(item => item.key === '2027-01-06')
  assert.ok(day)
  calendar.page.chooseDay(day)
  assert.equal(calendar.page.monthKey.value, '2027-01')
  calendar.page.openDayTimetable()
  assert.equal(f.navigation.at(-1), '/pages/timetable/index?date=2027-01-06')
  gate.resolve()
  await pending
  assert.equal(calendar.page.selectedDate.value, '2027-01-06')
  assert.deepEqual(calendar.page.dayLessons.value, [])
  calendar.page.openDayTimetable()
  assert.equal(f.navigation.at(-1), '/pages/timetable/index?source=personal&date=2027-01-06')
})

test('打开本机周表中的具体课程时，详情取所点日期的专题和教师', (t) => {
  const f = setup(t)
  const store = useTimetableStore()
  const cases = [
    ['2026-11-20', '合成专题甲', '模拟教师甲'],
    ['2026-11-27', '合成专题乙', '模拟教师乙'],
  ]
  const details = cases.map(([date, topic, teacher]) => [currentWeek(localDate(date), store.settings), { topic, teacher }])
  const template = REAL_TIMETABLE_TEMPLATES['artificial-intelligence']
  REAL_TIMETABLE_TEMPLATES['artificial-intelligence'] = [{
    id: 'synthetic-friday-topic',
    name: '合成专题课',
    room: '模拟教室',
    weekday: 5,
    startSection: 1,
    endSection: 2,
    source: 'class-template',
    weeks: details.map(([week]) => week),
    weekDetails: Object.fromEntries(details),
  }]
  t.after(() => {
    REAL_TIMETABLE_TEMPLATES['artificial-intelligence'] = template
  })
  store.setProfile(CLASS_PROFILES.find(profile => profile.classId === 'artificial-intelligence'))
  for (const [date, topic, teacher] of cases) {
    const entry = f.page(Timetable)
    entry.hooks.onLoad({ date, view: 'week', source: 'legacy' })
    const { page } = entry
    const friday = page.days.value[4]
    const block = friday.blocks.find(item => item.courses.some(course => course.name === '合成专题课'))
    assert.ok(block)
    page.openWeekBlock(block, page.dates.value[4])
    if (page.overlappingOpen.value)
      page.openCourse(page.overlappingCourses.value.find(course => course.name === '合成专题课'), page.overlappingDate.value)
    assert.equal(page.detailOpen.value, true)
    assert.equal(page.detailCourse.value.topic, topic)
    assert.equal(page.detailCourse.value.teacher, teacher)
  }
})

test('旧个人课表地址只转交统一课表的日期、视图和本次定位', (t) => {
  const f = setup(t)
  const link = f.page(OldPersonalLink)
  link.hooks.onLoad({ date: '2026-11-25', view: 'week', lesson: 'x&y', other: 'x' })
  assert.deepEqual(f.navigation, ['/pages/timetable/index?source=personal&date=2026-11-25&view=week&lesson=x%26y'])
  link.hooks.onLoad({ date: '../wrong', view: 'unknown' })
  assert.equal(f.navigation.at(-1), '/pages/timetable/index?source=personal')
})

test('从首页接入演示后查看原日期，查看本机旧表保留同一个日期', (t) => {
  const f = setup(t)
  const identity = f.page(Identity)
  identity.hooks.onLoad({ from: 'home', date: '2026-11-25' })
  assert.equal(identity.page.showScenario.value, false)
  identity.page.selectStudent('b')
  identity.page.bind()
  assert.equal(useAcademicSession().student, 'b')
  identity.page.openTable()
  assert.equal(f.navigation.at(-1), '/pages/timetable/index?source=personal&date=2026-11-25&view=day')
  identity.page.openTable(true)
  assert.equal(f.navigation.at(-1), '/pages/timetable/index?source=legacy&date=2026-11-25&view=day')
})

test('门禁前的原页和日期保持在栈中；从课表绑定回原页并按原周视图打开', (t) => {
  const f = setup(t)
  const previous = globalThis.getCurrentPages
  globalThis.getCurrentPages = () => [{ route: 'pages/timetable/index' }, { route: 'pages/academic/identity' }]
  t.after(() => {
    if (previous)
      globalThis.getCurrentPages = previous
    else
      delete globalThis.getCurrentPages
  })
  let back = 0
  uni.navigateBack = () => {
    back++
  }
  const identity = f.page(Identity)
  identity.hooks.onLoad({ from: 'timetable', date: '2026-11-25', view: 'week' })
  identity.page.bind()
  identity.page.openTable()
  assert.equal(back, 1)
  assert.deepEqual(f.navigation, [])
})

test('学业中心前台跨日跟随北京日期，最近一场与考试页同步，离开后停止刷新', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 3, 15, 59, 59) })
  const f = setup(t)
  useAcademicSession().bindDemo('a')
  const hub = f.page(Hub)
  const exams = f.page(Exams)
  hub.hooks.onShow()
  exams.hooks.onShow()
  assert.equal(hub.page.nextExam.value.date, '2026-12-03')
  assert.equal(hub.page.nextExam.value.id, exams.page.next.value.id)
  t.mock.timers.tick(1000)
  assert.equal(exams.page.upcomingCount.value, 0)
  assert.equal(hub.page.nextExam.value, undefined)
  assert.equal(dateKey(hub.page.selectedDate.value), '2026-12-04')
  hub.hooks.onHide()
  t.mock.timers.tick(3 * 86400000)
  assert.equal(dateKey(hub.page.selectedDate.value), '2026-12-04')
  hub.hooks.onShow()
  assert.equal(dateKey(hub.page.selectedDate.value), '2026-12-07')
  hub.page.timetable()
  assert.equal(f.navigation.at(-1), '/pages/timetable/index?source=personal&date=2026-12-07')
})

test('学业中心指定日期只定位课程，跨日、换演示学生和待同步时不改变查看日', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 3, 15, 59, 59) })
  const f = setup(t)
  const session = useAcademicSession()
  session.bindDemo('a')
  const { page, hooks } = f.page(Hub)
  hooks.onLoad({ date: '2026-11-25', view: 'week' })
  hooks.onShow()
  assert.equal(page.nextExam.value.date, '2026-12-03')
  assert.ok(page.lessons.value.some(item => item.courseName === '羽毛球'))
  session.bindDemo('b')
  assert.equal(page.nextExam.value, undefined)
  assert.ok(page.lessons.value.some(item => item.courseName === '篮球'))
  session.setDemoScheduleState('pending')
  page.timetable()
  assert.equal(f.navigation.at(-1), '/pages/timetable/index?source=legacy&date=2026-11-25&view=week')
  session.bindDemo('a')
  t.mock.timers.tick(1000)
  assert.equal(page.nextExam.value, undefined)
  page.timetable()
  assert.equal(f.navigation.at(-1), '/pages/timetable/index?source=personal&date=2026-11-25&view=week')
})

test('手选日跨日返回后保持，回到今天再跨周自动切换；链接明确选中今天也应保留', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 3, 15, 59, 59) })
  const f = setup(t)
  useAcademicSession().bindDemo('a')
  const { page, hooks } = f.page(Hub)
  const linked = f.page(Hub)
  linked.hooks.onLoad({ date: '2026-12-03' })
  linked.hooks.onShow()
  hooks.onShow()
  page.chooseDay(1)
  hooks.onHide()
  t.mock.timers.tick(1000)
  hooks.onShow()
  assert.equal(dateKey(page.selectedDate.value), '2026-12-01')
  assert.equal(page.nextExam.value, undefined)
  assert.equal(dateKey(linked.page.selectedDate.value), '2026-12-03')
  assert.equal(linked.page.nextExam.value, undefined)
  page.goToday()
  assert.equal(dateKey(page.selectedDate.value), '2026-12-04')
  t.mock.timers.tick(3 * 86400000)
  assert.equal(dateKey(page.selectedDate.value), '2026-12-07')
  assert.equal(dateKey(linked.page.selectedDate.value), '2026-12-03')
})

test('考试倒计时与北京日期一致，零点自动刷新，离页停止，回来后跟上日期', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 2, 15, 59, 59, 999) })
  const f = setup(t)
  useAcademicSession().bindDemo('a')
  const { page, hooks } = f.page(Exams)
  hooks.onShow()
  assert.equal(page.next.value.date, '2026-12-03')
  assert.equal(page.daysUntil(page.next.value.date), 1)
  t.mock.timers.tick(1)
  assert.equal(page.daysUntil(page.next.value.date), 0)
  hooks.onHide()
  t.mock.timers.tick(86400000)
  assert.equal(page.upcomingCount.value, 1)
  hooks.onShow()
  assert.equal(page.upcomingCount.value, 0)
  page.setMode('past')
  assert.equal(page.timeline.value[0].date, '2026-12-03')
})
