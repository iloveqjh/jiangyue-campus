/* eslint-disable test/no-import-node-test -- This suite runs with node --test. */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick, watch } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { LEGACY_POST_DRAFT_KEY, postDraftFingerprint, postDraftKey } = await import('../src/repositories/community/post-draft.ts')
const { default: Composer } = await import('../src/components/CommunityComposer.vue')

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

async function fixture({ createGate, readGate, fail = false, editing = false, originalMedia = [] } = {}) {
  // Real composer, Pinia store and repository mutation path; only the upload
  // editor and final media-aware server boundary are synthetic. No cloud I/O.
  const records = new Map()
  const navigation = []
  const toasts = []
  const submissions = []
  const closed = []
  const emitted = []
  const modals = []
  globalThis.uni = {
    getStorageSync: key => JSON.parse(JSON.stringify(records.get(key) ?? '')),
    setStorageSync: (key, value) => records.set(key, JSON.parse(JSON.stringify(value))),
    removeStorageSync: key => records.delete(key),
    showToast: input => toasts.push(input.title),
    switchTab: input => navigation.push(input.url),
    navigateBack: () => navigation.push('back'),
    showModal: input => new Promise((resolve) => {
      modals.push({ ...input, success: (result) => {
        input.success?.(result)
        resolve(result)
      } })
    }),
    getNetworkType: input => input.success?.({ networkType: 'wifi' }),
  }
  const base = createLocalCommunityRepository()
  const existing = editing ? await base.createPost({ type: 'dynamic', content: '合成原有正文' }, 'synthetic-edit-source') : undefined
  if (existing && originalMedia.length)
    existing.media = originalMedia
  const repository = {
    ...base,
    mode: 'cloud',
    environment: 'synthetic-composer-media-env',
    async closePostDraftRequest(requestId) {
      closed.push(requestId)
      return { status: 'closed' }
    },
    async getPost(id) {
      const post = await base.getPost(id)
      if (readGate)
        await readGate.hold()
      return post
    },
    async createPost(input, requestId) {
      submissions.push({ input: JSON.parse(JSON.stringify(input)), requestId })
      if (createGate)
        await createGate.hold()
      if (fail)
        throw new Error('synthetic server failure')
      // The media server has separate integration coverage. This boundary
      // accepts synthetic references, preserving the real store/cache path.
      const { mediaAssetIds: _mediaAssetIds, ...text } = input
      return base.createPost(text, requestId)
    },
    async updatePost(id, input, revision) {
      submissions.push({ id, input: JSON.parse(JSON.stringify(input)), revision })
      if (createGate)
        await createGate.hold()
      if (fail)
        throw new Error('synthetic server failure')
      const { mediaAssetIds: _mediaAssetIds, ...text } = input
      return base.updatePost(id, text, revision)
    },
  }
  globalThis.__campusTestCommunityRepository = repository
  setActivePinia(createPinia())
  const store = useCommunityStore()
  await store.initialize()
  globalThis.__campusTestHooks = {}
  const scope = effectScope()
  const view = scope.run(() => Composer.setup({ availableContexts: [], contextSelectable: false, ...(existing && { postId: existing.id, initialPost: existing }) }, { expose: () => {}, emit: (...args) => emitted.push(args) }))
  const hooks = { ...globalThis.__campusTestHooks }
  let committed = 0
  let resets = 0
  scope.run(() => watch(() => view.retainedMediaIds.value.join(','), () => resets++, { flush: 'sync' }))
  view.mediaEditor.value = { submission: async () => ['synthetic-asset-1'], committed: () => committed++ }
  view.form.content = '合成图片动态正文'
  return {
    records,
    navigation,
    toasts,
    submissions,
    closed,
    emitted,
    existing,
    modals,
    store,
    view,
    get committed() { return committed },
    get resets() { return resets },
    hide: () => hooks.onHide?.(),
    show: () => hooks.onShow?.(),
    stop: () => scope.stop(),
  }
}

