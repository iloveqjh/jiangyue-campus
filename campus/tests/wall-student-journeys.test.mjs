import assert from 'node:assert/strict'
import { register } from 'node:module'
// eslint-disable-next-line test/no-import-node-test -- This project uses Node's built-in test runner.
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { mountSetup } from './helpers/mount-setup.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if ((specifier === '../../repositories/community/runtime' && context.parentURL?.endsWith('/src/pages/community/post-detail.vue'))
      || (specifier === '../repositories/community/runtime' && context.parentURL?.endsWith('/src/pages/campus.vue')))
      return { url: 'data:text/javascript,export const cloudTransport = (...args) => globalThis.__campusTestDetailMedia(...args)', shortCircuit: true }
    if (specifier !== '@dcloudio/uni-app' || !context.parentURL?.endsWith('/src/pages/campus.vue'))
      return nextResolve(specifier, context)
    const hooks = ['onReady', 'onShow', 'onHide', 'onUnload', 'onReachBottom', 'onPullDownRefresh']
    const source = hooks.map(name => 'export const ' + name + ' = callback => globalThis.__campusTestHooks.' + name + ' = callback').join(';')
    return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true }
  }
`)}`, import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { saveActivityChoice } = await import('../src/utils/activity-choice.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { default: Campus } = await import('../src/pages/campus.vue')
const { default: Publisher } = await import('../src/pages/publish.vue')
const { default: Composer } = await import('../src/components/CommunityComposer.vue')
const { default: PostCard } = await import('../src/components/CommunityPost.vue')
const { default: Detail } = await import('../src/pages/community/post-detail.vue')
const { default: MyTasks } = await import('../src/pages/community/my-tasks.vue')
const { default: TaskPanel } = await import('../src/pages/community/components/TaskPanel.vue')
const { default: Inbox } = await import('../src/pages/messages.vue')

// Each student has separate client storage, Pinia and identity. The shared API
// uses an in-memory database and an accepting moderation stub.
function student(api, openid, feedEnabled = false) {
  const repository = createCloudCommunityRepository((action, input) => api({ action, input }, openid), 'synthetic-wall')
  repository.feedV2Enabled = feedEnabled
  return studentDevice(repository)
}

async function studentDevice(repository) {
  const pinia = createPinia()
  const storage = new Map()
  const routes = []
  const selectors = []
  const toasts = []
  let menu
  const ui = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, JSON.parse(JSON.stringify(value))),
    removeStorageSync: key => storage.delete(key),
    stopPullDownRefresh() {},
    setTabBarBadge() {},
    removeTabBarBadge() {},
    switchTab: navigate,
    navigateTo: navigate,
    pageScrollTo: ({ selector }) => selectors.push(selector),
    showToast: ({ title }) => toasts.push(title),
    showModal: ({ success }) => success?.({ confirm: true }),
    showActionSheet: (input) => { menu = input },
  }
  function navigate({ url, success, complete }) {
    routes.push(url)
    success?.({})
    complete?.({})
  }
  function use() {
    globalThis.uni = ui
    globalThis.__campusTestCommunityRepository = repository
    setActivePinia(pinia)
  }
  use()
  await repository.activateAccount()
  const community = useCommunityStore()
  await community.initialize()
  return {
    community,
    repository,
    routes,
    selectors,
    toasts,
    use,
    async select(label) {
      assert.ok(menu, '菜单已打开')
      const tapIndex = menu.itemList.findIndex(item => label.test(item))
      assert.notEqual(tapIndex, -1, menu.itemList.join('、'))
      const selected = menu
      menu = undefined
      await selected.success({ tapIndex })
    },
  }
}

function mount(t, component, props = {}, emit = () => {}) {
  const hooks = {}
  globalThis.__campusTestHooks = hooks
  const scope = effectScope()
  const view = mountSetup(scope, () => component.setup(props, { expose() {}, emit }))
  t.after(() => scope.stop())
  return { view, hooks }
}

async function showDetail(page) {
  await page.hooks.onShow()
  for (let attempt = 0; attempt < 30 && page.view.detailLoading.value; attempt++)
    await tick()
  assert.equal(page.view.detailLoading.value, false)
  assert.equal(page.view.detailError.value, '')
}

async function openDetail(t, route) {
  const url = new URL(route, 'https://synthetic.invalid')
  assert.equal(url.pathname, '/pages/community/post-detail')
  const page = mount(t, Detail)
  page.hooks.onLoad(Object.fromEntries(url.searchParams))
  await showDetail(page)
  return page
}

test('点赞与收藏只在确认后回应，拒绝、过期和重复点击都不误报', async (t) => {
  const repository = createLocalCommunityRepository()
  const device = await studentDevice(repository)
  const post = await repository.createPost({ type: 'dynamic', content: '本地合成测试' }, 'wall-mark-feedback')
  const { view } = mount(t, PostCard, { post, wall: true })
  const pending = Promise.withResolvers()
  const apply = repository.toggleInteraction
  let calls = 0
  repository.toggleInteraction = async (...args) => {
    calls++
    await pending.promise
    return apply(...args)
  }
  const first = view.toggle('favoritedBy')
  await view.toggle('favoritedBy')
  assert.equal(calls, 1)
  assert.equal(view.confirmedInteraction.value, undefined)
  pending.resolve()
  await first
  assert.equal(view.confirmedInteraction.value, 'favoritedBy')
  await view.toggle('favoritedBy')
  assert.equal(view.confirmedInteraction.value, undefined)

  repository.toggleInteraction = async () => {
    throw new Error('合成写入失败')
  }
  await view.toggle('likedBy')
  assert.equal(device.toasts.at(-1), '合成写入失败')
  assert.equal(view.confirmedInteraction.value, undefined)
  assert.equal(view.pendingInteraction.value, undefined)

  repository.toggleInteraction = apply
  const stale = view.toggle('likedBy')
  device.community.accountRevision++
  await stale
  assert.equal(view.confirmedInteraction.value, undefined)
})

