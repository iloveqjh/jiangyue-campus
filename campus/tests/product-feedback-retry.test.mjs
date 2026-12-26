/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { byClass, compileComponent, dataModule, element, gate, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createLocalNotifications } = await import('../src/repositories/community/local-notifications.ts')
const { createProductFeedbackRepository, createCloudProductFeedback } = await import('../src/pages/feedback/repository.ts')
const hooks = dataModule(['onLoad', 'onShow', 'onHide', 'onUnload'].map(name =>
  `export const ${name} = callback => { globalThis.__campusTestHooks.${name} = callback }`).join('\n'))
const { default: Page } = await import(compileComponent('../src/pages/feedback/index.vue', { '@dcloudio/uni-app': hooks }))

async function fixture(t) {
  const data = new Map()
  globalThis.uni = {
    getStorageSync: key => structuredClone(data.get(key)),
    setStorageSync: (key, value) => data.set(key, structuredClone(value)),
    removeStorageSync: key => data.delete(key),
  }
  const student = createProductFeedbackRepository(() => ({ id: 'me' }))
  const ticket = await student.submit({ clientRequestId: 'test', category: 'bug', content: '合成反馈', sourcePage: 'pages/profile', appVersion: '2.0.0' })
  const pinia = createPinia()
  setActivePinia(pinia)
  globalThis.__campusTestCommunityRepository = {}
  const callbacks = globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => Page.setup({}, { expose() {} }))
  t.after(() => {
    callbacks.onUnload()
    scope.stop()
    disposePinia(pinia)
  })
  view.community.currentUser = { id: 'u2', role: 'admin' }
  view.community.accountState = 'active'
  view.community.loaded = true
  callbacks.onLoad({})
  await callbacks.onShow()
  await view.assign(view.rows.value[0], view.actor.value.id)
  assert.equal(view.detail.value.id, ticket.id)
  view.reply.value = '已收到合成问题'
  return { view, callbacks, student, id: ticket.id }
}

test('维护者回复已保存但回执丢失，重新读取再保存不会重复回复和通知', async (t) => {
  const { view, student, id } = await fixture(t)
  const update = view.repository.update
  view.repository.update = async (input) => {
    await update(input)
    throw new Error('模拟回执丢失')
  }
  await view.saveReply()
  assert.match(view.error.value, /回执丢失/)
  view.repository.update = update
  await view.activate()
  await view.saveReply()
  assert.equal((await student.get(id)).entries.length, 1)
  assert.equal(createLocalNotifications(() => 'me').list().unreadCount, 1)
  assert.equal(view.reply.value, '')
  assert.equal(view.error.value, '')
})

test('旧回复回执跨账号迟到，不会改写下一位学生的页面或草稿', async (t) => {
  const { view } = await fixture(t)
  const receipt = gate()
  const update = view.repository.update
  view.repository.update = async input => receipt.hold(await update(input))
  const sending = view.saveReply()
  await receipt.ready
  view.community.accountRevision++
  view.community.currentUser = { id: 'u1', role: 'user' }
  await tick()
  view.editDraft({ content: '乙的新草稿' })
  receipt.release()
  await sending
  assert.equal(view.detail.value, undefined)
  assert.equal(view.notice.value, '')
  assert.equal(view.reply.value, '')
  assert.equal(view.draft.value.content, '乙的新草稿')
})

test('学生先补充导致维护者保存冲突，核对新记录后可保留原文再提交一次', async (t) => {
  const { view, student, id } = await fixture(t)
  await student.append({ feedbackId: id, content: '学生先补充', expectedRevision: view.detail.value.revision, clientRequestId: 'append' })
  await view.saveReply()
  assert.ok(view.error.value)
  await view.activate()
  assert.equal(view.detail.value.entries[0].content, '学生先补充')
  await view.saveReply()
  assert.equal(view.error.value, '')
  assert.deepEqual((await student.get(id)).entries.map(row => row.content), ['学生先补充', '已收到合成问题'])
})

async function studentDraft(t) {
  const { view, callbacks, student } = await fixture(t)
  const accountKey = 'nanyue:community:local-account:v1'
  const activate = generation => uni.setStorageSync(accountKey, { status: 'active', generation })
  activate(1)
  view.community.accountRevision++
  view.community.currentUser = { id: 'me', role: 'user' }
  await tick()
  view.editDraft({ content: '第一份草稿' })
  return { callbacks, view, student, activate }
}

function fillFeedbackStorage() {
  const save = uni.setStorageSync
  uni.setStorageSync = (key) => {
    throw new DOMException(`Setting the value of '${key}' exceeded the quota.`, 'QuotaExceededError')
  }
  return () => {
    uni.setStorageSync = save
  }
}

test('反馈写满后释放空间并直接保存，重开不再带回旧草稿', async (t) => {
  const { view, student } = await studentDraft(t)
  await view.go('mine')
  await view.go('new')
  const free = fillFeedbackStorage()
  view.editDraft({ content: '修改后的本机反馈' })
  await view.sendDraft()
  assert.equal(view.notice.value, '')
  assert.equal(view.draft.value.content, '修改后的本机反馈')
  assert.equal(student.readDraft().content, '第一份草稿')
  free()
  await view.sendDraft()
  assert.equal(view.detail.value.content, '修改后的本机反馈')
  assert.equal((await student.listMine()).items.length, 1)
  assert.equal(student.readDraft(), undefined)
  await view.go('new')
  assert.equal(view.draft.value.content, '')
})

