/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { sameCommentSubmission } = await import('../src/repositories/community/comment-state.ts')
const { CommunityApiError } = await import('../src/repositories/community/contract.ts')
const { parseReplyDraft, replyDraftKey } = await import('../src/repositories/community/reply-draft.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useMessagesStore } = await import('../src/stores/messages.ts')
const { default: DetailPage } = await import('../src/pages/community/post-detail.vue')
const { default: MessagesPage } = await import('../src/pages/messages.vue')

// All users, contact strings, database records and device storage are synthetic.
function success(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}
function device() {
  const records = new Map()
  const toasts = []
  const modals = []
  const actionSheets = []
  const clipboard = []
  const navigations = []
  let confirm = true
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    setTabBarBadge: () => {},
    removeTabBarBadge: () => {},
    showToast: value => toasts.push(value.title),
    showModal: (input) => {
      modals.push(input)
      input.success?.({ confirm })
    },
    showActionSheet: input => actionSheets.push(input),
    setClipboardData: ({ data, success }) => {
      clipboard.push(data)
      success()
    },
    navigateBack: () => navigations.push('back'),
    navigateTo: input => navigations.push(input.url),
    pageScrollTo: () => {},
    getNetworkType: input => input.success?.({ networkType: 'wifi' }),
  }
  return { records, toasts, modals, actionSheets, clipboard, navigations, setConfirm: value => confirm = value }
}
function gate() {
  let release
  let enter
  const ready = new Promise(resolve => enter = resolve)
  const waiting = new Promise(resolve => release = resolve)
  return { ready, release, async hold(value) {
    enter()
    await waiting
    return value
  } }
}
async function fixture(actor = 'A', transport, lifecycle = false, trashUI = lifecycle) {
  const saved = device()
  const db = memoryDb()
  let now = Date.UTC(2026, 9, 26)
  const api = createApi(db, {
    now: () => ++now,
    moderation: { check: async () => 'pass' },
    lifecycleEnabled: lifecycle,
    trashRetentionMs: 60_000,
  })
  const call = (who, action, input = {}) => api({ action, input }, `synthetic-private-ui-${who}`)
  const A = success(await call('A', 'activateMyCommunityAccount', { confirm: true }))
  const B = success(await call('B', 'activateMyCommunityAccount', { confirm: true }))
  const C = success(await call('C', 'activateMyCommunityAccount', { confirm: true }))
  const post = success(await call('B', 'createPost', { category: 'dynamic', content: '合成校园对话', clientRequestId: 'post' }))
  const root = success(await call('C', 'createComment', { postId: post.id, content: '合成公开回应 C', clientRequestId: 'root' }))
  const other = success(await call('B', 'createComment', { postId: post.id, content: '合成公开回应 B', clientRequestId: 'other' }))
  const repository = createCloudCommunityRepository(async (action, input) => {
    const result = await call(actor, action, input)
    return transport ? transport(action, input, result) : result
  }, 'synthetic-private-ui-env')
  Object.assign(repository, { feedV2Enabled: lifecycle, postLifecycleEnabled: lifecycle, postTrashEnabled: trashUI })
  globalThis.__campusTestCommunityRepository = repository
  setActivePinia(createPinia())
  const community = useCommunityStore()
  const messages = useMessagesStore()
  await community.initialize()
  const draftKey = replyDraftKey('cloud', community.currentUser.id, post.id)
  return { ...saved, db, call, A, B, C, post, root, other, repository, community, messages, draftKey }
}
function page(component, context) {
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => component.setup({}, { expose: () => {} }))
  const current = { view, hooks: { ...globalThis.__campusTestHooks } }
  context.after(() => scope.stop())
  return current
}
async function openDetail(f, context, query = {}) {
  const current = page(DetailPage, context)
  current.hooks.onLoad({ id: f.post.id, ...query })
  await current.hooks.onShow()
  for (let index = 0; index < 30 && current.view.detailLoading.value; index++)
    await tick()
  assert.equal(current.view.detailLoading.value, false)
  assert.equal(current.view.post.value?.id, f.post.id)
  return current
}

test('comment entry keeps private messages out of public branches and opens the requested location', async (context) => {
  const f = await fixture('A')
  const create = { postId: f.post.id, replyToCommentId: f.root.id }
  const child = success(await f.call('A', 'createComment', { ...create, content: '公开子回复', clientRequestId: 'public-branch' }))
  const note = success(await f.call('A', 'createPrivateComment', { ...create, content: '仅发给这一位', audience: 'private', clientRequestId: 'private-branch' }))
  const scrolls = []
  globalThis.uni.pageScrollTo = input => scrolls.push(input.selector)
  const list = await openDetail(f, context, { section: 'comments' })
  assert.equal(list.view.commentsFirst.value, true)
  assert.deepEqual(scrolls, [])
  assert.deepEqual(list.view.publicChildren.value.get(f.root.id).map(row => row.id), [child.id])
  assert.deepEqual(list.view.privateComments.value.map(row => row.id), [note.id])
  assert.equal(list.view.expandedThreads.value.size, 0)
  await list.view.reply(list.view.privateComments.value[0])
  list.view.draft.value = '保留这份草稿'
  list.view.closeComposer()
  assert.equal(list.view.composerOpen.value, false)
  await list.view.openComposer()
  assert.equal(list.view.composerOpen.value, true)
  assert.equal(list.view.audience.value, 'private')
  assert.equal(list.view.draft.value, '保留这份草稿')
  list.hooks.onHide()
  const notice = await openDetail(f, context, { commentId: child.id })
  assert.equal(notice.view.commentsFirst.value, false)
  assert.equal(notice.view.expandedThreads.value.has(f.root.id), true)
  assert.equal(scrolls.at(-1), `#comment-${child.id}`)
})
async function openPostManagement(f, current) {
  current.view.postMenu()
  const menu = f.actionSheets.at(-1)
  assert.ok(menu.itemList.includes('帖子管理'))
  await menu.success({ tapIndex: menu.itemList.indexOf('帖子管理') })
  return f.actionSheets.at(-1)
}

test('post management archives, recycles and restores without changing publication time', async (context) => {
  const f = await fixture('B', undefined, true)
  const current = await openDetail(f, context)
  const manage = async (label) => {
    const choices = await openPostManagement(f, current)
    assert.ok(choices.itemList.includes(label))
    await choices.success({ tapIndex: choices.itemList.indexOf(label) })
  }

  await manage('归档')
  assert.ok(success(await f.call('B', 'getPost', { postId: f.post.id })).feedMeta.archivedAt)
  await manage('移入回收站')
  assert.ok(f.modals.some(item => item.title === '帖子已移入回收站' && item.confirmText === '恢复'))
  const restored = success(await f.call('B', 'getPost', { postId: f.post.id }))
  assert.equal(restored.createdAt, f.post.createdAt)
  assert.equal(restored.lifecycleRevision, 3)
  assert.ok(restored.feedMeta.archivedAt)
})

function pendingDetailModal(action) {
  let modal
  globalThis.uni.showModal = input => modal = input
  const operation = action()
  assert.ok(modal, 'exercise the real detail SFC confirmation callback')
  return { operation, confirm: async () => {
    await modal.success({ confirm: true })
    await operation
  } }
}

async function showDetailAgain(current) {
  await current.hooks.onShow()
  for (let index = 0; index < 30 && current.view.detailLoading.value; index++)
    await tick()
}

test('触屏关闭上层菜单前不打开帖子管理，离开页面后不再弹出', async (context) => {
  const f = await fixture('B', undefined, true)
  const current = await openDetail(f, context)
  current.view.postMenu()
  const menu = f.actionSheets.at(-1)
  const opening = menu.success({ tapIndex: menu.itemList.indexOf('帖子管理') })
  assert.equal(f.actionSheets.length, 1)
  current.hooks.onHide()
  await opening
  assert.equal(f.actionSheets.length, 1)
})

