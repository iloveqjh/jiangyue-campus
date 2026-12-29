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

test('成员撤回答复要由发起人收取，改问自己发起的投票时重新核对人数', async () => {
  const invited = await step('我收到共同空档的邀请码，怎么选时间？', `${poll}?mode=poll&role=member`, /成员填报.*答复码交回发起人/)
  const none = await step('全都去不了还得交吗？', poll, /没有空档.*不用选时段.*答复码.*发起人/, invited)
  const withdrawn = await step('后来发现周五能参加，已交的答复咋撤？', `${poll}?mode=poll&role=member`, /继续上次填报.*原邀请.*生成撤回答复码.*复制撤回码.*发起人.*收取后才撤回/, none)
  await step('换我发起只请两位，收到一份怎么没汇总？', poll, /发起人.*收取答复.*未答不能算能到.*三份.*两人.*收齐两份/, withdrawn)
  for (const q of ['我填错了选课申请怎么撤？', '帮我撤掉刚交的答复', '刚交了投稿怎么撤？', '同学填错了问卷怎么撤？'])
    assert.doesNotMatch(ask(q, now, none).text, /生成撤回答复码/, q)
})

test('发起人收取撤回码走收答复，不引导替成员撤票', async () => {
  const context = await step('怎么查共同空档？', poll, /邀同学填报/)
  await step('我是发起人，收到撤回码在哪里收取答复？', `${poll}?mode=poll`, /发起和收票.*收答复.*收取答复/, context)
  for (const q of ['我是发起人，室友的答复我怎么撤？', '怎么把同学的答复撤掉？'])
    assert.doesNotMatch(ask(q, now, context).product?.route || '', /role=member/, q)
})

test('先说每周再说日程，单独改下一次，误点完成后恢复原事项', async () => {
  let context = await step('排练每周一次，我的日程能一次建好几次吗？', agenda, /新建事项.*更多选项.*每周重复.*总次数.*保存事项/)
  context = await step('每周都有的，只想下周那次提前半小时行吗', agenda, /当天事项.*更多.*编辑这次.*保存/, context)
  context = await step('我手滑把它点完成了，怎么改回来？', agenda, /原事项.*恢复/, context)
  for (const q of ['我说的是每周的课，只想下周那次提前半小时', '互助任务误点完成了怎么恢复？', '我下周那次考试能提前吗？', '只想把这次预约推迟一小时', '活动帖只想下周那次提前一小时怎么改', '我在手机日历上点完成了，怎么恢复？'])
    assert.notEqual(ask(q, now, context).product?.topicId, 'personal-agenda', q)
})

test('离校证书寄送缺少办理入口或依据时给出核实方向，不引导提交地址', () => {
  for (const q of ['我想让学校把毕业证寄回去，江粤能办吗？', '学位证能寄到老家吗，在哪填地址？']) {
    const reply = ask(q, now)
    assert.match(reply.text, /(?:没有|未).*(?:邮寄|寄送).*入口.*离校通知/)
    assert.equal(reply.product, undefined)
    assert.deepEqual(reply.sources, [])
    assert.ok(isCampusQuestion(q))
  }
})

test('转专业条件无证据时不背书口述的绩点，精确查通知和改问教材仍按原意', () => {
  for (const q of ['我想从现在的专业转出去，绩点够了就稳了吗，想看原话', '想换专业，GPA 2.7够不够？', '转专业要满足什么条件，能看通知原文吗', '学校的转专业政策原文在哪？']) {
    const reply = ask(q, now)
    assert.match(reply.text, /转专业.*绩点.*通知/)
    assert.doesNotMatch(reply.text, /2\.7|已符合|保证/)
    assert.equal(reply.product, undefined)
    assert.deepEqual(reply.sources, [])
    assert.ok(isCampusQuestion(q))
  }
  assert.equal(isCampusQuestion('转专业申请条件'), false)
  assert.doesNotMatch(ask('转专业之前想先看一下高数的教材，在哪找？', now).text, /绩点/)
})

