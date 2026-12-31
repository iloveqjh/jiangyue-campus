/* eslint-disable test/no-import-node-test -- Uses the project's Node test runner. */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { isMainThread, Worker, workerData } from 'node:worker_threads'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick } from 'vue'
import { byClass, compileComponent, dataModule, element, gate, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

if (isMainThread) {
  for (const photosEnabled of [true, false]) {
    test(`student proposal photo lifecycle with the trial photo flag ${photosEnabled ? 'on' : 'off'}`, () => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: photosEnabled })
      worker.once('error', reject)
      worker.once('exit', code => code === 0 ? resolve() : reject(new Error(`student proposal worker exit ${code}`)))
    }))
  }
}
else {
  await verifyStudentProposal(workerData)
}

async function verifyStudentProposal(photosEnabled) {
  register('./helpers/store-integration-loader.mjs', import.meta.url)
  globalThis.__placePhotoBuild = {
    VITE_COMMUNITY_BACKEND: 'cloud',
    VITE_COMMUNITY_QA_MODE: '1',
    VITE_COMMUNITY_QA_FUNCTION_NAME: 'communityQaAbPlacePhotosDemo',
    VITE_COMMUNITY_QA_CACHE_SCOPE: 'synthetic-place-photo-scope',
    VITE_CLOUDBASE_ENV_ID: 'synthetic-place-photos',
    VITE_MATERIAL_PROPOSALS_ENABLED: '1',
    VITE_MATERIAL_PROPOSAL_TRIAL: '1',
    VITE_MATERIAL_PLACE_PHOTOS_ENABLED: photosEnabled ? '1' : '0',
  }
  register(dataModule('export async function load(url, context, nextLoad) {\n'
    + ' const result = await nextLoad(url, context)\n'
    + ' if (/\\/(?:runtime|proposal-entry|place-photos|proposals)\\.ts$/.test(url))\n'
    + '   return { ...result, source: result.source.replaceAll("import.meta.env", "globalThis.__placePhotoBuild") }\n'
    + ' return result\n}'))
  process.env.UNI_PLATFORM = 'mp-weixin'
  const hooks = globalThis.__campusTestHooks = {}
  const hooksModule = dataModule(['onLoad', 'onShow', 'onHide', 'onUnload'].map(name =>
    `export const ${name} = callback => { globalThis.__campusTestHooks.${name} = callback }`).join('\n'))
  const { default: Page } = await import(compileComponent('../src/pages/materials/propose.vue', {
    '@dcloudio/uni-app': hooksModule,
    './place-proposal.mjs': new URL('../src/pages/materials/place-proposal.mjs', import.meta.url).href,
  }))
  const user = { id: 'synthetic-student', nickname: '同学甲', role: 'user', profileSource: 'self_reported' }
  globalThis.__campusTestCommunityRepository = {
    mode: 'cloud',
    getOwnDataDeletionStatus: async () => ({ status: 'active' }),
    initialize: async () => user,
  }
  globalThis.uni = {
    showModal: async () => ({ confirm: true }),
    pageScrollTo: options => assert.deepEqual(options, { scrollTop: 0, duration: 0 }),
  }
  const selected = Array.from({ length: 9 }, (_, index) => `data:image/jpeg;base64,/9j/AP/${index}`)
  const calls = []
  let row
  let requestedPhotoRead
  let failedNetworkReply = photosEnabled
  let failedRead = photosEnabled
  let deniedReadCode
  let loadedPhotos = []
  const result = data => ({ result: { ok: true, data } })
  globalThis.wx = { cloud: {
    init({ env }) { assert.equal(env, 'synthetic-place-photos') },
    async callFunction({ name, data }) {
      assert.equal(name, 'communityQaAbPlacePhotosDemo')
      calls.push({ action: data.action, input: structuredClone(data.input) })
      if (data.action === 'submitMaterialProposal') {
        loadedPhotos = data.input.placePhotos ?? []
        row = {
          id: 'synthetic-proposal',
          kind: data.input.kind,
          title: data.input.title,
          sourceUrl: data.input.sourceUrl,
          status: 'pending',
          revision: 1,
          createdAt: 1,
          updatedAt: 1,
          placePhotoCount: loadedPhotos.length,
        }
        if (failedNetworkReply) {
          failedNetworkReply = false
          throw new Error('simulated response lost after proposal write')
        }
        return result(row)
      }
      if (data.action === 'listMaterialProposals')
        return result({ items: row ? [row] : [], hasMore: false })
      if (data.action === 'getMaterialPlacePhotos') {
        assert.deepEqual(data.input, { proposalId: row.id })
        if (failedRead) {
          failedRead = false
          throw new Error('simulated transient photo read failed')
        }
        const response = deniedReadCode ? { result: { ok: false, error: { code: deniedReadCode } } } : result({ photos: loadedPhotos })
        return requestedPhotoRead ? requestedPhotoRead.hold(response) : response
      }
      if (data.action === 'withdrawMaterialProposal') {
        row = { ...row, status: 'withdrawn', revision: 2, placePhotoCount: 0 }
        return result(row)
      }
      assert.fail(`Unexpected action ${data.action}`)
    },
  } }
  const scope = effectScope()
  setActivePinia(createPinia())
  const page = scope.run(() => Page.setup({}, { expose() {} }))
  const sends = () => calls.filter(call => call.action === 'submitMaterialProposal')
  try {
    hooks.onLoad({ kind: 'nearby' })
    hooks.onShow()
    await tick()
    assert.equal(page.canUse.value, true)
    assert.equal(page.showPhotoEditor.value, photosEnabled)
    page.form.title = '模拟小碗面'
    page.placeForm.value.location = '南门外模拟路 10 号'
    page.photoEditor.value = { capture: async () => {
      assert.ok(photosEnabled)
      throw new Error('第 1 张照片无法处理，可以重试或换一张。')
    } }
    if (!photosEnabled) {
      await page.submit()
      assert.equal(sends().length, 1)
      assert.equal(Object.hasOwn(sends()[0].input, 'placePhotos'), false)
      assert.equal(page.canSeeReceiptPhotos(page.records.value[0]), false)
      return
    }

    await page.submit()
    assert.match(page.actionError.value, /第 1 张照片/u)
    assert.equal(sends().length, 0)
    page.photoEditor.value = { capture: async () => selected }
    const photoScope = page.photoScope.value
    await page.submit()
    assert.match(page.actionError.value, /网络/u)
    assert.equal(page.photoScope.value, photoScope)
    assert.equal(page.form.title, '模拟小碗面')
    assert.equal(page.tab.value, 'submit')
    await page.submit()
    assert.deepEqual(sends().map(call => call.input.placePhotos), [selected, selected])
    assert.equal(sends()[0].input.clientRequestId, sends()[1].input.clientRequestId)
    assert.equal(page.tab.value, 'mine')
    assert.notEqual(page.photoScope.value, photoScope)
    await tick()
    const receipt = page.records.value[0]
    assert.equal(page.canSeeReceiptPhotos(receipt), true)

    await page.toggleReceiptPhotos(receipt)
    assert.equal(page.photoReceipt.value.phase, 'error')
    await page.toggleReceiptPhotos(receipt)
    assert.equal(page.photoReceipt.value.phase, 'ready')
    assert.deepEqual(page.photoReceipt.value.photos, selected)
    assert.deepEqual(await page.readReceiptPhotos(receipt), selected)
    failedRead = true
    await assert.rejects(page.readReceiptPhotos(receipt), /网络/u)
    assert.deepEqual(page.photoReceipt.value.photos, selected)
    assert.deepEqual(await page.readReceiptPhotos(receipt), selected)

    await page.toggleReceiptPhotos(receipt)
    requestedPhotoRead = gate()
    const lateRead = page.toggleReceiptPhotos(receipt)
    await requestedPhotoRead.ready
    await page.withdraw(receipt)
    assert.equal(page.records.value[0].status, 'withdrawn')
    assert.equal(page.canSeeReceiptPhotos(page.records.value[0]), false)
    requestedPhotoRead.release()
    await lateRead
    assert.equal(page.photoReceipt.value, undefined)
    assert.deepEqual(await page.readReceiptPhotos(receipt), [])

    page.selectTab('submit')
    page.form.kind = 'affair'
    assert.equal(page.showPhotoEditor.value, false)
    page.form.title = '模拟校内比赛'
    page.form.sourceUrl = 'https://demo.example.org/'
    await page.submit()
    assert.equal(Object.hasOwn(sends()[2].input, 'placePhotos'), false)

    page.selectTab('submit')
    page.form.kind = 'nearby'
    page.form.title = '审核状态变更模拟店'
    page.placeForm.value.location = '南门外模拟路 12 号'
    await page.submit()
    await tick()
    const returned = page.records.value[0]
    await page.toggleReceiptPhotos(returned)
    assert.deepEqual(page.photoReceipt.value.photos, selected)

    const pendingDenial = gate()
    requestedPhotoRead = pendingDenial
    deniedReadCode = 'FORBIDDEN'
    const lateDenial = page.readReceiptPhotos(returned)
    await pendingDenial.ready
    deniedReadCode = undefined
    requestedPhotoRead = undefined
    await page.toggleReceiptPhotos(returned)
    await page.toggleReceiptPhotos(returned)
    pendingDenial.release()
    assert.deepEqual(await lateDenial, [])
    assert.deepEqual(page.photoReceipt.value.photos, selected)

    row = { ...row, status: 'returned', revision: 2, placePhotoCount: 0 }
    deniedReadCode = 'NOT_FOUND'
    assert.deepEqual(await page.readReceiptPhotos(returned), [])
    assert.equal(page.photoReceipt.value, undefined)
    await tick()
    assert.equal(page.records.value[0].status, 'returned')
    assert.equal(page.canSeeReceiptPhotos(page.records.value[0]), false)
  }
  finally {
    hooks.onHide()
    hooks.onUnload()
    scope.stop()
  }
  await verifyNativePickerReturn(hooks, hooksModule, user)
}