test('消息定位等待页面时开始自行阅读，延迟定位不得再次滚动或重播', async (t) => {
  const repository = createLocalCommunityRepository(undefined, { demo: true })
  const device = await studentDevice(repository)
  const detail = mount(t, Detail)
  const read = repository.getPost
  const pending = Promise.withResolvers()
  repository.getPost = async (id) => {
    await pending.promise
    return read(id)
  }
  detail.hooks.onLoad({ id: 'seed-13', commentId: 'c16' })
  const opening = showDetail(detail)
  detail.view.stopFollowingLink()
  pending.resolve()
  await opening
  assert.equal(detail.view.post.value.id, 'seed-13')
  assert.equal(detail.view.targetIssue.value, '')
  assert.equal(detail.view.spotlight.value, false)
  assert.deepEqual(device.selectors, [])
})

test('本机试用先完善社区资料，返回保留草稿并等用户明确保存', async (t) => {
  const repository = createLocalCommunityRepository()
  const device = await studentDevice(repository)
  device.community.currentUser = { ...device.community.currentUser, profileSetupRequired: true }
  let writes = 0
  const createPost = repository.createPost
  repository.createPost = (...args) => {
    writes++
    return createPost(...args)
  }
  const editor = mount(t, Composer, { availableContexts: [] })
  const content = '完善资料后继续发这份测试草稿'
  assert.equal(editor.view.submitLabel?.value, '完善资料后保存到本机')
  editor.view.form.content = content
  await editor.view.save()
  assert.deepEqual(device.routes, ['/pages/profile/edit?required=1'])
  assert.equal(writes, 0)
  assert.equal(uni.getStorageSync(editor.view.draftStorageKey.value).input.content, content)

  editor.hooks.onHide()
  device.community.currentUser = { ...device.community.currentUser, profileSetupRequired: undefined, profileSetupComplete: true }
  editor.hooks.onShow()
  assert.equal(editor.view.form.content, content)
  assert.equal(editor.view.submitLabel.value, '保存到本机')
  assert.equal(writes, 0)
  await editor.view.save()
  assert.equal(writes, 1)
  assert.equal(device.toasts.at(-1), '仅保存到本机')
  const detail = await openDetail(t, device.routes.at(-1))
  detail.view.openComposer()
  assert.equal(detail.view.publicLabel.value, '公开回复 · 仅本机')
  detail.view.draft.value = '合成补充说明'
  await detail.view.send()
  assert.equal(device.toasts.at(-1), '回复仅保存在本机')
  assert.equal((await repository.listPosts()).items[0].commentCount, 1)
})

test('校园墙快速切回保留首屏与页游标，下一次刷新仍重新核对', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const api = createApi(memoryDb(), { moderation: { check: async () => 'pass' } })
  const player = await student(api, 'synthetic-fast-wall-revisit')
  for (let ordinal = 0; ordinal < 9; ordinal++) {
    t.mock.timers.tick(1000)
    await player.repository.createPost({ type: 'dynamic', content: `合成校园动态 ${ordinal}` }, `wall-revisit-${ordinal}`)
  }
  const read = player.repository.listPosts
  const reads = []
  player.repository.listPosts = async (query) => {
    reads.push(query)
    return read(query)
  }
  const wall = mount(t, Campus)
  t.after(wall.hooks.onUnload)
  await wall.hooks.onShow()
  assert.equal(reads[0].limit, 8)
  const cursor = wall.view.queryState.value.nextCursor
  assert.ok(cursor)
  const rows = wall.view.visiblePosts.value
  wall.hooks.onHide()
  await wall.hooks.onShow()
  assert.equal(wall.view.visiblePosts.value, rows)
  assert.equal(wall.view.queryState.value.nextCursor, cursor)
  assert.equal(reads.length, 1)
  await wall.hooks.onReachBottom()
  assert.equal(wall.view.visiblePosts.value.length, 9)
  assert.equal(reads[1].cursor, cursor)
  await wall.view.retry()
  assert.equal(reads.length, 3)
  assert.equal(reads[2].limit, 8)
})

test('连切三类后旧请求不重发，弱网续页失败停止自动重试，主动恢复后回墙不跳顶', async (t) => {
  const device = await studentDevice(createLocalCommunityRepository())
  const block = Promise.withResolvers()
  t.after(block.resolve)
  const reads = []
  const posted = { type: 'dynamic', authorId: 'u1', createdAt: new Date().toISOString(), likedBy: [], favoritedBy: [] }
  let offline = true
  device.repository.listPosts = async ({ type = 'all', cursor }) => {
    reads.push(cursor || type)
    if (type !== 'dynamic')
      await block.promise
    if (cursor && offline)
      throw new Error('合成弱网')
    return { items: [{ ...posted, id: cursor || type, content: type, createdAt: cursor ? new Date(0).toISOString() : posted.createdAt }], cursor: cursor ? undefined : 'next', hasMore: !cursor }
  }
  const wall = mount(t, Campus)
  t.after(wall.hooks.onUnload)
  const first = wall.hooks.onShow()
  await tick()
  const second = wall.view.selectFilter('help')
  await tick()
  await wall.view.selectFilter('dynamic')
  block.resolve()
  await Promise.all([first, second])
  assert.deepEqual(reads, ['all', 'help', 'dynamic'])
  assert.deepEqual(wall.view.visiblePosts.value.map(post => post.id), ['dynamic'])
  await Promise.all(Array.from({ length: 80 }, () => wall.hooks.onReachBottom()))
  await wall.hooks.onReachBottom()
  assert.equal(wall.view.queryState.value.loadMoreError, '合成弱网')
  assert.deepEqual(reads, ['all', 'help', 'dynamic', 'next'])
  offline = false
  await wall.view.loadMore()
  assert.equal(wall.view.queryState.value.loadMoreError, '')
  const listed = wall.view.visiblePosts.value
  assert.deepEqual(listed.map(post => post.id), ['dynamic', 'next'])
  const card = mount(t, PostCard, { post: listed[1], wall: true }, () => wall.view.rememberDetail())
  await card.view.open()
  wall.hooks.onHide()
  await wall.hooks.onShow()
  assert.equal(wall.view.visiblePosts.value, listed)
  assert.equal(reads.length, 5)
  assert.equal(device.selectors.length, 0)
})

