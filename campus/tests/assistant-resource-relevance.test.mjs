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

test('询问网课有哪几门也能进入问答，课程名本身仍可作目录搜索', () => {
  const read = createCampusTurnAnswerer([], undefined, COURSE_RESOURCE_GROUPS)
  for (const q of ['管理学网课有哪几门？', '高数网课有哪几套']) {
    assert.equal(isCampusQuestion(q), true, q)
    assert.ok(read(q, when).sources.some(row => row.type === 'course-resource'), q)
  }
  assert.equal(isCampusQuestion('管理学原理'), false)
})

test('查课程别名时给出真实目录，继而按备考偏好选资源，换课后不沿用上一组', () => {
  for (const stable of [false, true]) {
    const ask = createCampusTurnAnswerer([], undefined, COURSE_RESOURCE_GROUPS, stable)
    for (const [q, course, follow, id] of [
      ['工程图学在资源里找哪个课程组？', '工程制图', '快考试了，有侧重期末速成的吗？', 'drawing-exam-review'],
      ['管理学基础在资源目录里算哪门课？', '管理学原理', '那有考前突击的吗？', 'management-exam-review'],
      ['会计学原理对应哪个课程组？', '基础会计', '有没有期末速成的？', 'accounting-modeling-brother-review'],
    ]) {
      assert.equal(isCourseResourceQuery(q), true, q)
      assert.equal(isCampusQuestion(q), true, q)
      const directory = ask(q, when)
      assert.ok(directory.text.includes(course), q)
      const target = new URL(searchResultDestination(directory.sources[0]).url, 'https://synthetic.invalid')
      assert.equal(target.searchParams.get('course'), course)
      assert.equal(target.searchParams.has('q'), false)
      assert.equal(target.searchParams.has('resourceId'), false)
      const previous = followUpContext(q, directory)
      assert.equal(isCampusQuestion(follow, previous), true, follow)
      const item = ask(follow, when, previous)
      assert.equal(item.sources[0]?.resourceId, id, follow)
      assert.match(item.text, /待核实/)
      const next = ask('换成高数的考前突击呢？', when, followUpContext(follow, item))
      assert.equal(next.sources[0]?.resourceId, 'advanced-math-hou-exam')
    }
  }
})

test('换备考方式只承接省略的课程，其他课程、考试日期和服务问题不借用上次的复习资料', () => {
  const ask = createCampusTurnAnswerer([])
  const q = '高数有网课吗？'
  const previous = followUpContext(q, ask(q, when))
  assert.equal(ask('换成期末速成的呢？', when, previous).sources[0]?.resourceId, 'advanced-math-hou-exam')
  for (const other of ['线性代数有期末速成课吗？', '换成线性代数的期末速成呢？', '那期末考试什么时候开始？', '那有考前心理咨询吗？', '那四级报名什么时候截止？', '零基础怎么坐车去车站？', '有五个小时的自习室预约吗？']) {
    assert.ok(!ask(other, when, previous).sources.some(source => source.type === 'course-resource'), other)
  }
  assert.equal(isCourseResourceQuery('工程图学想换课程组，怎么操作？'), false)
  assert.equal(ask('现代心理学对应哪个课程组？', when).sources.length, 0)
  const math = COURSE_RESOURCE_GROUPS.find(row => row.id === 'advanced-math')
  const left = math.resources.filter(row => row.id !== 'advanced-math-hou-exam')
  const updated = createCampusTurnAnswerer([], undefined, [{ ...math, resources: left }], true)
  const missing = updated('换成期末速成的呢？', when, previous)
  assert.match(missing.text, /未收录|无法确认/)
  assert.equal(missing.sources.length, 0)
})

test('学生看得见具体教程的课程组，问网课进度时明确由任课老师确认', () => {
  const ask = createCampusTurnAnswerer([])
  for (const [q, id] of [
    ['小甲鱼的 Python 零基础教程收在哪门课下面？', 'programming-fishc-python'],
    ['黑马程序员的 C++ 入门网课属于哪个课程组？', 'programming-heima-cpp'],
  ]) {
    const item = ask(q, when)
    assert.match(item.text, /程序设计基础/)
    assert.match(item.text, /待核实/)
    assert.equal(item.sources[0]?.resourceId, id)
  }
  for (const q of ['高数网课能保证和班里老师的进度一样吗？', '管理学网课跟老师讲的内容同步吗？']) {
    const answer = ask(q, when)
    assert.match(answer.text, /不能保证|无法保证/)
    assert.match(answer.text, /以任课老师.*为准/)
    assert.match(answer.text, /待核实/)
    assert.equal(answer.sources[0]?.type, 'course-resource')
  }
  assert.match(ask('大学英语有同步网课吗？', when).text, /不代表本校大学英语教材同步课程/)
  assert.match(ask('大学英语有教材同步课程的网课吗？', when).text, /不代表本校大学英语教材同步课程/)
})

