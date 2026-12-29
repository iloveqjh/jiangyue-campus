/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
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
