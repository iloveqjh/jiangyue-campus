/* eslint-disable test/no-import-node-test -- Run with node --test. */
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
const { COMMUNITY_STORAGE_KEY, createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { parseCommunitySnapshot } = await import('../src/utils/community.ts')
const { default: Card } = await import('../src/components/CommunityPost.vue')
const { default: Detail } = await import('../src/pages/community/post-detail.vue')
const { default: ReplyLine } = await import('../src/pages/community/post-reply-line.vue')

const postId = 'synthetic-comment-pressure'
const start = Date.now() - 600_000
const at = seconds => new Date(start + seconds * 1000).toISOString()
const ids = rows => rows.map(row => row.id)

function row(id, order, extra = {}) {
  return { id, postId, createdAt: at(order), authorId: 'u1', content: `合成测试回应 ${id}`, ...extra }
}

function mount(t, component, props = {}) {
  const hooks = {}
  globalThis.__campusTestHooks = hooks
  const scope = effectScope()
  const view = scope.run(() => component.setup(props, { expose() {}, emit() {} }))
  t.after(() => scope.stop())
  return { view, hooks }
}

async function device(t, comments, { repository, post = { id: postId, authorId: 'me', type: 'dynamic', content: '合成校园墙讨论', createdAt: at(-1), likedBy: [], favoritedBy: [] } } = {}) {
  const otherPost = { ...post, id: 'synthetic-other-post' }
  const storage = new Map()
  if (!repository)
    storage.set(COMMUNITY_STORAGE_KEY, { version: 1, currentUserId: 'me', posts: [post, otherPost], comments })
  const selectors = []
  const routes = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, JSON.parse(JSON.stringify(value))),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    pageScrollTo: ({ selector }) => selectors.push(selector),
    navigateTo: ({ url, success }) => {
      routes.push(url)
      success?.()
    },
    showToast() {},
  }
  const repo = repository ?? createLocalCommunityRepository()
  globalThis.__campusTestCommunityRepository = repo
  setActivePinia(createPinia())
  await repo.activateAccount()
  const store = useCommunityStore()
  await store.initialize()
  function startDetail(commentId, commentsFirst = true) {
    let query
    if (commentId) {
      query = { id: post.id, commentId }
    }
    else {
      const card = mount(t, Card, { post })
      card.view.open(commentsFirst)
      const url = new URL(routes.at(-1), 'https://campus.invalid')
      assert.equal(url.pathname, '/pages/community/post-detail')
      query = Object.fromEntries(url.searchParams)
      assert.deepEqual(query, commentsFirst ? { id: post.id, section: 'comments' } : { id: post.id })
    }
    const page = mount(t, Detail)
    page.hooks.onLoad(query)
    return { ...page, shown: page.hooks.onShow() }
  }
  async function detail(commentId) {
    const page = startDetail(commentId)
    await page.shown
    await tick()
    assert.equal(page.view.detailLoading.value, false)
    assert.equal(page.view.detailError.value, '')
    assert.equal(page.view.post.value.id, post.id)
    return page
  }
  return { detail, startDetail, repo, store, selectors, otherPost }
}

