/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { computed, effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { createCloudMaterialsRepository } = await import('../src/repositories/materials/cloud.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useAcademicSession } = await import('../src/stores/academic-preview-session.ts')
const { saveWornSpark, shanghaiDay } = await import('../src/utils/spark-days.ts')
const { useMessagesStore } = await import('../src/stores/messages.ts')
const { useMaterialsStore } = await import('../src/stores/materials.ts')
const { TIMETABLE_STORAGE_KEY, useTimetableStore } = await import('../src/stores/timetable.ts')
const { emptySnapshot } = await import('../src/utils/timetable.ts')
const { replyDraftKey } = await import('../src/repositories/community/reply-draft.ts')
const { postDraftFingerprint, postDraftKey } = await import('../src/repositories/community/post-draft.ts')
const { reportDraftPrefix } = await import('../src/repositories/community/report-draft.ts')
const { default: ModerationPage } = await import('../src/pages/community/moderation.vue')
const { default: DetailPage } = await import('../src/pages/community/post-detail.vue')
const { default: PostCard } = await import('../src/components/CommunityPost.vue')
const { default: ReplyLine } = await import('../src/pages/community/post-reply-line.vue')
const { default: MessagesPage } = await import('../src/pages/messages.vue')
const { default: FeedbackPage } = await import('../src/pages/materials/feedback.vue')
const { default: ManageMaterialsPage } = await import('../src/pages/materials/manage.vue')
const { default: ServicePage } = await import('../src/pages/services/detail.vue')
const { default: CourseEditor } = await import('../src/pages/timetable/course-edit.vue')
const { default: ProfileEditor } = await import('../src/pages/profile/edit.vue')
const { default: ProfilePage } = await import('../src/pages/profile.vue')
const { default: ProfileContent } = await import('../src/pages/profile/content.vue')
const { default: AccountDataPage } = await import('../src/pages/profile/data.vue')
const { default: SparkPage } = await import('../src/pages/academic/spark.vue')
const { default: ExamsPage } = await import('../src/pages/academic/exams.vue')
const { default: GradesPage } = await import('../src/pages/academic/grades.vue')
const { default: CommunityComposer } = await import('../src/components/CommunityComposer.vue')
const { default: CampusPage } = await import('../src/pages/campus.vue')

// Every record/identity/storage value here is synthetic, in memory only.
function storage() {
  const records = new Map()
  const toasts = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    setTabBarBadge: () => {},
    removeTabBarBadge: () => {},
    showToast: value => toasts.push(value.title),
    showModal: input => input.success?.({ confirm: true }),
    navigateBack: () => {},
    pageScrollTo: () => {},
    getNetworkType: input => input.success?.({ networkType: 'wifi' }),
  }
  return { records, toasts }
}
function success(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}
function gate() {
  let release
  let entered
  const ready = new Promise(resolve => entered = resolve)
  const waiting = new Promise(resolve => release = resolve)
  return { ready, release, async hold(value) {
    entered()
    await waiting
    return value
  } }
}
async function fixture(moderation = { check: async () => 'pass' }) {
  const saved = storage()
  const db = memoryDb()
  let now = Date.UTC(2026, 9, 9)
  const api = createApi(db, { now: () => ++now, moderation })
  const call = (actor, action, input = {}) => api({ action, input }, `synthetic-consistency-${actor}`)
  const A = success(await call('A', 'activateMyCommunityAccount', { confirm: true }))
  const B = success(await call('B', 'activateMyCommunityAccount', { confirm: true }))
  return { ...saved, db, call, A, B, repo: transport => createCloudCommunityRepository(transport || ((action, input) => call('A', action, input)), 'synthetic-consistency-env') }
}
function stores(repository, materials) {
  setActivePinia(createPinia())
  globalThis.__campusTestCommunityRepository = repository
  globalThis.__campusTestMaterialsRepository = materials
  return { community: useCommunityStore(), messages: useMessagesStore(), materials: materials ? useMaterialsStore() : undefined }
}
function page(component, props = {}) {
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => component.setup(props, { expose: () => {}, emit: () => {} }))
  return { view, hooks: { ...globalThis.__campusTestHooks }, stop: () => scope.stop() }
}
test('the personal page restricts shared material maintenance to an active cloud administrator', (t) => {
  storage()
  const { community } = stores({ mode: 'cloud' })
  const profile = page(ProfilePage)
  t.after(profile.stop)
  community.currentUser = { id: 'synthetic-maintainer', displayName: 'Maintainer', role: 'admin' }
  assert.equal(profile.view.canManageMaterials.value, false)
  community.accountState = 'active'
  assert.equal(profile.view.canManageMaterials.value, true)
  community.currentUser = { ...community.currentUser, role: 'user' }
  assert.equal(profile.view.canManageMaterials.value, false)
  assert.equal(profile.view.showMaterialsWorkshop, false)
})
test('account data opens during the profile status read and completes its own visible work', async (t) => {
  storage()
  const pending = gate()
  let statuses = 0
  let pendingReads = 0
  let posts = 0
  const { community } = stores({
    mode: 'cloud',
    getOwnDataDeletionStatus: async () => {
      statuses++
      return pending.hold({ status: 'active' })
    },
    pendingContentDeletions: () => {
      pendingReads++
      return []
    },
    listPosts: async () => {
      posts++
      return { items: [], hasMore: false }
    },
  })
  community.loaded = true
  community.currentUser = { id: 'synthetic-profile', nickname: 'Synthetic' }
  community.accountState = 'active'
  const profile = page(ProfilePage)
  const data = page(AccountDataPage)
  t.after(profile.stop)
  t.after(data.stop)
  const leaving = profile.hooks.onShow()
  await pending.ready
  profile.hooks.onHide()
  data.hooks.onShow()
  pending.release()
  await leaving
  await tick()
  assert.equal(statuses, 1)
  assert.equal(pendingReads, 1)
  assert.equal(posts, 0)
})

test('data page first visit survives the initial identity hydration before its status receipt', async (t) => {
  storage()
  const pending = gate()
  let pendingReads = 0
  const { community } = stores({
    mode: 'cloud',
    getOwnDataDeletionStatus: () => pending.hold({ status: 'active' }),
    initialize: async () => ({ id: 'synthetic-cloud-identity', nickname: 'Synthetic' }),
    pendingContentDeletions: () => {
      pendingReads++
      return []
    },
  })
  const data = page(AccountDataPage)
  t.after(data.stop)
  data.hooks.onShow()
  await pending.ready
  await community.initialize()
  pending.release()
  await tick()
  assert.equal(pendingReads, 1)
})

test('an old pending-deletion read cannot clear a replacement account during initialization', async () => {
  storage()
  const pending = gate()
  const { community } = stores({
    mode: 'cloud',
    initialize: () => pending.hold({ id: 'synthetic-old', nickname: 'Old' }),
    pendingContentDeletions: () => [{ kind: 'post', id: 'synthetic-old-post' }],
  })
  const reading = community.loadPendingContentDeletions()
  await pending.ready
  community.accountRevision++
  community.currentUser = { id: 'synthetic-new', nickname: 'New' }
  community.accountState = 'active'
  community.loaded = true
  pending.release()
  await reading
  assert.equal(community.currentUser.id, 'synthetic-new')
  assert.equal(community.accountState, 'active')
  assert.deepEqual(community.pendingContentDeletes, [])
  assert.equal(community.ownDataError, '')
})

test('favorites retain order and remain pageable after a hidden first page and a failed continuation', async () => {
  storage()
  const ids = Array.from({ length: 30 }, (_, index) => `synthetic-favorite-${index}`)
  const reads = []
  let active = 0
  let peak = 0
  let failNext = true
  const { community } = stores({
    mode: 'cloud',
    favoriteIds: () => ids,
    getPost: async (id) => {
      reads.push(id)
      active++
      peak = Math.max(active, peak)
      await tick()
      active--
      if (id === ids[12] && failNext)
        throw new Error('synthetic network failure')
      if (ids.indexOf(id) < 12)
        return undefined
      return { id, createdAt: '2026-11-09T00:00:00Z' }
    },
  })
  community.loaded = true
  community.accountState = 'active'
  community.currentUser = { id: 'synthetic-profile', nickname: 'Synthetic' }
  await community.loadFavorites()
  assert.deepEqual(reads, ids.slice(0, 12))
  assert.deepEqual(community.favorites.items, [])
  assert.equal(community.favorites.hasMore, true)
  assert.equal(community.favorites.unavailableCount, 12)
  assert.equal(peak, 4)
  await assert.rejects(community.loadMoreFavorites(), /synthetic network failure/)
  assert.ok(community.favorites.loadMoreError)
  assert.equal(community.favorites.hasMore, true)
  await tick()
  failNext = false
  await community.loadMoreFavorites()
  assert.deepEqual(community.favorites.items.map(post => post.id), ids.slice(12, 24))
  await community.loadFavorites(true)
  assert.deepEqual(community.favorites.items.map(post => post.id), ids.slice(12, 24))
  await community.loadMoreFavorites()
  assert.deepEqual(community.favorites.items.map(post => post.id), ids.slice(12))
  assert.equal(community.favorites.unavailableCount, 12)
  assert.equal(community.favorites.hasMore, false)
})

test('个人页仅在本机首届体验身份佩戴后展示称号，摘下、解绑和切换云账号均隐藏', async () => {
  const { records } = storage()
  uni.getStorageInfoSync = () => ({ keys: [...records.keys()] })
  const today = shanghaiDay(Date.now())
  records.set('nanyue:academic:local-demo:spark:v1', Array.from({ length: 30 }, (_, i) => today - 29 + i))
  stores(createLocalCommunityRepository())
  const session = useAcademicSession()
  const profile = page(ProfilePage)
  session.bindDemo()
  await profile.hooks.onShow()
  assert.equal(profile.view.wearingTitle.value, false)
  saveWornSpark(uni, true, today, 'first')
  await profile.hooks.onShow()
  assert.equal(profile.view.wearingTitle.value, true)
  saveWornSpark(uni, false, today, 'first')
  await profile.hooks.onShow()
  assert.equal(profile.view.wearingTitle.value, false)
  saveWornSpark(uni, true, today, 'first')
  session.unbindDemo()
  await profile.hooks.onShow()
  assert.equal(profile.view.wearingTitle.value, false)
  profile.stop()

  const cloud = await fixture()
  for (const [key, value] of records) {
    if (key.startsWith('nanyue:academic:local-demo:'))
      cloud.records.set(key, value)
  }
  uni.getStorageInfoSync = () => ({ keys: [...cloud.records.keys()] })
  stores(cloud.repo())
  useAcademicSession().bindDemo()
  const cloudProfile = page(ProfilePage)
  await cloudProfile.hooks.onShow()
  assert.equal(cloudProfile.view.wearingTitle.value, false)
  cloudProfile.stop()
})

