import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { searchResultDestination } = await import('../src/utils/search.ts')
const { SERVICE_IMAGES } = await import('../src/utils/service-images.ts')

const when = new Date('2026-11-28T10:00:00+08:00')
const realBusId = 'material_initial_campus-bus-907'
const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)

function assertSource(answer, materialId) {
  assert.ok(!answer.product, answer.text)
  assert.deepEqual(answer.sources.map(s => s.sourceId), [materialId], answer.text)
  assert.equal(searchResultDestination(answer.sources[0])?.url, `/pages/services/detail?id=${encodeURIComponent(materialId)}`)
}
function assertBoarding(answer) {
  assertSource(answer, realBusId)
  assert.match(answer.text, /三号门/)
  assert.match(answer.text, /右手|右侧|右边/)
  assert.match(answer.text, /让.{0,3}字牌/)
}
function previous(question, answer) {
  return { question, sourceIds: answer.sources.map(s => s.sourceId), tripContext: answer.tripContext }
}
function route(id, number, boarding, scope = '合成北区') {
  return {
    id,
    revision: 1,
    state: 'published',
    kind: 'service',
    applicableTo: scope,
    content: {
      id,
      name: `合成接驳 · ${number}路`,
      category: 'transport',
      dataStatus: 'verified',
      aliases: [`${number}路`, '合成展览馆'],
      summary: '合成展览馆接驳服务。',
      source: '虚构路线，用于测试',
      sections: [
        { title: '候车点', text: `从校门出来，到${boarding}候车。` },
        { title: '去合成展览馆', text: `乘${number}路，选择合成展览馆方向。` },
      ],
    },
  }
}

for (const question of ['去高铁站在哪等车', '想搭车去恩平站，上哪儿候车呀？', '去高铁站的公交在哪儿上车？']) {
  test(`没有上文或线路号仍能依据目的地回答：${question}`, () => {
    const answer = ask(question, when)
    assertBoarding(answer)
    assert.match(answer.text, /恩平高铁站方向/)
    assert.doesNotMatch(answer.text, /西门车站.{0,12}方向/)
  })
}

test('问下车站和经过几站，口语动词不算进目的地', () => {
  for (const q of ['从学校去昌大昌得坐几个站', '我在学校，去昌大昌坐到哪一站下？', '907去昌大昌需要搭多少站', '去昌大昌坐907路，乘到哪站下']) {
    const a = ask(q, when)
    assert.ok(isCampusQuestion(q), q)
    assertSource(a, realBusId)
    assert.match(a.text, /西门车站.*方向[\s\S]*坐4站.*望江府/u, q)
    assert.doesNotMatch(a.text, /恩平高铁站方向/)
  }
})

test('只从唯一有效的下车站括注辨认目的地，同名歧义和历史站点不能猜方向', () => {
  const known = ask('要去幸福百货，907车牌怎么选', when)
  assertSource(known, realBusId)
  assert.match(known.text, /西门车站.*方向[\s\S]*望江府/u)
  assert.doesNotMatch(known.text, /昌大昌|418米/)
  const walking = ask('下车后还走多远？', when, previous('要去幸福百货，907车牌怎么选', known))
  assert.doesNotMatch(walking.text, /昌大昌|418米/)
  assert.match(walking.text, /没有写明|无法确认/)
  const bus = route('stop-name', 637, '合成一号门')
  const [first, second] = ['展览馆', '科技馆'].map(name => ({
    title: `去合成${name}`,
    text: `乘637路，选合成${name}方向，在“艺术中心（合成剧院）站”下车。`,
  }))
  bus.content.sections.splice(1, 1, first, { ...second, title: `${second.title}（旧址）` })
  const q = '去合成剧院，637路车牌怎么选'
  const unique = createCampusTurnAnswerer([bus])(q, when)
  assertSource(unique, bus.id)
  assert.match(unique.text, /合成展览馆方向/)
  assert.doesNotMatch(createCampusTurnAnswerer([bus])('去合成剧院北楼，637路车牌怎么选', when).text, /合成展览馆方向/)
  bus.content.sections[2] = second
  const unclear = createCampusTurnAnswerer([bus])(q, when)
  assert.doesNotMatch(unclear.text, /合成(?:展览|科技)馆方向/)
  assert.match(unclear.text, /多[个条处]|哪一/)
})

test('线路发车时刻不能保证学生在本站可以上车', () => {
  const first = '907往西门车站方向的末班几点？'
  const earlier = previous(first, ask(first, when))
  for (const [q, context] of [['907首班七点二十五，我七点半在东门能坐上吗'], ['所以我在东门晚上十点一定能上车吧？', earlier]]) {
    const a = ask(q, when, context)
    assert.ok(isCampusQuestion(q, context), q)
    assertSource(a, realBusId)
    assert.match(a.text, /(?:线路|发车).*到站.*(?:保证|确认).*上车/)
    assert.match(a.text, /没有实时车辆位置.*掌上公交/u)
    assert.doesNotMatch(a.text, /\d\d:\d\d/u)
  }
})

test('直达或换乘资料缺失时说明缺的行程，不能答成在学校哪里候车', () => {
  for (const [q, missing] of [
    ['从南粤学院坐公交去广州南站怎么换乘', /换乘/],
    ['907可以直接坐到广州南站吗', /直达/],
    ['908路能坐到昌大昌吗', /线路/],
  ]) {
    const a = ask(q, when)
    assert.ok(!a.sources.length)
    assert.match(a.text, missing, q)
    assert.doesNotMatch(a.text, /候车点|恩平高铁站|西门车站/)
  }
})

test('站名检索、出校候车与返校下车分开，不从返校站名反推上车处', () => {
  const map = ask('我在三号门，地图上搜公交填哪个站名？', when)
  assertSource(map, realBusId)
  assert.match(map.text, /南粤学院东门/)
  assert.match(map.text, /站牌位置与实际候车点不同/)
  const home = ask('去学校的907路要在三号门下吗', when)
  assertSource(home, realBusId)
  assert.match(home.text, /学校东门站下车/)
  assert.match(home.text, /三号门.*(?:出发|候车)/)
  const back = ask('坐公交从昌大昌回学校该往哪里走', when)
  assertSource(back, realBusId)
  assert.match(back.text, /没有.*站台/)
  assert.doesNotMatch(back.text, /往西门车站方向/)
})

test('经停顺序、实际骑行规定和能否赶上返程都不能根据去程信息推断', () => {
  const order = ask('从南粤学院到昌大昌，去程先经过高铁站吗', when)
  assertSource(order, realBusId)
  assert.match(order.text, /方向/)
  assert.match(order.text, /西门车站.*方向[\s\S]*恩平高铁站方向/u)
  assert.match(order.text, /去昌大昌[^\n]*西门车站.*方向”。\n去恩平高铁站[^\n]*恩平高铁站方向/u)
  assert.match(order.text, /没有列出.*经停顺序/)
  const late = ask('晚上10点从高铁站出发还来得及搭907回学校吗', when)
  assertSource(late, realBusId)
  assert.match(late.text, /无法.*赶上/)
  assert.match(late.text, /线路.*西门车站.*22:00/)
  assert.match(late.text, /从恩平高铁站出发.*往西门车站方向/u)
  assert.doesNotMatch(late.text, /从学校出发|保证赶上/)
  const bike = ask('共享单车能从驿站骑到三号门吗', when)
  assert.equal(bike.sources.length, 0)
  assert.match(bike.text, /无法确认|不能.*确认/)
  assert.match(bike.text, /骑行/)
})

test('复述一个金额再问计费规则时，区分原文的参考价与未知计费方式', () => {
  const answer = ask('907路车费5块是按站收费还是全程统一的', when)
  assertSource(answer, realBusId)
  assert.match(answer.text, /参考票价2元/)
  assert.match(answer.text, /没有写明计费方式/)
  assert.doesNotMatch(answer.text, /5块/)
})

test('去昌大昌给商场方向和真实候车地标', () => {
  const answer = ask('我去昌大昌，坐公交在哪等车？', when)
  assertBoarding(answer)
  assert.match(answer.text, /西门车站/)
  assert.match(answer.text, /望江府/)
})

test('到达校外车站后问到校方向，不把车站当目的地', () => {
  for (const q of ['我坐高铁到恩平站，去学校坐哪个方向的907？', '从恩平高铁站去学校怎么坐车？', '在恩平站，坐907回学校在哪站下？', '刚到恩平高铁站，怎么去学校', '从恩平高铁站回学校能坐907吗']) {
    const answer = ask(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /西门车站方向/)
    assert.match(answer.text, /南粤学院东门/)
    assert.doesNotMatch(answer.text, /恩平高铁站方向|让.*字牌/)
    const next = ask('907 到学校是几点', when, previous(q, answer))
    assert.match(next.text, /未单独提供本站的到站时间.*掌上公交/u)
    assert.doesNotMatch(next.text, /开放时段|\d{2}:\d{2}/)
    const gate = ask('907路是走到东门那个站牌下等吗', when, previous('907 到学校是几点', next))
    assertBoarding(gate)
    assert.match(gate.text, /站牌位置与实际候车点不同/)
  }
  assert.deepEqual(ask('从恩平站坐999路去学校怎么坐？', when).sources, [])
  const mall = ask('从商场返校坐907要在哪等？', when)
  assert.match(mall.text, /没有写明.*方向/)
  assert.doesNotMatch(mall.text, /高铁站|往西门车站/)
  assert.doesNotMatch(ask('907可以直接坐到广州南站吗？', when).text, /让.*字牌|恩平高铁站方向/)
})

test('出站后用学院名称问回校，方向和下车站按返程原文，不直接反推站数', () => {
  for (const question of ['我刚出恩平高铁站，想回南粤学院，车头要写哪边？', '恩平站出来，去学校我该坐哪路车', '我在恩平站，回学校乘哪路公交']) {
    const answer = ask(question, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /西门车站方向/)
    assert.match(answer.text, /南粤学院东门/)
    assert.doesNotMatch(answer.text, /恩平高铁站方向|让.*字牌/)
    const stops = ask('坐几站呀？', when, previous(question, answer))
    assert.match(stops.text, /没有.*站数/)
    assert.doesNotMatch(stops.text, /坐1站|恩平高铁站方向/)
  }
  const elsewhere = ask('从别处的高铁站去学校，坐907哪边的车？', when)
  assert.doesNotMatch(elsewhere.text, /西门车站方向|恩平高铁站方向/)
  const outbound = ask('从南粤学院去恩平站在哪里等车？', when)
  assertBoarding(outbound)
  assert.match(outbound.text, /恩平高铁站方向/)
})

test('车费、支付方式、发车间隔和接驳时间分别查证', () => {
  for (const question of ['东门等907要隔多久才有一趟？', '907路多久一班？']) {
    const interval = ask(question, when)
    assertSource(interval, realBusId)
    assert.match(interval.text, /间隔.*掌上公交/)
    assert.doesNotMatch(interval.text, /\d分钟|\d:\d/)
  }
  const pay = ask('907车费可以刷卡吗？', when)
  assertSource(pay, realBusId)
  assert.match(pay.text, /没.*支付方式/)
  const connection = ask('最后一班907能在学校门口赶上晚上十点的高铁吗？', when)
  assertSource(connection, realBusId)
  assert.match(connection.text, /不能.*赶上|无法.*赶上/)
  assert.doesNotMatch(connection.text, /保证赶上|坐1站即可/)
})

test('学校全名和校门来自已发布别名，别的校区或出发地不借用方向', () => {
  const shuttle = route('out-of-town', 665, '青湖门')
  shuttle.content.aliases.push('青湖大学西门', '枫林站')
  shuttle.content.sections.push(
    { title: '返校', text: '从枫林站出发请选择青湖方向，在青湖大学西门下车。' },
    { title: '支付方式', text: '合成线路仅支持纸质票。' },
    { title: '发车间隔', text: '下午每小时一班。' },
  )
  const read = createCampusTurnAnswerer([...CAMPUS_SERVICE_MATERIALS, shuttle])
  const ride = read('在枫林站想回青湖大学，公交站台是在几号出口？', when)
  assertSource(ride, shuttle.id)
  assert.match(ride.text, /没有写明.*站台.*\n.*青湖方向/)
  assert.match(read('665路怎么付款', when).text, /纸质票/)
  assert.match(read('665路多久一班', when).text, /每小时一班/)
  for (const q of ['我在高铁站门外，怎么搭车回学校宿舍', '在恩平高铁站想回学校，公交站台是在几号出口', '从恩平高铁站到南粤学院东门，要坐过几个站']) {
    const answer = read(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /西门车站方向/)
    assert.doesNotMatch(answer.text, /恩平高铁站方向|让.*字牌/)
  }
})

test('线路资料无法保证本站时刻、行程时长或其他交通方式，不返回相似行程', () => {
  for (const q of ['我在学校七点半能坐上907吗', '学校东门的907路今天晚点了吗', '我等907已经20分钟了，现在离我还有几站']) {
    const answer = ask(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /掌上公交/)
    assert.doesNotMatch(answer.text, /始班07:25|坐1站/)
  }
  for (const q of ['从恩平站下车到学校要走路多久', '从学校坐907去高铁站是不是要36分钟']) {
    const answer = ask(q, when)
    assert.match(answer.text, /不能确定|不能确认|没有.*时长/)
    assert.doesNotMatch(answer.text, /坐4站|坐1站/)
  }
  for (const q of ['校门口打车去恩平高铁站多少钱', '校巴是从三号门直达高铁站吗']) {
    const answer = ask(q, when)
    assert.doesNotMatch(answer.text, /参考票价|坐1站|坐4站/)
  }
})

test('线路始发、途经站时刻与实时到站分别处理', () => {
  const schedule = ask('907开往西门车站末班是几点', when)
  assertSource(schedule, realBusId)
  assert.match(schedule.text, /西门车站.*22:00/)
  for (const q of ['907 到学校是几点', '907路什么时候到学校', '我在学校等907，车开到哪了']) {
    const answer = ask(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /掌上公交/)
    assert.doesNotMatch(answer.text, /开放时段|\d{2}:\d{2}/)
  }
})

test('站牌先读往哪个方向，起点和“那边”都不是目的地的一部分', () => {
  const question = '907从高铁站往西门车站那边，线路末班是几点？'
  const toWest = ask(question, when)
  assert.ok(isCampusQuestion(question))
  assertSource(toWest, realBusId)
  assert.match(toWest.text, /往西门车站.*末班22:00.*线路.*不能.*本站到站/)
  assert.doesNotMatch(toWest.text, /21:20|16:20/)
  const back = ask('那反方向的末班呢？', when, previous(question, toWest))
  assert.match(back.text, /往恩平高铁站.*末班21:20/)
  assert.doesNotMatch(back.text, /22:00/)
})

test('省略“路”问最晚还有车的时间，区分线路、候车点和实时车况', () => {
  const q = '907最晚几点还有车？'
  const hours = ask(q, when)
  assert.ok(isCampusQuestion(q))
  assertSource(hours, realBusId)
  assert.match(hours.text, /往恩平高铁站.*末班21:20/)
  assert.match(hours.text, /往西门车站.*末班22:00/)
  assert.match(hours.text, /线路.*不能.*本站到站/)
  assert.doesNotMatch(hours.text, /开放时段|16:20/)
  const prior = previous(q, hours)
  for (const question of ['907最晚几点还有车到东门？', '907最晚几点能在东门上车？']) {
    const stop = ask(question, when, prior)
    assertSource(stop, realBusId)
    assert.match(stop.text, /未单独提供本站.*掌上公交/)
    assert.doesNotMatch(stop.text, /\d{2}:\d{2}|开放时段/)
  }
  const live = ask('现在还要几分钟到站？', when, prior)
  assert.match(live.text, /没有实时.*掌上公交/)
  assert.doesNotMatch(live.text, /\d{2}:\d{2}/)
  const unknown = ask('999最晚几点还有车？', when, prior)
  assert.deepEqual(unknown.sources, [])
  assert.match(unknown.text, /线路.*班次/)
  assert.doesNotMatch(unknown.text, /\d{2}:\d{2}|候车点/)
  const library = ask('图书馆最晚几点关门？', when, prior)
  assertSource(library, 'material_initial_campus-library')
  assert.doesNotMatch(library.text, /末班|到站/)
})

test('问去车站要几站再追问最晚发车时间，沿用同一方向', () => {
  const start = '坐907去恩平站要几站？'
  const prior = previous(start, ask(start, when))
  const next = ask('那最晚几点还有车？', when, prior)
  assertSource(next, realBusId)
  assert.match(next.text, /恩平高铁站.*末班21:20/)
  assert.doesNotMatch(next.text, /22:00|开放时段/)
})

