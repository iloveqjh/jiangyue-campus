/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { createLocalCommunityRepository, COMMUNITY_STORAGE_KEY } = await import('../src/repositories/community/local.ts')
const { ownDataStatusDto, ownCommunityCacheKeys } = await import('../src/repositories/community/own-data.ts')
const { createProductFeedbackRepository } = await import('../src/pages/feedback/repository.ts')
const { postDraftKey } = await import('../src/repositories/community/post-draft.ts')
const { replyDraftKey } = await import('../src/repositories/community/reply-draft.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useMessagesStore } = await import('../src/stores/messages.ts')
const { default: DataPage } = await import('../src/pages/profile/data.vue')

// Every identity, record and device API is synthetic memory data. No cloud calls.
const environment = 'synthetic-deletion-env'
const userId = 'synthetic-owner'
const dto = { publicUserId: userId, displayName: '合成同学', profileSource: 'self_reported', role: 'user' }
function storage() {
  const records = new Map()
  const modals = []
  const controls = { confirmations: [], failRemoval: false }
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    removeStorageSync(key) {
      if (controls.failRemoval)
        throw new Error('Synthetic storage error')
      records.delete(key)
    },
    getStorageInfoSync: () => ({ keys: [...records.keys()] }),
    setTabBarBadge: () => {},
    removeTabBarBadge: () => {},
    async showModal(input) {
      modals.push(input)
      return { confirm: controls.confirmations.shift() ?? false }
    },
  }
  return { records, modals, controls }
}
function server(initial = 'active') {
  const calls = []
  const state = { status: initial, processed: 0, remaining: 3, failProcess: false, pendingContent: 1 }
  const response = data => ({ ok: true, data })
  const current = () => ({ status: state.status, processed: state.processed, hasMore: state.status === 'deleting' })
  const transport = async (action, input = {}) => {
    calls.push({ action, input })
    if (action === 'getOwnDataDeletionStatus')
      return response(current())
    if (action === 'activateMyCommunityAccount') {
      assert.equal(input.confirm, true)
      state.status = 'active'
      return response(dto)
    }
    if (action === 'bootstrapCurrentUser')
      return state.status === 'active' ? response(dto) : { ok: false, error: { code: state.status === 'deleting' ? 'ACCOUNT_DELETING' : 'ACCOUNT_REQUIRED' } }
    if (action === 'startOwnDataDeletion') {
      assert.deepEqual(input, { confirm: true })
      if (state.status !== 'absent')
        state.status = 'deleting'
      return response(current())
    }
    if (action === 'processOwnDataDeletion') {
      if (state.failProcess) {
        state.failProcess = false
        throw new Error('Synthetic interrupted batch')
      }
      state.processed += 12
      if (--state.remaining <= 0)
        state.status = 'absent'
      return response(current())
    }
    if (action === 'continueContentDeletion') {
      assert.deepEqual(input, { kind: 'post', id: 'synthetic-post' })
      return response(true)
    }
    if (action === 'deletePost' || action === 'deleteComment') {
      if (state.pendingContent-- > 0)
        return { ok: false, error: { code: 'DELETION_IN_PROGRESS' } }
      return response(null)
    }
    if (action === 'listNotifications')
      return response({ items: [], unreadCount: 0, hasMore: false })
    if (action === 'listPosts')
      return response({ items: [], hasMore: false })
    throw new Error(`Unexpected synthetic action ${action}`)
  }
  return { calls, state, transport, repository: () => createCloudCommunityRepository(transport, environment) }
}
function stores(repository) {
  setActivePinia(createPinia())
  globalThis.__campusTestCommunityRepository = repository
  return { community: useCommunityStore(), messages: useMessagesStore() }
}
function page() {
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => DataPage.setup({}, { expose: () => {} }))
  view.visible.value = true
  return { view, hooks: { ...globalThis.__campusTestHooks }, stop: () => scope.stop() }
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
function deferredModals() {
  const prompts = []
  globalThis.uni.showModal = input => new Promise(resolve => prompts.push({ input, resolve }))
  return prompts
}
async function dataFixture(context, transport) {
  const saved = storage()
  const remote = server()
  const repository = createCloudCommunityRepository((action, input) => transport ? transport(remote, action, input) : remote.transport(action, input), environment)
  const { community } = stores(repository)
  await community.initialize()
  const current = page()
  context.after(current.stop)
  await current.view.refresh()
  remote.calls.length = 0
  return { ...saved, remote, community, current }
}

