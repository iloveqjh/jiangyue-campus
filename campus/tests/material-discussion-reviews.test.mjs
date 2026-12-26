/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { reactive } from 'vue'
import { compileComponent, dataModule, element, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

const { CommunityApiError } = await import('../src/repositories/community/contract.ts')
const Discussion = (await import(compileComponent('../src/components/MaterialDiscussion.vue', {
  '../repositories/materials/discussions': dataModule(`
    export const materialDiscussionsAvailable = true, materialDiscussionReviewsAvailable = true;
    export const materialDiscussions = new Proxy({}, { get: (_, key) => globalThis.__materialDiscussionUI.repository[key] });
  `),
  '../stores/community': dataModule('export const useCommunityStore = () => globalThis.__materialDiscussionUI.user'),
  './MaterialPlacePhotoGallery.vue': compileComponent('../src/components/MaterialPlacePhotoGallery.vue'),
}))).default

function by(root, condition) {
  if (condition(root))
    return root
  for (const child of root.children) {
    const result = by(child, condition)
    if (result)
      return result
  }
}

function text(root) {
  return [root.text, ...root.children.map(text)].join(' ').trim()
}

function button(root, label) {
  return by(root, node => node.tag === 'button' && text(node) === label)
}

function row(id, authorUserId, fields = {}) {
  return { id, authorUserId, authorName: `同学 ${id}`, content: '', createdAt: 1, ...fields }
}

function mount(context, placeReview, getPhotos, initialRows, getPreview) {
  const previous = globalThis.__materialDiscussionUI
  const originalUni = globalThis.uni
  const requests = []
  const previews = []
  const destinations = []
  const previewRequests = []
  let intersection
  const user = reactive({
    loaded: true,
    accountState: 'active',
    accountRevision: 0,
    currentUser: { id: 'self' },
    refreshOwnDataStatus: async () => {},
    initialize: async () => {},
  })
  let rows = initialRows
  globalThis.__materialDiscussionUI = {
    user,
    repository: {
      list: async () => ({ items: [...rows] }),
      readPhotos(materialId, id) {
        requests.push({ materialId, id, account: user.currentUser.id })
        return getPhotos(id)
      },
      readPhotoPreview(materialId, id) {
        previewRequests.push({ materialId, id })
        return getPreview(id)
      },
      async remove(_materialId, id) {
        rows = rows.filter(item => item.id !== id)
      },
    },
  }
  globalThis.uni = {
    navigateTo: ({ url }) => destinations.push(url),
    previewImage: options => previews.push(options.urls),
    showModal: async () => ({ confirm: true }),
  }
  if (getPreview) {
    globalThis.uni.createIntersectionObserver = (_instance, options) => {
      assert.equal(options.observeAll, true)
      const observer = {
        relativeToViewport: () => observer,
        observe(selector, callback) {
          assert.equal(selector, '.discussion-preview-slot')
          intersection = callback
        },
        disconnect: () => {},
      }
      return observer
    }
  }
  const container = element('test-root')
  const app = renderer.createApp(Discussion, { materialId: 'sample-place', placeReview })
  const page = app.mount(container).$
  context.after(() => {
    app.unmount()
    globalThis.__materialDiscussionUI = previous
    globalThis.uni = originalUni
  })
  return {
    container,
    user,
    requests,
    previews,
    destinations,
    previewRequests,
    viewport: (id, ratio) => intersection({ dataset: { discussionId: id }, intersectionRatio: ratio }),
    hide: () => page.onHide?.forEach(hook => hook()),
  }
}

test('地点显示纯星等和旧文字评论，点击后读取照片并回到地点评价入口', async (context) => {
  const queue = [
    row('rated', 'peer', { rating: 4, photoCount: 1 }),
    row('legacy', 'peer', { content: '已有的文字评论' }),
  ]
  const place = mount(context, true, async () => ['photo-a'], queue)
  await tick()
  assert.ok(by(place.container, node => node.props['aria-label'] === '4 分，满分 5 分'))
  assert.match(text(place.container), /已有的文字评论/)
  assert.equal(place.requests.length, 0)
  button(place.container, '写评价').props.onClick()
  assert.deepEqual(place.destinations, ['/pages/materials/discuss?materialId=sample-place&placeReview=1'])
  button(place.container, '查看 1 张照片').props.onClick()
  await tick()
  assert.deepEqual(place.requests, [{ materialId: 'sample-place', id: 'rated', account: 'self' }])
  assert.ok(by(place.container, node => node.props.src === 'photo-a'))
})

test('普通事务保留文本入口，即使回包携带额外字段也不会展示或读照片', async (context) => {
  const view = mount(context, false, async () => ['unexpected'], [row('text', 'peer', { rating: 3, photoCount: 1, content: '事务正文' })])
  await tick()
  assert.match(text(view.container), /事务正文/)
  assert.equal(button(view.container, '查看 1 张照片'), undefined)
  assert.equal(by(view.container, node => node.props['aria-label'] === '3 分，满分 5 分'), undefined)
  button(view.container, '写评论').props.onClick()
  assert.deepEqual(view.destinations, ['/pages/materials/discuss?materialId=sample-place'])
  assert.equal(view.requests.length, 0)
})

test('切评论、切身份与退出页面会拒绝迟到的照片，查看大图会再次读取', async (context) => {
  const first = Promise.withResolvers()
  const afterSwitch = Promise.withResolvers()
  const afterHide = Promise.withResolvers()
  let firstReads = 0
  let secondReads = 0
  const view = mount(context, true, (id) => {
    if (id === 'first')
      return ++firstReads === 1 ? first.promise : afterSwitch.promise
    if (++secondReads === 3)
      return afterHide.promise
    return Promise.resolve(['fresh-b'])
  }, [row('first', 'peer', { photoCount: 2 }), row('last', 'peer', { photoCount: 1 })])
  await tick()
  button(view.container, '查看 2 张照片').props.onClick()
  button(view.container, '查看 1 张照片').props.onClick()
  await tick()
  first.resolve(['stale-a'])
  await tick()
  assert.ok(by(view.container, node => node.props.src === 'fresh-b'))
  assert.equal(by(view.container, node => node.props.src === 'stale-a'), undefined)

  await by(view.container, node => node.props['aria-label'] === '查看评论照片 1').props.onTap()
  assert.deepEqual(view.previews, [['fresh-b']])
  assert.equal(secondReads, 2)
  button(view.container, '查看 2 张照片').props.onClick()
  view.user.currentUser.id = 'next-account'
  view.user.accountRevision++
  afterSwitch.resolve(['stale-account'])
  await tick()
  assert.equal(by(view.container, node => node.props.src === 'stale-account'), undefined)
  button(view.container, '查看 1 张照片').props.onClick()
  view.hide()
  afterHide.resolve(['stale-hidden'])
  await tick()
  assert.equal(by(view.container, node => node.props.src === 'stale-hidden'), undefined)
})

test('放大遇到删除或权限变化就关闭图片，移除本人评论后清空照片请求结果', async (context) => {
  let active = true
  const view = mount(context, true, async () => {
    if (!active)
      throw new CommunityApiError('NOT_FOUND', '已移除')
    return ['self-image']
  }, [row('my-comment', 'self', { photoCount: 1 })])
  await tick()
  button(view.container, '查看 1 张照片').props.onClick()
  await tick()
  active = false
  await by(view.container, node => node.props['aria-label'] === '查看评论照片 1').props.onTap()
  await tick()
  assert.deepEqual(view.previews, [])
  assert.equal(by(view.container, node => node.props.src === 'self-image'), undefined)
  assert.match(text(view.container), /照片已不可查看/)
  await button(view.container, '移除评论').props.onClick()
  await tick()
  assert.equal(button(view.container, '查看 1 张照片'), undefined)
  assert.match(text(view.container), /暂无评论/)
})

// One load settles before the next visible card's timer is scheduled.
function photoClock(context) {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  return async (ms = 0) => {
    context.mock.timers.tick(ms)
    await tick()
  }
}

test('十条九图评论只读可见且停留的卡片，自动并发为一并最多留六张', async (context) => {
  const advance = photoClock(context)
  const ids = Array.from({ length: 10 }, (_, i) => `card-${i}`)
  const pending = Promise.withResolvers()
  const stubPhotos = id => Array.from({ length: 9 }, (_, i) => `${id}-photo-${i}`)
  const view = mount(context, true, async () => [], ids.map(id => row(id, 'peer', { photoCount: 9 })), (id) => {
    return id === ids[2] ? pending.promise : Promise.resolve(stubPhotos(id))
  })
  const renderedPhotos = node => (node.tag === 'image' ? [node.props.src] : node.children.flatMap(renderedPhotos))
  await tick()
  for (const id of ids) {
    view.viewport(id, 1)
    view.viewport(id, 0)
  }
  await advance(200)
  assert.deepEqual(view.previewRequests, [])

  view.viewport(ids[2], 1)
  view.viewport(ids[3], 1)
  await advance(199)
  assert.deepEqual(view.previewRequests, [])
  await advance(1)
  await advance(200)
  assert.deepEqual(view.previewRequests.map(request => request.id), [ids[2]])
  view.viewport(ids[2], 0)
  pending.resolve(stubPhotos(ids[2]))
  await tick()
  await advance()
  assert.deepEqual(view.previewRequests.map(request => request.id), [ids[2], ids[3]])
  assert.deepEqual(renderedPhotos(view.container), stubPhotos(ids[3]).slice(0, 2))

  for (const id of ids.slice(4, 7))
    view.viewport(id, 1)
  await advance(200)
  await advance()
  await advance()
  assert.deepEqual(view.previewRequests.map(request => request.id), ids.slice(2, 6))
  assert.equal(renderedPhotos(view.container).length, 6)
  view.viewport(ids[3], 0)
  await advance()
  assert.deepEqual(view.previewRequests.map(request => request.id), ids.slice(2, 7))
  assert.equal(renderedPhotos(view.container).length, 6)
  assert.ok(renderedPhotos(view.container).every(url => !url.startsWith(ids[3])))
  view.viewport(ids[4], 0)
  view.viewport(ids[2], 1)
  await advance(200)
  assert.equal(view.previewRequests.at(-1).id, ids[2])
  assert.ok(renderedPhotos(view.container).includes(`${ids[2]}-photo-0`))
  view.viewport(ids[5], 0)
  view.viewport(ids[3], 1)
  await advance(200)
  assert.equal(view.previewRequests.at(-1).id, ids[3])
  assert.ok(renderedPhotos(view.container).includes(`${ids[3]}-photo-0`))
  assert.equal(view.requests.length, 0)
})

test('自动读图超时后没有连发请求，手动仍能查看九张', async (context) => {
  const advance = photoClock(context)
  const full = Array.from({ length: 9 }, (_, i) => `manual-photo-${i}`)
  const view = mount(context, true, async () => full, [row('first', 'peer', { photoCount: 9 }), row('second', 'peer', { photoCount: 9 })], async () => {
    throw new CommunityApiError('NETWORK_ERROR', '模拟超时')
  })
  await tick()
  view.viewport('first', 1)
  view.viewport('second', 1)
  await advance(200)
  await advance(1000)
  assert.deepEqual(view.previewRequests.map(request => request.id), ['first'])
  await button(view.container, '查看 9 张照片').props.onClick()
  assert.deepEqual(view.requests, [{ materialId: 'sample-place', id: 'first', account: 'self' }])
  assert.ok(by(view.container, node => node.props.src === 'manual-photo-8'))
})