test('已知有图的帖子并行核对图片能力，仍等待服务器确认正文', async (t) => {
  const api = createApi(memoryDb(), { moderation: { check: async () => 'pass' } })
  const player = await student(api, 'synthetic-detail-media-start')
  const posted = await player.repository.createPost({ type: 'dynamic', content: '合成图片动态' }, 'detail-media-start')
  const media = [{ id: 'a'.repeat(32), width: 960, height: 720, mime: 'image/jpeg' }]
  player.community.cacheFeedPosts([{ ...posted, media }])
  const detailPending = Promise.withResolvers()
  const mediaPending = Promise.withResolvers()
  const calls = []
  t.after(() => {
    delete globalThis.wx
    delete globalThis.__campusTestDetailMedia
    detailPending.resolve({ ...posted, media })
    mediaPending.resolve({ ok: false })
  })
  globalThis.wx = {}
  globalThis.__campusTestDetailMedia = async (action) => {
    calls.push(action)
    return mediaPending.promise
  }
  player.repository.getPost = async () => {
    calls.push('getPost')
    return detailPending.promise
  }
  const detail = mount(t, Detail)
  detail.hooks.onLoad({ id: posted.id })
  await detail.hooks.onShow()
  await tick()
  assert.deepEqual(calls, ['getMediaCapabilities', 'getPost'])
  assert.equal(detail.view.post.value, undefined)
  detailPending.resolve({ ...posted, media })
  for (let step = 0; step < 30 && !detail.view.post.value; step++) await tick()
  assert.equal(detail.view.post.value?.id, posted.id)
  assert.deepEqual(calls, ['getMediaCapabilities', 'getPost'])
})

test('校园墙下拉在列表响应前退出原生刷新，连续下拉复用同一轮加载', async (t) => {
  const api = createApi(memoryDb(), { moderation: { check: async () => 'pass' } })
  const device = await student(api, 'synthetic-wall-pull')
  const old = await device.repository.createPost({ type: 'dynamic', content: '刷新前的合成动态' }, 'wall-pull-post')
  const wall = mount(t, Campus)
  t.after(wall.hooks.onUnload)
  await wall.hooks.onShow()
  assert.deepEqual(wall.view.visiblePosts.value.map(row => row.id), [old.id])

  const waiting = Promise.withResolvers()
  t.after(() => waiting.resolve())
  let stopped = 0
  let reads = 0
  globalThis.uni.stopPullDownRefresh = () => {
    stopped++
  }
  const read = device.repository.listPosts
  device.repository.listPosts = async (query) => {
    reads++
    await waiting.promise
    return read(query)
  }
  const first = wall.hooks.onPullDownRefresh()
  await tick()
  const second = wall.hooks.onPullDownRefresh()
  await tick()
  assert.deepEqual({ stopped, reads }, { stopped: 2, reads: 1 })
  assert.equal(wall.view.queryState.value.loading, true)
  assert.equal(wall.view.queryState.value.error, '')
  waiting.resolve()
  await Promise.all([first, second])
  assert.equal(wall.view.queryState.value.loading, false)
  assert.deepEqual(wall.view.visiblePosts.value.map(row => row.id), [old.id])
  await wall.hooks.onPullDownRefresh()
  assert.deepEqual({ stopped, reads }, { stopped: 3, reads: 2 })
})

for (const feedEnabled of [false, true]) {
  const feed = feedEnabled ? 'V2 信息流' : '普通信息流'
  test(`${feed}：三位同学在旧帖中发新公开评论、翻页和私密回复，校园墙仍按发帖时间排列`, async (t) => {
    let now = Date.UTC(2026, 10, 23, 8)
    const api = createApi(memoryDb(), { now: () => ++now, moderation: { check: async () => 'pass' }, feedEnabled, feedKey: 'synthetic-comment-journey-feed-key' })
    const author = await student(api, 'old-wall-author', feedEnabled)
    const peer = await student(api, 'old-wall-peer', feedEnabled)
    const observer = await student(api, 'old-wall-observer', feedEnabled)
    author.use()
    const oldPost = await author.repository.createPost({ type: 'help', content: '周一的合成借书求助' }, 'monday-post')
    const root = await author.repository.createComment({ postId: oldPost.id, content: '最早一楼：这里能借到书。' }, 'old-root')
    const historic = [root.id]
    for (let i = 0; i < 43; i++) {
      now += 60000
      const row = await author.repository.createComment({ postId: oldPost.id, content: `历史公开评论 ${i}` }, `old-${i}`)
      historic.push(row.id)
    }
    now += 2 * 86400000
    const newer = await author.repository.createPost({ type: 'help', content: '周三的另一条合成求助' }, 'wednesday-post')
    now += 86400000

    async function openFromWall(device) {
      device.use()
      const wall = mount(t, Campus)
      t.after(wall.hooks.onUnload)
      await wall.hooks.onShow()
      await wall.view.selectFilter('help')
      assert.deepEqual(wall.view.visiblePosts.value.map(row => row.id), [newer.id, oldPost.id])
      const card = mount(t, PostCard, { post: wall.view.visiblePosts.value[1] }, () => wall.view.rememberDetail())
      card.view.open(true)
      wall.hooks.onHide()
      const current = await openDetail(t, device.routes.at(-1))
      assert.equal(current.view.commentsFirst.value, true)
      return current
    }
    async function send(view, content) {
      view.draft.value = content
      view.changeDraft()
      await view.send()
    }
    const writing = await openFromWall(author)
    await writing.view.openComposer()
    await send(writing.view, '周四本人在周一帖子里补充：可以在阅览室领取。')
    const fresh = writing.view.roots.value[0]
    assert.equal(fresh.content, '周四本人在周一帖子里补充：可以在阅览室领取。')
    assert.equal(author.selectors.at(-1), `#comment-${fresh.id}`)
    writing.hooks.onHide()

    const reading = await openFromWall(peer)
    assert.equal(reading.view.roots.value[0].id, fresh.id)
    assert.ok(!reading.view.roots.value.some(row => row.id === root.id), '最早楼不在第一页')
    author.use()
    const inFlight = await author.repository.createComment({ postId: oldPost.id, content: '乙阅读第一页后到达的独立回复' }, 'after-first-page')
    peer.use()
    for (let page = 0; page < 2; page++) {
      assert.equal(reading.view.commentState.value.hasMore, true)
      reading.hooks.onReachBottom()
      await tick()
      assert.equal(reading.view.commentState.value.loadMoreError, '')
    }
    assert.equal(reading.view.commentState.value.hasMore, false)
    assert.deepEqual(reading.view.roots.value.map(row => row.id), [fresh.id, ...historic.toReversed()], '翻完三页保持原有边界，无重复或遗漏')
    await reading.view.reply(reading.view.roots.value.at(-1))
    await send(reading.view, '周五给最早楼的公开回应。')
    assert.equal(reading.view.roots.value[0].id, root.id)
    assert.ok(reading.view.expandedThreads.value.has(root.id))
    const nested = reading.view.publicChildren.value.get(root.id)[0]
    assert.equal(nested.content, '周五给最早楼的公开回应。')
    assert.equal(nested.replyToCommentId, root.id)
    assert.equal(peer.selectors.at(-1), `#comment-${nested.id}`)
    await reading.view.reply(fresh)
    reading.view.chooseAudience()
    await peer.select(/^仅我和.+可见$/)
    await send(reading.view, '仅双方可见的合成借书约定')
    const secret = reading.view.privateComments.value[0]
    assert.equal(secret.content, '仅双方可见的合成借书约定')
    assert.equal(reading.view.roots.value[0].id, root.id, '较晚的私密回复不能把旧的公开楼层排到第一')
    reading.hooks.onHide()

    for (const device of [author, peer, observer]) {
      const reopened = await openFromWall(device)
      assert.deepEqual(reopened.view.roots.value.slice(0, 3).map(row => row.id), [root.id, inFlight.id, fresh.id])
      reopened.view.toggleThread(root.id)
      assert.ok(reopened.view.expandedThreads.value.has(root.id))
      assert.equal(reopened.view.publicChildren.value.get(root.id)[0].id, nested.id)
      assert.equal(reopened.view.privateComments.value.some(row => row.id === secret.id), device !== observer)
      if (device === observer)
        assert.ok(!JSON.stringify(device.community.getComments(oldPost.id)).includes(secret.content))
      assert.equal(reopened.view.post.value.commentCount, historic.length + 3)
      reopened.hooks.onHide()
    }
  })
}

