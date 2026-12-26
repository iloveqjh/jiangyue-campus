import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick } from 'vue'
import { parse } from 'vue/compiler-sfc'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { createLocalCommunityRepository, COMMUNITY_STORAGE_KEY } = await import('../src/repositories/community/local.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { useMessagesStore } = await import('../src/stores/messages.ts')
const { postQueryKey } = await import('../src/utils/pagination.ts')
const { LEGACY_POST_DRAFT_KEY, postDraftFingerprint, postDraftKey } = await import('../src/repositories/community/post-draft.ts')
const { default: Composer } = await import('../src/components/CommunityComposer.vue')
const { default: Moderation } = await import('../src/pages/community/moderation.vue')
const { default: AffairDetail } = await import('../src/pages/student-affairs/detail.vue')
const { parseCommunitySnapshot } = await import('../src/utils/community.ts')

// All identities, drafts, database rows and storage writes are synthetic memory.
function storage() {
  const records = new Map()
  const toasts = []
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    removeStorageSync: key => records.delete(key),
    showToast: value => toasts.push(value.title),
    switchTab: () => {},
    navigateBack: () => {},
    getNetworkType: input => input.success?.({ networkType: 'wifi' }),
  }
  return { records, toasts }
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
function stores(repository, materials) {
  globalThis.__campusTestCommunityRepository = repository
  globalThis.__campusTestMaterialsRepository = materials
  setActivePinia(createPinia())
  return useCommunityStore()
}
function page(component, props = {}) {
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => component.setup(props, { expose: () => {}, emit: () => {} }))
  return { view, hooks: { ...globalThis.__campusTestHooks }, stop: () => scope.stop() }
}
async function fixture(mode = 'local') {
  const saved = storage()
  if (mode === 'local') {
    const repository = createLocalCommunityRepository()
    await repository.initialize()
    return { ...saved, repository }
  }
  const db = memoryDb()
  let now = Date.UTC(2026, 9, 10)
  const api = createApi(db, { now: () => ++now, moderation: { check: async () => 'pass' } })
  const call = (action, input = {}) => api({ action, input }, 'synthetic-fixes-A')
  assert.equal((await call('activateMyCommunityAccount', { confirm: true })).ok, true)
  const repository = createCloudCommunityRepository(call, 'synthetic-fixes-env')
  await repository.initialize()
  return { ...saved, db, call, repository }
}
const context = { type: 'course', id: 'course:合成课程', title: '合成课程' }
const queries = [{}, { type: 'dynamic' }, { type: 'help' }, { context }, { mine: true }]

function draft(content, requestId = 'synthetic-draft') {
  const input = { type: 'dynamic', content }
  return { input, key: postDraftFingerprint(input), requestId }
}
function composer() {
  return page(Composer, { availableContexts: [], contextSelectable: false })
}

