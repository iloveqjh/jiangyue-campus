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
