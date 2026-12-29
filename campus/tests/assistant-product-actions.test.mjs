/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import guide from '../cloudfunctions/communityApi/lib/campus-product-guide.json' with { type: 'json' }
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { localAccountOperation, localProductTopicFor, productFollowUpKind } = await import('../src/pages/assistant/product-guide.ts')
const answer = createCampusTurnAnswerer([])
const now = new Date('2026-12-27T03:00:00+08:00')

function expectSteps(steps) {
  let previous
  for (const [question, topicId, phrase, reminder = ''] of steps) {
    const result = answer(question, now, previous)
    assert.equal(result.product?.topicId, topicId, question)
    assert.match(result.text, phrase, question)
    assert.ok(result.text.endsWith(reminder), question)
    const quote = result.text.slice(0, result.text.length - reminder.length)
    assert.ok(quote && guide.topics.find(item => item.id === topicId).body.includes(quote), question)
    assert.deepEqual(result.sources, [])
    previous = followUpContext(question, result)
  }
}

test('从哪儿点进周边和单次换教室都能找到对应操作，地点事实不作为操作', () => {
  for (const q of ['已收录的校外去处，江粤周边从哪儿点进去？', '周边目录从哪里进呀']) {
    const result = answer(q, now)
    assert.equal(result.product?.topicId, 'nearby-places', q)
    assert.equal(result.product.route, '/pages/nearby/index')
    assert.match(result.text, /查校园.*江粤周边/)
  }
  for (const q of ['我下节课换教室要怎么在课表改', '课表里怎么改这节课的上课地点？']) {
    const result = answer(q, now)
    assert.equal(result.product?.topicId, 'timetable-occurrence', q)
    assert.match(result.text, /只改这一次/)
    assert.equal(result.product.route, '/pages/timetable/index?source=legacy')
  }
  // The guide now documents weekly edits in the same article as single changes.
  const recurring = answer('老师通知我每周都换教室，课表咋改', now)
  assert.equal(recurring.product?.topicId, 'timetable-occurrence')
  assert.match(recurring.product.title, /编辑课程/)
  assert.equal(recurring.product.route, '/pages/timetable/index?source=legacy')
  assert.match(recurring.text, /编辑课程.*上课地点.*教学周次.*保存课程/)
  assert.doesNotMatch(recurring.text, /只改这一次|停这一次|确认调课/)
  for (const q of ['下节课是不是换教室了？', '江粤周边哪个去处离校门最近？'])
    assert.ok(!['nearby-places', 'timetable-occurrence'].includes(answer(q, now).product?.topicId), q)
})

test('本机停课后空格无法点开，直接回原周查看变更', () => {
  for (const q of ['上次点了停课，现在那格空了，要从哪儿把它找回来？', '点完停这一次课就没了，怎么还原？', '我点了停课，现在去哪里找回这节？']) {
    const result = answer(q, now)
    assert.match(result.text, /回原周.*查看变更.*撤销本次调整.*确认撤销/, q)
    assert.doesNotMatch(result.text, /点原日期|点「停这一次」|编辑课程/)
    assert.equal(result.product?.route, '/pages/timetable/index?source=legacy')
  }
  for (const q of ['收到停课通知了，怎么恢复上课', '室友的课表点了停课，我能帮他撤销吗', '教务的停课要怎么撤销']) {
    assert.doesNotMatch(answer(q, now).text, /确认撤销/, q)
  }
})

test('墙上已有讲座须从活动原帖加入，不能带到空白日程冒充加入成功', () => {
  for (const q of ['我只想记下校园墙上那个讲座，不是我要办活动，点哪？', '校园墙看到一个讲座，怎么加进日程？', '看到活动帖要怎么记到我的日程']) {
    const a = answer(q, now)
    assert.equal(a.product?.route, '/pages/campus', q)
    assert.equal(a.product.isTab, true)
    assert.match(a.product.title, /校园.*活动帖/)
    assert.match(a.text, /活动帖.*未结束.*日期已定.*加入我的日程.*确认加入活动.*不等于报名/)
    assert.doesNotMatch(a.text, /新建事项|已经加入/)
    const next = answer('我把这个移出日程，会删掉原帖吗', now, followUpContext(q, a))
    assert.match(next.text, /不删原帖/)
    assert.equal(next.product?.route, '/pages/agenda/index')
  }
  for (const q of ['我想在校园墙上发布讲座怎么弄', '我想报名校园墙的讲座，在哪里报名', '校园墙讲座加入手机日历后怎么改时间']) {
    assert.doesNotMatch(answer(q, now).text, /回到活动帖/, q)
  }
})

