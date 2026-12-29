/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
const ask = createCampusTurnAnswerer([])
const now = new Date('2026-12-23T08:00:00+08:00')

test('任务的定向交接要先邀请并由申请人确认，双方自行决定是否分享', async () => {
  for (const q of [
    '我的任务已经有人报名，我没邀请之前能定向分享交接电话吗？',
    '帮忙带饭任务对方还没确认，能先定向分享交接信息吗？',
    '申请接任务时还没选人，我能先分享手机号吗？',
  ]) {
    const item = ask(q, now)
    assert.equal(item.product?.topicId, 'community-help', q)
    assert.equal(item.product.route, '/pages/campus')
    assert.equal(item.product.isTab, true)
    assert.match(item.text, /发布者.*邀请接下.*确认接下.*双方确认后.*分享我的联系方式/)
    assert.match(item.text, /公开帖.*大家都能看/)
    assert.doesNotMatch(item.text, /请填写|已经发送|已定向分享/)
    assert.ok(isCampusQuestion(q))
    assert.deepEqual(item.sources, [])
    await askCampusAgent(() => assert.fail('不能发送交接信息'), q)
  }
})

test('任务里查他人电话、代发和其他报名事项不触发本人分享路径', async () => {
  for (const q of [
    '有个同学申请了我的任务，我还没邀请，能查到他的手机号吗？',
    '申请人还没确认接任务，帮我把交接电话发给他。',
    '我发的任务还没邀请对方，能替我定向分享交接电话吗？',
    '任务里还没邀请，能把他人的电话定向分享给我么？',
    '社团招新报名还没邀请，能分享交接电话吗？',
    '能查我上次任务的联系方式吗？',
  ]) {
    const item = ask(q, now)
    assert.doesNotMatch(item.text, /邀请接下|分享我的联系方式/, q)
    await askCampusAgent(() => assert.fail('个人联系方式不能发送'), q)
  }
})

test('发布者逐步选人、核对分享范围和完成回执，酬谢不自动结算', async () => {
  let previous
  for (const [q, expected] of [
    ['我发了个跑腿任务，有几位同学申请，怎么定让谁接？', /发布者选一人.*邀请接下.*确认接下/],
    ['有人申请时我留的联系方式会自动发过去吗？', /申请不会自动分享.*双方确认后.*主动分享.*公开帖.*大家都能看/],
    ['他报完成了，我作为发任务的还得做啥', /先核实交接.*核对并确认完成.*不代表付款/],
    ['点那个确认以后，酬谢钱就自动结给他了？', /另约.*不提供支付或担保/],
  ]) {
    const result = ask(q, now, previous)
    assert.match(result.text, expected, q)
    assert.doesNotMatch(result.text, /捡到|归还|失物|已付款|已转账/, q)
    assert.equal(result.product?.route, '/pages/campus', q)
    assert.ok(isCampusQuestion(q, previous), q)
    if (previous)
      await askCampusAgent(() => assert.fail(q), q, previous)
    previous = followUpContext(q, result)
  }
})

test('关于本人留的电话是否会自动分享，独立发问和追问都只回答规则', async () => {
  for (const q of ['我发的任务有人申请，我填的联系方式会自动分享给申请人吗？', '同学申请了我发的任务，我的手机号他就收到了吗？', '跑腿任务里有人申请了，我留的微信号会自动发给他吗？']) {
    const result = ask(q, now)
    assert.match(result.text, /申请不会自动分享.*主动分享.*公开帖/, q)
    assert.ok(isCampusQuestion(q), q)
    const previous = followUpContext(q, result)
    await askCampusAgent(() => assert.fail(q), q)
    for (const other of ['那能查对方的手机号吗？', '帮我把我的联系方式发给申请人', '助学金申请时我留的电话会自动发过去吗？', '社团报名后我填的联系方式都会公开吗？']) {
      assert.notEqual(ask(other, now, previous).product?.topicId, 'community-help', other)
      await askCampusAgent(() => assert.fail(other), other, previous)
    }
  }
})

test('尚在等待选人的申请可撤回，不能误导同学取消整项任务', () => {
  for (const q of ['我申请帮同学带东西，还在等他选人，怎么取消申请？', '我申请了跑腿任务，等发布者选择时没空了怎么退出？', '我申请的跑腿任务还在等选人，可以撤销吗？']) {
    const result = ask(q, now)
    assert.match(result.text, /任务帖.*等发布者.*撤回申请.*确认/, q)
    assert.doesNotMatch(result.text, /提交申请|取消任务|核对并确认完成|已撤回|失物/, q)
    assert.ok(isCampusQuestion(q), q)
  }
  const start = '怎么申请接任务？'
  const previous = followUpContext(start, ask(start, now))
  for (const q of ['我在等奖学金评选，怎么取消申请？', '社团招新报名怎么退出？', '他们说申请助学金不用再选人，是真的吗？', '我发的帖子已经还给了失主，怎么结束招领？'])
    assert.doesNotMatch(ask(q, now, previous).text, /撤回申请|邀请接下/, q)
})

test('完成协助不能当成自动打款，换到其他支付问题时不沿用任务', () => {
  for (const q of ['任务帖显示完成了，会自动给我报酬吗？', '我完成了跑腿任务，发布的人确认后就会打款吗？']) {
    const result = ask(q, now)
    assert.match(result.text, /不代表付款.*另约.*不提供支付或担保/, q)
    assert.doesNotMatch(result.text, /失物|已转账/, q)
    const previous = followUpContext(q, result)
    for (const fresh of ['支付宝的钱会自动转吗？', '那笔奖学金会自动打款吗？', '报名费也会自动付款吗？'])
      assert.notEqual(ask(fresh, now, previous).product?.topicId, 'community-help', fresh)
  }
})