test('两端站名同时出现也只报所问方向，变更时刻和相似地名各自核对', () => {
  const bus = route('termini', 643, '合成蓝桥')
  const table = { title: '线路时段', text: '开往合成西站，首班06:12、末班20:52；开往合成展览馆，首班07:06、末班22:36。' }
  bus.content.sections.push(table)
  const read = () => createCampusTurnAnswerer([bus])
  const start = '643从合成展览馆出发往合成西站这边，最早几点发车？'
  const reply = read()(start, when)
  assertSource(reply, bus.id)
  assert.match(reply.text, /合成西站.*首班06:12/)
  assert.doesNotMatch(reply.text, /07:06|22:36/)
  const follow = '那最晚几点还有车？'
  table.text = table.text.replace('20:52', '21:03')
  const next = read()(follow, when, previous(start, reply))
  assert.match(next.text, /合成西站.*末班21:03/)
  assert.doesNotMatch(next.text, /20:52|22:36/)
  const opposite = read()('643从合成西站往合成展览馆方向，末班几点？', when)
  assert.match(opposite.text, /合成展览馆.*末班22:36/)
  assert.doesNotMatch(opposite.text, /21:03/)
  for (const place of ['合成西站那边广场', '新合成西站那边']) {
    const unknown = read()(`643往${place}，线路末班几点？`, when, previous(start, reply))
    assert.match(unknown.text, /没有确认.*方向/)
    assert.doesNotMatch(unknown.text, /\d{2}:\d{2}/)
  }
})

test('去程追问车费，再问返程，继续从同一条现行资料核对', () => {
  const first = '去恩平站怎么坐车'
  const context = previous(first, ask(first, when))
  for (const q of ['多少钱', '那车费几块钱？']) {
    assert.equal(isCampusQuestion(q, context), true)
    const fare = ask(q, when, context)
    assertSource(fare, realBusId)
    assert.match(fare.text, /参考票价2元.*实际/)
    assert.doesNotMatch(fare.text, /末班|16:20/)
    assert.deepEqual(fare.tripContext, context.tripContext)
    const back = ask('返程呢', when, previous(q, fare))
    assert.match(back.text, /学校东门站下车/)
    assert.match(back.text, /西门车站方向/)
    assert.deepEqual(createCampusTurnAnswerer([])(q, when, context).sources, [])
  }
  const coffee = ask('咖啡店一杯多少钱？', when, context)
  assert.doesNotMatch(coffee.text, /票价|907/)
  assertSource(ask('还有几分钟到这站', when, context), realBusId)
})

test('其他接驳线从自身原文取价，起点与目的地资料分开，未知时不给默认答案', () => {
  const shuttle = route('return-route', 621, '蓝桥')
  shuttle.content.sections.push({ title: '返校', text: '从合成展览馆返校，乘621路往湖滨广场方向，在北门下车。' })
  const first = '去合成展览馆怎么坐车？'
  const read = createCampusTurnAnswerer([shuttle])
  const context = previous(first, read(first, when))
  assert.match(read('车票多少钱？', when, context).text, /没有.*票价/)
  assert.match(read('从合成展览馆去学校坐哪个方向的车？', when).text, /湖滨广场方向/)
  shuttle.content.sections.push({ title: '票价', text: '单程 6 元，仅支持现金。' })
  assert.match(createCampusTurnAnswerer([shuttle])('多少钱？', when, context).text, /6 元.*现金/)
})

test('公交收费和乘车条件不通过普通票价或线路简介推断', () => {
  for (const [q, condition] of [
    ['907路要提前买票吗', /买票|购票/],
    ['907的学生票打几折', /优惠/],
    ['907路是按站收费的吗', /计费/],
    ['周日907路停运吗', /停运|调整/],
    ['去高铁站的907可以带大行李箱吗', /行李/],
    ['907能不能在我家门口临停', /停车|临停/],
  ]) {
    const a = ask(q, when)
    assertSource(a, realBusId)
    assert.match(a.text, /没有|未写|不能确认/, q)
    assert.match(a.text, condition, q)
    assert.doesNotMatch(a.text, /让.*字牌|参考票价/)
  }
  const a = ask('907路车费多少', when)
  const b = ask('可以微信扫码乘车吗', when, previous('907路车费多少', a))
  assert.match(b.text, /没有写明支付方式/)
  assertSource(b, realBusId)
  assert.doesNotMatch(ask('食堂能用微信吗', when, previous('可以微信扫码乘车吗', b)).text, /线路|运营方/)
})

test('辨别两种方向和下车后步行，不把下车站当成返程的上车站', () => {
  let context
  const read = (q) => {
    const a = ask(q, when, context)
    assertSource(a, realBusId)
    context = previous(q, a)
    return a.text
  }
  assert.match(read('去昌大昌坐哪路车'), /望江府/)
  assert.match(read('下车以后还要走几分钟'), /估算.*6分钟.*参考/)
  const home = ask('返回学校要几个站', when, context)
  assertSource(home, realBusId)
  assert.match(home.text, /没有写明返程站数/)
  assert.doesNotMatch(home.text, /4站/)
  const returning = read('那回来从哪站上车？')
  assert.match(returning, /没有写明返程具体.*站台/)
  assert.doesNotMatch(returning, /三号门|从恩平高铁站出发/)
  assert.match(read('下车的站名叫什么'), /南粤学院东门/)
  const duration = read('要坐多久')
  assert.match(duration, /不能确定.*实际时长/)
  assert.doesNotMatch(duration, /全程36分钟|4站/)
  const other = ask('那换另一路公交呢', when, context)
  assert.match(other.text, /线路号|哪条线路/)
  assert.deepEqual(other.sources, [])
})

test('从校园辨认车头、未知校门和未知经停站必须有原件支持', () => {
  const first = '从学校去高铁站怎么搭车'
  const a = ask(first, when)
  assertBoarding(a)
  const b = ask('这台车写西门车站，可以搭吗？', when, previous(first, a))
  assert.match(b.text, /另一方向.*恩平高铁站方向/)
  assert.match(ask('从宿舍如何走到上车点', when, previous(first, a)).text, /驿站/)
  assert.match(ask('能在学校北门上907吗', when).text, /没有确认.*校门/)
  assert.match(ask('一号门有907吗', when).text, /没有确认.*校门/)
  assert.match(ask('坐907怎么去合成剧场', when).text, /没有.*确认|未收录/)
  assert.match(ask('坐907能直达合成医院吗', when).text, /没有.*确认|未收录/)
  assert.match(ask('907路去学校要在三号门下吗', when).text, /东门站下车/)
})

test('追问初末班时丢弃否认的到站意思，区分当时截图与固定班次', () => {
  const q = '907几点到东门'
  const a = ask(q, when)
  assert.doesNotMatch(a.text, /21:20/)
  const b = ask('我问的不是到站，是去恩平高铁站方向的末班', when, previous(q, a))
  assert.match(b.text, /恩平高铁站.*21:20/)
  assert.match(ask('另一方向末班呢？', when, previous('去高铁站方向的末班', b)).text, /西门车站.*22:00/)
  assert.match(ask('907路16点20分每天都有吗？', when).text, /不作为固定班次/)
  assert.match(ask('高铁站方向的907路九点半还有吗', when).text, /21:20/)
})

test('只说上某路车也核对校外起点，换人追问不得沿用校园上车点', () => {
  const first = '我从学校上这趟车，到高铁站一共几站？'
  const ride = '从学校去高铁站坐907要坐几站？'
  const answer = ask(first, when, previous(ride, ask(ride, when)))
  assert.match(answer.text, /高铁站方向.*坐1站/)
  for (const q of [
    '从青榕广场去恩平高铁站，在哪儿上907？',
    '从青榕广场去恩平高铁站，在哪儿上907路？',
    '我朋友从校外的杏林公园去高铁站，他在哪上907？',
    '从合成车站到高铁站，哪里坐907',
    '我在校外的杏林公园，在哪上907去高铁站',
    '我在广场，在哪上907去商场？',
    '从青榕广场去恩平高铁站，在哪儿上公交？',
    '从青榕广场去高铁站从哪上',
    '我在青榕广场要去恩平高铁站，搭907应该在哪上？',
    '我朋友在杏林公园去高铁站，他在哪上907？',
    '我在校外的杏林公园，怎么搭上去高铁站的车？',
  ]) {
    for (const context of [undefined, previous(first, answer)]) {
      const reply = ask(q, when, context)
      assert.doesNotMatch(reply.text, /三号门|让.*字牌|坐1站/, q)
      assert.match(reply.text, /没有确认从你说的出发地/, q)
    }
  }
  assertBoarding(ask('从学校去恩平高铁站，在哪儿上907？', when))
  assertBoarding(ask('从学校去高铁站在哪里上907啊？', when))
  assert.doesNotMatch(ask('从青榕广场去高铁站，在哪上998？', when).text, /三号门|907/)
})

test('从宿舍或驿站出来问走到坐车的地方，需要步行段和真实候车点', () => {
  for (const q of ['我从宿舍出来，想走到坐907的地方，路怎么走呀', '从驿站出来，走到搭907的地方怎么走？']) {
    const a = ask(q, when)
    assertBoarding(a)
    assert.match(a.text, /驿站.*往右.*三号门[\s\S]*右手.*让/, q)
    assert.match(a.text, /站牌.*不同/, q)
  }
  for (const q of ['我从宿舍出来，想走到坐998的地方，路怎么走呀', '从校外的宿舍出来，走到坐907的地方怎么走？'])
    assert.doesNotMatch(ask(q, when).text, /三号门|让.*字牌/, q)
})

test('在学校编号门外等车可以查方向，不把同名校外门或站牌当上车点', () => {
  for (const q of ['我在学校三号门外等907去昌大昌，车头看哪个方向？', '我在校园三号门外等907路去昌大昌，车头看哪个方向？']) {
    const a = ask(q, when)
    assertSource(a, realBusId)
    assert.match(a.text, /西门车站.*方向[\s\S]*坐4站.*望江府/, q)
    assert.doesNotMatch(a.text, /没有确认从你说的出发地/, q)
  }
  for (const q of ['我在三号门外等907去高铁站，要坐几站？', '刚出学校三号门，去高铁站的907靠哪边等啊']) {
    const a = ask(q, when)
    assertBoarding(a)
    assert.match(a.text, /高铁站方向.*坐1站/, q)
  }
  for (const q of ['我在合成三号门外等907去高铁站，要坐几站？', '我在学校东门外等907去高铁站，要坐几站？', '我在学校十一号门外等907去高铁站，要坐几站？', '刚出学校十一号门，去高铁站的907靠哪边等啊', '校外青榕广场三号门外等907去高铁站怎么坐', '我在学校三号门外等998去高铁站，要坐几站？'])
    assert.doesNotMatch(ask(q, when).text, /坐1站|让.*字牌/, q)
})

test('起点在校外时，省略逗号也不能从校门起算或指去校内候车点', () => {
  for (const q of [
    '我在合成医院去高铁站走到哪能搭907',
    '我在合成医院，去高铁站走到哪能搭907',
    '我在合成医院直接去高铁站坐907，要坐几站？',
    '我现在在合成医院去高铁站坐哪路车？',
    '我在合成医院去商场，907坐几站？',
    '我在校外的宿舍去高铁站怎么搭907？',
  ]) {
    const result = ask(q, when)
    assert.doesNotMatch(result.text, /三号门|让.*字牌|坐[14]站|望江府/, q)
    assert.match(result.text, /没有确认从你说的出发地/, q)
  }
  for (const q of ['我在学校去高铁站走到哪能搭907', '从宿舍先往哪走才能去高铁站搭公交？', '我在学校直接去高铁站坐907，要坐几站？', '我在校园去高铁站坐907要几站', '我现在想去高铁站，907要坐几站？'])
    assert.match(ask(q, when).text, /高铁站方向.*坐1站/, q)
})

test('人在宿舍或驿站先问怎么走去搭车，校外或换路线不借用校内地标', () => {
  for (const q of [
    '我人还在宿舍，先往哪走才能搭上去高铁站的车',
    '我在宿舍，去高铁站坐907先往哪走？',
    '我在宿舍，去高铁站要在哪等907？',
    '在快递驿站，去高铁站坐907怎么走到上车点？',
  ]) {
    const a = ask(q, when)
    assertBoarding(a)
    assert.match(a.text, /驿站.*往右.*三号门/, q)
    assert.match(a.text, /高铁站方向/, q)
    assert.doesNotMatch(a.text, /没有确认.*出发地/, q)
  }
  for (const q of ['在校外的宿舍，去高铁站坐907先往哪走？', '我在合成同名驿站，先往哪走去高铁站坐907？', '在宿舍，去高铁站坐998怎么走？', '在宿舍，去合成医院坐907怎么走到上车点？'])
    assert.doesNotMatch(ask(q, when).text, /三号门|让.*字牌/, q)
})

test('从校内直接出发改目的地，起点不含出行方式，方向和时段跟着改', () => {
  const first = '从学校坐公交去昌大昌超市，该坐哪个方向，哪站下？'
  const count = '坐几站就要下了'
  const changed = '改主意了，还是从学校直接去高铁站，要坐几站'
  const prior = previous(first, ask(first, when))
  const answer = ask(count, when, prior)
  assert.match(answer.text, /坐4站.*望江府/)
  const trip = ask(changed, when, previous(count, answer))
  assertSource(trip, realBusId)
  assert.match(trip.text, /高铁站方向.*坐1站/)
  assert.doesNotMatch(trip.text, /坐4站|望江府/)
  const hours = ask('这个方向站牌上末班写的几点', when, previous(changed, trip))
  assert.match(hours.text, /高铁站.*末班21:20/)
  assert.doesNotMatch(hours.text, /22:00/)
  assert.doesNotMatch(ask('从合成北站直接去高铁站坐907，要坐几站', when).text, /三号门|坐1站/)
})

test('从宿舍和驿站走到上车点，未知起点不能复用校内步行指引', () => {
  for (const q of ['从宿舍去坐907，哪个门有站牌', '从驿站去等907该怎么走']) {
    const a = ask(q, when)
    assertBoarding(a)
    assert.match(a.text, /驿站.*往右.*三号门/)
  }
  const campus = route('no-walk', 788, '北环站')
  const other = createCampusTurnAnswerer([campus])('从宿舍去坐788，怎么走到上车点？', when)
  assert.doesNotMatch(other.text, /驿站|三号门/)
  assert.doesNotMatch(ask('从合成南区宿舍去等907该怎么走', when).text, /三号门|让.*字牌/)
})

test('目的地可按资料中的店名和分店匹配，未知分店和下一站不能借用附近估计', () => {
  const shop = ask('学校坐公交去昌大昌恩平店，坐几站在哪下', when)
  assertSource(shop, realBusId)
  assert.match(shop.text, /西门车站[\s\S]*4站.*望江府/)
  assert.doesNotMatch(ask('去昌大昌合成店要坐几站', when).text, /4站|望江府/)
  const walk = ask('907在望江府下车以后，到昌大昌走路大概还有多远？', when)
  assertSource(walk, realBusId)
  assert.match(walk.text, /估算.*418米.*6分钟.*参考/)
  const rail = ask('从学校到恩平高铁站坐907用坐几站？', when)
  assert.match(rail.text, /高铁站方向.*1站/)
  assert.doesNotMatch(ask('下车走到合成戏院需要几分钟', when, previous('到恩平站坐几站', rail)).text, /418米|6分钟/)
})

test('上车后接着问商场的站数与步行，改换线路不沿用原来商场', () => {
  const first = '坐907去商场，在东门站牌底下等吗'
  const ride = '我上车了，要数几站，到哪儿下啊？'
  const a = ask(first, when)
  const b = ask(ride, when, previous(first, a))
  const c = ask('下了车还要步行大概几分钟？', when, previous(ride, b))
  assertSource(b, realBusId)
  assert.match(b.text, /4站.*望江府/)
  assert.match(c.text, /估算.*6分钟/)
  assert.doesNotMatch(ask('我要换乘888路去合成商场', when, previous(ride, b)).text, /4站|望江府/)
})

test('问车头方向缺目的地先问清楚，线路末班不能用来保证到站', () => {
  const ambiguous = ask('出了学校坐907，应该上哪个方向那辆？', when)
  assert.match(ambiguous.text, /目的地|你要去哪/)
  const first = '站牌上907往恩平高铁站的线路最晚几点发车？'
  const a = ask(first, when)
  assertSource(a, realBusId)
  assert.match(a.text, /恩平高铁站.*21:20/)
  const b = ask('反方向的末班呢？', when, previous(first, a))
  assert.match(b.text, /西门车站.*22:00/)
  const c = ask('所以在东门晚上十点一定能上车吧？', when, previous('反方向的末班呢？', b))
  assert.match(c.text, /无法确认|不能.*到/)
  assert.doesNotMatch(c.text, /22:00/)
})

