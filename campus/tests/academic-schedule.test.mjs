/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'
import './helpers/app-loader.mjs'

const { ACADEMIC_TERM, EXAM_NO_CLASS_SOURCE, MAKEUP_SCHEDULES } = await import('../src/data/academic-schedule.ts')
const { ACADEMIC_CALENDAR_EVENTS } = await import('../src/data/calendar.ts')
const { CLASS_PROFILES, defaultSettings, getAllTemplateCourses, TOTAL_WEEKS } = await import('../src/data/timetable.ts')
const { useTimetableStore, TIMETABLE_STORAGE_KEY } = await import('../src/stores/timetable.ts')
const { calendarEventDays, dateKey, eventsOnDate } = await import('../src/utils/calendar.ts')
const { coursesForDate, homeCourseView, localDate, nextCourse, parseSnapshot, scheduleForDate, scheduleNotice, teachingWeek, usesAcademicSchedule } = await import('../src/utils/timetable.ts')

const settings = { ...defaultSettings(), setupCompleted: true }

test('月历色点与当天安排一致，跨月、无效日期和重叠安排保留原优先级', () => {
  const events = [
    ...ACADEMIC_CALENDAR_EVENTS,
    { startDate: '2026-11-29', endDate: '2026-12-02', type: 'vacation' },
    { startDate: '2026-12-01', type: 'adjustment' },
    { startDate: '2026-12-01', type: 'exam' },
    { startDate: '2026-11-31', type: 'exam' },
    { startDate: '2026-11-24', endDate: '', type: 'exam' },
    { startDate: '2026-11-25', endDate: '2026-11-24', type: 'exam' },
  ]
  const cells = calendarEventDays(2026, 10, events)
  assert.equal(cells.length, 42)
  for (const cell of cells) {
    const types = eventsOnDate(events, cell.key).map(item => item.type)
    const expected = ['exam', 'holiday', 'adjustment'].find(tone =>
      types.includes(tone) || (tone === 'holiday' && types.includes('vacation')))
    assert.equal(cell.eventTone, expected || (types.length ? 'other' : ''), cell.key)
  }
  assert.deepEqual(calendarEventDays(2026, Number.NaN, events), [])
})
const allWeeks = Array.from({ length: 20 }, (_, index) => index + 1)
const everyDay = Array.from({ length: 7 }, (_, index) => ({
  id: `personal:synthetic-${index + 1}`,
  source: 'personal',
  name: `隔离测试星期${index + 1}`,
  weekday: index + 1,
  startSection: 1,
  endSection: 1,
  weeks: [...allWeeks],
}))

test('real calendar keeps stable events, documentary sources and original verification dates', () => {
  const expected = ['freshman-registration-2026', 'opening-ceremony-2026', 'term-start-2026-fall', ...MAKEUP_SCHEDULES.map(item => `makeup-${item.actualDate}`), 'mid-autumn-national-day-2026', 'return-to-class-2026', 'new-year-2027', 'final-exams-2026-fall', 'winter-vacation-2027']
  assert.deepEqual(ACADEMIC_CALENDAR_EVENTS.map(event => event.id).sort(), expected.sort())
  assert.ok(ACADEMIC_CALENDAR_EVENTS.every(event => !event.isDemo && event.source && event.lastVerifiedAt === '2026-10-07'))
  const exam = ACADEMIC_CALENDAR_EVENTS.find(event => event.id === 'final-exams-2026-fall')
  assert.match(EXAM_NO_CLASS_SOURCE, /用户明确确认.*第18～19周集中考试期间，正常课程停课/)
  assert.deepEqual([exam.startDate, exam.endDate], ['2027-01-11', '2027-01-24'])
  assert.equal(exam.source, '2026-2027学年第一学期教学日历（演示）')
  assert.match(exam.note, /正常课程停课/)
  assert.match(exam.note, /补充规则/)
  assert.match(exam.note, /不属于校历原文/)
  assert.match(exam.note, /具体考试安排以学校最新通知为准/)
  const holiday = ACADEMIC_CALENDAR_EVENTS.find(event => event.id === 'mid-autumn-national-day-2026')
  assert.equal(holiday.source, '2026 年中秋节、国庆节假期安排（演示）')
  for (const event of ACADEMIC_CALENDAR_EVENTS)
    assert.doesNotMatch(`${event.source}${event.note ?? ''}`, /用户提供资料|用户明确确认/)
  assert.equal(ACADEMIC_TERM.totalWeeks, 19)
  assert.equal(TOTAL_WEEKS, 19)
  assert.equal(eventsOnDate(ACADEMIC_CALENDAR_EVENTS, '2027-02-26').some(event => event.id === 'winter-vacation-2027'), true)
})

