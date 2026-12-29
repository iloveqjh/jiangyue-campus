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

test('已报的资料错误查回执，已关注通知的修订去消息页', () => {
  const receipt = checkGuide('我上次报过一个地点资料有错，到哪儿翻维护者的回复？', 'material-feedback', /我的资料纠错.*查回执.*已记录处理结果/)
  assert.equal(receipt.product.route, '/pages/materials/feedback')
  assert.doesNotMatch(receipt.text, /私密提交|写反馈/)
  const update = checkGuide('关注的比赛通知有改动，江粤里怎么找到改了什么？', 'student-affairs', /我的消息.*系统.*已关注事务有更新.*查看修订/)
  assert.equal(update.product.route, '/pages/messages')
  checkGuide('之前给维护者报错的资料，处理结果在哪里？', 'material-feedback', /等待维护者处理.*还没回复/)
  checkGuide('我加入近期的学生事务有更新，去哪看新版？', 'student-affairs', /我的消息.*查看修订/)
  assert.notEqual(answer('我刚关注的学生事务改了，怎么取消关注？', now).product?.route, '/pages/messages')
  assert.notEqual(answer('我发了意见反馈，不是资料纠错，维护者回复在哪？', now).product?.topicId, 'material-feedback')
  for (const q of ['我关注的微信公众号通知改了，怎么查看？', '我关注的比赛通知改过了，报名截止是哪天？', '申请资料有错，在哪请老师改？', '我自己写的论文资料有错，怎么查导师的回复？'])
    assert.doesNotMatch(answer(q, now).text, /查看修订|我的资料纠错/, q)
})

test('捡到物品归还和本人寻物找回，给出原帖上实际可选的状态', () => {
  const returned = checkGuide('我发的招领还显示处理中，已经还给失主了，怎么结束？', 'community-help', /发帖人.*处理中的原帖.*「···」.*标记已归还.*确认/)
  assert.doesNotMatch(returned.text, /标记已找回|删除/)
  const found = checkGuide('我那条寻物帖东西找到了，怎么让大家知道不用再找了？', 'community-help', /发帖人.*标记已找回.*确认/)
  assert.doesNotMatch(found.text, /标记已归还|删除/)
  checkGuide('捡到的东西已经交还了，原帖怎么改状态？', 'community-help', /标记已归还.*公开.*本机/)
  checkGuide('我的寻物帖怎么标记已找回？', 'community-help', /标记已找回.*公开.*本机/)
  for (const q of ['我学生证找回了该怎么撤销挂失？', '别人的招领帖怎么改成已归还？', '室友的招领帖怎么标记已归还？', '失物招领处现在还开吗？'])
    assert.doesNotMatch(answer(q, now).text, /标记已归还|标记已找回/, q)
})

test('只取消本人评价的墙上分享，提醒撤回评价会影响两个位置', () => {
  const result = checkGuide('我自己的店铺评价只想从校园墙撤下，门店那边还想留着，选哪个？', 'shop-reviews', /开放时.*我的评价.*查看门店.*取消墙上分享.*门店讨论保留.*撤回评价.*都停止展示/)
  assert.equal(result.product.route, '/pages/profile')
  checkGuide('自己那条评价不想分享到墙上了，如何取消？', 'shop-reviews', /取消墙上分享.*门店讨论保留/)
  for (const q of ['如何把同学的店铺评价从校园墙上删掉？', '我想撤掉点评网站的店铺评价，怎么留在别的平台？'])
    assert.notEqual(answer(q, now).product?.topicId, 'shop-reviews', q)
})

test('恢复回收站中的帖子从我的进入，取消自己的收藏保留原帖', () => {
  const restored = checkGuide('自己那条校园帖刚移到回收站，想救回来该点哪', 'publishing-messages', /立即恢复.*我的.*更多入口.*我的回收站.*期限内.*恢复.*确认.*永久删除/)
  assert.equal(restored.product.route, '/pages/profile')
  assert.doesNotMatch(restored.text, /发布到校园|草稿|已恢复/)
  for (const q of ['想把一条帖子从我的收藏里拿掉，不影响原帖，咋操作', '我的收藏中有条校园帖，怎么移除？', '别人发的帖子我收藏了，想取消收藏会影响原帖吗？']) {
    const remove = checkGuide(q, 'my-favorites', /我的收藏.*已收藏.*只移除自己的收藏.*不删原帖/)
    assert.equal(remove.product.route, '/pages/profile')
    assert.doesNotMatch(remove.text, /回收站|永久删除/)
  }
  for (const q of ['微信里的回收站怎么恢复帖子？', '怎么恢复室友放进回收站的帖子？', '室友的收藏夹怎么移除一条校园帖？'])
    assert.doesNotMatch(answer(q, now).text, /我的回收站|只移除自己的收藏/, q)
})

