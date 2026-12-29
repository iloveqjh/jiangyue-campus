/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { COURSE_RESOURCE_GROUPS } = await import('../src/data/course-resources.ts')
const now = new Date('2026-12-27T12:00:00+08:00')

test('限时复习改为从头学，保留原科目并重新挑选详细课程', () => {
  const ask = createCampusTurnAnswerer([])
  const first = '高数上马上期末了，就剩仨小时。资源里有没有短一点的复习课？'
  const review = ask(first, now)
  assert.equal(review.sources[0]?.resourceId, 'advanced-math-hou-exam')
  const previous = followUpContext(first, review)
  for (const q of ['那要是打算从头慢慢学，谁的讲得细一点？', '我准备从零学，哪个老师讲得详细？', '从头学的话，谁讲得更细？', '谁讲得详细？']) {
    assert.ok(isCampusQuestion(q, previous), q)
    const result = ask(q, now, previous)
    assert.equal(result.sources[0]?.resourceId, 'advanced-math-songhao-tongji', q)
    assert.match(result.text, /同济版[\s\S]*课时较长[\s\S]*待核实/)
  }
  for (const q of ['那要是打算从头慢慢学法语，谁的讲得细一点？', '从头学，大学物理谁讲得详细？', '从头学，图书馆还有位吗？', '从头学，谁讲日语更细一点？', '从头学，谁讲大学物理？', '打算从头学，哪个学校有这个专业？'])
    assert.ok(!ask(q, now, previous).sources.some(s => s.resourceId?.startsWith('advanced-math-')), q)
})

test('转专业前问老师用哪种语言，不把目录收录当成本班安排', () => {
  const ask = createCampusTurnAnswerer([])
  const first = '想找黑马的C++入门网课'
  const previous = followUpContext(first, ask(first, now))
  for (const [q, context] of [
    ['程序设计基础这学期老师一定用Python吧？我看公开资料有这个'],
    ['老师这学期会教C++吗'],
    ['那我们班上课就教这个吗？', previous],
  ]) {
    const answer = ask(q, now, context)
    assert.match(answer.text, /不能确认.*语言.*任课/, q)
    assert.deepEqual(answer.sources, [], q)
    assert.ok(isCampusQuestion(q, context), q)
  }
  assert.match(ask('想看老师教得慢一些的Python网课', now).text, /公开学习资源/)
})

test('即使目录有已核实教材，也不能推定本班要买，找教材时仍能给出这本书', () => {
  const math = COURSE_RESOURCE_GROUPS.find(row => row.id === 'advanced-math')
  const book = { id: 'test-book', title: '合成微积分教材', type: 'textbook', status: 'verified', source: '合成出版社', searchKeyword: '合成微积分' }
  const ask = createCampusTurnAnswerer([], undefined, [{ ...math, resources: [book] }], true)
  const first = '高数教材有吗'
  const answer = ask(first, now)
  assert.equal(answer.sources[0]?.resourceId, book.id)
  const previous = followUpContext(first, answer)
  for (const [q, context] of [
    ['高数的任课老师上课会用这本教材吗'],
    ['那我们班这学期就买这本吗？', previous],
  ]) {
    const reply = ask(q, now, context)
    assert.match(reply.text, /不能确认.*教材.*任课/, q)
    assert.deepEqual(reply.sources, [])
    assert.ok(isCampusQuestion(q, context))
  }
})

test('按剩余时间挑片，只用当前目录明确标注的片长，找指定时长和时间上限分开', () => {
  const ask = createCampusTurnAnswerer([])
  for (const q of ['思修只剩一个多小时能看了，目录里哪套来得及？', '思修只有一个半小时来复习，能看完哪门？', '思修还剩九十分钟，能看完什么课？', '思修最多能看2小时，推荐哪套？']) {
    const answer = ask(q, now)
    assert.equal(answer.sources[0]?.resourceId, 'ideology-law-one-hour-review', q)
    assert.match(answer.text, /1小时[\s\S]*待核实/)
    assert.doesNotMatch(answer.text, /5小时/)
    assert.ok(isCampusQuestion(q), q)
  }
  for (const q of ['有思修两小时版吗？', '思修只有半小时看完，推荐哪套？', '会计只有1.5小时复习，哪套看得完？']) {
    assert.deepEqual(ask(q, now).sources, [], q)
    assert.ok(isCampusQuestion(q), q)
  }
  const first = '思修有哪些复习资料？'
  const previous = followUpContext(first, ask(first, now))
  assert.equal(ask('我只剩两个小时，哪套来得及？', now, previous).sources[0]?.resourceId, 'ideology-law-one-hour-review')
  assert.deepEqual(ask('换成大学物理还剩两个小时能看完吗？', now, previous).sources, [])
  const group = COURSE_RESOURCE_GROUPS.find(g => g.id === 'ideology-morality-law')
  const longer = group.resources.find(item => item.id === 'ideology-law-five-hour-review')
  const removed = createCampusTurnAnswerer([], undefined, [{ ...group, resources: [longer] }], true)
  assert.deepEqual(removed('思修只有两小时，哪套来得及？', now).sources, [])
})

