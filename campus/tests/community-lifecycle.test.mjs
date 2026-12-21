/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import './helpers/app-loader.mjs'

const { createLocalCommunityRepository, COMMUNITY_STORAGE_KEY } = await import('../src/repositories/community/local.ts')
const { canEditPost, sortPosts, statusLabel } = await import('../src/utils/community.ts')

function storage() {
  const records = new Map()
  globalThis.uni = { getStorageSync: key => structuredClone(records.get(key) ?? ''), setStorageSync: (key, value) => records.set(key, structuredClone(value)) }
  return records
}

test('normal Local starts empty as an unverified ordinary user and reset does not invent activity', async () => {
  storage()
  const repository = createLocalCommunityRepository()
  const user = await repository.initialize()
  assert.equal(user.role, 'user')
  assert.equal(user.major, undefined)
  assert.equal(user.profileSource, 'self_reported')
  assert.deepEqual((await repository.listPosts()).items, [])
  assert.deepEqual((await repository.listNotifications()).items, [])
  await assert.rejects(repository.listReports(), /管理员权限/)
  await repository.createPost({ type: 'dynamic', content: '自己的本机内容' }, 'post')
  repository.reset()
  repository.resetMessages()
  assert.deepEqual((await repository.listPosts()).items, [])
  assert.deepEqual((await repository.listNotifications()).items, [])
})

test('Local historical edits retain timestamps, bounded change records and fixed categories', async () => {
  const records = storage()
  const old = { id: 'historic', authorId: 'me', type: 'activity', content: '历史活动', eventTime: '今晚', createdAt: '2026-01-01T00:00:00.000Z', status: 'upcoming', likedBy: [], favoritedBy: [] }
  records.set(COMMUNITY_STORAGE_KEY, { version: 1, currentUserId: 'me', posts: [old], comments: [] })
  const repository = createLocalCommunityRepository()
  await repository.initialize()
  assert.equal(canEditPost(old), true)
  assert.equal(statusLabel(old), '待开始')
  await assert.rejects(repository.updatePost(old.id, { type: 'dynamic', content: '换类型' }, 0), { code: 'CONFLICT' })
  for (let index = 0; index < 22; index++)
    await repository.updatePost(old.id, { type: 'activity', content: `历史更新 ${index}`, eventTime: '日期尚未确认' }, index)
  const post = await repository.getPost(old.id)
  assert.equal(post.createdAt, old.createdAt)
  assert.equal(post.content, '历史更新 21')
  assert.equal(repository.snapshot().postChanges.length, 20)
  assert.equal(repository.snapshot().postChanges.at(-1).previous.content, '历史更新 20')
  assert.equal((await repository.setPostStatus(old.id, 'cancelled')).status, 'cancelled')
  assert.equal((await repository.setPostStatus(old.id, 'upcoming')).status, 'upcoming')
  const reload = createLocalCommunityRepository()
  await reload.initialize()
  assert.equal((await reload.getPost(old.id)).content, post.content)
  assert.equal(reload.snapshot().postChanges.length, 20)
  const newer = { ...old, id: 'newer', createdAt: '2026-02-01T00:00:00.000Z' }
  assert.deepEqual(sortPosts([{ ...old, pinned: true }, newer]).map(item => item.id), ['newer', 'historic'])
})

test('Local retries and slow accepted edits cannot revive deleted targets or overwrite concurrent changes', async () => {
  storage()
  let pending = false
  const completions = []
  const repository = createLocalCommunityRepository({ check: async () => pending ? new Promise(resolve => completions.push(resolve)) : 'pass' })
  await repository.initialize()
  const input = { type: 'help', content: '我的需求' }
  const post = await repository.createPost(input, 'post')
  const commentInput = { postId: post.id, content: '交流想法' }
  const comment = await repository.createComment(commentInput, 'comment')
  assert.equal((await repository.getComment(comment.id)).id, comment.id)
  await repository.deleteComment(comment.id)
  assert.equal((await repository.getComment(comment.id)).unavailable, true)
  await assert.rejects(repository.createComment(commentInput, 'comment'), { code: 'NOT_FOUND' })
  await assert.rejects(repository.createPost({ ...input, content: '复用标识换内容' }, 'post'), { code: 'CONFLICT' })
  pending = true
  const slow = repository.updatePost(post.id, { ...input, content: '较早草稿' }, post.editRevision)
  const fast = repository.updatePost(post.id, { ...input, content: '新的有效修改' }, post.editRevision)
  await tick()
  completions[1]('pass')
  await fast
  completions[0]('pass')
  await assert.rejects(slow, { code: 'CONFLICT' })
  assert.equal((await repository.getPost(post.id)).content, '新的有效修改')
  assert.equal((await repository.setPostStatus(post.id, 'closed')).status, 'closed')
  assert.equal((await repository.setPostStatus(post.id, 'pending')).status, 'pending')
  await repository.deletePost(post.id)
  await assert.rejects(repository.getPost(post.id), { code: 'POST_DELETED' })
  await assert.rejects(repository.createPost(input, 'post'), { code: 'POST_DELETED' })
})

