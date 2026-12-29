import assert from 'node:assert/strict'
// The repository's app tests intentionally run on Node's built-in test runner.
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import { COURSE_RESOURCE_GROUPS } from '../src/data/course-resources.ts'
import './helpers/app-loader.mjs'

const { resolveCourseResourceLink, searchCourseResources } = await import('../src/utils/course-resources.ts')
const { createCampusSearch, searchResultDestination } = await import('../src/utils/search.ts')
const { createCourseResourceCatalog } = await import('../src/repositories/course-resources.ts')
const { createCampusAnswerer } = await import('../src/pages/assistant/answers.ts')

function normalize(value) {
  return value.trim().toLowerCase().replace(/\s+/g, '')
}

function findCourseResourceGroup(courseName) {
  const query = normalize(courseName)
  return COURSE_RESOURCE_GROUPS.find(group => [group.canonicalName, ...group.aliases]
    .some(name => normalize(name) === query))
}

function searchTerms(group) {
  return [
    group.canonicalName,
    ...group.aliases,
    ...group.resources.flatMap(resource => [resource.title, resource.platform, resource.description, resource.searchKeyword, resource.source]),
  ].filter(Boolean).map(normalize)
}

const sharedGroups = [
  ['高等数学', '高等数学（A）1', '高等数学（B）1'],
  ['大学英语 / 四六级', '大学英语（A）1', '大学英语（B）1'],
  ['程序设计基础', '程序设计基础及应用', '高级语言程序设计基础'],
  ['工程制图', '工程制图基础', '工程制图1'],
  ['基础会计', '会计学', '会计学原理'],
]

test('real timetable course variants resolve to their shared resource group', () => {
  for (const [canonicalName, ...courseNames] of sharedGroups) {
    const groups = courseNames.map(findCourseResourceGroup)
    assert.ok(groups.every(Boolean), `${canonicalName} aliases should resolve`)
    assert.ok(groups.every(group => group === groups[0]), `${canonicalName} aliases should share one group`)
  }
  assert.equal(findCourseResourceGroup('管理学原理')?.canonicalName, '管理学原理')
  assert.equal(findCourseResourceGroup('思想道德与法治')?.canonicalName, '思想道德与法治')
})

test('unsupported courses do not receive fallback resources', () => {
  assert.equal(findCourseResourceGroup('现代心理学'), undefined)
})

test('the first-wave dataset contains no demo entries or tracking parameters', () => {
  assert.equal(COURSE_RESOURCE_GROUPS.length, 7)
  const resources = COURSE_RESOURCE_GROUPS.flatMap(group => group.resources)
  assert.ok(resources.length > 0)
  assert.ok(resources.every(resource => resource.status !== 'demo'))
  assert.ok(resources.every(resource => !resource.url?.includes('utm_')))
})

test('global resource search indexes course aliases, creators, and languages', () => {
  for (const query of ['高数', '高等数学（A）1', '高等数学（B）1', '宋浩', '四级', 'C++', 'Python', '工程制图', '会计', '管理学', '思修'])
    assert.ok(COURSE_RESOURCE_GROUPS.some(group => searchTerms(group).some(term => term.includes(normalize(query)))), `${query} should find a resource group`)
})

test('a programming language alias narrows the actual resources in the directory and course', () => {
  const group = findCourseResourceGroup('程序设计基础')
  const titles = query => searchCourseResources(group, query).map(item => item.id)
  assert.deepEqual(titles('Python'), ['programming-heima-python', 'programming-fishc-python'])
  assert.deepEqual(titles('c++'), ['programming-heima-cpp'])
  assert.deepEqual(titles('程序设计   Python 黑马'), ['programming-heima-python'])
  assert.deepEqual(titles('未知的语言'), [])
  assert.equal(titles('高级语言程序设计基础').length, group.resources.length)
})