test('241 条公开评论按时间和同毫秒 ID 倒序，翻页期间插入新评论不挤掉旧页边界', async (t) => {
  // 37 comments per timestamp forces ties across page boundaries. Alternating
  // ASCII case distinguishes the database key order from locale collation.
  const rows = Array.from({ length: 241 }, (_, i) => row(`${i % 2 ? 'Z' : 'a'}-${String(i).padStart(3, '0')}`, Math.floor(i / 37)))
  const shuffled = rows.map((_, i) => rows[(i * 53) % rows.length])
  const expected = ids(rows.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt) || (a.id > b.id ? -1 : 1)))
  const client = await device(t, shuffled)
  const page = await client.detail()
  const { view } = page
  assert.equal(view.commentsFirst.value, true)
  assert.deepEqual(ids(view.roots.value), expected.slice(0, 20))
  const firstCursor = view.commentState.value.nextCursor
  assert.match(firstCursor, /^comments:v2:/)
  for (const [id, cursor] of [[postId, '20'], [client.otherPost.id, firstCursor]])
    await assert.rejects(client.repo.listComments(id, cursor), { code: 'CONFLICT' })

  const arriving = await client.repo.createComment({ postId, content: '翻页期间从另一个入口提交' }, 'pressure-arriving')
  for (let seen = 20; seen < rows.length; seen += 20) {
    assert.equal(view.commentState.value.hasMore, true)
    page.hooks.onReachBottom()
    await tick()
    assert.equal(view.commentState.value.loadMoreError, '')
    assert.deepEqual(ids(view.roots.value), expected.slice(0, seen + 20), '只在末尾补入更早回应，每条只出现一次')
  }
  assert.equal(view.commentState.value.hasMore, false)
  assert.ok(!ids(view.roots.value).includes(arriving.id))
  page.hooks.onHide()

  const reopened = await client.detail()
  assert.equal(reopened.view.roots.value[0].id, arriving.id)
  await reopened.view.openComposer()
  reopened.view.draft.value = '再次进入原帖后在详情发布的新评论'
  reopened.view.changeDraft()
  await reopened.view.send()
  const submitted = reopened.view.roots.value[0]
  assert.equal(submitted.content, '再次进入原帖后在详情发布的新评论')
  assert.equal(submitted.authorId, 'me')
  assert.equal(client.selectors.at(-1), `#comment-${submitted.id}`)
  assert.equal((await client.repo.getComment(submitted.id)).content, submitted.content)
})

test('新楼中楼把旧楼带到首屏，定向对象与楼主身份保留，旧消息可展开定位', async (t) => {
  const flat = Array.from({ length: 80 }, (_, i) => row(`flat-${i}`, 10 + i))
  const root = row('old-root', 0, { authorId: 'me' })
  const old = row('old-child', 1, { parentCommentId: root.id, replyToCommentId: root.id, replyToUserId: 'me' })
  const sibling = row('new-sibling', 99, { parentCommentId: root.id, replyToCommentId: root.id, replyToUserId: 'me' })
  const latest = row('new-directed', 100, { authorId: 'u2', parentCommentId: root.id, replyToCommentId: old.id, replyToUserId: 'u1' })
  const client = await device(t, [...flat, root, old, sibling, latest])
  const page = await client.detail()
  assert.equal(page.view.roots.value[0].id, root.id)
  assert.equal(page.view.roots.value[1].id, 'flat-79')
  assert.deepEqual(ids(page.view.publicChildren.value.get(root.id)), [latest.id, sibling.id])
  assert.equal(page.view.roots.value.at(-1).id, 'flat-62', '补读楼主不占第一页的二十条名额')
  const props = { postAuthorId: page.view.post.value.authorId, copyable: true, nested: true }
  const line = mount(t, ReplyLine, { ...props, comment: latest }).view
  assert.equal(line.replyTo.value, client.store.getUser(old.authorId).nickname)
  assert.equal(line.nickname.value, client.store.getUser(latest.authorId).nickname)
  assert.equal(page.view.roots.value[0].authorId, props.postAuthorId)
  page.hooks.onHide()

  const target = await client.detail(old.id)
  assert.equal(target.view.targetIssue.value, '')
  assert.equal(target.view.expandedThreads.value.has(root.id), true)
  assert.equal(client.selectors.at(-1), `#comment-${old.id}`)
  assert.deepEqual(ids(target.view.publicChildren.value.get(root.id)), [latest.id, sibling.id, old.id])
  target.view.reply(old)
  target.view.draft.value = '发给旧楼层的公开回应'
  target.view.changeDraft()
  await target.view.send()
  const submitted = target.view.publicChildren.value.get(root.id)[0]
  assert.equal(submitted.content, '发给旧楼层的公开回应')
  assert.equal(submitted.replyToUserId, old.authorId)
  assert.equal(submitted.replyToCommentId, old.id)
  assert.equal(submitted.parentCommentId, root.id)
  assert.equal(client.selectors.at(-1), `#comment-${submitted.id}`)
})

