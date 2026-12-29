/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { createPinia, disposePinia } from 'pinia'
import { h } from 'vue'
import { byClass, compileComponent, dataModule, element, gate, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

const { createCourseResourceCatalog } = await import('../src/repositories/course-resources.ts')
const repository = dataModule(`
  export const liveCourseResourceLinks = true, courseResourceWorkshop = false
  export let courseResourceCatalog
  export function setCatalog(catalog) { courseResourceCatalog = catalog }
`)
const { setCatalog } = await import(repository)
const discussion = dataModule(`
  export let courses = []
  export function setCourses(value) { courses = value }
  export const useTimetableStore = () => ({ load() {}, classProfile: { courses } })
  export const getCourseContextsForProfile = profile => profile.courses
  export const navigateToCommunityContext = course => uni.openDiscussion(course)
  export const useCommunityStore = () => ({ openChannelPublisher: channel => uni.openPublisher(channel) })
`)
const { setCourses } = await import(discussion)
const modules = {
  './CourseDiscussionAction.vue': compileComponent('../src/pages/course-resources/CourseDiscussionAction.vue', {
    '../../stores/community': discussion,
    '../../stores/timetable': discussion,
    '../../utils/campus-context': discussion,
  }),
  '../../repositories/course-resources': repository,
  '../../components/CampusHeader.vue': compileComponent('../src/components/CampusHeader.vue'),
  '../../components/CampusState.vue': compileComponent('../src/components/CampusState.vue'),
  '../../repositories/materials': dataModule('export const materialsPreviewEnabled = false'),
  '../../stores/materials': dataModule(`
    const items = [{ id: 'room', kind: 'service', state: 'published', applicableTo: '合成校区', content: {
      id: 'room', name: '自习室', category: 'study', summary: '场地说明', location: '合成楼三层',
    } }]
    export const useMaterialsStore = () => ({ items, loaded: true, enterDirectory() {} })
  `),
}
const { default: Resources } = await import(compileComponent('../src/pages/course-resources/index.vue', modules))
const { default: Query } = await import(compileComponent('../src/pages/assistant/query.vue', modules))
const { default: Search } = await import(compileComponent('../src/pages/search/index.vue', modules))
const route = 'pages/course-resources/index'
const notes = { id: 'n', title: '合成复习笔记', source: '合成资料库', url: 'https://synthetic.invalid/notes', type: 'notes', status: 'verified' }
const exercise = { id: 'e', title: '合成复习题', url: 'https://synthetic.invalid/exercise', type: 'exercise', status: 'verified' }
function snapshot(revision = 1) {
  return {
    schemaVersion: 1,
    catalogRevision: revision,
    publishedAt: revision,
    groups: [{ id: 'g', canonicalName: '合成课程', aliases: ['高数'], resources: revision === 1 ? [notes, exercise] : [exercise] }],
    tombstones: { groups: [], resources: revision === 1 ? [] : [{ groupId: 'g', resourceId: notes.id }] },
  }
}

async function mount(t, options, component = Resources) {
  globalThis.document = { activeElement: null }
  globalThis.HTMLElement = class {}
  const root = element('root')
  const app = renderer.createApp(component)
  const pinia = createPinia()
  app.use(pinia)
  app.component('scroll-view', { setup: (_, { slots }) => () => h('view', slots.default?.()) })
  app.component('picker', { setup: (_, { slots }) => () => h('view', slots.default?.()) })
  const page = app.mount(root).$
  t.after(() => {
    app.unmount()
    disposePinia(pinia)
    setCourses([])
    delete globalThis.document
    delete globalThis.HTMLElement
    delete globalThis.uni
    delete globalThis.getCurrentPages
  })
  page.onLoad[0](options)
  page.onShow[0]()
  await settle()
  function filter(title) {
    const button = byClass(root, 'filter-row').children.find(child => child.tag === 'button' && child.text.trim() === title)
    assert.ok(button, title)
    button.props.onClick()
  }
  return { root, page, filter }
}

test('课次未收录时沿用课表原名进入讨论，旧资源链接不能代选课程', async (t) => {
  setCatalog(createCourseResourceCatalog(undefined, snapshot(2)))
  const selected = { id: 'course:b', title: '合成英语（B）' }
  setCourses([{ id: 'course:a', title: '合成英语（A）' }, selected])
  const calls = []
  globalThis.uni = { openDiscussion: course => calls.push(course) }
  const detail = await mount(t, { courseName: selected.title })
  byClass(detail.root, 'course-discussion').props.onClick()
  assert.deepEqual(calls, [selected])
  for (const options of [{ course: selected.title, groupId: 'missing' }, { groupId: 'g', resourceId: 'n' }]) {
    const old = await mount(t, options)
    assert.ok(!byClass(old.root, 'course-discussion'))
    assert.ok(!byClass(old.root, 'discussion-picker'))
  }
})

test('搜索没有教材时由同学选课，取消不跳页，返回仍保留关键词，没排课能去求助', async (t) => {
  setCatalog(createCourseResourceCatalog(undefined, snapshot()))
  const calls = []
  globalThis.uni = { openDiscussion: course => calls.push(course.id), openPublisher: channel => calls.push(channel) }
  const noProfile = await mount(t, { q: '合成英语教材' })
  byClass(noProfile.root, 'wall-help').props.onClick()
  assert.deepEqual(calls, ['help'])
  setCourses([{ id: 'a', title: '合成英语（A）' }, { id: 'b', title: '合成英语（B）' }])
  const { root, page } = await mount(t, { q: '合成英语教材' })
  const picker = byClass(root, 'discussion-picker')
  assert.deepEqual(picker.props.range.slice(1), ['合成英语（A）', '合成英语（B）'])
  picker.props.onChange({ detail: { value: '0' } })
  assert.deepEqual(calls, ['help'])
  picker.props.onChange({ detail: { value: '2' } })
  assert.deepEqual(calls, ['help', 'b'])
  page.onHide[0]()
  page.onShow[0]()
  await settle()
  assert.equal(page.setupState.searchQuery, '合成英语教材')
  byClass(root, 'search-input').props['onUpdate:modelValue']('高数')
  await settle()
  assert.ok(!byClass(root, 'discussion-picker'))
  assert.ok(byClass(root, 'course-entry'))
})

test('目录手输关键词进入课程，点课程目录回原页继续查，不再叠一层目录', async (t) => {
  setCatalog(createCourseResourceCatalog(undefined, snapshot()))
  const calls = []
  globalThis.uni = {
    navigateTo: ({ url }) => calls.push(url),
    navigateBack: () => calls.push('back'),
    redirectTo: ({ url }) => calls.push(url),
  }
  const directory = await mount(t, {})
  byClass(directory.root, 'search-input').props['onUpdate:modelValue']('笔记')
  await settle()
  byClass(directory.root, 'course-entry').props.onClick()
  directory.page.onHide[0]()
  const options = Object.fromEntries(new URL(calls[0], 'https://synthetic.invalid').searchParams)
  const detail = await mount(t, options)
  assert.equal(options.q, '笔记')
  assert.deepEqual(detail.page.setupState.resources, [notes])
  globalThis.getCurrentPages = () => [{ route, options: {} }, { route, options }]
  byClass(detail.root, 'directory-button').props.onClick()
  assert.equal(calls[1], 'back')
  directory.page.onShow[0]()
  await settle()
  assert.equal(directory.page.setupState.searchQuery, '笔记')
  assert.equal(byClass(directory.root, 'course-preview').text, notes.title)
})

test('重进后筛选类型已撤下，保留搜索词并展示仍匹配的资源', async (t) => {
  let current = snapshot()
  setCatalog(createCourseResourceCatalog(() => current))
  const { root, page, filter } = await mount(t, { groupId: 'g', q: '复习' })
  filter('资料')
  await settle()
  assert.equal(byClass(root, 'resource-title').text, notes.title)
  page.onHide[0]()
  current = snapshot(2)
  page.onShow[0]()
  await settle()
  assert.ok(!byClass(root, 'filters'))
  assert.equal(byClass(root, 'resource-title')?.text, exercise.title)
  assert.equal(page.setupState.searchQuery, '复习')
})

test('核对中的复制不能在切换筛选后抢写，当前条目可直接复制', async (t) => {
  const writes = []
  globalThis.uni = {
    setClipboardData({ data, success }) {
      writes.push(data)
      success()
    },
    showToast() {},
  }
  const pending = gate()
  let slow = false
  setCatalog(createCourseResourceCatalog(() => slow ? pending.hold(snapshot()) : snapshot()))
  const { root, filter } = await mount(t, { groupId: 'g' })
  slow = true
  const copy = () => byClass(root, 'copy-button').props.onClick()
  copy()
  await pending.ready
  filter('练习')
  await settle()
  assert.equal(byClass(root, 'resource-title').text, exercise.title)
  copy()
  pending.release()
  await settle()
  assert.deepEqual(writes, [exercise.url])
})

test('直接打开已撤下的资源不显示同课替代条目，仍能带关键词去目录', async (t) => {
  setCatalog(createCourseResourceCatalog(undefined, snapshot(2)))
  const calls = []
  const options = { groupId: 'g', resourceId: 'n', q: '复习' }
  globalThis.getCurrentPages = () => [{ route: 'pages/assistant/query' }, { route, options }]
  globalThis.uni = { redirectTo: ({ url }) => calls.push(url) }
  const { root } = await mount(t, options)
  assert.equal(byClass(root, 'state-title').text, '这份学习资料已撤下')
  assert.ok(!byClass(root, 'copy-button'))
  assert.ok(!byClass(root, 'resource-title'))
  byClass(root, 'directory-button').props.onClick()
  assert.deepEqual(calls, [`/${route}?q=${encodeURIComponent('复习')}`])
})

test('校园查询提交学习问题会等待首读，失败可直接重试并展示对应课程', async (t) => {
  const pending = Promise.withResolvers()
  let offline = true
  setCatalog(createCourseResourceCatalog(() => offline ? pending.promise : snapshot()))
  const { root } = await mount(t, { q: '高数有哪些复习资料？' }, Query)
  assert.equal(byClass(root, 'state-title')?.text, '正在核对学习资源')
  assert.ok(!byClass(root, 'answer'))
  pending.reject(new Error('合成离线'))
  await settle()
  const retry = byClass(root, 'secondary')
  assert.equal(retry?.text.trim(), '重试学习资源')
  offline = false
  retry.props.onClick()
  await settle()
  assert.match(byClass(root, 'source-title').text, /合成课程/)
})

test('校园查询切换为校内地点后，旧资源核对失败不干扰新结果', async (t) => {
  const pending = Promise.withResolvers()
  setCatalog(createCourseResourceCatalog(() => pending.promise))
  const { root } = await mount(t, { q: '学习资源' }, Query)
  const input = byClass(root, 'field').children.find(child => child.tag === 'input')
  input.props['onUpdate:modelValue']('自习室')
  pending.reject(new Error('合成离线'))
  await settle()
  assert.match(byClass(root, 'source-title').text, /自习室/)
  assert.equal(byClass(root, 'secondary')?.text, undefined)
})

test('学习目录断网不盖住手册、非校园请求及本人权限提示', async (t) => {
  setCatalog(createCourseResourceCatalog(() => Promise.reject(new Error('合成离线'))))
  for (const [question, pattern] of [
    ['怎么打开学习资源？', /学习资源/],
    ['帮我写一段 Python 程序可以吗？', /校园资料/],
    ['帮我查室友的 Python 成绩可以吗？', /仅限本人/],
  ]) {
    const { root } = await mount(t, { q: question }, Query)
    assert.match(byClass(root, 'body')?.text ?? '', pattern, question)
  }
})

test('浏览校园资料搜索课程时先提示正在核对，命中后不再同时显示无结果', async (t) => {
  const pending = gate()
  setCatalog(createCourseResourceCatalog(() => pending.hold(snapshot())))
  const { root } = await mount(t, { browse: '1' }, Search)
  byClass(root, 'search-input').props['onUpdate:modelValue']('高数')
  await settle()
  assert.equal(byClass(root, 'state-title')?.text, '正在核对学习资源')
  pending.release()
  await settle()
  assert.equal(byClass(root, 'result-title').text, '合成课程')
  assert.equal(byClass(root, 'state-title')?.text, undefined)
  byClass(root, 'search-input').props['onUpdate:modelValue']('没有收录的课程')
  await settle()
  assert.equal(byClass(root, 'state-title').text, '已发布资料中暂无这个答案')
})

for (const stable of [false, true]) {
  test(stable ? '按编号打开完整课再展开，摘要不指向隐藏的速成课' : '按关键词打开完整课再清空，摘要不指向隐藏的速成课', async (t) => {
    const { COURSE_RESOURCE_GROUPS: groups } = await import('../src/data/course-resources.ts')
    const { createCampusAnswerer } = await import('../src/pages/assistant/answers.ts')
    const { searchResultDestination } = await import('../src/utils/search.ts')
    const group = groups.find(row => row.id === 'engineering-drawing')
    const [full, exam] = group.resources
    setCatalog(createCourseResourceCatalog(undefined, { ...snapshot(), groups }))
    const answer = createCampusAnswerer([], undefined, groups, stable)('工图想从头慢慢补，有哪套完整点的课？')
    const route = new URL(searchResultDestination(answer.sources[0]).url, 'https://synthetic.invalid')
    const { page, root } = await mount(t, Object.fromEntries(route.searchParams))
    assert.equal(byClass(root, 'section-count').text, '1 / 2 项')
    assert.equal(byClass(root, 'resource-title').text, full.title)
    const description = byClass(root, 'resource-description').text
    assert.doesNotMatch(description, /下方|内容较完整/)
    assert.match(description, /搜索词.*速成/)
    assert.ok(answer.text.includes(description))
    assert.equal(byClass(root, 'resource-status').text, '待核实')
    const actions = byClass(root, 'resource-actions').children.filter(row => row.tag === 'view')
    assert.ok(actions.some(row => byClass(row, 'resource-copy-value').text === full.searchKeyword))
    const show = stable ? byClass(root, 'resources-page').children.find(row => row.text.trim() === '查看本课程全部资源') : byClass(root, 'clear-search')
    assert.ok(show)
    show.props.onClick()
    await settle()
    assert.deepEqual(page.setupState.resources, [full, exam])
    byClass(root, 'search-input').props['onUpdate:modelValue']('速成')
    await settle()
    assert.equal(byClass(root, 'section-count').text, '1 / 2 项')
    assert.equal(byClass(root, 'resource-title').text, exam.title)
  })
}