test('course aliases keep the full directory even if one item mentions the alias', () => {
  const group = findCourseResourceGroup('高数')
  assert.deepEqual(searchCourseResources(group, '高数'), group.resources)
  assert.deepEqual(searchCourseResources(group, '高数 宋浩').map(item => item.id), ['advanced-math-songhao-tongji'])
  assert.deepEqual(searchCourseResources(findCourseResourceGroup('四级'), 'CET4').map(item => item.id), ['cet4-listening-past-papers'])

  const search = createCampusSearch([], COURSE_RESOURCE_GROUPS, true)
  for (const [query, groupId] of [['高数', 'advanced-math'], ['会计', 'accounting-foundation']]) {
    const match = search(query).find(row => row.sourceId === groupId)
    const url = new URL(searchResultDestination(match).url, 'https://synthetic.invalid')
    assert.equal(url.searchParams.get('groupId'), groupId)
    assert.equal(url.searchParams.has('resourceId'), false)
    assert.equal(url.searchParams.has('q'), false)
  }
})

test('the campus search resource destination carries only a filter that narrows that course', () => {
  const search = createCampusSearch([])
  for (const term of ['Python', 'C++', '宋浩']) {
    const match = search(term).find(row => row.type === 'course-resource')
    const path = new URL(searchResultDestination(match).url, 'https://synthetic.invalid')
    assert.equal(path.pathname, '/pages/course-resources/index')
    assert.equal(path.searchParams.get('q'), term)
    const group = findCourseResourceGroup(path.searchParams.get('course'))
    const relevant = searchCourseResources(group, path.searchParams.get('q'))
    assert.ok(relevant.length > 0 && relevant.length < group.resources.length)
  }
  for (const term of ['程序设计基础', '高级语言程序设计基础', '学习资源']) {
    for (const match of search(term).filter(row => row.type === 'course-resource')) {
      const path = new URL(searchResultDestination(match).url, 'https://synthetic.invalid')
      assert.equal(path.searchParams.has('q'), false)
    }
  }
})

const group = COURSE_RESOURCE_GROUPS.find(item => item.id === 'programming-foundation')
const cpp = group.resources.find(item => item.id === 'programming-heima-cpp')
function snapshot(catalogRevision, withdrawn = false) {
  const resources = withdrawn ? group.resources.filter(item => item.id !== cpp.id) : group.resources
  return {
    schemaVersion: 1,
    catalogRevision,
    publishedAt: catalogRevision * 1000,
    groups: [{ ...group, resources }],
    tombstones: { groups: [], resources: withdrawn ? [{ groupId: group.id, resourceId: cpp.id }] : [] },
  }
}

test('live campus search and the assistant link to the same exact resource and stop linking after withdrawal', () => {
  const active = snapshot(1)
  const search = createCampusSearch([], active.groups, true)
  const [match] = search('C++')
  const answer = createCampusAnswerer([], undefined, active.groups, true)('C++有什么课程资料？')
  assert.equal(answer.sources[0].resourceId, cpp.id)
  const answerQuery = new URL(searchResultDestination(answer.sources[0]).url, 'https://synthetic.invalid').searchParams
  const query = new URL(searchResultDestination(match).url, 'https://synthetic.invalid').searchParams
  assert.equal(query.get('groupId'), group.id)
  assert.equal(query.get('resourceId'), cpp.id)
  assert.equal(query.get('q'), 'C++')
  assert.equal(answerQuery.get('groupId'), query.get('groupId'))
  assert.equal(answerQuery.get('resourceId'), query.get('resourceId'))
  assert.equal(answerQuery.get('q').toUpperCase(), query.get('q'))

  const withdrawn = snapshot(2, true)
  assert.deepEqual(createCampusSearch([], withdrawn.groups, true)('C++'), [])
  assert.deepEqual(createCampusAnswerer([], undefined, withdrawn.groups, true)('C++有什么课程资料？').sources, [])
  assert.equal(resolveCourseResourceLink(withdrawn, { courseName: group.canonicalName, groupId: group.id, resourceId: cpp.id, explicit: true }).state, 'withdrawn')
  assert.equal(resolveCourseResourceLink(withdrawn, { courseName: group.canonicalName, groupId: 'wrong-id', resourceId: '', explicit: true }).state, 'invalid')
  assert.equal(resolveCourseResourceLink(withdrawn, { courseName: group.aliases[0], groupId: '', resourceId: '', explicit: true }).group.id, group.id)
  assert.equal(withdrawn.groups[0].resources.length, group.resources.length - 1)
})

