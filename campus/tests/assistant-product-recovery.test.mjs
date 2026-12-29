/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const answer = createCampusTurnAnswerer([])
const now = new Date('2026-12-28T08:00:00+08:00')

function ask(...texts) {
  let context
  return texts.map((text) => {
    const result = answer(text, now, context)
    context = followUpContext(text, result)
    return result
  })
}

test('失物帖和帖子下的私密留言，先按本机试用说明能否送达', async () => {
  for (const [q, expected] of [
    ['在本机试用里，我捡到把折叠伞，招领帖点了保存到本机，失主刷校园墙能看到吗？', /保存到本机.*同学看不到/],
    ['我发的寻物帖只保存在本机，捡到东西的人能刷到吗？', /保存到本机.*同学看不到/],
    ['帖子下我选的是私密，按钮却写保存，提示本机试用，这样对方收得到吗？', /本机试用.*保存.*不会送达同学/],
    ['本机试用下私密回复点了保存，楼主会收到吗？', /本机试用.*保存.*不会送达同学/],
  ]) {
    assert.equal(isCampusQuestion(q), true, q)
    const a = answer(q, now)
    assert.match(a.text, expected)
    assert.doesNotMatch(a.text, /维护者|已发送|自动同步|私密发送/)
    assert.equal(a.product?.route, '/pages/campus')
    let calls = 0
    await askCampusAgent(() => {
      calls++
    }, q)
    assert.equal(calls, 0)
  }

  const [, post] = ask('我怎么交意见反馈？', '招领帖点了保存到本机，失主能看到吗？')
  assert.match(post.text, /保存到本机.*同学看不到/)
  for (const q of ['被举报后管理员能不能看我私密回复原文？', '共享版校园墙里的私密回复，旁观的同学能看见吗？'])
    assert.match(answer(q, now).text, /双方.*授权管理员可核查/)
  for (const q of [
    '意见反馈只保存到本机，维护者收到吗？',
    '收藏的招领帖保存到本机，失主能看到我收藏了吗？',
    '本机试用里评价提交审核以后，同学能看到吗？',
    '不是在本机试用，发的私密回复点了保存，楼主能看到吗？',
    '长按招领帖图片保存到本机，失主能看到吗？',
    '本机试用里看不到以前同学的动态，是没开通吗？',
  ]) {
    assert.doesNotMatch(answer(q, now).text, /本机试用点「保存(?:到本机)?」/)
  }
  const [, switched] = ask('在私密对话里怎么改回公开？', '说的是本机试用里我捡到的招领帖，失主能看到吗？')
  assert.match(switched.text, /保存到本机.*同学看不到/)
  for (const q of ['本机试用里我发的求助帖全班刷得到吗？', '本机试用发了一条动态，其他同学能看见吗？']) {
    const a = answer(q, now)
    assert.equal(a.product?.route, '/pages/campus')
    assert.match(a.product.title, /本机试用/)
    assert.match(a.text, /保存到本机.*同学看不到/)
  }
})

test('只取消重复事项中的一天，不动别的周，也不声称能代改系统日历', () => {
  const [first, change] = ask('日程设了每周五开组会，我只取消这周的，其他周不动怎么弄', '上周已经写到手机日历，后来我在江粤改了时间，原来那条跟着变吗？')
  const [, next] = ask('我的日程怎么建每周重复事项？', '只想把明天这一次取消，下周还要')
  for (const answer of [first, next]) {
    assert.equal(answer.product?.route, '/pages/agenda/index')
    assert.match(answer.text, /当天.*更多.*取消这次.*确认取消.*其他/)
    assert.doesNotMatch(answer.text, /新建|编辑这次/)
  }
  assert.match(change.text, /不会自动同步.*另改或删除/)
  assert.doesNotMatch(ask('日程里面的活动帖我要取消报名')[0].text, /取消这次/)
  const [series] = ask('日程每周重复的事项我想全部取消')
  assert.doesNotMatch(series.text, /确认取消/)
  assert.match(series.text, /逐次操作/)
})

test('手滑把待办标成完成，问改回未完成时不新建或改校外系统', () => {
  const [restore] = ask('不小心把明天带伞这件事点成完成了，能改回未完成么，不想再建')
  assert.match(restore.text, /原事项.*恢复/)
  assert.doesNotMatch(restore.text, /新建/)
  assert.doesNotMatch(ask('学习通不小心点了完成，怎么改回没完成？')[0].text, /原事项/)
})

test('首页格子满时只替换一项，预览和保存分开，同一天两个签到入口只记一天', () => {
  const [full] = ask('首页几格都用满了，想换掉一格，别动别的，可以先看效果吗')
  assert.match(full.text, /更多.*编辑首页.*已有七个.*替换.*预览首页.*不保存.*保存首页/)
  const [lit] = ask('我在首页点亮后，签到与称号那边再签一次，同一天算两天吗')
  assert.match(lit.text, /签到与称号.*同一天.*一次/)
  assert.match(lit.text, /暂未开放/)
  assert.doesNotMatch(ask('微信首页换掉一格怎么预览？')[0].text, /预览首页/)
  assert.doesNotMatch(ask('讲座签到今天能签两次吗')[0].text, /签到与称号/)
})

