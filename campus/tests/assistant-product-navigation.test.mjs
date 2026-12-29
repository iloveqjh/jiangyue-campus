/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const answer = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
const now = new Date('2026-12-23T08:00:00+08:00')

function checkGuide(q, id, expected) {
  const result = answer(q, now)
  assert.equal(result.product?.topicId, id, q)
  assert.match(result.text, expected, q)
  assert.equal(isCampusQuestion(q), true, q)
  assert.deepEqual(result.sources, [])
  return result
}

test('校历、免开社区和复习资料的入口与查个人记录分开', () => {
  const day = checkGuide('我在校历点完日期，怎么去看我自己的本机课表？', 'calendar', /当天课表.*查看本机旧课表/)
  assert.equal(day.product.route, '/pages/calendar/index')
  assert.equal(day.openAcademic, undefined)
  checkGuide('不加入社区，可以先看本机课表和校历吗', 'getting-started', /本机课表、校历.*无需开通社区.*教务未开放.*我的课表.*校历/)
  checkGuide('首页没有校历了，从哪进去翻下个月再回今天呀', 'calendar', /放大镜.*下个月.*日期.*回到今天/)
  checkGuide('看着本机课表的课程，不回首页能直接找复习材料吗', 'learning-resources', /本机课表.*课程详情.*学习资源/)
  for (const q of ['校历选好日期后帮我查室友的本机课表', '选了日期，帮我列出自己的课表', '不加入社区就能查同学的课表吗', '没开通社区，看导师本机课表也可以吗？', '校历选完日期，哪里能看他本机课表？']) {
    const result = answer(q, now)
    assert.equal(result.product, undefined, q)
    assert.equal(result.academicKind, 'timetable', q)
  }
})

test('把课表里的单次撤销、新学期和未选专业的录课分到不同步骤', () => {
  checkGuide('老师临时说照常，我本机课表停过一次的那节课要怎样还原？', 'timetable-occurrence', /原周.*查看变更.*撤销本次调整.*确认撤销/)
  checkGuide('旧学期临时调的课会在建新学期时清空吗', 'timetable-semester', /新表为空.*旧学期.*调整.*保留/)
  checkGuide('打算留下老表，在哪儿开新的学期？', 'timetable-semester', /课表设置.*学期管理.*新建学期/)
  checkGuide('专业没选好，能先单独排一门选修吗？', 'timetable', /先创建空课表.*添加个人课程.*保存课程/)
})

test('首页卡片能隐藏，常用工具和更多保留，单件日程可回原列表', () => {
  checkGuide('首页最右边的工具，能不能挪到第一格，不拖呢？', 'home-layout', /编辑首页.*选中要移动的工具.*目标位置.*保存首页/)
  checkGuide('常用工具删光了，「更多」能一起藏起来吗？', 'home-layout', /更多」始终保留.*常用工具」区块始终显示/)
  checkGuide('要把首页的一整块往下搬，在哪里调？', 'home-layout', /编辑首页.*首页区块.*下移.*保存首页/)
  checkGuide('最近要做只有一条，其他日程被删掉了吗', 'personal-agenda', /一条未完成.*我的日程/)
  checkGuide('我的日程明明存了好几件，最近要做另外两件怎么没了？', 'personal-agenda', /一条未完成.*我的日程/)
  checkGuide('我在江粤里点亮了，老师点名算我出勤了么？', 'daily-checkin', /本机.*不能代替上课考勤/)
})

test('指定重复日程的首日和时间，始终由本人核对后保存', () => {
  for (const [time, expected] of [['星期四晚八点半', /星期四.*20:30/], ['周六上午九点', /周六.*09:00/], ['周一14:15', /周一.*14:15/]]) {
    const result = checkGuide(`新建日程想设${time}，每周一次，选不了钟点咋填？`, 'personal-agenda', /关掉「全天」.*开始时间.*每周重复.*保存事项/s)
    assert.match(result.text, expected)
    assert.doesNotMatch(result.text, /已(?:创建|保存|安排)/)
  }
  const conflicting = answer('日程想设周一晚上七点或周五上午十点，怎么加？', now)
  assert.doesNotMatch(conflicting.text, /\d\d:\d\d/)
})

test('浮窗草稿、静态显示、检索原文和校外目录互不替换', () => {
  const draft = checkGuide('助手小窗有草稿，如何到大窗口接着输入？', 'assistant-search', /展开对话.*草稿/)
  assert.doesNotMatch(draft.text, /点「发送」/)
  checkGuide('我只想让小粤别动，小窗开着能调吗', 'assistant-motion', /展开对话.*助手动作.*使用动效/)
  const preview = checkGuide('在助手动作按了查资料，为什么没有搜索结果呀？', 'assistant-motion', /只用于预览.*不会发起查询.*助手.*查校园/)
  assert.doesNotMatch(preview.text, /关掉/)
  assert.equal(preview.product.route, '/pages/assistant/query')
  checkGuide('不想聊天，想自己翻校园资料原文怎么办', 'campus-search', /放大镜.*查校园.*校园搜索/)
  checkGuide('查校园搜出了几个同名条目，怎么分？', 'campus-search', /名称和分类.*原文/)
  const nearby = checkGuide('校园服务找不到校外去处的回程说明，该去哪看', 'nearby-places', /查校园.*江粤周边.*已登记.*返程/)
  assert.equal(nearby.product.route, '/pages/nearby/index')
})

test('学生接着写浮窗草稿与要求助手续写作业分开', () => {
  checkGuide('小粤小窗那段还没发送，怎么去大窗口继续写？', 'assistant-search', /展开对话.*草稿/)
  assert.equal(answer('小粤，帮我续写一篇工作报告。', now).boundary, true)
})