test('指向907原文的详情带有可打开的门岗和候车标志示意图', async () => {
  const answer = ask('907去恩平站，站在路牌边上对吗？', when)
  assertBoarding(answer)
  assert.match(answer.text, /站牌位置与实际候车点不同|不要只按站牌/)
  const cited = CAMPUS_SERVICE_MATERIALS.find(item => item.id === answer.sources[0].sourceId)
  const section = cited.content.sections.find(part => part.text.includes('让”字牌'))
  for (const key of ['gate3', 'yield-sign']) {
    assert.ok(section.images.includes(key))
    const bytes = await readFile(new URL(`../src${SERVICE_IMAGES[key].url}`, import.meta.url))
    assert.deepEqual([...bytes.subarray(0, 2)], [0xFF, 0xD8])
  }
})

for (const question of ['去高铁站的999路在哪等车？', '去机场的公交在哪等车？']) {
  test(`不把其他明确线路或目的地误配到907：${question}`, () => {
    const answer = ask(question, when)
    assert.ok(!answer.sources.some(s => s.sourceId === realBusId), answer.text)
    assert.doesNotMatch(answer.text, /让.{0,3}字牌|恩平高铁站方向/)
    assert.match(answer.text, /没|未|缺少|查不到|不清楚|无法|不能确认|请.{0,10}(?:提供|告诉|补充|确认|说明)/)
  })
}

test('问另一条线路的发车点不能沿用共享地标或上文的907来源', async () => {
  const first = '907 去恩平高铁站在哪等车？'
  const context = previous(first, ask(first, when))
  for (const question of [
    '那999路也从三号门发车吗？',
    '新开的999路也在三号门发车吗？',
    '那条９９９路也由三号门始发吗？',
    '999路三号门发车吗？',
    '999路的发车点是三号门吗？',
    '999路从三号门发车要几分钟？',
  ]) {
    for (const prior of [undefined, context]) {
      const answer = ask(question, when, prior)
      assert.deepEqual(answer.sources, [], answer.text)
      assert.match(answer.text, /没有能确认.*线路/)
      assert.doesNotMatch(answer.text, /907|让字牌/)
      assert.equal(await askCampusAgent(() => assert.fail('明确线路的站点问题应依据本地公开资料'), question, prior), undefined)
    }
  }
  assertBoarding(ask('那我在哪等车？', when, context))
})

test('换乘后只核对目标线路的候车点，问两条时先澄清', () => {
  const north = route('north', 613, '三号门黄亭')
  const south = route('south', 725, '三号门紫桥')
  const read = createCampusTurnAnswerer([north, south])
  const question = '613路去哪儿上车？'
  const prior = previous(question, read(question, when))
  const changed = read('改坐725路，也是从三号门发车吗？', when, prior)
  assertSource(changed, south.id)
  assert.match(changed.text, /三号门紫桥.*候车/)
  assert.doesNotMatch(changed.text, /黄亭|613/)
  const ambiguous = read('613路和725路都从三号门发车吗？', when, prior)
  assert.deepEqual(ambiguous.sources, [])
  assert.match(ambiguous.text, /哪条线路/)
})

test('从同一目的地的两线中选定线路后，校门哪一侧问的是候车位置', () => {
  const east = route('east-gate', 734, '东边黄亭')
  const west = route('west-gate', 735, '西边紫桥')
  const read = createCampusTurnAnswerer([east, west])
  const question = '去合成展览馆在哪等车？'
  const both = read(question, when)
  assert.deepEqual(both.sources.map(source => source.sourceId).sort(), [east.id, west.id])
  const prior = previous(question, both)
  const answer = read('刚刚那两条里选735路，那我该去校门哪一侧候车？', when, prior)
  assertSource(answer, west.id)
  assert.match(answer.text, /西边紫桥.*候车/)
  assert.doesNotMatch(answer.text, /东边黄亭/)
  assert.deepEqual(read('选735路，我该去合成云峰站哪一侧候车？', when, prior).sources, [])
  assert.deepEqual(read('选999路，我该去校门哪一侧候车？', when, prior).sources, [])
})

test('同一目的地有两个不同候车点时并列来源并提问，不代选其一', () => {
  const north = route('north', 613, '北门黄亭')
  const south = route('south', 725, '南门紫桥', '合成南区')
  const answer = createCampusTurnAnswerer([south, north])('去合成展览馆在哪等车？', when)
  assert.deepEqual(answer.sources.map(s => s.sourceId).sort(), ['north', 'south'])
  assert.match(answer.text, /哪[条个一]|选择|选一|补充|请.*选/)
  for (const record of [north, south]) {
    const source = answer.sources.find(s => s.sourceId === record.id)
    assert.ok(source.title.includes(record.content.name) || source.metadata.includes(record.applicableTo))
    assert.equal(searchResultDestination(source)?.url, `/pages/services/detail?id=${record.id}`)
  }
})

test('学生已指明同目的地的另一条已登记线路时只给该线的候车点', () => {
  const north = route('north', 613, '北门黄亭')
  const south = route('south', 725, '南门紫桥', '合成南区')
  const answer = createCampusTurnAnswerer([north, south])('我去合成展览馆，坐725路上哪儿等车？', when)
  assertSource(answer, south.id)
  assert.match(answer.text, /南门紫桥/)
  assert.doesNotMatch(answer.text, /北门黄亭|613/)
})

test('线路号、去向和候车问法分别解析，不吞掉完整目的地', () => {
  const express = route('express', 613, '黄亭')
  express.content.sections[1] = { title: '去合成柳江高铁站', text: '乘613路，选择合成柳江高铁站方向。' }
  const local = route('local', 725, '紫桥')
  local.content.sections[1] = { title: '去合成柳江高铁站', text: '乘725路，选择合成柳江高铁站方向。' }
  const read = createCampusTurnAnswerer([local, express])
  for (const q of [
    '去合成柳江高铁站坐613，该在哪个位置上车？',
    '去合成柳江高铁站的613在哪里候车？',
    '613路开往合成柳江高铁站那个方向，我在哪等？',
  ]) {
    const answer = read(q, when)
    assertSource(answer, express.id)
    assert.match(answer.text, /黄亭.*候车/)
    assert.match(answer.text, /合成柳江高铁站方向/)
  }

  const short = read('搭613去合成柳江站，我站哪里等车？', when)
  assertSource(short, express.id)
  assert.match(short.text, /合成柳江高铁站方向/)
  assert.deepEqual(read('去合成柳江高铁站南广场的613在哪里候车？', when).sources, [])

  // A distinct named station wins over an inferred shorthand.
  local.content.sections[1] = { title: '去合成柳江站', text: '乘725路，选择合成柳江站方向。' }
  const withDistinctStation = createCampusTurnAnswerer([local, express])
  assertSource(withDistinctStation('去合成柳江站，哪儿上车？', when), local.id)
  assert.deepEqual(withDistinctStation('搭613去合成柳江站，我站哪里等车？', when).sources, [])
})

test('已知目的地但没有上车点时指出缺项，不能拿下车站当候车位置', () => {
  const record = route('only-direction', 613, '这个候车点未发布')
  record.content.sections = [{ title: '去合成展览馆', text: '乘613路往合成展览馆方向，在金塔站下车。' }]
  const answer = createCampusTurnAnswerer([record])('坐613路去合成展览馆，在哪候车？', when)
  assert.match(answer.text, /候车|等车|上车/)
  assert.match(answer.text, /没(?:有|写明|记载)|未(?:知|写明|提供|记录|标明|登记|核实)|缺少|无法确认|不能确定|待(?:核对|核实|确认)/)
  assert.doesNotMatch(answer.text, /金塔站.{0,5}(?:候车|等车|上车)|让.{0,3}字牌/)
})

test('同一合成条目修订名称、线路与地点后重新取材，撤下后追问不复活旧资料', () => {
  const old = route('synthetic-route', 613, '青瓷亭')
  const question = '去合成展览馆在哪等车？'
  const first = createCampusTurnAnswerer([old])(question, when)
  assertSource(first, old.id)
  assert.match(first.text, /青瓷亭/)
  assert.match(first.text, /613/)
  const updated = route(old.id, 725, '紫藤廊')
  updated.revision = 2
  updated.content.name = '合成新展线 · 725路'
  const latest = createCampusTurnAnswerer([updated])(question, when, previous(question, first))
  assertSource(latest, old.id)
  assert.equal(latest.sources[0].title, updated.content.name)
  assert.match(latest.text, /紫藤廊/)
  assert.match(latest.text, /725/)
  assert.doesNotMatch(latest.text, /青瓷亭|613|907|三号门/)
  const afterWithdrawal = createCampusTurnAnswerer([{ ...updated, state: 'withdrawn' }])
  for (const prompt of [question, '那我上哪儿候车？']) {
    const result = afterWithdrawal(prompt, when, previous(question, latest))
    assert.deepEqual(result.sources, [])
    assert.doesNotMatch(result.text, /紫藤廊|青瓷亭/)
  }
})

test('校门外问怎么走去等这趟车，使用同一条现行线路和站台', () => {
  const old = route('campus-shuttle', 613, '旧青瓷亭')
  const first = '坐613路去合成展览馆，在哪等车？'
  const context = previous(first, createCampusTurnAnswerer([old])(first, when))
  const updated = route(old.id, 613, '新紫藤廊')
  const other = route('other-line', 725, '西门黄亭')
  updated.revision = 2
  const read = createCampusTurnAnswerer([updated, other])
  for (const question of ['所以我出了校门要往哪边去等这趟车？', '接着往哪个方向走去等那辆车？']) {
    const answer = read(question, when, context)
    assertSource(answer, updated.id)
    assert.match(answer.text, /新紫藤廊.*候车/)
    assert.doesNotMatch(answer.text, /旧青瓷亭|西门黄亭/)
  }
  assertSource(read('那我往哪边去等725路？', when, context), other.id)
  for (const question of ['我要往哪边去合成港口等这辆车？', '我从夜潮体育馆出来，得往哪边去等这班车？']) {
    assert.deepEqual(read(question, when, context).sources, [])
  }
  const withdrawn = createCampusTurnAnswerer([{ ...updated, state: 'withdrawn' }, other])
  assert.deepEqual(withdrawn('所以我出了校门要往哪边去等这趟车？', when, context).sources, [])
})

test('追问刚才的站牌是否需要过马路时，保留来源和原文的不确定性', () => {
  const shuttle = route('sign-shuttle', 731, '校园黄亭')
  const read = createCampusTurnAnswerer([shuttle])
  const first = '731路去合成展览馆，在哪等车？'
  const context = previous(first, read(first, when))
  for (const prompt of ['到刚才说的那个站牌，我不用过马路了吧？', '到之前提过的那块路牌还用过马路吗？']) {
    const answer = read(prompt, when, context)
    assertSource(answer, shuttle.id)
    assert.match(answer.text, /原文没有说明是否需要过马路/)
    assert.match(answer.text, /校园黄亭/)
  }

  const remote = read('我不在学校，到刚才说的那个站牌，我不用过马路了吧？', when, context)
  assert.match(remote.text, /不知道你在哪个位置/)
  assert.doesNotMatch(remote.text, /校园黄亭/)
  assert.deepEqual(read('到云峰站的站牌，我不用过马路了吧？', when, context).sources, [])
})

test('口语沿用前车，但报了校外当前位置时不以学校站点代答', () => {
  const question = '907 去恩平高铁站在哪等车？'
  const context = previous(question, ask(question, when))
  assertBoarding(ask('走出校门以后，我要往哪边等刚说的那班车？', when, context))
  for (const prior of [undefined, context]) {
    const atOtherPlace = ask('我已经在校外的合成银叶广场了，907路在这里什么位置可以等？', when, prior)
    assert.match(atOtherPlace.text, /没有能确认你所在位置的候车点/u)
    assert.deepEqual(atOtherPlace.sources, [])
    assert.doesNotMatch(atOtherPlace.text, /三号门|让字牌/u)
  }
})

test('相同目的地的历史临时上车点不能混入现行交通答复', () => {
  const notice = {
    id: 'ended-stop',
    kind: 'affair',
    state: 'published',
    revision: 1,
    applicableTo: '学校恩平校区',
    content: { id: 'ended-stop', title: '去高铁站在哪等车', category: 'other', verificationStatus: 'verified', summary: '临时安排在旧礼堂前候车。', startAt: '2026-09-01', deadline: '2026-09-02' },
  }
  const answer = createCampusTurnAnswerer([notice, ...CAMPUS_SERVICE_MATERIALS])('去高铁站在哪等车', when)
  assertBoarding(answer)
  assert.doesNotMatch(answer.text, /旧礼堂/)
})

test('学生先问路线再问在哪里上车', () => {
  const firstQuestion = '907去恩平高铁站坐几站？'
  const first = ask(firstQuestion, when)
  assertSource(first, realBusId)
  const next = ask('那我在哪等车？', when, previous(firstQuestion, first))
  assertBoarding(next)
})

test('“这辆车”只沿用当前有效的唯一线路，静态原文只给查车方式', () => {
  const first = '我坐907去恩平高铁站，在哪里等车？'
  const context = previous(first, ask(first, when))
  for (const follow of ['这辆车还要多久到我这？', '那辆公交车还有几分钟到站？']) {
    const result = ask(follow, when, context)
    assertSource(result, realBusId)
    assert.match(result.text, /没有实时车辆位置.*掌上公交/u)
    assert.deepEqual(result.tripContext, context.tripContext)
    assert.match(ask(follow, when).text, /哪条线路/u)
    const withoutRoute = CAMPUS_SERVICE_MATERIALS.filter(row => row.id !== realBusId)
    assert.deepEqual(createCampusTurnAnswerer(withoutRoute)(follow, when, context).sources, [])
    assert.deepEqual(ask(follow, when, { ...context, sourceIds: [realBusId, 'other'] }).sources, [])
  }
})

test('方向后的候车点不并入地名，车辆位置追问只沿用当前唯一线路', async () => {
  const bus = route('synth-bus', 907, '合成校门外青色钟楼旁')
  bus.content.sections[1] = { title: '去高铁站', text: '前往高铁站方向，请在青色钟楼旁候车。' }
  const other = route('other-bus', 613, '紫桥')
  other.content.sections[1] = { title: '去高铁站', text: '乘613路前往高铁站。' }
  const read = createCampusTurnAnswerer([bus, other])
  const first = '我打算坐 907 路，去高铁站方向的候车点在哪边？'
  const answer = read(first, when)
  assertSource(answer, bus.id)
  assert.match(answer.text, /青色钟楼/)
  assert.doesNotMatch(answer.text, /紫桥/)
  const prior = previous(first, answer)
  const withdrawn = createCampusTurnAnswerer([{ ...bus, state: 'withdrawn' }, other])
  for (const q of ['能看到这班车现在开到哪里了吗？', '我能查到那趟公交车开到哪儿了吗？', '现在这辆车到哪里了？']) {
    const live = read(q, when, prior)
    assertSource(live, bus.id)
    assert.match(live.text, /没有实时车辆位置/)
    assert.deepEqual(live.tripContext, prior.tripContext)
    assert.equal(await askCampusAgent(() => assert.fail('本机已知无实时车辆数据'), q, prior), undefined)
    assert.deepEqual(read(q, when).sources, [])
    assert.deepEqual(withdrawn(q, when, prior).sources, [])
    assert.deepEqual(read(q, when, { ...prior, sourceIds: [bus.id, other.id] }).sources, [])
  }
  assertSource(read('改坐613路了，这班车现在开到哪里了？', when, prior), other.id)
  assert.deepEqual(read('999路这班车现在开到哪里了？', when, prior).sources, [])
  assert.deepEqual(read('907路去高铁站方向的北广场在哪等车？', when, prior).sources, [])
  assert.deepEqual(read('去高铁站方向的候车点在哪边？', when).sources.map(row => row.sourceId).sort(), [bus.id, other.id].sort())
  assert.deepEqual(read('合成机场的车现在开到哪里了？', when, prior).sources, [])
})

test('实时追问显式换线以新的线路号取资料，同名、未收录和多线路仍需澄清', () => {
  const second = route('synthetic-613', 613, '体育馆站')
  second.content.sections.push({ title: '查车方式', text: '打开合成公交出行，查613路的站点预报。' })
  const read = createCampusTurnAnswerer([...CAMPUS_SERVICE_MATERIALS, second])
  const first = '907去恩平高铁站在哪等？'
  const context = previous(first, read(first, when))
  const changed = read('我改坐613路了，这辆公交车还要多久到我这？', when, context)
  assertSource(changed, second.id)
  assert.match(changed.text, /没有实时车辆位置.*合成公交出行/u)
  assert.doesNotMatch(changed.text, /907|掌上公交/u)
  for (const question of ['我改坐999路了，这辆公交车还要多久到我这？', '907路和613路公交还有多久到站？']) {
    const unresolved = read(question, when, context)
    assert.deepEqual(unresolved.sources, [])
    assert.doesNotMatch(unresolved.text, /掌上公交|合成公交出行/u)
  }
  const other = route('synthetic-613-south', 613, '南门', '合成南区')
  const ambiguous = createCampusTurnAnswerer([second, other])('613路公交车还要多久到站？', when, context)
  assert.match(ambiguous.text, /补充校区/u)
  assert.deepEqual(ambiguous.sources.map(row => row.sourceId).sort(), [second.id, other.id].sort())
})