test('跨专业约时间不收整份课表，单人填空答复和撤回都要交给发起人', () => {
  const [start, pass, none, withdraw] = ask('社团同学专业不同，想知道大家什么时候能一起开会，不想收整张课表', '刚复制的第一份能发群里一起填吗', '我是收到邀请的人，这几天都没空也要交吗', '已经发过去才发现填错了日期，能收回来吗')
  assert.equal(start.product?.topicId, 'common-availability')
  assert.match(start.text, /邀同学填报.*每人单独/)
  assert.match(pass.text, /单独.*下一份邀请/)
  assert.match(none.text, /没有空档.*确认并生成答复码.*发起人/)
  assert.match(withdraw.text, /生成撤回答复码.*复制撤回码.*发起人.*收取/)
  assert.doesNotMatch(ask('共同空档怎么建？', '刚发出去的帖子怎么撤回')[1].text, /撤回答复码/)
  assert.doesNotMatch(ask('共同空档怎么建？', '公众号发的消息怎么撤回')[1].text, /撤回答复码/)
  assert.doesNotMatch(ask('我不想填整张课表，帮我查室友什么时候有空')[0].text, /发起和收票/)
})

test('看见共同时间不代表所有人都答了', () => {
  const [missing] = ask('组里还有个人没填空闲，显示的时间就算全员有空吗？')
  assert.match(missing.text, /未答不能算能到.*三份答复/)
  assert.doesNotMatch(ask('我们组还有人没填问卷，活动报名算全员吗')[0].text, /时段汇总/)
})

test('原帖留言只让一人看时先核对对象，改口公开或在别处聊天不套用私密发送', () => {
  for (const q of ['校园墙有人在我帖子下面留言，我也想回他，但就给他一个人看，该怎么弄？', '帖子下好几条留言，怎么仅让那位同学看到我的回复？']) {
    const [reply, pending] = ask(q, '还在待选同学，按了会公开吗？')
    assert.ok(isCampusQuestion(q), q)
    assert.equal(reply.product?.route, '/pages/campus', q)
    assert.match(reply.text, /对方留言.*仅我和.*核对名字.*私密发送/)
    assert.match(reply.text, /本机.*不会送达/)
    assert.match(pending.text, /不能发送.*不会自动转公开/)
  }
  for (const q of ['微信群也有留言，能就给他一个人看吗？', '有人在帖子里留言，我不想只给他一个人看，想改公开', '有人留言，我想就给他一个奖品怎么办'])
    assert.doesNotMatch(ask(q)[0].text, /私密发送/, q)
})

test('多人认领时只跟一个人核对，保留选人失败和本机保存的后果', () => {
  const [single, waiting, saved] = ask('校园墙捡到水杯发了帖，有两个人认领，我只想问其中一位细节，不想让其他人看见', '弹出待选同学，能先发送吗？', '这里显示本机试用，只能点保存，那边能收到不？')
  assert.match(single.text, /对方留言.*仅我和.*名字.*私密发送/)
  assert.match(waiting.text, /不能发送.*不会自动转公开/)
  assert.match(saved.text, /本机试用.*不会送达/)
  assert.doesNotMatch(ask('微信里两个人认领，想只问其中一个，别让其他人看到')[0].text, /私密发送/)
})

test('任务从申请到受邀再切回发布人，区分谁还需要确认', () => {
  const [apply, decline, owner] = ask('我在任务帖点完我想接，申请也提交了，就算我接到了吗', '对方已经选了我，临时去不了，还没点确认，该怎么办', '换成我是发任务的人，协助者说做完了，他一按就结束吗还是我还要点')
  assert.match(apply.text, /提交申请.*邀请接下.*确认接下/)
  assert.match(decline.text, /现在接不了.*确认.*通知发布者/)
  assert.doesNotMatch(decline.text, /退出协助/)
  assert.match(owner.text, /发布者.*核实交接.*核对并确认完成/)
  assert.doesNotMatch(ask('我提交了任务申请，算接到了吗', '我接下后已经做了一半去不了了，怎么退出')[1].text, /现在接不了/)
  assert.doesNotMatch(ask('实习申请提交了算接到通知了吗')[0].text, /邀请接下/)
})

test('资料纠错和意见反馈分别核对送达，演示不要求留下真实电话', () => {
  const [item, receipt, issue, contact] = ask('校园服务里有家店的时间写旧了，怎么只告诉维护的人，别发评论', '它写着未连接共享资料，对面会看见吗', '另一个问题，小程序页面一直闪，想加截图说一下，在哪报？', '这里写着仅保存在本机，需要留真实电话才能得到答复吗？')
  assert.equal(item.product?.topicId, 'material-feedback')
  assert.match(item.text, /资料详情.*私密提交给维护者/)
  assert.match(receipt.text, /未接通.*不能送达/)
  assert.equal(issue.product?.route, '/pages/feedback/index')
  assert.match(issue.text, /使用故障.*截图/)
  assert.match(contact.text, /维护者收不到.{0,20}请勿填写真实联系方式/)
  assert.doesNotMatch(ask('我的意见反馈在哪里写', '帮我查维修店的电话')[1].text, /真实联系/)
  assert.doesNotMatch(ask('我的校园服务申请资料填错电话了，怎样反馈')[0].text, /私密提交给维护者/)
})

