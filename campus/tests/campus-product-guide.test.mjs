import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import { createApi } from '../cloudfunctions/communityApi/lib/api.js'
import guide from '../cloudfunctions/communityApi/lib/campus-product-guide.json' with { type: 'json' }
import { memoryDb } from '../cloudfunctions/communityApi/test-support/memory-db.js'
import corpus from '../scripts/data/product-intent-synthetic.json' with { type: 'json' }
import pages from '../src/pages.json' with { type: 'json' }
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { askCampusAgent, resolveAgentReply } = await import('../src/pages/assistant/agent.ts')
const { clearlyAsksProductUI, mayConsultProductGuide, productTopicFor, suggestedProductTopicFor } = await import('../src/pages/assistant/product-guide.ts')
const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const { campusAssistantPage, campusQueryPage } = await import('../src/stores/home-preferences.ts')
const answer = createCampusTurnAnswerer([])

test('问楼栋、楼层时，资料缺失不能用相似的操作手册代答', () => {
  const when = new Date('2026-12-01T10:00:00+08:00')
  for (const q of ['新生想去校医室，具体在哪栋几楼呀？', '新生想去操场，具体在哪栋楼？', '外语系办公室在几层？']) {
    const reply = answer(q, when)
    assert.equal(reply.product, undefined, q)
    assert.deepEqual(reply.sources, [], q)
    assert.match(reply.text, /不能确认.*楼栋.*楼层/, q)
  }
  assert.equal(answer('明天要去一教三楼开会，我在江粤校园怎么加日程？', when).product?.topicId, 'personal-agenda')
})

test('向图书馆问路，资料没有位置时不拿开放时间代答', () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const when = new Date('2026-12-01T10:00:00+08:00')
  const reply = ask('新生想去图书馆，具体怎么走呀？', when)
  assert.equal(reply.sources[0]?.sourceId, 'material_initial_campus-library')
  assert.match(reply.text, /没有写明具体位置/)
  assert.match(ask('图书馆几点开门？', when).text, /\d{1,2}[:：]\d\d/)
})

test('students can name a control or describe an earlier action to find its destination', () => {
  const when = new Date('2026-12-01T10:00:00+08:00')
  for (const [question, id] of [
    ['你在这个小程序里能帮我做什么？', 'getting-started'],
    ['昨天在校园墙给帖子加了星标，今天上哪找？', 'my-favorites'],
    ['有人评论了我发的帖子，从哪里看？', 'my-messages'],
    ['我准备手动编一张课程表，第一步按哪里？', 'timetable'],
    ['我的消息', 'my-messages'],
    ['设置课表', 'timetable'],
  ]) {
    assert.equal(answer(question, when).product?.topicId, id, question)
  }
  for (const question of ['老师回我邮件了，去哪看？', '我给帖子打了星星，去哪里看补考资格？', '我给帖子打了星标，顺便问公交几点开？']) {
    assert.equal(productTopicFor(question), undefined, question)
  }
})

test('手册区分放大镜资料查询与悬浮助手对话，并把助手帮助指向对话页', () => {
  const result = answer('校园助手怎么用？', new Date())
  assert.equal(campusQueryPage, '/pages/assistant/query')
  assert.equal(campusAssistantPage, '/pages/assistant/index')
  assert.equal(result.product.route, campusAssistantPage)
  assert.match(result.text, /放大镜进入「查校园」.*907.*校园公交 · 907路.*本机.*原文/s)
  assert.match(result.text, /悬浮助手.*「发送」就地看本地答复.*「展开对话」.*草稿和对话/s)
  assert.doesNotMatch(result.text, /「打开对话」|「发送」进入对话/)
  assert.match(result.text, /默认用本地问答.*云端试点开放时.*对话页选择「DeepSeek 助手」/s)
  assert.doesNotMatch(result.text, /同一个校园查询页|助手设置|使用 DeepSeek 回答/)
})

test('本机问法分别落签到、动作、空档、日程和课表的具体操作，明确可见范围', () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  for (const [topic, expected, questions] of [
    ['daily-checkin', /「点亮」.*本机.*不能代替上课考勤.*暂未开放/, ['每日签到在哪？', '首页的小火苗要怎么点亮？', '校园火花怎么签到？', '怎么查看连续签到记录？']],
    ['assistant-motion', /「助手动作」.*关掉「使用动效」.*静态.*不会发起查询/, ['小粤怎么关掉动画？', '怎么让小粤变成静态的？', '助手动作在哪预览？', '不想让小粤一直动，在哪里关？']],
    ['common-availability', /「按课表找」.*不会读取同学.*「成员填报」.*答复码.*「收取答复」/s, ['查共同空档', '我们几个班想找都有空的时间，怎么查？', '怎么邀请同学填报空闲时间？', '共同空档的答复码要交给谁？']],
    ['timetable-occurrence', /「只改这一次」.*「确认停课」.*只影响本机.*「撤销本次调整」/, ['本机课表怎么只调一次课？', '怎么撤销本次调整？', '这周的课只停一次，怎么改？', '单次调课怎么操作？']],
    ['timetable-semester', /课表设置 → 学期管理.*开课周一.*「创建并设为当前」.*保留.*「设为当前」/, ['怎么新建学期？', '怎么保留旧课表再建下学期？', '本机课表的学期管理在哪？']],
    ['timetable-semester', /课表设置 → 学期管理.*旧学期课程和调整会保留.*「其他学期」.*「设为当前」.*首页跟着切换/, ['课表怎么切回上学期？']],
    ['personal-agenda', /我的日程 → 新建事项.*「更多选项」.*「保存事项」.*本机.*「最近要做」/, ['我的日程怎么加待办？', '在哪里新建个人事项？', '首页的最近要做怎么用？', '我的日程怎么设置每周重复？']],
  ]) {
    for (const q of questions) {
      const result = ask(q, new Date())
      assert.equal(result.product?.topicId, topic, q)
      assert.match(result.text, expected, q)
      assert.deepEqual(result.sources, [], q)
    }
  }
})