test('学生改问同一路线的新目的地时切换方向', () => {
  const firstQuestion = '907去恩平高铁站坐几站？'
  const first = ask(firstQuestion, when)
  const changed = ask('那我改去昌大昌，在哪儿上车？', when, previous(firstQuestion, first))
  assertBoarding(changed)
  assert.match(changed.text, /西门车站/)
  assert.doesNotMatch(changed.text, /恩平高铁站方向/)
})

test('连续几轮辨认路牌、换向返校，候车地和下车站各自取自原文', () => {
  const prompts = ['从学校去恩平高铁站，907在哪上车？', '出了三号门往左还是往右？', '我就在那个站牌旁边等可以吗？', '应该上哪个方向的车？', '那回学校呢？', '从高铁站哪个出口上车？', '现在这站还有几分钟到？']
  let context
  const replies = prompts.map((q) => {
    const answer = ask(q, when, context)
    context = previous(q, answer)
    assertSource(answer, realBusId)
    return answer.text
  })
  assert.match(replies[1], /右手边[^\n\r\u2028\u2029\u8BA9]*\u8BA9.*候车|右手边[^\n\r\u2028\u2029\u8BA9]*\u8BA9.*等车/u)
  assert.match(replies[2], /站牌位置与实际候车点不同/u)
  assert.match(replies[3], /恩平高铁站方向/u)
  assert.match(replies[4], /学校东门站下车/u)
  assert.match(replies[5], /没有写明返程具体.*站台上车/u)
  assert.doesNotMatch(replies[5], /三号门|让.*字牌/u)
  assert.match(replies[6], /没有实时车辆位置.*掌上公交/u)
  assert.doesNotMatch(replies[6], /07:25|16:20/u)
})

test('首次从高铁站问站台也不指向校园候车点，换校门或过马路须有相应依据', () => {
  const incoming = ask('从高铁站哪个出口上车？', when)
  assertSource(incoming, realBusId)
  assert.match(incoming.text, /没有写明返程具体.*站台上车/u)
  assert.doesNotMatch(incoming.text, /三号门|让.*字牌/u)
  const first = '907去高铁站在哪等？'
  const context = previous(first, ask(first, when))
  assert.match(ask('是要站在马路对面吗？', when, context).text, /原文没有说明是否需要过马路/)
  assert.match(ask('出了四号门往左还是往右？', when, context).text, /没有确认从你提到的校门/)
  assert.deepEqual(ask('999去高铁站在哪等？', when, context).sources, [])
})

test('返校、不同出发地不沿用从学校出发的候车点', () => {
  for (const question of ['从恩平站返校在哪等车？', '我从机场去高铁站在哪等车？']) {
    const result = ask(question, when)
    assertSource(result, realBusId)
    assert.match(result.text, /没有/)
    assert.doesNotMatch(result.text, /让.{0,3}字牌/)
  }
})

test('在指定站点等车要核对出发地，地点疑问词不当作站名', () => {
  const shuttle = route('cloud-shuttle', 736, '校园黄亭')
  const read = createCampusTurnAnswerer([shuttle])
  const first = '736路去合成展览馆，在哪等车？'
  const context = previous(first, read(first, when))
  for (const question of ['736路在合成云峰站哪里上车？', '736路从合成云峰站在哪等车？', '736路能在合成云峰站上车吗？']) {
    for (const prior of [undefined, context]) {
      const answer = read(question, when, prior)
      assert.match(answer.text, /没有确认从你说的出发地/)
      assert.doesNotMatch(answer.text, /校园黄亭/)
    }
  }
  assert.match(read('那我在什么地方等车？', when, context).text, /校园黄亭.*候车/)
})

test('候车答复先给原文中的具体上车点，保留对学生所问路牌的澄清', () => {
  const ordinary = ask('去高铁站在哪等车', when)
  assert.match(ordinary.text.split('\n')[0], /三号门.*右手.*三角形.*让/)
  assert.match(ordinary.text.split('\n')[1], /恩平高铁站方向/)
  assert.doesNotMatch(ordinary.text, /宿舍|快递驿站|去商场/)
  const landmark = ask('搭907去恩平站，应该到路牌旁边等车吗？', when)
  assert.match(landmark.text, /站牌位置与实际候车点不同/)
})

test('有效期内的候车变更通知先于常规地点，待核实的线路不给肯定答复', () => {
  const shuttle = route('exhibition', 613, '常规北门黄亭')
  const notice = {
    id: 'detour',
    kind: 'affair',
    state: 'published',
    revision: 2,
    applicableTo: '合成北区',
    content: { title: '合成展览馆候车点临时调整', category: 'other', verificationStatus: 'verified', startAt: '2026-11-27', deadline: '2026-11-29', originalText: '施工期间请在专用广场候车。' },
  }
  const question = '去合成展览馆在什么地方上车？'
  const result = createCampusTurnAnswerer([shuttle, notice])(question, when)
  assert.equal(result.sources[0].sourceId, notice.id)
  assert.match(result.text, /现行通知/)
  assert.doesNotMatch(result.text, /常规北门黄亭/)
  const otherLine = { ...notice, content: { ...notice.content, title: '613路合成展览馆候车点临时调整' } }
  const relocation = { ...notice, content: { ...notice.content, title: '613路临时改站', originalText: '临时改停在广场。' } }
  const moved = createCampusTurnAnswerer([shuttle, relocation])('613路今天施工换站了吗？', when)
  assert.equal(moved.sources[0].sourceId, notice.id)
  assert.match(moved.text, /现行通知/)
  const noMatch = createCampusTurnAnswerer([shuttle, otherLine])('999路去合成展览馆在什么地方上车？', when)
  assert.deepEqual(noMatch.sources, [])
  const differsInBody = { ...notice, content: { ...notice.content, originalText: '725路施工期间，请在专用广场候车。' } }
  const matchOnlyRoute = createCampusTurnAnswerer([shuttle, differsInBody])('613路去合成展览馆在什么地方上车？', when)
  assertSource(matchOnlyRoute, shuttle.id)
  assert.doesNotMatch(matchOnlyRoute.text, /现行通知|专用广场/)
  const unlistedPlace = createCampusTurnAnswerer([shuttle, otherLine])('613路去合成展览馆北门要在哪候车？', when)
  assert.deepEqual(unlistedPlace.sources, [], unlistedPlace.text)
  const pending = { ...shuttle, content: { ...shuttle.content, dataStatus: 'pending' } }
  assert.match(createCampusTurnAnswerer([pending])(question, when).text, /待核实/)
})

test('从宿舍出发与同学顺路候车，站数跟着当前乘客的目的地切换', () => {
  let context
  function next(question) {
    const result = ask(question, when, context)
    assertSource(result, realBusId)
    assert.equal(isCampusQuestion(question, context), true, question)
    context = previous(question, result)
    return result.text
  }
  assert.match(next('我从宿舍出发搭907，走到驿站之后怎么去等车？'), /驿站.*往右.*三号门[\s\S]+让/)
  assert.match(next('我要赶动车，跟去逛超市的同学能一块儿等车吗？'), /两.*方向.*这里候车[\s\S]*恩平高铁站方向/)
  assert.match(next('我上去坐几站就下车？'), /高铁站方向.*坐1站/)
  const other = next('现在是我同学，他去逛超市要坐多久，按站数说吧。')
  assert.match(other, /西门.*方向[\s\S]*4站.*望江府/)
  assert.doesNotMatch(other, /坐1站/)
  assert.match(next('那他下车前会有语音报站吗？'), /没有.*报站/)
  assert.doesNotMatch(ask('食堂有语音报号吗？', when, context).text, /907|望江府/)
})

test('进站前看车头和下车站，不能把同一发车点误当成同一乘车方向', () => {
  for (const [sign, expected] of [['西门教师村', /方向相符|是这个方向/], ['恩平高铁站', /别上|另一方向/]]) {
    const question = `去昌大昌买用品，车头写${sign}的那辆907能上吗，到哪站下？`
    const result = ask(question, when)
    assertSource(result, realBusId)
    assert.match(result.text, expected)
    assert.match(result.text, /望江府/)
  }
  assert.doesNotMatch(ask('去昌大昌北路买东西，车头写西门教师村的907能上吗，哪站下？', when).text, /方向相符|望江府/)
})

test('返校下车站不代替去程和返程各自的上车点', () => {
  for (const question of ['在恩平站刚出站，准备搭907回学校，车头看哪头？', '动车下来坐907回宿舍，掌上公交里搜哪个完整站名下车？']) {
    const result = ask(question, when)
    assertSource(result, realBusId)
    assert.match(result.text, /南粤学院东门/)
    assert.match(result.text, /西门车站方向/)
    assert.equal(isCampusQuestion(question), true, question)
    assert.doesNotMatch(result.text, /三号门/)
  }
  const backToSchool = ask('从昌大昌拎着东西回校，在望江府下车那边上车还是马路对面？', when)
  assertSource(backToSchool, realBusId)
  assert.match(backToSchool.text, /没有写明.*返程.*上车/)
  assert.match(backToSchool.text, /南粤学院东门/)
  assert.doesNotMatch(backToSchool.text, /选择往西门车站|三号门/)
})

test('站牌首末班按线路方向读取，返校追问和改去另一端不混为到校时刻', () => {
  const first = '我在恩平站刚出站，坐907回学校车头看哪边？'
  const back = ask(first, when)
  let context = previous(first, back)
  for (const [q, expected, absent] of [
    ['这个方向头班和尾班各几点？', /西门车站.*07:25.*22:00/, /21:20/],
    ['晚上九点五十八才出站，能保证我搭上吗？', /不能保证|无法保证/, /肯定赶得上|固定.*到站/],
    ['反过来去高铁站，最早那班有变化吗？', /恩平高铁站.*07:25.*21:20/, /22:00/],
  ]) {
    const answer = ask(q, when, context)
    assertSource(answer, realBusId)
    assert.equal(isCampusQuestion(q, context), true, q)
    assert.match(answer.text, expected)
    assert.doesNotMatch(answer.text, absent)
    context = previous(q, answer)
  }
})

test('比较收车时间只用同一线路完整的两个方向，不把截图或班距推算成时刻', () => {
  const question = '907往高铁站和往西门车站哪个方向收车更晚？差几分钟？'
  const compare = ask(question, when)
  assertSource(compare, realBusId)
  assert.match(compare.text, /西门车站[^\n\r\u2028\u2029\u665A]*\u665A.*40分钟/)
  assert.match(compare.text, /21:20/)
  assert.match(compare.text, /22:00/)
  assert.match(compare.text, /线路.*到站/)
  assert.doesNotMatch(compare.text, /16:20|36分钟/)
  const shuttle = route('different-timetable', 661, '蓝桥')
  const lines = { title: '线路时段', text: '开往蓝湖站，始班07:30、末班20:55；开往合成展览馆，始班08:00、末班21:10。' }
  shuttle.content.sections.push(lines)
  const newQuestion = '661路两边哪个方向的末班车比较晚，差多久？'
  const read = () => createCampusTurnAnswerer([shuttle])(newQuestion, when)
  assert.match(read().text, /合成展览馆[^\n\r\u2028\u2029\u665A]*\u665A.*15分钟/)
  lines.text = '开往蓝湖站，始班07:30、末班20:55；另一方向以现场为准。截图预计21:10发车。'
  assert.doesNotMatch(read().text, /晚.{0,4}\d+分钟|40分钟|907/)
  lines.text = '工作日开往蓝湖站，始班07:30、末班20:55。周末开往合成展览馆，始班08:00、末班21:10。'
  assert.doesNotMatch(read().text, /晚.{0,4}\d+分钟/)
})

test('班距和实时预报要另查，举例中的全程不能当成一站车程', () => {
  for (const q of ['907早高峰是不是固定隔十五分钟一辆？', '907是不是每隔20分钟一趟？']) {
    const answer = ask(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /没有.*间隔.*掌上公交/)
    assert.doesNotMatch(answer.text, /21:20|07:25/)
  }
  const app = ask('路牌上那个查车软件叫什么？我想看从学校去西门车站方向还有几站到。', when)
  assertSource(app, realBusId)
  assert.match(app.text, /掌上公交.*907[\s\S]*南粤学院东门/)
  assert.match(app.text, /西门车站/)
  assert.match(app.text, /没有实时|无法确认/)
  assert.doesNotMatch(app.text, /坐4站|坐1站/)
  const screenshot = '从学校坐车去恩平高铁站，地图举例说全程36分钟，在车上要这么久吗？'
  assert.equal(isCampusQuestion(screenshot), true)
  assert.equal(isCampusQuestion('图里写着全程时间，我在车上真要坐那么久？'), true)
  const distance = ask(screenshot, when)
  assertSource(distance, realBusId)
  assert.match(distance.text, /恩平高铁站方向.*坐1站/)
  assert.match(distance.text, /举例.*全程36分钟.*不能确定/)
})

test('几个人同乘一次按原文参考票价估算，零钱不足和刚好够均不保证实际执行', () => {
  for (const [question, expected] of [
    ['三个人从学校坐907去逛超市，只算去程公交，凑五块钱够吗？', /3\s*人.*6\s*元.*5\s*元不够/],
    ['两人坐907路，单程车费一共多少？', /2\s*人.*4\s*元/],
    ['4个人搭907路公交，去程8元够不够？', /4\s*人.*8\s*元.*元够/],
    ['2个人乘907路，3.5元够吗？', /2\s*人.*4\s*元.*3\.5\s*元不够/],
  ]) {
    assert.equal(isCampusQuestion(question), true, question)
    const answer = ask(question, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, expected)
    assert.match(answer.text, /估算|参考/)
    assert.match(answer.text, /实际/)
  }
})

test('合乘预算只用本线明示的单一价格，不把起步价、联票或条件价乘以人数', () => {
  const shuttle = route('trial-fare', 732, '蓝港')
  const quote = (text) => {
    const sample = structuredClone(shuttle)
    sample.content.sections.push({ title: '票价', text })
    return createCampusTurnAnswerer([sample])
  }
  const question = '两个人坐732路只算单程，10块钱够吗？'
  const answer = quote('单程 6 元，仅支持现金。')(question, when)
  assertSource(answer, 'trial-fare')
  assert.match(answer.text, /2\s*人.*12\s*元.*不够/)
  assert.match(quote('示例参考票价2.5元，以当前实际执行为准。')(question, when).text, /2\s*人.*5\s*元.*10\s*元够/)
  for (const price of ['单程 6 元起。', '6 元，周末另计。', '票价6元至12元。', '往返联票6元。', '分段票价，最高6元。', '6元，学生半价。']) {
    const conditional = quote(price)(question, when)
    assertSource(conditional, 'trial-fare')
    assert.doesNotMatch(conditional.text, /2\s*人.*12\s*元|不够|刚好够/)
    assert.match(conditional.text, /核对|无法|不能|不足以|确认/)
  }
  assert.doesNotMatch(ask('三人坐907路往返车费一共多少钱？', when).text, /3\s*人.*6\s*元/)
  assert.doesNotMatch(ask('三个人打车，五块够吗？', when).text, /参考票价|907/)
  assert.doesNotMatch(ask('3人坐907路到不存在的站，5元够吗？', when).text, /3\s*人.*6\s*元|不够/)
})

test('刷学生卡和普通票不同，没有优惠资料时不能承诺折扣', () => {
  for (const q of ['907给大学生刷学生卡能打几折？', '坐907路学生卡有优惠吗？']) {
    assert.equal(isCampusQuestion(q), true, q)
    const a = ask(q, when)
    assertSource(a, realBusId)
    assert.match(a.text, /没有写明优惠|无法确认.*折/)
    assert.doesNotMatch(a.text, /参考票价|打[一二三四五六七八九\d]折/)
  }
  const bus = route('trial-discount', 651, '港湾')
  bus.content.sections.push({ title: '优惠政策', text: '合成通学卡需在柜台办理登记。' })
  const answer = createCampusTurnAnswerer([bus])('651路学生有优惠吗？', when)
  assertSource(answer, 'trial-discount')
  assert.match(answer.text, /通学卡.*柜台/)
})

