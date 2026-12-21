/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createLocalCommunityRepository, COMMUNITY_STORAGE_KEY } = await import('../src/repositories/community/local.ts')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')

// Synthetic values only. No device storage, network or database is accessed.
const userId = 'synthetic-recovery-user'
const markerKey = `nanyue:community:cloud-marks:v1:synthetic-recovery-env:${userId}`
const user = { publicUserId: userId, displayName: '合成同学', profileSource: 'self_reported', role: 'user' }
const post = { id: 'synthetic-post', authorId: 'me', type: 'dynamic', content: '合成内容', createdAt: '2026-10-01T00:00:00.000Z', likedBy: ['me'], favoritedBy: ['me'] }
function localSnapshot() {
  return {
    version: 1,
    currentUserId: 'me',
    currentUserProfile: { nickname: '合成本机同学', major: '合成专业' },
    posts: [structuredClone(post)],
    comments: [{ id: 'synthetic-comment', postId: post.id, authorId: 'me', content: '合成评论', createdAt: post.createdAt }],
    publicationRequests: { 'post:me:synthetic-request': { id: post.id, fingerprint: JSON.stringify({ type: post.type, content: post.content }) } },
    removedPosts: { 'synthetic-removed': 'deleted' },
  }
}
function storage() {
  const records = new Map()
  const writes = []
  const modals = []
  const controls = { readFailure: false, backupFailure: false, backupMismatch: false, resetFailure: false, confirm: false, beforeConfirm: undefined }
  let reads = 0
  globalThis.uni = {
    getStorageSync(key) {
      reads++
      if (controls.readFailure)
        throw new Error('Synthetic read failure')
      const value = structuredClone(records.get(key) ?? '')
      if (controls.backupMismatch && key.includes(':backup:'))
        return { ...value, raw: 'synthetic-mismatched-backup' }
      return value
    },
    setStorageSync(key, value) {
      if ((controls.backupFailure && key.includes(':backup:')) || (controls.resetFailure && key === markerKey))
        throw new Error('Synthetic write failure')
      writes.push(key)
      records.set(key, structuredClone(value))
    },
    async showModal(input) {
      modals.push(input)
      await controls.beforeConfirm?.()
      return { confirm: controls.confirm, cancel: !controls.confirm }
    },
  }
  return { records, writes, modals, controls, reads: () => reads }
}
function store(repository) {
  setActivePinia(createPinia())
  globalThis.__campusTestCommunityRepository = repository
  return useCommunityStore()
}
function cloud(options = {}) {
  const actions = []
  const repository = createCloudCommunityRepository(async (action) => {
    actions.push(action)
    const dto = { id: post.id, category: post.type, content: post.content, createdAt: post.createdAt, commentCount: 1, author: { ...user, role: undefined } }
    if (action === 'bootstrapCurrentUser' || action === 'updateMyCommunityProfile')
      return { ok: true, data: options.currentUser?.() ?? user }
    if (action === 'listPosts')
      return { ok: true, data: { items: [dto], hasMore: false } }
    if (action === 'getPost')
      return options.detail ? options.detail({ ok: true, data: dto }) : { ok: true, data: dto }
    throw new Error(`Unexpected synthetic action: ${action}`)
  }, 'synthetic-recovery-env')
  return { repository, actions }
}
function backups(records) {
  return [...records.entries()].filter(([key]) => key.includes(':backup:'))
}

function pausedResponse() {
  let release
  let entered
  const ready = new Promise(resolve => entered = resolve)
  const waiting = new Promise(resolve => release = resolve)
  return {
    ready,
    release: () => release(),
    async hold(value) {
      entered()
      await waiting
      return value
    },
  }
}