test('关闭操作菜单期间切换账号不再弹出旧帖举报原因', async (context) => {
  const f = await fixture('A')
  const { view } = await openDetail(f, context)
  view.postMenu()
  const menu = f.actionSheets.at(-1)
  const opening = menu.success({ tapIndex: menu.itemList.indexOf('举报') })
  f.community.accountRevision++
  await opening
  assert.equal(f.actionSheets.length, 1)
})

test('举报原因菜单不会在换号后再打开旧帖的补充说明', async (context) => {
  const f = await fixture('A')
  const { view } = await openDetail(f, context)
  view.postMenu()
  const menu = f.actionSheets.at(-1)
  await menu.success({ tapIndex: menu.itemList.indexOf('举报') })
  const reasons = f.actionSheets.at(-1)
  assert.notEqual(reasons, menu)
  f.community.accountRevision++
  reasons.success({ tapIndex: 0 })
  assert.equal(f.modals.length, 0)
})

test('离开详情再回来不提交旧的评论举报，重新选择后可以正常提交', async (context) => {
  const reports = []
  const f = await fixture('A', (action, input, result) => {
    if (action === 'reportContent')
      reports.push(input)
    return result
  })
  const current = await openDetail(f, context)
  async function startReport() {
    current.view.commentMenu(current.view.comments.value.find(item => item.id === f.root.id))
    const menu = f.actionSheets.at(-1)
    await menu.success({ tapIndex: menu.itemList.indexOf('举报') })
    const reasons = f.actionSheets.at(-1)
    return pendingDetailModal(() => reasons.success({ tapIndex: 0 }))
  }
  const stale = await startReport()
  current.hooks.onHide()
  await showDetailAgain(current)
  await stale.confirm()
  assert.deepEqual(reports, [])
  const fresh = await startReport()
  await fresh.confirm()
  assert.deepEqual(reports.map(item => item.targetId), [f.root.id])
  assert.equal(f.toasts.at(-1), '举报已提交')
})

for (const reopen of [false, true]) {
  test(`post deletion rejects a hidden confirmation, re-show: ${reopen}`, async (context) => {
    const calls = []
    const f = await fixture('B', (action, input, result) => {
      calls.push({ action, input })
      return result
    })
    const current = await openDetail(f, context)
    const decision = pendingDetailModal(() => current.view.deleteMine())
    current.hooks.onHide()
    if (reopen)
      await showDetailAgain(current)
    calls.length = 0
    await decision.confirm()
    assert.deepEqual(calls, [])
    assert.equal(success(await f.call('B', 'getPost', { postId: f.post.id })).content, f.post.content)
    assert.deepEqual(f.navigations, [])
  })
}

test('an old author menu cannot delete or edit a replacement post', async (context) => {
  const calls = []
  const f = await fixture('B', (action, input, result) => {
    calls.push({ action, input })
    return result
  })
  const current = await openDetail(f, context)
  current.view.authorMenu()
  const oldMenu = f.actionSheets.at(-1)
  const replacement = success(await f.call('B', 'createPost', { category: 'dynamic', content: '合成后到的新帖子', clientRequestId: 'replacement-post' }))
  current.hooks.onLoad({ id: replacement.id })
  await showDetailAgain(current)
  calls.length = 0
  await oldMenu.success({ tapIndex: oldMenu.itemList.indexOf('删除') })
  await oldMenu.success({ tapIndex: oldMenu.itemList.indexOf('编辑') })
  assert.equal(f.modals.length, 0, 'the old menu must not open a new destructive decision')
  assert.deepEqual(calls, [])
  assert.deepEqual(f.navigations, [])
  assert.equal(success(await f.call('B', 'getPost', { postId: replacement.id })).content, replacement.content)
})

test('post deletion rejects a confirmation from the previous account session', async (context) => {
  const calls = []
  const f = await fixture('B', (action, input, result) => {
    calls.push({ action, input })
    return result
  })
  const current = await openDetail(f, context)
  const decision = pendingDetailModal(() => current.view.deleteMine())
  f.community.accountRevision++
  await current.view.loadDetail()
  calls.length = 0
  await decision.confirm()
  assert.deepEqual(calls, [])
  assert.equal(success(await f.call('B', 'getPost', { postId: f.post.id })).content, f.post.content)
})

test('post deletion cannot adopt a newly loaded edit revision', async (context) => {
  const calls = []
  const f = await fixture('B', (action, input, result) => {
    calls.push({ action, input })
    return result
  })
  const current = await openDetail(f, context)
  const decision = pendingDetailModal(() => current.view.deleteMine())
  await f.community.updatePost(f.post.id, { type: 'dynamic', content: '合成刚刚编辑的新正文' }, 0)
  await current.view.loadDetail()
  calls.length = 0
  await decision.confirm()
  assert.deepEqual(calls, [])
  assert.equal(success(await f.call('B', 'getPost', { postId: f.post.id })).content, '合成刚刚编辑的新正文')
})

test('comment deletion rejects a confirmation after the page is re-shown', async (context) => {
  const calls = []
  const f = await fixture('B', (action, input, result) => {
    calls.push({ action, input })
    return result
  })
  const current = await openDetail(f, context)
  const target = f.community.getComments(f.post.id).find(item => item.id === f.other.id)
  const decision = pendingDetailModal(() => current.view.deleteOwnComment(target))
  current.hooks.onHide()
  await showDetailAgain(current)
  calls.length = 0
  await decision.confirm()
  assert.deepEqual(calls, [])
  assert.equal(success(await f.call('B', 'getComment', { commentId: f.other.id })).content, f.other.content)
})

test('post status decisions reject a result after leaving the view', async (context) => {
  const calls = []
  const f = await fixture('B', (action, input, result) => {
    calls.push({ action, input })
    return result
  })
  f.post = success(await f.call('B', 'createPost', { category: 'help', content: '合成待解决需求', clientRequestId: 'help-decision' }))
  const current = await openDetail(f, context)
  current.view.authorMenu()
  const menu = f.actionSheets.at(-1)
  const decision = pendingDetailModal(() => menu.success({ tapIndex: menu.itemList.indexOf('标记已解决') }))
  current.hooks.onHide()
  await showDetailAgain(current)
  calls.length = 0
  await decision.confirm()
  assert.deepEqual(calls, [])
  assert.equal(success(await f.call('B', 'getPost', { postId: f.post.id })).progressStatus, 'pending')
})

test('a current post status decision still updates the original post', async (context) => {
  const f = await fixture('B')
  f.post = success(await f.call('B', 'createPost', { category: 'help', content: '合成正常需求', clientRequestId: 'help-current' }))
  const current = await openDetail(f, context)
  current.view.authorMenu()
  const menu = f.actionSheets.at(-1)
  await pendingDetailModal(() => menu.success({ tapIndex: menu.itemList.indexOf('标记已解决') })).confirm()
  assert.equal(success(await f.call('B', 'getPost', { postId: f.post.id })).progressStatus, 'resolved')
  assert.ok(f.toasts.includes('状态已更新'))
})

test('an old comment action sheet cannot open a fresh deletion after re-show', async (context) => {
  const f = await fixture('B')
  const current = await openDetail(f, context)
  const target = f.community.getComments(f.post.id).find(item => item.id === f.other.id)
  current.view.commentMenu(target)
  const menu = f.actionSheets.at(-1)
  current.hooks.onHide()
  await showDetailAgain(current)
  await menu.success({ tapIndex: menu.itemList.indexOf('删除') })
  assert.equal(f.modals.length, 0)
  assert.equal(success(await f.call('B', 'getComment', { commentId: target.id })).content, target.content)
})

test('late acknowledgement of a sent deletion cannot navigate away from another post', async (context) => {
  const delayed = gate()
  const calls = []
  const f = await fixture('B', (action, input, result) => {
    calls.push({ action, input })
    return action === 'deletePostIfCurrent' ? delayed.hold(result) : result
  })
  context.after(delayed.release)
  const current = await openDetail(f, context)
  const decision = pendingDetailModal(() => current.view.deleteMine())
  const deleting = decision.confirm()
  await delayed.ready
  current.hooks.onHide()
  const replacement = success(await f.call('B', 'createPost', { category: 'dynamic', content: '合成另一个详情页', clientRequestId: 'late-replacement' }))
  current.hooks.onLoad({ id: replacement.id })
  await showDetailAgain(current)
  delayed.release()
  await deleting
  assert.deepEqual(calls.filter(item => item.action.startsWith('deletePost')), [{ action: 'deletePostIfCurrent', input: { postId: f.post.id, expected: { source: 'detail', lifecycleRevision: 0, editRevision: 0, status: null } } }])
  assert.deepEqual(f.navigations, [])
  assert.equal(current.view.post.value.id, replacement.id)
})