test('探店同名分店要核对，修改送审、上次通过的公开版和单条撤回各有边界', () => {
  const [store, edit, publicView, remove] = ask('探店有两家店名一样，想写评价，怎么确认是哪间分店？', '我能把上次通过的那条改改吗，还要审核吗', '新的还待审，原来那条仍公开，同学看到的是新版吗？', '我不想让两版继续公开，只撤下这一条怎么操作？')
  assert.equal(store.product?.topicId, 'shop-reviews')
  assert.match(store.text, /门店详情.*位置.*核实/)
  assert.match(edit.text, /修改.*提交审核/)
  assert.match(publicView.text, /上次.*公开.*待审.*本机/)
  assert.match(remove.text, /我的评价.*撤回评价.*门店和校园墙/)
  assert.doesNotMatch(ask('地图上有两家同名分店，怎么选？')[0].text, /提交审核/)
  assert.doesNotMatch(ask('如何查看我的门店评价？', '我的资料投稿待审，大家能看到吗？')[1].text, /上次过审/)
})

test('投稿退回后看原回执、再投、附图和审核备注，不把私密文字当公开介绍', () => {
  const [status, revise, photos, note] = ask('刚试用资料投稿，新店的稿子被打回来了，哪儿看原因', '看到了，想接着改，原回执还能保留吗', '那几张门面照会一块带过来吗', '给审核者的备注会公开成介绍吗')
  assert.match(status.text, /我的投稿.*退回原因/)
  assert.match(revise.text, /修改后重投.*作为新投稿.*原回执保留/)
  assert.match(photos.text, /只带回文字.*重新选择.*无法附图/)
  assert.match(note.text, /仅审核者可见.*公开简介另行填写/)
  assert.doesNotMatch(ask('资料投稿怎么填', '想修改公众号上次投稿的回执')[1].text, /修改后重投/)
})

test('问清理本机社区数据时给出删除范围和风险，卡片指向核对页面', () => {
  for (const question of ['我想清掉本机社区数据，会删掉个人课表吗？', '怎么清理这台手机上的社区数据？']) {
    const [result] = ask(question)
    assert.equal(result.product?.route, '/pages/profile/data')
    assert.match(result.product.title, /数据与隐私/)
    assert.match(result.text, /删除本人本机社区数据.*课表.*保留/)
    assert.match(result.text, /意见反馈.*截图.*删除/)
    assert.match(result.text, /独立演示.*保留/)
    assert.match(result.text, /删除本人云端数据.*不可撤销/)
  }
})

test('未给出误删对象时先问清楚，明确对象后不沿用笼统提示', () => {
  for (const text of ['那个我不小心删了，还能恢复吗？', '刚才误删了这一条，能找回来吗', '手滑把它删掉了怎么办']) {
    const [unsure, post] = ask(text, '我自己发的帖子删了，能在回收站找回吗？')
    assert.equal(isCampusQuestion(text), true)
    assert.equal(unsure.product, undefined)
    assert.match(unsure.text, /哪.{0,9}帖子、通知、日程/)
    assert.match(post.text, /回收站/)
  }
  for (const text of ['把这条公交线路删掉了怎么找回？', '误删那个微信好友怎么恢复', '我刚刚删掉的这条评论能恢复吗']) {
    assert.doesNotMatch(ask(text)[0].text, /哪.{0,9}帖子、通知、日程/)
  }
})

test('资料纠错私密可见与程序故障反馈分开，分辨提交前后', () => {
  const [report, audience, pictures, sent] = ask('校园服务里商家写的营业时间和现场不一样，在哪告诉维护者？', '共享收件箱接通后，其他学生也能看到这条吗？', '另外，小程序闪退，我给反馈加错了截图，提交前能拿掉吗？', '提交完才发现，能把整单撤回吗')
  assert.equal(report.product?.topicId, 'material-feedback')
  assert.match(report.text, /资料详情.*变化.*私密提交/)
  assert.match(audience.text, /仅提交者与维护者可见/)
  assert.equal(pictures.product?.route, '/pages/feedback/index')
  assert.match(pictures.text, /提交前.*移除/)
  assert.match(sent.text, /提交后.*没有整单撤回/)
  const [, changed] = ask('意见反馈怎么发？', '我给校外商店的订单提交完了能撤回吗？')
  assert.doesNotMatch(changed.text, /整单撤回按钮/)
  assert.notEqual(ask('打印店在哪，另外我想报小程序闪退，截图怎么移除')[0].product?.topicId, 'product-feedback')
})