for (const field of ['likedBy', 'favoritedBy']) {
  for (const recovery of ['failed-reread', 'successful-reread', 'repaired-after-failure', 'confirmed-reset', 'initialize-identity', 'profile-identity', 'identity-round-trip']) {
    test(`pending ${field} cannot write after ${recovery} while its cloud response is paused`, async () => {
      const f = storage()
      const original = { likedBy: [post.id], favoritedBy: [post.id], unknown: { preserved: true } }
      f.records.set(markerKey, original)
      const otherUser = { ...user, publicUserId: 'synthetic-other-identity' }
      const otherKey = 'nanyue:community:cloud-marks:v1:synthetic-recovery-env:synthetic-other-identity'
      const otherMarkers = { likedBy: ['synthetic-other-post'], favoritedBy: ['synthetic-other-post'] }
      f.records.set(otherKey, otherMarkers)
      let actor = user
      const delayed = pausedResponse()
      let pause = true
      const { repository } = cloud({
        currentUser: () => actor,
        detail: value => pause ? delayed.hold(value) : value,
      })
      const community = store(repository)
      await community.load()
      const operation = repository.toggleInteraction(post.id, field)
      // Attach the rejection handler before releasing the paused response.
      const rejected = assert.rejects(operation, recovery === 'failed-reread' ? /状态暂无法确认/ : /标记或身份已变化/)
      await delayed.ready
      assert.deepEqual(f.writes, [])

      if (['failed-reread', 'repaired-after-failure', 'confirmed-reset'].includes(recovery)) {
        f.controls.readFailure = true
        await assert.rejects(community.retryInteractions(), /状态暂无法确认/)
        assert.deepEqual(f.records.get(markerKey), original)
        assert.deepEqual(f.writes, [])
        if (recovery !== 'failed-reread') {
          f.controls.readFailure = false
          // Recovery's own favorite reads must not wait on the paused toggle.
          pause = false
          if (recovery === 'confirmed-reset') {
            f.controls.confirm = true
            await community.resetInteractions()
            assert.deepEqual(f.records.get(markerKey), { likedBy: [], favoritedBy: [] })
            assert.deepEqual(backups(f.records)[0][1].raw, original)
            assert.equal(f.modals.length, 1)
          }
          else {
            await community.retryInteractions()
            assert.equal(community.interactionIssue, '')
            assert.deepEqual(f.records.get(markerKey), original)
          }
        }
      }
      else if (recovery === 'successful-reread') {
        // Even an unchanged successful reread invalidates earlier operations.
        repository.localInteractions.retry()
        assert.equal(repository.localInteractions.issue(), '')
      }
      else {
        actor = otherUser
        if (recovery === 'profile-identity')
          await repository.updateProfile({ nickname: '合成其他同学' })
        else
          await repository.initialize()
        assert.deepEqual(repository.favoriteIds(), otherMarkers.favoritedBy)
        if (recovery === 'identity-round-trip') {
          actor = user
          await repository.initialize()
          assert.deepEqual(repository.favoriteIds(), original.favoritedBy)
        }
      }

      const writesBeforeResponse = [...f.writes]
      const recordsBeforeResponse = structuredClone(f.records)
      delayed.release()
      await rejected
      assert.deepEqual(f.writes, writesBeforeResponse)
      assert.deepEqual(f.records, recordsBeforeResponse)
      assert.deepEqual(f.records.get(otherKey), otherMarkers)
      assert.deepEqual(f.records.get(markerKey), recovery === 'confirmed-reset' ? { likedBy: [], favoritedBy: [] } : original)
      if (recovery === 'failed-reread')
        assert.match(community.interactionIssue, /状态暂无法确认/)
      assert.equal(community.getPostQuery().items.length, 1)
    })
  }
}

