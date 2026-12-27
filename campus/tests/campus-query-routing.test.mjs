/* eslint-disable test/no-import-node-test -- This suite runs with node --test. */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { mountSetup } from './helpers/mount-setup.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context)
  if (!['/src/pages/assistant/index.vue', '/src/pages/assistant/query.vue', '/src/repositories/community/runtime.ts', '/src/stores/home-preferences.ts'].some(path => url.endsWith(path))) return result
  return { ...result, source: result.source.replaceAll('import.meta.env', 'globalThis.__queryRoutingEnv') }
}`)}`)
globalThis.__queryRoutingEnv = {
  VITE_COMMUNITY_BACKEND: 'cloud',
  VITE_CLOUDBASE_ENV_ID: 'synthetic-campus-query',
  VITE_CAMPUS_ASSISTANT_ENABLED: 'true',
  VITE_CAMPUS_ASSISTANT_AGENT: '1',
  VITE_CAMPUS_ASSISTANT_MODEL: '1',
}
const beforePlatform = process.env.UNI_PLATFORM
process.env.UNI_PLATFORM = 'mp-weixin'
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const { default: QueryPage } = await import('../src/pages/assistant/query.vue')
const { default: AssistantPage } = await import('../src/pages/assistant/index.vue')
const { default: LegacyPage } = await import('../src/pages/search/index.vue')
if (beforePlatform === undefined)
  delete process.env.UNI_PLATFORM
else
  process.env.UNI_PLATFORM = beforePlatform

const bus = CAMPUS_SERVICE_MATERIALS.find(item => item.id === 'material_initial_campus-bus-907')
const canteen = CAMPUS_SERVICE_MATERIALS.find(item => item.id === 'material_initial_campus-canteen')
function fixture(t, options = {}) {
  const navigations = []
  const calls = []
  const base = createLocalMaterialsRepository([], CAMPUS_SERVICE_MATERIALS)
  const scope = effectScope()
  let reads = 0
  setActivePinia(createPinia())
  globalThis.__campusTestMaterialsRepository = {
    ...base,
    mode: 'cloud',
    async listPublished() {
      reads++
      await options.listGate
      const page = await base.listPublished()
      return options.listItems ? { ...page, items: options.listItems(page.items, reads) } : page
    },
  }
  globalThis.getCurrentPages = () => (options.stack ?? ['pages/search/index']).map(route => ({ route }))
  globalThis.wx = {
    cloud: {
      init({ env }) { assert.equal(env, 'synthetic-campus-query') },
      async callFunction({ data }) {
        calls.push(data)
        return options.cloudResponse?.promise
      },
    },
  }
  globalThis.uni = {
    getStorageSync: () => '',
    navigateTo: ({ url, complete }) => {
      navigations.push({ url })
      complete?.()
    },
    switchTab: ({ url }) => { navigations.push({ tab: url }) },
    redirectTo: ({ url }) => { navigations.push({ redirect: url }) },
    navigateBack: ({ delta }) => { navigations.push({ back: delta }) },
  }
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  t.after(() => {
    scope.stop()
    delete globalThis.__campusTestCommunityRepository
    delete globalThis.getCurrentPages
    delete globalThis.wx
  })
  function page(component, params) {
    const hooks = globalThis.__campusTestHooks = {}
    const view = mountSetup(scope, () => component.setup({}, { expose() {} }))
    hooks.onLoad?.(params)
    return { view, hooks }
  }
  return { page, calls, navigations, reads: () => reads }
}

test('returning to the assistant tab preserves its session, while a floating prompt starts locally without its previous campus context', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(AssistantPage)
  hooks.onShow()
  await view.ask('饭堂几点开门？')
  assert.ok(view.answer.value.sources.length)
  view.chooseMode(true)
  hooks.onHide()
  hooks.onShow()
  await settle()
  assert.equal(view.submitted.value, '饭堂几点开门？')
  assert.equal(view.useAgent.value, true)
  hooks.onHide()
  view.prefs.assistantQuestion = '申请社团需要什么材料？'
  hooks.onShow()
  await settle()
  assert.equal(view.submitted.value, '申请社团需要什么材料？')
  assert.equal(view.previousQuestion.value, undefined)
  assert.equal(view.useAgent.value, false)
  assert.equal(view.prefs.assistantQuestion, '')
  assert.deepEqual(f.calls, [])
})