test('学生等纠错回信时不承诺时限，重新投稿仍以入口开放为前提', () => {
  const [waiting] = ask('资料显示等待维护者处理，多久一定能收到回复？')
  assert.match(waiting.text, /还没回复.*(?:没有|不能|未).{0,8}(?:时限|时间|保证)/)
  const [retry] = ask('投稿被退回，再投能带回之前的照片吗？')
  assert.match(retry.text, /投稿开放时.*我的投稿.*修改后重投.*只带回文字.*照片/)
})

test('星标帖子可沿用收藏状态和本机范围，改找自己发过的帖后看草稿', () => {
  const [where, hidden, phone, mine, draft] = ask('之前给校园帖子点了星，去哪里翻出那条？', '有一条写着内容已不可访问，是不是我自己取消了收藏？', '那换台手机登录这些星星能跟着过去吗？', '不找收藏了，我以前写完发出去的帖在哪找？', '其中有一篇只显示草稿已保存在本机，是不是已经发出去了？')
  assert.equal(where.product?.route, '/pages/profile')
  assert.match(where.text, /我的内容.*我的收藏/)
  assert.match(hidden.text, /隐藏.*不能据此判断/)
  assert.match(phone.text, /保存在本机.*不会自动同步/)
  assert.equal(mine.product?.route, '/pages/profile')
  assert.match(mine.text, /我的发布/)
  assert.match(draft.text, /草稿.*本机.*还未发出/)
  assert.equal(isCampusQuestion('页面写着草稿已保存在本机，其他同学能看到这条吗？'), true)
  assert.match(ask('发布页说草稿已保存在本机，其他同学能看到吗')[0].text, /还未发出/)
})

test('星标不会接管站外内容、门店星级、聊天记录或他人收藏', () => {
  for (const question of ['哪里看室友收藏的校园帖子？', '微信帖子点星星以后去哪翻？', '我给门店点了五星，要在哪看？', '换台手机登录能带着微信星标联系人吗？', '换设备能同步聊天记录吗？']) {
    const [, next] = ask('我的收藏在哪看？', question)
    assert.notEqual(next.product?.topicId, 'my-favorites', question)
  }
})

test('每周换地点、双周改时间与撤销一节课是三个不同的入口', () => {
  const [room] = ask('本机课表的课每周都换教室，我要怎么改？')
  assert.match(room.text, /编辑课程.*上课地点.*教学周次.*保存课程/)
  const [even] = ask('这门课以后每个双周都要改时间，得一节节改吗？')
  assert.match(even.text, /编辑课程.*单周和双周.*保留不变的周次.*添加个人课程.*节次.*保存课程/)
  assert.doesNotMatch(even.text, /只改这一次/)
  const [undo] = ask('我把一节课调错了，课表里在哪撤销？')
  assert.match(undo.text, /回原周.*查看变更.*撤销本次调整.*确认撤销/)
  for (const q of ['室友的课每个双周该去哪个教室', '这门课每双周上课在哪个教室？', '每周排练改时间要通知老师吗', '教务课表每双周都改时间，小粤能代改吗']) {
    assert.doesNotMatch(ask(q)[0].text, /编辑课程/, q)
  }
})

test('建表和看校历不用开通社区，换学期不等于覆盖原课', () => {
  assert.match(ask('课表里面找不到对应专业，能自己从头排吗？')[0].text, /先创建空课表.*添加个人课程/)
  const [calendar] = ask('没开通社区，可以看学校校历吗，怎么进？')
  assert.match(calendar.text, /无需开通社区.*查校园.*校历/)
  const [, old, backup] = ask('想提前安排下学期，本机课表怎么新建学期？', '原来那份会被清掉吗？', '那先留个备份怎么做？')
  assert.match(old.text, /旧学期课程和调整会保留/)
  assert.match(backup.text, /课表设置.*本学期备份.*保存一份备份/)
})

test('站内通知读完仍在列表，删掉回复提醒也不删除评论', () => {
  const [read] = ask('站内通知红点好多，能一次标成已读但都留着吗？')
  assert.equal(read.product?.route, '/pages/messages')
  assert.match(read.text, /一键已读.*仍留在列表/)
  const [remove] = ask('原帖还要留着，我删掉那条回复通知会不会把评论也删了？')
  assert.equal(remove.product?.route, '/pages/messages')
  assert.match(remove.text, /删除通知无法恢复.*不会删除帖子或评论/)
})

test('回复框里只给一位同学看和只撤下自己墙上评价是不同操作', () => {
  const [reply] = ask('给别人留言只想那位同学看见，回复框里选什么？')
  assert.equal(reply.product?.route, '/pages/campus')
  assert.match(reply.text, /仅我和.*核对名字.*私密发送/)
  assert.match(reply.text, /本机.*不会送达/)
  const [review] = ask('我想让评价还留在门店，校园墙那条不展示，怎么操作？')
  assert.equal(review.product?.route, '/pages/profile')
  assert.match(review.text, /取消墙上分享.*门店讨论保留/)
  assert.match(review.text, /撤回评价.*门店和校园墙/)
})

