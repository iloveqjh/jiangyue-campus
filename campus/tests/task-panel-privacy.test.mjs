/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, reactive } from 'vue'
import { mountSetup } from './helpers/mount-setup.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useTasksStore } = await import('../src/stores/tasks.ts')
const { default: TaskPanel } = await import('../src/pages/community/components/TaskPanel.vue')

function success(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}
function gate() {
  let enter
  let release
  const ready = new Promise(resolve => enter = resolve)
  const waiting = new Promise(resolve => release = resolve)
  return { ready, release, async hold(value) {
    enter()
    await waiting
    return value
  } }
}
async function fixture(context, { actor = 'owner', open = false } = {}) {
  // All accounts, records, contact strings and device storage are synthetic.
  const records = new Map()
  const copies = []
  const toasts = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    setClipboardData: ({ data, success }) => {
      copies.push(data)
      success()
    },
    showToast: ({ title }) => toasts.push(title),
  }
  const db = memoryDb()
  let now = Date.UTC(2026, 9, 26)
  const api = createApi(db, { now: () => ++now, moderation: { check: async () => 'pass' } })
  const call = (who, action, input = {}) => api({ action, input }, `synthetic-task-panel-${who}`)
  success(await call('owner', 'activateMyCommunityAccount', { confirm: true }))
  success(await call('applicant', 'activateMyCommunityAccount', { confirm: true }))
  const post = success(await call('owner', 'createPost', { category: 'task', content: '合成校园协助', reward: '合成酬谢', clientRequestId: 'post' }))
  async function mutate(who, action, fields = {}) {
    const detail = success(await call(who, 'getTask', { postId: post.id }))
    return success(await call(who, 'mutateTask', {
      postId: post.id,
      action,
      expectedRevision: detail.revision,
      expectedPostRevision: 0,
      clientRequestId: `request-${action}`,
      ...fields,
    }))
  }
  if (!open) {
    const applied = await mutate('applicant', 'apply', { note: '合成申请说明' })
    await mutate('owner', 'select', { applicationId: applied.applications[0].id })
    await mutate('applicant', 'accept')
    await mutate('owner', 'share_contact', { kind: 'wechat', value: 'synthetic_owner_contact' })
  }
  const calls = []
  const controls = { post: result => result, task: result => result, mutation: result => result }
  const repository = createCloudCommunityRepository(async (action, input) => {
    calls.push(action)
    const result = await call(actor, action, input)
    return action === 'getPost' ? controls.post(result) : action === 'getTask' ? controls.task(result) : action === 'mutateTask' ? controls.mutation(result) : result
  }, 'synthetic-task-panel-env')
  globalThis.__campusTestCommunityRepository = repository
  setActivePinia(createPinia())
  const community = useCommunityStore()
  const tasks = useTasksStore()
  await community.initialize()
  const currentPost = await community.loadPost(post.id)
  await tasks.loadTask(post.id)
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const panelProps = reactive({ post: currentPost })
  const view = mountSetup(scope, () => TaskPanel.setup(panelProps, { expose: () => {} }))
  const hooks = { ...globalThis.__campusTestHooks }
  context.after(() => scope.stop())
  for (let i = 0; i < 15 && view.state.value.loading; i++)
    await tick()
  assert.equal(view.state.value.loading, false, 'initial onMounted refresh completed')
  if (!open) {
    assert.equal(view.canContact.value, true)
    assert.equal(view.detail.value.contacts[0].value, 'synthetic_owner_contact')
  }
  calls.length = 0
  return { post, panelProps, tasks, view, hooks, controls, calls, copies, toasts, mutate, community }
}

test('取消前说清是否已有合作对象，保留任务不修改状态', async (context) => {
  for (const open of [true, false]) {
    const f = await fixture(context, { open })
    let dialog
    globalThis.uni.showModal = (options) => {
      dialog = options
      options.success({ confirm: false, cancel: true })
    }
    await f.view.end('cancel')
    if (open) {
      assert.doesNotMatch(dialog.content, /通知|合作对象|联系方式/)
      assert.match(dialog.content, /重新开放.*重新申请/)
    }
    else {
      assert.match(dialog.content, /通知.*联系方式.*无法收回/)
    }
    assert.equal(dialog.cancelText, '保留任务')
    assert.equal(dialog.confirmText, '确认取消')
    assert.equal(f.calls.length, 0)
    assert.equal(f.view.detail.value.status, open ? 'open' : 'in_progress')
  }
})