test('normal post deletion still succeeds after its own cache invalidation', async (context) => {
  const f = await fixture('B')
  const current = await openDetail(f, context)
  await pendingDetailModal(() => current.view.deleteMine()).confirm()
  assert.equal((await f.call('B', 'getPost', { postId: f.post.id })).error.code, 'POST_DELETED')
  assert.deepEqual(f.navigations, ['back'])
  assert.ok(f.toasts.includes('帖子已删除'))
})

test('a deletion with a lost response can retry the original idempotent operation', async (context) => {
  let first = true
  const f = await fixture('B', (action, _input, result) => {
    if (action === 'deletePostIfCurrent' && first) {
      first = false
      throw new Error('synthetic lost deletion response')
    }
    return result
  })
  const current = await openDetail(f, context)
  await pendingDetailModal(() => current.view.deleteMine()).confirm()
  assert.deepEqual(f.navigations, [])
  assert.ok(f.toasts.includes('synthetic lost deletion response'))
  await pendingDetailModal(() => current.view.deleteMine()).confirm()
  assert.deepEqual(f.navigations, ['back'])
  assert.equal((await f.call('B', 'getPost', { postId: f.post.id })).error.code, 'POST_DELETED')
})

test('normal comment deletion still succeeds and does not remove other replies', async (context) => {
  const f = await fixture('B')
  const current = await openDetail(f, context)
  const target = f.community.getComments(f.post.id).find(item => item.id === f.other.id)
  await pendingDetailModal(() => current.view.deleteOwnComment(target)).confirm()
  assert.equal(success(await f.call('B', 'getComment', { commentId: f.other.id })).unavailable, true)
  assert.equal(success(await f.call('B', 'getComment', { commentId: f.root.id })).content, f.root.content)
  assert.ok(f.toasts.includes('评论已删除'))
})

test('the immediate restore prompt cannot cross a hide and show boundary', async (context) => {
  const calls = []
  const f = await fixture('B', (action, input, result) => {
    calls.push({ action, input })
    return result
  }, true)
  const current = await openDetail(f, context)
  const modals = []
  globalThis.uni.showModal = input => modals.push(input)
  const choices = await openPostManagement(f, current)
  const trashIndex = choices.itemList.indexOf('移入回收站')
  assert.ok(trashIndex >= 0)
  const operation = choices.success({ tapIndex: trashIndex })
  assert.equal(modals[0]?.title, '移入回收站？')
  modals[0].success({ confirm: true })
  for (let i = 0; i < 30 && modals.length < 2; i++)
    await tick()
  assert.equal(modals[1]?.title, '帖子已移入回收站')
  current.hooks.onHide()
  await showDetailAgain(current)
  calls.length = 0
  modals[1].success({ confirm: true })
  await operation
  assert.deepEqual(calls, [])
  assert.equal(current.view.post.value, undefined)
  assert.equal((await f.call('B', 'getPost', { postId: f.post.id })).error.code, 'POST_HIDDEN')
})

function privateDraft(f, content = '合成私密草稿 synthetic_private_contact') {
  return {
    content,
    audience: 'private',
    recipientUserId: f.C.publicUserId,
    target: { rootId: f.root.id, targetCommentId: f.root.id, userId: f.C.publicUserId, nickname: f.C.displayName },
  }
}

test('first public reply keeps its target and draft across cancelled and completed profile setup', async (context) => {
  const requests = []
  const f = await fixture('A', (action, input, result) => {
    if (action === 'createComment')
      requests.push(input)
    return result
  })
  f.community.currentUser = { ...f.community.currentUser, profileSetupRequired: true }
  const current = await openDetail(f, context)
  await current.view.reply(current.view.roots.value.find(item => item.id === f.root.id))
  const content = '补完资料后再发这条回复'
  current.view.draft.value = content
  await current.view.send()
  await current.view.send()
  assert.deepEqual(f.navigations, ['/pages/profile/edit?required=1'])
  assert.deepEqual(requests, [])
  const saved = parseReplyDraft(f.records.get(f.draftKey))
  assert.equal(saved.content, content)
  assert.equal(saved.audience, 'public')
  assert.equal(saved.target.targetCommentId, f.root.id)

  current.hooks.onHide()
  await showDetailAgain(current)
  assert.equal(current.view.composerOpen.value, true)
  assert.equal(current.view.draft.value, content)
  assert.equal(current.view.replying.value.targetCommentId, f.root.id)
  assert.deepEqual(requests, [])
  await current.view.send()
  assert.equal(f.navigations.length, 2)

  current.hooks.onHide()
  f.community.currentUser = { ...f.community.currentUser, profileSetupRequired: false }
  await showDetailAgain(current)
  assert.equal(current.view.composerOpen.value, true)
  assert.deepEqual(requests, [])
  await current.view.send()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].content, content)
  assert.equal(requests[0].replyToCommentId, f.root.id)
  assert.equal(requests[0].audience, 'public')
  assert.equal(current.view.draft.value, '')
})

test('a server-required profile resumes the same request after manual confirmation', async (context) => {
  const f = await fixture('A')
  const create = f.repository.createComment.bind(f.repository)
  const requestIds = []
  f.repository.createComment = async (input, requestId) => {
    requestIds.push(requestId)
    if (requestIds.length === 1)
      throw new CommunityApiError('PROFILE_SETUP_REQUIRED', '请先完善个人资料')
    return create(input, requestId)
  }
  const current = await openDetail(f, context)
  await current.view.openComposer()
  current.view.draft.value = '服务端要求先确认资料的公开回复'
  await current.view.send()
  await current.view.send()
  assert.deepEqual(f.navigations, ['/pages/profile/edit?required=1'])
  const saved = parseReplyDraft(f.records.get(f.draftKey))
  assert.equal(saved.pending.requestId, requestIds[0])
  assert.equal(requestIds.length, 1)
  current.hooks.onHide()
  await showDetailAgain(current)
  assert.equal(current.view.draft.value, saved.content)
  assert.equal(current.view.composerOpen.value, true)
  await current.view.send()
  assert.deepEqual(requestIds, [saved.pending.requestId, saved.pending.requestId])
  assert.equal(current.view.draft.value, '')
})

test('an old account profile error cannot open a profile or expose an old draft after switching', async (context) => {
  const f = await fixture('A')
  const pending = gate()
  f.repository.createComment = async () => {
    await pending.hold()
    throw new CommunityApiError('PROFILE_SETUP_REQUIRED', '请先完善个人资料')
  }
  const current = await openDetail(f, context)
  await current.view.openComposer()
  const oldContent = '上一账号的草稿'
  current.view.draft.value = oldContent
  const sending = current.view.send()
  await pending.ready
  current.hooks.onHide()
  f.community.accountRevision++
  f.community.currentUser = { ...f.community.currentUser, id: f.C.publicUserId, profileSetupRequired: true }
  await showDetailAgain(current)
  pending.release()
  await sending
  assert.deepEqual(f.navigations, [])
  assert.equal(current.view.draft.value, '')
  assert.equal(current.view.composerOpen.value, false)
  assert.equal(parseReplyDraft(f.records.get(f.draftKey)).content, oldContent)
})

