/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick, reactive } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { COMMUNITY_STORAGE_KEY, createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { CommunityApiError } = await import('../src/repositories/community/contract.ts')
const { resolveFavoritePosts } = await import('../src/repositories/community/favorites.ts')
const { createCloudMaterialsRepository } = await import('../src/repositories/materials/cloud.ts')
const { allMaterialPages } = await import('../src/repositories/materials/load-all.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useMessagesStore } = await import('../src/stores/messages.ts')
const { useMaterialsStore } = await import('../src/stores/materials.ts')
const { TIMETABLE_STORAGE_KEY, useTimetableStore } = await import('../src/stores/timetable.ts')
const { confirmedRead } = await import('../src/utils/confirmed-read.ts')
const { localDate } = await import('../src/utils/timetable.ts')
const { default: DetailPage } = await import('../src/pages/community/post-detail.vue')
const { default: Composer } = await import('../src/components/CommunityComposer.vue')
const { default: HomePage } = await import('../src/pages/index.vue')
const { default: RecentAffairs } = await import('../src/components/RecentAffairs.vue')

// All identities and records in this file are isolated synthetic memory data.
// These exercises use the real API and client repository, without cloud access.
function storage() {
  const values = new Map()
  const badges = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(values.get(key) ?? ''),
    setStorageSync: (key, value) => values.set(key, structuredClone(value)),
    removeTabBarBadge: ({ success, complete }) => {
      success()
      complete()
    },
    showTabBarRedDot: ({ index }) => badges.push({ index, visible: true }),
    hideTabBarRedDot: ({ index }) => badges.push({ index, visible: false }),
    showToast: () => {},
    showModal: async () => ({ confirm: true }),
    navigateBack: () => {},
    pageScrollTo: () => {},
  }
  return badges
}

function success(response) {
  assert.equal(response.ok, true, JSON.stringify(response))
  return response.data
}

function failure(response, code) {
  assert.equal(response.ok, false, JSON.stringify(response))
  assert.equal(response.error.code, code)
}

async function fixture() {
  const badges = storage()
  let now = Date.UTC(2026, 9, 8)
  const db = memoryDb()
  const api = createApi(db, { now: () => ++now, moderation: { check: async () => 'pass' } })
  const call = (actor, action, input = {}) => api({ action, input }, `synthetic-${actor}`)
  const users = {}
  for (const actor of ['A', 'B', 'maintainer'])
    users[actor] = success(await call(actor, 'activateMyCommunityAccount', { confirm: true }))
  const internal = [...db.collections.get('users').values()].find(row => row.publicUserId === users.maintainer.publicUserId)
  await db.set('users', internal._id, { ...internal, role: 'admin' })
  const repositories = {}
  for (const actor of ['A', 'B']) {
    repositories[actor] = createCloudCommunityRepository((action, input) => call(actor, action, input), 'synthetic-memory-env')
    await repositories[actor].initialize()
  }
  return { db, call, users, badges, ...repositories, advance: milliseconds => now += milliseconds }
}

function stores(community, materials) {
  setActivePinia(createPinia())
  globalThis.__campusTestCommunityRepository = community
  globalThis.__campusTestMaterialsRepository = materials
  return { community: community ? useCommunityStore() : undefined, messages: community ? useMessagesStore() : undefined, materials: materials ? useMaterialsStore() : undefined }
}

function gate() {
  let release
  let started
  const ready = new Promise((resolve) => {
    started = resolve
  })
  const wait = new Promise((resolve) => {
    release = resolve
  })
  return { release, ready, async hold(value) {
    started()
    await wait
    return value
  } }
}

function materialInput(requestId, summary = '仅供自动化隔离测试，不是真实校园资料') {
  return {
    kind: 'service',
    applicableTo: '自动化测试账户',
    clientRequestId: requestId,
    content: { name: '测试资料条目', category: 'contact', summary, source: '隔离内存测试', verifiedAt: '2026-10-07' },
  }
}

test('Local author rendering uses the current self-reported identity instead of seeded major and nickname', async () => {
  storage()
  const repository = createLocalCommunityRepository()
  const { community } = stores(repository)
  await community.initialize()
  const post = await community.createPost({ type: 'dynamic', content: '隔离测试：本机作者' }, 'local-author')
  assert.equal(community.getUser(post.authorId).nickname, '本机同学')
  assert.equal(community.getUser(post.authorId).major, undefined)
  await community.updateCurrentUser({ nickname: '隔离测试昵称', major: '' })
  assert.equal(community.getUser(post.authorId).nickname, '隔离测试昵称')
  assert.deepEqual(community.getUser('unknown-author'), { id: 'unknown-author', nickname: '同学', profileSource: 'self_reported' })
})

test('the actual home script shows exam and holiday pauses without featuring or deleting ordinary courses', async () => {
  storage()
  const repository = createLocalCommunityRepository()
  stores(repository)
  await repository.initialize()
  const timetable = useTimetableStore()
  timetable.skipSetup()
  timetable.addCourse({ name: '隔离周日普通课程', weekday: 7, startSection: 1, endSection: 1, weeks: [17, 18, 19] })
  const before = uni.getStorageSync(TIMETABLE_STORAGE_KEY)
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const home = scope.run(() => HomePage.setup({}, { expose: () => {} }))
  home.now.value = localDate('2027-01-10')
  home.now.value.setHours(7)
  assert.equal(home.todayCourses.value.length, 1)
  assert.equal(home.featuredCourse.value.name, '隔离周日普通课程')
  for (const key of ['2027-01-11', '2027-01-17', '2027-01-18', '2027-01-24']) {
    home.now.value = localDate(key)
    assert.equal(home.nextClass.value.title, '集中考试周 · 正常课程停课', key)
    assert.match(home.nextClass.value.subtitle, /考试时间和考场/)
    assert.equal(home.weekText.value, '考试周')
    assert.deepEqual(home.todayCourses.value, [])
    assert.equal(home.featuredCourse.value, undefined)
    assert.equal(home.courseState.value.occurrence, undefined)
  }
  for (const key of ['2026-09-26', '2026-09-27', '2026-10-03', '2026-10-04']) {
    home.now.value = localDate(key)
    assert.equal(home.nextClass.value.title, '学校假期 · 正常课程停课', key)
    assert.equal(home.weekText.value, '假期')
    assert.equal(home.featuredCourse.value, undefined)
  }
  home.now.value = localDate('2027-01-25')
  assert.match(home.nextClass.value.title, /寒假/)
  assert.deepEqual(home.todayCourses.value, [])
  assert.equal(home.featuredCourse.value, undefined)
  assert.deepEqual(uni.getStorageSync(TIMETABLE_STORAGE_KEY), before)
  scope.stop()
})

test('home follows latest pins and activity expiry without replacing the campus query, and supports legacy feeds', async () => {
  const now = Date.now()
  const at = offset => new Date(now + offset).toISOString()
  const row = (id, offset, overrides = {}) => ({
    id,
    type: 'dynamic',
    content: id,
    authorId: 'me',
    createdAt: at(offset),
    likedBy: [],
    favoritedBy: [],
    ...overrides,
  })
  const posts = [
    row('ended', -1, { type: 'activity', status: 'ended' }),
    row('archived', -2, { feedMeta: { archivedAt: at(-1) } }),
    row('expired', -3, { type: 'activity', status: 'upcoming', feedMeta: { expiresAt: at(-1) } }),
    row('soon', -4, { type: 'activity', status: 'upcoming', feedMeta: { expiresAt: at(60_000) } }),
    row('ordinary', -5),
    row('older', -6),
    row('pin', -7, { feedMeta: { pinnedAt: at(-1) } }),
  ]
  for (const enabled of [true, false]) {
    storage()
    uni.setStorageSync(COMMUNITY_STORAGE_KEY, { version: 1, currentUserId: 'me', posts, comments: [] })
    const local = createLocalCommunityRepository(undefined, { now: () => now })
    const calls = []
    const repository = {
      ...local,
      feedV2Enabled: enabled,
      listFeedV2(query) {
        calls.push(['latest', query])
        return local.listFeedV2(query)
      },
      listPosts(query) {
        calls.push(['legacy', query])
        return local.listPosts(query)
      },
    }
    const { community } = stores(repository)
    await community.load({ type: 'activity' })
    const campus = community.getPostQuery({ type: 'activity' })
    const campusIds = campus.items.map(item => item.id)
    const cachedIds = community.posts.map(item => item.id)
    calls.length = 0
    globalThis.__campusTestHooks = {}
    const scope = effectScope()
    const home = scope.run(() => HomePage.setup({}, { expose: () => {} }))
    try {
      globalThis.__campusTestHooks.onShow()
      await tick()
      assert.equal(home.feed.value.error, '')
      assert.deepEqual(campus.items.map(item => item.id), campusIds)
      assert.deepEqual(community.posts.map(item => item.id), cachedIds)
      if (enabled) {
        assert.deepEqual(calls, [['latest', { view: 'latest', limit: 3 }]])
        assert.equal(home.recentPosts.value[0].pinned, true)
      }
      else {
        assert.deepEqual(calls, [['legacy', { limit: 3 }], ['legacy', { cursor: '3', limit: 17 }]])
      }
      assert.deepEqual(home.recentPosts.value.map(item => item.id), enabled ? ['pin', 'soon', 'ordinary'] : ['soon', 'ordinary', 'older'])
      home.now.value = new Date(at(60_000))
      assert.equal(home.recentPosts.value.some(item => item.id === 'soon'), false)
    }
    finally {
      globalThis.__campusTestHooks.onUnload()
      scope.stop()
    }
  }
})

test('shared post identifiers load on a fresh client without timetable or student setup', async () => {
  const { A, B } = await fixture()
  assert.equal((await B.listPosts()).items.length, 0)
  const post = await A.createPost({ type: 'dynamic', content: '隔离测试：公开生活分享' }, 'share')
  const shared = await B.getPost(post.id)
  assert.equal(shared.id, post.id)
  assert.equal(shared.content, post.content)
  assert.equal(shared.author.profileSource, 'self_reported')
  assert.equal(shared.author.role, undefined)
})

test('unfiltered chronological feed contains a new post despite a different prior category query', async () => {
  const { A, B } = await fixture()
  assert.deepEqual((await A.listPosts({ type: 'help' })).items, [])
  const post = await A.createPost({ type: 'dynamic', content: '隔离测试：从互助筛选发布日常' }, 'different-type')
  assert.deepEqual((await A.listPosts({ type: 'help' })).items, [])
  assert.equal((await B.listPosts()).items[0].id, post.id)
})

test('actual detail script re-confirms a valid older post across both list/detail completion orders', async () => {
  for (const order of ['list-first', 'detail-first']) {
    const { A, call } = await fixture()
    const post = await A.createPost({ type: 'help', content: `隔离测试：详情交错 ${order}` }, `race-${order}`)
    await A.createPost({ type: 'dynamic', content: '隔离测试：更新的首页内容' }, `newer-${order}`)
    const listGate = gate()
    const detailGate = gate()
    const repository = createCloudCommunityRepository(async (action, input) => {
      const result = await call('A', action, input)
      if (action === 'listPosts')
        return listGate.hold(result)
      if (action === 'getPost')
        return detailGate.hold(result)
      return result
    }, 'synthetic-memory-env')
    const { community } = stores(repository)
    const pendingList = community.load({ limit: 1 })
    await listGate.ready
    globalThis.__campusTestHooks = {}
    const scope = effectScope()
    const detail = scope.run(() => DetailPage.setup({}, { expose: () => {} }))
    globalThis.__campusTestHooks.onLoad({ id: post.id })
    globalThis.__campusTestHooks.onShow()
    await detailGate.ready
    if (order === 'list-first') {
      listGate.release()
      await pendingList
      detailGate.release()
    }
    else {
      detailGate.release()
      await tick()
      assert.equal(detail.post.value.id, post.id)
      listGate.release()
      await pendingList
    }
    for (let round = 0; round < 10 && (detail.detailLoading.value || !detail.post.value); round++) {
      await nextTick()
      await tick()
    }
    assert.equal(detail.unavailable.value, false)
    assert.equal(detail.detailError.value, '')
    assert.equal(detail.post.value.id, post.id)
    assert.equal(community.getPosts({ limit: 1 }).some(item => item.id === post.id), false, 'absence from first page does not mean deletion')
    globalThis.__campusTestHooks.onHide()
    scope.stop()
  }
})

test('a category refresh does not falsely turn a pending exact response into a missing comment', async () => {
  const { A, call } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：回应交错' }, 'comment-race')
  const comment = await A.createComment({ postId: post.id, content: '隔离测试：有效回应' }, 'comment-race-child')
  const delayed = gate()
  const repository = createCloudCommunityRepository(async (action, input) => {
    const response = await call('A', action, input)
    return action === 'getComment' ? delayed.hold(response) : response
  }, 'synthetic-memory-env')
  const { community } = stores(repository)
  const pending = community.loadComment(comment.id, post.id)
  await delayed.ready
  await community.load({ type: 'dynamic' })
  delayed.release()
  assert.equal((await pending).id, comment.id)
})

test('deleting a comment invalidates its pending exact body and older comment page without restoring text', async () => {
  const { A, call } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：迟到回应' }, 'deleted-comment')
  const comment = await A.createComment({ postId: post.id, content: '隔离测试：删除后不可恢复的原回应' }, 'deleted-comment-body')
  const exactGate = gate()
  const pageGate = gate()
  let delay = false
  const repository = createCloudCommunityRepository(async (action, input) => {
    const result = await call('A', action, input)
    if (delay && action === 'getComment')
      return exactGate.hold(result)
    if (delay && action === 'listComments')
      return pageGate.hold(result)
    return result
  }, 'synthetic-memory-env')
  const { community } = stores(repository)
  await community.loadPost(post.id)
  await community.loadComments(post.id)
  delay = true
  const exact = community.loadComment(comment.id, post.id)
  const page = community.loadComments(post.id)
  await Promise.all([exactGate.ready, pageGate.ready])
  await community.deleteComment(comment.id)
  assert.equal(community.getComments(post.id)[0].unavailable, true)
  exactGate.release()
  pageGate.release()
  const rechecked = await exact
  await page
  assert.equal(rechecked.unavailable, true)
  assert.notEqual(rechecked.content, comment.content)
  assert.equal(community.getComments(post.id)[0].unavailable, true)
  assert.notEqual(community.getComments(post.id)[0].content, comment.content)
  assert.equal(community.getPost(post.id).commentCount, 0)
})

test('an inactive detail target failure cannot overwrite the next successful page visit', async () => {
  const { A } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：切换详情页面' }, 'page-visit')
  const comment = await A.createComment({ postId: post.id, content: '隔离测试：目标回应' }, 'page-visit-comment')
  const delayed = gate()
  let first = true
  stores({ ...A, async getComment(id) {
    const result = await A.getComment(id)
    if (!first)
      return result
    first = false
    await delayed.hold(result)
    throw new Error('较早页面的定位请求失败')
  } })
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const detail = scope.run(() => DetailPage.setup({}, { expose: () => {} }))
  globalThis.__campusTestHooks.onLoad({ id: post.id, commentId: comment.id })
  globalThis.__campusTestHooks.onShow()
  await delayed.ready
  globalThis.__campusTestHooks.onHide()
  globalThis.__campusTestHooks.onShow()
  await tick()
  assert.equal(detail.post.value.id, post.id)
  assert.equal(detail.targetIssue.value, '')
  delayed.release()
  await tick()
  assert.equal(detail.targetIssue.value, '')
  assert.equal(detail.unavailable.value, false)
  globalThis.__campusTestHooks.onHide()
  scope.stop()
})

test('post cache publication cannot cross an invalidation queued just after read certification', async () => {
  const { A } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：微任务中的详情失效' }, 'post-publication-gap')
  let release
  let started
  const ready = new Promise(resolve => started = resolve)
  const response = new Promise(resolve => release = resolve)
  const { community } = stores({ ...A, getPost() {
    started()
    return response
  } })
  const pending = community.loadPost(post.id)
  await ready
  // This observer runs after confirmedRead's continuation, before its caller.
  response.then(() => community.forgetPost(post.id))
  release(post)
  assert.equal((await pending).id, post.id)
  assert.equal(community.getPost(post.id), undefined, 'invalidation must remain authoritative after the accepted read')
})

test('comment cache publication cannot cross the same certification microtask boundary', async () => {
  const { A } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：微任务中的评论失效' }, 'comment-publication-gap')
  const comment = await A.createComment({ postId: post.id, content: '隔离测试：即将失效的回应' }, 'comment-publication-gap-child')
  let release
  let started
  const ready = new Promise(resolve => started = resolve)
  const response = new Promise(resolve => release = resolve)
  const { community } = stores({ ...A, getComment() {
    started()
    return response
  } })
  const pending = community.loadComment(comment.id, post.id)
  await ready
  // The bundle reader adds one continuation before confirmedRead certifies it.
  response.then(() => queueMicrotask(() => community.forgetPost(post.id)))
  release(comment)
  assert.equal((await pending).id, comment.id)
  assert.deepEqual(community.getComments(post.id), [], 'an invalidated comment must not be restored by the awaiting caller')
  assert.deepEqual(community.getCommentQuery(post.id).items, [])
})

test('certified hidden errors invalidate synchronously without removing a later public response', async () => {
  const { A } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：失效后新的公开响应' }, 'error-publication-gap')
  let reject
  let started
  const ready = new Promise(resolve => started = resolve)
  const response = new Promise((_, fail) => reject = fail)
  const { community } = stores({ ...A, getPost() {
    started()
    return response
  } })
  const pending = community.loadPost(post.id)
  await ready
  response.catch(() => community.setPublishedPost(post))
  reject(new CommunityApiError('POST_HIDDEN', '隔离测试：此前不可见'))
  await assert.rejects(pending, { code: 'POST_HIDDEN' })
  assert.equal(community.getPost(post.id).id, post.id, 'the older error must not invalidate a subsequent cache publication')
})

test('continuously superseded reads stop after three attempts and publish no result', async () => {
  let generation = 0
  let attempts = 0
  const accepted = []
  await assert.rejects(confirmedRead(() => generation, async () => {
    attempts++
    generation++
    return attempts === 2 ? undefined : { id: 'isolated-obsolete' }
  }, value => accepted.push(value)), { code: 'REQUEST_SUPERSEDED' })
  assert.equal(attempts, 3)
  assert.deepEqual(accepted, [])
})

test('same author old Cloud form conflicts and the actual composer retains input until an explicit review', async () => {
  const { A, call } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：最初正文' }, 'old-form')
  const secondClient = createCloudCommunityRepository((action, input) => call('A', action, input), 'synthetic-memory-env')
  await secondClient.initialize()
  const openedB = await secondClient.getPost(post.id)
  const { community } = stores(A)
  await community.initialize()
  const scope = effectScope()
  const composer = scope.run(() => Composer.setup({ postId: post.id, initialPost: post, availableContexts: [], contextSelectable: false }, { expose: () => {}, emit: () => {} }))
  composer.form.content = '隔离测试：A未保存的输入'
  const updatedB = await secondClient.updatePost(post.id, { type: 'help', content: '隔离测试：B已保存的新正文' }, openedB.editRevision)
  await composer.save()
  assert.equal(composer.editConflict.value, true)
  assert.equal(composer.form.content, '隔离测试：A未保存的输入')
  assert.equal(composer.expectedRevision.value, post.editRevision)
  assert.equal((await A.getPost(post.id)).content, updatedB.content)
  await composer.readCurrentForReview()
  assert.equal(composer.reviewedPost.value.editRevision, updatedB.editRevision)
  assert.equal(composer.expectedRevision.value, post.editRevision, 'reading alone must not adopt a new save version')
  await composer.confirmReviewedVersion()
  assert.equal(composer.form.content, '隔离测试：A未保存的输入')
  assert.equal(composer.expectedRevision.value, updatedB.editRevision)
  assert.equal(composer.editConflict.value, false)
  scope.stop()
})

test('returning author receives exact response identifiers beyond the first comment page', async () => {
  const { A, B } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：寻求文字建议' }, 'response-post')
  let newest
  for (let index = 0; index < 23; index++)
    newest = await B.createComment({ postId: post.id, content: `隔离回应 ${index}` }, `response-${index}`)
  assert.equal((await A.listComments(post.id)).items.length, 20)
  const inbox = await A.listNotifications()
  assert.equal(inbox.unreadCount, 23)
  assert.equal(inbox.items[0].commentId, newest.id)
  assert.equal(inbox.items[0].postId, post.id)
  const exact = await A.getComment(inbox.items[0].commentId)
  assert.equal(exact.id, newest.id)
  assert.equal(exact.content, '隔离回应 22')
  assert.equal(exact.postId, post.id)
  assert.equal((await B.listNotifications()).items.length, 0)
})

test('owner can update old open content without reordering creation time; other users cannot', async () => {
  const { A, B, advance, db } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：原需求' }, 'edit-old')
  advance(3 * 86400000)
  await assert.rejects(B.updatePost(post.id, { type: 'help', content: '越权改动' }, post.editRevision), { code: 'FORBIDDEN' })
  const updated = await A.updatePost(post.id, { type: 'help', content: '隔离测试：补充说明' }, post.editRevision)
  assert.equal(updated.createdAt, post.createdAt)
  assert.ok(Date.parse(updated.editedAt) > Date.parse(post.createdAt))
  assert.equal((await B.getPost(post.id)).content, updated.content)
  const saved = await db.get('posts', post.id)
  assert.equal(saved.editHistory.at(-1).previous.content, post.content)
  assert.equal(saved.editHistory.at(-1).kind, 'edit')
  assert.equal('editHistory' in updated, false, 'private change records must not enter the public DTO')
})

test('help distinguishes resolved from closed and supports recovery while daily sharing has no progress flow', async () => {
  const { A, B } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：互助需求' }, 'status-help')
  assert.equal((await A.setPostStatus(post.id, 'resolved')).status, 'resolved')
  assert.equal((await B.getPost(post.id)).status, 'resolved')
  assert.equal((await A.setPostStatus(post.id, 'closed')).status, 'closed')
  assert.equal((await A.setPostStatus(post.id, 'pending')).status, 'pending')
  await assert.rejects(B.setPostStatus(post.id, 'closed'), { code: 'FORBIDDEN' })
  const daily = await A.createPost({ type: 'dynamic', content: '隔离测试：生活分享' }, 'daily-no-status')
  await assert.rejects(A.setPostStatus(daily.id, 'resolved'), { code: 'INVALID_INPUT' })
})

test('hidden and deleted parents redact both notification summaries and forbid exact child lookups', async () => {
  const { A, B, call } = await fixture()
  for (const state of ['hidden', 'deleted']) {
    const post = await A.createPost({ type: 'help', content: `隔离测试：${state} 前的正文` }, `parent-${state}`)
    const comment = await B.createComment({ postId: post.id, content: `隔离测试：${state} 前的回应` }, `child-${state}`)
    if (state === 'hidden')
      success(await call('maintainer', 'moderateContent', { targetType: 'post', targetId: post.id, visibility: 'hidden' }))
    else
      await A.deletePost(post.id)
    const code = state === 'hidden' ? 'POST_HIDDEN' : 'POST_DELETED'
    await assert.rejects(B.getPost(post.id), { code })
    assert.equal((await B.listPosts()).items.some(item => item.id === post.id), false)
    failure(await call('B', 'getComment', { commentId: comment.id }), code)
    failure(await call('B', 'reportContent', { targetType: 'comment', targetId: comment.id, reason: 'privacy' }), 'NOT_FOUND')
    const notice = (await A.listNotifications()).items.find(item => item.postId === post.id)
    assert.equal(notice.targetUnavailable, true)
    assert.equal(notice.content.includes('前的回应'), false)
    assert.equal(notice.postPreview.includes('前的正文'), false)
    failure(await call('A', 'createPost', { category: 'help', content: post.content, clientRequestId: `parent-${state}` }), code)
    failure(await call('B', 'createComment', { postId: post.id, content: comment.content, clientRequestId: `child-${state}` }), code)
  }
})

test('deleted content remains terminal across owner status, edit and administrator moderation', async () => {
  const { A, call } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：删除终态' }, 'terminal')
  await A.deletePost(post.id)
  failure(await call('A', 'updatePost', { postId: post.id, category: 'help', content: '不能复活', expectedRevision: post.editRevision }), 'NOT_FOUND')
  failure(await call('A', 'setPostStatus', { postId: post.id, status: 'pending' }), 'NOT_FOUND')
  failure(await call('maintainer', 'moderateContent', { targetType: 'post', targetId: post.id, visibility: 'active' }), 'CONFLICT')
  assert.equal((await A.listPosts()).items.length, 0)
})

test('published material share, full list and correction return the same current stable record', async () => {
  const { call } = await fixture()
  assert.equal(success(await call('A', 'listMaterials')).items.length, 0)
  const original = success(await call('maintainer', 'saveMaterial', materialInput('material-share')))
  const shared = success(await call('B', 'getMaterial', { materialId: original.id }))
  assert.equal(shared.state, 'published')
  assert.equal(shared.material.id, original.id)
  const changed = success(await call('maintainer', 'saveMaterial', {
    ...materialInput('material-correction', '隔离测试：资料已更正'),
    materialId: original.id,
    expectedRevision: original.revision,
  }))
  const list = success(await call('A', 'listMaterials')).items[0]
  const detail = success(await call('B', 'getMaterial', { materialId: original.id })).material
  assert.deepEqual(list, detail)
  assert.equal(changed.id, original.id)
  assert.equal(changed.createdAt, original.createdAt)
  assert.equal(detail.content.verifiedAt, '2026-10-07', 'editing must not silently change verification date')
  assert.equal(detail.content.summary, '隔离测试：资料已更正')
  failure(await call('A', 'saveMaterial', { ...materialInput('forged-admin'), role: 'admin', materialId: original.id, expectedRevision: changed.revision }), 'FORBIDDEN')
})

test('withdrawn material has no public body and replay of an older save cannot restore it', async () => {
  const { call, db } = await fixture()
  const save = materialInput('material-withdraw')
  const original = success(await call('maintainer', 'saveMaterial', save))
  const withdrawn = success(await call('maintainer', 'withdrawMaterial', { materialId: original.id, expectedRevision: original.revision, clientRequestId: 'withdraw' }))
  const shared = success(await call('B', 'getMaterial', { materialId: original.id }))
  assert.deepEqual(shared, { state: 'withdrawn' })
  assert.equal(success(await call('A', 'listMaterials')).items.length, 0)
  const replay = success(await call('maintainer', 'saveMaterial', save))
  assert.equal(replay.state, 'withdrawn')
  assert.equal(replay.revision, withdrawn.revision)
  assert.equal(success(await call('A', 'listMaterials')).items.length, 0)
  assert.equal(db.collections.get('materialAudit').size, 2, 'retry must not create another mutation or audit')
})

test('private material feedback remains visible only to its submitter and a maintainer with a recorded outcome', async () => {
  const { call, users, db } = await fixture()
  const material = success(await call('maintainer', 'saveMaterial', materialInput('feedback-material')))
  const input = { materialId: material.id, content: '隔离测试：发现资料需要核对', clientRequestId: 'feedback' }
  const feedback = success(await call('A', 'submitMaterialFeedback', input))
  assert.equal(success(await call('A', 'submitMaterialFeedback', input)).id, feedback.id)
  assert.equal(db.collections.get('materialFeedback').size, 1)
  assert.equal(success(await call('B', 'listMyMaterialFeedback', { submitterUserId: users.A.publicUserId })).items.length, 0)
  failure(await call('B', 'listMaterialFeedback', { role: 'admin' }), 'FORBIDDEN')
  failure(await call('B', 'resolveMaterialFeedback', { feedbackId: feedback.id, result: '越权处理', expectedRevision: 1, clientRequestId: 'illegal-result' }), 'FORBIDDEN')
  const managed = success(await call('maintainer', 'listMaterialFeedback')).items[0]
  assert.equal(managed.materialId, material.id)
  assert.equal(managed.content, input.content)
  const result = success(await call('maintainer', 'resolveMaterialFeedback', { feedbackId: feedback.id, result: '隔离测试：已核对并说明结果', expectedRevision: managed.revision, clientRequestId: 'feedback-result' }))
  assert.equal(result.status, 'resolved')
  assert.equal(success(await call('A', 'listMyMaterialFeedback')).items[0].result, result.result)
  assert.equal(success(await call('B', 'listMyMaterialFeedback')).items.length, 0)
  for (const field of ['submitterUserId', 'resolverUserId', 'openid', '_id'])
    assert.equal(JSON.stringify(result).includes(`\"${field}\"`), false)
})

test('restored categories preserve readable historical activities and their cancellation/update path', async () => {
  const { call, A, B, db } = await fixture()
  const before = db.collections.get('posts')?.size || 0
  for (const category of ['activity', 'lost-found', 'task'])
    assert.equal(success(await call('A', 'createPost', { category, content: '隔离测试：恢复发布', clientRequestId: `restored-${category}` })).category, category)
  assert.equal(db.collections.get('posts')?.size || 0, before + 3)
  const original = await A.createPost({ type: 'dynamic', content: '隔离测试：用于历史记录fixture' }, 'history')
  const saved = await db.get('posts', original.id)
  await db.set('posts', original.id, { ...saved, category: 'activity', progressStatus: 'upcoming', eventTime: '历史自由文本：今晚', location: '隔离测试地点' })
  const historical = await B.getPost(original.id)
  assert.equal(historical.type, 'activity')
  assert.equal(historical.eventTime, '历史自由文本：今晚')
  assert.equal((await A.setPostStatus(original.id, 'cancelled')).status, 'cancelled')
  const corrected = await A.updatePost(original.id, { type: 'activity', content: '隔离测试：历史活动已取消，说明更正', eventTime: historical.eventTime, location: historical.location }, historical.editRevision)
  assert.equal(corrected.status, 'cancelled')
  assert.equal((await B.getPost(original.id)).content, corrected.content)
  assert.equal(corrected.createdAt, original.createdAt)
})

test('community refresh removes a hidden post from other entry points and its cached comments', async () => {
  const { A, call } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：多入口缓存' }, 'cache-post')
  await A.createComment({ postId: post.id, content: '隔离测试：缓存回应' }, 'cache-comment')
  const { community } = stores(A)
  await community.load({ type: 'help' })
  await community.loadComments(post.id)
  assert.equal(community.getPost(post.id).id, post.id)
  assert.equal(community.getComments(post.id).length, 1)
  success(await call('maintainer', 'moderateContent', { targetType: 'post', targetId: post.id, visibility: 'hidden' }))
  await community.load()
  assert.equal(community.getPost(post.id), undefined)
  assert.equal(community.getPosts({ type: 'help' }).length, 0)
  assert.equal(community.getComments(post.id).length, 0)
})

test('hidden notification invalidates an older in-flight post detail instead of resurrecting its body', async () => {
  const { A, B, call } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：延迟详情不能复活' }, 'delayed-post')
  await B.createComment({ postId: post.id, content: '隔离测试：生成作者通知' }, 'delayed-notice')
  const delayed = gate()
  const repository = createCloudCommunityRepository(async (action, input) => {
    const response = await call('A', action, input)
    return action === 'getPost' ? delayed.hold(response) : response
  }, 'synthetic-memory-env')
  await repository.initialize()
  const { community, messages } = stores(repository)
  const pending = community.loadPost(post.id)
  await delayed.ready
  success(await call('maintainer', 'moderateContent', { targetType: 'post', targetId: post.id, visibility: 'hidden' }))
  await messages.refreshOnResume()
  delayed.release()
  await assert.rejects(pending, { code: 'POST_HIDDEN' })
  assert.equal(messages.notifications[0].targetUnavailable, true)
  assert.equal(community.getPost(post.id), undefined)
  assert.equal(community.posts.length, 0)
})

test('an older in-flight feed cannot restore a deleted post after notification refresh', async () => {
  const { A, B, call } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：延迟列表不能复活' }, 'delayed-feed')
  await B.createComment({ postId: post.id, content: '隔离测试：作者通知' }, 'delayed-feed-comment')
  const delayed = gate()
  const repository = createCloudCommunityRepository(async (action, input) => {
    const response = await call('A', action, input)
    return action === 'listPosts' ? delayed.hold(response) : response
  }, 'synthetic-memory-env')
  await repository.initialize()
  const { community, messages } = stores(repository)
  const pending = community.load()
  await delayed.ready
  await A.deletePost(post.id)
  await messages.refreshOnResume()
  delayed.release()
  await pending
  assert.equal(community.getPost(post.id), undefined)
  assert.equal(community.getPosts().length, 0)
  assert.equal(community.getPostQuery().loading, false)
})

test('a first in-flight detail cannot restore a hidden record after a successful empty public refresh', async () => {
  const { A, call } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：首次详情与空列表竞态' }, 'uncached-detail')
  const delayed = gate()
  const repository = createCloudCommunityRepository(async (action, input) => {
    const response = await call('B', action, input)
    return action === 'getPost' ? delayed.hold(response) : response
  }, 'synthetic-memory-env')
  await repository.initialize()
  const { community } = stores(repository)
  const pending = community.loadPost(post.id)
  await delayed.ready
  success(await call('maintainer', 'moderateContent', { targetType: 'post', targetId: post.id, visibility: 'hidden' }))
  await community.load()
  assert.equal(community.posts.length, 0)
  delayed.release()
  await assert.rejects(pending, { code: 'POST_HIDDEN' })
  assert.equal(community.getPost(post.id), undefined)
  assert.equal(community.posts.length, 0)
})

test('forgotten parent invalidates pending exact comment and favorites responses', async () => {
  const { A, B, call } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：回应与收藏缓存' }, 'pending-children')
  const child = await B.createComment({ postId: post.id, content: '隔离测试：延迟精确回应' }, 'pending-child')
  const commentGate = gate()
  const favoriteGate = gate()
  let delayFavorites = false
  const repository = createCloudCommunityRepository(async (action, input) => {
    const response = await call('A', action, input)
    if (action === 'getComment')
      return commentGate.hold(response)
    if (action === 'getPost' && delayFavorites)
      return favoriteGate.hold(response)
    return response
  }, 'synthetic-memory-env')
  await repository.initialize()
  await repository.getPost(post.id)
  await repository.toggleInteraction(post.id, 'favoritedBy')
  const { community } = stores(repository)
  const pendingComment = community.loadComment(child.id, post.id)
  delayFavorites = true
  const pendingFavorites = community.loadFavorites()
  await Promise.all([commentGate.ready, favoriteGate.ready])
  await A.deletePost(post.id)
  community.forgetPost(post.id)
  commentGate.release()
  favoriteGate.release()
  await Promise.all([assert.rejects(pendingComment, { code: 'POST_DELETED' }), pendingFavorites])
  assert.equal(community.getComments(post.id).length, 0)
  assert.equal(community.comments.length, 0)
  assert.equal(community.favorites.items.length, 0)
  assert.equal(community.getPost(post.id), undefined)
})

test('notification refresh failure retains prior inbox and signals failure instead of zero new responses', async () => {
  const { A, B, call, badges } = await fixture()
  const post = await A.createPost({ type: 'help', content: '隔离测试：消息故障' }, 'notification-error')
  await B.createComment({ postId: post.id, content: '隔离测试：已有回应' }, 'notification-error-comment')
  let offline = false
  const repository = createCloudCommunityRepository((action, input) => {
    if (offline && action === 'listNotifications')
      throw new Error('隔离测试网络不可用')
    return call('A', action, input)
  }, 'synthetic-memory-env')
  await repository.initialize()
  const { messages } = stores(repository)
  await messages.refreshOnResume()
  assert.equal(messages.unreadCount, 1)
  assert.deepEqual(badges.at(-1), { index: 4, visible: true })
  offline = true
  await assert.rejects(messages.refreshOnResume(), /网络不可用/)
  assert.equal(messages.unreadCount, 1)
  assert.equal(messages.notifications.length, 1)
  assert.match(messages.storageIssue, /网络不可用/)
  assert.deepEqual(badges.at(-1), { index: 4, visible: true })
})

test('home reads just published affairs and refreshes followed, withdrawn and expired notices independently of the directory', async (t) => {
  const { A, call, advance } = await fixture()
  async function notice(id, deadline) {
    const input = {
      kind: 'affair',
      clientRequestId: id,
      applicableTo: '测试同学',
      content: { title: id, category: 'procedure', summary: '隔离样本', source: '模拟通知', verifiedAt: '2026-10-07', deadline },
    }
    return success(await call('maintainer', 'saveMaterial', input))
  }
  const earlier = await notice('home-earlier', '2026-10-10')
  const followed = await notice('home-followed', '2026-10-12')
  for (let index = 0; index < 51; index++) {
    advance(60001)
    success(await call('maintainer', 'saveMaterial', materialInput(`home-service-${index}`)))
  }
  const reads = []
  let ignoreKind = false
  let held
  const repository = createCloudMaterialsRepository(async (action, input) => {
    reads.push([input.kind, Boolean(input.cursor)])
    const response = await call('A', action, ignoreKind ? { ...input, kind: undefined } : input)
    const wait = held
    held = undefined
    return wait ? wait.hold(response) : response
  })
  const { community, materials } = stores(A, repository)
  await community.initialize()
  const props = reactive({ refreshTick: 1, nowMs: Date.parse('2026-10-08T12:00:00+08:00') })
  const scope = effectScope()
  t.after(() => scope.stop())
  const view = scope.run(() => RecentAffairs.setup(props, { expose() {} }))
  await tick()
  assert.equal(view.next.value.id, earlier.id)
  assert.deepEqual(reads, [['affair', false]], '51 unrelated services add zero pages to the home request')
  assert.equal(materials.loaded, false, 'the affair subset cannot mark the full directory as loaded')
  await view.follows.toggle(followed)
  assert.equal(view.next.value.id, followed.id)

  ignoreKind = true
  props.refreshTick++
  await tick()
  assert.equal(view.next.value.id, followed.id, 'older unfiltered responses are followed through their last page')
  assert.deepEqual(reads.slice(1), [['affair', false], ['affair', true]])
  ignoreKind = false
  const stale = held = gate()
  props.refreshTick++
  await stale.ready
  success(await call('maintainer', 'withdrawMaterial', { materialId: followed.id, expectedRevision: followed.revision, clientRequestId: 'home-withdraw' }))
  props.refreshTick++
  await tick()
  assert.equal(view.next.value.id, earlier.id)
  stale.release()
  await tick()
  assert.equal(view.next.value.id, earlier.id, 'a delayed refresh cannot restore a withdrawn affair')
  props.nowMs = Date.parse('2026-10-11T00:00:00+08:00')
  assert.equal(view.next.value, undefined, 'a card left open past its deadline is removed')
  assert.equal(reads.length, 5, 'advancing the display clock causes no network request')
})

test('material search fetches all published pages and fresh withdrawal replaces previous cached summaries', async () => {
  const { call, advance } = await fixture()
  for (let index = 0; index < 53; index++) {
    success(await call('maintainer', 'saveMaterial', { ...materialInput(`complete-${index}`), content: { ...materialInput('').content, name: `隔离测试资料 ${index}` } }))
    advance(60001)
  }
  const repository = createCloudMaterialsRepository((action, input) => call('A', action, input))
  assert.equal((await repository.listPublished()).items.length, 50)
  const complete = await allMaterialPages(cursor => repository.listPublished(cursor))
  assert.equal(complete.length, 53)
  assert.equal(new Set(complete.map(item => item.id)).size, 53)
  const { materials } = stores(undefined, repository)
  await materials.refresh()
  assert.equal(materials.items.length, 53)
  const old = complete[0]
  success(await call('maintainer', 'withdrawMaterial', { materialId: old.id, expectedRevision: old.revision, clientRequestId: 'withdraw-complete' }))
  await materials.refresh()
  assert.equal(materials.items.length, 52)
  assert.equal(materials.items.some(item => item.id === old.id), false)
  assert.deepEqual(await materials.detail(old.id), { state: 'withdrawn' })
})

test('material refresh failures clear old operational facts and do not claim a genuine empty directory', async () => {
  const { call } = await fixture()
  success(await call('maintainer', 'saveMaterial', materialInput('offline-material')))
  let offline = false
  const repository = createCloudMaterialsRepository((action, input) => {
    if (offline)
      throw new Error('隔离测试离线，最新状态未确认')
    return call('A', action, input)
  })
  const { materials } = stores(undefined, repository)
  await materials.refresh()
  assert.equal(materials.services.length, 1)
  offline = true
  await assert.rejects(materials.refresh(), /最新状态未确认/)
  assert.equal(materials.services.length, 0)
  assert.equal(materials.loaded, false)
  assert.match(materials.error, /最新状态未确认/)
})

test('favorites omit current hidden and deleted objects but propagate plain and structured network failures', async () => {
  const { A, B, call } = await fixture()
  const posts = []
  for (const state of ['active', 'hidden', 'deleted']) {
    const post = await A.createPost({ type: 'dynamic', content: `隔离测试：收藏 ${state}` }, `favorite-${state}`)
    posts.push(post)
    await B.getPost(post.id)
    await B.toggleInteraction(post.id, 'favoritedBy')
  }
  success(await call('maintainer', 'moderateContent', { targetType: 'post', targetId: posts[1].id, visibility: 'hidden' }))
  await A.deletePost(posts[2].id)
  const result = await resolveFavoritePosts(B.favoriteIds(), id => B.getPost(id))
  assert.deepEqual(result.items.map(item => item.id), [posts[0].id])
  assert.equal(result.unavailableCount, 2)
  for (const error of [new Error('隔离测试网络不可用'), new CommunityApiError('NETWORK_ERROR', '隔离测试网络不可用')]) {
    const offline = createCloudCommunityRepository((action, input) => {
      if (action === 'getPost')
        throw error
      return call('B', action, input)
    }, 'synthetic-memory-env')
    await offline.initialize()
    await assert.rejects(resolveFavoritePosts(offline.favoriteIds(), id => offline.getPost(id)), value => value === error)
  }
})