test('all five makeup days read their source date base timetable without recursively applying its holiday', () => {
  for (const { actualDate, sourceDate } of MAKEUP_SCHEDULES) {
    const actual = localDate(actualDate)
    const source = localDate(sourceDate)
    const week = teachingWeek(source, settings.semesterStartDate)
    const weekday = source.getDay() || 7
    const sourceCourse = { ...everyDay[weekday - 1], id: 'personal:source', weeks: [week] }
    const actualCourse = { ...everyDay[(actual.getDay() || 7) - 1], id: 'personal:actual', weeks: [teachingWeek(actual, settings.semesterStartDate)] }
    const parsed = scheduleForDate(actual, settings)
    assert.equal(parsed.kind, 'makeup', actualDate)
    assert.equal(dateKey(parsed.actualDate), actualDate)
    assert.equal(dateKey(parsed.scheduleDate), sourceDate)
    assert.equal(parsed.week, week)
    assert.equal(parsed.weekday, weekday)
    assert.equal(scheduleForDate(source, settings).kind, 'no-class')
    assert.deepEqual(coursesForDate([sourceCourse, actualCourse], actual, settings).map(course => course.id), ['personal:source'])
    assert.equal(scheduleNotice(parsed).label, '补课')
  }
})

test('school holiday covers weekends and inclusive boundaries but ordinary weekends stay normal', () => {
  for (const key of ['2026-09-25', '2026-09-26', '2026-09-27', '2026-10-03', '2026-10-04', '2026-10-07']) {
    const date = localDate(key)
    assert.equal(scheduleForDate(date, settings).kind, 'no-class', key)
    assert.equal(scheduleNotice(scheduleForDate(date, settings)).label, '假期')
    assert.deepEqual(coursesForDate(everyDay, date, settings), [])
  }
  for (const key of ['2026-09-19', '2026-09-24', '2026-10-08', '2026-10-11']) {
    assert.equal(scheduleForDate(localDate(key), settings).kind, 'normal', key)
    assert.equal(coursesForDate(everyDay, localDate(key), settings).length, 1)
  }
})

test('exam weeks and winter vacation use local inclusive dates with no ordinary courses', () => {
  assert.equal(scheduleForDate(localDate('2027-01-10'), settings).kind, 'normal')
  for (const key of ['2027-01-11', '2027-01-17', '2027-01-18', '2027-01-24']) {
    for (const hour of [0, 23]) {
      const date = localDate(key)
      date.setHours(hour, 59, 59, 999)
      const schedule = scheduleForDate(date, settings)
      assert.equal(schedule.kind, 'exam', key)
      assert.equal(scheduleNotice(schedule).label, '考试周')
      assert.equal(scheduleNotice(schedule).title, '集中考试周 · 正常课程停课')
      assert.deepEqual(coursesForDate(everyDay, date, settings), [])
    }
  }
  for (const key of ['2027-01-25', '2027-02-26']) {
    const schedule = scheduleForDate(localDate(key), settings)
    assert.equal(schedule.kind, 'outside-term')
    assert.equal(schedule.winterVacation, true)
    assert.equal(scheduleNotice(schedule).label, '寒假')
  }
  assert.equal(scheduleForDate(localDate('2027-02-27'), settings).winterVacation, false)
})

test('calendar marking alone does not invent a New Year class suspension', () => {
  const date = localDate('2027-01-01')
  assert.equal(eventsOnDate(ACADEMIC_CALENDAR_EVENTS, '2027-01-01').some(event => event.type === 'holiday'), true)
  assert.equal(scheduleForDate(date, settings).kind, 'normal')
  assert.equal(coursesForDate(everyDay, date, settings).length, 1)
})

test('fixed school rules are scoped to the matching semester and invalid dates return no courses', () => {
  assert.equal(usesAcademicSchedule(settings), true)
  for (const other of [{ ...settings, semesterStartDate: '2026-09-21' }, { ...settings, totalWeeks: 20 }]) {
    assert.equal(usesAcademicSchedule(other), false)
    for (const key of ['2026-09-26', '2026-10-10', '2027-01-11'])
      assert.equal(scheduleForDate(localDate(key), other).kind, 'normal')
  }
  assert.equal(scheduleForDate(new Date('invalid'), settings).kind, 'outside-term')
  assert.deepEqual(coursesForDate(everyDay, new Date('invalid'), settings), [])
  const before = scheduleForDate(localDate('2026-09-13'), settings)
  assert.equal(before.kind, 'outside-term')
  assert.equal(scheduleNotice(before).title, '学期尚未开始')
})

test('next class shares makeup rules and never returns an exam-week ordinary course', () => {
  const morning = localDate('2026-10-10')
  morning.setHours(7)
  const makeup = nextCourse(everyDay, settings, morning)
  assert.equal(makeup.status, 'upcoming')
  assert.equal(dateKey(makeup.occurrence.date), '2026-10-10')
  assert.equal(makeup.occurrence.course.weekday, 5)
  const holiday = localDate('2026-10-04')
  const afterHoliday = nextCourse(everyDay, settings, holiday)
  assert.equal(dateKey(afterHoliday.occurrence.date), '2026-10-08')
  const lastDay = localDate('2027-01-10')
  lastDay.setHours(9)
  for (const now of [lastDay, localDate('2027-01-11'), localDate('2027-01-24'), localDate('2027-01-25')]) {
    const state = nextCourse(everyDay, settings, now)
    assert.equal(state.status, 'finished')
    assert.equal(state.occurrence, undefined)
    assert.equal(homeCourseView(state, now).subtitle, '本学期暂无后续普通课程')
  }
  assert.equal(coursesForDate(everyDay, localDate('2027-01-10'), settings).length, 1)
  assert.equal(nextCourse(everyDay, settings, localDate('2026-09-21')).occurrence.course.weekday, 1)
})