test('store retry reaches local repository storage after first-read failure and preserves the entire original snapshot', async () => {
  const f = storage()
  const original = localSnapshot()
  f.records.set(COMMUNITY_STORAGE_KEY, original)
  f.controls.readFailure = true
  const repository = createLocalCommunityRepository()
  let retries = 0
  const retry = repository.retry
  repository.retry = () => {
    retries++
    retry()
  }
  const community = store(repository)
  await assert.rejects(community.load(), /读取异常/)
  assert.equal(community.loaded, false)
  assert.match(community.storageIssue, /读取异常/)
  const failedReads = f.reads()
  f.controls.readFailure = false
  await community.retryLoad()
  assert.equal(retries, 1)
  assert.ok(f.reads() > failedReads)
  assert.equal(community.loaded, true)
  assert.equal(community.storageIssue, '')
  assert.equal(community.getPostQuery().error, '')
  assert.equal(community.currentUser.nickname, original.currentUserProfile.nickname)
  assert.deepEqual(community.getPostQuery().items.map(item => item.id), [post.id])
  assert.deepEqual((await repository.listComments(post.id)).items, original.comments)
  assert.deepEqual(repository.snapshot().publicationRequests, original.publicationRequests)
  assert.deepEqual(repository.snapshot().removedPosts, original.removedPosts)
  assert.deepEqual(repository.favoriteIds(), [post.id])
  assert.deepEqual(f.records.get(COMMUNITY_STORAGE_KEY), original)
  assert.deepEqual(f.writes, [])
})

test('persistent local failure remains explicit through repeated retries and blocks writes', async () => {
  const f = storage()
  const original = localSnapshot()
  f.records.set(COMMUNITY_STORAGE_KEY, original)
  f.controls.readFailure = true
  const repository = createLocalCommunityRepository()
  const community = store(repository)
  await assert.rejects(community.load(), /读取异常/)
  for (let index = 0; index < 3; index++) {
    await assert.rejects(community.retryLoad(), /读取异常/)
    assert.equal(community.loaded, false)
    assert.match(community.storageIssue, /读取异常/)
    assert.match(community.getPostQuery().error, /读取异常/)
  }
  await assert.rejects(repository.toggleInteraction(post.id, 'favoritedBy'), /读取异常/)
  assert.deepEqual(f.records.get(COMMUNITY_STORAGE_KEY), original)
  assert.deepEqual(f.writes, [])
})

test('local initialize itself rereads failed storage and a later failure preserves its last confirmed snapshot', async () => {
  const f = storage()
  const original = localSnapshot()
  f.records.set(COMMUNITY_STORAGE_KEY, original)
  const repository = createLocalCommunityRepository()
  f.controls.readFailure = true
  await assert.rejects(repository.initialize(), /读取异常/)
  f.controls.readFailure = false
  await repository.initialize()
  const confirmed = structuredClone(repository.snapshot())
  f.controls.readFailure = true
  repository.retry()
  assert.deepEqual(repository.snapshot(), confirmed)
  await assert.rejects(repository.listPosts(), /读取异常/)
  f.controls.readFailure = false
  repository.retry()
  await repository.initialize()
  assert.deepEqual(repository.snapshot(), confirmed)
  assert.deepEqual(f.records.get(COMMUNITY_STORAGE_KEY), original)
  assert.deepEqual(f.writes, [])
})

test('cloud public initialization and content survive transient marker reads; explicit retry restores the original marks', async () => {
  const f = storage()
  const original = { likedBy: [post.id], favoritedBy: [post.id, 'synthetic-other'], extra: 'preserve-original' }
  f.records.set(markerKey, original)
  f.controls.readFailure = true
  const { repository } = cloud()
  const community = store(repository)
  await community.load()
  assert.equal(community.loaded, true)
  assert.equal(community.storageIssue, '')
  assert.match(community.interactionIssue, /状态暂无法确认/)
  assert.deepEqual(community.getPostQuery().items.map(item => item.id), [post.id])
  await assert.rejects(community.loadFavorites(), /状态暂无法确认/)
  assert.match(community.favorites.error, /状态暂无法确认/)
  await assert.rejects(repository.toggleInteraction(post.id, 'likedBy'), /状态暂无法确认/)
  f.controls.readFailure = false
  await community.retryInteractions()
  assert.equal(community.interactionIssue, '')
  assert.equal(community.favorites.error, '')
  assert.deepEqual(repository.favoriteIds(), original.favoritedBy)
  assert.deepEqual(community.getPostQuery().items[0].likedBy, [userId])
  assert.deepEqual(community.getPostQuery().items[0].favoritedBy, [userId])
  assert.deepEqual(f.records.get(markerKey), original)
  assert.deepEqual(f.writes, [])
})

