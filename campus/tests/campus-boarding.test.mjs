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