function storedState() {
  const template = getAllTemplateCourses()[0]
  const personal = { ...everyDay[0], weeks: [1, 17, 18, 19, 20] }
  const overrides = [{ courseId: template.id, changes: { name: '隔离测试个人覆盖', weeks: [1, 18, 19, 20] } }]
  const oldSettings = { ...settings, totalWeeks: 20 }
  return { version: 1, classProfile: CLASS_PROFILES[0], personalCourses: [personal], overrides, settings: oldSettings, backup: { createdAt: '2026-10-01T00:00:00.000Z', classProfile: CLASS_PROFILES[0], personalCourses: [structuredClone(personal)], overrides: structuredClone(overrides), settings: oldSettings } }
}

test('19-week normalization retains historical personal courses, overrides and backups without mutating input', () => {
  const raw = storedState()
  const before = structuredClone(raw)
  const parsed = parseSnapshot(raw)
  assert.ok(parsed)
  assert.equal(parsed.settings.totalWeeks, 19)
  assert.deepEqual(parsed.personalCourses[0].weeks, [1, 17, 18, 19, 20])
  assert.deepEqual(parsed.overrides[0].changes.weeks, [1, 18, 19, 20])
  assert.deepEqual(parsed.backup.personalCourses[0].weeks, [1, 17, 18, 19, 20])
  assert.deepEqual(parsed.backup.overrides[0].changes.weeks, [1, 18, 19, 20])
  assert.deepEqual(raw, before)
})

test('timetable store shows paused weeks without writing or deleting its underlying data', () => {
  const raw = storedState()
  const before = structuredClone(raw)
  let writes = 0
  globalThis.uni = {
    getStorageSync: key => key === TIMETABLE_STORAGE_KEY ? structuredClone(raw) : '',
    setStorageSync: () => { writes++ },
  }
  setActivePinia(createPinia())
  const store = useTimetableStore()
  store.load()
  for (const week of [18, 19]) {
    store.selectWeek(week)
    assert.equal(store.weeklyCourses.length, 0)
    assert.equal(store.scheduledDays.length, 7)
    assert.ok(store.scheduledDays.every(day => day.schedule.kind === 'exam'))
  }
  store.selectWeek(3)
  assert.ok(store.scheduledDays.every(day => day.schedule.kind === 'no-class'))
  store.selectWeek(2)
  const weekend = store.scheduledDays[5]
  assert.equal(dateKey(weekend.date), '2026-09-26')
  assert.equal(weekend.schedule.kind, 'no-class')
  store.selectWeek(1)
  assert.equal(store.personalCourses.length, 1)
  assert.equal(store.overrides.length, 1)
  assert.ok(store.backup)
  assert.ok(store.weeklyCourses.length > 0)
  assert.equal(writes, 0)
  assert.deepEqual(raw, before)
})

test('date classifications stay stable in Asian, UTC and American timezones', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const script = `
    import { scheduleForDate, localDate, nextCourse } from './src/utils/timetable.ts';
    import { defaultSettings } from './src/data/timetable.ts';
    import { dateKey } from './src/utils/calendar.ts';
    const settings = defaultSettings();
    const keys = ['2026-09-26', '2026-10-03', '2026-10-10', '2027-01-10', '2027-01-11', '2027-01-24', '2027-01-25'];
    const result = keys.map(key => { const date = localDate(key); date.setHours(23,59,59,999); const s = scheduleForDate(date,settings); return [key,dateKey(s.actualDate),s.kind,s.week,s.weekday,s.winterVacation === true]; });
    const course = {id:'personal:timezone',source:'personal',name:'isolated',weekday:5,startSection:1,endSection:1,weeks:[3]};
    const now = localDate('2026-10-10'); now.setHours(7);
    const next = nextCourse([course],settings,now);
    process.stdout.write(JSON.stringify({result,nextDate:dateKey(next.occurrence.date),hour:next.occurrence.start.getHours()}));
  `
  const results = ['Asia/Shanghai', 'UTC', 'America/Los_Angeles'].map((timezone) => {
    const child = spawnSync(process.execPath, ['--import', './tests/helpers/app-loader.mjs', '--input-type=module', '-e', script], { cwd: root, env: { ...process.env, TZ: timezone }, encoding: 'utf8' })
    assert.equal(child.status, 0, child.stderr)
    return JSON.parse(child.stdout)
  })
  assert.deepEqual(results[0], results[1])
  assert.deepEqual(results[1], results[2])
  assert.equal(results[0].nextDate, '2026-10-10')
  assert.equal(results[0].hour, 8)
})