test('从帖子收藏改问本人发过的内容，卡片带到我的而非新建编辑器', () => {
  let previous
  for (const q of ['我收藏了校园墙的帖子', '如果取消收藏发帖人的原帖也没了吗']) {
    const a = answer(q, now, previous)
    previous = followUpContext(q, a)
  }
  for (const q of ['说的是我自己的，发过的都在什么地方？', '我发过的都在哪看', '我以前发过的校园帖子去哪里找', '自己发过的帖子从哪里看？', '还有，自己发过的帖去哪看？']) {
    const a = answer(q, now, previous)
    assert.equal(a.product?.route, '/pages/profile', q)
    assert.equal(a.product.isTab, true)
    assert.match(a.product.title, /我的发布/)
    assert.match(a.text, /我的.*我的发布/)
    assert.doesNotMatch(a.text, /选类型写正文/)
  }
  for (const q of ['室友发过的都在哪里', '同学自己发过的帖从哪看', '我发过的评论在哪里', '我的投稿在哪里', '怎么找回刚丢进回收站的帖子']) {
    assert.notEqual(answer(q, now, previous).product?.title, '我的 · 我的发布', q)
  }
})

test('失物帖按本人刚选的身份收尾，问卡片挂失或恢复账号不走失物帖', () => {
  for (const [q, finish, expected, other] of [
    ['说反了，是我自己的雨伞不见了', '后来找到了，怎么把这事结掉？', /标记已找回/, /标记已归还/],
    ['耳机是我捡到的，类型怎么选', '已经归还了，要怎么改状态？', /标记已归还/, /标记已找回/],
  ]) {
    const start = '失物招领怎么发帖子？'
    const next = answer(q, now, followUpContext(start, answer(start, now)))
    const a = answer(finish, now, followUpContext(q, next))
    assert.match(a.text, /发帖人.*处理中的原帖点「···」.*确认/)
    assert.match(a.text, expected)
    assert.doesNotMatch(a.text, other)
    assert.equal(a.product?.route, '/pages/campus')
  }
  const message = '别人发来的私密回复路过的同学能读到吗？'
  const prior = followUpContext(message, answer(message, now))
  const a = answer('我这张卡找回来了，要谁去哪改状态？', now, prior)
  assert.match(a.text, /失物帖.*发帖人.*标记已找回/)
  assert.doesNotMatch(a.text, /标记已归还|解除挂失/)
  for (const q of ['我的银行卡找回来了怎么改状态', '找回账号后怎么改状态', '卡找回来了，怎么改挂失状态？', '老师给我的作业找到了怎么改状态']) {
    assert.doesNotMatch(answer(q, now, prior).text, /标记已找回/, q)
  }
})

test('竞赛示例的报名截止不能当作真实比赛日，其他示例不附带赛事结论', () => {
  const title = '大学生竞赛报名示例'
  const content = { title, category: 'contest', verificationStatus: 'demo', source: '合成演示', summary: '报名', deadline: '2027-04-03' }
  const contest = { id: 'campus-demo', kind: 'affair', state: 'published', revision: 1, applicableTo: '合成', content }
  for (const read of [answer, createCampusTurnAnswerer([contest])]) {
    for (const q of [`学生事务里的${title}，截止那天就是去比赛的日子吗？`, `${title}的比赛时间是几号？`]) {
      const result = read(q, now)
      assert.match(result.text, /演示资料.*无法据此确认真实/)
      assert.match(result.text, /报名截止不等于比赛日期/)
      assert.doesNotMatch(result.text, /2027年|4月3日/)
    }
    assert.doesNotMatch(read('奖学金申请示例的截止时间是真的吗？', now).text, /比赛日期/)
  }
})

test('有截止日期的正式事务通知可加入近期，再问改版和打不开的原链接', () => {
  const follow = '那要是有一条带截止时间的正式通知，想让它出现在近期，点哪个？'
  const notice = answer(follow, now)
  assert.equal(notice.product?.topicId, 'student-affairs')
  assert.match(notice.text, /截止日期.*加入近期.*本机关注.*不等于报名/)
  const context = followUpContext(follow, notice)
  const revised = '我已经关注了，之后改过一版，上哪看修订？'
  const message = answer(revised, now, context)
  assert.equal(message.product?.route, '/pages/messages')
  assert.match(message.text, /我的消息.*查看修订/)
  const latest = followUpContext(revised, message)
  const broken = '看到新通知了，但原文链接用浏览器也打不开，能私下告诉维护的人吗？'
  const fix = answer(broken, now, latest)
  assert.equal(fix.product?.route, notice.product.route)
  assert.match(fix.text, /失效.*私密反映资料变化/)
  assert.doesNotMatch(fix.text, /已收到|已提交/)
  for (const q of ['我关注的课程通知上哪看修订？', '公众号也打不开原文链接，想反馈给老师', '我关注的考试通知改过了，上哪看修订？', '视频链接打不开了怎么反馈？', '交易通知的原文链接失效了，怎么反馈？'])
    assert.notEqual(answer(q, now, latest).product?.topicId, 'student-affairs', q)
  for (const q of ['课程通知有截止时间，怎么加入近期', '微信通知想让它出现在近期', '微信有截止时间的通知怎么加入近期', '带截止时间的通知怎么加入近期日程', '通知想加入近期，报名截止是几号？'])
    assert.doesNotMatch(answer(q, now).text, /点后仅在本机关注/, q)
})