test('追问另一级别的听力，不用阅读课补空缺', () => {
  const ask = createCampusTurnAnswerer([])
  const q = '我想找四级听力真题'
  const previous = followUpContext(q, ask(q, when))
  const missing = ask('那六级也有吗？', when, previous)
  assert.match(missing.text, /未收录六级听力/)
  assert.equal(missing.sources.length, 0)
  assert.equal(ask('那六级阅读呢？', when, previous).sources[0]?.resourceId, 'cet-jiebinbin-reading')
})

test('排除的学习方式、作者或时长不能反过来成为推荐理由', () => {
  const ask = createCampusTurnAnswerer([])
  for (const [question, id] of [
    ['工程图学想把基础补全，而非冲刺课，有推荐吗', 'drawing-lingyun-complete'],
    ['管理学不要期末速成，想平时慢慢学', 'management-zju-xing'],
    ['不想从头学高数，有考前突击视频吗', 'advanced-math-hou-exam'],
    ['想学 Python，别推荐黑马的入门课', 'programming-fishc-python'],
    ['我想从零学派森，不喜欢培训班风格，有别的教程吗', 'programming-fishc-python'],
    ['思修复习哪版比1小时那套更完整', 'ideology-law-five-hour-review'],
    ['思修复习有没有比五小时短的', 'ideology-law-one-hour-review'],
  ]) {
    const result = ask(question, when)
    assert.equal(result.sources[0]?.resourceId, id, question)
    assert.match(result.text, /待核实/)
    assert.equal(isCampusQuestion(question), true, question)
  }
  const unavailable = ask('会计学有从零开始的网课吗？别给期末速成的', when)
  assert.equal(unavailable.sources.length, 0)
  assert.match(unavailable.text, /未收录|未找到/)
})

test('阅读课与教材同步、考试范围需要课程组说明，不能用单条简介替代', () => {
  const ask = createCampusTurnAnswerer([])
  const reading = ask('大学英语的四六级阅读课是按我们B1教材逐单元讲的吗？', when)
  assert.equal(reading.sources[0]?.resourceId, 'cet-jiebinbin-reading')
  assert.match(reading.text, /四六级阅读/)
  assert.match(reading.text, /不代表本校大学英语教材同步课程/)
  assert.doesNotMatch(reading.text, /未收录教材/)
  const scope = ask('会计原理5小时复习视频能覆盖我们班全部考点吗？', when)
  assert.equal(scope.sources[0]?.resourceId, 'accounting-modeling-brother-review')
  assert.match(scope.text, /教学范围可能不同/)
  assert.match(scope.text, /不能保证|无法保证/)
  assert.ok(!ask('课表里怎么找到配套学习资源？', when).sources.length)
})

test('核实要求和作者取自当前发布的课程，平台名不充当主讲人', () => {
  const ask = createCampusTurnAnswerer([])
  const qManagement = '平时想跟管理学系统课，哪位讲师在讲？'
  const management = ask(qManagement, when)
  assert.match(management.text, /浙江大学.*邢以群/)
  assert.match(management.text, /待核实/)
  const missing = ask('只看已核实的线性代数习题视频，哪里有？', when)
  assert.match(missing.text, /线性代数/)
  assert.match(missing.text, /已核实/)
  assert.deepEqual(missing.sources, [])
  const verified = { id: 'lecture', source: '合成平台', platform: '合成平台', publisher: '合成发布者', searchKeyword: '课堂', title: '波形基础课', type: 'video-course', status: 'verified' }
  const draft = { ...verified, id: 'draft', title: '备选基础课', status: 'pending' }
  const book = { ...verified, id: 'book', type: 'textbook', title: '合成信号教材' }
  const group = { id: 'new', canonicalName: '合成信号学', aliases: ['信号入门'], resources: [draft, book, verified] }
  const updated = createCampusTurnAnswerer([], undefined, [group], true)
  const q = '信号入门只想看已核实的视频，有哪条？'
  const answer = updated(q, when)
  assert.equal(answer.sources[0]?.resourceId, verified.id)
  assert.match(answer.text, /合成发布者/)
  assert.match(answer.text, /已核实/)
  assert.doesNotMatch(answer.text, /待核实/)
  const withdrawn = createCampusTurnAnswerer([], undefined, [{ ...group, resources: [draft, book] }], true)
  assert.equal(withdrawn(q, when).sources.length, 0)
  const qListening = '想练四级精听，谁讲的？'
  const listening = ask(qListening, when)
  assert.equal(listening.sources[0]?.resourceId, 'cet4-listening-past-papers')
  assert.match(listening.text, /未注明.*主讲|无法确认.*主讲/)
  const same = ask('同一个老师讲阅读吗', when, followUpContext(qListening, listening))
  assert.equal(same.sources.length, 0)
  assert.match(same.text, /无法确认|不能确认/)
  const otherCourse = ask('他家有工程制图零基础课程吗', when, followUpContext(qManagement, management))
  assert.equal(otherCourse.sources.length, 0)
})

