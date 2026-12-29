/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const answer = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
const now = new Date('2026-12-23T08:00:00+08:00')

function step(question, route, expected, context) {
  const reply = answer(question, now, context)
  assert.equal(reply.product?.route, route, question)
  assert.match(reply.text, expected, question)
  assert.ok(isCampusQuestion(question, context), question)
  assert.deepEqual(reply.sources, [])
  return followUpContext(question, reply)
}

test('小窗输入到一半可以展开继续，不提示先发送', () => {
  const q = '首页小粤的小窗口打到一半，想换到大页面接着写，点哪？'
  step(q, '/pages/assistant/index', /展开对话.*草稿和对话.*助手页/)
  assert.doesNotMatch(answer(q, now).text, /点「发送」/)
  assert.notEqual(answer('小粤，我想继续写帖子草稿，去哪个入口？', now).product?.topicId, 'assistant-search')
})

test('按名称搜资料走查校园，翻校外目录走江粤周边', () => {
  step('按名称搜校园资料，不用跟小粤聊天的入口在哪儿', '/pages/assistant/query', /放大镜.*查校园.*输入资料名称.*查询/)
  step('按名字查校园资料，在哪里输入关键词？', '/pages/assistant/query', /放大镜.*查校园.*查询/)
  step('校外有什么去处，我想自己翻目录，江粤周边在哪打开呀', '/pages/nearby/index', /查校园.*江粤周边.*已收录.*返程/)
  assert.notEqual(answer('江粤周边怎么走，在哪里坐公交', now).product?.topicId, 'nearby-places')
  assert.notEqual(answer('在哪按名字查同学资料？', now).product?.topicId, 'campus-search')
  assert.equal(isCampusQuestion('江粤周边'), false)
})

test('店铺资料的整理日期与开门时间分开，提示查看来源位置', () => {
  step('在校园服务里，怎么看店铺的信息是什么时候整理的？', '/pages/services/index', /查校园.*校园服务.*详情.*资料整理.*信息核对.*资料说明与来源/)
  step('校园服务的资料日期在哪看？', '/pages/services/index', /资料整理.*来源日期未注明/)
  const hours = answer('校园服务里奶茶店什么时候开门？', now)
  assert.match(hours.text, /10:30/)
  assert.ok(hours.sources.length)
})

test('本机签到不抵课堂点名，与第三方签到或代签区分', () => {
  step('手册里的签到能抵掉老师的点名吗', '/pages/academic/spark', /本机.*不能代替上课考勤/)
  step('首页签到就算上课出勤了吗？', '/pages/academic/spark', /不能代替上课考勤/)
  for (const q of ['学习通签到能代替课堂点名吗', '参加活动签到能抵上课点名吗', '怎么替室友代签考勤？'])
    assert.notEqual(answer(q, now).product?.topicId, 'daily-checkin', q)
})

test('换工具顺序、预览和换设备连续追问，省略布局时仍只答本机范围', async () => {
  const home = '/pages/index'
  const context = step('想换一下首页常用工具的顺序，要去哪里改？', home, /更多.*编辑首页.*选中要移动.*目标位置.*保存首页/)
  const preview = step('点了预览就算存上了吗？', home, /预览不保存.*继续编辑.*保存/, context)
  for (const q of ['那换台手机也能跟着变吗', '换一台平板会自动同步吗', '换个手机还能同步吗', '换成另一台设备呢']) {
    const next = step(q, home, /本机生效.*不会自动同步/, preview)
    assert.equal(next.productContext.lastFollowUp, 'deviceLayout')
    await askCampusAgent(() => assert.fail(q), q, preview)
    assert.notEqual(answer(q, now).product?.topicId, 'home-layout')
  }
})

test('新对象不继承刚才的首页设置', () => {
  const context = step('常用工具怎么放到首页？', '/pages/index', /编辑首页/)
  for (const q of ['换台手机，课表会自动跟着变吗？', '换台手机签到记录也能跟着变吗', '预览帖子以后也算保存了吗', '我想预览评价，这样算保存了吗', '换个话题，平板同步吗']) {
    assert.notEqual(answer(q, now, context).product?.topicId, 'home-layout', q)
  }
  assert.equal(answer('小粤动作预览是已经保存了吗', now, context).product?.topicId, 'assistant-motion')
  assert.ok(answer('奶茶店晚上几点关门？', now, context).sources.length)
})
