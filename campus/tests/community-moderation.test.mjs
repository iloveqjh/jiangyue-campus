/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import './helpers/app-loader.mjs'

const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { createLocalModerationMock } = await import('../src/repositories/community/local-moderation.ts')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { PendingRequest } = await import('../src/repositories/community/pending-request.ts')
const { CommunityApiError } = await import('../src/repositories/community/contract.ts')
const { MODERATION_MESSAGES, postText } = await import('../src/repositories/community/moderation.ts')
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { ownCommunityCacheKeys } = await import('../src/repositories/community/own-data.ts')
const { clearReportDraft, readReportDraft, reportDraftPrefix, saveReportDraft, showReportTextIssue } = await import('../src/repositories/community/report-draft.ts')

function localStorage() {
  const values = new Map()
  let writes = 0
  globalThis.uni = {
    getStorageSync: key => structuredClone(values.get(key) ?? ''),
    setStorageSync(key, value) {
      writes++
      values.set(key, structuredClone(value))
    },
    removeStorageSync: key => values.delete(key),
  }
  return {
    values,
    get writes() { return writes },
  }
}

const input = { type: 'dynamic', content: '校园日常' }
async function localFixture() {
  const storage = localStorage()
  const mock = createLocalModerationMock()
  const repository = createLocalCommunityRepository(mock, { admin: true })
  await repository.initialize()
  const post = await repository.createPost(input, 'post')
  const root = await repository.createComment({ postId: post.id, content: '交流想法' }, 'root')
  return { repository, mock, storage, post, root }
}

test('Local default passes normal posts, comments and replies and persists exact relationships', async () => {
  const { repository, storage, post, root } = await localFixture()
  const reply = await repository.createComment({ postId: post.id, content: ' 回复想法 ', replyToCommentId: root.id }, 'reply')
  assert.equal(reply.content, '回复想法')
  assert.equal(reply.parentCommentId, root.id)
  assert.equal(reply.replyToCommentId, root.id)
  assert.equal(reply.replyToUserId, root.authorId)
  assert.equal((await repository.getPost(post.id)).commentCount, 2)
  assert.equal((await repository.listComments(post.id)).items.length, 2)
  assert.equal(storage.writes, 3)
  const reloaded = createLocalCommunityRepository()
  await reloaded.initialize()
  assert.deepEqual(JSON.parse(JSON.stringify(await reloaded.getPost(post.id))), JSON.parse(JSON.stringify(await repository.getPost(post.id))))
  assert.equal((await reloaded.listComments(post.id)).items.length, 2)
})

for (const outcome of ['review', 'risky', 'error']) {
  for (const kind of ['post', 'comment', 'reply', 'edit']) {
    test(`Local ${outcome} blocks ${kind} with zero storage/cache/count residue`, async () => {
      const f = await localFixture()
      if (kind === 'edit')
        await f.repository.getPost(f.post.id)
      f.mock.setOutcome(outcome)
      const before = structuredClone(f.repository.snapshot())
      const saved = structuredClone(f.storage.values)
      const writes = f.storage.writes
      const operation = kind === 'post'
        ? () => f.repository.createPost(input, 'blocked')
        : kind === 'edit'
          ? () => f.repository.updatePost(f.post.id, { ...input, content: '修改内容' }, f.post.editRevision)
          : () => f.repository.createComment({ postId: f.post.id, content: '本次输入', ...(kind === 'reply' ? { replyToCommentId: f.root.id } : {}) }, 'blocked')
      await assert.rejects(operation, error => error instanceof CommunityApiError && error.code === (outcome === 'error' ? 'MODERATION_UNAVAILABLE' : 'CONTENT_REJECTED'))
      assert.deepEqual(f.repository.snapshot(), before)
      assert.deepEqual(f.storage.values, saved)
      assert.equal(f.storage.writes, writes)
      if (kind !== 'edit') {
        f.mock.setOutcome('pass')
        const retried = await operation()
        assert.ok(retried.id, 'rejection must not reserve the request id')
        assert.equal((await operation()).id, retried.id)
        assert.equal(f.storage.writes, writes + 1)
      }
    })
  }
}

test('Local mock outcomes are deterministic and independent of content', async () => {
  const mock = createLocalModerationMock()
  for (const outcome of ['pass', 'review', 'risky', 'error']) {
    mock.setOutcome(outcome)
    for (const kind of ['post', 'comment', 'reply']) {
      assert.equal(await mock.check({ kind, content: '普通文本' }), outcome)
      assert.equal(await mock.check({ kind, content: '完全不同的文本' }), outcome)
    }
  }
  assert.equal(await createLocalModerationMock('invalid-setting').check({ kind: 'post', content: '普通文本' }), 'error')
})

