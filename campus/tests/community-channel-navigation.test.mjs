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

function courseDraft(t) {
  const records = new Map()
  const choices = []
  const prompts = []
  const storage = key => JSON.parse(JSON.stringify(records.get(key) ?? ''))
  globalThis.uni = {
    getStorageSync: storage,
    setStorageSync: (key, value) => records.set(key, JSON.parse(JSON.stringify(value))),
    removeStorageSync: key => records.delete(key),
    showToast() {},
    showModal(options) {
      prompts.push(options)
      return new Promise(resolve => choices.push(confirm => resolve({ confirm, cancel: !confirm })))
    },
  }
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  setActivePinia(createPinia())
  const store = useCommunityStore()
  function editor(context) {
    const props = reactive({ context, availableContexts: [], contextSelectable: true })
    const hooks = {}
    globalThis.__campusTestHooks = hooks
    const scope = effectScope()
    const vm = scope.run(() => Composer.setup(props, {
      expose() {},
      emit(event) {
        if (event === 'contextConsumed')
          props.context = undefined
      },
    }))
    t.after(() => scope.stop())
    return { vm, props, hooks, stop: () => scope.stop(), saved: () => storage(vm.draftStorageKey.value) }
  }
  return { store, editor, choices, prompts }
}

const firstCourse = { type: 'course', id: 'course:甲', title: '课程甲' }
const otherCourse = { type: 'course', id: 'course:乙', title: '课程乙' }
const settle = () => new Promise(resolve => setImmediate(resolve))

test('只有图片的草稿也需询问，确认期间已修改的内容不被重新关联', async (t) => {
  const { store, editor, choices, prompts } = courseDraft(t)
  await store.initialize()
  const tab = editor(firstCourse)
  await settle()
  tab.vm.form.mediaAssetIds = ['synthetic-image']
  const draft = tab.saved()
  tab.props.context = otherCourse
  await settle()
  assert.equal(prompts.length, 1)
  assert.deepEqual(tab.saved(), draft)
  tab.vm.form.content = '另写的说明'
  choices.shift()(true)
  await settle()
  assert.deepEqual(tab.saved().input.context, firstCourse)
  assert.deepEqual(tab.saved().input.mediaAssetIds, ['synthetic-image'])
  assert.equal(tab.saved().input.content, '另写的说明')
})

test('从另一门课进入发布时，先保护原关联和请求号，只有确认后才改动', async (t) => {
  const { store, editor, choices, prompts } = courseDraft(t)
  await store.initialize()
  const tab = editor(firstCourse)
  await settle()
  tab.vm.form.content = '甲课要用哪个版本？'
  const draft = tab.saved()
  assert.deepEqual(draft.input.context, firstCourse)
  tab.props.context = { ...firstCourse }
  await settle()
  assert.equal(prompts.length, 0)
  tab.props.context = { ...otherCourse }
  await settle()
  assert.deepEqual(tab.saved(), draft)
  assert.match(prompts[0].content, /课程甲.*课程乙/)
  choices.shift()(false)
  await settle()
  assert.deepEqual(tab.saved(), draft)
  tab.props.context = { ...otherCourse }
  await settle()
  choices.shift()(true)
  await settle()
  const changed = tab.saved()
  assert.deepEqual(changed.input.context, otherCourse)
  assert.equal(changed.input.content, draft.input.content)
  assert.notEqual(changed.requestId, draft.requestId)
  assert.equal((await globalThis.__campusTestCommunityRepository.listPosts()).items.length, 0)
})

test('冷开发布先读无关联草稿，离开后迟到的换课确认不改正文或归属', async (t) => {
  const { store, editor, choices, prompts } = courseDraft(t)
  await store.initialize()
  const first = editor()
  first.vm.form.content = '这份尚未发布的笔记不属于课程讨论'
  const original = first.saved()
  first.stop()
  const reopened = editor(otherCourse)
  await settle()
  assert.deepEqual(reopened.saved(), original)
  assert.equal(reopened.vm.selectedContext.value, undefined)
  assert.match(prompts[0].content, /课程乙/)
  reopened.hooks.onHide()
  choices.shift()(true)
  await settle()
  assert.deepEqual(reopened.saved(), original)
  assert.equal(reopened.vm.selectedContext.value, undefined)
})

test('课程入口先等当前身份的草稿读取，手动取消关联后不反复套用来源', async (t) => {
  const { store, editor, prompts } = courseDraft(t)
  const tab = editor(firstCourse)
  await store.initialize()
  await settle()
  assert.equal(tab.vm.selectedContext.value?.id, firstCourse.id)
  tab.vm.form.content = '复习建议'
  tab.vm.removeContext()
  await settle()
  assert.equal(tab.saved().input.context, undefined)
  assert.equal(prompts.length, 0)
})