test('completion composer media: submission updates intent without resetting retained uploads, then commits and clears only its draft', async () => {
  const pending = gate()
  const f = await fixture({ createGate: pending })
  const key = f.view.draftStorageKey.value
  const otherKey = postDraftKey('cloud', 'synthetic-composer-media-env', 'synthetic-other-account')
  const otherDraft = { input: { type: 'dynamic', content: '其他身份合成草稿' }, requestId: 'other-request' }
  f.records.set(otherKey, otherDraft)
  const saving = f.view.save()
  await pending.ready
  assert.deepEqual(f.submissions[0].input.mediaAssetIds, ['synthetic-asset-1'])
  assert.deepEqual(f.view.form.mediaAssetIds, ['synthetic-asset-1'])
  assert.deepEqual(f.view.retainedMediaIds.value, [])
  assert.equal(f.resets, 0, 'submission intent must not reconfigure/cancel the active editor queue')
  assert.equal(f.committed, 0)
  assert.equal(f.store.submitting, true)
  const saved = f.records.get(key)
  assert.equal(saved.key, postDraftFingerprint(saved.input))
  assert.equal(saved.requestId, f.submissions[0].requestId)
  assert.deepEqual(saved.input.mediaAssetIds, ['synthetic-asset-1'])
  pending.release()
  await saving
  assert.equal(f.committed, 1)
  assert.equal(f.store.posts.length, 1)
  assert.equal(f.records.has(key), false)
  assert.deepEqual(f.records.get(otherKey), otherDraft)
  assert.deepEqual(f.navigation, ['/pages/campus'])
  assert.deepEqual(f.emitted, [['published']])
  f.stop()
})

for (const change of ['account', 'body']) {
  test(`completion composer media: ${change} change during upload preparation never submits the stale intent`, async () => {
    const f = await fixture()
    const pending = gate()
    f.view.mediaEditor.value = { submission: () => pending.hold(['synthetic-old-asset']), committed: () => assert.fail('stale intent cannot commit') }
    const saving = f.view.save()
    await pending.ready
    if (change === 'account') {
      f.store.accountRevision++
      f.store.currentUser = { ...f.store.currentUser, id: 'synthetic-new-account' }
    }
    else {
      f.view.form.content = '合成修改后的正文'
    }
    pending.release()
    await saving
    assert.equal(f.submissions.length, 0)
    assert.equal(f.committed, 0)
    assert.deepEqual(f.navigation, [])
    assert.equal(f.view.preparingMedia.value, false)
    if (change === 'body')
      assert.equal(f.view.form.content, '合成修改后的正文')
    f.stop()
  })
}

test('completion composer media: repository failure keeps text and asset intent retryable without committing the queue', async () => {
  const f = await fixture({ fail: true })
  const key = f.view.draftStorageKey.value
  await f.view.save()
  assert.equal(f.submissions.length, 1)
  assert.equal(f.view.form.content, '合成图片动态正文')
  assert.deepEqual(f.view.form.mediaAssetIds, ['synthetic-asset-1'])
  assert.deepEqual(f.records.get(key).input.mediaAssetIds, ['synthetic-asset-1'])
  assert.equal(f.records.get(key).input.content, '合成图片动态正文')
  assert.equal(f.committed, 0)
  assert.equal(f.resets, 0)
  assert.deepEqual(f.navigation, [])
  assert.deepEqual(f.emitted, [])
  assert.equal(f.store.submitting, false)
  assert.ok(f.toasts.includes('synthetic server failure'))
  f.stop()
})

test('text-only retry omits an image removed after a failed submission and retains the new request ID on retry', async () => {
  const f = await fixture({ fail: true })
  const key = f.view.draftStorageKey.value
  await f.view.save()
  assert.deepEqual(f.submissions[0].input.mediaAssetIds, ['synthetic-asset-1'])
  await f.view.save()
  assert.equal(f.submissions[1].requestId, f.submissions[0].requestId, 'retrying an unchanged post preserves the original request ID')
  f.view.mediaEditor.value = { submission: async () => undefined, committed: () => assert.fail('rejected post cannot commit') }
  await f.view.save()
  assert.equal('mediaAssetIds' in f.submissions[2].input, false)
  assert.equal('mediaAssetIds' in f.records.get(key).input, false)
  assert.notEqual(f.submissions[2].requestId, f.submissions[1].requestId, 'removing an image changes the publication intent')
  assert.deepEqual(f.closed, [f.submissions[0].requestId])
  await f.view.save()
  assert.equal(f.submissions[3].requestId, f.submissions[2].requestId)
  f.stop()
})

test('undoing a failed edit that removed an original restores its reference on retry', async () => {
  const original = { id: 'synthetic-original-image', width: 16, height: 16, mime: 'image/png' }
  const f = await fixture({ fail: true, editing: true, originalMedia: [original] })
  f.view.mediaEditor.value = { submission: async () => [], committed: () => assert.fail('rejected edit cannot commit') }
  await f.view.save()
  assert.deepEqual(f.submissions[0].input.mediaAssetIds, [])
  f.view.mediaEditor.value.submission = async () => undefined
  await f.view.save()
  assert.deepEqual(f.submissions[1].input.mediaAssetIds, [original.id])
  assert.equal(f.submissions[1].revision, f.submissions[0].revision)
  f.stop()
})