test('thrown or invalid Local adapter responses fail closed without logging user payloads', async () => {
  const throwError = async () => {
    throw new Error('private content and identity')
  }
  for (const check of [throwError, async () => undefined]) {
    const storage = localStorage()
    const repository = createLocalCommunityRepository({ check })
    await repository.initialize()
    const before = structuredClone(repository.snapshot())
    await assert.rejects(repository.createPost(input, 'fail'), { code: 'MODERATION_UNAVAILABLE', message: MODERATION_MESSAGES.MODERATION_UNAVAILABLE })
    assert.deepEqual(repository.snapshot(), before)
    assert.equal(storage.writes, 0)
  }
})

test('async Local moderation checks normalized public fields before writing and deduplicates concurrent retries', async () => {
  const storage = localStorage()
  let finish
  const requests = []
  const repository = createLocalCommunityRepository({ check(request) {
    requests.push(request)
    return new Promise((resolve) => {
      finish = resolve
    })
  } })
  await repository.initialize()
  const fields = { type: 'help', content: ' 求助 ', context: { type: 'course', id: 'course:大学英语', title: '大学英语' } }
  const pending = repository.createPost(fields, 'same-request')
  const retry = repository.createPost(fields, 'same-request')
  await tick()
  assert.equal(storage.writes, 0)
  assert.deepEqual(requests, [{ kind: 'post', content: '求助\n大学英语' }])
  finish('pass')
  const [first, second] = await Promise.all([pending, retry])
  assert.equal(first.id, second.id)
  assert.equal(storage.writes, 1)
  assert.equal(postText({ ...fields, content: '求助' }), requests[0].content)
})

test('Local reporting/admin hide and dismiss still work when automatic moderation fails', async () => {
  const { repository, mock, post, root } = await localFixture()
  mock.setOutcome('error')
  for (const [targetType, targetId, action] of [['comment', root.id, 'dismiss'], ['post', post.id, 'hide']]) {
    const reportInput = { targetType, targetId, reason: 'spam' }
    assert.deepEqual(await repository.report({ ...reportInput, detail: '待审核说明' }), { created: true, status: 'open', textIssue: 'MODERATION_UNAVAILABLE' })
    assert.equal((await repository.report(reportInput)).created, false)
    const item = (await repository.listReports()).items[0]
    assert.equal(item.detail, '')
    const resolved = await repository.resolveReport(item.id, action, '待审核备注')
    assert.equal(resolved.status, 'resolved')
    assert.equal(resolved.textIssue, 'MODERATION_UNAVAILABLE')
    assert.equal(resolved.adminNote, '')
  }
  assert.equal((await repository.listReports()).items.length, 0)
  await assert.rejects(repository.getPost(post.id), { code: 'POST_HIDDEN' })
})

test('P1-2 Local reporting conflicts on opposite dispositions while same actions replay', async () => {
  const { repository, mock, post } = await localFixture()
  await repository.report({ targetType: 'post', targetId: post.id, reason: 'spam' })
  const [item] = (await repository.listReports()).items
  let finish
  mock.check = () => new Promise((resolve) => {
    finish = resolve
  })
  const hiding = assert.rejects(repository.resolveReport(item.id, 'hide', '待审核备注'), { code: 'CONFLICT' })
  const dismissed = await repository.resolveReport(item.id, 'dismiss')
  finish('pass')
  await hiding
  assert.equal(dismissed.resolution, 'dismissed')
  assert.deepEqual(await repository.resolveReport(item.id, 'dismiss'), dismissed)
  await assert.rejects(repository.resolveReport(item.id, 'hide'), { code: 'CONFLICT' })
  assert.equal((await repository.getPost(post.id)).id, post.id)
})

test('Cloud Repository rejects moderation envelopes with safe feedback and does not cache a phantom post', async () => {
  localStorage()
  for (const code of ['CONTENT_REJECTED', 'MODERATION_UNAVAILABLE']) {
    const repository = createCloudCommunityRepository(async action => action === 'bootstrapCurrentUser'
      ? { ok: true, data: { publicUserId: 'synthetic-moderation-user', displayName: '合成同学', profileSource: 'self_reported', role: 'user' } }
      : { ok: false, error: { code, message: 'raw provider detail, OPENID and private text' } }, 'test-env')
    await repository.initialize()
    for (const operation of [
      () => repository.createPost(input, 'post'),
      () => repository.createComment({ postId: 'post', content: '评论' }, 'comment'),
      () => repository.createComment({ postId: 'post', content: '回复', replyToCommentId: 'root' }, 'reply'),
    ])
      await assert.rejects(operation, error => error instanceof CommunityApiError && error.code === code && error.message === MODERATION_MESSAGES[code])
    assert.deepEqual(repository.favoriteIds(), [])
    await assert.rejects(repository.toggleInteraction('post', 'likedBy'), { code: 'NOT_FOUND' })
  }
})