test('legacy search opens the query page even when the assistant is already on the stack', (t) => {
  const f = fixture(t, { stack: ['pages/index', 'pages/assistant/index', 'pages/search/index'] })
  const { hooks } = f.page(LegacyPage)
  hooks.onShow()
  assert.deepEqual(f.navigations, [{ redirect: '/pages/assistant/query' }])
  assert.equal(f.reads(), 0)
})

test('an old return link from a child page restores the original query without a second query page', (t) => {
  const f = fixture(t, { stack: ['pages/index', 'pages/assistant/query', 'pages/materials/feedback', 'pages/search/index'] })
  const { hooks } = f.page(LegacyPage)
  hooks.onShow()
  assert.deepEqual(f.navigations, [{ back: 2 }])
  assert.equal(f.reads(), 0)
})

test('old browse links still open the complete directory', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(LegacyPage, { browse: '1' })
  hooks.onShow()
  await settle()
  assert.deepEqual(f.navigations, [])
  assert.equal(f.reads(), 1)
  assert.ok(view.visibleAnswers.value.some(row => row.sourceId === bus.id))
})

test('a pending keyword submission is discarded when the input changes before the directory is ready', async (t) => {
  const directory = Promise.withResolvers()
  const f = fixture(t, { listGate: directory.promise })
  const { hooks, view } = f.page(QueryPage)
  hooks.onShow()
  view.input.value = '907'
  const pending = view.submitQuery()
  view.input.value = '图书馆'
  directory.resolve()
  await pending
  assert.equal(f.reads(), 1)
  assert.deepEqual(f.navigations, [])
  assert.deepEqual(f.calls, [])
  assert.equal(view.materialMatches.value[0].title, '学校图书馆')
})

test('a new query entry refreshes a shared directory before acting on a previously published exact alias', async (t) => {
  const f = fixture(t, {
    listItems: (items, read) => read === 1 ? items : items.filter(item => item.id !== bus.id),
  })
  const earlier = f.page(QueryPage)
  earlier.hooks.onShow()
  await settle()
  earlier.view.input.value = '907'
  assert.equal(earlier.view.materialMatches.value[0].sourceId, bus.id)
  earlier.hooks.onHide()

  const current = f.page(QueryPage, { q: '907' })
  current.hooks.onShow()
  await settle()
  assert.equal(f.reads(), 2)
  assert.deepEqual(current.view.materialMatches.value, [])
  assert.deepEqual(f.navigations, [])
})

for (const nextAction of ['ask a new question', 'leave the assistant']) {
  test(`a late cloud answer is discarded after students ${nextAction}`, async (t) => {
    const cloudResponse = Promise.withResolvers()
    const f = fixture(t, { cloudResponse })
    const { hooks, view } = f.page(AssistantPage)
    hooks.onShow()
    await settle()
    view.chooseMode(true)
    view.input.value = '学校食堂几点开始供应早餐？'
    assert.equal(f.calls.length, 0)
    const pending = view.ask(view.input.value)
    await settle()
    assert.equal(f.calls[0]?.action, 'askCampusAgent')
    assert.equal(view.agentPending.value, true)
    if (nextAction === 'leave the assistant')
      hooks.onHide()
    else
      await view.ask('我的成绩')
    const currentAnswer = view.answer.value.text
    cloudResponse.resolve({ result: { ok: true, data: {
      mode: 'answer',
      text: '合成云答复',
      sources: [{ materialId: canteen.id, revision: canteen.revision }],
    } } })
    await pending
    assert.equal(view.agentReply.value, undefined)
    assert.equal(view.agentPending.value, false)
    assert.equal(view.answer.value.text, currentAnswer)
    assert.equal(f.calls.length, 1)
    assert.deepEqual(f.navigations, [])
  })
}