function pendingConfirmation(action) {
  let decide
  globalThis.uni.showModal = input => decide = input.success
  const operation = action()
  assert.equal(typeof decide, 'function', 'exercise the actual SFC modal callback')
  return async () => {
    decide({ confirm: true })
    await operation
  }
}

async function showAgain(f) {
  f.hooks.onShow()
  for (let i = 0; i < 15 && f.view.state.value.loading; i++)
    await tick()
  assert.ok(f.view.detail.value, 'the visible replacement task detail was loaded')
}

test('task confirmation cannot revoke after hide and re-show loads a new view', async (context) => {
  const f = await fixture(context)
  const confirmed = pendingConfirmation(() => f.view.revoke(f.view.detail.value.contacts[0]))
  f.hooks.onHide()
  await showAgain(f)
  f.calls.length = 0
  await confirmed()
  assert.deepEqual(f.calls, [], 'an old confirmation must not borrow the replacement task revision')
  assert.equal(f.view.detail.value.contacts[0].value, 'synthetic_owner_contact')
})

test('every task confirmation rejects a callback from the hidden view', async (context) => {
  const actions = [
    f => f.view.select(f.view.detail.value.applications[0]),
    f => f.view.accept(),
    f => f.view.finish(),
    f => f.view.end('release'),
    f => f.view.revoke(f.view.detail.value.contacts[0]),
  ]
  for (const action of actions) {
    const f = await fixture(context)
    const confirmed = pendingConfirmation(() => action(f))
    f.hooks.onHide()
    f.calls.length = 0
    await confirmed()
    assert.deepEqual(f.calls, [])
  }
})

test('task confirmation cannot mutate a detail refreshed under another identity', async (context) => {
  const f = await fixture(context)
  const confirmed = pendingConfirmation(() => f.view.end('release'))
  f.community.currentUser = { ...f.community.currentUser, id: 'synthetic-replacement-identity' }
  await f.view.refresh()
  assert.ok(f.view.detail.value)
  f.calls.length = 0
  await confirmed()
  assert.deepEqual(f.calls, [])
  assert.equal(f.view.detail.value.status, 'in_progress')
})

test('task confirmation cannot adopt a subsequently loaded business revision', async (context) => {
  const f = await fixture(context)
  const confirmed = pendingConfirmation(() => f.view.end('release'))
  await f.mutate('applicant', 'request_completion')
  await f.tasks.loadTask(f.post.id)
  assert.equal(f.view.detail.value.status, 'awaiting_completion')
  f.calls.length = 0
  await confirmed()
  assert.deepEqual(f.calls, [])
  assert.equal(f.view.detail.value.status, 'awaiting_completion')
})

test('task confirmation is bound to the displayed post terms', async (context) => {
  const f = await fixture(context)
  const confirmed = pendingConfirmation(() => f.view.end('release'))
  f.panelProps.post = { ...f.panelProps.post, editRevision: (f.panelProps.post.editRevision ?? 0) + 1 }
  await confirmed()
  assert.deepEqual(f.calls, [])
})

test('task action rechecks its UI scope after asynchronous initialization', async (context) => {
  const f = await fixture(context)
  const confirmed = pendingConfirmation(() => f.view.revoke(f.view.detail.value.contacts[0]))
  const original = f.community.initialize
  const pending = gate()
  f.community.initialize = async () => {
    await pending.hold()
    await original()
  }
  const operation = confirmed()
  await pending.ready
  f.hooks.onHide()
  pending.release()
  await operation
  assert.deepEqual(f.calls, [], 'a valid modal result can become stale before the repository call')
})

test('a current task confirmation still revokes once using the original task revision', async (context) => {
  const f = await fixture(context)
  const confirmed = pendingConfirmation(() => f.view.revoke(f.view.detail.value.contacts[0]))
  await confirmed()
  assert.deepEqual(f.calls, ['mutateTask', 'getPost'])
  assert.deepEqual(f.view.detail.value.contacts, [])
  assert.deepEqual(f.toasts, ['任务状态已更新'])
})