test('重开私密稿遇到短时离线，原处重新核对收件人，确认成功前不会发送', async (t) => {
  const api = createApi(memoryDb(), { moderation: { check: async () => 'pass' } })
  let offline = false
  let reads = 0
  const sends = []
  const owner = await student((request, id) => {
    if (request.action === 'getPost')
      reads++
    if (offline && request.action === 'getComment')
      throw new Error('模拟临时离线')
    if (request.action === 'createComment' || request.action === 'createPrivateComment')
      sends.push(request.action)
    return api(request, id)
  }, 'synthetic-recheck-owner')
  const post = await owner.repository.createPost({ type: 'lost-found', lostFoundMode: 'lost', content: '合成寻物' }, 'recheck-post')
  const peer = await student(api, 'synthetic-recheck-peer')
  await peer.repository.createComment({ postId: post.id, content: '合成回应' }, 'recheck-reply')
  owner.use()
  const route = `/pages/community/post-detail?id=${post.id}`
  const first = await openDetail(t, route)
  await first.view.openComposer()
  first.view.chooseAudience()
  await owner.select(/私密/)
  await first.view.reply(first.view.roots.value[0])
  first.view.draft.value = '合成识别线索'
  first.hooks.onHide()

  offline = true
  const { view } = await openDetail(t, route)
  assert.match(view.privateTargetIssue.value, /核对/)
  assert.equal(view.draftIssue.value, '')
  assert.equal(view.privateSendBlocked.value, true)
  await view.send()
  assert.deepEqual(sends, [])
  offline = false
  const before = reads
  const retry = view.retryPrivateTarget()
  view.retryPrivateTarget()
  await view.send()
  await retry
  assert.equal(reads - before, 1)
  assert.deepEqual(sends, [])
  assert.equal(view.draft.value, '合成识别线索')
  assert.equal(view.privateRecipientId.value, peer.community.currentUser.id)
  assert.equal(view.audience.value, 'private')
  assert.equal(view.privateTargetIssue.value, '')
  assert.equal(view.privateSendBlocked.value, false)
  await view.send()
  assert.deepEqual(sends, ['createPrivateComment'])
})

test('寻物楼主先留私密草稿，随后从回复选人，丢失回执后重试仍只送达一位同学', async (t) => {
  const api = createApi(memoryDb(), { moderation: { check: async () => 'pass' } })
  const owner = await student(api, 'synthetic-lost-owner')
  const peer = await student(api, 'synthetic-lost-peer')
  const observer = await student(api, 'synthetic-lost-observer')
  owner.use()
  const post = await owner.repository.createPost({ type: 'lost-found', lostFoundMode: 'lost', content: '合成寻物帖' }, 'lost-umbrella')
  const route = `/pages/community/post-detail?id=${post.id}`
  const first = await openDetail(t, route)
  await first.view.openComposer()
  const clue = '合成待核对特征'
  first.view.draft.value = clue
  first.view.chooseAudience()
  await owner.select(/私密|仅我和/)
  first.hooks.onHide()

  peer.use()
  const publicReply = await peer.repository.createComment({ postId: post.id, content: '合成公开线索' }, 'clue-reply')
  owner.use()
  const writing = await openDetail(t, route)
  await writing.view.reply(writing.view.roots.value.find(row => row.id === publicReply.id))
  assert.equal(writing.view.draft.value, clue)
  assert.equal(writing.view.privateRecipientId.value, peer.community.currentUser.id)
  const create = owner.repository.createComment.bind(owner.repository)
  const ids = []
  owner.repository.createComment = async (input, id) => {
    assert.equal(input.audience, 'private')
    ids.push(id)
    const saved = await create(input, id)
    if (ids.length === 1)
      throw new Error('模拟已写入但未收到回执')
    return saved
  }
  await writing.view.send()
  assert.equal(writing.view.draft.value, clue)
  writing.hooks.onHide()
  const retry = await openDetail(t, route)
  await retry.view.send()
  assert.equal(ids.length, 2)
  assert.equal(ids[0], ids[1])
  assert.equal(retry.view.draft.value, '')
  assert.equal(retry.view.post.value.commentCount, 1)
  assert.deepEqual(retry.view.privateComments.value.map(row => row.content), [clue])
  const [secret] = retry.view.privateComments.value
  retry.hooks.onHide()

  peer.use()
  const inbox = mount(t, Inbox)
  await inbox.view.messages.load()
  assert.equal(inbox.view.messages.totalUnreadCount, 1)
  await inbox.hooks.onShow()
  const [notice] = inbox.view.visible.value
  assert.equal(notice.commentId, secret.id)
  assert.equal(inbox.view.commentPreview(notice), '仅双方可见 · 点击查看回复')
  assert.ok(!JSON.stringify(notice).includes(clue))
  await inbox.view.openNotice(notice)
  assert.equal(inbox.view.messages.totalUnreadCount, 0)
  inbox.hooks.onHide()
  const received = await openDetail(t, peer.routes.at(-1))
  assert.equal(peer.selectors.at(-1), `#comment-${secret.id}`)
  assert.deepEqual(received.view.privateComments.value.map(row => row.content), [clue])
  received.hooks.onHide()

  observer.use()
  const unrelated = await openDetail(t, route)
  assert.deepEqual(unrelated.view.comments.value.map(row => row.id), [publicReply.id])
  assert.equal(unrelated.view.post.value.commentCount, 1)
  assert.equal((await observer.repository.listNotifications()).unreadCount, 0)
})

