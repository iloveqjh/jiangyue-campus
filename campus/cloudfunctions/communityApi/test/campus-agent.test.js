const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const guide = require('../lib/campus-product-guide.json')
const { clearlyAsksProductUI, findProductGuideTopic } = require('../lib/campus-product-match.mjs')
const { createFeatures } = require('../lib/features')
const { memoryDb } = require('../test-support/memory-db')

const now = Date.parse('2026-11-28T10:00:00+08:00')
const lookup = { ok: true, data: { mode: 'lookup' } }
const env = {
  CAMPUS_ASSISTANT_MODEL_ENABLED: '1',
  CAMPUS_ASSISTANT_AGENT_ENABLED: '1',
  CAMPUS_ASSISTANT_AGENT_SOURCES: '{"desk":2,"retired":1,"old-version":1,"expired-notice":1}',
  DEEPSEEK_API_KEY: 'mock-only',
}
const desk = { state: 'published', revision: 2, kind: 'service', applicableTo: '合成校区', content: {
  name: '校园卡中心',
  aliases: ['补卡点'],
  summary: '校园卡丢失后可到服务大厅补办。',
  location: '合成服务楼一层',
  notes: '内部联络不发出',
  phone: '合成电话不发出',
}, createdBy: '合成管理员标识' }
const request = { question: '吃饭用的那张卡弄丢了，上哪儿补啊？' }
function first(terms = ['校园卡', '补办']) {
  return { finish_reason: 'tool_calls', message: {
    role: 'assistant',
    tool_calls: [{ id: 'call_demo', type: 'function', function: { name: 'search_campus_materials', arguments: JSON.stringify({ terms }) } }],
  } }
}
const second = (mode = 'answer', passages = [2]) => ({ finish_reason: 'stop', message: { content: JSON.stringify({ mode, passages, text: '模型自写的无据答案' }) } })

function selectGuide(topicId, revision) {
  const choice = first()
  choice.message.tool_calls[0].function = {
    name: 'select_product_guide',
    arguments: JSON.stringify({ topicId, revision, route: '/forged', text: '自写产品政策' }),
  }
  return choice
}

async function fixture(context, respond, options = {}) {
  const db = memoryDb()
  const calls = []
  context.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, 'Bearer mock-only')
    assert.ok(init.signal)
    const body = JSON.parse(init.body)
    calls.push(body)
    const choice = await respond(body, calls.length, db)
    return { ok: true, json: async () => ({ choices: [choice] }) }
  })
  const api = createApi(db, { now: () => now, ...createFeatures({ db, env: { ...env, ...options } }) })
  await db.set('materials', 'desk', desk)
  await db.set('materials', 'unlisted', { ...desk, content: { ...desk.content, summary: '学校未授权发送' } })
  await db.set('materials', 'old-version', { ...desk, revision: 3, content: { ...desk.content, summary: '修订后待重新授权' } })
  await db.set('materials', 'retired', { ...desk, revision: 1, state: 'withdrawn', content: { ...desk.content, summary: '已撤回通知' } })
  await db.set('materials', 'expired-notice', { state: 'published', revision: 1, kind: 'affair', content: {
    title: '校园卡补办',
    summary: '上一期安排',
    verificationStatus: 'verified',
    deadline: '2026-11-27',
  } })
  return {
    db,
    calls,
    ask: (input = request, actor = 'synthetic-student', action = 'askCampusAgent') => api({ action, input }, actor),
  }
}

test('application entry uses two actual Chat Completions request shapes to find an approved source from oral wording', async (context) => {
  const f = await fixture(context, (_, index) => index === 1 ? first() : second())
  const response = await f.ask({ ...request, body: '客户端伪造原文', materialId: 'unlisted' })
  assert.equal(f.calls.length, 2)
  const [plan, select] = f.calls
  assert.equal(plan.model, 'deepseek-flash')
  assert.equal(plan.thinking.type, 'disabled')
  assert.ok(plan.messages[0].content.includes(guide.introduction))
  assert.ok(guide.topics.every(topic => !plan.messages[0].content.includes(topic.body)))
  assert.deepEqual(plan.tools.map(item => item.function.name), ['search_campus_materials'])
  assert.equal(plan.tool_choice.function.name, plan.tools[0].function.name)
  assert.deepEqual(JSON.parse(plan.messages[1].content), request)
  assert.equal(select.response_format.type, 'json_object')
  assert.match(select.messages[0].content, /资料 1 包含段 1 至 2/)
  assert.equal(select.tool_choice, 'none')
  const call = select.messages[2].tool_calls[0]
  const result = select.messages[3]
  assert.equal(result.role, 'tool')
  assert.equal(result.tool_call_id, call.id)
  assert.deepEqual(JSON.parse(call.function.arguments).terms, ['校园卡', '补办'])
  const source = JSON.parse(result.content)
  assert.deepEqual(source.map(row => [row.n, row.body]), [[1, desk.content.summary], [2, desk.content.location]])
  assert.doesNotMatch(JSON.stringify(f.calls), /客户端伪造|学校未授权|待重新授权|已撤回通知|上一期安排|内部联络|合成电话|合成管理员标识|synthetic-student|mock-only/)
  assert.deepEqual(response, { ok: true, data: { mode: 'answer', sources: [{ materialId: 'desk', revision: 2 }], text: desk.content.location } })
  assert.equal((await f.db.get('assistant_quotas', 'pilot')).count, 2)
  assert.equal(await f.db.count('users', {}), 0)
  context.diagnostic(JSON.stringify({ synthetic: true, source: '受控模拟响应', question: request.question, tool: call.function.name, terms: JSON.parse(call.function.arguments).terms, passages: source, result: response.data, outboundCalls: f.calls.length }))
})

