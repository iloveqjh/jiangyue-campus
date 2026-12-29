/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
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