test('练精听再换阅读能承接课程，点名另一门课即停止承接', () => {
  const ask = createCampusTurnAnswerer([])
  const first = '我在大学英语里想练四级精听，选哪个？'
  const listening = ask(first, when)
  assert.equal(listening.sources[0]?.resourceId, 'cet4-listening-past-papers')
  const context = followUpContext(first, listening)
  const follow = '换练阅读呢，哪位老师讲？'
  assert.equal(isCampusQuestion(follow, context), true)
  const reading = ask(follow, when, context)
  assert.equal(reading.sources[0]?.resourceId, 'cet-jiebinbin-reading')
  assert.match(reading.text, /颉斌斌/)
  const next = followUpContext(follow, reading)
  assert.equal(ask('英语先放一边，想找高数从头学的网课', when, next).sources[0]?.resourceId, 'advanced-math-songhao-tongji')
  assert.equal(ask('改成六级精听呢', when, next).sources.length, 0)
  assert.equal(ask('改成大学物理的复习资料呢', when, next).sources.length, 0)
  assert.equal(ask('图书馆的阅读区开放到几点', when, next).sources.some(item => item.type === 'course-resource'), false)
})

test('六级换练精听不借用四级，换到未收录课程不沿用旧课程的教材结论', () => {
  const ask = createCampusTurnAnswerer([])
  const q = '六级阅读课怎么选？'
  const context = followUpContext(q, ask(q, when))
  const listening = ask('请换成精听', when, context)
  assert.match(listening.text, /未收录六级听力/)
  assert.deepEqual(listening.sources, [])
  const physics = ask('换成大学物理课件呢？', when, context)
  assert.doesNotMatch(physics.text, /英语|四六级/)
  assert.deepEqual(physics.sources, [])
  assert.equal(ask('高数网课的链接怎么复制？', when, context).product?.topicId, 'learning-resources')
})

test('核验追问保留当前条目，筛选只看已核实则必须排除待核实条目', () => {
  const ask = createCampusTurnAnswerer([])
  const q = '我想看高数系统网课'
  const context = followUpContext(q, ask(q, when))
  const status = ask('这条已经核实过了吗？', when, context)
  assert.equal(status.sources[0]?.resourceId, 'advanced-math-songhao-tongji')
  assert.match(status.text, /待核实/)
  const only = ask('那只找核实过的呢', when, context)
  assert.deepEqual(only.sources, [])
  assert.match(only.text, /已核实/)
  assert.equal(ask('高数网课哪条是已核实的？', when).sources.length, 0)
  assert.equal(ask('高数有宋浩的期末速成课吗', when).sources.length, 0)
  assert.equal(ask('别推速成课，想看管理学', when).sources[0]?.resourceId, 'management-zju-xing')
})

test('换系列后「能学到」沿用最后一次点名的课程，没写的内容不能替老师承诺', () => {
  const ask = createCampusTurnAnswerer([])
  const python = '程序设计基础，帮我找黑马的Python教程'
  const cpp = '我说错了，要他家C++那门'
  const next = ask(cpp, when, followUpContext(python, ask(python, when)))
  assert.equal(next.sources[0]?.resourceId, 'programming-heima-cpp')
  const context = followUpContext(cpp, next)
  for (const query of ['这门能学到STL吗', '那这套课可以学到 STL 吗？']) {
    const result = ask(query, when, context)
    assert.equal(result.sources[0]?.resourceId, 'programming-heima-cpp', query)
    assert.match(result.text, /STL/)
    assert.match(result.text, /待核实/)
    assert.doesNotMatch(result.text, /未提及|无法确认/)
    assert.equal(isCampusQuestion(query, context), true)
  }
  const unknown = ask('这门能学到渲染管线吗？', when, context)
  assert.equal(unknown.sources[0]?.resourceId, 'programming-heima-cpp')
  assert.match(unknown.text, /未提及.*无法确认/)
  assert.equal(ask('图书馆能学到几点？', when, context).sources.some(row => row.resourceId), false)
})

