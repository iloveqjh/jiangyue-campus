/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { COMMUNITY_STORAGE_KEY, createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { parseCommunitySnapshot } = await import('../src/utils/community.ts')

const input = { type: 'dynamic', content: 'synthetic-erased-post-body' }
const foreign = { id: 'peer', authorId: 'u1', type: 'dynamic', content: '合成外帖', createdAt: '2026-02-01T00:00:00.000Z', likedBy: [], favoritedBy: [] }
const secret = { postId: foreign.id, content: 'synthetic-erased-private-body', audience: 'private' }

function fixture() {
  const records = new Map([[COMMUNITY_STORAGE_KEY, { version: 1, currentUserId: 'me', posts: [foreign], comments: [] }]])
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    removeStorageSync: key => records.delete(key),
    getStorageInfoSync: () => ({ keys: [...records.keys()] }),
  }
  const open = () => createLocalCommunityRepository(undefined, { lifecycle: true, trashRetentionMs: 90000 })
  return { open, repository: open(), snapshot: () => records.get(COMMUNITY_STORAGE_KEY) }
}

function move(repository, postId, action, expectedRevision) {
  return repository.changePostLifecycle({ postId, action, expectedRevision, clientRequestId: `move-${action}-${expectedRevision}` })
}

test('删除私密留言时连同重试记录去掉正文，重开后相同请求不能再发', async () => {
  const { open, repository, snapshot } = fixture()
  const reply = await repository.createComment(secret, 'private-one')
  assert.equal(reply.audience, 'private')
  const live = await repository.createComment({ postId: foreign.id, content: '公开留言' }, 'live')
  await repository.deleteComment(reply.id)
  assert.doesNotMatch(JSON.stringify(snapshot()), /synthetic-erased-private-body/)
  assert.ok(parseCommunitySnapshot(snapshot()))
  await assert.rejects(open().createComment(secret, 'private-one'), { code: 'NOT_FOUND' })
  await assert.rejects(open().createComment({ ...secret, content: '更换文本' }, 'private-one'), { code: 'NOT_FOUND' })
  await assert.rejects(open().createComment({ ...secret, content: '不同意图' }, 'live'), { code: 'CONFLICT' })
  assert.deepEqual((await open().listComments(foreign.id)).items.filter(item => !item.unavailable).map(item => item.id), [live.id])
})

test('移入回收站再还原保留回执，彻底删除才清除原帖和整串回复的请求正文', async () => {
  const { open, repository, snapshot } = fixture()
  const post = await repository.createPost(input, 'post-one')
  const message = { postId: post.id, content: 'synthetic-erased-reply-body' }
  const comment = await repository.createComment(message, 'reply-one')
  const other = await repository.createPost({ type: 'dynamic', content: '留在列表的另一个帖子' }, 'post-two')
  const before = structuredClone(snapshot().publicationRequests)
  await move(repository, post.id, 'trash', 0)
  assert.deepEqual(snapshot().publicationRequests, before)
  await move(open(), post.id, 'restore', 1)
  assert.equal((await open().createPost(input, 'post-one')).id, post.id)
  assert.equal((await open().createComment(message, 'reply-one')).id, comment.id)
  await move(open(), post.id, 'trash', 2)
  await open().deletePost(post.id)
  assert.doesNotMatch(JSON.stringify(snapshot()), /synthetic-erased/)
  assert.deepEqual(snapshot().publicationRequests['post:me:post-two'], before['post:me:post-two'])
  assert.ok(parseCommunitySnapshot(snapshot()))
  await assert.rejects(open().createPost(input, 'post-one'), { code: 'POST_DELETED' })
  await assert.rejects(open().createComment(message, 'reply-one'), { code: 'NOT_FOUND' })
  assert.equal((await open().getPost(other.id)).id, other.id)
})

test('旧版本已删内容仅清理一次，任务备注与联系方式不留在请求记录', async () => {
  const { open, repository, snapshot } = fixture()
  const post = await repository.createPost(input, 'legacy-post')
  const reply = await repository.createComment(secret, 'legacy-reply')
  const previous = structuredClone(snapshot().publicationRequests)
  await repository.deleteComment(reply.id)
  await repository.deletePost(post.id)
  snapshot().publicationRequests = previous
  snapshot().removedPosts['gone-task'] = 'deleted'
  snapshot().taskRequests = {
    'task:me:apply': { postId: 'gone-task', fingerprint: JSON.stringify({ postId: 'gone-task', note: 'synthetic-erased-note', contact: 'synthetic-erased-contact' }) },
    'task:me:keep': { postId: 'live-task', fingerprint: 'keep' },
  }
  assert.ok(parseCommunitySnapshot(snapshot()))
  let writes = 0
  const write = uni.setStorageSync
  uni.setStorageSync = (key, value) => {
    if (key === COMMUNITY_STORAGE_KEY)
      writes++
    write(key, value)
  }
  await open().initialize()
  assert.doesNotMatch(JSON.stringify(snapshot()), /synthetic-erased/)
  assert.equal(snapshot().taskRequests['task:me:keep'].fingerprint, 'keep')
  await open().initialize()
  assert.equal(writes, 1)
  await assert.rejects(open().createPost(input, 'legacy-post'), { code: 'POST_DELETED' })
  await assert.rejects(open().createComment(secret, 'legacy-reply'), { code: 'NOT_FOUND' })
})