test('同班演示学生切换和解绑，考试、成绩、点火及佩戴都只属于本人', async (context) => {
  const { view, today, records, key } = sparkPage(context)
  const session = useAcademicSession()
  const exams = page(ExamsPage)
  const grades = page(GradesPage)
  context.after(exams.stop)
  context.after(grades.stop)
  view.checkIn()
  view.toggleWear()
  grades.view.visible.value = true
  assert.equal(view.worn.value, true)
  assert.ok(exams.view.timeline.value.length && grades.view.rows.value.length)

  session.bindDemo('b')
  await tick()
  assert.deepEqual(exams.view.timeline.value, [])
  assert.deepEqual(grades.view.rows.value, [])
  assert.equal(grades.view.visible.value, false)
  assert.equal(view.stats.value.total, 0)
  assert.equal(view.worn.value, false)
  view.checkIn()
  session.unbindDemo()
  await tick()
  assert.equal(view.stats.value.total, 1)
  assert.deepEqual(exams.view.timeline.value, [])
  session.bindDemo('a')
  await tick()
  assert.equal(view.stats.value.total, 30)
  assert.equal(records.get(key).at(-1), today)
  assert.equal(view.worn.value, true)
  assert.ok(grades.view.rows.value.length)
})

test('post and reply rows use the supplied author while older records still consult the user directory', (t) => {
  storage()
  const { community } = stores(createLocalCommunityRepository())
  const getUser = t.mock.method(community, 'getUser', id => ({ id, nickname: `同学${id}` }))
  function renderRows(authorId, author) {
    const post = page(PostCard, { post: { authorId, author } })
    const reply = page(ReplyLine, { comment: { authorId, author } })
    assert.equal(post.view.author.value.nickname, `同学${authorId}`)
    assert.equal(reply.view.nickname.value, `同学${authorId}`)
    post.stop()
    reply.stop()
  }
  for (let index = 0; index < 20; index++)
    renderRows(String(index), { id: String(index), nickname: `同学${index}` })
  assert.equal(getUser.mock.callCount(), 0)
  renderRows('历史记录')
  assert.equal(getUser.mock.callCount(), 2)
})

test('ten reply input events synchronously persist ten drafts', async (t) => {
  storage()
  const repo = createLocalCommunityRepository()
  await repo.initialize()
  const post = await repo.createPost({ type: 'help', content: '合成帖子：输入保存' }, 'synthetic-typing-post')
  const { community } = stores(repo)
  const current = page(DetailPage)
  t.after(() => {
    current.hooks.onHide()
    current.stop()
  })
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await tick()
  const key = replyDraftKey('local', community.currentUser.id, post.id)
  const write = uni.setStorageSync
  let writes = 0
  uni.setStorageSync = (id, value) => {
    if (id === key)
      writes++
    write(id, value)
  }
  for (let index = 1; index <= 10; index++) {
    current.view.draft.value = '字'.repeat(index)
    current.view.changeDraft()
    assert.equal(uni.getStorageSync(key).content, current.view.draft.value)
  }
  assert.equal(writes, 10)
})

function sparkPage(context) {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 10, 25, 4) })
  const today = shanghaiDay(Date.now())
  const key = 'nanyue:academic:local-demo:spark:v1'
  const { records } = storage()
  records.set(key, Array.from({ length: 29 }, (_, i) => today - 29 + i))
  uni.getStorageInfoSync = () => ({ keys: [...records.keys()] })
  stores(createLocalCommunityRepository())
  useAcademicSession().bindDemo()
  const screen = page(SparkPage)
  screen.hooks.onShow()
  context.after(() => {
    screen.hooks.onUnload()
    screen.stop()
  })
  return { records, key, today, view: screen.view, hooks: screen.hooks }
}

test('第 30 天保存成功后续火并授予称号，连点不会延长动效，重开只显示已签到', (context) => {
  const { view, hooks, today } = sparkPage(context)
  assert.equal(view.renewing.value, false)
  view.checkIn()
  assert.equal(view.renewing.value, true)
  assert.equal(view.justEarned.value, true)
  assert.equal(view.stats.value.firstThirtyDay, today)
  assert.equal(view.worn.value, false)
  context.mock.timers.tick(500)
  view.checkIn()
  context.mock.timers.tick(600)
  assert.equal(view.renewing.value, false)
  assert.equal(view.stats.value.total, 30)
  assert.equal(view.justEarned.value, true)
  hooks.onHide()
  hooks.onShow()
  assert.equal(view.renewing.value, false)
  assert.equal(view.justEarned.value, false)
  assert.equal(view.titleState.value, 'earned')
  assert.equal(view.stats.value.litToday, true)
})

test('落盘失败和另一页面先签到都不播放；次日成功后离开即停止', (context) => {
  const { records, key, view, hooks, today } = sparkPage(context)
  const savedWriter = uni.setStorageSync
  uni.setStorageSync = () => {
    throw new Error('本机存储已满')
  }
  view.checkIn()
  assert.equal(view.writeError.value, true)
  assert.equal(view.renewing.value, false)
  assert.equal(view.justEarned.value, false)
  assert.equal(view.stats.value.total, 29)

  uni.setStorageSync = savedWriter
  records.get(key).push(today)
  view.checkIn()
  assert.equal(view.renewing.value, false)
  assert.equal(view.justEarned.value, false)
  assert.equal(view.stats.value.litToday, true)
  assert.equal(view.titleState.value, 'earned')
  hooks.onHide()
  context.mock.timers.tick(86400000)
  hooks.onShow()
  view.checkIn()
  assert.equal(view.renewing.value, true)
  hooks.onHide()
  assert.equal(view.renewing.value, false)
  hooks.onShow()
  assert.equal(view.renewing.value, false)
  assert.equal(view.stats.value.total, 31)
})

test('店铺维护从仅店名草稿发布到学生目录，直发的回包丢失后重新进入也只新增一次', async () => {
  const f = await fixture()
  uni.getStorageInfoSync = () => ({ keys: [...f.records.keys()] })
  uni.removeStorageSync = key => f.records.delete(key)
  const admin = [...f.db.collections.get('users').values()].find(user => user.publicUserId === f.A.publicUserId)
  await f.db.set('users', admin._id, { ...admin, role: 'admin' })
  let loseReply = false
  const managed = createCloudMaterialsRepository(async (action, payload) => {
    const reply = await f.call('A', action, payload)
    if (action === 'saveMaterial' && reply.ok && loseReply) {
      loseReply = false
      throw new Error('模拟写入成功后断网')
    }
    return reply
  })
  const student = createCloudMaterialsRepository((action, payload) => f.call('B', action, payload))
  stores(f.repo(), managed)
  let editor = page(ManageMaterialsPage)
  await editor.view.refresh()
  assert.equal(editor.view.canManage.value, true)
  editor.view.form.title = '合成打印铺'
  editor.view.keepDraft()
  assert.equal(editor.view.drafts.value.length, 1)
  assert.equal((await student.listPublished()).items.length, 0)
  editor.stop()
  editor = page(ManageMaterialsPage)
  await editor.view.refresh()
  editor.view.restoreDraft(editor.view.drafts.value[0])
  assert.equal(editor.view.form.title, '合成打印铺')
  editor.view.form.categoryLabel = '打印装订'
  editor.view.form.source = '合成店主资料'
  editor.view.form.collectedAt = '2026-11-25'
  editor.view.sections.value = [{ title: '文件怎么交', text: '示例接收方式' }]
  await editor.view.save()
  const first = (await student.listPublished()).items
  assert.equal(first.length, 1, editor.view.actionMessage.value)
  assert.equal(first[0].content.categoryLabel, '打印装订')
  assert.equal(first[0].content.sections[0].title, '文件怎么交')
  assert.equal(editor.view.drafts.value.length, 0)
  editor.view.kind.value = 'nearby'
  editor.view.fresh()
  Object.assign(editor.view.form, { title: '合成修伞摊', source: '合成现场记录', verifiedAt: '2026-11-25' })
  loseReply = true
  await editor.view.save()
  assert.equal((await student.listPublished()).items.length, 2)
  editor.stop()
  editor = page(ManageMaterialsPage)
  await editor.view.refresh()
  assert.equal(editor.view.drafts.value.length, 1)
  editor.view.restoreDraft(editor.view.drafts.value[0])
  await editor.view.save()
  assert.equal(editor.view.drafts.value.length, 0)
  const published = await student.listPublished()
  assert.equal(published.items.length, 2)
  const shop = published.items.find(item => item.content.name === '合成修伞摊')
  assert.equal(shop.content.departurePoint, '')
  assert.equal(shop.content.summary, '')
  editor.stop()
})