for (const mode of ['local', 'cloud']) {
  test(`${mode}：更改失物、求助和活动状态前说明谁能看到，取消不写入，确认后可以恢复`, async (t) => {
    const author = mode === 'local'
      ? await studentDevice(createLocalCommunityRepository())
      : await student(createApi(memoryDb(), { moderation: { check: async () => 'pass' } }), 'synthetic-status-author')
    const base = { type: 'lost-found', content: '合成水杯' }
    for (const [input, label, restore, changed] of [
      [{ ...base, lostFoundMode: 'lost' }, '标记已找回', '恢复处理中', 'returned'],
      [{ ...base, lostFoundMode: 'found' }, '标记已归还', '恢复处理中', 'returned'],
      [{ type: 'help', content: '合成复习求助' }, '标记已解决', '恢复待解决', 'resolved'],
      [{ type: 'activity', content: '合成读书交流', eventTime: '周五下午' }, '取消活动', '恢复待开始', 'cancelled'],
    ]) {
      const post = await author.repository.createPost(input, `status-${input.type}-${input.lostFoundMode || 'item'}`)
      const route = `/pages/community/post-detail?id=${post.id}`
      let page = await openDetail(t, route)
      const set = async (action, confirm, status) => {
        let prompt
        globalThis.uni.showModal = (options) => {
          prompt = options
          options.success({ confirm, cancel: !confirm })
        }
        page.view.postMenu()
        await author.select(new RegExp(action))
        assert.equal(prompt.title, action)
        if (mode === 'local') {
          assert.match(prompt.content, /本机.*同学看不到/)
          assert.doesNotMatch(prompt.content, /公开/)
        }
        else {
          assert.match(prompt.content, /公开.*同学/)
          assert.doesNotMatch(prompt.content, /本机/)
        }
        assert.match(prompt.content, /恢复/)
        assert.equal(page.view.post.value.status, status)
        page.hooks.onHide()
        page = await openDetail(t, route)
        assert.equal(page.view.post.value.status, status)
      }
      await set(label, false, post.status)
      await set(label, true, changed)
      await set(restore, true, post.status)
      page.hooks.onHide()
    }
  })

  test(`${mode}：活动时间包含联系方式时可取消并找回草稿，确认后原帖保留时间`, async (t) => {
    const author = mode === 'local'
      ? await studentDevice(createLocalCommunityRepository())
      : await student(createApi(memoryDb(), { moderation: { check: async () => 'pass' } }), 'synthetic-activity-author')
    const prompts = []
    let confirm = false
    globalThis.uni.showModal = (options) => {
      prompts.push(options.content)
      options.success({ confirm, cancel: !confirm })
    }
    const props = { draftChannel: 'activity', availableContexts: [] }
    const editor = mount(t, Composer, props)
    const body = '合成读书交流'
    const eventTime = '周五下午，微信：synthetic_example'
    assert.equal(editor.view.submitLabel?.value, mode === 'local' ? '保存到本机' : '发布到校园')
    Object.assign(editor.view.form, { content: body, eventTime })
    await editor.view.save()
    assert.equal(prompts.length, 1)
    if (mode === 'local')
      assert.match(prompts[0], /仅.{0,8}(本机|设备).{0,5}可见/)
    else
      assert.match(prompts[0], /所有同学都能看到/)
    assert.equal((await author.repository.listPosts()).items.length, 0)
    assert.deepEqual(author.routes, [])
    editor.hooks.onHide()
    const restored = mount(t, Composer, props)
    assert.equal(restored.view.form.content, body)
    assert.equal(restored.view.form.eventTime, eventTime)
    confirm = true
    await restored.view.save()
    assert.equal(prompts.length, 2)
    const { items } = await author.repository.listPosts({ type: 'activity' })
    assert.equal(items.length, 1)
    assert.equal(items[0].eventTime, eventTime)
    assert.equal(author.toasts.at(-1), mode === 'local' ? '仅保存到本机' : '发布成功')
    assert.equal(author.routes.at(-1), `/pages/community/post-detail?id=${encodeURIComponent(items[0].id)}`)
  })
}

test('活动草稿改时间只清除该时段的候选教室，保留手填地点', async (t) => {
  const author = await studentDevice(createLocalCommunityRepository())
  const props = { draftChannel: 'activity', availableContexts: [] }
  const editor = mount(t, Composer, props)
  editor.view.openActivityPlanner()
  const draft = new URL(author.routes.at(-1), 'https://example.test').searchParams.get('draft')
  const room = '合成教室 A101'
  saveActivityChoice(draft, { date: '2026-12-03', start: '13:00', end: '14:00', room: { id: 'fixture-room', name: room }, sample: false })
  editor.view.applyActivityChoice()

  const saved = () => uni.getStorageSync(editor.view.currentDraftStorageKey.value)
  const input = value => ({ detail: { value } })
  const original = '2026-12-03 13:00–14:00'
  editor.view.updateActivityInput('eventTime', input(original))
  editor.view.form.content = '同一时间的合成草稿'
  assert.equal(saved().candidateRoom, room)
  editor.hooks.onHide()

  const restored = mount(t, Composer, props)
  assert.equal(restored.view.candidateRoom.value, room)
  assert.equal(restored.view.form.eventTime, original)
  const updated = '2026-12-03 15:00–16:00'
  restored.view.updateActivityInput('eventTime', input(updated))
  assert.equal(restored.view.candidateRoom.value, '')
  assert.equal(saved().input.eventTime, updated)
  assert.equal(saved().input.location, '地点待确认')
  assert.equal(saved().candidateRoom, undefined)

  restored.view.updateActivityInput('location', input('学生自填地点'))
  restored.view.updateActivityInput('eventTime', input('周五 16:30'))
  assert.equal(saved().input.location, '学生自填地点')
  assert.equal(saved().candidateRoom, undefined)
})

