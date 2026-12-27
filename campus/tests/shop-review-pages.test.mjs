/* eslint-disable test/no-import-node-test -- This suite runs with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { reactive } from 'vue'
import { compileComponent, dataModule, element, renderer } from './helpers/media-component-renderer.mjs'

const Detail = (await import(compileComponent('../src/pages/shops/detail.vue', {
  '../../components/CampusState.vue': compileComponent('../src/components/CampusState.vue'),
  '../../repositories/shops': dataModule(`
    export const shopRepository = new Proxy({}, { get: (_, key) => globalThis.__shopReviewPages.repo[key] });
    export const shopPreviewEnabled = false, shopPreviewPhotos = [], shopPreviewActorEvent = '';
    export const getShopPreviewActor = () => 'guest';
    export const shopDetailUrl = id => '/pages/shops/detail?id=' + id;
    export const shopMutationRequest = () => ({ clear() {}, id: () => 'synthetic_review_submit' });
    export const shopPhotoUrl = () => undefined;
  `),
  '../../repositories/community': dataModule('export const getCommunityRepository = () => ({ listPosts: query => globalThis.__shopReviewPages.getPosts(query) })'),
  '../../stores/community': dataModule('export const useCommunityStore = () => globalThis.__shopReviewPages.user'),
  './preview-photos': dataModule('export const choosePhotos = async () => [], readPendingPhoto = async () => undefined, registerPhoto = async () => undefined'),
}))).default

const storeId = 'synthetic_shop_a'
const otherStore = 'synthetic_shop_b'
const total = { count: 31, average: 4.2 }
const row = (id, store = storeId) => ({ id, storeId: store, authorName: '合成同学', status: 'public', score: 4, content: `合成评价 ${id}`, revision: 1 })
const reply = (id, reviewId) => ({ id, reviewId, authorName: '合成乙', content: `合成回复 ${id}。`, createdAt: 0 })
function detail(reviews, fields = {}) {
  return {
    store: { id: storeId, scope: 'campus', campus: '合成校区', name: '合成门店', category: '餐饮' },
    rating: total,
    reviews,
    canWrite: false,
    canModerate: false,
    imagesEnabled: false,
    ...fields,
  }
}

function mount(context, getStore, query = {}, getReplies, getPosts = async () => ({ items: [] })) {
  const previousUni = globalThis.uni
  const previousFixture = globalThis.__shopReviewPages
  const user = reactive({ accountRevision: 0, accountState: 'active', currentUser: { id: 'synthetic_a' }, ownDataBusy: false })
  const requests = []
  const scrolled = []
  const threads = []
  const replyRequests = []
  const destinations = []
  globalThis.__shopReviewPages = { user, getPosts, repo: {
    getStore(input) {
      requests.push({ ...input })
      return getStore(input, user)
    },
    async listReplies(input) {
      threads.push(input.reviewId)
      replyRequests.push({ ...input })
      return getReplies ? getReplies(input) : { items: [reply('synthetic_reply', input.reviewId)] }
    },
  } }
  globalThis.uni = { pageScrollTo: options => scrolled.push(options.selector), navigateTo: options => destinations.push(options.url) }
  const root = element('test-root')
  const app = renderer.createApp(Detail)
  const page = app.mount(root).$
  const show = () => page.onShow.forEach(callback => callback())
  const hide = () => page.onHide?.forEach(callback => callback())
  function load(target = query) {
    page.onLoad.forEach(callback => callback({ id: storeId, ...target }))
    show()
  }
  context.after(() => {
    page.onUnload.forEach(callback => callback())
    app.unmount()
    globalThis.uni = previousUni
    globalThis.__shopReviewPages = previousFixture
  })
  load()
  return { load, show, hide, user, requests, scrolled, threads, replyRequests, destinations, root, state: page.setupState }
}

function pageText(node) {
  return [node.text, ...node.children.map(pageText)].join(' ')
}

function mountDiscussion(t, getReview) {
  if (!globalThis.document) {
    globalThis.document = { activeElement: null }
    t.after(() => {
      delete globalThis.document
    })
  }
  return mount(t, async () => detail([getReview()], { canWrite: true }))
}

test('点开讨论时原评价版本已变，重新读取门店且不把新讨论挂在旧正文下', async (t) => {
  let review = { ...row('current'), publicRevision: 1 }
  const { state, root, requests } = mountDiscussion(t, () => review)
  await tick()
  let read
  globalThis.__shopReviewPages.repo.listReplies = async (input) => {
    read = input
    throw Object.assign(new Error('原评价有变更'), { code: 'CONFLICT' })
  }
  review = { ...review, content: '已经改为新正文', publicRevision: 3 }
  await state.loadThread(review.id)
  await tick()
  assert.equal(read.expectedPublicRevision, 1)
  assert.equal(state.threadId, '')
  assert.equal(requests.length, 2)
  assert.match(pageText(root), /已经改为新正文/)
})

test('讨论使用阅读时的公开版本，旧页发送失败后能复制文字，不把举报和回复带给新稿', async (t) => {
  let review = { ...row('current'), revision: 4, publicRevision: 2 }
  const view = mountDiscussion(t, () => review)
  await tick()
  const calls = []
  const service = globalThis.__shopReviewPages.repo
  service.reply = service.report = async (input) => {
    calls.push(input)
    throw Object.assign(new Error('评价已更新'), { code: 'CONFLICT' })
  }
  const { state } = view
  await state.loadThread(review.id)
  state.replyText = '旧稿里装订费是多少？'
  state.sendReply()
  await tick()
  assert.equal(calls[0].expectedPublicRevision, 2)
  assert.match(pageText(view.root), /未发送.*旧稿里装订费/)
  assert.doesNotMatch(pageText(view.root), /已发送回复/)
  state.report(review.id)
  state.reportText = '旧稿中的价格'
  state.sendReport()
  await tick()
  assert.equal(calls[1].expectedPublicRevision, 2)
  assert.match(pageText(view.root), /未提交.*旧稿中的价格/)
  assert.doesNotMatch(pageText(view.root), /已提交给负责人/)
  review = { ...review, publicRevision: 4 }
  view.user.accountRevision++
  await tick()
  assert.doesNotMatch(pageText(view.root), /旧稿里装订费|旧稿中的价格/)
})

test('退到我的评价再返回，原评价变更时隔离未发回复和举报，普通刷新不丢文字', async (t) => {
  let review = { ...row('review'), revision: 3, publicRevision: 2 }
  const view = mountDiscussion(t, () => review)
  await tick()
  const { state } = view
  await state.loadThread(review.id)
  state.replyText = '只问旧稿里的纸张'
  state.report(review.id)
  state.reportText = '只反映旧稿里的信息'
  view.hide()
  view.show()
  await tick()
  assert.equal(state.replyText, '只问旧稿里的纸张')
  assert.equal(state.reportText, '只反映旧稿里的信息')
  view.hide()
  review = { ...review, content: '全新的内容', publicRevision: 3 }
  view.show()
  await tick()
  assert.equal(state.threadId, '')
  assert.equal(state.reportTarget, undefined)
  assert.match(pageText(view.root), /未发送.*旧稿里的纸张/)
  assert.match(pageText(view.root), /未提交.*旧稿里的信息/)
  state.toggleReplies(review.id)
  await tick()
  assert.equal(state.replyText, '')
  state.report(review.id)
  assert.equal(state.reportText, '')
})

test('撤回后返回保留可复制的旧稿，重新写评价才允许使用撤回后的版本号', async (context) => {
  // Vue checks focus while updating a textarea's v-model in this Node renderer.
  if (!globalThis.document) {
    globalThis.document = { activeElement: null }
    context.after(() => {
      delete globalThis.document
    })
  }
  let mine = { ...row('my_review'), mine: true }
  const submitted = []
  const view = mount(context, async () => detail([], { myReview: mine, canWrite: true }))
  globalThis.__shopReviewPages.repo.submit = async (input) => {
    submitted.push(input)
    mine = { ...mine, ...input, status: 'public', revision: mine.revision + 1 }
  }
  const copies = []
  globalThis.uni.setClipboardData = ({ data }) => copies.push(data)
  await tick()
  const { state } = view
  await state.startEdit()
  state.content = '正常修改'
  state.submit()
  await tick()
  assert.equal(submitted[0].expectedRevision, 1)
  assert.match(pageText(view.root), /评价已提交/)

  await state.startEdit()
  assert.equal(state.content, '正常修改')
  state.content = '撤回前没发的文字'
  view.hide()
  mine = { ...mine, status: 'withdrawn', revision: 3 }
  view.show()
  state.submit()
  assert.equal(submitted.length, 1)
  await tick()
  assert.match(pageText(view.root), /我的评价已撤回/)
  assert.doesNotMatch(pageText(view.root), /评价已提交|提交审核/)
  assert.match(pageText(view.root), /撤回前没发的文字/)
  assert.match(pageText(view.root), /旧稿无法提交/)
  assert.match(pageText(view.root), /复制旧稿/)
  assert.match(pageText(view.root), /重新写评价/)
  state.copyDraft()
  assert.deepEqual(copies, ['撤回前没发的文字'])
  state.submit()
  await tick()
  assert.equal(submitted.length, 1)

  await state.startEdit()
  assert.equal(state.score, 0)
  assert.equal(state.content, '')
  assert.doesNotMatch(pageText(view.root), /复制旧稿|撤回前没发的文字/)
  state.score = 5
  state.content = '重新填写的评价'
  state.submit()
  await tick()
  assert.equal(submitted.length, 2)
  assert.equal(submitted[1].expectedRevision, 3)
  assert.equal(submitted[1].content, '重新填写的评价')
})

test('残缺门店链接不发空请求，切换身份后仍能回目录，换成有效链接后正常加载', async (context) => {
  const view = mount(context, async () => detail([]), { id: undefined, write: '1' })
  for (const id of [undefined, '', '   ']) {
    view.load({ id })
    view.user.accountRevision++
    await tick()
    assert.deepEqual(view.requests, [])
    assert.equal(view.state.loading, false)
    assert.match(view.state.error, /门店链接不完整/)
    assert.match(pageText(view.root), /查看门店目录/)
    assert.doesNotMatch(pageText(view.root), /重试/)
  }
  view.load({ id: storeId })
  await tick()
  assert.equal(view.requests.length, 1)
  assert.equal(view.state.error, '')
  assert.equal(view.state.detail.store.id, storeId)
  view.load({ id: '' })
  await tick()
  assert.equal(view.state.detail, undefined)
  assert.equal(view.requests.length, 1)
})

test('从关联校园墙返回时独立读取讨论，慢请求不会宣告无关联帖或沿用旧卡', async (context) => {
  const { promise: returning, resolve } = Promise.withResolvers()
  const linked = { id: 'synthetic_wall', content: '合成关联校园墙帖子' }
  const postRequests = []
  const view = mount(context, async () => detail([]), {}, undefined, async (query) => {
    postRequests.push(query)
    return postRequests.length === 1 ? { items: [linked] } : returning
  })
  await tick()
  assert.match(pageText(view.root), /合成关联校园墙帖子/)
  view.state.showPost(linked.id)
  view.hide()
  assert.deepEqual(view.destinations, ['/pages/community/post-detail?id=synthetic_wall'])
  view.show()
  await tick()
  assert.deepEqual(postRequests, [{ storeId, limit: 8 }, { storeId, limit: 8 }])
  assert.match(pageText(view.root), /合成门店|合成校区/)
  assert.match(pageText(view.root), /正在读取校园墙讨论/)
  assert.doesNotMatch(pageText(view.root), /还没有关联探店帖|合成关联校园墙帖子/)
  resolve({ items: [] })
  await tick()
  assert.match(pageText(view.root), /还没有关联探店帖/)
})

test('隐藏门店时旧首屏不会请求关联帖，切店时旧讨论回包不覆盖新店', async (context) => {
  const { promise: hiddenStore, resolve: resolveStore } = Promise.withResolvers()
  const { promise: formerPosts, resolve: resolvePosts } = Promise.withResolvers()
  let times = 0
  const postRequests = []
  const view = mount(context, async (input) => {
    if (++times === 1)
      return hiddenStore
    return detail([], { store: { ...detail([]).store, id: input.storeId } })
  }, {}, undefined, async ({ storeId: selected }) => {
    postRequests.push(selected)
    return selected === storeId ? formerPosts : { items: [{ id: 'other_post', content: '新店关联帖' }] }
  })
  view.hide()
  resolveStore(detail([]))
  await tick()
  assert.deepEqual(postRequests, [])
  view.show()
  await tick()
  view.load({ id: otherStore })
  await tick()
  resolvePosts({ items: [{ id: 'stale_post', content: '旧店关联帖' }] })
  await tick()
  assert.deepEqual(postRequests, [storeId, otherStore])
  assert.deepEqual(view.state.linkedPosts.map(item => item.id), ['other_post'])
  assert.doesNotMatch(pageText(view.root), /旧店关联帖/)
})

test('回跳回复挂起时门店评价仍可翻页，隐藏后旧回复不触发页面滚动', async (context) => {
  const { promise: pending, resolve } = Promise.withResolvers()
  const review = row('synthetic_linked_review')
  const view = mount(context, async input => input.cursor
    ? detail([row('synthetic_more')], { reviewPage: { hasMore: false } })
    : detail([review], { reviewPage: { hasMore: true, cursor: 'next' } }), {
    reviewId: review.id,
    replyId: 'synthetic_linked_reply',
  }, () => pending)
  await tick()
  assert.equal(view.state.repliesLoading, true)
  await view.state.loadMoreReviews()
  assert.deepEqual(view.state.reviews.map(item => item.id), [review.id, 'synthetic_more'])
  view.hide()
  const target = reply('synthetic_linked_reply', review.id)
  resolve({ items: [target], focusedReply: target })
  await tick()
  assert.deepEqual(view.scrolled, [])
  assert.deepEqual(view.state.replies, [])
  view.show()
  await tick()
  assert.deepEqual(view.state.replies, [target])
  assert.deepEqual(view.scrolled, ['#shop-reply-synthetic_linked_reply'])
})

test('首屏外的回跳评价先展示，进入普通翻页时只出现一次，统计用整店数据', async (context) => {
  const target = row('synthetic_target')
  const normal = row('synthetic_later')
  const latest = row('synthetic_latest')
  const view = mount(context, async input => input.cursor
    ? detail([{ ...target, revision: 2 }, latest, normal], { reviewPage: { hasMore: false } })
    : detail([latest], { focusedReview: target, reviewPage: { hasMore: true, cursor: 'page-two' } }), {
    reviewId: target.id,
    replyId: 'synthetic_reply',
  })
  await tick()
  assert.deepEqual(view.requests, [{ storeId, limit: 12, reviewId: target.id }])
  assert.deepEqual(view.state.reviews.map(item => item.id), [target.id, latest.id])
  assert.deepEqual(view.scrolled, ['#shop-reply-synthetic_reply'])
  assert.equal(view.state.highlightedReply, 'synthetic_reply')
  await view.state.loadMoreReviews()
  assert.deepEqual(view.state.reviews.map(item => item.id), [target.id, latest.id, normal.id])
  assert.equal(view.state.reviews[0].revision, 2)
  assert.deepEqual(view.state.rating, total)
  assert.equal(view.state.nextReviewCursor, undefined)
})

test('旧回包继续展示整店统计，不会提供加载更多', async (context) => {
  const review = row('synthetic_legacy')
  const { state, requests } = mount(context, async () => detail([review]))
  await tick()
  assert.deepEqual(state.reviews.map(item => item.id), [review.id])
  assert.deepEqual(state.rating, total)
  await state.loadMoreReviews()
  assert.equal(requests.length, 1)
})

test('精准查找首屏之外的回复只发一次请求并滚到该回复', async (context) => {
  const review = row('synthetic_review')
  const newest = reply('newest_reply', review.id)
  const target = reply('oldest_reply', review.id)
  const view = mount(context, async () => detail([review]), { reviewId: review.id, replyId: target.id }, async () => ({
    items: [newest],
    focusedReply: target,
    hasMore: true,
    cursor: 'unused',
  }))
  await tick()
  assert.deepEqual(view.replyRequests, [{ reviewId: review.id, replyId: target.id }])
  assert.deepEqual(view.state.replies.map(item => item.id), [target.id, newest.id])
  assert.deepEqual(view.scrolled, [`#shop-reply-${target.id}`])
  assert.equal(view.state.highlightedReply, target.id)
})

test('接旧服务时沿游标越过多个回复页，定位失败可重试同一目标', async (context) => {
  const review = row('synthetic_review')
  const target = reply('oldest_reply', review.id)
  const latest = Array.from({ length: 20 }, (_, index) => reply(`newest_${index}`, review.id))
  let secondAttempts = 0
  const view = mount(context, async () => detail([review]), { reviewId: review.id, replyId: target.id }, async ({ cursor }) => {
    if (!cursor)
      return { items: latest, hasMore: true, cursor: 'second' }
    if (cursor === 'second') {
      if (++secondAttempts === 1)
        throw new Error('合成续页故障')
      return { items: Array.from({ length: 20 }, (_, index) => reply(`middle_${index}`, review.id)), hasMore: true, cursor: 'third' }
    }
    if (cursor === 'third')
      return { items: Array.from({ length: 20 }, (_, index) => reply(`older_${index}`, review.id)), hasMore: true, cursor: 'fourth' }
    return { items: [target], hasMore: false }
  })
  await tick()
  assert.equal(view.state.repliesError, '合成续页故障')
  assert.equal(view.state.replySeekId, target.id)
  assert.equal(view.state.highlightedReply, '')
  await view.state.loadThread(review.id, view.state.replySeekId)
  assert.deepEqual(view.replyRequests.map(input => input.cursor), [undefined, 'second', undefined, 'second', 'third', 'fourth'])
  assert.deepEqual(view.state.replies.map(item => item.id), [target.id, ...latest.map(item => item.id)])
  assert.equal(view.state.highlightedReply, target.id)
  assert.equal(view.scrolled.at(-1), `#shop-reply-${target.id}`)
})

test('精准接口明确返回目标不可见时保留公开首屏，并停止查找', async (context) => {
  const review = row('synthetic_review')
  const current = reply('current_reply', review.id)
  const view = mount(context, async () => detail([review]), { reviewId: review.id, replyId: 'oldest_reply' }, async () => ({
    items: [current, reply('oldest_reply', review.id)],
    focusedReply: null,
    hasMore: true,
    cursor: 'unused',
  }))
  await tick()
  assert.equal(view.replyRequests.length, 1)
  assert.deepEqual(view.state.replies, [current])
  assert.equal(view.state.highlightedReply, '')
  assert.deepEqual(view.scrolled, [`#shop-review-${review.id}`])
  assert.match(pageText(view.root), /原回复已不可查看/)
})

test('网络故障保留原页，公开集冲突收起旧公共内容并重新核实讨论', async (context) => {
  const fresh = row('synthetic_fresh')
  const discussion = row('synthetic_discussion')
  const formerFocus = row('synthetic_former_focus')
  let pageTwo = 0
  const view = mount(context, async (input) => {
    if (!input.cursor)
      return detail([fresh], { focusedReview: [discussion, formerFocus].find(row => row.id === input.reviewId), reviewPage: { hasMore: true, cursor: 'page-two' } })
    if (input.cursor === 'page-three')
      throw Object.assign(new Error('合成公开集变化'), { code: 'CONFLICT' })
    if (++pageTwo === 1)
      throw new Error('合成网络故障')
    return detail([discussion], { reviewPage: { hasMore: true, cursor: 'page-three' } })
  }, { reviewId: formerFocus.id, replyId: 'synthetic_reply' })
  await tick()
  await view.state.loadMoreReviews()
  assert.equal(view.state.reviewsPageError, '合成网络故障')
  assert.equal(view.state.nextReviewCursor, 'page-two')
  assert.deepEqual(view.state.reviews.map(item => item.id), [formerFocus.id, fresh.id])
  assert.deepEqual(view.state.rating, total)
  await view.state.loadMoreReviews()
  view.state.toggleReplies(discussion.id)
  await tick()
  await view.state.loadMoreReviews()
  assert.equal(view.state.reviewsChanged, true)
  assert.equal(view.state.reviewsPageError, '')
  assert.deepEqual(view.state.reviews, [])
  assert.equal(view.state.rating, undefined)
  assert.equal(view.state.highlightedReply, '')
  assert.equal(view.state.detail.store.name, '合成门店')
  assert.match(pageText(view.root), /评价有更新，重新加载/)
  assert.doesNotMatch(pageText(view.root), /还没有公开评价|31 人评价|4\.2 分|合成评价 synthetic_/)
  const reloading = view.state.refresh()
  assert.equal(view.state.rating, undefined)
  await reloading
  assert.equal(view.state.reviewsChanged, false)
  assert.equal(view.state.threadId, discussion.id)
  assert.equal(view.requests.at(-1).reviewId, discussion.id)
  assert.deepEqual(view.state.reviews.map(item => item.id), [discussion.id, fresh.id])
  assert.deepEqual(view.threads, [formerFocus.id, discussion.id, discussion.id])
})

for (const change of ['刷新', '切店', '换账号']) {
  test(`${change}后旧翻页回包不改变当前内容`, async (context) => {
    const { promise: stale, resolve } = Promise.withResolvers()
    const view = mount(context, async (input, user) => {
      if (input.cursor)
        return stale
      const first = row(`${input.storeId}_${user.currentUser.id}`, input.storeId)
      return detail([first], {
        store: { ...detail([]).store, id: input.storeId },
        reviewPage: { hasMore: true, cursor: 'page-two' },
      })
    })
    await tick()
    const previous = view.state.loadMoreReviews()
    assert.equal(view.state.reviewsLoadingMore, true)
    if (change === '刷新')
      await view.state.refresh()
    else if (change === '切店')
      view.load({ id: otherStore })
    else
      view.user.currentUser.id = 'synthetic_b'
    await tick()
    const expected = view.state.reviews.map(item => item.id)
    resolve(detail([row('synthetic_stale')], { rating: { count: 99, average: 5 }, reviewPage: { hasMore: false } }))
    await previous
    assert.deepEqual(view.state.reviews.map(item => item.id), expected)
    assert.deepEqual(view.state.rating, total)
    assert.equal(view.state.nextReviewCursor, 'page-two')
    assert.equal(view.state.reviewsLoadingMore, false)
    assert.equal(view.requests.length, 3)
  })
}