test('下车后走几米按同一下车站和目的地核对，附带说明不影响放大镜识别', () => {
  for (const q of [
    '907望江府下车到昌大昌恩平店还有一公里吗？脚不太舒服，想估估路。',
    '坐907路在望江府下车，步行到昌大昌恩平店超过500米吗？',
    '907路下车步行到昌大昌恩平店有一公里吗？',
  ]) {
    assert.equal(isCampusQuestion(q), true, q)
    const answer = ask(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /望江府[\s\S]*估算.*418米.*6分钟.*不是实测/)
    assert.doesNotMatch(answer.text, /一定只要|保证能走/)
  }
  for (const q of ['907在恩平站下车到昌大昌恩平店还有一公里吗？', '907望江府下车到未收录店还有一公里吗？', '907下车到别的超市还有一公里吗？', '907路在未名路下车到昌大昌恩平店还有一公里吗？']) {
    const answer = ask(q, when)
    assert.doesNotMatch(answer.text, /418米|坐4站/)
    assert.match(answer.text, /步行距离|走多远/)
  }
  assert.equal(isCampusQuestion('下车点（约500米）'), false)
  const trial = route('trial-walk', 853, '南桥')
  trial.content.sections.unshift({ title: '去旧合成展览馆', text: '步行超过两公里。' })
  trial.content.sections.at(-1).text = '在“西环路站”下车，再步行到合成展览馆，约150米。'
  const read = createCampusTurnAnswerer([trial])
  const answer = read('853路在西环路下车到合成展览馆超过500米吗？', when)
  assertSource(answer, 'trial-walk')
  assert.match(answer.text, /150米/)
  assert.doesNotMatch(read('853路在东环路下车到合成展览馆还有一公里吗？', when).text, /150米|两公里/)
})

test('只说去车站问车头时，先要站名，不把候车点当方向', () => {
  for (const q of ['刚出校门，想坐这趟去车站，车头应该写什么？', '907路去车站看哪个方向？']) {
    const a = ask(q, when)
    assert.match(a.text, /方向.*站名|哪.*车站/)
    assert.doesNotMatch(a.text, /候车点|西门车站|高铁站/)
  }
})

test('同店有两个下车站时按学生指定的站核对，换原件顺序不改变步行距离', () => {
  const bus = route('two-walks', 752, '西门口')
  bus.content.sections = [bus.content.sections[0], ...[['北岸路', 310], ['晴川口', 1260]].map(([stop, distance]) => ({
    title: `去合成展览馆 · ${stop}下车`,
    text: `在“${stop}站”下车，再步行到合成展览馆，地图估算约${distance}米。`,
  }))]
  for (const rows of [bus.content.sections, bus.content.sections.toReversed()]) {
    const read = createCampusTurnAnswerer([{ ...bus, content: { ...bus.content, sections: rows } }])
    for (const [q, distance, other] of [
      ['752从北岸路下车到合成展览馆，步行大约几米，超过一公里吗？', /310米/, /1260米/],
      ['坐752路在晴川口下车到合成展览馆还有一公里吗？', /1260米/, /310米/],
      ['从752下车走到合成展览馆，下来还得走多远？', /下车站/, /310米|1260米/],
      ['752路在已取消的站下车到合成展览馆超过500米吗？', /核对/, /310米|1260米/],
    ]) {
      assert.equal(isCampusQuestion(q), true, q)
      const answer = read(q, when)
      assertSource(answer, 'two-walks')
      assert.match(answer.text, distance)
      assert.doesNotMatch(answer.text, other)
    }
  }
  assert.match(ask('907从望江府下车到昌大昌恩平店还有一公里吗？', when).text, /418米/)
})

test('同段或独立小节已列的优惠都随票价核对，不能把普通价当成所有人的实付', () => {
  const policy = '大学生刷有效学生卡乘825路，按单程原价打五折，现金购票不打折。'
  for (const separate of [true, false]) {
    const bus = route('trial-discount-fare', 825, '南湖')
    bus.content.sections.push({ title: '票价与站牌参考', text: `参考票价4元。${separate ? '' : policy}\n始班07:00，末班22:00。` })
    if (separate)
      bus.content.sections.push({ title: '学生票优惠', text: policy })
    const read = createCampusTurnAnswerer([bus])
    for (const q of [
      '825给大学生刷学生卡能打几折？',
      '三个人都是大学生，都用有效学生卡坐825，只算去程公交，凑六块钱够吗？',
      '三个大学生用现金买825单程票，带六块钱够不够？',
      '我们三个人乘825，单程6元够吗？',
    ]) {
      const result = read(q, when)
      assertSource(result, bus.id)
      assert.match(result.text, /有效学生卡.*五折.*现金.*不打折/)
      assert.doesNotMatch(result.text, /没有写明优惠|3\s*人约\s*12|元不够|07:00/)
      if (q.includes('够'))
        assert.match(result.text, /4元[\s\S]*核对/)
    }
  }
})

test('工作日和假日费率不能只摘第一句，未说明出行日时保留两个条件', () => {
  const bus = route('trial-day-fare', 716, '南湖')
  bus.content.sections.push(
    { title: '票价与班次', text: '参考票价3元，仅适用于工作日。节假日单程每人5元，具体以当日公告为准。\n末班21:00。' },
    { title: '已停用票价', text: '旧票价1元，学生免费。' },
  )
  const read = createCampusTurnAnswerer([bus])
  for (const q of ['法定节假日三个人坐716去程，十块钱够吗？', '三人坐716路，10元够不够？']) {
    const result = read(q, when)
    assertSource(result, bus.id)
    assert.match(result.text, /3元.*工作日.*节假日.*5元[\s\S]*核对/)
    assert.doesNotMatch(result.text, /9\s*元|21:00|免费|1元/)
  }
})

test('换行的票价限制仍随原文展示，周边商家折扣不是乘车优惠', () => {
  const bus = route('trial-price-notes', 858, '新山')
  bus.content.sections.push(
    { title: '票价', text: '参考票价4元。\n仅限工作日，周末另计。' },
    { title: '沿线餐厅优惠', text: '学生在车站旁的餐厅用餐可以打五折。' },
  )
  const read = createCampusTurnAnswerer([bus])
  const trip = read('两人坐858路，单程8元够吗？', when)
  assert.match(trip.text, /周末另计/)
  assert.doesNotMatch(trip.text, /餐厅|8\s*元够/)
  assert.match(read('858路学生能打几折？', when).text, /没有写明优惠/)
})

test('从商圈返校问上车口，不能把去商场方向或下车处当成返程候车凭据', () => {
  for (const q of ['从昌大昌逛完出来，回校的907要在商场哪个门口上？', '我从昌大昌出来，返校的907在哪个门上车？', '从商场回来坐907，具体几号出口候车？']) {
    const reply = ask(q, when)
    assertSource(reply, realBusId)
    assert.equal(isCampusQuestion(q), true)
    assert.match(reply.text, /没有写明返程.*上车/)
    assert.match(reply.text, /南粤学院东门/)
    assert.doesNotMatch(reply.text, /望江府|西门车站|让.*字牌/)
  }
  assert.doesNotMatch(ask('从昌大昌北路出来，返校的907在哪个门上车？', when).text, /望江府|西门车站|让.*字牌/)
})

test('返校简称来自校门全名，连续问车头再问全名时不混用出发站与下车站', () => {
  const reply = ask('在恩平高铁站回南粤，907路车头要看哪个方向？', when)
  assertSource(reply, realBusId)
  assert.match(reply.text, /西门车站方向/)
  assert.doesNotMatch(ask('恩平站回南粤北路，907路看哪个方向？', when).text, /西门车站方向|东门站下车/)
  const q = '从学校去恩平站，907路坐几站？'
  const next = '从那边再回来，下车那站全名叫什么？'
  const context = previous(q, ask(q, when))
  const result = ask(next, when, context)
  assert.equal(isCampusQuestion(next, context), true)
  assertSource(result, realBusId)
  assert.match(result.text, /在学校东门站下车.*南粤学院东门/)
  assert.doesNotMatch(result.text, /从学校出发|三号门/)
})

test('站牌旁和实际候车处不同，去赶车数站按方向回答，陌生目的地不代答', () => {
  const stop = '出了三号门看到左边公交牌，坐907就在牌底下等对吗'
  assertBoarding(ask(stop, when))
  assert.match(ask(stop, when).text, /站牌位置.*不同/)
  const rail = '从学校上车去赶高铁，907数到第几站就该下了'
  assert.match(ask(rail, when).text, /高铁站方向.*坐1站/)
  for (const q of [stop, rail])
    assert.equal(isCampusQuestion(q), true, q)
  for (const q of ['从学校坐907能不能直接到恩平汽车总站，免换乘那种', '907直接到合成汽车站吗', '从学校去赶高铁南站，907坐几站？']) {
    const result = ask(q, when)
    assert.match(result.text, /没有.*确认|无法确定|补充/)
    assert.doesNotMatch(result.text, /三号门|高铁站方向|西门车站/)
  }
})

test('目的地变更后按新方向回答站数与返校站名，未列接驳不暗示校园有班车', () => {
  let context
  const next = (q) => {
    const result = ask(q, when, context)
    assert.equal(isCampusQuestion(q, context), true, q)
    context = previous(q, result)
    return result.text
  }
  assert.match(next('去昌大昌那边，三号门坐907看哪个方向'), /西门.*方向/)
  assert.match(next('上车以后要坐几站来着'), /4站.*望江府/)
  assert.match(next('计划变了，得去恩平站，还是在那个地方等吗'), /让.*字牌.*高铁站方向/)
  assert.match(next('从那边再回来，下车那站全名叫什么'), /学校东门站下车.*南粤学院东门/)
  assert.match(next('下车还有校内接驳车回宿舍吗'), /不能.*接驳|没有.*接驳/)
  assert.doesNotMatch(ask('校内超市后面的接驳车站什么时候修？', when, context).text, /望江府|恩平高铁站/)
})

test('换乘优惠不能用其他票价政策来答，线路时刻不保证赶上车', () => {
  for (const q of ['907跟别的公交换乘能不能打折啊', '我乘907路想换乘其它公交，有优惠吗？']) {
    assert.equal(isCampusQuestion(q), true, q)
    const answer = ask(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /没有.*(?:换乘|优惠)/)
  }
  const alternate = route('test-transfer', '829', '青色候车亭')
  alternate.content.sections.push({ title: '优惠政策', text: '学生票半价。' })
  const read = createCampusTurnAnswerer([alternate])
  const q = '829路换乘其他车有优惠吗？'
  assert.match(read(q, when).text, /没有.*(?:换乘|优惠)/)
  alternate.content.sections.push({ title: '换乘优惠', text: '持交通卡在半小时内换乘本线优惠一元。' })
  assert.match(createCampusTurnAnswerer([alternate])(q, when).text, /交通卡.*半小时.*一元/)
  const late = ask('我晚上九点一刻到学校东门赶907去恩平站，肯定还能赶上吗', when)
  assertSource(late, realBusId)
  assert.match(late.text, /线路.*本站.*无法保证/)
  assert.doesNotMatch(late.text, /肯定能|一定能|没问题/)
})

test('问首班后换问上车时刻、站牌价格和行李附费，不能拿票价当附费规则', () => {
  let context
  for (const [q, expected] of [
    ['站牌上往高铁站那头的907头班车是几点', /07:25/],
    ['所以我七点二十五在东门就刚好能上车？', /线路.*本站.*无法保证/],
    ['这趟车站牌上写多少钱一人呀', /票价2元/],
    ['拖个大行李箱还要另算钱不', /没有.*行李/],
  ]) {
    const result = ask(q, when, context)
    assert.equal(isCampusQuestion(q, context), true, q)
    assertSource(result, realBusId)
    assert.match(result.text, expected)
    context = previous(q, result)
  }
  for (const q of ['快递驿站寄行李箱还要另收费吗？', '行李寄存收费吗？', '去食堂今天吃饭多少钱一人？'])
    assert.doesNotMatch(ask(q, when, context).text, /907|票价|线路资料/)
})

test('从学校全名问到超市，没写分店时只引用唯一有效去向，随后按同一去向核对步行和返校', () => {
  const bus = route('unlisted-branch', 764, '青塔')
  bus.content.aliases.push('明河大学西门')
  bus.content.sections.push(
    { title: '去新岸超市（河畔店）', text: '乘764路，选择青塔站方向。\n坐5站，在“花田站”下车，再步行到新岸超市（河畔店）。\n地图估算约330米、5分钟，仅供参考。' },
    { title: '返校', text: '返校在明河大学西门下车。从合成展览馆出发，乘往花田站方向的车。' },
  )
  const read = createCampusTurnAnswerer([bus])
  const q = '从明河大学到新岸超市怎么搭车啊'
  const first = read(q, when)
  assertSource(first, bus.id)
  assert.match(first.text, /青塔.*候车[\s\S]*青塔站方向[\s\S]*5站.*花田/)
  for (const next of ['下车走路还要好久不', '下车后步行要多久？', '那下车步行远不远？']) {
    const prior = previous(q, first)
    assert.equal(isCampusQuestion(next, prior), true, next)
    const walk = read(next, when, prior)
    assertSource(walk, bus.id)
    assert.match(walk.text, /估算.*330米.*5分钟.*参考/)
    const back = read('那回来要在哪站下车？', when, previous(next, walk))
    assertSource(back, bus.id)
    assert.match(back.text, /明河大学西门下车/)
    assert.doesNotMatch(back.text, /合成展览馆|青塔|330米/)
  }
  const platform = read('从超市回来从哪里上车？', when, previous(q, first))
  assert.match(platform.text, /没有写明返程.*站台/)
  assert.doesNotMatch(platform.text, /青塔|花田/)
  assert.deepEqual(read('从明河大学到新岸超市南山店怎么坐车？', when).sources, [])
  bus.content.sections.push({ title: '去新岸超市（南山店）', text: '乘764路，去青山方向。' })
  const both = createCampusTurnAnswerer([bus])(q, when)
  assert.match(both.text, /哪.*店|补充.*店/)
  assert.doesNotMatch(both.text, /330米|花田站|青山方向/)
})

test('否定旧目的地并改口后，车头和站数切到新去向，不能给陌生同尾地名借路线', () => {
  const first = '坐907去恩平站，要往哪个方向？'
  const prior = previous(first, ask(first, when))
  for (const q of ['说错了，我去的是昌大昌，应该上哪边的车？', '不是去高铁站，我改去商场，要坐几站？']) {
    assert.equal(isCampusQuestion(q, prior), true, q)
    const next = ask(q, when, prior)
    assertBoarding(next)
    assert.match(next.text, /西门车站[\s\S]*4站.*望江府/)
    assert.doesNotMatch(next.text, /恩平高铁站方向/)
    assert.equal(next.tripContext.returning, false)
  }
  const unknown = '不对，我要去合成高铁站北广场'
  assert.equal(isCampusQuestion(unknown, prior), true)
  assert.deepEqual(ask(unknown, when, prior).sources, [])
  assert.doesNotMatch(ask('不对，食堂能扫码吗？', when, prior).text, /三号门|907|运营方/)
})

test('看见站牌后问排队位置时明确实际候车地标，看到站牌不等于问到站时刻', () => {
  for (const q of ['同学在三号门外左边看到站牌了，去商场我就在那儿排队行不', '我在三号门外看到公交站牌，去商场能在牌子边等吗？']) {
    const answer = ask(q, when)
    assertBoarding(answer)
    assert.match(answer.text, /站牌位置.*不同/)
    assert.doesNotMatch(answer.text, /本站的到站时间|始发和末班/)
  }
})

test('已给直达目标时，免换乘不算改问换乘方案', () => {
  for (const q of ['从学校坐907能不能直接到恩平汽车总站，免换乘那种', '907路能直达合成医院，不用换乘吗？']) {
    const answer = ask(q, when)
    assert.equal(isCampusQuestion(q), true)
    assert.match(answer.text, /没有.*确认.*直达.*(?:全线|沿途|经停).*站/)
    assert.doesNotMatch(answer.text, /补充目的地|确定换乘路线|上车点/)
    assert.deepEqual(answer.sources, [])
  }
})

test('校名必须和目的地属于同一条已发布路线，别校同名地点不串线', () => {
  const north = route('north-school', 631, '北湖')
  const south = route('south-school', 632, '南桥')
  north.content.aliases.push('青湖大学东门')
  south.content.aliases.push('晴川学院东门')
  const read = createCampusTurnAnswerer([north, south])
  for (const q of ['从青湖大学去合成展览馆怎么乘车？', '从青湖到合成展览馆怎么坐车？']) {
    const answer = read(q, when)
    assertSource(answer, north.id)
    assert.match(answer.text, /北湖/)
    assert.doesNotMatch(answer.text, /南桥/)
  }
  assert.deepEqual(read('从晴川学院坐631路去合成展览馆，在哪上车？', when).sources, [])
  assert.doesNotMatch(read('从青湖大学城去合成展览馆怎么搭车？', when).text, /北湖.*候车|南桥.*候车/)
})

