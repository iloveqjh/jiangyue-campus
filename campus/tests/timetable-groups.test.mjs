/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { byClass, compileComponent, element, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

const { CLASS_PROFILES, getTemplateCourses, isLawProfile, LAW_GROUP_NAMES } = await import('../src/data/timetable.ts')
const { TIMETABLE_ARCHIVE_STORAGE_KEY, TIMETABLE_STORAGE_KEY, useTimetableStore } = await import('../src/stores/timetable.ts')
const { default: Setup } = await import(compileComponent('../src/pages/timetable/TimetableSetup.vue'))
const profile = CLASS_PROFILES.find(isLawProfile)
const first = { ...profile, className: LAW_GROUP_NAMES[0] }
const second = { ...profile, className: LAW_GROUP_NAMES[1] }

function fixture(t) {
  const stored = new Map()
  const writes = []
  const previous = globalThis.uni
  globalThis.uni = {
    getStorageSync: key => structuredClone(stored.get(key) ?? ''),
    setStorageSync(key, value) {
      writes.push(key)
      stored.set(key, structuredClone(value))
    },
  }
  setActivePinia(createPinia())
  const store = useTimetableStore()
  store.load()
  t.after(() => {
    setActivePinia(undefined)
    globalThis.uni = previous
  })
  return { store, stored, writes }
}

function mount(t, store, cancel) {
  const root = element('root')
  const app = renderer.createApp(Setup, {
    pendingLawProfile: profile,
    canSkip: false,
    canCancel: true,
    onGroup: className => store.setProfile({ ...profile, className }),
    onCancel: cancel,
  })
  app.mount(root)
  t.after(() => app.unmount())
  return root
}

function textOf(node) {
  return [node.text, ...node.children.map(textOf)].join(' ')
}

test('选组先预览，取消不写课表；确认后才替换，已添加的个人课和切回后的个人修改保留', async (t) => {
  const { store, stored, writes } = fixture(t)
  store.setProfile(second)
  store.addCourse({ name: '合成读书会', weekday: 7, startSection: 11, endSection: 12, weeks: [18] })
  const original = store.mergedCourses.find(item => item.source === 'class-template')
  store.updateCourse(original.id, { ...original, room: '合成地点' })
  const before = structuredClone(stored)
  const count = writes.length
  let cancelled = 0
  const root = mount(t, store, () => cancelled++)
  const option = byClass(root, 'class-option')
  assert.equal(byClass(root, 'group-confirm'), undefined)
  option.props.onClick()
  await nextTick()
  assert.deepEqual(stored, before)
  assert.equal(writes.length, count)
  assert.match(textOf(byClass(root, 'group-confirm')), /分组01/)
  byClass(root, 'group-cancel').props.onClick()
  assert.equal(cancelled, 1)
  assert.deepEqual(stored, before)
  const reopened = mount(t, store)
  assert.equal(byClass(reopened, 'group-confirm'), undefined)
  byClass(reopened, 'class-option').props.onClick()
  await nextTick()
  byClass(reopened, 'group-confirm').props.onClick()
  assert.equal(writes.length, count + 1)
  assert.equal(stored.get(TIMETABLE_STORAGE_KEY).classProfile.className, first.className)
  assert.ok(store.mergedCourses.some(item => item.name === '合成读书会'))
  store.setProfile(second)
  assert.equal(store.mergedCourses.find(item => item.id === original.id).room, '合成地点')
})

test('分组预览读取当前学期的模板，缺组时不借用新版或覆盖归档', (t) => {
  const { store, stored, writes } = fixture(t)
  const fall = store.activeSemesterId
  assert.deepEqual(store.templateCoursesFor(first), getTemplateCourses(first))
  store.createSemester({ semesterStartDate: '2027-03-01', totalWeeks: 18 })
  assert.deepEqual(store.templateCoursesFor(first), [])
  const book = stored.get(TIMETABLE_ARCHIVE_STORAGE_KEY)
  const term = book.semesters.find(item => item.id === fall)
  const template = term.templates.find(item => item.className === first.className)
  template.courses[0].name = '历史分组样例'
  term.templates = term.templates.filter(item => item.className !== second.className)
  book.activeSemesterId = fall
  store.retryLoad()
  const before = structuredClone(stored)
  assert.equal(store.templateCoursesFor(first)[0].name, '历史分组样例')
  assert.deepEqual(store.templateCoursesFor(second), [])
  const root = mount(t, store)
  assert.match(textOf(root), /资料不足|缺少.*课表/)
  assert.equal(writes.length, 1)
  assert.deepEqual(stored, before)
})

test('合成专业按实际课程、教室和周次区分，排除编号或顺序不同的公共课', async () => {
  const { compareGroupTemplates } = await import('../src/pages/timetable/group-comparison.ts')
  const common = { id: 'a', name: '导论', room: '模拟一室', weekday: 2, startSection: 3, endSection: 4, weeks: [1, 2] }
  const duplicate = { ...common, id: 'b', weeks: [2, 1] }
  const left = [common, { ...common, id: 'x', weekday: 4, weeks: [1] }, { ...common, id: 'y', weekday: 1, room: '合成地点甲' }]
  const right = [duplicate, { ...common, id: 'p', weekday: 4, weeks: [2] }, { ...common, id: 'q', weekday: 1, room: '合成地点乙' }]
  const groups = [{ name: '合成甲', courses: left }, { name: '合成乙', courses: right }]
  const original = structuredClone(groups)
  const result = compareGroupTemplates(groups)
  assert.deepEqual(result.map(group => group.differences.map(course => course.id)), [['y', 'x'], ['q', 'p']])
  assert.deepEqual(groups, original)
  const same = compareGroupTemplates([{ name: '甲', courses: [common] }, { name: '乙', courses: [duplicate] }])
  assert.ok(same.every(group => group.differences.length === 0))
})

test('两组可核对的内容相同时提示查通知，预览仍有课表且不会写入', async (t) => {
  const { store, writes } = fixture(t)
  t.mock.method(store, 'templateCoursesFor', ({ className }) => [
    { id: className, name: '合成公共课', weekday: 1, startSection: 1, endSection: 2, weeks: [3] },
  ])
  const root = mount(t, store)
  assert.match(textOf(root), /时间相同，请按班级通知选组/)
  byClass(root, 'class-option').props.onClick()
  await nextTick()
  assert.match(textOf(root), /合成公共课 · 地点待定/)
  assert.equal(writes.length, 0)
})