test('the assistant gives a named public resource before generic help, including a marked demo title', () => {
  const item = { ...cpp, title: '演示 · 青原鹭港公开练习册' }
  const answer = createCampusAnswerer([], undefined, [{ ...group, resources: [item] }], true)
  const supplied = answer('青原鹭港公开练习册这份学习资源在哪里看？')
  assert.equal(supplied.product, undefined)
  assert.equal(supplied.sources[0].resourceId, item.id)
  const generic = answer('高数等课程的学习资料在哪里？')
  assert.equal(generic.sources.length, 0)
  assert.ok(generic.product)
})

test('assistant separates systematic study, exam review and a general course resource directory', () => {
  const ask = createCampusAnswerer([], undefined, COURSE_RESOURCE_GROUPS, true)
  for (const [question, id, expected] of [
    ['高数上课没听懂，有适合系统补课的网课吗？', 'advanced-math-songhao-tongji', /宋浩.*来源.*哔哩哔哩.*待核实/s],
    ['高数考前突击课有吗？', 'advanced-math-hou-exam', /猴博士.*期末.*待核实/s],
    ['有宋浩的高等数学课程资料吗？', 'advanced-math-songhao-tongji', /宋浩/],
  ]) {
    const answer = ask(question)
    assert.equal(answer.sources[0]?.resourceId, id, question)
    assert.match(answer.text, expected, question)
  }
  const general = ask('高数有哪些复习资料？')
  assert.equal(general.sources[0]?.sourceId, 'advanced-math')
  assert.equal(general.sources[0]?.resourceId, undefined)
  const missing = ask('有量子版羊皮纸芯片设计课程的复习资料吗？')
  assert.equal(missing.product, undefined)
  assert.deepEqual(missing.sources, [])
  assert.match(missing.text, /没有找到/)
})

test('a newer required revision supersedes inflight reads and a failure never restores an outdated snapshot', async () => {
  const work = []
  const catalog = createCourseResourceCatalog(() => {
    const deferred = Promise.withResolvers()
    work.push(deferred)
    return deferred.promise
  })
  const oldRead = catalog.refresh()
  assert.equal(catalog.refresh(), oldRead)
  await Promise.resolve()
  const confirmed = catalog.refresh(2)
  await Promise.resolve()
  work[1].resolve(snapshot(2, true))
  await confirmed
  work[0].resolve(snapshot(1))
  await oldRead
  assert.equal(catalog.catalogRevision, 2)
  assert.equal(catalog.groups[0].resources.some(item => item.id === cpp.id), false)

  const failed = catalog.refresh()
  await Promise.resolve()
  work[2].reject(new Error('offline'))
  await failed
  assert.equal(catalog.status, 'unavailable')
  assert.deepEqual(catalog.groups, [])
  const stale = catalog.refresh()
  await Promise.resolve()
  work[3].resolve(snapshot(1))
  await stale
  assert.equal(catalog.status, 'unavailable')
  const recovered = catalog.refresh()
  await Promise.resolve()
  work[4].resolve({ ...snapshot(3, true), groups: [], tombstones: { groups: [{ id: group.id, canonicalName: group.canonicalName, aliases: group.aliases }], resources: [] } })
  await recovered
  assert.equal(catalog.status, 'ready')
  assert.equal(catalog.catalogRevision, 3)
  assert.deepEqual(catalog.groups, [])
})

test('课程简称保留完整目录，按用途筛选不把另一条目的搜索词或交叉推荐当作分类', () => {
  const group = findCourseResourceGroup('工程制图')
  const [full, exam] = group.resources
  const select = q => searchCourseResources(group, q).map(item => item.id)
  assert.deepEqual(select('工图'), [full.id, exam.id])
  assert.deepEqual(select('工程图学'), [full.id, exam.id])
  assert.deepEqual(select('工图 速成'), [exam.id])
  assert.deepEqual(select('完整'), [full.id])
  assert.deepEqual(select('期末'), [exam.id])
  assert.deepEqual(select('凌云师兄 速成'), [])
  assert.deepEqual(select(full.searchKeyword), [full.id])
  const onlyFull = { ...group, resources: [full] }
  assert.deepEqual(searchCourseResources(onlyFull, '速成'), [])
  const search = createCampusSearch([], [onlyFull], true)
  assert.equal(search('工图')[0]?.sourceId, group.id)
  assert.equal(search('速成').length, 0)
})

