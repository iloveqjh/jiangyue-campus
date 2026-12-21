/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import './helpers/register-ts-imports.mjs'

const { CLASS_PROFILES, defaultSettings, getTemplateCourses } = await import('../src/data/timetable.ts')
const { coursesForDate, coursesForWeek, localDate, sectionRange, weekDates, emptySnapshot, parseSnapshot } = await import('../src/utils/timetable.ts')
const { useTimetableStore, TIMETABLE_STORAGE_KEY } = await import('../src/stores/timetable.ts')
const topics = ['党建思想', '长征精神', '新大众文艺', '全球治理']
const teachers = ['示例讲师21、示例讲师22', '示例讲师08、示例讲师22', '示例讲师22、示例讲师21', '示例讲师21、示例讲师22']
const cases = [
  ['international-trade', '', 2, 6],
  ['accounting', '', 2, 6],
  ['artificial-intelligence', '', 5, 6],
  ['electronic-science', '', 5, 6],
  ['robotics-engineering', '', 5, 8],
  ['mechatronic-engineering', '', 5, 8],
  ['law', '分组01', 5, 8],
  ['law', '分组02', 5, 6],
]
const ids = new Set()
for (const [classId, className, weekday, startSection] of cases) {
  test(`policy mapping, dates and weekly display: ${classId} ${className}`, () => {
    const profile = { ...CLASS_PROFILES.find(p => p.classId === classId), className }
    const templates = getTemplateCourses(profile)
    const policies = templates.filter(c => c.name === '形势与政策')
    assert.equal(policies.length, 1)
    const c = policies[0]
    assert.ok(!ids.has(c.id))
    ids.add(c.id)
    assert.equal(c.templateCourseId, c.id)
    assert.equal(c.source, 'class-template')
    assert.deepEqual(c.weeks, [10, 11, 12, 13])
    assert.equal(c.room, '演示报告厅')
    assert.equal(c.weekday, weekday)
    assert.equal(c.startSection, startSection)
    assert.equal(c.endSection, startSection + 1)
    assert.deepEqual(sectionRange(c), { start: startSection === 6 ? '14:00' : '15:55', end: startSection === 6 ? '15:35' : '17:30' })
    for (let week = 9; week <= 14; week++) {
      const rows = coursesForWeek([c], week)
      const date = weekDates(week, defaultSettings().semesterStartDate)[weekday - 1]
      const daily = coursesForDate([c], date, defaultSettings())
      assert.deepEqual(daily, rows)
      if (week === 9 || week === 14) {
        assert.equal(rows.length, 0)
        continue
      }
      assert.equal(rows.length, 1)
      assert.equal(rows[0].topic, topics[week - 10])
      assert.equal(rows[0].teacher, teachers[week - 10])
      const expected = weekday === 2 ? ['2026-11-17', '2026-11-24', '2026-12-01', '2026-12-08'] : ['2026-11-20', '2026-11-27', '2026-12-04', '2026-12-11']
      assert.equal(+date, +localDate(expected[week - 10]))
    }
    c.weekDetails[10].teacher = 'changed'
    assert.equal(getTemplateCourses(profile).find(c => c.name === '形势与政策').weekDetails[10].teacher, teachers[0])
  })
}

test('policy template edit, hide, restore and backup remain compatible with v1 storage', () => {
  const oldUni = globalThis.uni
  const storage = new Map()
  globalThis.uni = {
    getStorageSync: key => storage.get(key) ?? '',
    setStorageSync: (key, value) => storage.set(key, value),
  }
  setActivePinia(createPinia())
  try {
    const store = useTimetableStore()
    store.load()
    store.setProfile(CLASS_PROFILES.find(p => p.classId === 'artificial-intelligence'))
    store.selectWeek(11)
    const c = store.mergedCourses.find(c => c.name === '形势与政策')
    store.updateCourse(c.id, { ...c, room: '个人教室', teacher: '自定义教师' })
    assert.equal(store.weeklyCourses.find(row => row.id === c.id).teacher, '自定义教师')
    store.saveBackup()
    store.removeCourse(c.id)
    assert.ok(!store.weeklyCourses.some(row => row.id === c.id))
    store.restoreBackup()
    assert.equal(store.mergedCourses.find(row => row.id === c.id).room, '个人教室')
    store.restoreTemplates()
    store.selectWeek(11)
    assert.equal(store.weeklyCourses.find(row => row.id === c.id).teacher, teachers[1])
    assert.equal(store.personalCourses.length, 0)
    const raw = storage.get(TIMETABLE_STORAGE_KEY)
    assert.ok(parseSnapshot(raw))
    assert.ok(parseSnapshot(emptySnapshot()))
    assert.ok(!JSON.stringify(raw).includes('weekDetails'))
  }
  finally {
    globalThis.uni = oldUni
    setActivePinia(undefined)
  }
})
