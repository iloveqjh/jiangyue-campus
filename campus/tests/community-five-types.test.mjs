import assert from 'node:assert/strict'
import { register } from 'node:module'
// eslint-disable-next-line test/no-import-node-test -- This project uses Node's built-in test runner.
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { postDraftFingerprint, postDraftKey, parsePostDraft, legacyPostDraftInput } = await import('../src/repositories/community/post-draft.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { default: Composer } = await import('../src/components/CommunityComposer.vue')
const { default: Campus } = await import('../src/pages/campus.vue')

const cases = [
  { type: 'dynamic', content: '合成动态', status: undefined },
  { type: 'help', content: '合成求助', status: 'pending', final: 'resolved' },
  { type: 'lost-found', content: '合成招领', lostFoundMode: 'found', location: '合成地点', eventTime: '今天下午', status: 'processing', final: 'returned' },
  { type: 'task', content: '合成互助', reward: '一杯奶茶', deadline: '今晚之前', status: 'open', final: 'completed' },
  { type: 'activity', content: '合成约球', location: '合成球场', eventTime: '明晚八点', status: 'upcoming', final: 'ended' },
]

// All stores, identities, requests and rows below are isolated synthetic memory.
async function fixture(mode, check = async () => 'pass') {
  const records = new Map()
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    removeStorageSync: key => records.delete(key),
    showToast: () => {},
    switchTab: () => {},
    navigateBack: () => {},
  }
  const db = memoryDb()
  const api = createApi(db, { moderation: { check } })
  const call = (action, input = {}, actor = 'five-types-author') => api({ action, input }, actor)
  if (mode === 'cloud') {
    assert.equal((await call('activateMyCommunityAccount', { confirm: true })).ok, true)
    assert.equal((await call('activateMyCommunityAccount', { confirm: true }, 'five-types-reader')).ok, true)
  }
  const repository = mode === 'local'
    ? createLocalCommunityRepository({ check })
    : createCloudCommunityRepository(call, 'five-types-memory')
  globalThis.__campusTestCommunityRepository = repository
  setActivePinia(createPinia())
  const community = useCommunityStore()
  await community.initialize()
  return { records, repository, community, call }
}

function page(component) {
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => component.setup({ availableContexts: [], contextSelectable: false }, { expose: () => {}, emit: () => {} }))
  return { view, stop: () => scope.stop() }
}