async function verifyNativePickerReturn(hooks, hooksModule, user) {
  const previewComponent = compileComponent('../src/pages/materials/PlacePhotoDraftPreview.vue', {
    '../../components/media/PostPhotoGrid.vue': compileComponent('../src/components/media/PostPhotoGrid.vue'),
  })
  const { default: Page } = await import(compileComponent('../src/pages/materials/propose.vue', {
    '@dcloudio/uni-app': hooksModule,
    './place-proposal.mjs': new URL('../src/pages/materials/place-proposal.mjs', import.meta.url).href,
    './PlacePhotoDraftPreview.vue': previewComponent,
  }))
  let accountRead
  let picker
  globalThis.__campusTestCommunityRepository = {
    mode: 'cloud',
    getOwnDataDeletionStatus: () => accountRead?.hold({ status: 'active' }) ?? Promise.resolve({ status: 'active' }),
    initialize: async () => user,
  }
  globalThis.wx.chooseMedia = (options) => {
    picker = options
  }
  globalThis.uni.chooseImage = () => assert.fail('WeChat should use the native media picker')
  const root = element('root')
  const app = renderer.createApp(Page)
  app.use(createPinia())
  const page = app.mount(root).$.setupState
  const photoEditor = () => byClass(root, 'place-photos')
  function photoPaths(node) {
    if (!node)
      return []
    if (node.tag === 'image')
      return [node.props.src]
    return node.children.flatMap(photoPaths)
  }
  function openPicker() {
    const button = byClass(photoEditor(), 'place-photos-add')
    assert.ok(button)
    button.props.onTap()
    assert.deepEqual(picker.mediaType, ['image'])
  }
  try {
    hooks.onLoad({ kind: 'service' })
    hooks.onShow()
    await tick()
    assert.ok(photoEditor())
    const mountedEditor = photoEditor()
    const first = 'wxfile://tmp_first.jpg'
    const additional = Array.from({ length: 8 }, (_, index) => `http://tmp/additional-${index}.jpg`)

    assert.equal(page.photoEditor.hasSelection, false)
    openPicker()
    assert.equal(page.photoEditor.hasSelection, true, 'a pending native selection is part of the draft')
    assert.equal(picker.count, 9)
    hooks.onHide()
    accountRead = gate()
    hooks.onShow()
    await accountRead.ready
    await nextTick()
    assert.equal(photoEditor(), mountedEditor, 'account refresh must not unmount the native picker')
    picker.success({ tempFiles: [{ tempFilePath: first }] })
    await nextTick()
    assert.equal(page.photoEditor.hasSelection, true)
    assert.deepEqual(photoPaths(photoEditor()), [first])
    accountRead.release()
    await tick()

    openPicker()
    assert.equal(picker.count, 8)
    hooks.onHide()
    picker.success({ tempFiles: additional.map(tempFilePath => ({ tempFilePath })) })
    accountRead = gate()
    hooks.onShow()
    await accountRead.ready
    await nextTick()
    assert.equal(photoEditor(), mountedEditor)
    assert.deepEqual(photoPaths(photoEditor()), [first, ...additional])
    assert.equal(byClass(photoEditor(), 'place-photos-add'), undefined)
    accountRead.release()
    await tick()

    const [compose, history] = byClass(root, 'proposal-tabs').children.filter(node => node.tag === 'button')
    history.props.onClick()
    await tick()
    compose.props.onClick()
    await tick()
    assert.deepEqual(photoPaths(photoEditor()), [first, ...additional], 'opening submission history must preserve the photo draft')

    const paths = [first, ...additional]
    globalThis.uni.createSelectorQuery = () => ({
      in() { return this },
      selectAll() { return this },
      boundingClientRect(callback) {
        callback(paths.map((_, i) => {
          const x = (i % 3) * 100
          const y = Math.floor(i / 3) * 100
          return { left: x, right: x + 100, top: y, bottom: y + 100 }
        }))
        return this
      },
      exec() {},
    })
    const grip = byClass(root, 'post-photo-handle').props
    const drag = () => {
      grip.onTouchstart({ touches: [{ clientX: 60, clientY: 60 }] })
      grip.onTouchmove({ touches: [{ clientX: 260, clientY: 260 }], preventDefault() {}, stopPropagation() {} })
    }
    drag()
    await nextTick()
    assert.deepEqual(photoPaths(photoEditor()), paths, 'hovering a destination must not commit a reorder')
    grip.onTouchcancel()
    await nextTick()
    assert.deepEqual(photoPaths(photoEditor()), paths)
    drag()
    grip.onTouchend({ changedTouches: [{ clientX: 260, clientY: 260 }] })
    await nextTick()
    assert.deepEqual(photoPaths(photoEditor()), [...additional, first])
    let opened
    globalThis.uni.previewImage = options => opened = options
    byClass(root, 'post-photo-open').props.onTap({ stopPropagation() {} })
    assert.equal(opened.current, additional[0])
    assert.deepEqual(opened.urls, [...additional, first])
    byClass(root, 'post-photo-remove').props.onTap({ stopPropagation() {} })
    await nextTick()
    assert.deepEqual(photoPaths(photoEditor()), [...additional.slice(1), first])
    assert.ok(byClass(photoEditor(), 'place-photos-add'))
  }
  finally {
    accountRead?.release()
    hooks.onUnload()
    app.unmount()
  }
}