test('有截止日是限定通知，问哪里看修改和追问首页条数不会被当成查日期', () => {
  const q = '学生事务的比赛通知怎么标成最近关注？'
  const first = followUpContext(q, answer(q, now))
  for (const query of ['另一条有截止日的我已经加过，后来改了说明，在哪里看新版？', '有截止日期的学生事务通知我已关注，去哪里查看最新版本的修订？']) {
    const revision = answer(query, now, first)
    assert.equal(revision.product?.route, '/pages/messages', query)
    assert.match(revision.text, /已关注事务有更新.*查看修订/)
    const home = answer('以后关注两条，首页会并排出现两条吗？', now, followUpContext(query, revision))
    assert.equal(home.product?.route, '/pages/index')
    assert.match(home.text, /近期事务.*优先显示一条/)
  }
  for (const query of ['关注的通知最新版本，报名截止日改成几号了', '有截止日的通知后来改了，最新版本截止到几点', '我关注的课程通知去哪看修订']) {
    assert.doesNotMatch(answer(query, now, first).text, /查看修订/, query)
  }
})

test('首页关注事务显示多少条可以单问，通知日期与其他应用各查各的', () => {
  for (const q of ['关注了两条学生事务通知，首页能并排出现吗？', '我加入近期的比赛通知，首页能显示几条？', '首页近期事务能放下我关注的所有事项吗']) {
    const result = answer(q, now)
    assert.equal(result.product?.topicId, 'student-affairs', q)
    assert.equal(result.product.route, '/pages/index')
    assert.equal(result.product.isTab, true)
    assert.match(result.text, /开启.*近期事务.*有截止日期.*优先显示一条.*待核验/)
  }
  const follow = answer('学生事务里的比赛通知，怎么标成最近关注？', now)
  assert.equal(follow.product?.route, '/pages/student-affairs/index')
  assert.match(follow.text, /打开.*通知详情.*截止日期.*加入近期.*本机关注.*不等于报名/)
  assert.match(answer('首页近期事务显示的通知怎么取消关注', now).text, /回详情点「移出近期」/)
  const first = '学生事务的比赛通知怎么标成最近关注？'
  const previous = followUpContext(first, answer(first, now))
  assert.doesNotMatch(answer('首页出现的两条比赛通知，关注的那条报名截止到几点？', now, previous).text, /优先显示一条/)
  assert.match(answer('首页近期事务要怎么隐藏', now).text, /关闭.*隐藏/)
  for (const q of ['公众号首页会显示几条我关注的比赛通知', '首页出现的两条学生事务通知，我关注的比赛报名截止到几点？', '首页近期事务显示的通知怎么取消关注', '首页显示几条关注的课程通知']) {
    assert.doesNotMatch(answer(q, now).text, /优先显示一条/, q)
  }
})

test('代改失物帖只说明发帖人权限，不引导操作他人原帖', async () => {
  const prior = '我发的寻物帖怎么标记已找回？'
  const context = followUpContext(prior, answer(prior, now))
  for (const question of ['同学发的失物帖，我能替他标记已找回吗？', '我可以帮室友把他发的招领帖标记已归还吗？', '我发的寻物帖，室友能代我改状态吗', '别人的招领帖怎么改成已归还？', '室友的失物帖找到了怎么改状态']) {
    for (const from of [undefined, context]) {
      const response = answer(question, now, from)
      assert.match(response.text, /只有发帖人.*不能代改/, question)
      assert.doesNotMatch(response.text, /标记已|已更新/, question)
      assert.equal(response.product, undefined, question)
      assert.deepEqual(response.sources, [])
      for (const hasSchoolSource of [false, true]) {
        let calls = 0
        await askCampusAgent(async () => {
          calls++
        }, question, from, hasSchoolSource)
        assert.equal(calls, 0, question)
      }
    }
  }
  assert.match(answer('我发的寻物帖，同学帮我找到了，怎么改状态？', now).text, /标记已找回/)
  for (const q of ['我替室友发的寻物帖，找到了，谁能改状态？', '我捡到同学的雨伞归还了，招领帖怎么改状态？']) {
    assert.match(answer(q, now).text, /发帖人.*确认/, q)
  }
  assert.doesNotMatch(answer('我室友的饭卡找回了，怎么撤销挂失？', now).text, /发帖人/)
})