test('楼主选私密但未指定同学时，取消、收起和重开都不能发送或丢稿', async (context) => {
  const requests = []
  const f = await fixture('B', (action, input, result) => {
    if (action === 'createComment' || action === 'createPrivateComment')
      requests.push(action)
    return result
  })
  const current = await openDetail(f, context)
  const { view } = current
  await view.openComposer()
  const content = '合成寻物特征，等回复后单独告诉同学'
  view.draft.value = content
  view.chooseAudience()
  const options = f.actionSheets.at(-1)
  await options.success({ tapIndex: 1 })
  await view.send()
  assert.deepEqual(requests, [])
  assert.doesNotMatch(options.itemList[1], /仅我和/)
  assert.equal(view.privateSendBlocked.value, true)
  await view.reply(view.roots.value.find(item => item.id === f.other.id))
  assert.equal(view.replying.value, undefined, '自己的公开留言不能成为私密对象')
  view.chooseAudience()
  f.actionSheets.at(-1).fail?.({ errMsg: 'showActionSheet:fail cancel' })
  view.closeComposer()
  await view.openComposer()
  assert.equal(view.draft.value, content)
  current.hooks.onHide()
  current.hooks.onUnload()
  const saved = parseReplyDraft(f.records.get(f.draftKey))
  assert.equal(saved.audience, 'private')
  assert.equal(saved.recipientUserId, '')
  assert.equal(saved.pending, undefined)
  const reopened = await openDetail(f, context)
  assert.equal(reopened.view.draft.value, content)
  assert.equal(reopened.view.privateSendBlocked.value, true)
  await reopened.view.send()
  assert.deepEqual(requests, [])
  assert.equal(f.modals.length, 0)
})

test('楼主取消改公开会保留私密草稿，确认后只能发送重新填写的公开内容', async (context) => {
  const f = await fixture('B')
  const { view } = await openDetail(f, context)
  const content = '合成认领特征'
  view.draft.value = content
  async function select(tapIndex) {
    view.chooseAudience()
    await f.actionSheets.at(-1).success({ tapIndex })
  }
  await select(1)
  f.setConfirm(false)
  await select(0)
  assert.equal(view.audience.value, 'private')
  assert.equal(view.draft.value, content)
  assert.equal(view.privateSendBlocked.value, true)
  f.setConfirm(true)
  await select(0)
  assert.equal(view.audience.value, 'public')
  assert.equal(view.draft.value, '')
  assert.equal(f.records.get(f.draftKey).content, '')
  const announcement = '合成失物已经找到了，谢谢大家'
  view.draft.value = announcement
  await view.send()
  assert.ok(view.roots.value.some(item => item.content === announcement))
  assert.ok(!view.comments.value.some(item => item.content === content))
})

test('从自己在别人帖子下的留言改私密时，不会自动转给楼主，明确点选后保留正文', async (context) => {
  const f = await fixture('C')
  const { view } = await openDetail(f, context)
  await view.reply(view.roots.value.find(item => item.id === f.root.id))
  const content = '合成补充说明'
  view.draft.value = content
  view.chooseAudience()
  await f.actionSheets.at(-1).success({ tapIndex: 1 })
  assert.equal(view.privateSendBlocked.value, true)
  assert.equal(view.privateRecipientId.value, '')
  view.chooseAudience()
  const menu = f.actionSheets.at(-1)
  assert.match(menu.itemList[1], /仅我和/)
  await menu.success({ tapIndex: 1 })
  assert.equal(view.privateRecipientId.value, f.B.publicUserId)
  assert.equal(view.draft.value, content)
  assert.equal(view.privateSendBlocked.value, false)
})

test('待选人的私密稿只接受显式空收件人，不接受混入的旧对象和未决发送', () => {
  const unassigned = { audience: 'private', recipientUserId: '', content: '合成待选人草稿' }
  assert.equal(parseReplyDraft(unassigned)?.audience, 'private')
  const target = { rootId: 'root', targetCommentId: 'root', userId: 'other', nickname: '其他同学' }
  assert.equal(parseReplyDraft({ ...unassigned, target }), undefined)
  assert.equal(parseReplyDraft({ ...unassigned, pending: { key: 'key', requestId: 'old' } }), undefined)
})

test('the public profile gate still allows a private reply to its selected recipient', async (context) => {
  const f = await fixture('A')
  f.community.currentUser = { ...f.community.currentUser, profileSetupRequired: true }
  const current = await openDetail(f, context)
  await current.view.reply(current.view.roots.value.find(item => item.id === f.root.id))
  current.view.chooseAudience()
  await f.actionSheets.at(-1).success({ tapIndex: 1 })
  const content = '这条回复仅发送给指定同学'
  current.view.draft.value = content
  await current.view.send()
  assert.deepEqual(f.navigations, [])
  const record = current.view.privateComments.value.find(item => item.content === content)
  assert.equal(record?.audience, 'private')
  assert.equal(record?.recipientUserId, f.C.publicUserId)
  assert.ok(!current.view.roots.value.some(item => item.content === content))
})

test('restoring a private draft whose target was deleted preserves its audience and cannot publish it', async (context) => {
  const created = []
  const f = await fixture('A', (action, input, result) => {
    if (action === 'createComment' || action === 'createPrivateComment')
      created.push(input)
    return result
  })
  const saved = privateDraft(f)
  f.records.set(f.draftKey, saved)
  success(await f.call('C', 'deleteComment', { commentId: f.root.id }))
  const current = await openDetail(f, context)
  assert.equal(current.view.draft.value, saved.content)
  assert.equal(current.view.audience.value, 'private')
  assert.equal(current.view.replying.value.targetCommentId, f.root.id)
  assert.equal(current.view.privateRecipientId.value, f.C.publicUserId)
  assert.equal(current.view.privateSendBlocked.value, true)
  assert.match(current.view.privateTargetIssue.value, /已不可用/)
  await current.view.send()
  assert.deepEqual(created, [])
  assert.equal(f.db.collections.get('comments').size, 2)
  assert.equal(f.records.get(f.draftKey).audience, 'private')
  assert.equal(f.records.get(f.draftKey).content, saved.content)
})

test('replying to your own private record addresses the other participant and cannot choose public scope', async (context) => {
  const f = await fixture()
  const reply = success(await f.call('A', 'createPrivateComment', { postId: f.post.id, content: '合成私密回应', replyToCommentId: f.root.id, audience: 'private', clientRequestId: 'private-root' }))
  const current = await openDetail(f, context)
  const record = f.community.getComments(f.post.id).find(item => item.id === reply.id)
  assert.ok(record)
  await current.view.reply(record)
  assert.equal(current.view.recipientId.value, f.C.publicUserId)
  assert.notEqual(current.view.recipientId.value, f.A.publicUserId)
  assert.equal(current.view.privateRecipientId.value, f.C.publicUserId)
  assert.equal(current.view.replying.value.privateOnly, true)
  assert.equal(current.view.audience.value, 'private')
  current.view.chooseAudience()
  assert.equal(f.actionSheets.length, 0)
  assert.equal(current.view.audience.value, 'private')
  assert.match(f.toasts.at(-1), /不能转为公开/)
})

test('撤回自己正在回复的私密消息，草稿仍属原对象且停止发送，重新选中同一人后可续写', async (context) => {
  const f = await fixture('A')
  const sent = success(await f.call('A', 'createPrivateComment', {
    postId: f.post.id,
    content: '合成旧消息',
    replyToCommentId: f.root.id,
    clientRequestId: 'withdraw-own-private',
  }))
  const { view } = await openDetail(f, context)
  const target = view.privateComments.value.find(row => row.id === sent.id)
  await view.reply(target)
  const content = '合成新线索'
  view.draft.value = content
  view.deleteOwnComment(target)
  for (let attempt = 0; attempt < 30 && view.deletingCommentId.value; attempt++)
    await tick()
  assert.ok(f.toasts.includes('评论已删除'))
  assert.equal(view.privateSendBlocked.value, true)
  assert.equal(view.draft.value, content)
  assert.equal(view.audience.value, 'private')
  await view.send()
  assert.equal(f.records.get(f.draftKey).pending, undefined)
  await view.reply(view.roots.value.find(item => item.id === f.root.id))
  assert.equal(view.draft.value, content)
  assert.equal(view.privateRecipientId.value, f.C.publicUserId)
  assert.equal(view.privateSendBlocked.value, false)
  assert.equal(f.modals.length, 1, '只需确认撤回原消息')
})

