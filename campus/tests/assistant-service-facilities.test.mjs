import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const now = new Date('2026-12-28T08:30:00+08:00')
function service(id, category, name, aliases, openingText, extra = {}) {
  return {
    id,
    kind: 'service',
    state: 'published',
    revision: 1,
    applicableTo: '合成校区',
    content: { id, category, name, aliases, dataStatus: 'verified', summary: '查询服务时间', openingText, ...extra },
  }
}
const library = service('study', 'study', '合成图书馆', ['图书馆'], '开放时间 08:10–21:40')
const station = service('pickup', 'express', '青竹校园快递驿站', ['驿站', '取快递'], '上午 09:20–12:40\n下午 14:35–18:50', { phone: '合成热线甲' })
const shop = service('shop', 'living', '学校青竹小卖部', ['小卖部'], '营业时间 07:10–22:15')
const ask = createCampusTurnAnswerer([library, station, shop])
const ids = answer => answer.sources.map(s => s.sourceId)
const revise = (row, fields) => ({ ...row, revision: 2, content: { ...row.content, ...fields } })

function step(read, q, venue, expected, previous) {
  const answer = read(q, now, previous)
  assert.equal(isCampusQuestion(q, previous), true, q)
  assert.deepEqual(ids(answer), [venue.id], q)
  assert.match(answer.text, expected, `${q} → ${answer.text}`)
  return followUpContext(q, answer)
}

test('演示台保存的核验选项只供编辑，问答不能据此确认地点、电话或时段', () => {
  const name = '松影装帧室'
  const question = `${name}几点关门？`
  for (const dataStatus of ['verified', 'collected']) {
    const demo = service('demo_material_print', 'study', `演示 · ${name}`, [name], '营业时间 07:00–19:00', { dataStatus, phone: '合成热线丙', location: '合成楼七层' })
    const read = createCampusTurnAnswerer([demo, shop])
    const reply = read(question, now)
    assert.deepEqual(ids(reply), [demo.id])
    assert.match(reply.text, /演示/)
    const context = followUpContext(question, reply)
    for (const q of ['那周日呢', '有电话吗', `${name}的位置`, `${name}能打印吗`]) {
      const next = read(q, now, context)
      assert.deepEqual(ids(next), [demo.id], q)
      assert.doesNotMatch(next.text, /07:00|19:00|合成热线丙|合成楼七层/, q)
    }
    assert.doesNotMatch(read(`${name}和小卖部哪家先关门？`, now).text, /19:00|先关门/)
    assert.equal(demo.content.dataStatus, dataStatus)
  }
})

test('同名服务的正式时段与演示出处按选中记录区分，不随目录顺序改变', () => {
  const name = '松影装帧室'
  const official = service('studio', 'study', name, [], '营业时间 10:00–21:00')
  const demo = service('demo_material_studio', 'study', `演示 · ${name}`, [name], '营业时间 07:00–19:00')
  for (const rows of [[official, demo], [demo, official]]) {
    const read = createCampusTurnAnswerer(rows)
    const previous = step(read, `${demo.content.name}几点关门？`, demo, /演示/)
    step(read, `${name}几点关门？`, official, /21:00/, previous)
  }
})

test('指定承运方的寄件能力不能用取件、其他承运方或普通寄件说明代答', () => {
  const q = '学校驿站可以寄青鸟快递回家吗'
  const previous = step(ask, q, station, /没有写明.*青鸟.*寄件/)
  for (const notes of ['可寄件。', '青鸟包裹仅取件，支持普通寄件。', '可寄松鼠快递。']) {
    const read = createCampusTurnAnswerer([revise(station, { notes })])
    assert.match(read(q, now).text, /没有写明.*青鸟.*寄件/)
  }
  const read = createCampusTurnAnswerer([revise(station, { notes: '周一不办理青鸟寄件。' })])
  step(read, '驿站能寄青鸟回家吗', station, /周一不办理青鸟寄件/)
  step(read, '那改寄松鼠呢', station, /没有写明.*松鼠.*寄件/, previous)
})

