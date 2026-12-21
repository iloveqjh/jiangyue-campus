/* eslint-disable test/no-import-node-test -- Exercises real tab page scripts with Node's runner. */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { default: Publish } = await import('../src/pages/publish.vue')
const { default: Home } = await import('../src/pages/index.vue')
const { default: Campus } = await import('../src/pages/campus.vue')
const { default: Profile } = await import('../src/pages/profile.vue')
const { default: Assistant } = await import('../src/pages/assistant/index.vue')
const { default: Messages } = await import('../src/pages/messages.vue')

test('发布 → 校园 → 发布切换时查到对方回复，进我的保留红点，进消息和一键已读各自清除', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const storage = new Map()
  const routes = []
  const dots = new Map()
  globalThis.uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: key => storage.delete(key),
    removeTabBarBadge: ({ success, complete }) => {
      success()
      complete()
    },
    showTabBarRedDot: ({ index }) => dots.set(index, true),
    hideTabBarRedDot: ({ index }) => dots.set(index, false),
    navigateTo: ({ url }) => routes.push(url),
  }
  let now = Date.UTC(2026, 11, 1, 8)
  const api = createApi(memoryDb(), { moderation: { check: async () => 'pass' }, now: () => ++now })
  async function action(actor, name, input) {
    const result = await api({ action: name, input }, actor)
    assert.ok(result.ok, JSON.stringify(result))
    return result.data
  }
  const owner = 'synthetic-foreground-owner'
  const responder = 'synthetic-foreground-responder'
  await action(owner, 'activateMyCommunityAccount', { confirm: true })
  await action(responder, 'activateMyCommunityAccount', { confirm: true })
  const post = await action(owner, 'createPost', { category: 'help', content: '合成求助：寻找阅读角', clientRequestId: 'where-to-read' })
  const calls = []
  globalThis.__campusTestCommunityRepository = createCloudCommunityRepository((action, input) => {
    calls.push(action)
    return api({ action, input }, owner)
  }, 'synthetic-foreground')
  globalThis.__campusTestMaterialsRepository = createLocalMaterialsRepository()
  setActivePinia(createPinia())
  function mount(component) {
    const hooks = {}
    globalThis.__campusTestHooks = hooks
    const scope = effectScope()
    const view = scope.run(() => component.setup({}, { expose() {}, emit() {} }))
    t.after(() => {
      hooks.onUnload?.()
      scope.stop()
    })
    return { view, hooks }
  }
  async function settleForeground() {
    await nextTurn()
    t.mock.timers.tick(1000)
    await nextTurn()
  }
  const reads = () => calls.filter(name => name === 'listNotifications').length
  const writes = () => calls.filter(name => name === 'markNotificationsRead').length
  const publish = mount(Publish)
  const home = mount(Home)
  const campus = mount(Campus)
  const assistant = mount(Assistant)
  const profile = mount(Profile)
  const inbox = mount(Messages)

  publish.hooks.onShow()
  publish.hooks.onReady()
  await settleForeground()
  assert.equal(reads(), 1)
  assert.equal(dots.get(4), false)
  await action(responder, 'createComment', { postId: post.id, content: '合成回复：阅览室有空位', clientRequestId: 'first-reply' })
  assert.equal(dots.get(4), false, '尚未触发新的前台读取')
  await campus.hooks.onShow()
  await settleForeground()
  assert.equal(reads(), 2)
  assert.equal(dots.get(4), true, '校园页已读到服务端新通知')

  campus.hooks.onHide()
  publish.hooks.onShow()
  await settleForeground()
  assert.equal(reads(), 3)
  assert.equal(dots.get(4), true)
  assistant.hooks.onShow()
  await settleForeground()
  assert.equal(reads(), 4)
  assert.equal(dots.get(4), true)
  assistant.hooks.onHide()

  publish.hooks.onShow()
  await campus.hooks.onShow()
  campus.hooks.onHide()
  const visitingProfile = profile.hooks.onShow()
  await settleForeground()
  await visitingProfile
  assert.equal(reads(), 5, '发布、校园和我的短时显示合并成一次通知读取')
  assert.equal(writes(), 0)
  assert.equal(dots.get(4), true)
  assert.equal(profile.view.unread.value, 1)
  profile.view.openTool('/pages/messages')
  assert.deepEqual(routes, ['/pages/messages'])
  profile.hooks.onHide()
  await inbox.hooks.onShow()
  assert.equal(writes(), 1)
  assert.equal(inbox.view.visible.value[0].postId, post.id)
  assert.ok(inbox.view.visible.value[0].readAt)
  assert.equal(dots.get(4), false)

  await inbox.view.openNotice(inbox.view.visible.value[0])
  assert.ok(routes.at(-1).startsWith(`/pages/community/post-detail?id=${post.id}&commentId=`))
  inbox.hooks.onHide()
  await action(responder, 'createComment', { postId: post.id, content: '合成回复：另一个座位也空了', clientRequestId: 'later-reply' })
  await inbox.hooks.onShow()
  assert.equal(writes(), 1, '从原帖返回同一个收件箱时保留后来消息')
  assert.equal(inbox.view.canMarkAll.value, true)
  assert.equal(dots.get(4), true)
  await inbox.view.markAll()
  assert.equal(writes(), 2)
  assert.equal(inbox.view.canMarkAll.value, false)
  assert.equal(dots.get(4), false)
  inbox.hooks.onHide()

  await action(responder, 'createComment', { postId: post.id, content: '合成回复：三楼也有座位', clientRequestId: 'home-reply' })
  const beforeHome = reads()
  await home.hooks.onShow()
  await settleForeground()
  assert.equal(reads(), beforeHome + 1, '直接回首页也会查一次新消息')
  assert.equal(dots.get(4), true)
  home.hooks.onHide()
})