test('申请是任务的第一步，不能把申请或发布者的邀请说成已接下', () => {
  const text = '我在任务帖点了我想接，申请完就算我接到了吗？'
  assert.equal(isCampusQuestion(text), true)
  const [reply] = ask(text)
  assert.equal(reply.product?.route, '/pages/campus')
  assert.match(reply.text, /提交申请.*等发布者选人.*邀请接下.*确认接下.*才进入进行中/)
})

test('外部通知、他人的评价与无关申请不提供本人操作', () => {
  for (const text of ['微信回复通知怎么删除？', '帮我把室友的站内通知一次标成已读', '删掉其他同学的校园墙评价只留在门店', '奖学金申请完就算拿到了吗？', '我想看别人给同学写的私密内容']) {
    assert.ok(!ask(text)[0].product, text)
  }
})

test('过期、处置中和永久删除不能套用刚移入回收站的恢复步骤', () => {
  for (const [q, status] of [
    ['我发的帖子进回收站后显示已过恢复期限，还能救回来不？', /已过恢复期限.*不能恢复/],
    ['校园墙回收站里的帖子过期了，是不是点不了恢复了？', /已过恢复期限.*不能恢复/],
    ['我那条回收站里的帖子写着当前处置状态不允许恢复，这时能恢复吗？', /处置.*不允许恢复/],
    ['回收站的帖子永久删除了，有办法还原吗？', /永久删除.*无法恢复/],
  ]) {
    const [reply] = ask(q)
    assert.match(reply.text, status, q)
    assert.doesNotMatch(reply.text, /可立即恢复|点「恢复」|我的收藏/, q)
    assert.equal(reply.product?.topicId, 'publishing-messages', q)
    assert.ok(isCampusQuestion(q))
  }
  for (const q of ['回收站里的帖子还没过期，怎么恢复', '我的回收站里帖子明天过期了，现在怎么还原？', '回收站帖子永久删除之前怎么恢复？'])
    assert.match(ask(q)[0].text, /期限内点「恢复」/, q)
  assert.doesNotMatch(ask('微信里回收站那个帖子过期了怎么恢复')[0].text, /我的回收站|已过恢复期限/)
})

test('刚发的帖子进了回收站，优先指向恢复操作，同时保留普通找帖路径', () => {
  for (const q of ['我发的帖子刚扔回收站了，想恢复怎么弄', '我刚刚发布的校园帖放进回收站了，在哪找回来？']) {
    assert.equal(isCampusQuestion(q), true, q)
    const [reply] = ask(q)
    assert.equal(reply.product?.route, '/pages/profile')
    assert.match(reply.text, /立即恢复.*我的 → 更多入口 → 我的回收站.*期限内.*恢复.*确认.*永久删除后无法恢复/)
  }
  const [posted] = ask('我刚刚发布的校园帖在哪里能看到？')
  assert.match(posted.text, /我的发布/)
  assert.doesNotMatch(posted.text, /回收站/)
  for (const q of ['相册里的回收站怎么恢复我的照片？', '室友的校园帖进回收站了，我怎么替他恢复？'])
    assert.doesNotMatch(ask(q)[0].text, /我的回收站/)
})

test('单次改期沿用刚说清的时刻，先算时间再让本人核对保存', () => {
  for (const [detail, move, start, expected] of [
    ['我的日程里想定成晚上七点，不要全天，时间在哪里选？', '这是每周都有的事，只想下周那次提前一小时呢', '19:00', '18:00'],
    ['日程每周五晚上八点半怎么设？', '只想改这一次，推迟两小时', '20:30', '22:30'],
    ['新建事项要设为 09:10，全天怎么关，时间在哪选', '每周例会只想这周那次提前半小时', '09:10', '08:40'],
  ]) {
    const [first, edit] = ask(detail, move)
    assert.ok(first.text.includes(start), detail)
    assert.match(edit.text, /更多.*编辑这次.*保存/, move)
    assert.ok(edit.text.includes(expected), move)
    assert.doesNotMatch(edit.text, /已改|已保存|每周都改/, move)
    assert.equal(edit.product?.route, '/pages/agenda/index')
  }
  const move = '每周都有，只想下周那次提前一小时'
  for (const q of ['我的日程想选七点，全天怎么关？', '日程要么晚上七点要么晚上八点，时间在哪里选，全天要关吗', '日程想选 00:20，时间在哪里选，全天要关吗', '日程的手机日历提醒怎么开？'])
    assert.doesNotMatch(ask(q, move)[1].text, /\d{2}:\d{2}/, q)
  const q = '我的日程里想定成晚上七点，不要全天，时间在哪里选？'
  for (const next of ['我想只改这周这一次，不是提前一小时，是改到下午三点', '提醒提前一小时，日程本身时间不变', '换成早上的课表，想只改这周的提前一小时'])
    assert.doesNotMatch(ask(q, next)[1].text, /18:00/, next)
})

