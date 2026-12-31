/* eslint-disable test/no-import-node-test -- This suite runs with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { h, nextTick, reactive } from 'vue'
import { byClass, compileComponent, dataModule, element, findComponent, gate, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

const storeModule = dataModule('export const useCommunityStore = () => globalThis.__mediaEditorFixture.store')
const transportModule = dataModule('export const cloudTransport = (...args) => globalThis.__mediaEditorFixture.transport(...args)')
const editorPorts = { '../stores/community': storeModule, '../repositories/community/runtime': transportModule }
const panelUrl = compileComponent('../src/components/media/MediaUploadPanel.vue', editorPorts)
const editorUrl = compileComponent('../src/components/CommunityMediaEditor.vue', { ...editorPorts, './media/MediaUploadPanel.vue': panelUrl })
const composerUrl = compileComponent('../src/components/CommunityComposer.vue', { ...editorPorts, './CommunityMediaEditor.vue': editorUrl })
const [{ default: Editor }, { default: Composer }] = await Promise.all([import(editorUrl), import(composerUrl)])
const { postDraftFingerprint, postDraftKey } = await import('../src/repositories/community/post-draft.ts')

test('拖图时上传进度可以更新，只有图片顺序或可编辑状态改变才撤销操作', async (t) => {
  const { default: Grid } = await import(compileComponent('../src/components/media/PostPhotoGrid.vue'))
  const previous = globalThis.uni
  globalThis.uni = {
    createSelectorQuery: () => ({
      in() { return this },
      selectAll() { return this },
      boundingClientRect(callback) {
        callback([0, 100].map(left => ({ left, right: left + 100, top: 0, bottom: 100 })))
        return this
      },
      exec() {},
    }),
  }
  t.after(() => globalThis.uni = previous)
  const props = reactive({ photos: [{ key: 'a' }, { key: 'b' }], disabled: false })
  const moves = []
  const root = element('root')
  const app = renderer.createApp({ render: () => h(Grid, { ...props, onMove: (...keys) => moves.push(keys) }) })
  app.mount(root)
  t.after(() => app.unmount())
  const handle = () => byClass(root, 'post-photo-handle').props
  const touch = { clientX: 140, clientY: 30 }
  async function hold() {
    handle().onTouchstart({ touches: [{ ...touch, clientX: 40 }] })
    handle().onTouchmove({ touches: [touch], stopPropagation() {}, preventDefault() {} })
    await nextTick()
    assert.ok(byClass(root, 'dragging'))
  }
  await hold()
  props.photos = props.photos.map(photo => ({ ...photo, progress: 51 }))
  await nextTick()
  assert.ok(byClass(root, 'dragging'))
  handle().onTouchend({ changedTouches: [touch] })
  assert.deepEqual(moves, [['a', 'b']])
  await hold()
  props.photos.reverse()
  await nextTick()
  assert.ok(!byClass(root, 'dragging'))
  await hold()
  props.disabled = true
  await nextTick()
  assert.ok(!byClass(root, 'dragging'))
  handle().onTouchend({ changedTouches: [touch] })
  assert.deepEqual(moves, [['a', 'b']])
})

const originalId = 'synthetic-retained-image'
const photoId = 'synthetic-approved-copy'
const good = { ok: true, data: { state: 'attached' } }
const unavailable = { ok: false, error: { code: 'MEDIA_UNAVAILABLE' } }
const rejectedImage = { ok: true, data: { state: 'rejected' } }
const pickerSource = 'synthetic-picker-source.jpg'
const copyPath = 'synthetic-encoded-copy.jpg'
const jpeg = Uint8Array.of(0xFF, 0xD8, 0xFF, 0xDA, 0, 8, 1, 1, 0, 0, 63, 0, 17, 0xFF, 0xD9)
const pickerResult = { tempFiles: [{ tempFilePath: pickerSource, size: 1024 }] }
const mediaNotice = '请等图片审核通过，或移除未能上传的图片后继续。'

async function fixture(t, { composer = false, retainedIds = [originalId], staged = false, stopped: mediaStopped = false, reserveState = 'ready', resolveDraft = async () => ({ status: 'closed' }) } = {}) {
  const props = reactive({ retainedIds, scopeKey: 'synthetic-account-1', active: true })
  const mounted = reactive({ key: 1 })
  const statusResponses = []
  const requests = []
  const toasts = []
  const navigation = []
  const submissions = []
  const closed = []
  const storage = new Map()
  const fileCalls = []
  const postResponse = gate()
  let failStorageWrites = false
  let confirmClearing = false
  const store = reactive({
    backendMode: 'cloud',
    backendEnvironment: 'synthetic-environment',
    loaded: true,
    accountState: 'active',
    ownDataBusy: false,
    accountRevision: 1,
    submitting: false,
    currentUser: { id: 'synthetic-owner', nickname: '合成用户' },
    async closePostDraftRequest(requestId) {
      closed.push(requestId)
      store.submitting = true
      try {
        return await resolveDraft()
      }
      finally {
        store.submitting = false
      }
    },
    async createPost(input, requestId) {
      submissions.push({ input: JSON.parse(JSON.stringify(input)), requestId })
      return { id: 'post_synthetic_new' }
    },
    setPublishedPost() {},
    async updatePost(id, input, revision) {
      submissions.push({ id, input: JSON.parse(JSON.stringify(input)), revision })
      store.submitting = true
      await postResponse.hold()
      store.submitting = false
    },
  })
  const initialPost = { type: 'dynamic', content: '合成图片动态正文', editRevision: 7, media: retainedIds.map(id => ({ id })) }
  const draftInput = { type: 'lost-found', content: '合成草稿正文', location: '合成地点', mediaAssetIds: retainedIds }
  const draftKey = postDraftKey('cloud', store.backendEnvironment, store.currentUser.id)
  const originalDraft = { input: draftInput, key: postDraftFingerprint(draftInput), requestId: 'synthetic-original-publication', ...(staged && { stagedPhotos: true }) }
  if (composer === 'restored')
    storage.set(draftKey, originalDraft)
  const snapshot = { uni: globalThis.uni, wx: globalThis.wx, document: globalThis.document }
  const pickers = []
  globalThis.__mediaEditorFixture = {
    store,
    async transport(action, input) {
      requests.push({ action, input })
      if (action === 'getMediaCapabilities') {
        if (typeof mediaStopped === 'function')
          return mediaStopped()
        if (mediaStopped === 'request error')
          throw new Error('Synthetic media capability unavailable')
        if (mediaStopped)
          return { ok: true, data: { upload: false, access: true } }
        return { ok: true, data: { upload: true, access: true, maxImages: 3, maxBytes: 10000, mimes: ['image/jpeg', 'image/png'] } }
      }
      if (action === 'getMediaStatus')
        return statusResponses.length ? statusResponses.shift()() : good
      if (action === 'reserveMediaUpload')
        return { ok: true, data: { assetId: photoId, state: reserveState } }
      if (action === 'cancelMediaUpload')
        return { ok: true, data: {} }
      assert.fail(`Unexpected synthetic transport action ${action}`)
    },
  }
  globalThis.wx = {
    chooseMedia: options => pickers.push(options),
    getImageInfo({ src, success }) {
      fileCalls.push(['measure', src])
      success(src === pickerSource ? { width: 1280, height: 960 } : { width: 1279, height: 959 })
    },
    compressImage({ src, success }) {
      fileCalls.push(['compress', src])
      success({ tempFilePath: copyPath })
    },
    getFileSystemManager: () => ({
      getFileInfo({ filePath, success }) {
        fileCalls.push(['stat', filePath])
        success({ size: jpeg.length })
      },
      readFile({ filePath, success }) {
        fileCalls.push(['read', filePath])
        success({ data: jpeg.buffer })
      },
      unlink: ({ filePath }) => fileCalls.push(['unlink', filePath]),
    }),
  }
  globalThis.uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync(key, value) {
      if (failStorageWrites)
        throw new Error('Synthetic storage write failed')
      storage.set(key, JSON.parse(JSON.stringify(value)))
    },
    removeStorageSync: key => storage.delete(key),
    showToast: input => toasts.push(input.title),
    showModal: async () => ({ confirm: confirmClearing }),
    navigateBack: () => navigation.push('back'),
    navigateTo: ({ url }) => navigation.push(url),
    switchTab({ url, success }) {
      navigation.push(url)
      success?.()
    },
  }
  globalThis.document = { activeElement: null }
  const root = element('root')
  const app = renderer.createApp({
    render: () => composer
      ? h(Composer, { key: mounted.key, ...(composer === 'restored' || composer === 'fresh' ? {} : { postId: 'synthetic-post', initialPost }) })
      : h(Editor, { key: mounted.key, ...props }),
  })
  const page = app.mount(root).$
  let stopped = false
  function stop() {
    if (stopped)
      return
    stopped = true
    call('onUnload')
    app.unmount()
  }
  function call(name) {
    for (const callback of page[name] ?? [])
      callback()
  }
  t.after(() => {
    stop()
    postResponse.release()
    Object.assign(globalThis, snapshot)
    delete globalThis.__mediaEditorFixture
  })
  await tick()
  if (!mediaStopped)
    assert.ok(findComponent(page.subTree, Editor)?.draft)
  return {
    props,
    mounted,
    store,
    requests,
    toasts,
    navigation,
    submissions,
    closed,
    storage,
    originalDraft,
    draftKey,
    statusResponses,
    pickers,
    fileCalls,
    postResponse,
    get editor() { return findComponent(page.subTree, Editor) },
    get composer() { return findComponent(page.subTree, Composer) },
    failStorageWrites: (value) => { failStorageWrites = value },
    confirmClearing: (value) => { confirmClearing = value },
    control: name => byClass(root, name),
    hide: () => call('onHide'),
    show: () => call('onShow'),
    stop,
  }
}

function photoDraftButton(f, label) {
  const button = f.control('draft-photos')?.children.find(child => child.tag === 'button' && (!label || child.text.trim() === label))
  assert.ok(button)
  return button
}

test('发帖读图片配置超时可手动重试，旧响应不清空新的编辑器或正文', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = gate()
  let attempts = 0
  const f = await fixture(t, { composer: 'fresh', stopped: () => {
    attempts++
    return attempts === 1
      ? pending.hold({ ok: true, data: { upload: false } })
      : { ok: true, data: { upload: true, maxImages: 3, maxBytes: 10000, mimes: ['image/jpeg', 'image/png'] } }
  } })
  t.after(pending.release)
  f.composer.form.content = '合成待发内容'
  t.mock.timers.tick(15001)
  await tick()
  assert.equal(attempts, 1)
  const retry = f.control('photo-retry')
  assert.ok(retry)
  await retry.props.onTap()
  await tick()
  const current = f.editor.draft
  assert.ok(current)
  assert.ok(f.control('media-upload-add'))
  pending.release()
  await tick()
  assert.equal(f.editor.draft, current)
  assert.equal(f.composer.form.content, '合成待发内容')
  assert.equal(f.control('photo-retry'), undefined)
  assert.equal(attempts, 2)
  assert.deepEqual(f.submissions, [])
})

for (const stopped of ['upload disabled', 'request error']) {
  test(`reopened cloud draft can explicitly detach pictures after ${stopped}`, async (t) => {
    const f = await fixture(t, { composer: 'restored', stopped })
    assert.equal(f.editor.draft, undefined)
    assert.equal(photoDraftButton(f).text.trim(), '移除草稿图片，保留正文')
    await photoDraftButton(f).props.onClick()
    await nextTick()
    assert.deepEqual(f.closed, [f.originalDraft.requestId])
    assert.equal(f.submissions.length, 0)
    const textDraft = f.storage.get(f.draftKey)
    assert.equal(textDraft.input.content, f.originalDraft.input.content)
    assert.equal(textDraft.input.location, f.originalDraft.input.location)
    assert.equal(textDraft.input.mediaAssetIds, undefined)
    assert.notEqual(textDraft.requestId, f.originalDraft.requestId)
    assert.equal(f.control('draft-photos'), undefined)
    await f.control('submit').props.onClick()
    assert.equal(f.submissions.length, 1)
    assert.equal(f.submissions[0].input.content, f.originalDraft.input.content)
    assert.equal(f.submissions[0].input.mediaAssetIds, undefined)
    assert.equal(f.submissions[0].requestId, textDraft.requestId)
  })
}

test('a reopened draft keeps the first possible publication through a saved text edit and shows the original post when already published', async (t) => {
  const f = await fixture(t, { composer: 'restored', stopped: 'upload disabled', resolveDraft: async () => ({ status: 'published', postId: 'post_synthetic_previous' }) })
  f.composer.form.content = '此次修改的合成草稿正文'
  const edited = f.storage.get(f.draftKey)
  assert.notEqual(edited.requestId, f.originalDraft.requestId)
  assert.equal(edited.pendingMediaRequestId, f.originalDraft.requestId)
  f.mounted.key++
  await nextTick()
  assert.equal(f.composer.form.content, edited.input.content)
  await photoDraftButton(f).props.onClick()
  await nextTick()
  assert.deepEqual(f.closed, [f.originalDraft.requestId])
  assert.deepEqual(f.storage.get(f.draftKey), edited)
  assert.equal(photoDraftButton(f).text.trim(), '查看已发布帖子')
  await f.control('submit').props.onClick()
  assert.equal(f.submissions.length, 0)
  await photoDraftButton(f).props.onClick()
  assert.deepEqual(f.navigation, ['/pages/community/post-detail?id=post_synthetic_previous'])
  await photoDraftButton(f, '清除本机草稿').props.onClick()
  assert.deepEqual(f.storage.get(f.draftKey), edited)
  f.confirmClearing(true)
  await photoDraftButton(f, '清除本机草稿').props.onClick()
  await nextTick()
  assert.equal(f.storage.has(f.draftKey), false)
  assert.equal(f.composer.form.content, '')
  assert.equal(f.control('draft-photos'), undefined)
})

test('when the original publication cannot be verified, the original draft and pictures remain recoverable', async (t) => {
  const f = await fixture(t, {
    composer: 'restored',
    stopped: 'request error',
    async resolveDraft() {
      throw new Error('Synthetic older server or network failure')
    },
  })
  await photoDraftButton(f).props.onClick()
  await nextTick()
  assert.equal(f.submissions.length, 0)
  assert.deepEqual(f.storage.get(f.draftKey), f.originalDraft)
  assert.deepEqual(f.composer.form.mediaAssetIds, [originalId])
  assert.match(f.composer.draftStorageIssue, /原草稿已保留/)
  assert.equal(photoDraftButton(f).text.trim(), '移除草稿图片，保留正文')
})

test('a draft check completing after the page hides cannot remove the saved pictures or navigate', async (t) => {
  const pending = gate()
  const f = await fixture(t, { composer: 'restored', stopped: 'upload disabled', resolveDraft: () => pending.hold({ status: 'closed' }) })
  const removal = photoDraftButton(f).props.onClick()
  await pending.ready
  f.hide()
  f.show()
  pending.release()
  await removal
  assert.deepEqual(f.storage.get(f.draftKey), f.originalDraft)
  assert.deepEqual(f.composer.form.mediaAssetIds, [originalId])
  assert.deepEqual(f.navigation, [])
  await photoDraftButton(f).props.onClick()
  assert.equal(f.storage.get(f.draftKey).input.mediaAssetIds, undefined)
})

test('a draft check does not overwrite a newer record from another page', async (t) => {
  const pending = gate()
  const f = await fixture(t, { composer: 'restored', stopped: 'upload disabled', resolveDraft: () => pending.hold({ status: 'closed' }) })
  const removal = photoDraftButton(f).props.onClick()
  await pending.ready
  const input = { ...f.originalDraft.input, content: '另一页面保存的合成正文' }
  const newer = { input, key: postDraftFingerprint(input), requestId: 'synthetic-other-request', pendingMediaRequestId: f.originalDraft.requestId }
  f.storage.set(f.draftKey, newer)
  pending.release()
  await removal
  assert.deepEqual(f.storage.get(f.draftKey), newer)
  assert.deepEqual(f.composer.form.mediaAssetIds, [originalId])
  assert.deepEqual(f.submissions, [])
})

test('failing to save the new text draft leaves the original one available for a retry', async (t) => {
  const f = await fixture(t, { composer: 'restored', stopped: 'upload disabled' })
  f.failStorageWrites(true)
  await photoDraftButton(f).props.onClick()
  assert.deepEqual(f.storage.get(f.draftKey), f.originalDraft)
  assert.deepEqual(f.composer.form.mediaAssetIds, [originalId])
  assert.match(f.composer.draftStorageIssue, /未能保存去图后的草稿/)
  assert.deepEqual(f.submissions, [])
  f.failStorageWrites(false)
  await photoDraftButton(f).props.onClick()
  assert.equal(f.storage.get(f.draftKey).input.mediaAssetIds, undefined)
})

test('a new cloud image submission waits until its request was saved locally', async (t) => {
  const f = await fixture(t, { composer: 'fresh' })
  f.composer.form.content = '此前已保存的合成纯文字'
  const old = f.storage.get(f.draftKey)
  const queue = f.editor.draft.queue
  const adding = f.editor.pick()
  f.pickers.at(-1).success(pickerResult)
  const files = await adding
  const [id] = queue.add(files).added
  await queue.run(id)
  const staged = f.storage.get(f.draftKey)
  assert.deepEqual(staged.input.mediaAssetIds, [photoId])
  assert.equal(staged.stagedPhotos, true)
  f.failStorageWrites(true)
  await f.control('submit').props.onClick()
  assert.deepEqual(f.submissions, [])
  assert.deepEqual(f.storage.get(f.draftKey), staged)
  assert.equal(f.composer.form.content, old.input.content)
  f.failStorageWrites(false)
  await f.control('submit').props.onClick()
  assert.equal(f.submissions.length, 1)
  assert.notEqual(f.submissions[0].requestId, old.requestId)
  assert.deepEqual(f.submissions[0].input.mediaAssetIds, [photoId])
})

test('a pending review stays in the author draft over a remount and only publishes after its current result passes', async (t) => {
  const f = await fixture(t, { composer: 'fresh', reserveState: 'pending_review' })
  f.composer.form.content = '待审核照片的合成正文'
  const queue = f.editor.draft.queue
  const selection = f.editor.pick()
  f.pickers.at(-1).success(pickerResult)
  await queue.run(queue.add(await selection).added[0])
  assert.equal(f.storage.get(f.draftKey).stagedPhotos, true)
  assert.deepEqual(f.storage.get(f.draftKey).input.mediaAssetIds, [photoId])
  f.mounted.key++
  await tick()
  assert.equal(f.requests.some(request => request.action === 'cancelMediaUpload'), false)
  assert.equal(f.composer.pendingMediaRequestId, '')
  assert.deepEqual(f.editor.retained, [photoId])
  f.statusResponses.push(async () => ({ ok: true, data: { state: 'pending_review' } }))
  await f.control('submit').props.onClick()
  assert.deepEqual(f.submissions, [])
  assert.match(f.editor.notice, /等待审核/)
  f.statusResponses.push(async () => ({ ok: true, data: { state: 'ready' } }))
  await f.control('submit').props.onClick()
  assert.deepEqual(f.submissions.map(post => post.input.mediaAssetIds), [[photoId]])
  assert.equal(f.requests.filter(request => request.action === 'reserveMediaUpload').length, 1)
  assert.deepEqual(f.closed, [])
})

test('草稿图片状态读取超时解除发布锁，保留原图等用户重试，不重复上传', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t, { composer: 'restored', staged: true })
  const pending = gate()
  t.after(pending.release)
  f.statusResponses.push(() => pending.hold(rejectedImage))
  const first = f.control('submit').props.onClick()
  await pending.ready
  t.mock.timers.tick(15001)
  await tick()
  assert.equal(f.composer.preparingMedia, false)
  await first
  assert.match(f.editor.notice, /超时/)
  assert.deepEqual(f.storage.get(f.draftKey).input.mediaAssetIds, [originalId])
  assert.deepEqual(f.submissions, [])
  await f.control('submit').props.onClick()
  pending.release()
  await tick()
  assert.deepEqual(f.submissions.map(row => row.input.mediaAssetIds), [[originalId]])
  assert.equal(f.requests.filter(request => request.action === 'getMediaStatus').length, 2)
  assert.equal(f.requests.some(request => request.action === 'reserveMediaUpload'), false)
})

test('moving an uploaded cloud photo before a retained draft photo survives reopening and publishes in that order without uploading again', async (t) => {
  const f = await fixture(t, { composer: 'restored', staged: true })
  const queue = f.editor.draft.queue
  const [id] = queue.add([{ path: copyPath, bytes: jpeg.length, mime: 'image/jpeg' }]).added
  f.editor.movePhoto(`upload:${id}`, `saved:${originalId}`)
  await queue.run(id)
  assert.deepEqual(f.storage.get(f.draftKey).input.mediaAssetIds, [photoId, originalId])
  f.mounted.key++
  await tick()
  assert.deepEqual(f.editor.retained, [photoId, originalId])
  await f.control('submit').props.onClick()
  assert.deepEqual(f.submissions.map(row => row.input.mediaAssetIds), [[photoId, originalId]])
  assert.equal(f.requests.filter(request => request.action === 'reserveMediaUpload').length, 1)
  assert.deepEqual(f.closed, [])
})

test('editing a published post sends a changed retained-photo order without a new upload', async (t) => {
  const otherId = 'synthetic-second-retained'
  const f = await fixture(t, { composer: true, retainedIds: [originalId, otherId] })
  f.editor.movePhoto(`saved:${otherId}`, `saved:${originalId}`)
  const saving = f.control('submit').props.onClick()
  await f.postResponse.ready
  f.postResponse.release()
  await saving
  assert.deepEqual(f.submissions.map(row => row.input.mediaAssetIds), [[otherId, originalId]])
  assert.equal(f.requests.filter(request => request.action === 'reserveMediaUpload').length, 0)
})

test('removing the last image in the editor never publishes before the replacement request is saved', async (t) => {
  const f = await fixture(t, { composer: 'restored' })
  f.editor.toggleRetained(originalId)
  f.failStorageWrites(true)
  await f.control('submit').props.onClick()
  await f.control('submit').props.onClick()
  assert.deepEqual(f.submissions, [])
  assert.deepEqual(f.storage.get(f.draftKey), f.originalDraft)
  assert.deepEqual(f.closed, [f.originalDraft.requestId, f.originalDraft.requestId])
  f.failStorageWrites(false)
  await f.control('submit').props.onClick()
  assert.equal(f.submissions.length, 1)
  assert.notEqual(f.submissions[0].requestId, f.originalDraft.requestId)
  assert.deepEqual(f.submissions[0].input.mediaAssetIds, [])
})

for (const change of ['page', 'account', 'scope', 'inactive']) {
  test(`media editor session: an old retained-image check cannot set the new ${change} notice or release its busy state`, async (t) => {
    const f = await fixture(t)
    const old = gate()
    f.statusResponses.push(() => old.hold(unavailable))
    const oldDraft = f.editor.draft
    const rejected = assert.rejects(f.editor.submission())
    await old.ready
    if (change === 'page') {
      f.mounted.key++
    }
    else if (change === 'account') {
      f.store.accountState = 'absent'
      assert.equal(f.editor.draft, undefined)
      f.store.accountRevision++
      f.store.accountState = 'active'
    }
    else if (change === 'scope') {
      f.props.scopeKey = 'synthetic-replacement-scope'
    }
    else {
      f.props.active = false
      await nextTick()
      assert.equal(f.editor.draft, undefined)
      f.props.active = true
    }
    await tick()
    const replacement = f.editor.draft
    assert.ok(replacement)
    assert.notEqual(replacement, oldDraft)
    await assert.rejects(oldDraft.submission(), { code: 'MEDIA_UNAVAILABLE' })
    const current = gate()
    f.statusResponses.push(() => current.hold(good))
    const second = f.editor.submission()
    await current.ready
    assert.equal(f.editor.checking, true)
    old.release()
    await rejected
    t.diagnostic(JSON.stringify({ change, oldDraftDisposed: true, busy: f.editor.checking, notice: f.editor.notice }))
    assert.equal(f.editor.notice, '')
    assert.equal(f.editor.checking, true)
    assert.equal(f.editor.draft, replacement)
    current.release()
    assert.equal(await second, undefined)
    assert.equal(f.editor.checking, false)
    assert.equal(f.editor.notice, '')
    f.editor.committed()
    await assert.rejects(replacement.submission(), { code: 'MEDIA_UNAVAILABLE' })
  })
}

test('media editor session: an immediately prepared old draft cannot become a valid submission after leaving', async (t) => {
  const f = await fixture(t, { composer: true, retainedIds: [] })
  const editor = f.editor
  const oldDraft = editor.draft
  const rejected = assert.rejects(editor.submission(), { code: 'MEDIA_UNAVAILABLE' })
  const saving = f.control('submit').props.onClick()
  f.stop()
  await Promise.all([rejected, saving])
  await assert.rejects(oldDraft.submission(), { code: 'MEDIA_UNAVAILABLE' })
  t.diagnostic(JSON.stringify({ unmountedDraftDisposed: true, postCalls: f.submissions.length, toasts: f.toasts, navigation: f.navigation }))
  assert.equal(editor.notice, '')
  assert.deepEqual(f.submissions, [])
  assert.deepEqual(f.toasts, [])
  assert.deepEqual(f.navigation, [])
})

test('media editor session: a current retained-image failure still reports the useful error and permits retry', async (t) => {
  const f = await fixture(t)
  f.statusResponses.push(async () => rejectedImage)
  await assert.rejects(f.editor.submission(), { code: 'MEDIA_UNAVAILABLE' })
  await nextTick()
  assert.equal(f.control('media-notice').text, mediaNotice)
  assert.equal(f.editor.checking, false)
  assert.equal(await f.editor.submission(), undefined)
  await nextTick()
  assert.equal(f.control('media-notice'), undefined)
  assert.equal(f.editor.checking, false)
  t.diagnostic(JSON.stringify({ rejectedNotice: mediaNotice, retrySucceeded: true, busy: f.editor.checking }))
})

test('a mini-program without browser cancellation preserves a compressed copy over a picker hide and aborts a late choice after leaving', async (t) => {
  const originalController = globalThis.AbortController
  globalThis.AbortController = undefined
  t.after(() => {
    globalThis.AbortController = originalController
  })
  const f = await fixture(t, { composer: true, retainedIds: [] })
  const draft = f.editor.draft
  const choosing = f.control('media-upload-add').props.onTap()
  const selection = f.pickers.at(-1)
  assert.deepEqual(selection.sizeType, ['original', 'compressed'])
  assert.equal(f.control('photo-original-toggle'), undefined)
  assert.deepEqual(selection.mediaType, ['image'])
  f.hide()
  f.show()
  selection.success(pickerResult)
  await choosing
  await tick()
  assert.equal(f.editor.draft, draft)
  assert.equal(f.control('media-upload-thumb').props.src, copyPath)
  assert.equal(f.control('media-upload-ready').text, '审核通过')
  assert.deepEqual(await f.editor.submission(), [photoId])
  assert.ok(f.fileCalls.some(([operation, path]) => operation === 'read' && path === copyPath))
  assert.equal(f.fileCalls.filter(([operation, path]) => operation === 'read' && path === pickerSource).length, 1)
  const reads = f.fileCalls.filter(([operation]) => operation === 'read').length
  for (const leave of ['account', 'unmount']) {
    const late = assert.rejects(f.editor.pick(), { name: 'AbortError' })
    f.hide()
    if (leave === 'account')
      f.store.accountState = 'absent'
    else
      f.stop()
    f.pickers.at(-1).success(pickerResult)
    await late
    assert.equal(f.fileCalls.filter(([operation]) => operation === 'read').length, reads)
    if (leave === 'account') {
      f.store.accountState = 'active'
      f.show()
      await tick()
    }
  }
  assert.equal(f.fileCalls.some(([operation, path]) => operation === 'unlink' && path === pickerSource), false)
  t.diagnostic(JSON.stringify({ pickerSizeType: selection.sizeType, sameDraft: true, renderedCopy: copyPath, latePickerReadAfterAccountLossOrUnmount: false, reads }))
})

for (const finishFirst of ['old', 'current']) {
  test(`mounted composer: retained-image results from before hide cannot affect the current save when ${finishFirst} finishes first`, async (t) => {
    const f = await fixture(t, { composer: true })
    const draft = f.editor.draft
    const choosing = f.control('media-upload-add').props.onTap()
    f.pickers.at(-1).success(pickerResult)
    await choosing
    await tick()
    assert.equal(f.control('media-upload-ready').text, '审核通过')

    const old = gate()
    const current = gate()
    f.statusResponses.push(() => old.hold(unavailable), () => current.hold(good))
    const save = f.control('submit').props.onClick
    const first = save()
    await old.ready
    f.hide()
    f.show()
    const second = save()
    await current.ready
    if (finishFirst === 'current') {
      current.release()
      await f.postResponse.ready
    }
    old.release()
    await first
    await nextTick()
    const remove = f.control('media-upload-remove')
    const actual = {
      finishFirst,
      sameDraft: f.editor.draft === draft,
      busy: f.editor.checking,
      addDisabled: f.control('media-upload-add').props.disabled,
      removeDisabled: remove.props.disabled,
      notice: f.control('media-notice')?.text ?? '',
      postCalls: f.submissions.length,
      toasts: [...f.toasts],
    }
    if (!remove.props.disabled)
      await remove.props.onTap()
    const queueAfterTap = draft.queue.snapshot().map(row => row.state)
    if (finishFirst === 'old') {
      current.release()
      await f.postResponse.ready
    }
    f.postResponse.release()
    await second
    t.diagnostic(JSON.stringify({ ...actual, queueAfterTap, finalPostCalls: f.submissions.length, mediaPayload: f.submissions[0]?.input.mediaAssetIds, finalToasts: f.toasts }))
    assert.equal(actual.sameDraft, true)
    assert.equal(actual.busy, finishFirst === 'old')
    assert.equal(actual.addDisabled, true)
    assert.equal(actual.removeDisabled, true)
    assert.equal(actual.notice, '')
    assert.equal(actual.postCalls, finishFirst === 'old' ? 0 : 1)
    assert.deepEqual(actual.toasts, [])
    assert.equal(f.submissions.length, 1)
    assert.deepEqual(queueAfterTap, ['ready'])
    assert.deepEqual(f.submissions[0].input.mediaAssetIds, [originalId, photoId])
    assert.deepEqual(f.toasts, ['已保存'])
  })
}
