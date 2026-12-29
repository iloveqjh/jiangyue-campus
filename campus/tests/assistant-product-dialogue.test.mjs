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
  ]) {
    assert.equal(productFollowUpKind(q, { topicId: id, revision: guide.revision }), undefined, q)
  }
  const stale = { question: '', sourceIds: [], productContext: { topicId: 'home-layout', revision: guide.revision - 1 } }
  assert.match(answer('要把近期事务隐藏呢？', now, stale).text, /手册已更新/)
})