test('换专业分组能回到本人旧表，原调整保留，预览不等于已经使用', () => {
  const [pick, compare, cancel, retain] = ask('我想换本机课表的专业跟分组，该从哪儿点？', '有两个组，能先看看不同的课吗？', '先不选了，预览页怎么退出去，别改我原来那份', '等下周改选，我自己加的课会丢吗')
  assert.equal(pick.product?.route, '/pages/timetable/index?source=legacy')
  assert.match(pick.text, /课表设置.*专业与分组/)
  assert.match(compare.text, /组名.*预览.*返回对照.*不保存/)
  assert.match(cancel.text, /返回对照.*返回我的课表/)
  assert.match(retain.text, /保留.*个人课.*调整/)
  for (const q of ['开通社区之前能建空课表加选修课么', '我可以不进社区，在本机从零填课表吗']) {
    const [empty] = ask(q)
    assert.match(empty.text, /无需开通社区.*先创建空课表.*添加个人课程.*保存课程/, q)
  }
  for (const q of ['帮我直接换专业，教务系统会跟着换吗', '查下同学是哪个分组的', '报名新生比赛想换分组，在哪里换', '别人课表的教学分组和我的不同，怎么改他的'])
    assert.doesNotMatch(ask(q)[0].text, /专业与分组.*返回对照/, q)
})

test('切换模板前留底和换手机的边界明确，重叠课程只需看详情', () => {
  const [save] = ask('准备换专业模板，学期里临时调课的记录想先留个底以后再恢复，去哪弄？')
  assert.match(save.text, /本学期备份.*保存一份备份.*单次调整.*恢复我的备份/)
  const [device] = ask('换到新手机，同一个微信登上来能找回备份的课表吗')
  assert.match(device.text, /备份.*本机.*不会.*同步/)
  for (const q of ['周三课表有两门重叠，怎么查被压住那节课的教室？', '同一天的两门课叠一块了，想先看看下面那门的教室，时间不改']) {
    const [overlap] = ask(q)
    assert.equal(overlap.product?.route, '/pages/timetable/index?source=legacy')
    assert.match(overlap.text, /重叠.*课程.*详情.*教室/)
    assert.doesNotMatch(overlap.text, /确认调课|编辑课程/)
  }
  assert.doesNotMatch(ask('同学的两门课冲突了，帮忙看看他这节课在哪个教室')[0].text, /重叠.*详情/)
})

test('选定具体课次后，换成停一次、检查下周和撤销分别回答', () => {
  const [move, stop, future, undo] = ask('我这门课一周两次，只有周五那次要换教室，本机课表怎么弄？', '先别换教室！临时通知这次不上了呢', '那我停了下周还会有吗？', '又说照常，我已经点了停课，去哪里撤销？')
  assert.match(move.text, /原日期.*课次.*只改这一次.*确认调课/)
  assert.match(stop.text, /原日期.*停这一次.*确认停课/)
  assert.match(future.text, /只影响本机这次课.*下周/)
  assert.match(undo.text, /原周.*查看变更.*撤销本次调整.*确认撤销/)
  assert.doesNotMatch(undo.text, /食堂|删除课程/)
  assert.match(ask('我自己点了停课，没看到那格，在哪撤销？')[0].text, /查看变更.*撤销本次调整/)
  assert.match(ask('本机课表怎么给一次课换教室？', '停了下礼拜还会有吗')[1].text, /下周仍按/)
  assert.doesNotMatch(ask('学校上周停课了，通知怎么撤销？')[0].text, /撤销本次调整/)
  for (const q of ['活动报名这次不去了呢', '约的自习这次不去了', '同班同学的课会停吗', '学校下周真的停课吗']) {
    const [, next] = ask('本机课表里怎么给一次课换教室？', q)
    assert.doesNotMatch(next.text, /停这一次.*确认停课/, q)
  }
})

test('老师通知临时换地点，学生在自己的本机表上改口、确认后撤销，再问另一门常规课', () => {
  const inputs = [
    '实验这周临时改教室了，我想在自己课表上记一笔',
    '更正一下，那一堂课停了，还没动，点什么？',
    '如果已经按了确认，又通知正常上课，该怎么恢复？',
    '另外一门手填的课从下个月开始每周改时间，也是这样操作吗？',
  ]
  const results = ask(...inputs)
  const [move, stop, undo, weekly] = results
  assert.match(move.text, /原日期.*只改这一次.*确认调课.*只影响本机/)
  assert.doesNotMatch(move.text, /查看变更|编辑课程|学业中心/)
  assert.match(stop.text, /停这一次.*确认停课/)
  assert.doesNotMatch(stop.text, /确认调课|撤销本次调整/)
  assert.match(undo.text, /原周.*查看变更.*撤销本次调整.*确认撤销/)
  assert.doesNotMatch(undo.text, /停这一次|删除课程/)
  assert.match(weekly.text, /编辑课程.*教学周次.*不变的周次.*添加个人课程/)
  assert.doesNotMatch(weekly.text, /只改这一次|确认调课|停这一次/)
  assert.match(ask('我每周五都有课，这一次临时换教室，想在自己课表里记下')[0].text, /只改这一次/)
  for (const [i, result] of results.entries()) {
    const previous = i ? followUpContext(inputs[i - 1], results[i - 1]) : undefined
    assert.equal(isCampusQuestion(inputs[i], previous), true, inputs[i])
    assert.equal(result.product?.route, '/pages/timetable/index?source=legacy')
    assert.equal(result.academicKind, undefined)
  }
})