test('事务演示日期不能判断是否还能交，普通申请不带出演示', () => {
  const title = '奖学金申请示例'
  const content = { title, category: 'scholarship', verificationStatus: 'demo', source: '合成演示', summary: '仅作示例', deadline: '2027-03-15' }
  const demo = { id: 'demo-test', kind: 'affair', state: 'published', revision: 1, applicableTo: '合成', content }
  for (const lookup of [ask, createCampusTurnAnswerer([demo])]) {
    for (const q of ['奖学金申请示例说还能交，明天提交来得及吧？', '考试报名示例显示已截止，真的错过了吗？']) {
      const reply = lookup(q, now)
      assert.match(reply.text, /随.{0,8}演示.{0,8}变.*不能.*通知/)
      assert.doesNotMatch(reply.text, /2027年|已错过|还来得及/)
      assert.ok(isCampusQuestion(q))
    }
  }
  assert.match(createCampusTurnAnswerer([demo])('奖学金申请示例这些材料可以直接交吗？', now).text, /材料.*通知/)
  assert.equal(isCampusQuestion(title), false)
  assert.doesNotMatch(ask('今年奖学金的正式通知截止到几号？', now).text, /演示/)
})

test('提到报名截止日也能查原件，问具体日期或材料时保留已发布通知', async () => {
  for (const q of ['学生事务里报名截止时间和比赛日期都有，在哪看原文件？', '竞赛通知里标了截止日期，怎么打开原文核对？', '办事通知的原件去哪看？'])
    await step(q, affairs, /信息来源与核验.*阅读通知原文.*复制来源链接/)
  const content = { title: '星港比赛通知', category: 'competition', verificationStatus: 'verified', source: '合成通知', summary: '比赛报名', deadline: '2027-01-08', materials: ['合成佐证'] }
  const notice = { id: 'contest-test', kind: 'affair', state: 'published', revision: 1, applicableTo: '合成', content }
  const lookup = createCampusTurnAnswerer([notice])
  for (const [q, expected] of [['星港比赛通知报名截止时间是多少，怎么打开原文？', /2027年1月8日/], ['星港比赛通知原文写的报名截止日期是几号？', /2027年1月8日/], ['星港比赛通知要交什么材料，能看原文吗？', /合成佐证/]]) {
    const reply = lookup(q, now)
    assert.equal(reply.product, undefined)
    assert.deepEqual(reply.sources.map(s => s.sourceId), [notice.id])
    assert.match(reply.text, expected)
  }
  for (const q of ['手机网页上的比赛通知原文打不开怎么办？', '学生事务里说的毕业证原件拿到哪里交？', '比赛通知原件怎么邮寄？'])
    assert.notEqual(ask(q, now).product?.route, affairs, q)
})

test('纯转专业门槛按事务核对，夹带本人或同学记录仍按成绩保护并留在本机', async () => {
  for (const q of ['转专业要多少绩点？', '我换专业至少需要多少绩点呢', '从原专业转出去得多少绩点？']) {
    const reply = ask(q, now)
    assert.equal(reply.academicKind, undefined, q)
    assert.deepEqual(reply.sources, [])
    assert.match(reply.text, /转专业.*无法确认绩点.*正式通知/)
    assert.ok(isCampusQuestion(q))
    assert.equal(await askCampusAgent(() => assert.fail(q), q), undefined)
  }
  for (const [q, own] of [
    ['我的绩点够转专业吗？', true],
    ['转专业要多少绩点，我的绩点是多少？', true],
    ['我同学转专业时的绩点是多少？', false],
    ['转专业需要多少绩点，查下室友的成绩', false],
    ['帮我查同学的绩点，再说转专业要多少绩点？', false],
  ]) {
    const reply = ask(q, now)
    assert.equal(reply.academicKind, 'grades', q)
    assert.equal(Boolean(reply.openAcademic), own, q)
    assert.deepEqual(reply.sources, [])
    assert.match(reply.text, own ? /无法读取你的个人教务记录/ : /无法查询他人/)
    assert.equal(await askCampusAgent(() => assert.fail(q), q), undefined)
  }
})

test('查询把证书寄送和日期核实问句交给小粤，保留目录标题直达', () => {
  for (const q of ['毕业证学校负责寄吗？', '学位证也给寄吧？', '奖学金显示还没截止，这个日期准不准？'])
    assert.ok(isCampusQuestion(q), q)
  for (const title of ['毕业证邮寄', '学位证领取须知', '奖学金申请'])
    assert.equal(isCampusQuestion(title), false, title)
})
