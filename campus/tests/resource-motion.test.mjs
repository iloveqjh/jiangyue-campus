/* eslint-disable test/no-import-node-test -- Run with the project's Node test runner. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { h, nextTick, ref } from 'vue'
import { createResourcePreview } from '../src/components/resource-preview.ts'
import { systemQuiet } from '../src/utils/motion.ts'
import { byClass, compileComponent, dataModule, element, gate, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

const grid = compileComponent('../src/components/media/PostPhotoGrid.vue')
const editor = '../src/pages/feedback/FeedbackPictures.vue'
const gridBinding = { '../../components/media/PostPhotoGrid.vue': grid }
const { default: Pictures } = await import(compileComponent(editor, gridBinding))
const { default: CloudPictures } = await import(compileComponent(editor, {
  ...gridBinding,
  '../../components/media/MediaUploadPanel.vue': compileComponent('../src/components/media/MediaUploadPanel.vue'),
  '../../repositories/community/runtime': dataModule(`export const communityBackend = 'cloud'
    export const cloudTransport = async () => ({ ok: true, data: {
      access: true, upload: true, mimes: ['image/jpeg'], maxImages: 3, maxBytes: 1024,
    } })`),
  './repository': dataModule('export const createProductFeedbackMediaPorts = () => ({ upload: globalThis.uni.feedbackUploadPort })'),
}))
const { default: Viewer } = await import(compileComponent('../src/components/ServicePhotoViewer.vue'))
const { default: Gallery } = await import(compileComponent('../src/components/MaterialPlacePhotoGallery.vue'))

function mount(t, component, props) {
  const root = element('root')
  const app = renderer.createApp({ render: () => h(component, props()) })
  const vm = app.mount(root)
  t.after(() => app.unmount())
  return {
    root,
    state: vm.$.subTree.component.setupState,
    find: name => byClass(root, name),
    hide: () => vm.$.onHide.forEach(callback => callback()),
  }
}

function platform(t, uni) {
  const before = { uni: globalThis.uni, wx: globalThis.wx }
  globalThis.uni = uni
  globalThis.wx = { getFileSystemManager: () => ({}) }
  t.after(() => Object.assign(globalThis, before))
}

test('H5 图片预览归开图的页面持有，过期页面不能关闭新预览，离开时立即清除', (t) => {
  let active = ''
  const dismissed = []
  platform(t, {
    previewImage: ({ current }) => active = current,
    closePreviewImage() {
      dismissed.push(active)
      active = ''
    },
  })
  const proposal = createResourcePreview()
  const feedback = createResourcePreview()
  proposal.open({ current: 'first', urls: ['first'] })
  feedback.open({ current: 'second', urls: ['second'] })
  proposal.close()
  assert.equal(active, 'second')
  feedback.close()
  feedback.close()
  assert.equal(active, '')
  assert.deepEqual(dismissed, ['second'])
})

test('反馈编辑中用键盘换序后保留原预览，禁用后不能再调序', async (t) => {
  const opened = []
  const read = []
  let closed = 0
  platform(t, { previewImage: options => opened.push(options), closePreviewImage: () => closed++ })
  const ids = ref(['first', 'second'])
  const disabled = ref(false)
  const repository = {
    readLocalImage(id) {
      read.push(id)
      return `local-${id}`
    },
  }
  const { find, hide, state } = mount(t, Pictures, () => ({
    repository,
    assetIds: ids.value,
    scopeKey: 'synthetic',
    disabled: disabled.value,
    onChange: next => ids.value = next,
  }))
  await tick()
  find('post-photo-handle').props.onKeyup({ key: 'Enter', preventDefault() {} })
  await nextTick()
  find('post-photo-position').children.find(node => node.text.trim() === '后移').props.onTap()
  await nextTick()
  assert.deepEqual(read, ['first', 'second'])
  assert.deepEqual(await state.submission(), ['second', 'first'])
  find('post-photo-open').props.onKeyup({ key: ' ', preventDefault() {} })
  assert.deepEqual(opened, [{ current: 'local-second', urls: ['local-second', 'local-first'] }])
  disabled.value = true
  await nextTick()
  state.move('second', 'first')
  assert.deepEqual(ids.value, ['second', 'first'])
  hide()
  assert.equal(closed, 1)
})

test('云反馈的排序只改变确认后的截图次序，上传中和失败时都不能提交，重试保留已完成项', async (t) => {
  const attempts = []
  let fail = true
  platform(t, {
    feedbackUploadPort: {
      reserve: async ({ requestId }) => {
        attempts.push(requestId)
        if (attempts.length === 2 && fail)
          throw Object.assign(new Error('synthetic interruption'), { code: 'INTERNAL_ERROR' })
        return { assetId: `asset-${requestId}`, state: 'ready' }
      },
      status: async () => ({ state: 'attached' }),
    },
  })
  const ids = ref(['retained'])
  const repository = {}
  const { state } = mount(t, CloudPictures, () => ({
    repository,
    scopeKey: 'synthetic',
    assetIds: ids.value,
    onChange: next => ids.value = next,
  }))
  await tick()
  const { queue } = state
  const { added } = queue.add(['one', 'two'].map(path => ({ path, bytes: 10, mime: 'image/jpeg' })))
  await nextTick()
  assert.equal(state.tiles.length, 3)
  assert.equal(state.tiles[0].path, undefined)
  state.move(state.tiles[2].key, state.tiles[0].key)
  await assert.rejects(state.submission(), /等待截图审核通过/)
  await queue.run(added[0])
  await queue.run(added[1])
  await assert.rejects(state.submission(), /等待截图审核通过/)
  assert.deepEqual(ids.value, ['retained'])
  fail = false
  await queue.run(added[1])
  const expected = [`asset-${added[1]}`, 'retained', `asset-${added[0]}`]
  assert.deepEqual(ids.value, expected)
  assert.deepEqual(await state.submission(), expected)
  assert.deepEqual(attempts, [added[0], added[1], added[1]])
})

async function uploadFixture(t, retained = []) {
  const ids = ref(retained)
  const repository = {}
  let fail = true
  let answer
  platform(t, {
    showModal: ({ success }) => { answer = success },
    feedbackUploadPort: {
      cancel: async () => {},
      async reserve({ requestId }) {
        if (fail)
          throw Object.assign(new Error('synthetic interruption'), { code: 'INTERNAL_ERROR' })
        return { assetId: `asset-${requestId}`, state: 'ready' }
      },
      status: async () => ({ state: 'attached' }),
    },
  })
  const { find, state } = mount(t, CloudPictures, () => ({
    repository,
    scopeKey: 'synthetic',
    assetIds: ids.value,
    onChange: next => ids.value = next,
  }))
  await tick()
  const { queue } = state
  return {
    queue,
    state,
    add: path => queue.add([{ path, bytes: 10, mime: 'image/jpeg' }]).added[0],
    async run(id, shouldFail) {
      fail = shouldFail
      await queue.run(id)
      await nextTick()
    },
    tap(label) {
      const button = find('media-upload-panel').children.find(node => node.tag === 'button' && node.text.trim() === label)
      assert.ok(button, label)
      button.props.onTap()
    },
    confirm: confirm => answer({ confirm }),
  }
}

test('反馈批量保留按钮仅清理目标截图，已存和已通过的图片不重传', async (t) => {
  const { state, add, run, tap } = await uploadFixture(t, ['saved'])
  const ready = add('ready')
  await run(ready, false)
  await run(add('failed'), true)
  tap('移除失败图片，保留其余')
  const kept = ['saved', `asset-${ready}`]
  assert.deepEqual(await state.submission(), kept)
  add('queued')
  await nextTick()
  tap('仅保留审核通过的新增图片')
  assert.deepEqual(await state.submission(), kept)
})

test('全部失败后跳过截图需要确认，旧确认不能移除重试成功的图片', async (t) => {
  const { queue, state, add, run, tap, confirm } = await uploadFixture(t)
  const skip = '跳过图片，继续编辑'
  const id = add('first')
  await run(id, true)
  tap(skip)
  confirm(false)
  assert.equal(queue.snapshot().length, 1)
  tap(skip)
  await run(id, false)
  confirm(true)
  assert.deepEqual(await state.submission(), [`asset-${id}`])
  await queue.remove(id)
  await run(add('second'), true)
  tap(skip)
  confirm(true)
  assert.deepEqual(await state.submission(), [])
})

test('图片解码后才解除淡入起点，切换为减少动态会立即禁用相册过渡，旧会话不能点亮新图', async (t) => {
  const before = systemQuiet.value
  systemQuiet.value = false
  t.after(() => {
    systemQuiet.value = before
  })
  const urls = ['first', 'second']
  const active = ref(urls[0])
  const { find } = mount(t, Viewer, () => ({ urls, activeUrl: active.value }))
  const image = () => find('photo-viewer-image')
  const first = image()
  const event = { currentTarget: { dataset: { session: first.props['data-session'], photo: 0 } } }
  assert.match(first.props.class, /pending/)
  first.props.onLoad(event)
  await nextTick()
  assert.doesNotMatch(image().props.class, /pending/)
  active.value = ''
  await nextTick()
  active.value = urls[0]
  await nextTick()
  first.props.onLoad(event)
  await nextTick()
  assert.match(image().props.class, /pending/)
  systemQuiet.value = true
  await nextTick()
  assert.equal(find('photo-viewer-swiper').props.duration, 0)
  assert.doesNotMatch(image().props.class, /resource-photo/)
})

test('资料照片替换立即作废旧预览，迟到的授权和解码回调不能改变当前内容', async (t) => {
  const opened = []
  platform(t, { previewImage: options => opened.push(options) })
  const pending = gate()
  const photos = ref(['first'])
  const { find, state } = mount(t, Gallery, () => ({
    photos: photos.value,
    authorizePreview: () => pending.hold(['first']),
  }))
  const { onLoad: first, onError: staleError } = find('material-place-photo-image').props
  const request = find('material-place-photo-item').props.onTap()
  await pending.ready
  photos.value = ['new']
  await nextTick()
  first()
  staleError()
  pending.release()
  await request
  assert.deepEqual(opened, [])
  assert.deepEqual(state.failed, [])
  assert.equal(state.previewUrl, '')
  assert.equal(state.decoded[0], false)
  const current = find('material-place-photo-image')
  current.props.onLoad()
  photos.value = ['new']
  await nextTick()
  assert.equal(state.decoded[0], true)
})