test('同样收到照常上课的更正，未确认只需返回，已确认才撤销', () => {
  const start = '本机课表里怎么给一次课换教室？'
  const pending = ask(start, '还没点确认停课，又说要照常上了，怎么恢复？')[1]
  assert.match(pending.text, /返回/)
  assert.doesNotMatch(pending.text, /查看变更|确认撤销|确认停课/)
  const saved = ask(start, '先前那节不上了，我按了确认，现在通知照常上，要咋弄？')[1]
  assert.match(saved.text, /原周.*撤销本次调整/)
  assert.doesNotMatch(saved.text, /停这一次/)
  assert.doesNotMatch(ask(start, '我按了确认，下周还是照常上吗？')[1].text, /撤销本次调整/)
})

test('课表操作不接管查记录、他人的课、核实停课或其他事项的确认', async () => {
  const start = '本机课表里怎么给一次课换教室？'
  const peer = '他自己加的课以后每周都换教室，也这么点吗？'
  const [first, other] = ask(start, peer)
  assert.match(other.text, /无法替别人改课/)
  assert.equal(other.product, undefined)
  await askCampusAgent(() => assert.fail('他人的安排应留在本机'), peer, followUpContext(start, first))
  for (const q of [
    '帮我查自己的课表，老师是不是临时换了教室？',
    '舍友自己的课表临时换教室了，要怎么记一下？',
    '教务记录里那节不上了，应该怎么选？',
    '那节课不上了吗？',
    '老师说那一节不上了，是真的吗？',
    '我已经按了确认，又通知照常上课，怎么撤销活动报名？',
  ]) {
    assert.notEqual(ask(start, q)[1].product?.topicId, 'timetable-occurrence', q)
  }
  const [mine] = ask('查我的教务课表，老师临时换教室了吗')
  assert.equal(mine.academicKind, 'timetable')
  assert.match(mine.text, /无法读取你的个人教务记录/)
  assert.doesNotMatch(ask('那节课不上了，我点什么')[0].text, /确认停课/)
})

test('想看之前的学期就切已有课表，先核对当前学期再备份', () => {
  for (const q of ['以前那学期的课表还能切回来看不，在哪切？', '课表想换回前一个学期，怎么选？', '我想翻回之前那个学期的课表，在哪切', '本机课表怎么切回原学期？']) {
    const [old] = ask(q)
    assert.equal(old.product?.topicId, 'timetable-semester', q)
    assert.match(old.text, /学期管理.*其他学期.*设为当前/, q)
    assert.doesNotMatch(old.text, /新建学期|新表为空|创建并设为当前|恢复我的备份/, q)
    assert.equal(isCampusQuestion(q), true, q)
  }
  const [both] = ask('我想切回上个学期的课表，先备份怎么操作？')
  assert.match(both.text, /核对当前学期.*本学期备份.*保存一份备份.*学期管理.*其他学期.*设为当前/)
  assert.doesNotMatch(both.text, /新建学期|新表为空/)
  assert.match(ask('能帮我查同学之前那个学期的课表吗？')[0].text, /无法查询他人/)
  const [, kept, backup] = ask('我想提前排一下下学期，本机课表去哪新建学期？', '原来那个会被清掉吗', '我想先备份一份，那个按钮在哪')
  assert.match(kept.text, /旧学期.*保留/)
  assert.match(backup.text, /核对当前学期.*本学期备份.*保存一份备份.*覆盖旧备份/)
  assert.doesNotMatch(backup.text, /创建并设为当前/)
  for (const q of ['下学期的课表还没创建，怎么新建学期？', '在本机课表新建学期，原先的课表会被覆盖吗？'])
    assert.match(ask(q)[0].text, /新建学期.*创建并设为当前/, q)
  for (const q of ['我想切回室友以前那学期的课表，在哪里切', '之前那次课表备份怎么恢复？', '想切回之前学期看成绩单，能帮我查吗？'])
    assert.doesNotMatch(ask(q)[0].product?.title ?? '', /切回旧课表/, q)
})

test('切回旧学期和保存本学期备份不以新建空表为第一步', () => {
  const [old] = ask('建完新学期现在是空表，我想切回上学期继续看，怎么弄')
  assert.equal(old.product?.topicId, 'timetable-semester')
  assert.match(old.product.title, /切回/)
  assert.match(old.text, /课表设置.*学期管理.*会保留.*其他学期.*设为当前/)
  assert.doesNotMatch(old.text, /新建学期|创建并设为当前|恢复我的备份/)
  const [backup] = ask('我想把现在的课表留一份备份，要去哪儿存')
  assert.equal(backup.product?.topicId, 'timetable-semester')
  assert.match(backup.product.title, /备份/)
  assert.match(backup.text, /课表设置.*本学期备份.*保存一份备份.*单次调整.*覆盖旧备份.*替换本学期/)
  assert.doesNotMatch(backup.text, /新建学期|学期管理/)
  const [newTerm] = ask('本机课表怎么开个新学期，还有原来的课表吗？')
  assert.match(newTerm.text, /新建学期.*旧学期/)
})