test('简介未列出的章节不推断为课程内容，追问时保留同一来源', () => {
  const ask = createCampusTurnAnswerer([])
  const q = '黑马的C++入门网课讲到STL吗？'
  const cpp = ask(q, when)
  assert.match(cpp.text, /STL/)
  const context = followUpContext(q, cpp)
  const known = ask('那会讲到STL吗？', when, context)
  assert.match(known.text, /STL/)
  assert.doesNotMatch(known.text, /未提及|无法确认/)
  const unknown = ask('那这门课讲到图形渲染吗？', when, context)
  assert.equal(unknown.sources[0]?.resourceId, cpp.sources[0]?.resourceId)
  assert.match(unknown.text, /未说明|未提及|不能确认|无法确认/)
  assert.equal(isCampusQuestion('讲到图形渲染吗？', context), true)
})

test('只补充排除条件时保留课程，排除作者不等于排除同名编程语言', () => {
  const ask = createCampusTurnAnswerer([])
  const q = '想找高数的期末速成课'
  const context = followUpContext(q, ask(q, when))
  for (const follow of ['不要冲刺的', '不要猴博士']) {
    assert.equal(isCampusQuestion(follow, context), true)
    assert.equal(ask(follow, when, context).sources[0]?.resourceId, 'advanced-math-songhao-tongji')
  }
  assert.equal(ask('想学Python网课，别推荐黑马的Python入门课', when).sources[0]?.resourceId, 'programming-fishc-python')
  assert.equal(ask('我想听管理学系统课，别给待核实的', when).sources.length, 0)
  assert.equal(ask('我想看思修一小时以外的复习课', when).sources[0]?.resourceId, 'ideology-law-five-hour-review')
})

test('排除作者后仍按所问语言定位原件，排除全部作者不回推旧课', () => {
  for (const stable of [false, true]) {
    const ask = createCampusTurnAnswerer([], undefined, COURSE_RESOURCE_GROUPS, stable)
    for (const [q, id] of [
      ['Python入门除了黑马还有谁的网课', 'programming-fishc-python'],
      ['除了小甲鱼，目录里还有哪位讲Python的课？', 'programming-heima-python'],
      ['高数除了宋浩之外还有哪些网课', 'advanced-math-hou-exam'],
    ]) {
      const result = ask(q, when)
      assert.equal(result.sources[0]?.resourceId, id, q)
      const url = new URL(searchResultDestination(result.sources[0]).url, 'https://synthetic.invalid')
      const group = COURSE_RESOURCE_GROUPS.find(row => row.id === result.sources[0].sourceId)
      if (stable)
        assert.equal(url.searchParams.get('resourceId'), id)
      else
        assert.deepEqual(searchCourseResources(group, url.searchParams.get('q') || '').map(row => row.id), [id])
      assert.match(result.text, /待核实/)
    }
    assert.deepEqual(ask('Python除了黑马和小甲鱼还有谁的网课', when).sources, [])
    assert.deepEqual(ask('C++除了黑马程序员还有谁的网课', when).sources, [])
  }
})

test('日常课程简称、讲解完整度和时长问法按目录说明选版', () => {
  const ask = createCampusTurnAnswerer([])
  for (const [q, id] of [
    ['工图我跟不上，想从头慢慢学，哪套课比较完整？', 'drawing-lingyun-complete'],
    ['工图期末只想速成，选哪个？', 'drawing-exam-review'],
    ['思修有两版，期末想选讲得更全的，哪版合适？', 'ideology-law-five-hour-review'],
    ['会计学原理的期末速成讲了几小时', 'accounting-modeling-brother-review'],
  ]) {
    assert.equal(isCampusQuestion(q), true, q)
    assert.equal(ask(q, when).sources[0]?.resourceId, id, q)
  }
  assert.equal(isCourseResourceQuery('施工图纸从头怎么画'), false)
  assert.deepEqual(ask('施工图纸从头怎么画', when).sources, [])
  const group = COURSE_RESOURCE_GROUPS.find(row => row.id === 'ideology-morality-law')
  const briefOnly = createCampusTurnAnswerer([], undefined, [{ ...group, resources: group.resources.slice(0, 1) }])
  assert.deepEqual(briefOnly('思修想找讲得更全的版本，哪一版合适？', when).sources, [])
})