test('楼主只能看自己参与的私密往来，别人私密回应的深链和续页均不会透露正文', async (t) => {
  const flat = Array.from({ length: 60 }, (_, i) => row(`public-${i}`, i))
  const incoming = row('private-in', 1, { audience: 'private', recipientUserId: 'me' })
  const outgoing = row('private-out', 100, { authorId: 'me', audience: 'private', recipientUserId: 'u1', replyToUserId: 'u1', replyToCommentId: incoming.id })
  const forbidden = row('private-others', 110, { audience: 'private', recipientUserId: 'u2' })
  const client = await device(t, [...flat, incoming, outgoing, forbidden])
  const page = await client.detail(incoming.id)
  assert.equal(page.view.targetIssue.value, '')
  assert.equal(client.selectors.at(-1), `#comment-${incoming.id}`)
  assert.deepEqual(ids(page.view.privateComments.value), [outgoing.id, incoming.id])
  for (const comment of page.view.privateComments.value) {
    const line = mount(t, ReplyLine, { comment, postAuthorId: 'me', copyable: true }).view
    assert.equal(line.privatePeer.value, client.store.getUser('u1').nickname)
    assert.equal(line.selectable.value, false)
    assert.ok(!ids(page.view.roots.value).includes(comment.id))
  }
  page.hooks.onHide()
  const denied = await client.detail(forbidden.id)
  assert.equal(await client.repo.getComment(forbidden.id), undefined)
  assert.ok(denied.view.targetIssue.value)
  assert.ok(!client.selectors.includes(`#comment-${forbidden.id}`))
  for (let i = 0; i < 4 && denied.view.commentState.value.hasMore; i++) {
    denied.hooks.onReachBottom()
    await tick()
  }
  assert.equal(denied.view.commentState.value.hasMore, false)
  assert.deepEqual(ids(denied.view.privateComments.value), [outgoing.id, incoming.id])
  assert.ok(!JSON.stringify(client.store.getComments(postId)).includes(forbidden.content))
  assert.equal(denied.view.roots.value.length, flat.length)
})

test('撤下最新子回复后重排有效楼，已删除根和纯占位楼仍可从旧锚点访问', async (t) => {
  const active = row('active-old-root', 0, { authorId: 'me' })
  const recent = row('recent-root', 150, { authorId: 'me' })
  const latest = row('latest-child', 210, { authorId: 'me', parentCommentId: active.id })
  const deletedRoot = row('deleted-root-with-activity', 5, { authorId: 'me' })
  const surviving = row('surviving-child', 180, { parentCommentId: deletedRoot.id })
  const empty = row('entirely-removed-root', 190, { authorId: 'me' })
  const emptyChild = row('entirely-removed-child', 220, { authorId: 'me', parentCommentId: empty.id })
  const client = await device(t, [active, recent, latest, deletedRoot, surviving, empty, emptyChild])
  const page = await client.detail()
  assert.deepEqual(ids(page.view.roots.value), [empty.id, active.id, deletedRoot.id, recent.id])
  await client.store.deleteComment(latest.id)
  assert.deepEqual(ids(page.view.roots.value), [empty.id, deletedRoot.id, recent.id, active.id])
  await client.store.deleteComment(deletedRoot.id)
  await client.store.deleteComment(emptyChild.id)
  await client.store.deleteComment(empty.id)
  const expected = [deletedRoot.id, recent.id, active.id, empty.id]
  assert.deepEqual(ids(page.view.roots.value), expected)
  page.hooks.onHide()

  const reopened = await client.detail(latest.id)
  assert.deepEqual(ids(reopened.view.roots.value), expected)
  assert.equal(reopened.view.roots.value[0].unavailable, true)
  assert.equal(reopened.view.roots.value.at(-1).unavailable, true)
  assert.deepEqual(ids(reopened.view.publicChildren.value.get(deletedRoot.id)), [surviving.id])
  assert.equal(reopened.view.publicChildren.value.get(deletedRoot.id)[0].unavailable, undefined)
  assert.equal(reopened.view.publicChildren.value.get(empty.id)[0].unavailable, true)
  const [removed] = reopened.view.publicChildren.value.get(active.id)
  assert.equal(removed.id, latest.id)
  assert.equal(removed.unavailable, true)
  assert.ok(!removed.content.includes(latest.content))
  assert.match(reopened.view.targetIssue.value, /删除或隐藏/)
  assert.deepEqual([...reopened.view.expandedThreads.value], [active.id])
  assert.equal(client.selectors.at(-1), `#comment-${latest.id}`)
  reopened.hooks.onHide()

  const rootTarget = await client.detail(empty.id)
  assert.match(rootTarget.view.targetIssue.value, /删除或隐藏/)
  assert.equal(client.selectors.at(-1), `#comment-${empty.id}`)
})