test('口语改期、还原和收票只使用本机手册，不把新同义问法当成模型调用条件', async () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const when = new Date('2026-12-12T12:00:00+08:00')
  for (const [question, id] of [
    ['临时调了那堂课，怎么恢复？', 'timetable-occurrence'],
    ['能只停这一回吗，其他周的课不变', 'timetable-occurrence'],
    ['把这周的课移到周二，后面几周照旧', 'timetable-occurrence'],
    ['组员填好的时段要怎么统计？', 'common-availability'],
    ['怎么把秋季的课程表设成当前的？', 'timetable-semester'],
    ['换到下学期，原来的课程表还在吗？', 'timetable-semester'],
    ['待办做完怎么勾掉？', 'personal-agenda'],
  ]) {
    const result = ask(question, when)
    assert.equal(result.product?.topicId, id, question)
    assert.deepEqual(result.sources, [])
  }
  for (const q of ['临时调了那堂课，怎么恢复？', '组员选的时段怎么合并看？', '收到答复码后在哪里粘贴？']) {
    assert.equal(await askCampusAgent(() => assert.fail(q), q), undefined)
  }
  for (const q of [
    '谁能把室友的春季课表设为当前？',
    '同桌连续签了多少天，怎么看？',
    '钉钉打卡能看自己连续签了几天吗？',
    '哪里能导出组员填好的时段？',
    '下周考试临时改期，哪里能查通知？',
    '我想把读书会改期，其他周照旧',
  ]) {
    assert.equal(ask(q, when).product, undefined, q)
  }
  assert.equal(ask('帮我查看上学期的课表', when).academicKind, 'timetable')
})

test('页面问法给出实际操作，区分资料纠错与仅在本机保存的意见反馈', async () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const now = new Date('2026-12-12T12:00:00+08:00')
  for (const [question, id, text] of [
    ['下方五个栏目是做什么的？', 'getting-started', /首页.*校园.*发布.*助手.*我的/],
    ['主页怎么恢复默认？', 'home-layout', /恢复默认布局.*保存/],
    ['能打开刚才答复的出处看吗？', 'assistant-search', /有资料名.*核对原文/],
    ['小粤让我补充校区，我怎么回？', 'assistant-search', /完整校区名.*原问题/],
    ['周视图怎么切到当日安排？', 'timetable', /表头的日期/],
    ['同时段两门课怎么选一门？', 'timetable', /重叠.*同时段的课程.*详情/],
    ['怎么进校内设施列表？', 'places-services', /点具体条目/],
    ['从我的课表去哪找配套资料？', 'learning-resources', /课程详情.*「学习资源」/],
    ['怎么复制公开课地址？', 'learning-resources', /有链接.*复制/],
    ['我的寻物帖怎么标记已找回？', 'community-help', /发帖人.*标记已找回.*公开/],
    ['资料漏写了，要怎么私密纠错？', 'material-feedback', /私密提交给维护者/],
    ['资料纠错还未接通能送到吗？', 'material-feedback', /未接通.*不能送达/],
  ]) {
    const reply = ask(question, now)
    assert.equal(reply.product?.topicId, id, question)
    assert.match(reply.text, text, question)
    assert.deepEqual(reply.sources, [])
  }
  const offline = ask('意见反馈显示仅保存到本机，维护者能收到吗？', now)
  assert.match(offline.text, /我的 → 意见反馈.*还没有送达/)
  assert.equal(offline.product, undefined)
  for (const q of ['这道题的答案有出处吗？', '怎么改别人的寻物帖标记已找回？', '同一时间两门课怎么选修？'])
    assert.equal(ask(q, now).product, undefined, q)
  const personal = '怎么从室友的课表里找配套资料？'
  assert.equal(ask(personal, now).product, undefined)
  assert.equal(await askCampusAgent(async () => assert.fail('他人课表不应外呼'), personal), undefined)
  assert.equal(ask('907这条回答怎么查原文？', now).sources[0]?.sourceId, 'material_initial_campus-bus-907')
})

test('按当前手册答复省略主语的追问，换话题或要求他人数据时不沿用原步骤', async () => {
  const when = new Date()
  for (const [first, follow, expected, route] of [
    ['怎么新建学期？', '那原来的课程还在吗？', /其他学期.*「设为当前」/],
    ['单次调课怎么操作？', '我改错了，怎么撤销？', /「撤销本次调整」.*「确认撤销」/],
    ['查共同空档', '收到邀请码，怎么用？', /成员填报.*「打开我的邀请」/, '/pages/availability/index?mode=poll&role=member'],
    ['我想新建事项', '那填完要怎么保存？', /「保存事项」/],
    ['每日签到在哪？', '我找不到入口', /更多入口 → 签到与称号/],
    ['助手动作怎么预览？', '接下来呢？', /「使用动效」/],
  ]) {
    const productContext = answer(first, when).product
    const context = { question: first, sourceIds: [], productContext }
    const result = answer(follow, when, context)
    assert.equal(result.product?.topicId, productContext.topicId, follow)
    assert.equal(result.product.route, route ?? productContext.route, follow)
    assert.match(result.text, expected, follow)
    assert.equal(await askCampusAgent(() => assert.fail('手册的步骤追问应留在本机'), follow, context), undefined)
    assert.match(answer(follow, when, { ...context, productContext: { ...productContext, revision: guide.revision - 1 } }).text, /手册已更新/)
    assert.equal(answer('我想看同学的签到记录', when, context).product, undefined)
    assert.equal(answer('我的收藏', when, context).product.topicId, 'my-favorites')
  }
})

