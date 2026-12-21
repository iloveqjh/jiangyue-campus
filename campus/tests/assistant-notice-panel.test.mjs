import assert from 'node:assert/strict'
import { register } from 'node:module'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, reactive } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { default: Panel } = await import('../src/pages/assistant/CampusNoticePanel.vue')
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const sample = [
  '星桥合成挑战赛',
  '参赛对象：在校学生',
  '> 据说可以跨校组队',
  '报名截止：2027年1月12日',
  '地点：教学楼一楼',
  '报名方式：前往 https://example.invalid/notice',
  '联系人：测试人',
].join('\n')

function fixture(t, send) {
  globalThis.__campusNoticeTransport = send
  globalThis.uni = { getStorageSync: () => '' }
  setActivePinia(createPinia())
  const scope = effectScope()
  const props = reactive({ initialNotice: sample, cloudEnabled: true })
  const view = scope.run(() => Panel.setup(props, { emit() {}, expose() {} }))
  t.after(() => {
    scope.stop()
    delete globalThis.uni
    delete globalThis.__campusNoticeTransport
  })
  return { props, view, scope }
}

test('通知仅在核对后发送选中摘录，返回序号映射回原文，转述不进云端重点', async (t) => {
  const calls = []
  const api = createApi(memoryDb(), {
    campusNoticeModelEnabled: true,
    async assistantAgentCompletion(request) {
      const { facts } = JSON.parse(request.messages.at(-1).content)
      assert.equal(facts[1].category, 'deadline')
      return { finish_reason: 'stop', message: { content: '{"indices":[1,0]}' } }
    },
  })
  const { props, view } = fixture(t, (action, input) => {
    calls.push({ action, input })
    return api({ action, input }, 'synthetic-notice-reader')
  })
  props.cloudEnabled = false
  await view.organize()
  view.prepareCloud()
  assert.equal(view.preview.value, undefined)
  props.cloudEnabled = true
  view.prepareCloud()
  const preview = view.preview.value
  assert.deepEqual(preview.map(row => row.index), [0, 2, 3, 4])
  assert.equal(calls.length, 0)
  await Promise.all([view.confirmCloud(), view.confirmCloud()])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].action, 'prioritizeCampusNotice')
  assert.deepEqual(calls[0].input, { confirmed: true, facts: preview.map(row => row.fact) })
  assert.doesNotMatch(JSON.stringify(calls), /据说|example\.invalid|联系人|测试人/)
  assert.deepEqual(view.priorities.value, [2, 0])
  assert.equal(view.summary.value.facts[2].category, 'deadline')
})

for (const change of ['编辑通知', '退出云端', '关闭面板']) {
  test(`发送后${change}，旧回复不再覆盖当前结果`, async (t) => {
    const pending = Promise.withResolvers()
    const { props, scope, view } = fixture(t, () => pending.promise)
    await view.organize()
    view.prepareCloud()
    const sent = view.confirmCloud()
    assert.equal(view.cloudBusy.value, true)
    if (change === '编辑通知')
      view.notice.value = '另一份新通知'
    else if (change === '退出云端')
      props.cloudEnabled = false
    else
      scope.stop()
    pending.resolve({ ok: true, data: { indices: [0] } })
    await sent
    assert.equal(view.cloudBusy.value, false)
    assert.equal(view.cloudStatus.value, '')
    assert.deepEqual(view.priorities.value, [])
  })
}

test('重复、超界或错误的重点序号及网络失败均保留本机整理结果', async (t) => {
  let response
  const { view } = fixture(t, async () => {
    if (!response)
      throw new Error('offline')
    return response
  })
  await view.organize()
  const summary = view.summary.value
  for (const indices of [[0, 0], [4], [1.5], [-1], ['0'], [0, 1, 2, 3, 4, 5], null]) {
    view.prepareCloud()
    response = indices && { ok: true, data: { indices } }
    await view.confirmCloud()
    assert.equal(view.summary.value, summary)
    assert.deepEqual(view.priorities.value, [])
    assert.ok(view.cloudStatus.value.includes('仍可核对'))
  }
})