test('任务改成动态后，隐藏的酬谢联系方式不会触发提醒，也不会写入原帖', async (t) => {
  const author = await studentDevice(createLocalCommunityRepository())
  const prompts = []
  globalThis.uni.showModal = (options) => {
    prompts.push(options.title)
    options.success({ confirm: true })
  }
  const editor = mount(t, Composer, { draftChannel: 'task', availableContexts: [] })
  editor.view.form.content = '合成校园分享'
  editor.view.form.reward = '微信：synthetic_example'
  editor.view.form.type = 'dynamic'
  await editor.view.save()
  assert.deepEqual(prompts, [])
  const { items } = await author.repository.listPosts()
  assert.equal(items.length, 1)
  assert.equal(items[0].type, 'dynamic')
  assert.equal(items[0].reward, undefined)
  assert.ok(!JSON.stringify(items[0]).includes('synthetic_example'))
})

async function lostFoundJourney(t, feedEnabled) {
  const api = createApi(memoryDb(), { moderation: { check: async () => 'pass' }, feedEnabled, feedKey: 'synthetic-wall-journey-feed-key-for-test' })
  const owner = await student(api, 'synthetic-wall-owner', feedEnabled)
  const claimant = await student(api, 'synthetic-wall-claimant', feedEnabled)

  owner.use()
  const ownerId = owner.community.currentUser.id
  const ownerWall = mount(t, Campus)
  t.after(ownerWall.hooks.onUnload)
  await ownerWall.hooks.onShow()
  await ownerWall.view.selectFilter('lost-found')
  ownerWall.view.openPublisher()
  ownerWall.hooks.onHide()
  assert.equal(owner.routes.at(-1), '/pages/publish')
  const publisher = mount(t, Publisher)
  publisher.hooks.onShow()
  const composer = mount(t, Composer, { draftChannel: publisher.view.draftChannel.value, availableContexts: [] }, (event) => {
    if (event === 'published')
      publisher.view.clearPublishedDraft()
  })
  assert.equal(composer.view.form.type, 'lost-found')
  Object.assign(composer.view.form, { lostFoundMode: 'found', location: '合成自习室', content: '捡到一只合成笔袋，请私密回复说明特征。' })
  await composer.view.save()
  assert.ok(owner.toasts.includes('发布成功'))
  const publishedRoute = owner.routes.at(-1)
  await ownerWall.hooks.onShow()
  const [published] = ownerWall.view.visiblePosts.value
  assert.equal(published.authorId, ownerId)
  assert.equal(published.lostFoundMode, 'found')
  assert.equal(publishedRoute, `/pages/community/post-detail?id=${encodeURIComponent(published.id)}`)
  ownerWall.hooks.onHide()
  const publication = await openDetail(t, publishedRoute)
  assert.equal(publication.view.post.value.id, published.id)
  publication.hooks.onHide()

  claimant.use()
  const claimantId = claimant.community.currentUser.id
  assert.notEqual(claimantId, ownerId)
  const wall = mount(t, Campus)
  t.after(wall.hooks.onUnload)
  await wall.hooks.onShow()
  await wall.view.selectFilter('lost-found')
  assert.equal(Boolean(wall.view.feed.state.headToken), feedEnabled)
  const [listed] = wall.view.visiblePosts.value
  assert.equal(listed.id, published.id)
  const card = mount(t, PostCard, { post: listed }, () => wall.view.rememberDetail())
  card.view.open()
  wall.hooks.onHide()
  const participant = await openDetail(t, claimant.routes.at(-1))
  assert.equal(participant.view.post.value.status, 'processing')
  await participant.view.openComposer()
  participant.view.chooseAudience()
  await claimant.select(/^仅我和.+可见$/)
  assert.equal(participant.view.privateRecipientId.value, ownerId)
  const clue = '夹层内绣有一只合成海星。'
  participant.view.draft.value = clue
  participant.view.changeDraft()
  await participant.view.send()
  assert.ok(claimant.toasts.includes('私密回复已发送'))
  const [reply] = participant.view.privateComments.value
  assert.equal(reply.authorId, claimantId)
  assert.equal(reply.content, clue)
  assert.deepEqual(participant.view.roots.value, [])
  assert.equal((await claimant.repository.listNotifications()).unreadCount, 0)
  participant.hooks.onHide()

  owner.use()
  const inbox = mount(t, Inbox)
  await inbox.hooks.onShow()
  const [notice] = inbox.view.visible.value
  assert.equal(notice.privateComment, true)
  assert.equal(notice.commentId, reply.id)
  assert.equal(notice.postId, published.id)
  assert.ok(!JSON.stringify(notice).includes(clue), '认领答案未进入站内消息摘要')
  await inbox.view.openNotice(notice)
  const noticeRoute = owner.routes.at(-1)
  inbox.hooks.onHide()
  const handling = await openDetail(t, noticeRoute)
  assert.equal(handling.view.post.value.id, published.id)
  assert.equal(handling.view.post.value.status, 'processing', '已读消息不会改变物品状态')
  assert.equal(handling.view.post.value.commentCount, 0)
  assert.equal(owner.selectors.at(-1), `#comment-${reply.id}`)
  assert.equal(handling.view.privateComments.value.find(item => item.id === reply.id)?.content, clue)
  assert.deepEqual(handling.view.roots.value, [])
  assert.equal((await owner.repository.listNotifications()).unreadCount, 0)
  handling.view.postMenu()
  await owner.select(/^标记已归还$/)
  assert.equal(handling.view.post.value.status, 'returned')
  handling.hooks.onHide()

  claimant.use()
  await showDetail(participant)
  assert.equal(participant.view.post.value.id, published.id)
  assert.equal(participant.view.post.value.status, 'returned')
  participant.view.commentMenu(participant.view.privateComments.value.find(item => item.id === reply.id))
  await claimant.select(/^删除$/)
  for (let attempt = 0; attempt < 30 && participant.view.deletingCommentId.value; attempt++)
    await tick()
  assert.ok(claimant.toasts.includes('评论已删除'))
  participant.hooks.onHide()
  await wall.hooks.onShow()
  assert.equal(wall.view.filter.value, 'lost-found')
  assert.equal(wall.view.visiblePosts.value.find(post => post.id === published.id)?.status, 'returned')
  wall.hooks.onHide()

  owner.use()
  const revisited = await openDetail(t, noticeRoute)
  assert.equal(revisited.view.post.value.id, published.id)
  assert.equal(revisited.view.post.value.status, 'returned')
  assert.match(revisited.view.targetIssue.value, /已删除|不存在|不可见/)
  assert.ok(!revisited.view.comments.value.some(item => item.content === clue), '旧回复链接不能还原已撤回的认领答案')
}