test('persistent cloud marker failure keeps public content usable and favorites explicitly unavailable without writes', async () => {
  const f = storage()
  const original = { likedBy: [], favoritedBy: [post.id] }
  f.records.set(markerKey, original)
  f.controls.readFailure = true
  const { repository } = cloud()
  const community = store(repository)
  await community.load()
  for (let index = 0; index < 3; index++) {
    await assert.rejects(community.retryInteractions(), /状态暂无法确认/)
    await community.load()
    assert.equal(community.storageIssue, '')
    assert.equal(community.getPostQuery().items.length, 1)
    assert.match(community.favorites.error, /状态暂无法确认/)
  }
  await assert.rejects(community.resetInteractions(), /备份失败/)
  assert.deepEqual(f.modals, [])
  assert.deepEqual(f.records.get(markerKey), original)
  assert.deepEqual(f.writes, [])
})

for (const damaged of [{ likedBy: [], favoritedBy: [42] }, { likedBy: 'bad', favoritedBy: [] }, { likedBy: [], favoritedBy: [''] }, {}, [], 'damaged-marks', 42, 0, false]) {
  test(`malformed cloud marks (${JSON.stringify(damaged)}) stay isolated and are never interpreted as normal empty favorites`, async () => {
    const f = storage()
    f.records.set(markerKey, damaged)
    const { repository } = cloud()
    const community = store(repository)
    await community.load()
    assert.equal(community.loaded, true)
    assert.equal(community.storageIssue, '')
    assert.equal(community.getPostQuery().items.length, 1)
    assert.throws(() => repository.favoriteIds(), /状态暂无法确认/)
    await assert.rejects(community.loadFavorites(), /状态暂无法确认/)
    assert.match(community.favorites.error, /状态暂无法确认/)
    await assert.rejects(community.retryInteractions(), /状态暂无法确认/)
    await assert.rejects(repository.toggleInteraction(post.id, 'favoritedBy'), /状态暂无法确认/)
    assert.deepEqual(f.records.get(markerKey), damaged)
    assert.deepEqual(f.writes, [])
  })
}

test('normal favorites and absent marks load normally without hydration writes', async () => {
  for (const original of [undefined, { likedBy: [post.id], favoritedBy: [post.id] }, { likedBy: [], favoritedBy: [] }]) {
    const f = storage()
    if (original)
      f.records.set(markerKey, original)
    const { repository } = cloud()
    const community = store(repository)
    await community.load()
    await community.loadFavorites()
    assert.equal(community.interactionIssue, '')
    assert.equal(community.favorites.error, '')
    assert.deepEqual(community.favorites.items.map(item => item.id), original?.favoritedBy ?? [])
    assert.deepEqual(community.getPostQuery().items[0].likedBy, original?.likedBy.length ? [userId] : [])
    assert.deepEqual(f.writes, [])
    assert.deepEqual(f.records.get(markerKey), original)
  }
})

test('favorites reload rereads repaired markers and normal toggles save only the intended change', async () => {
  const f = storage()
  f.records.set(markerKey, { likedBy: [], favoritedBy: 'synthetic-corruption' })
  const { repository } = cloud()
  const community = store(repository)
  await community.load()
  await assert.rejects(community.loadFavorites(), /状态暂无法确认/)
  const repaired = { likedBy: [post.id], favoritedBy: [post.id] }
  f.records.set(markerKey, repaired)
  await community.loadFavorites()
  assert.equal(community.interactionIssue, '')
  assert.equal(community.favorites.error, '')
  assert.deepEqual(community.favorites.items.map(item => item.id), [post.id])
  assert.deepEqual(f.records.get(markerKey), repaired)
  assert.deepEqual(f.writes, [])
  await community.toggleInteraction(post.id, 'favoritedBy')
  assert.deepEqual(f.records.get(markerKey), { likedBy: [post.id], favoritedBy: [] })
  assert.deepEqual(f.writes, [markerKey])
})

