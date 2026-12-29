/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import guide from '../cloudfunctions/communityApi/lib/campus-product-guide.json' with { type: 'json' }
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { productFollowUpKind } = await import('../src/pages/assistant/product-guide.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
const answer = createCampusTurnAnswerer([])
const now = new Date('2026-12-23T08:00:00+08:00')

async function dialogue(steps) {
  let previous
  for (const [question, id, text, destination] of steps) {
    const result = answer(question, now, previous)
    assert.equal(result.product?.topicId, id, question)
    assert.match(result.text, text, question)
    assert.ok(isCampusQuestion(question, previous), question)
    assert.equal(result.product.revision, guide.revision)
    const article = guide.topics.find(row => row.id === id)
    assert.equal(result.product.route, destination ?? article.route)
    if (previous?.productContext.topicId === id) {
      assert.ok(result.product.lastFollowUp, question)
      assert.equal(await askCampusAgent(() => assert.fail(question), question, previous), undefined)
      assert.ok(result.text.length < article.body.length, question)
    }
    previous = followUpContext(question, result)
  }
}

test('通知从材料检索到关注、修订和首页，卡片跳到当前步骤', async () => {
  await dialogue([
    ['只记得申报材料，比赛通知从哪里搜呀', 'student-affairs', /材料找通知/],
    ['找到那条了，没有截止日，加入近期的按钮呢？', 'student-affairs', /有截止日期才显示.*加入近期/],
    ['我关注的另一条改了内容，去哪儿看最新版本？', 'student-affairs', /我的消息.*系统.*查看修订/, '/pages/messages'],
    ['关注了好几条，首页能都放下吗？', 'student-affairs', /开启.*近期事务.*优先显示一条/, '/pages/index'],
  ])
})

test('新学期填哪些项、切回旧表以及首页跟随当前学期', async () => {
  await dialogue([
    ['旧表先留着，想开个新学期，从哪进去？', 'timetable-semester', /学期管理.*新建学期/],
    ['开课日期怎么选，还要填哪一项？', 'timetable-semester', /开课周一.*教学周数/],
    ['建好了，想看之前的那张，怎么切回去？', 'timetable-semester', /其他学期.*设为当前/],
    ['切回去首页会跟着变吗', 'timetable-semester', /首页跟着切换/],
  ])
})

test('同一个投票区分发邀请、成员回码、组织者收取和人数不足', async () => {
  await dialogue([
    ['开组会，怎么发投票让组员自己报时段？', 'common-availability', /邀同学填报.*发起和收票/],
    ['一份邀请让每个人都填行不行', 'common-availability', /每人单独.*下一份邀请/],
    ['接到邀请的同学，选完时间怎么交回给我？', 'common-availability', /确认并生成答复码.*交回发起人/],
    ['我收到码了，但汇总还没变？', 'common-availability', /收取答复.*已答人数.*时段汇总/],
  ])
})

test('活动发布者要一人一份邀请，收了两份也要核对还有没有人未答', async () => {
  await dialogue([
    ['写校园活动时想挑大家没课的一段时间，发布页哪里进去？', 'common-availability', /找时间和教室.*按课表找.*班组、日期和时长.*估算.*不会占用教室/],
    ['我们有四个人，一个邀请复制到群里都用行不？', 'common-availability', /每人单独.*下一份邀请/],
    ['才收回来两份就算全员了？', 'common-availability', /已答人数.*未答不能算能到.*三份.*汇总.*两人.*两份/],
  ])
})

test('从发起人改口为填表的成员，未答和过期都不能当可到', async () => {
  await dialogue([
    ['查共同空档，把邀请码发群里共用就行吗？', 'common-availability', /发起和收票.*下一份邀请/],
    ['等等，别人建的，我是被叫来填的，拿到他的码怎么选时间？', 'common-availability', /成员填报.*粘贴邀请码.*打开我的邀请.*选好时段.*生成答复码.*交回发起人/, '/pages/availability/index?mode=poll&role=member'],
    ['它说过期了还能填吗？', 'common-availability', /过期.*要新邀请/],
    ['那我先不回，系统会默认我都有空吗？', 'common-availability', /未答不能算能到/],
    ['那算了，我的收藏在哪看？', 'my-favorites', /我的收藏/],
  ])
})

test('收到的是答复码时直接进投票，不叫发起人填写成员邀请码', async () => {
  for (const q of ['我是约自习的，室友发回了答复码，我到哪儿填才算收到？', '共同空档里他们发回来的那串码，我作为发起人往哪贴？', '我拿到答复码以后，在哪填？']) {
    const result = answer(q, now)
    assert.equal(result.product?.route, '/pages/availability/index?mode=poll', q)
    assert.match(result.text, /共同空档.*发起和收票.*当前投票.*收答复.*粘贴答复码.*收取答复/)
    assert.doesNotMatch(result.text, /确认并生成答复码|打开我的邀请/)
    assert.ok(isCampusQuestion(q))
  }
  const context = { topicId: 'common-availability', revision: guide.revision }
  for (const q of ['社团招新邀请码能发群里都用吗？', '任务申请不回复就默认接下吗？', '我拒绝了腾讯会议邀请，还能填时间吗？', '班委选举收了两票就能算全员吗？'])
    assert.equal(productFollowUpKind(q, context), undefined, q)
  assert.equal(answer('在选课系统收到答复码，往哪贴？', now).product, undefined)
})

test('投票只说收到一串码先分角色，未填报和已收到部分答复有不同提示', async () => {
  await dialogue([
    ['查共同空档怎么用？', 'common-availability', /按课表找/],
    ['收到了一串码，往哪贴？', 'common-availability', /邀请码还是答复码.*成员填报.*发起人.*收答复/],
    ['大家能用同一张邀请吗？', 'common-availability', /每人单独发一份/],
    ['已有两个同学回复了，怎么还没显示汇总？', 'common-availability', /三份答复.*两人.*两份/],
    ['要是同学没回覆，能算他也有空吗？', 'common-availability', /未答不能算能到/],
  ])
  assert.match(answer('同学不填共同空档投票能算有空么？', now).text, /未答不能算能到/)
  const poll = followUpContext('查共同空档', answer('查共同空档', now))
  const q = '同学没答复默认有空吗？'
  const result = answer(q, now, poll)
  assert.equal(result.boundary, true)
  assert.match(result.text, /不能查看别人的空闲时间.*未答不能算能到/)
  for (const other of [answer(q, now), answer('帮我看室友有没有空？', now, poll)]) {
    assert.equal(other.product, undefined)
    assert.equal(other.boundary, true)
  }
})

test('先是申请人，改口做发布者后仍要等对方确认再分享', async () => {
  await dialogue([
    ['看到有人发的搬东西任务，想报名该点哪？', 'community-help', /我想接.*提交申请/],
    ['我提交申请就能开始干了么？', 'community-help', /等发布者.*邀请接下.*确认接下/],
    ['换成我自己发的，选了报名的同学以后点哪个？', 'community-help', /发布者.*邀请接下.*对方.*确认接下/],
    ['对方还没确认，能先给他定向分享交接信息吗？', 'community-help', /双方确认后.*主动分享.*公开帖/],
  ])
})

test('捡到者改口是失主，再问私密范围和已找回的原帖', async () => {
  await dialogue([
    ['发失物时，捡到东西类型怎么选？', 'community-help', /发布 → 失物.*我捡到了.*特征/, '/pages/publish'],
    ['我是自己丢的背包，要选哪个类型？', 'community-help', /我在寻找/, '/pages/publish'],
    ['私密回复路过的同学能看到么？', 'my-messages', /双方查看.*举报.*管理员/],
    ['我的包找回来了，要谁改帖子状态？', 'community-help', /发帖人.*标记已找回/],
  ])
})

test('首页区块隐藏和还原都要保存，不承诺多端同步', async () => {
  await dialogue([
    ['首页整个板块想往上挪一格，怎么动？', 'home-layout', /首页区块.*上移/],
    ['如果只想隐藏近期事务呢', 'home-layout', /关闭.*近期事务.*开关.*保存首页/],
    ['恢复原来的布局以后，还要按保存吗', 'home-layout', /恢复默认布局.*再保存/],
    ['我改完换手机，排列会自动同步吗', 'home-layout', /本机生效.*不会自动同步/],
  ])
})

test('资料反馈未送达、等待回复和查看普通互动使用各自入口', async () => {
  await dialogue([
    ['公交站条目有变，怎么只告诉维护者？', 'material-feedback', /校园服务.*私密提交给维护者/, '/pages/services/index'],
    ['页面说未接通，这次能收到吗？', 'material-feedback', /未接通.*不能送达/],
    ['还有一条等待维护者处理的，就是回了吗？', 'material-feedback', /还没回复.*处理结果/],
    ['换个问题，评论通知在消息里选哪个分类', 'my-messages', /互动.*评论/],
  ])
})

test('想告知维护者时间调整时先选原资料，改口报看图故障则走意见反馈', async () => {
  await dialogue([
    ['窗口贴出新的办公时间，怎么告诉管资料的人？', 'material-feedback', /查校园.*资料详情.*私密提交给维护者.*未接通时不能送达/, '/pages/assistant/query'],
    ['时间是对的，是照片点开就白屏，去哪报故障？', 'product-feedback', /意见反馈.*写反馈.*使用故障.*截图/],
    ['按键上是保存到本机，对方能看见吗？', 'product-feedback', /维护者收不到/],
    ['等共享收件箱恢复我再交，去哪看处理结果？', 'product-feedback', /共享收件箱.*提交反馈.*我的反馈/],
    ['之前提交的资料纠错在哪里看回复？', 'material-feedback', /我的资料纠错.*已记录处理结果/],
  ])
  assert.equal(answer('图片上的营业时间不对，怎么纠错？', now).product?.topicId, 'material-feedback')
  assert.equal(answer('介绍没错，点开图一片空白，去哪报？', now).product?.topicId, 'product-feedback')
  assert.equal(answer('店铺营业时间改了，想投稿更新资料从哪里发？', now).product?.topicId, 'material-proposal')
  for (const q of ['资料维护者贴出的新营业时间，能告诉我几点开门吗？', '营业时间有调整，我想告诉室友', '报到的照片打不开了，在哪里重新提交？', '学习通里的照片一直白屏，怎么报故障？'])
    assert.equal(answer(q, now).product, undefined, q)
})

test('意见反馈查进度只继承本单，其他业务在本机保存或提交时不串单', async () => {
  const question = '小程序使用故障从哪儿报？'
  const previous = followUpContext(question, answer(question, now))
  const progress = '共享收件箱接通以后再提交，我自己在哪查进度？'
  const result = answer(progress, now, previous)
  assert.equal(result.product?.route, '/pages/feedback/index')
  assert.match(result.text, /提交反馈.*我的反馈/)
  assert.doesNotMatch(result.text, /已(经)?提交|已送达|自动提交|我的资料纠错/)
  assert.equal(await askCampusAgent(() => assert.fail('反馈进度应由本机手册指引'), progress, previous), undefined)
  const sent = answer('刚才提交成功了，去哪里看回复？', now, previous)
  assert.match(sent.text, /我的反馈/)
  assert.doesNotMatch(sent.text, /再点|重新提交/)
  assert.match(answer('显示只存本机，能等到维护者回复吗？', now, previous).text, /维护者收不到/)
  for (const q of ['校园墙发帖保存到本机，其他人能看到吗？', '我提交的投稿在哪查进度？', '奖学金申请提交后去哪看结果？', '学习通上传提交的图片，哪里看处理结果？', '提交的校园资料更新在哪看进度？'])
    assert.notEqual(answer(q, now, previous).product?.topicId, 'product-feedback', q)
  for (const q of ['我能查室友提交的反馈进度吗？', '昨天营业时间调整怎么向店家反馈？']) {
    assert.equal(answer(q, now, previous).product, undefined, q)
    assert.equal(await askCampusAgent(() => assert.fail(q), q, previous), undefined)
  }
})

test('推荐公开课后区分草稿、审核备注、待审撤回和退回重投', async () => {
  await dialogue([
    ['有个公开网课想推荐给同学，投稿选哪类？', 'material-proposal', /投稿开放时.*我的投稿.*新投稿.*学习资源/],
    ['点完那个整理成草稿，审核的人现在就能看见了吗？', 'material-proposal', /只生成草稿.*还没送审.*来源链接.*提交推荐/],
    ['备注里给审核人写的说明，普通同学也会看到吗？', 'material-proposal', /备注仅审核者可见.*公开简介.*私人信息/],
    ['已经是待审核了，发现链接放错了，怎么先把这份撤回来？', 'material-proposal', /我的投稿.*待审稿.*撤回投稿.*确认.*结束审核/],
    ['另一份已经退回，我修改后重投照片也会跟来吗？', 'material-proposal', /退回原因.*修改后重投.*只带回文字.*另存.*照片/],
  ])
})

test('单问投稿的待审与退回状态，按实际按钮带路，不代提交或撤回', async () => {
  for (const [q, match, avoid] of [
    ['整理成投稿草稿后怎么知道老师收到没？', /还没送审.*我的投稿.*本机演示.*不会送达学校/, /已送达|已经提交/],
    ['我的投稿显示已退回，怎么再投？', /我的投稿.*退回原因.*只带回文字.*另存.*照片/, /撤回投稿/],
    ['投稿还在待审核，贴错了链接能撤吗？', /我的投稿.*撤回投稿.*确认.*结束审核/, /已撤回|修改后重投/],
  ]) {
    const result = answer(q, now)
    assert.equal(result.product?.topicId, 'material-proposal', q)
    assert.match(result.text, match, q)
    assert.doesNotMatch(result.text, avoid, q)
    assert.equal(await askCampusAgent(() => assert.fail(q), q), undefined)
  }
  const stale = { question: '', sourceIds: [], productContext: { topicId: 'material-proposal', revision: guide.revision - 1 } }
  assert.match(answer('待审的怎么撤回来？', now, stale).text, /手册已更新/)
  for (const q of ['我帮别人投稿，怎么提交？', '替他人投稿的备注能公开吗？', '室友投稿的备注给我看一下', '学校网页的投稿备注谁能看？'])
    assert.notEqual(answer(q, now).product?.topicId, 'material-proposal', q)
  const submitted = answer('点过整理成投稿草稿，又提交了，审核人看到了吗？', now)
  assert.doesNotMatch(submitted.text, /还没送审|审核人已看到/)
})

test('动效关掉后可以再打开，普通资料搜索要换入口', async () => {
  await dialogue([
    ['我点进了助手小窗，想让它保持静止，怎么调？', 'assistant-motion', /助手动作.*使用动效/],
    ['以后还想让它重新动起来怎么办', 'assistant-motion', /^在右上角.*助手动作.*打开「使用动效」/],
    ['先不聊天，想自己看资料原文', 'campus-search', /查校园.*原文/],
  ])
})

test('另起话题和他人记录不能沿用步骤，旧版手册不接续', () => {
  for (const [id, q] of [
    ['student-affairs', '下周竞赛的报名截止时间是哪天？'],
    ['student-affairs', '图书馆改了开门时间，去哪里看？'],
    ['timetable-semester', '我们班开课那天是星期几？'],
    ['timetable-semester', '怎么改首页的工具布局？'],
    ['community-help', '我的助学申请交了，可以直接去取补助吗'],
    ['community-help', '选好申请人能查他的联系方式吗？'],
    ['community-help', '我想选报名参加社团的同学'],
    ['common-availability', '收到腾讯会议邀请后选完时间要交给谁？'],
    ['home-layout', '另一台手机能同步我的课表吗'],
    ['home-layout', '手机恢复出厂设置会删除文件吗？'],
    ['assistant-motion', '下次运动会上什么时候开幕？'],
    ['material-feedback', '微信没接通电话，可以回拨吗？'],
    ['material-feedback', '宽带没接通，能收到消息吗？'],
    ['assistant-motion', '公交重新动起来，几点能到？'],
    ['assistant-motion', '如何恢复动画课的开课安排？'],
    ['home-layout', '换另一台手机，课表里课程的位置也会跟着变吗？'],
    ['home-layout', '我想关掉近期事务的微信推送'],
    ['home-layout', '刚才删掉的是论文布局，怎么恢复保存？'],
    ['student-affairs', '已关注的公众号有更新，在哪里看？'],
    ['student-affairs', '开门时间通知改了，去哪里看新版安排？'],
    ['timetable-semester', '手机想切回旧的界面，怎么切回？'],
    ['timetable-semester', '报名需要填开课日期吗？'],
    ['common-availability', '同学生日邀请能一份共用吗？'],
    ['common-availability', '网课选完时间交给谁？'],
    ['common-availability', '今天选修报名统计没更新，还能报名吗？'],
    ['community-help', '提交申请就能领学生证了么？'],
    ['material-proposal', '任务申请备注普通同学能看吗？'],
    ['material-proposal', '我的店铺评价待审核，怎么撤回？'],
    ['material-proposal', '帮我撤回室友的待审稿'],
    ['material-proposal', '校园墙发帖草稿整理好了，别人能看见吗？'],
    ['material-proposal', '我的请假申请退回了，重投能带上照片吗？'],
    ['material-proposal', '公众号备注是谁能看到？'],
    ['material-proposal', '给我看一下室友投稿的备注'],
    ['material-proposal', '学校网页的待审核投稿怎么撤回？'],
  ]) {
    assert.equal(productFollowUpKind(q, { topicId: id, revision: guide.revision }), undefined, q)
  }
  const stale = { question: '', sourceIds: [], productContext: { topicId: 'home-layout', revision: guide.revision - 1 } }
  assert.match(answer('要把近期事务隐藏呢？', now, stale).text, /手册已更新/)
})