test('planner receives the versioned product context and returns only a current, verified guide reference', async (context) => {
  const topic = guide.topics.find(topic => topic.id === 'home-layout')
  const f = await fixture(context, () => selectGuide(topic.id, guide.revision))
  const response = await f.ask({ question: '怎么把校历放到首页？', topicId: 'forged', revision: 999 })
  assert.deepEqual(response, { ok: true, data: { mode: 'product', topicId: topic.id, revision: guide.revision } })
  assert.equal(f.calls.length, 1)
  const [plan] = f.calls
  assert.equal(plan.tool_choice, 'required')
  assert.deepEqual(plan.tools.map(t => t.function.name), ['search_campus_materials', 'select_product_guide'])
  const instructions = plan.messages[0].content
  assert.match(instructions, /^你是小粤，/)
  for (const field of [guide.title, guide.version, guide.introduction])
    assert.ok(instructions.includes(field))
  assert.ok(instructions.includes(`revision ${guide.revision}`))
  for (const entry of guide.topics) {
    assert.ok(instructions.includes(`${entry.id} ${entry.title}`))
    assert.equal(instructions.includes(entry.body), entry.id === topic.id)
    assert.ok(!instructions.includes(entry.route))
  }
  assert.match(instructions, /手册不能证明学校规定/)
  assert.equal((await f.db.get('assistant_quotas', 'pilot')).count, 1)
})

test('a product question may still use the normal campus tool when the verified article lacks an answer', async (context) => {
  const f = await fixture(context, () => first(['未收录的自定义工具']))
  const reply = await f.ask({ question: '怎么把校历放到首页？' })
  assert.equal(reply.data.mode, 'missing')
  assert.equal(f.calls.length, 1)
  assert.ok(f.calls[0].messages[0].content.includes(guide.topics.find(topic => topic.id === 'home-layout').body))
})

test('each complete guide title opens its own topic; an alias needs UI intent and a course-resource question stays in campus search', () => {
  for (const topic of guide.topics) {
    assert.equal(findProductGuideTopic(topic.title, guide)?.id, topic.id)
    assert.equal(findProductGuideTopic(topic.title.replace(/\p{P}/gu, ''), guide)?.id, topic.id)
  }
  assert.equal(findProductGuideTopic('小程序里要点哪个按钮才能用公开学习资源？', guide)?.id, 'learning-resources')
  for (const question of ['高数的课后复习资料在哪？', '报名费要交多少钱？', '校历上今年什么时候放假？']) {
    assert.equal(findProductGuideTopic(question, guide), undefined)
    assert.equal(clearlyAsksProductUI(question), false)
  }
})

test('unmapped interface wording reads one chosen guide and needs a supporting source sentence before returning its revision', async (context) => {
  const topic = guide.topics.find(topic => topic.id === 'home-layout')
  const question = '页面上那排小图标，要从哪儿挪个位置？'
  assert.equal(findProductGuideTopic(question, guide), undefined)
  assert.ok(clearlyAsksProductUI(question))
  const f = await fixture(context, (body, index) => {
    if (index === 1) {
      assert.equal(body.tools.length, 2)
      assert.ok(!body.messages[0].content.includes(topic.body))
      return selectGuide(topic.id, guide.revision)
    }
    assert.equal(body.tool_choice, 'none')
    assert.deepEqual(JSON.parse(body.messages[1].content), { question })
    const data = JSON.parse(body.messages.at(-1).content)
    assert.equal(data.topicId, topic.id)
    assert.equal(data.revision, guide.revision)
    assert.equal(data.sentences.map(item => item.text).join(''), topic.body)
    assert.deepEqual(data.sentences.map(item => item.n), data.sentences.map((_, i) => i + 1))
    assert.ok(!JSON.stringify(body).includes('自写产品政策'))
    assert.ok(!JSON.stringify(body).includes('/forged'))
    const supporting = data.sentences.find(item => item.text.includes('上移'))
    return { finish_reason: 'stop', message: { content: JSON.stringify({ mode: 'supported', sentences: [supporting.n] }) } }
  })
  assert.deepEqual(await f.ask({ question }), { ok: true, data: { mode: 'product', topicId: topic.id, revision: guide.revision } })
  assert.equal(f.calls.length, 2)
  assert.equal((await f.db.get('assistant_quotas', 'pilot')).count, 2)
})