test('剩余几周换教室要保留其他周次，改口后再切到单次操作', () => {
  const [remaining, once] = ask('本机课表一门课后面每周都换教室，怎么一起改', '等下，班里刚说只换下周那一回，这个咋填')
  assert.equal(remaining.product?.topicId, 'timetable-occurrence')
  assert.match(remaining.product.title, /编辑课程/)
  assert.doesNotMatch(remaining.product.title, /只调课|一次/)
  assert.match(remaining.text, /备份.*保留不变的周次.*添加个人课程.*上课地点/)
  assert.match(once.text, /只改这一次.*确认调课/)
  assert.doesNotMatch(once.text, /添加个人课程/)
})

test('恢复误点完成、编辑一次和从原帖加入活动都不应提示新建重复记录', () => {
  const [restore, once, phone, join, remove] = ask('我的日程里有条还没办完的事，手快点成完成了，怎么改回来', '这条原来每周都有，我只想把这周的改到下午，在哪改', '把这次加进手机日历，后面那几周也都自动写进去吗', '换个事儿，看到校园里的活动帖，怎么把活动记到我的日程', '我再把它移出日程，别人看的活动帖子不会也没了吧')
  for (const reply of [restore, once, phone, join, remove]) {
    assert.equal(reply.product?.route, reply === join ? '/pages/campus' : '/pages/agenda/index')
    assert.equal(reply.product.isTab, reply === join)
    assert.doesNotMatch(reply.text, /新建事项|添加个人课程/)
    assert.doesNotMatch(reply.product.title, /添加个人事项/)
  }
  assert.match(restore.text, /原事项.*恢复/)
  assert.match(once.text, /编辑这次/)
  assert.match(phone.text, /只加这次.*不会自动同步/)
  assert.match(join.text, /活动帖.*加入我的日程.*确认加入活动.*不等于报名/)
  assert.match(remove.text, /移出日程.*不删原帖/)
  assert.match(ask('我的日程怎么新建一个个人事项？')[0].text, /新建事项/)
  assert.doesNotMatch(ask('作业系统手滑点成已完成怎么恢复？')[0].text, /原事项/)
})

test('校历改口后追问当天课表，卡片命名并定位最后确认的那天', () => {
  const first = '2026年10月10号按哪一天的课来上啊'
  const selected = '那我自己从校历选好日子了，在哪看当日的课'
  const [, fixed, room, next] = ask(first, '我看串了，是再后一个周六，17号那个', '那天我第一节到底去哪个教室', selected)
  assert.deepEqual(fixed.sources.map(s => s.sourceId), ['makeup-2026-10-17'])
  assert.match(room.text, /不能确认.*课次/)
  assert.equal(next.product?.route, '/pages/calendar/index?date=2026-10-17')
  assert.match(next.product.title, /10月17日/)
  assert.match(next.text, /当天课表/)
  assert.doesNotMatch(next.text, /下个月|回到今天/)
  assert.equal(ask(first, selected)[1].product?.route, '/pages/calendar/index?date=2026-10-10')
  for (const follow of ['我换了另一天，从校历选好日期在哪看当日的课？', '校历怎么回到今天？', '我在校历里选了11月5号，怎么查看那天的课表？']) {
    const [, other] = ask(first, follow)
    assert.doesNotMatch(other.product?.route ?? '', /2026-10-10/, follow)
  }
  const [, , afterChange] = ask(first, '我的消息在哪里？', selected)
  assert.doesNotMatch(afterChange.product?.route ?? '', /2026-10-10/)
})

test('漏签查看、纠错回执和待审稿分别指向已有记录', () => {
  const [history] = ask('本机版想看看这礼拜漏签了哪几天，去哪看')
  assert.match(history.text, /每日签到.*卡片.*本周记录.*不能代替.*考勤/)
  assert.match(history.product.title, /本周记录/)
  assert.doesNotMatch(history.text, /点「点亮」/)
  assert.match(ask('每日签到在哪？')[0].text, /点「点亮」/)
  const [receipt] = ask('我上次报过一个地点资料有错，到哪儿翻维护者的回复')
  assert.match(receipt.text, /我的资料纠错.*查回执.*还没回复.*未接通时不能送达/)
  const [withdraw] = ask('资料投稿还在等审核，我能先撤回来吗？')
  assert.match(withdraw.text, /投稿开放时.*我的投稿.*待审稿.*撤回投稿.*确认.*结束审核/)
  assert.doesNotMatch(withdraw.text, /新投稿|已撤回/)
  const [where, returned] = ask('想查我之前交的资料投稿，到哪里看？', '这里退回的那条能把原来的照片一起带过来再投吗？')
  assert.match(where.text, /投稿开放时.*我的投稿.*待审核.*已收录/)
  assert.doesNotMatch(where.text, /新投稿|提交推荐/)
  assert.match(returned.text, /我的投稿.*修改后重投.*另存原草稿和照片/)
  assert.doesNotMatch(ask('帮我查室友的投稿审核结果')[0].text, /我的投稿/)
})