test('Cloud Repository/server integration returns success only after pass and preserves reports', async () => {
  localStorage()
  const db = memoryDb()
  const mock = createLocalModerationMock()
  const api = createApi(db, { moderation: mock })
  assert.equal((await api({ action: 'activateMyCommunityAccount', input: { confirm: true } }, 'trusted-openid')).ok, true)
  const repository = createCloudCommunityRepository((action, value) => api({ action, input: value }, 'trusted-openid'), 'test-env')
  await repository.initialize()
  const post = await repository.createPost(input, 'post')
  const comment = await repository.createComment({ postId: post.id, content: '评论' }, 'comment')
  const reply = await repository.createComment({ postId: post.id, content: '回复', replyToCommentId: comment.id }, 'reply')
  assert.equal(reply.replyToCommentId, comment.id)
  assert.equal((await repository.getPost(post.id)).commentCount, 2)
  mock.setOutcome('review')
  await assert.rejects(repository.createPost(input, 'reject'), { code: 'CONTENT_REJECTED' })
  assert.equal((await repository.listPosts()).items.length, 1)
  assert.deepEqual(await repository.report({ targetType: 'post', targetId: post.id, reason: 'spam', detail: '待审核说明' }), { created: true, status: 'open', textIssue: 'CONTENT_REJECTED' })
  await assert.rejects(repository.listReports(), { code: 'FORBIDDEN' })
  const user = [...db.collections.get('users').values()][0]
  await db.set('users', user._id, { ...user, role: 'admin' })
  const report = (await repository.listReports()).items[0]
  assert.equal(report.detail, '')
  const resolved = await repository.resolveReport(report.id, 'hide', '待审核备注')
  assert.equal(resolved.textIssue, 'CONTENT_REJECTED')
  assert.equal(resolved.adminNote, '')
  assert.equal(resolved.target.visibility, 'hidden')
})

test('report text feedback preserves the local draft and account deletion scopes its key', async () => {
  const { values } = localStorage()
  const key = `${reportDraftPrefix('cloud', 'test-env', 'owner')}detail:comment:report-target`
  const other = `${reportDraftPrefix('cloud', 'test-env', 'other')}detail:comment:report-target`
  const draft = '合成说明'
  assert.equal(saveReportDraft(key, draft), true)
  assert.equal(readReportDraft(key), draft)
  globalThis.uni.showModal = async (options) => {
    assert.equal(options.title, '举报已提交')
    assert.match(options.content, /文字审核暂时不可用.*本机草稿/)
    return { confirm: false }
  }
  await showReportTextIssue('MODERATION_UNAVAILABLE', '举报已提交', draft, true, () => true)
  let copies = 0
  globalThis.uni.showModal = async () => ({ confirm: true })
  globalThis.uni.setClipboardData = ({ success }) => {
    copies++
    success()
  }
  globalThis.uni.showToast = () => {}
  await showReportTextIssue('MODERATION_UNAVAILABLE', '举报已提交', draft, true, () => false)
  assert.equal(copies, 0)
  await showReportTextIssue('MODERATION_UNAVAILABLE', '举报已提交', draft, true, () => true)
  assert.equal(copies, 1)
  assert.equal(values.get(key), draft)
  saveReportDraft(key, '更新的草稿')
  clearReportDraft(key, draft)
  assert.equal(readReportDraft(key), '更新的草稿')
  assert.deepEqual(ownCommunityCacheKeys('cloud', 'test-env', 'owner', [key, other]), [key])
  clearReportDraft(key, '更新的草稿')
  assert.equal(values.has(key), false)
})

test('post retry ids stay stable for identical drafts and change when rejected drafts are corrected', () => {
  let count = 0
  const pending = new PendingRequest(() => `request-${++count}`)
  const first = pending.requestId(JSON.stringify(input))
  assert.equal(pending.requestId(JSON.stringify(input)), first)
  const corrected = pending.requestId(JSON.stringify({ ...input, content: '调整后的内容' }))
  assert.notEqual(corrected, first)
  pending.succeeded(JSON.stringify({ ...input, content: '调整后的内容' }), corrected)
  assert.notEqual(pending.requestId(JSON.stringify(input)), first)
})
