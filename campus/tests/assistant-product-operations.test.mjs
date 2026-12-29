/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const answer = createCampusTurnAnswerer([])

test('首页浮窗展开时带着对话和草稿，不引导学生发帖', () => {
  for (const question of ['在首页浮窗写了一半，怎么带着没发的内容去完整的助手页？', '小粤的小窗怎么展开接着问？']) {
    const result = answer(question)
    assert.equal(result.product?.route, '/pages/assistant/index', question)
    assert.match(result.text, /展开对话.*草稿/)
    assert.doesNotMatch(result.text, /发布到校园/)
  }
})

test('区分未提交的草稿、本机帖子和收藏的帖子', () => {
  for (const question of ['发动态显示草稿已保存在本机，别的同学看得到吗？', '室友看不到我点了保存到本机的帖子，为啥？']) {
    const result = answer(question)
    assert.equal(result.product?.topicId, 'publishing-messages', question)
    assert.match(result.text, /草稿.*本机/)
    assert.match(result.text, /本机试用.*(?:当前设备|同学看不到|本机可见)/)
  }
  assert.equal(answer('在校园墙点过星星的帖子在哪里找？').product?.topicId, 'my-favorites')
  assert.notEqual(answer('能不能看室友的私密回复？').product?.topicId, 'publishing-messages')
})

test('产品使用故障不推荐校园资料纠错，查本人资料纠错仍给正确入口', () => {
  for (const question of ['我想交个使用故障的意见反馈，在哪写？', '意见反馈入口在哪里？'])
    assert.notEqual(answer(question).product?.topicId, 'material-feedback', question)
  assert.equal(answer('资料纠错交完在哪看处理回复？').product?.route, '/pages/materials/feedback')
})

test('首页工具已满、隐藏区块和还原布局都要保存', () => {
  for (const [question, action] of [
    ['首页快捷入口满了怎么换？', /已有七个.*替换.*保存首页/],
    ['常用工具想把学习资源挪到最前面', /选中要移动.*目标位置.*替换.*保存首页/],
    ['首页的校园动态能藏起来吗？', /首页区块.*校园动态.*开关.*隐藏.*保存首页/],
    ['怎么把首页变回原来的样子？', /替换.*保存首页.*恢复默认布局.*再保存/],
  ]) {
    const result = answer(question)
    assert.equal(result.product?.topicId, 'home-layout', question)
    assert.equal(result.product.isTab, true)
    assert.match(result.text, action, question)
  }
  assert.notEqual(answer('手机首页的天气小窗怎么关？').product?.topicId, 'home-layout')
})

test('消息里的红点可一键已读，不会删除通知', () => {
  for (const question of ['小程序的系统通知在哪里看？', '同学回我的评论，在消息里选哪个分类？'])
    assert.equal(answer(question).product?.route, '/pages/messages', question)
  const result = answer('消息里有一堆红点，不想一个个点开怎么办？')
  assert.equal(result.product?.route, '/pages/messages')
  assert.match(result.text, /一键已读/)
  assert.match(answer('消息页的一键已读会把通知删了吗？').text, /消息仍留|不会删除/)
  assert.notEqual(answer('怎么让微信给我推送系统通知？').product?.topicId, 'my-messages')
})
