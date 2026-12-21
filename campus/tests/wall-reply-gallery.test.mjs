import assert from 'node:assert/strict'
import { register } from 'node:module'
// eslint-disable-next-line test/no-import-node-test -- Uses the project's Node test runner.
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { byClass, compileComponent, compileGalleryComponent, dataModule, element, findComponent, gate, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const galleryUrl = compileGalleryComponent()
const displayUrl = compileComponent('../src/components/CommunityMediaDisplay.vue', {
  './media/PostMediaGallery.vue': galleryUrl,
  '../repositories/community/local-media': dataModule('export const localPhotoReadPort = () => globalThis.__wallGalleryPort'),
})
const postUrl = compileComponent('../src/components/CommunityPost.vue', { './CommunityMediaDisplay.vue': displayUrl })
const detailUrl = compileComponent('../src/pages/community/post-detail.vue', { '../../components/CommunityPost.vue': postUrl })
const [{ default: Detail }, { default: Gallery }] = await Promise.all([import(detailUrl), import(galleryUrl)])

async function fixture(t) {
  const storage = new Map()
  const reads = []
  const released = []
  globalThis.document = { activeElement: null }
  globalThis.wx = {}
  globalThis.uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, JSON.parse(JSON.stringify(value))),
    pageScrollTo() {},
    showToast() {},
  }
  globalThis.__wallGalleryPort = {
    async resolve({ assetId, variant }) {
      assert.equal(variant, 'thumb')
      return { locator: `synthetic-${assetId}` }
    },
    async download(locator) {
      reads.push(locator)
      return locator
    },
    release: path => released.push(path),
  }
  const base = createLocalCommunityRepository()
  await base.initialize()
  const post = await base.createPost({ type: 'dynamic', content: '三张合成校园照片' }, 'synthetic-reply-gallery-post')
  const ids = ['one', 'two', 'three']
  let failure
  let response = gate()
  let revoked = false
  globalThis.__campusTestCommunityRepository = {
    ...base,
    async getPost(id) {
      const current = await base.getPost(id)
      if (revoked || !current)
        return undefined
      // A successful reply refresh returns new DTOs for the same attachments.
      return { ...current, media: ids.map(id => ({ id, mime: 'image/png', width: 80, height: 60 })) }
    },
    async createComment(...args) {
      await response.hold()
      if (failure)
        throw Object.assign(new Error(failure), { code: failure })
      return base.createComment(...args)
    },
  }
  const pinia = createPinia()
  setActivePinia(pinia)
  const community = useCommunityStore()
  const root = element('root')
  const app = renderer.createApp(Detail)
  app.use(pinia)
  app.mount(root)
  const page = app._instance
  const detail = page.setupState
  t.after(() => {
    app.unmount()
    delete globalThis.__wallGalleryPort
    delete globalThis.__campusTestCommunityRepository
    delete globalThis.uni
    delete globalThis.wx
    delete globalThis.document
  })
  page.onLoad[0]({ id: post.id })
  await page.onShow[0]()
  await tick()
  const gallery = () => findComponent(page.subTree, Gallery)
  assert.equal(Object.keys(gallery().thumbs).length, 3)
  return {
    community,
    reads,
    released,
    gallery,
    detail,
    get grid() { return byClass(root, 'post-media-grid') },
    async startReply(errorCode) {
      failure = errorCode
      revoked = errorCode === 'POST_HIDDEN'
      response = gate()
      if (!detail.composerOpen) {
        await byClass(root, 'compose-start').props.onClick()
        const input = byClass(root, 'comment-input')
        input.props['onUpdate:modelValue']('这是一条合成公开回复。')
        input.props.onInput()
      }
      await nextTick()
      const sending = byClass(root, 'send').props.onClick()
      await response.ready
      await nextTick()
      return async () => {
        response.release()
        await sending
        await tick()
      }
    },
  }
}

test('three confirmed thumbnails stay mounted through a failed public reply, a retry and the authoritative post reread', async (t) => {
  const f = await fixture(t)
  const original = f.gallery()
  const files = Object.values(original.thumbs)
  const grid = f.grid
  function assertRetained() {
    assert.equal(f.gallery(), original)
    assert.equal(f.grid, grid)
    assert.deepEqual(Object.values(f.gallery().thumbs), files)
    assert.deepEqual(f.reads, files)
    assert.deepEqual(f.released, [])
  }
  for (const error of ['NETWORK_ERROR', undefined]) {
    const finish = await f.startReply(error)
    assert.equal(f.community.submitting, true)
    assert.equal(f.detail.canCopy, false)
    assertRetained()
    await finish()
    assert.equal(f.community.submitting, false)
    assert.equal(f.detail.draft, error ? '这是一条合成公开回复。' : '')
    assert.equal(f.detail.post.commentCount, error ? 0 : 1)
    assertRetained()
  }
})

for (const code of ['ACCOUNT_DELETING', 'POST_HIDDEN']) {
  test(`reply failure ${code} clears the open three-image gallery`, async (t) => {
    const f = await fixture(t)
    const files = Object.values(f.gallery().thumbs)
    const finish = await f.startReply(code)
    await finish()
    assert.equal(f.grid, undefined)
    assert.equal(f.gallery(), undefined)
    assert.deepEqual(f.released.toSorted(), files.toSorted())
    assert.equal(f.reads.length, 3)
  })
}
