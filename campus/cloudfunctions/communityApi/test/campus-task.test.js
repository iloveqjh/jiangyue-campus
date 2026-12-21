const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { campusTaskScope } = require('../lib/campus-task-scope.mjs')
const { createFeatures } = require('../lib/features')
const { memoryDb } = require('../test-support/memory-db')

const clock = Date.parse('2026-12-31T17:10:00Z') // 2027-01-01 in Shanghai
const lookup = { ok: true, data: { mode: 'lookup' } }
const bothTools = ['open_public_calendar', 'prepare_local_course']
function picked(name, args) {
  return { finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'call_synthetic', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }
}
function fixture(t, reply, overrides = {}) {
  const db = memoryDb()
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions')
    assert.equal(options.redirect, 'error')
    const plan = JSON.parse(options.body)
    calls.push(plan)
    assert.equal(plan.model, 'deepseek-flash')
    assert.equal(plan.tool_choice, 'auto')
    const chosen = reply(plan, calls.length)
    return { ok: true, json: async () => ({ choices: [chosen] }) }
  })
  const env = { CAMPUS_ASSISTANT_MODEL_ENABLED: '1', CAMPUS_ASSISTANT_AGENT_ENABLED: '1', DEEPSEEK_API_KEY: 'synthetic-key', ...overrides }
  const api = createApi(db, { ...createFeatures({ db, env }), now: () => clock })
  const ask = (input, actor = 'synthetic-actor') => api({ action: 'planCampusTask', input }, actor)
  return { db, calls, ask }
}
test('joined periods allow consecutive slots only and leave pending weeks blank', async (t) => {
  const draft = { name: '编织', weekday: 3, startPeriod: 5, endPeriod: 6 }
  const f = fixture(t, () => picked('prepare_local_course', draft))
  const plan = periods => f.ask({ question: `课表加一门编织，周三${periods}，教学周还没定。` })
  for (const pair of ['第5和第6节', '第 5 节及第 6 节'])
    assert.deepEqual((await plan(pair)).data, { mode: 'course', draft })
  for (const unsupported of ['第5节和第7节', '第5和第8节', '第6节和第5节'])
    assert.deepEqual(await plan(unsupported), lookup)
})

test('changing weekday preserves periods, while an undecided location cannot reuse a stale room', async (t) => {
  const initial = { name: '素描', weekday: 2, startPeriod: 5, endPeriod: 6 }
  const room = '示范楼C01'
  const changes = [{ ...initial, weeks: [1] }, { location: room, weeks: [3, 4] }, { weekday: 5 }, { location: room }]
  const f = fixture(t, () => picked('prepare_local_course', changes.shift()))
  const a = await f.ask({ question: '课表加一门素描，周二第5–6节，还不晓得上哪几周' })
  assert.deepEqual(a.data.draft, initial)
  const b = await f.ask({ question: '第3到4周，地点示范楼C01', previous: a.data })
  const c = await f.ask({ question: '周二换成周五，其余照旧', previous: b.data })
  assert.deepEqual(c.data.draft, { ...initial, weekday: 5, weeks: [3, 4], location: room })
  const d = await f.ask({ question: '示范楼C01不对，教室尚未敲定', previous: c.data })
  assert.deepEqual(d.data.draft, { ...initial, weekday: 5, weeks: [3, 4] })
})

test('spoken day and week shifts anchor to the selection and invalid leap days cost no slot', async (t) => {
  const f = fixture(t, (plan) => {
    const user = JSON.parse(plan.messages[1].content)
    return picked('open_public_calendar', user.selectedChange)
  })
  await f.ask({ question: '打开2027年2月29日的校历' })
  assert.equal(f.calls.length, 0)
  let previous = { mode: 'calendar', date: '2028-02-28' }
  for (const [question, date] of [
    ['往后挪一天看看', '2028-02-29'],
    ['再顺延一个星期', '2028-03-07'],
    ['啊我记错了，改到那个三月的十六号', '2028-03-16'],
    ['往回退两天', '2028-03-14'],
  ]) {
    previous = (await f.ask({ question, previous })).data
    assert.deepEqual(previous, { mode: 'calendar', date })
  }
})