for (const step of [1, 2]) {
  test(`data deletion cancels confirmation ${step} across hide and show`, async (context) => {
    const f = await dataFixture(context)
    const prompts = deferredModals()
    const operation = f.current.view.removeOwnData()
    if (step === 2) {
      prompts[0].resolve({ confirm: true })
      await tick()
    }
    assert.equal(prompts.length, step)
    f.current.hooks.onHide()
    f.current.hooks.onShow()
    await tick()
    f.remote.calls.length = 0
    prompts[step - 1].resolve({ confirm: true })
    await operation
    assert.equal(prompts.length, step, 'a stale first confirmation cannot open the final decision')
    assert.deepEqual(f.remote.calls, [])
    assert.equal(f.remote.state.status, 'active')
    assert.equal(f.current.view.confirming.value, false)
  })
}

for (const change of ['account', 'environment', 'mode', 'status']) {
  test(`data deletion cancels its final confirmation after ${change} changes`, async (context) => {
    const f = await dataFixture(context)
    const prompts = deferredModals()
    const operation = f.current.view.removeOwnData()
    prompts[0].resolve({ confirm: true })
    await tick()
    assert.equal(prompts.length, 2)
    if (change === 'account')
      f.community.accountRevision++
    else if (change === 'environment')
      f.community.backendEnvironment = 'synthetic-other-environment'
    else if (change === 'mode')
      f.community.backendMode = 'local'
    else
      f.community.ownDataStatus = { status: 'absent', processed: 0, hasMore: false }
    f.remote.calls.length = 0
    prompts[1].resolve({ confirm: true })
    await operation
    assert.deepEqual(f.remote.calls, [])
    assert.equal(f.remote.state.status, 'active')
  })
}

test('a deletion start response cannot resume batches after hide and show', async (context) => {
  const delayed = gate()
  context.after(delayed.release)
  const f = await dataFixture(context, async (remote, action, input) => {
    const result = await remote.transport(action, input)
    return action === 'startOwnDataDeletion' ? delayed.hold(result) : result
  })
  f.controls.confirmations.push(true, true)
  const operation = f.current.view.removeOwnData()
  await delayed.ready
  f.current.hooks.onHide()
  f.current.hooks.onShow()
  delayed.release()
  await operation
  assert.deepEqual(f.remote.calls.map(call => call.action), ['startOwnDataDeletion'])
  assert.equal(f.community.accountState, 'deleting')
  assert.equal(f.remote.state.processed, 0)
  await f.current.view.refresh()
  assert.equal(f.remote.state.status, 'absent', 'the new view may explicitly resume the already authorized job')
})

test('an in-flight deletion batch finishes once but does not revive on re-show', async (context) => {
  const delayed = gate()
  context.after(delayed.release)
  const f = await dataFixture(context, async (remote, action, input) => {
    const result = await remote.transport(action, input)
    return action === 'processOwnDataDeletion' ? delayed.hold(result) : result
  })
  f.controls.confirmations.push(true, true)
  const operation = f.current.view.removeOwnData()
  await delayed.ready
  f.current.hooks.onHide()
  f.current.hooks.onShow()
  delayed.release()
  await operation
  assert.deepEqual(f.remote.calls.map(call => call.action), ['startOwnDataDeletion', 'processOwnDataDeletion'])
  assert.equal(f.remote.state.processed, 12)
  assert.equal(f.remote.state.status, 'deleting')
})

