/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
const now = new Date('2026-12-27T12:00:00+08:00')
const ask = createCampusTurnAnswerer([])
const affairs = '/pages/student-affairs/index'
const agenda = '/pages/agenda/index'
const poll = '/pages/availability/index'

async function step(question, path, expected, previous) {
  const answer = ask(question, now, previous)
  assert.equal(answer.product?.route, path, question)
  assert.match(answer.text, expected, question)
  assert.doesNotMatch(answer.text, /已为你|已帮你|已报名成功|已获得参赛|已自动收取/)
  assert.ok(isCampusQuestion(question, previous), question)
  if (previous)
    assert.equal(await askCampusAgent(() => assert.fail(question), question, previous), undefined)
  return followUpContext(question, answer)
}

test('比赛通知原文无法预览时可转浏览器，材料与截止日仍要看已发布的原件', async () => {
  const context = await step('比赛通知的原文点不开，能换个地方看吗？', affairs, /复制来源链接.*浏览器.*私密反映资料变化/)
  const notice = {
    id: 'demo-contest',
    kind: 'affair',
    state: 'published',
    applicableTo: '合成校区',
    revision: 1,
    content: { title: '星港比赛通知', category: 'other', verificationStatus: 'verified', source: '合成通知', summary: '比赛报名', deadline: '2027-01-08', materials: ['合成佐证'] },
  }
  const lookup = createCampusTurnAnswerer([notice])
  for (const [q, expected] of [
    ['星港比赛通知原文打不开，材料要交哪些？', /合成佐证/],
    ['我关注的星港比赛通知改了，报名截止日期是几号？', /2027年1月8日/],
  ]) {
    const answer = lookup(q, now, context)
    assert.equal(answer.product, undefined, q)
    assert.deepEqual(answer.sources.map(row => row.sourceId), [notice.id])
    assert.match(answer.text, expected)
  }
})

test('本机关注不能确认参赛名额，修订进消息，取消关注回事务详情', async () => {
  let context = await step('学生事务里的比赛通知，怎么标成最近关注？', affairs, /截止日期.*加入近期.*本机关注/)
  context = await step('那我这样就有参赛名额了吗？', affairs, /不等于报名.*原通知/, context)
  context = await step('如果这条通知改了，我在哪里看修改内容？', '/pages/messages', /我的消息.*系统.*查看修订/, context)
  context = await step('不打算参加了，怎么取消关注？', affairs, /详情.*移出近期/, context)
  for (const q of ['帮我报名参赛吧', '能替我取消报名吗', '这次比赛有多少个参赛名额？', '换个话题，课程通知改了到哪看？', '我关注的课程通知后来改时间了，去哪里查看修订？'])
    assert.notEqual(ask(q, now, context).product?.topicId, 'student-affairs', q)
})

test('发起人给每人独立邀请，手动收码后再核对两人和多人的门槛', async () => {
  let context = await step('我想约俩舍友复习，共同空档能把同一个邀请码发给他们吗？', poll, /每人单独.*下一份邀请/)
  context = await step('有人把答复码给我了，已答人数怎么还没变？', poll, /当前投票.*收答复.*粘贴答复码.*收取答复.*已答人数/, context)
  context = await step('只邀了两个，收多少份才能看汇总？', poll, /三份.*时段汇总.*两人.*收齐两份/, context)
  for (const q of ['社团招新能把同一个邀请码发给大家吗？', '改问选课，邀请码都能用吗？', '帮我查室友有没有空？', '帮我把同一个邀请码发给室友'])
    assert.notEqual(ask(q, now, context).product?.topicId, 'common-availability', q)
})

test('先说每周再说日程，单独改下一次，误点完成后恢复原事项', async () => {
  let context = await step('排练每周一次，我的日程能一次建好几次吗？', agenda, /新建事项.*更多选项.*每周重复.*总次数.*保存事项/)
  context = await step('每周都有的，只想下周那次提前半小时行吗', agenda, /当天事项.*更多.*编辑这次.*保存/, context)
  context = await step('我手滑把它点完成了，怎么改回来？', agenda, /原事项.*恢复/, context)
  for (const q of ['我说的是每周的课，只想下周那次提前半小时', '互助任务误点完成了怎么恢复？', '我下周那次考试能提前吗？', '只想把这次预约推迟一小时', '活动帖只想下周那次提前一小时怎么改', '我在手机日历上点完成了，怎么恢复？'])
    assert.notEqual(ask(q, now, context).product?.topicId, 'personal-agenda', q)
})