test('calendar proposals must respect an explicit spoken date and its correction', async (t) => {
  const dates = ['2027-12-20', '2027-12-20', '2027-12-22']
  const f = fixture(t, () => picked('open_public_calendar', { date: dates.shift() }))
  const first = await f.ask({ question: '打开十二月二十日的校历' })
  assert.deepEqual(first.data, { mode: 'calendar', date: '2027-12-20' })
  const correction = { question: '日期我讲错了，是十二月二十二日。', previous: first.data }
  assert.deepEqual(await f.ask(correction), lookup)
  assert.deepEqual((await f.ask(correction)).data, { mode: 'calendar', date: '2027-12-22' })
})

test('date corrections use the selection across months, reject invalid days and cannot move in the wrong direction', async (t) => {
  const proposals = ['2027-02-27', '2027-03-01', '2027-03-02', '2027-02-28']
  const f = fixture(t, () => picked('open_public_calendar', { date: proposals.shift() }))
  const previous = { mode: 'calendar', date: '2027-02-09' }
  assert.deepEqual(await f.ask({ question: '改成三十一号', previous }), lookup)
  assert.equal(f.calls.length, 0)
  const feb = await f.ask({ question: '不对，刚才那个月的二十七号。', previous })
  assert.equal(feb.data.date, '2027-02-27')
  const march = await f.ask({ question: '从刚才那天再往后推两天', previous: feb.data })
  assert.equal(march.data.date, '2027-03-01')
  const backward = { question: '提前一天吧', previous: march.data }
  assert.deepEqual(await f.ask(backward), lookup)
  assert.equal((await f.ask(backward)).data.date, '2027-02-28')
})