test('closeout H5: badge failure uses callback mode and ready retries authoritative unread/error state', async () => {
  const { repository } = await fixture()
  stores(repository)
  const messages = useMessagesStore()
  const calls = []
  uni.removeTabBarBadge = options => options.complete()
  uni.showTabBarRedDot = uni.hideTabBarRedDot = (options) => {
    assert.equal(typeof options.fail, 'function', 'uni callback mode must prevent rejected promises')
    calls.push(options)
    options.fail({ errMsg: 'removeTabBarBadge:fail not TabBar page' })
  }
  await messages.load()
  assert.equal(messages.storageIssue, '')
  messages.unreadCount = 105
  messages.syncBadge()
  assert.equal(calls.at(-1).text, undefined)
  assert.ok(calls.every(call => call.index === 4), 'message badges belong to My')
  messages.storageIssue = 'synthetic synchronization failure'
  messages.syncBadge()
  assert.equal(calls.at(-1).text, undefined)
  for (const name of ['index', 'campus', 'publish', 'assistant/index', 'profile']) {
    const source = readFileSync(new URL(`../src/pages/${name}.vue`, import.meta.url), 'utf8')
    assert.match(source, /onReady\(\(\) => (?:\{\s*)?(?:messages|useMessagesStore\(\))\.syncBadge\(\)/)
  }
})

test('closeout legacy draft: discover, preview, backup and explicitly recover as a new scoped request', async () => {
  const { records, repository } = await fixture()
  const legacy = draft('合成旧稿，需要主动确认归属', 'synthetic-old-id')
  records.set(LEGACY_POST_DRAFT_KEY, legacy)
  const community = stores(repository)
  await community.initialize()
  const current = composer()
  const view = current.view
  assert.match(view.legacyDraftNotice.value, /发现旧版草稿/)
  assert.equal(view.form.content, '')
  view.openLegacyDraft()
  assert.deepEqual(JSON.parse(view.legacyBackup.value), legacy)
  await view.recoverLegacyDraft()
  assert.equal(view.form.content, '', 'backup is required')
  uni.setClipboardData = ({ data, success }) => {
    assert.deepEqual(JSON.parse(data), legacy)
    success()
  }
  await view.backupLegacyDraft()
  uni.showModal = async () => ({ confirm: false })
  await view.recoverLegacyDraft()
  assert.equal(view.form.content, '', 'identity must be confirmed')
  uni.showModal = async () => ({ confirm: true })
  await view.recoverLegacyDraft()
  const restored = records.get(view.draftStorageKey.value)
  assert.equal(view.form.content, legacy.input.content)
  assert.equal(restored.key, postDraftFingerprint(legacy.input))
  assert.notEqual(restored.requestId, legacy.requestId)
  assert.deepEqual(records.get(LEGACY_POST_DRAFT_KEY), legacy)
  assert.equal((await repository.listPosts()).items.length, 0, 'recovery must never publish')
  current.stop()
})

for (const changed of ['identity', 'backend', 'environment', 'memory', 'scoped record', 'legacy record', 'read failure', 'write failure']) {
  test(`closeout legacy draft: ${changed} during confirmation never overwrites the protected records/input`, async () => {
    const { records, repository } = await fixture()
    const legacy = draft('合成待恢复旧稿')
    records.set(LEGACY_POST_DRAFT_KEY, legacy)
    const community = stores(repository)
    await community.initialize()
    const current = composer()
    const view = current.view
    const key = view.draftStorageKey.value
    view.openLegacyDraft()
    uni.setClipboardData = ({ success }) => success()
    await view.backupLegacyDraft()
    uni.showModal = async () => {
      if (changed === 'identity')
        community.currentUser = { ...community.currentUser, id: 'synthetic-other' }
      if (changed === 'backend')
        community.backendMode = 'cloud'
      if (changed === 'environment')
        community.backendEnvironment = 'synthetic-other-env'
      if (changed === 'memory')
        view.form.content = '合成新输入'
      if (changed === 'scoped record')
        records.set(key, draft('合成其他编辑窗口'))
      if (changed === 'legacy record')
        records.set(LEGACY_POST_DRAFT_KEY, draft('合成变化的旧稿'))
      if (changed === 'read failure') {
        uni.getStorageSync = () => {
          throw new Error('synthetic read failure')
        }
      }
      if (changed === 'write failure') {
        uni.setStorageSync = () => {
          throw new Error('synthetic write failure')
        }
      }
      return { confirm: true }
    }
    await view.recoverLegacyDraft()
    assert.notEqual(view.form.content, legacy.input.content)
    assert.notEqual(records.get(key)?.input.content, legacy.input.content)
    assert.deepEqual(records.get(LEGACY_POST_DRAFT_KEY), changed === 'legacy record' ? draft('合成变化的旧稿') : legacy)
    assert.ok(view.legacyIssue.value)
    current.stop()
  })
}

test('closeout legacy draft: current input, malformed/retired records, read and clipboard failures retain usable backup/retry paths', async () => {
  const { records, repository } = await fixture()
  records.set(LEGACY_POST_DRAFT_KEY, draft('合成旧稿'))
  const community = stores(repository)
  await community.initialize()
  const current = composer()
  const view = current.view
  view.form.content = '合成当前输入'
  view.openLegacyDraft()
  uni.setClipboardData = ({ fail }) => fail(new Error('synthetic clipboard unavailable'))
  await view.backupLegacyDraft()
  assert.equal(view.legacyBackedUp.value, false)
  assert.match(view.legacyIssue.value, /自行保存/)
  uni.showModal = async () => ({ confirm: true })
  await view.confirmLegacyBackup()
  await view.recoverLegacyDraft()
  assert.equal(view.form.content, '合成当前输入')
  assert.match(view.legacyIssue.value, /不会覆盖/)
  for (const raw of [{ input: { type: 'unknown', content: '合成不支持的类型' } }, { broken: '合成坏记录仍可备份' }]) {
    records.set(LEGACY_POST_DRAFT_KEY, raw)
    view.readLegacyDraft()
    assert.equal(view.legacyInput.value, undefined)
    assert.deepEqual(JSON.parse(view.legacyBackup.value), raw)
  }
  const read = uni.getStorageSync
  uni.getStorageSync = () => {
    throw new Error('synthetic read failure')
  }
  view.readLegacyDraft()
  assert.match(view.legacyIssue.value, /无法读取/)
  uni.getStorageSync = read
  records.set(LEGACY_POST_DRAFT_KEY, draft('合成重试读取'))
  view.readLegacyDraft()
  assert.equal(view.legacyInput.value.content, '合成重试读取')
  assert.equal(view.form.content, '合成当前输入')
  current.stop()
})

for (const mode of ['local', 'cloud']) {
  for (const latestFirst of [false, true]) {
    test(`R01 ${mode}: every home/category/course/mine pair survives ${latestFirst ? 'newer' : 'older'} response first`, async () => {
      for (const firstQuery of queries) {
        for (const secondQuery of queries) {
          if (postQueryKey(firstQuery) === postQueryKey(secondQuery))
            continue
          const { repository } = await fixture(mode)
          await repository.createPost({ type: 'dynamic', content: '合成动态', context }, 'synthetic-dynamic')
          await repository.createPost({ type: 'help', content: '合成求助', context }, 'synthetic-help')
          const expected = await Promise.all([repository.listPosts(firstQuery), repository.listPosts(secondQuery)])
          const firstGate = gate()
          const secondGate = gate()
          const community = stores({ ...repository, async listPosts(query) {
            const result = await repository.listPosts(query)
            return postQueryKey(query) === postQueryKey(firstQuery) ? firstGate.hold(result) : secondGate.hold(result)
          } })
          const first = community.load(firstQuery)
          await firstGate.ready
          const second = community.load(secondQuery)
          await secondGate.ready
          if (latestFirst) {
            secondGate.release()
            await second
            firstGate.release()
          }
          else {
            firstGate.release()
            await first
            secondGate.release()
          }
          await Promise.all([first, second])
          for (const [index, query] of [firstQuery, secondQuery].entries()) {
            assert.deepEqual(community.getPosts(query).map(item => item.id), expected[index].items.map(item => item.id))
            assert.equal(community.getPostQuery(query).loading, false)
          }
        }
      }
    })
  }
  test(`R01 ${mode}: an old classified response re-reads after deletion and an empty newer refresh`, async () => {
    const { repository } = await fixture(mode)
    const post = await repository.createPost({ type: 'help', content: '合成不可恢复内容' }, 'synthetic-removed')
    const delayed = gate()
    let firstRead = true
    const community = stores({ ...repository, async listPosts(query) {
      const result = await repository.listPosts(query)
      if (query.type === 'help' && firstRead) {
        firstRead = false
        return delayed.hold(result)
      }
      return result
    } })
    const older = community.load({ type: 'help' })
    await delayed.ready
    await repository.deletePost(post.id)
    await community.load()
    delayed.release()
    await older
    assert.equal(community.getPosts({ type: 'help' }).length, 0)
    assert.equal(community.getPost(post.id), undefined)
  })
}

test('R03: failed draft read protects persistence and explicit recovery preserves newer memory input', async () => {
  const { records, repository } = await fixture()
  const community = stores(repository)
  await community.initialize()
  const key = postDraftKey('local', '', community.currentUser.id)
  const original = draft('合成原草稿')
  records.set(key, original)
  const get = uni.getStorageSync
  let fail = true
  uni.getStorageSync = (storageKey) => {
    if (storageKey === key && fail)
      throw new Error('synthetic read failure')
    return get(storageKey)
  }
  const current = composer()
  assert.equal(current.view.draftStorageBlocked.value, true)
  current.view.form.content = '合成内存新输入'
  await nextTick()
  assert.deepEqual(records.get(key), original)
  fail = false
  current.view.retryDraftRead()
  assert.equal(current.view.form.content, '合成内存新输入')
  assert.match(current.view.draftStorageIssue.value, /自行备份/)
  current.view.form.content = ''
  current.view.retryDraftRead()
  assert.equal(current.view.form.content, original.input.content)
  assert.equal(current.view.draftStorageBlocked.value, false)
  await current.view.save()
  assert.equal(records.has(key), false)
  assert.equal((await repository.listPosts()).items.length, 1)
  current.stop()
})

test('R03: nonempty malformed drafts are never overwritten or submitted; repaired records can be recovered', async () => {
  for (const malformed of [0, false, {}, { ...draft('合成旧正文'), key: 'bad' }, { ...draft('合成旧正文'), requestId: 'bad space' }]) {
    const { records, repository } = await fixture()
    const community = stores(repository)
    await community.initialize()
    const key = postDraftKey('local', '', community.currentUser.id)
    records.set(key, malformed)
    const current = composer()
    current.view.form.content = '合成当前输入'
    await current.view.save()
    assert.deepEqual(records.get(key), malformed)
    assert.equal((await repository.listPosts()).items.length, 0)
    assert.equal(current.view.draftStorageBlocked.value, true)
    records.set(key, draft('合成已修复记录'))
    current.view.form.content = ''
    current.view.retryDraftRead()
    assert.equal(current.view.form.content, '合成已修复记录')
    assert.equal(current.view.draftStorageBlocked.value, false)
    current.stop()
  }
})

test('R03: a write failure retains current input and the old record without pretending it was saved', async () => {
  const { records, repository } = await fixture()
  const community = stores(repository)
  await community.initialize()
  const key = postDraftKey('local', '', community.currentUser.id)
  const original = draft('合成读取成功正文')
  records.set(key, original)
  const current = composer()
  const set = uni.setStorageSync
  uni.setStorageSync = (storageKey, value) => {
    if (storageKey === key)
      throw new Error('synthetic write failure')
    return set(storageKey, value)
  }
  current.view.form.content = '合成仅内存保留正文'
  assert.equal(current.view.form.content, '合成仅内存保留正文')
  assert.deepEqual(records.get(key), original)
  assert.match(current.view.draftStorageIssue.value, /无法保存/)
  current.stop()
})

test('R03/R05: draft scope waits for identity and isolates backend, environment and user; legacy data stays untouched', async () => {
  const { records, repository } = await fixture()
  const legacy = draft('合成旧版未分身份正文')
  records.set(LEGACY_POST_DRAFT_KEY, legacy)
  for (const [mode, environment, userId] of [['local', '', 'me'], ['cloud', 'env-A', 'me'], ['cloud', 'env-B', 'me'], ['cloud', 'env-A', 'other']]) {
    const key = postDraftKey(mode, environment, userId)
    records.set(key, draft(`合成 ${mode}/${environment}/${userId}`))
    const community = stores({ ...repository, mode, environment, async initialize() {
      return { id: userId, nickname: '合成身份', profileSource: 'self_reported' }
    } })
    const current = composer()
    assert.equal(current.view.draftStorageKey.value, '')
    assert.equal(current.view.form.content, '')
    await community.initialize()
    assert.equal(current.view.draftStorageKey.value, key)
    assert.equal(current.view.form.content, records.get(key).input.content)
    assert.deepEqual(records.get(LEGACY_POST_DRAFT_KEY), legacy)
    current.stop()
  }
})

test('R05: old success preserves another real editor record unless both request ID and submitted snapshot match', async () => {
  for (const newer of [draft('合成新页面正文', 'synthetic-new'), draft('合成已提交正文', 'synthetic-new')]) {
    const { records, repository } = await fixture()
    const pending = gate()
    const oldStore = stores({ ...repository, async createPost(input, id) {
      return pending.hold(await repository.createPost(input, id))
    } })
    await oldStore.initialize()
    const old = composer()
    old.view.form.content = '合成已提交正文'
    const key = old.view.draftStorageKey.value
    const saving = old.view.save()
    await pending.ready
    const newStore = stores(repository)
    await newStore.initialize()
    const current = composer()
    current.view.form.content = newer.input.content
    records.set(key, newer)
    pending.release()
    await saving
    assert.deepEqual(records.get(key), newer)
    assert.equal(current.view.form.content, newer.input.content)
    current.stop()
    old.stop()
  }
})

test('R05: read failure during successful cleanup keeps the submitted draft and reports the cleanup failure', async () => {
  const { records, repository } = await fixture()
  const pending = gate()
  const community = stores({ ...repository, async createPost(input, id) {
    return pending.hold(await repository.createPost(input, id))
  } })
  await community.initialize()
  const current = composer()
  current.view.form.content = '合成成功但读取草稿失败'
  const key = current.view.draftStorageKey.value
  const saving = current.view.save()
  await pending.ready
  const submitted = structuredClone(records.get(key))
  const get = uni.getStorageSync
  uni.getStorageSync = (storageKey) => {
    if (storageKey === key)
      throw new Error('synthetic cleanup read failure')
    return get(storageKey)
  }
  pending.release()
  await saving
  assert.deepEqual(records.get(key), submitted)
  assert.equal((await repository.listPosts()).items.length, 1)
  assert.match(current.view.draftStorageIssue.value, /已保存到本机.*未能清除/)
  current.stop()
})

async function reportFixture(count, offsetMode = false) {
  if (offsetMode) {
    const saved = storage()
    const repository = createLocalCommunityRepository(undefined, { admin: true })
    await repository.initialize()
    for (let i = 0; i < count; i++) {
      const target = await repository.createPost({ type: 'dynamic', content: `合成本机举报目标 ${i}` }, `synthetic-local-report-${i}`)
      await repository.report({ targetType: 'post', targetId: target.id, reason: 'other', detail: 'synthetic' })
    }
    return { ...saved, repository }
  }
  const result = await fixture('cloud')
  const admin = [...result.db.collections.get('users').values()][0]
  await result.db.set('users', admin._id, { ...admin, role: 'admin' })
  const target = await result.repository.createPost({ type: 'dynamic', content: '合成举报目标' }, 'synthetic-report-target')
  for (let i = 0; i < count; i++)
    await result.db.set('reports', `synthetic-report-${i}`, { targetType: 'post', targetId: target.id, reason: 'other', detail: 'synthetic', status: 'open', createdAt: Date.now() + i })
  return result
}

for (const offsetMode of [false, true]) {
  for (const count of [21, 40, 41]) {
    test(`R06 ${offsetMode ? 'Local' : 'Cloud'}: ${count} reports finish only after the remaining pages are processed`, async () => {
      const { repository } = await reportFixture(count, offsetMode)
      const community = stores(repository)
      const current = page(Moderation)
      await current.view.load()
      let handled = 0
      while (!current.view.allHandled.value) {
        for (const row of [...community.reports]) {
          await community.resolveReport(row.id, 'dismiss')
          handled++
        }
        if (handled < count) {
          assert.equal(community.reports.length, 0)
          assert.equal(current.view.allHandled.value, false)
          assert.equal(community.reportsHasMore, true)
          await current.view.loadMore()
          assert.ok(community.reports.length > 0)
        }
      }
      assert.equal(handled, count)
      assert.equal((await repository.listReports()).items.length, 0)
      current.stop()
    })
  }
  test(`R06 ${offsetMode ? 'Local' : 'Cloud'}: concurrent resolution invalidates an old page; empty-page failures remain retryable`, async () => {
    const { repository } = await reportFixture(41, offsetMode)
    const pending = gate()
    let delayed = true
    let fail = false
    const community = stores({ ...repository, async listReports(cursor, status) {
      if (fail)
        throw new Error('synthetic next-page failure')
      const result = await repository.listReports(cursor, status)
      if (cursor && delayed) {
        delayed = false
        return pending.hold(result)
      }
      return result
    } })
    const current = page(Moderation)
    await current.view.load()
    const older = current.view.loadMore()
    await pending.ready
    for (const row of [...community.reports])
      await community.resolveReport(row.id, 'dismiss')
    pending.release()
    await older
    assert.equal(community.reports.length, 0)
    assert.equal(current.view.allHandled.value, false)
    fail = true
    await current.view.loadMore()
    assert.match(current.view.loadMoreError.value, /synthetic next-page failure/)
    assert.equal(current.view.allHandled.value, false)
    fail = false
    await current.view.loadMore()
    assert.equal(community.reports.length, 20)
    assert.equal(current.view.loadMoreError.value, '')
    await current.view.loadMore()
    assert.equal(community.reports.length, 21)
    assert.equal(new Set(community.reports.map(row => row.id)).size, 21)
    current.stop()
  })
}

test('R07: unchanged materials preserve checks; replacement, insertion, reorder, shortening, version and withdrawal clear them', async () => {
  const { repository } = await fixture()
  const original = { id: 'synthetic-affair', kind: 'affair', state: 'published', revision: 1, content: { title: '合成事务', materials: ['材料甲', '材料乙', '材料丙'] } }
  for (const replacement of [
    { ...original, content: { ...original.content, materials: ['替换材料', '材料乙', '材料丙'] } },
    { ...original, content: { ...original.content, materials: ['插入材料', ...original.content.materials] } },
    { ...original, content: { ...original.content, materials: ['材料乙', '材料甲', '材料丙'] } },
    { ...original, content: { ...original.content, materials: ['材料甲'] } },
    { ...original, revision: 2 },
    undefined,
  ]) {
    let result = { state: 'published', material: original }
    stores(repository, { mode: 'cloud', async get() {
      return structuredClone(result)
    } })
    const current = page(AffairDetail)
    current.hooks.onLoad({ id: original.id })
    await current.view.refresh()
    current.view.toggleMaterial(0)
    current.view.toggleMaterial(2)
    await current.view.refresh()
    assert.deepEqual(current.view.checkedMaterials.value, [0, 2])
    result = replacement ? { state: 'published', material: replacement } : { state: 'withdrawn' }
    current.hooks.onHide()
    current.hooks.onShow()
    await tick()
    assert.deepEqual(current.view.checkedMaterials.value, [])
    if (replacement)
      assert.match(current.view.checklistNotice.value, /清单已更新/)
    else
      assert.equal(current.view.affair.value, undefined)
    current.hooks.onHide()
    current.stop()
  }
})

for (const mode of ['local', 'cloud']) {
  test(`R02 ${mode}: deletion reconciles detail, every related feed and favorites; repeats never decrement twice`, async () => {
    const { repository } = await fixture(mode)
    const post = await repository.createPost({ type: 'help', content: '合成计数帖子', context }, 'synthetic-count-post')
    const removed = await repository.createComment({ postId: post.id, content: '合成删除回复' }, 'synthetic-count-removed')
    await repository.createComment({ postId: post.id, content: '合成保留回复' }, 'synthetic-count-kept')
    await repository.toggleInteraction(post.id, 'favoritedBy')
    const community = stores(repository)
    await Promise.all([community.load(), community.load({ type: 'help' }), community.load({ context }), community.load({ mine: true })])
    await community.loadFavorites()
    await community.loadComments(post.id)
    await community.deleteComment(removed.id)
    for (let i = 0; i < 2; i++) {
      assert.equal(community.getPost(post.id).commentCount, 1)
      for (const query of [{}, { type: 'help' }, { context }, { mine: true }])
        assert.equal(community.getPosts(query).find(row => row.id === post.id).commentCount, 1)
      assert.equal(community.favorites.items.find(row => row.id === post.id).commentCount, 1)
      assert.equal(community.getComments(post.id).find(row => row.id === removed.id).unavailable, true)
      await community.deleteComment(removed.id)
    }
  })

  test(`R02 ${mode}: off-page and uncached deletion uses the authoritative count, including read failure and lost-response retry`, async () => {
    const { repository } = await fixture(mode)
    const post = await repository.createPost({ type: 'dynamic', content: '合成首屏外回复' }, 'synthetic-offpage-post')
    for (let i = 0; i < 21; i++)
      await repository.createComment({ postId: post.id, content: `合成回复 ${i}` }, `synthetic-offpage-${i}`)
    const firstPage = await repository.listComments(post.id)
    assert.equal(firstPage.hasMore, true)
    const removed = (await repository.listComments(post.id, firstPage.cursor)).items[0]
    assert.ok(removed, 'select a real second-page comment, independent of equal timestamps and random ID order')
    let failCount = true
    let lostResponse = true
    const community = stores({ ...repository, async getPost(id) {
      if (failCount)
        throw new Error('synthetic count read failure')
      return repository.getPost(id)
    }, async deleteComment(id) {
      await repository.deleteComment(id)
      if (lostResponse) {
        lostResponse = false
        throw new Error('synthetic deletion response lost')
      }
    } })
    await community.load()
    await community.loadComments(post.id)
    assert.equal(community.getComments(post.id).some(row => row.id === removed.id), false)
    await assert.rejects(community.deleteComment(removed.id), /response lost/)
    await community.deleteComment(removed.id)
    assert.equal((await repository.getPost(post.id)).commentCount, 20)
    assert.match(community.commentCountIssues[post.id], /已删除.*待同步/)
    failCount = false
    await community.load()
    assert.equal(community.getPosts().find(row => row.id === post.id).commentCount, 20)
    assert.equal(community.commentCountIssues[post.id], undefined)
    await community.loadPost(post.id)
    assert.equal(community.getPost(post.id).commentCount, 20)
    // A fresh store has neither the parent nor the comment cached.
    const fresh = stores(repository)
    await fresh.deleteComment(removed.id)
    assert.equal(fresh.getPost(post.id).commentCount, 20)
  })
}

test('R04 Local: posts and comments replay after repository reconstruction with one atomic snapshot record', async () => {
  const { records, repository } = await fixture()
  const input = { type: 'help', content: '合成持久幂等', context }
  const post = await repository.createPost(input, 'synthetic-durable-post')
  const commentInput = { postId: post.id, content: '合成持久回复' }
  const comment = await repository.createComment(commentInput, 'synthetic-durable-comment')
  const second = createLocalCommunityRepository()
  assert.equal((await second.createPost(input, 'synthetic-durable-post')).id, post.id)
  assert.equal((await second.createComment(commentInput, 'synthetic-durable-comment')).id, comment.id)
  assert.equal((await second.listPosts()).items.length, 1)
  assert.equal((await second.listComments(post.id)).items.length, 1)
  assert.equal((await second.getPost(post.id)).commentCount, 1)
  assert.equal(Object.keys(records.get(COMMUNITY_STORAGE_KEY).publicationRequests).length, 2)
  assert.ok(parseCommunitySnapshot(records.get(COMMUNITY_STORAGE_KEY)))
  await assert.rejects(second.createPost({ ...input, content: '合成不同意图' }, 'synthetic-durable-post'), { code: 'CONFLICT' })
  await assert.rejects(second.createPost({ ...input, type: 'dynamic' }, 'synthetic-durable-post'), { code: 'CONFLICT' })
  await assert.rejects(second.createComment({ ...commentInput, content: '合成不同回复' }, 'synthetic-durable-comment'), { code: 'CONFLICT' })
  await assert.rejects(second.createComment({ ...commentInput, replyToCommentId: comment.id }, 'synthetic-durable-comment'), { code: 'CONFLICT' })
  await second.deleteComment(comment.id)
  await assert.rejects(createLocalCommunityRepository().createComment(commentInput, 'synthetic-durable-comment'), { code: 'NOT_FOUND' })
  await second.deletePost(post.id)
  await assert.rejects(createLocalCommunityRepository().createPost(input, 'synthetic-durable-post'), { code: 'POST_DELETED' })
  assert.equal((await second.listPosts()).items.length, 0)
})

test('R04 Local: two repository instances recheck durable intent after asynchronous moderation for posts and replies', async () => {
  storage()
  for (const kind of ['post', 'comment']) {
    const pending = gate()
    let first = true
    const moderation = { async check() {
      if (first) {
        first = false
        await pending.hold('pass')
      }
      return 'pass'
    } }
    const slow = createLocalCommunityRepository(moderation)
    const fast = createLocalCommunityRepository()
    const target = kind === 'comment' ? await fast.createPost({ type: 'dynamic', content: '合成并发回复目标' }, 'synthetic-concurrent-target') : undefined
    const input = kind === 'post' ? { type: 'dynamic', content: '合成并发幂等' } : { postId: target.id, content: '合成并发幂等' }
    const create = repo => kind === 'post' ? repo.createPost(input, 'synthetic-concurrent') : repo.createComment(input, 'synthetic-concurrent')
    const old = create(slow)
    await pending.ready
    const current = await create(fast)
    pending.release()
    assert.equal((await old).id, current.id)
    assert.equal(kind === 'post' ? (await fast.listPosts()).items.filter(row => row.content === input.content).length : (await fast.listComments(target.id)).items.length, 1)
  }
})

test('R04 Local: failed storage commits neither business data nor request records; retry after reconstruction commits once', async () => {
  for (const kind of ['post', 'comment']) {
    const { records, repository } = await fixture()
    const target = kind === 'comment' ? await repository.createPost({ type: 'dynamic', content: '合成失败回复目标' }, 'synthetic-failure-target') : undefined
    const input = kind === 'post' ? { type: 'dynamic', content: '合成失败后重试' } : { postId: target.id, content: '合成失败后重试' }
    const create = repo => kind === 'post' ? repo.createPost(input, 'synthetic-write-fail') : repo.createComment(input, 'synthetic-write-fail')
    const before = structuredClone(records.get(COMMUNITY_STORAGE_KEY))
    const set = uni.setStorageSync
    uni.setStorageSync = () => {
      throw new Error('synthetic commit failure')
    }
    await assert.rejects(create(repository), /保存失败/)
    assert.deepEqual(records.get(COMMUNITY_STORAGE_KEY), before)
    uni.setStorageSync = set
    const second = createLocalCommunityRepository()
    const created = await create(second)
    assert.equal((await create(createLocalCommunityRepository())).id, created.id)
  }
})

test('R04 Local: legacy snapshots retain content and migrate on write; malformed request records protect all data', async () => {
  const { records, repository } = await fixture()
  const post = await repository.createPost({ type: 'help', content: '合成旧版内容' }, 'synthetic-legacy-original')
  await repository.updateProfile({ nickname: '合成本机同学' })
  await repository.updatePost(post.id, { type: 'help', content: '合成旧版编辑内容' }, 0)
  const legacy = structuredClone(records.get(COMMUNITY_STORAGE_KEY))
  delete legacy.publicationRequests
  records.set(COMMUNITY_STORAGE_KEY, legacy)
  const second = createLocalCommunityRepository()
  const input = { type: 'dynamic', content: '合成迁移后发布' }
  const created = await second.createPost(input, 'synthetic-migrated')
  const migrated = records.get(COMMUNITY_STORAGE_KEY)
  assert.deepEqual(migrated.currentUserProfile, legacy.currentUserProfile)
  assert.deepEqual(migrated.postChanges, legacy.postChanges)
  assert.deepEqual(migrated.posts.find(row => row.id === post.id), legacy.posts[0])
  assert.equal((await createLocalCommunityRepository().createPost(input, 'synthetic-migrated')).id, created.id)
  for (const malformed of [false, { 'post:me:synthetic': { id: 'synthetic', fingerprint: 'bad json' } }, { 'post:other:synthetic': { id: 'synthetic', fingerprint: JSON.stringify(input) } }]) {
    const broken = { ...migrated, publicationRequests: malformed }
    records.set(COMMUNITY_STORAGE_KEY, broken)
    await assert.rejects(createLocalCommunityRepository().createPost(input, 'synthetic-protected'), /读取异常/)
    assert.deepEqual(records.get(COMMUNITY_STORAGE_KEY), broken)
  }
})

test('R04 Local: failed reads do not overwrite a durable request or its business record', async () => {
  const { records, repository } = await fixture()
  const input = { type: 'dynamic', content: '合成读失败重放保护' }
  const created = await repository.createPost(input, 'synthetic-read-fail')
  const before = structuredClone(records.get(COMMUNITY_STORAGE_KEY))
  const get = uni.getStorageSync
  uni.getStorageSync = () => {
    throw new Error('synthetic snapshot read failure')
  }
  await assert.rejects(createLocalCommunityRepository().createPost(input, 'synthetic-read-fail'), /读取异常/)
  assert.deepEqual(records.get(COMMUNITY_STORAGE_KEY), before)
  uni.getStorageSync = get
  assert.equal((await createLocalCommunityRepository().createPost(input, 'synthetic-read-fail')).id, created.id)
})

test('R05: matching request ID with changed snapshot and identity changes both preserve newer drafts', async () => {
  for (const changeIdentity of [false, true]) {
    const { records, repository } = await fixture()
    const pending = gate()
    const community = stores({ ...repository, async createPost(input, id) {
      return pending.hold(await repository.createPost(input, id))
    } })
    await community.initialize()
    const current = composer()
    current.view.form.content = '合成提交快照'
    const key = current.view.draftStorageKey.value
    const saving = current.view.save()
    await pending.ready
    const submitted = records.get(key)
    const newer = draft('合成不同快照', submitted.requestId)
    records.set(key, newer)
    if (changeIdentity) {
      const nextKey = postDraftKey('local', '', 'synthetic-other-user')
      records.set(nextKey, draft('合成其他身份草稿'))
      community.currentUser = { ...community.currentUser, id: 'synthetic-other-user' }
      assert.equal(current.view.draftStorageBlocked.value, true)
      current.view.form.content = '合成仍保留的内存输入'
    }
    pending.release()
    await saving
    assert.deepEqual(records.get(key), newer)
    if (changeIdentity) {
      assert.equal(current.view.form.content, '合成仍保留的内存输入')
      assert.equal(records.get(current.view.draftStorageKey.value).input.content, '合成其他身份草稿')
    }
    current.stop()
  }
})

for (const reverse of [false, true]) {
  test(`R01: all five entry queries coexist when replies arrive ${reverse ? 'backwards' : 'forwards'}`, async () => {
    const { repository } = await fixture('cloud')
    await repository.createPost({ type: 'dynamic', content: '合成五路动态', context }, 'synthetic-five-dynamic')
    await repository.createPost({ type: 'help', content: '合成五路求助', context }, 'synthetic-five-help')
    const gates = queries.map(() => gate())
    const firstReads = new Set()
    const community = stores({ ...repository, async listPosts(query) {
      const result = await repository.listPosts(query)
      const index = queries.findIndex(item => postQueryKey(item) === postQueryKey(query))
      if (!firstReads.has(index)) {
        firstReads.add(index)
        return gates[index].hold(result)
      }
      return result
    } })
    const requests = []
    for (const [index, query] of queries.entries()) {
      requests.push(community.load(query))
      await gates[index].ready
    }
    const order = [...queries.keys()]
    for (const index of reverse ? order.reverse() : order) {
      gates[index].release()
      await requests[index]
    }
    for (const query of queries)
      assert.deepEqual(community.getPosts(query).map(item => item.id), (await repository.listPosts(query)).items.map(item => item.id))
  })
}

test('R06: the real template keeps paging and failure retry outside the nonempty report list', () => {
  const { descriptor } = parse(readFileSync(new URL('../src/pages/community/moderation.vue', import.meta.url), 'utf8'))
  const root = descriptor.template.ast.children.find(node => node.tag === 'view')
  const status = root.children.find(node => node.props?.some(prop => prop.name === 'class' && prop.value?.content === 'page-status'))
  assert.ok(status, 'pagination must be a sibling of the list so it remains visible when the list is empty')
  assert.ok(status.children.some(node => node.tag === 'button' && node.props.some(prop => prop.exp?.content === 'loadMoreError')))
  assert.ok(status.children.some(node => node.tag === 'button' && node.props.some(prop => prop.exp?.content === 'store.reportsHasMore')))
  const complete = root.children.find(node => node.tag === 'CampusState' && node.props.some(prop => prop.exp?.content === 'allHandled'))
  assert.ok(complete)
})

test('R04 Local: racing different intents with the same ID conflict after moderation instead of committing twice', async () => {
  for (const kind of ['post', 'comment']) {
    const { repository: fast } = await fixture()
    const pending = gate()
    const slow = createLocalCommunityRepository({ async check() {
      await pending.hold('pass')
      return 'pass'
    } })
    const target = kind === 'comment' ? await fast.createPost({ type: 'dynamic', content: '合成意图冲突目标' }, 'synthetic-conflict-target') : undefined
    const input = kind === 'post' ? { type: 'dynamic', content: '合成较旧意图' } : { postId: target.id, content: '合成较旧意图' }
    const older = kind === 'post' ? slow.createPost(input, 'synthetic-racing-intent') : slow.createComment(input, 'synthetic-racing-intent')
    const rejected = assert.rejects(older, { code: 'CONFLICT' })
    await pending.ready
    const newer = { ...input, content: '合成最终意图' }
    if (kind === 'post')
      await fast.createPost(newer, 'synthetic-racing-intent')
    else
      await fast.createComment(newer, 'synthetic-racing-intent')
    pending.release()
    await rejected
    const items = kind === 'post' ? (await fast.listPosts()).items : (await fast.listComments(target.id)).items
    assert.deepEqual(items.map(row => row.content), ['合成最终意图'])
  }
})
