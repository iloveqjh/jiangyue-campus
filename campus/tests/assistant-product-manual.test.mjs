/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const answer = createCampusTurnAnswerer([])

test('预览动作不会查询，使用指引能回到实际输入入口', () => {
  const motion = answer('助手动作在哪预览？')
  assert.match(motion.text, /展开对话.*助手动作.*查资料.*不会发起查询.*助手.*输入.*查校园/)
})

test('首页区块、日程与收藏都能区分显示范围和实际保存结果', () => {
  assert.match(answer('首页布局怎么改？').text, /近期事务.*保存首页.*本机.*不会自动同步/)
  assert.match(answer('我的日程怎么用？').text, /关掉「全天」.*「开始时间」.*最近要做.*一条.*我的日程/)
  assert.match(answer('我的收藏').text, /不可访问.*可能.*不能据此判断.*取消/)
})

test('收取答复与出现时段汇总有不同条件', () => {
  const vote = answer('查共同空档')
  assert.match(vote.text, /收取答复.*已答人数.*三份.*时段汇总.*两人.*两份/)
})

test('发帖、寻物和下一步都先分清共享发布和只保存在本机', () => {
  const draft = answer('发帖子要怎么发？')
  const next = answer('接下来呢？', new Date(), { question: '发帖子要怎么发？', productContext: draft.product, sourceIds: [] })
  for (const result of [draft, next, answer('发布页怎么发个失物招领？')]) {
    assert.match(result.text, /保存到本机.*(?:当前设备|同学看不到|本机可见)/)
    assert.match(result.text, /共享.*发布到校园/)
  }
  assert.match(draft.text, /草稿.*未发/)
  assert.match(draft.text, /回收站.*期限.*永久删除/)
})

test('发私密回复先核对接收人，结束私密不会把草稿直接公开', () => {
  const result = answer('在帖子里怎么只回复一位同学？')
  assert.equal(result.product?.route, '/pages/campus')
  assert.match(result.text, /留言.*「回复」.*仅我和.*核对.*私密发送/)
  assert.match(result.text, /待选同学.*不能发送.*不会.*公开/)
  assert.match(result.text, /清空.*草稿.*不能转.*公开/)
  assert.match(result.text, /本机.*不会送达/)
})

test('给开发者的截图和已有资料纠错走不同页面，离线保存不代表送达', () => {
  const result = answer('小程序的使用故障，意见反馈入口在哪里？')
  assert.equal(result.product?.route, '/pages/feedback/index')
  assert.match(result.text, /写反馈.*使用故障.*添加截图.*三张/)
  assert.match(result.text, /仅存本机.*维护者收不到/)
  assert.match(result.text, /共享.*提交反馈.*我的反馈/)
  const correction = answer('怎么反馈资料错误？')
  assert.equal(correction.product?.route, '/pages/materials/feedback')
  assert.match(correction.text, /私密提交给维护者.*未接通.*不能送达/)
})

test('本机课程、每周事项、同学填报给出改动范围和确认条件', () => {
  assert.match(answer('课表怎么设置？').text, /预览.*返回对照.*班级通知.*添加个人课程.*双周.*保存课程/)
  assert.match(answer('怎么切换学期？').text, /本学期备份.*单次调整.*覆盖/)
  assert.match(answer('怎么只调一次课？').text, /查看变更.*撤销本次调整.*编辑课程/)
  const agenda = answer('我的日程怎么用？').text
  assert.match(agenda, /每周重复.*次数.*编辑这次.*恢复/)
  assert.match(agenda, /加入我的日程.*确认加入活动.*报名.*移出日程/)
  assert.match(agenda, /添加到手机日历.*提醒.*写入手机日历.*另/)
  const vote = answer('查共同空档').text
  assert.match(vote, /资料不足.*不会占用教室/)
  assert.match(vote, /每人.*邀请.*过期.*已答/)
})

test('学习资源和需另行开放的入口说明下一步与操作后果', () => {
  assert.match(answer('学习资源入口在哪里？').text, /进入课程讨论.*选课看讨论.*去校园墙求助/)
  const proposal = answer('资料投稿如何提交和修改？')
  assert.equal(proposal.product?.route, '/pages/profile')
  assert.match(proposal.text, /开放.*我的投稿.*校园办事或比赛.*学习资源/)
  assert.match(proposal.text, /整理成投稿草稿.*提交推荐.*待审核.*撤回投稿.*修改后重投/s)
  const review = answer('如何查看自己的门店评价和取消墙上分享？')
  assert.equal(review.product?.route, '/pages/profile')
  assert.match(review.text, /开放.*我的评价.*取消墙上分享.*保留.*撤回评价/)
})

test('账号演示、社区删除和事务办理的说明不能暗示真实办理结果', () => {
  assert.match(answer('忘记校园账号密码怎么找回？').text, /演示账号登录.*虚构.*忘记密码.*如何领取凭证/s)
  assert.match(answer('学业中心入口在哪？').text, /虚构.*解绑演示身份.*本机.*保留/)
  assert.match(answer('怎么开通社区？').text, /删除本人本机社区数据.*课表.*保留.*不可撤销/)
  const affair = answer('怎么加入近期？').text
  assert.match(affair, /报名截止.*比赛日期.*演示/)
  assert.match(affair, /勾选.*实际提交.*复制来源链接/)
})