test('资料自查和修订请求不代表办事成功，也不重述公交资料', () => {
  checkGuide('学生事务的材料都打上勾了，是已经提交申请了吗？', 'student-affairs', /勾选.*自查.*实际提交/)
  checkGuide('只记得材料名称，办事通知能在哪里搜？', 'student-affairs', /学生事务.*材料找通知/)
  const correction = checkGuide('907 公交站资料变了，我想单独告诉整理资料的人，怎么报？', 'material-feedback', /资料详情.*私密提交给维护者.*未接通时不能送达/)
  assert.equal(correction.product.route, '/pages/services/index')
  assert.match(correction.product.title, /校园服务/)
  assert.match(correction.text, /校园服务.*资料详情/)
  const receipt = checkGuide('之前报的公交站资料有误，在哪里看维护者的回复？', 'material-feedback', /我的资料纠错.*已记录处理结果/)
  assert.equal(receipt.product.route, '/pages/materials/feedback')
  const unspecified = checkGuide('资料变了，怎么私下反馈给维护者？', 'material-feedback', /查校园.*资料详情/)
  assert.equal(unspecified.product.route, '/pages/assistant/query')
})

test('仅说明班组排课范围与时间投票的入口，不代取私人课表', () => {
  checkGuide('按班组查共同空档，算上大家自己加的课了吗？', 'common-availability', /按排课估算.*不会读取同学的私人课表/)
  checkGuide('想让大伙自己填哪段时间可以来，在哪里发起投票？', 'common-availability', /查共同空档.*邀同学填报.*发起和收票/s)
})

test('消息、收藏和社区的状态提示不表示平台代办或微信送达', () => {
  checkGuide('就进去看了一眼消息，红点为什么消失了？', 'my-messages', /已有的未读.*已读.*消息仍留/)
  checkGuide('站内有通知了，微信那条就肯定发到手机了吗？', 'my-messages', /站内通知不保证微信推送/)
  checkGuide('我的收藏里那条帖子不可访问，是自己取消了？', 'my-favorites', /不可访问.*可能.*取消/)
  const access = checkGuide('显示本机社区身份可用，就算接入共享社区了吗？', 'community-access', /云端社区已开通.*本机社区身份可用.*本机体验/)
  assert.doesNotMatch(access.text, /删除本人/)
  for (const state of [access, answer('页面写着云端社区已开通，代表共享了吗？', now)]) {
    assert.equal(state.product.title, '数据与隐私 · 核对社区身份')
    assert.equal(state.product.route, '/pages/profile/data')
    assert.equal(state.product.isTab, false)
  }
  const opening = answer('怎么开通社区？', now)
  assert.match(opening.product.title, /怎么开通/)
  assert.match(opening.text, /查看并开通社区.*同意并开通社区/)
  const privacy = answer('显示本机社区身份可用，在数据与隐私里删除本机社区数据会影响课表吗？', now)
  assert.deepEqual(privacy.product, opening.product)
  assert.match(privacy.text, /删除本人本机社区数据.*课表.*保留.*不可撤销/)
  checkGuide('接任务让我先垫钱，平台会帮忙托管吗？', 'community-help', /代垫.*不提供支付或担保/)
})

test('要求挪课或移除但没有对象时先澄清，不凭空给出完成回执', async () => {
  for (const [q, more] of [
    ['周五那个帮我往后调一节', /哪一?门课.*哪一?次/],
    ['之前加进去的那个，帮我去掉吧', /哪个页面.*哪一项/],
  ]) {
    const result = answer(q, now)
    assert.match(result.text, more)
    assert.equal(result.product, undefined)
    assert.deepEqual(result.sources, [])
    assert.equal(isCampusQuestion(q), true)
    assert.equal(await askCampusAgent(() => assert.fail('不应请求远端确认'), q), undefined)
  }
})

test('相近的事实、外部平台、他人记录和跨主题问题不能自动选手册', () => {
  for (const q of [
    '老师下学期选修课的教室改哪里了？',
    '校历上说的补课是哪一天？',
    '下学期开课那天是星期几？',
    '周五四级冲刺班选修课几点结束？',
    '帮我查同学的本机课表，再看看能不能开个新学期',
    '辅导员已经收到我的奖学金申请了吗？',
    '学校奖学金通知到底要准备哪些材料？',
    '想在微信公众号首页挪动工具怎么弄？',
    '微信首页的工具靠后，可以挪到第一格吗？',
    '投票想让同学填有空的时间，用腾讯文档可以吗？',
    '我交的奖学金申请材料打勾了，辅导员收到吗？',
    '失物找回来了，银行的卡怎么改状态？',
    '我身份证信息有变，资料更新后怎么反馈？',
    '粉丝站内信一定会保存在微信里吗？',
    '这个课程的原资料有误，老师让我把论文私密反馈给他',
    '操作系统任务管理器里怎样把程序移除？',
    '我用学习通打卡怎么算出勤？',
    '我打算在班群给班委选举发个投票，怎么操作？',
    '班会要选班委，怎么在微信里问大家投票时间？',
    '9月低保资料过期了该从哪里报？',
    '中午那顿比早上晚，开始的时间呢？',
    '我知道一个校外去处，返校应该在哪里坐公交？',
    '想看别人的收藏，内容不可访问能绕过去吗？',
    '想在江粤设置微信推送提醒到手机',
    '学校有垫钱帮忙的资助政策吗？',
    '怎么去车站，顺便说说首页区块怎么移动？',
  ]) {
    assert.equal(answer(q, now).product, undefined, q)
  }
  for (const q of ['打印店能不能把这个图案去掉？那条横线', '周三那个帮我把论文摘要同一节往后调一行好吗？'])
    assert.doesNotMatch(answer(q, now).text, /哪个页面|哪门课/, q)
})