test('a new account observed during a deletion batch stops the old page continuation', async (context) => {
  const delayed = gate()
  context.after(delayed.release)
  const f = await dataFixture(context, async (remote, action, input) => {
    const result = await remote.transport(action, input)
    return action === 'processOwnDataDeletion' ? delayed.hold(result) : result
  })
  f.controls.confirmations.push(true, true)
  const operation = f.current.view.removeOwnData()
  await delayed.ready
  f.community.currentUser = { id: 'synthetic-new-account', nickname: '合成新身份', profileSource: 'self_reported' }
  f.community.accountState = 'active'
  delayed.release()
  await operation
  assert.equal(f.remote.calls.filter(call => call.action === 'processOwnDataDeletion').length, 1)
})

test('normal deletion completes every batch despite its own identity revision changes', async (context) => {
  const f = await dataFixture(context)
  f.controls.confirmations.push(true, true)
  await f.current.view.removeOwnData()
  assert.equal(f.remote.calls.filter(call => call.action === 'processOwnDataDeletion').length, 3)
  assert.equal(f.community.ownDataStatus.status, 'absent')
})

test('an old activation confirmation cannot open an account after hide and show', async (context) => {
  const f = await dataFixture(context)
  await f.community.continueOwnDataDeletion(true)
  const prompts = deferredModals()
  const operation = f.current.view.activate()
  f.current.hooks.onHide()
  f.current.hooks.onShow()
  await tick()
  f.remote.calls.length = 0
  prompts[0].resolve({ confirm: true })
  await operation
  assert.deepEqual(f.remote.calls, [])
  assert.equal(f.remote.state.status, 'absent')
})

test('deletion status rejects unsafe counters, unknown states and impossible completion', () => {
  assert.throws(() => ownDataStatusDto({ status: 'absent', hasMore: true }))
  assert.throws(() => ownDataStatusDto({ status: 'deleting', processed: -1, hasMore: true }))
  assert.throws(() => ownDataStatusDto({ status: 'complete', hasMore: false }))
  assert.deepEqual(ownDataStatusDto({ status: 'deleting', processed: 24, hasMore: true }).processed, 24)
})

test('missing cloud accounts are never created by bootstrap or repeated automatic loads', async () => {
  storage()
  const remote = server('absent')
  const { community, messages } = stores(remote.repository())
  await assert.rejects(community.initialize(), { code: 'ACCOUNT_REQUIRED', message: /我的 → 数据与隐私/ })
  assert.equal(community.accountState, 'absent')
  await assert.rejects(messages.refreshOnResume(), { code: 'ACCOUNT_REQUIRED' })
  await assert.rejects(community.load(), { code: 'ACCOUNT_REQUIRED' })
  assert.equal(remote.calls.filter(call => call.action === 'activateMyCommunityAccount').length, 0)
  await community.activateAccount()
  assert.equal(community.loaded, true)
  assert.equal(remote.calls.filter(call => call.action === 'activateMyCommunityAccount').length, 1)
})

test('cloud batches survive interruption and a fresh repository cleans only the deleted owner caches', async () => {
  const { records } = storage()
  const remote = server()
  const repository = remote.repository()
  const { community } = stores(repository)
  await community.initialize()
  const owned = [postDraftKey('cloud', environment, userId), postDraftKey('cloud', environment, userId, 'lost-found'), replyDraftKey('cloud', userId, 'synthetic-post'), `nanyue:community:cloud-marks:v1:${environment}:${userId}`, `nanyue:community:cloud-marks:v1:${environment}:${userId}:backup:1`]
  const preserved = ['nanyue:timetable:v1', 'synthetic:published-material', 'nanyue:post-draft:v1', postDraftKey('cloud', environment, 'other'), `nanyue:community:cloud-marks:v1:${environment}:other`]
  for (const key of [...owned, ...preserved])
    records.set(key, { synthetic: key })
  remote.state.failProcess = true
  await assert.rejects(community.continueOwnDataDeletion(true), /interrupted batch/)
  assert.equal(community.accountState, 'deleting')
  assert.ok(records.has(owned[0]), 'unconfirmed deletion does not pretend all local cleanup succeeded')
  const resumed = stores(remote.repository()).community
  await resumed.continueOwnDataDeletion()
  assert.equal(resumed.ownDataStatus.status, 'absent')
  assert.equal(resumed.ownDataStatus.processed, 36)
  assert.equal(resumed.currentUser.id, '')
  for (const key of owned)
    assert.equal(records.has(key), false, key)
  for (const key of preserved)
    assert.deepEqual(records.get(key), { synthetic: key }, key)
  await assert.rejects(resumed.initialize(), { code: 'ACCOUNT_REQUIRED' })
  assert.equal(remote.calls.filter(call => call.action === 'activateMyCommunityAccount').length, 0)
})