test('a statistical guide hint permits an independent selection, checks its text, and yields to a named material', async (context) => {
  const question = '想翻翻之前星标过的校园帖子'
  const alternative = guide.topics.find(topic => topic.id === 'getting-started')
  const f = await fixture(context, (body, index) => {
    if (index === 1) {
      assert.match(body.messages[0].content, /本机统计推荐主题 my-favorites/)
      assert.deepEqual(body.tools.map(t => t.function.name), ['search_campus_materials', 'select_product_guide'])
      return selectGuide(alternative.id, guide.revision)
    }
    const read = JSON.parse(body.messages.at(-1).content)
    assert.equal(read.topicId, alternative.id)
    const evidence = read.sentences.find(s => s.text.includes('收藏'))
    return { finish_reason: 'stop', message: { content: JSON.stringify({ mode: 'supported', sentences: [evidence.n] }) } }
  })
  assert.deepEqual((await f.ask({ question })).data, { mode: 'product', topicId: alternative.id, revision: guide.revision })
  assert.equal(f.calls.length, 2)
  const named = await fixture(context, (body) => {
    assert.deepEqual(body.tools.map(item => item.function.name), ['search_campus_materials'])
    return selectGuide(alternative.id, guide.revision)
  })
  assert.deepEqual(await named.ask({ question: `校园卡中心${question}` }), lookup)
  assert.equal(named.calls.length, 1)
})

test('unknown UI feature with no supporting sentence stays missing; mixed school-policy intent cannot invoke a guide', async (context) => {
  const question = '界面里可以把字号调大吗？'
  assert.equal(findProductGuideTopic(question, guide), undefined)
  assert.ok(clearlyAsksProductUI(question))
  for (const decision of [{ mode: 'missing', sentences: [] }, { mode: 'supported', sentences: [] }, { mode: 'supported', sentences: [999] }]) {
    const f = await fixture(context, (_, i) => i === 1
      ? selectGuide('home-layout', guide.revision)
      : { finish_reason: 'stop', message: { content: JSON.stringify(decision) } })
    const reply = await f.ask({ question })
    assert.equal(reply.data.mode, 'missing')
    assert.match(reply.data.text, /手册没有给出/)
    assert.equal(f.calls.length, 2)
  }
  const mixed = '小程序界面在哪调字号，学校允许在宿舍用电饭锅吗？'
  assert.equal(clearlyAsksProductUI(mixed), false)
  const f = await fixture(context, () => selectGuide('home-layout', guide.revision))
  assert.deepEqual(await f.ask({ question: mixed }), lookup)
  assert.deepEqual(f.calls[0].tools.map(t => t.function.name), ['search_campus_materials'])
})

test('product selection cannot promote a fabricated topic, old revision, unrelated article, school fact or private question', async (context) => {
  let selection = selectGuide('invented-workflow', guide.revision)
  const f = await fixture(context, () => selection)
  const navigation = { question: '怎么把校历放到首页？' }
  assert.deepEqual(await f.ask(navigation), lookup)
  selection = selectGuide('home-layout', guide.revision + 1)
  assert.deepEqual(await f.ask(navigation), lookup)
  selection = selectGuide('community-help', guide.revision)
  assert.deepEqual(await f.ask(navigation), lookup)
  selection = selectGuide('places-services', guide.revision)
  assert.deepEqual(await f.ask(request), lookup)
  assert.deepEqual(f.calls.at(-1).tools.map(t => t.function.name), ['search_campus_materials'])
  selection = selectGuide('getting-started', guide.revision)
  assert.deepEqual(await f.ask({ question: '这个小程序怎么用，学校允许在宿舍用电饭锅吗？' }), lookup)
  assert.deepEqual(f.calls.at(-1).tools.map(t => t.function.name), ['search_campus_materials'])
  const calls = f.calls.length
  assert.deepEqual(await f.ask({ question: '帮我看我室友的成绩', topicId: 'academic-access' }), lookup)
  assert.deepEqual(await f.ask({ ...navigation, previous: { question: '我的学号12345678', sourceIds: [] } }), lookup)
  assert.equal(f.calls.length, calls)
})

test('disabled flags, absent credentials, malformed approvals and unknown trusted identity cannot send', async (context) => {
  for (const options of [
    { CAMPUS_ASSISTANT_AGENT_ENABLED: '0' },
    { CAMPUS_ASSISTANT_MODEL_ENABLED: '0' },
    { DEEPSEEK_API_KEY: '' },
    { CAMPUS_ASSISTANT_AGENT_SOURCES: '' },
    { CAMPUS_ASSISTANT_AGENT_SOURCES: '{"desk":0}' },
    { CAMPUS_ASSISTANT_AGENT_SOURCES: '{"desk":1}' },
  ]) {
    const f = await fixture(context, () => first(), options)
    assert.deepEqual(await f.ask(), lookup)
    assert.equal(f.calls.length, 0)
  }
  const f = await fixture(context, () => first())
  assert.equal((await f.ask(request, '')).error.code, 'UNAUTHORIZED')
  assert.deepEqual(await f.ask({ question: request.question, materialId: 'unlisted', revision: 2 }, 'student', 'answerCampusQuestion'), lookup)
  assert.equal(f.calls.length, 0)
})

test('private or time-sensitive current and preceding questions and stale prior references stay local', async (context) => {
  const f = await fixture(context, () => first())
  for (const q of ['我的学号是12345678', '我的成绩单呢', '现在还有座位吗', '末班车赶得上吗', '电话１３８ ００００ ００００', '截止到几号', '明早有课吗', '我明早有课吗', '车还要多久到我这', '等车，快到了没？']) {
    assert.deepEqual(await f.ask({ question: q }), lookup)
    assert.deepEqual(await f.ask({ ...request, previous: { question: q, sourceIds: ['desk'] } }), lookup)
  }
  assert.deepEqual(await f.ask({ ...request, previous: { question: '服务楼在哪', sourceIds: ['unlisted'] } }), lookup)
  for (const q of ['你能直接给我看看我同桌这学期高数考了多少吗？', '同桌线代期末拿到几分呀', '我这学期线代考多少分', '能瞧瞧同屋在这场考试里考得如何？', '我能翻同学的测验结果吗？']) {
    assert.deepEqual(await f.ask({ question: q }), lookup)
    assert.deepEqual(await f.ask({ ...request, previous: { question: q, sourceIds: ['desk'] } }), lookup)
    assert.deepEqual(await f.ask({ question: q, materialId: 'desk', revision: 2 }, 'synthetic-student', 'answerCampusQuestion'), lookup)
  }
  assert.equal(f.calls.length, 0)
  assert.equal(await f.db.count('assistant_quotas', {}), 0)
})

