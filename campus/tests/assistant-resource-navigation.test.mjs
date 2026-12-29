/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { productFollowUpKind } = await import('../src/pages/assistant/product-guide.ts')
const ask = createCampusTurnAnswerer([])
const now = new Date('2026-12-23T08:00:00+08:00')

test('点名课程链接打不开时，复制搜索词仍定位到原资源，复制网址另走通用说明', () => {
  for (const q of ['小甲鱼那套链接打不开，能从哪复制搜索词', '小甲鱼的Python视频网址失效了，怎么复制搜索词？']) {
    const answer = ask(q, now)
    assert.equal(answer.sources[0]?.resourceId, 'programming-fishc-python', q)
    assert.match(answer.text, /待核实/)
    assert.match(answer.text, /复制搜索词.*平台搜索/)
    assert.doesNotMatch(answer.text, /https?:|已修复|可以正常打开/)
    assert.equal(isCampusQuestion(q), true)
  }
  const generic = ask('学习资源的网页链接在哪复制？', now)
  assert.equal(generic.product?.route, '/pages/course-resources/index')
  assert.deepEqual(generic.sources, [])
})

test('区分复制搜索词和网页地址，不编平台、直达网址和站内播放能力', () => {
  for (const question of [
    '学习资源只显示搜索词，粘到哪儿才能看视频？',
    '在课程资源点了复制搜索词，接下来在哪里播放？',
    '学习资源卡片上没有网址，复制的搜索词能在小程序里看吗？',
  ]) {
    const answer = ask(question, now)
    assert.equal(answer.product?.topicId, 'learning-resources', question)
    assert.equal(answer.product.route, '/pages/course-resources/index')
    assert.match(answer.text, /复制搜索词.*标注的平台.*搜索/)
    assert.match(answer.text, /小程序.*不能.*播放/)
    assert.doesNotMatch(answer.text, /https?:|哔哩|优酷|腾讯|B站/)
    assert.deepEqual(answer.sources, [])
    assert.ok(isCampusQuestion(question))
  }
  const url = ask('另外一项学习资源有网页地址，点复制链接就能在浏览器打开吗？', now)
  assert.equal(url.product?.topicId, 'learning-resources')
  assert.match(url.text, /复制链接.*浏览器.*(?:失效|不保证)/)
  assert.doesNotMatch(url.text, /https?:|一定能/)
})

test('目录缺资料时说明讨论入口有条件，本机试用不会送达', () => {
  const missing = ask('只看已核实的线性代数习题视频，找得到吗？', now)
  assert.match(missing.text, /暂未找到.*线性代数.*有「同学讨论」.*本机试用.*不会送达同学/)
  assert.deepEqual(missing.sources, [])
  assert.doesNotMatch(missing.text, /已发送|已经发布|高数/)
  const question = '课程详情里没找到讲义，我想问问同学，点哪儿？'
  const entry = ask(question, now)
  assert.equal(entry.product?.route, '/pages/timetable/index?source=legacy')
  assert.match(entry.text, /有「同学讨论」.*问问同学.*本机试用.*不会送达同学/)
  assert.doesNotMatch(entry.text, /选「学习资源」/)
  const previous = followUpContext(question, entry)
  const follow = '我用本机试用发完其他班能看到吗？'
  const visibility = ask(follow, now, previous)
  assert.equal(visibility.product?.lastFollowUp, 'discussionScope')
  assert.match(visibility.text, /^本机试用.*不会送达同学.*共享公开帖不限同班/)
  assert.equal(visibility.product.route, '/pages/campus')
  assert.ok(isCampusQuestion(follow, previous))
  for (const other of ['想发私密回复，其他人能看到吗？', '本机试用发完私密回复同学会看到吗？', '本机试用里发完微信同学会看到吗？', '高数系统课的主讲人是谁？'])
    assert.equal(productFollowUpKind(other, previous.productContext), undefined, other)
})

test('指定课程、资源或查作者时仍使用资料目录', () => {
  const question = '想看宋浩的高数网课'
  const selected = ask(question, now)
  const previous = followUpContext(question, selected)
  assert.equal(selected.sources[0]?.resourceId, 'advanced-math-songhao-tongji')
  for (const q of ['这套的搜索词怎么复制', '主讲老师是谁？'])
    assert.equal(ask(q, now, previous).sources[0]?.resourceId, selected.sources[0].resourceId)
  assert.equal(ask('学习资源里找宋浩的高数网课', now).sources[0]?.resourceId, selected.sources[0].resourceId)
  for (const q of ['《高等数学》', '程序设计基础', '大学英语 / 四六级'])
    assert.equal(isCampusQuestion(q), false, q)
  for (const q of ['校外官网课程资源为什么不能打开网页链接？', '通知里的网页链接失效了怎么复制？', '怎么在微信里复制搜索词看视频？', '图书馆的网页网址打不开，去哪查开放时间？'])
    assert.notEqual(ask(q, now).product?.topicId, 'learning-resources', q)
})

test('从课表找不到书或讲义时，告诉学生在哪关联课程和发布前应核对什么', () => {
  for (const q of [
    '课表里没找到教材，想发个帖子跟这门课关联，点哪？',
    '从课表里进去没找到课件，想在课程下面发帖问问用什么书，该从哪里进？',
    '课程详情没有讲义，怎么问上过这门课的人？',
  ]) {
    const answer = ask(q, now)
    assert.ok(isCampusQuestion(q), q)
    assert.equal(answer.product?.route, '/pages/timetable/index?source=legacy', q)
    assert.match(answer.text, /有「同学讨论」.*「问问同学」.*关联课程.*核对后再提交/)
    assert.match(answer.text, /共享公开帖不限同班.*本机试用不会送达同学/)
    assert.doesNotMatch(answer.text, /自动关联|已经发布|指定版本|仅同班/)
    assert.deepEqual(answer.sources, [])
  }
  for (const q of ['课表里没有教材，想在微信群发帖子，能关联课程吗？', '课表里没有教材，怎么给学校投稿？', '课表没教材，班里统一买哪个版本？'])
    assert.notEqual(ask(q, now).product?.title, '本机课表 · 课程讨论', q)
})