test('校园服务地点首次报错先选资料，查已报记录和报使用故障各走原入口', () => {
  const report = checkGuide('校园服务里写的地点不对，我不想在下面公开说，怎么私下报错？', 'material-feedback', /资料详情.*信息有误.*私密提交给维护者.*未接通时不能送达/)
  assert.equal(report.product.route, '/pages/services/index')
  assert.doesNotMatch(report.text, /查回执|我的资料纠错/)
  const receipt = checkGuide('给校园服务报过错，怎么查看处理结果？', 'material-feedback', /我的资料纠错.*处理结果/)
  assert.equal(receipt.product.route, '/pages/materials/feedback')
  const bug = checkGuide('小程序页面点不动，怎么报故障带截图？', 'product-feedback', /使用故障.*最多三张/)
  assert.equal(bug.product.route, '/pages/feedback/index')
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
  assert.deepEqual(privacy.product, { ...opening.product, title: '数据与隐私 · 清理前核对' })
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

test('校历已选好一天时指向下方来源，学业信息和当天课表仍分别核对', () => {
  for (const q of ['校历里日期选好了，这天有啥安排、在哪看来源？', '在校历点了另一个月的日子，去哪找当天的活动？']) {
    const detail = checkGuide(q, 'calendar', /下看.*所选日期.*安排和来源.*今天.*暂无已收录.*通知/)
    assert.equal(detail.product.route, '/pages/calendar/index')
    assert.doesNotMatch(detail.text, /我的日程|添加事项/)
  }
  assert.match(answer('校历点了日期，想看当天的课怎么找', now).text, /当天课表/)
  assert.equal(answer('校历点了日期，哪里看室友的考试安排', now).academicKind, 'exams')
})

test('课表分组可以先看差异，不能替学生判断，待同步时直达本机手填课', async () => {
  const first = '选本机课表时专业分成两个组，能先对照课程再选吗？'
  const preview = checkGuide(first, 'timetable', /点组名.*预览.*返回对照.*不保存.*班级通知.*使用/)
  const context = { question: first, sourceIds: [], productContext: preview.product }
  const noCloud = () => assert.fail('分组归属与本机课表操作应留在本机')
  for (const question of ['我该选哪组', '室友说差别不大，你知道我属于哪个组吗']) {
    const reply = answer(question, now, context)
    assert.equal(isCampusQuestion(question, context), true)
    assert.match(reply.text, /无法判断你属于哪一组。按班级通知/)
    assert.equal(reply.product?.topicId, 'timetable')
    assert.equal(await askCampusAgent(noCloud, question, context), undefined)
    const stale = { ...context, productContext: { ...preview.product, revision: preview.product.revision - 1 } }
    assert.match(answer(question, now, stale).text, /手册已更新/)
  }
  for (const question of ['本人排课显示待同步，想看自己填的旧表点哪里？', '我的课表还没同步，手填的课哪里找']) {
    const reply = checkGuide(question, 'timetable', /手填课.*本机.*待同步.*查看本机旧课表/)
    assert.equal(reply.openAcademic, undefined)
    assert.equal(reply.product.route, '/pages/timetable/index?source=legacy')
    assert.equal(await askCampusAgent(noCloud, question, context), undefined)
  }
  for (const question of ['小组作业分两组，我属于哪个组', '报名比赛我属于哪组', '帮我看看同学的课表分组', '室友的课表待同步，怎么查她的旧表', '我想导出待同步前手填的课表']) {
    const reply = answer(question, now, context)
    assert.equal(reply.product, undefined, question)
  }
})

test('手填单双周课程回本机编辑，保留个人教务查询和学期切换的原入口', () => {
  for (const question of ['我自己的课表如何加一门只上单周的课', '本机课表里怎么手动录一门双周课']) {
    const reply = checkGuide(question, 'timetable', /添加个人课程.*星期.*节次.*教学周.*单周.*双周.*保存课程/)
    assert.equal(reply.product.route, '/pages/timetable/index?source=legacy')
    assert.equal(reply.openAcademic, undefined)
  }
  assert.equal(answer('查我这学期课表里双周的课', now).academicKind, 'timetable')
  assert.equal(answer('我的旧课表怎么切回原学期', now).product?.topicId, 'timetable-semester')
})

test('校历日期的出处、当天课程和手动加课分别定位，不把选组当作查询本人归属', () => {
  const day = checkGuide('在校历选了日期，哪儿看来源', 'calendar', /所选日期.*安排和来源/)
  const previous = { question: '校历日期的来源', sourceIds: [], productContext: day.product }
  assert.match(answer('选好以后在哪里看出处', now, previous).text, /所选日期.*安排和来源/)
  assert.match(answer('校历上选了日期我去哪儿查当天的课程安排', now).text, /当天课表/)
  const manual = checkGuide('我想往自己的课表手动加门选修课，去哪里点', 'timetable', /添加个人课程.*星期.*节次.*保存课程/)
  const table = { question: '如何加自己的课程', sourceIds: [], productContext: manual.product }
  const parity = answer('我想选双周在哪点', now, table)
  assert.match(parity.text, /添加个人课程.*单周.*双周.*保存课程/)
  assert.equal(parity.product?.route, '/pages/timetable/index?source=legacy')
  assert.equal(answer('双周第一节上什么课？', now, table).product, undefined)
  checkGuide('选专业时两个分组看上去一样，直接帮我选一组吧', 'timetable', /无法判断你属于哪一组。按班级通知/)
  for (const q of ['同学的课表有哪些手动加的课，帮我查一下', '我的成绩待同步，帮我查手填的旧表', '专业分组能批量导入吗', '我手填了课表，今天要上什么课']) {
    assert.equal(answer(q, now).product, undefined, q)
  }
})