test('甲乙的有效私密回复排在删除占位前，丙无法直达，公开楼序三端相同', async (t) => {
  let now = start
  const api = createApi(memoryDb(), { now: () => now, moderation: { check: async () => 'pass' } })
  async function student(actor) {
    const call = (action, input) => api({ action, input }, actor)
    const activation = await call('activateMyCommunityAccount', { confirm: true })
    assert.equal(activation.ok, true)
    return { call, id: activation.data.publicUserId, repo: createCloudCommunityRepository(call, 'synthetic-comment-order') }
  }
  const a = await student('synthetic-comment-order-a')
  const b = await student('synthetic-comment-order-b')
  const outsider = await student('synthetic-comment-order-c')
  const post = await a.repo.createPost({ type: 'dynamic', content: '合成私密排序验证' }, 'private-order-post')
  const old = await a.repo.createComment({ postId: post.id, content: '较早公开回复' }, 'private-order-old')
  now += 1000
  const recent = await b.repo.createComment({ postId: post.id, content: '较新公开回复' }, 'private-order-recent')
  now += 1000
  const privateReply = (sender, target, content, request) => sender.repo.createComment({ postId: post.id, audience: 'private', replyToCommentId: target.id, content }, request)
  const incoming = await privateReply(b, old, '合成私密内容乙给甲', 'private-order-in')
  const outgoing = await privateReply(a, incoming, '合成私密内容甲给乙', 'private-order-out')
  assert.equal(incoming.createdAt, outgoing.createdAt)
  const liveOrder = ids([incoming, outgoing].toSorted((left, right) => left.id > right.id ? -1 : 1))
  now += 1000
  const deleted = await privateReply(a, incoming, '已经删除的合成私密内容', 'private-order-delete')
  assert.equal((await a.call('deleteComment', { commentId: deleted.id })).ok, true)
  for (const reader of [a, b, outsider]) {
    const client = await device(t, [], { repository: reader.repo, post })
    assert.equal(client.store.currentUser.id, reader.id)
    const page = await client.detail(incoming.id)
    assert.deepEqual(ids(page.view.roots.value), [recent.id, old.id])
    assert.equal(page.view.publicChildren.value.has(old.id), false)
    if (reader === outsider) {
      assert.match(page.view.targetIssue.value, /不存在/)
      assert.deepEqual(page.view.privateComments.value, [])
      assert.ok(!client.selectors.includes(`#comment-${incoming.id}`))
      assert.ok(!JSON.stringify(client.store.getComments(post.id)).includes(incoming.content))
      assert.ok(!JSON.stringify(client.store.getComments(post.id)).includes(outgoing.content))
    }
    else {
      assert.equal(page.view.targetIssue.value, '')
      assert.deepEqual(ids(page.view.privateComments.value), [...liveOrder, deleted.id])
      assert.equal(page.view.privateComments.value.at(-1).unavailable, true)
      assert.ok(!page.view.privateComments.value.at(-1).content.includes(deleted.content))
      assert.equal(client.selectors.at(-1), `#comment-${incoming.id}`)
    }
    page.hooks.onHide()
  }
})