test('新增回包丢失后再改草稿，找回原店不会覆盖期间由另一维护者写入的内容', async () => {
  const f = await fixture()
  uni.getStorageInfoSync = () => ({ keys: [...f.records.keys()] })
  uni.removeStorageSync = key => f.records.delete(key)
  for (const user of f.db.collections.get('users').values())
    await f.db.set('users', user._id, { ...user, role: 'admin' })
  let disconnected = true
  const admin = createCloudMaterialsRepository(async (action, input) => {
    const reply = await f.call('A', action, input)
    if (disconnected && action === 'saveMaterial' && reply.ok) {
      disconnected = false
      throw new Error('模拟响应丢失')
    }
    return reply
  })
  stores(f.repo(), admin)
  const other = createCloudMaterialsRepository((action, input) => f.call('B', action, input))
  let editor = page(ManageMaterialsPage)
  await editor.view.refresh()
  Object.assign(editor.view.form, { title: '合成复印铺', source: '合成记录', collectedAt: '2026-11-25' })
  await editor.view.save()
  const [added] = (await other.listManaged()).items
  assert.ok(added)
  await other.save({
    materialId: added.id,
    expectedRevision: added.revision,
    kind: 'service',
    applicableTo: '',
    content: { ...added.content, openingText: '其他维护者核实的营业时间' },
  }, 'synthetic-other-editor-hours')
  editor.stop()
  editor = page(ManageMaterialsPage)
  await editor.view.refresh()
  editor.view.restoreDraft(editor.view.drafts.value[0])
  editor.view.form.title = '合成复印与装订'
  await editor.view.save()
  await editor.view.save()
  const listed = (await other.listManaged()).items
  assert.equal(listed.length, 1)
  assert.equal(listed[0].revision, 2)
  assert.equal(listed[0].content.openingText, '其他维护者核实的营业时间')
  assert.ok(editor.view.drafts.value.some(draft => draft.form.title === '合成复印与装订'))
  editor.stop()
})

test('profile offers a retry when the first cloud account status read fails and restores the same account and posts', async () => {
  const f = await fixture()
  const post = success(await f.call('A', 'createPost', { category: 'dynamic', content: '合成已有帖子', clientRequestId: 'profile-before-outage' }))
  const actions = []
  const { community } = stores(f.repo((action, input) => {
    actions.push(action)
    if (actions.length === 1)
      return { ok: false, error: { code: 'INTERNAL_ERROR' } }
    return f.call('A', action, input)
  }))
  const profile = page(ProfilePage)
  await profile.hooks.onShow()
  assert.match(profile.view.profileIssue.value, /服务暂不可用/)
  assert.equal(community.loaded, false)
  assert.deepEqual(actions, ['getOwnDataDeletionStatus'])
  await profile.view.refreshProfile()
  assert.equal(profile.view.profileIssue.value, '')
  assert.equal(community.currentUser.id, f.A.publicUserId)
  assert.equal(community.loaded, true)
  assert.deepEqual(actions, ['getOwnDataDeletionStatus', 'getOwnDataDeletionStatus', 'bootstrapCurrentUser', 'listNotifications'])
  const content = page(ProfileContent)
  content.hooks.onLoad({ kind: 'posts' })
  await content.hooks.onShow()
  assert.deepEqual(content.view.visiblePosts.value.map(item => item.id), [post.id])
  assert.deepEqual(actions, ['getOwnDataDeletionStatus', 'getOwnDataDeletionStatus', 'bootstrapCurrentUser', 'listNotifications', 'getOwnDataDeletionStatus', 'listPosts'])
  content.stop()
  profile.stop()
})

test('publish can retry the failed shared cloud startup directly and reopen the existing account draft', async () => {
  const f = await fixture()
  const input = { type: 'dynamic', content: '合成已保存草稿' }
  const key = postDraftKey('cloud', 'synthetic-consistency-env', f.A.publicUserId)
  const draft = { input, key: postDraftFingerprint(input), requestId: 'pre-outage-draft' }
  f.records.set(key, draft)
  const actions = []
  const { community, messages } = stores(f.repo((action, payload) => {
    actions.push(action)
    if (actions.length === 1)
      return { ok: false, error: { code: 'INTERNAL_ERROR' } }
    return f.call('A', action, payload)
  }))
  const composer = page(CommunityComposer, { availableContexts: [], contextSelectable: false })
  const failed = await Promise.allSettled([community.load(), messages.load()])
  assert.deepEqual(failed.map(result => result.status), ['rejected', 'rejected'])
  assert.match(community.storageIssue, /服务暂不可用/)
  assert.deepEqual(actions, ['bootstrapCurrentUser'])
  assert.deepEqual(f.records.get(key), draft)
  await composer.view.retryCommunityRead()
  assert.equal(community.storageIssue, '')
  assert.equal(community.currentUser.id, f.A.publicUserId)
  assert.equal(composer.view.form.content, input.content)
  assert.deepEqual(f.records.get(key), draft)
  await Promise.all([community.load(), messages.retryLoad()])
  assert.equal(messages.storageIssue, '')
  assert.deepEqual(actions, ['bootstrapCurrentUser', 'bootstrapCurrentUser', 'listPosts', 'listNotifications'])
  composer.stop()
})

async function seedNotices(f, count) {
  for (let i = 0; i < count; i++) {
    await f.db.set('notifications', `synthetic-notice-${i}`, {
      recipientUserId: f.A.publicUserId,
      type: 'post_comment',
      actor: f.B,
      postId: 'synthetic-unavailable-post',
      commentId: 'synthetic-unavailable-comment',
      createdAt: Date.UTC(2026, 9, 8) + i,
      readAt: null,
      deleted: false,
    })
  }
}
async function loadAllMessages(messages) {
  await messages.load()
  while (messages.hasMore)
    await messages.loadMore()
}

test('later inbox pages invalidate cached posts confirmed deleted by the server', async () => {
  const f = await fixture()
  const post = success(await f.call('A', 'createPost', { category: 'help', content: '合成测试：分页通知关联的帖子', clientRequestId: 'paged-parent' }))
  success(await f.call('B', 'createComment', { postId: post.id, content: '合成测试：较早的通知', clientRequestId: 'paged-comment' }))
  await seedNotices(f, 20)
  for (let index = 0; index < 20; index++) {
    const id = `synthetic-notice-${index}`
    const row = await f.db.get('notifications', id)
    await f.db.set('notifications', id, { ...row, createdAt: Date.UTC(2026, 9, 10) + index })
  }
  const delayed = gate()
  let holdDetail = false
  const { community, messages } = stores(f.repo(async (action, input) => {
    const result = await f.call('A', action, input)
    return holdDetail && action === 'getPost' ? delayed.hold(result) : result
  }))
  await community.loadPost(post.id)
  await community.loadComments(post.id)
  await messages.load()
  assert.equal(messages.hasMore, true)
  assert.equal(community.getPost(post.id).id, post.id)
  holdDetail = true
  const staleDetail = assert.rejects(community.loadPost(post.id), { code: 'POST_DELETED' })
  await delayed.ready
  success(await f.call('A', 'deletePost', { postId: post.id }))
  await messages.loadMore()
  assert.equal(messages.notifications.find(item => item.postId === post.id).targetUnavailable, true)
  assert.equal(community.getPost(post.id), undefined)
  assert.deepEqual(community.getComments(post.id), [])
  delayed.release()
  await staleDetail
  assert.equal(community.getPost(post.id), undefined, 'a late detail response must not restore the removed post')
})

test('a notice about a deleted comment keeps its still-active parent post available', async () => {
  const f = await fixture()
  const post = success(await f.call('A', 'createPost', { category: 'help', content: '合成测试：仍然有效的帖子', clientRequestId: 'active-parent' }))
  const comment = success(await f.call('B', 'createComment', { postId: post.id, content: '合成测试：将删除的评论', clientRequestId: 'removed-comment' }))
  const { community, messages } = stores(f.repo())
  await community.loadPost(post.id)
  success(await f.call('B', 'deleteComment', { commentId: comment.id }))
  await messages.load()
  assert.equal(messages.notifications.find(item => item.postId === post.id).targetUnavailable, false)
  assert.equal(community.getPost(post.id).id, post.id)
})

test('本机收件箱标读仅限当前身份，保留读取和写入之间同毫秒新增的通知', async (t) => {
  const { records } = storage()
  const row = { type: 'system', recipientUserId: 'me', content: '本机合成通知', createdAt: new Date(Date.now() - 60_000).toISOString() }
  const old = Array.from({ length: 35 }, (_, i) => ({ ...row, id: `local-old-${i}` }))
  const key = 'nanyue:messages:v1'
  records.set(key, { version: 1, notifications: [...old, { ...row, id: 'other', recipientUserId: 'u1' }] })
  const repo = createLocalCommunityRepository()
  await repo.activateAccount()
  const { messages } = stores(repo)
  const list = repo.listNotifications
  let boundary
  repo.listNotifications = async (cursor) => {
    const result = await list(cursor)
    if (!cursor)
      boundary = result.readBefore
    return result
  }
  const mark = repo.markNotificationsRead
  repo.markNotificationsRead = (ids, before) => {
    assert.equal(before, undefined)
    assert.equal(ids.length, 35)
    records.get(key).notifications.push({ ...row, id: 'late', createdAt: new Date(boundary).toISOString() })
    return mark(ids)
  }
  const inbox = page(MessagesPage)
  t.after(inbox.stop)
  await inbox.hooks.onShow()
  assert.equal(messages.unreadCount, 1)
  assert.deepEqual(records.get(key).notifications.filter(item => !item.readAt).map(item => item.id), ['other', 'late'])
})

test('进入收件箱标读旧页，首屏读取后同一毫秒新到的通知仍未读，返回原帖再回来不误清', async (t) => {
  const f = await fixture()
  await seedNotices(f, 35)
  const writes = []
  const template = await f.db.get('notifications', 'synthetic-notice-0')
  let boundary
  const { messages } = stores(f.repo(async (action, input) => {
    if (action === 'markNotificationsRead') {
      writes.push(input)
      assert.equal(input.readBefore, undefined)
      assert.equal(input.ids.length, 35)
      await f.db.set('notifications', 'synthetic-later', { ...template, createdAt: boundary })
    }
    const result = await f.call('A', action, input)
    if (action === 'listNotifications' && !input.cursor)
      boundary = success(result).readBefore
    return result
  }))
  const profile = page(ProfilePage)
  t.after(profile.stop)
  await profile.hooks.onShow()
  assert.equal(messages.unreadCount, 35)
  assert.equal(writes.length, 0)
  const inbox = page(MessagesPage)
  t.after(inbox.stop)
  await inbox.hooks.onShow()
  assert.equal(messages.unreadCount, 1)
  assert.equal(messages.notifications[0].id, 'synthetic-later')
  assert.ok(!messages.notifications[0].readAt)
  assert.ok((await f.db.get('notifications', 'synthetic-notice-0')).readAt)
  inbox.hooks.onHide()
  await inbox.hooks.onShow()
  assert.equal(writes.length, 1)
  assert.equal(messages.unreadCount, 1)
})