test('讲师追问可以切到同科速成课，换科后不能承诺覆盖本班所有考题', () => {
  const ask = createCampusTurnAnswerer([])
  let previous
  for (const [q, id] of [
    ['浙大管理学原理的网课，主讲老师叫什么', 'management-zju-xing'],
    ['课时太多听不完，这门有期末突击课吗', 'management-exam-review'],
    ['还是换高数上，找个冲刺网课', 'advanced-math-hou-exam'],
  ]) {
    const result = ask(q, when, previous)
    assert.equal(result.sources[0]?.resourceId, id, q)
    assert.match(result.text, /待核实/)
    previous = followUpContext(q, result)
  }
  const q = '只看它能把我们班要考的题型全包住吗'
  const scope = ask(q, when, previous)
  assert.equal(isCampusQuestion(q, previous), true)
  assert.equal(scope.sources[0]?.resourceId, 'advanced-math-hou-exam')
  assert.match(scope.text, /不能保证.*任课/)
  assert.doesNotMatch(scope.text, /管理学/)
  assert.deepEqual(ask('线性代数这门有没有期末冲刺课', when, previous).sources, [])
})

test('备课资源不能代定教材和编程语言，报名期限优先核对当期学校通知', () => {
  const notice = { id: 'demo-cet-registration', kind: 'affair', applicableTo: '合成校区', revision: 1, state: 'published', content: { title: '英语六级报名', category: 'other', verificationStatus: 'verified', deadline: '2027-01-08', source: '合成通知', summary: '合成报名时间' } }
  for (const stable of [false, true]) {
    const ask = createCampusTurnAnswerer([], undefined, COURSE_RESOURCE_GROUPS, stable)
    const book = ask('高数B学习资源有同济版，班里就统一买那本书吗', when)
    assert.match(book.text, /不能确认.*教材.*任课/)
    assert.deepEqual(book.sources, [])
    const language = ask('程序设计基础里有Python和C++，我们课堂到底用哪种', when)
    assert.match(language.text, /不能确认.*语言.*任课/)
    assert.doesNotMatch(language.text, /统一用|肯定是/)
    const signup = '四六级学习资料里能看到英语六级报名截止日期吗'
    const missing = ask(signup, when)
    assert.deepEqual(missing.sources, [])
    assert.match(missing.text, /资料.*不能确认.*报名.*通知/)
    const published = createCampusTurnAnswerer([notice], undefined, COURSE_RESOURCE_GROUPS, stable)(signup, when)
    assert.deepEqual(published.sources.map(row => row.sourceId), [notice.id])
    assert.match(published.text, /截止.*1月0?8日|截止.*01-08/)
    const removed = createCampusTurnAnswerer([{ ...notice, state: 'withdrawn' }])(signup, when)
    assert.deepEqual(removed.sources, [])
  }
})

test('排除某人讲的课不连带排除语言，个人补课需求不等于询问学校用书', () => {
  const ask = createCampusTurnAnswerer([])
  for (const [q, id] of [
    ['除了黑马的Python网课还有谁讲入门课', 'programming-fishc-python'],
    ['想找小甲鱼以外的Python网课', 'programming-heima-python'],
    ['Python除了黑马还有谁能从头教？', 'programming-fishc-python'],
    ['管理学原理网课有浙大之外的推荐吗？', 'management-exam-review'],
    ['工图想听完整点的课程', 'drawing-lingyun-complete'],
  ]) {
    assert.equal(ask(q, when).sources[0]?.resourceId, id, q)
  }
  assert.doesNotMatch(ask('Python有没有老师教得慢些的网课', when).text, /本班使用/)
  const language = '程序设计基础课堂上用哪门编程语言'
  assert.match(ask(language, when).text, /不能确认.*语言/)
  const book = '高数B统一买哪本书'
  assert.equal(isCampusQuestion(book), true)
  assert.match(ask(book, when).text, /不能确认.*教材/)
})

test('不能拿复习讲座或其他级别的截止时间替代考试报名截止', () => {
  const [seminar, four, six] = ['英语六级复习讲座', '英语四级报名', '英语六级报名通知'].map((title, idx) => ({
    id: `demo-english-${idx}`,
    kind: 'affair',
    applicableTo: '合成校区',
    state: 'published',
    revision: 1,
    content: { title, verificationStatus: 'verified', category: 'other', source: '合成通知', summary: '合成时间', deadline: ['2027-01-02', '2027-01-03', '2027-01-04'][idx] },
  }))
  const q = '英语六级复习讲座说了六级报名截止吗'
  const missing = createCampusTurnAnswerer([seminar, four])(q, when)
  assert.deepEqual(missing.sources, [])
  assert.doesNotMatch(missing.text, /1月[23]日/)
  const result = createCampusTurnAnswerer([seminar, four, six])(q, when)
  assert.deepEqual(result.sources.map(item => item.sourceId), [six.id])
  assert.match(result.text, /1月4日/)
})
