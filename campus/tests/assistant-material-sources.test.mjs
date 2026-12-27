/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { default: AssistantPage } = await import('../src/pages/assistant/index.vue')
const { default: ServicePage } = await import('../src/pages/services/detail.vue')
const { askCampusAgent, localOnlyQuestion, resolveAgentReply } = await import('../src/pages/assistant/agent.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { searchResultDestination } = await import('../src/utils/search.ts')

const bus = CAMPUS_SERVICE_MATERIALS.find(material => material.id.endsWith('campus-bus-907'))
const question = '907 去恩平高铁站在哪等车？'
const now = new Date('2026-12-03T04:00:00Z')

function component(page, context) {
  const scope = effectScope()
  const hooks = globalThis.__campusTestHooks = {}
  const view = scope.run(() => page.setup({}, { expose() {}, emit() {} }))
  context.after(() => {
    hooks.onUnload?.()
    scope.stop()
  })
  return { view, hooks }
}

test('JY-19 历史轮只保留当时展示且仍有效的来源，后续独立查询能看到新增服务', async (context) => {
  const material = (id, applicableTo, text) => ({
    id,
    applicableTo,
    revision: 1,
    state: 'published',
    kind: 'service',
    content: { id, name: '拾光服务点', category: 'living', summary: '地点说明', dataStatus: 'verified', sections: [{ title: '位置', text }] },
  })
  const east = material('east', '东区', '位于青石楼 101 室。')
  const west = material('west', '西区', '位于望月楼 307 室。')
  const added = material('added', '西校区', '位于新楼 201 室。')
  let items = [east, west]
  globalThis.uni = { getStorageSync: () => '', setStorageSync() {} }
  globalThis.__campusTestMaterialsRepository = {
    mode: 'local',
    workshop: true,
    listPublished: async () => ({ items, hasMore: false }),
  }
  setActivePinia(createPinia())
  const { view } = component(AssistantPage, context)
  const first = '拾光服务点在哪？'
  const ids = answer => answer.sources.map(s => s.sourceId).sort()
  await view.ask(first)
  assert.deepEqual(ids(view.answer.value), ['east', 'west'])
  items = [east, added, west]
  await view.ask('西区那个呢？')
  assert.deepEqual(ids(view.answer.value), ['west'])
  assert.deepEqual(ids(view.earlier.value[0].answer), ['east', 'west'])
  await view.ask(first, false)
  assert.deepEqual(ids(view.answer.value), ['added', 'east', 'west'])
  items = [east, added]
  await view.materials.refresh()
  assert.deepEqual(ids(view.earlier.value[0].answer), ['east'])
  const old = view.earlier.value[1].answer
  assert.deepEqual(ids(old), [])
  assert.doesNotMatch(old.text, /201|307|101/)
  assert.match(old.text, /变化|更新|重新/)
  view.account.generation++
  assert.equal(view.earlier.value.length, 0)
})

test('同一资料更新修订号时，旧轮不能借用新的时段和原件，重新问则使用当前资料', async (context) => {
  const item = {
    id: 'reading-point',
    applicableTo: '北区',
    revision: 1,
    state: 'published',
    kind: 'service',
    content: { id: 'reading-point', name: '青竹阅读室', category: 'study', summary: '开放时段', dataStatus: 'verified', openingText: '08:30–17:45' },
  }
  let items = [item]
  globalThis.uni = { getStorageSync: () => '', setStorageSync() {} }
  globalThis.__campusTestMaterialsRepository = {
    mode: 'local',
    workshop: true,
    listPublished: async () => ({ items, hasMore: false }),
  }
  setActivePinia(createPinia())
  const { view } = component(AssistantPage, context)
  await view.ask('青竹阅读室几点关门？')
  await view.ask('校历怎么打开？')
  const historical = () => view.earlier.value[0].answer
  assert.match(historical().text, /17:45/)
  assert.equal(historical().sources[0]?.sourceId, item.id)
  items = [{ ...item, revision: 2, content: { ...item.content, openingText: '10:15–16:20' } }]
  await view.materials.refresh()
  assert.match(historical().text, /更新|变化|重新/)
  assert.doesNotMatch(historical().text, /17:45|16:20/)
  assert.deepEqual(historical().sources, [])
  await view.ask('青竹阅读室几点开门？')
  assert.match(view.answer.value.text, /10:15/)
  assert.equal(view.answer.value.sources[0]?.sourceId, item.id)
  assert.deepEqual(historical().sources, [])
})

test('同名的简短来源按钮按适用区域区分，普通来源不重复标注', async () => {
  const { shortSourceTitle } = await import('../src/pages/assistant/conversation.ts')
  const east = { id: 'e', title: '拾光服务点', metadata: ['办事', '东区', '核对 2026-11-28'] }
  const west = { ...east, id: 'w', metadata: ['办事', '西区', '核对 2026-11-28'] }
  const other = { ...east, id: 'r', title: '阅览室' }
  const cards = [east, west, other]
  assert.deepEqual(cards.map(card => shortSourceTitle(card, cards)), ['拾光服务点 · 东区', '拾光服务点 · 西区', '阅览室'])
  assert.equal(shortSourceTitle(east, [east]), '拾光服务点')
})

test('小粤点击旧来源时复核同一 ID，再打开当前原文，撤回后留在助手页', async (context) => {
  const routes = []
  const calls = []
  let item = { ...bus, revision: 1 }
  globalThis.uni = {
    getStorageSync: () => '',
    setStorageSync() {},
    navigateTo: ({ url, complete }) => {
      routes.push(url)
      complete?.()
    },
  }
  globalThis.__campusTestMaterialsRepository = {
    mode: 'local',
    workshop: true,
    listPublished: async () => ({ items: item.state === 'published' ? [item] : [], hasMore: false }),
    get: async (id) => {
      calls.push(id)
      return item.state === 'published' ? { state: 'published', material: item } : { state: 'withdrawn' }
    },
  }
  setActivePinia(createPinia())
  const assistant = component(AssistantPage, context).view
  await assistant.ask(question)
  const [oldSource] = assistant.visibleSources.value
  assert.equal(oldSource.sourceId, item.id)
  assert.match(assistant.answer.value.text, /让字牌|三号门/)

  const sections = item.content.sections.map((section) => {
    if (section.title === '先找到候车点')
      return { ...section, text: '从三号门出来，公交在合成新站台停靠，在这里等车。' }
    if (section.title === '去恩平高铁站')
      return { ...section, text: '在合成新站台乘907路，选择恩平高铁站方向。' }
    return section
  })
  item = { ...item, revision: 2, content: { ...item.content, name: '907 路合成修订版', location: '合成新站台', sections } }
  await assistant.open(oldSource)
  assert.deepEqual(calls, [item.id])
  assert.deepEqual(routes, [`/pages/services/detail?id=${item.id}`])
  assert.match(assistant.visibleSources.value[0].title, /合成修订版/)
  assert.match(assistant.answer.value.text, /合成新站台/)
  assert.doesNotMatch(assistant.answer.value.text, /让.*字牌/)
  const detail = component(ServicePage, context)
  detail.hooks.onLoad({ id: item.id })
  detail.hooks.onShow()
  await tick()
  assert.equal(detail.view.material.value.revision, 2)
  assert.equal(detail.view.service.value.location, '合成新站台')

  item = { ...item, revision: 3, state: 'withdrawn' }
  await assistant.open(oldSource)
  assert.equal(routes.length, 1)
  assert.deepEqual(assistant.visibleSources.value, [])
  assert.match(assistant.navigationError.value, /撤回/)
  await assistant.ask('那辆 999 路还有多久到站？')
  assert.deepEqual(assistant.visibleSources.value, [])
  assert.doesNotMatch(assistant.answer.value.text, /907|让字牌|三号门/)
})

test('切页或改问后可以立即打开新来源，旧核对既不跳页也不能解开新请求', async (context) => {
  const routes = []
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  context.after(() => {
    delete globalThis.__campusTestCommunityRepository
  })
  globalThis.uni = {
    getStorageSync: () => '',
    setStorageSync() {},
    navigateTo: ({ url, complete }) => {
      routes.push(url)
      complete?.()
    },
  }
  globalThis.__campusTestMaterialsRepository = {
    mode: 'local',
    workshop: true,
    listPublished: async () => ({ items: [bus], hasMore: false }),
  }
  setActivePinia(createPinia())
  const { view, hooks } = component(AssistantPage, context)
  await hooks.onShow()
  await view.ask(question)
  const reads = []
  context.mock.method(view.materials, 'detail', () => {
    const read = Promise.withResolvers()
    reads.push(read)
    return read.promise
  })
  for (const leave of [true, false]) {
    const old = view.open(view.visibleSources.value[0])
    assert.equal(view.checkingSource.value, true)
    if (leave) {
      hooks.onHide()
      await hooks.onShow()
    }
    else {
      await view.ask('907 去高铁站在哪等？')
    }
    assert.equal(view.checkingSource.value, false)
    const latest = view.open(view.visibleSources.value[0])
    reads.shift().resolve({ state: 'published', material: bus })
    await old
    assert.equal(view.checkingSource.value, true)
    assert.equal(routes.length, 0)
    reads.shift().resolve({ state: 'withdrawn' })
    await latest
    assert.equal(view.checkingSource.value, false)
    assert.match(view.navigationError.value, /撤回/)
  }
})

test('整理通知后返回问答保留当前对话及草稿，通知原文不混入追问', async (context) => {
  globalThis.uni = { getStorageSync: () => '', setStorageSync() {} }
  globalThis.__campusTestMaterialsRepository = {
    mode: 'local',
    listPublished: async () => ({ items: [bus], hasMore: false }),
  }
  setActivePinia(createPinia())
  const { view } = component(AssistantPage, context)
  await view.ask(question)
  view.input.value = '车头写什么我才能上？'
  view.openNotice()
  view.noticeInput.value = undefined
  assert.equal(view.submitted.value, question)
  assert.equal(view.input.value, '车头写什么我才能上？')
  await view.ask(view.input.value)
  assert.match(view.answer.value.text, /恩平高铁站方向/)
  const notice = '合成通知'.repeat(40)
  view.input.value = notice
  await view.ask(notice)
  assert.equal(view.noticeInput.value, notice)
  assert.equal(view.input.value, '')
  assert.equal(view.submitted.value, '车头写什么我才能上？')
  assert.deepEqual(view.earlier.value.map(turn => turn.question), [question])
  view.account.generation++
  assert.equal(view.noticeInput.value, undefined)
  assert.equal(view.submitted.value, '')
  assert.deepEqual(view.earlier.value, [])
})

test('公交编号的口语写法仍精确区分线路，无编号追问继续引用前文', async () => {
  const ask = createCampusTurnAnswerer([bus])
  for (const route of ['907路', '公交907', '907公交', '９０７公交车']) {
    const q = `去恩平高铁站在哪等${route}？`
    const response = ask(q, now)
    assert.match(response.text, /三号门.*右手.*让/su, q)
    assert.deepEqual(response.sources.map(source => source.sourceId), [bus.id], q)
  }
  const first = ask(question, now)
  const previous = { question, sourceIds: [bus.id], tripContext: first.tripContext }
  const continued = ask('车头写什么我才能上？', now, previous)
  assert.match(continued.text, /恩平高铁站方向/u)
  assert.deepEqual(continued.sources.map(source => source.sourceId), [bus.id])

  for (const q of ['999公交去学校吗？', '公交999去学校吗？', '999路去学校吗？']) {
    for (const prior of [undefined, previous]) {
      const response = ask(q, now, prior)
      assert.match(response.text, /没有能确认|没有收录/u, q)
      assert.doesNotMatch(response.text, /907|让字牌|三号门/u, q)
      assert.deepEqual(response.sources, [], q)
    }
    assert.equal(await askCampusAgent(() => assert.fail('线路编号应查本机公开资料'), q, previous), undefined, q)
  }
})

test('产品卡点击使用当前手册主题路由，拒绝旧模型手册版本', async (context) => {
  const routes = []
  globalThis.uni = {
    getStorageSync: () => '',
    setStorageSync() {},
    switchTab: ({ url, complete }) => {
      routes.push(url)
      complete?.()
    },
  }
  setActivePinia(createPinia())
  const assistant = component(AssistantPage, context).view
  await assistant.ask('怎么找回以前收藏的校园帖子？')
  const link = assistant.answer.value.product
  assert.equal(link.route, '/pages/profile')
  const prior = { ...link, revision: link.revision - 1, route: '/pages/campus' }
  assert.equal(resolveAgentReply({ mode: 'product', topicId: prior.topicId, revision: prior.revision }, [], now), undefined)
  assistant.openProduct(prior)
  assert.deepEqual(routes, ['/pages/profile'])
})

function notice(id, number, startAt, deadline) {
  return {
    id,
    kind: 'affair',
    state: 'published',
    revision: 1,
    applicableTo: '学校',
    content: {
      title: '公交开通通知',
      summary: `新增${number}路公交。`,
      originalText: `新增${number}路公交，现有907路照常运营。`,
      startAt,
      deadline,
      status: 'active',
      verificationStatus: 'verified',
    },
  }
}

test('已收取的模型文本在同版本通知过期后失效，原件仍可核对', () => {
  const item = notice('timed-notice', 808, '2026-12-01', '2026-12-03')
  item.content.title = '合成事务通知'
  const reply = { mode: 'answer', text: '可以参加这期安排。', sources: [{ materialId: item.id, revision: 1 }] }
  assert.equal(resolveAgentReply(reply, [item], now)?.text, reply.text)
  const expired = new Date('2026-12-03T16:00:00Z')
  assert.equal(resolveAgentReply(reply, [item], expired), undefined)
  const archive = createCampusTurnAnswerer([item])('合成事务通知', expired)
  assert.match(archive.text, /截止时间已过/)
  assert.deepEqual(archive.sources.map(source => source.sourceId), [item.id])
})

test('新线路按有期开通声明核对，旧线路及既已开通、过期和撤回的公告不替代', async () => {
  const old = notice('opened', 807, '2026-11-21', '2026-12-12')
  const expired = notice('expired', 809, '2026-11-21', '2026-12-01')
  const future = notice('next-week', 808, '2026-12-08', '2026-12-12')
  const withdrawn = { ...future, id: 'withdrawn', state: 'withdrawn' }
  const far = notice('far', 812, '2026-12-25', '2026-12-30')
  const ask = createCampusTurnAnswerer([bus, old, future, expired, withdrawn, far])
  const result = ask('下周会开通哪条新公交？', now)
  assert.deepEqual(result.sources.map(source => source.sourceId), [future.id])
  assert.match(result.text, /808/)
  for (const q of ['下周会开通907路新公交吗？', '明天开通哪条新公交？', '12月7日开通哪条新公交？']) {
    assert.match(ask(q, now).text, /没有能确认/u, q)
    assert.deepEqual(ask(q, now).sources, [], q)
  }
  assert.deepEqual(ask('12月8日开通哪条新公交？', now).sources.map(source => source.sourceId), [future.id])
  const first = ask(question, now)
  const resultWithoutNewNotice = createCampusTurnAnswerer([bus, expired, withdrawn])('那条新线路也从三号门发车吗？', now, {
    question,
    sourceIds: first.sources.map(source => source.sourceId),
    tripContext: first.tripContext,
  })
  assert.deepEqual(resultWithoutNewNotice.sources, [])
  assert.match(resultWithoutNewNotice.text, /没有能确认/)
  assert.equal(await askCampusAgent(() => assert.fail('旧线路上文不应发给模型'), '那条新线路也从三号门发车吗？', {
    question,
    sourceIds: [bus.id],
  }), undefined)
})

test('查询或公告日期与线路开通日期分开，有歧义时先确认', async () => {
  const today = notice('open-today', 806, '2026-12-03', '2026-12-10')
  const tomorrow = notice('open-tomorrow', 808, '2026-12-04', '2026-12-10')
  const nextWednesday = notice('open-next-wednesday', 811, '2026-12-09', '2026-12-10')
  const ask = createCampusTurnAnswerer([bus, today, tomorrow, nextWednesday])
  for (const q of ['今天查一下明天新开哪条公交。', '今天发布的公交公告说哪条车明天开通？', '这周12月4号哪条公交开通？']) {
    assert.deepEqual(ask(q, now).sources.map(source => source.sourceId), [tomorrow.id], q)
  }
  assert.deepEqual(ask('今天开通哪条公交？', now).sources.map(source => source.sourceId), [today.id])
  assert.deepEqual(ask('下星期三哪条公交开通？', now).sources.map(source => source.sourceId), [nextWednesday.id])
  assert.deepEqual(ask('下星期四哪条公交开通？', now).sources, [])
  assert.deepEqual(ask('2026-12-05新增808路公交吗？', now).sources, [])
  assert.deepEqual(ask('星期六新增808路公交吗？', now).sources, [])
  for (const q of ['明天还是后天哪条公交开通？', '2月30日哪条公交开通？', '12月4日还是5日新增808路公交？']) {
    assert.match(ask(q, now).text, /请告诉我一个日期/)
    assert.deepEqual(ask(q, now).sources, [])
  }
  for (const q of ['新的907路明天几点开通？', '明天新开通的是公交907吗？']) {
    assert.match(ask(q, now).text, /没有能确认/)
    assert.deepEqual(ask(q, now).sources, [])
    assert.equal(await askCampusAgent(() => assert.fail('开通日期应用本机公开公告核对'), q), undefined)
  }
})

test('公告展示期不能替代正文开通日，取消或日期冲突都须重新核实', () => {
  const dated = notice('dated-opening', 822, '2026-12-04', '2026-12-12')
  dated.content.originalText = '12月5日开通822路公交。'
  const cancelled = notice('cancelled-opening', 823, '2026-12-04', '2026-12-12')
  cancelled.content.title = '823路公交开通计划取消'
  cancelled.content.originalText = '取消原定于12月4日开通823路公交的计划。'
  const conflicting = notice('conflicting-opening', 824, '2026-12-04', '2026-12-12')
  conflicting.content.summary = '12月4日开通824路公交。'
  conflicting.content.originalText = '12月5日开通824路公交。'
  const ask = createCampusTurnAnswerer([bus, dated, cancelled, conflicting])
  assert.deepEqual(ask('明天开通哪条公交？', now).sources, [])
  assert.deepEqual(ask('12月5日开通822路公交吗？', now).sources.map(source => source.sourceId), [dated.id])
  for (const q of ['12月4日开通823路公交吗？', '12月5日开通824路公交吗？'])
    assert.deepEqual(ask(q, now).sources, [], q)
})

test('他人的课程记录留在本机，公开课程资料仍能从目录查找', async () => {
  const ask = createCampusTurnAnswerer([bus])
  for (const q of ['先看同桌的课程', '我想看看别人的选课结果']) {
    const answer = ask(q, now)
    assert.match(answer.text, /仅限本人/)
    assert.deepEqual(answer.sources, [])
    assert.equal(await askCampusAgent(() => assert.fail('他人学业记录不得送模型'), q), undefined)
  }
  assert.equal(localOnlyQuestion('哪里能看同学的课程笔记？'), false)
  assert.ok(ask('请问高数有哪些复习资料？', now).sources.some(source => source.type === 'course-resource'))
})

test('比赛问答分别核对北京时间、材料、赛场与报名入口，缺项直接说明', () => {
  const item = {
    id: 'synthetic-starbridge',
    kind: 'affair',
    state: 'published',
    revision: 1,
    applicableTo: '测试学生',
    content: {
      title: '合成星桥数字挑战赛',
      aliases: ['星桥挑战赛'],
      category: 'competition',
      verificationStatus: 'verified',
      summary: '比赛面向在校大学生。决赛在合成科技楼B201。',
      publisher: '合成赛事组委会',
      location: '合成科技楼B201',
      startAt: '2026-12-01',
      deadline: '2026-12-18T10:00:00Z',
      materials: ['一页项目说明', '团队名单'],
      requirements: ['每队2至4人'],
      process: ['登录赛事官网填写报名表', '上传项目说明及团队名单'],
      sourceUrl: 'https://example.invalid/notice',
    },
  }
  const ask = createCampusTurnAnswerer([item])
  const first = '星桥挑战赛报名截止什么时候？'
  const rounds = [
    [first, /2026年12月18日 18:00/, /T10:00/],
    ['星桥挑战赛报名要提交什么？', /一页项目说明\n团队名单/, /截止/],
    ['星桥挑战赛现场在哪里？', /合成科技楼B201/, /官网/],
    ['星桥挑战赛的报名入口在哪？', /登录赛事官网填写报名表/, /B201|example\.invalid/],
    ['星桥挑战赛怎么报名？', /登录赛事官网填写报名表\n上传项目说明及团队名单/, /截止/],
    ['星桥挑战赛报名费多少？', /没有写明收费金额/, /截止|免费/],
    ['星桥这比赛要几人一队？', /每队2至4人/, /截止/],
    ['星桥挑战赛谁发布的？', /合成赛事组委会/, /截止/],
  ]
  for (const [question, expected, wrong] of rounds) {
    const result = ask(question, now)
    assert.match(result.text, expected, question)
    assert.doesNotMatch(result.text, wrong, question)
    assert.deepEqual(result.sources.map(source => searchResultDestination(source)?.url), ['/pages/student-affairs/detail?id=synthetic-starbridge'])
  }
  const previous = { question: first, sourceIds: [item.id] }
  assert.match(ask('那奖金呢？', now, previous).text, /没有写明奖金金额/)
  assert.match(ask('那在哪办？', now, previous).text, /合成科技楼B201/)
  const other = ask('那蓝羽挑战赛奖金呢？', now, previous)
  assert.deepEqual(other.sources, [])
  assert.doesNotMatch(other.text, /星桥|B201/)
  const noEntry = createCampusTurnAnswerer([{ ...item, content: { ...item.content, process: [] } }])('星桥挑战赛的报名入口在哪？', now)
  assert.match(noEntry.text, /没有写明报名入口/)
  assert.doesNotMatch(noEntry.text, /B201|example\.invalid/)
  const past = { ...item, id: 'previous-starbridge', content: { ...item.content, title: `上届${item.content.title}`, startAt: '2026-11-01', deadline: '2026-11-30' } }
  const edition = createCampusTurnAnswerer([item, past])('上届合成星桥数字挑战赛还能报名吗？', now)
  assert.deepEqual(edition.sources.map(source => source.sourceId), [past.id])
  assert.match(edition.text, /截止时间已过/)
  const pastAlias = { ...past, content: { ...past.content, aliases: ['上届星桥挑战赛'] } }
  const current = createCampusTurnAnswerer([item, pastAlias])('星桥挑战赛还能报名吗？', now)
  assert.deepEqual(current.sources.map(source => source.sourceId), [item.id])
  assert.doesNotMatch(current.text, /截止时间已过/)
  const withdrawn = createCampusTurnAnswerer([{ ...item, state: 'withdrawn' }])('那奖金呢？', now, previous)
  assert.match(withdrawn.text, /已无法核对/)
  assert.deepEqual(withdrawn.sources, [])
})

test('未收录的办事与学习资料不拿产品手册代答，明确问功能仍能到入口', () => {
  const ask = createCampusTurnAnswerer([bus])
  for (const q of ['蓝玻璃海岛探访许可证去哪里办？', '有量子版羊皮纸芯片设计课程的复习资料吗？']) {
    const result = ask(q, now)
    assert.match(result.text, /还没有找到/)
    assert.deepEqual(result.sources, [])
    assert.equal(result.product, undefined)
  }
  assert.equal(ask('我该怎么做私密资料纠错？', now).product?.topicId, 'material-feedback')
  assert.equal(ask('想翻翻之前星标过的校园帖子', now).product?.topicId, 'my-favorites')
})