test('续借次数和讨论空间各自核对原文，不能拿借期、其他房间或开馆时间代答', () => {
  const q = '图书馆的书最多能续借几回呀'
  const prior = step(ask, q, library, /没有写明.*续借次数/)
  const room = '里面有几个人可以一起讨论的房间吗'
  step(ask, room, library, /没有写明.*讨论/, prior)
  const wrong = createCampusTurnAnswerer([revise(library, { notes: '普通书可借三十天。每次续借七天。阅览室须安静。' })])
  assert.match(wrong(q, now).text, /没有写明.*续借次数/)
  assert.match(wrong(room, now, prior).text, /没有写明.*讨论/)
  const known = createCampusTurnAnswerer([revise(library, { notes: '可续借两次，逾期除外。三楼有小组讨论室。' })])
  step(known, q, library, /续借两次，逾期除外/)
  step(known, room, library, /三楼有小组讨论室/, prior)
})

test('借推车后只给当前已发布的服务点业务电话，换店、撤回、个人联系和待核实均不能沿用', () => {
  const first = step(ask, '驿站下午几点取件', station, /14:35/)
  const q = '箱子太重了，那里有手推车能借吗'
  const prior = step(ask, q, station, /没有写明.*推车/, first)
  const contact = '那给我个电话我自己问问'
  step(ask, contact, station, /合成热线甲/, first)
  const other = step(ask, '小卖部几点打烊', shop, /22:15/, prior)
  step(ask, contact, shop, /没有.*电话/, other)
  const current = createCampusTurnAnswerer([revise(station, { phone: '合成热线乙', notes: '推车可借用，限一小时。' })])
  step(current, q, station, /推车可借用，限一小时/, first)
  step(current, contact, station, /合成热线乙/, prior)
  for (const row of [
    { ...station, state: 'withdrawn' },
    revise(station, { dataStatus: 'pending' }),
    revise(station, { dataStatus: 'demo' }),
    revise(station, { phone: undefined, notes: '工作人员电话为合成热线丙。' }),
  ]) {
    const read = createCampusTurnAnswerer([row, { ...station, id: 'other' }])
    assert.doesNotMatch(read(contact, now, prior).text, /合成热线/)
  }
  for (const other of ['那给我店员电话', '想问快递员的手机号', '给我室友电话', '那给我青松物业电话']) {
    const denied = ask(other, now, prior)
    assert.deepEqual(ids(denied), [])
    assert.doesNotMatch(denied.text, /合成热线/)
  }
})

test('推车经过和借用推车是两件事，续借日期和续借次数不能相互代替', () => {
  assert.match(ask('我推车过去，驿站几点关门？', now).text, /18:50/)
  const read = createCampusTurnAnswerer([revise(library, { notes: '可以续借一次。' })])
  assert.match(read('图书馆最多能续借多少天', now).text, /没有写明.*续借期限/)
  const dateOnly = createCampusTurnAnswerer([revise(library, { notes: '允许续借两周。' })])
  const prior = step(dateOnly, '图书馆可以续借多少天', library, /续借两周/)
  step(dateOnly, '那最多续借几次', library, /没有写明.*续借次数/, prior)
})

test('省略驿站追问中间等候，只按当前资料中的时段计算，换事或撤回不借用', () => {
  const context = step(ask, '驿站上午营业到几点', station, /12:40/)
  const q = '我一点二十才走得开，那要等到几时'
  const gap = step(ask, q, station, /13:20.*14:35.*1小时15分钟/, context)
  const cart = step(ask, '有手推车可借吗', station, /没有写明.*推车/, gap)
  step(ask, '给我个电话我自己问下', station, /合成热线甲/, cart)
  const read = createCampusTurnAnswerer([revise(station, { openingText: '上午 09:00–13:00\n下午 14:10–17:40' })])
  step(read, '我13:30下课，还得等多久？', station, /13:30.*14:10.*40分钟/, context)
  assert.deepEqual(ids(createCampusTurnAnswerer([shop])(q, now, context)), [])
  for (const other of ['去另一家超市一点半要等多久？', '我下午两点有比赛，要等到几时？'])
    assert.ok(!ids(ask(other, now, context)).includes(station.id))
})