test('mark-all completion preserves a later unread notification from an intervening refresh', async () => {
  const f = await fixture()
  await seedNotices(f, 1)
  const delayed = gate()
  const { messages } = stores(f.repo(async (action, input) => {
    const result = await f.call('A', action, input)
    return action === 'markNotificationsRead' ? delayed.hold(result) : result
  }))
  await messages.load()
  const marking = messages.markAllAsRead()
  await delayed.ready
  await f.db.set('notifications', 'synthetic-later-notice', {
    recipientUserId: f.A.publicUserId,
    type: 'post_comment',
    actor: f.B,
    postId: 'synthetic-unavailable-post',
    commentId: 'synthetic-unavailable-comment',
    createdAt: Date.UTC(2026, 9, 10),
    readAt: null,
    deleted: false,
  })
  await messages.load()
  delayed.release()
  await marking
  assert.equal(messages.unreadCount, 1)
  assert.equal(messages.notifications.find(item => item.id === 'synthetic-later-notice').readAt, undefined)
})

test('a pre-deletion read finishing late cannot resurrect the deleted notice in the client', async () => {
  const f = await fixture()
  await seedNotices(f, 2)
  const delayed = gate()
  let hold = false
  const { messages } = stores(f.repo(async (action, input) => {
    const result = await f.call('A', action, input)
    return hold && action === 'listNotifications' ? delayed.hold(result) : result
  }))
  await messages.load()
  hold = true
  const reading = messages.load()
  await delayed.ready
  await messages.deleteNotifications(['synthetic-notice-0'])
  delayed.release()
  await reading
  assert.equal(messages.notifications.some(item => item.id === 'synthetic-notice-0'), false)
  assert.equal(messages.unreadCount, 1)
})

test('the real messages page deletes 60 selected notifications across pages in bounded batches', async () => {
  const f = await fixture()
  await seedNotices(f, 60)
  const batchSizes = []
  const { messages } = stores(f.repo((action, input) => {
    if (action === 'deleteNotifications')
      batchSizes.push(input.ids.length)
    return f.call('A', action, input)
  }))
  const current = page(MessagesPage)
  await current.hooks.onShow()
  await loadAllMessages(messages)
  current.view.toggleManagement()
  current.view.toggleAll()
  assert.equal(current.view.selectedIds.value.length, 60)
  current.view.deleteSelected()
  for (let i = 0; i < 20 && current.view.acting.value; i++)
    await tick()
  assert.deepEqual(batchSizes, [50, 10])
  assert.equal(messages.notifications.length, 0)
  assert.equal(messages.unreadCount, 0)
  assert.equal(success(await f.call('A', 'listNotifications')).items.length, 0)
  assert.deepEqual(current.view.selectedIds.value, [])
  current.stop()
})

test('batch deletion retains only the unconfirmed batch when a later request fails, then retries safely', async () => {
  const f = await fixture()
  await seedNotices(f, 60)
  let calls = 0
  let fail = true
  const { messages } = stores(f.repo((action, input) => {
    if (action === 'deleteNotifications' && ++calls === 2 && fail)
      throw new Error('synthetic network failure')
    return f.call('A', action, input)
  }))
  const current = page(MessagesPage)
  await current.hooks.onShow()
  await loadAllMessages(messages)
  current.view.toggleManagement()
  current.view.toggleAll()
  current.view.deleteSelected()
  for (let i = 0; i < 20 && current.view.acting.value; i++)
    await tick()
  assert.equal(messages.notifications.length, 10)
  assert.equal(current.view.selectedIds.value.length, 10)
  assert.match(f.toasts.at(-1), /已删除 50 条.*剩余 10 条/)
  fail = false
  current.view.deleteSelected()
  for (let i = 0; i < 20 && current.view.acting.value; i++)
    await tick()
  assert.equal(messages.notifications.length, 0)
  current.stop()
})

test('committed comment with a lost response, refresh and same-request retry keeps the authoritative count', async () => {
  const f = await fixture()
  const repo = f.repo()
  await repo.initialize()
  const post = await repo.createPost({ type: 'help', content: '合成帖子：幂等回复' }, 'synthetic-comment-post')
  let lost = true
  const { community } = stores(f.repo(async (action, input) => {
    const result = await f.call('A', action, input)
    if (action === 'createComment' && lost) {
      lost = false
      throw new Error('synthetic lost response')
    }
    return result
  }))
  await community.loadPost(post.id)
  await assert.rejects(community.addComment(post.id, '合成回应'), /lost response/)
  await community.loadPost(post.id)
  await community.loadComments(post.id)
  await community.addComment(post.id, '合成回应')
  assert.equal(community.getComments(post.id).length, 1)
  assert.equal(community.getPost(post.id).commentCount, 1)
  assert.equal(success(await f.call('A', 'getPost', { postId: post.id })).commentCount, 1)
})

test('a post-count read failure after a committed reply shows an unconfirmed count instead of claiming submission failure', async () => {
  const f = await fixture()
  const repo = f.repo()
  await repo.initialize()
  const post = await repo.createPost({ type: 'dynamic', content: '合成帖子：成功后读取失败' }, 'synthetic-count-post')
  let failRead = false
  const { community } = stores(f.repo((action, input) => {
    if (failRead && action === 'getPost')
      throw new Error('synthetic failed count read')
    return f.call('A', action, input)
  }))
  await community.loadPost(post.id)
  failRead = true
  const comment = await community.addComment(post.id, '合成已提交回复')
  assert.ok(comment.id)
  assert.match(community.commentCountIssues[post.id], /已发布.*待同步/)
  assert.equal(success(await f.call('A', 'getPost', { postId: post.id })).commentCount, 1)
  failRead = false
  await community.loadPost(post.id)
  assert.equal(community.commentCountIssues[post.id], undefined)
  assert.equal(community.getPost(post.id).commentCount, 1)
})

test('post deletion committed with a lost response can be retried through the real Cloud repository and store', async () => {
  const f = await fixture()
  const repo = f.repo()
  await repo.initialize()
  const post = await repo.createPost({ type: 'dynamic', content: '合成帖子：删除响应丢失' }, 'synthetic-lost-delete-post')
  let lost = true
  const { community } = stores(f.repo(async (action, input) => {
    const result = await f.call('A', action, input)
    if (action === 'deletePost' && lost) {
      lost = false
      throw new Error('synthetic deletion response lost')
    }
    return result
  }))
  await community.loadPost(post.id)
  await assert.rejects(community.deletePost(post.id), /response lost/)
  assert.equal(community.getPost(post.id).id, post.id, 'a lost response leaves the client state explicitly unconfirmed')
  await community.deletePost(post.id)
  assert.equal(community.getPost(post.id), undefined)
  const missing = await f.call('A', 'getPost', { postId: post.id })
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'POST_DELETED')
})

test('a comment page read begun before successful submission cannot discard the new reply', async () => {
  storage()
  const base = createLocalCommunityRepository()
  await base.initialize()
  const post = await base.createPost({ type: 'help', content: '合成帖子：旧评论分页' }, 'synthetic-comment-page')
  const delayed = gate()
  const { community } = stores({ ...base, listComments: async (...args) => delayed.hold(await base.listComments(...args)) })
  await community.loadPost(post.id)
  const reading = community.loadComments(post.id)
  await delayed.ready
  const created = await community.addComment(post.id, '合成新回应')
  delayed.release()
  await reading
  assert.equal(community.getComments(post.id)[0].id, created.id)
  assert.equal(community.getPost(post.id).commentCount, 1)
})

test('older exact post and feed responses cannot undo a successful edit', async () => {
  for (const kind of ['detail', 'feed']) {
    storage()
    const base = createLocalCommunityRepository()
    await base.initialize()
    const post = await base.createPost({ type: 'help', content: '合成编辑前正文' }, `synthetic-old-${kind}`)
    const delayed = gate()
    let hold = false
    const { community } = stores({ ...base, getPost: async (...args) => {
      const result = await base.getPost(...args)
      if (hold && kind === 'detail') {
        hold = false
        return delayed.hold(result)
      }
      return result
    }, listPosts: async (...args) => {
      const result = await base.listPosts(...args)
      return hold && kind === 'feed' ? delayed.hold(result) : result
    } })
    await community.loadPost(post.id)
    hold = true
    const reading = kind === 'detail' ? community.loadPost(post.id) : community.load()
    await delayed.ready
    await community.updatePost(post.id, { type: 'help', content: '合成已保存新正文' }, 0)
    delayed.release()
    await reading
    assert.equal(community.getPost(post.id).content, '合成已保存新正文', kind)
    assert.equal(community.getPost(post.id).editRevision, 1, kind)
  }
})

test('an older favorites read cannot restore a locally removed favorite', async () => {
  storage()
  const base = createLocalCommunityRepository()
  await base.initialize()
  const post = await base.createPost({ type: 'dynamic', content: '合成收藏正文' }, 'synthetic-favorite')
  const delayed = gate()
  let hold = false
  const { community } = stores({ ...base, getPost: async (...args) => {
    const result = await base.getPost(...args)
    return hold ? delayed.hold(result) : result
  } })
  await community.loadPost(post.id)
  await community.toggleInteraction(post.id, 'favoritedBy')
  hold = true
  const reading = community.loadFavorites()
  await delayed.ready
  await community.toggleInteraction(post.id, 'favoritedBy')
  delayed.release()
  await reading
  assert.equal(community.favorites.items.length, 0)
  assert.deepEqual(community.getPost(post.id).favoritedBy, [])
})

test('delete success with a lost response remains unconfirmed locally until a safe retry', async () => {
  const f = await fixture()
  await seedNotices(f, 2)
  let lost = true
  const { messages } = stores(f.repo(async (action, input) => {
    const result = await f.call('A', action, input)
    if (action === 'deleteNotifications' && lost) {
      lost = false
      throw new Error('synthetic delete response lost')
    }
    return result
  }))
  await messages.load()
  const ids = messages.notifications.map(item => item.id)
  await assert.rejects(messages.deleteNotifications(ids), /尚未确认删除/)
  assert.equal(messages.notifications.length, 2)
  assert.equal(success(await f.call('A', 'listNotifications')).items.length, 0)
  await messages.deleteNotifications(ids)
  assert.equal(messages.notifications.length, 0)
  assert.equal(messages.unreadCount, 0)
})