test('合成同课资源按正式标题、作者和用途显示，不能按另一条的关键词代选，也不改复制词', () => {
  const full = {
    id: 'full',
    title: '测图完整课',
    type: 'video-course',
    status: 'pending',
    source: '合成甲讲师',
    description: '从头讲解。想突击可看下方速成资源。',
    searchKeyword: '测图期末速成 合成乙讲师',
  }
  const exam = {
    id: 'exam',
    title: '测图期末速成',
    type: 'video-course',
    status: 'verified',
    source: '合成乙讲师',
    description: '不替代完整学习。',
    searchKeyword: '测图完整课 合成甲讲师',
  }
  const group = { id: 'survey', canonicalName: '合成测图', aliases: ['测图'], resources: [exam, full] }
  const ask = createCampusAnswerer([], undefined, [group], true)
  const before = structuredClone(group)
  for (const [q, expected] of [
    ['完整', [full]],
    ['速成', [exam]],
    ['测图完整课', [full]],
    ['测图期末速成', [exam]],
    ['合成甲讲师', [full]],
    ['合成乙讲师', [exam]],
    ['测图', [exam, full]],
  ]) {
    assert.deepEqual(searchCourseResources(group, q), expected, q)
  }
  const answer = ask('合成测图想从头补基础，有完整课吗？')
  assert.equal(answer.sources[0]?.resourceId, full.id)
  assert.match(answer.text, /搜索词.*速成/)
  assert.match(answer.text, /待核实/)
  assert.doesNotMatch(answer.text, /下方速成/)
  const search = createCampusSearch([], [group], true)
  assert.equal(search('合成甲讲师')[0]?.resourceId, full.id)
  assert.match(search('合成甲讲师')[0].snippet, /搜索词.*速成/)
  assert.equal(search('速成')[0]?.resourceId, exam.id)
  assert.deepEqual(group, before)
})

test('单条课程的普通说明和待核实标记保留，不引导去找已撤下的下方资源', () => {
  const item = { id: 'mech', title: '合成力学系统课', type: 'video-course', status: 'pending', source: '合成讲师', description: '先练受力分析；临近期末可看下方速成课。', searchKeyword: '合成力学系统课' }
  const group = { id: 'mechanics', canonicalName: '合成力学', aliases: [], resources: [item] }
  const answer = createCampusAnswerer([], undefined, [group], true)('合成力学想要系统课')
  assert.match(answer.text, /先练受力分析/)
  assert.match(answer.text, /待核实/)
  assert.doesNotMatch(answer.text, /下方|速成|搜索词含/)
  assert.deepEqual(searchCourseResources(group, '速成'), [])
})

test('只剩一条完整课时按标题找得到，搜索摘要带待核实状态，不能用搜索词替代速成课', () => {
  const item = { id: 'studio', title: '合成音频完整课', source: '合成教师', type: 'video-course', status: 'pending', searchKeyword: '音频速成' }
  const group = { id: 'audio', canonicalName: '合成音频', aliases: [], resources: [item] }
  const ask = createCampusAnswerer([], undefined, [group], true)
  const answer = ask('合成音频想从头学，有完整课吗？')
  assert.equal(answer.sources[0]?.resourceId, item.id)
  assert.match(answer.text, /搜索词.*速成/)
  assert.match(answer.sources[0].snippet, /待核实/)
  assert.deepEqual(ask('合成音频有没有期末速成课？').sources, [])
  assert.deepEqual(searchCourseResources(group, '速成'), [])
  assert.deepEqual(searchCourseResources(group, '合成音频 完整'), [item])
})