test('线路方向里说的“到”不同于问本站到车，首末班表不能当接车保证', () => {
  for (const q of ['907到高铁站那头，站牌上写的线路末班是几点呀', '907开往恩平站，线路最后一趟几点发车？']) {
    const answer = ask(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /恩平高铁站.*末班21:20.*线路.*本站/)
    assert.doesNotMatch(answer.text, /22:00|16:20|36分钟/)
    for (const next of ['那到东门是几点？', '那我十点在东门肯定有车接我吧？', '我在东门22:00一定有车吗？']) {
      const prior = previous(q, answer)
      assert.equal(isCampusQuestion(next, prior), true, next)
      const stop = ask(next, when, prior)
      assertSource(stop, realBusId)
      assert.match(stop.text, /(?:没有实时|未单独提供|无法保证).*掌上公交/)
      assert.doesNotMatch(stop.text, /\d{2}:\d{2}/)
    }
  }
  for (const q of ['907到学校东门的末班是几点？', '三号门外等907路，去高铁站方向，末班到这里是几点？']) {
    const a = ask(q, when)
    assert.match(a.text, /未单独提供本站的到站时间/)
    assert.doesNotMatch(a.text, /21:20|22:00/)
  }
})

test('换目的地后问这方向的末班，按车头名称去当前线路表找，去程和返校独立核对', () => {
  const bus = route('published-departures', 683, '校外蓝亭')
  bus.content.sections[1].text = '乘683路，选择“青林总站（北城）方向”。'
  bus.content.sections.push(
    { title: '去合成剧场', text: '乘683路，选择“海河站方向”。' },
    { title: '返校', text: '返校在合成学院东门下车。从合成展览馆出发时，选择往海河站方向的车。' },
    { title: '线路时段', text: '开往青林总站，首班06:35、末班20:50；开往海河站，首班06:50、末班22:05。' },
  )
  const read = createCampusTurnAnswerer([bus])
  const q = '坐683路去合成剧场，哪个方向？'
  const change = '我改去合成展览馆，车头看哪边？'
  const toTheatre = previous(q, read(q, when))
  const toGallery = previous(change, read(change, when, toTheatre))
  const next = '这方向最后一班线路写的是几点'
  const latest = read(next, when, toGallery)
  assertSource(latest, bus.id)
  assert.match(latest.text, /青林总站.*20:50/)
  assert.doesNotMatch(latest.text, /22:05|22:00|21:20/)
  const reverse = '那返程呢？'
  const returning = read(next, when, previous(reverse, read(reverse, when, toGallery)))
  assert.match(returning.text, /海河站.*22:05/)
  assert.doesNotMatch(returning.text, /20:50/)
  const missing = read(next, when, previous(reverse, read(reverse, when, toTheatre)))
  assert.match(missing.text, /(?:未|无法|没有).*方向/)
  assert.doesNotMatch(missing.text, /22:05|20:50/)
  bus.content.sections.at(-1).text = '开往青林总站，首班06:35、末班21:13；开往海河站，首班06:50、末班22:05。'
  assert.match(createCampusTurnAnswerer([bus])(next, when, toGallery).text, /21:13/)
  assert.deepEqual(createCampusTurnAnswerer([])(next, when, toGallery).sources, [])
})

test('问隔多少分钟来一趟时核对班距，已发布的班距与实际等候时间分别处理', () => {
  for (const q of ['学校门口等907的话大概隔多少分钟一趟？', '现在等907，平均每隔多少分钟发一班？', '我在南粤学院门口，907大概几分钟来一辆？']) {
    const answer = ask(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /没有.*间隔.*掌上公交/)
    assert.doesNotMatch(answer.text, /36分钟|07:25|21:20/)
  }
  const bus = route('trial-frequency', 655, '青桥')
  bus.content.sections.push({ title: '发车间隔', text: '工作日每40分钟一班，周末待确认。' })
  const read = createCampusTurnAnswerer([bus])
  assert.match(read('655路大概隔多少分钟一班？', when).text, /工作日.*40分钟.*周末待确认/)
  assert.doesNotMatch(read('655路还要等多久？', when).text, /40分钟/)
})

test('一个校门的到站表不能冒充另一个校门的到站时间', () => {
  const bus = route('distinct-gates', 733, '紫亭')
  bus.content.sections.push({ title: '南门站首末班', text: '南门站首班 08:12 到站，周日改为 08:30。' })
  const read = createCampusTurnAnswerer([bus])
  assert.match(read('733路几点到南门站？', when).text, /08:12.*08:30/)
  const unknown = read('733路几点到北门站？', when)
  assert.match(unknown.text, /未单独提供|未确认/)
  assert.doesNotMatch(unknown.text, /08:12|08:30/)
})

test('线路时间不能从近似站名误配，连续追问反方向和同方向仍按一张线路表核对', () => {
  for (const q of ['907开往合成高铁站北广场方向的末班几点？', '907开往合成恩平站附近，末班几点？']) {
    const answer = ask(q, when)
    assert.match(answer.text, /没有确认.*方向/)
    assert.doesNotMatch(answer.text, /21:20|22:00/)
  }
  const first = '907往西门车站末班几点？'
  const second = '那反方向的末班呢？'
  const other = ask(second, when, previous(first, ask(first, when)))
  assert.match(other.text, /恩平高铁站.*21:20/)
  assert.doesNotMatch(other.text, /22:00/)
  const repeat = ask('这方向首末班各几点？', when, previous(second, other))
  assert.match(repeat.text, /恩平高铁站.*07:25.*21:20/)
  assert.doesNotMatch(repeat.text, /22:00/)
})

test('追问手机能否直接扫码，只查乘车支付证据，不把微信查车或普通票价当成收款依据', () => {
  const bus = route('fare-method', 642, '风铃亭')
  bus.content.sections.push({ title: '票价', text: '单程票价3元。可在微信查询线路变更。' })
  const q = '642路去合成展览馆，在哪上车？'
  const read = createCampusTurnAnswerer([bus])
  const trip = previous(q, read(q, when))
  const fare = '车费呢？'
  const ticket = previous(fare, read(fare, when, trip))
  for (const method of ['微信能直接扫吗？', '支付宝能扫吗？', '能用手机扫码付车费吗？']) {
    const answer = read(method, when, ticket)
    assert.equal(isCampusQuestion(method, ticket), true)
    assertSource(answer, bus.id)
    assert.match(answer.text, /没有.*支付方式.*司机/)
    assert.doesNotMatch(answer.text, /3元|微信查询|能用微信/)
    assert.deepEqual(answer.tripContext, ticket.tripContext)
    assert.deepEqual(createCampusTurnAnswerer([])(method, when, ticket).sources, [])
  }
  bus.content.sections.push({ title: '乘车支付方式', text: '本车支持刷交通卡，不支持微信扫码。' })
  const updated = createCampusTurnAnswerer([bus])
  assert.match(updated('微信能直接扫吗？', when, ticket).text, /不支持微信扫码/)
  for (const other of ['食堂能直接扫微信吗？', '微信能直接查个人成绩吗？', '那图书馆能用微信吗？'])
    assert.doesNotMatch(updated(other, when, ticket).text, /本车|交通卡|线路资料/)
})

test('地图里的全程估计和上车后的实际车程分开，数字、站数和站名都从当前资料读取', () => {
  const routeMap = route('trip-estimate', 692, '东门广场')
  routeMap.content.sections.push(
    { title: '去合成青河高铁站', text: '乘692路，选择合成青河高铁站方向，坐3站即可。' },
    { title: '站牌参考', text: '地图截图中的全程47分钟仅供查询参考。' },
  )
  const read = createCampusTurnAnswerer([routeMap])
  for (const q of ['地图上到高铁站写了个47分钟，从东门上692就要坐那么久吗？', '我上692去合成青河站，地图上显示全程要47分钟，是车程吗？']) {
    const answer = read(q, when)
    assertSource(answer, routeMap.id)
    assert.equal(isCampusQuestion(q), true, q)
    assert.match(answer.text, /坐3站[\s\S]*截图.*全程47分钟.*不能确定/)
    assert.doesNotMatch(answer.text, /36分钟|坐1站|一定要47分钟/)
  }
  routeMap.content.sections.at(-1).text = '举例中的全程43分钟、预计16:20发车只是当时的查询结果。'
  const demo = createCampusTurnAnswerer([routeMap])('地图上到高铁站写了个47分钟，从东门上692就要坐那么久吗？', when)
  assert.match(demo.text, /举例.*全程43分钟.*仅供参考.*不能确定/)
  assert.doesNotMatch(demo.text, /截图|47分钟|16:20/)
  for (const q of ['地图上到合成青河站北广场写了个47分钟，从东门上692要坐那么久吗？', '地图上到高铁站写了个47分钟，从合成远郊站上692就要坐那么久吗？', '地图上到高铁站写了个47分钟，从北门上692就要坐那么久吗？']) {
    const answer = read(q, when)
    assert.match(answer.text, /不能确定|无法确认|不能确认/)
    assert.doesNotMatch(answer.text, /坐3站|全程47分钟/)
  }
})

test('校园查询把口语问站名和车程送入问答，单独站名继续打开资料', () => {
  for (const q of ['查907实时公交的时候学校这个站全名搜啥？', '从高铁站坐907回学校，车头写啥？', '907是直接到商场门口的吗？'])
    assert.equal(isCampusQuestion(q), true, q)
  const lookup = ask('查907实时公交的时候学校这个站全名搜啥？', when)
  assertSource(lookup, realBusId)
  assert.match(lookup.text, /掌上公交.*南粤学院东门/)
  assert.doesNotMatch(lookup.text, /无法确认还要等几分钟/)
  for (const q of ['学校东门', '907', '高铁站', '站牌全名', '907公交'])
    assert.equal(isCampusQuestion(q), false, q)
})

test('问能否直达门口时，给出已登记的下车后步行，不能把店名当成门口停靠的证据', () => {
  const q = '从学校去超市，907是直接到商场门口的吗？'
  const mall = ask(q, when)
  assertSource(mall, realBusId)
  assert.match(mall.text, /没有确认.*门口[\s\S]*望江府.*下车.*步行[\s\S]*估算.*418米.*6分钟.*参考/)
  assert.doesNotMatch(mall.text, /可以直达|无需步行/)
  const stop = route('shop-door', 698, '银色路灯')
  stop.content.sections.push({ title: '去合成新城超市（东湖店）', text: '乘698路，在“星河站”下车，再步行到门店。约需7分钟。' })
  const read = createCampusTurnAnswerer([stop])
  const known = read('698路能直达合成新城超市门口吗？', when)
  assertSource(known, stop.id)
  assert.match(known.text, /没有确认.*门口[\s\S]*星河站.*步行.*7分钟/)
  const other = read('698路能直接到合成新城超市南湖店门口吗？', when, previous(q, mall))
  assert.deepEqual(other.sources, [])
  assert.doesNotMatch(other.text, /星河站|7分钟|望江府|418米/)
  const missing = read('698路能直达合成展览馆门口吗？', when)
  assert.match(missing.text, /没有确认.*门口/)
  assert.doesNotMatch(missing.text, /星河站|7分钟|望江府|418米/)
})

test('亲友来校从车站出发，改从学校上车时再查去程，不能只看站名猜方向', () => {
  for (const q of ['朋友刚到恩平站，来咱学校坐哪个方向？', '我在恩平高铁站，坐公交到我们学校该看哪个方向？', '从恩平站来学校，要坐哪路车？']) {
    const answer = ask(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /南粤学院东门.*往西门车站方向/)
    assert.doesNotMatch(answer.text, /高铁站方向|坐1站|让.*字牌/)
    const stop = '下车时看什么站名？'
    const result = ask(stop, when, previous(q, answer))
    assertSource(result, realBusId)
    assert.match(result.text, /东门站下车.*南粤学院东门/)
    const out = ask('从学校回恩平高铁站，方向一样吗？', when, previous(stop, result))
    assertSource(out, realBusId)
    assert.match(out.text, /方向.*(?:相反|不同).*高铁站方向.*坐1站/s)
  }
  assert.match(ask('刚到学校，要坐公交去恩平高铁站，车头看哪个方向？', when).text, /高铁站方向.*坐1站/)
  for (const q of ['从合成北高铁站来学校，907车头看哪个方向？', '在合成北高铁站，坐907去我们学校，车头朝哪？'])
    assert.doesNotMatch(ask(q, when).text, /西门车站|高铁站方向|三号门/)
})

test('来校方向按当前原件核对，车站同名的其他线路不能代选', () => {
  const bus = route('fictional-station', 628, '蓝色长亭')
  bus.content.sections.push(
    { title: '去白河高铁站', text: '乘628路，选择“白河高铁站方向”。' },
    { title: '怎样返校', text: '在学院北门站下车。从白河高铁站出发时，选择往合成总站方向的车。' },
  )
  const q = '刚到白河高铁站，来我们学校乘哪个方向的车？'
  assert.match(createCampusTurnAnswerer([bus])(q, when).text, /学院北门站.*合成总站方向/)
  const second = { ...bus, id: 'other-line' }
  const ambiguous = createCampusTurnAnswerer([bus, second])(q, when)
  assert.equal(ambiguous.sources.length, 2)
  assert.doesNotMatch(ambiguous.text, /合成总站方向/)
  bus.content.sections.pop()
  assert.doesNotMatch(createCampusTurnAnswerer([bus])(q, when).text, /合成总站方向|白河高铁站方向/)
})

test('返校后追问多人单程费用，保留单价条件和刚才的行程', () => {
  const q = '在恩平高铁站坐907回学校，哪个方向？'
  const before = previous(q, ask(q, when))
  for (const [price, total] of [['他俩人，单程要备几块？', 4], ['3个人单程一共几块？', 6]]) {
    const reply = ask(price, when, before)
    assertSource(reply, realBusId)
    assert.match(reply.text, new RegExp(`单程 2 元.*约 ${total} 元`))
    assert.deepEqual(reply.tripContext, before.tripContext)
  }
  assert.doesNotMatch(ask('我们两个人买面包要几块？', when, before).text, /单程|约 4 元/)
})

test('先到学校再赶往车站，线路首班不能当作校门到站或按时到达的保证', () => {
  for (const q of ['907早上7:25就到校门，我八点前能到恩平高铁站吗？', '七点多那趟到学校，八点之前一定能到高铁站吧？']) {
    const result = ask(q, when)
    assert.equal(isCampusQuestion(q), true)
    assertSource(result, realBusId)
    assert.match(result.text, /不能保证|无法保证/)
    assert.match(result.text, /高铁站.*首班07:25.*线路.*本站/)
    assert.doesNotMatch(result.text, /西门车站|22:00|返校/)
  }
  const q = '七点到学校，八点前能到合成北高铁站吧？'
  assert.doesNotMatch(ask(q, when).text, /07:25|恩平高铁站方向/)
})

test('问截图能否每天照用，不能把当时查询结果变成固定发车提醒', () => {
  for (const q of ['截图上907预计16:20发车，能按这个点每天出门吗？', '公交截图里的发车时刻是固定班次吗？']) {
    const result = ask(q, when)
    assert.equal(isCampusQuestion(q), true)
    assertSource(result, realBusId)
    assert.match(result.text, /举例.*当时.*不作为固定班次/)
    assert.doesNotMatch(result.text, /开放时段|07:25|21:20/)
  }
  assert.equal(isCampusQuestion('907路'), false)
  assert.doesNotMatch(ask('截图上合成988路发车时间固定吗？', when).text, /16:20|907/)
  const second = route('photo', 613, '紫色小亭')
  second.content.aliases.push('公交')
  const both = createCampusTurnAnswerer([...CAMPUS_SERVICE_MATERIALS, second])('公交截图发车时间固定吗？', when)
  assert.doesNotMatch(both.text, /16:20/)
})

test('追问线路时段排除否认的到站含义，再追问校门到站时不报线路时刻', () => {
  const q = '从学校去高铁站坐几站？'
  const prior = previous(q, ask(q, when))
  for (const follow of ['那边末班呢，我只查整条线，别当成校门到站', '我查的是线路末班，不是校门到站时间']) {
    const result = ask(follow, when, prior)
    assert.equal(isCampusQuestion(follow, prior), true, follow)
    assertSource(result, realBusId)
    assert.match(result.text, /高铁站.*末班21:20.*不能当作本站到站时间/)
    assert.doesNotMatch(result.text, /22:00/)
    const check = previous(follow, result)
    for (const stop of ['东门几点到？', '我问的不是线路末班，是校门到站时间']) {
      const reply = ask(stop, when, check)
      assertSource(reply, realBusId)
      assert.match(reply.text, /未单独提供本站的到站时间/)
      assert.doesNotMatch(reply.text, /\d{2}:\d{2}/)
    }
  }
})

test('学校站全名按查车原文回答，在校内去候车点时给实际地标', () => {
  for (const q of ['掌上公交查学校东门的站名要输入啥？', '掌上公交里恩平这边学校站应该搜啥全名？']) {
    assert.equal(isCampusQuestion(q), true, q)
    const answer = ask(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /恩平907.*南粤学院东门/)
  }
  const sign = ask('校门外等公交看哪个标志，出门哪只手？', when)
  assertBoarding(sign)
  assert.match(sign.text, /三角形/)
  for (const q of ['从快递驿站走去三号门等公交，往哪边走？', '从宿舍去三号门坐车，过了驿站往哪边拐？']) {
    const answer = ask(q, when)
    assertBoarding(answer)
    assert.match(answer.text, /驿站.*往右.*三号门/)
  }
  assert.doesNotMatch(ask('合成西校区校门外等公交看哪个标志？', when).text, /让.*字牌/)
  assert.doesNotMatch(ask('从宿舍去六号门坐公交往哪边走？', when).text, /右手边.*让/)
})