test('删除存储失败可原样重试，损坏的旧发布记录不做迁移或覆盖', async () => {
  const { open, repository, snapshot } = fixture()
  const reply = await repository.createComment(secret, 'retry')
  const before = structuredClone(snapshot())
  const write = uni.setStorageSync
  uni.setStorageSync = () => {
    throw new Error('full')
  }
  await assert.rejects(repository.deleteComment(reply.id), /保存失败/)
  assert.deepEqual(snapshot(), before)
  uni.setStorageSync = write
  assert.equal((await open().createComment(secret, 'retry')).id, reply.id)
  await open().deleteComment(reply.id)
  assert.doesNotMatch(JSON.stringify(snapshot()), /synthetic-erased-private-body/)
  snapshot().publicationRequests['comment:me:retry'].fingerprint = '{unreadable'
  const corrupt = structuredClone(snapshot())
  await assert.rejects(open().initialize(), /读取异常/)
  assert.deepEqual(snapshot(), corrupt)
})

test('旧留言删除后原帖又被永久隐藏，升级时不在请求里保留任一留言正文', async () => {
  const { open, repository, snapshot } = fixture()
  const other = { ...secret, content: 'synthetic-erased-other' }
  const reply = await repository.createComment(secret, 'private-old')
  await repository.createComment(other, 'other-old')
  const legacy = structuredClone(snapshot().publicationRequests)
  await repository.deleteComment(reply.id)
  const moderator = createLocalCommunityRepository(undefined, { admin: true })
  await moderator.report({ targetType: 'post', targetId: foreign.id, reason: 'other' })
  await moderator.resolveReport((await moderator.listReports()).items[0].id, 'hide')
  assert.equal(snapshot().removedPosts[foreign.id], 'hidden')
  assert.equal(snapshot().trashedPosts?.[foreign.id], undefined)
  snapshot().publicationRequests = legacy
  await open().initialize()
  assert.doesNotMatch(JSON.stringify(snapshot()), /synthetic-erased/)
  await assert.rejects(open().createComment(secret, 'private-old'), { code: 'NOT_FOUND' })
})

test('删除回执可被旧版解析，正文恰好叫已删除的正常帖子仍能区分请求', async () => {
  const { open, repository, snapshot } = fixture()
  const sameName = { type: 'dynamic', content: '已删除' }
  const live = await repository.createPost(sameName, 'live')
  const gone = await repository.createPost(input, 'gone')
  const reply = await repository.createComment(secret, 'private')
  await repository.deletePost(gone.id)
  await repository.deleteComment(reply.id)
  const legacy = structuredClone(snapshot())
  for (const receipt of Object.values(legacy.publicationRequests))
    delete receipt.erased
  assert.ok(parseCommunitySnapshot(legacy))
  assert.equal((await open().createPost(sameName, 'live')).id, live.id)
  await assert.rejects(open().createPost(input, 'live'), { code: 'CONFLICT' })
  await assert.rejects(open().createPost(sameName, 'gone'), { code: 'POST_DELETED' })
})

test('存储未抛错却没有落盘时不能报删除成功，也不能报升级清理成功', async () => {
  const { open, repository, snapshot } = fixture()
  const reply = await repository.createComment(secret, 'lost-write')
  const before = structuredClone(snapshot())
  const write = uni.setStorageSync
  uni.setStorageSync = () => {}
  await assert.rejects(repository.deleteComment(reply.id), /保存失败/)
  assert.deepEqual(snapshot(), before)
  uni.setStorageSync = write
  await open().deleteComment(reply.id)
  snapshot().publicationRequests = before.publicationRequests
  uni.setStorageSync = () => {}
  await assert.rejects(open().initialize(), /读取异常/)
  uni.setStorageSync = write
  await open().initialize()
  assert.doesNotMatch(JSON.stringify(snapshot()), /synthetic-erased/)
})

test('同一举报会话在本人恢复后允许看原帖，彻底删除后不重新露出正文或评论预览', async () => {
  const { repository } = fixture()
  const admin = createLocalCommunityRepository(undefined, { admin: true })
  const post = await repository.createPost(input, 'case')
  const reply = await repository.createComment({ postId: post.id, content: 'synthetic-erased-comment-preview' }, 'reply')
  await admin.report({ targetType: 'post', targetId: post.id, reason: 'other' })
  await admin.report({ targetType: 'comment', targetId: reply.id, reason: 'other' })
  const previews = async () => (await admin.listReports()).items.map(item => item.target.preview)
  assert.deepEqual(await previews(), [reply.content, post.content])
  await move(repository, post.id, 'trash', 0)
  assert.doesNotMatch(JSON.stringify(await previews()), /synthetic-erased/)
  await move(repository, post.id, 'restore', 1)
  assert.deepEqual(await previews(), [reply.content, post.content])
  await repository.deleteComment(reply.id)
  assert.doesNotMatch(JSON.stringify(await previews()), /synthetic-erased-comment-preview/)
  assert.ok((await previews()).includes(post.content))
  await move(repository, post.id, 'trash', 2)
  await repository.deletePost(post.id)
  assert.doesNotMatch(JSON.stringify(await previews()), /synthetic-erased/)
  const report = (await admin.listReports()).items[0]
  const handled = await admin.resolveReport(report.id, 'dismiss')
  assert.doesNotMatch(JSON.stringify(handled.target), /synthetic-erased/)
})