test('先前页面改公开的确认迟到，不能清空重开时继续输入的私密草稿', async (context) => {
  const f = await fixture()
  f.records.set(f.draftKey, privateDraft(f))
  const current = await openDetail(f, context)
  current.view.chooseAudience()
  const decision = pendingDetailModal(() => f.actionSheets.at(-1).success({ tapIndex: 0 }))
  current.hooks.onHide()
  await showDetailAgain(current)
  const content = '合成续写内容'
  current.view.draft.value = content
  current.view.changeDraft()
  await decision.confirm()
  assert.equal(current.view.audience.value, 'private')
  assert.equal(f.records.get(f.draftKey).content, content)
})

test('cancelling a directed reply retains private text until the user explicitly agrees to clear it', async (context) => {
  const f = await fixture()
  const saved = privateDraft(f)
  f.records.set(f.draftKey, saved)
  const current = await openDetail(f, context)
  f.setConfirm(false)
  await current.view.cancelReply()
  assert.equal(f.modals.length, 1)
  assert.equal(current.view.draft.value, saved.content)
  assert.equal(current.view.audience.value, 'private')
  assert.equal(current.view.replying.value.targetCommentId, f.root.id)
  f.setConfirm(true)
  await current.view.cancelReply()
  assert.equal(f.modals.length, 2)
  assert.equal(current.view.draft.value, '')
  assert.equal(current.view.replying.value, undefined)
  assert.equal(current.view.audience.value, 'public')
  assert.equal(current.view.privateRecipientId.value, '')
  assert.equal(f.records.get(f.draftKey).content, '')
})

test('changing a private reply recipient requires consent and never carries the old contact draft forward', async (context) => {
  const f = await fixture()
  const saved = privateDraft(f)
  f.records.set(f.draftKey, saved)
  const current = await openDetail(f, context)
  const other = f.community.getComments(f.post.id).find(item => item.id === f.other.id)
  f.setConfirm(false)
  await current.view.reply(other)
  assert.equal(f.modals.length, 1)
  assert.equal(current.view.privateRecipientId.value, f.C.publicUserId)
  assert.equal(current.view.draft.value, saved.content)
  f.setConfirm(true)
  await current.view.reply(other)
  assert.equal(f.modals.length, 2)
  assert.equal(current.view.privateRecipientId.value, f.B.publicUserId)
  assert.equal(current.view.replying.value.targetCommentId, f.other.id)
  assert.equal(current.view.audience.value, 'private')
  assert.equal(current.view.draft.value, '')
  assert.equal(f.records.get(f.draftKey).content, '')
  assert.equal(f.records.get(f.draftKey).recipientUserId, f.B.publicUserId)
})

test('the real inbox never previews private content from either notification text or the community cache', async (context) => {
  const f = await fixture('C')
  const secret = '合成联系方式 synthetic_wechat_private_only'
  const reply = success(await f.call('A', 'createPrivateComment', { postId: f.post.id, content: secret, replyToCommentId: f.root.id, audience: 'private', clientRequestId: 'private-notice' }))
  await f.community.loadPost(f.post.id)
  await f.community.loadComments(f.post.id)
  assert.equal(f.community.comments.find(item => item.id === reply.id).content, secret)
  await f.messages.load()
  const notice = f.messages.notifications.find(item => item.commentId === reply.id)
  assert.equal(notice.privateComment, true)
  assert.equal(JSON.stringify(notice).includes(secret), false)
  const current = page(MessagesPage, context)
  assert.equal(current.view.commentPreview({ ...notice, content: secret }), '仅双方可见 · 点击查看回复')
  assert.equal(current.view.commentPreview({ ...notice, content: '', privateComment: undefined }), '仅双方可见 · 点击查看回复')
  assert.equal(current.view.actionText(notice), '给你发来了私密回复')
  assert.equal(current.view.commentPreview(notice).includes(secret), false)
})

test('撤回私密回复后，收件人能区分原回复失效和整帖失效', async (context) => {
  const f = await fixture('B')
  const reply = success(await f.call('A', 'createPrivateComment', {
    postId: f.post.id,
    content: '合成认领线索',
    clientRequestId: 'withdrawn-wall-clue',
  }))
  const inbox = page(MessagesPage, context)
  await inbox.hooks.onShow()
  const notice = () => f.messages.notifications.find(item => item.commentId === reply.id)
  assert.equal(inbox.view.commentPreview(notice()), '仅双方可见 · 点击查看回复')
  success(await f.call('A', 'deleteComment', { commentId: reply.id }))
  await inbox.hooks.onShow()
  assert.equal(inbox.view.commentPreview(notice()), '原回复已不可见，可查看原帖')
  await inbox.view.openNotice(notice())
  const target = new URL(f.navigations.at(-1), 'https://example.invalid')
  assert.equal(target.pathname, '/pages/community/post-detail')
  assert.equal(target.searchParams.get('id'), f.post.id)
  assert.equal(target.searchParams.get('commentId'), reply.id)
  const detail = await openDetail(f, context, Object.fromEntries(target.searchParams))
  assert.match(detail.view.targetIssue.value, /已删除或隐藏|已不存在/)
  assert.ok(!detail.view.privateComments.value.some(item => item.content === '合成认领线索'))
  detail.hooks.onHide()

  success(await f.call('B', 'deletePost', { postId: f.post.id }))
  await inbox.hooks.onShow()
  assert.equal(notice().targetUnavailable, true)
  await inbox.view.openNotice(notice())
  assert.equal(f.navigations.length, 1)
  assert.equal(f.toasts.at(-1), '原帖已不可访问')
})

test('copying a private reply reads it again and copies only the confirmed body', async (context) => {
  const content = '合成私密回复\n保留第二行 🧭'
  const f = await fixture('C')
  const reply = success(await f.call('A', 'createPrivateComment', { postId: f.post.id, content, replyToCommentId: f.root.id, audience: 'private', clientRequestId: 'copy-private' }))
  const { view } = await openDetail(f, context)
  view.commentMenu(view.comments.value.find(item => item.id === reply.id))
  assert.equal(f.actionSheets.at(-1).itemList[0], '复制私密回复')
  await f.actionSheets.at(-1).success({ tapIndex: 0 })
  assert.deepEqual(f.clipboard, [content])
})

test('an open private reply menu cannot copy the body after remote deletion', async (context) => {
  const f = await fixture('C')
  const reply = success(await f.call('A', 'createPrivateComment', { postId: f.post.id, content: '合成待撤回内容', replyToCommentId: f.root.id, audience: 'private', clientRequestId: 'copy-revoked' }))
  const { view } = await openDetail(f, context)
  view.commentMenu(view.comments.value.find(item => item.id === reply.id))
  const menu = f.actionSheets.at(-1)
  success(await f.call('A', 'deleteComment', { commentId: reply.id }))
  await menu.success({ tapIndex: 0 })
  assert.deepEqual(f.clipboard, [])
  assert.equal(view.comments.value.some(item => item.id === reply.id && !item.unavailable), false)
})

test('the notice sheet copies only displayed title and body and rejects withdrawal', async (context) => {
  const body = '合成校园公告\n第二行 🧭'
  const notice = { id: 'synthetic-system-notice', type: 'system', content: body, postPreview: '不得复制的预览', createdAt: '2026-10-26T02:00:00.000Z' }
  let withdrawn = false
  const f = await fixture('A')
  f.repository.listNotifications = async () => ({ items: withdrawn ? [] : [notice], unreadCount: 0, hasMore: false })
  const first = page(MessagesPage, context)
  await first.hooks.onShow()
  await first.view.openNotice(f.messages.notifications[0])
  await first.view.copyNotice()
  assert.deepEqual(f.clipboard, [`校园通知\n${body}`])
  const second = page(MessagesPage, context)
  await second.hooks.onShow()
  await second.view.openNotice(f.messages.notifications[0])
  withdrawn = true
  await second.view.copyNotice()
  assert.deepEqual(f.clipboard, [`校园通知\n${body}`])
  assert.equal(second.view.systemNotice.value, undefined)
})