test('deleting loaded Local notifications keeps the cursor and every remaining notice', async () => {
  for (const count of [40, 60]) {
    const { records } = storage()
    const repo = createLocalCommunityRepository()
    const user = await repo.initialize()
    records.set('nanyue:messages:v1', {
      version: 1,
      notifications: Array.from({ length: count }, (_, index) => ({
        id: `synthetic-local-notice-${index}`,
        recipientUserId: user.id,
        type: 'system',
        content: '合成分页通知',
        createdAt: new Date(Date.UTC(2026, 9, 8) + index).toISOString(),
      })),
    })
    const { messages } = stores(repo)
    await messages.load()
    assert.equal(messages.notifications.length, 20)
    const deleted = new Set(messages.notifications.slice(0, 10).map(item => item.id))
    await messages.deleteNotifications([...deleted])
    let pages = 0
    while (messages.hasMore) {
      assert.ok(++pages < 10)
      await messages.loadMore()
    }
    const remaining = messages.notifications.map(item => item.id)
    assert.equal(remaining.length, count - 10)
    assert.equal(new Set(remaining).size, remaining.length)
    assert.equal(remaining.some(id => deleted.has(id)), false)
  }
})

test('本机收件箱从另一窗口删去头三条后续读完整，再进页面能读完当前 37 条', async (t) => {
  const { records } = storage()
  const reader = createLocalCommunityRepository()
  const otherWindow = createLocalCommunityRepository()
  const user = await reader.initialize()
  await otherWindow.initialize()
  const notices = Array.from({ length: 40 }, (_, index) => ({
    id: `synthetic-local-notice-${String(39 - index).padStart(2, '0')}`,
    recipientUserId: user.id,
    type: 'system',
    content: '本机分页用合成通知',
    createdAt: '2026-10-08T00:00:00.000Z',
  }))
  records.set('nanyue:messages:v1', { version: 1, notifications: notices })
  const { messages } = stores(reader)
  const inbox = page(MessagesPage)
  t.after(inbox.stop)
  await inbox.hooks.onShow()
  const ids = rows => rows.map(row => row.id)
  assert.deepEqual(ids(messages.notifications), ids(notices.slice(0, 20)))
  await otherWindow.deleteNotifications(ids(notices.slice(0, 3)))
  await messages.loadMore()
  assert.deepEqual(ids(messages.notifications.slice(20)), ids(notices.slice(20)))

  inbox.hooks.onHide()
  await inbox.hooks.onShow()
  await messages.loadMore()
  assert.deepEqual(ids(messages.notifications), ids(notices.slice(3)))
  assert.equal(messages.hasMore, false)
})

test('Cloud cursor stays valid after partial batch deletion and permits safe retry', async () => {
  const f = await fixture()
  await seedNotices(f, 150)
  let deletes = 0
  let fail = true
  const { messages } = stores(f.repo((action, input) => {
    if (action === 'deleteNotifications' && ++deletes === 2 && fail)
      throw new Error('synthetic later batch failed')
    return f.call('A', action, input)
  }))
  await messages.load()
  while (messages.notifications.length < 60)
    await messages.loadMore()
  assert.equal(messages.hasMore, true)
  const selected = messages.notifications.slice(0, 60).map(item => item.id)
  const deleted = new Set(selected.slice(0, 50))
  await assert.rejects(messages.deleteNotifications(selected), /已删除 50 条/)
  let pages = 0
  while (messages.hasMore) {
    assert.ok(++pages < 10)
    await messages.loadMore()
  }
  const ids = messages.notifications.map(item => item.id)
  assert.equal(ids.length, 100)
  assert.equal(new Set(ids).size, 100)
  assert.equal(ids.some(id => deleted.has(id)), false)
  fail = false
  await messages.deleteNotifications(selected.slice(50))
  assert.equal(messages.notifications.length, 90)
  assert.equal(messages.unreadCount, 90)
})

test('old Local repository instances do not restore another window deletion or erase newly added notices', async () => {
  for (const operation of ['read-one', 'read-all', 'delete-other', 'list']) {
    const { records } = storage()
    const first = createLocalCommunityRepository()
    const second = createLocalCommunityRepository()
    const user = await first.initialize()
    await second.initialize()
    const notice = index => ({ id: `synthetic-shared-notice-${index}`, recipientUserId: user.id, type: 'system', content: '合成跨窗口通知', createdAt: new Date(Date.UTC(2026, 9, 8) + index).toISOString() })
    records.set('nanyue:messages:v1', { version: 1, notifications: [notice(0), notice(1), notice(2)] })
    assert.equal((await first.listNotifications()).items.length, 3)
    await second.deleteNotifications(['synthetic-shared-notice-0'])
    const latest = records.get('nanyue:messages:v1')
    latest.notifications.push(notice(3))
    records.set('nanyue:messages:v1', latest)
    if (operation === 'read-one')
      await first.markNotificationsRead(['synthetic-shared-notice-1'])
    else if (operation === 'read-all')
      await first.markNotificationsRead()
    else if (operation === 'delete-other')
      await first.deleteNotifications(['synthetic-shared-notice-1'])
    const page = await first.listNotifications()
    assert.equal(page.items.some(item => item.id === 'synthetic-shared-notice-0'), false, operation)
    assert.equal(page.items.some(item => item.id === 'synthetic-shared-notice-3'), true, operation)
    const saved = records.get('nanyue:messages:v1').notifications
    assert.equal(saved.some(item => item.id === 'synthetic-shared-notice-0'), false, operation)
    assert.equal(saved.some(item => item.id === 'synthetic-shared-notice-3'), true, operation)
  }
})

test('Local notification read faults and malformed persisted data never turn mutations into false success or overwrite values', async () => {
  for (const operation of ['read-one', 'read-all', 'delete', 'list']) {
    const { records } = storage()
    const repo = createLocalCommunityRepository()
    const user = await repo.initialize()
    const original = { version: 1, notifications: [{ id: 'synthetic-failure-notice', recipientUserId: user.id, type: 'system', content: '合成必须保留通知', createdAt: '2026-10-08T00:00:00.000Z' }] }
    records.set('nanyue:messages:v1', original)
    await repo.listNotifications()
    const read = uni.getStorageSync
    let fail = true
    uni.getStorageSync = (key) => {
      if (fail && key === 'nanyue:messages:v1')
        throw new Error('synthetic local read failure')
      return read(key)
    }
    const mutate = () => operation === 'read-one' ? repo.markNotificationsRead(['synthetic-failure-notice']) : operation === 'read-all' ? repo.markNotificationsRead() : operation === 'delete' ? repo.deleteNotifications(['synthetic-failure-notice']) : repo.listNotifications()
    await assert.rejects(mutate(), /已暂停写入/)
    assert.deepEqual(records.get('nanyue:messages:v1'), original)
    fail = false
    const malformed = { version: 1, notifications: '合成格式异常的原值' }
    records.set('nanyue:messages:v1', malformed)
    await assert.rejects(mutate(), /已暂停写入/)
    assert.deepEqual(records.get('nanyue:messages:v1'), malformed)
  }
})

test('the real detail page restores per-user/per-post reply drafts and keeps newer input after a late success', async () => {
  storage()
  const repo = createLocalCommunityRepository()
  await repo.initialize()
  const post = await repo.createPost({ type: 'help', content: '合成帖子：回复草稿' }, 'synthetic-draft-post')
  const delayed = gate()
  let hold = false
  const { community } = stores({ ...repo, createComment: async (...args) => {
    const result = await repo.createComment(...args)
    return hold ? delayed.hold(result) : result
  } })
  let current = page(DetailPage)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await tick()
  current.view.draft.value = '合成未发送草稿'
  current.view.changeDraft()
  current.hooks.onHide()
  current.hooks.onUnload()
  current.stop()
  current = page(DetailPage)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await tick()
  assert.equal(current.view.draft.value, '合成未发送草稿')
  hold = true
  const sending = current.view.send()
  await delayed.ready
  current.view.draft.value = '合成等待期间的新输入'
  current.view.changeDraft()
  delayed.release()
  await sending
  assert.equal(current.view.draft.value, '合成等待期间的新输入')
  const saved = uni.getStorageSync(replyDraftKey('local', community.currentUser.id, post.id))
  assert.equal(saved.content, '合成等待期间的新输入')
  assert.notEqual(replyDraftKey('local', 'other-user', post.id), replyDraftKey('local', community.currentUser.id, post.id))
  current.hooks.onHide()
  current.stop()
})

test('a persisted reply request survives a new page and new store after the server commits but response is lost', async () => {
  const f = await fixture()
  const original = f.repo()
  await original.initialize()
  const post = await original.createPost({ type: 'dynamic', content: '合成帖子：重启重试' }, 'synthetic-restart-post')
  let lost = true
  const requestIds = []
  const repository = () => f.repo(async (action, input) => {
    const result = await f.call('A', action, input)
    if (action === 'createComment') {
      requestIds.push(input.clientRequestId)
      if (lost) {
        lost = false
        throw new Error('synthetic lost response')
      }
    }
    return result
  })
  stores(repository())
  let current = page(DetailPage)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await tick()
  current.view.draft.value = '合成可重试回复'
  current.view.changeDraft()
  await current.view.send()
  current.hooks.onHide()
  current.stop()
  const { community } = stores(repository())
  current = page(DetailPage)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await tick()
  await current.view.send()
  assert.equal(requestIds.length, 2)
  assert.equal(requestIds[0], requestIds[1])
  assert.equal(community.getPost(post.id).commentCount, 1)
  assert.equal(current.view.draft.value, '')
  current.hooks.onHide()
  current.stop()
})