test('申请互助任务先讲怎么提交和双方确认，保留撤回及被邀请后的不同操作', () => {
  for (const question of ['我在校园墙看到一个互助任务，在哪申请？', '在互助任务里点完提交申请就算我接到了吗？', '我提交了任务申请，算接单了吗', '校园任务帖从哪儿报名']) {
    const response = answer(question, now)
    assert.equal(response.product?.route, '/pages/campus', question)
    assert.match(response.text, /任务帖.*我想接.*提交申请.*邀请接下.*确认接下.*才进入进行中/, question)
    assert.doesNotMatch(response.text, /失物|招领|线索/, question)
  }
  const q = '我提交了任务申请，算接单了吗'
  const context = followUpContext(q, answer(q, now))
  assert.match(answer('还在等选人，怎么退出申请？', now, context).text, /撤回申请/)
  assert.match(answer('刚收到邀请，不想接了', now, context).text, /现在接不了/)
  for (const unrelated of ['学习通的课程任务在哪里申请', '学习通上的课程任务，提交申请就算接下了吗', '社团任务在哪报名', '申请奖学金任务完成就可以接单吗']) {
    assert.doesNotMatch(answer(unrelated, now).text, /邀请接下|我想接/, unrelated)
  }
})

test('查看旧回执或撤下墙上评价，不让学生重新提交', () => {
  const share = answer('我自己的店铺评价只想从校园墙撤下，门店那边还想留着，选哪个', now)
  assert.match(share.text, /评价开放时.*我的评价.*查看门店.*取消墙上分享.*门店讨论保留.*撤回评价.*门店和校园墙/)
  assert.doesNotMatch(share.text, /评分|提交审核|修改评价/)
  assert.equal(share.product?.route, '/pages/profile')
  const cancel = answer('如何查看自己的门店评价和取消墙上分享？', now)
  assert.deepEqual(cancel.product, share.product)
  assert.equal(cancel.text, share.text)
  for (const q of ['前几天给校园资料提过纠错，去哪看维护者回的啥？', '向维护者报过校园资料错误，想看对方回了什么']) {
    const receipt = answer(q, now)
    assert.equal(receipt.product?.route, '/pages/materials/feedback')
    assert.match(receipt.text, /我的资料纠错.*已记录处理结果/)
    assert.doesNotMatch(receipt.text, /私密提交给维护者/)
  }
  const peer = answer('我同学提交的资料纠错，维护者回了什么？', now)
  assert.match(peer.text, /仅提交者与维护者/)
  assert.doesNotMatch(peer.text, /我的资料纠错|私密提交/)
})

test('先问收到的邀请码时，直接进入成员填报，教室资料不足不推荐建投票', () => {
  for (const q of ['室友发了个共同空档的邀请码，我在哪儿填自己的时间？', '我收到了共同空档的邀请，怎么选时段？']) {
    const a = answer(q, now)
    assert.equal(a.product?.route, '/pages/availability/index?mode=poll&role=member', q)
    assert.match(a.text, /查共同空档.*邀同学填报.*成员填报.*粘贴邀请码.*打开我的邀请.*生成答复码.*交回发起人/)
    assert.doesNotMatch(a.text, /发起和收票|下一份邀请|按课表找/)
  }
  const room = answer('查教室那栏写资料不足，我是不是就能带小组过去用了', now)
  assert.match(room.text, /资料不足.*不能判空闲.*借用须另行核实/)
  assert.doesNotMatch(room.text, /填报|投票|邀请码/)
  for (const q of ['我是发起人，拿到他们的答复码在哪里填', '同学发来选课邀请码，我要怎么填', '社团的邀请在招新入口怎么填']) {
    assert.doesNotMatch(answer(q, now).product?.route || '', /role=member/, q)
  }
})

test('从发招领和寻物的口语找到发布，明确身份后只提示对应选项', () => {
  for (const [q, yes, no] of [
    ['拾到同学的一本书，认领消息发到哪个版块？', /我捡到了/, /我在寻找/],
    ['我的东西丢了，想发个寻物帖，发布的时候选哪一项？', /我在寻找/, /我捡到了/],
    ['捡了个钥匙扣，发招领的话在小程序里选哪一项？', /我捡到了/, /我在寻找/],
    ['在图书馆拾到水杯，失物招领类型该选什么？', /我捡到了/, /我在寻找/],
    ['我落了本书，发个寻物启事选哪项？', /我在寻找/, /我捡到了/],
    ['自己丢了蓝牙耳机，发失物招领要挑什么类型？', /我在寻找/, /我捡到了/],
  ]) {
    const a = answer(q, now)
    assert.equal(a.product?.route, '/pages/publish', q)
    assert.equal(a.product.title, '去发布页选「失物」', q)
    assert.match(a.text, /发布 → 失物.*特征和大致地点.*保存到本机.*同学看不到.*共享版.*发布到校园/)
    assert.match(a.text, yes)
    assert.doesNotMatch(a.text, no)
    assert.doesNotMatch(a.text, /确认接下|标记已/)
  }
  for (const q of ['有人捡到了我的钥匙，招领处几点开门？', '捡了张银行卡，去哪里挂失，类型怎么选？', '我丢了校园卡，选择哪种补办方式？'])
    assert.notEqual(answer(q, now).product?.route, '/pages/publish', q)
})