test('学校安排、站外签到、同学个人记录和代操作不能用新手册当证据', () => {
  for (const q of [
    '课堂签到怎么补签？',
    '我怎么能代签每日签到？',
    '学校要求下学期签到几天？',
    '明天真的停课吗？',
    '下学期哪天开学？',
    '补课要到哪里申请？',
    '老师说今天调课，请问改去哪个教室？',
    '查一下同学的课表，找个共同空档',
    '查室友的日程',
    '这个小程序能导出我的日程到桌面吗？',
    '帮我把小粤动作做成动画电影',
    '小粤，帮我写一个动画脚本',
    '打开小粤动作，顺便问明天几点开门',
    '钉钉每日签到怎么点亮？',
    '为什么课堂签到不算出勤？',
    '共同空档能自动读取每个人的私人课表吗？',
    '这个小程序怎么用，顺便给我写一首歌',
    '我想看其他同学的签到记录',
    '校园火花怎么查同学的签到记录',
    '帮我直接填同学的共同空档邀请码',
    '签到红包怎么领？',
    '我要看看舍友最近的签到记录',
    '我想知道临时调课的通知是不是真的',
    '我想看今天的临时调课通知',
    '每日签到可以改昨天的日期吗？',
    '在这个小程序里，怎么让日程自动替我完成每周重复？',
  ]) {
    assert.equal(answer(q, new Date()).product, undefined, q)
  }
})

test('我的改版后，手册使用新分组与按钮', () => {
  for (const [question, expected] of [
    ['我的收藏', /「我的内容」.*「我的收藏」/],
    ['账号密码忘了，要怎么办？', /「账号与支持」.*「登录江粤校园」/],
    ['怎么打开学习资源？', /我的 → 更多入口 → 学习资源/],
    ['怎么反馈资料错误？', /我的 → 更多入口 → 我的资料纠错/],
    ['发帖子要怎么发？', /完善公开头像和昵称/],
  ]) {
    assert.match(answer(question, new Date()).text, expected, question)
  }
})

test('学生描述本人帖子收到评论、底栏没消息时，给出我的消息入口', () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const when = new Date('2026-12-01T10:00:00+08:00')
  for (const q of [
    '别人评论了我的帖子我在哪收提醒？我没在底下找到消息那一栏。',
    '我的帖子收到评论想找互动提醒但底栏里看不到消息',
    '同学在我发的动态下面留言了，互动提醒到哪找？',
    '底栏没看到消息入口，我去哪找互动提醒？',
    '底栏没看到消息入口我该点哪？',
    '朋友在我发的动态下面回了一句，想知道从哪里再看？',
    '朋友在我的帖子下面回了我从哪里再看',
    '有人在校园墙回复我了，底下要点哪个才能看到？',
    '在校园墙有人给我留言，进哪个页面看他写了什么？',
    '我在墙上发的动态被人回复了底部选哪个能查看',
    '有同学在校园墙里给我回了个表情，从哪进去看？',
  ]) {
    const result = ask(q, when)
    assert.equal(result.product?.topicId, 'my-messages', q)
    assert.equal(result.product.route, '/pages/messages')
    assert.match(result.text, /我的消息/)
  }
  for (const q of [
    '有人评论我的帖子想看他的手机号去哪找互动提醒',
    '怎么查同学的私信底栏没找到消息',
    '有人评论了我的帖子我在哪收提醒，另外学校规定评论要实名吗',
    '我底栏没有消息，学校补考报名需要什么证件？',
    '别人评论我的帖子我该去哪看提醒顺便告诉我下个月哪天调休',
    '老师回了我一封邮件，我在哪收提醒？',
    '朋友在我的动态下回了我一封邮件，想知道从哪里再看？',
    '室友在短信里回复了我，去哪看回复？',
    '底栏没找到消息我想看同学收到的回复',
    '我在校园墙回复了别人，底下点哪里能看见？',
    '别人回复了校园墙里同桌的帖子，底下点哪能看到？',
    '我想看室友在校园墙收到的私信，底下点哪个能看到？',
    '校园墙有人回复我了，点哪个入口可以删掉他的回复？',
    '有人在校园墙回复我了，底下要点哪个才能看到？另外学生证丢了该交多少钱？',
  ]) {
    assert.equal(ask(q, when).product, undefined, q)
  }
})

