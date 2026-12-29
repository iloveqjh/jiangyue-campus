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

test('原帖作者未参与私密回复时只解释可见范围，保留举报核查边界', async () => {
  for (const q of [
    '我在社团帖子里给回帖人发私密回复，发帖人看得见么？',
    '别人的帖子里有两位同学在私密对话，楼主能看到内容吗',
    '墙上两个人私密聊天，发帖的能看到吗？',
    '在校园墙私密聊了几句，帖主也能旁听吗？',
  ]) {
    const reply = ask(q, now)
    assert.match(reply.text, /双方查看.*发帖人不在对话中就看不到.*举报时授权管理员可核查/, q)
    assert.equal(reply.product?.route, '/pages/messages')
    assert.ok(isCampusQuestion(q))
    assert.deepEqual(reply.sources, [])
    await askCampusAgent(() => assert.fail('只需解释范围'), q)
  }
  for (const q of ['微信群里两个人私密聊，楼主能看到吗', '我在微信评论区私密回复，发帖人能读到吗', '帮我查楼主收到的私密回复', '能让楼主看到我收藏的帖子吗'])
    assert.doesNotMatch(ask(q, now).text, /发帖人.*看不到|楼主.*看不到/, q)
})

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

test('点我想接后核对选人和联系卡，换人不继承原有联系卡，完成不等于打款', async () => {
  let previous
  for (const [q, expected] of [
    ['任务上我点了「我想接」，就锁给我了？', /其他同学也可以申请.*发布者选一人.*邀请接下.*确认接下/],
    ['被选中还没点确认，联系方式自动给对方了吗？', /不会自动分享联系方式.*双方确认后可主动分享/],
    ['换个人接，原来那张联系卡也传给新同学？', /不会转给.*重新确认/],
    ['那对方点我已完成，会自动收到酬谢吗？', /不代表付款.*不提供支付或担保/],
  ]) {
    const result = ask(q, now, previous)
    assert.match(result.text, expected, q)
    assert.equal(result.product?.route, '/pages/campus', q)
    assert.ok(isCampusQuestion(q, previous), q)
    await askCampusAgent(() => assert.fail(q), q, previous)
    previous = followUpContext(q, result)
  }
  const q = '我申请了个任务，换人之后我之前分享的联系方式会自动转给新同学吗？'
  assert.match(ask(q, now).text, /不会转给.*重新确认/)
  assert.match(ask('我想申请接任务，怎么操作', now).text, /提交申请.*确认接下/)
  const task = followUpContext(q, ask(q, now))
  for (const out of ['帮我转发联系卡给新人', '把他的联系方式给我', '社团换个人值班，联系卡会跟过去吗？', '我想接着问作业任务，会发给别人吗？', '我想接收课程任务通知，怎么设置？']) {
    const reply = ask(out, now, task)
    assert.doesNotMatch(reply.text, /主动分享|邀请接下|自动打款/, out)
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

test('任务申请人问对方能否看到自己的微信，解释授权，不收集或转发账号', async () => {
  const first = '怎么申请接任务？'
  const previous = followUpContext(first, ask(first, now))
  for (const [q, context] of [
    ['我在互助任务里刚按了提交申请，对方现在就能看到我的微信吗？'],
    ['申请跑腿任务后，发布者能看见我留的微信不？'],
    ['那对方可以看到我的微信吗？', previous],
  ]) {
    const reply = ask(q, now, context)
    assert.match(reply.text, /申请不会自动分享.*双方确认后.*主动分享.*公开帖/, q)
    assert.doesNotMatch(reply.text, /索取|失物|已分享/)
    assert.equal(reply.product?.route, '/pages/campus')
    if (!context)
      assert.ok(isCampusQuestion(q))
    await askCampusAgent(() => assert.fail(q), q, context)
  }
  const lost = '我丢了东西怎么发失物帖？'
  const lostContext = followUpContext(lost, ask(lost, now))
  assert.equal(lostContext?.productContext?.topicId, 'community-help')
  assert.doesNotMatch(ask('那对方能看到我的微信吗？', now, lostContext).text, /申请不会自动分享/)
  for (const q of ['能把申请任务的同学的微信给我吗？', '任务申请后，对方能看到我微信里的聊天记录吗？', '我申请帮忙后，我的微信会收到通知吗？', '任务申请通过后能帮我发微信吗？']) {
    assert.doesNotMatch(ask(q, now, previous).text, /主动分享/, q)
  }
})

test('受邀人没点确认与已经接下不同，换到发起人视角后要核实交接', async () => {
  let previous
  for (const [q, good, wrong] of [
    ['同学邀我接个帮忙跑腿的任务，接下来我点什么才算正式接手？', /邀请接下.*确认接下.*进行中/, /我想接|撤回申请/],
    ['我还没点，突然有事去不了，怎么让他再找人？', /现在接不了.*发布者.*重新开放/, /撤回申请|退出协助/],
    ['换个情况，已经确认接下了才发现走不开呢？', /退出协助.*合作对象.*重新开放/, /现在接不了|取消任务/],
    ['那要是我才是发任务的，对方说送到了，是他点完就结束了？', /核实交接.*核对并确认完成.*不代表付款/, /任务已完成/],
  ]) {
    const result = ask(q, now, previous)
    assert.match(result.text, good, q)
    assert.doesNotMatch(result.text, wrong, q)
    assert.equal(result.product?.route, '/pages/campus')
    assert.ok(isCampusQuestion(q, previous), q)
    await askCampusAgent(() => assert.fail(q), q, previous)
    previous = followUpContext(q, result)
  }
  for (const start of ['我刚交了任务申请，还在等人选', '怎么申请接任务？', '丢了伞怎么发失物帖？']) {
    const context = followUpContext(start, ask(start, now))
    assert.doesNotMatch(ask('我还没点，临时有事去不了', now, context).text, /现在接不了|退出协助/)
  }
  assert.doesNotMatch(ask('快递显示送到了，快递员点完就结束了？', now, previous).text, /核对并确认完成/)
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

test('受邀尚未确认的协助人只能拒绝邀请，已接下或等待核对时退出协助', async () => {
  for (const [q, invited] of [
    ['我申请的任务已经收到邀请，但还没确认接下，临时没空怎么退出？', true],
    ['楼主选中了我，任务现在接不了，怎么办？', true],
    ['任务还在等我确认接下，临时有事该怎么拒绝？', true],
    ['我已经确认接下跑腿任务了，突然有事怎么退出？', false],
    ['我发现自己已接下任务，临时没空了怎么退出？', false],
    ['我在协助的任务进行中，临时没空能取消申请吗？', false],
    ['我报了任务完成，在等发布者确认，还能退出协助吗？', false],
  ]) {
    const result = ask(q, now)
    assert.equal(result.product?.route, '/pages/campus', q)
    assert.ok(isCampusQuestion(q), q)
    assert.match(result.text, invited ? /现在接不了.*确认.*发布者.*重新开放/ : /无法继续，退出协助.*确认.*合作对象.*重新开放.*分享联系方式/, q)
    assert.doesNotMatch(result.text, invited ? /撤回申请|退出协助/ : /撤回申请|现在接不了/, q)
    assert.doesNotMatch(result.text, /已退出|已拒绝|取消任务|已经通知|核对并确认完成/, q)
    await askCampusAgent(() => assert.fail(q), q)
  }
})

test('协助阶段不明先澄清，后续按学生明确的阶段更新操作', async () => {
  let previous
  for (const [q, match] of [
    ['我帮忙的任务不想接了，要怎么退出？', /等.*选人.*邀请.*已经接下.*？/],
    ['我刚交了申请，还没被选中就没空了，怎么撤？', /撤回申请/],
    ['收到邀请但没确认，现在又接不了怎么办？', /现在接不了/],
    ['如果已经点了确认接下，怎么退出呢？', /无法继续，退出协助/],
  ]) {
    const reply = ask(q, now, previous)
    assert.match(reply.text, match, q)
    assert.equal(reply.product?.route, '/pages/campus', q)
    assert.ok(isCampusQuestion(q, previous), q)
    await askCampusAgent(() => assert.fail(q), q, previous)
    previous = followUpContext(q, reply)
  }
  for (const q of ['我是发布者，想退出我的任务', '接到班委邀请了，不想去该怎么办？', '奖学金申请中途不想继续了', '帮我退出这个任务吧', '任务完成后能让对方自动退钱吗？'])
    assert.doesNotMatch(ask(q, now, previous).text, /现在接不了|无法继续，退出协助/, q)
  const closed = ask('我申请帮忙的任务已经完成，还能退出协助吗？', now)
  assert.match(closed.text, /已完成.*无法再退出协助/)
  assert.doesNotMatch(closed.text, /撤回申请|现在接不了|无法继续，退出协助/)
  const waiting = ask('任务申请之后别人被选中了，我能撤回吗？', now)
  assert.match(waiting.text, /撤回申请/)
  assert.doesNotMatch(waiting.text, /现在接不了|无法继续，退出协助/)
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