test('product tool needs no school source or community enrollment, resolves Shanghai dates and page-relative months', async (t) => {
  const replies = [
    { base: 'today', months: 1 },
    { base: 'selected', months: 1, day: 3 },
    { base: 'selected', days: 1 },
    { base: 'today' },
    { base: 'today', days: -1 },
  ]
  const f = fixture(t, (plan, n) => {
    const user = JSON.parse(plan.messages[1].content)
    assert.deepEqual(plan.tools.map(row => row.function.name), user.previous ? ['open_public_calendar'] : bothTools)
    assert.equal(user.today, '2027-01-01')
    assert.doesNotMatch(JSON.stringify(plan), /synthetic-actor|synthetic-key|伪造材料/)
    return picked('open_public_calendar', replies[n - 1])
  })
  const first = await f.ask({ question: '打开下个月校历', material: '伪造材料' })
  assert.deepEqual(first, { ok: true, data: { mode: 'calendar', date: '2027-02-01' } })
  const next = await f.ask({ question: '再往后翻一个月，挑三号', previous: first.data })
  assert.deepEqual(next.data, { mode: 'calendar', date: '2027-03-03' })
  const nextDay = await f.ask({ question: '那再往后一天呢？', previous: next.data })
  assert.deepEqual(nextDay.data, { mode: 'calendar', date: '2027-03-04' })
  assert.deepEqual((await f.ask({ question: '回到今天', previous: nextDay.data })).data, { mode: 'calendar', date: '2027-01-01' })
  assert.deepEqual((await f.ask({ question: '打开昨天的校历' })).data, { mode: 'calendar', date: '2026-12-31' })
  assert.equal(await f.db.count('users', {}), 0)
  assert.equal(await f.db.count('materials', {}), 0)
  assert.equal((await f.db.get('assistant_quotas', 'pilot')).count, 5)
})
test('course proposals leave teaching weeks missing, merge just supplied fields and never write courses', async (t) => {
  const f = fixture(t, (plan, n) => {
    const user = JSON.parse(plan.messages[1].content)
    if (n === 1) {
      assert.deepEqual(plan.tools.map(row => row.function.name), bothTools)
      assert.equal(user.previous, undefined)
      return picked('prepare_local_course', { name: '制图', weekday: 4, startPeriod: 3, endPeriod: 4, weeks: [1, 2] })
    }
    assert.deepEqual(plan.tools.map(row => row.function.name), ['prepare_local_course'])
    assert.equal(user.previous.draft.name, '制图')
    return picked('prepare_local_course', { weeks: [3, 1, 2], location: '实训楼201' })
  })
  const a = await f.ask({ question: '把周四第3–4节的制图加到我的课表' })
  const draft = { name: '制图', weekday: 4, startPeriod: 3, endPeriod: 4 }
  assert.deepEqual(a.data, { mode: 'course', draft })
  const b = await f.ask({ question: '第1至3周，地点实训楼201', previous: a.data })
  assert.deepEqual(b.data, { mode: 'course', draft: { ...draft, weeks: [1, 2, 3], location: '实训楼201' } })
  assert.equal(await f.db.count('courses', {}), 0)
  assert.equal((await f.db.get('assistant_quotas', 'pilot')).count, 2)
})
test('unconfirmed weeks are missing, competing rooms remain blank, and only a matching confirmation fills a draft', async (t) => {
  const base = { name: '合成胶片', weekday: 3, startPeriod: 3, endPeriod: 4 }
  const replies = [
    { ...base, weeks: [1, 2, 3] },
    { weeks: [1] },
    { weeks: [7] },
    { ...base, weeks: [7], location: '合成教室R03' },
    { location: '合成教室R07' },
    { weeks: [7] },
  ]
  const f = fixture(t, (_, n) => picked('prepare_local_course', replies[n - 1]))
  const first = await f.ask({ question: '帮我把合成胶片加到本机课表，周三第3到4节，周次还没定。' })
  assert.deepEqual(first.data, { mode: 'course', draft: base })
  const wrong = await f.ask({ question: '确认是第7周。', previous: first.data })
  assert.deepEqual(wrong, lookup)
  const corrected = await f.ask({ question: '确认是第7周。', previous: first.data })
  assert.deepEqual(corrected.data, { mode: 'course', draft: { ...base, weeks: [7] } })
  const location = await f.ask({ question: '帮我把合成胶片加到本机课表，周三第3到4节第7周，地点可能是合成教室R03，也可能是合成教室R07，还没定。' })
  assert.deepEqual(location.data, { mode: 'course', draft: { ...base, weeks: [7] } })
  const chosen = await f.ask({ question: '地点确认是合成教室R07。', previous: location.data })
  assert.deepEqual(chosen.data, { mode: 'course', draft: { ...base, weeks: [7], location: '合成教室R07' } })
  const reset = await f.ask({ question: '教学周还没确认。', previous: chosen.data })
  assert.deepEqual(reset.data, { mode: 'course', draft: { ...base, location: '合成教室R07' } })
  assert.equal(JSON.parse(f.calls.at(-1).messages[1].content).previous.draft.weeks, undefined)
  assert.equal(await f.db.count('courses', {}), 0)
})
test('draft revisions distinguish retired, rejected, tentative and currently confirmed fields', async (t) => {
  const base = { name: '合成陶艺', weekday: 3, startPeriod: 3, endPeriod: 4 }
  const prefix = '把合成陶艺加到本机课表，周三第3到4节，'
  const room = '合成教室R03'
  const oldDraft = { ...base, weeks: [7], location: room }
  const scenarios = [
    [`${prefix}教学周第7周尚未确定。`, { ...base, weeks: [7] }, undefined, base],
    [`${prefix}教学周确定不是第7周。`, { ...base, weeks: [7] }, undefined, base],
    [`${prefix}第7周，地点原来是${room}，现在还没选好。`, oldDraft, undefined, { ...base, weeks: [7] }],
    [`${prefix}第8周已确定且地点还没选好（原先说过${room}）。`, { ...oldDraft, weeks: [8] }, undefined, { ...base, weeks: [8] }],
    ['原先第7周作废，改成第8周。', { weeks: [8] }, oldDraft, { ...oldDraft, weeks: [8] }],
    ['地点先不填，地点等通知。', { location: room }, oldDraft, { ...base, weeks: [7] }],
    ['原来第7周，现在确认第8周，地点还是合成教室R03。', { weeks: [8], location: room }, oldDraft, { ...oldDraft, weeks: [8] }],
    ['不是第7周，是第8周。', { weeks: [8], location: room }, { ...base, weeks: [7] }, { ...base, weeks: [8] }],
  ]
  const f = fixture(t, (_, n) => picked('prepare_local_course', scenarios[n - 1][1]))
  for (const [index, [question, , draft, expected]] of scenarios.entries()) {
    const previous = draft ? { mode: 'course', draft } : undefined
    const response = await f.ask({ question, previous }, `synthetic-revision-${index}`)
    assert.deepEqual(response.data, { mode: 'course', draft: expected }, question)
  }
  assert.equal(JSON.parse(f.calls[5].messages[1].content).previous.draft.location, undefined)
  assert.equal(JSON.parse(f.calls[4].messages[1].content).previous.draft.weeks, undefined)
  assert.equal(campusTaskScope('学校有发布这学期的通知吗？', 'course'), undefined)
  assert.equal(await f.db.count('courses', {}), 0)
})
test('an old weekday or lesson period cannot return when the next turn only confirms the room', async (t) => {
  const previous = { mode: 'course', draft: { name: '合成陶艺', weekday: 4, startPeriod: 2, endPeriod: 3, weeks: [7] } }
  const room = '合成教室R08'
  const replies = [{ weekday: 4 }, { location: room }, { startPeriod: 2, endPeriod: 3 }, { location: room }]
  const f = fixture(t, (_, n) => picked('prepare_local_course', replies[n - 1]))
  const scenarios = [
    ['星期原先是周四，现在确认周五。', { name: '合成陶艺', startPeriod: 2, endPeriod: 3, weeks: [7] }],
    ['节次原先第2到3节，现在改成第5到6节。', { name: '合成陶艺', weekday: 4, weeks: [7] }],
  ]
  for (const [index, [question, draft]] of scenarios.entries()) {
    const actor = `synthetic-time-revision-${index}`
    const revised = await f.ask({ question, previous }, actor)
    assert.deepEqual(revised.data, { mode: 'course', draft })
    assert.deepEqual(JSON.parse(f.calls.at(-1).messages[1].content).previous.draft, draft)
    const location = await f.ask({ question: `地点确认是${room}。`, previous: revised.data }, actor)
    assert.deepEqual(location.data, { mode: 'course', draft: { ...draft, location: room } })
  }
  assert.equal(await f.db.count('courses', {}), 0)
})
test('scope for personal entry distinguishes asking how, empty timetable setup and school policy', () => {
  for (const q of ['怎么建自己的课表？', '如何往本机课表加入课程？', '哪个按钮能打开校历？', '我要新建自己的空课表，在哪里点？', '我要新建本机课表', '明天有没有补课，打开校历告诉我学校规定', '我的考试安排在哪？'])
    assert.equal(campusTaskScope(q), undefined, q)
  assert.deepEqual(campusTaskScope('我要在手机上自己加一门高数课'), { mode: 'course', usePrevious: false })
  assert.deepEqual(campusTaskScope('帮我打开2月的校历'), { mode: 'calendar', usePrevious: false })
  assert.deepEqual(campusTaskScope('不需要打开校历，改成帮我录一门制图课'), { mode: 'course', usePrevious: false })
  assert.deepEqual(campusTaskScope('把课程「看校历」加进本机课表，周三第2节'), { mode: 'course', usePrevious: false })
  assert.deepEqual(campusTaskScope('先打开「校历」，再录一门制图课'), { mode: 'clarify' })
  assert.deepEqual(campusTaskScope('那再往后两天呢？', 'calendar'), { mode: 'calendar', usePrevious: true })
  assert.equal(campusTaskScope('不用再打开校历。', 'calendar'), undefined)
  assert.deepEqual(campusTaskScope('我想往本机课表添门草木速写，周二第5到6节。'), { mode: 'course', usePrevious: false })
  assert.deepEqual(campusTaskScope('不看日期了，帮我的本机课表加一门合成陶艺，周一第7到8节，第5周。', 'calendar'), { mode: 'course', usePrevious: false })
  assert.deepEqual(campusTaskScope('帮我安排一下下周三的事。'), { mode: 'clarify' })
  assert.deepEqual(campusTaskScope('帮我处理后天这件事。'), { mode: 'clarify' })
  assert.deepEqual(campusTaskScope('下周三的事替我先安排一下。'), { mode: 'clarify' })
  assert.equal(campusTaskScope('替我安排这件事。'), undefined)
  assert.deepEqual(campusTaskScope('周四第2节。'), { mode: 'clarify' })
  assert.deepEqual(campusTaskScope('打开校历，再看我的课表。'), { mode: 'local' })
  assert.equal(campusTaskScope('明天想吃黄焖鸡，哪家店好？', 'calendar'), undefined)
})
test('private current or prior fields, other students and official data never reach the provider', async (t) => {
  const f = fixture(t, () => {
    throw new Error('unexpected outbound call')
  })
  const previous = { mode: 'course', draft: { name: '写作' } }
  for (const question of ['打开校历，我的验证码是1234', '把我室友的课程录入我的课表', '打开校历，顺便查一下我的课程安排', '把学校的课表导入我的本机课表', '添加一门课，我的邮箱是demo@example.org', '地点改成这里，学号20269999', '查他的课表并加到我的课表'])
    assert.deepEqual(await f.ask({ question, previous }), lookup, question)
  assert.deepEqual(await f.ask({ question: '周六', previous: { mode: 'course', draft: { name: '账号是秘密' } } }), lookup)
  assert.deepEqual(await f.ask({ question: '打开今天的校历', previous: { mode: 'course', draft: {}, campusRecords: [] } }), lookup)
  assert.equal((await f.ask({ question: '打开今天校历' }, '')).error.code, 'UNAUTHORIZED')
  assert.equal(f.calls.length, 0)
  assert.equal(await f.db.get('assistant_quotas', 'pilot'), undefined)
})
test('explicit task switch does not transfer the previous course into a public calendar call', async (t) => {
  const f = fixture(t, (plan) => {
    assert.doesNotMatch(JSON.stringify(plan.messages), /私下自订课程/)
    return picked('open_public_calendar', { date: '2028-02-29' })
  })
  assert.deepEqual((await f.ask({ question: '换个问题，帮我打开2028-02-29的校历', previous: { mode: 'course', draft: { name: '私下自订课程' } } })).data, { mode: 'calendar', date: '2028-02-29' })
})
test('fresh courses start without another course, while explicit continuation reuses its own draft', async (t) => {
  const draft = { name: '素描', weekday: 4, startPeriod: 3, endPeriod: 4, weeks: [16, 17], location: '画室Z56' }
  const previous = { mode: 'course', draft }
  const f = fixture(t, (plan, n) => {
    const user = JSON.parse(plan.messages[1].content)
    assert.equal(user.previous?.draft.name, n === 1 ? undefined : '素描')
    assert.deepEqual(plan.tools.map(row => row.function.name), n === 1 ? bothTools : ['prepare_local_course'])
    return picked('prepare_local_course', n === 1 ? { name: '线性代数' } : {})
  })
  assert.deepEqual((await f.ask({ question: '再加一门线性代数到本机课表', previous })).data, { mode: 'course', draft: { name: '线性代数' } })
  assert.deepEqual((await f.ask({ question: '把刚才那门课加进本机课表', previous })).data, previous)
  assert.equal(f.calls.length, 2)
})
test('combined requests clarify locally, and mixed private tasks stay local before any model reservation', async (t) => {
  const both = '先打开12月17日的校历，再录一门制图课'
  const privateQuestion = '打开明天的校历，顺便说我叫合成学生'
  const f = fixture(t, () => {
    throw new Error('unexpected outbound call')
  })
  assert.deepEqual(campusTaskScope(both), { mode: 'clarify' })
  assert.deepEqual(campusTaskScope(privateQuestion), { mode: 'local' })
  assert.deepEqual(await f.ask({ question: both }), lookup)
  assert.deepEqual(await f.ask({ question: privateQuestion }), lookup)
  assert.equal(f.calls.length, 0)
  assert.equal(await f.db.get('assistant_quotas', 'pilot'), undefined)
})
test('auto can stop and an otherwise registered but incompatible selection does not create a plan', async (t) => {
  const f = fixture(t, (plan, n) => {
    assert.deepEqual(plan.tools.map(row => row.function.name), bothTools)
    return n === 1
      ? { finish_reason: 'stop', message: { content: '我已经替你保存课程' } }
      : picked('prepare_local_course', {})
  })
  assert.deepEqual(await f.ask({ question: '打开明天的校历' }), lookup)
  assert.deepEqual(await f.ask({ question: '打开明天的校历' }), lookup)
  assert.equal(f.calls.length, 2)
  assert.equal(await f.db.count('courses', {}), 0)
})
test('a calendar follow-up checks the requested direction against the selected date', async (t) => {
  const previous = { mode: 'calendar', date: '2026-12-31' }
  const f = fixture(t, (plan, n) => {
    assert.deepEqual(plan.tools.map(row => row.function.name), ['open_public_calendar'])
    return picked('open_public_calendar', { base: 'selected', days: n === 1 ? -1 : 1 })
  })
  const question = '那再往后一天呢？'
  assert.deepEqual(await f.ask({ question, previous }), lookup)
  assert.deepEqual((await f.ask({ question, previous })).data, { mode: 'calendar', date: '2027-01-01' })
  assert.equal(f.calls.length, 2)
})
test('invalid date, unsupported extra arguments, bad day of month and multiple calls all fall back', async (t) => {
  const multiple = picked('open_public_calendar', { base: 'today' })
  multiple.message.tool_calls.push(multiple.message.tool_calls[0])
  const replies = [
    picked('open_public_calendar', { date: '2027-02-29' }),
    picked('open_public_calendar', { base: 'today', months: 1, day: 31 }),
    picked('open_public_calendar', { date: '2027-02-01', url: '/forged' }),
    { finish_reason: 'stop', message: { content: '我已经帮你打开' } },
    picked('prepare_local_course', { name: '随意' }),
    multiple,
  ]
  const f = fixture(t, (_, n) => replies[n - 1])
  for (const reply of replies)
    assert.deepEqual(await f.ask({ question: '打开下个月校历' }), lookup, JSON.stringify(reply))
})
test('course arguments must match editor ranges and source text', async (t) => {
  const drafts = [{ name: '未指定的课' }, { weekday: 8 }, { endPeriod: 13 }, { weeks: [20] }, { startPeriod: 4, endPeriod: 2 }, { location: '捏造的地点' }, { name: '制图', save: true }]
  const f = fixture(t, (_, n) => picked('prepare_local_course', drafts[n - 1] || {}))
  for (const draft of drafts)
    assert.deepEqual(await f.ask({ question: '我想录一门制图课' }), lookup, JSON.stringify(draft))
  assert.deepEqual((await f.ask({ question: '想加一门课' })).data, { mode: 'course', draft: {} })
})
test('well-formed tool arguments must agree with explicit student dates and course fields', async (t) => {
  const thursday = { name: '制图', weekday: 4, startPeriod: 3, endPeriod: 4 }
  const previous = { mode: 'course', draft: thursday }
  const scenarios = [
    ['日期错一天', '打开2027年2月3日校历', 'open_public_calendar', { date: '2027-02-04' }],
    ['模型替学生选了一个日期', '打开2027-02-03或2027-02-04的校历', 'open_public_calendar', { date: '2027-02-04' }],
    ['星期猜错', '把周四第3～4节的制图加到本机课表', 'prepare_local_course', { ...thursday, weekday: 3 }],
    ['节次猜错', '把周四第三节到第四节的制图加到本机课表', 'prepare_local_course', { ...thursday, endPeriod: 5 }],
    ['追问少录一周', '第十六至十七周，地点实训楼B12', 'prepare_local_course', { weeks: [16], location: '实训楼B12' }, previous],
    ['追问把不连续教学周补满', '第2、4周', 'prepare_local_course', { weeks: [2, 3, 4] }, previous],
    ['相对日期错一天', '打开明天的校历', 'open_public_calendar', { base: 'today', days: 2 }],
    ['短日期错一天', '打开2月3日校历', 'open_public_calendar', { date: '2027-02-04' }],
    ['超范围节次不能读成子串', '本机课表加制图第100节', 'prepare_local_course', { name: '制图', startPeriod: 10, endPeriod: 10 }],
    ['超范围教学周不能丢弃', '第01、0030周', 'prepare_local_course', { weeks: [1] }, previous],
    ['课程名中的教学周字样不产生周次', '填进课表，周四第3至4节，课程名第五周报告', 'prepare_local_course', { ...thursday, name: '第五周报告', weeks: [5] }, undefined, { mode: 'course', draft: { ...thursday, name: '第五周报告' } }],
    ['正确追问允许乱序返回', '第16到17周，地点实训楼B12', 'prepare_local_course', { weeks: [17, 16], location: '实训楼B12' }, previous, { mode: 'course', draft: { ...thursday, weeks: [16, 17], location: '实训楼B12' } }],
    ['正确混合周次和节次', '录一门制图课，星期四 11到12节，第1到3、5周', 'prepare_local_course', { name: '制图', weekday: 4, startPeriod: 11, endPeriod: 12, weeks: [1, 2, 3, 5] }, undefined, { mode: 'course', draft: { name: '制图', weekday: 4, startPeriod: 11, endPeriod: 12, weeks: [1, 2, 3, 5] } }],
    ['正确日期允许模型使用计算参数', '打开2027年2月3日校历', 'open_public_calendar', { base: 'today', months: 1, day: 3 }, undefined, { mode: 'calendar', date: '2027-02-03' }],
  ]
  const f = fixture(t, (_, n) => picked(scenarios[n - 1][2], scenarios[n - 1][3]))
  const actual = []
  for (const [label, question, , , context, expected = lookup.data] of scenarios) {
    const reply = await f.ask({ question, previous: context }, `synthetic-${label}`)
    if (JSON.stringify(reply.data) !== JSON.stringify(expected))
      actual.push({ label, expected, actual: reply.data })
  }
  assert.equal(f.calls.length, scenarios.length)
  assert.deepEqual(actual, [])
})
test('disabled provider causes no requests or reservation', async (t) => {
  const f = fixture(t, () => {}, { CAMPUS_ASSISTANT_AGENT_ENABLED: '0' })
  assert.deepEqual(await f.ask({ question: '打开今天校历' }), lookup)
  assert.equal(f.calls.length, 0)
  assert.equal(await f.db.get('assistant_quotas', 'pilot'), undefined)
})
test('provider exception consumes one shared slot, without retry, and exhausted quota makes no call', async (t) => {
  const f = fixture(t, () => {
    throw new Error('upstream private message')
  })
  assert.deepEqual(await f.ask({ question: '打开明天的校历' }), lookup)
  const quota = await f.db.get('assistant_quotas', 'pilot')
  assert.equal(quota.count, 1)
  await f.db.set('assistant_quotas', 'pilot', { ...quota, count: 600 })
  assert.deepEqual(await f.ask({ question: '打开明天的校历' }), lookup)
  assert.equal(f.calls.length, 1)
})