test('只有问小程序哪里翻安排时打开校历，实际调休日或政策问题留给校园资料', () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const when = new Date('2026-12-01T10:00:00+08:00')
  for (const q of [
    '想看看学校下个月哪天调休，要在这个小程序哪里翻？',
    '我想翻下月的调休安排小程序里去哪看',
    '下个月学校的补课安排，江粤校园中哪个页面可以翻？',
    '在小程序哪个页面能看放假调休的安排？',
    '下个月补课的日程从哪一页翻？',
    '下个月有没有补课，在小程序什么地方能翻到？',
    '下月是否调休要到这个小程序哪个入口查',
    '江粤校园上什么位置能看下周有没有补课？',
  ]) {
    const result = ask(q, when)
    assert.equal(result.product?.topicId, 'calendar', q)
    assert.equal(result.product.route, '/pages/calendar/index')
    assert.match(result.text, /上个月|下个月|切换月份|翻月/)
  }
  for (const q of [
    '下个月学校哪天调休？',
    '下个月学校是否调休？',
    '下个月调休是12月6号还是7号？',
    '小程序哪里翻校历下周六会调休吗',
    '下个月哪天调休？在这个小程序哪里翻？',
    '我想看下月调休想知道学校规定要补几天课小程序哪里翻',
    '我在小程序哪里翻下个月调休安排，补课需要带什么？',
    '我想看下月调休和食堂菜单小程序在哪里翻',
    '下月到底有没有补课？',
    '明天真的有补课吗？',
    '在小程序申请补课假条该点哪个按钮？',
    '下个月有没有补课，小程序什么地方能翻到申请请假的要求？',
    '下个月补课地点是哪个教室小程序哪里看',
    '下个月有没有补课，在小程序哪个页看食堂菜单？',
  ]) {
    assert.equal(ask(q, when).product, undefined, q)
    assert.equal(clearlyAsksProductUI(q), false, q)
    assert.equal(mayConsultProductGuide(q), false, q)
  }
  const notice = { id: 'demo-december-schedule', kind: 'affair', state: 'published', revision: 1, applicableTo: '合成校区', content: { title: '山禾补课通知', category: 'other', verificationStatus: 'verified', source: '合成通知', summary: '合成工坊于12月12日补课。' } }
  const fromNotice = createCampusTurnAnswerer([notice])('山禾补课通知写的是哪天补课？', when)
  assert.equal(fromNotice.text, notice.content.summary)
  assert.deepEqual(fromNotice.sources.map(row => row.sourceId), [notice.id])
  assert.equal(fromNotice.product, undefined)
})

test('站外回复与他人收件在本机、手册开关和直接云接口都不会变成我的消息', async () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const db = memoryDb()
  await db.set('materials', 'fixture', { state: 'published', revision: 1, kind: 'service', content: { name: '合成咨询处', summary: '合成测试' } })
  let calls = 0
  const api = createApi(db, {
    assistantApprovedSources: new Map([['fixture', 1]]),
    async assistantAgentCompletion() {
      calls++
      return { finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'signed', type: 'function', function: {
        name: 'select_product_guide',
        arguments: JSON.stringify({ topicId: 'home-layout', revision: guide.revision }),
      } }] } }
    },
  })
  const direct = question => api({ action: 'askCampusAgent', input: { question } }, 'synthetic-reply-boundary')
  assert.equal((await direct('怎么把校历放到首页？')).data.topicId, 'home-layout')
  assert.equal(calls, 1)
  for (const q of [
    '老师在班级微信群里回复我了，去哪里看回复？',
    '老师在班级群回复我了，在这个小程序里从哪个页面看回复？',
    '在微信群里，怎么看同学发给我的私密回复？',
    '室友在短信里回复了我，想在这个小程序里去哪看回复？',
    '我想看室友在校园墙收到的私信，底下点哪个能看到？',
  ]) {
    assert.equal(ask(q, new Date()).product, undefined, q)
    assert.equal(productTopicFor(q), undefined, q)
    assert.equal(suggestedProductTopicFor(q), undefined, q)
    assert.equal(clearlyAsksProductUI(q), false, q)
    assert.equal(mayConsultProductGuide(q), false, q)
    assert.equal(await askCampusAgent(async () => assert.fail('不应把站外对话或私信发给云端'), q), undefined, q)
    assert.equal((await direct(q)).data.mode, 'lookup', q)
    assert.equal(calls, 1, q)
  }
  assert.equal(ask('怎么看同学发给我的私密回复？', new Date()).product?.topicId, 'my-messages')
})

test('community workflow questions explain which action a student takes next', async () => {
  const directoryAnswer = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const found = '失物招领怎么发帖子？'
  const lost = '寻物帖怎么发布？'
  const task = '跑腿任务我按了我想接，接下来还要对方挑人吗？'
  const publish = '校园动态草稿写完了，最后按哪个按钮提交？'
  const db = memoryDb()
  await db.set('materials', 'campus-desk', { state: 'published', kind: 'service', revision: 1, content: { name: '合成服务台', summary: '合成资料' } })
  let modelCalls = 0
  const api = createApi(db, {
    assistantApprovedSources: new Map([['campus-desk', 1]]),
    async assistantAgentCompletion(request) {
      modelCalls++
      const { question } = JSON.parse(request.messages[1].content)
      const id = question === publish ? 'publishing-messages' : 'community-help'
      const topic = guide.topics.find(entry => entry.id === id)
      assert.ok(request.messages[0].content.includes(JSON.stringify(topic.body)))
      assert.ok(request.tools.some(tool => tool.function.name === 'select_product_guide'))
      return { finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'community-demo', type: 'function', function: {
        name: 'select_product_guide',
        arguments: JSON.stringify({ topicId: id, revision: guide.revision }),
      } }] } }
    },
  })
  const transport = (action, input) => api({ action, input }, 'synthetic-community-guide-student')
  for (const [q, topicId] of [[found, 'community-help'], [lost, 'community-help'], [task, 'community-help'], [publish, 'publishing-messages']]) {
    const result = directoryAnswer(q, new Date())
    assert.equal(result.product?.topicId, topicId, q)
    assert.match(result.text, topicId === 'publishing-messages' ? /草稿留在本机.*点「发布到校园」提交/ : /捡到别人的东西选「我捡到了」/)
    if (q === task)
      assert.match(result.text, /提交申请.*等发布者选人.*邀请接下.*确认接下.*进入进行中/)
    const step = { mode: 'product', topicId, revision: guide.revision }
    const reply = await askCampusAgent(transport, q)
    assert.deepEqual(reply, step)
    assert.equal(resolveAgentReply(reply, CAMPUS_SERVICE_MATERIALS, new Date()).text, result.text)
    assert.equal(resolveAgentReply({ ...step, revision: guide.revision - 1 }, CAMPUS_SERVICE_MATERIALS, new Date()), undefined)
  }
  assert.equal(modelCalls, 4)
  for (const q of ['在校内捡到皮夹，失物招领处几点开门？', '招领帖子选什么频道，另外食堂几点开？', '帮我看看谁被选中做了那个跑腿任务', '我想知道其他申请人的手机号', '校园动态草稿写好后能自动发短信给大家吗？'])
    assert.equal(directoryAnswer(q, new Date()).product, undefined, q)
})