test('a delayed successful send preserves a newer private draft addressed to a different person', async (context) => {
  const delayed = gate()
  context.after(delayed.release)
  const f = await fixture('A', (action, _input, result) => action === 'createPrivateComment' ? delayed.hold(result) : result)
  const saved = privateDraft(f, '合成旧私密稿 synthetic_old_contact')
  f.records.set(f.draftKey, saved)
  const current = await openDetail(f, context)
  const sending = current.view.send()
  await delayed.ready
  const other = f.community.getComments(f.post.id).find(item => item.id === f.other.id)
  await current.view.reply(other)
  const newer = '合成新私密稿 synthetic_new_contact'
  current.view.draft.value = newer
  current.view.changeDraft()
  delayed.release()
  await sending
  assert.equal(current.view.draft.value, newer)
  assert.equal(current.view.audience.value, 'private')
  assert.equal(current.view.privateRecipientId.value, f.B.publicUserId)
  assert.equal(current.view.replying.value.targetCommentId, f.other.id)
  const persisted = f.records.get(f.draftKey)
  assert.equal(persisted.content, newer)
  assert.equal(persisted.audience, 'private')
  assert.equal(persisted.recipientUserId, f.B.publicUserId)
  const committed = [...f.db.collections.get('private_comments').values()].filter(item => item.audience === 'private')
  assert.equal(committed.length, 1)
  assert.equal(committed[0].content, saved.content)
  assert.equal(committed[0].privateRecipientUserId, f.C.publicUserId)
})

test('consecutive private sends clear only the text and keep addressing the same participant', async (context) => {
  const f = await fixture()
  const first = privateDraft(f, '合成第一条私密消息')
  f.records.set(f.draftKey, first)
  const current = await openDetail(f, context)
  await current.view.send()
  assert.equal(current.view.draft.value, '')
  assert.equal(current.view.audience.value, 'private')
  assert.equal(current.view.privateRecipientId.value, f.C.publicUserId)
  assert.equal(current.view.replying.value.targetCommentId, f.root.id)
  assert.equal(f.records.get(f.draftKey).audience, 'private')
  assert.equal(f.records.get(f.draftKey).content, '')

  const second = '合成第二条私密消息 synthetic_second_contact'
  current.view.draft.value = second
  current.view.changeDraft()
  await current.view.send()
  const committed = [...f.db.collections.get('private_comments').values()].filter(item => item.authorUserId === f.A.publicUserId)
  assert.deepEqual(committed.map(item => item.content), [first.content, second])
  assert.equal(committed.every(item => item.audience === 'private' && item.privateRecipientUserId === f.C.publicUserId), true)
  assert.equal(current.view.draft.value, '')
  assert.equal(current.view.audience.value, 'private')
  assert.equal(current.view.privateRecipientId.value, f.C.publicUserId)
  assert.equal(current.view.replying.value.targetCommentId, f.root.id)
  assert.equal(success(await f.call('B', 'getPost', { postId: f.post.id })).commentCount, 2)
})

test('a private send completing after the page is hidden retains private scope when the page reopens', async (context) => {
  const delayed = gate()
  context.after(delayed.release)
  const f = await fixture('A', (action, _input, result) => action === 'createPrivateComment' ? delayed.hold(result) : result)
  const saved = privateDraft(f, '合成离页后完成的私密消息')
  f.records.set(f.draftKey, saved)
  const current = await openDetail(f, context)
  const sending = current.view.send()
  await delayed.ready
  current.hooks.onHide()
  current.hooks.onUnload()
  assert.equal(f.records.get(f.draftKey).content, saved.content)
  assert.equal(f.records.get(f.draftKey).audience, 'private')
  delayed.release()
  await sending

  const persisted = f.records.get(f.draftKey)
  assert.equal(persisted.content, '')
  assert.equal(persisted.audience, 'private')
  assert.equal(persisted.recipientUserId, f.C.publicUserId)
  assert.equal(persisted.target.targetCommentId, f.root.id)
  assert.equal(persisted.pending, undefined)
  const reopened = await openDetail(f, context)
  assert.equal(reopened.view.draft.value, '')
  assert.equal(reopened.view.audience.value, 'private')
  assert.equal(reopened.view.privateRecipientId.value, f.C.publicUserId)
  assert.equal(reopened.view.replying.value.targetCommentId, f.root.id)
  assert.equal(reopened.view.privateSendBlocked.value, false)
})

test('draft validation and completion identity distinguish audience and recipient instead of silently widening scope', () => {
  const submission = { content: '合成私密内容', replyToCommentId: 'synthetic-root', revision: 1, audience: 'private', recipientUserId: 'synthetic-person' }
  assert.equal(sameCommentSubmission({ ...submission, audience: 'public' }, submission), false)
  assert.equal(sameCommentSubmission({ ...submission, recipientUserId: 'synthetic-other' }, submission), false)
  assert.equal(sameCommentSubmission({ ...submission }, submission), true)
  assert.equal(parseReplyDraft({ content: submission.content, audience: 'private' }), undefined)
  const target = { rootId: 'synthetic-root', targetCommentId: 'synthetic-root', userId: 'synthetic-person', nickname: '合成同学', privateOnly: true }
  assert.equal(parseReplyDraft({ content: submission.content, audience: 'public', target }), undefined)
  const restored = parseReplyDraft({ content: submission.content, audience: 'private', recipientUserId: submission.recipientUserId, target })
  assert.equal(restored.audience, 'private')
  assert.equal(restored.recipientUserId, submission.recipientUserId)
  assert.equal(restored.target.privateOnly, true)
  assert.equal(parseReplyDraft({ content: '历史公开草稿' }).audience, 'public')
})

for (const contradictory of [false, true]) {
  test(`review A+B: open copy menu rejects trash, contradictory active state: ${contradictory}`, async (context) => {
    const f = await fixture('A', undefined, true)
    const { view } = await openDetail(f, context)
    view.postMenu()
    const menu = f.actionSheets.at(-1)
    assert.equal(menu.itemList[0], '复制全文')
    success(await f.call('B', 'changePostLifecycle', { postId: f.post.id, action: 'trash', expectedRevision: 0, clientRequestId: 'review-trash' }))
    if (contradictory) {
      const row = await f.db.get('posts', f.post.id)
      await f.db.set('posts', f.post.id, { ...row, visibility: 'active' })
    }
    menu.success({ tapIndex: 0 })
    for (let attempt = 0; attempt < 10; attempt++)
      await tick()
    assert.deepEqual(f.clipboard, [])
    assert.equal(success(await f.call('A', 'listPosts')).items.some(item => item.id === f.post.id), false)
  })
}

for (const change of ['edit', 'status', 'archive', 'trash']) {
  test(`detail deletion refreshes after a concurrent ${change} without queuing a new deletion`, async (context) => {
    const f = await fixture('B', undefined, true, false)
    f.post = success(await f.call('B', 'createPost', { category: 'help', content: '合成求助', clientRequestId: 'guarded-help' }))
    const postId = f.post.id
    const current = await openDetail(f, context)
    current.view.authorMenu()
    const menu = f.actionSheets.at(-1)
    assert.ok(menu.itemList.includes('永久删除'))
    const decision = pendingDetailModal(() => menu.success({ tapIndex: menu.itemList.indexOf('永久删除') }))
    if (change === 'edit')
      success(await f.call('B', 'updatePost', { postId, category: 'help', content: '已经更新的合成求助', expectedRevision: 0 }))
    else if (change === 'status')
      success(await f.call('B', 'setPostStatus', { postId, status: 'closed' }))
    else
      success(await f.call('B', 'changePostLifecycle', { postId, action: change, expectedRevision: 0, clientRequestId: 'other-window' }))
    const before = await f.db.get('posts', postId)
    await decision.confirm()
    for (let i = 0; i < 20 && current.view.detailLoading.value; i++)
      await tick()
    assert.deepEqual(await f.db.get('posts', postId), before)
    assert.deepEqual(f.repository.pendingContentDeletions(), [])
    assert.deepEqual(f.navigations, [])
    assert.ok(f.toasts.some(title => /已变|冲突/.test(title)))
    if (change === 'trash') {
      assert.equal(current.view.unavailable.value, true)
      return
    }
    assert.equal(current.view.post.value.content, before.content)
    assert.equal(current.view.post.value.status, before.progressStatus)
    assert.equal(current.view.post.value.lifecycleRevision, before.lifecycleRevision)
    await pendingDetailModal(() => current.view.deleteMine()).confirm()
    assert.equal((await f.call('B', 'getPost', { postId })).error.code, 'POST_DELETED')
    assert.deepEqual(f.navigations, ['back'])
  })
}