test('大学讲师和长课要求依据来源、简介匹配，不能把无署名速成课或其他学校课程当成这门', () => {
  const q = '管理学原理有没有大学老师讲的那种长课？'
  const ask = createCampusTurnAnswerer([])
  const answer = ask(q, now)
  assert.equal(answer.sources[0]?.resourceId, 'management-zju-xing')
  assert.match(answer.text, /浙江大学.*邢以群/)
  assert.match(answer.text, /待核实/)
  assert.doesNotMatch(answer.text, /本校推荐|指定网课|官方课程/)
  assert.ok(isCampusQuestion(q))
  assert.equal(ask('换成高数的长课呢？', now, followUpContext(q, answer)).sources[0]?.resourceId, 'advanced-math-songhao-tongji')
  const group = COURSE_RESOURCE_GROUPS.find(g => g.id === 'principles-of-management')
  const short = group.resources.find(item => item.id === 'management-exam-review')
  const noSource = { ...short, id: 'long', title: '合成长课', description: '课时较多' }
  const changed = createCampusTurnAnswerer([], undefined, [{ ...group, resources: [short, noSource] }], true)
  assert.deepEqual(changed(q, now).sources, [])
  assert.equal(changed('管理学长课有吗？', now).sources[0]?.resourceId, noSource.id)
})

test('九十分钟包含一小时三十分，时长未标注和超时的课不能混进结果', () => {
  const resources = ['1小时30分钟系统课', '100分钟复习课', '系统课'].map((title, index) => ({
    id: `part-${index}`,
    title,
    type: 'video-course',
    status: 'verified',
    source: '合成作者',
    searchKeyword: title,
  }))
  const ask = createCampusTurnAnswerer([], undefined, [{ canonicalName: '合成课程', id: 'synthetic', aliases: [], resources }], true)
  for (const q of ['合成课程有一个半小时版吗？', '合成课程有九十分钟的吗？', '合成课程只剩1小时35分钟，能看完哪些？'])
    assert.deepEqual(ask(q, now).sources.map(row => row.resourceId), ['part-0'])
  assert.deepEqual(ask('合成课程还剩80分钟，哪套来得及？', now).sources, [])
})

test('偏好只缩小到当前语言，换成另一门课或换语言时不再沿用旧筛选', () => {
  const ask = createCampusTurnAnswerer([])
  const q = '我想找Python入门视频，咱们那个学习资源从哪儿进？'
  const previous = followUpContext(q, ask(q, now))
  for (const follow of ['想看轻松点的，里面有谁讲的比较合适？', '想听讲得轻松一点的', '有风格轻松些的吗']) {
    assert.ok(isCampusQuestion(follow, previous), follow)
    const choice = ask(follow, now, previous)
    assert.equal(choice.sources[0]?.resourceId, 'programming-fishc-python', follow)
    const selected = followUpContext(follow, choice)
    assert.equal(ask('换成高数的长课呢？', now, selected).sources[0]?.resourceId, 'advanced-math-songhao-tongji')
    assert.equal(ask('我想看C++入门网课', now, selected).sources[0]?.resourceId, 'programming-heima-cpp')
    assert.equal(ask('换成线性代数的轻松网课呢？', now, selected).sources.length, 0)
  }
  assert.equal(ask('不想看风格轻松的', now, previous).sources[0]?.resourceId, 'programming-heima-python')
  const cpp = '我想看C++入门网课'
  assert.deepEqual(ask('想看轻松点的', now, followUpContext(cpp, ask(cpp, now))).sources, [])
  assert.deepEqual(ask('想找轻松点的运动项目', now, previous).sources, [])
})