test('a sent application cannot clear a replacement view draft or show late success', async (context) => {
  const f = await fixture(context, { actor: 'applicant', open: true })
  const delayed = gate()
  context.after(delayed.release)
  f.controls.mutation = result => delayed.hold(result)
  f.view.applicationOpen.value = true
  f.view.applicationNote.value = '合成原申请稿'
  const operation = f.view.apply()
  await delayed.ready
  f.hooks.onHide()
  f.hooks.onShow()
  f.view.applicationOpen.value = true
  f.view.applicationNote.value = '合成新页面申请稿'
  delayed.release()
  await operation
  assert.equal(f.view.applicationNote.value, '合成新页面申请稿')
  assert.equal(f.view.applicationOpen.value, true)
  assert.deepEqual(f.toasts, [])
  assert.equal(f.calls.filter(action => action === 'mutateTask').length, 1, 'the already sent operation is not duplicated or undone')
  await tick()
  assert.equal(f.view.myApplication.value?.status, 'pending', 'the visible page must recover without a manual retry')
  assert.equal(f.calls.filter(action => action === 'getTask').length, 1)
})

test('a newly mounted panel waits for a previous write and reads the current partnership once', async (context) => {
  const f = await fixture(context, { actor: 'applicant' })
  const delayed = gate()
  context.after(delayed.release)
  f.controls.mutation = result => delayed.hold(result)
  const sharing = f.view.share({ kind: 'wechat', value: 'synthetic_first_partner' })
  await delayed.ready
  f.hooks.onUnload()
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  context.after(() => scope.stop())
  const reopened = mountSetup(scope, () => TaskPanel.setup(f.panelProps, { expose: () => {} }))
  globalThis.__campusTestHooks.onShow()
  const waiting = reopened.state.value.loading
  await f.mutate('owner', 'release')
  delayed.release()
  await sharing
  await tick()
  assert.equal(waiting, true, 'the new panel should show loading rather than an error during the write')
  assert.equal(reopened.detail.value?.status, 'open', 'the old sharing response must not restore the former partner')
  assert.equal(reopened.state.value.loading, false)
  assert.deepEqual(reopened.detail.value.contacts, [])
  assert.equal(reopened.canContact.value, false)
  assert.equal(f.calls.filter(action => action === 'getTask').length, 1)
  assert.deepEqual(f.toasts, [])
})

test('leaving again or signing out cancels the deferred task read', async (context) => {
  for (const leave of [f => f.hooks.onHide(), f => f.community.handleAccountError({ code: 'ACCOUNT_REQUIRED' })]) {
    const f = await fixture(context, { actor: 'applicant', open: true })
    const delayed = gate()
    context.after(delayed.release)
    f.controls.mutation = result => delayed.hold(result)
    const application = f.view.apply()
    await delayed.ready
    f.hooks.onHide()
    f.hooks.onShow()
    leave(f)
    delayed.release()
    await application
    await tick()
    assert.equal(f.view.detail.value, undefined)
    assert.equal(f.view.state.value.loading, false)
    assert.equal(f.calls.includes('getTask'), false)
    assert.deepEqual(f.toasts, [])
  }
})

test('a sent application preserves a newly edited draft in the same view', async (context) => {
  const f = await fixture(context, { actor: 'applicant', open: true })
  const delayed = gate()
  context.after(delayed.release)
  f.controls.mutation = result => delayed.hold(result)
  f.view.applicationOpen.value = true
  f.view.applicationNote.value = '合成原申请'
  const operation = f.view.apply()
  await delayed.ready
  f.view.applicationNote.value = '合成后来改写的草稿'
  delayed.release()
  await operation
  assert.equal(f.view.applicationNote.value, '合成后来改写的草稿')
  assert.equal(f.view.applicationOpen.value, true)
  assert.deepEqual(f.toasts, ['任务状态已更新'])
})