test('legacy pending content entries can only resume committed work and do not block later cleanup', async () => {
  const f = await fixture('B', undefined, true)
  const other = success(await f.call('B', 'createPost', { category: 'dynamic', content: '合成回收内容', clientRequestId: 'trash' }))
  success(await f.call('B', 'changePostLifecycle', { postId: other.id, action: 'trash', expectedRevision: 0, clientRequestId: 'trash-id' }))
  const deleted = success(await f.call('B', 'createPost', { category: 'dynamic', content: '合成已删内容', clientRequestId: 'deleted' }))
  success(await f.call('B', 'deletePost', { postId: deleted.id }))
  const row = await f.db.get('posts', deleted.id)
  await f.db.set('posts', deleted.id, { ...row, contentDeletion: { stage: 3 }, contentErased: false })
  const records = [{ kind: 'post', id: f.post.id }, { kind: 'post', id: other.id }, { kind: 'comment', id: f.other.id }, { kind: 'post', id: deleted.id }]
  const key = `nanyue:community:pending-delete:v1:synthetic-private-ui-env:${f.B.publicUserId}`
  f.records.set(key, records)
  await f.community.loadPost(f.post.id)
  await f.community.continueContentDeletions()
  assert.equal(success(await f.call('B', 'getPost', { postId: f.post.id })).content, f.post.content)
  assert.equal(f.community.getPost(f.post.id).id, f.post.id)
  assert.equal((await f.db.get('posts', other.id)).visibility, 'trashed')
  assert.equal(success(await f.call('B', 'getComment', { commentId: f.other.id })).content, f.other.content)
  assert.equal((await f.db.get('posts', deleted.id)).contentErased, true)
  assert.deepEqual(f.community.pendingContentDeletes, [])
  assert.deepEqual(f.repository.pendingContentDeletions(), [])
  assert.match(f.community.ownDataError, /重新确认/)
})

test('a cloud request lost before commitment cannot erase a later edit on restart', async () => {
  const f = await fixture('B')
  const env = 'synthetic-restart'
  const repo = createCloudCommunityRepository(async (action, input) => {
    if (action.startsWith('deletePost'))
      throw new Error('synthetic offline')
    return f.call('B', action, input)
  }, env)
  await repo.initialize()
  const id = f.post.id
  await assert.rejects(repo.deletePost(id, { source: 'detail', lifecycleRevision: 0, editRevision: 0, status: null }), /offline/)
  assert.equal(repo.pendingContentDeletions().length, 1)
  success(await f.call('B', 'updatePost', { postId: id, category: 'dynamic', content: '网络断开期间的新合成正文', expectedRevision: 0 }))
  globalThis.__campusTestCommunityRepository = createCloudCommunityRepository((action, input) => f.call('B', action, input), env)
  setActivePinia(createPinia())
  const reopened = useCommunityStore()
  await reopened.continueContentDeletions()
  assert.equal(success(await f.call('B', 'getPost', { postId: id })).content, '网络断开期间的新合成正文')
  assert.deepEqual(reopened.pendingContentDeletes, [])
  assert.match(reopened.ownDataError, /重新确认/)
})

test('a missing guarded action never falls back to the legacy delete action', async () => {
  const f = await fixture('B')
  const calls = []
  const repo = createCloudCommunityRepository((action, input) => {
    calls.push(action)
    return action === 'deletePostIfCurrent' ? { ok: false, error: { code: 'INVALID_INPUT' } } : f.call('B', action, input)
  }, 'synthetic-legacy')
  await repo.initialize()
  await assert.rejects(repo.deletePost(f.post.id, { source: 'detail', lifecycleRevision: 0, editRevision: 0, status: null }), { code: 'INVALID_INPUT' })
  assert.deepEqual(calls, ['bootstrapCurrentUser', 'deletePostIfCurrent'])
  assert.equal(success(await f.call('B', 'getPost', { postId: f.post.id })).content, f.post.content)
  assert.deepEqual(repo.pendingContentDeletions(), [])
})

test('a delayed cleanup receipt does not consume a newer pending attempt for the same id', async (context) => {
  const delayed = gate()
  context.after(delayed.release)
  const f = await fixture('B', (action, _input, result) => action === 'continueContentDeletion' ? delayed.hold(result) : result)
  const key = `nanyue:community:pending-delete:v1:synthetic-private-ui-env:${f.B.publicUserId}`
  const original = { kind: 'post', id: f.post.id }
  f.records.set(key, [original])
  const attempt = f.community.continueContentDeletions()
  await delayed.ready
  const replacement = { ...original, attempt: 'later-confirmation' }
  f.records.set(key, [replacement])
  delayed.release()
  await attempt
  assert.deepEqual(f.records.get(key), [replacement])
  assert.equal(f.community.pendingContentDeletes.length, 1)
  assert.equal(success(await f.call('B', 'getPost', { postId: f.post.id })).content, f.post.content)
})

test('a late account denial during cleanup cannot touch a new account or its pending ledger', async (context) => {
  const delayed = gate()
  context.after(delayed.release)
  const f = await fixture('B')
  let actor = 'B'
  const env = 'synthetic-switch'
  const repo = createCloudCommunityRepository((action, input) => action === 'continueContentDeletion'
    ? delayed.hold({ ok: false, error: { code: 'ACCOUNT_REQUIRED' } })
    : f.call(actor, action, input), env)
  globalThis.__campusTestCommunityRepository = repo
  setActivePinia(createPinia())
  const store = useCommunityStore()
  await store.initialize()
  const key = user => `nanyue:community:pending-delete:v1:${env}:${user.publicUserId}`
  const old = [{ kind: 'post', id: f.post.id }]
  const current = [{ kind: 'comment', id: f.root.id }]
  f.records.set(key(f.B), old)
  f.records.set(key(f.C), current)
  const attempt = store.continueContentDeletions()
  await delayed.ready
  actor = 'C'
  await store.refreshCurrentUser()
  delayed.release()
  await attempt
  assert.equal(store.currentUser.id, f.C.publicUserId)
  assert.equal(store.accountState, 'active')
  assert.equal(store.ownDataError, '')
  assert.deepEqual(f.records.get(key(f.B)), old)
  assert.deepEqual(f.records.get(key(f.C)), current)
  await store.loadPendingContentDeletions()
  assert.deepEqual(store.pendingContentDeletes, current)
})

test('a stale unauthorized pending entry cannot block a later owned cleanup', async () => {
  const f = await fixture('B')
  const key = `nanyue:community:pending-delete:v1:synthetic-private-ui-env:${f.B.publicUserId}`
  const entries = [{ kind: 'comment', id: f.root.id }, { kind: 'comment', id: f.other.id }]
  f.records.set(key, entries)
  success(await f.call('B', 'deleteComment', { commentId: f.other.id }))
  await f.community.continueContentDeletions()
  assert.equal(success(await f.call('B', 'getComment', { commentId: f.root.id })).content, f.root.content)
  assert.deepEqual(f.community.pendingContentDeletes, [])
  assert.match(f.community.ownDataError, /重新确认/)
})