test('completion composer media: an accepted old submission preserves a newer in-flight draft and stays on the editor', async () => {
  const pending = gate()
  const f = await fixture({ createGate: pending })
  const key = f.view.draftStorageKey.value
  const saving = f.view.save()
  await pending.ready
  f.view.form.content = '合成等待期间的新草稿'
  await nextTick()
  const newer = f.records.get(key)
  pending.release()
  await saving
  assert.equal(f.committed, 1)
  assert.deepEqual(f.records.get(key), newer)
  assert.equal(f.view.form.content, '合成等待期间的新草稿')
  assert.deepEqual(f.navigation, [])
  assert.deepEqual(f.emitted, [])
  f.stop()
})

for (const change of ['unmount', 'hide-and-return']) {
  test(`composer session: ${change} while preparing media never sends the stale post`, async () => {
    const f = await fixture()
    const pending = gate()
    f.view.mediaEditor.value = { submission: () => pending.hold(undefined), committed: () => assert.fail('stale editor cannot commit') }
    const saving = f.view.save()
    await pending.ready
    if (change === 'unmount') {
      f.stop()
    }
    else {
      f.hide()
      f.show()
    }
    pending.release()
    await saving
    assert.equal(f.submissions.length, 0)
    assert.deepEqual(f.navigation, [])
    assert.deepEqual(f.toasts, [])
    f.stop()
  })
}

for (const change of ['hide-and-return', 'account']) {
  test(`composer session: contact confirmation cannot cross ${change} even when the new text matches`, async () => {
    const f = await fixture()
    f.view.mediaEditor.value = { submission: async () => undefined, committed: () => {} }
    const content = '合成公开内容，电话13800138000'
    f.view.form.content = content
    const saving = f.view.save()
    await nextTick()
    assert.equal(f.modals.length, 1)
    if (change === 'account') {
      f.store.accountRevision++
      f.store.currentUser = { ...f.store.currentUser, id: 'synthetic-replacement-account' }
      f.view.form.content = content
    }
    else {
      f.hide()
      f.show()
    }
    f.modals[0].success({ confirm: true })
    await saving
    assert.equal(f.submissions.length, 0)
    assert.deepEqual(f.navigation, [])
    assert.deepEqual(f.toasts, [])
    f.stop()
  })
}

for (const editing of [false, true]) {
  for (const change of ['hide-and-return', 'account', 'unmount']) {
    test(`composer session: sent ${editing ? 'edit' : 'new post'} completion after ${change} does not commit or navigate a replacement editor`, async () => {
      const pending = gate()
      const f = await fixture({ createGate: pending, editing })
      const key = f.view.draftStorageKey.value
      const saving = f.view.save()
      await pending.ready
      if (change === 'account') {
        f.store.accountRevision++
        f.store.currentUser = { ...f.store.currentUser, id: 'synthetic-next-author' }
      }
      else if (change === 'unmount') {
        f.stop()
      }
      else {
        f.hide()
        f.show()
      }
      let replacementCommitted = 0
      f.view.mediaEditor.value = { submission: async () => undefined, committed: () => replacementCommitted++ }
      const beforeEvents = [...f.emitted]
      pending.release()
      await saving
      assert.equal(f.submissions.length, 1, 'the already-sent operation is not claimed to be cancelled')
      assert.equal(replacementCommitted, 0)
      assert.deepEqual(f.navigation, [])
      assert.deepEqual(f.toasts, [])
      assert.deepEqual(f.emitted, beforeEvents)
      if (!editing)
        assert.equal(f.records.get(key).requestId, f.submissions[0].requestId, 'keep the submitted intent safely retryable under its original identity')
      f.stop()
    })
  }
}

for (const change of ['hide-and-return', 'account']) {
  test(`composer session: a failed sent post cannot show its old error after ${change}`, async () => {
    const pending = gate()
    const f = await fixture({ createGate: pending, fail: true })
    const saving = f.view.save()
    await pending.ready
    if (change === 'account') {
      f.store.accountRevision++
      f.store.currentUser = { ...f.store.currentUser, id: 'synthetic-next-account' }
    }
    else {
      f.hide()
      f.show()
    }
    pending.release()
    await saving
    assert.deepEqual(f.toasts, [])
    assert.deepEqual(f.navigation, [])
    f.stop()
  })
}