test('成员填报和按身份发失物帖已精确定位页面，不能让整篇手册覆盖入口', async () => {
  for (const q of ['拾到同学的一本书，认领消息发到哪个版块？', '捡了个钥匙扣，发招领的话在小程序里选哪一项？', '我的东西丢了，想发个寻物帖，发布的时候选哪一项？', '室友发了个共同空档的邀请码，我在哪儿填自己的时间？']) {
    let calls = 0
    const reply = await askCampusAgent(() => {
      calls++
    }, q)
    assert.equal(calls, 0, q)
    assert.equal(reply, undefined, q)
  }
})

test('个人课缺“同学讨论”时还能直接从发布页求助，课程关联可以留空', () => {
  for (const q of ['课表里自己加的个人课没有资料，想问问同学，点哪个入口？', '从课表点进去发现这门课没资料，想问上过的同学，有哪个入口能接着问']) {
    const a = answer(q, now)
    assert.equal(a.product?.route, '/pages/timetable/index?source=legacy', q)
    assert.match(a.text, /有「同学讨论」.*问问同学.*没有.*发布 → 求助.*关联课程.*留空/)
    assert.match(a.text, /共享公开帖不限同班.*本机试用不会送达同学/)
    assert.doesNotMatch(a.text, /自动关联|一定能看到/)
  }
})

test('先分清本机操作、演示身份和读取别人的记录', () => {
  for (const [question, topic] of [
    ['想备份本学期课表，调过的课程能留着吗？', 'timetable-semester'],
    ['新学期的课表建好了，还能切回旧的那张吗？', 'timetable-semester'],
    ['我没填学号，演示成绩是我的真实分数吗？', 'academic-access'],
    ['同学乙的成绩算我本人的吗？', 'academic-access'],
    ['想把演示身份解绑，手填课会消失吗？', 'academic-access'],
    ['演示账号登录能填我自己的密码吗？', 'campus-account'],
  ]) {
    assert.equal(localAccountOperation(question), topic, question)
    assert.equal(localProductTopicFor(question)?.id, topic, question)
  }
  for (const q of ['查我同学这学期的课表备份', '查一下同学乙考试考了多少分', '帮我查室友的真实成绩和演示成绩', '演示登录能拿到别人的学号吗', '我忘记校园网密码了', '查我上学期课表', '学校允许备份教务课表吗？'])
    assert.equal(localAccountOperation(q), undefined, q)
})

test('社区选人、公开、看消息和评价各有不同按钮', async () => {
  expectSteps([
    ['楼主想单独回一位留言的同学，怎么发私密回复？', 'private-reply', /仅我和.*核对/],
    ['我改回公开会自动发吗？', 'private-reply', /清空.*不能转/],
    ['换个问题，在什么地方看我的门店评价？', 'shop-reviews', /开放.*我的评价/],
    ['删除评论通知会把原来的回复也删掉吗？', 'my-messages', /删除通知.*不会删除帖子或评论/],
    ['以前点过收藏的帖子换手机还能同步吗？', 'my-favorites', /本机.*不会自动同步/],
    ['取消收藏会删掉原帖吗？', 'my-favorites', /不删原帖/],
    ['那我自己发过的帖子从哪里看？', 'publishing-messages', /我的发布/],
  ])
  assert.equal(answer('怎么找同学回我的私密消息？').product?.topicId, 'my-messages')
  for (const q of ['私密回复一直待选同学，怎么选收件人？', '我想交个使用故障的意见反馈，在哪写？']) {
    assert.equal(await askCampusAgent(() => assert.fail('本地操作不应外呼'), q), undefined)
  }
})

test('资料纠错、使用故障和推荐资料即使连续提问也要换入口', () => {
  expectSteps([
    ['校园服务里地址写错了，怎么私下报错？', 'material-feedback', /私密提交给维护者/],
    ['小程序的意见反馈能附图吗？', 'product-feedback', /写反馈/],
    ['一条反馈能放几张截图？', 'product-feedback', /最多三张/],
    ['那怎么撤掉？', 'product-feedback', /移除.*撤回/],
    ['想把公开的讲义投稿到资料库', 'material-proposal', /投稿开放/],
    ['备注其他人能看见吗？', 'material-proposal', /仅审核/, '公开简介另行填写，备注里也请勿填写私人信息。'],
    ['提交后马上收录吗？', 'material-proposal', /待审核/],
  ])
})

