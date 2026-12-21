/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import samples from '../src/data/academic-demo-publications.json' with { type: 'json' }
import './helpers/app-loader.mjs'

const { readDemoTimetable } = await import('../src/data/academic-demo-schedule.ts')
const { useAcademicSession } = await import('../src/stores/academic-preview-session.ts')
const { dateKey } = await import('../src/utils/calendar.ts')
const { localDate } = await import('../src/utils/timetable.ts')
const { nextPublishedLesson, publishedDay, schoolClock } = await import('../src/utils/academic-timetable.ts')
const afternoon = new Date('2026-11-25T14:20:00+08:00')

function newSession() {
  setActivePinia(createPinia())
  return useAcademicSession()
}

test('本人查询按绑定及学期检查资格，未发布的学生也不能读取其他学期', () => {
  const term = '2026-2027-1'
  assert.throws(() => readDemoTimetable(null, term), /BINDING_REQUIRED/)
  for (const student of ['a', 'b']) {
    for (const state of ['pending', 'published']) {
      assert.throws(() => readDemoTimetable({ student, state }, '2026-2027-2'), /ACCESS_DENIED/)
    }
    assert.deepEqual(readDemoTimetable({ student, state: 'pending' }, term), { state: 'pending' })
    assert.deepEqual(readDemoTimetable({ student, state: 'published' }, term), samples[student].published)
  }
  assert.deepEqual(readDemoTimetable({ student: 'a', state: 'moved' }, term), samples.a.moved)
})