test('composer session: an old preparation cannot release a newer preparation lock', async () => {
  const f = await fixture()
  const first = gate()
  f.view.mediaEditor.value = { submission: () => first.hold(undefined), committed: () => {} }
  const oldSave = f.view.save()
  await first.ready
  f.hide()
  f.show()
  const second = gate()
  f.view.mediaEditor.value = { submission: () => second.hold(undefined), committed: () => {} }
  const newSave = f.view.save()
  await nextTick()
  assert.equal(f.view.preparingMedia.value, true)
  first.release()
  await oldSave
  assert.equal(f.view.preparingMedia.value, true)
  second.release()
  await newSave
  assert.equal(f.view.preparingMedia.value, false)
  assert.equal(f.submissions.length, 1)
  f.stop()
})

test('composer session: a current contact confirmation still publishes exactly once', async () => {
  const f = await fixture()
  f.view.mediaEditor.value = { submission: async () => undefined, committed: () => {} }
  f.view.form.content = '合成公开内容，电话13800138000'
  const saving = f.view.save()
  await nextTick()
  assert.equal(f.modals.length, 1)
  f.modals[0].success({ confirm: true })
  await saving
  assert.equal(f.submissions.length, 1)
  assert.deepEqual(f.navigation, ['/pages/campus'])
  assert.deepEqual(f.toasts, ['发布成功'])
  f.stop()
})

test('composer session: retry after returning from a late accepted save reuses its request without duplicating the post', async () => {
  const pending = gate()
  const f = await fixture({ createGate: pending })
  const key = f.view.draftStorageKey.value
  const oldSave = f.view.save()
  await pending.ready
  f.hide()
  f.show()
  pending.release()
  await oldSave
  assert.equal(f.records.get(key).requestId, f.submissions[0].requestId)
  await f.view.save()
  assert.equal(f.submissions.length, 2)
  assert.equal(f.submissions[1].requestId, f.submissions[0].requestId)
  assert.equal(f.store.posts.length, 1)
  assert.equal(f.records.has(key), false)
  assert.deepEqual(f.toasts, ['发布成功'])
  assert.deepEqual(f.navigation, ['/pages/campus'])
  f.stop()
})

for (const change of ['hide-and-return', 'account']) {
  test(`composer session: a pending version review cannot cross ${change}`, async () => {
    const pending = gate()
    const f = await fixture({ readGate: pending, editing: true })
    f.view.editConflict.value = true
    const reading = f.view.readCurrentForReview()
    await pending.ready
    if (change === 'account') {
      f.store.accountRevision++
      f.store.currentUser = { ...f.store.currentUser, id: 'synthetic-other-reviewer' }
    }
    else {
      f.hide()
      f.show()
    }
    pending.release()
    await reading
    assert.equal(f.view.reviewedPost.value, undefined)
    assert.equal(f.view.reviewError.value, '')
    assert.equal(f.view.reviewLoading.value, false)
    f.stop()
  })
}

test('composer session: a version confirmation cannot adopt an edit revision after returning to the page', async () => {
  const f = await fixture({ editing: true })
  f.view.editConflict.value = true
  const openedRevision = f.view.expectedRevision.value
  f.view.reviewedPost.value = { ...f.existing, editRevision: openedRevision + 1 }
  const confirming = f.view.confirmReviewedVersion()
  assert.equal(f.modals.length, 1)
  f.hide()
  f.show()
  f.modals[0].success({ confirm: true })
  await confirming
  assert.equal(f.view.expectedRevision.value, openedRevision)
  assert.equal(f.view.editConflict.value, true)
  f.stop()
})

for (const operation of ['backup', 'restore']) {
  test(`composer session: a legacy draft ${operation} confirmation cannot cross a page return`, async () => {
    const f = await fixture()
    const input = { type: 'dynamic', content: '合成旧版备份正文' }
    const legacy = { input, key: postDraftFingerprint(input), requestId: 'synthetic-legacy-intent' }
    f.records.set(LEGACY_POST_DRAFT_KEY, legacy)
    f.view.form.content = ''
    f.view.openLegacyDraft()
    let confirming
    if (operation === 'restore') {
      f.view.legacyBackedUp.value = true
      confirming = f.view.recoverLegacyDraft()
    }
    else {
      confirming = f.view.confirmLegacyBackup()
    }
    assert.equal(f.modals.length, 1)
    f.hide()
    f.show()
    f.modals[0].success({ confirm: true })
    await confirming
    if (operation === 'restore') {
      assert.equal(f.view.form.content, '')
      assert.notEqual(f.records.get(f.view.draftStorageKey.value)?.input.content, input.content)
      assert.deepEqual(f.toasts, [])
    }
    else {
      assert.equal(f.view.legacyBackedUp.value, false)
    }
    assert.deepEqual(f.records.get(LEGACY_POST_DRAFT_KEY), legacy)
    f.stop()
  })
}