for (const feedEnabled of [false, true]) {
  const mode = feedEnabled ? 'V2 信息流' : '普通信息流'
  test(`${mode}失物频道：甲发招领，乙私密认领，甲从消息定位原回复并归还，乙回看和撤回`, t => lostFoundJourney(t, feedEnabled))
}

test('发布后页面跳转失败，仍可从我的发布读取唯一一份原帖', async (t) => {
  for (const failedStep of ['switchTab', 'navigateTo']) {
    const api = createApi(memoryDb(), { moderation: { check: async () => 'pass' } })
    const owner = await student(api, 'synthetic-navigation-owner')
    const editor = mount(t, Composer, { availableContexts: [] })
    globalThis.uni[failedStep] = ({ fail }) => fail()
    editor.view.form.content = '合成测试：已提交的分享'
    await editor.view.save()
    assert.equal(owner.toasts.at(-1), '已发布，可到「我的发布」查看')
    await editor.view.save()
    const mine = await owner.repository.listPosts({ mine: true })
    assert.deepEqual(mine.items.map(post => post.content), ['合成测试：已提交的分享'])
  }
})

test('两位同学从任务频道发布、申请，从站内消息回原帖确认，再从「我接下的」回看完成结果', async (t) => {
  const api = createApi(memoryDb(), { moderation: { check: async () => 'pass' } })
  const author = await student(api, 'synthetic-wall-author')
  const helper = await student(api, 'synthetic-wall-helper')
  assert.notEqual(author.community.currentUser.id, helper.community.currentUser.id)

  author.use()
  const wall = mount(t, Campus)
  await wall.view.selectFilter('task')
  wall.view.openPublisher()
  const publisher = mount(t, Publisher)
  publisher.hooks.onShow()
  const editor = mount(t, Composer, { draftChannel: publisher.view.draftChannel.value, availableContexts: [] })
  assert.equal(editor.view.form.type, 'task')
  editor.view.form.content = '合成任务：协助整理阅读角'
  editor.view.form.location = '合成阅读角'
  await editor.view.save()
  await wall.hooks.onShow()
  const [post] = wall.view.visiblePosts.value
  assert.equal(post.content, '合成任务：协助整理阅读角')
  const detailUrl = `/pages/community/post-detail?id=${encodeURIComponent(post.id)}`
  assert.deepEqual(author.routes, ['/pages/publish', '/pages/campus', detailUrl])

  async function panelAt(url) {
    assert.equal(url, detailUrl)
    const detail = await openDetail(t, url)
    assert.equal(detail.view.post.value?.id, post.id)
    assert.equal(detail.view.post.value.type, 'task')
    const panel = mount(t, TaskPanel, { post: detail.view.post.value }).view
    // onMounted already starts refresh. Wait for that request before applying.
    for (let step = 0; step < 15 && panel.state.value.loading; step++)
      await tick()
    assert.equal(panel.state.value.loading, false)
    assert.equal(panel.state.value.error, '')
    return panel
  }

  helper.use()
  const helperWall = mount(t, Campus)
  await helperWall.view.selectFilter('task')
  const [offered] = helperWall.view.visiblePosts.value
  mount(t, PostCard, { post: offered }).view.open()
  const helperPanel = await panelAt(helper.routes.at(-1))
  assert.equal(helperPanel.owner.value, false)
  helperPanel.applicationOpen.value = true
  helperPanel.applicationNote.value = '合成同学乙可以协助整理'
  await helperPanel.apply()
  assert.equal(helperPanel.myApplication.value.status, 'pending')

  author.use()
  const inbox = mount(t, Inbox)
  await inbox.hooks.onShow()
  const [notice] = inbox.view.visible.value
  assert.equal(notice.type, 'task')
  assert.equal(notice.postId, post.id)
  assert.equal(notice.recipientUserId, author.community.currentUser.id)
  assert.ok(notice.readAt)
  const beforeOpen = author.routes.length
  await inbox.view.openNotice(notice)
  assert.ok(inbox.view.visible.value.find(item => item.id === notice.id).readAt)
  assert.deepEqual(author.routes.slice(beforeOpen), [detailUrl])
  inbox.hooks.onHide()
  const authorPanel = await panelAt(author.routes.at(-1))
  assert.equal(authorPanel.owner.value, true)
  const [application] = authorPanel.pendingApplications.value
  assert.equal(application.applicant.id, helper.community.currentUser.id)
  assert.equal(application.note, '合成同学乙可以协助整理')
  await authorPanel.select(application)
  assert.equal(authorPanel.detail.value.selectedApplicationId, application.id)

  helper.use()
  await helperPanel.refresh()
  assert.equal(helperPanel.selectedMe.value, true)
  assert.equal(helperPanel.detail.value.status, 'confirming')
  await helperPanel.accept()
  assert.equal(helperPanel.detail.value.status, 'in_progress')
  await helperPanel.perform('request_completion')
  assert.equal(helperPanel.detail.value.status, 'awaiting_completion')

  author.use()
  await authorPanel.refresh()
  assert.equal(authorPanel.detail.value.status, 'awaiting_completion')
  await authorPanel.finish()
  assert.equal(authorPanel.detail.value.status, 'completed')

  helper.use()
  helperPanel.goMyTasks()
  assert.equal(helper.routes.at(-1), '/pages/community/my-tasks')
  const myTasks = mount(t, MyTasks)
  await myTasks.view.select('accepted')
  const [finished] = myTasks.view.state.value.items
  assert.equal(finished.status, 'completed')
  mount(t, PostCard, { post: finished }).view.open()
  const revisited = await panelAt(helper.routes.at(-1))
  assert.equal(revisited.detail.value.postId, post.id)
  assert.equal(revisited.labels[revisited.detail.value.status], '任务已完成')
})

const { readDisplayCapabilities } = await import('../src/services/community-media-ui.ts')
const { invalidateDisplayCapabilities } = await import('../src/services/media/display-capability-cache.ts')