test('a completed cloud deletion with a local removal failure stays retryable after restart', async () => {
  const { records, controls } = storage()
  const remote = server()
  const first = stores(remote.repository()).community
  await first.initialize()
  const draft = postDraftKey('cloud', environment, userId)
  records.set(draft, { synthetic: 'private draft' })
  controls.failRemoval = true
  await assert.rejects(first.continueOwnDataDeletion(true), /尚未清理完成/)
  assert.equal(remote.state.status, 'absent')
  assert.equal(first.accountState, 'absent')
  controls.failRemoval = false
  const second = stores(remote.repository()).community
  await second.refreshOwnDataStatus()
  assert.equal(second.ownDataError, '')
  assert.equal(records.has(draft), false)
})

test('Local erasure preserves unrelated people, timetable and materials and requires explicit reopening', async () => {
  const { records, controls } = storage()
  const createdAt = '2026-10-24T00:00:00.000Z'
  const post = (id, authorId) => ({ id, authorId, type: 'dynamic', content: `合成内容${id}`, createdAt, likedBy: ['me', 'u2'], favoritedBy: ['me'] })
  records.set(COMMUNITY_STORAGE_KEY, {
    version: 1,
    currentUserId: 'me',
    currentUserProfile: { nickname: '合成本人' },
    posts: [post('own-post', 'me'), post('peer-post', 'u1')],
    comments: [
      { id: 'own-comment', postId: 'peer-post', authorId: 'me', content: '合成本人回复', createdAt },
      { id: 'peer-comment', postId: 'peer-post', authorId: 'u1', content: '合成他人回复', createdAt, parentCommentId: 'own-comment', replyToCommentId: 'own-comment', replyToUserId: 'me' },
    ],
  })
  records.set('nanyue:messages:v1', { version: 1, notifications: [
    { id: 'mine', recipientUserId: 'me', actorUserId: 'u1', type: 'comment', postId: 'own-post', commentId: 'peer-comment', createdAt },
    { id: 'other', recipientUserId: 'u1', actorUserId: 'u2', type: 'comment', postId: 'peer-post', commentId: 'peer-comment', createdAt },
  ] })
  records.set('nanyue:timetable:v1', { synthetic: 'preserved timetable' })
  records.set('synthetic:materials', { synthetic: 'preserved materials' })
  records.set(postDraftKey('local', '', 'me'), { synthetic: 'own draft' })
  const local = createLocalCommunityRepository()
  await local.initialize()
  await local.startOwnDataDeletion()
  controls.failRemoval = true
  await assert.rejects(local.processOwnDataDeletion(), /尚未清理完成/)
  controls.failRemoval = false
  const resumed = createLocalCommunityRepository()
  assert.equal((await resumed.processOwnDataDeletion()).status, 'absent')
  const saved = records.get(COMMUNITY_STORAGE_KEY)
  assert.deepEqual(saved.posts.map(item => item.id), ['peer-post'])
  assert.deepEqual(saved.posts[0].likedBy, ['u2'])
  assert.equal(saved.currentUserProfile, undefined)
  assert.deepEqual(saved.comments.map(item => item.id), ['peer-comment'])
  assert.equal(saved.comments[0].parentCommentId, undefined)
  assert.equal(saved.comments[0].replyToUserId, undefined)
  assert.deepEqual(records.get('nanyue:messages:v1').notifications.map(item => item.id), ['other'])
  assert.deepEqual(records.get('nanyue:timetable:v1'), { synthetic: 'preserved timetable' })
  assert.deepEqual(records.get('synthetic:materials'), { synthetic: 'preserved materials' })
  await assert.rejects(resumed.initialize(), { code: 'ACCOUNT_REQUIRED' })
  await resumed.activateAccount()
  assert.equal((await resumed.initialize()).nickname, '本机同学')
  assert.deepEqual((await resumed.listPosts()).items.map(item => item.id), ['peer-post'])
})