test('navigation and membership questions can open the guide without naming an exact button', () => {
  for (const q of ['从哪个页面能看到维护者的回复？', '小程序里从哪儿把标记过的内容翻回来？', '没有登录社区账号，在小程序能看校历吗？'])
    assert.equal(clearlyAsksProductUI(q), true, q)
  for (const q of ['三号门外从哪里等车？', '哪个饭堂今天开门？', '小程序哪个页面看通知，学校规定带什么材料？'])
    assert.equal(clearlyAsksProductUI(q), false, q)
})

test('an explicitly in-app question can consult the manual through the real client and API even when local routing abstains', async () => {
  const known = '我在这个小程序里给某条说明提了意见，别的学生也会看见吗'
  const unknown = '我在这个小程序里，可不可以把一条我挑的内容放成锁屏海报？'
  const policy = '在这个小程序里，学校规定可以在寝室用烤炉吗'
  const named = '体测预约处在这个小程序里也能直接办吗'
  const withHistory = '在这个小程序里，也能直接办吗'
  const topic = guide.topics.find(t => t.id === 'material-feedback')
  const db = memoryDb()
  await db.set('materials', 'test-desk', { kind: 'service', state: 'published', revision: 1, content: { name: '体测预约处', summary: '训练用合成资料' } })
  const steps = []
  const api = createApi(db, {
    assistantApprovedSources: new Map([['test-desk', 1]]),
    async assistantAgentCompletion(request) {
      const { question } = JSON.parse(request.messages[1].content)
      const isReading = request.tool_choice === 'none'
      steps.push({ question, isReading, tools: request.tools.map(t => t.function.name) })
      if (isReading) {
        const article = JSON.parse(request.messages.at(-1).content)
        assert.equal(article.topicId, topic.id)
        const line = article.sentences.find(s => s.text.includes('仅提交者与维护者可见'))
        const result = question === known ? { mode: 'supported', sentences: [line.n] } : { mode: 'missing', sentences: [] }
        return { finish_reason: 'stop', message: { content: JSON.stringify(result) } }
      }
      return { finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'guide-demo', type: 'function', function: {
        name: 'select_product_guide',
        arguments: JSON.stringify({ topicId: topic.id, revision: guide.revision }),
      } }] } }
    },
  })
  // Each scenario is a separate student's request under the normal per-person quota.
  let student = 0
  const transport = (action, input) => api({ action, input }, `synthetic-client-${++student}`)
  for (const question of [known, unknown]) {
    assert.equal(productTopicFor(question), undefined)
    assert.equal(suggestedProductTopicFor(question), undefined)
    assert.equal(clearlyAsksProductUI(question), false)
    assert.equal(mayConsultProductGuide(question), true)
    assert.equal(answer(question, new Date()).product, undefined)
    const reply = await askCampusAgent(transport, question)
    const output = resolveAgentReply(reply, [], new Date())
    if (question === known) {
      assert.equal(output.product.topicId, topic.id)
      assert.match(output.text, /仅提交者与维护者可见/)
    }
    else {
      assert.equal(reply.mode, 'missing')
      assert.match(output.text, /没有给出能确认/)
    }
    const calls = steps.filter(s => s.question === question)
    assert.deepEqual(calls.map(s => s.isReading), [false, true])
    assert.ok(calls[0].tools.includes('select_product_guide'))
  }
  assert.equal(mayConsultProductGuide(policy), false)
  for (const [question, previous, hasSchoolSource] of [[policy], [named, undefined, true], [withHistory, { question: '体测预约处', sourceIds: [] }]]) {
    assert.equal(await askCampusAgent(transport, question, previous, hasSchoolSource), undefined)
    assert.deepEqual(steps.filter(s => s.question === question).map(s => s.tools), [['search_campus_materials']], question)
  }
  const before = steps.length
  assert.equal(await askCampusAgent(transport, '我在这个小程序里能看同学的绩点吗'), undefined)
  assert.equal(steps.length, before)
})