test('a current successful application still clears only its submitted draft', async (context) => {
  const f = await fixture(context, { actor: 'applicant', open: true })
  f.view.applicationOpen.value = true
  f.view.applicationNote.value = '合成正常申请'
  await f.view.apply()
  assert.equal(f.view.applicationNote.value, '')
  assert.equal(f.view.applicationOpen.value, false)
  assert.equal(f.view.detail.value.applications[0].note, '合成正常申请')
  assert.deepEqual(f.toasts, ['任务状态已更新'])
})

test('a sent contact share cannot close a replacement view sheet or show late success', async (context) => {
  const f = await fixture(context)
  const delayed = gate()
  context.after(delayed.release)
  f.controls.mutation = result => delayed.hold(result)
  f.view.contactOpen.value = true
  const operation = f.view.share({ kind: 'wechat', value: 'synthetic_replacement_contact' })
  await delayed.ready
  f.hooks.onHide()
  f.hooks.onShow()
  await tick()
  f.view.contactOpen.value = true
  delayed.release()
  await operation
  assert.equal(f.view.contactOpen.value, true)
  assert.deepEqual(f.toasts, [])
  assert.equal(f.calls.filter(action => action === 'mutateTask').length, 1)
})

test('a sent contact share preserves a sheet reopened in the same view', async (context) => {
  const f = await fixture(context)
  const delayed = gate()
  context.after(delayed.release)
  f.controls.mutation = result => delayed.hold(result)
  f.view.contactOpen.value = true
  const operation = f.view.share({ kind: 'wechat', value: 'synthetic_replacement_contact' })
  await delayed.ready
  f.view.contactOpen.value = false
  f.view.contactOpen.value = true
  delayed.release()
  await operation
  assert.equal(f.view.contactOpen.value, true)
  assert.deepEqual(f.toasts, ['已定向分享联系方式'])
})

test('a current successful contact share still closes its original sheet', async (context) => {
  const f = await fixture(context)
  f.view.contactOpen.value = true
  await f.view.share({ kind: 'wechat', value: 'synthetic_current_contact' })
  assert.equal(f.view.contactOpen.value, false)
  assert.equal(f.view.detail.value.contacts[0].value, 'synthetic_current_contact')
  assert.deepEqual(f.toasts, ['已定向分享联系方式'])
})

for (const failure of [false, true]) {
  test(`sent task feedback is suppressed after account change, failed response: ${failure}`, async (context) => {
    const f = await fixture(context)
    const delayed = gate()
    context.after(delayed.release)
    f.controls.mutation = async (result) => {
      await delayed.hold()
      if (failure)
        throw new Error('synthetic late task failure')
      return result
    }
    f.view.contactOpen.value = true
    const operation = f.view.share({ kind: 'wechat', value: 'synthetic_sent_contact' })
    await delayed.ready
    f.community.currentUser = { ...f.community.currentUser, id: 'synthetic-new-feedback-identity' }
    await tick()
    f.view.contactOpen.value = true
    delayed.release()
    await operation
    assert.equal(f.view.contactOpen.value, true)
    assert.deepEqual(f.toasts, [])
    assert.deepEqual(f.calls, ['mutateTask'], 'an old account response must not refresh the new account queries')
    assert.equal(f.tasks.getDetail(f.post.id).detail, undefined)
  })
}

test('an account change during the post refresh cannot invalidate new task lists', async (context) => {
  const f = await fixture(context)
  const delayed = gate()
  context.after(delayed.release)
  f.controls.post = result => delayed.hold(result)
  const operation = f.view.share({ kind: 'wechat', value: 'synthetic_post_refresh_contact' })
  await delayed.ready
  f.community.currentUser = { ...f.community.currentUser, id: 'synthetic-new-list-identity' }
  const query = f.tasks.getMine('published')
  const revision = query.revision
  delayed.release()
  await operation
  assert.equal(query.revision, revision)
  assert.deepEqual(f.toasts, [])
})