test('deleting local feedback explains its scope and points both the inbox and a fresh launch to the same consent screen', async (context) => {
  const { records, controls, modals } = storage()
  const { community, messages } = stores(createLocalCommunityRepository())
  await community.initialize()
  const feedback = createProductFeedbackRepository(() => community.currentUser)
  const picture = feedback.saveLocalImage('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZhcAAAAASUVORK5CYII=')
  const input = { category: 'bug', content: '合成反馈', contact: '', sourcePage: 'pages/profile', appVersion: '2.0.0', mediaAssetIds: [picture], clientRequestId: 'local-feedback' }
  const ticket = await feedback.submit(input)
  feedback.saveDraft({ ...input, mediaAssetIds: [], content: '合成补充' }, ticket.id)
  const current = page()
  context.after(current.stop)
  await current.view.refresh()
  controls.confirmations.push(true, true)
  await current.view.removeOwnData()
  assert.match(modals[0].content, /意见反馈.*截图/)
  assert.match(modals[0].content, /不会.*云端/)
  assert.match(current.view.storageScope.value, /本机.*不随学号切换.*反馈.*草稿.*不会自动迁移/)
  assert.equal(community.accountState, 'absent')
  for (const action of [() => messages.refreshOnResume(), () => createLocalCommunityRepository().initialize()]) {
    await assert.rejects(action(), (error) => {
      assert.equal(error.code, 'ACCOUNT_REQUIRED')
      assert.match(error.message, /我的 → 数据与隐私/)
      assert.doesNotMatch(error.message, /云端/)
      return true
    })
  }
  assert.equal([...records.keys()].some(key => key.includes('product-feedback:') && (key.includes(':draft:') || key.includes(':image:'))), false)
  assert.deepEqual(records.get('nanyue:product-feedback:v1:local').rows, [])
  assert.deepEqual(records.get('nanyue:product-feedback:v1:local').receipts, [])
})

test('late bootstrap and message responses cannot revive a deleted session', async () => {
  storage()
  const remote = server()
  let release
  const pending = new Promise(resolve => release = resolve)
  const repository = createCloudCommunityRepository((action, input) => action === 'bootstrapCurrentUser' ? pending : remote.transport(action, input), environment)
  const { community } = stores(repository)
  const old = community.initialize().catch(error => error)
  await community.continueOwnDataDeletion(true)
  release({ ok: true, data: dto })
  assert.equal((await old).code, 'ACCOUNT_REQUIRED')
  assert.equal(community.loaded, false)
  assert.equal(community.currentUser.id, '')

  const active = server()
  const base = active.repository()
  let releaseMessages
  const notifications = new Promise(resolve => releaseMessages = resolve)
  const current = stores({ ...base, listNotifications: () => notifications })
  await current.community.initialize()
  const oldMessages = current.messages.load()
  await Promise.resolve()
  await current.community.continueOwnDataDeletion(true)
  releaseMessages({ items: [{ id: 'synthetic-old-notice' }], unreadCount: 1, hasMore: false })
  await oldMessages
  assert.deepEqual(current.messages.notifications, [])
  assert.equal(current.messages.unreadCount, 0)
})