test('共同简称不能优先匹配带学校前缀的店，澄清后顺路取件沿用早晚，改口覆盖旧时段', () => {
  const q = '学校青竹晚上最晚到几点'
  const pair = ask(q, now)
  assert.deepEqual(ids(pair).sort(), [station.id, shop.id].sort())
  const direct = ask('学校青竹几点开？', now)
  assert.deepEqual(ids(direct).sort(), [station.id, shop.id].sort())
  assert.deepEqual(ids(ask('学校青竹小卖部几点开？', now)), [shop.id])
  const previous = step(ask, '我想买零食的', shop, /22:15/, followUpContext(q, pair))
  const change = '我还得顺路拿个快递，七点一刻能赶得上吗'
  step(ask, change, station, /19:15.*时段已结束/, previous)
  assert.doesNotMatch(ask(change, now, previous).text, /07:15|22:15/)
  const short = step(ask, '小卖部', shop, /22:15/, followUpContext(q, pair))
  assert.doesNotMatch(ask(change, now, short).text, /07:15/)
  const morning = step(ask, '我指买零食的，早上几点开', shop, /07:10/, followUpContext(q, pair))
  assert.doesNotMatch(ask(change, now, morning).text, /19:15/)
  step(ask, '顺便领个包裹，明早九点半能取吗', station, /09:30.*时段内/, previous)
  const other = { ...station, id: 'other', content: { ...station.content, name: '合成快递站', openingText: '07:00–23:00' } }
  const revised = revise(station, { openingText: '08:00–20:20' })
  step(createCampusTurnAnswerer([shop, revised, other]), change, station, /19:15.*时段内/, previous)
  const gone = createCampusTurnAnswerer([shop, other])(change, now, previous)
  assert.deepEqual(ids(gone), [])
  assert.doesNotMatch(gone.text, /23:00|18:50/)
  assert.deepEqual(ids(ask('改到星云驿站拿快递，七点一刻还开吗', now, previous)), [])
})

test('用存放包裹澄清同名地点，沿用原问题，改问寄件或换地点时重新查证', () => {
  const first = '校内青竹晚上开到几点啊'
  const pair = ask(first, now)
  assert.deepEqual(ids(pair).sort(), [station.id, shop.id].sort())
  const previous = followUpContext(first, pair)
  const selected = step(ask, '我说的是寄放包裹那个', station, /18:50/, previous)
  step(ask, '改问买零食那家', shop, /22:15/, selected)
  step(ask, '换成图书馆几点开', library, /08:10/, selected)
  step(ask, '那里能寄包裹吗？', station, /没有写明.*寄件/, selected)
  for (const q of ['不是寄放包裹那个', '那个能寄包裹吗', '寄放包裹的那家卖不卖胶带？'])
    assert.doesNotMatch(ask(q, now, previous).text, /18:50|22:15|有货/, q)
})

test('澄清沿用原问的到达时刻，只核对原来的候选地点及最新时段', () => {
  const q = '校内青竹晚上七点一刻还开吗'
  const previous = followUpContext(q, ask(q, now))
  const next = '我指放包裹的那家'
  step(ask, next, station, /19:15.*时段已结束/, previous)
  const revised = revise(station, { openingText: '09:10–19:20' })
  const other = service('other', 'express', '合成收件处', ['放包裹'], '08:00–20:15')
  step(createCampusTurnAnswerer([other, shop, revised]), next, revised, /19:15.*时段内/, previous)
  assert.deepEqual(ids(createCampusTurnAnswerer([other, shop])(next, now, previous)), [])
})