test('two Local instances compare the version kept by an old form against persisted edits and preserve legacy posts', async () => {
  const records = storage()
  const first = createLocalCommunityRepository()
  await first.initialize()
  const post = await first.createPost({ type: 'help', content: '隔离测试：本机原正文' }, 'local-two-edit')
  const second = createLocalCommunityRepository()
  await second.initialize()
  const openedA = await first.getPost(post.id)
  const openedB = await second.getPost(post.id)
  const savedB = await second.updatePost(post.id, { type: 'help', content: '隔离测试：另一个窗口已保存' }, openedB.editRevision)
  await assert.rejects(first.updatePost(post.id, { type: 'help', content: '隔离测试：旧窗口的输入' }, openedA.editRevision), { code: 'CONFLICT' })
  assert.equal((await first.getPost(post.id)).content, savedB.content)
  await assert.rejects(first.updatePost(post.id, { type: 'help', content: '不能省略版本' }), { code: 'INVALID_INPUT' })
  const snapshot = records.get(COMMUNITY_STORAGE_KEY)
  delete snapshot.posts[0].editRevision
  records.set(COMMUNITY_STORAGE_KEY, snapshot)
  assert.equal((await first.getPost(post.id)).editRevision, 0)
  assert.equal((await first.updatePost(post.id, { type: 'help', content: '隔离测试：兼容历史无版本条目' }, 0)).editRevision, 1)
})

test('stale Local windows never roll back another window edit through other snapshot writes', async () => {
  for (const operation of ['like', 'status', 'profile', 'new-post', 'comment', 'delete-comment', 'delete-other-post', 'hide-other-post']) {
    const records = storage()
    const first = createLocalCommunityRepository(undefined, { admin: true })
    await first.initialize()
    const post = await first.createPost({ type: 'help', content: '隔离原正文' }, 'target')
    const other = await first.createPost({ type: 'help', content: '隔离其他正文' }, 'other')
    const comment = await first.createComment({ postId: other.id, content: '隔离回应' }, 'comment')
    await first.report({ targetType: 'post', targetId: other.id, reason: 'spam' })
    const second = createLocalCommunityRepository()
    await second.initialize()
    const opened = await second.getPost(post.id)
    await second.updatePost(post.id, { type: 'help', content: '另一个窗口最新正文' }, opened.editRevision)
    if (operation === 'like')
      await first.toggleInteraction(post.id, 'likedBy')
    else if (operation === 'status')
      await first.setPostStatus(post.id, 'closed')
    else if (operation === 'profile')
      await first.updateProfile({ nickname: '隔离昵称' })
    else if (operation === 'new-post')
      await first.createPost({ type: 'dynamic', content: '隔离新增正文' }, 'new-post')
    else if (operation === 'comment')
      await first.createComment({ postId: post.id, content: '隔离新增回应' }, 'new-comment')
    else if (operation === 'delete-comment')
      await first.deleteComment(comment.id)
    else if (operation === 'delete-other-post')
      await first.deletePost(other.id)
    else
      await first.resolveReport((await first.listReports()).items[0].id, 'hide')
    const persisted = records.get(COMMUNITY_STORAGE_KEY).posts.find(item => item.id === post.id)
    assert.equal(persisted.content, '另一个窗口最新正文', operation)
    assert.equal(persisted.editRevision, 1, operation)
    await assert.rejects(first.updatePost(post.id, { type: 'help', content: '旧版本不能重新保存' }, 0), { code: 'CONFLICT' })
  }
})

test('Local checks fresh persisted state again after comment moderation and merges asynchronous publication', async () => {
  storage()
  let release
  let pending = false
  const first = createLocalCommunityRepository({ check: async () => pending ? new Promise(resolve => release = resolve) : 'pass' })
  const second = createLocalCommunityRepository()
  await first.initialize()
  await second.initialize()
  const post = await first.createPost({ type: 'help', content: '隔离异步正文' }, 'post')
  pending = true
  const publishing = first.createPost({ type: 'dynamic', content: '较慢的新增正文' }, 'slow-post')
  await tick()
  await second.updatePost(post.id, { type: 'help', content: '等待审核时更新正文' }, 0)
  release('pass')
  await publishing
  assert.equal((await first.getPost(post.id)).editRevision, 1)
  const replying = first.createComment({ postId: post.id, content: '等待中的回应' }, 'slow-comment')
  await tick()
  await second.deletePost(post.id)
  release('pass')
  await assert.rejects(replying, /不存在/)
  assert.equal(first.snapshot().comments.length, 0)
  await assert.rejects(first.getPost(post.id), { code: 'POST_DELETED' })
})
