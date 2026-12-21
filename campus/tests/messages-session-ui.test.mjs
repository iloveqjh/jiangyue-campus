/* eslint-disable test/no-import-node-test -- Local node runner compiles the real Vue page and Pinia stores. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { compile, effectScope, proxyRefs } from 'vue'
import { parse } from 'vue/compiler-sfc'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useMessagesStore } = await import('../src/stores/messages.ts')
const { default: MessagesPage } = await import('../src/pages/messages.vue')

// These tests only use synthetic in-memory repository records and platform callbacks.
function deferred() {
  let resolve
  let reject
  const promise = new Promise((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
async function waitFor(check) {
  for (let i = 0; i < 20 && !check(); i++)
    await tick()
  assert.ok(check(), 'the synthetic request must start before changing its page/account')
}
function notice(id = 'synthetic-notice') {
  return { id, recipientUserId: 'synthetic-A', type: 'comment', postId: 'synthetic-post', createdAt: '2026-11-09T00:00:00Z' }
}
function fixture(overrides = {}) {
  const modals = []
  const navigations = []
  const toasts = []
  const deletes = []
  const records = [notice()]
  const repository = {
    listNotifications: async () => ({ items: records.map(item => ({ ...item })), unreadCount: records.filter(item => !item.readAt).length, hasMore: false, readBefore: Date.now() }),
    markNotificationsRead: async (ids, before) => {
      for (const item of records) {
        if (!ids || ids.includes(item.id) || Date.parse(item.createdAt) < before)
          item.readAt = new Date().toISOString()
      }
    },
    deleteNotifications: async ids => deletes.push([...ids]),
    ...overrides,
  }
  globalThis.uni = {
    setTabBarBadge() {},
    removeTabBarBadge() {},
    showModal: callback => modals.push(callback),
    navigateTo: target => navigations.push(target.url),
    showToast: input => toasts.push(input.title),
  }
  setActivePinia(createPinia())
  globalThis.__campusTestCommunityRepository = repository
  const community = useCommunityStore()
  community.currentUser = { id: 'synthetic-A', nickname: 'Synthetic A' }
  community.accountState = 'active'
  community.loaded = true
  const messages = useMessagesStore()
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => MessagesPage.setup({}, { expose() {}, emit() {} }))
  const hooks = { ...globalThis.__campusTestHooks }
  async function showWithLaterUnread() {
    const list = repository.listNotifications
    repository.listNotifications = async () => ({ items: [], hasMore: false, unreadCount: 0 })
    await hooks.onShow()
    repository.listNotifications = list
    await messages.load()
  }
  function swapAccount() {
    community.accountRevision++
    community.currentUser = { id: 'synthetic-B', nickname: 'Synthetic B' }
    community.accountState = 'active'
    community.loaded = true
  }
  return { view, hooks, community, messages, records, repository, modals, navigations, toasts, deletes, swapAccount, showWithLaterUnread, stop: () => scope.stop() }
}

test('foreground and inbox share one pending first page in either order', async () => {
  for (const pageFirst of [false, true]) {
    const pending = deferred()
    const started = deferred()
    let calls = 0
    const f = fixture({ listNotifications: () => {
      calls++
      started.resolve()
      return calls === 1 ? pending.promise : Promise.resolve({ items: [{ ...notice(), readAt: notice().createdAt }], unreadCount: 0, hasMore: false })
    } })
    const events = [() => f.messages.refreshOnForeground(), () => f.hooks.onShow()]
    if (pageFirst)
      events.reverse()
    const first = events[0]()
    await started.promise
    const second = events[1]()
    await tick()
    assert.equal(calls, 1)
    pending.resolve({ items: [notice()], unreadCount: 1, hasMore: false })
    await Promise.all([first, second])
    assert.equal(calls, 2, 'one shared first page and one read-receipt verification')
    assert.equal(f.messages.unreadCount, 0)
    f.stop()
  }
})

test('a stalled inbox read releases the foreground lock and cannot overwrite an explicit retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const oldPage = deferred()
  let lists = 0
  const fresh = { ...notice('fresh-inbox'), readAt: notice().createdAt }
  const f = fixture({
    listNotifications: async () => ++lists === 1 ? oldPage.promise : { items: [fresh], unreadCount: 0, hasMore: false },
  })
  t.after(() => {
    oldPage.resolve({ items: [notice('late-inbox')], unreadCount: 1, hasMore: false })
    f.stop()
  })
  const app = f.messages.refreshOnForeground()
  const entry = f.hooks.onShow()
  await waitFor(() => lists === 1)
  t.mock.timers.tick(15_001)
  await tick()
  assert.equal(f.messages.loading, false)
  assert.match(f.messages.storageIssue, /超时/)
  await Promise.all([app, entry])

  await f.view.refreshInbox()
  assert.equal(lists, 2)
  assert.deepEqual(f.messages.notifications.map(item => item.id), [fresh.id])
  oldPage.resolve({ items: [notice('late-inbox')], unreadCount: 1, hasMore: false })
  await tick()
  assert.deepEqual(f.messages.notifications.map(item => item.id), [fresh.id])
  assert.equal(f.messages.unreadCount, 0)
})

test('re-entering behind a pending read receipt refreshes the inbox without acknowledging new arrivals', async (t) => {
  const receipt = deferred()
  const f = fixture()
  t.after(() => {
    receipt.resolve()
    f.stop()
  })
  const update = f.repository.markNotificationsRead
  const writes = []
  f.repository.markNotificationsRead = async (ids, ...rest) => {
    writes.push(ids)
    await receipt.promise
    await update(ids, ...rest)
  }
  const earlier = f.hooks.onShow()
  await waitFor(() => writes.length === 1)
  f.hooks.onHide()
  f.records.push(notice('arrives-with-old-receipt-pending'))
  const later = f.hooks.onShow()
  await tick()
  assert.equal(f.view.refreshingInbox.value, false)
  assert.equal(f.view.canMarkAll.value, false)
  assert.ok(f.messages.notifications.some(item => item.id === 'arrives-with-old-receipt-pending' && !item.readAt))
  assert.deepEqual(writes, [[notice().id]])
  receipt.resolve()
  await Promise.all([earlier, later])
  assert.equal(f.messages.unreadCount, 1)
  assert.equal(f.view.canMarkAll.value, true)
  assert.deepEqual(writes, [[notice().id]])
})

test('a lost read receipt unlocks the inbox and leaves retry up to the student', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  const late = deferred()
  t.after(() => {
    late.resolve()
    f.stop()
  })
  const mark = f.repository.markNotificationsRead
  let writes = 0
  f.repository.markNotificationsRead = (...args) => ++writes === 1 ? late.promise : mark(...args)
  const entry = f.hooks.onShow()
  await waitFor(() => writes === 1)
  t.mock.timers.tick(15_001)
  await tick()
  assert.equal(f.messages.acknowledging, false)
  await entry
  assert.equal(f.messages.unreadCount, 1)
  assert.equal(f.view.canMarkAll.value, true)
  assert.equal(writes, 1)
  await f.view.markAll()
  assert.equal(f.messages.unreadCount, 0)
  f.swapAccount()
  late.resolve()
  await tick()
  assert.equal(writes, 2)
  assert.deepEqual(f.messages.notifications, [])
})

test('a stalled unread tail does not acknowledge a partial first-page snapshot', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tail = deferred()
  const reads = []
  const writes = []
  const f = fixture({
    listNotifications: async (cursor) => {
      reads.push(cursor)
      return cursor ? tail.promise : { items: [notice()], unreadCount: 2, hasMore: true, cursor: 'next-page' }
    },
    markNotificationsRead: async ids => writes.push(ids),
  })
  t.after(() => {
    tail.resolve({ items: [], unreadCount: 0, hasMore: false })
    f.stop()
  })
  const entry = f.hooks.onShow()
  await waitFor(() => reads.length === 2)
  assert.deepEqual(f.view.visible.value.map(item => item.id), [notice().id])
  assert.equal(f.messages.loading, true)
  assert.equal(f.view.canMarkAll.value, false)
  assert.deepEqual(writes, [])
  t.mock.timers.tick(15_001)
  await entry
  assert.deepEqual(reads, [undefined, 'next-page'])
  assert.deepEqual(writes, [])
  assert.equal(f.messages.loading, false)
  assert.equal(f.view.canMarkAll.value, false)
  assert.match(f.messages.storageIssue, /超时/)
  assert.equal(f.messages.partialInbox, true)
  assert.deepEqual(f.view.visible.value.map(item => item.id), [notice().id])
  f.repository.listNotifications = async () => ({ items: [{ ...notice('current'), readAt: notice().createdAt }], unreadCount: 0, hasMore: false })
  await f.view.refreshInbox()
  tail.resolve({ items: [notice('late')], unreadCount: 1, hasMore: false })
  await tick()
  assert.equal(f.messages.partialInbox, false)
  assert.equal(f.messages.storageIssue, '')
  assert.deepEqual(f.messages.notifications.map(item => item.id), ['current'])
})

test('a lost delete receipt preserves selection and never sends the next batch', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const late = deferred()
  let calls = 0
  const f = fixture({ deleteNotifications: () => {
    calls++
    return late.promise
  } })
  t.after(() => {
    late.resolve()
    f.stop()
  })
  f.records.push(...Array.from({ length: 50 }, (_, i) => notice(`more-${i}`)))
  await f.showWithLaterUnread()
  f.view.toggleManagement()
  f.view.toggleAll()
  f.view.deleteSelected()
  const deletion = f.modals[0].success({ confirm: true })
  await waitFor(() => calls === 1)
  t.mock.timers.tick(15_001)
  await deletion
  assert.equal(f.view.acting.value, false)
  assert.equal(f.view.selectedIds.value.length, 51)
  assert.match(f.toasts.at(-1), /未确认/)
  late.resolve()
  await tick()
  assert.equal(f.messages.notifications.length, 51)
  assert.equal(calls, 1)
})

test('a delete confirmation from an earlier visible page cannot delete after hide and return', async () => {
  const f = fixture()
  await f.hooks.onShow()
  f.view.toggleManagement()
  f.view.toggleAll()
  f.view.deleteSelected()
  f.hooks.onHide()
  await f.hooks.onShow()
  await f.modals[0].success({ confirm: true })
  assert.deepEqual(f.deletes, [])
  f.stop()
})

test('收件箱及时接管已排队的前台刷新，快速切页只读一遍首屏', async () => {
  let lists = 0
  const f = fixture({
    listNotifications: async () => {
      lists++
      return { items: [], unreadCount: 0, hasMore: false }
    },
  })
  const first = f.messages.refreshOnForeground()
  const second = f.messages.refreshOnForeground()
  assert.equal(lists, 0)
  await Promise.all([f.hooks.onShow(), first, second])
  assert.equal(lists, 1)
  f.stop()
})

test('账号变更会取消未发出的前台刷新，也会丢弃旧账号的在途首屏', async () => {
  const oldList = deferred()
  const actors = []
  const f = fixture({
    listNotifications: async () => {
      const actor = f.community.currentUser.id
      actors.push(actor)
      return actor === 'synthetic-A' ? oldList.promise : { items: [], unreadCount: 0, hasMore: false }
    },
  })
  const scheduled = f.messages.refreshOnForeground()
  f.swapAccount()
  await scheduled
  assert.deepEqual(actors, [])
  f.community.accountRevision++
  f.community.currentUser = { id: 'synthetic-A', nickname: 'Synthetic A' }
  const inFlight = f.messages.refreshOnForeground()
  const joined = f.messages.refreshOnResume()
  await waitFor(() => actors.length === 1)
  f.swapAccount()
  await f.messages.refreshOnForeground()
  oldList.resolve({ items: [notice()], unreadCount: 1, hasMore: false })
  await Promise.all([inFlight, joined])
  assert.deepEqual(actors, ['synthetic-A', 'synthetic-B'])
  assert.deepEqual(f.messages.notifications, [])
  assert.equal(f.messages.unreadCount, 0)
  f.stop()
})

test('成功标读后，先前已发出的前台首屏不能重新点亮红点', async () => {
  const f = fixture()
  const dots = []
  delete globalThis.uni.removeTabBarBadge
  globalThis.uni.showTabBarRedDot = () => dots.push(true)
  globalThis.uni.hideTabBarRedDot = () => dots.push(false)
  await f.messages.load()
  assert.equal(dots.at(-1), true)
  const previous = await f.repository.listNotifications()
  const reply = deferred()
  const started = deferred()
  f.repository.listNotifications = () => {
    started.resolve()
    return reply.promise
  }
  const foreground = f.messages.refreshOnForeground()
  await started.promise
  await f.messages.markAsRead(notice().id)
  assert.equal(dots.at(-1), false)
  reply.resolve(previous)
  await foreground
  assert.equal(f.messages.unreadCount, 0)
  assert.ok(f.messages.notifications[0].readAt)
  assert.equal(dots.at(-1), false)
  f.stop()
})

test('标读一条消息后，已排队但未发出的前台刷新仍能发现另一条新消息', async () => {
  const f = fixture()
  await f.messages.load()
  const refresh = f.messages.refreshOnForeground()
  f.records.push(notice('new-during-tab-switch'))
  await f.messages.markAsRead(notice().id)
  await refresh
  assert.equal(f.messages.unreadCount, 1)
  assert.ok(f.messages.notifications.find(row => row.id === notice().id).readAt)
  assert.equal(f.messages.notifications.find(row => row.id === 'new-during-tab-switch').readAt, undefined)
  f.stop()
})

test('红点只随确认的未读数变化；只刷新不标读，读取或回执失败不会假消', async () => {
  const f = fixture()
  const dots = []
  let removals = 0
  globalThis.uni.removeTabBarBadge = (options) => {
    assert.equal(options.index, 4)
    removals++
    options.success()
    options.complete()
  }
  globalThis.uni.showTabBarRedDot = ({ index }) => dots.push(['show', index])
  globalThis.uni.hideTabBarRedDot = ({ index }) => dots.push(['hide', index])
  const list = f.repository.listNotifications
  const mark = f.repository.markNotificationsRead
  let writes = 0
  f.repository.markNotificationsRead = async () => {
    writes++
    throw new Error('合成回执失败')
  }
  await f.messages.refreshOnResume()
  assert.equal(writes, 0)
  assert.deepEqual(dots.at(-1), ['show', 4])
  f.repository.listNotifications = async () => {
    throw new Error('合成读取失败')
  }
  await f.hooks.onShow()
  assert.equal(writes, 0)
  assert.deepEqual(dots.at(-1), ['show', 4])
  f.repository.listNotifications = list
  await f.view.refreshInbox()
  assert.equal(writes, 1)
  assert.deepEqual(dots.at(-1), ['show', 4])
  assert.ok(f.toasts.includes('合成回执失败'))
  f.repository.markNotificationsRead = mark
  await f.view.refreshInbox()
  assert.equal(f.messages.unreadCount, 0)
  assert.deepEqual(dots.at(-1), ['hide', 4])
  assert.equal(removals, 1)
  f.stop()
})

test('摘要右侧一键已读：自动清读后仍可见，新消息可点一次，空箱禁用，管理时让位', async (t) => {
  const { descriptor } = parse(readFileSync(new URL('../src/pages/messages.vue', import.meta.url), 'utf8'))
  const page = descriptor.template.ast.children.find(node => node.tag === 'view')
  const section = page.children.find(node => node.props?.some(prop => prop.value?.content === 'inbox-summary'))
  const render = compile(section.loc.source, { isCustomElement: () => true })
  const f = fixture()
  t.after(f.stop)
  const vm = proxyRefs(f.view)
  function button() {
    const nodes = render(vm, []).children
    if (!Array.isArray(nodes))
      return undefined
    assert.equal(nodes[0].props.class, 'summary-title')
    const action = nodes[1]
    assert.equal(action.type, 'button')
    assert.equal(action.props['aria-label'], '一键已读')
    assert.equal(action.children.find(child => child.type === 'text').children, '一键已读')
    return action.props
  }
  await f.hooks.onShow()
  assert.equal(f.messages.unreadCount, 0)
  assert.equal(button().disabled, true)
  const mark = f.repository.markNotificationsRead
  const pending = deferred()
  let writes = 0
  f.repository.markNotificationsRead = async (...args) => {
    writes++
    await pending.promise
    await mark(...args)
  }
  await button().onClick()
  assert.equal(writes, 0)
  f.records.push(notice('new-after-entry'))
  await f.messages.refreshOnResume()
  assert.equal(button().disabled, false)
  const saving = button().onClick()
  assert.equal(button().disabled, true)
  await button().onClick()
  assert.equal(writes, 1)
  pending.resolve()
  await saving
  assert.equal(f.messages.unreadCount, 0)
  assert.equal(button().disabled, true)
  f.view.toggleManagement()
  assert.equal(button(), undefined)
  f.view.toggleManagement()
  f.records.length = 0
  await f.messages.load()
  assert.equal(button().disabled, true)
})

test('进消息页后先离开或切号，旧页面迟回的首屏不能标读任何消息', async () => {
  for (const action of ['hide', 'switch']) {
    const pending = deferred()
    let reads = 0
    let writes = 0
    const f = fixture({ listNotifications: async () => {
      reads++
      return pending.promise
    }, markNotificationsRead: async () => { writes++ } })
    const opening = f.hooks.onShow()
    await waitFor(() => reads === 1)
    if (action === 'hide')
      f.hooks.onHide()
    else
      f.swapAccount()
    pending.resolve({ items: [notice()], unreadCount: 1, readBefore: Date.now(), hasMore: false })
    await opening
    assert.equal(writes, 0)
    assert.deepEqual(f.toasts, [])
    f.stop()
  }
})

test('旧消息接口没有读取边界时，沿原游标标读已知 ID，保留此后新增的消息', async () => {
  const history = Array.from({ length: 62 }, (_, i) => notice(`seen-${i}`))
  const reads = []
  let arrived = false
  const f = fixture({
    listNotifications: async (cursor) => {
      const offset = Number(cursor ?? 0)
      const items = history.slice(offset, offset + 20).map(item => ({ ...item }))
      const hasMore = offset + 20 < history.length
      if (arrived && !cursor)
        items.unshift(notice('later'))
      return { items, cursor: hasMore ? String(offset + 20) : undefined, hasMore, unreadCount: history.filter(item => !item.readAt).length + Number(arrived) }
    },
    markNotificationsRead: async (ids, cutoff) => {
      assert.equal(cutoff, undefined)
      assert.ok(ids.length <= 50)
      reads.push(...ids)
      arrived = true
      for (const row of history) {
        if (ids.includes(row.id))
          row.readAt = row.createdAt
      }
    },
  })
  await f.hooks.onShow()
  assert.deepEqual(reads, history.map(row => row.id))
  assert.equal(f.messages.unreadCount, 1)
  assert.equal(f.messages.notifications[0].id, 'later')
  f.stop()
})

test('a delete confirmation from an old account cannot send a request for the next account', async () => {
  const f = fixture()
  await f.hooks.onShow()
  f.view.toggleManagement()
  f.view.toggleAll()
  f.view.deleteSelected()
  f.swapAccount()
  await f.modals[0].success({ confirm: true })
  assert.deepEqual(f.deletes, [])
  f.stop()
})

test('pending confirmation freezes the original selected IDs and permits only one modal', async () => {
  const f = fixture()
  f.records.push(notice('synthetic-other'))
  await f.hooks.onShow()
  f.view.toggleManagement()
  f.view.toggleSelection('synthetic-notice')
  f.view.deleteSelected()
  f.view.toggleSelection('synthetic-other')
  f.view.deleteSelected()
  assert.equal(f.modals.length, 1)
  assert.deepEqual(f.view.selectedIds.value, ['synthetic-notice'])
  await f.modals[0].success({ confirm: true })
  assert.deepEqual(f.deletes, [['synthetic-notice']])
  f.stop()
})

test('a delayed read cannot navigate or toast after the page leaves', async () => {
  const read = deferred()
  const f = fixture({ markNotificationsRead: () => read.promise })
  await f.showWithLaterUnread()
  const pending = f.view.openNotice(f.messages.notifications[0])
  f.hooks.onHide()
  read.resolve()
  await pending
  assert.deepEqual(f.navigations, [])
  assert.deepEqual(f.toasts, [])
  f.stop()
})

test('reopening a read reply opens its target without another read write', async () => {
  let writes = 0
  const f = fixture({ markNotificationsRead: async () => {
    writes++
    throw new Error('synthetic write unavailable')
  } })
  f.records[0] = { ...notice(), commentId: 'synthetic-reply', readAt: '2026-11-10T00:00:00Z' }
  await f.hooks.onShow()
  await f.view.openNotice(f.messages.notifications[0])
  assert.deepEqual(f.navigations, ['/pages/community/post-detail?id=synthetic-post&commentId=synthetic-reply'])
  assert.equal(writes, 0)
  assert.deepEqual(f.toasts, [])
  f.stop()
})

test('failed notification navigation gives feedback only on its original page', async () => {
  const f = fixture()
  const attempts = []
  globalThis.uni.navigateTo = options => attempts.push(options)
  await f.hooks.onShow()
  await f.view.openNotice(f.messages.notifications[0])
  attempts[0].fail()
  assert.deepEqual(f.toasts, ['暂时无法打开帖子，请重试'])
  await f.view.openNotice(f.messages.notifications[0])
  f.hooks.onHide()
  attempts[1].fail()
  assert.equal(f.toasts.length, 1)
  f.stop()
})

test('opening resolves the latest notification target after the read receipt', async () => {
  const read = deferred()
  const f = fixture({ markNotificationsRead: () => read.promise })
  await f.showWithLaterUnread()
  const pending = f.view.openNotice(f.messages.notifications[0])
  f.messages.notifications = [{ ...notice(), targetUnavailable: true }]
  read.resolve()
  await pending
  assert.deepEqual(f.navigations, [])
  assert.deepEqual(f.toasts, ['原帖已不可访问'])
  f.stop()
})

test('an old read receipt cannot cancel a new account list request', async () => {
  const read = deferred()
  const listing = deferred()
  const f = fixture({ markNotificationsRead: () => read.promise })
  await f.showWithLaterUnread()
  const old = f.messages.markAsRead('synthetic-notice')
  f.swapAccount()
  f.repository.listNotifications = () => listing.promise
  const next = f.messages.load()
  await Promise.resolve()
  read.resolve()
  await old
  listing.resolve({ items: [notice('synthetic-B-notice')], unreadCount: 1, hasMore: false })
  await next
  assert.deepEqual(f.messages.notifications.map(item => item.id), ['synthetic-B-notice'])
  assert.equal(f.messages.unreadCount, 1)
  f.stop()
})

test('account change stops later deletion batches and preserves new account data', async () => {
  const deletion = deferred()
  const requests = []
  const f = fixture({ deleteNotifications: async (ids) => {
    requests.push({ ids: [...ids], actor: f.community.currentUser.id })
    if (requests.length === 1)
      await deletion.promise
  } })
  await f.hooks.onShow()
  const ids = Array.from({ length: 60 }, (_, i) => `synthetic-${i}`)
  const pending = f.messages.deleteNotifications(ids)
  f.swapAccount()
  f.messages.notifications = [notice('synthetic-0')]
  f.messages.unreadCount = 1
  deletion.resolve()
  await pending
  assert.equal(requests.length, 1)
  assert.equal(requests[0].actor, 'synthetic-A') // The completed old-account operation remains real.
  assert.deepEqual(f.messages.notifications.map(item => item.id), ['synthetic-0'])
  assert.equal(f.messages.unreadCount, 1)
  f.stop()
})

test('old mark-all completion cannot refresh the next account', async () => {
  const read = deferred()
  let lists = 0
  const f = fixture({ markNotificationsRead: () => read.promise, listNotifications: async () => {
    lists++
    return { items: [notice()], unreadCount: 1, hasMore: false }
  } })
  await f.showWithLaterUnread()
  const pending = f.messages.markAllAsRead()
  f.swapAccount()
  read.resolve()
  await pending
  assert.equal(lists, 1)
  assert.equal(f.messages.loaded, false)
  f.stop()
})

test('old action finalization cannot unlock a newer page action', async () => {
  const reads = [deferred(), deferred()]
  let count = 0
  const f = fixture({ markNotificationsRead: () => reads[count++].promise })
  await f.showWithLaterUnread()
  const old = f.view.openNotice(f.messages.notifications[0])
  f.hooks.onHide()
  await f.hooks.onShow()
  const current = f.view.openNotice(f.messages.notifications[0])
  reads[0].resolve()
  await old
  assert.equal(count, 2)
  assert.equal(f.view.acting.value, true)
  reads[1].resolve()
  await current
  assert.equal(f.view.acting.value, false)
  assert.equal(f.navigations.length, 1)
  f.stop()
})

test('a cancelled modal releases its action lock without deleting', async () => {
  const f = fixture()
  await f.hooks.onShow()
  f.view.toggleManagement()
  f.view.toggleAll()
  f.view.deleteSelected()
  await f.modals[0].success({ confirm: false })
  assert.equal(f.view.acting.value, false)
  assert.deepEqual(f.deletes, [])
  f.stop()
})

test('a delayed rejected read cannot show an error on the next visible page', async () => {
  const read = deferred()
  const f = fixture({ markNotificationsRead: () => read.promise })
  await f.showWithLaterUnread()
  const old = f.view.openNotice(f.messages.notifications[0])
  f.hooks.onHide()
  await f.hooks.onShow()
  read.reject(new Error('synthetic old-account error'))
  await old
  assert.deepEqual(f.toasts, [])
  assert.deepEqual(f.navigations, [])
  f.stop()
})

test('a late onShow completion cannot clear selections made on the newer page', async () => {
  const oldList = deferred()
  let lists = 0
  const f = fixture({ listNotifications: () => ++lists === 1 ? oldList.promise : Promise.resolve({ items: [notice()], unreadCount: 1, hasMore: false }) })
  const old = f.hooks.onShow()
  await waitFor(() => lists === 1)
  f.hooks.onHide()
  await f.hooks.onShow()
  f.view.toggleManagement()
  f.view.toggleAll()
  oldList.resolve({ items: [], unreadCount: 0, hasMore: false })
  await old
  assert.equal(f.view.managing.value, true)
  assert.deepEqual(f.view.selectedIds.value, ['synthetic-notice'])
  f.stop()
})

test('an older resume promise cannot clear the next account single-flight slot', async () => {
  const oldList = deferred()
  const nextList = deferred()
  let lists = 0
  const f = fixture({ listNotifications: () => ++lists === 1 ? oldList.promise : nextList.promise })
  const old = f.messages.refreshOnResume()
  await waitFor(() => lists === 1)
  f.swapAccount()
  const current = f.messages.refreshOnResume()
  await waitFor(() => lists === 2)
  oldList.resolve({ items: [], unreadCount: 0, hasMore: false })
  await old
  const same = f.messages.refreshOnResume()
  // Pinia wraps returned promises for action subscriptions; inspect actual I/O,
  // rather than claiming those wrapper objects have reference identity.
  await tick()
  assert.equal(lists, 2)
  nextList.resolve({ items: [notice('synthetic-B-notice')], unreadCount: 1, hasMore: false })
  await Promise.all([current, same])
  assert.deepEqual(f.messages.notifications.map(item => item.id), ['synthetic-B-notice'])
  f.stop()
})

test('a platform modal failure releases its lock and a stale reset cannot touch storage', async () => {
  let resets = 0
  const f = fixture({ resetMessages: () => resets++ })
  await f.hooks.onShow()
  f.view.toggleManagement()
  f.view.toggleAll()
  f.view.deleteSelected()
  f.modals[0].fail({ errMsg: 'synthetic modal failure' })
  assert.equal(f.view.acting.value, false)
  f.view.resetLocalData()
  f.hooks.onUnload()
  await f.modals[1].success({ confirm: true })
  assert.equal(resets, 0)
  assert.equal(f.view.acting.value, false)
  f.stop()
})
