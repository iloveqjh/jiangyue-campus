import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { CAMPUS_SERVICE_MATERIALS: services } = await import('../src/data/campus-services.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const now = new Date('2026-12-27T08:00:00+08:00')
const library = services.find(row => row.id.endsWith('campus-library'))
const dining = services.find(row => row.id.endsWith('campus-canteen'))
const express = services.find(row => row.id.endsWith('jd-express'))
const tea = services.find(row => row.id.endsWith('yihetang'))
const ask = createCampusTurnAnswerer(services)
const ids = answer => answer.sources.map(s => s.sourceId)

test('省略地点时继承唯一来源，周末、节假日、换店分别判断', () => {
  let context
  for (const [q, venue, expected] of [
    ['图书馆几点开门', library, /08:00/],
    ['几点关门', library, /22:00/],
    ['周末呢', library, /没有单列.*周六.*周日/],
    ['要预约吗', library, /没有写明.*预约/],
    ['那奶茶几点关门', tea, /21:30/],
    ['节假日呢', tea, /节假日.*20:30/],
    ['周日开吗', tea, /没有单列.*周日/],
  ]) {
    assert.equal(isCampusQuestion(q, context), true, q)
    const answer = ask(q, now, context)
    assert.deepEqual(ids(answer), [venue.id], q)
    assert.match(answer.text, expected, q)
    context = followUpContext(q, answer)
  }
})

test('时段或简介不能证明打印、预约、付款及代取', () => {
  for (const [q, row, topic] of [
    ['图书馆能打印吗', library, /打印/],
    ['图书馆借书要预约吗', library, /预约/],
    ['没带校园卡食堂能用手机付吗', dining, /手机|支付/],
    ['饭堂支不支持微信支付', dining, /微信/],
    ['食堂现在可以用支付宝扫码吗', dining, /支付宝/],
    ['驿站可以代取吗', express, /代取|代领/],
  ]) {
    const reply = ask(q, now)
    assert.equal(isCampusQuestion(q), true, q)
    assert.deepEqual(ids(reply), [row.id], q)
    assert.match(reply.text, /没有写明|未登记|未说明/, q)
    assert.match(reply.text, topic, q)
  }
})

test('修订原文有条件时保留限制，不把他店或另一种支付方式算作证据', () => {
  const source = { ...library, revision: 2, content: { ...library.content, notes: '阅览室无需预约。隔壁文印店可打印。' } }
  const meal = { ...dining, revision: 2, content: { ...dining.content, notes: '仅二楼档口支持微信支付，其他窗口只刷卡。' } }
  const pickup = { ...express, revision: 2, content: { ...express.content, notes: '仅限本人领取，不允许代取。' } }
  const read = createCampusTurnAnswerer([source, meal, pickup])
  assert.match(read('图书馆要预约吗', now).text, /无需预约/)
  assert.match(read('图书馆可以打印吗', now).text, /没有写明.*打印/)
  assert.match(read('饭堂能刷微信吗', now).text, /仅二楼.*微信支付.*其他窗口/)
  assert.match(read('饭堂可以支付宝付款吗', now).text, /没有写明.*支付宝/)
  const first = '没带校园卡食堂能用手机付吗'
  const next = '饭堂支不支持微信支付'
  const answer = read(next, now, followUpContext(first, read(first, now)))
  assert.match(answer.text, /仅二楼.*微信支付/)
  const context = followUpContext(next, answer)
  for (const q of ['那支付宝呢', '食堂现在可以用支付宝扫码吗']) {
    assert.equal(isCampusQuestion(q, context), true)
    assert.match(read(q, now, context).text, /没有写明.*支付宝/)
  }
  assert.equal(isCampusQuestion('食堂几时开饭，晚餐呢', context), true)
  assert.match(read('驿站能代取快递吗', now).text, /不允许代取/)
})

test('先问取件和代取，再核对公开电话，换地点不带出旧号码', () => {
  const first = '驿站几点开门？'
  const next = '能让同学替我拿吗'
  const pending = ask(next, now, followUpContext(first, ask(first, now)))
  assert.match(pending.text, /没有写明.*代/)
  const context = followUpContext(next, pending)
  const lookup = '那联系电话呢'
  const missing = ask(lookup, now, context)
  assert.deepEqual(ids(missing), [express.id])
  assert.match(missing.text, /没有.*电话/)
  const demoPhone = '演示分机 A12'
  const read = createCampusTurnAnswerer([{ ...express, content: { ...express.content, phone: demoPhone } }, library])
  const phone = read(lookup, now, context)
  assert.ok(phone.text.includes(demoPhone))
  assert.equal(isCampusQuestion('那联系电话呢', context), true)
  const other = read('图书馆的电话是多少？', now, followUpContext(lookup, phone))
  assert.deepEqual(ids(other), [library.id])
  assert.ok(!other.text.includes(demoPhone))
  assert.match(other.text, /没有.*电话/)
})

test('服务点办事地址、材料、费用逐项核实，不用早先资料答另一个项目', () => {
  const counter = { ...library, id: 'counter', content: { ...library.content, name: '合成补证窗口', aliases: [], summary: '请携带学生证原件到青竹楼 507 室，现场填写登记表。' } }
  const read = createCampusTurnAnswerer([counter])
  const first = '合成补证窗口在哪？'
  const where = read(first, now)
  assert.match(where.text, /青竹楼 507 室/)
  const next = '需要带什么材料？'
  const docs = read(next, now, followUpContext(first, where))
  assert.match(docs.text, /学生证原件/)
  const context = followUpContext(next, docs)
  assert.match(read('收费吗？', now, context).text, /没有写明.*收费/)
  assert.deepEqual(ids(read('助学金要准备什么材料？', now, context)), [])
})

test('未指明、重名、撤回与修订不能从别处补出时段', () => {
  const source = { ...library, id: 'synthetic-copy', applicableTo: '西区', content: { ...library.content, openingText: '10:00–15:30' } }
  const first = '图书馆几点开？'
  const prior = followUpContext(first, ask(first, now))
  const both = createCampusTurnAnswerer([library, source])
  const next = '几点关门？'
  assert.match(ask('那边几点关门呀', now).text, /哪个服务点/)
  assert.deepEqual(ids(both(next, now, followUpContext(first, both(first, now)))), [])
  assert.deepEqual(ids(createCampusTurnAnswerer([source])(next, now, prior)), [])
  assert.match(createCampusTurnAnswerer([source])('那周末呢', now, prior).text, /无法核对/)
  const revised = createCampusTurnAnswerer([{ ...source, id: library.id, revision: 2 }])
  assert.match(revised(next, now, prior).text, /15:30/)
  assert.doesNotMatch(revised('节假日呢', now, prior).text, /22:00/)
  assert.deepEqual(ids(ask('新教学楼几点关门？', now, prior)), [])
})

test('保管和代取各自核对凭据，记得地点但不沿用上轮事项', () => {
  const first = '京东快递最晚几点取件？'
  const prior = ask(first, now)
  assert.deepEqual(ids(prior), [express.id])
  assert.match(prior.text, /19:30/)
  let previous = followUpContext(first, prior)
  for (const [q, topic] of [
    ['我能叫室友顺手拿回去吗', /代领/],
    ['最多能存几天', /保管/],
    ['那过期保管要收费吗', /保管.*费/],
    ['能提前约吗', /预约/],
    ['下午呢', /15:00/],
  ]) {
    assert.equal(isCampusQuestion(q, previous), true, q)
    const result = ask(q, now, previous)
    assert.deepEqual(ids(result), [express.id], q)
    assert.match(result.text, topic, q)
    if (q !== '下午呢')
      assert.doesNotMatch(result.text, /09:30|查询取件/, q)
    previous = followUpContext(q, result)
  }
  const other = ask('我想替舍友拿快递，要带什么材料', now)
  assert.match(other.text, /代领.*材料/)
})

test('服务点的其他规则、邻铺说明不能推出保管、优惠和支付结论', () => {
  const coffee = services.find(row => row.id.endsWith('campus-coffee'))
  const revised = (row, notes) => ({ ...row, revision: 2, content: { ...row.content, notes } })
  const read = createCampusTurnAnswerer([
    revised(express, '仅本人领取，禁止代取。包裹保管三天，逾期退回。'),
    revised(coffee, '自带杯仅限周三优惠一元。隔壁面包店可扫码支付。'),
    revised(tea, '会员优惠限工作日。'),
  ])
  for (const [q, expected] of [
    ['京东快递最多存多久', /保管三天.*退回/],
    ['驿站可以让同学取吗', /禁止代取/],
    ['咖啡自带杯打折不', /仅限周三优惠一元/],
    ['在咖啡店用扫码支付行吗', /没有写明.*扫码/],
    ['益禾堂用自己的杯子打折吗', /没有写明.*自带杯.*优惠/],
  ]) {
    const answer = read(q, now)
    assert.match(answer.text, expected, q)
    assert.doesNotMatch(answer.text, /面包店|会员优惠/, q)
  }
})

test('切换营业时段和商家时，支付不覆盖凭证、预约、供餐、打烊或公交', () => {
  let previous
  for (const [q, row, expected] of [
    ['奶茶店接受现金吗', tea, /没有写明.*现金/],
    ['刷校园卡行吗', tea, /没有写明.*校园卡/],
    ['打烊是啥时候', tea, /21:30/],
    ['放假呢', tea, /节假日.*20:30/],
    ['图书馆可以刷校园卡进馆吗', library, /校园卡进馆/],
    ['现在能进吗', library, /22:00[\s\S]*(?:实际|实时|当日)/],
    ['食堂午饭供到啥时候', dining, /13:00/],
    ['晚饭呢', dining, /16:30/],
    ['可以刷脸付钱吗', dining, /没有写明.*刷脸/],
  ]) {
    assert.equal(isCampusQuestion(q, previous), true, q)
    const result = ask(q, now, previous)
    assert.deepEqual(ids(result), [row.id], q)
    assert.match(result.text, expected, q)
    previous = followUpContext(q, result)
  }
  for (const q of ['公交车可以刷脸付款吗', '907路能刷卡吗']) {
    const bus = ask(q, now, previous)
    assert.ok(!ids(bus).includes(dining.id), q)
    assert.doesNotMatch(bus.text, /食堂/, q)
  }
})

test('问时段后换地点只延续事项，未登记的品牌和新主题不借用上一家', () => {
  const first = '图书馆几点关门？'
  const context = followUpContext(first, ask(first, now))
  const q = '那京东快递站呢'
  assert.equal(isCampusQuestion(q, context), true)
  const station = ask(q, now, context)
  assert.deepEqual(ids(station), [express.id])
  assert.match(station.text, /19:30/)
  const previous = followUpContext(q, station)
  for (const next of ['北辰驿站几点开门', '换成星原快递能代领吗', '校外骑手能送外卖到学校门口吗', '学校有没有校园卡挂失说明']) {
    const response = ask(next, now, previous)
    assert.deepEqual(ids(response), [], next)
    assert.doesNotMatch(response.text, /13:00|19:30|京东|食堂/, next)
  }
  for (const next of ['我在驿站能取件吗', '学校驿站几点开门', '京东驿站下午几时营业', '那周末能不能取件']) {
    assert.deepEqual(ids(ask(next, now, previous)), [express.id], next)
  }
})

test('当日营业或库存不能仅凭门店的通常时段推断', () => {
  const shop = services.find(row => row.id.endsWith('jd-shop'))
  const result = ask('学校小卖部晚上十点还能买到东西吗', now)
  assert.deepEqual(ids(result), [shop.id])
  assert.match(result.text, /22:00–22:30/)
  assert.match(result.text, /浮动|当天/)
  assert.match(result.text, /库存|有货|在售/)
  const missed = ask('食堂七点一刻再去还有晚饭没', now)
  assert.match(missed.text, /19:00/)
  assert.match(missed.text, /现场/)
  const combined = ask('食堂的午餐和晚餐都几点开始？', now)
  assert.match(combined.text, /11:00[\s\S]*16:30/)
  const revised = { ...dining, content: { ...dining.content, openingText: '午餐 11:15–12:15\n周日暂停供餐' } }
  assert.match(createCampusTurnAnswerer([revised])('食堂午饭几点开始', now).text, /周日暂停供餐/)
})

test('明确的换题压过句尾的呢，地点别名本身不改变先前事项', () => {
  let previous
  for (const [q, place, check] of [
    ['京东驿站下午营业时间', express, /15:00/],
    ['我叫室友拿行吗', express, /代领/],
    ['算了，食堂早餐呢', dining, /06:30/],
    ['现在有些什么菜', dining, /菜单/],
    ['奶茶店能刷校园卡吗', tea, /校园卡/],
    ['换成食堂呢', dining, /校园卡/],
    ['晚餐四点过去有得吃了吗', dining, /16:30/],
    ['那图书馆今天还有空位吗', library, /实时.*[空余]位/],
  ]) {
    assert.equal(isCampusQuestion(q, previous), true, q)
    const response = ask(q, now, previous)
    assert.deepEqual(ids(response), [place.id], q)
    assert.match(response.text, check, q)
    previous = followUpContext(q, response)
  }
})

test('共用简称先澄清，用办事目的选店，时段从当前记录取', () => {
  const shop = services.find(row => row.id.endsWith('jd-shop'))
  const changed = { ...express, revision: 4, content: { ...express.content, openingText: '上午 08:30–12:00\n下午 14:30–18:45' } }
  const read = createCampusTurnAnswerer([shop, changed])
  const q = '学校的京东几点开？'
  const pair = read(q, now)
  assert.match(pair.text, /驿站.*小卖部|小卖部.*驿站/)
  assert.deepEqual(ids(pair).sort(), [shop.id, changed.id].sort())
  for (const [name, when] of [['小卖部', /07:00/], ['取件那个', /14:30/], ['卖零食的', /07:00/]]) {
    const previous = followUpContext(q, pair)
    assert.equal(isCampusQuestion(name, previous), true, name)
    assert.match(read(name, now, previous).text, when)
  }
  const pickup = '我说的是取件那个，下午两点过去行吗'
  const first = read(pickup, now, followUpContext(q, pair))
  assert.deepEqual(ids(first), [changed.id])
  assert.match(first.text, /12:00.*14:30/s)
  assert.doesNotMatch(first.text, /13:00|15:00/)
  const second = read('卖零食的那个呢？', now, followUpContext(pickup, first))
  assert.deepEqual(ids(second), [shop.id])
  assert.match(second.text, /07:00/)
  assert.match(ask('我想问一下，几点关门呢？', now).text, /哪个服务点/)
})

test('电话下单需要明确依据，单品价格、当日菜单与实时余位也要分别核对', () => {
  const coffee = services.find(row => row.id.endsWith('campus-coffee'))
  const sample = (row, notes) => ({ ...row, revision: 3, content: { ...row.content, notes } })
  const read = createCampusTurnAnswerer([
    sample(coffee, '冰美式每杯8元。仅支持到店下单。'),
    sample(tea, '工作日接受电话预订，需到店自取。'),
    sample(library, '自习室共70个座位。'),
    sample(dining, '上周菜单有番茄炒蛋。'),
  ])
  assert.match(read('咖啡店冰美式多少钱一杯？', now).text, /冰美式每杯8元/)
  const price = '咖啡店冰美式多少钱'
  const priced = read(price, now)
  assert.match(priced.text, /冰美式每杯8元/)
  assert.match(read('一杯拿铁几块钱？', now, followUpContext(price, priced)).text, /没有写明.*价格/)
  assert.match(read('学校食堂今天提供什么菜？', now).text, /菜单/)
  assert.doesNotMatch(read('学校食堂今天提供什么菜？', now).text, /番茄/)
  assert.doesNotMatch(read('图书馆现在还剩几个座位？', now).text, /70/)
  const first = '奶茶工作日晚上九点想去买，还开吗？'
  const hours = read(first, now)
  assert.doesNotMatch(hours.text, /库存/)
  const second = '放假那几天呢？'
  const next = read(second, now, followUpContext(first, hours))
  assert.match(next.text, /节假日.*11:00/)
  const q = '可以提前打电话订十杯吗'
  assert.match(read(q, now, followUpContext(second, next)).text, /工作日.*需到店自取/)
  assert.match(ask(q, now, followUpContext(second, next)).text, /没有写明.*电话预订/)
})

test('两处名称都明确时展示各自登记时段，下一轮不擅自选一家', () => {
  const coffee = services.find(row => row.id.endsWith('campus-coffee'))
  for (const [q, left, right] of [
    ['校园咖啡店跟图书馆哪个关得早', coffee, library],
    ['图书馆和咖啡店哪个先打烊？', library, coffee],
    ['益禾堂与学校图书馆哪家关门晚', tea, library],
  ]) {
    assert.equal(isCampusQuestion(q), true)
    const result = ask(q, now)
    assert.deepEqual(ids(result), [left.id, right.id], q)
    for (const row of [left, right])
      assert.ok(result.text.includes(row.content.name) && result.text.includes(row.content.openingText))
    if (left === tea)
      assert.doesNotMatch(result.text, /先关|更晚|更早|最晚/)
    else
      assert.match(result.text, /校园咖啡店先关门/)
    const next = ask('那几点开门', now, followUpContext(q, result))
    assert.deepEqual(ids(next), [])
    assert.match(next.text, /哪个服务点/)
  }
  const revised = { ...library, revision: 2, content: { ...library.content, openingText: '开放时间 09:00–18:30' } }
  const read = createCampusTurnAnswerer([coffee, revised])
  assert.match(read('学校图书馆跟咖啡店哪个关得早', now).text, /学校图书馆先关门/)
})

test('比较只用两份唯一且可核对的现行资料，重名、同一地点和未知门店继续澄清', () => {
  const coffee = services.find(row => row.id.endsWith('campus-coffee'))
  const q = '咖啡店和图书馆哪个先关门'
  for (const rows of [
    [coffee, library, { ...library, id: 'west-library', applicableTo: '西区' }],
    [coffee, { ...library, state: 'withdrawn' }],
    [coffee, { ...library, content: { ...library.content, dataStatus: 'pending' } }],
    [coffee, { ...library, content: { ...library.content, openingText: undefined } }],
  ]) {
    const result = createCampusTurnAnswerer(rows)(q, now)
    assert.deepEqual(ids(result), [])
    assert.match(result.text, /哪个服务点/)
    assert.doesNotMatch(result.text, /20:00|22:00/)
  }
  for (const other of ['图书馆和学校图书馆哪个先关门', '松石咖啡店跟图书馆哪个关得早'])
    assert.deepEqual(ids(ask(other, now)), [], other)
})

test('从预约追问桌数或座位时保留房间范围，换房间或门店会清除之前的范围', () => {
  let context
  for (const q of ['我想去图书馆，周末几点开', '工作日呢', '能提前预约研讨室不']) {
    const answer = ask(q, now, context)
    assert.deepEqual(ids(answer), [library.id])
    context = followUpContext(q, answer)
  }
  const desks = '有几张桌子'
  assert.equal(isCampusQuestion(desks, context), true)
  const response = ask(desks, now, context)
  assert.deepEqual(ids(response), [library.id])
  assert.match(response.text, /没有写明.*研讨室.*桌/)
  const revised = notes => createCampusTurnAnswerer([{ ...library, revision: 2, content: { ...library.content, notes } }])
  const read = revised('研讨室有8个座位。阅览室有12张桌子。')
  assert.match(read(desks, now, context).text, /没有写明.*研讨室.*桌/)
  assert.match(read('有多少个座位？', now, context).text, /研讨室有8个座位/)
  assert.match(read('阅览室有几张桌子', now, context).text, /阅览室有12张桌子/)
  const other = ask('咖啡店有几张桌子？', now, followUpContext(desks, response))
  assert.match(other.text, /咖啡店.*没有写明.*桌/)
  assert.doesNotMatch(other.text, /研讨室|图书馆/)
})

test('证件能否用于取件和是否必须携带分别核实，保留原文条件', () => {
  const q = '去驿站拿包裹要带身份证吗'
  const unknown = ask(q, now)
  assert.equal(isCampusQuestion(q), true)
  assert.deepEqual(ids(unknown), [express.id])
  assert.match(unknown.text, /没有写明.*拿包裹.*是否.*带身份证/)
  assert.match(ask('在图书馆借书需要带校园卡吗', now).text, /没有写明.*借书.*是否.*带校园卡/)
  const read = notes => createCampusTurnAnswerer([{ ...express, revision: 2, content: { ...express.content, notes } }])
  const rule = '凭身份证可以取件。'
  assert.equal(read(rule)('驿站可以凭身份证取件吗', now).text, rule)
  for (const note of [rule, '取件必须带学生证。开柜需带身份证。', '取件需带身份证照片。', '凭身份证取件也需要带学生证。'])
    assert.match(read(note)(q, now).text, /没有写明.*是否.*带身份证/)
  for (const note of ['取件需携带身份证，仅限本人。', '取件无需带身份证。'])
    assert.equal(read(note)(q, now).text, note)
})
