/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const answer = createCampusTurnAnswerer([])
const now = new Date('2026-12-22T12:10:00+08:00')

async function check(q, route, expected, previous) {
  const result = answer(q, now, previous)
  assert.match(result.text, expected, q)
  assert.equal(result.product?.route, route, q)
  assert.equal(isCampusQuestion(q, previous), true, q)
  assert.deepEqual(result.sources, [])
  await askCampusAgent(() => assert.fail(q), q, previous)
  return followUpContext(q, result)
}

test('私密草稿、已有私密对话和被举报后的核查范围分别解释', async () => {
  const page = '/pages/campus'
  const start = await check('我想在帖子下面单独回他，在哪选？', page, /留言下.*核对名字/)
  const draft = await check('还没发，想让大家都看得到，打好的那段能直接切过去吗？', page, /确认清空.*草稿.*重新填写/, start)
  const thread = await check('如果在私密对话里接着回复，也能改公开吗？', page, /^私密对话里的回复不能转为公开/, draft)
  await check('被举报的话，管理员能看到内容吗？', page, /双方.*举报.*授权管理员可核查/, thread)
})

test('只问已有私密对话时不引导转公开，切到别的对象时不套用清稿规则', async () => {
  await check('私密对话里这条回复可以转成公开吗？', '/pages/campus', /^私密对话里的回复不能转为公开/)
  await check('我的私密回复能直接改成公开吗？', '/pages/campus', /确认清空.*重新填写.*不能转为公开/)
  await check('被举报后管理员能不能看我私密回复原文？', '/pages/messages', /双方.*举报.*授权管理员可核查/)
  const start = await check('帖子下面怎么私密回复？', '/pages/campus', /私密发送/)
  await check('我不想公开，该怎么选私密回复？', '/pages/campus', /仅我和.*核对名字/, start)
  for (const q of ['我的头像能改公开吗？', '投稿备注能改成公开吗？', '在门店的评价想让大家都能看见，怎么分享？', '能看室友的私密回复吗？', '微信群里的私密回复能改公开吗？', '我举报的帖子，作者能看到举报人吗？'])
    assert.notEqual(answer(q, now, start).product?.topicId, 'private-reply', q)
  assert.match(answer('能看室友的私密回复吗？', now, start).text, /无法读取他人/)
})

test('本机试用保存的内容没有共享，意见反馈和收藏仍走各自路径', async () => {
  await check('试用版点了保存到本机，别的手机上同学能刷到吧？', '/pages/publish', /保存到本机.*只在当前设备可见/)
  for (const q of ['意见反馈显示保存到本机，维护者收到吗？', '我的收藏保存到本机后换设备，同学能看到吗？', '课表保存到本机后班上同学能看到吗？'])
    assert.notEqual(answer(q, now).product?.topicId, 'publishing-messages', q)
})

test('只清未读红点保留原通知，查看收到的私密回复须回到可访问的原帖', async () => {
  await check('我的消息能全标成读过又不删通知吗？', '/pages/messages', /一键已读.*消息仍留.*管理.*完成/)
  for (const q of ['通知说有人私密回了我，在哪儿能点开看原话？', '同学私密回复了我，通知上只有提醒，点哪里看全文？', '有人私密回给我，在哪查看？'])
    await check(q, '/pages/messages', /我的消息.*互动.*对应通知.*原帖不可访问/)
  for (const q of ['微信里有人私密回了我，怎么查看通知？', '通知说有人私密回了我室友，在哪看？', '帮我读出那条私密回复的原话'])
    assert.notEqual(answer(q, now).product?.topicId, 'my-messages', q)
  assert.doesNotMatch(answer('我的消息只想选一条标成读过，怎么点？', now).text, /一键已读/)
})

test('站内消息不保证微信弹窗，微信订阅设置仍是另一个问题', async () => {
  await check('同学回帖我在我的消息里看到了，微信外面一定也会弹吧？', '/pages/messages', /站内通知不保证微信推送/)
  await check('我的消息收到了，微信怎么没有？', '/pages/messages', /站内通知不保证微信推送/)
  for (const q of ['怎么让微信给我推送系统通知？', '怎么在我的消息里设置微信推送？', '能保证微信聊天里的消息都弹出来吗？'])
    assert.notEqual(answer(q, now).product?.topicId, 'my-messages', q)
})