test('the actual data page requires both confirmations and only opens an account after explicit consent', async () => {
  const { modals, controls } = storage()
  const remote = server()
  const { community } = stores(remote.repository())
  await community.initialize()
  const current = page()
  await current.view.refresh()
  controls.confirmations.push(true, false)
  await current.view.removeOwnData()
  assert.equal(modals.length, 2)
  assert.match(modals[0].content, /意见反馈.*截图/)
  assert.match(current.view.storageScope.value, /微信.*本机课表.*个人日程.*收藏.*草稿.*不会自动迁移/)
  assert.equal(remote.calls.some(call => call.action === 'startOwnDataDeletion'), false)
  controls.confirmations.push(true, true)
  await current.view.removeOwnData()
  assert.equal(community.ownDataStatus.status, 'absent')
  assert.equal(remote.calls.some(call => call.action === 'activateMyCommunityAccount'), false)
  controls.confirmations.push(false)
  await current.view.activate()
  assert.equal(remote.calls.some(call => call.action === 'activateMyCommunityAccount'), false)
  controls.confirmations.push(true)
  await current.view.activate()
  assert.equal(community.accountState, 'active')
  current.stop()
})

test('single-content unfinished cleanup persists across reload and has a reachable continuation action', async () => {
  storage()
  const remote = server()
  const first = remote.repository()
  await first.initialize()
  await assert.rejects(first.deletePost('synthetic-post'), { code: 'DELETION_IN_PROGRESS' })
  const second = remote.repository()
  const { community } = stores(second)
  await community.loadPendingContentDeletions()
  assert.deepEqual(community.pendingContentDeletes, [{ kind: 'post', id: 'synthetic-post' }])
  await community.continueContentDeletions()
  assert.equal(remote.calls.at(-1).action, 'continueContentDeletion')
  assert.deepEqual(community.pendingContentDeletes, [])
  assert.deepEqual(second.pendingContentDeletions(), [])
})

test('cache selection treats exact identities and environment boundaries separately', () => {
  const own = postDraftKey('cloud', environment, userId)
  const other = postDraftKey('cloud', environment, `${userId}-other`)
  assert.deepEqual(ownCommunityCacheKeys('cloud', environment, userId, [own, other, 'nanyue:timetable:v1', 'nanyue:post-draft:v1']), [own])
})

test('a known current user never cleans a different cached identity or its pending deletion ledger', async () => {
  const { records } = storage()
  const remote = server()
  const repository = remote.repository()
  await repository.initialize()
  const owned = postDraftKey('cloud', environment, userId)
  const other = postDraftKey('cloud', environment, 'synthetic-other')
  const ledger = `nanyue:community:deletion-owner:v1:${environment}`
  records.set(ledger, 'synthetic-other')
  records.set(owned, { synthetic: 'mine' })
  records.set(other, { synthetic: 'theirs' })
  repository.clearOwnLocalCaches()
  assert.equal(records.has(owned), false)
  assert.deepEqual(records.get(other), { synthetic: 'theirs' })
  assert.equal(records.get(ledger), 'synthetic-other')
})

test('owner cache cleanup removes both pending ledger generations for only this account and environment', async () => {
  const { records } = storage()
  const repo = server().repository()
  await repo.initialize()
  const key = (v, env, id) => `nanyue:community:pending-delete:${v}:${env}:${id}`
  for (const v of ['v1', 'v2']) {
    records.set(key(v, environment, userId), [{ kind: 'post', id: 'mine' }])
    records.set(key(v, environment, 'other'), [{ kind: 'post', id: 'other' }])
    records.set(key(v, 'other-env', userId), [{ kind: 'post', id: 'other-env' }])
  }
  repo.clearOwnLocalCaches()
  for (const v of ['v1', 'v2']) {
    assert.equal(records.has(key(v, environment, userId)), false)
    assert.equal(records.get(key(v, environment, 'other'))[0].id, 'other')
    assert.equal(records.get(key(v, 'other-env', userId))[0].id, 'other-env')
  }
})