test('两楼同毫秒排序跨三页保持指定展开，重开与旧子回复定位各自恢复正确状态', async (t) => {
  const a = row('thread-a', -100)
  const b = row('thread-b', -90)
  const newestA = row('a-same-time', 200, { parentCommentId: a.id })
  const newestB = row('Z-same-time', 200, { parentCommentId: b.id })
  const olderA = row('thread-a-deep', -80, { parentCommentId: a.id })
  const olderB = row('thread-b-deep', -81, { parentCommentId: b.id })
  const flat = Array.from({ length: 40 }, (_, index) => row(`fold-flat-${String(index).padStart(2, '0')}`, index))
  const rows = [a, b, newestA, newestB, olderA, olderB, ...flat]
  const client = await device(t, rows.toReversed())
  const opened = await client.detail()
  const { view } = opened
  assert.deepEqual(ids(view.roots.value).slice(0, 2), [a.id, b.id])
  assert.deepEqual([...view.expandedThreads.value], [])
  view.toggleThread(a.id)
  assert.deepEqual([...view.expandedThreads.value], [a.id])
  view.toggleThread(a.id)
  view.toggleThread(b.id)
  assert.deepEqual([...view.expandedThreads.value], [b.id])
  const incoming = await client.repo.createComment({ postId, content: '打开第一页后才写入的合成回复' }, 'legacy-comments-later')
  for (let page = 0; page < 2; page++) {
    assert.equal(view.commentState.value.hasMore, true)
    opened.hooks.onReachBottom()
    await tick()
    assert.equal(view.commentState.value.loadMoreError, '')
    assert.deepEqual([...view.expandedThreads.value], [b.id])
  }
  assert.equal(view.commentState.value.hasMore, false)
  assert.deepEqual(ids(view.comments.value).sort(), ids(rows).sort())
  assert.deepEqual(ids(view.publicChildren.value.get(a.id)), [newestA.id, olderA.id])
  assert.deepEqual(ids(view.publicChildren.value.get(b.id)), [newestB.id, olderB.id])
  opened.hooks.onHide()

  const reopened = await client.detail()
  assert.equal(reopened.view.roots.value[0].id, incoming.id)
  assert.deepEqual([...reopened.view.expandedThreads.value], [])
  reopened.hooks.onHide()
  const targeted = await client.detail(olderA.id)
  assert.equal(targeted.view.targetIssue.value, '')
  assert.deepEqual([...targeted.view.expandedThreads.value], [a.id])
  assert.equal(client.selectors.at(-1), `#comment-${olderA.id}`)
})

function pendingRead(t) {
  const entered = Promise.withResolvers()
  const released = Promise.withResolvers()
  t.after(released.resolve)
  return { entered: entered.promise, release: released.resolve, async hold() {
    entered.resolve()
    await released.promise
  } }
}

test('cold detail shows authorized roots and resolved threads while an unrelated old reply context still waits', async (t) => {
  const immediate = row('first-visible-reply', 30)
  const quickerParent = row('fast-old-parent', 2)
  const slowerParent = row('slow-old-parent', 1)
  const quickerReply = row('child-fast-parent', 40, { parentCommentId: quickerParent.id })
  const slowerReply = row('child-slow-parent', 50, { parentCommentId: slowerParent.id })
  const client = await device(t, [immediate, quickerParent, slowerParent, quickerReply, slowerReply])
  const detailRead = pendingRead(t)
  const pageRead = pendingRead(t)
  const slowRead = pendingRead(t)
  const quickRead = pendingRead(t)
  const calls = []
  const getPost = client.repo.getPost
  client.repo.getPost = async (id) => {
    calls.push('post')
    await detailRead.hold()
    return getPost(id)
  }
  client.repo.listComments = async () => {
    calls.push('list')
    await pageRead.hold()
    return { items: [slowerReply, quickerReply, immediate], cursor: 'synthetic-next-page', hasMore: true }
  }
  client.repo.getComment = async (id) => {
    calls.push(id)
    if (id === slowerParent.id) {
      await slowRead.hold()
      return slowerParent
    }
    assert.equal(id, quickerParent.id)
    await quickRead.hold()
    return quickerParent
  }

  const page = client.startDetail(undefined, false)
  await detailRead.entered
  assert.deepEqual(calls, ['post'])
  assert.equal(page.view.post.value, undefined)
  assert.equal(page.view.canViewMedia.value, false)
  detailRead.release()
  await pageRead.entered
  assert.equal(page.view.post.value.id, postId)
  assert.equal(page.view.canViewMedia.value, true, 'approved post media need not wait for the comment page')
  pageRead.release()
  await Promise.all([slowRead.entered, quickRead.entered])
  t.diagnostic(JSON.stringify({ rootsBeforeEitherParentReturns: ids(page.view.roots.value), pendingParents: 2 }))
  assert.deepEqual(ids(page.view.roots.value), [immediate.id])
  quickRead.release()
  await tick()
  t.diagnostic(JSON.stringify({ rootsWhileOneParentStillWaits: ids(page.view.roots.value), pendingParents: 1 }))
  assert.deepEqual(ids(page.view.roots.value), [quickerParent.id, immediate.id])
  assert.deepEqual(ids(page.view.publicChildren.value.get(quickerParent.id)), [quickerReply.id])
  slowRead.release()
  await page.shown
  await tick()
  assert.deepEqual(ids(page.view.roots.value), [slowerParent.id, quickerParent.id, immediate.id])
  assert.equal(page.view.commentState.value.nextCursor, 'synthetic-next-page')
})

