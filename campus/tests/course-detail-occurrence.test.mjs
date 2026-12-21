/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import './helpers/register-ts-imports.mjs'

const { CLASS_PROFILES, defaultSettings, getTemplateCourses } = await import('../src/data/timetable.ts')
const { courseForDateById, localDate, mergeCourses } = await import('../src/utils/timetable.ts')
const settings = defaultSettings()
const profile = CLASS_PROFILES.find(p => p.classId === 'artificial-intelligence')
const courses = getTemplateCourses(profile)
const policy = courses.find(c => c.name === '形势与政策')

test('detail selects clicked teaching week, changes week without stale data, and respects overrides', () => {
  const first = courseForDateById(courses, policy.id, localDate('2026-11-20'), settings)
  const second = courseForDateById(courses, policy.id, localDate('2026-11-27'), settings)
  assert.equal(first.topic, '党建思想')
  assert.equal(first.teacher, '示例讲师21、示例讲师22')
  assert.equal(second.topic, '长征精神')
  assert.equal(second.teacher, '示例讲师08、示例讲师22')
  assert.equal(courseForDateById(courses, policy.id, localDate('2026-11-28'), settings), undefined)
  assert.equal(courseForDateById(courses, policy.id, localDate('2026-10-30'), settings), undefined)
  const modified = mergeCourses(courses, [{ courseId: policy.id, changes: { teacher: '自定义教师' } }], [])
  assert.equal(courseForDateById(modified, policy.id, localDate('2026-11-27'), settings).teacher, '自定义教师')
  assert.equal(courseForDateById(modified, policy.id, localDate('2026-11-27'), settings).topic, '长征精神')
  const hidden = mergeCourses(courses, [{ courseId: policy.id, hidden: true }], [])
  assert.equal(courseForDateById(hidden, policy.id, localDate('2026-11-27'), settings), undefined)
})

test('makeup date resolves the source teaching week and ordinary courses remain unchanged', () => {
  const ordinary = { id: 'ordinary', name: '普通课', teacher: '原教师', room: 'A', weekday: 1, startSection: 1, endSection: 2, weeks: [3, 5], source: 'personal', weekDetails: { 3: { topic: '第三周', teacher: '三周教师' }, 5: { topic: '第五周', teacher: '五周教师' } } }
  const result = courseForDateById([ordinary], ordinary.id, localDate('2026-10-17'), settings)
  assert.equal(result.topic, '第三周')
  assert.equal(result.teacher, '原教师')
  const regular = { ...ordinary, id: 'regular', weekDetails: undefined }
  assert.deepEqual(courseForDateById([regular], regular.id, localDate('2026-10-12'), settings), regular)
})

test('detail UI passes clicked dates from day, week, and overlap views', () => {
  const page = readFileSync(new URL('../src/pages/timetable/index.vue', import.meta.url), 'utf8')
  const detail = readFileSync(new URL('../src/pages/timetable/useCourseDetail.ts', import.meta.url), 'utf8')
  assert.match(page, /openCourse\(course, selectedDayDate\)/)
  assert.match(page, /openWeekBlock\(block, dates\[dayIndex\]!\)/)
  assert.match(detail, /openCourse\(block\.courses\[0\]!, date\)/)
  assert.match(page, /openCourse\(course, overlappingDate!\)/)
  assert.match(detail, /coursesOn\(detailDate\.value\)\.find\(course => course\.id === detailId\.value\)/)
})