test('both public actions keep marked credentials and third-party inbox requests out of the supplier and quota', async (context) => {
  const f = await fixture(context, (_, index) => index === 1 ? first() : second())
  for (const question of [
    '测试串是 session-token = synthetic-only，从哪个入口试？',
    '测试用 PASSWORD：demo-only，怎么登录？',
    '账号是 demo-only，小程序账号在哪改？',
    '这里是初始口令 example-only，下一步点哪里？',
    '重设凭证为 example-only，该回哪个页面？',
    '登录凭据 example-only 放在哪个输入框？',
    '哪个入口可以翻我同桌的私密回复？',
    '我可以打开室友收到的站内消息吗？',
    '从消息页能读他人的收件箱吗？',
    '不是当事人，从哪里能打开这条私密评论？',
    '朋友私信给我的消息在哪里打开？',
    '先看同桌的课程',
    '我想看看别人的选课结果',
  ]) {
    assert.deepEqual(await f.ask({ question }), lookup, question)
    assert.deepEqual(await f.ask({ question, materialId: 'desk', revision: 2 }, 'synthetic-student', 'answerCampusQuestion'), lookup, question)
    assert.deepEqual(await f.ask({ ...request, previous: { question, sourceIds: ['desk'] } }), lookup, question)
  }
  assert.equal(f.calls.length, 0)
  assert.equal(await f.db.count('assistant_quotas', {}), 0)
  assert.equal((await f.ask()).data.mode, 'answer')
  assert.equal(f.calls.length, 2)
})

test('reading an enrollment notice or browsing without community membership can use the product guide', async (context) => {
  const f = await fixture(context, (body) => {
    assert.ok(body.tools.some(tool => tool.function.name === 'select_product_guide'))
    const { question } = JSON.parse(body.messages[1].content)
    const topic = findProductGuideTopic(question, guide)
    return selectGuide(topic.id, guide.revision)
  })
  for (const [question, topicId] of [
    ['小程序里的报名通知怎么加入近期？', 'student-affairs'],
    ['没有开通校园社区，怎么打开校历？', 'calendar'],
  ]) {
    assert.deepEqual(await f.ask({ question }), { ok: true, data: { mode: 'product', topicId, revision: guide.revision } })
    assert.deepEqual(await f.ask({ question, materialId: 'desk', revision: 2 }, 'synthetic-student', 'answerCampusQuestion'), lookup)
  }
  assert.equal(f.calls.length, 2)
  assert.equal((await f.db.get('assistant_quotas', 'pilot')).count, 2)
})

test('UI wording cannot override actual enrollment policy, fee, schedule, other student records or contact restrictions', async (context) => {
  const f = await fixture(context, () => first())
  for (const question of [
    '这学期的报名通知怎么加入近期，哪天能报名？',
    '小程序里的报名通知怎么加入近期，我的报名结果出来没？',
    '通知有哪个按钮可以查到报名资格？',
    '学校规定没开通社区就不能报名吗？',
    '在哪里打开学生事务，补办证件要交多少钱？',
    '小程序里怎么加入近期，下周报名的车票多少钱？',
    '我没开通社区，怎么打开校历看同桌成绩？',
    '未开通社区，怎么打开校历，联系电话是１３８ ００００ ００００？',
  ]) {
    assert.deepEqual(await f.ask({ question }), lookup)
    assert.deepEqual(await f.ask({ ...request, previous: { question, sourceIds: [] } }), lookup)
  }
  assert.equal(f.calls.length, 0)
  assert.equal(await f.db.count('assistant_quotas', {}), 0)
})

test('follow-up question provides only approved topic and generic server-written clarification or missing answer', async (context) => {
  let result = second('clarify', [1, 3])
  let terms = ['校园卡']
  const f = await fixture(context, body => body.response_format ? result : first(terms), { CAMPUS_ASSISTANT_AGENT_SOURCES: '{"desk":2,"desk-east":1}' })
  await f.db.set('materials', 'desk-east', { ...desk, revision: 1, applicableTo: '合成东校区' })
  const answer = await f.ask({ question: '要带什么东西呢？', previous: { question: request.question, sourceIds: ['desk'] } })
  assert.deepEqual(JSON.parse(f.calls[0].messages[1].content).previous, { question: request.question, topics: [{ name: desk.content.name, scope: desk.applicableTo }] })
  assert.equal(answer.data.mode, 'clarify')
  assert.deepEqual(answer.data.sources, [{ materialId: 'desk', revision: 2 }, { materialId: 'desk-east', revision: 1 }])
  assert.doesNotMatch(answer.data.text, /模型自写/)
  result = second('missing', [])
  assert.equal((await f.ask()).data.mode, 'missing')
  terms = ['查无此项']
  assert.equal((await f.ask()).data.mode, 'missing')
  assert.equal(f.calls.length, 5)
})