test('平台根据选中的目录项回答，没有平台不猜，条目撤回后不能用同课其他视频补答', () => {
  const group = COURSE_RESOURCE_GROUPS.find(g => g.id === 'programming-foundation')
  const q = '我想看小甲鱼的Python入门课'
  for (const platform of ['合成课堂', undefined]) {
    const active = { ...group, resources: group.resources.map(item => ({ ...item, platform })) }
    const ask = createCampusTurnAnswerer([], undefined, [active], true)
    const first = ask(q, now)
    const previous = followUpContext(q, first)
    const follow = '这个在哪个平台能看'
    const answer = ask(follow, now, previous)
    assert.equal(answer.sources[0]?.resourceId, 'programming-fishc-python')
    assert.match(answer.text, platform ? /平台.*合成课堂/ : /未.*平台/)
    assert.doesNotMatch(answer.text, /哔哩哔哩|已验证可用/)
    assert.match(answer.text, /待核实/)
    const remaining = { ...active, resources: active.resources.filter(item => item.id !== previous.resourceId) }
    const removed = createCampusTurnAnswerer([], undefined, [remaining], true)(follow, now, previous)
    assert.deepEqual(removed.sources, [])
    assert.match(removed.text, /无法核对/)
    assert.doesNotMatch(removed.text, /黑马|合成课堂/)
  }
})

test('赶不上长课时按期末需求筛选，仍能明确要求长课', () => {
  const ask = createCampusTurnAnswerer([])
  for (const [q, id] of [
    ['管理学来不及听长课，有按期末重点复习的吗？', 'management-exam-review'],
    ['管理学长课我看不完了，只想考前冲刺，选哪门？', 'management-exam-review'],
    ['高数系统长课来不及听了，有考前速成的没？', 'advanced-math-hou-exam'],
    ['高数长课想慢慢听，有推荐吗？', 'advanced-math-songhao-tongji'],
  ]) {
    assert.equal(ask(q, now).sources[0]?.resourceId, id, q)
    assert.ok(isCampusQuestion(q), q)
  }
})

test('复习追问改时长、换学科后，按新课标注答复，不能当成老师划定的范围', () => {
  const ask = createCampusTurnAnswerer([])
  const start = '思修有没有讲得详细些的复习视频？'
  const first = ask(start, now)
  assert.equal(first.sources[0]?.resourceId, 'ideology-law-five-hour-review')
  const long = followUpContext(start, first)
  const next = '临时有事，只能空出九十分钟，换个短的行吗？'
  const short = ask(next, now, long)
  assert.equal(short.sources[0]?.resourceId, 'ideology-law-one-hour-review')
  const previous = followUpContext(next, short)
  const switchTo = '那会计学原理有没有类似的？'
  const switched = ask(switchTo, now, previous)
  assert.equal(switched.sources[0]?.resourceId, 'accounting-modeling-brother-review')
  assert.match(switched.text, /5小时[\s\S]*待核实/)
  const other = followUpContext(switchTo, switched)
  for (const q of ['这就是老师划的考试重点吗？', '那按这个看就够了吗？']) {
    assert.ok(isCampusQuestion(q, other), q)
    const scope = ask(q, now, other)
    assert.equal(scope.sources[0]?.resourceId, switched.sources[0].resourceId, q)
    assert.match(scope.text, /不能保证.*任课/, q)
    assert.doesNotMatch(scope.text, /思修|思想道德|保证通过/)
  }
})

test('换一条时不借用未标时长的资料，换学科不继承原来的时限或已撤回的条目', () => {
  const ask = createCampusTurnAnswerer([])
  const q = '思修五小时复习课在哪看？'
  const previous = followUpContext(q, ask(q, now))
  const follow = '突然要开会，只能挤出七十分钟，换一条吧'
  assert.ok(isCampusQuestion(follow, previous))
  assert.equal(ask(follow, now, previous).sources[0]?.resourceId, 'ideology-law-one-hour-review')
  for (const off of ['临时有事，只剩40分钟，换一条吧', '大学物理有没有类似的？', '图书馆还能待七十分钟吗？', '我有九十分钟，想换个自习室']) {
    assert.ok(!ask(off, now, previous).sources.some(source => source.type === 'course-resource'), off)
  }
  const changed = COURSE_RESOURCE_GROUPS.map(group => ({
    ...group,
    resources: group.resources.filter(item => item.id !== previous.resourceId),
  }))
  const updated = createCampusTurnAnswerer([], undefined, changed, true)
  assert.deepEqual(updated('老师划的范围都在这里吗？', now, previous).sources, [])
  assert.deepEqual(ask('那管理学也有类似的，两小时以内能看完吗？', now, previous).sources, [])
})