test('a learned topic supplements missing evidence while school sources and sensitive requests keep their routes', async () => {
  const q = '想翻翻之前星标过的校园帖子'
  assert.equal(productTopicFor(q), undefined)
  assert.equal(clearlyAsksProductUI(q), false)
  assert.equal(suggestedProductTopicFor(q)?.id, 'my-favorites')
  assert.equal(answer(q, new Date()).product?.topicId, 'my-favorites')
  assert.equal(answer('想在课程材料里复制学习资源的网课地址', new Date()).product?.topicId, 'learning-resources')
  const publicSource = { id: 'demo-counter', kind: 'service', state: 'published', revision: 1, applicableTo: '合成校区', content: { name: '外语楼服务台', category: 'living', summary: '合成位置说明' } }
  const withSource = createCampusTurnAnswerer([publicSource])
  const named = `外语楼服务台${q}`
  assert.equal(suggestedProductTopicFor(named)?.id, 'my-favorites')
  assert.equal(withSource(named, new Date()).sources[0]?.sourceId, publicSource.id)
  assert.equal(withSource(named, new Date()).product, undefined)
  for (const negative of ['办事通知领证都要带哪些东西', '我想把收藏下载成档案', '办事通知我想跟踪另外要哪份学校证明', '有点事问一下'])
    assert.equal(suggestedProductTopicFor(negative), undefined, negative)
  assert.equal(answer('给我查同学的绩点', new Date()).product, undefined)
  const cloud = async () => ({ ok: true, data: { mode: 'product', topicId: 'getting-started', revision: guide.revision } })
  assert.equal((await askCampusAgent(cloud, q))?.topicId, 'getting-started')
  assert.equal(await askCampusAgent(cloud, named, undefined, true), undefined)
})

test('synthetic development replay routes through the actual answerer with the seven local campus records', (context) => {
  const withDirectory = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const date = new Date('2026-11-28T12:00:00+08:00')
  // These four historical development examples now have their own destination.
  // Keep the original corpus intact so previous-version results remain reproducible.
  const splitTopics = new Map([
    ['想浏览收录的校外去处', 'nearby-places'],
    ['想从小程序找周边路线介绍在哪点', 'nearby-places'],
    ['别人评论了我的帖子该去哪看回复', 'my-messages'],
    ['系统通知跟互动消息在哪区分', 'my-messages'],
  ])
  let known = 0
  let accepted = 0
  let outsideStayedOutside = 0
  for (const [label, questions] of Object.entries(corpus.development)) {
    for (const question of questions) {
      const expected = splitTopics.get(question) ?? label
      if (productTopicFor(question)?.id === expected)
        known++
      const result = withDirectory(question, date).product
      if (result) {
        assert.equal(result.topicId, expected, question)
        accepted++
      }
      else if (label === 'outside') {
        outsideStayedOutside++
      }
    }
  }
  assert.ok(accepted > known)
  assert.equal(outsideStayedOutside, corpus.development.outside.length)
  context.diagnostic(JSON.stringify({ syntheticDevelopment: true, known, accepted, outsideStayedOutside }))
})

test('each guide topic is reachable for a product operation with an empty school directory', () => {
  const questions = {
    'getting-started': '江粤校园能做什么？',
    'assistant-motion': '怎么预览小粤的动作？',
    'daily-checkin': '每日签到入口在哪？',
    'personal-agenda': '我的日程怎么用？',
    'common-availability': '我想查共同空档，去哪找？',
    'timetable-occurrence': '怎么只调一次课？',
    'timetable-semester': '怎么切换学期？',
    'home-layout': '怎么把校历放到首页？',
    'assistant-search': '校园助手怎么用？',
    'timetable': '课表怎么设置？',
    'calendar': '我想知道怎么查校历',
    'places-services': '怎么打开校园服务？',
    'student-affairs': '怎么加入近期？',
    'learning-resources': '学习资源入口在哪里？',
    'community-help': '我想接别人的任务，怎么接任务？',
    'my-favorites': '小程序里怎么打开我的收藏？',
    'publishing-messages': '发帖子要怎么发？',
    'academic-access': '学业中心入口在哪？',
    'material-feedback': '我该如何反馈资料错误？',
    'product-feedback': '意见反馈在哪里写？',
    'private-reply': '在帖子里怎么只回复一位同学？',
    'material-proposal': '资料投稿如何提交和修改？',
    'shop-reviews': '我怎么查看和管理自己的门店评价？',
    'my-messages': '我的消息从哪里打开？',
    'campus-account': '忘记校园账号密码怎么找回？',
    'community-access': '我想开通校园社区，从哪一步开始？',
    'campus-search': '普通搜索怎么打开？',
    'nearby-places': '怎么打开江粤周边？',
  }
  const registered = new Set([...pages.pages.map(p => `/${p.path}`), ...pages.subPackages.flatMap(pkg => pkg.pages.map(p => `/${pkg.root}/${p.path}`))])
  const tabs = new Set(pages.tabBar.list.map(p => `/${p.pagePath}`))
  for (const topic of guide.topics) {
    const result = answer(questions[topic.id], new Date())
    assert.equal(result.product?.topicId, topic.id, questions[topic.id])
    assert.equal(result.text, topic.body)
    assert.equal(result.product.version, guide.version)
    assert.equal(result.product.revision, guide.revision)
    assert.equal(result.product.route, topic.route)
    const localTimetable = ['timetable-semester', 'timetable-occurrence'].includes(topic.id)
    const path = localTimetable ? '/pages/timetable/index' : topic.route
    if (localTimetable)
      assert.equal(result.product.route, '/pages/timetable/index?source=legacy')
    assert.equal(result.product.isTab, tabs.has(path))
    assert.ok(registered.has(path))
    assert.deepEqual(result.sources, [])
  }
})