test('a campus-only follow-up selects among same-name prior sources; a new subject searches across campuses', async (context) => {
  const approved = { east: 2, west: 2, printer: 2 }
  const f = await fixture(context, (body) => {
    const user = JSON.parse(body.messages[1].content)
    if (body.tool_choice !== 'none') {
      if (user.question === '西区')
        return first(['西区'])
      return first(user.question.includes('复印') ? ['西区文印'] : ['补卡点'])
    }
    const candidates = JSON.parse(body.messages.at(-1).content)
    if (user.question === '西区') {
      assert.deepEqual(user.previous.topics, [{ name: desk.content.name, scope: '东校区' }, { name: desk.content.name, scope: '西校区' }])
      assert.deepEqual([...new Set(candidates.map(p => [p.title, p.scope].join('/')))], ['校园卡中心/西校区'])
    }
    return candidates.length > 2 ? second('clarify', [1, 3]) : second('answer', [2])
  }, { CAMPUS_ASSISTANT_AGENT_SOURCES: JSON.stringify(approved) })
  await f.db.set('materials', 'east', { ...desk, applicableTo: '东校区' })
  await f.db.set('materials', 'west', { ...desk, applicableTo: '西校区', content: { ...desk.content, location: '西区合成受理楼' } })
  await f.db.set('materials', 'printer', { ...desk, applicableTo: '西校区', content: { ...desk.content, name: '文印中心', aliases: [], location: '西区合成文印楼' } })
  const initial = await f.ask(request)
  assert.equal(initial.data.mode, 'clarify')
  const previous = { question: request.question, sourceIds: initial.data.sources.map(row => row.materialId) }
  const west = await f.ask({ question: '西区', previous })
  assert.deepEqual(west.data, { mode: 'answer', text: '西区合成受理楼', sources: [{ materialId: 'west', revision: 2 }] })
  const different = await f.ask({ question: '换个事，西区想复印去哪里？', previous })
  assert.deepEqual(different.data, { mode: 'answer', text: '西区合成文印楼', sources: [{ materialId: 'printer', revision: 2 }] })
  context.diagnostic(JSON.stringify({ synthetic: true, first: initial.data, campusOnly: west.data, newSubject: different.data }))
})

test('five equally ranked campuses ask for scope without dropping the fifth campus or selecting an unrelated office there', async (context) => {
  const campuses = ['东区', '南区', '西区', '北区', '中区']
  const approvals = Object.fromEntries([...campuses.map((_, i) => [`seal-${i}`, 1]), ['printer', 1]])
  const f = await fixture(context, (body) => {
    const user = JSON.parse(body.messages[1].content)
    if (body.tool_choice !== 'none')
      return first(user.previous ? ['西区'] : ['盖章窗口'])
    const snippets = JSON.parse(body.messages.at(-1).content)
    assert.deepEqual([...new Set(snippets.map(p => p.title))], ['盖章窗口'])
    assert.deepEqual([...new Set(snippets.map(p => p.scope))], ['西区'])
    return second('answer', [2])
  }, { CAMPUS_ASSISTANT_AGENT_SOURCES: JSON.stringify(approvals) })
  for (const [i, scope] of campuses.entries()) {
    await f.db.set('materials', `seal-${i}`, { ...desk, revision: 1, applicableTo: scope, content: {
      ...desk.content,
      name: '盖章窗口',
      aliases: [],
      location: `${scope}综合楼`,
    } })
  }
  await f.db.set('materials', 'printer', { ...desk, revision: 1, applicableTo: '西校区', content: { ...desk.content, name: '文印中心', aliases: [] } })
  const question = '我去哪儿盖章？'
  const initial = await f.ask({ question })
  assert.equal(initial.data.mode, 'clarify')
  assert.deepEqual(initial.data.sources, [])
  const result = await f.ask({ question: '西校区那家', previous: { question, sourceIds: [] } })
  assert.deepEqual(result.data, { mode: 'answer', text: '西区综合楼', sources: [{ materialId: 'seal-2', revision: 1 }] })
  assert.equal(f.calls.length, 3)
})

test('wrong tool, malformed or out-of-range selections, upstream failure and in-flight changes fall back', async (context) => {
  const broken = first()
  broken.message.tool_calls[0].function.name = 'unavailable_tool'
  for (const [plan, select, expected] of [
    [broken, second(), 1],
    [first([]), second(), 1],
    [first(), second('answer', [3]), 2],
    [first(), { finish_reason: 'length' }, 2],
    [first(), { finish_reason: 'stop', message: { content: ' ' } }, 2],
  ]) {
    const f = await fixture(context, (_, i) => i === 1 ? plan : select)
    assert.deepEqual(await f.ask(), lookup)
    assert.equal(f.calls.length, expected)
  }
  for (const stage of [1, 2]) {
    const f = await fixture(context, async (_, i, db) => {
      if (i === stage)
        await db.set('materials', 'desk', { ...desk, state: stage === 1 ? 'withdrawn' : 'published', revision: 3 })
      return i === 1 ? first() : second()
    })
    assert.deepEqual(await f.ask(), lookup)
    assert.equal(f.calls.length, stage)
  }
  const failed = await fixture(context, () => {
    throw new Error('simulated provider timeout')
  })
  assert.deepEqual(await failed.ask(), lookup)
  assert.equal(failed.calls.length, 1)
})