test('reset requires a verified backup capability and cannot silently clear markers', async () => {
  const f = storage()
  const damaged = 'synthetic-corruption'
  f.records.set(markerKey, damaged)
  const { repository } = cloud()
  await repository.initialize()
  assert.throws(() => repository.localInteractions.reset('unverified-backup'), /先完成备份/)
  assert.deepEqual(f.records.get(markerKey), damaged)
  assert.deepEqual(f.writes, [])
})

test('confirmed reset first verifies a recoverable original backup and keeps it intact after reset', async () => {
  const f = storage()
  const damaged = { likedBy: [post.id], favoritedBy: 'synthetic-corruption', unknown: { preserve: ['all-original-fields'] } }
  f.records.set(markerKey, damaged)
  const { repository } = cloud()
  const community = store(repository)
  await community.load()
  f.controls.confirm = true
  f.controls.beforeConfirm = () => {
    assert.deepEqual(f.records.get(markerKey), damaged)
    assert.deepEqual(backups(f.records)[0][1].raw, damaged)
    assert.deepEqual(f.writes, [backups(f.records)[0][0]])
    assert.match(f.modals[0].content, /已保存并校验原始标记备份/)
  }
  await community.resetInteractions()
  assert.equal(f.modals.length, 1)
  assert.deepEqual(f.records.get(markerKey), { likedBy: [], favoritedBy: [] })
  assert.deepEqual(backups(f.records)[0][1].raw, damaged)
  assert.equal(community.interactionIssue, '')
  assert.equal(community.favorites.error, '')
  assert.equal(community.getPostQuery().items.length, 1)
  assert.equal(community.interactionRecoveryPending, false)
})

test('canceling reset preserves the original markers and the verified backup', async () => {
  const f = storage()
  const damaged = 'synthetic-corruption'
  f.records.set(markerKey, damaged)
  const community = store(cloud().repository)
  await community.load()
  await community.resetInteractions()
  assert.equal(f.modals.length, 1)
  assert.match(community.interactionIssue, /状态暂无法确认/)
  assert.deepEqual(f.records.get(markerKey), damaged)
  assert.equal(backups(f.records).length, 1)
  assert.deepEqual(backups(f.records)[0][1].raw, damaged)
  assert.deepEqual(f.writes, [backups(f.records)[0][0]])
})

for (const failure of ['backupFailure', 'backupMismatch']) {
  test(`${failure} prevents both confirmation and reset`, async () => {
    const f = storage()
    const damaged = { favoritedBy: 'synthetic-corruption', likedBy: [] }
    f.records.set(markerKey, damaged)
    f.controls[failure] = true
    f.controls.confirm = true
    const community = store(cloud().repository)
    await community.load()
    await assert.rejects(community.resetInteractions(), /备份失败/)
    assert.deepEqual(f.modals, [])
    assert.deepEqual(f.records.get(markerKey), damaged)
    assert.equal(f.writes.includes(markerKey), false)
    assert.equal(community.interactionRecoveryPending, false)
  })
}

for (const changed of ['source', 'backup']) {
  test(`a ${changed} change during confirmation prevents reset`, async () => {
    const f = storage()
    const damaged = { favoritedBy: 'synthetic-corruption', likedBy: [] }
    const replacement = { likedBy: [post.id], favoritedBy: [post.id] }
    f.records.set(markerKey, damaged)
    const community = store(cloud().repository)
    await community.load()
    f.controls.confirm = true
    f.controls.beforeConfirm = () => {
      if (changed === 'source')
        f.records.set(markerKey, replacement)
      else
        f.records.set(backups(f.records)[0][0], { raw: 'changed' })
    }
    await assert.rejects(community.resetInteractions(), /已变化/)
    assert.equal(f.writes.includes(markerKey), false)
    assert.deepEqual(f.records.get(markerKey), changed === 'source' ? replacement : damaged)
    assert.equal(community.getPostQuery().items.length, 1)
  })
}