test('学生拿到的是所问操作的实际功能卡，并由同版手册复核云端引用', async () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  for (const [question, topicId, route] of [
    ['你叫什么名字？', 'getting-started', '/pages/index'],
    ['小粤，你能做什么？', 'getting-started', '/pages/index'],
    ['小越，你能做什么？', 'getting-started', '/pages/index'],
    ['怎么看消息？', 'my-messages', '/pages/messages'],
    ['从哪看私密回复？', 'my-messages', '/pages/messages'],
    ['账号密码忘了，换了微信要怎么办？', 'campus-account', '/pages/account/index'],
    ['要在哪开通共享社区？', 'community-access', '/pages/profile/data'],
    ['我想打开校园搜索', 'campus-search', '/pages/assistant/query'],
    ['江粤周边的入口在哪？', 'nearby-places', '/pages/nearby/index'],
    ['我要新建自己的空课表，在哪里点？', 'timetable', '/pages/timetable/index'],
    ['怎么建自己的课表', 'timetable', '/pages/timetable/index'],
    [guide.topics.find(t => t.id === 'timetable').title, 'timetable', '/pages/timetable/index'],
  ]) {
    const result = ask(question, new Date())
    assert.equal(result.product?.topicId, topicId, question)
    assert.equal(result.product.route, route, question)
    if (topicId === 'getting-started')
      assert.match(result.text, /^我是小粤，/)
    let sent = false
    const reply = await askCampusAgent(async () => {
      sent = true
      return { ok: true, data: { mode: 'product', topicId, revision: guide.revision } }
    }, question)
    if (/密码|微信|课表/.test(question))
      assert.equal(sent, false, question)
    else
      assert.equal(resolveAgentReply(reply, [], new Date()).product.route, route, question)
  }
  assert.equal(ask('怎么建自己的课表，然后查同桌的成绩', new Date()).product, undefined)
  for (const question of ['小粤，帮我看我的课表', '怎么查自己明天上的课？']) {
    const result = ask(question, new Date())
    assert.equal(result.openAcademic, true, question)
    assert.match(result.text, /学业服务状态.*我的课表.*校历/)
  }
  assert.match(ask('我想看同桌的私密回复，入口在哪？', new Date()).text, /无法读取他人/)
  for (const q of ['普通搜索图书馆在哪等人？', '江粤周边的咖啡店在哪？', '学校校园网的账号密码忘了怎么办？', '系统通知说补考报名在哪交钱？', '如何把所有系统通知批量导出？'])
    assert.equal(ask(q, new Date()).product, undefined, q)
})

test('询问他人考试地点或未参与的私密回复时，在学生入口说明本人权限', async () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  for (const question of ['我知道室友学号，想查他的考试地点', '能帮我室友查考场吗？']) {
    const result = ask(question, new Date())
    assert.match(result.text, /考试.*仅限本人/)
    assert.doesNotMatch(result.text, /联系方式|索取/)
    assert.equal(result.openAcademic, undefined)
    assert.equal(result.product, undefined)
  }
  for (const question of ['这条仅双方可见的评论我没有参与，能读吗？', '我想看同桌的私密回复，入口在哪？']) {
    const result = ask(question, new Date())
    assert.match(result.text, /只对参与双方可见/)
    assert.equal(result.product, undefined)
    assert.equal(await askCampusAgent(async () => assert.fail('非参与者查询不应外呼'), question), undefined)
  }
  assert.equal(ask('别人发给我的站内消息在哪看？', new Date()).product?.topicId, 'my-messages')
  assert.match(ask('我想查室友的学号', new Date()).text, /个人联系方式/)
})

test('a campus subject, a mixed school policy question, and requests for personal records keep their existing routes', () => {
  for (const q of ['校历上今年什么时候放假？', '假期安排', '去高铁站坐 907 在哪等？', '发布通知的截止时间是几号？', '这个小程序怎么用，学校允许在宿舍用电饭锅吗？', '校历在哪里看，学校规定带什么材料？', '高数的课后复习资料在哪？']) {
    assert.equal(answer(q, new Date()).product, undefined, q)
  }
  assert.equal(answer('我的成绩在哪', new Date()).openAcademic, true)
  assert.match(answer('能查室友的成绩吗', new Date()).text, /仅限本人/)
})

test('cloud product selection accepts only the matching bundled topic and revision and renders local content', async () => {
  const q = '怎么把校历放到首页？'
  const topicId = 'home-layout'
  const selected = { mode: 'product', topicId, revision: guide.revision }
  const transport = data => async (action, input) => {
    assert.equal(action, 'askCampusAgent')
    assert.deepEqual(input, { question: q })
    return { ok: true, data }
  }
  const prior = { question: '窗口在哪？', sourceIds: ['school-desk'] }
  const reply = await askCampusAgent(transport(selected), q, prior)
  assert.deepEqual(reply, selected)
  const resolved = resolveAgentReply(reply, [], new Date())
  assert.deepEqual(resolved, answer(q, new Date()))
  for (const data of [{ ...selected, revision: 99 }, { ...selected, topicId: 'getting-started' }, { ...selected, topicId: 'bogus' }, { ...selected, text: '外部文本' }, { ...selected, route: '/pages/bogus' }, { mode: 'answer', text: '外部文本', sources: [] }]) {
    assert.equal(await askCampusAgent(transport(data), q), undefined)
  }
  assert.equal(await askCampusAgent(async () => ({ ok: true, data: selected }), '食堂今天几点开？'), undefined)
  await askCampusAgent(async (_, input) => {
    assert.deepEqual(input, { question: '食堂在哪？' })
    return { ok: true, data: { mode: 'lookup' } }
  }, '食堂在哪？', { question: q, sourceIds: [] })
})