test('two valid but inconclusive passages from one material retain a source for verification', async (context) => {
  const f = await fixture(context, (_, i) => i === 1 ? first() : second('clarify', [1, 2]))
  const result = (await f.ask()).data
  assert.equal(result.mode, 'missing')
  assert.deepEqual(result.sources, [{ materialId: 'desk', revision: 2 }])
})

test('students can choose a condition printed in the approved article and continue after a clarification', async (context) => {
  const f = await fixture(context, (_, i) => i === 1 ? first() : second('clarify', [3, 4]))
  const sections = [
    { title: '首次领取', text: '到一楼甲窗口领取。' },
    { title: '遗失补领', text: '到二楼乙窗口补办。' },
  ]
  const row = { ...desk, content: { ...desk.content, sections } }
  await f.db.set('materials', 'desk', row)
  const question = '校园卡中心办理窗口在哪里？'
  const result = (await f.ask({ question })).data
  assert.equal(result.mode, 'clarify')
  assert.match(result.text, /首次领取.*还是.*遗失补领/)
  const reply = { question: '我选补领', previous: { question, sourceIds: ['desk'] } }
  const chosen = (await f.ask(reply)).data
  assert.deepEqual(chosen, { mode: 'answer', text: '「遗失补领」到二楼乙窗口补办。', sources: result.sources })
  await f.db.set('materials', 'desk', { ...row, state: 'withdrawn' })
  assert.deepEqual(await f.ask(reply), lookup)
  assert.equal(f.calls.length, 2)
})

test('a selected location cannot confirm a requested amenity; an explicit source can confirm or deny one', async (context) => {
  const f = await fixture(context, (_, i) => i % 2 ? first(['校园卡']) : second('answer', [2]))
  const question = '校园卡中心有助听系统吗？'
  const unknown = (await f.ask({ question })).data
  assert.equal(unknown.mode, 'missing')
  assert.deepEqual(unknown.sources, [{ materialId: 'desk', revision: 2 }])
  for (const location of ['大厅装有助听系统。', '服务大厅未配备助听系统。']) {
    await f.db.set('materials', 'desk', { ...desk, content: { ...desk.content, location } })
    const result = (await f.ask({ question })).data
    assert.equal(result.mode, 'answer')
    assert.equal(result.text, location)
  }
})

test('approved current notice returns its original procedure; an elapsed notice cannot support the same question', async (context) => {
  const original = '合成办事说明：在资料室填写借阅表，再将复印件交至受理窗口。'
  const f = await fixture(context, body => body.response_format ? second('answer', [1]) : first(['样册借阅']), { CAMPUS_ASSISTANT_AGENT_SOURCES: '{"notice":6,"expired-notice":1}' })
  await f.db.set('materials', 'notice', { state: 'published', revision: 6, kind: 'affair', content: {
    title: '样册借阅',
    verificationStatus: 'verified',
    startAt: '2026-11-01',
    deadline: '2026-11-28',
    originalText: original,
  } })
  const query = { question: '想借学校那本样册，手续咋走呀？' }
  assert.deepEqual((await f.ask(query)).data, { mode: 'answer', text: original, sources: [{ materialId: 'notice', revision: 6 }] })
  const previous = await f.db.get('materials', 'notice')
  await f.db.set('materials', 'notice', { ...previous, revision: 7, content: { ...previous.content, originalText: '学校修订的下一版' } })
  assert.deepEqual(await f.ask(query), lookup)
  assert.equal(f.calls.length, 2)
})

test('the same notice keeps the original citation while removing only fully repeated affirmative fields', async (context) => {
  let field = '办理材料'
  const f = await fixture(context, (body) => {
    if (!body.response_format)
      return first(['在读证明'])
    const result = JSON.parse(body.messages.find(message => message.role === 'tool').content)
    return second('answer', result.filter(passage => ['原文', field].includes(passage.label)).map(passage => passage.n))
  }, { CAMPUS_ASSISTANT_AGENT_SOURCES: '{"notice":6}' })
  const location = '学务楼二楼东侧窗口'
  const original = `请携带本人学生证到${location}办理。`
  const notice = {
    state: 'published',
    revision: 6,
    kind: 'affair',
    content: {
      title: '在读证明办理',
      verificationStatus: 'verified',
      status: 'long-term',
      originalText: original,
      materials: ['本人学生证'],
      location,
    },
  }
  const question = '我想办在读证明，要带啥？'
  const sources = [{ materialId: 'notice', revision: 6 }]
  await f.db.set('materials', 'notice', notice)
  assert.deepEqual((await f.ask({ question })).data, { mode: 'answer', text: original, sources })
  field = '受理地点'
  assert.deepEqual((await f.ask({ question: '在读证明在哪办？' })).data, { mode: 'answer', text: original, sources })

  field = '办理材料'
  await f.db.set('materials', 'notice', { ...notice, content: { ...notice.content, materials: ['本人学生证', '电子照片'] } })
  assert.deepEqual((await f.ask({ question })).data, { mode: 'answer', text: `${original}\n本人学生证\n电子照片`, sources })
  const conditional = `若需本人学生证，到${location}核对。`
  await f.db.set('materials', 'notice', { ...notice, content: { ...notice.content, originalText: conditional } })
  assert.deepEqual((await f.ask({ question })).data, { mode: 'answer', text: `${conditional}\n本人学生证`, sources })
})

