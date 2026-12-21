/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, reactive } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { useCommunityStore } = await import('../src/stores/community.ts')
const { default: Campus } = await import('../src/pages/campus.vue')
const { default: Publisher } = await import('../src/pages/publish.vue')
const { default: Composer } = await import('../src/components/CommunityComposer.vue')
const { default: MyTasks } = await import('../src/pages/community/my-tasks.vue')

test('从失物频道发布后打开原帖，再从我的任务找任务；未提交的另一份草稿能原样恢复', async (t) => {
  const records = new Map()
  const navigation = []
  globalThis.uni = {
    getStorageSync: key => JSON.parse(JSON.stringify(records.get(key) ?? '')),
    setStorageSync: (key, value) => records.set(key, JSON.parse(JSON.stringify(value))),
    removeStorageSync: key => records.delete(key),
    showToast() {},
    switchTab: ({ url, success, complete }) => {
      navigation.push(url)
      success?.()
      complete?.()
    },
    navigateTo: ({ url }) => navigation.push(url),
  }
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  setActivePinia(createPinia())
  const store = useCommunityStore()
  await store.initialize()
  function mount(component, props = {}, emit = () => {}) {
    const hooks = {}
    globalThis.__campusTestHooks = hooks
    const scope = effectScope()
    const vm = scope.run(() => component.setup(props, { expose() {}, emit }))
    t.after(() => {
      hooks.onUnload?.()
      scope.stop()
    })
    return { vm, hooks }
  }
  const campus = mount(Campus)
  const publisher = mount(Publisher)
  const props = reactive({ draftChannel: undefined, availableContexts: [], contextSelectable: true })
  const editor = mount(Composer, props, (event) => {
    if (event === 'published') {
      publisher.vm.clearPublishedDraft()
      props.draftChannel = publisher.vm.draftChannel.value
    }
  })
  editor.vm.form.content = '尚未发送的独立动态草稿'
  const originalKey = editor.vm.draftStorageKey.value
  const originalDraft = structuredClone(records.get(originalKey))
  await campus.vm.selectFilter('lost-found')
  campus.vm.openPublisher()
  publisher.hooks.onShow()
  props.draftChannel = publisher.vm.draftChannel.value
  assert.equal(editor.vm.form.type, 'lost-found')
  assert.equal(editor.vm.form.content, '')
  const channelKey = editor.vm.draftStorageKey.value
  assert.notEqual(channelKey, originalKey)
  editor.vm.form.content = '本机合成笔袋招领'
  editor.vm.form.lostFoundMode = 'found'
  await editor.vm.save()
  assert.equal(records.has(channelKey), false)
  assert.deepEqual(records.get(originalKey), originalDraft)
  assert.equal(editor.vm.form.content, originalDraft.input.content)
  await campus.hooks.onShow()
  assert.equal(campus.vm.filter.value, 'lost-found')
  assert.equal(campus.vm.visiblePosts.value.length, 1)
  assert.equal(campus.vm.visiblePosts.value[0].content, '本机合成笔袋招领')
  assert.deepEqual(navigation, ['/pages/publish', '/pages/campus', `/pages/community/post-detail?id=${encodeURIComponent(campus.vm.visiblePosts.value[0].id)}`])

  campus.vm.openPublisher()
  publisher.hooks.onShow()
  props.draftChannel = publisher.vm.draftChannel.value
  assert.equal(editor.vm.form.content, '')
  await editor.vm.save()
  assert.equal((await globalThis.__campusTestCommunityRepository.listPosts()).items.length, 1)

  const tasks = mount(MyTasks)
  tasks.vm.active.value = 'accepted'
  tasks.vm.goCampus()
  await campus.hooks.onShow()
  assert.equal(campus.vm.filter.value, 'task')
  assert.equal(campus.vm.visiblePosts.value.length, 0)
  tasks.vm.active.value = 'published'
  tasks.vm.goCampus()
  publisher.hooks.onShow()
  assert.equal(publisher.vm.draftChannel.value, 'task')
})