test('反馈和截图写满时不显示存储键，重开仍有最后一次成功保存的草稿', async (t) => {
  const { view, student } = await studentDraft(t)
  const free = fillFeedbackStorage()
  view.editDraft({ content: '来不及保存的新内容' })
  await view.sendDraft()
  assert.match(view.draftError.value, /仅保留在本页.*存储空间不足/)
  assert.match(view.error.value, /存储空间不足/)
  assert.doesNotMatch(view.error.value + view.draftError.value, /nanyue:|quota/i)
  const picture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZhcAAAAASUVORK5CYII='
  assert.throws(() => student.saveLocalImage(picture), /存储空间不足/)
  free()
  await view.go('mine')
  assert.deepEqual(view.rows.value, [])
  await view.go('new')
  assert.equal(view.draft.value.content, '第一份草稿')
  const error = new Error('测试存储写入被拒绝')
  uni.setStorageSync = () => {
    throw error
  }
  assert.throws(() => student.saveDraft(student.readDraft()), cause => cause === error)
})

test('补充反馈遇到存储写满，重试只清掉这一单的旧补充', async (t) => {
  const { view, student } = await studentDraft(t)
  await view.sendDraft()
  const id = view.detailId.value
  view.editDraft({ content: '补充草稿' })
  const free = fillFeedbackStorage()
  view.editDraft({ content: '补充的最终内容' })
  await view.sendDraft()
  assert.equal(student.readDraft(id).content, '补充草稿')
  free()
  await view.sendDraft()
  assert.equal(student.readDraft(id), undefined)
  assert.deepEqual((await student.get(id)).entries.map(row => row.content), ['补充的最终内容'])
})

test('写满后重试的回执迟到，不清理另一窗口刚保存的新反馈', async (t) => {
  const { view, student } = await studentDraft(t)
  const free = fillFeedbackStorage()
  view.editDraft({ content: '这次要保存的反馈' })
  await view.sendDraft()
  free()
  const receipt = gate()
  const submit = view.repository.submit
  view.repository.submit = async input => receipt.hold(await submit(input))
  const saving = view.sendDraft()
  await receipt.ready
  student.saveDraft({ ...student.readDraft(), content: '另一窗口的草稿', clientRequestId: 'other-window' })
  receipt.release()
  await saving
  assert.equal(view.detail.value.content, '这次要保存的反馈')
  await view.go('new')
  assert.equal(view.draft.value.content, '另一窗口的草稿')
})

test('另一窗口重开本机账号，返回时不显示旧草稿', async (t) => {
  const { callbacks, view, student, activate } = await studentDraft(t)
  callbacks.onHide()
  activate(3)
  await callbacks.onShow()
  await tick()
  assert.equal(view.draft.value.content, '')
  assert.equal(view.actor.value.id, student.actor().id)
  assert.match(view.notice.value, /账号已切换/)
})

test('另一窗口在等待截图时重开本机账号，不把原反馈提交到新账号', async (t) => {
  const { view, student, activate } = await studentDraft(t)
  const upload = gate()
  view.pictures.value = { submission: () => upload.hold([]) }
  const sending = view.sendDraft()
  await upload.ready
  activate(3)
  upload.release()
  await sending
  await tick()
  assert.deepEqual((await student.listMine()).items, [])
  assert.equal(student.readDraft(), undefined)
  assert.equal(view.draft.value.content, '')
  assert.match(view.notice.value, /账号已切换/)
})

test('选择截图期间另一窗口重开本机账号，原图不会落入新账号的存储', async (t) => {
  const { student, activate } = await studentDraft(t)
  const { default: Pictures } = await import(compileComponent('../src/pages/feedback/FeedbackPictures.vue'))
  const originalWx = globalThis.wx
  const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZhcAAAAASUVORK5CYII='), ch => ch.charCodeAt(0))
  globalThis.wx = { getFileSystemManager: () => ({ readFile: ({ success }) => success({ data: bytes.buffer }) }) }
  let select
  uni.chooseImage = ({ success }) => {
    select = success
  }
  const writes = []
  const set = uni.setStorageSync
  uni.setStorageSync = (key, value) => {
    if (key.includes(':image:'))
      writes.push(key)
    set(key, value)
  }
  const root = element('root')
  const app = renderer.createApp(Pictures, { repository: student, scopeKey: 'editor', assetIds: [] })
  t.after(() => {
    app.unmount()
    globalThis.wx = originalWx
  })
  app.mount(root)
  const selecting = byClass(root, 'ny-button-secondary').props.onTap()
  activate(3)
  select({ tempFilePaths: ['synthetic.png'] })
  await selecting
  assert.deepEqual(writes, [])
  const next = byClass(root, 'ny-button-secondary').props.onTap()
  select({ tempFilePaths: ['synthetic.png'] })
  await next
  assert.equal(writes.length, 1)
})

test('未返回的反馈保存请求允许手动重试，并忽略旧请求迟到的成功结果', async (t) => {
  const { view } = await fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const first = Promise.withResolvers()
  const writes = []
  const saved = { ...view.detail.value, status: 'replied', revision: 3 }
  const cloud = createCloudProductFeedback(async (_action, input) => {
    writes.push(input)
    if (writes.length === 1)
      return first.promise
    return { ok: true, data: saved }
  })
  view.repository.update = cloud.update
  const sending = view.saveReply()
  t.mock.timers.tick(15_001)
  await tick()
  assert.equal(view.busy.value, false)
  await sending
  assert.match(view.error.value, /未确认/)
  assert.equal(writes.length, 1)
  await view.saveReply()
  assert.deepEqual(writes[1], writes[0])
  assert.equal(view.detail.value.revision, 3)
  first.resolve({ ok: true, data: { ...saved, revision: 2 } })
  await tick()
  assert.equal(view.detail.value.revision, 3)
})