test('reset write failure retains the original and its backup, while public content remains available', async () => {
  const f = storage()
  const damaged = { favoritedBy: 'synthetic-corruption', likedBy: [] }
  f.records.set(markerKey, damaged)
  const community = store(cloud().repository)
  await community.load()
  f.controls.confirm = true
  f.controls.resetFailure = true
  await assert.rejects(community.resetInteractions(), /重置失败/)
  assert.deepEqual(f.records.get(markerKey), damaged)
  assert.deepEqual(backups(f.records)[0][1].raw, damaged)
  assert.match(community.interactionIssue, /状态暂无法确认/)
  assert.equal(community.getPostQuery().items.length, 1)
})

test('a read failure after confirmation leaves both source and verified backup untouched', async () => {
  const f = storage()
  const damaged = 'synthetic-corruption'
  f.records.set(markerKey, damaged)
  const community = store(cloud().repository)
  await community.load()
  f.controls.confirm = true
  f.controls.beforeConfirm = () => {
    f.controls.readFailure = true
  }
  await assert.rejects(community.resetInteractions(), /Synthetic read failure/)
  assert.deepEqual(f.records.get(markerKey), damaged)
  assert.deepEqual(backups(f.records)[0][1].raw, damaged)
  assert.equal(f.writes.includes(markerKey), false)
  assert.equal(community.interactionRecoveryPending, false)
})

test('local profile confirmation preserves the previous profile and confirmed state across reloads', async () => {
  const f = storage()
  f.records.set(COMMUNITY_STORAGE_KEY, localSnapshot())
  const open = () => createLocalCommunityRepository(undefined, { profileSetupRequired: true })
  const repository = open()
  const previous = await repository.initialize()
  assert.equal(previous.nickname, '合成本机同学')
  assert.equal(previous.profileSetupRequired, true)
  const post = { type: 'dynamic', content: '合成资料门槛测试' }
  const comment = { postId: 'synthetic-post', content: '候选公开评论' }
  await assert.rejects(repository.createPost(post, 'profile-post'), { code: 'PROFILE_SETUP_REQUIRED' })
  await assert.rejects(repository.createComment(comment, 'profile-comment'), { code: 'PROFILE_SETUP_REQUIRED' })

  const profile = { nickname: '就地测试昵称', avatar: 'data:image/jpeg;base64,/9j/AA==', completeProfileSetup: true }
  await assert.rejects(repository.updateProfile({ ...profile, nickname: '微信用户' }), { code: 'INVALID_INPUT' })
  await assert.rejects(repository.updateProfile({ ...profile, avatar: undefined }), { code: 'INVALID_INPUT' })
  assert.equal((await repository.initialize()).nickname, previous.nickname)
  const saved = await repository.updateProfile(profile)
  assert.equal(saved.profileSetupComplete, true)
  assert.equal(saved.profileSetupRequired, undefined)

  const reopened = open()
  assert.equal((await reopened.initialize()).nickname, profile.nickname)
  assert.equal((await reopened.initialize()).profileSetupComplete, true)
  const published = await reopened.createPost(post, 'profile-post')
  await reopened.createComment(comment, 'profile-comment')
  const edited = await reopened.updateProfile({ nickname: '自行修改昵称', avatar: null })
  assert.equal(edited.nickname, '自行修改昵称')
  assert.equal(edited.profileSetupComplete, true)
  assert.equal(edited.profileSetupRequired, true)
  assert.equal((await reopened.createPost(post, 'profile-post')).id, published.id)
  await assert.rejects(reopened.createPost(post, 'profile-next-post'), { code: 'PROFILE_SETUP_REQUIRED' })
})