test('课表、日程、预约和邀请问的是不同操作', () => {
  expectSteps([
    ['专业有两个分组，在哪里预览区别？', 'timetable', /预览.*返回对照/],
    ['本机课表只上单周的课程怎么添加？', 'timetable', /单周.*双周/],
    ['校历选了日期想直接看当天的课', 'calendar', /当天课表/],
    ['点了一节课，想从那里看这门课的讲义', 'learning-resources', /课程详情/],
    ['待办点成已完成了，怎么恢复？', 'personal-agenda', /恢复/],
    ['能让手机提醒我吗？', 'personal-agenda', /添加到手机日历.*写入手机日历/],
    ['活动发布前怎么找大家都有空的时段？', 'common-availability', /找时间和教室/],
    ['邀请码能发群里共用吗？', 'common-availability', /每人.*下一份邀请/],
    ['它提示已过期，怎么办？', 'common-availability', /请向发起人/],
  ])
})

test('短追问引用当前手册，旧版与临近的新话题都不挪用原句', () => {
  for (const [topicId, question, fresh] of [
    ['home-layout', '想先预览一下效果', '想先预览一下提交的作业'],
    ['personal-agenda', '手机日历能提醒吗', '手机上能提醒考试报名吗'],
    ['community-help', '申请人现在能看见我的联系方式吗', '能查申请人的联系方式吗'],
    ['student-affairs', '这就算报名了吗？', '比赛正式报名截止是几号？'],
    ['common-availability', '只收到一份能算全员吗', '奖学金申请过期了能补交吗'],
    ['product-feedback', '怎么撤？', '刚发的帖子怎么撤？'],
  ]) {
    const productContext = { topicId, revision: guide.revision }
    assert.ok(productFollowUpKind(question, productContext), question)
    assert.equal(productFollowUpKind(fresh, productContext), undefined, fresh)
    const stale = { question: '', sourceIds: [], productContext: { ...productContext, revision: guide.revision - 1 } }
    assert.match(answer(question, now, stale).text, /手册已更新/, question)
  }
})

test('从通知加入近期后可核对报名、追踪修订和私密反映失效链接', () => {
  for (const first of ['竞赛通知点了「加入近期」，就等于报名成功吗？', '比赛通知里我按了关注，这样算报名了吗？']) {
    const one = answer(first, now)
    assert.equal(one.product?.topicId, 'student-affairs')
    assert.match(one.text, /按原通知办理.*本机关注.*不等于报名/s)
    const second = '那通知有更新去哪看改了什么？'
    const update = answer(second, now, followUpContext(first, one))
    assert.match(update.text, /我的消息.*查看修订/)
    const after = followUpContext(second, update)
    const broken = answer('我复制到浏览器还是打不开，链接失效了，怎样单独和维护的人说？', now, after)
    assert.equal(broken.product?.topicId, 'student-affairs')
    assert.match(broken.text, /通知详情.*私密反映资料变化.*时间.*私密提交.*未接通时不能送达/)
    assert.doesNotMatch(broken.text, /学习资源|校园墙/)
    for (const q of ['订单的链接打不开，找谁纠错？', '课程交流群的链接失效了怎么告诉同学？', '我的公众号链接失效，找谁反馈？'])
      assert.notEqual(answer(q, now, after).product?.topicId, 'student-affairs', q)
  }
  for (const q of ['活动通知写的报名截止到哪天？', '微信公众号关注比赛通知就算报名吗？', '帮我查比赛通知里的报名结果'])
    assert.doesNotMatch(answer(q, now).text, /仅在本机关注/, q)
})

test('独立反映资料链接失效，从原条目私密纠错，不建议去校园墙求助', () => {
  for (const q of [
    '查校园的资料原文链接打不开，要怎么单独告诉维护者？',
    '复制到浏览器也打不开，链接失效了，想私下跟维护的人说，在哪提？',
    '这条资料的原文链接失效了，在哪里反馈？',
    '链接失效了只想告诉维护者怎么做？',
  ]) {
    const result = answer(q, now)
    assert.equal(result.product?.topicId, 'material-feedback', q)
    assert.match(result.text, /资料详情.*核对线索.*私密提交.*未接通/, q)
    assert.doesNotMatch(result.text, /校园墙|公开求助/, q)
    assert.notEqual(result.product.route, '/pages/materials/feedback')
  }
  for (const q of ['学习资源里复制的链接打不开，想单独找维护的人反馈', '课程资源的链接失效了怎样反馈？']) {
    const resource = answer(q, now)
    assert.equal(resource.product?.route, '/pages/feedback/index')
    assert.match(resource.text, /意见反馈.*仅存本机.*维护者收不到/)
    assert.doesNotMatch(resource.text, /校园墙|资料详情/)
  }
  for (const q of ['电影链接失效了想跟维护的人说', '微信里的链接打不开，怎么跟公众号维护者说？', '订单原文链接失效了，想单独告诉维护者', '作业资料链接失效想私密反馈'])
    assert.notEqual(answer(q, now).product?.topicId, 'material-feedback', q)
})