test('同一目录有多种语言时，按学生明确要挑的那种视频筛选，不替本班决定', () => {
  for (const stable of [false, true]) {
    const ask = createCampusTurnAnswerer([], undefined, COURSE_RESOURCE_GROUPS, stable)
    for (const [q, language] of [
      ['我们班上课用Python，目录里有C++，我想挑一套给零基础的Python视频', 'python'],
      ['程序设计目录里看到Python，能推荐一个C++入门教程吗？', 'cpp'],
      ['程序设计有C++，帮我选一门Python网课，别推荐黑马的', 'python'],
    ]) {
      const result = ask(q, now)
      assert.ok(isCampusQuestion(q), q)
      assert.equal(result.sources.length, 1, q)
      const id = result.sources[0].resourceId
      assert.ok(id?.endsWith(`-${language}`), q)
      assert.match(result.text, /待核实/, q)
      assert.doesNotMatch(result.text, /学校指定|校方推荐|统一用/)
      if (q.includes('别推荐黑马'))
        assert.equal(id, 'programming-fishc-python')
    }
    const pair = ask('推荐一套Python和C++入门视频', now)
    assert.equal(pair.sources[0]?.resourceId, undefined)
    assert.match(ask('程序设计里Python和C++都有，课堂要用哪种？', now).text, /不能确认.*语言/)
    const group = COURSE_RESOURCE_GROUPS.find(g => g.id === 'programming-foundation')
    const missing = { ...group, resources: group.resources.filter(item => item.id.endsWith('-cpp')) }
    const oneLanguage = createCampusTurnAnswerer([], undefined, [missing], stable)
    assert.deepEqual(oneLanguage('目录里有C++，想挑一套Python视频', now).sources, [])
  }
})

test('临时改计划时，时长不足直接说明，仍够看一条就能换课', () => {
  const ask = createCampusTurnAnswerer([])
  const start = '思修复习有没有更完整的版本？'
  const previous = followUpContext(start, ask(start, now))
  for (const q of ['我临时有事，只剩四十分钟，换一条吧', '那我现在只剩半小时，换个短的呢？']) {
    const result = ask(q, now, previous)
    assert.match(result.text, /按目录标注的时长.*未找到.*看完/, q)
    assert.deepEqual(result.sources, [])
    assert.ok(isCampusQuestion(q, previous), q)
  }
  const enough = '我突然有会，现在就剩八十分钟，换一条吧'
  assert.equal(ask(enough, now, previous).sources[0]?.resourceId, 'ideology-law-one-hour-review')
  assert.ok(isCampusQuestion(enough, previous))
  assert.deepEqual(ask('大学物理现在只剩八十分钟，换一条吧', now, previous).sources, [])
})

test('直接给出新的时间上限也能换版本，改问别的事情则不接着推复习课', () => {
  const ask = createCampusTurnAnswerer([])
  const first = '思修复习有没有更完整的版本？'
  const previous = followUpContext(first, ask(first, now))
  for (const q of ['现在只能六十分钟，换一条？', '现在只能六十分钟', '我就只能九十分钟，换一个短的吧', '只能一小时']) {
    assert.equal(ask(q, now, previous).sources[0]?.resourceId, 'ideology-law-one-hour-review', q)
    assert.ok(isCampusQuestion(q, previous), q)
  }
  for (const q of ['只能40分钟，换一条？', '那我只能半小时，换一条吧']) {
    const result = ask(q, now, previous)
    assert.match(result.text, /未找到.*看完/, q)
    assert.deepEqual(result.sources, [])
    assert.ok(isCampusQuestion(q, previous), q)
  }
  for (const q of ['大学物理现在只能六十分钟，换一条？', '我只能六十分钟，打球来得及吗？', '我只能六十分钟，换个自习室可以吗？', '图书馆现在只能六十分钟，换一条？'])
    assert.ok(!ask(q, now, previous).sources.some(item => item.type === 'course-resource'), q)
})
