/* eslint-disable test/no-import-node-test -- The repository uses Node's built-in runner. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { default: DetailPage } = await import('../src/pages/community/post-detail.vue')

const createdAt = '2026-11-11T01:00:00.000Z'
const author = { publicUserId: 'synthetic-e-author', displayName: '合成同学', profileSource: 'self_reported' }
function comment(input = {}) {
  return { id: 'synthetic-e-comment', postId: 'synthetic-e-post', author, content: '合成正文', createdAt, ...input }
}
function device() {
  const records = new Map()
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    removeStorageSync: key => records.delete(key),
    getStorageInfoSync: () => ({ keys: [...records.keys()] }),
  }
}

// These tests check real repository requests against synthetic transport
// responses. Real E backend/permissions are checked by the separate UI suite.
test('E frontend sends private content through its dedicated action and keeps public requests public', async () => {
  const calls = []
  const repository = createCloudCommunityRepository(async (action, input) => {
    calls.push({ action, input })
    return { ok: true, data: comment(input.audience === 'private' ? { audience: 'private', recipientUserId: 'synthetic-e-recipient' } : {}) }
  }, 'synthetic-e-env')
  await repository.createComment({ postId: 'synthetic-e-post', content: '合成公开正文' }, 'public-request')
  await repository.createComment({ postId: 'synthetic-e-post', content: '合成定向正文', audience: 'private', replyToCommentId: 'synthetic-e-target' }, 'private-request')
  assert.deepEqual(calls.map(call => call.action), ['createComment', 'createPrivateComment'])
  assert.equal(calls[1].input.clientRequestId, 'private-request')
  assert.equal(calls[1].input.replyToCommentId, 'synthetic-e-target')
  assert.equal(calls[1].input.recipientUserId, undefined, 'the recipient is derived by the server')
})

test('E frontend explicitly negotiates private reads for both cursor pages and exact notification targets', async () => {
  const calls = []
  const repository = createCloudCommunityRepository(async (action, input) => {
    calls.push({ action, input })
    return { ok: true, data: action === 'listComments' ? { items: [], hasMore: false } : comment() }
  }, 'synthetic-e-env')
  await repository.listComments('synthetic-e-post')
  await repository.listComments('synthetic-e-post', 'synthetic-e-cursor')
  await repository.getComment('synthetic-e-comment')
  assert.deepEqual(calls.map(call => call.input), [
    { postId: 'synthetic-e-post', cursor: undefined, includePrivate: true },
    { postId: 'synthetic-e-post', cursor: 'synthetic-e-cursor', includePrivate: true },
    { commentId: 'synthetic-e-comment', includePrivate: true },
  ])
})

test('an old or failed private endpoint never retries private text through createComment', async () => {
  for (const failure of ['INVALID_INPUT', 'NETWORK_ERROR', 'MODERATION_UNAVAILABLE']) {
    const calls = []
    const repository = createCloudCommunityRepository(async (action, input) => {
      calls.push({ action, input })
      return { ok: false, error: { code: failure } }
    }, 'synthetic-e-env')
    await assert.rejects(repository.createComment({ postId: 'synthetic-e-post', content: 'synthetic_e_secret', audience: 'private' }, 'same-private-request'), { code: failure })
    assert.deepEqual(calls.map(call => call.action), ['createPrivateComment'])
  }
})

function checkShareCard(context, mode) {
  device()
  globalThis.__campusTestCommunityRepository = mode === 'local'
    ? createLocalCommunityRepository()
    : createCloudCommunityRepository(() => assert.fail('sharing does not fetch'), 'synthetic-e-env')
  setActivePinia(createPinia())
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => DetailPage.setup({}, { expose: () => {} }))
  context.after(() => scope.stop())
  const hooks = { ...globalThis.__campusTestHooks }
  const postId = 'synthetic post & id'
  hooks.onLoad({ id: postId, commentId: 'synthetic_private_target' })
  view.draft.value = 'synthetic_e_private_draft'
  view.audience.value = 'private'
  view.privateRecipientId.value = 'synthetic_e_recipient'
  const card = hooks.onShareAppMessage()
  if (mode === 'local')
    assert.deepEqual(card, { title: '江粤校园', path: '/pages/index', imageUrl: '/static/campus-share.png' })
  else
    assert.deepEqual(card, { title: '江粤校园 · 同学分享（最新状态请看详情）', path: `/pages/community/post-detail?id=${encodeURIComponent(postId)}`, imageUrl: '/static/campus-share.png' })
  assert.deepEqual([...readFileSync(new URL(`../src${card.imageUrl}`, import.meta.url)).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  for (const secret of ['synthetic_e_private_draft', 'synthetic_private_target', 'synthetic_e_recipient'])
    assert.equal(JSON.stringify(card).includes(secret), false)
  hooks.onHide()
  assert.equal(hooks.onShareAppMessage().imageUrl, card.imageUrl)
  assert.equal(hooks.onShareTimeline, undefined, 'E does not introduce a new timeline entry')
}

test('only shared posts link to a detail and never include private draft or target state', context => checkShareCard(context, 'cloud'))
test('本机帖仅分享首页，卡片不带设备上的帖子编号和回复内容', context => checkShareCard(context, 'local'))