test('a hidden detail page finishing its old submission cannot clear a newer page draft', async () => {
  storage()
  const base = createLocalCommunityRepository()
  await base.initialize()
  const post = await base.createPost({ type: 'dynamic', content: '合成帖子：两个页面草稿交错' }, 'synthetic-two-drafts')
  const delayed = gate()
  const { community } = stores({ ...base, createComment: async (...args) => delayed.hold(await base.createComment(...args)) })
  const old = page(DetailPage)
  old.hooks.onLoad({ id: post.id })
  await old.hooks.onShow()
  await tick()
  old.view.draft.value = '合成旧页面已发送正文'
  old.view.changeDraft()
  const sending = old.view.send()
  await delayed.ready
  old.hooks.onHide()
  old.hooks.onUnload()
  const current = page(DetailPage)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await tick()
  current.view.draft.value = '合成新页面未发送输入'
  current.view.changeDraft()
  delayed.release()
  await sending
  assert.equal(current.view.draft.value, '合成新页面未发送输入')
  assert.equal(uni.getStorageSync(replyDraftKey('local', community.currentUser.id, post.id)).content, '合成新页面未发送输入')
  old.stop()
  current.hooks.onHide()
  current.stop()
})

test('deleted reply targets restore the body as a new comment without losing the draft', async () => {
  storage()
  const base = createLocalCommunityRepository()
  await base.initialize()
  const post = await base.createPost({ type: 'help', content: '合成帖子：草稿对象删除' }, 'synthetic-draft-target')
  const comment = await base.createComment({ postId: post.id, content: '合成旧回复对象' }, 'synthetic-target')
  stores(base)
  let current = page(DetailPage)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await tick()
  await current.view.reply(comment)
  current.view.draft.value = '合成需要保留的回复'
  current.view.changeDraft()
  current.hooks.onHide()
  assert.equal(uni.getStorageSync(replyDraftKey('local', base.snapshot().currentUserId, post.id)).content, '合成需要保留的回复')
  current.stop()
  await base.deleteComment(comment.id)
  current = page(DetailPage)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await tick()
  assert.equal(current.view.draft.value, '合成需要保留的回复')
  assert.equal(current.view.replying.value, undefined)
  assert.match(current.view.draftIssue.value, /对象已不可用.*正文已保留/)
  current.hooks.onHide()
  current.stop()
})

test('draft storage failures retain the in-memory input and malformed saved drafts are never overwritten', async () => {
  const { records } = storage()
  const base = createLocalCommunityRepository()
  const user = await base.initialize()
  const post = await base.createPost({ type: 'dynamic', content: '合成帖子：设备存储故障' }, 'synthetic-storage-draft')
  const key = replyDraftKey('local', user.id, post.id)
  stores(base)
  let current = page(DetailPage)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await tick()
  const write = uni.setStorageSync
  uni.setStorageSync = (key, value) => {
    if (key.startsWith('nanyue:reply-draft:'))
      throw new Error('synthetic device full')
    write(key, value)
  }
  current.view.draft.value = '合成不能丢失的输入'
  current.view.changeDraft()
  assert.equal(current.view.draft.value, '合成不能丢失的输入')
  assert.match(current.view.draftIssue.value, /未能保存/)
  current.hooks.onHide()
  current.stop()
  uni.setStorageSync = write
  const malformed = { content: 123, unknown: '合成旧数据' }
  records.set(key, malformed)
  current = page(DetailPage)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await tick()
  current.view.draft.value = '合成新输入只保存在内存'
  current.view.changeDraft()
  current.hooks.onHide()
  assert.deepEqual(records.get(key), malformed)
  assert.match(current.view.draftIssue.value, /原数据已保留/)
  current.stop()
})

test('draft read failure protects saved content, and an explicit retry restores it without discarding new input', async () => {
  const { records } = storage()
  const base = createLocalCommunityRepository()
  const user = await base.initialize()
  const post = await base.createPost({ type: 'dynamic', content: '合成帖子：草稿读取故障' }, 'synthetic-read-draft')
  const key = replyDraftKey('local', user.id, post.id)
  const original = { content: '合成原草稿', pending: { key: 'synthetic-input-key', requestId: 'synthetic-retained-request' } }
  records.set(key, original)
  const read = uni.getStorageSync
  let fail = true
  uni.getStorageSync = (key) => {
    if (fail && key.startsWith('nanyue:reply-draft:'))
      throw new Error('synthetic read unavailable')
    return read(key)
  }
  stores(base)
  const current = page(DetailPage)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await tick()
  current.view.draft.value = '合成内存中的新输入'
  current.view.changeDraft()
  assert.deepEqual(records.get(key), original)
  fail = false
  current.view.retryDraftRead()
  assert.equal(current.view.draft.value, '合成内存中的新输入')
  assert.match(current.view.draftIssue.value, /先自行备份/)
  current.view.draft.value = ''
  current.view.changeDraft()
  current.view.retryDraftRead()
  assert.equal(current.view.draft.value, original.content)
  assert.equal(current.view.draftStorageBlocked.value, false)
  assert.deepEqual(records.get(key), original)
  current.hooks.onHide()
  current.stop()
})

test('actual feedback script keeps newly edited submit and resolution inputs after older successes', async () => {
  storage()
  const repo = createLocalCommunityRepository()
  const submitGate = gate()
  const resolveGate = gate()
  stores(repo, { ...createLocalMaterialsRepository(), mode: 'cloud', submitFeedback: () => submitGate.hold({ id: 'synthetic-feedback', revision: 0 }), resolveFeedback: () => resolveGate.hold({ id: 'synthetic-feedback', revision: 1, status: 'resolved' }) })
  const current = page(FeedbackPage)
  current.view.material.value = { id: 'synthetic-material' }
  current.view.materialId.value = 'synthetic-material'
  current.view.content.value = '合成第一段反馈'
  const submitting = current.view.submit()
  await submitGate.ready
  current.view.content.value = '合成等待期间新反馈'
  submitGate.release()
  await submitting
  assert.equal(current.view.content.value, '合成等待期间新反馈')
  current.view.community.currentUser.role = 'admin'
  current.view.results['synthetic-feedback'] = '合成第一段处理结果'
  const resolving = current.view.resolve({ id: 'synthetic-feedback', revision: 0 })
  await resolveGate.ready
  current.view.results['synthetic-feedback'] = '合成等待期间新处理结果'
  resolveGate.release()
  await resolving
  assert.equal(current.view.results['synthetic-feedback'], '合成等待期间新处理结果')
  current.stop()
})

test('feedback can retry a read after the account changes while its inbox is loading', async () => {
  storage()
  const pending = Promise.withResolvers()
  let reads = 0
  const { community } = stores(createLocalCommunityRepository(), {
    mode: 'cloud',
    listFeedback: () => ++reads === 1 ? pending.promise : Promise.resolve({ items: [], hasMore: false }),
  })
  const current = page(FeedbackPage)
  const first = current.view.refresh()
  assert.equal(current.view.loading.value, true)
  community.accountRevision++
  assert.equal(current.view.loading.value, false)
  assert.match(current.view.error.value, /重新读取/)
  await current.view.refresh()
  pending.resolve({ items: [{ id: 'previous-feedback' }], hasMore: false })
  await first
  assert.deepEqual(current.view.feedback.value, [])
  assert.equal(current.view.error.value, '')
  current.stop()
})

test('an earlier feedback rejection cannot replace the next account’s notice or unlock its pending submit', async () => {
  storage()
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  let writes = 0
  const { community } = stores(createLocalCommunityRepository(), {
    mode: 'cloud',
    submitFeedback: () => ++writes === 1 ? first.promise : second.promise,
  })
  const current = page(FeedbackPage)
  const submit = (value) => {
    current.view.material.value = { id: 'sample' }
    current.view.materialId.value = 'sample'
    current.view.content.value = value
    return current.view.submit()
  }
  const previous = submit('上一位同学的反馈')
  community.accountRevision++
  assert.equal(current.view.content.value, '')
  const next = submit('这次的反馈')
  first.reject(new Error('上一条未送达'))
  await previous
  assert.equal(current.view.busy.value, true)
  assert.equal(current.view.message.value, '')
  assert.equal(current.view.content.value, '这次的反馈')
  second.resolve({ id: 'accepted', revision: 0 })
  await next
  assert.equal(current.view.busy.value, false)
  assert.deepEqual(current.view.feedback.value.map(row => row.id), ['accepted'])
  current.stop()
})

test('a directory refresh makes an older real service-page detail re-confirm instead of showing withdrawn facts', async () => {
  storage()
  const getResolvers = []
  const repo = createLocalCommunityRepository()
  const { materials } = stores(repo, { ...createLocalMaterialsRepository(), mode: 'cloud', listPublished: async () => ({ items: [], hasMore: false }), get: () => new Promise(resolve => getResolvers.push(resolve)) })
  const current = page(ServicePage)
  current.hooks.onLoad({ id: 'synthetic-service' })
  const reading = current.view.refresh()
  await tick()
  await materials.refresh()
  getResolvers[0]({ state: 'published', material: { id: 'synthetic-service', kind: 'service', content: { name: '合成过期资料' } } })
  await tick()
  assert.equal(getResolvers.length, 2)
  assert.equal(current.view.material.value, undefined)
  getResolvers[1]({ state: 'withdrawn' })
  await reading
  assert.equal(current.view.state.value, 'withdrawn')
  assert.equal(current.view.material.value, undefined)
  current.stop()
})

test('an older report page cannot restore a resolved selected report or remove other open reports', async () => {
  storage()
  const oldPage = gate()
  let hold = false
  const report = id => ({ id, targetType: 'post', targetId: 'synthetic-post', status: 'open', target: { visibility: 'active' } })
  const { community } = stores({ mode: 'cloud', initialize: async () => ({ id: 'synthetic-admin', role: 'admin' }), listReports: async () => {
    const result = { items: [report('selected'), report('other')], hasMore: false }
    return hold ? oldPage.hold(result) : result
  }, resolveReport: async () => ({ ...report('selected'), status: 'resolved', resolution: 'content_hidden', target: { visibility: 'hidden' } }) })
  await community.loadReports()
  hold = true
  const reading = community.loadReports()
  await oldPage.ready
  await community.resolveReport('selected', 'hide')
  oldPage.release()
  await reading
  assert.deepEqual(community.reports.map(item => item.id), ['other'])
  assert.equal(community.reports[0].target.visibility, 'hidden')
})

