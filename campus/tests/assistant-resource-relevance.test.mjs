import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { COURSE_RESOURCE_GROUPS } = await import('../src/data/course-resources.ts')
const { isCourseResourceQuery, searchCourseResources } = await import('../src/utils/course-resources.ts')
const { searchResultDestination } = await import('../src/utils/search.ts')
const when = new Date('2026-12-27T12:00:00+08:00')

test('视频和练习按实际用途缩小到对应资源，目录也能用同一个查询词找到它', () => {
  const ask = createCampusTurnAnswerer([])
  for (const [q, id] of [
    ['高数B1没跟上，有从头系统学的视频吗', 'advanced-math-songhao-tongji'],
    ['想刷四级听力真题', 'cet4-listening-past-papers'],
    ['六级阅读怎么按题型复习', 'cet-jiebinbin-reading'],
    ['黑马的C++入门视频在哪', 'programming-heima-cpp'],
    ['Python有轻松点的网课吗', 'programming-fishc-python'],
    ['制图想找零基础完整讲解', 'drawing-lingyun-complete'],
    ['管理学想要全套网课', 'management-zju-xing'],
    ['思修就剩一个钟复习', 'ideology-law-one-hour-review'],
  ]) {
    const answer = ask(q, when)
    assert.match(answer.text, /待核实/, q)
    const source = answer.sources[0]
    const target = new URL(searchResultDestination(source).url, 'https://synthetic.invalid')
    const group = COURSE_RESOURCE_GROUPS.find(row => row.id === source.sourceId)
    assert.deepEqual(searchCourseResources(group, target.searchParams.get('q') || '').map(row => row.id), [id], q)
    assert.equal(isCampusQuestion(q), true, q)
  }
})

test('换时长、换题型、改口换语言能沿用对象，缺少的六级听力和教材不拿别的资料补', () => {
  const ask = createCampusTurnAnswerer([], undefined, COURSE_RESOURCE_GROUPS, true)
  function thread() {
    let previous
    return (q) => {
      const answer = ask(q, when, previous)
      previous = followUpContext(q, answer)
      return answer
    }
  }
  const math = thread()
  assert.equal(math('想看宋浩的高数网课').sources[0].resourceId, 'advanced-math-songhao-tongji')
  assert.equal(math('这个太长了，换成三小时那个').sources[0]?.resourceId, 'advanced-math-hou-exam')
  const textbook = math('老师指定的教材是哪一版')
  assert.match(textbook.text, /未收录|没有收录|不能确认/)
  assert.doesNotMatch(textbook.text, /宋浩|猴博士/)
  const more = thread()
  more('想听宋浩的高等数学网课')
  assert.match(more('有教材吗').text, /未收录教材/)
  const exam = thread()
  assert.equal(exam('四六级阅读网课').sources[0]?.resourceId, 'cet-jiebinbin-reading')
  assert.equal(exam('那四级听力呢').sources[0]?.resourceId, 'cet4-listening-past-papers')
  const missing = exam('六级也有这样的真题吗')
  assert.match(missing.text, /未收录|没有收录|不能确认/)
  assert.equal(missing.sources.length, 0)
  assert.equal(ask('四级的不用，我只要六级听力真题', when).sources.length, 0)
  const otherTeacher = thread()
  assert.match(otherTeacher('想看小甲鱼的Python网课').text, /小甲鱼/)
  assert.equal(otherTeacher('他家C++有吗').sources.length, 0)
  const programming = thread()
  assert.equal(programming('程序设计基础里帮我找黑马的Python课').sources[0]?.resourceId, 'programming-heima-python')
  assert.equal(programming('说错了，改成他家C++').sources[0]?.resourceId, 'programming-heima-cpp')
  assert.match(programming('这门课讲到STL吗').text, /STL/)
  assert.equal(programming('我说错了，要他家Python那门，不是C++').sources[0]?.resourceId, 'programming-heima-python')
  assert.ok(!programming('图书馆几点关门？').sources.some(source => source.type === 'course-resource'))
})

test('已有教材按种类找，撤下的教材不能换成视频，学习字样不应抢走普通服务问法', () => {
  const math = COURSE_RESOURCE_GROUPS.find(group => group.id === 'advanced-math')
  const book = { id: 'sample-book', status: 'verified', title: '合成微积分课本', type: 'textbook', source: '合成出版社', searchKeyword: '演示课本' }
  const withBook = createCampusTurnAnswerer([], undefined, [{ ...math, resources: [...math.resources, book] }], true)
  const withoutBook = createCampusTurnAnswerer([], undefined, [math], true)
  const qBook = '高数有教材吗'
  const answer = withBook(qBook, when)
  assert.equal(answer.sources[0]?.resourceId, book.id)
  const revised = withoutBook('这套的搜索词怎么复制', when, followUpContext(qBook, answer))
  assert.match(revised.text, /无法核对/)
  assert.equal(revised.sources.length, 0)
  for (const q of ['高数有教材吗', '高数有课件吗', '高数的课件能找到吗', '高数笔记有没有', '高数题库哪里看'])
    assert.equal(withoutBook(q, when).sources.length, 0, q)
  for (const q of ['校园视频监控在哪查', '怎么发开会视频', '零基础怎么坐车去车站', '英语四级报名什么时候截止', '视频怎样发到校园墙']) {
    assert.equal(isCourseResourceQuery(q), false, q)
    assert.ok(!withoutBook(q, when).sources.some(source => source.type === 'course-resource'), q)
  }
})