test('云模式即使设置本机试点标志也使用云会话，演示身份不能读取排课', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { register } from 'node:module'
    import { mock } from 'node:test'
    import { createPinia, setActivePinia } from 'pinia'
    register('data:text/javascript,' + encodeURIComponent(${JSON.stringify(`export async function load(url, context, nextLoad) {
      const result = await nextLoad(url, context)
      if (!url.endsWith('/src/stores/campus-account.ts')) return result
      return { ...result, source: result.source.replaceAll('import.meta.env', 'globalThis.__campusAccountBuildEnv') }
    }`)}))
    const calls = []
    mock.module('./src/repositories/community/runtime.ts', { namedExports: {
      communityBackend: 'cloud', communityEnvId: 'test-only', cloudTransport: async (action) => {
        calls.push(action)
        return { ok: true, data: { authenticated: false } }
      },
    } })
    globalThis.uni = {
      getStorageSync(key) {
        assert.equal(key, 'jiangyue:campus-account:session:v1:cloud:test-only')
        return { kind: 'student', token: 'synthetic-cloud-token' }
      },
      removeStorageSync() {},
      request() { assert.fail('云模式不能请求本机端口') },
    }
    const { useAcademicSession } = await import('./src/stores/academic-preview-session.ts')
    const { useCampusAccount } = await import('./src/stores/campus-account.ts')
    for (const env of [{ VITE_LOCAL_STUDENT_PILOT: 'true' }, { VITE_LOCAL_ROSTER_PILOT: 'a' }, { VITE_LOCAL_STUDENT_PILOT: 'true', VITE_LOCAL_ROSTER_PILOT: 'b' }]) {
      globalThis.__campusAccountBuildEnv = env
      calls.length = 0
      setActivePinia(createPinia())
      const session = useAcademicSession()
      session.bindDemo('a')
      session.setDemoScheduleState('moved')
      assert.equal(useCampusAccount().rosterPilot, null)
      assert.equal(session.preview, false)
      assert.equal(session.bound, false)
      assert.equal(session.student, null)
      assert.equal(session.timetableSource, 'legacy')
      assert.equal(session.nextLesson(new Date('2026-11-25T06:00:00Z')), undefined)
      assert.deepEqual(calls, [])
      await session.refresh()
      assert.deepEqual(calls, ['getStudentAccountSession'])
    }
  `
  const run = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--import', './tests/helpers/app-loader.mjs', '--input-type=module', '-e', script], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, run.stderr)
})

test('个人日课表逐节对应本人发布的完整快照，覆盖换馆前一周、当周和后一周', () => {
  const session = newSession()
  for (const [student, state] of [['a', 'published'], ['a', 'moved'], ['b', 'published']]) {
    const publication = samples[student][state]
    session.bindDemo(student)
    session.setDemoScheduleState(state)
    assert.equal(session.timetableRevision, `r${publication.revision}`)
    for (const [date, week] of [['2026-11-18', 10], ['2026-11-25', 11], ['2026-12-02', 12]]) {
      const expected = publication.items.filter(item => item.weekday === 3 && item.weeks.includes(week))
        .flatMap(item => item.sections.map(section => [section, item.courseCode, item.courseName, item.room]))
        .sort((a, b) => a[0] - b[0])
      const actual = session.lessonsForDay(localDate(date)).blocks.flatMap(block =>
        Array.from({ length: block.last - block.first + 1 }, (_, i) => [block.first + i, block.courseCode, block.courseName, block.room]))
      assert.deepEqual(actual, expected, `${student} / ${state} / ${date}`)
    }
  }
})

test('同节同名分组分别保留，重排后仍能定位各自详情，歧义场地不标换馆', () => {
  const date = localDate('2026-11-25')
  const item = samples.a.published.items.find(row => row.courseCode === 'PE101')
  const previous = { ...samples.a.published, items: [item] }
  const items = ['分组 1 场', '分组 2 场'].map(room => ({ ...item, room }))
  const day = rows => publishedDay({ ...samples.a.moved, items: rows }, date, previous).blocks
  const blocks = day(items)
  assert.equal(blocks.length, 2)
  assert.equal(new Set(blocks.map(block => block.key)).size, 2)
  assert.ok(blocks.every(block => block.previousRoom === null))
  const keysByRoom = rows => new Map(rows.map(row => [row.room, row.key]))
  assert.deepEqual(keysByRoom(day([...items].reverse())), keysByRoom(blocks))
  const reduced = publishedDay({ ...samples.a.moved, items: [item] }, date, { ...previous, items }).blocks
  assert.equal(reduced[0].previousRoom, null)
})

test('已发布的整份空课表取代上版，日程和下一节都清空', () => {
  const empty = { ...samples.a.moved, items: [] }
  assert.deepEqual(publishedDay(empty, localDate('2026-11-25'), samples.a.published).blocks, [])
  assert.equal(nextPublishedLesson(empty, afternoon, samples.a.published), undefined)
})

test('校方撤下单节地点时保留课程并清除原地点与换馆标记', () => {
  const date = localDate('2026-11-25')
  const sport = samples.a.published.items.find(item => item.courseCode === 'PE101')
  const current = { ...samples.a.moved, items: [{ ...sport, room: null }] }
  const [block] = publishedDay(current, date, samples.a.published).blocks
  assert.equal(block.courseName, sport.courseName)
  assert.equal(block.room, null)
  assert.equal(block.previousRoom, null)
})

test('未绑定、绑定待同步、已发布且当天无课分别可辨；解绑后不能读旧人的上午课或下一节', () => {
  const session = newSession()
  const wednesday = localDate('2026-11-25')
  const sunday = localDate('2026-11-29')
  assert.equal(session.timetableSource, 'legacy')
  session.bindDemo()
  session.setDemoScheduleState('pending')
  assert.equal(session.timetableSource, 'pending')
  assert.deepEqual(session.lessonsForDay(wednesday).blocks, [])
  assert.equal(session.nextLesson(afternoon), undefined)
  session.setDemoScheduleState('published')
  assert.equal(session.timetableSource, 'published')
  assert.deepEqual(session.lessonsForDay(sunday).blocks, [])
  assert.ok(session.lessonsForDay(wednesday).blocks.length)
  session.unbindDemo()
  assert.equal(session.timetableSource, 'legacy')
  assert.equal(session.publicationTime, '')
  assert.equal(session.timetableRevision, '')
  assert.deepEqual(session.lessonsForDay(wednesday).blocks, [])
  assert.equal(session.nextLesson(afternoon), undefined)
})

test('同班各读自己的体育课；甲单日换馆跨入口同时生效，乙和下一周仍为原场地', () => {
  const session = newSession()
  session.bindDemo('a')
  const first = session.nextLesson(afternoon)
  assert.equal(first.block.courseName, '羽毛球')
  assert.equal(first.block.room, '体育馆 A 场')
  assert.equal(first.ongoing, true)
  session.setDemoScheduleState('moved')
  const revised = session.nextLesson(afternoon)
  assert.equal(session.timetableRevision, 'r2')
  assert.equal(session.publicationTime, '2026-11-25 08:00')
  assert.equal(revised.block.previousRoom, '体育馆 A 场')
  assert.equal(dateKey(revised.date), '2026-11-25')
  const dayLesson = session.lessonsForDay(revised.date).blocks.find(block => block.key === first.block.key)
  assert.equal(revised.block.room, '体育馆 B 场')
  assert.deepEqual(dayLesson, revised.block)
  assert.equal(session.nextLesson(new Date('2026-12-02T14:00:00+08:00')).block.room, first.block.room)
  session.bindDemo('b')
  session.setDemoScheduleState('moved')
  assert.equal(session.demoScheduleState, 'published')
  assert.equal(session.timetableRevision, 'r1')
  const second = session.nextLesson(afternoon)
  assert.equal(second.block.courseCode, first.block.courseCode)
  assert.equal(second.block.courseName, '篮球')
  assert.equal(second.block.room, '篮球场 2 号场')
  assert.equal(second.block.previousRoom, null)
  assert.notEqual(first.block.key, second.block.key)
  session.setDemoScheduleState('pending')
  session.unbindDemo()
  assert.equal(session.demoActor, 'b')
  session.bindDemo('a')
  assert.equal(session.nextLesson(afternoon).block.room, '体育馆 B 场')
  session.bindDemo('b')
  assert.equal(session.timetableSource, 'pending')
})

test('补课只套一次校历，普通停课日与其他学期无排课，非连续节次独立显示且不丢空地点', () => {
  const session = newSession()
  session.bindDemo()
  const actual = session.lessonsForDay(localDate('2026-10-31'))
  assert.equal(actual.schedule.kind, 'makeup')
  assert.equal(dateKey(actual.schedule.scheduleDate), '2026-09-30')
  assert.equal(actual.blocks.some(block => block.courseName === '羽毛球'), true)
  assert.deepEqual(session.lessonsForDay(localDate('2026-09-30')).blocks, [])
  const slots = session.lessonsForDay(localDate('2026-11-25')).blocks.filter(block => block.courseCode === 'IN205')
  assert.deepEqual(slots.map(block => [block.first, block.last, block.room]), [[3, 3, null], [5, 5, null]])
  const anotherTerm = session.lessonsForDay(localDate('2027-03-03'))
  assert.equal(anotherTerm.schedule.kind, 'outside-term')
  assert.deepEqual(anotherTerm.blocks, [])
  assert.equal(session.nextLesson(new Date('2027-03-03T06:00:00Z')), undefined)
})

test('首页取北京民用日并跳过已结束时段，与按日打开的个人排课一致', () => {
  const session = newSession()
  session.bindDemo()
  const nextMidnight = new Date('2026-11-25T16:02:00Z')
  assert.equal(dateKey(schoolClock(nextMidnight)), '2026-11-26')
  for (const now of [new Date('2026-11-25T15:35:00+08:00'), nextMidnight]) {
    const next = session.nextLesson(now)
    assert.equal(dateKey(next.date), '2026-11-26')
    assert.equal(next.ongoing, false)
    assert.deepEqual(next.block, session.lessonsForDay(next.date).blocks[0])
  }
})