test('P1-2 maintenance page shows a lost hide as a conflict, refreshes the queue and keeps the draft', async () => {
  const delayed = gate()
  const note = '合成的待审核备注'
  const f = await fixture({ check: ({ content }) => content === note ? delayed.hold('pass') : 'pass' })
  for (const row of f.db.collections.get('users').values())
    await f.db.set('users', row._id, { ...row, role: 'admin' })
  const post = success(await f.call('A', 'createPost', { category: 'dynamic', content: '合成帖子', clientRequestId: 'report-race-post' }))
  success(await f.call('B', 'reportContent', { targetType: 'post', targetId: post.id, reason: 'spam' }))
  const { community } = stores(f.repo())
  await community.loadPost(post.id)
  const current = page(ModerationPage)
  await current.hooks.onShow()
  const report = community.reports[0]
  let closing
  globalThis.uni.showModal = (options) => {
    closing = options.success({ confirm: true, content: note })
  }
  current.view.resolve(report, 'hide')
  await delayed.ready
  assert.equal(success(await f.call('B', 'resolveReport', { reportId: report.id, action: 'dismiss' })).resolution, 'dismissed')
  delayed.release()
  await closing
  assert.deepEqual(f.toasts, ['处置冲突，本次隐藏未执行'])
  assert.deepEqual(community.reports, [])
  assert.equal(community.getPost(post.id).id, post.id)
  const prefix = reportDraftPrefix('cloud', 'synthetic-consistency-env', f.A.publicUserId)
  assert.equal(f.records.get(`${prefix}note:${report.id}`), note)
  assert.equal((await f.db.get('posts', post.id)).visibility, 'active')
  current.stop()
})

test('returning to the moderation queue invalidates a previous hide confirmation', async () => {
  const f = await fixture()
  const admin = [...f.db.collections.get('users').values()].find(user => user.publicUserId === f.A.publicUserId)
  await f.db.set('users', admin._id, { ...admin, role: 'admin' })
  const post = success(await f.call('A', 'createPost', { category: 'dynamic', content: '合成帖子', clientRequestId: 'stale-admin-dialog' }))
  success(await f.call('B', 'reportContent', { targetType: 'post', targetId: post.id, reason: 'spam' }))
  let writes = 0
  const { community } = stores(f.repo((action, input) => {
    if (action === 'resolveReport')
      writes++
    return f.call('A', action, input)
  }))
  const current = page(ModerationPage)
  await current.hooks.onShow()
  let dialog
  globalThis.uni.showModal = (options) => {
    dialog = options
  }
  current.view.resolve(community.reports[0], 'hide')
  current.hooks.onHide()
  await current.hooks.onShow()
  await dialog.success({ confirm: true, content: '旧界面备注' })
  assert.equal(writes, 0)
  assert.equal(community.reports.length, 1)
  assert.equal((await f.db.get('posts', post.id)).visibility, 'active')
  assert.deepEqual(f.toasts, [])
  current.stop()
})

test('P2 note preflight conflict refreshes the maintenance queue and retains the unsubmitted draft', async () => {
  let checks = 0
  const f = await fixture({ check: async () => {
    checks++
    return 'pass'
  } })
  const admin = [...f.db.collections.get('users').values()].find(row => row.publicUserId === f.A.publicUserId)
  await f.db.set('users', admin._id, { ...admin, role: 'admin' })
  const post = success(await f.call('A', 'createPost', { category: 'dynamic', content: '合成帖子', clientRequestId: 'report-preflight-post' }))
  success(await f.call('B', 'reportContent', { targetType: 'post', targetId: post.id, reason: 'spam' }))
  let listCalls = 0
  const { community } = stores(f.repo((action, input) => {
    if (action === 'listReports')
      listCalls++
    return f.call('A', action, input)
  }))
  await community.loadPost(post.id)
  const current = page(ModerationPage)
  await current.hooks.onShow()
  const report = community.reports[0]
  assert.equal(listCalls, 1)
  const before = structuredClone(f.db.collections)
  const moderationBefore = checks
  const transaction = f.db.transaction
  let transactions = 0
  f.db.transaction = callback => transaction(async (tx) => {
    transactions++
    await callback(tx)
    throw Object.assign(new Error('合成的并发冲突'), { code: 'DATABASE_TRANSACTION_CONFLICT' })
  })
  let closing
  const note = '合成的本机备注'
  globalThis.uni.showModal = (options) => {
    closing = options.success({ confirm: true, content: note })
  }
  current.view.resolve(report, 'hide')
  await closing
  assert.deepEqual(f.toasts, ['处置冲突，本次隐藏未执行'])
  assert.equal(listCalls, 2)
  assert.deepEqual(community.reports.map(row => row.id), [report.id])
  assert.equal(community.getPost(post.id).id, post.id)
  const prefix = reportDraftPrefix('cloud', 'synthetic-consistency-env', f.A.publicUserId)
  assert.equal(f.records.get(`${prefix}note:${report.id}`), note)
  assert.equal(transactions, 1)
  assert.equal(checks, moderationBefore)
  assert.deepEqual(f.db.collections, before)
  current.stop()
})

test('P1-2 report cache uses the saved disposition even when an old server returns success for the opposite action', async () => {
  const f = await fixture()
  const post = success(await f.call('A', 'createPost', { category: 'dynamic', content: '合成帖子', clientRequestId: 'report-cache-post' }))
  const report = { id: 'report', targetType: 'post', targetId: post.id, target: { visibility: 'active' }, status: 'resolved', resolution: 'dismissed' }
  const { community } = stores({ ...f.repo(), resolveReport: async () => report })
  await community.loadPost(post.id)
  assert.equal((await community.resolveReport(report.id, 'hide')).resolution, 'dismissed')
  assert.equal(community.getPost(post.id).id, post.id)
})

test('historical week 20 stays intact during an unrelated actual course-editor save, without accepting new out-of-range weeks', async () => {
  const { records } = storage()
  const raw = emptySnapshot()
  raw.personalCourses = [{ id: 'personal:synthetic-history', source: 'personal', name: '合成历史课程', room: '旧教室', weekday: 1, startSection: 1, endSection: 1, weeks: [20] }]
  records.set(TIMETABLE_STORAGE_KEY, raw)
  stores(createLocalCommunityRepository())
  const timetable = useTimetableStore()
  const current = page(CourseEditor)
  await current.hooks.onLoad({ id: 'personal:synthetic-history' })
  assert.deepEqual(current.view.historicalWeeks.value, [20])
  current.view.form.room = '合成新教室'
  current.view.save()
  assert.equal(current.view.saveError.value, '')
  assert.equal(timetable.personalCourses[0].room, '合成新教室')
  assert.deepEqual(timetable.personalCourses[0].weeks, [20])
  assert.deepEqual(raw.personalCourses[0].weeks, [20])
  assert.throws(() => timetable.updateCourse('personal:synthetic-history', { ...timetable.personalCourses[0], weeks: [21] }), /教学周/)
  assert.throws(() => timetable.addCourse({ ...timetable.personalCourses[0], weeks: [20] }), /教学周/)
  assert.deepEqual(records.get(TIMETABLE_STORAGE_KEY).personalCourses[0].weeks, [20])
  current.stop()
})

test('a long-lived timetable snapshot cannot overwrite another window update, and explicit review retains the editor input', async () => {
  const { records } = storage()
  const raw = emptySnapshot()
  raw.personalCourses = [{ id: 'personal:synthetic-concurrent', source: 'personal', name: '合成个人课程', room: '旧教室', weekday: 1, startSection: 1, endSection: 1, weeks: [1] }]
  records.set(TIMETABLE_STORAGE_KEY, raw)
  stores(createLocalCommunityRepository())
  const current = page(CourseEditor)
  await current.hooks.onLoad({ id: 'personal:synthetic-concurrent' })
  current.view.form.name = '合成当前窗口新输入'
  const other = structuredClone(raw)
  other.personalCourses[0].room = '合成另一窗口已保存'
  records.set(TIMETABLE_STORAGE_KEY, other)
  current.view.save()
  assert.match(current.view.saveError.value, /其他窗口更新/)
  assert.equal(current.view.form.name, '合成当前窗口新输入')
  assert.deepEqual(records.get(TIMETABLE_STORAGE_KEY), other)
  current.view.reviewCurrentCourse()
  assert.equal(current.view.reviewedCourse.value.room, '合成另一窗口已保存')
  assert.equal(current.view.form.name, '合成当前窗口新输入')
  assert.deepEqual(records.get(TIMETABLE_STORAGE_KEY), other, 'review reads and preserves form without saving')
  current.stop()
})

test('timetable verification read failure rejects saving and preserves the stored data', () => {
  const { records } = storage()
  const raw = emptySnapshot()
  records.set(TIMETABLE_STORAGE_KEY, raw)
  stores(createLocalCommunityRepository())
  const timetable = useTimetableStore()
  timetable.load()
  const read = uni.getStorageSync
  uni.getStorageSync = (key) => {
    if (key === TIMETABLE_STORAGE_KEY)
      throw new Error('synthetic verification read failure')
    return read(key)
  }
  assert.throws(() => timetable.addCourse({ name: '合成不能落盘课程', weekday: 1, startSection: 1, endSection: 1, weeks: [1] }), /无法核对/)
  assert.deepEqual(records.get(TIMETABLE_STORAGE_KEY), raw)
  assert.equal(timetable.personalCourses.length, 0)
})

test('actual profile editor passes an immutable submit snapshot and retains edits made while saving', async () => {
  const { toasts } = storage()
  const delayed = gate()
  let submitted
  let returned = 0
  uni.navigateBack = () => returned++
  stores({ mode: 'cloud', initialize: async () => ({ id: 'synthetic-profile-user', nickname: '合成原昵称', profileSource: 'self_reported' }), updateProfile: (input) => {
    submitted = input
    return delayed.hold({ id: 'synthetic-profile-user', ...input, profileSource: 'self_reported' })
  } })
  const current = page(ProfileEditor)
  await current.view.loadProfile()
  current.view.form.nickname = '合成第一昵称'
  const saving = current.view.save()
  await delayed.ready
  current.view.form.nickname = '合成等待期间新昵称'
  delayed.release()
  await saving
  assert.equal(submitted.nickname, '合成第一昵称')
  assert.equal(current.view.form.nickname, '合成等待期间新昵称')
  assert.equal(returned, 0)
  assert.match(toasts.at(-1), /新输入仍保留/)
  current.stop()
})