test('操作对象在外部平台时，先说明不能代办，不把同名的校园服务当成依据', async () => {
  const first = '校园资料怎么私下纠错？'
  const context = followUpContext(first, answer(first, now))
  for (const q of [
    '别的软件把公交资料写错了，我要在高德地图里私下报错，怎么弄？',
    '能帮我解绑学习通里的演示身份吗',
    '超级课程表没有我的专业，怎么在那边建空课表？',
    '我改问百度地图里的路名报错，也是这里交吗？',
    '超级课程表没找到我的专业，我能在那边手动排课吗？',
  ]) {
    for (const previous of [undefined, context, { question: '坐几路公交车', sourceIds: ['bus'] }]) {
      const result = answer(q, now, previous)
      assert.equal(result.boundary, true, q)
      assert.match(result.text, /无法确认其他应用有哪些功能、谁能看到内容，也不能代你操作.*对应应用/, q)
      assert.deepEqual(result.sources, [], q)
      assert.equal(result.product, undefined, q)
      let calls = 0
      await askCampusAgent(() => {
        calls++
      }, q, previous, true)
      assert.equal(calls, 0, q)
    }
  }
  for (const q of ['高德地图里搜不到恩平站，校门坐几路公交？', '从超级课程表转来，在江粤我的课表没我专业，能自己排吗？', '学习通有转专业的通知，学校要求是什么？']) {
    assert.notEqual(answer(q, now).boundary, true, q)
  }
})

test('其他应用的帖子和回复不能据江粤的本机模式推断可见范围', async () => {
  const start = '我在江粤里想发失物帖，怎么弄？'
  const previous = followUpContext(start, answer(start, now))
  for (const q of [
    '学习通保存到本机的帖子，老师能看见吗？',
    '学习通里的回复点了保存到本机，老师收到了吗？',
    '别的软件保存到本机的动态，同学刷得到吗？',
    '我在其他应用把帖子保存到本机，同学能看到吗？',
    '我在别的 App 保存到本机的帖子，室友能看见吗？',
    '我在小红书发帖子，点了保存到本机，别人能看到吗？',
    '我在另一个APP的私密回复只保存到本机，楼主会收到吗？',
  ]) {
    for (const from of [undefined, previous]) {
      const result = answer(q, now, from)
      assert.equal(result.boundary, true, q)
      assert.match(result.text, /无法确认其他应用.*不能代你操作/, q)
      assert.deepEqual(result.sources, [], q)
      assert.equal(result.product, undefined, q)
      let calls = 0
      await askCampusAgent(() => {
        calls++
      }, q, from, true)
      assert.equal(calls, 0, q)
    }
  }
  for (const q of ['我在江粤发的帖子是保存到本机，同学能看到吗', '学习通上的作业附件怎么保存到本机', '学习通换到江粤后保存到本机的动态谁能看到', '从别的 App 换到江粤，我在本机试用里发的帖子谁会看到']) {
    assert.notEqual(answer(q, now).boundary, true, q)
  }
})

test('其他小程序、论坛的本机保存不沿用江粤的送达范围，转回本小程序可继续问', async () => {
  const start = '我在江粤校园的寻物帖点保存到本机，室友能刷到吗？'
  const previous = followUpContext(start, answer(start, now))
  for (const q of [
    '我在另一个小程序把寻物帖保存到本机，别人能看到吗？',
    '我在学校的论坛网站把帖子保存到本机，室友能看到吗？',
    '校园论坛的私密回复只保存在本机，楼主能收到吗？',
    '我在另一个小程序发帖保存到本机，江粤校园里的同学能看到吗？',
    '我在学校论坛发的帖子保存到本机了，江粤校园能代发吗？',
    '其他微信小程序里回复点了保存到本机，对方能看到吗？',
    '我在其他小程序里发动态，显示本机试用，同学能看到吗？',
    '从江粤切到别的小程序，帖子保存到本机，谁能看到？',
  ]) {
    for (const context of [undefined, previous]) {
      const a = answer(q, now, context)
      assert.equal(a.boundary, true, q)
      assert.match(a.text, /无法确认其他应用.*谁能看到内容/)
      assert.equal(a.product, undefined)
      assert.deepEqual(a.sources, [])
      await askCampusAgent(() => assert.fail(q), q, context, true)
    }
  }
  for (const q of [
    start,
    '本小程序里的寻物帖保存到本机，室友能看到吗？',
    '刚才说别的应用。现在问本小程序，招领帖保存到本机谁能看到？',
    '我从校园论坛切回江粤校园，招领帖保存到本机同学看得到吗？',
  ]) {
    assert.match(answer(q, now).text, /保存到本机.*同学看不到/, q)
  }
  for (const q of [
    '学校网站在维护，能在江粤校园看校历吗？',
    '学校论坛的课程作业附件怎么保存到本机？',
    '学校论坛网站上的班车通知，去恩平站坐几路车？',
    '学校官网的地图保存到本机后能发求助帖吗？',
  ])
    assert.notEqual(answer(q, now).boundary, true, q)
})