function watchWallPolicy(t, read) {
  invalidateDisplayCapabilities()
  globalThis.wx = {}
  const calls = []
  globalThis.__campusTestDetailMedia = (action, input) => {
    calls.push({ action, input })
    return read()
  }
  t.after(() => {
    invalidateDisplayCapabilities()
    delete globalThis.wx
    delete globalThis.__campusTestDetailMedia
  })
  return calls
}

const wallPolicy = { ok: true, data: { access: true, thumbnailMode: 'private-derived' } }

for (const feedEnabled of [false, true]) {
  test(`${feedEnabled ? 'V2' : '普通'}信息流冷进时列表与图片规则重叠，首图复用在途请求，列表独立完成`, async (t) => {
    const api = createApi(memoryDb(), { moderation: { check: async () => 'pass' }, feedEnabled, feedKey: 'synthetic-wall-policy-for-journey-testing' })
    const device = await student(api, 'synthetic-wall-cold', feedEnabled)
    const post = await device.repository.createPost({ type: 'dynamic', content: '合成校园墙旧帖' }, 'synthetic-wall-legacy')
    const list = Promise.withResolvers()
    const policy = Promise.withResolvers()
    const calls = watchWallPolicy(t, () => policy.promise)
    const method = feedEnabled ? 'listFeedV2' : 'listPosts'
    const read = device.repository[method]
    let started = 0
    device.repository[method] = async (query) => {
      started++
      await list.promise
      return read(query)
    }
    const wall = mount(t, Campus)
    t.after(() => {
      list.resolve()
      policy.resolve(wallPolicy)
      wall.hooks.onUnload()
    })
    let loaded = false
    const shown = wall.hooks.onShow().then(() => {
      loaded = true
    })
    await tick()
    assert.equal(started, 1)
    assert.deepEqual(calls, [{ action: 'getMediaCapabilities', input: {} }])
    list.resolve()
    await tick()
    assert.equal(loaded, true)
    await shown
    assert.equal(wall.view.queryState.value.error, '')
    assert.equal(wall.view.visiblePosts.value[0]?.id, post.id)
    const readOnScreen = () => readDisplayCapabilities(device.community, () => assert.fail('不应重复请求图片规则'))
    const result = readOnScreen()
    policy.resolve(wallPolicy)
    assert.equal(await result, wallPolicy)
    assert.equal(await readOnScreen(), wallPolicy)
    invalidateDisplayCapabilities()
    wall.hooks.onHide()
    await wall.hooks.onShow()
    await wall.hooks.onPullDownRefresh()
    assert.equal(calls.length, 1)
  })
}

test('预读失败不影响列表，首图按需重试，清空列表再切回不预读第二次', async (t) => {
  const api = createApi(memoryDb(), { moderation: { check: async () => 'pass' } })
  const device = await student(api, 'synthetic-policy-retry')
  const calls = watchWallPolicy(t, async () => {
    throw new Error('synthetic offline')
  })
  const wall = mount(t, Campus)
  t.after(wall.hooks.onUnload)
  await wall.hooks.onShow()
  await tick()
  assert.equal(wall.view.queryState.value.error, '')
  assert.equal(calls.length, 1)
  await wall.hooks.onHide()
  device.community.pendingCampusChannel = 'help'
  await wall.hooks.onShow()
  assert.equal(calls.length, 1)
  assert.equal(await readDisplayCapabilities(device.community, async () => wallPolicy), wallPolicy)
})

test('本机、非微信、处理本人数据与已退出状态不发图片预读', async (t) => {
  const local = await studentDevice(createLocalCommunityRepository())
  const calls = watchWallPolicy(t, async () => wallPolicy)
  await mount(t, Campus).hooks.onShow()
  assert.equal(local.community.backendMode, 'local')
  const device = await student(createApi(memoryDb()), 'synthetic-wall-inactive')
  delete globalThis.wx
  await mount(t, Campus).hooks.onShow()
  globalThis.wx = {}
  device.community.ownDataBusy = true
  await mount(t, Campus).hooks.onShow()
  device.community.ownDataBusy = false
  device.community.handleAccountError({ code: 'ACCOUNT_REQUIRED' })
  await mount(t, Campus).hooks.onShow()
  assert.deepEqual(calls, [])
})

test('切号后上个账号的迟到结果不能覆盖现用规则，时钟回拨与超时不续用旧规则', async (t) => {
  invalidateDisplayCapabilities()
  t.after(invalidateDisplayCapabilities)
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const context = { backendEnvironment: 'synthetic', currentUser: { id: 'one' }, accountRevision: 1 }
  const pending = Promise.withResolvers()
  const previous = readDisplayCapabilities(context, () => pending.promise)
  context.accountRevision++
  let reads = 0
  const read = () => readDisplayCapabilities(context, async () => ({ ...wallPolicy, reads: ++reads }))
  assert.equal((await read()).reads, 1)
  pending.resolve({ ok: false })
  await previous
  assert.equal((await read()).reads, 1)
  t.mock.timers.setTime(90000)
  assert.equal((await read()).reads, 2)
  t.mock.timers.tick(15_000)
  assert.equal((await read()).reads, 3)
  context.currentUser.id = 'two'
  assert.equal((await read()).reads, 4)
  context.backendEnvironment = 'second-synthetic'
  assert.equal((await read()).reads, 5)
})

test('直接进入校园墙等待同一份账号初始化，离开时放弃延迟的预读', async (t) => {
  const api = createApi(memoryDb())
  const device = await student(api, 'synthetic-direct-wall')
  const calls = watchWallPolicy(t, async () => wallPolicy)
  let starts = 0
  for (const hide of [true, false]) {
    const account = Promise.withResolvers()
    const posts = Promise.withResolvers()
    device.use()
    device.community.loaded = false
    device.community.accountState = 'unknown'
    device.repository.initialize = async () => {
      starts++
      await account.promise
      return device.community.currentUser
    }
    device.repository.listPosts = async () => posts.promise
    const wall = mount(t, Campus)
    const page = wall.hooks.onShow()
    if (hide)
      wall.hooks.onHide()
    assert.equal(calls.length, 0)
    account.resolve()
    await tick()
    assert.equal(calls.length, hide ? 0 : 1)
    posts.resolve({ items: [], hasMore: false })
    await page
    wall.hooks.onUnload()
  }
  assert.equal(starts, 2)
})