for (const leave of ['hide', 'unload', 'dispose']) {
  for (const failure of [false, true]) {
    test(`profile editor suppresses a late save after ${leave}, failed response: ${failure}`, async () => {
      const { toasts } = storage()
      const delayed = gate()
      let returned = 0
      uni.navigateBack = () => returned++
      const { community } = stores({
        mode: 'cloud',
        initialize: async () => ({ id: 'synthetic-profile-user', nickname: '合成原昵称', profileSource: 'self_reported' }),
        updateProfile: async (input) => {
          await delayed.hold()
          if (failure)
            throw new Error('synthetic late profile error')
          return { id: 'synthetic-profile-user', ...input, profileSource: 'self_reported' }
        },
      })
      const current = page(ProfileEditor)
      await current.view.loadProfile()
      current.view.form.nickname = '合成已经提交的昵称'
      const saving = current.view.save()
      await delayed.ready
      if (leave === 'hide') {
        current.hooks.onHide()
        current.hooks.onShow()
      }
      else if (leave === 'unload') {
        current.hooks.onUnload()
      }
      else {
        current.stop()
      }
      current.view.form.nickname = '合成新页面保留的输入'
      delayed.release()
      await saving
      assert.equal(returned, 0)
      assert.deepEqual(toasts, [])
      assert.equal(current.view.form.nickname, '合成新页面保留的输入')
      if (!failure)
        assert.equal(community.currentUser.nickname, '合成已经提交的昵称', 'an already sent same-account save still applies')
      current.stop()
    })
  }
}

test('profile editor retains the existing account-revision barrier after a late save', async () => {
  const { toasts } = storage()
  const delayed = gate()
  const { community } = stores({
    mode: 'cloud',
    initialize: async () => ({ id: 'synthetic-profile-user', nickname: '合成原昵称', profileSource: 'self_reported' }),
    updateProfile: input => delayed.hold({ id: 'synthetic-profile-user', ...input, profileSource: 'self_reported' }),
  })
  let returned = 0
  uni.navigateBack = () => returned++
  const current = page(ProfileEditor)
  await current.view.loadProfile()
  current.view.form.nickname = '合成已提交的旧身份昵称'
  const saving = current.view.save()
  await delayed.ready
  community.accountRevision++
  community.currentUser = { id: 'synthetic-next-profile-user', nickname: '合成新身份', profileSource: 'self_reported' }
  current.view.form.nickname = '合成新身份草稿'
  delayed.release()
  await saving
  assert.equal(community.currentUser.id, 'synthetic-next-profile-user')
  assert.equal(community.currentUser.nickname, '合成新身份')
  assert.equal(current.view.form.nickname, '合成新身份草稿')
  assert.equal(returned, 0)
  assert.deepEqual(toasts, [])
  current.stop()
})

test('a current profile save still navigates back exactly once', async () => {
  const { toasts } = storage()
  let returned = 0
  uni.navigateBack = () => returned++
  stores({
    mode: 'cloud',
    initialize: async () => ({ id: 'synthetic-profile-user', nickname: '合成原昵称', profileSource: 'self_reported' }),
    updateProfile: async input => ({ id: 'synthetic-profile-user', ...input, profileSource: 'self_reported' }),
  })
  const current = page(ProfileEditor)
  await current.view.loadProfile()
  current.view.form.nickname = '合成正常保存昵称'
  await current.view.save()
  assert.equal(returned, 1)
  assert.deepEqual(toasts, ['资料已保存'])
  current.stop()
})

test('profile editor can finish its first read after being hidden and re-shown', async () => {
  storage()
  const delayed = gate()
  stores({ mode: 'cloud', initialize: () => delayed.hold({ id: 'synthetic-profile-user', nickname: '合成重新显示后的资料', profileSource: 'self_reported' }) })
  const current = page(ProfileEditor)
  const reading = current.view.loadProfile()
  await delayed.ready
  current.hooks.onHide()
  current.hooks.onShow()
  delayed.release()
  await reading
  for (let i = 0; i < 10 && current.view.initializing.value; i++)
    await tick()
  assert.equal(current.view.initializing.value, false)
  assert.equal(current.view.form.nickname, '合成重新显示后的资料')
  current.stop()
})

test('first asynchronous feed load invalidates Vue computed consumers through the stored reactive page', async () => {
  storage()
  const base = createLocalCommunityRepository()
  await base.initialize()
  await base.createPost({ type: 'dynamic', content: '合成首屏响应式帖子' }, 'synthetic-reactive-post')
  const delayed = gate()
  const { community } = stores({ ...base, listPosts: async (...args) => delayed.hold(await base.listPosts(...args)) })
  const reading = community.load()
  await delayed.ready
  const count = computed(() => community.getPosts().length)
  assert.equal(count.value, 0)
  delayed.release()
  await reading
  assert.equal(count.value, 1, 'computed must update without an unrelated rerender or getter re-read')
})

test('after storage reload the real detail first comment query updates its cached Vue roots when the request completes', async () => {
  storage()
  const first = createLocalCommunityRepository()
  await first.initialize()
  const post = await first.createPost({ type: 'dynamic', content: '合成存储重载帖子' }, 'synthetic-reactive-comment-post')
  const comment = await first.createComment({ postId: post.id, content: '合成必须在重载后显示的回复' }, 'synthetic-reactive-comment')
  const reloaded = createLocalCommunityRepository()
  const delayed = gate()
  stores({ ...reloaded, listComments: async (...args) => delayed.hold(await reloaded.listComments(...args)) })
  const current = page(DetailPage)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await delayed.ready
  assert.equal(current.view.roots.value.length, 0)
  delayed.release()
  await tick()
  assert.equal(current.view.roots.value.length, 1)
  assert.equal(current.view.roots.value[0].id, comment.id)
  assert.equal(current.view.post.value.commentCount, 1)
  current.hooks.onHide()
  current.stop()
})

test('a confirmed image post can load its gallery while the first comment page is still pending', async (t) => {
  storage()
  const repo = createLocalCommunityRepository()
  await repo.initialize()
  const post = await repo.createPost({ type: 'dynamic', content: '合成配图帖子' }, 'synthetic-detail-image')
  const media = [{ id: 'synthetic-image', width: 320, height: 200, mime: 'image/jpeg' }]
  const comments = gate()
  let postRead = gate()
  stores({ ...repo, getPost: () => postRead.hold({ ...post, media }), listComments: () => comments.hold({ items: [], hasMore: false }) })
  const current = page(DetailPage)
  t.after(current.stop)
  current.hooks.onLoad({ id: post.id })
  await current.hooks.onShow()
  await postRead.ready
  assert.equal(current.view.canViewMedia.value, false)
  postRead.release()
  await comments.ready
  assert.deepEqual(current.view.post.value.media, media)
  assert.equal(current.view.canViewMedia.value, true)
  assert.equal(current.view.canCopy.value, false)
  const detail = readFileSync(new URL('../src/pages/community/post-detail.vue', import.meta.url), 'utf8')
  const card = readFileSync(new URL('../src/components/CommunityPost.vue', import.meta.url), 'utf8')
  assert.match(detail, /<CommunityPost\b[^>]*:media-visible="canViewMedia"/)
  assert.match(card, /<CommunityMediaDisplay\s+v-if="post\.media\?\.length && \(!detail \|\| mediaVisible\)"/)
  comments.release()
  await tick()
  assert.equal(current.view.canCopy.value, true)
  current.hooks.onHide()
  assert.equal(current.view.canViewMedia.value, false)
  postRead = gate()
  await current.hooks.onShow()
  await postRead.ready
  assert.equal(current.view.canViewMedia.value, false, 'a returning page must revalidate the post')
  postRead.release()
  await tick()
  assert.equal(current.view.canViewMedia.value, true)
})

test('returning from a post keeps the legacy campus filter and its second page until a fresh visit', async () => {
  storage()
  const base = createLocalCommunityRepository()
  await base.initialize()
  for (const id of ['one', 'two'])
    await base.createPost({ type: 'dynamic', content: id }, `feed-return-${id}`)
  const { community } = stores({ ...base, feedV2Enabled: false, listPosts: query => base.listPosts({ ...query, limit: 1 }) })
  const campus = page(CampusPage)
  await campus.hooks.onShow()
  await campus.view.selectFilter('dynamic')
  await campus.view.loadMore()
  const postIds = () => campus.view.visiblePosts.value.map(post => post.id)
  const listed = postIds()
  assert.equal(listed.length, 2)
  campus.view.rememberDetail()
  campus.hooks.onHide()
  await campus.hooks.onShow()
  assert.equal(campus.view.filter.value, 'dynamic')
  assert.deepEqual(postIds(), listed)
  campus.view.rememberDetail()
  community.accountRevision++
  await campus.hooks.onShow()
  assert.equal(postIds().length, 1)
  campus.stop()
})

test('a slow real campus-page feed cannot clear replies from an already opened detail even when its post stays on page one', async () => {
  storage()
  const base = createLocalCommunityRepository()
  await base.initialize()
  const post = await base.createPost({ type: 'dynamic', content: '合成帖子：列表与详情交错' }, 'synthetic-feed-retained-post')
  const comment = await base.createComment({ postId: post.id, content: '合成已经显示的回复' }, 'synthetic-feed-retained-comment')
  const delayed = gate()
  const { community } = stores({ ...base, listPosts: async (...args) => delayed.hold(await base.listPosts(...args)) })
  const campus = page(CampusPage)
  const listing = campus.hooks.onShow()
  await delayed.ready
  const detail = page(DetailPage)
  detail.hooks.onLoad({ id: post.id })
  await detail.hooks.onShow()
  await tick()
  assert.equal(detail.view.roots.value[0].id, comment.id)
  delayed.release()
  await listing
  await tick()
  assert.equal(community.getPost(post.id).id, post.id, 'the feed retains the current post, so missing-post guards alone do not help')
  assert.equal(detail.view.roots.value.length, 1)
  assert.equal(detail.view.roots.value[0].id, comment.id)
  assert.equal(detail.view.post.value.commentCount, 1)
  campus.stop()
  detail.hooks.onHide()
  detail.stop()
})