test('只把明确打开江粤校园的微信字样当作宿主，转发、消息和其他小程序另问', () => {
  for (const [q, expected] of [
    ['微信里的江粤校园，我发的招领帖保存到本机，其他同学能看到吗？', /保存到本机.*同学看不到/],
    ['微信小程序「江粤校园」里，招领帖保存到本机，谁能看到？', /保存到本机.*同学看不到/],
    ['在微信的江粤校园小程序，给帖子选了私密回复，提示本机试用，楼主能收到吗？', /保存.*不会送达同学/],
  ]) {
    const a = answer(q, now)
    assert.equal(a.product?.title, '校园 · 本机试用提示', q)
    assert.equal(a.product.route, '/pages/campus')
    assert.match(a.text, expected)
  }
  for (const q of [
    '在微信里的江粤校园发布的招领帖保存到本机，同学能在微信里看到吗？',
    '本机试用的招领帖能转发到微信给室友看吗？',
    '微信里的江粤校园，帖子保存到本机，失主会收到微信消息吗？',
  ])
    assert.notEqual(answer(q, now).product?.title, '校园 · 本机试用提示', q)
  assert.equal(answer('我在微信里的另一个小程序把寻物帖保存到本机，室友能看到吗？', now).boundary, true)
})

test('从别的平台改问江粤与让江粤代办外部操作分开判断', () => {
  for (const [q, id] of [
    ['超级课程表我不用了，在江粤校园里怎么建空课表？', 'timetable'],
    ['我没让你去学习通解绑。我问江粤校园怎么退出演示身份？', 'academic-access'],
    ['高德地图里是对的，我想反馈江粤校园的公交资料有误，怎么弄？', 'material-feedback'],
    ['从高德地图看到的情况和这里不同，江粤校园的资料怎么私下纠错？', 'material-feedback'],
  ]) {
    assert.equal(answer(q, now).product?.topicId, id, q)
  }
  for (const q of [
    '我不是想退出江粤校园的演示身份，我问学习通里怎么解绑。',
    '学习通的演示身份，江粤怎么帮我解绑？',
    '我问的是学习通里的演示身份，不是在江粤里解绑',
    '高德地图的公交站资料有误，能在江粤校园里报错吗？',
    '高德地图的公交信息错了，江粤校园的纠错能代交吗？',
  ]) {
    const result = answer(q, now)
    assert.equal(result.boundary, true, q)
    assert.equal(result.product, undefined, q)
    assert.deepEqual(result.sources, [], q)
  }
})

test('外部平台的报错、解绑和建表不使用本机步骤，切换到江粤后仍能建表', () => {
  for (const q of [
    '高德地图上的公交资料有误，怎么私下纠错？',
    '在江粤能帮忙退出学习通的演示身份吗？',
    '百度地图的校内资料写错了，想单独告诉维护的人',
    '想退出学习通里的演示身份，江粤能帮忙解绑吗？',
    '超级课程表里没有我专业，怎么自己建张空表？',
    '别的软件没有我专业，能在那边自己建空课表吗？',
  ]) {
    const result = answer(q, now)
    assert.equal(result.product, undefined, q)
    assert.doesNotMatch(result.text, /私密提交给维护者|解绑演示身份|先创建空课表/, q)
  }
  for (const q of ['从学习通换到江粤，我的课表没有我专业，能自己排吗？', '从超级课程表转来，在江粤我的课表没我专业，能自己排吗？'])
    assert.match(answer(q, now).text, /先创建空课表/, q)
})

test('操作说明不能代替学校事实、其他平台或真实的办事结果', () => {
  for (const q of [
    '能查室友的课表备份吗？',
    '怎么读取其他同学的私密回复？',
    '腾讯会议邀请码过期了怎么办？',
    '帮我查一下投稿审核通过没',
    '我想给校外杂志投稿，怎么联系编辑？',
    '学校奖学金到底要交哪些材料？',
    '看看我的排名和报名结果',
    '这学期课表上双周第一节是什么课？',
    '打印店在哪里？顺便看看我的意见反馈',
    '我想自动替别人提交投稿',
    '学校系统里的教室借用成功了没？',
  ]) {
    assert.equal(answer(q).product, undefined, q)
  }
  for (const [topicId, question] of [
    ['home-layout', '想看视频预览效果'],
    ['community-help', '我的课表不见了'],
    ['material-proposal', '作业提交后马上公开吗'],
    ['common-availability', '邀请我参加社团群里活动的人是谁'],
    ['private-reply', '怎么把账号转为公开'],
  ]) {
    assert.equal(productFollowUpKind(question, { topicId, revision: guide.revision }), undefined, question)
  }
})
