import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { CAMPUS_SERVICE_MATERIALS: services } = await import('../src/data/campus-services.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const now = new Date('2026-12-27T08:00:00+08:00')
function sample(name, changes) {
  const row = services.find(item => item.id.endsWith(name))
  return { ...row, revision: 5, content: { ...row.content, ...changes } }
}
const study = sample('campus-library', { openingText: '开放时间 08:15–21:45' })
const pickup = sample('jd-express', { openingText: '上午 09:10–12:20\n下午 14:50–19:00' })
const tea = sample('yihetang', { openingText: '工作日 10:45–20:45\n节假日 11:20–19:30' })
const meal = sample('campus-canteen', {
  openingText: '早餐约06:20–06:40开始，主要供应至约08:10–08:45\n午餐约11:20–13:10\n晚餐约16:45–18:40',
  notes: '晚到仍可能有餐食，选择较少，供应以现场为准。',
})
const shop = sample('jd-shop', { openingText: '约07:20开始营业\n晚上约21:50–22:20关门' })
const ask = createCampusTurnAnswerer([study, pickup, tea, shop, meal])
const ids = reply => reply.sources.map(source => source.sourceId)

function dialogue(steps, read = ask) {
  let previous
  for (const [question, place, check] of steps) {
    const reply = read(question, now, previous)
    assert.equal(isCampusQuestion(question, previous), true, question)
    assert.deepEqual(ids(reply), [place.id], question)
    assert.match(reply.text, check, `${question} → ${reply.text}`)
    previous = followUpContext(question, reply)
  }
  return previous
}

test('到达、开门和结束按登记分钟判断，跨两个时刻只计算明确问到的等候', () => {
  dialogue([
    ['我从七点四十五坐到十点，图书馆开门前要等多久？', study, /07:45.*30分钟/],
    ['那早八点一刻过去行吗？', study, /08:15.*(?:开始|时段内)/],
    ['那晚上九点三刻呢？', study, /21:45.*结束/],
    ['每天按表开放多少小时？', study, /13小时30分钟/],
  ])
  assert.match(ask('图书馆上午８：０５能进吗', now).text, /08:05.*10分钟/)
  assert.doesNotMatch(ask('图书馆从八点到九点都能进吗', now).text, /都能|都在|还要等/)
})

test('按用处确认同名店，分班次、间隔与改口均按当前资料', () => {
  const first = '学校那个京东几点营业？'
  const choices = ask(first, now)
  assert.deepEqual(ids(choices).sort(), [pickup.id, shop.id].sort())
  const next = '说的是领包裹的，早班几点开始？'
  const am = ask(next, now, followUpContext(first, choices))
  assert.deepEqual(ids(am), [pickup.id])
  assert.match(am.text, /上午.*09:10.*12:20/)
  assert.doesNotMatch(am.text, /14:50/)
  const gap = '两班中间休息多长时间？'
  const pause = ask(gap, now, followUpContext(next, am))
  assert.match(pause.text, /12:20.*14:50.*2小时30分钟/)
  const change = '说错了，我是问买零食那家一早呢？'
  const switched = ask(change, now, followUpContext(gap, pause))
  assert.deepEqual(ids(switched), [shop.id])
  assert.match(switched.text, /07:20/)
  assert.match(ask('我中午一点二十下课去驿站拿件，要等多久', now).text, /13:20.*14:50.*1小时30分钟/)
})

test('到校取件问等候时长，含糊时刻带条件，凌晨与下午分开核算', () => {
  const q = '我两点到学校拿快递，到开门还得等多久？'
  dialogue([
    [q, pickup, /若指 14:00.*14:50.*50分钟/],
    ['凌晨两点呢？', pickup, /02:00.*09:10.*7小时10分钟/],
  ])
  dialogue([['我凌晨两点到学校拿快递，到开门还得等多久？', pickup, /02:00.*09:10.*7小时10分钟/]])
  const arrival = '下午两点半在校内领包裹，还要等几分钟？'
  const shifted = sample('jd-express', { openingText: '上午 08:00–13:25\n下午 15:05–19:00' })
  dialogue([[arrival, shifted, /14:30.*15:05.*35分钟/]], createCampusTurnAnswerer([shifted]))
  const two = createCampusTurnAnswerer([pickup, { ...shifted, id: 'secondary' }])(q, now)
  assert.match(two.text, /哪个驿站/)
  assert.doesNotMatch(two.text, /分钟/)
  const changed = sample('jd-express', { notes: '今天临时调整营业时间。' })
  assert.doesNotMatch(createCampusTurnAnswerer([changed])(q, now).text, /50分钟/)
  assert.deepEqual(ids(ask('我两点到学校拿快递，等公交还得等多久？', now)), [])
})

test('中文早晚时间按明确日类判断，普通周末与节假日分别核对', () => {
  dialogue([
    ['奶茶工作日早十点半去买还早吗？', tea, /10:30.*15分钟/],
    ['节假日比工作日晚多久开门？', tea, /11:20.*10:45.*35分钟/],
    ['普通星期天也一定按这个点吗？', tea, /没有单列.*周日/],
  ])
  assert.match(ask('奶茶节假日晚上八点还开吗？', now).text, /20:00.*结束/)
})

test('换餐次继续看食堂，浮动、晚到和缺货不能用参考时段承诺', () => {
  dialogue([
    ['食堂一般早饭供应到什么点？', meal, /08:10–08:45/],
    ['中午那顿比早上晚，开始的时间呢？', meal, /午餐.*11:20/],
    ['晚餐我四点半去，太早么？', meal, /16:30.*早/],
    ['中午一点一刻过去一定没饭了吗？', meal, /晚到仍可能有餐食，选择较少/],
  ])
  assert.match(ask('学校食堂早六点十分能赶上早饭吗', now).text, /06:10.*早/)
  assert.match(ask('小卖部晚上十点一刻肯定买得到水吗？', now).text, /浮动[\s\S]*库存/)
  const context = followUpContext('食堂早餐几点', ask('食堂早餐几点', now))
  assert.equal(ask('查共同空档怎么邀请室友？', now, context).product?.topicId, 'common-availability')
  assert.deepEqual(ids(ask('新开的北门餐厅午饭几点开始？', now, context)), [])
})

test('隐含地点和可疑时间不自行选店，未知、跨日、条件及例外不推算', () => {
  assert.match(ask('我想去那边买东西，几点锁门？', now).text, /哪个服务点|哪个地点/)
  for (const change of [
    { openingText: '开放时间 22:00–06:30' },
    { openingText: '开放时间 08:15–21:45\n考试周除外' },
    { openingText: '08:15–21:45', notes: '本周暂停开放。' },
    { openingText: '开放时间 08:15–21:45', dataStatus: 'pending' },
    { openingText: '开放时间 08:15–21:45', dataStatus: 'demo' },
  ]) {
    const answer = createCampusTurnAnswerer([sample('campus-library', change)])('图书馆七点四十到，要等多久？', now)
    assert.doesNotMatch(answer.text, /35分钟|时段内|已结束/)
  }
  for (const question of ['图书馆上午25点能进吗', '图书馆七点六十能进吗', '图书馆晚一点去能进吗'])
    assert.doesNotMatch(ask(question, now).text, /分钟|时段内|已结束/, question)
})

test('选校区后只按所选资料回答，撤回或跨域时不接上一处时段', () => {
  const copy = { ...study, id: 'other', applicableTo: '西区', content: { ...study.content, openingText: '10:10–19:55' } }
  const read = createCampusTurnAnswerer([{ ...study, applicableTo: '东区' }, copy])
  const q = '西区图书馆早九点半到要等多久？'
  const answer = read(q, now)
  assert.deepEqual(ids(answer), [copy.id])
  assert.match(answer.text, /40分钟/)
  const context = followUpContext(q, answer)
  assert.deepEqual(ids(createCampusTurnAnswerer([study])('早九点半呢？', now, context)), [])
  for (const topic of ['三号门坐907还要等多久？', '竞赛报名几点截止？', '明晚八点还有哪个教室没排课？'])
    assert.ok(!ids(read(topic, now, context)).includes(copy.id), topic)
})

test('澄清同名服务不从选项外另挑驿站，已撤回时重新确认', () => {
  const other = { ...pickup, id: 'other', content: { ...pickup.content, name: '合成快递驿站', openingText: '10:00–18:30' } }
  const first = '学校那个京东几点营业？'
  const previous = followUpContext(first, ask(first, now))
  const next = '拿包裹的那个，晚班什么时候开始？'
  const reply = createCampusTurnAnswerer([pickup, shop, other])(next, now, previous)
  assert.deepEqual(ids(reply), [pickup.id])
  assert.match(reply.text, /14:50/)
  const removed = createCampusTurnAnswerer([shop, other])(next, now, previous)
  assert.deepEqual(ids(removed), [])
  assert.doesNotMatch(removed.text, /18:30/)
})

test('同时按一个时刻问两处，保留每家自己的日类、餐次和参考性质', () => {
  const cafe = sample('campus-coffee', { openingText: '营业时间 08:00–19:15' })
  const read = createCampusTurnAnswerer([cafe, tea, meal, pickup])
  const pair = read('法定假晚上七点一刻，喝咖啡和买奶茶还能选哪个？', now)
  assert.deepEqual(ids(pair), [cafe.id, tea.id])
  assert.match(pair.text, /咖啡店.*19:15.*结束[\s\S]*益禾堂.*19:15.*时段内/)
  assert.match(pair.text, /常规|未单列|没有单列/)
  const dinner = read('傍晚六点三刻，吃晚饭跟取快递哪个还来得及？', now)
  assert.deepEqual(ids(dinner), [meal.id, pickup.id])
  assert.match(dinner.text, /食堂.*18:45.*已过[\s\S]*驿站.*18:45.*时段内/)
  for (const other of [{ ...tea, state: 'withdrawn' }, { ...tea, content: { ...tea.content, dataStatus: 'pending' } }]) {
    const missing = createCampusTurnAnswerer([cafe, other])('法定假晚上七点一刻，咖啡店跟奶茶哪家还开着？', now)
    assert.deepEqual(ids(missing), [])
    assert.doesNotMatch(missing.text, /19:15|19:30/)
  }
})

test('明确星期按结构化时段计算，不把周几的数字当成钟点或另一日的排班', () => {
  const location = sample('campus-library', {
    openingText: undefined,
    openingHours: [
      { weekdays: [1], periods: [{ start: '08:10', end: '16:00' }] },
      { weekdays: [2], periods: [{ start: '10:35', end: '18:00' }] },
    ],
  })
  const read = createCampusTurnAnswerer([location])
  assert.match(read('图书馆周二十点一刻能进吗', now).text, /10:15.*20分钟/)
  for (const q of ['图书馆周四十点半能进吗', '图书馆周一周二十点半都开吗', '图书馆十点半能进吗'])
    assert.doesNotMatch(read(q, now).text, /时段内|分钟|已结束/)
})

test('明确否定的时刻不能当成到达时间，跨日与近似时刻不报精确余量', () => {
  for (const q of ['图书馆不是早七点半去，要等多久？', '图书馆晚上十二点还开着吗', '图书馆晚上早点去，差一刻八点来得及吗？'])
    assert.doesNotMatch(ask(q, now).text, /时段内|还有\d+分钟|已结束/, q)
  const late = ask('小卖部十点能买得到吗', now)
  assert.match(late.text, /22:00.*浮动/)
  assert.doesNotMatch(late.text, /还有\d+分钟/)
})

test('同一时间对照平时和节假日，分别说明两类登记时段，周末不替代工作日', () => {
  for (const q of ['晚上八点四十去义和堂，平时跟节假日都赶得上吗', '节假日和工作日晚上8点40去益禾堂还开着吗？', '上课日和节假日20:40益禾堂还开吗']) {
    const result = ask(q, now)
    assert.equal(isCampusQuestion(q), true, q)
    assert.deepEqual(ids(result), [tea.id])
    assert.match(result.text, /工作日.*20:40.*在登记时段内/, q)
    assert.match(result.text, /节假日.*20:40.*时段已结束/, q)
    assert.match(result.text, /工作日 10:45–20:45\n节假日 11:20–19:30/)
  }
  const only = ask('节假日晚上8点40去益禾堂开吗', now)
  assert.match(only.text, /节假日.*20:40.*时段已结束/)
  assert.doesNotMatch(only.text, /工作日/)
  const weekly = ask('益禾堂普通周末晚上8点40开门吗', now)
  assert.doesNotMatch(weekly.text, /20:40.*在登记时段内/)
  const changed = sample('yihetang', { openingText: '工作日 09:00–17:30\n节假日 10:20–21:45' })
  const revised = createCampusTurnAnswerer([changed])('平日和节假日晚上八点去益禾堂都还开吗？', now)
  assert.match(revised.text, /工作日.*20:00.*时段已结束/)
  assert.match(revised.text, /节假日.*20:00.*在登记时段内/)
})

test('同一简称用取件或购买意图定位，双方都提到、同名多店时仍澄清', () => {
  const station = sample('jd-express', { ...pickup.content, name: '青竹校园快递驿站', aliases: ['驿站'] })
  const kiosk = sample('jd-shop', { ...shop.content, name: '学校青竹小卖部', aliases: ['小卖部'] })
  const other = { ...pickup, id: 'other', content: { ...pickup.content, name: '新叶快递驿站' } }
  const read = createCampusTurnAnswerer([station, kiosk, other])
  dialogue([
    ['下午两点十分到青竹，取件来得及吗？', station, /14:10.*14:50.*40分钟/],
    ['晚上十点去青竹买毛巾，会扑空吗？', kiosk, /22:00.*浮动[\s\S]*库存/],
  ], read)
  for (const question of ['青竹晚上几点关？', '去青竹买水再取件，几点关门？', '不是去青竹买水，几点关门？'])
    assert.deepEqual(ids(read(question, now)).sort(), [station.id, kiosk.id].sort(), question)
  const duplicate = { ...kiosk, id: 'other-kiosk' }
  const uncertain = createCampusTurnAnswerer([kiosk, duplicate, station])('今晚十点到青竹买矿泉水，关门了吗？', now)
  assert.deepEqual(ids(uncertain).sort(), [duplicate.id, kiosk.id].sort())
  assert.doesNotMatch(uncertain.text, /浮动|时段内/)
})

test('先提到表上时刻再说何时到达，只在两段含义明确时推算', () => {
  const cafe = sample('campus-coffee', { openingText: '营业时间 07:10–19:15' })
  const read = createCampusTurnAnswerer([cafe, meal, study])
  dialogue([
    ['我看写着早上七点十分营业的咖啡店，晚上七点半过去还开吗？', cafe, /19:30.*已结束/],
    ['食堂早餐是七点就收了吗，我早上七点三刻才到。', meal, /07:45.*通常时段内/],
    ['晚上七点才回校，还能打到晚饭吗？去食堂。', meal, /19:00.*已过[\s\S]*晚到仍可能/],
    ['今晚打算在图书馆待到九点一刻，可以吧', study, /21:15.*登记时段内/],
  ], read)
  for (const question of ['图书馆从七点半到八点半开吗', '图书馆八点或者九点过去能进吗', '咖啡店早上七点开门，还是八点开门？', '图书馆八点开门，到晚上八点都开放吗', '图书馆早八点开门，晚上十点关门吗'])
    assert.doesNotMatch(read(question, now).text, /还没到|时段内|已结束/, question)
})

test('指明平常工作日才按该类判断，普通周末、临时调休和未说明的日期不能代入', () => {
  for (const q of ['奶茶平常星期四晚上八点一刻去买还开吗？', '奶茶周一晚上八点一刻，按正常上课的周一算还开吗？']) {
    const result = ask(q, now)
    assert.match(result.text, /工作日.*20:15.*登记时段内/, q)
    assert.doesNotMatch(result.text, /节假日/)
  }
  for (const q of ['奶茶普通星期天晚上八点一刻开吗？', '奶茶周三晚上八点一刻开吗？', '奶茶调休的周三晚上八点一刻开吗？'])
    assert.doesNotMatch(ask(q, now).text, /20:15.*时段内/, q)
})

test('说明出发时间后再问两处谁先开门，按两处资料比较，不承诺有座', () => {
  const cafe = sample('campus-coffee', { openingText: '营业时间 08:35–19:15' })
  const read = createCampusTurnAnswerer([cafe, study])
  const q = '我想早八点去看会书，咖啡店跟图书馆哪家先开？'
  const result = read(q, now)
  assert.deepEqual(ids(result), [cafe.id, study.id])
  assert.match(result.text, /08:35[\s\S]*08:15[\s\S]*学校图书馆先开门/)
  assert.doesNotMatch(result.text, /有座|可以自习/)
  assert.doesNotMatch(read('暑假早上八点，咖啡店和图书馆哪家先开？', now).text, /先开门/)
})

test('选定同品牌地点后可追问最早时段，比较只用原来两处的当前资料', () => {
  const first = '京东几点打烊？'
  const selected = '领件那个，晚上七点一刻去呢？'
  const am = '明早第一趟过去，最早几点？'
  const compare = '那边卖零食的那个比它早开多少分钟？'
  const previous = followUpContext(first, ask(first, now))
  const chosen = ask(selected, now, previous)
  assert.deepEqual(ids(chosen), [pickup.id])
  const prior = followUpContext(selected, chosen)
  const morning = ask(am, now, prior)
  assert.deepEqual(ids(morning), [pickup.id])
  assert.match(morning.text, /09:10/)
  assert.deepEqual(ids(ask('明早第一趟公交几点？', now, prior)), [])
  const context = followUpContext(am, morning)
  const both = ask(compare, now, context)
  assert.deepEqual(ids(both).sort(), [shop.id, pickup.id].sort())
  assert.match(both.text, /小卖部约07:20.{1,20}驿站09:10.{1,10}早开约1小时50分钟/)
  const changed = sample('jd-shop', { openingText: '营业时间 09:25–21:00' })
  const later = createCampusTurnAnswerer([changed, pickup])(compare, now, context)
  assert.match(later.text, /09:25.{1,20}09:10.{1,10}晚开15分钟/)
  const elsewhere = ask('松林市场卖零食那家比它早开多久？', now, context)
  assert.doesNotMatch(elsewhere.text, /1小时50分钟|07:20/)
  const other = { ...shop, id: 'new-shop' }
  for (const replacement of [{ ...shop, state: 'withdrawn' }, sample('jd-shop', { dataStatus: 'pending' }), sample('jd-shop', { notes: '临时调整时段。' }), sample('jd-shop', { openingText: '上午 07:00–13:00\n下午 12:45–21:00' })]) {
    const read = createCampusTurnAnswerer([replacement, pickup, other])
    const answer = read(compare, now, context)
    assert.deepEqual(ids(answer), [])
    assert.doesNotMatch(answer.text, /07:20|1小时50分钟/)
  }
})

test('店名末字同音时仅把唯一地点作为候选，改口时仍说明条件并重读营业时段', () => {
  const counter = sample('yihetang', { ...tea.content, name: '合欢堂', aliases: ['奶茶'] })
  const read = createCampusTurnAnswerer([counter, study])
  const q = '我先去合欢糖，平常周四有多晚关？'
  assert.equal(isCampusQuestion(q), true)
  const first = read(q, now)
  assert.deepEqual(ids(first), [counter.id])
  assert.match(first.text, /如果.*合欢堂.*工作日.*20:45/)
  assert.doesNotMatch(first.text, /19:30/)
  const previous = followUpContext(q, first)
  const correction = '我说错了，是放假的节日，那个点还开不？按七点四十算'
  const revised = read(correction, now, previous)
  assert.match(revised.text, /如果.*合欢堂.*节假日.*19:40.*结束[\s\S]*19:30/)
  assert.doesNotMatch(revised.text, /20:45/)
  assert.match(revised.text, /若指 07:40.*若指 19:40[\s\S]*以现场实际为准/)
  assert.deepEqual(ids(read('换到松林小卖部，节假日晚上八点还开吗？', now, previous)), [])
  const longer = { ...counter, content: { ...counter.content, openingText: '工作日 10:00–18:30\n节假日 11:15–20:20' } }
  const changed = createCampusTurnAnswerer([longer])(correction, now, previous)
  assert.match(changed.text, /19:40.*时段内/)
  const copy = { ...counter, id: 'another' }
  for (const entries of [[copy], [counter, copy], [{ ...counter, state: 'withdrawn' }]]) {
    const current = createCampusTurnAnswerer(entries)
    assert.deepEqual(ids(current(correction, now, previous)), [])
  }
  const exact = { ...copy, content: { ...copy.content, name: '合欢糖', aliases: [], openingText: '营业时间 10:00–17:30' } }
  const named = createCampusTurnAnswerer([counter, exact])(q, now)
  assert.deepEqual(ids(named), [exact.id])
  assert.match(named.text, /17:30/)
  assert.deepEqual(ids(read('我先去合欢村，平常周四有多晚关？', now)), [])
})
