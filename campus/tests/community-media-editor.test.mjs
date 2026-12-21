/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import ts from 'typescript'
import { effectScope, reactive } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import './helpers/app-loader.mjs'

const component = new URL('../src/components/CommunityMediaEditor.vue', import.meta.url)
const { descriptor } = parse(readFileSync(component, 'utf8'))
const script = compileScript(descriptor, { id: 'media-editor-regression' })
const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
const moduleUrl = source => `data:text/javascript,${encodeURIComponent(source)}`
const imports = {
  'vue': moduleUrl(`export * from ${JSON.stringify(import.meta.resolve('vue'))}; export const onUnmounted = callback => { globalThis.__editorFixture.unmount = callback }`),
  '@dcloudio/uni-app': moduleUrl('export const onHide = cb => { globalThis.__editorFixture.hide = cb }; export const onShow = cb => { globalThis.__editorFixture.show = cb }'),
  '../repositories/community/runtime': moduleUrl('export const cloudTransport = (...args) => globalThis.__editorFixture.transport(...args)'),
  '../repositories/community/browser-media': moduleUrl('export const canUseBrowserPhotos = () => !!globalThis.__editorFixture.browser'),
  '../repositories/community/browser-media-editor': moduleUrl('export const browserPhotoSession = () => globalThis.__editorFixture.browser'),
  '../repositories/community/contract': moduleUrl('export const clientRequestId = () => "editor-fixture-request-" + ++globalThis.__editorFixture.sequence'),
  '../services/media-files': moduleUrl(`export { weChatMediaFailure } from ${JSON.stringify(new URL('../services/media-files.ts', component).href)}; export const createWeChatMediaFiles = () => globalThis.__editorFixture.files`),
  '../services/media/cloud': moduleUrl(`export { withMediaReadTimeout } from ${JSON.stringify(new URL('../services/media/cloud.ts', component).href)}; export const createCloudMediaPorts = () => ({ upload: globalThis.__editorFixture.port })`),
  '../stores/community': moduleUrl('export const useCommunityStore = () => globalThis.__editorFixture.store'),
  '@wot-ui/ui/components/wd-icon/wd-icon.vue': moduleUrl('export default {}'),
  './media/MediaUploadPanel.vue': moduleUrl('export default {}'),
  './media/PostPhotoGrid.vue': moduleUrl('export default {}'),
}
const output = outputText.replace(/from (['"])([^'"]+)\1/g, (_, _quote, specifier) => `from ${JSON.stringify(imports[specifier] ?? new URL(`${specifier}.ts`, component).href)}`)
const { default: Editor } = await import(moduleUrl(output))

async function fixture(run, local = false) {
  const previousWx = globalThis.wx
  const previousUni = globalThis.uni
  const scoped = effectScope()
  const state = {
    confirm: false,
    sequence: 0,
    request: null,
    failPath: null,
    uploads: [],
    store: reactive({ backendMode: local ? 'local' : 'cloud', currentUser: { id: 'me' }, accountState: 'active', accountRevision: 1, ownDataBusy: false, submitting: false }),
    files: {
      read: async () => Uint8Array.from([0xFF, 0xD8, 0xFF]),
      measure: async path => path.endsWith('-derived') ? { width: 1279, height: 959 } : { width: 1280, height: 960 },
      compressedCopy: async (path) => {
        if (path === state.failPath)
          throw new Error('local encoder unavailable')
        return { tempFilePath: `${path}-derived`, size: 900, width: 1280, height: 960, mime: 'image/jpeg' }
      },
      remove: () => {},
    },
    transport: async (action) => {
      assert.equal(local, false, 'local editor must never call cloud transport')
      assert.equal(action, 'getMediaCapabilities')
      return { ok: true, data: { upload: true, maxImages: 3, maxBytes: 5000000, originalUploadMaxBytes: 5000000, maxImageEdge: 6000, maxImagePixels: 8388608, mimes: ['image/jpeg', 'image/png'] } }
    },
    port: {
      reserve: input => state.reserve(input),
      upload: async (_target, path) => state.uploads.push(path),
      finish: async () => ({ state: 'ready' }),
      status: async () => ({ state: 'ready' }),
      cancel: id => state.cancel(id),
      releaseLocal: path => state.releaseLocal(path),
    },
    reserve: async () => ({ assetId: 'approved-image', state: 'reserved', sessionId: 'session', uploadTarget: 'synthetic' }),
    cancel: async () => {},
    releaseLocal: () => {},
  }
  globalThis.__editorFixture = state
  globalThis.wx = {
    ...(local && { env: { USER_DATA_PATH: 'wxfile://usr' }, getFileSystemManager: () => state.localFS }),
    chooseMedia: (options) => {
      state.request = options
    },
  }
  globalThis.uni = { getStorageSync: () => '', showModal: options => options.success({ confirm: state.confirm }) }
  try {
    state.props = reactive({ retainedIds: [], scopeKey: 'post-draft', active: true })
    const view = scoped.run(() => Editor.setup(state.props, { expose: () => {} }))
    await tick()
    assert(local ? view.localSession.value : view.draft.value)
    await run(view, state)
  }
  finally {
    state.unmount?.()
    scoped.stop()
    globalThis.wx = previousWx
    globalThis.uni = previousUni
    delete globalThis.__editorFixture
  }
}

const file = { tempFilePath: 'synthetic-picture', size: 1024 }

test('H5 草稿恢复遇到切后台时禁止误发空图，按原顺序恢复且每张只读一次', async () => fixture(async (view, state) => {
  const delayed = Promise.withResolvers()
  const reads = []
  const ids = ['first', 'second']
  state.browser = {
    release() {},
    dispose() {},
    async item(id) {
      reads.push(id)
      return { id }
    },
    async path(id) {
      reads.push(id)
      return id === 'first' ? delayed.promise : 'blob:second'
    },
  }
  state.props.retainedIds = ids
  await tick()
  state.hide()
  state.show()
  await assert.rejects(view.submission(), /图片/)
  delayed.resolve('blob:first')
  await tick()
  assert.deepEqual(reads, ids)
  assert.deepEqual(view.localPhotos.value.map(item => item.path), ['blob:first', 'blob:second'])
  assert.deepEqual(await view.submission(), ids)
  assert.deepEqual(reads, [...ids, ...ids], '提交时逐图重新确认')
}, true))

test('微信本机九图恢复只读一次各文件头，保留缺失原图的移除入口', async () => fixture(async (view, state) => {
  const ids = Array.from({ length: 9 }, (_, index) => `lp_me_0_160_120_3_j_${index === 0 ? 'o3j_' : ''}${index}`)
  const headers = []
  let missing
  state.localFS = {
    accessSync() {},
    readdirSync: () => [],
    statSync: path => ({ size: 3, isFile: () => path !== missing }),
    readFileSync(path) {
      headers.push(path)
      return Uint8Array.of(255, 216, 255).buffer
    },
  }
  state.props.retainedIds = ids
  assert.deepEqual(view.localPhotos.value.map(item => item.key), ids)
  assert.equal(view.localPhotos.value.some(item => item.missing), false)
  assert.equal(headers.length, 10, '8 张单图加一对原图、预览')
  assert.equal(new Set(headers).size, 10)
  missing = headers.find(path => path.endsWith(`/${ids[0]}.jpg`))
  state.props.scopeKey = 'reopened'
  assert.equal(view.localPhotos.value[0].missing, true)
  view.toggleLocal(ids[0])
  assert.deepEqual(await view.submission(), ids.slice(1))
}, true))

test('local editor handles native cancel, keeps compressed photos over hide/show, caps selection and releases stale account callbacks', async () => fixture(async (view, state) => {
  const paths = new Set()
  state.localFS = {
    accessSync(path) {
      if (!paths.has(path))
        throw new Error('no such file')
    },
    mkdirSync: path => paths.add(path),
    copyFileSync: (source, path) => {
      assert.ok(source.endsWith('-derived'))
      paths.add(path)
    },
    readdirSync: dir => [...paths].filter(path => path.startsWith(`${dir}/`)).map(path => path.slice(dir.length + 1)),
    statSync: path => ({ size: paths.has(path) ? 900 : 0, isFile: () => paths.has(path) }),
    readFileSync: () => Uint8Array.from([255, 216, 255]).buffer,
    unlinkSync: path => paths.delete(path),
  }
  const cancelled = view.chooseLocal()
  state.request.fail({ errMsg: 'chooseMedia:fail cancel' })
  await cancelled
  assert.equal(await view.submission(), undefined)
  const selected = view.chooseLocal()
  assert.equal(state.request.count, 9)
  await assert.rejects(view.submission(), /处理未添加的图片/)
  state.hide()
  state.show()
  state.request.success({ tempFiles: [file, ...Array.from({ length: 8 }, (_, index) => ({ tempFilePath: `synthetic-${index}` }))] })
  await selected
  const ids = await view.submission()
  assert.equal(new Set(ids).size, 9)
  assert.ok(ids.every(id => id.startsWith('lp_me_')))
  assert.equal(view.localCount.value, 9)
  const chooser = state.request
  await view.chooseLocal()
  assert.equal(state.request, chooser)
  view.movePhoto(ids[8], ids[0])
  assert.deepEqual(await view.submission(), [ids[8], ...ids.slice(0, 8)])
  view.toggleLocal(ids[1])
  assert.deepEqual(await view.submission(), [ids[8], ids[0], ...ids.slice(2, 8)])
  state.failPath = 'bad'
  const failed = view.chooseLocal()
  state.request.success({ tempFiles: [{ tempFilePath: 'bad' }] })
  await failed
  await assert.rejects(view.submission())
  const lastRequest = state.request
  state.failPath = null
  await view.chooseLocal(true)
  assert.equal(state.request, lastRequest)
  const withRetry = await view.submission()
  assert.deepEqual(withRetry.slice(0, 8), [ids[8], ids[0], ...ids.slice(2, 8)])
  assert.equal(withRetry.length, 9)
  view.toggleLocal(withRetry[8])
  view.keepAddedPictures()
  assert.equal((await view.submission()).length, 8)
  const stale = view.chooseLocal()
  state.store.accountState = 'absent'
  state.request.success({ tempFiles: [file] })
  await stale
  assert.equal(view.localRows.value.length, 0)
  assert.equal([...paths].filter(path => path.endsWith('.jpg')).length, 0)
}, true))

test('picker offers only copies, blocks submit during selection and preserves the queue over hide/show', async () => fixture(async (view, state) => {
  const draft = view.draft.value
  const selection = view.pick()
  assert.deepEqual(state.request.sizeType, ['original', 'compressed'])
  await assert.rejects(view.submission(), { code: 'MEDIA_NOT_READY' })
  state.hide()
  state.show()
  state.request.success({ tempFiles: [file] })
  const result = await selection
  assert.equal(result[0].originalAvailable, undefined)
  assert.equal(view.draft.value, draft)
  const { added } = draft.queue.add(result)
  await draft.queue.run(added[0])
  assert.deepEqual(await view.submission(), ['approved-image'])
  assert.deepEqual(state.uploads, ['synthetic-picture-derived'])
}))

test('the file returned by the native picker can retain full detail without a picker checkbox result', async () => fixture(async (view, state) => {
  const reservations = []
  state.reserve = async (input) => {
    reservations.push(input)
    return { assetId: 'approved-original', state: 'reserved', sessionId: 'session', uploadTarget: 'synthetic' }
  }
  state.files.measure = async () => ({ width: 3000, height: 2250, orientation: 'up' })
  state.files.compressedCopy = async () => ({ tempFilePath: 'large-copy.jpg', size: 2_000_000, width: 3000, height: 2250, mime: 'image/jpeg' })
  const selection = view.pick()
  assert.deepEqual(state.request.sizeType, ['original', 'compressed'])
  state.request.success({ tempFiles: [{ ...file, size: 2_000_000 }] })
  const result = await selection
  assert.equal(result[0].originalAvailable, true)
  const { added } = view.draft.value.queue.add(result)
  await view.draft.value.queue.run(added[0])
  assert.equal(reservations[0].originalAvailable, true)
  assert.deepEqual(await view.submission(), ['approved-original'])
}))

test('a failed conversion cannot silently become a text-only post', async () => fixture(async (view, state) => {
  state.failPath = file.tempFilePath
  const selection = view.pick()
  state.request.success({ tempFiles: [file] })
  assert.deepEqual(await selection, [])
  assert.equal(view.pickFailed.value, true)
  await assert.rejects(view.submission(), { code: 'MEDIA_NOT_READY' })
  await view.onlyText()
  await assert.rejects(view.submission(), { code: 'MEDIA_NOT_READY' })
  const retry = view.pick()
  assert.deepEqual(state.request.sizeType, ['original', 'compressed'])
  state.request.fail({ errMsg: 'chooseMedia:fail cancel' })
  await assert.rejects(retry)
  state.confirm = true
  await view.onlyText()
  assert.equal(await view.submission(), undefined)
}))

test('a cancelled picker leaves a normal text post possible and an account switch still discards the old choice', async () => fixture(async (view, state) => {
  const cancelled = view.pick()
  state.request.fail({ errMsg: 'chooseMedia:fail cancel' })
  await assert.rejects(cancelled)
  assert.equal(await view.submission(), undefined)
  const draft = view.draft.value
  const late = view.pick()
  state.store.accountRevision++
  state.request.success({ tempFiles: [file] })
  await assert.rejects(late, { name: 'AbortError' })
  await tick()
  assert.notEqual(view.draft.value, draft)
  assert.equal(view.pickFailed.value, false)
}))

test('a failed file keeps other copies and requires an explicit choice before publishing', async () => fixture(async (view, state) => {
  state.failPath = 'unreadable'
  const selection = view.pick()
  state.request.success({ tempFiles: [file, { tempFilePath: 'unreadable' }] })
  const files = await selection
  assert.equal(view.pickFailed.value, true)
  const queue = view.draft.value.queue
  const { added } = queue.add(files)
  await queue.run(added[0])
  await assert.rejects(view.submission(), { code: 'MEDIA_NOT_READY' })
  view.keepAddedPictures()
  assert.deepEqual(await view.submission(), ['approved-image'])
  assert.deepEqual(state.uploads, ['synthetic-picture-derived'])
}))

test('removing the daily-limit failure keeps the approved image in the published payload', async () => fixture(async (view, state) => {
  const release = []
  const canceled = []
  let attempts = 0
  state.reserve = async () => {
    if (++attempts > 1)
      throw Object.assign(new Error('daily limit'), { code: 'MEDIA_DAILY_UPLOAD_LIMIT' })
    return { assetId: 'approved-image', state: 'reserved', sessionId: 'session', uploadTarget: 'synthetic' }
  }
  state.releaseLocal = path => release.push(path)
  state.cancel = async id => canceled.push(id)
  const selection = view.pick()
  state.request.success({ tempFiles: [file, { tempFilePath: 'quota-picture' }] })
  const queue = view.draft.value.queue
  const { added } = queue.add(await selection)
  await Promise.all(added.map(queue.run))
  assert.deepEqual(queue.snapshot().map(row => row.state), ['ready', 'failed'])
  assert.equal(queue.snapshot()[1].retryable, false)
  await queue.run(added[1])
  assert.equal(attempts, 2)
  await assert.rejects(view.submission(), { code: 'MEDIA_NOT_READY' })
  state.confirm = true
  await view.onlyText()
  assert.equal(queue.snapshot().length, 2)
  view.removeFailedPictures()
  assert.deepEqual(release, ['quota-picture-derived'])
  assert.deepEqual(canceled, [])
  assert.deepEqual(await view.submission(), ['approved-image'])
}))

test('retrying a failed middle photo keeps the native selection order and the two completed uploads', async () => fixture(async (view, state) => {
  const reservations = []
  state.reserve = async ({ requestId }) => {
    reservations.push(requestId)
    return { assetId: requestId, state: 'ready' }
  }
  state.failPath = 'middle'
  const queue = view.draft.value.queue
  const selected = view.pick()
  state.request.success({ tempFiles: ['first', 'middle', 'last'].map(tempFilePath => ({ tempFilePath })) })
  const firstPass = queue.add(await selected).added
  await Promise.all(firstPass.map(queue.run))
  state.failPath = null
  const firstRequest = state.request
  const retry = queue.add(await view.pick(true)).added
  assert.equal(state.request, firstRequest)
  await queue.run(retry[0])
  assert.deepEqual(await view.submission(), [firstPass[0], retry[0], firstPass[1]])
  assert.deepEqual(queue.snapshot().map(row => row.file.path), ['first-derived', 'middle-derived', 'last-derived'])
  assert.deepEqual(reservations, [...firstPass, retry[0]])
}))

test('choosing the ready photos removes only the pending siblings and never resubmits the review', async () => fixture(async (view, state) => {
  const queue = view.draft.value.queue
  const removed = []
  let count = 0
  state.cancel = async id => removed.push(id)
  state.reserve = async ({ requestId }) => ({ assetId: requestId, state: ++count === 2 ? 'pending_review' : 'ready' })
  const selection = view.pick()
  state.request.success({ tempFiles: ['a', 'b', 'c'].map(tempFilePath => ({ tempFilePath })) })
  const ids = queue.add(await selection).added
  await Promise.all(ids.map(queue.run))
  await assert.rejects(view.submission())
  view.removeFailedPictures(true)
  assert.deepEqual(await view.submission(), [ids[0], ids[2]])
  assert.deepEqual(removed, [ids[1]])
  assert.equal(count, 3)
}))

test('trying to add beyond the photo limit does not block submitting the photos already approved', async () => fixture(async (view, state) => {
  const selection = view.pick()
  state.request.success({ tempFiles: [file, { tempFilePath: 'photo-two' }, { tempFilePath: 'photo-three' }] })
  state.reserve = async input => ({ assetId: input.requestId, state: 'ready' })
  const queue = view.draft.value.queue
  const { added } = queue.add(await selection)
  await Promise.all(added.map(queue.run))
  await assert.rejects(view.pick(), { code: 'MEDIA_IMAGE_LIMIT' })
  assert.equal(view.pickFailed.value, false)
  assert.deepEqual(await view.submission(), added)
}))
