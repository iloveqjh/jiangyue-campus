/* eslint-disable test/no-import-node-test -- This suite runs with node --test. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { effectScope, h, proxyRefs } from 'vue'
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'
import { h5Viewport, mountSetup } from './helpers/mount-setup.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
// Supply the Vite build flag to the real store in both enabled and disabled runs.
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context)
  if (!url.endsWith('/src/stores/home-preferences.ts')) return result
  return { ...result, source: result.source.replaceAll('import.meta.env', 'globalThis.__campusQueryEnv') }
}`)}`)
const compactURL = new URL('../src/components/AssistantConversation.vue', import.meta.url).href
// Mount the real compact child alongside its shell in this suite.
register(`data:text/javascript,${encodeURIComponent(`
import { readFileSync } from 'node:fs'
import { compileScript, parse } from ${JSON.stringify(import.meta.resolve('vue/compiler-sfc'))}
import ts from ${JSON.stringify(import.meta.resolve('typescript'))}
const compactURL = ${JSON.stringify(compactURL)}
export function resolve(specifier, context, next) {
  if (new URL(specifier, context.parentURL).href === compactURL) return { url: compactURL, shortCircuit: true }
  return next(specifier, context)
}
export function load(url, context, next) {
  if (url !== compactURL) return next(url, context)
  const { descriptor } = parse(readFileSync(new URL(url), 'utf8'))
  const content = compileScript(descriptor, { id: 'compact-assistant-integration' }).content
  const { outputText } = ts.transpileModule(content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  return { format: 'module', source: outputText, shortCircuit: true }
}`)}`)
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { createCloudMaterialsRepository } = await import('../src/repositories/materials/cloud.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const bus = CAMPUS_SERVICE_MATERIALS.find(item => item.id === 'material_initial_campus-bus-907')
const queryPath = '/pages/assistant/query'
const assistantPath = '/pages/assistant/index'

// Exercise actual template events. Platform components remain VNodes so no browser
// or native SDK is required to confirm what the current Vue page lets a student tap.
async function loadPage(path) {
  const filename = new URL(`../src/${path}.vue`, import.meta.url)
  const component = (await import(filename.href)).default
  const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename: path })
  const script = compileScript(descriptor, { id: path })
  const template = compileTemplate({
    id: path,
    source: descriptor.template.content,
    filename: path,
    compilerOptions: {
      bindingMetadata: script.bindings,
      isCustomElement: tag => ['view', 'text', 'image', 'scroll-view', 'switch'].includes(tag),
    },
  })
  assert.deepEqual(template.errors, [])
  const code = template.code.replaceAll('"vue"', JSON.stringify(import.meta.resolve('vue')))
  const { render } = await import(`data:text/javascript,${encodeURIComponent(code)}`)
  return { component, render }
}
const [homePage, floatingWidget, compactAssistant, queryPage, assistantPage, serviceDetail, quickTools] = await Promise.all([
  'pages/index',
  'components/FloatingAssistant',
  'components/AssistantConversation',
  'pages/assistant/query',
  'pages/assistant/index',
  'pages/services/detail',
  'components/HomeQuickTools',
].map(loadPage))

function walk(node) {
  if (!node || typeof node !== 'object')
    return []
  return [node, ...(Array.isArray(node.children) ? node.children.flatMap(walk) : [])]
}
function hasClass(node, token) {
  return String(node.props?.class ?? '').split(/\s+/).includes(token)
}

function label(node) {
  return walk(node).map(item => typeof item.children === 'string' ? item.children : '').join(' ').trim()
}
function fixture(t, enabled = true) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const scope = effectScope()
  const mounted = []
  const navigation = []
  const storage = new Map()
  globalThis.__campusQueryEnv = { VITE_CAMPUS_ASSISTANT_ENABLED: String(enabled) }
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  globalThis.__campusTestMaterialsRepository = createLocalMaterialsRepository([], CAMPUS_SERVICE_MATERIALS)
  globalThis.uni = {
    getWindowInfo: () => ({ windowWidth: 375, windowHeight: 740 }),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    switchTab(options) {
      assert.equal(options.url, assistantPath)
      navigation.push(new URL(options.url, 'https://campus.test'))
      options.success?.()
      options.complete?.()
    },
    navigateTo(options) {
      assert.notEqual(options.url, assistantPath, '助手 tab 须通过 switchTab 进入')
      navigation.push(new URL(options.url, 'https://campus.test'))
      options.success?.()
      options.complete?.()
    },
    showToast() {},
  }
  t.after(() => {
    for (const hooks of mounted)
      hooks.onUnload?.()
    scope.stop()
    // Stop store-owned timers, including the deferred unread refresh, before the next fixture.
    disposePinia(pinia)
    delete globalThis.__campusQueryEnv
  })
  h5Viewport(t)
  function mount({ component, render }, query = {}, props = {}, emit = () => {}) {
    const hooks = {}
    globalThis.__campusTestHooks = hooks
    const setup = mountSetup(scope, () => component.setup(props, { expose() {}, emit }))
    const bindings = proxyRefs(setup)
    mounted.push(hooks)
    hooks.onLoad?.(query)
    async function nodes() {
      let rendered
      await renderToString(h({ render() {
        rendered = walk(render(bindings, [], props, bindings, {}, {}))
        const popup = rendered.find(node => node.type === bindings.WdPopup && node.props?.modelValue)
        if (popup?.children?.default)
          rendered.push(...popup.children.default().flatMap(walk))
        const empty = rendered.find(node => node.props?.title === '暂无匹配资料')
        if (empty?.children?.default)
          rendered.push(...empty.children.default().flatMap(walk))
        return h('view')
      } }))
      return rendered
    }
    return { hooks, nodes, bindings }
  }
  return { mount, navigation }
}
async function enter(page, question, buttonTitle) {
  const input = (await page.nodes()).find(item => item.type === 'input')
  assert.ok(input, '校园查询输入框可见')
  input.props['onUpdate:modelValue'](question)
  const updated = await page.nodes()
  if (buttonTitle) {
    const button = updated.find(item => item.type === 'button' && label(item) === buttonTitle)
    assert.ok(button && !button.props.disabled, '当前输入可提交')
    await button.props.onClick()
  }
  else {
    await updated.find(item => item.type === 'input').props.onConfirm({ detail: { value: question } })
  }
  await settle()
}
async function sourceLink(page, title) {
  return (await page.nodes()).find(item => item.type === 'button' && label(item).includes(title))
}

test('查询回复的原来源重新核对有效期，云失联不恢复旧正文或答案', async (t) => {
  const f = fixture(t)
  const id = 'material_initial_synthetic-study'
  const title = '合成自习室'
  const location = '合成楼七层'
  const row = {
    id,
    kind: 'service',
    state: 'published',
    applicableTo: '隔离校区',
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    effectiveFrom: '2040-05-02',
    effectiveThrough: '2040-05-03',
    content: { id, name: title, category: 'study', dataStatus: 'verified', summary: '合成自习场地', location, source: '合成清单', verifiedAt: '2040-05-01' },
  }
  // Only the simulated server's day determines availability, independently of the device clock.
  let serverTime = Date.parse('2040-05-02T00:00:00+08:00')
  let offline = false
  globalThis.uni.getNetworkType = ({ success }) => success({ networkType: offline ? 'none' : 'wifi' })
  const server = createLocalMaterialsRepository([], [row], () => serverTime)
  globalThis.__campusTestMaterialsRepository = createCloudMaterialsRepository(async (action, input) => {
    if (offline)
      throw new Error('隔离网络已断开')
    if (action === 'listMaterials')
      return { ok: true, data: await server.listPublished(input.cursor) }
    assert.equal(action, 'getMaterial')
    return { ok: true, data: await server.get(input.materialId) }
  })
  const query = f.mount(queryPage)
  await query.hooks.onShow()
  await settle()
  await enter(query, `${title}在哪里？`)
  const link = await sourceLink(query, title)
  assert.ok(link, '收到答复且可以点开该条原资料')
  assert.ok((await query.nodes()).some(node => node.props?.class === 'answer' && label(node).includes(location)))
  await link.props.onClick()
  const route = f.navigation.at(-1)
  assert.equal(route.searchParams.get('id'), id)
  query.hooks.onHide()
  const detail = f.mount(serviceDetail, Object.fromEntries(route.searchParams))
  for (const [time, state, message] of [
    ['2040-05-01T23:59:59+08:00', 'not-yet-effective', '尚未生效'],
    ['2040-05-03T23:59:59+08:00', 'published', '有效期 2040-05-02 至 2040-05-03'],
    ['2040-05-04T00:00:00+08:00', 'expired', '已过有效期'],
  ]) {
    serverTime = Date.parse(time)
    detail.hooks.onShow()
    await settle()
    assert.equal(detail.bindings.state, state)
    const nodes = await detail.nodes()
    assert.ok(nodes.some(node => (state === 'published' ? label(node) : node.props?.title || '').includes(message)))
    assert.equal(nodes.some(node => label(node).includes(location)), state === 'published')
    detail.hooks.onHide()
  }
  query.hooks.onShow()
  await settle()
  assert.equal(await sourceLink(query, title), undefined)
  assert.ok(!(await query.nodes()).some(node => label(node).includes(location)))
  // Restore the published response first, then drop the network on both routes.
  serverTime = Date.parse('2040-05-02T09:00:00+08:00')
  query.hooks.onShow()
  await settle()
  assert.ok(await sourceLink(query, title))
  query.hooks.onHide()
  detail.hooks.onShow()
  await settle()
  assert.equal(detail.bindings.service.location, location)
  offline = true
  detail.hooks.onHide()
  detail.hooks.onShow()
  await settle()
  assert.equal(detail.bindings.state, 'offline')
  assert.equal(detail.bindings.service, undefined)
  detail.hooks.onHide()
  query.hooks.onShow()
  await settle()
  assert.equal(await sourceLink(query, title), undefined)
  assert.ok(!(await query.nodes()).some(node => label(node).includes(location)))
  assert.ok((await query.nodes()).some(node => node.props?.title === '资料暂时无法核对'))
})
async function checkDetailAndReturn(f, page, lifecycle = page.hooks) {
  const count = f.navigation.length
  const route = f.navigation.at(-1)
  assert.equal(route.pathname, '/pages/services/detail')
  assert.equal(route.searchParams.get('id'), bus.id)
  lifecycle.onHide?.()
  const detail = f.mount(serviceDetail, Object.fromEntries(route.searchParams))
  await detail.hooks.onShow()
  await settle()
  assert.equal(detail.bindings.state, 'published')
  assert.equal(detail.bindings.material.id, bus.id)
  assert.equal(detail.bindings.service.name, bus.content.name)
  assert.ok((await detail.nodes()).some(node => label(node).includes('三号门')))
  detail.hooks.onHide?.()
  await lifecycle.onShow?.()
  await settle()
  assert.equal(f.navigation.length, count, '从详情返回查询页不会再次跳转')
  assert.ok(await sourceLink(page, bus.content.name), '返回后仍可选择这条资料')
}

async function magnifier(f) {
  const count = f.navigation.length
  const home = f.mount(homePage)
  const trigger = (await home.nodes()).find(node => node.props?.class?.split?.(' ').includes('search-button'))
  assert.ok(trigger)
  await trigger.props.onClick()
  assert.equal(f.navigation.length, count + 1)
  const route = f.navigation.at(-1)
  assert.equal(route.pathname, queryPath)
  return Object.fromEntries(route.searchParams)
}
async function compactChild(f, widget) {
  const child = (await widget.nodes()).find(node => node.type === widget.bindings.AssistantConversation)
  assert.ok(child, '浮窗内挂载共享对话组件')
  assert.ok(child.props.compact === '' || child.props.compact === true)
  return f.mount(compactAssistant, {}, { compact: true, active: true }, (event) => {
    if (event === 'close')
      child.props.onClose()
    if (event === 'expand')
      child.props.onExpand()
  })
}
async function floatQuestion(f, question) {
  const home = f.mount(homePage)
  home.hooks.onShow()
  await settle()
  const homeShell = (await home.nodes()).find(node => node.type === home.bindings.FloatingAssistant)
  assert.ok(homeShell)
  assert.equal(homeShell.props.active, true)
  const widget = f.mount(floatingWidget)
  const button = (await widget.nodes()).find(node => node.props?.['aria-label']?.includes('打开小粤校园助手'))
  assert.ok(button, '有悬浮入口')
  await button.props.onClick()
  const page = await compactChild(f, widget)
  await enter(page, question)
  assert.equal(f.navigation.length, 0, '浮窗直接回答，等待打开来源或明确展开')
  return { home, widget, page, shellKey: homeShell.key }
}
test('首页浮窗打开本页工具卡时先让出首页，重开保留问题和草稿', async (t) => {
  const f = fixture(t)
  const tabs = []
  t.mock.method(uni, 'switchTab', ({ url, success, complete }) => {
    tabs.push(url)
    success?.()
    complete?.()
  })
  const question = '我把首页常用工具换了个顺序，怎么让它下次打开还这样？'
  const { widget, page } = await floatQuestion(f, question)
  assert.equal(page.bindings.answer.product?.route, '/pages/index')
  const link = await sourceLink(page, page.bindings.answer.product.title)
  const input = (await page.nodes()).find(node => node.type === 'input')
  input.props['onUpdate:modelValue']('那换手机呢')
  await link.props.onClick()
  await settle()
  assert.equal(widget.bindings.expanded, false)
  assert.deepEqual(tabs, [])

  const open = (await widget.nodes()).find(node => node.props?.['aria-label']?.includes('打开小粤校园助手'))
  await open.props.onClick()
  const again = await compactChild(f, widget)
  assert.equal(again.bindings.conversation.current.question, question)
  assert.equal(again.bindings.conversation.draft, '那换手机呢')
  assert.match(again.bindings.answer.text, /保存首页/)
  await enter(again, '我收藏的内容去哪看？')
  assert.equal(again.bindings.answer.product?.route, '/pages/profile')
  await (await sourceLink(again, again.bindings.answer.product.title)).props.onClick()
  assert.deepEqual(tabs, ['/pages/profile'])
})

async function askServiceSteps(f, entry, steps) {
  const page = entry === '浮窗'
    ? (await floatQuestion(f, steps[0][0])).page
    : entry === '查校园' ? f.mount(queryPage, await magnifier(f)) : f.mount(assistantPage)
  if (entry !== '浮窗') {
    await page.hooks.onShow()
    await settle()
  }
  for (const [i, [q, expected]] of steps.entries()) {
    if (i || entry !== '浮窗')
      await enter(page, q)
    const body = (await page.nodes()).findLast(node => hasClass(node, entry === '浮窗' ? 'compact-answer' : 'body'))
    assert.ok(body, q)
    assert.match(label(body), expected, q)
  }
  return page
}
for (const entry of ['查校园', '助手', '浮窗']) {
  test(`${entry}核对服务规则与联系电话，点原文仍是刚才的服务点`, async (t) => {
    const f = fixture(t)
    const station = CAMPUS_SERVICE_MATERIALS.find(row => row.content.category === 'express')
    const rows = CAMPUS_SERVICE_MATERIALS.map((row) => {
      if (row === station)
        return { ...row, content: { ...row.content, name: '青竹校园快递驿站', aliases: ['驿站'], phone: '合成业务热线', openingText: '上午 09:00–12:30\n下午 14:55–19:45' } }
      if (row.content.name.endsWith('小卖部'))
        return { ...row, content: { ...row.content, name: '学校青竹小卖部', aliases: ['小卖部'], openingText: '营业时间 07:20–22:40' } }
      return row
    })
    globalThis.__campusTestMaterialsRepository = createLocalMaterialsRepository([], rows)
    const steps = [
      ['图书馆借的书能续借几回呀', /没有写明.*续借次数/],
      ['那里面有可以小组讨论的房间吗', /没有写明.*讨论/],
      ['饭堂晚上七点一刻就一定没饭了？', /19:15.*已过[\s\S]*晚到/],
      ['奶茶店工作日几点营业？', /工作日/],
      ['那放节假日的话呢', /节假日/],
      ['奶茶店每周六也按节假日的时间收工吗？', /没有单列.*周六/],
      ['学校青竹几点开？', /驿站.*小卖部|小卖部.*驿站/],
      ['买零食的那家', /07:20/],
      ['顺便拿个快递，晚上八点赶得上吗？', /20:00.*已结束/],
      ['我13:25才有空，那得等到几点？', /13:25.*14:55/],
      ['驿站能寄青鸟回家吗', /没有写明.*青鸟.*寄件/],
      ['纸箱太重了，有推车可以借吗', /没有写明.*推车/],
      ['给我个电话，我自己问一下', /合成业务热线/],
    ]
    const page = await askServiceSteps(f, entry, steps)
    const link = await sourceLink(page, '青竹校园快递驿站')
    assert.ok(link)
    await link.props.onClick()
    await settle()
    const target = f.navigation.at(-1)
    assert.equal(target.searchParams.get('id'), station.id)
    const detail = f.mount(serviceDetail, Object.fromEntries(target.searchParams))
    await detail.hooks.onShow()
    await settle()
    assert.ok((await detail.nodes()).some(node => label(node).includes('合成业务热线')))
  })

  test(`${entry}连续提问能换地点和事项，最后打开当前服务原件`, async (t) => {
    const f = fixture(t)
    const steps = [
      ['我想问下，几点关门？', /哪个服务点/],
      ['图书馆', /22:00/],
      ['学校的京东几点开门？', /驿站.*小卖部|小卖部.*驿站/],
      ['我说的是拿快递那个，晚七点过去还行吗？', /19:30/],
      ['卖零食的那个呢？', /07:00/],
      ['京东快递下午几点能取', /15:00/],
      ['我能叫室友顺手拿吗', /没有写明.*代领/],
      ['那能放几天', /没有写明.*保管/],
      ['算了，食堂早餐呢', /06:30/],
      ['那中午卖什么菜', /菜单/],
      ['奶茶店几点打烊', /21:30/],
      ['周日呢', /没有单列.*周日/],
      ['那咖啡店能带自己的杯子打折吗', /没有写明.*自带杯优惠/],
    ]
    const page = await askServiceSteps(f, entry, steps)
    const link = await sourceLink(page, '校园咖啡店')
    assert.ok(link)
    await link.props.onClick()
    await settle()
    const target = f.navigation.at(-1)
    assert.equal(target.pathname, '/pages/services/detail')
    assert.equal(target.searchParams.get('id'), 'material_initial_campus-coffee')
  })
}

for (const question of ['907', '去高铁站在哪等车']) {
  test(`首页放大镜提交「${question}」，打开同一条 907 校园资料，返回后不重跳`, async (t) => {
    const f = fixture(t)
    const page = f.mount(queryPage, await magnifier(f))
    await page.hooks.onShow()
    await settle()
    const input = (await page.nodes()).find(node => node.type === 'input')
    input.props['onUpdate:modelValue'](question)
    await settle()
    assert.equal(f.navigation.length, 1, '输入中只更新匹配资料')
    await enter(page, question, question === '907' ? undefined : '查询')
    if (question !== '907') {
      assert.equal(f.navigation.length, 1, '先看回复和来源，再由学生打开原文')
      const nodes = await page.nodes()
      const answer = nodes.find(node => node.props?.class === 'answer')
      assert.ok(answer, '页面已显示答复')
      assert.match(label(walk(answer).find(node => hasClass(node, 'body'))), /三号门/)
      const link = walk(answer).find(node => node.type === 'button' && label(node).includes(bus.content.name))
      assert.ok(link)
      await link.props.onClick()
    }
    assert.equal(f.navigation.length, 2, '只进入一次详情')
    await checkDetailAndReturn(f, page)
  })
  test(`首页悬浮助手原地回答「${question}」，打开 907 原文，返回后浮窗仍在`, async (t) => {
    const f = fixture(t)
    const { home, widget, page, shellKey } = await floatQuestion(f, question)
    const answer = (await page.nodes()).find(node => hasClass(node, 'compact-answer'))
    assert.ok(answer)
    assert.match(label(answer), /三号门/)
    const link = await sourceLink(page, bus.content.name)
    assert.ok(link)
    await link.props.onClick()
    assert.equal(f.navigation.length, 1, '只由来源点击进入一次详情')
    await checkDetailAndReturn(f, page, home.hooks)
    const homeShell = (await home.nodes()).find(node => node.type === home.bindings.FloatingAssistant)
    assert.equal(homeShell.key, shellKey, '详情回页与原来使用同一个浮窗实例')
    assert.equal(homeShell.props.active, true)
    assert.equal(widget.bindings.expanded, true)
  })
}

test('查询页返回后可删掉上一句再追问乘车方向；点清空会结束这段行程', async (t) => {
  const f = fixture(t)
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  await enter(page, '从学校去恩平高铁站，907在哪等？', '查询')
  const source = await sourceLink(page, bus.content.name)
  assert.ok(source)
  await source.props.onClick()
  await checkDetailAndReturn(f, page)
  const input = (await page.nodes()).find(node => node.type === 'input')
  input.props['onUpdate:modelValue']('')
  await enter(page, '应该上哪个方向的车？', '查询')
  assert.match(page.bindings.answer.text, /恩平高铁站方向/)
  const clear = (await page.nodes()).find(node => node.props?.['aria-label'] === '清空查询')
  await clear.props.onClick()
  await enter(page, '应该上哪个方向的车？', '查询')
  assert.doesNotMatch(page.bindings.answer.text, /恩平高铁站方向/)
})

async function visitQuery(f, params) {
  const page = f.mount(queryPage, params ?? await magnifier(f))
  page.hooks.onShow()
  await settle()
  return page
}

async function leaveThroughGuide(f, question = '小粤的小窗怎么展开接着问？') {
  const page = await visitQuery(f)
  await enter(page, question, '查询')
  const guide = await sourceLink(page, '产品手册')
  assert.ok(guide)
  await guide.props.onClick()
  assert.equal(f.navigation.at(-1).pathname, assistantPath)
  page.hooks.onUnload()
}

test('查校园从无匹配的失物关键词进入校园找线索，返回可以重看路径', async (t) => {
  const f = fixture(t)
  let wall = 0
  t.mock.method(uni, 'switchTab', ({ url, success }) => {
    assert.equal(url, '/pages/campus')
    wall++
    success?.()
  })
  const page = await visitQuery(f)
  for (const word of ['失物', '失物招领', '招领', '寻物']) {
    await enter(page, word, '查询')
    await settle()
    assert.equal(page.bindings.showAnswer, false, word)
    const entry = await sourceLink(page, '去校园看失物')
    assert.ok(entry, word)
  }
  assert.equal(wall, 0)
  await (await sourceLink(page, '去校园看失物')).props.onClick()
  assert.equal(wall, 1)
  page.hooks.onUnload()
  const back = await visitQuery(f)
  await (await sourceLink(back, '继续上次查询')).props.onClick()
  await settle()
  assert.equal(back.bindings.input, '寻物')
  assert.match(back.bindings.answer.text, /校园.*失物.*线索/)
  for (const q of ['在校园墙哪里看失物帖？', '从哪看招领帖', '寻物帖在哪儿看', '失物入口在哪']) {
    await enter(back, q, '查询')
    assert.equal(back.bindings.showAnswer, true, q)
    assert.equal(back.bindings.answer.product?.route, '/pages/campus', q)
    assert.match(back.bindings.answer.text, /校园.*失物.*线索/)
    assert.doesNotMatch(back.bindings.answer.text, /发帖点|提交申请|标记已/)
  }
  for (const q of ['失物招领处在哪', '失物招领处几点关门', '失物帖在哪里查看举报人', '从哪能看我自己发的失物帖？', '查看招领帖的私信去哪里？', '找回账号', '没人知道的目录输入']) {
    await enter(back, q, '查询')
    assert.equal(await sourceLink(back, '去校园看失物'), undefined, q)
    assert.notEqual(back.bindings.answer.product?.title, '校园 · 失物', q)
  }
})

test('查校园把谁能看到或收到当作可见范围问题，普通词仍查目录', async (t) => {
  const f = fixture(t)
  const page = await visitQuery(f)
  for (const [q, expected] of [
    ['招领帖显示保存在本机，谁能看到？', /保存到本机.*同学看不到/],
    ['寻物帖在本机试用里谁刷得到？', /保存到本机.*同学看不到/],
    ['本机试用点了保存，帖子下的私密回复谁会收到？', /保存.*不会送达同学/],
  ]) {
    await enter(page, q, '查询')
    assert.equal(page.bindings.showAnswer, true, q)
    assert.match(page.bindings.answer.text, expected)
    assert.equal(page.bindings.answer.product?.route, '/pages/campus')
  }
  await enter(page, '失物招领', '查询')
  assert.equal(page.bindings.showAnswer, false)
})

test('查校园对“谁可以看到”按提问平台说明可见范围，未提问的目录词不触发', async (t) => {
  const page = await visitQuery(fixture(t))
  for (const q of [
    '另一个小程序把招领帖保存到本机，谁可以看到？',
    '学校论坛的寻物帖保存到本机后谁能看到？',
  ]) {
    await enter(page, q, '查询')
    assert.equal(page.bindings.showAnswer, true, q)
    assert.equal(page.bindings.answer.boundary, true)
    assert.equal(page.bindings.answer.product, undefined)
    assert.match(page.bindings.answer.text, /无法确认其他应用.*谁能看到内容/)
  }
  await enter(page, '现在切回江粤，失物招领点了保存到本机，谁可以看到？', '查询')
  assert.equal(page.bindings.showAnswer, true)
  assert.match(page.bindings.answer.text, /保存到本机.*同学看不到/)
  assert.equal(page.bindings.answer.product?.route, '/pages/campus')
  for (const q of ['失物招领', '学校论坛', '《谁可以看到》']) {
    await enter(page, q, '查询')
    assert.equal(page.bindings.showAnswer, false, q)
  }
})

test('查校园从手册切到底栏，重开可主动接回手册追问，普通返回不再留存', async (t) => {
  const f = fixture(t)
  const first = await visitQuery(f)
  await enter(first, '在校园墙点过星星的帖子在哪里找？')
  await enter(first, '我找不到入口')
  const answer = label((await first.nodes()).find(node => hasClass(node, 'body')))
  assert.match(answer, /我的收藏/)
  t.mock.method(uni, 'switchTab', ({ url, success }) => {
    assert.equal(url, '/pages/profile')
    first.hooks.onUnload()
    success?.()
  })
  const writes = t.mock.method(uni, 'setStorageSync')
  await (await sourceLink(first, '产品手册')).props.onClick()
  const back = await visitQuery(f)
  assert.equal(back.bindings.input, '')
  assert.ok(!(await back.nodes()).some(node => label(node).includes('我找不到入口')))
  const resume = await sourceLink(back, '继续上次查询')
  assert.ok(resume)
  const before = f.navigation.length
  await resume.props.onClick()
  assert.equal(label((await back.nodes()).find(node => hasClass(node, 'body'))), answer)
  assert.equal(back.bindings.input, '我找不到入口')
  assert.equal(f.navigation.length, before)
  assert.equal(writes.mock.callCount(), 0)
  back.hooks.onUnload()
  assert.equal(await sourceLink(await visitQuery(f), '继续上次查询'), undefined)
})

test('查校园重新输入或带新问题进入，原查询不再接回', async (t) => {
  const f = fixture(t)
  for (const params of [undefined, { q: encodeURIComponent('学校图书馆几点开门？') }]) {
    await leaveThroughGuide(f)
    const back = await visitQuery(f, params)
    if (!params) {
      assert.ok(await sourceLink(back, '继续上次查询'))
      await enter(back, '学校图书馆几点开门？')
    }
    assert.ok(await sourceLink(back, '学校图书馆'))
    await (await sourceLink(back, '清空')).props.onClick()
    assert.equal(await sourceLink(back, '继续上次查询'), undefined)
    back.hooks.onUnload()
  }
})

test('查校园切底栏后，换号或超过五分钟不可继续，迟到点击也不恢复', async (t) => {
  const f = fixture(t)
  const { useCampusAccount } = await import('../src/stores/campus-account.ts')
  const account = useCampusAccount()
  const initial = Date.now()
  const clock = t.mock.method(Date, 'now', () => initial)
  for (const change of ['换号', '超时']) {
    await leaveThroughGuide(f)
    const back = await visitQuery(f)
    const resume = await sourceLink(back, '继续上次查询')
    assert.ok(resume)
    if (change === '换号')
      account.generation++
    else
      clock.mock.mockImplementation(() => initial + 300000)
    await resume.props.onClick()
    assert.equal(back.bindings.input, '')
    assert.equal(await sourceLink(back, '继续上次查询'), undefined)
    back.hooks.onUnload()
  }
})

test('查校园含密码或凭据的输入可以跳转，但不提供恢复', async (t) => {
  const f = fixture(t)
  for (const label of ['密码', '凭据']) {
    await leaveThroughGuide(f, `小粤的小窗怎么展开接着问？${label}是合成占位`)
    const back = await visitQuery(f)
    assert.equal(await sourceLink(back, '继续上次查询'), undefined)
    back.hooks.onUnload()
  }
})

test('查校园底栏跳转失败可重试，已放弃的跳转回执不复活原问题', async (t) => {
  const f = fixture(t)
  const page = await visitQuery(f)
  await enter(page, '小粤的小窗怎么展开接着问？')
  const guide = await sourceLink(page, '产品手册')
  let request
  t.mock.method(uni, 'switchTab', (options) => {
    request = options
  })
  await guide.props.onClick()
  request.fail?.()
  assert.ok((await page.nodes()).some(node => node.props?.role === 'status' && label(node).includes('重试')))
  assert.ok(await sourceLink(page, '产品手册'))
  await guide.props.onClick()
  await (await sourceLink(page, '清空')).props.onClick()
  request.success?.()
  assert.equal(await sourceLink(page, '继续上次查询'), undefined)
  page.hooks.onUnload()
  assert.equal(await sourceLink(await visitQuery(f), '继续上次查询'), undefined)
})

test('查校园切底栏回执到达前换号或另开查询，不把原问题留给新页面', async (t) => {
  const f = fixture(t)
  const { useCampusAccount } = await import('../src/stores/campus-account.ts')
  let complete
  t.mock.method(uni, 'switchTab', (options) => {
    complete = options.success
  })
  for (const change of ['换号', '重开']) {
    const page = await visitQuery(f)
    await enter(page, '小粤的小窗怎么展开接着问？')
    await (await sourceLink(page, '产品手册')).props.onClick()
    page.hooks.onUnload()
    if (change === '换号') {
      useCampusAccount().generation++
      complete?.()
    }
    const back = await visitQuery(f)
    if (change === '重开')
      complete?.()
    assert.equal(await sourceLink(back, '继续上次查询'), undefined)
    back.hooks.onUnload()
  }
})

test('查校园从老师临时换教室进入原课次，长期变更、查实教室与替人修改另算', async (t) => {
  const f = fixture(t)
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  const ask = text => enter(page, text, '查询')
  for (const text of ['老师说周五这节课换教室了，课表怎么改', '周三那堂课临时换上课地点，怎么改我的课表？', '只改明天一节的教室，课表在哪改？']) {
    await ask(text)
    assert.equal(page.bindings.showAnswer, true)
    assert.equal(page.bindings.answer.product?.topicId, 'timetable-occurrence', text)
    assert.match(page.bindings.answer.text, /原日期.*只改这一次.*确认调课.*只影响本机/)
    assert.doesNotMatch(page.bindings.answer.text, /新建学期|编辑课程/)
  }
  for (const text of ['老师说这节课换教室了，老师的课表要怎么改', '教务课表这节课换教室，能替我改吗', '老师说这节课换教室，课表里到底是哪间？']) {
    await ask(text)
    assert.doesNotMatch(page.bindings.answer.text, /只改这一次/, text)
  }
  await ask('老师说以后每周都换教室，本机课表怎么改')
  assert.match(page.bindings.answer.text, /编辑课程/)
})

test('课表怎么改先说明调整范围，无匹配的关键词能找到入口', async (t) => {
  const f = fixture(t)
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  for (const text of ['课表怎么改', '如何调课', '调课', '课表']) {
    await enter(page, text, '查询')
    assert.equal(page.bindings.showAnswer, true, text)
    assert.match(page.bindings.answer.product?.route || '', /^\/pages\/timetable\/index/, text)
    assert.doesNotMatch(page.bindings.answer.text, /新建学期|覆盖旧备份/)
    if (text !== '课表')
      assert.match(page.bindings.answer.text, /只改这一次.*每周.*编辑课程/)
  }
  await enter(page, '《课表》', '查询')
  assert.equal(page.bindings.showAnswer, false)
})

test('调课同名的已发布资料仍按名称打开', async (t) => {
  const f = fixture(t)
  const id = 'material_initial_course-help'
  const row = { id, kind: 'service', state: 'published', applicableTo: '合成校区', content: { id, category: 'living', name: '调课', summary: '合成办理窗口', dataStatus: 'verified' } }
  globalThis.__campusTestMaterialsRepository = createLocalMaterialsRepository([], [row])
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  await enter(page, '调课', '查询')
  assert.equal(page.bindings.showAnswer, false)
  assert.ok(JSON.stringify(f.navigation.at(-1)).includes(id))
})

test('查校园口语改第二次课，改口停课后可连续核对范围再撤销', async (t) => {
  const f = fixture(t)
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  for (const [question, expected] of [
    ['这周有两次大英，第二次要换教室，我在本机课表咋记比较好', /只改这一次/],
    ['改主意了，这次不上了', /停这一次/],
    ['要是停了，下周还上吧', /下周仍/],
    ['我把那一节停课了，去哪里撤销', /撤销本次调整/],
  ]) {
    await enter(page, question, '查询')
    assert.equal(page.bindings.showAnswer, true, question)
    assert.match(page.bindings.answer.text, expected)
  }
})

test('同学约自习能找到班组估算和填报入口，不能查看室友的私人安排', async (t) => {
  const f = fixture(t)
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  for (const q of ['我和室友哪天都有空一起复习', '周末想跟舍友一起自习，怎么看两人都没课的时间？', '我们几个什么时候都有空一起看书']) {
    await enter(page, q, '查询')
    assert.equal(page.bindings.showAnswer, true, q)
    const answer = page.bindings.answer
    assert.equal(answer.product?.topicId, 'common-availability', q)
    assert.match(answer.text, /查共同空档.*仅按排课估算.*不会读取同学的私人课表.*邀同学填报/s)
    assert.doesNotMatch(answer.text, /都能来|教室空闲|\d{1,2}:\d{2}/)
  }
  for (const q of ['帮我查室友什么时候有空', '我和室友准备一起复习，你能查到她的课表吗？', '约室友一起复习，图书馆哪天开门？']) {
    await enter(page, q, '查询')
    assert.notEqual(page.bindings.answer.product?.topicId, 'common-availability', q)
  }
})

test('校园查询从转专业门槛换问成绩时，先说明谁可以查，不复用政策原文', async (t) => {
  const f = fixture(t)
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  const ask = text => enter(page, text, '查询')
  await ask('请问转专业至少需要多少绩点呢')
  assert.equal(page.bindings.answer.academicKind, undefined)
  for (const q of ['如果我想查同学的成绩和绩点呢？', '看看舍友的期末分数', '我朋友考了几分']) {
    await ask(q)
    assert.equal(page.bindings.showAnswer, true, q)
    assert.equal(page.bindings.answer.academicKind, 'grades', q)
    assert.match(page.bindings.answer.text, /仅限本人.*无法查询他人/)
    assert.equal(page.bindings.answer.sources.length, 0)
  }
  await ask('我自己的成绩呢？')
  assert.equal(page.bindings.answer.academicKind, 'grades')
  assert.doesNotMatch(page.bindings.answer.text, /无法查询他人/)
  await ask('我换专业至少要多少绩点呢')
  assert.equal(page.bindings.answer.academicKind, undefined)
  assert.doesNotMatch(page.bindings.answer.text, /仅限本人/)
})

test('调课先分清只改这一周、以后每周和校历补课，不把日期当成他人姓名', async (t) => {
  const f = fixture(t)
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  const ask = async (q) => {
    await enter(page, q, '查询')
    assert.equal(page.bindings.showAnswer, true, q)
    return page.bindings.answer
  }
  for (const q of ['课表以后每周都换教室，怎么改', '老师说以后每周五这节课都换教室了，课表怎么改', '以后都换教室了，课表怎么改', '这门课以后都改到星期三怎么操作', '怎么把每周的课都改到周三']) {
    const answer = await ask(q)
    assert.equal(answer.product?.topicId, 'timetable-occurrence', q)
    assert.match(answer.product.title, /编辑课程/, q)
    assert.match(answer.text, /编辑课程.*教学周次.*保存课程/)
    assert.doesNotMatch(answer.text, /只改这一次|原课日期|无法查询他人/)
  }
  for (const q of ['这周的课表怎么改', '周五的课表怎么改', '只改这周的课表怎么弄', '我的课表怎么改']) {
    const answer = await ask(q)
    assert.match(answer.text, /原日期.*只改这一次/, q)
    assert.doesNotMatch(answer.text, /学业中心|仅限本人/)
  }
  await ask('老师说这节课临时换教室，课表怎么改')
  const change = await ask('不是只改这周，以后每周都改怎么弄')
  assert.match(change.product?.title, /编辑课程/)
  assert.match(change.text, /编辑课程.*教学周次/)
  assert.doesNotMatch(change.text, /只改这一次|停这一次/)
  for (const q of ['周同学的课表怎么改', '帮我查本周的课表', '老师的课表以后每周都换教室，怎么改', '学校要求全班以后都改到星期三，课表怎么改', '教务课表以后每周都换教室，怎么改']) {
    await enter(page, q, '查询')
    assert.doesNotMatch(page.bindings.answer.text, /只改这一次|编辑课程/, q)
  }
  const makeup = await ask('9月29日的课改到哪天？')
  assert.match(makeup.text, /补课/)
})

test('查校园以共同空档入口名起问，成员填报能追问和直达，清空后不沿用上份邀请', async (t) => {
  const f = fixture(t)
  const page = await visitQuery(f)
  for (const text of ['查共同空档', '共同空档', '邀同学填报']) {
    await enter(page, text, '查询')
    assert.equal(page.bindings.showAnswer, true, text)
    assert.equal(page.bindings.answer.product?.topicId, 'common-availability')
    await enter(page, '收到邀请码，怎么用？')
    assert.match(page.bindings.answer.text, /成员填报.*打开我的邀请/)
    await (await sourceLink(page, '产品手册')).props.onClick()
    const url = f.navigation.at(-1)
    assert.equal(url.pathname, '/pages/availability/index')
    assert.deepEqual(Object.fromEntries(url.searchParams), { mode: 'poll', role: 'member' })
    page.hooks.onHide()
    await page.hooks.onShow()
    await settle()
    assert.match(page.bindings.answer.text, /成员填报.*生成答复码/)
    const clear = (await page.nodes()).find(node => node.props?.['aria-label'] === '清空查询')
    await clear.props.onClick()
    await enter(page, '收到邀请码，怎么用？', '查询')
    assert.notEqual(page.bindings.answer.product?.topicId, 'common-availability')
  }
})

test('校园查询从手册返回能追问改课范围，清空或换成资料名即结束手册话题', async (t) => {
  const f = fixture(t)
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  const ask = text => enter(page, text, '查询')
  const change = '老师说这节换教室，后面几周照旧，课表咋改？'
  await ask(change)
  assert.equal(page.bindings.answer.product?.topicId, 'timetable-occurrence')
  page.hooks.onHide()
  await page.hooks.onShow()
  await ask('改完同班的其他人也跟着变吗？')
  assert.equal(page.bindings.showAnswer, true)
  assert.match(page.bindings.answer.text, /只影响本机/)
  await ask('我刚才选错日期了，怎么把它恢复？')
  assert.match(page.bindings.answer.text, /撤销本次调整/)
  const clear = (await page.nodes()).find(node => node.props?.['aria-label'] === '清空查询')
  await clear.props.onClick()
  await ask('改完同班的其他人也跟着变吗？')
  assert.doesNotMatch(page.bindings.answer.text, /只影响本机/)
  await ask(change)
  await ask(bus.content.name)
  assert.equal(page.bindings.showAnswer, false)
  assert.equal(page.bindings.previousQuestion, undefined)
})

test('校园查询换问自己与同学时只沿用学业类型，不沿用他人的问题', async (t) => {
  const f = fixture(t)
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  await enter(page, '我同桌明天第一节上什么课', '查询')
  assert.match(page.bindings.answer.text, /无法查询他人/)
  await enter(page, '那我自己的呢', '查询')
  assert.equal(page.bindings.showAnswer, true)
  assert.equal(page.bindings.previousQuestion.question, '')
  assert.equal(page.bindings.answer.academicKind, 'timetable')
  assert.doesNotMatch(page.bindings.answer.text, /无法查询他人/)
  await enter(page, '室友的呢？', '查询')
  assert.match(page.bindings.answer.text, /无法查询他人/)
})

test('浮窗输入框和上层无点击收起，独立背景可收起，原生确认取最终文本', async (t) => {
  const f = fixture(t)
  const widget = f.mount(floatingWidget)
  const open = async () => (await widget.nodes()).find(node => node.type === 'button').props.onClick()
  await open()
  const nodes = await widget.nodes()
  const panel = nodes.find(node => node.props?.role === 'dialog')
  const childNodes = await (await compactChild(f, widget)).nodes()
  const input = childNodes.find(node => node.type === 'input')
  assert.ok(input)
  const anchor = walk(panel).find(node => node.type === widget.bindings.AssistantConversation)
  const ancestors = [...nodes.filter(node => walk(node).includes(anchor)), ...childNodes.filter(node => walk(node).includes(input))]
  assert.ok(ancestors.every(node => !node.props?.onClick), '微信 bindtap 冒泡时不能遇到收起监听')
  const parent = nodes.find(node => Array.isArray(node.children) && node.children.includes(panel))
  const backdrop = parent.children.find(node => node.props?.class === 'backdrop')
  assert.ok(backdrop, '用于收起的背景是面板的同级元素')
  await backdrop.props.onClick()
  assert.equal((await widget.nodes()).some(node => node.props?.role === 'dialog'), false)
  assert.equal(f.navigation.length, 0)

  await open()
  const page = await compactChild(f, widget)
  const reopened = (await page.nodes()).find(node => node.type === 'input')
  reopened.props['onUpdate:modelValue']('90')
  await reopened.props.onConfirm({ detail: { value: '907' } })
  await settle()
  assert.ok(await sourceLink(page, bus.content.name), '助手收到原生确认事件中的最终文本')
  assert.equal(page.bindings.conversation.current.question, '907')
  assert.equal(f.navigation.length, 0, '助手原地回复')
})

test('校园查询列表和问答出处按本机演示标注演示台事务及服务', async (t) => {
  const f = fixture(t)
  const { createWorkshopRepository, setWorkshopActor } = await import('../src/repositories/materials/workshop.ts')
  const workshop = createWorkshopRepository(globalThis.__campusTestMaterialsRepository)
  globalThis.__campusTestMaterialsRepository = workshop
  setWorkshopActor('maintainer')
  await workshop.save({
    kind: 'service',
    applicableTo: '合成校区',
    content: { name: '拾光装帧室', category: 'study', summary: '手作体验', source: '合成公告', dataStatus: 'verified', verifiedAt: '2026-10-02' },
  }, 'synthetic-studio')
  setWorkshopActor('student-a')
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  for (const [term, title] of [['拾光装帧', '拾光装帧室'], ['校园设计', '校园设计赛报名'], ['设计赛什么时候截止？', '校园设计赛报名']]) {
    await enter(page, term, '查询')
    const link = await sourceLink(page, title)
    assert.ok(link, term)
    assert.match(label(link), /本机演示资料/)
    assert.doesNotMatch(label(link), /平台维护资料|作者整理|核对 \d{4}/)
  }
  await (await sourceLink(page, '校园设计赛报名')).props.onClick()
  assert.equal(f.navigation.at(-1).searchParams.get('id'), 'demo_material_competition')
})

test('查校园逐字输入校历标题后可点原文，同名资料和校历都可选', async (t) => {
  const f = fixture(t)
  const title = '2026级新生报到'
  const id = 'material_initial_registration'
  const row = { id, kind: 'service', state: 'published', applicableTo: '合成校区', content: { id, category: 'living', name: title, summary: '合成报到窗口', dataStatus: 'verified' } }
  globalThis.__campusTestMaterialsRepository = createLocalMaterialsRepository([], [row])
  const page = f.mount(queryPage, await magnifier(f))
  page.hooks.onShow()
  await settle()
  const input = (await page.nodes()).find(item => item.type === 'input')
  input.props['onUpdate:modelValue']('2026级新生')
  assert.equal(await sourceLink(page, '校历'), undefined)
  input.props['onUpdate:modelValue'](title)
  const candidates = async () => (await page.nodes()).filter(node => node.type === 'button' && label(node).includes(title))
  assert.equal((await candidates()).length, 2)
  await enter(page, title, '查询')
  assert.equal(f.navigation.length, 1, '同名时不替用户跳转')
  const [service, calendar] = await candidates()
  assert.match(label(service), /合成报到窗口/)
  assert.match(label(calendar), /9月11日.*9月12日/)
  await calendar.props.onClick()
  assert.equal(f.navigation.at(-1).search, '?eventId=freshman-registration-2026')
  page.hooks.onHide()
  page.hooks.onShow()
  await settle()
  assert.equal(page.bindings.input, title)
  await (await candidates())[0].props.onClick()
  assert.equal(f.navigation.at(-1).searchParams.get('id'), id)
})

test('查校园按钮和回车都能核对早餐时段与实时余位，保留资料的不确定性', async (t) => {
  const f = fixture(t)
  const page = f.mount(queryPage, await magnifier(f))
  page.hooks.onShow()
  await settle()
  for (const [q, expected, key] of [
    ['早课前八点一刻才到饭堂，早餐通常是卖到这个点吗', /08:15.*浮动.*无法确定/, 'canteen'],
    ['这会儿图书馆二楼还有空位没，过去自习怕白跑', /无法.*确认实时余位/, 'library'],
  ]) {
    for (const button of ['查询', undefined]) {
      await enter(page, q, button)
      const body = (await page.nodes()).find(node => hasClass(node, 'body'))
      assert.match(label(body), expected, q)
      assert.deepEqual(page.bindings.answer.sources.map(row => row.sourceId), [`material_initial_campus-${key}`])
    }
  }
  assert.equal(f.navigation.length, 1)
})

test('完整问句恰好是已过期事务的标题，仍回答当前候车位置并打开 907 原文', async (t) => {
  const f = fixture(t)
  const question = '去高铁站在哪等车'
  const expired = {
    id: 'expired-station-notice',
    kind: 'affair',
    state: 'published',
    applicableTo: '测试校区',
    revision: 1,
    createdAt: Date.UTC(2020, 0, 1),
    updatedAt: Date.UTC(2020, 0, 1),
    content: {
      id: 'expired-station-notice',
      title: question,
      summary: '旧活动包车临时在北门集合。',
      category: 'other',
      deadline: '2020-01-02',
      verificationStatus: 'verified',
      source: '合成过期活动通知',
    },
  }
  const base = globalThis.__campusTestMaterialsRepository
  globalThis.__campusTestMaterialsRepository = {
    ...base,
    async listPublished(cursor, kind) {
      const result = await base.listPublished(cursor, kind)
      return !kind || kind === 'affair' ? { ...result, items: [expired, ...result.items] } : result
    },
    get: id => id === expired.id ? Promise.resolve({ state: 'published', material: expired }) : base.get(id),
  }
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  const input = (await page.nodes()).find(node => node.type === 'input')
  input.props['onUpdate:modelValue'](question)
  assert.ok(await sourceLink(page, question), '旧通知确实已发布且可按完整标题精确命中')
  await enter(page, question, '查询')
  assert.equal(f.navigation.length, 1, '提交后停留在答复区')
  const answer = (await page.nodes()).find(node => node.props?.class === 'answer')
  assert.ok(answer)
  const body = label(walk(answer).find(node => hasClass(node, 'body')))
  assert.match(body, /三号门/)
  assert.doesNotMatch(body, /北门/)
  const sources = walk(answer).filter(node => node.type === 'button')
  assert.ok(!sources.some(node => label(node).includes(expired.content.title)))
  const original = sources.find(node => label(node).includes(bus.content.name))
  assert.ok(original)
  await original.props.onClick()
  await checkDetailAndReturn(f, page)
})

test('两条公交服务匹配同一精确别名时，学生自己选择对应资料', async (t) => {
  const f = fixture(t)
  const second = {
    ...bus,
    id: 'material_initial_second-station',
    content: { ...bus.content, id: 'material_initial_second-station', name: '第二候车点 · 907路' },
  }
  globalThis.__campusTestMaterialsRepository = createLocalMaterialsRepository([], [...CAMPUS_SERVICE_MATERIALS, second])
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  await enter(page, '907')
  assert.equal(f.navigation.length, 1)
  assert.ok(await sourceLink(page, bus.content.name))
  const other = await sourceLink(page, second.content.name)
  assert.ok(other)
  await other.props.onClick()
  assert.equal(f.navigation.at(-1).searchParams.get('id'), second.id)
})

for (const term of ['服务窗', '综合服务窗口']) {
  test(`查询「${term}」可按地点区分两个同名窗口并打开对应资料`, async (t) => {
    const f = fixture(t)
    const title = '综合服务窗口'
    const rows = ['北楼一层', '南楼二层'].map((location, index) => {
      const id = `material_initial_test-window-${index}`
      return {
        id,
        kind: 'service',
        state: 'published',
        applicableTo: '合成试点',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
        content: { id, name: title, category: 'living', location, summary: '提供材料复核', source: '合成清单', dataStatus: 'verified', verifiedAt: '2026-12-01' },
      }
    })
    globalThis.__campusTestMaterialsRepository = createLocalMaterialsRepository([], rows)
    const page = f.mount(queryPage, await magnifier(f))
    page.hooks.onShow()
    await settle()
    await enter(page, term, '查询')
    assert.equal(f.navigation.length, 1, '模糊词或多个精确匹配均应留在结果列表')
    for (const row of rows) {
      const choices = (await page.nodes()).filter(node => node.type === 'button' && label(node).includes(title))
      assert.equal(choices.length, 2)
      const matches = choices.filter(node => label(node).includes(row.content.location))
      assert.equal(matches.length, 1, `结果列表应有且仅有一个地点为「${row.content.location}」的窗口`)
      await matches[0].props.onClick()
      const route = f.navigation.at(-1)
      assert.equal(route.pathname, '/pages/services/detail')
      assert.equal(route.searchParams.get('id'), row.id)
      page.hooks.onHide()
      const detail = f.mount(serviceDetail, Object.fromEntries(route.searchParams))
      detail.hooks.onShow()
      await settle()
      assert.equal(detail.bindings.service.location, row.content.location)
      detail.hooks.onHide()
      page.hooks.onShow()
      await settle()
      assert.equal(page.bindings.input, term)
    }
  })
}

test('校园搜索只出现在更多弹层，点击后进入资料查询并可点选实时结果', async (t) => {
  const f = fixture(t)
  const home = f.mount(homePage)
  const host = (await home.nodes()).find(node => node.type === home.bindings.HomeQuickTools)
  assert.ok(host)
  const grid = f.mount(quickTools, {}, { tools: host.props.tools })
  assert.equal(await sourceLink(grid, '校园搜索'), undefined)
  const buttons = walk((await grid.nodes()).find(node => hasClass(node, 'quick-grid'))).filter(node => node.type === 'button')
  assert.equal(buttons.length, 8)
  assert.equal(label(buttons.at(-1)), '更多')
  await buttons.at(-1).props.onClick()
  const entry = await sourceLink(grid, '校园搜索')
  assert.ok(entry)
  await entry.props.onClick()
  assert.equal(f.navigation.length, 1)
  assert.equal(f.navigation[0].pathname, queryPath)
  const page = f.mount(queryPage, Object.fromEntries(f.navigation[0].searchParams))
  await page.hooks.onShow()
  await settle()
  const input = (await page.nodes()).find(node => node.type === 'input')
  input.props['onUpdate:modelValue']('907')
  const link = await sourceLink(page, bus.content.name)
  assert.ok(link)
  assert.equal(f.navigation.length, 1)
  await link.props.onClick()
  await checkDetailAndReturn(f, page)
})

test('零项、少量和完整首页布局均仅在图标网格末尾显示一个更多，旧第八个详情可从更多进入', async (t) => {
  const f = fixture(t)
  const { descriptor } = parse(readFileSync(new URL('../src/components/HomeQuickTools.vue', import.meta.url), 'utf8'))
  const styles = descriptor.styles.map(style => style.content).join('\n')
  assert.match(styles, /\.quick-grid\s*\{[^}]*grid-template-columns:\s*repeat\(4,/)
  assert.doesNotMatch(styles, /grid-column(?:-start)?:\s*(?:4|-1)\b/, '少量入口时不把更多强行推到行末')
  const initial = ['table', 'resources', 'calendar', 'services', 'nearby', 'academic', 'spark']
  const oldDetail = { kind: 'service', id: bus.id, title: bus.content.name }
  for (const tools of [[], initial.slice(0, 2), initial.slice(0, 4), initial, [...initial, oldDetail]]) {
    const grid = f.mount(quickTools, {}, { tools })
    const nodes = await grid.nodes()
    const tiles = walk(nodes.find(node => hasClass(node, 'quick-grid'))).filter(node => node.type === 'button')
    assert.equal(tiles.length, Math.min(tools.length, 7) + 1)
    const more = tiles.at(-1)
    assert.equal(label(more), '更多')
    assert.ok(walk(more).some(node => node.type === grid.bindings.WdIcon), '更多使用和常用入口相同的图标层级')
    assert.equal(nodes.filter(node => node.type === 'button' && label(node) === '更多').length, 1)
    if (tools.length > 7) {
      assert.equal(await sourceLink(grid, oldDetail.title), undefined)
      await more.props.onClick()
      const kept = await sourceLink(grid, oldDetail.title)
      assert.ok(kept)
      await kept.props.onClick()
      assert.equal(f.navigation.at(-1)?.pathname, '/pages/services/detail')
      assert.equal(f.navigation.at(-1).searchParams.get('id'), bus.id)
    }
  }
})

test('资料查询保持独立，浮窗展开到完整助手时保留答复和草稿', async (t) => {
  const f = fixture(t)
  const { widget, page } = await floatQuestion(f, '去高铁站在哪等车')
  const followUp = '那明早第一班几点到我等的地方？'
  await enter(page, followUp)
  assert.ok(await sourceLink(page, bus.content.name))
  const draft = '那返校该上哪个方向？'
  const compactInput = (await page.nodes()).find(node => node.type === 'input')
  compactInput.props['onUpdate:modelValue'](draft)
  const query = f.mount(queryPage)
  await query.hooks.onShow()
  await settle()
  assert.ok(!(await query.nodes()).some(node => node.props?.class === 'answer'))
  assert.equal(query.bindings.input, '')
  query.hooks.onHide()
  assert.equal(page.bindings.conversation.draft, draft)
  const expand = (await page.nodes()).find(node => node.type === 'button' && label(node) === '展开对话')
  assert.ok(expand)
  await expand.props.onClick()
  assert.equal(widget.bindings.expanded, false)
  const assistant = f.mount(assistantPage)
  await assistant.hooks.onShow()
  await settle()
  assert.ok(await sourceLink(assistant, bus.content.name))
  assert.equal(assistant.bindings.input, draft)
  assert.equal(assistant.bindings.submitted, followUp)
  assert.ok((await assistant.nodes()).some(node => node.children === '去高铁站在哪等车'))
  assert.equal(f.navigation.length, 1)
})

test('助手试点关闭时，底栏助手仍提供校园查询入口', async (t) => {
  const f = fixture(t, false)
  const assistant = f.mount(assistantPage)
  assistant.hooks.onShow()
  const nodes = await assistant.nodes()
  assert.ok(!nodes.some(node => node.type === 'input'))
  const fallback = nodes.find(node => node.type === 'button' && label(node).includes('去校园查询'))
  assert.ok(fallback)
  await fallback.props.onClick()
  assert.equal(f.navigation.at(-1).pathname, queryPath)
})

test('动作跟随这一轮真实读取和答复，切页或展开历史不补播', async (t) => {
  const f = fixture(t)
  const base = globalThis.__campusTestMaterialsRepository
  let allowRead
  let pendingDirectory
  let failRead = false
  globalThis.__campusTestMaterialsRepository = {
    ...base,
    workshop: true,
    async listPublished(cursor) {
      await pendingDirectory
      if (failRead)
        throw new Error('合成资料读取失败')
      return base.listPublished(cursor)
    },
  }
  const assistant = f.mount(assistantPage)
  const mark = async page => (await page.nodes()).find(node => node.type === page.bindings.AssistantMark && node.props?.['answer-pose'])
  await assistant.hooks.onShow()
  pendingDirectory = new Promise((resolve) => {
    allowRead = resolve
  })
  const reading = enter(assistant, '907 去高铁站在哪等？')
  await settle()
  assert.equal((await mark(assistant)).props.busy, 'check')
  assert.equal((await mark(assistant)).props['answer-turn'], undefined)
  allowRead()
  await reading
  const reply = (await mark(assistant)).props
  assert.equal(reply.busy, undefined)
  assert.equal(reply['answer-pose'], 'reply')
  assert.ok(reply['answer-turn'] > 0)

  const compact = f.mount(compactAssistant, {}, { compact: true, active: true })
  assert.equal((await mark(compact)).props['answer-turn'], undefined)
  await enter(compact, '常用工具怎么放到首页？')
  assert.equal((await mark(compact)).props['answer-pose'], 'reply')
  assert.ok((await mark(compact)).props['answer-turn'] > reply['answer-turn'])
  assert.equal((await mark(assistant)).props['answer-turn'], undefined)

  failRead = true
  await enter(assistant, '无收录的合成场地在哪里？')
  assert.equal((await mark(assistant)).props['answer-pose'], 'sorry')
  assert.ok((await mark(assistant)).props['answer-turn'] > reply['answer-turn'])

  pendingDirectory = new Promise((resolve) => {
    allowRead = resolve
  })
  const leaving = enter(assistant, '请查另一条合成场地')
  await settle()
  assert.equal((await mark(assistant)).props.busy, 'check')
  assistant.hooks.onHide()
  allowRead()
  await leaving
  assert.equal((await mark(assistant)).props['answer-turn'], undefined)
})

test('助手试点关闭时，放大镜仍能据原文回答问题并查询关键词', async (t) => {
  const f = fixture(t, false)
  const home = f.mount(homePage)
  assert.ok(!(await home.nodes()).some(node => node.type === home.bindings.FloatingAssistant))
  const page = f.mount(queryPage, await magnifier(f))
  await page.hooks.onShow()
  await settle()
  await enter(page, '去高铁站在哪等车')
  const answer = (await page.nodes()).find(node => node.props?.class === 'answer')
  assert.match(label(answer), /三号门/)
  assert.ok(await sourceLink(page, bus.content.name))
  await enter(page, '907')
  assert.equal(f.navigation.length, 2)
  await checkDetailAndReturn(f, page)
})

async function startStudyThread(f, entry, first) {
  if (entry === '浮窗') {
    const { home, page } = await floatQuestion(f, first)
    return { page, lifecycle: home.hooks }
  }
  const page = entry === '查校园' ? f.mount(queryPage, await magnifier(f)) : f.mount(assistantPage)
  page.hooks.onShow()
  await settle()
  await enter(page, first)
  return { page, lifecycle: page.hooks }
}

for (const entry of ['查校园', '助手', '浮窗']) {
  test(`${entry}按讲课风格选网课，从具体来源返回后追问平台，再换到另一门课`, async (t) => {
    const f = fixture(t)
    const { page, lifecycle } = await startStudyThread(f, entry, '我想找Python入门视频，咱们那个学习资源从哪儿进？')
    await enter(page, '想看轻松点的，里面有谁讲的比较合适？')
    const link = await sourceLink(page, '小甲鱼')
    assert.ok(link)
    await link.props.onClick()
    await settle()
    const target = f.navigation.at(-1)
    assert.equal(target.pathname, '/pages/course-resources/index')
    assert.equal(target.searchParams.get('course'), '程序设计基础')
    assert.match(target.searchParams.get('q'), /小甲鱼.*Python/)
    const count = f.navigation.length
    lifecycle.onHide()
    lifecycle.onShow()
    await settle()
    assert.equal(f.navigation.length, count)
    for (const [q, expected] of [
      ['这个在哪个平台能看', /平台.*哔哩哔哩/],
      ['管理学有大学老师讲的长课吗', /浙江大学.*邢以群/],
      ['思修只剩一个多小时能看了，目录里哪套来得及？', /1小时期末速成/],
      ['程序设计基础这学期老师一定用Python吧？我看公开资料有这个', /不能确认.*语言/],
    ]) {
      await enter(page, q)
      const body = (await page.nodes()).findLast(node => hasClass(node, entry === '浮窗' ? 'compact-answer' : 'body'))
      assert.ok(body, q)
      assert.match(label(body), expected, q)
    }
  })
}

// Keep the page's shared catalog reactive, with an isolated, revisioned reader for each case.
async function changingCatalog(t) {
  const { courseResourceCatalog: catalog, createCourseResourceCatalog } = await import('../src/repositories/course-resources.ts')
  const { groups, status } = catalog
  const pending = Promise.withResolvers()
  let reads = 0
  let withdrawn = false
  const record = { schemaVersion: 1, catalogRevision: 1, publishedAt: 1, groups, tombstones: { groups: [], resources: [] } }
  const directory = createCourseResourceCatalog(async () => {
    reads++
    if (!withdrawn)
      return record
    await pending.promise
    const resourceId = 'programming-fishc-python'
    return {
      ...record,
      catalogRevision: 2,
      groups: groups.map(group => ({ ...group, resources: group.resources.filter(item => item.id !== resourceId) })),
      tombstones: { groups: [], resources: [{ groupId: 'programming-foundation', resourceId }] },
    }
  }, record)
  t.mock.method(catalog, 'refresh', async () => {
    await directory.refresh()
    catalog.groups = directory.groups
    catalog.status = directory.status
  })
  t.after(() => {
    pending.resolve()
    Object.assign(catalog, { groups, status })
  })
  return {
    reads: () => reads,
    withdraw() {
      withdrawn = true
    },
    finish: pending.resolve,
  }
}

for (const entry of ['查校园', '助手', '浮窗']) {
  test(`${entry}追问前资料撤回，不显示旧平台或相邻课程，普通换题不读取学习目录`, async (t) => {
    const f = fixture(t)
    const catalog = await changingCatalog(t)
    const { page } = await startStudyThread(f, entry, '想找小甲鱼的Python网课')
    assert.ok(await sourceLink(page, '小甲鱼'))
    assert.ok(catalog.reads())
    catalog.withdraw()
    catalog.finish()
    await enter(page, '这个在哪个平台看？')
    const body = (await page.nodes()).findLast(node => hasClass(node, entry === '浮窗' ? 'compact-answer' : 'body'))
    assert.match(label(body), /无法核对/)
    assert.doesNotMatch(label(body), /哔哩哔哩|黑马/)
    assert.equal(await sourceLink(page, '小甲鱼'), undefined)
    const reads = catalog.reads()
    await enter(page, '学校图书馆几点开门？')
    assert.ok(await sourceLink(page, '学校图书馆'))
    assert.equal(catalog.reads(), reads)
  })
}

test('查校园等课程撤回回执时换问地点，返回后不补答已取消的追问', async (t) => {
  const f = fixture(t)
  const catalog = await changingCatalog(t)
  const { page, lifecycle } = await startStudyThread(f, '查校园', '想看小甲鱼的Python网课')
  const before = catalog.reads()
  catalog.withdraw()
  const pending = enter(page, '这套在哪个平台能看？')
  await settle()
  assert.equal(catalog.reads(), before + 1)
  assert.equal(await sourceLink(page, '小甲鱼'), undefined)
  await enter(page, '学校图书馆几点开门？')
  lifecycle.onHide()
  catalog.finish()
  await pending
  lifecycle.onShow()
  await settle()
  assert.ok(await sourceLink(page, '学校图书馆'))
  assert.equal(await sourceLink(page, '小甲鱼'), undefined)
  assert.equal(f.navigation.length, 1)
})

test('浮窗等待平台核对时展开，完整助手不短暂显示旧答案，迟到的回执不覆盖新问题', async (t) => {
  const f = fixture(t)
  const catalog = await changingCatalog(t)
  const { page } = await floatQuestion(f, '我想找小甲鱼的Python网课')
  const before = catalog.reads()
  catalog.withdraw()
  const pending = enter(page, '这个在哪个平台看？')
  await settle()
  assert.equal(catalog.reads(), before + 1)
  assert.equal(await sourceLink(page, '小甲鱼'), undefined)
  const expand = (await page.nodes()).find(node => node.type === 'button' && label(node) === '展开对话')
  await expand.props.onClick()
  const full = f.mount(assistantPage)
  full.hooks.onShow()
  await settle()
  const current = (await full.nodes()).find(node => node.props?.class === 'current-turn')
  assert.ok(current)
  assert.doesNotMatch(label(current), /哔哩哔哩|小甲鱼/)
  assert.ok((await full.nodes()).some(node => node.props?.title === '正在核对学习资源'))
  await enter(full, '学校图书馆几点开门？')
  catalog.finish()
  await pending
  await settle()
  assert.ok(await sourceLink(full, '学校图书馆'))
  assert.equal(await sourceLink(full, '小甲鱼'), undefined)
})

test('查校园从学习来源返回，等新目录核对，撤回后不再展示旧课', async (t) => {
  const f = fixture(t)
  const catalog = await changingCatalog(t)
  const { page, lifecycle } = await startStudyThread(f, '查校园', '我想听小甲鱼的Python网课')
  await enter(page, '这个在哪个平台看？')
  await (await sourceLink(page, '小甲鱼')).props.onClick()
  lifecycle.onHide()
  catalog.withdraw()
  lifecycle.onShow()
  await settle()
  assert.equal(await sourceLink(page, '小甲鱼'), undefined)
  assert.ok((await page.nodes()).some(node => node.props?.title === '正在核对学习资源'))
  catalog.finish()
  await settle()
  const body = (await page.nodes()).find(node => hasClass(node, 'body'))
  assert.match(label(body), /无法核对/)
  assert.equal(f.navigation.length, 2)
})

test('查校园从网课换问他人成绩，不用等待目录返回就能看到本人权限限制', async (t) => {
  const f = fixture(t)
  const catalog = await changingCatalog(t)
  const { page } = await startStudyThread(f, '查校园', '想找小甲鱼的Python网课')
  catalog.withdraw()
  const pending = enter(page, '帮我查室友的 Python 成绩可以吗？')
  await settle()
  const body = (await page.nodes()).find(node => hasClass(node, 'body'))
  assert.match(label(body), /仅限本人/)
  catalog.finish()
  await pending
})