test('两种去向同一候车点，辨认车头时分开，并保留过马路的不确定性', () => {
  const q = '我和室友在三号门一起等907路，我去高铁站她去商场，能上同一辆吗？'
  const pair = ask(q, when)
  assertSource(pair, realBusId)
  assert.match(pair.text, /方向都在这里候车/)
  assert.match(pair.text, /商场|超市/)
  assert.match(pair.text, /西门车站.*方向/)
  assert.match(pair.text, /高铁站方向/)
  const shop = '改去昌大昌坐几站？'
  const cross = ask('去这个方向还得到马路对面等吗？', when, previous(shop, ask(shop, when)))
  assertBoarding(cross)
  assert.match(cross.text, /方向都在这里候车/)
  assert.match(cross.text, /没有说明是否需要过马路/)
  assert.doesNotMatch(ask('我去商场北区她去高铁站，一起等907路上车吗？', when).text, /西门车站.*方向/)
})

test('临时换站的传言不能用日常候车点代答', () => {
  const q = '907路今天施工换站了吗？'
  assert.equal(isCampusQuestion(q), true)
  const result = ask(q, when)
  assertSource(result, realBusId)
  assert.match(result.text, /没有.*改站|不能确认.*改站/)
  assert.doesNotMatch(result.text, /三号门|让.*字牌/)
})

test('已经到下车站再问换乘，只说明有依据的下一段，不能让同学再坐一遍', () => {
  for (const q of ['已经到幸福百货站了，去昌大昌要换车吗？', '刚到幸福百货这站了，去昌大昌恩平店还得换乘吗？', '我刚下车在望江府，要去昌大昌还得再换乘吗？']) {
    const result = ask(q, when)
    assert.equal(isCampusQuestion(q), true, q)
    assertSource(result, realBusId)
    assert.match(result.text, /不用换|无需换/)
    assert.match(result.text, /步行.*昌大昌/)
    assert.doesNotMatch(result.text, /坐4站|让.*字牌|西门车站方向/)
  }
  const shuttle = route('other-transfer', 649, '红亭')
  shuttle.content.sections[1].text = '在“合成桥站”下车，再步行到接驳点。再换车到合成展览馆。'
  const change = createCampusTurnAnswerer([shuttle])('刚到合成桥站，去合成展览馆还得换车吗？', when)
  assert.doesNotMatch(change.text, /不用换|无需换/)
  for (const q of ['刚到合成艺术站，去昌大昌得换车吗？', '刚到幸福百货北站，去昌大昌还得换乘吗？', '刚到幸福百货站，去昌大昌合成店还得换乘吗？']) {
    assert.equal(isCampusQuestion(q), true, q)
    const result = ask(q, when)
    assert.match(result.text, /不.*确认|无法确定|没有.*确认/)
    assert.doesNotMatch(result.text, /坐4站|无需换|不用换|418米/)
  }
})

test('从商场路线转问能否收银，不拿同名营业点或公交末班充当收银时间', () => {
  const trip = '去昌大昌方向坐几站？'
  const prior = previous(trip, ask(trip, when))
  assert.equal(prior.tripContext?.destination, '昌大昌')
  const result = ask('那家超市今晚还能结账吗？', when, prior)
  assert.match(result.text, /昌大昌.*无法确认.*(?:收银|结账)/)
  assert.doesNotMatch(result.text, /21:20|22:00|小卖部|西门车站/)
  assert.doesNotMatch(ask('另一家超市还开门吗？', when, prior).text, /昌大昌/)
  assert.doesNotMatch(createCampusTurnAnswerer([])('那家超市今晚还能结账吗？', when, prior).text, /昌大昌/)
})

test('到站、出站和简称来校的说法都按始发地查，人已到校则重新确定去向', () => {
  for (const q of ['刚到恩平高铁站，来咱们学校选哪边？', '在高铁站来咱学校得坐什么方向？', '我到了恩平站，来我们学校要坐哪个方向？', '刚从恩平站出来去咱学校，看哪边的车？', '到恩平站了来学校坐哪趟车？', '已经到恩平高铁站，怎么来南粤？', '刚到恩平高铁站，来校看哪边？', '恩平站来我们学校公交怎么坐？']) {
    const result = ask(q, when)
    assert.equal(isCampusQuestion(q), true, q)
    assertSource(result, realBusId)
    assert.match(result.text, /东门站下车.*西门车站方向/, q)
    assert.doesNotMatch(result.text, /高铁站方向|三号门|望江府/)
  }
  assert.match(ask('已经到学校，能坐哪路公交到恩平高铁站？', when).text, /恩平高铁站方向/)
  for (const q of ['合成北高铁站到学校坐哪边的车？', '从合成北站，坐907来我们学校选哪边？', '我到了合成北站，来我们学校坐哪边的车？'])
    assert.doesNotMatch(ask(q, when).text, /西门车站方向|恩平高铁站方向/, q)
})

test('预估发车和旧图时刻只能作为当次查询参考，反问也不按固定班次作答', () => {
  for (const q of ['907路，旧截图里预计16:20开，今天也准吗？', '地图上907路预计16:20发车，真能按这个点出门？', '907路上周的截图写16:20，难道天天都是这个点？', '907旧截图里说的预计发车时间靠谱吗？', '907路截图里的预计发车时间，能保证我有车坐吗？']) {
    const result = ask(q, when)
    assert.match(result.text, /举例.*当时.*不作为固定班次/, q)
    assert.doesNotMatch(result.text, /候车|开放时段|07:25|21:20/)
    assertSource(result, realBusId)
    assert.equal(isCampusQuestion(q), true, q)
  }
  const trip = '去恩平站坐907，车头看哪个方向？'
  const prior = previous(trip, ask(trip, when))
  for (const q of ['难不成预计发车就等于固定班次？', '那张图上的发车时间，今天还算数吗？', '这班车的截图上预计16:20开，靠谱吗？']) {
    const result = ask(q, when, prior)
    assert.equal(isCampusQuestion(q, prior), true, q)
    assertSource(result, realBusId)
    assert.match(result.text, /不作为固定班次/)
    assert.deepEqual(result.tripContext, prior.tripContext)
    assert.deepEqual(createCampusTurnAnswerer([])(q, when, prior).sources, [])
  }
  assert.match(ask('907路的末班车几点发车？', when).text, /21:20/)
  assert.match(ask('907路预计多久到站？', when).text, /实时车辆/)
  for (const q of ['食堂截图里预计16:20开门，算准吗？', '高铁截图里预计16:20开，准吗？'])
    assert.doesNotMatch(ask(q, when, prior).text, /班次|907|16:20/)
})

test('城市与车号连写时先答估算能否照用，钟点不能充当线路号', () => {
  const first = route('city-centre-line', 643, '青台')
  first.content.sections.push({ title: '站牌参考', text: '旧截图里预计15:07发车只是当时的显示，不作为每日发车依据。' })
  const read = createCampusTurnAnswerer([first, route('clock', 15, '西亭')])
  for (const q of ['江北643的截图说15:07发车，哪天都准吗？', '旧图上说三点发车，现在也照用？指的是江北643', '根据截图的时间去等车就行吗？江北643预计三点发车']) {
    const result = read(q, when)
    assert.equal(isCampusQuestion(q), true)
    assertSource(result, first.id)
    assert.match(result.text, /15:07.*不作为/)
    assert.doesNotMatch(result.text, /青台|西亭/)
  }
  assert.deepEqual(read('截图上说15:07发车，是这班吗？', when).sources, [])
  const prior = previous('643路去高铁站', read('643路在哪候车', when))
  const unknown = read('南区813的旧图上预计15:07发车，这班有保证吗？', when, prior)
  assert.deepEqual(unknown.sources, [])
  assert.doesNotMatch(unknown.text, /15:07|青台/)
})

test('预估发车按当前线路核对，换线和同号异区都不能移用别处时刻', () => {
  const first = route('photo-west', 614, '藤桥')
  first.content.sections.push({ title: '站牌参考', text: '旧截图里预计19:43发车是当时的查询信息，不作为固定班次。' })
  const second = route('photo-south', 837, '红桥')
  const read = createCampusTurnAnswerer([first, second])
  const q = '614路地图上说预计19:43发车，难道每次都这个点？'
  const photo = read(q, when)
  assertSource(photo, first.id)
  assert.match(photo.text, /不作为固定班次/)
  assert.equal(isCampusQuestion(q), true)
  const prior = previous(q, photo)
  const swap = read('换乘837路，旧截图里预计14:01开，这靠谱吗？', when, prior)
  assertSource(swap, second.id)
  assert.match(swap.text, /固定班次.*运营方/)
  assert.doesNotMatch(swap.text, /19:43|14:01|16:20|候车/)
  assert.deepEqual(read('999路预计19:43发车，这是固定班次？', when, prior).sources, [])
  const other = route('photo-east', 614, '蓝桥', '合成东区')
  const joint = createCampusTurnAnswerer([first, other])(q, when, prior)
  assert.equal(joint.sources.length, 2)
  assert.doesNotMatch(joint.text, /19:43/)
})

test('图里写的另一条车次不能继承前一条，明确改查末班则按线路时刻答', () => {
  const first = '坐907去昌大昌，要坐几站？'
  const prior = previous(first, ask(first, when))
  assert.deepEqual(ask('截图里999预计16:20发车，准不准？', when, prior).sources, [])
  for (const q of ['截图里907预计16:20发车，准不准？', '地图上显示907预计16:20发车，这能信？']) {
    assert.equal(isCampusQuestion(q), true, q)
    assertSource(ask(q, when), realBusId)
    assert.match(ask(q, when).text, /不作为固定班次/)
  }
  const hours = ask('我不是问截图的预计发车时间，我想看末班。', when, prior)
  assert.match(hours.text, /西门车站.*22:00/)
  assert.doesNotMatch(hours.text, /16:20|21:20/)
})

test('改目的地后短问站数，回答当前去向和下车站，不重复候车地标', () => {
  const start = '去恩平站坐907，车头看哪个方向？'
  const trip = previous(start, ask(start, when))
  const correction = '我改去昌大昌'
  const changed = previous(correction, ask(correction, when, trip))
  assert.equal(changed.tripContext.destination, '昌大昌')
  for (const q of ['几站？', '那几个站下车？', '一共多少站？', '上车后要数几站才能下？']) {
    const result = ask(q, when, changed)
    assertSource(result, realBusId)
    assert.match(result.text, /西门车站.*坐4站.*望江府/s, q)
    assert.doesNotMatch(result.text, /三号门|高铁站方向|坐1站/)
    assert.deepEqual(result.tripContext, changed.tripContext)
    assert.equal(isCampusQuestion(q, changed), true, q)
  }
  const short = '改去昌大昌吧'
  const revised = previous(short, ask(short, when, trip))
  assert.match(ask('几个站？', when, revised).text, /坐4站.*望江府/)
  const next = '改成去高铁站'
  const rail = previous(next, ask(next, when, changed))
  assert.equal(rail.tripContext.destination, '高铁站')
  assert.match(ask('上了车第几站下？', when, rail).text, /高铁站方向.*坐1站/)
  for (const q of ['从合成北站出发要几站？', '那坐998路呢，要坐几个站？', '车都开半天了，离下车还剩几站？'])
    assert.doesNotMatch(ask(q, when, changed).text, /坐4站|望江府/, q)
})

test('同名目的地换线后站数只取当前有效原文，撤回、缺失或未选方向均不能代猜', () => {
  const west = route('count-west', 614, '藤桥')
  const south = route('count-south', 837, '红桥')
  west.content.sections[1].text = '乘614路，选择合成蓝湾方向，坐7站。'
  south.content.sections[1].text = '乘837路，选择合成蓝湾方向，坐9站。'
  const read = createCampusTurnAnswerer([west, south])
  const first = '坐614路去合成展览馆，要坐几站？'
  const prior = previous(first, read(first, when))
  const swap = '我改坐837路去合成展览馆，要坐几站？'
  const selected = previous(swap, read(swap, when, prior))
  const q = '几个站？'
  const answer = read(q, when, selected)
  assertSource(answer, south.id)
  assert.match(answer.text, /837路.*坐9站/)
  assert.doesNotMatch(answer.text, /614|坐7站/)
  assert.deepEqual(createCampusTurnAnswerer([west])(q, when, selected).sources, [])
  const both = read('改去合成展览馆', when, prior)
  assert.equal(both.sources.length, 2)
  assert.doesNotMatch(both.text, /坐[79]站/)
  south.content.sections[1].text = '乘837路，选择合成蓝湾方向，坐5站。'
  assert.match(createCampusTurnAnswerer([west, south])(q, when, selected).text, /坐5站/)
  south.content.sections[1].text = '乘837路，选择合成蓝湾方向，坐两个站。'
  assert.match(createCampusTurnAnswerer([south])(q, when, selected).text, /坐两个站/)
  south.content.sections[1].text = '乘837路，选择合成蓝湾方向。'
  assert.match(createCampusTurnAnswerer([west, south])(q, when, selected).text, /没有.*站数|未.*站数/)
  const start = '614路在哪等车？'
  assert.match(read(q, when, previous(start, read(start, when))).text, /目的地/)
  west.content.sections.push({ title: '去合成展览馆吧', text: '乘614路，选择合成西湖方向，坐2站。' })
  const named = createCampusTurnAnswerer([west])
  const change = '改去合成展览馆吧'
  assert.match(named(q, when, previous(change, named(change, when, prior))).text, /坐2站/)
})

test('等车和乘车都给查询方法，说明参考车内报站的前提', () => {
  for (const q of ['我等907已经20分钟了，现在离我还有几站', '907路还剩几站到学校？', '坐上907了，去高铁站还剩几站？', '坐上907了去商场还剩几站啊']) {
    const a = ask(q, when)
    assertSource(a, realBusId)
    assert.match(a.text, /没有实时.*剩余站数.*已上车.*报站.*掌上公交/, q)
    assert.doesNotMatch(a.text, /坐[14]站|请对照车内报站/, q)
  }
  for (const q of ['我到了高铁站，还有几站才到广州', '坐上998了，去高铁站还剩几个站']) {
    const a = ask(q, when)
    assert.doesNotMatch(a.text, /三号门|坐[14]站|907/, q)
    assert.ok(!a.sources.some(s => s.sourceId === realBusId), q)
  }
})

test('已在路上时不把全程站数当剩余站数，也不从已过站数自行相减', () => {
  const start = '坐907去恩平高铁站几站？'
  const prior = previous(start, ask(start, when))
  for (const q of ['我已经在车上了，到那还剩几站？', '现在还差几个站啊', '907路到学校还有几站？', '去超市坐907，车走了两站，还剩几站？', '907离三号门还剩多少站呀']) {
    assert.ok(isCampusQuestion(q, prior), q)
    const answer = ask(q, when, prior)
    assertSource(answer, realBusId)
    assert.match(answer.text, /没有实时.*剩余站数.*掌上公交/, q)
    assert.doesNotMatch(answer.text, /[坐剩余]?[124一两四]站|望江府/, q)
  }
  assert.match(ask('从学校坐907去昌大昌超市，一共要坐几站？', when).text, /坐4站/)
  assert.doesNotMatch(ask('从学校坐907去超市，一共要坐几站？', when).text, /坐4站/)
  for (const q of ['我上高铁了，还有几站？', '地铁还剩几站到大学城？', '改坐999路，还剩几站？'])
    assert.ok(!ask(q, when, prior).sources.some(s => s.sourceId === realBusId), q)
})

test('问线路图上的全程分钟数时能从查校园进入，不拿开门时间解释车程', () => {
  for (const q of ['907路全程显示36分钟，是在车上这么久吗', '907路截图上全程36分钟，都是坐车的时间吗？']) {
    assert.ok(isCampusQuestion(q), q)
    const answer = ask(q, when)
    assertSource(answer, realBusId)
    assert.match(answer.text, /全程时间不能确定.*车程/, q)
    assert.doesNotMatch(answer.text, /开放时段/)
  }
  assert.equal(isCampusQuestion('907路全程截图'), false)
})