test('published-source query answers a follow-up without paid calls and links separately to the assistant', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(QueryPage)
  hooks.onShow()
  await view.submitQuery('饭堂几点开门？')
  assert.ok(view.answer.value.sources.length)
  const initialQuestion = view.submitted.value
  await view.submitQuery('周日呢')
  assert.equal(view.answering.value, true)
  assert.equal(view.previousQuestion.value?.question, initialQuestion)
  assert.match(view.answer.value.text, /周日/)
  view.openProduct({ route: '/pages/assistant/query' })
  assert.equal(view.input.value, '')
  assert.equal(view.inputFocused.value, true)
  assert.equal(view.answering.value, false)
  assert.deepEqual(f.navigations, [])
  view.openProduct({ route: '/pages/assistant/index', isTab: true })
  assert.deepEqual(f.navigations, [{ tab: '/pages/assistant/index' }])
  assert.deepEqual(f.calls, [])
})

for (const entry of ['query', 'agent']) {
  test(`a student can correct an uncovered campus in ${entry} without inheriting another library's hours`, async (t) => {
    const f = fixture(t)
    const { hooks, view } = f.page(entry === 'query' ? QueryPage : AssistantPage)
    hooks.onShow()
    await settle()
    if (entry === 'agent')
      view.chooseMode(true)
    const submit = entry === 'query' ? view.submitQuery : view.ask
    await submit('我在清远校区，图书馆晚上几点锁门？')
    assert.match(view.answer.value.text, /没有.*清远校区/)
    assert.deepEqual(view.answer.value.sources, [])
    await submit('那周末呢？')
    assert.match(view.answer.value.text, /没有.*清远校区/)
    await submit('那恩平呢？')
    assert.match(view.answer.value.text, /22:00/)
    assert.deepEqual(view.answer.value.sources.map(s => s.sourceId), ['material_initial_campus-library'])
    assert.deepEqual(f.calls, [])
  })
}

test('助手切换到模型模式后，本人与同桌的课次问答都不发起外部查询', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(AssistantPage)
  hooks.onShow()
  await settle()
  view.chooseMode(true)
  for (const [question, own] of [
    ['我明天上什么课', true],
    ['我同桌明天第一节上什么课', false],
    ['那我本人呢', true],
    ['同桌的呢', false],
  ]) {
    await view.ask(question)
    assert.equal(view.answer.value.academicKind, 'timetable', question)
    assert.equal(Boolean(view.answer.value.openAcademic), own, question)
    assert.equal(Boolean(view.answer.value.academicDestination), own, question)
    assert.deepEqual(view.answer.value.sources, [])
    assert.deepEqual(f.calls, [])
    assert.deepEqual(f.navigations, [])
  }
})

test('assistant uses published material by default even in a model-enabled build', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(AssistantPage)
  hooks.onShow()
  await settle()
  await view.ask('去高铁站在哪等车')
  assert.match(view.answer.value.text, /三号门/)
  assert.equal(view.answer.value.sources[0].sourceId, bus.id)
  assert.deepEqual(f.navigations, [])
  assert.deepEqual(f.calls, [])
})

test('with model mode selected the bus trip keeps its published source through follow-ups without a provider call', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(AssistantPage)
  hooks.onShow()
  await settle()
  view.chooseMode(true)
  for (const [q, expected] of [
    ['907去恩平高铁站在哪等？', /恩平高铁站方向/],
    ['出了三号门往左还是往右？', /右手边[^\n\r\u2028\u2029\u8BA9]*\u8BA9.*等车/],
    ['那从高铁站回学校在哪下？', /学校东门站下车/],
  ]) {
    await view.ask(q)
    assert.match(view.answer.value.text, expected)
    assert.equal(view.answer.value.sources[0].sourceId, bus.id)
    assert.equal(view.agentPending.value, false)
  }
  await view.open(view.answer.value.sources[0])
  assert.deepEqual(f.navigations, [{ url: '/pages/services/detail?id=material_initial_campus-bus-907' }])
  assert.deepEqual(f.calls, [])
})