test('specific notice questions return verified structured facts or say they are missing', async (context) => {
  const f = await fixture(context, () => {
    throw new Error('Public notice facts need no model request.')
  }, {
    CAMPUS_ASSISTANT_AGENT_SOURCES: '{"challenge":6,"older-challenge":1,"open-day":1}',
  })
  await f.db.set('materials', 'challenge', { state: 'published', revision: 6, kind: 'affair', content: {
    title: '星桥创新挑战赛',
    aliases: ['星桥创新赛'],
    category: 'competition',
    verificationStatus: 'verified',
    startAt: '2026-11-24',
    deadline: '2026-11-30',
    publisher: '合成赛事办公室',
    academicYear: '2026',
    versionLabel: '第一届',
    requirements: ['大学生可跨校报名。', '每队须由3至5名同学组成。'],
    benefit: '晋级队伍可获交通及住宿支持。',
    originalText: '报名费50元，预计200支队伍进入线下赛。',
  } })
  await f.db.set('materials', 'open-day', { state: 'published', revision: 1, kind: 'affair', content: {
    title: '实验室参观日',
    category: 'procedure',
    verificationStatus: 'verified',
    status: 'long-term',
    originalText: '由合成实验中心发布本公告。',
    publisher: undefined,
  } })
  await f.db.set('materials', 'older-challenge', { state: 'published', revision: 1, kind: 'affair', content: {
    title: '上届星桥创新挑战赛',
    category: 'competition',
    verificationStatus: 'verified',
    deadline: '2026-11-20',
    publisher: '合成旧比赛办公室',
  } })
  const challenge = [{ materialId: 'challenge', revision: 6 }]
  const previous = { question: '星桥创新挑战赛在哪里办？', sourceIds: ['challenge'] }
  for (const [input, mode, text, sources] of [
    [{ question: '星桥创新挑战赛是谁发布的？' }, 'answer', /发布单位：合成赛事办公室/, challenge],
    [{ question: '星桥创新赛发布单位是哪家？' }, 'answer', /发布单位：合成赛事办公室/, challenge],
    [{ question: '星桥创新赛的奖金有多少？' }, 'missing', /没有写明奖金金额/, challenge],
    [{ question: '星桥创新挑战赛要几个人组队？' }, 'answer', /每队须由3至5名同学组成/, challenge],
    [{ question: '星桥创新赛约上三个人能报吗？' }, 'answer', /每队须由3至5名同学组成/, challenge],
    [{ question: '那这个比赛的奖金呢？', previous }, 'missing', /没有写明奖金金额/, challenge],
    [{ question: '那要几个人组队？', previous }, 'answer', /每队须由3至5名同学组成/, challenge],
    [{ question: '实验室参观日是谁发的？', previous }, 'answer', /由合成实验中心发布/, [{ materialId: 'open-day', revision: 1 }]],
  ]) {
    const result = (await f.ask(input)).data
    assert.equal(result.mode, mode, input.question)
    assert.match(result.text, text)
    assert.deepEqual(result.sources, sources)
    assert.doesNotMatch(result.text, /50元|交通|住宿|200支/)
  }
  for (const question of ['另一个陌生比赛奖金有多少？', '2027星桥创新赛的奖金有多少？', '星桥创新挑战赛第二届的奖金有多少？', '上届星桥创新挑战赛是谁发布的？'])
    assert.deepEqual(await f.ask({ question, previous }), lookup, question)

  const row = await f.db.get('materials', 'challenge')
  await f.db.set('materials', 'challenge', { ...row, content: { ...row.content, amount: '8000 元' } })
  assert.deepEqual((await f.ask({ question: '星桥创新赛的奖金有多少？' })).data, { mode: 'answer', text: '奖励金额：8000 元', sources: challenge })
  await f.db.set('materials', 'challenge', { ...row, content: { ...row.content, originalText: '报名费50元，奖金拟为8000元，待主办方确认。' } })
  assert.deepEqual((await f.ask({ question: '星桥创新赛的奖金有多少？' })).data, { mode: 'answer', text: '奖金拟为8000元，待主办方确认', sources: challenge })
  await f.db.set('materials', 'challenge', { ...row, content: { ...row.content, requirements: [], originalText: '预计有200名同学参赛，10支队伍晋级。' } })
  assert.match((await f.ask({ question: '星桥创新赛要几个人组队？' })).data.text, /没有写明组队人数/)
  await f.db.set('materials', 'challenge', { ...row, state: 'withdrawn' })
  assert.deepEqual(await f.ask({ question: '星桥创新赛是谁发布的？' }), lookup)
  assert.equal(f.calls.length, 0)
  assert.equal(await f.db.count('assistant_quotas', {}), 0)
})

test('direct writing requests stay within campus scope without affecting writing-event lookups', async (context) => {
  const f = await fixture(context, () => first(['诗歌比赛']))
  const question = '请帮我写一首关于秋天的诗。'
  assert.equal((await f.ask({ question })).data.mode, 'missing')
  assert.deepEqual(await f.ask({ question, materialId: 'desk', revision: 2 }, 'writer', 'answerCampusQuestion'), lookup)
  assert.equal(f.calls.length, 0)
  assert.equal(await f.db.count('assistant_quotas', {}), 0)
  await f.ask({ question: '写诗比赛的通知在哪儿？' })
  assert.equal(f.calls.length, 1)
})