test('学生猜的站数不能代替目的地，改口或单问都按当前方向核对', () => {
  const original = '去昌大昌超市坐哪边的车？'
  const start = previous(original, ask(original, when))
  assert.match(ask('数几站下？', when, start).text, /坐4站/)
  for (const context of [undefined, start]) {
    for (const q of ['等下我记岔了，舍友要去的是恩平站，也是坐四站？', '坐907去恩平站要坐4站吗', '实际去恩平高铁站，是坐四站吗？', '学校去恩平站，要四站吗？', '去恩平站是4站吗？']) {
      const answer = ask(q, when, context)
      assertSource(answer, realBusId)
      assert.match(answer.text, /恩平高铁站方向.*坐1站/, q)
      assert.doesNotMatch(answer.text, /西门车站方向|望江府|坐4站|昌大昌/, q)
      assert.ok(isCampusQuestion(q, context), q)
    }
  }
  const toRail = '去高铁站，坐一站吗？'
  const rail = previous(toRail, ask(toRail, when))
  const swapped = ask('我改去昌大昌超市是坐一站吗？', when, rail)
  assert.match(swapped.text, /西门车站[\s\S]*坐4站/)
  assert.doesNotMatch(swapped.text, /高铁站方向|坐1站/)
  assert.match(ask('从恩平站坐车到学校坐四站？', when).text, /没有写明返程站数/)
  for (const q of ['去合成海岸站坐一站吗？', '换成地铁坐一站吗？'])
    assert.doesNotMatch(ask(q, when, rail).text, /坐1站|望江府/, q)
})

test('不同线路和后续更新用当前原文核对猜测，不能把别的方向的站数作答案', () => {
  const bus = route('fact-check', 619, '蓝湖')
  bus.content.sections[1].text = '乘619路，选择合成蓝湾方向，坐7站。'
  bus.content.sections.push({ title: '去合成南城', text: '乘619路，选择合成南城方向，坐3站。' })
  const q = '同学要去合成展览馆，也是坐三站吗？'
  const result = () => createCampusTurnAnswerer([bus])(q, when)
  assert.match(result().text, /蓝湾方向.*坐7站/)
  assert.doesNotMatch(result().text, /南城|坐3站/)
  bus.content.sections[1].text = '乘619路，选择合成绿洲方向，坐6站。'
  assert.match(result().text, /绿洲方向.*坐6站/)
  bus.content.sections[1].text = '乘619路，选择合成绿洲方向。'
  assert.match(result().text, /没有写明站数/)
  bus.content.sections.splice(1, 1)
  assert.doesNotMatch(result().text, /南城|坐3站/)
})

test('去商场后追问下车是否就在门口，核对同一条资料里最后一段步行，更新和换站不沿用', () => {
  const q = '我在学校，去昌大昌坐哪边的车啊'
  const count = '数几站下？'
  const next = previous(count, ask(count, when, previous(q, ask(q, when))))
  for (const question of ['下车就是超市门口吗', '那我下了车就到店门口了？']) {
    assert.equal(isCampusQuestion(question, next), true)
    const result = ask(question, when, next)
    assertSource(result, realBusId)
    assert.match(result.text, /没有确认.*门口[\s\S]*望江府.*下车.*步行/)
    assert.doesNotMatch(result.text, /就在门口/)
    assert.deepEqual(createCampusTurnAnswerer([])(question, when, next).sources, [])
  }
  const bus = route('last-shop', 624, '青树')
  const title = '去合成海岸超市'
  bus.content.sections[1] = { title, text: '乘624路，选择合成海岸方向。在“蓝湖站”下车，步行到合成海岸超市。' }
  const first = '去合成海岸超市坐624路看哪个方向？'
  const turn = previous(first, createCampusTurnAnswerer([bus])(first, when))
  assert.equal(turn.tripContext?.destination, '合成海岸超市')
  const question = '下车就是超市门口吗？'
  const follow = () => createCampusTurnAnswerer([bus])(question, when, turn)
  assert.match(follow().text, /蓝湖站/)
  bus.content.sections[1].text = '乘624路，选择合成海岸方向。在“北塔站”下车，步行到合成海岸超市。'
  assert.match(follow().text, /北塔站/)
  assert.doesNotMatch(follow().text, /蓝湖站/)
  bus.content.sections[1].title = '去合成星河超市'
  assert.doesNotMatch(follow().text, /北塔站|蓝湖站/)
  const rail = '从学校去高铁站坐哪边的车？'
  assert.doesNotMatch(ask(question, when, previous(rail, ask(rail, when))).text, /望江府|昌大昌|坐1站/)
})

test('来校、刷学生卡、再从校门反向乘车后核对这段车程', () => {
  let context
  function next(question) {
    assert.equal(isCampusQuestion(question, context), true, question)
    const answer = ask(question, when, context)
    assertSource(answer, realBusId)
    context = previous(question, answer)
    return answer.text
  }
  assert.match(next('我人刚到恩平高铁站，907坐哪边，回学校在哪个站下？'), /南粤学院东门.*往西门车站方向/)
  const card = next('那在车上能刷学生卡打折不？')
  assert.match(card, /没有写明.*优惠|无法确认.*折/)
  assert.doesNotMatch(card, /参考票价|打[一二三四五六七八九\d]折/)
  const out = next('过两天要反着坐回去，校门口上车要坐几站？')
  assert.match(out, /恩平高铁站方向.*坐1站/)
  assert.doesNotMatch(out, /西门车站方向|坐4站/)
  assert.match(next('有人说全程得三十六分钟，我这段路也是这么久？'), /举例.*全程36分钟.*参考.*不能确定/)
})

function roundTrip() {
  const bus = route('asymmetric-route', 749, '合成西门')
  bus.content.sections[1].text = '乘749路，选择“合成展览馆方向”，坐5站。'
  bus.content.sections.push(
    { title: '返校', text: '从合成展览馆出发时，选择往合成西门方向的车，坐8站，在学校西门下车。' },
    { title: '学生票优惠', text: '需先激活学生卡，刷卡乘车打七折。' },
    { title: '站牌参考', text: '地图截图中的全程52分钟只供参考。' },
  )
  return bus
}

test('反向乘车分别读取去返两份原文，更新、撤下或换题后不沿用旧站数和折扣', () => {
  const bus = roundTrip()
  const read = createCampusTurnAnswerer([bus])
  const start = '从合成展览馆坐749路回学校，坐几站？'
  const home = read(start, when)
  assert.match(home.text, /合成西门方向.*坐8站/)
  const context = previous(start, home)
  const q = '明天反过来坐要几站？'
  const out = read(q, when, context)
  assertSource(out, bus.id)
  assert.match(out.text, /合成展览馆方向.*坐5站/)
  assert.doesNotMatch(out.text, /坐8站/)
  assert.match(read('过几天从学校反着坐回去要多少站？', when, context).text, /合成展览馆方向.*坐5站/)
  const back = read('那原路坐回去要坐几站？', when, previous(q, out))
  assert.match(back.text, /合成西门方向.*坐8站/)
  assert.doesNotMatch(back.text, /坐5站/)
  bus.content.sections[1].text = '乘749路，选择“合成南岸方向”，坐9站。'
  assert.match(createCampusTurnAnswerer([bus])(q, when, context).text, /合成南岸方向.*坐9站/)
  assert.deepEqual(createCampusTurnAnswerer([])(q, when, context).sources, [])
  for (const other of ['饭堂刷学生卡也打折吗？', '反过来坐地铁要坐几站？', '反着坐去合成新区是三站吗？', '改去合成新区要坐几站？'])
    assert.doesNotMatch(read(other, when, context).text, /七折|合成西门方向|坐5站/, other)
})

test('票务和全程估计追问用当前线路资料，返校时不代入出校行程', () => {
  const bus = roundTrip()
  const read = createCampusTurnAnswerer([bus])
  const start = '从合成展览馆坐749路回学校，坐几站？'
  const context = previous(start, read(start, when))
  const card = '那学生卡有优惠吗？'
  const discount = read(card, when, context)
  assertSource(discount, bus.id)
  assert.deepEqual(discount.tripContext, context.tripContext)
  assert.match(discount.text, /先激活学生卡.*七折/)
  const method = '那我能刷学生卡吗？'
  assert.match(read(method, when, context).text, /先激活学生卡/)
  const withoutDiscount = structuredClone(bus)
  withoutDiscount.content.sections.splice(3, 1, { title: '支付方式', text: '可刷交通卡。' })
  const check = createCampusTurnAnswerer([withoutDiscount])
  assert.match(check(method, when, context).text, /无法确认.*学生卡/)
  assert.match(check(card, when, context).text, /无法确认.*折/)
  withoutDiscount.content.sections.push({ title: '票价', text: '单程8元，可用学生卡乘车。' })
  const paymentOnly = createCampusTurnAnswerer([withoutDiscount])
  assert.match(paymentOnly(method, when, context).text, /可用学生卡/)
  assert.match(paymentOnly(card, when, context).text, /无法确认.*折/)
  const timing = '听说全程用了40分钟，那我这一段也要这么久吗？'
  const incoming = read(timing, when, context)
  assertSource(incoming, bus.id)
  assert.deepEqual(incoming.tripContext, context.tripContext)
  assert.match(incoming.text, /不能确定.*车程/)
  assert.doesNotMatch(incoming.text, /坐5站|合成展览馆方向|40分钟/)
  const go = '从学校去合成展览馆坐几站？'
  const outgoing = read(timing, when, previous(go, read(go, when)))
  assert.match(outgoing.text, /全程52分钟.*参考.*不能确定/)
  assert.doesNotMatch(outgoing.text, /40分钟|坐8站/)
})

test('从校内改去车站接人，目的地和后续方向一起切换', () => {
  const first = '我在学校，去昌大昌买东西，907该看车头写的哪个方向？'
  const before = previous(first, ask(first, when))
  assert.equal(before.tripContext.destination, '昌大昌')
  const q = '改主意了，还是从学校走，先去恩平站接人。要坐几站？'
  assert.ok(isCampusQuestion(q, before))
  const answer = ask(q, when, before)
  assertSource(answer, realBusId)
  assert.match(answer.text, /恩平高铁站方向.*坐1站/)
  assert.doesNotMatch(answer.text, /西门车站|坐4站|望江府/)
  const next = previous(q, answer)
  assert.equal(next.tripContext.destination, '恩平站')
  assert.match(ask('那回学校呢？', when, next).text, /学校东门站下车.*往西门车站方向/)
  for (const other of [
    '从汽车站走，去恩平站接人要坐几站？',
    '我在商场，去恩平站接人坐几站？',
    '我在合成医院，去恩平站接人坐几站？',
    '改坐999路去恩平站接人，坐几站？',
    '去恩平站接人，换成坐地铁要坐几站？',
    '改去恩平站接人服务中心，坐几站？',
  ]) {
    assert.doesNotMatch(ask(other, when, before).text, /高铁站方向|坐[14]站|望江府/, other)
  }
})

test('车站接送按当期原文确认站数，保留完整地名和新线路', () => {
  const bus = route('transfer-station', 635, '合成天桥')
  const ride = { title: '去合成北站', text: '乘635路，选择合成湾方向，坐7站。' }
  bus.content.sections.push(ride)
  const q = '从学校坐635路去合成北站送朋友要坐几站？'
  const read = () => createCampusTurnAnswerer([bus])
  const a = read()(q, when)
  assertSource(a, bus.id)
  assert.match(a.text, /合成湾方向.*坐7站/)
  ride.text = '乘635路，选择合成湾方向。'
  assert.match(read()(q, when).text, /没有写明站数/)
  const follow = '从学校去合成北站接同学，要坐几站？'
  assert.match(read()(follow, when, previous(q, a)).text, /没有写明站数/)
  bus.content.sections.push({ title: '去合成北站送朋友', text: '乘635路，选择合成剧院方向，坐2站。' })
  assert.match(read()(q, when).text, /合成剧院方向.*坐2站/)
})

test('核实校门外的站牌说法时，“那里”指向本句地标，仍核实校门和实际起点', () => {
  for (const q of [
    '室友说出了三号门就往左走到东门站牌底下等907，真的在那里上车吗？',
    '从三号门往左走到东门站牌底下等907，真的是在站牌那里上车吗？',
    '三号门出来向左看到站牌，907在那儿上车吗？',
    '我在三号门外，朋友说往左走到东门站牌底下等907，真的在那里上车吗？',
  ]) {
    assert.ok(isCampusQuestion(q), q)
    const answer = ask(q, when)
    assertBoarding(answer)
    assert.match(answer.text, /三号门.*面对校外.*右手.*三角形.*让/)
    assert.match(answer.text, /往左.*东门.*站牌.*实际候车点不同/)
  }
  for (const q of [
    '出了二号门向左走到东门站牌等907，真的在那里上车吗？',
    '出了东门向左看到站牌，907真的在那里上车吗？',
    '出了学校东门左转看见站牌就是907的上车点吗？',
    '刚到恩平站，听说三号门左边站牌等907，真的在那里上车吗？',
    '三号门往左走到二号门站牌等907，真的在那里上车吗？',
    '朋友说三号门左边有站牌，改停了，907真的在那里上车吗？',
    '我在汽车站，听说出了三号门往左看到站牌，907真的在那里上车吗？',
    '从合成车站出发，听说三号门往左有站牌，907在那里上车吗？',
    '三号门外向左到站牌等907，今天临时换站，真的在那里上车吗？',
    '从恩平站回学校，907在三号门站牌那里上车吗？',
    '我在车站右边看见一个站牌，907在那里上车吗？',
  ]) {
    assert.doesNotMatch(ask(q, when).text, /右手边|三角形|让.*字牌/, q)
  }
})

test('核实路牌按所问线路读当期原文，异地同线不能沿用', () => {
  const bus = route('sign-check', 615, '四号门旁的合成绿亭')
  const q = '出了四号门往右见到路牌，615路真的在那边上车吗？'
  const read = () => createCampusTurnAnswerer([bus])(q, when)
  assertSource(read(), bus.id)
  assert.match(read().text, /四号门旁的合成绿亭/)
  bus.content.sections[0].text = '请到五号门对面的合成白塔候车。'
  const changed = read()
  assert.doesNotMatch(changed.text, /合成绿亭|合成白塔|三号门/)
  assert.match(changed.text, /没有确认|无法确认/)
})

test('去车站接人后“从站里回校”承接这一站，末班不承诺在校门准点到站', () => {
  const shop = '我在学校，去昌大昌买东西，907该看车头写的哪个方向？'
  const mall = previous(shop, ask(shop, when))
  const go = '改主意了，还是从学校走，先去恩平站接人。要坐几站？'
  const out = previous(go, ask(go, when, mall))
  const q = '接上了。我们从站里一起回学校，上哪边的车，在哪下？'
  const back = ask(q, when, out)
  assert.ok(isCampusQuestion(q, out))
  assertSource(back, realBusId)
  assert.match(back.text, /学校东门站下车.*从恩平高铁站.*往西门车站方向/)
  assert.doesNotMatch(back.text, /三号门|高铁站方向|望江府|坐[14]站/)
  assert.deepEqual(back.tripContext, { ...out.tripContext, returning: true })
  const arrival = ask('往西门那边写着末班十点，那十点整肯定到南粤学院东门吗？', when, previous(q, back))
  assertSource(arrival, realBusId)
  assert.match(arrival.text, /末班.{0,12}不能.{0,20}到.{0,12}候车点/)
  assert.match(arrival.text, /掌上公交/)
  assert.doesNotMatch(arrival.text, /22:00|三号门/)
  for (const context of [undefined, mall, previous(q, back)])
    assert.doesNotMatch(ask(q, when, context).text, /西门车站方向|东门站下车/)
  for (const other of ['我到合成北站了，从站里回学校在哪下？', '接上了，从站里一起回学校，坐999路在哪下？', '我们从合成东站一起回学校，在哪下？'])
    assert.doesNotMatch(ask(other, when, out).text, /西门车站方向|东门站下车/, other)
})

test('车站代指保留原线路，回校方向按当前资料查，出口与站数另核实', () => {
  const bus = route('pickup-return', 629, '合成青亭')
  const home = { title: '怎样返校', text: '在学院北门站下车。从合成北站出发时，选择往合成黄桥方向的车。' }
  bus.content.sections.push({ title: '去合成北站', text: '乘629路，选择合成北站方向，坐7站。' }, home)
  const start = '从学校坐629路去合成北站接同学，要坐几站？'
  const out = previous(start, createCampusTurnAnswerer([bus])(start, when))
  const query = '从车站里面一起回校要坐几个站？'
  const read = rows => createCampusTurnAnswerer(rows)(query, when, out)
  const another = route('other-pickup', 628, '合成金亭')
  another.content.sections.push(bus.content.sections[2], { title: '返校', text: '在学院南门站下车，选择合成蓝桥方向。' })
  const reply = read([bus, another])
  assertSource(reply, bus.id)
  assert.match(reply.text, /没有写明返程站数[\s\S]*北门站下车.*合成黄桥方向/)
  assert.doesNotMatch(reply.text, /坐7站|蓝桥/)
  const gate = createCampusTurnAnswerer([bus])('从站里一起回学校，在哪个出口等车？', when, out)
  assert.match(gate.text, /没有写明.*出口/)
  home.text = '在学院西门站下车。从合成北站出发时，选择往合成红桥方向的车。'
  assert.match(read([bus]).text, /西门站下车.*合成红桥方向/)
  assert.doesNotMatch(read([another]).text, /北门站下车|南门站下车|红桥|蓝桥|黄桥/)
})