test('task mutation locks survive private-state replacement and do not unlock a later request', async (context) => {
  const f = await fixture(context, { actor: 'applicant', open: true })
  const first = gate()
  const second = gate()
  context.after(first.release)
  context.after(second.release)
  f.controls.mutation = result => first.hold(result)
  const applying = f.tasks.act(f.post.id, 'apply', { note: '合成互斥申请' })
  await first.ready
  f.tasks.clearPrivate(f.post.id)
  await f.tasks.loadTask(f.post.id)
  assert.equal(f.tasks.submitting, true)
  await assert.rejects(f.tasks.act(f.post.id, 'withdraw'), /操作正在进行中/)
  assert.equal(f.tasks.submitting, true)
  first.release()
  await applying
  assert.equal(f.tasks.submitting, false)
  f.controls.mutation = result => second.hold(result)
  const withdrawing = f.tasks.act(f.post.id, 'withdraw')
  await second.ready
  await tick()
  assert.equal(f.tasks.submitting, true, 'the original finally completed before this new request acquired the lock')
  assert.equal(f.tasks.getDetail(f.post.id).submitting, true)
  second.release()
  await withdrawing
  assert.equal(f.tasks.submitting, false)
  assert.equal(f.tasks.getDetail(f.post.id).submitting, false)
})

test('task panel clears previously displayed contacts when the public post refresh fails', async (context) => {
  const f = await fixture(context)
  f.view.contactOpen.value = true
  f.controls.post = () => {
    throw new Error('synthetic public post network failure')
  }
  const refreshing = f.view.refresh()
  assert.equal(f.view.detail.value, undefined, 'refresh must hide private contact data before its first await')
  assert.equal(f.view.contactOpen.value, false)
  await refreshing
  assert.equal(f.view.detail.value, undefined)
  assert.equal(f.tasks.getDetail(f.post.id).detail, undefined)
  assert.equal(f.view.canContact.value, false)
  assert.equal(f.view.state.value.loading, false)
  assert.match(f.view.state.value.error, /synthetic public post network failure/)
  assert.deepEqual(f.calls, ['getPost'], 'a failed public read must not preserve or fetch private task detail')
})

test('hiding the task page during a public post refresh prevents a later private detail read', async (context) => {
  const f = await fixture(context)
  const pending = gate()
  f.controls.post = result => pending.hold(result)
  const refreshing = f.view.refresh()
  await pending.ready
  assert.equal(f.view.detail.value, undefined)
  f.hooks.onHide()
  assert.equal(f.tasks.getDetail(f.post.id).detail, undefined)
  assert.equal(f.view.state.value.loading, false)
  pending.release()
  await refreshing
  await tick()
  assert.deepEqual(f.calls, ['getPost'], 'a completed public response must not start getTask after onHide')
  assert.equal(f.view.detail.value, undefined)
  assert.equal(f.tasks.getDetail(f.post.id).detail, undefined)
  assert.equal(f.view.canContact.value, false)
})

test('copying a task contact performs both reads and copies only once', async (context) => {
  const f = await fixture(context)
  const id = f.view.detail.value.contacts[0].id
  await Promise.all([f.view.copyContact(id), f.view.copyContact(id)])
  assert.deepEqual(f.calls, ['getPost', 'getTask'])
  assert.deepEqual(f.copies, ['synthetic_owner_contact'])
  assert.deepEqual(f.toasts, ['已复制'])
})

test('a remotely revoked task contact cannot be copied from the visible old row', async (context) => {
  const f = await fixture(context)
  const id = f.view.detail.value.contacts[0].id
  await f.mutate('owner', 'revoke_contact', { kind: 'wechat' })
  await f.view.copyContact(id)
  assert.deepEqual(f.calls, ['getPost', 'getTask'])
  assert.deepEqual(f.view.detail.value.contacts, [])
  assert.deepEqual(f.copies, [])
  assert.deepEqual(f.toasts, ['内容已变更或暂时无法确认'])
})

test('account deletion before a task copy response clears data and prevents the late write', async (context) => {
  const f = await fixture(context)
  const pending = gate()
  f.controls.task = result => pending.hold(result)
  const copying = f.view.copyContact(f.view.detail.value.contacts[0].id)
  await pending.ready
  f.community.handleAccountError({ code: 'ACCOUNT_DELETING' })
  pending.release()
  await copying
  assert.equal(f.view.detail.value, undefined)
  assert.deepEqual(f.copies, [])
  assert.deepEqual(f.toasts, [])
})