test('several long published notices fall back before reserving a second provider call', async (context) => {
  const f = await fixture(context, body => body.response_format ? second('answer', [1]) : first(['样册借阅']), { CAMPUS_ASSISTANT_AGENT_SOURCES: '{"notice-a":1,"notice-b":1,"notice-c":1}' })
  const notice = { state: 'published', revision: 1, kind: 'affair', content: {
    title: '样册借阅',
    verificationStatus: 'verified',
    status: 'long-term',
    originalText: '校内借阅。'.repeat(790),
  } }
  for (const id of ['notice-a', 'notice-b', 'notice-c'])
    await f.db.set('materials', id, notice)
  const question = '样册借阅怎么申请？'
  assert.deepEqual(await f.ask({ question }), lookup)
  assert.equal(f.calls.length, 1)
  for (const id of ['notice-b', 'notice-c'])
    await f.db.set('materials', id, { ...notice, state: 'withdrawn' })
  assert.equal((await f.ask({ question })).data.text, notice.content.originalText)
  assert.equal(f.calls.length, 3)
  assert.equal((await f.db.get('assistant_quotas', 'pilot')).count, 3)
})

test('one excerpt and the two agent turns consume the same per-person budget including partial runs', async (context) => {
  const warn = context.mock.method(console, 'warn', () => {})
  const f = await fixture(context, body => body.response_format
    ? body.messages.some(m => m.role === 'tool') ? second() : { finish_reason: 'stop', message: { content: '{"passages":[1]}' } }
    : first())
  assert.equal((await f.ask({ ...request, materialId: 'desk', revision: 2 }, 'synthetic-student', 'answerCampusQuestion')).data.mode, 'model')
  for (let i = 0; i < 5; i++)
    assert.equal((await f.ask()).data.mode, 'answer')
  assert.deepEqual(await f.ask(), lookup)
  assert.deepEqual(await f.ask(), lookup)
  assert.equal(f.calls.length, 12)
  assert.equal((await f.db.get('assistant_quotas', 'pilot')).count, 12)
  assert.equal(warn.mock.callCount(), 1)
})

test('JY-18 scoped questions cannot return the only desk in another district, even without provider filtering', async (context) => {
  const f = await fixture(context, (_, i) => i % 2 ? first(['补卡点']) : second())
  await f.db.set('materials', 'desk', { ...desk, applicableTo: '东区' })
  const question = '补卡点西区在哪？'
  for (const input of [{ question }, { question, previous: { question: '补卡点在哪？', sourceIds: ['desk'] } }]) {
    const answer = await f.ask(input)
    assert.equal(answer.data.mode, 'missing')
    assert.deepEqual(answer.data.sources || [], [])
  }
  assert.deepEqual(await f.ask({ question, materialId: 'desk', revision: 2 }, 'example', 'answerCampusQuestion'), lookup)
  assert.equal(f.calls.length, 0)
  const positive = await f.ask({ question: '补卡点东校区在哪？' })
  assert.equal(positive.data.text, desk.content.location)
})

test('JY-01 / JY-19 short district answers keep original candidates, full questions use currently approved records', async (context) => {
  const f = await fixture(context, (body, i) => {
    if (i % 2)
      return first(['补卡点'])
    const excerpts = JSON.parse(body.messages.at(-1).content)
    assert.deepEqual([...new Set(excerpts.map(p => p.scope))], i === 2 ? ['西区'] : ['西校区', '西区'])
    return second('answer', [2])
  }, { CAMPUS_ASSISTANT_AGENT_SOURCES: '{"east":2,"west":2,"newer":2}' })
  for (const [id, scope] of [['east', '东区'], ['west', '西区'], ['newer', '西校区']])
    await f.db.set('materials', id, { ...desk, applicableTo: scope, content: { ...desk.content, location: `${id}楼一层` } })
  const previous = { question: '补卡点在哪？', sourceIds: ['east', 'west'] }
  const selected = await f.ask({ question: '西区那个呢？', previous })
  assert.equal(selected.data.text, 'west楼一层')
  assert.deepEqual(selected.data.sources, [{ materialId: 'west', revision: 2 }])
  const fresh = await f.ask({ question: '西区补卡点在哪？' })
  assert.equal(fresh.data.mode, 'clarify')
  assert.deepEqual(fresh.data.sources.map(row => row.materialId), ['newer', 'west'])
  const ambiguous = await f.ask({ question: '西区呢？', previous: { question: previous.question, sourceIds: ['east', 'west', 'newer'] } })
  assert.equal(ambiguous.data.mode, 'clarify')
  assert.deepEqual(ambiguous.data.sources, fresh.data.sources)
  assert.doesNotMatch(ambiguous.data.text, /楼一层/)
})

test('JY-20 neither a selected room nor carry restrictions establish a lending policy', async (context) => {
  const f = await fixture(context, (_, i) => i === 1 ? first(['校园卡中心']) : second('answer', [1]))
  await f.db.set('materials', 'desk', { ...desk, content: { ...desk.content, summary: '请勿把充电宝带入阅览区。' } })
  const answer = await f.ask({ question: '校园卡中心能借充电宝吗？' })
  assert.equal(answer.data.mode, 'missing')
  assert.deepEqual(answer.data.sources, [{ materialId: 'desk', revision: 2 }])
})