for (const mode of ['local', 'cloud']) {
  for (const entry of cases) {
    test(`${mode}: ${entry.type} reload after a lost publication response retries the original request only once`, async () => {
      const { records, repository, community } = await fixture(mode)
      const { status: _, final: __, ...input } = entry
      const publish = repository.createPost.bind(repository)
      const requests = []
      let loseResponse = true
      repository.createPost = async (value, requestId) => {
        requests.push(requestId)
        const post = await publish(value, requestId)
        if (loseResponse) {
          loseResponse = false
          throw new Error('Synthetic response lost after commit')
        }
        return post
      }
      const first = page(Composer)
      Object.assign(first.view.form, input)
      const key = postDraftKey(mode, repository.environment ?? '', community.currentUser.id)
      const saved = structuredClone(records.get(key))
      await first.view.save()
      assert.deepEqual(records.get(key), saved, 'uncertain success retains the original draft and request ID')
      assert.equal((await repository.listPosts()).items.length, 1, 'first submission committed despite its lost response')
      first.stop()
      const reloaded = page(Composer)
      await reloaded.view.save()
      assert.deepEqual(requests, [saved.requestId, saved.requestId])
      assert.equal((await repository.listPosts()).items.length, 1, 'reload and retry must not duplicate the post')
      assert.equal(records.has(key), false)
      reloaded.stop()
    })
  }

  for (const entry of cases) {
    test(`${mode}: ${entry.type} survives draft reload, publication, filtering, edit and status ownership`, async () => {
      const { records, repository, community, call } = await fixture(mode)
      const { status, final, ...input } = entry
      const initial = page(Composer)
      assert.deepEqual(initial.view.availableTypes.value.map(item => item.value), cases.map(item => item.type))
      Object.assign(initial.view.form, input)
      const key = postDraftKey(mode, repository.environment ?? '', community.currentUser.id)
      const saved = records.get(key)
      assert.equal(parsePostDraft(saved).input.type, entry.type)
      assert.equal(saved.key, postDraftFingerprint(saved.input))
      assert.equal(legacyPostDraftInput({ input }).type, entry.type)
      initial.stop()

      const restored = page(Composer)
      for (const [field, value] of Object.entries(input))
        assert.equal(restored.view.form[field], value)
      await restored.view.save()
      assert.equal(records.has(key), false, 'successful publication removes only the matching draft')
      const result = await repository.listPosts({ type: entry.type })
      assert.equal(result.items.length, 1)
      const post = result.items[0]
      for (const [field, value] of Object.entries(input))
        assert.equal(post[field], value)
      assert.equal(post.status, status)
      assert.equal((await repository.createPost(saved.input, saved.requestId)).id, post.id, 'same request does not publish twice')
      assert.equal((await repository.listPosts()).items.length, 1)
      const otherType = entry.type === 'dynamic' ? 'help' : 'dynamic'
      assert.equal((await repository.listPosts({ type: otherType })).items.length, 0)

      const campus = page(Campus)
      assert.deepEqual(campus.view.filters.map(item => item.label), ['全部', '动态', '求助', '失物', '任务', '活动'])
      await campus.view.selectFilter(entry.type)
      assert.equal(campus.view.visiblePosts.value[0].id, post.id)
      const updated = await repository.updatePost(post.id, { ...input, content: `${input.content}补充` }, post.editRevision ?? 0)
      assert.equal(updated.editRevision, 1)
      assert.equal(updated.createdAt, post.createdAt)
      await assert.rejects(repository.updatePost(post.id, { ...input, type: otherType }, 1), { code: 'CONFLICT' })
      const comment = await repository.createComment({ postId: post.id, content: '合成后续回应' }, `reply-${entry.type}`)
      assert.equal((await repository.listComments(post.id)).items[0].id, comment.id)
      if (entry.type === 'task') {
        await assert.rejects(repository.setPostStatus(post.id, 'completed'), mode === 'cloud' ? { code: 'CONFLICT' } : /当前状态/)
        assert.equal((await repository.getTask(post.id)).status, 'open')
        const cancelled = await repository.mutateTask({ postId: post.id, action: 'cancel', expectedRevision: 0 }, 'task-cancel')
        assert.equal(cancelled.status, 'cancelled')
        assert.equal((await repository.getPost(post.id)).status, 'cancelled')
        const reopened = await repository.mutateTask({ postId: post.id, action: 'reopen', expectedRevision: 1 }, 'task-reopen')
        assert.equal(reopened.status, 'open')
        assert.equal((await repository.getPost(post.id)).status, 'open')
      }
      else if (final) {
        assert.equal((await repository.setPostStatus(post.id, final)).status, final)
        if (mode === 'cloud') {
          const result = await call('setPostStatus', { postId: post.id, status }, 'five-types-reader')
          assert.equal(result.error.code, 'FORBIDDEN')
          const edit = await call('updatePost', { postId: post.id, category: input.type, content: '越权补充', expectedRevision: 1 }, 'five-types-reader')
          assert.equal(edit.error.code, 'FORBIDDEN')
        }
        assert.equal((await repository.getPost(post.id)).status, final)
      }
      campus.stop()
      restored.stop()
    })
  }

  for (const entry of cases.slice(2)) {
    test(`${mode}: rejected ${entry.type} retains draft, checks metadata and writes no post`, async () => {
      const checks = []
      const { records, repository, community } = await fixture(mode, async (request) => {
        checks.push(request.content)
        return 'risky'
      })
      const { status: _, final: __, ...input } = entry
      const composer = page(Composer)
      Object.assign(composer.view.form, input)
      await composer.view.save()
      const key = postDraftKey(mode, repository.environment ?? '', community.currentUser.id)
      assert.equal(parsePostDraft(records.get(key)).input.content, input.content)
      assert.equal((await repository.listPosts()).items.length, 0)
      for (const field of ['content', 'location', 'eventTime', 'reward', 'deadline']) {
        if (input[field])
          assert.ok(checks[0].includes(input[field]), `${field} must reach moderation`)
      }
      composer.stop()
    })
  }
}

test('five-type drafts still reject unknown categories and oversized metadata', () => {
  const input = { type: 'activity', content: '合成活动', location: 'x'.repeat(61) }
  assert.equal(parsePostDraft({ input, key: postDraftFingerprint(input), requestId: 'oversized' }), undefined)
  assert.equal(legacyPostDraftInput({ input: { type: 'unknown', content: '未知类型' } }), undefined)
})