test('遇到放节假日、普通周六、晚到供餐的口语问句也进入问答，各取对应依据', () => {
  const cafe = service('cafe', 'dining', '松溪奶茶店', ['奶茶店'], '工作日 09:15–20:15\n节假日 11:10–18:25')
  const meal = service('meal', 'dining', '合成食堂', ['食堂'], '午餐约11:20–12:50\n晚餐约16:50–18:40', { notes: '晚到仍有可能买到饭，供应以现场为准。' })
  const read = createCampusTurnAnswerer([cafe, meal])
  const first = step(read, '奶茶店工作日几点开？', cafe, /09:15/)
  const holiday = '那放节假日的话呢'
  step(read, holiday, cafe, /节假日.*11:10/, first)
  assert.doesNotMatch(read(holiday, now, first).text, /09:15/)
  step(read, '奶茶店每周六都按节假日时间收工吗', cafe, /没有单列.*周六/)
  step(read, '如果七点才回校，食堂晚上一定没饭了？', meal, /19:00.*已过[\s\S]*晚到仍有可能/)
})

test('按商品用途澄清小卖部，再改问取件和保管费，不能用开门时段保证有货或免费', () => {
  const store = revise(shop, { openingText: '约07:10开始营业\n晚上约21:30–22:00关门' })
  const read = createCampusTurnAnswerer([store, station])
  const start = '学校青竹几点关门？'
  const choices = followUpContext(start, read(start, now))
  const visit = '买洗衣液的那个，晚上九点四十还来得及吗？'
  const previous = step(read, visit, store, /21:40.*浮动.*无法确定/, choices)
  assert.match(read(visit, now, choices).text, /库存未核实/)
  const changed = step(read, '换成取件那家，最晚呢？', station, /18:50/, previous)
  const cost = '留在那里两天收保管费吗？'
  step(read, cost, station, /没有写明.*保管.*费用/, changed)
  assert.doesNotMatch(read(cost, now, changed).text, /18:50|21:30|免费/)
})

test('改问领件只重查上轮候选，新增的同类站点不能替代已撤回的来源', () => {
  const q = '学校青竹几点关门？'
  const previous = step(ask, '小卖部', shop, /22:15/, followUpContext(q, ask(q, now)))
  const change = '改问领件那家，下午最晚到几点？'
  const other = service('other', 'express', '白云快递驿站', ['驿站', '取快递'], '08:00–23:00')
  const revised = revise(station, { openingText: '08:00–19:15' })
  step(createCampusTurnAnswerer([shop, revised, other]), change, station, /19:15/, previous)
  const afterRemoval = createCampusTurnAnswerer([shop, other])
  for (const followup of [change, '换成取快递那家，下午最晚呢？']) {
    const gone = afterRemoval(followup, now, previous)
    assert.deepEqual(ids(gone), [], followup)
    assert.doesNotMatch(gone.text, /18:50|19:15|23:00/)
  }
  step(afterRemoval, '换成白云快递驿站，几点关门？', other, /23:00/, previous)
})

test('购票、叫车、否定和指明其他店都不能据此选中小卖部或驿站', () => {
  const q = '学校青竹几点关门？'
  const previous = followUpContext(q, ask(q, now))
  const tea = service('tea', 'dining', '白云奶茶店', ['奶茶店', '奶茶'], '10:15–20:00')
  const read = createCampusTurnAnswerer([shop, station, tea])
  for (const question of [
    '买车票的那个，几点关？',
    '叫车的那个，几点停？',
    '买饭卡的那个，几点关？',
    '买保险的那个，几点关？',
    '不是取件那家，几点关？',
    '不是买纸巾的那个，几点关？',
    '取件那家，能寄存行李吗？',
    '买牙膏的那家，能寄存行李吗？',
  ])
    assert.deepEqual(ids(read(question, now, previous)), [], question)
  step(read, '买纸巾的那个，几点关？', shop, /22:15/, previous)
  step(read, '买牙膏的那个', shop, /22:15/, previous)
  step(read, '取件那家呢？', station, /18:50/, previous)
  step(read, '买完东西了，换成取件那家，最晚呢？', station, /18:50/, previous)
  assert.deepEqual(ids(read('买纸巾的那个，几点关？', now)), [])
  step(read, '换成白云奶茶店，几点关门？', tea, /20:00/, previous)
})
