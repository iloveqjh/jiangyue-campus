/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { isMainThread, Worker, workerData } from 'node:worker_threads'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { createApi } from '../cloudfunctions/communityApi/lib/api.js'
import { memoryDb } from '../cloudfunctions/communityApi/test-support/memory-db.js'
import { compileComponent, dataModule } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

// The backend and demo roles are Vite build constants. Isolate each build and its storage.
if (isMainThread) {
  for (const mode of ['local', 'demo', 'cloud']) {
    test(`feedback page lifecycle and receipts in ${mode}`, () => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: mode })
      worker.once('error', reject)
      worker.once('exit', code => code === 0 ? resolve() : reject(new Error(`feedback worker exited ${code}`)))
    }))
  }
}
else {
  await checkPages(workerData)
}

async function checkPages(mode) {
  register('./helpers/store-integration-loader.mjs', import.meta.url)
  globalThis.__feedbackBuild = { VITE_COMMUNITY_BACKEND: mode === 'cloud' ? 'cloud' : 'local', VITE_PRODUCT_FEEDBACK_DEMO: mode === 'demo' ? '1' : '0', VITE_CLOUDBASE_ENV_ID: 'synthetic-feedback' }
  register(dataModule(`export async function load(url, context, nextLoad) {
    const result = await nextLoad(url, context)
    if (url.endsWith('/community/runtime.ts') || url.endsWith('/product-feedback-session.ts'))
      return { ...result, source: result.source.replaceAll('import.meta.env', 'globalThis.__feedbackBuild') }
    return result
  }`))
  process.env.UNI_PLATFORM = 'mp-weixin'
  const storage = new Map()
  globalThis.uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
  }
  globalThis.getCurrentPages = () => [{ route: 'pages/profile', options: { private: 'excluded' } }, { route: 'pages/feedback/index' }]
  const hooksModule = dataModule(['onLoad', 'onShow', 'onHide', 'onUnload'].map(name =>
    `export const ${name} = callback => { globalThis.__campusTestHooks.${name} = callback }`).join('\n'))
  const { default: Page } = await import(compileComponent('../src/pages/feedback/index.vue', { '@dcloudio/uni-app': hooksModule }))
  const { setProductFeedbackDemoActor } = await import('../src/repositories/product-feedback-session.ts')
  const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
  const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
  let user = 'student-a'
  const db = memoryDb()
  const api = createApi(db, { moderation: { check: async () => 'pass' } })
  const call = (action, input) => api({ action, input }, `synthetic-feedback-${user}`)
  if (mode === 'cloud') {
    globalThis.wx = { cloud: { init() {}, callFunction: async ({ data }) => ({ result: await call(data.action, JSON.parse(JSON.stringify(data.input))) }) } }
    for (user of ['student-a', 'student-b', 'maintainer', 'maintainer-2']) {
      const activation = await call('activateMyCommunityAccount', { confirm: true })
      assert.equal(activation.ok, true)
      if (user.startsWith('maintainer')) {
        const account = [...db.collections.get('users').values()].find(item => item.openid === `synthetic-feedback-${user}`)
        await db.set('users', account._id, { ...account, role: 'admin' })
      }
    }
  }
  let close
  async function open(role, query = {}) {
    close?.()
    user = role
    if (mode === 'demo')
      setProductFeedbackDemoActor(role)
    setActivePinia(createPinia())
    globalThis.__campusTestCommunityRepository = mode === 'cloud' ? createCloudCommunityRepository(call, 'synthetic-feedback') : createLocalCommunityRepository()
    const hooks = globalThis.__campusTestHooks = {}
    const scope = effectScope()
    const view = scope.run(() => Page.setup({}, { expose() {} }))
    close = () => {
      hooks.onHide()
      hooks.onUnload()
      scope.stop()
    }
    hooks.onLoad(query)
    await hooks.onShow()
    assert.equal(view.ready.value, true, view.error.value)
    return view
  }
  try {
    let view = await open('student-a')
    assert.equal(view.draft.value.sourcePage, 'pages/profile')
    assert.equal(view.submitLabel?.value, mode === 'local' ? '保存到本机' : '提交反馈')
    view.editDraft({ category: 'bug', content: '学生甲的合成问题', contact: 'feedback@example.invalid' })
    if (mode === 'local') {
      await view.sendDraft()
      assert.equal(view.notice.value, '已保存在本机。当前未连接共享收件箱。')
      const id = view.detailId.value
      view = await open('student-a', { id })
      assert.equal(view.detail.value.content, '学生甲的合成问题')
      assert.equal(view.statusLabel(view.detail.value.status), '仅存本机')
      assert.equal(view.submitLabel.value, '保存补充到本机')
      return
    }
    if (mode === 'demo') {
      setProductFeedbackDemoActor('student-b')
      await tick()
      assert.equal(view.draft.value.content, '')
      setProductFeedbackDemoActor('student-a')
      await tick()
      assert.equal(view.draft.value.content, '学生甲的合成问题')
    }

    const submit = view.repository.submit
    let request
    view.repository.submit = async (input) => {
      request = input.clientRequestId
      await submit(input)
      throw new Error('模拟首次提交回执丢失')
    }
    await view.sendDraft()
    assert.equal(view.notice.value, '')
    assert.match(view.error.value, /回执丢失/)
    view = await open('student-a')
    assert.equal(view.draft.value.clientRequestId, request)
    await view.sendDraft()
    assert.match(view.notice.value, /已收到/, view.error.value)
    const id = view.detail.value.id
    await view.go('mine')
    assert.deepEqual(view.rows.value.map(row => row.id), [id])

    view = await open('student-b', { id })
    assert.equal(view.detail.value, undefined)
    assert.ok(view.error.value)
    await view.go('new')
    view.editDraft({ content: '学生乙的合成建议' })
    await view.sendDraft()
    const secondId = view.detail.value.id
    view = await open('maintainer')
    assert.equal(view.tab.value, 'queue')
    const row = view.rows.value.find(item => item.id === id)
    assert.equal(row.contactMasked, '***')
    assert.equal('content' in row || 'contact' in row || 'mediaAssetIds' in row, false)
    await view.go('queue', id)
    assert.equal(view.detail.value, undefined)
    await view.go('queue')
    await view.assign(row, view.actor.value.id)
    assert.equal(view.detail.value.contact, 'feedback@example.invalid')
    view.reply.value = '合成处理回复'
    await view.saveReply()
    assert.equal(view.detail.value.status, 'replied', view.error.value)

    view = await open('student-a', { id })
    assert.equal(view.detail.value.entries.at(-1).content, '合成处理回复')
    view.editDraft({ content: '合成补充' })
    const append = view.repository.append
    const originalRevision = view.detail.value.revision
    view.repository.append = async (input) => {
      await append(input)
      throw new Error('模拟追加回执丢失')
    }
    await view.sendDraft()
    assert.match(view.error.value, /回执丢失/)
    view = await open('student-a', { id })
    assert.ok(view.detail.value.revision > originalRevision)
    assert.equal(view.draft.value.expectedRevision, originalRevision)
    await view.sendDraft()
    assert.match(view.notice.value, /补充说明已收到/)
    assert.equal(view.detail.value.status, 'processing')
    assert.equal(view.detail.value.entries.filter(entry => entry.content === '合成补充').length, 1)

    if (mode === 'cloud') {
      view = await open('maintainer')
      assert.equal(view.otherMaintainers.value.length, 1)
      await view.chooseAssignee(view.rows.value.find(item => item.id === id), 0)
      assert.equal(view.error.value, '')
      await view.go('queue', id)
      assert.equal(view.detail.value, undefined)
      assert.equal(view.canManage.value, true, 'reassigning one ticket does not revoke the queue')
      await view.go('queue')
      assert.ok(view.rows.value.some(item => item.id === secondId))
    }
    view = await open(mode === 'cloud' ? 'maintainer-2' : 'maintainer', { id })
    view.nextStatus.value = 'closed'
    await view.saveReply()
    assert.equal(view.detail.value.status, 'closed', view.error.value)
    view = await open('student-a', { id })
    assert.equal(view.detail.value.status, 'closed')
    view = await open('student-b')
    await view.go('mine')
    assert.deepEqual(view.rows.value.map(item => item.id), [secondId])

    if (mode === 'cloud') {
      view = await open('student-a')
      view.editDraft({ content: '合成反馈在页面隐藏后返回' })
      const receiptHeld = Promise.withResolvers()
      const releaseReceipt = Promise.withResolvers()
      const verificationHeld = Promise.withResolvers()
      const releaseVerification = Promise.withResolvers()
      const submit = view.repository.submit
      const get = view.repository.get
      view.repository.submit = async (input) => {
        const saved = await submit(input)
        receiptHeld.resolve(saved)
        await releaseReceipt.promise
        return saved
      }
      view.repository.get = async (id) => {
        await releaseVerification.promise
        const saved = await get(id)
        verificationHeld.resolve()
        return saved
      }
      const hooks = globalThis.__campusTestHooks
      const submission = view.sendDraft()
      const saved = await receiptHeld.promise
      hooks.onHide()
      await hooks.onShow()
      releaseReceipt.resolve()
      await submission
      assert.equal(view.detailId.value, saved.id)
      assert.equal(view.detailVerified.value, false, 'a write that crossed onHide must wait for a fresh read')
      releaseVerification.resolve()
      await verificationHeld.promise
      await tick()
      assert.equal(view.detailVerified.value, true)
      await view.go('mine')
      assert.equal(view.rows.value.filter(row => row.id === saved.id).length, 1)

      view = await open('maintainer')
      const row = view.rows.value.find(item => item.id === saved.id)
      const assignmentHeld = Promise.withResolvers()
      const releaseAssignment = Promise.withResolvers()
      const assign = view.repository.assign
      const readAssigned = view.repository.get
      let assignedReads = 0
      view.repository.assign = async (input) => {
        const assigned = await assign(input)
        assignmentHeld.resolve()
        await releaseAssignment.promise
        return assigned
      }
      view.repository.get = async (id) => {
        assignedReads++
        return readAssigned(id)
      }
      const managerHooks = globalThis.__campusTestHooks
      const assignment = view.assign(row, view.actor.value.id)
      await assignmentHeld.promise
      managerHooks.onHide()
      releaseAssignment.resolve()
      await assignment
      assert.equal(assignedReads, 0, 'a hidden page must not start reading private feedback')
      assert.equal(view.detailVerified.value, false)
      await managerHooks.onShow()
      assert.equal(assignedReads, 1)
      assert.equal(view.detail.value.id, saved.id)
      assert.equal(view.detailVerified.value, true)

      const manager = [...db.collections.get('users').values()].find(item => item.openid === 'synthetic-feedback-maintainer')
      view.reply.value = '首次处理成功'
      await view.saveReply()
      assert.equal(view.notice.value, '处理结果已保存。')
      view.reply.value = '不能留在页面的待发回复'
      await db.set('users', manager._id, { ...manager, role: 'user' })
      await view.recheckPictureAccess(saved.id)
      await tick()
      assert.equal(view.detail.value, undefined)
      assert.equal(view.detailId.value, '')
      assert.equal(view.reply.value, '')
      assert.equal(view.canManage.value, false)
      assert.equal(view.tab.value, 'mine')
      assert.match(view.notice.value, /处理权限已变更/)
      assert.deepEqual(view.rows.value, [])
      assert.deepEqual(view.maintainers.value, [])

      await db.set('users', manager._id, manager)
      view = await open('maintainer')
      assert.ok(view.rows.value.length > 0)
      await db.set('users', manager._id, { ...manager, role: 'user' })
      await view.loadCurrent()
      await tick()
      assert.equal(view.canManage.value, false)
      assert.equal(view.tab.value, 'mine')
      assert.deepEqual(view.rows.value, [])
      assert.deepEqual(view.maintainers.value, [])
    }
  }
  finally {
    close?.()
  }
}