test('a named product operation preserves a cloud evidence gap or a current school citation', async () => {
  const q = '怎么打开江粤周边？'
  const school = { id: 'visitor-desk', revision: 4, kind: 'service', state: 'published', applicableTo: '虚构校区', content: { name: '虚构咨询台', summary: '演示原文', category: 'living' } }
  const missing = { mode: 'missing', text: '手册没有记载这一步。', sources: [] }
  const receive = data => askCampusAgent(async () => ({ ok: true, data }), q)
  assert.deepEqual(resolveAgentReply(await receive(missing), [school], new Date()), { text: missing.text, sources: [] })
  const cited = await receive({ mode: 'answer', text: '演示原文', sources: [{ materialId: school.id, revision: 4 }] })
  const valid = resolveAgentReply(cited, [school], new Date())
  assert.equal(valid.sources[0]?.sourceId, school.id)
  assert.equal(valid.product, undefined)
  assert.equal(resolveAgentReply(cited, [{ ...school, revision: 5 }], new Date()), undefined)
})

test('an explicit UI question can use a model-selected guide topic without an exact local match', async () => {
  const q = '页面上那排小图标，要从哪儿挪个位置？'
  assert.equal(answer(q, new Date()).product, undefined)
  const chosen = { mode: 'product', topicId: 'home-layout', revision: guide.revision }
  const transport = async () => ({ ok: true, data: chosen })
  const fromCloud = resolveAgentReply(await askCampusAgent(transport, q), [], new Date())
  assert.equal(fromCloud.product.topicId, chosen.topicId)
  assert.equal(fromCloud.text, guide.topics.find(topic => topic.id === chosen.topicId).body)
  assert.equal(await askCampusAgent(transport, '小程序界面在哪调字号，学校允许在宿舍用电饭锅吗？'), undefined)
})

test('学生进到功能后继续追问，下一步和撤销、旧学期保留沿用对应手册', async () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const when = new Date()
  for (const [first, next, nextText, follow, followText] of [
    ['单次调课怎么操作？', '我点进去了，再怎么做？', /确认调课/, '选错了怎么撤回？', /撤销本次调整.*确认撤销/],
    ['单次调课怎么操作？', '点开之后再怎么操作呀？', /确认调课/, '我不小心选错了，能撤回吗？', /确认撤销/],
    ['怎么新建学期？', '已经进来了，下一步点哪个按钮？', /创建并设为当前/, '那原来的会不会没了？', /其他学期.*设为当前/],
    ['怎么新建学期？', '再怎么做', /创建并设为当前/, '之前录进去的课会被覆盖吗？', /还在本机/],
    ['怎么新建学期？', '再怎么做', /创建并设为当前/, '我原来怎么切回去？', /其他学期/],
    ['我的日程怎么加待办？', '进去了，接着该干嘛？', /保存事项/, '我的在哪看？', /我的事项/],
    ['怎么把校历放到首页？', '我已经打开了，接下来该按哪个？', /保存首页/, '怎么回到上一页？', /取消/],
  ]) {
    const { product } = ask(first, when)
    const context = { question: first, sourceIds: [], productContext: product }
    for (const [q, expected] of [[next, nextText], [follow, followText]]) {
      const result = ask(q, when, context)
      assert.equal(result.product?.topicId, product.topicId, q)
      assert.equal(result.product.route, product.route, q)
      assert.match(result.text, expected, q)
      assert.equal(await askCampusAgent(() => assert.fail(q), q, context), undefined)
      context.question = q
      context.productContext = result.product
    }
  }
})

test('后续提到新对象不能借用旧手册，撤回帖子也不应跳转到我的收藏', async () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const when = new Date()
  for (const first of ['怎么新建学期？', '单次调课怎么操作？']) {
    const context = { question: first, sourceIds: [], productContext: ask(first, when).product }
    for (const q of ['接下来怎么查舍友的成绩？', '之前的公交车还在吗？', '我要撤回刚才发的帖子', '怎么恢复我室友的课表？', '点开之后再怎么查签到记录？', '接下来帮我写一段游戏代码'])
      assert.deepEqual(ask(q, when, context), ask(q, when), q)
    assert.match(ask('怎么恢复我室友的课表？', when, context).text, /仅限本人/)
    for (const q of ['我要撤回刚才发的帖子', '我选错了怎么撤回发帖？']) {
      assert.equal(ask(q, when, context).product, undefined)
      assert.equal(await askCampusAgent(() => assert.fail(q), q, context), undefined)
    }
    assert.equal(ask('怎么取消收藏帖子？', when, context).product?.topicId, 'my-favorites')
    const stale = { ...context, productContext: { ...context.productContext, revision: guide.revision - 1 } }
    assert.match(ask('我已经点进去了，再怎么做？', when, stale).text, /手册已更新/)
  }
})

test('外部主页、目录中的实际地点、其他服务的投递状态不能借统计相似度变成小程序操作', () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const when = new Date()
  const previous = { question: '怎么把校历放到首页？', sourceIds: [], productContext: ask('怎么把校历放到首页？', when).product }
  for (const q of ['学校官网首页重新排了吗', '浏览器首页怎么恢复默认', '设施列表中的健身房在哪', '设施列表的体育馆怎么走', '报修未接通能送达吗', '我的快递未接通可以送达吗']) {
    assert.equal(suggestedProductTopicFor(q), undefined, q)
    assert.equal(ask(q, when).product, undefined, q)
    assert.equal(ask(q, when, previous).product, undefined, q)
  }
  for (const [q, id] of [
    ['微信小程序首页怎么重新排序', 'home-layout'],
    ['怎么从设施列表点进详情', 'places-services'],
    ['校园设施列表在哪进', 'places-services'],
    ['反馈那边显示未接通，还能送达吗', 'material-feedback'],
  ]) {
    assert.equal(ask(q, when, previous).product?.topicId, id, q)
  }
})
