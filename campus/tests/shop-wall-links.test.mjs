/* eslint-disable test/no-import-node-test -- Uses the project's local Node test runner. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { byClass, compileComponent, dataModule, element, gate, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

const repositoryUrl = new URL('../src/repositories/shops.ts', import.meta.url).href
const shopPort = dataModule(`
export { getShopPreviewActor, shopDetailUrl, shopPreviewActorEvent, shopPreviewEnabled } from ${JSON.stringify(repositoryUrl)}
export const shopRepository = new Proxy({}, { get: (_, key) => globalThis.__shopWallTestRepository[key] })
`)
const options = { '../repositories/shops': shopPort }
const popup = dataModule('export default { props: ["modelValue", "position", "round", "customClass", "safeAreaInsetBottom", "customStyle"], setup(props, { slots }) { return () => props.modelValue ? slots.default() : null } }')
const [{ default: Wall }, { default: Inbox }, { default: Picker }] = await Promise.all([
  import(compileComponent('../src/components/ShopWallShares.vue', options)),
  import(compileComponent('../src/components/ShopInboxUpdates.vue', options)),
  import(compileComponent('../src/components/ShopPostPicker.vue', { ...options, '@wot-ui/ui/components/wd-popup/wd-popup.vue': popup })),
])
const { shopPreviewActorEvent } = await import(repositoryUrl)
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { parsePostDraft, postDraftFingerprint } = await import('../src/repositories/community/post-draft.ts')
const { postQueryKey } = await import('../src/utils/pagination.ts')
const now = Date.parse('2026-12-02T09:00:00Z')

function fixture(t, component, repository, props) {
  const listeners = new Map()
  const navigations = []
  const toasts = []
  const previous = globalThis.uni
  globalThis.uni = {
    $on: (name, fn) => listeners.set(name, fn),
    $off: name => listeners.delete(name),
    navigateTo: ({ url }) => navigations.push(url),
    showToast: ({ title }) => toasts.push(title),
  }
  globalThis.__shopWallTestRepository = repository
  const root = element('root')
  const app = renderer.createApp(component, props)
  app.mount(root)
  t.after(() => {
    app.unmount()
    globalThis.uni = previous
    delete globalThis.__shopWallTestRepository
  })
  return { root, navigations, toasts, changeActor: () => listeners.get(shopPreviewActorEvent)?.() }
}

test('墙从续页读取评价引用，打开同一条公开评价，撤分享后墙卡消失', async (t) => {
  const share = { id: 'demo-share', storeId: 'demo-store', storeName: '合成门店', reviewId: 'demo-review', score: 4, content: '合成评价', authorName: '合成同学', sharedAt: now }
  const cursors = []
  let removed = false
  const f = fixture(t, Wall, {
    async listWallShares({ cursor }) {
      cursors.push(cursor)
      if (removed)
        return { items: [], hasMore: false }
      return cursor ? { items: [share], hasMore: false } : { items: [], hasMore: true, cursor: 'more' }
    },
  }, { refreshTick: 0 })
  await tick()
  assert.equal(byClass(f.root, 'shop-wall-share'), undefined)
  await byClass(f.root, 'shop-wall-retry').props.onClick()
  await tick()
  assert.deepEqual(cursors, [undefined, 'more'])
  byClass(f.root, 'shop-wall-share').props.onClick()
  assert.deepEqual(f.navigations, ['/pages/shops/detail?id=demo-store&reviewId=demo-review'])
  removed = true
  f.changeActor()
  await tick()
  assert.equal(byClass(f.root, 'shop-wall-share'), undefined)
})

test('探店回执丢失可以再次点开，迟到回执不会重复跳转', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const delayed = gate()
  const notice = { id: 'notice', storeId: 'shop', reviewId: 'review', createdAt: now, type: 'store_review_reply' }
  let writes = 0
  const f = fixture(t, Inbox, {
    async listNotifications() { return { items: [notice], unreadCount: 1, hasMore: false } },
    async markNotificationRead() {
      if (++writes === 1)
        await delayed.hold()
    },
  }, { refreshKey: 'demo-account' })
  await tick()
  const opening = byClass(f.root, 'shop-notice').props.onClick()
  await delayed.ready
  t.mock.timers.tick(15_001)
  await opening
  assert.equal(f.navigations.length, 0)
  assert.ok(byClass(f.root, 'shop-notice-unread'))
  await byClass(f.root, 'shop-notice').props.onClick()
  delayed.release()
  await tick()
  assert.equal(f.navigations.length, 1)
  assert.equal(writes, 2)
})

test('点击消息标已读并定位原回复，撤下评价消息和换号中的旧回执无法导航', async (t) => {
  const original = { id: 'demo-notice', storeId: 'demo-store', reviewId: 'demo-review', replyId: 'demo-reply', createdAt: now, type: 'store_review_reply' }
  const read = []
  let state = original
  let delayed
  const f = fixture(t, Inbox, {
    async listNotifications() { return { items: [state], unreadCount: 1, hasMore: false } },
    async markNotificationRead({ id }) {
      read.push(id)
      if (delayed)
        await delayed.hold()
    },
  }, { refreshKey: 'demo-account' })
  await tick()
  await byClass(f.root, 'shop-notice').props.onClick()
  assert.deepEqual(read, ['demo-notice'])
  assert.deepEqual(f.navigations, ['/pages/shops/detail?id=demo-store&reviewId=demo-review&replyId=demo-reply'])
  state = { ...original, id: 'hidden-notice', targetUnavailable: true, text: '旧内容' }
  await f.changeActor()
  await tick()
  assert.equal(byClass(f.root, 'shop-notice-text').text, '原评价已不可查看')
  await byClass(f.root, 'shop-notice').props.onClick()
  assert.equal(f.navigations.length, 1)
  assert.deepEqual(f.toasts, ['原评价已不可查看'])
  state = original
  await f.changeActor()
  await tick()
  delayed = gate()
  const opening = byClass(f.root, 'shop-notice').props.onClick()
  await delayed.ready
  state = { ...original, id: 'next-account-notice' }
  await f.changeActor()
  delayed.release()
  await opening
  assert.equal(f.navigations.length, 1)
})

test('普通探店帖回传可信门店、单独查询分店，草稿修改门店后无法沿用旧请求', async () => {
  const calls = []
  const linkedStore = { id: 'demo-store', name: '合成门店' }
  const author = { publicUserId: 'demo-user', displayName: '合成同学', profileSource: 'self_reported' }
  const response = { id: 'demo-post', author, category: 'dynamic', content: '合成普通帖子', createdAt: new Date(now).toISOString(), commentCount: 0, storeId: linkedStore.id, linkedStore }
  const repo = createCloudCommunityRepository(async (action, input) => {
    calls.push(input)
    return { ok: true, data: action === 'listPosts' ? { items: [response], hasMore: false } : response }
  }, 'shop-wall-test')
  const input = { type: 'dynamic', content: '合成普通帖子', storeId: linkedStore.id, linkedStore: { ...linkedStore, name: '客户端伪造' } }
  assert.deepEqual((await repo.createPost(input, 'demo-request')).linkedStore, linkedStore)
  assert.equal(calls[0].storeId, linkedStore.id)
  assert.equal(calls[0].linkedStore, undefined)
  assert.deepEqual((await repo.listPosts({ storeId: linkedStore.id })).items.map(post => post.storeId), [linkedStore.id])
  assert.equal(calls[1].storeId, linkedStore.id)
  assert.notEqual(postQueryKey({ storeId: linkedStore.id }), postQueryKey({ storeId: 'other-store' }))
  const draft = { input, key: postDraftFingerprint(input), requestId: 'draft-demo' }
  assert.equal(parsePostDraft(draft).input.storeId, linkedStore.id)
  assert.equal(parsePostDraft({ ...draft, input: { ...input, storeId: 'other-store' } }), undefined)
})

test('动态发布选店分别走普通帖子关联和写评价，写评价无需修改原帖草稿', async (t) => {
  const store = { id: 'demo-store', name: '合成门店', scope: 'campus', campus: '演示校区', category: '餐饮' }
  const links = []
  const f = fixture(t, Picker, {
    async listStores() { return { items: [store], hasMore: false } },
  }, { 'scopeKey': 'demo-account', 'onUpdate:modelValue': value => links.push(value) })
  async function selectStore() {
    byClass(f.root, 'shop-post-select').props.onClick()
    await tick()
    byClass(f.root, 'shop-post-result').props.onClick()
    await tick()
  }
  await selectStore()
  byClass(f.root, 'shop-post-actions').children.find(item => item.props.class === 'ny-button').props.onClick()
  assert.deepEqual(links, ['demo-store'])
  assert.deepEqual(f.navigations, [])
  await tick()
  await selectStore()
  byClass(f.root, 'shop-post-actions').children.find(item => item.props.class === 'ny-button-secondary').props.onClick()
  assert.deepEqual(links, ['demo-store'])
  assert.deepEqual(f.navigations, ['/pages/shops/detail?id=demo-store&write=1'])
})