test('a cached wall body and replies stay unconfirmed when a cold detail receives POST_HIDDEN', async (t) => {
  const known = row('cached-comment', 20)
  const client = await device(t, [known])
  await client.store.load()
  await client.store.loadComments(postId)
  assert.equal(client.store.getPost(postId).id, postId)
  assert.deepEqual(ids(client.store.getComments(postId)), [known.id])
  const approval = pendingRead(t)
  let listRequests = 0
  client.repo.getPost = async () => {
    await approval.hold()
    throw Object.assign(new Error('帖子已隐藏'), { code: 'POST_HIDDEN' })
  }
  client.repo.listComments = async () => {
    listRequests++
    assert.fail('a hidden detail must not begin a comment read')
  }
  const page = client.startDetail(undefined, false)
  await approval.entered
  assert.equal(page.view.post.value, undefined)
  assert.equal(page.view.canViewMedia.value, false)
  approval.release()
  await page.shown
  await tick()
  assert.equal(page.view.unavailable.value, true)
  assert.equal(page.view.post.value, undefined)
  assert.equal(page.view.canViewMedia.value, false)
  assert.equal(listRequests, 0)
  assert.deepEqual(client.store.getComments(postId), [])
})

test('leaving a page invalidates a parent read and evicts any early private reply', async (t) => {
  const parent = row('parent-before-leave', 1)
  const child = row('public-child-before-leave', 2, { parentCommentId: parent.id })
  const personal = row('private-before-leave', 3, { audience: 'private', recipientUserId: 'me' })
  const client = await device(t, [parent, child, personal])
  const slow = pendingRead(t)
  client.repo.listComments = async () => ({ items: [personal, child], hasMore: false })
  client.repo.getComment = async (id) => {
    assert.equal(id, parent.id)
    await slow.hold()
    return parent
  }
  const page = client.startDetail()
  await slow.entered
  assert.deepEqual(ids(page.view.privateComments.value), [personal.id], 'the separately authorized private row is visible only during the active view')
  page.hooks.onHide()
  slow.release()
  await page.shown
  await tick()
  assert.equal(client.store.getComments(postId).some(row => row.id === parent.id || row.id === personal.id), false)
})