test('pending progress for a real multi-batch erasure survives a fresh cloud repository', async () => {
  const f = await fixture('B')
  const id = f.post.id
  for (let i = 0; i < 160; i++)
    await f.db.set('notifications', `batch-${i}`, { postId: id, postPreview: f.post.content })
  await f.community.loadPost(id)
  await assert.rejects(f.community.deletePost(id, { source: 'detail', lifecycleRevision: 0, editRevision: 0, status: null }), { code: 'DELETION_IN_PROGRESS' })
  assert.equal(f.community.getPost(id), undefined)
  const pending = await f.db.get('posts', id)
  assert.ok(pending.contentDeletion.after)
  assert.equal(pending.content, '')
  const repo = createCloudCommunityRepository((action, input) => f.call('B', action, input), 'synthetic-private-ui-env')
  globalThis.__campusTestCommunityRepository = repo
  setActivePinia(createPinia())
  const store = useCommunityStore()
  await store.loadPendingContentDeletions()
  assert.equal(store.pendingContentDeletes.length, 1)
  await store.continueContentDeletions()
  assert.deepEqual(store.pendingContentDeletes, [])
  assert.equal((await f.db.get('posts', id)).contentErased, true)
  for (const row of f.db.collections.get('notifications').values())
    assert.equal(row.postPreview, '')
})

test('a delayed rejected delete cannot discard a fresh pending confirmation for that post', async (context) => {
  const delayed = gate()
  context.after(delayed.release)
  const f = await fixture('B', (action, _input, result) => action === 'deletePostIfCurrent' ? delayed.hold(result) : result)
  const id = f.post.id
  const original = { source: 'detail', lifecycleRevision: 0, editRevision: 0, status: null }
  success(await f.call('B', 'updatePost', { postId: id, category: 'dynamic', content: '另一个合成窗口已修改', expectedRevision: 0 }))
  const stale = f.repository.deletePost(id, original)
  await delayed.ready
  const other = createCloudCommunityRepository((action, input) => {
    if (action === 'deletePostIfCurrent')
      throw new Error('hold pending marker')
    return f.call('B', action, input)
  }, 'synthetic-private-ui-env')
  await other.initialize()
  await assert.rejects(other.deletePost(id, { ...original, editRevision: 1 }), /hold pending marker/)
  const pending = other.pendingContentDeletions()
  assert.equal(pending.length, 1)
  delayed.release()
  await assert.rejects(stale, { code: 'CONFLICT' })
  assert.deepEqual(other.pendingContentDeletions(), pending)
  assert.equal(success(await f.call('B', 'getPost', { postId: id })).editRevision, 1)
})

for (const kind of ['post', 'comment']) {
  for (const timing of ['early', 'late', 'lost']) {
    test(`an uncommitted ${kind} cleanup result (${timing}) cannot cancel later committed progress`, async (context) => {
      const f = await fixture('B')
      const env = 'synthetic-overlap'
      const request = gate()
      const reply = gate()
      context.after(request.release)
      context.after(reply.release)
      const target = kind === 'post' ? f.post : f.other
      const preview = kind === 'post' ? 'postPreview' : 'preview'
      for (let n = 0; n < 160; n++)
        await f.db.set('notifications', `overlap-${n}`, { postId: f.post.id, commentId: f.other.id, [preview]: target.content })
      const initial = createCloudCommunityRepository(async (action, input) => {
        const deleting = ['deletePostIfCurrent', 'deleteComment'].includes(action)
        if (deleting)
          await request.hold()
        const result = await f.call('B', action, input)
        if (deleting && timing === 'lost')
          throw new Error('synthetic lost response')
        return result
      }, env)
      const other = createCloudCommunityRepository(async (action, input) => {
        const result = await f.call('B', action, input)
        if (action === 'continueContentDeletion')
          return reply.hold(result)
        return result
      }, env)
      await initial.initialize()
      await other.initialize()
      const removing = kind === 'post'
        ? initial.deletePost(target.id, { source: 'detail', lifecycleRevision: 0, editRevision: 0, status: null })
        : initial.deleteComment(target.id)
      const rejected = assert.rejects(removing, timing === 'lost' ? /synthetic lost response/ : { code: 'DELETION_IN_PROGRESS' })
      await request.ready
      const original = other.pendingContentDeletions()[0]
      const checking = other.continueContentDeletion(original)
      await reply.ready
      if (timing === 'early') {
        reply.release()
        assert.equal(await checking, false)
      }
      request.release()
      await rejected
      reply.release()
      assert.equal(await checking, false)
      const reopened = createCloudCommunityRepository((action, input) => f.call('B', action, input), env)
      await reopened.initialize()
      const entries = reopened.pendingContentDeletions()
      assert.equal(entries.length, 1)
      assert.notEqual(entries[0].attempt, original.attempt)
      const collection = kind === 'post' ? 'posts' : 'comments'
      assert.ok((await f.db.get(collection, target.id)).contentDeletion)
      assert.equal(await reopened.continueContentDeletion(entries[0]), true)
      assert.equal((await f.db.get(collection, target.id)).contentErased, true)
      assert.deepEqual(reopened.pendingContentDeletions(), [])
      for (const [id, row] of f.db.collections.get('notifications')) {
        if (id.startsWith('overlap-'))
          assert.equal(row[preview], '')
      }
    })
  }
}

test('a backend rollback cannot discard a previous unfinished deletion when a new attempt is refused', async () => {
  const f = await fixture('B')
  const id = f.post.id
  const decision = { source: 'detail', lifecycleRevision: 0, editRevision: 0, status: null }
  for (let n = 0; n < 160; n++)
    await f.db.set('notifications', `rollback-${n}`, { postId: id, postPreview: f.post.content })
  await assert.rejects(f.repository.deletePost(id, decision), { code: 'DELETION_IN_PROGRESS' })
  const rolledBack = createCloudCommunityRepository((action, input) => action === 'bootstrapCurrentUser'
    ? f.call('B', action, input)
    : { ok: false, error: { code: 'INVALID_INPUT' } }, 'synthetic-private-ui-env')
  await rolledBack.initialize()
  await assert.rejects(rolledBack.continueContentDeletion(rolledBack.pendingContentDeletions()[0]), { code: 'INVALID_INPUT' })
  await assert.rejects(rolledBack.deletePost(id, decision), { code: 'INVALID_INPUT' })
  assert.equal(f.repository.pendingContentDeletions().length, 1)
  await f.community.continueContentDeletions()
  assert.equal((await f.db.get('posts', id)).contentErased, true)
  assert.deepEqual(f.community.pendingContentDeletes, [])
})

test('new offline confirmations cannot be replayed by an older reader of the v1 ledger', async () => {
  const f = await fixture('B', undefined, true)
  const env = 'synthetic-client-rollback'
  const oldKey = `nanyue:community:pending-delete:v1:${env}:${f.B.publicUserId}`
  const repo = createCloudCommunityRepository((action, input) => {
    if (action.startsWith('delete'))
      throw new Error('offline before commit')
    return f.call('B', action, input)
  }, env)
  await repo.initialize()
  const id = f.post.id
  await assert.rejects(repo.deletePost(id, { source: 'detail', lifecycleRevision: 0, editRevision: 0, status: null }), /offline/)
  await assert.rejects(repo.deleteComment(f.other.id), /offline/)
  success(await f.call('B', 'changePostLifecycle', { postId: id, action: 'trash', expectedRevision: 0, clientRequestId: 'bin' }))
  await assert.rejects(repo.deletePost(id, { source: 'trash', lifecycleRevision: 1 }), /offline/)
  success(await f.call('B', 'changePostLifecycle', { postId: id, action: 'restore', expectedRevision: 1, clientRequestId: 'restore' }))
  success(await f.call('B', 'updatePost', { postId: id, category: 'dynamic', content: '不能由旧端删除的合成新帖', expectedRevision: 1 }))
  success(await f.call('B', 'changePostLifecycle', { postId: id, action: 'trash', expectedRevision: 2, clientRequestId: 'bin-again' }))
  assert.deepEqual(f.records.get(oldKey) ?? [], [])
  assert.equal(repo.pendingContentDeletions().length, 2)
  for (const pending of repo.pendingContentDeletions())
    assert.equal(await repo.continueContentDeletion(pending), false)
  assert.equal((await f.db.get('posts', id)).content, '不能由旧端删除的合成新帖')
  assert.equal((await f.db.get('comments', f.other.id)).content, f.other.content)
})