test('正文未确认或已离开时触底不查评论，20 条楼中楼限流且退出后不再补读', async (t) => {
  const client = await device(t, [])
  const postRead = pendingRead(t)
  const parents = pendingRead(t)
  const load = client.repo.getPost
  client.repo.getPost = async (id) => {
    await postRead.hold()
    return load(id)
  }
  const items = Array.from({ length: 20 }, (_, i) => row(`child-${i}`, i, { parentCommentId: `root-${i}` }))
  let lists = 0
  let reads = 0
  client.repo.listComments = async () => {
    lists++
    return { items, hasMore: true, cursor: 'second-page' }
  }
  client.repo.getComment = async (id) => {
    reads++
    await parents.hold()
    return row(id, 0)
  }
  const page = client.startDetail()
  await postRead.entered
  for (let i = 0; i < 80; i++)
    page.hooks.onReachBottom()
  assert.equal(lists, 0)
  postRead.release()
  await parents.entered
  assert.equal(lists, 1)
  assert.equal(reads, 4)
  page.hooks.onHide()
  page.hooks.onReachBottom()
  parents.release()
  await tick()
  assert.equal(reads, 4)
  assert.equal(lists, 1)
  assert.deepEqual(ids(client.store.getComments(postId)), ids(items))
  const reopened = await client.detail()
  assert.equal(reads, 24)
  assert.deepEqual(ids(reopened.view.roots.value), items.toReversed().map(item => item.parentCommentId))
})

test('帖子详情核对时换号不发旧帖重试，不把后来返回的正文带入新账号', async (t) => {
  const client = await device(t, [])
  const opening = pendingRead(t)
  const read = client.repo.getPost
  let reads = 0
  client.repo.getPost = async (id) => {
    reads++
    const previous = await read(id)
    await opening.hold()
    return previous
  }
  const page = client.startDetail()
  await opening.entered
  client.repo.initialize = async () => ({ id: 'u2', nickname: '第二位同学', profileSource: 'self_reported' })
  await client.store.refreshCurrentUser()
  opening.release()
  await tick()
  assert.equal(client.store.currentUser.id, 'u2')
  assert.equal(reads, 1)
  assert.equal(client.store.getPost(postId), undefined)
  assert.equal(page.view.post.value, undefined)
})

async function switchReader(client) {
  const fresh = row('new-private', 4, { audience: 'private', recipientUserId: 'u2' })
  client.repo.initialize = async () => ({ id: 'u2', nickname: '第二位同学', profileSource: 'self_reported' })
  client.repo.listComments = async () => ({ items: [fresh], hasMore: false })
  await client.store.refreshCurrentUser()
  await client.store.loadComments(postId)
  return fresh
}

test('换号前的私密首屏和补楼请求不能把旧正文返回给调用方', async (t) => {
  for (const stage of ['page', 'parent']) {
    const client = await device(t, [])
    const slow = pendingRead(t)
    const privateRow = row('old-private', 3, { audience: 'private', recipientUserId: 'me' })
    client.repo.listComments = async () => {
      if (stage === 'page')
        await slow.hold()
      return { items: [privateRow, row('old-child', 2, { parentCommentId: 'old-root' })], hasMore: false }
    }
    client.repo.getComment = async () => {
      await slow.hold()
      return row('old-root', 1)
    }
    const earlier = client.store.loadComments(postId)
    await slow.entered
    const fresh = await switchReader(client)
    slow.release()
    assert.deepEqual(await earlier, [])
    assert.deepEqual(client.store.getComments(postId), [fresh])
    assert.deepEqual(client.store.comments, [fresh])
  }
})

test('换号前的评论删除只作用于原会话，换号后不续删、不清新回复或重新读帖', async (t) => {
  for (const stage of ['lookup', 'deleting', 'pending']) {
    const old = row('old-comment', 1)
    const client = await device(t, [old])
    const slow = pendingRead(t)
    const operations = []
    client.repo.getComment = async () => {
      if (stage === 'lookup')
        await slow.hold()
      return old
    }
    client.repo.deleteComment = async () => {
      operations.push('delete')
      await slow.hold()
      if (stage === 'pending')
        throw Object.assign(new Error('pending'), { code: 'DELETION_IN_PROGRESS' })
    }
    client.repo.getPost = async () => operations.push('reload')
    const earlier = client.store.deleteComment(old.id)
    await slow.entered
    const fresh = await switchReader(client)
    slow.release()
    if (stage === 'deleting')
      await earlier
    else
      await assert.rejects(earlier, { code: stage === 'lookup' ? 'REQUEST_SUPERSEDED' : 'DELETION_IN_PROGRESS' })
    assert.deepEqual(operations, stage === 'lookup' ? [] : ['delete'])
    assert.deepEqual(client.store.getComments(postId), [fresh])
  }
})

test('旧账号的发布、编辑、收藏或过期报错都不能覆盖新账号', async (t) => {
  for (const action of ['createPost', 'updatePost', 'toggleInteraction', 'changePostLifecycle']) {
    const client = await device(t, [])
    const slow = pendingRead(t)
    client.repo[action] = async () => {
      await slow.hold()
      if (action === 'changePostLifecycle')
        throw Object.assign(new Error('old account'), { code: 'ACCOUNT_REQUIRED' })
      return { id: postId, content: '旧账号正文', favoritedBy: ['me'] }
    }
    const input = { content: '旧账号正文', type: 'dynamic' }
    const earlier = {
      createPost: () => client.store.createPost(input),
      updatePost: () => client.store.updatePost(postId, input, 0),
      toggleInteraction: () => client.store.toggleInteraction(postId, 'favoritedBy'),
      changePostLifecycle: () => client.store.changePostLifecycle({ postId, action: 'trash' }),
    }[action]()
    await slow.entered
    const fresh = await switchReader(client)
    slow.release()
    await assert.rejects(earlier, { code: 'REQUEST_SUPERSEDED' })
    assert.equal(client.store.getPost(postId), undefined)
    assert.equal(client.store.currentUser.id, 'u2')
    assert.deepEqual(client.store.getComments(postId), [fresh])
  }
})

test('大快照保留本人筛选、旧楼关联和公开计数，拒绝重复、孤儿和跨帖引用', async (t) => {
  const posts = Array.from({ length: 500 }, (_, i) => ({
    id: `wall-${i}`,
    type: 'dynamic',
    authorId: i % 3 ? 'u1' : 'me',
    createdAt: at(i),
    content: '合成校园分享',
    likedBy: [],
    favoritedBy: [],
    editRevision: i,
  }))
  const comments = posts.flatMap(({ id }, i) => [
    row(`child-${i}`, i, { postId: id, parentCommentId: `parent-${i}` }),
    row(`parent-${i}`, i, { postId: id }),
    row(`removed-${i}`, i, { postId: id, unavailable: true }),
    row(`private-${i}`, i, { postId: id, audience: 'private', recipientUserId: 'me' }),
  ])
  const snapshot = { version: 1, currentUserId: 'me', posts, comments }
  assert.equal(parseCommunitySnapshot(snapshot).comments.length, 2000)
  for (const broken of [{ postId: 'absent' }, { parentCommentId: 'absent' }, { parentCommentId: 'parent-1' }, { parentCommentId: 'child-0' }, { id: 'parent-0' }])
    assert.equal(parseCommunitySnapshot({ ...snapshot, comments: [{ ...comments[0], ...broken }, ...comments.slice(1)] }), null)
  assert.equal(parseCommunitySnapshot({ ...snapshot, posts: [...posts, posts[0]] }), null)
  const client = await device(t, [])
  uni.setStorageSync(COMMUNITY_STORAGE_KEY, snapshot)
  const first = await client.repo.listPosts({ limit: 8 })
  const next = await client.repo.listPosts({ cursor: first.cursor, limit: 20 })
  const mine = await client.repo.listPosts({ mine: true, limit: 8 })
  assert.deepEqual(ids([...first.items, ...next.items]), ids(posts.toReversed().slice(0, 28)))
  assert.deepEqual(ids(mine.items), ids(posts.toReversed().filter(post => post.authorId === 'me').slice(0, 8)))
  assert.ok([...first.items, ...next.items, ...mine.items].every(post => post.commentCount === 2 && post.id === `wall-${post.editRevision}`))

  client.store.posts = posts
  client.store.comments = comments
  const oldCard = mount(t, Card, { post: posts[1] }).view
  assert.equal(oldCard.commentCount.value, 2)
  client.store.comments[4].unavailable = true
  assert.equal(oldCard.commentCount.value, 1)
  client.store.posts[1].author = { id: 'u1', nickname: '新昵称', profileSource: 'self_reported' }
  assert.equal(client.store.getUser('u1').nickname, '新昵称')
})
