import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { CAMPUS_SERVICE_MATERIALS: services } = await import('../src/data/campus-services.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const now = new Date('2026-12-22T12:10:00+08:00')

function sample(key, changes = {}) {
  const row = services.find(item => item.id.endsWith(key))
  return { ...row, revision: 4, content: { ...row.content, phone: undefined, ...changes } }
}
const pickup = sample('jd-express')
const library = sample('campus-library', { openingText: '开放时间 08:20–21:35' })

function check(ask, question, row, expected, previous) {
  const reply = ask(question, now, previous)
  assert.equal(isCampusQuestion(question, previous), true, question)
  assert.deepEqual(reply.sources.map(s => s.sourceId), [row.id], question)
  assert.match(reply.text, expected, question)
  return reply
}

test('地点名和别名中的服务词不能替代学生实际问的规定', () => {
  const counter = sample('jd-express', {
    name: '合成寄件台',
    aliases: ['松林寄件处'],
    notes: '包裹可保管两天，逾期退回。仅限本人领取，不允许代取。',
  })
  const ask = createCampusTurnAnswerer([counter])
  for (const [q, expected] of [
    ['合成寄件台包裹能保留几天', /保管两天.*逾期退回/],
    ['合成寄件台允许代拿吗', /仅限本人领取.*不允许代取/],
    ['松林寄件处能叫同学帮忙拿吗', /不允许代取/],
    ['合成寄件台能寄快递吗', /没有写明.*寄件/],
    ['合成寄件台几点开门', /09:30/],
  ]) {
    check(ask, q, counter, expected)
  }
  const ordinary = createCampusTurnAnswerer([pickup])
  check(ordinary, '驿站能不能代取', pickup, /没有写明.*代领/)
  check(ordinary, '驿站的包裹能放到哪天', pickup, /没有写明.*保管/)
})

test('开放时段、借书办理时间和书能借多久分开核实', () => {
  const ask = createCampusTurnAnswerer([library])
  for (const q of ['学校图书馆平时开放到晚上几点来着', '图书馆开放至几时？'])
    check(ask, q, library, /21:35/)
  check(ask, '学校图书馆普通书一次能借多少天', library, /没有写明.*借阅期限/)
  const known = sample('campus-library', { notes: '借书窗口 09:10–16:00。普通图书借期为二十天。' })
  const read = createCampusTurnAnswerer([known])
  const loan = check(read, '图书馆的书能借多久？', known, /借期为二十天/)
  assert.doesNotMatch(loan.text, /16:00|21:35/)
  check(read, '图书馆借书窗口几点下班？', known, /16:00/)
})

test('地址简介里的地点名不能证明服务能力，明确的规定仍保留原文', () => {
  const counter = sample('jd-express', {
    name: '青竹寄件台',
    aliases: ['北侧寄件处'],
    summary: '青竹寄件台位于一楼。北侧寄件处面朝操场。',
  })
  const q = '青竹寄件台能寄快递吗'
  check(createCampusTurnAnswerer([counter]), q, counter, /没有写明.*寄件/)
  const current = { ...counter, content: { ...counter.content, notes: '青竹寄件台周末不接受寄件。' } }
  check(createCampusTurnAnswerer([current]), q, current, /周末不接受寄件/)
  const printer = sample('jd-shop', { name: '合成打印中心', aliases: [], notes: '不支持微信支付。' })
  check(createCampusTurnAnswerer([printer]), '合成打印中心支持微信支付吗', printer, /不支持微信支付/)
})

test('寄退货和逾期退回分开处理，普通寄件说明不能证明支持退货', () => {
  const ask = createCampusTurnAnswerer([pickup])
  const q = '京东校园服务站早上几点能取件'
  const context = followUpContext(q, check(ask, q, pickup, /09:30/))
  check(ask, '那儿能现场寄退货给卖家嘛', pickup, /没有写明.*退货/, context)
  const counter = sample('jd-express', { notes: '支持普通寄件。包裹逾期退回。' })
  const read = createCampusTurnAnswerer([counter])
  check(read, '驿站可以寄退件吗？', counter, /没有写明.*退货/)
  check(read, '驿站能寄件吗？', counter, /支持普通寄件/)
  check(read, '驿站一直不取会退件吗？', counter, /逾期退回/)
  const known = sample('jd-express', { notes: '不支持退货寄件。' })
  check(createCampusTurnAnswerer([known]), '驿站可以把退货寄回商家吗？', known, /不支持退货寄件/)
})

test('问饮品和配料时只核对所问品项，菜单不能代答是否能换奶', () => {
  const cafe = sample('campus-coffee', { notes: '本店有冰美式。隔壁面包店可换奶。' })
  const ask = createCampusTurnAnswerer([cafe])
  const q = '校内那家咖啡店有燕麦奶拿铁吗，我想换奶'
  const missing = check(ask, q, cafe, /没有写明.*换奶/)
  assert.doesNotMatch(missing.text, /面包店|美式|营业时间/)
  check(ask, '咖啡店有燕麦拿铁吗', cafe, /没有写明.*菜单/)
  const menu = '咖啡店有冰美式吗'
  const drink = check(ask, menu, cafe, /本店有冰美式/)
  check(ask, '那有热拿铁吗？', cafe, /没有写明.*菜单/, followUpContext(menu, drink))
  const known = sample('campus-coffee', { notes: '饮品不能换奶。' })
  const followup = '可以换奶吗'
  const previous = followUpContext(q, missing)
  check(createCampusTurnAnswerer([known]), followup, known, /饮品不能换奶/, previous)
  const removed = createCampusTurnAnswerer([{ ...known, state: 'withdrawn' }])(followup, now, previous)
  assert.deepEqual(removed.sources, [])
  assert.doesNotMatch(removed.text, /饮品不能换奶/)
})

test('线上预点需要相应渠道，不能借用到店、电话或别家的规则', () => {
  const tea = sample('yihetang', { notes: '可以电话下单。仅到店点餐。隔壁咖啡店可线上点单。' })
  const q = '上课间隙想去益禾堂拿了就走，学校这家能提前线上点吗'
  const reply = check(createCampusTurnAnswerer([tea]), q, tea, /没有写明.*线上.*单/)
  assert.doesNotMatch(reply.text, /到店|咖啡店|营业时间/)
  const available = sample('yihetang', { notes: '可通过小程序点单，只支持自取。' })
  const ask = createCampusTurnAnswerer([available])
  check(ask, '益禾堂能不能在线下单？', available, /小程序点单.*只支持自取/)
  check(ask, '奶茶能电话预订吗？', available, /没有写明.*电话预订/)
  const takeout = sample('yihetang', { notes: '手机下单只支持外卖，不支持到店取。' })
  check(createCampusTurnAnswerer([takeout]), '奶茶能在手机上下单吗？', takeout, /只支持外卖.*不支持到店取/)
  const orderOnly = sample('yihetang', { notes: '可通过小程序点单，仅限工作日。' })
  const both = check(createCampusTurnAnswerer([orderOnly]), '奶茶能线上点单送到宿舍吗？', orderOnly, /仅限工作日/)
  assert.match(both.text, /没有写明.*送餐到宿舍/)
})

test('库存和当日上架情况不由营业时段或历史进货推断', () => {
  const shop = sample('jd-shop', { notes: '上周有卖活页纸。' })
  const ask = createCampusTurnAnswerer([shop, pickup])
  const q = '京东小卖部今天还有没有卖活页纸的'
  const reply = check(ask, q, shop, /无法.*确认.*库存/)
  assert.doesNotMatch(reply.text, /上周|营业安排|快递/)
  check(ask, '现在还有货没？', shop, /库存/, followUpContext(q, reply))
  check(ask, '小卖部早上几点开？', shop, /07:00/, followUpContext(q, reply))
})

test('未指明的地方先问名称，补充到驿站后按上午、下午分别核对', () => {
  const ask = createCampusTurnAnswerer([library, pickup])
  const q = '那个地方下午几点再开啊'
  const missing = ask(q, now)
  assert.deepEqual(missing.sources, [])
  assert.match(missing.text, /哪个服务点/)
  const place = '京东校园服务站'
  const answer = check(ask, place, pickup, /15:00/, followUpContext(q, missing))
  const morning = '上午那一段到几点结束呢'
  const hours = check(ask, morning, pickup, /13:00/, followUpContext(place, answer))
  check(ask, '那儿能现场寄退货给卖家嘛', pickup, /没有写明.*退货/, followUpContext(morning, hours))
  const switched = '那个地方下午几点再开？'
  check(ask, switched, pickup, /15:00/, followUpContext(place, answer))
  assert.deepEqual(ask('另一家文具店下午几点再开？', now, followUpContext(place, answer)).sources, [])
})

test('取件、寄退货、改口问买东西的那家，一次只沿用对应地点或时段', () => {
  const shop = sample('jd-shop', { openingText: '约07:15开始营业\n晚上约21:30–22:00关门' })
  const ask = createCampusTurnAnswerer([shop, pickup])
  const q = '京东校园服务站早上几点能取件'
  const first = check(ask, q, pickup, /09:30/)
  const next = '那儿能现场寄退货给卖家嘛'
  const second = check(ask, next, pickup, /没有写明.*退货/, followUpContext(q, first))
  const changed = check(ask, '刚才我室友问的是京东卖东西那家，早上呢', shop, /07:15/, followUpContext(next, second))
  assert.doesNotMatch(changed.text, /09:30|退货/)
})

test('仅有一份校内取件时段时可查午休，两处可选则需要澄清', () => {
  const ask = createCampusTurnAnswerer([pickup, library])
  const q = '中午两点去学校取件会不会正好扑空'
  check(ask, q, pickup, /14:00.*15:00/)
  const other = { ...pickup, id: 'other', content: { ...pickup.content, name: '合成快递站', aliases: [], openingText: '08:00–17:00' } }
  const ambiguous = createCampusTurnAnswerer([pickup, other])(q, now)
  assert.doesNotMatch(ambiguous.text, /15:00|17:00/)
  assert.match(ambiguous.text, /哪个驿站|哪家/)
  assert.deepEqual(ask('北辰物流中午两点去学校取件会不会扑空', now).sources, [])
})

test('赶饭点时保留餐次和晚到提示，明确改口后改用新时刻', () => {
  const meal = sample('campus-canteen', { openingText: '午餐约11:20–13:02\n晚餐约16:35–18:55' })
  const ask = createCampusTurnAnswerer([meal, library])
  const q = '学校饭堂中午大概几点开始打饭'
  const first = check(ask, q, meal, /11:20/)
  const late = '一点过五分冲过去就肯定买不到吃的了？'
  const context = followUpContext(q, first)
  const missed = check(ask, late, meal, /13:05.*已过通常时段/, context)
  assert.match(missed.text, /晚到可能仍有餐食.*选择会减少/)
  assert.doesNotMatch(missed.text, /18:55/)
  const correction = '记错了，是晚上六点五十下课，还在供餐的点吗'
  const updated = check(ask, correction, meal, /18:50.*在通常时段内/, followUpContext(late, missed))
  assert.match(updated.text, /16:35–18:55/)
  assert.doesNotMatch(updated.text, /13:02/)
  assert.deepEqual(ask('另一家餐厅下午一点还在供餐吗？', now, context).sources, [])
  const vague = ask('一点过几分下课，还在供餐吗？', now, context)
  assert.doesNotMatch(vague.text, /13:00|已过通常时段|在通常时段内/)
})

test('按先后说出的两个地点可比较开门时间，仅对明确的两份时段排序', () => {
  const cafe = sample('campus-coffee', { openingText: '营业时间 08:40–20:30' })
  const q = '在学校想先买咖啡再去图书馆，这两家早上哪个先开'
  const ask = createCampusTurnAnswerer([cafe, library])
  const result = ask(q, now)
  assert.deepEqual(result.sources.map(s => s.sourceId), [cafe.id, library.id])
  assert.match(result.text, /08:40[\s\S]*08:20[\s\S]*学校图书馆先开门/)
  const changed = sample('campus-coffee', { openingText: '营业时间 07:10–18:30' })
  const read = createCampusTurnAnswerer([changed, library])
  assert.match(read(q, now).text, /校园咖啡店先开门/)
  assert.match(read('图书馆和咖啡店哪个开得早？', now).text, /校园咖啡店先开门/)
  assert.deepEqual(read('先买山外咖啡再去图书馆，哪个先开？', now).sources, [])
  const uncertain = sample('campus-coffee', { openingText: '约07:10开始营业' })
  assert.doesNotMatch(createCampusTurnAnswerer([uncertain, library])(q, now).text, /先开门/)
})

test('两处之间的含糊指代先澄清，按用途选择后仍查原来的问题', () => {
  const cafe = sample('campus-coffee', { notes: '允许自带食物。' })
  const canteen = sample('campus-canteen')
  const read = createCampusTurnAnswerer([library, cafe, canteen])
  const q = '咖啡店跟图书馆哪个先关门'
  const first = read(q, now)
  const follow = '它那里能带外面买的早餐进去吃不'
  const clarify = read(follow, now, followUpContext(q, first))
  assert.deepEqual(clarify.sources.map(s => s.sourceId).sort(), [library.id, cafe.id].sort())
  assert.match(clarify.text, /[哪还]/)
  assert.doesNotMatch(clarify.text, /食堂|供餐|允许自带/)
  const context = followUpContext(follow, clarify)
  const chosen = '说的是看书的那个地方'
  check(read, chosen, library, /没有写明.*外食/, context)
  check(read, '咖啡店', cafe, /允许自带食物/, context)
  const updated = sample('campus-library', { notes: '馆内禁止外食。' })
  check(createCampusTurnAnswerer([updated, cafe]), chosen, updated, /馆内禁止外食/, context)
  const other = { ...updated, id: 'other-reading-room', content: { ...updated.content, notes: '允许自带食品。' } }
  for (const name of [chosen, '图书馆']) {
    const removed = createCampusTurnAnswerer([other, cafe, canteen])(name, now, context)
    assert.deepEqual(removed.sources, [])
    assert.doesNotMatch(removed.text, /允许自带|禁止外食/)
  }
  assert.deepEqual(read('现在食堂午餐几点开始？', now, context).sources.map(s => s.sourceId), [canteen.id])
})

test('问哪家开得晚或关得晚，按询问的方向比较，不对例外和同一时刻强排先后', () => {
  const cafe = sample('campus-coffee', { openingText: '营业时间 08:40–20:30' })
  const ask = createCampusTurnAnswerer([cafe, library])
  const last = '咖啡店和图书馆哪个关门晚？'
  const reply = ask(last, now)
  assert.equal(isCampusQuestion(last), true)
  assert.match(reply.text, /学校图书馆关门更晚/)
  assert.deepEqual(reply.sources.map(s => s.sourceId), [cafe.id, library.id])
  assert.match(ask('图书馆和咖啡店哪个开得晚？', now).text, /校园咖啡店开门更晚/)
  assert.match(ask('咖啡店和图书馆哪个关得早？', now).text, /校园咖啡店先关门/)
  const same = sample('campus-coffee', { openingText: '营业时间 08:40–21:35' })
  assert.match(createCampusTurnAnswerer([same, library])(last, now).text, /两处关门时间相同/)
  const special = sample('campus-coffee', { openingText: '营业时间 08:40–21:35', notes: '节假日闭店。' })
  assert.doesNotMatch(createCampusTurnAnswerer([special, library])(last, now).text, /更晚|先关门|时间相同/)
})

test('菜品窗口不能拿食堂楼层、供餐时间或其他窗口的说法作答', () => {
  const canteen = sample('campus-canteen', { openingText: '早餐 07:00–09:00', location: '合成楼一层', notes: '二楼窗口可刷卡。' })
  const ask = createCampusTurnAnswerer([canteen, library])
  for (const question of ['想吃肠粉，学校饭堂早上哪个窗口有', '食堂几号档口卖小笼包？', '早上想吃粥，学校食堂去哪个窗口买？']) {
    const answer = ask(question, now)
    assert.equal(isCampusQuestion(question), true, question)
    assert.deepEqual(answer.sources.map(s => s.sourceId), [canteen.id], question)
    assert.match(answer.text, /无法.*确认.*供应.*窗口/, question)
    assert.doesNotMatch(answer.text, /一层|二楼|07:00|一定有|没有卖/)
  }
  const desk = ask('图书馆人工还书窗口开到几点？', now)
  assert.doesNotMatch(desk.text, /菜品|这道餐品/)
  assert.doesNotMatch(ask('食堂哪个窗口有刷卡机可以刷卡？', now).text, /这道餐品/)
  assert.doesNotMatch(ask('图书馆哪个窗口卖饮料？', now).text, /这道餐品/)
})

test('借阅到期和假期顺延不能从开放时间或普通借期推断', () => {
  const q = '图书馆的书我能借到哪天，暑假会顺延吗？'
  const ask = createCampusTurnAnswerer([library])
  const answer = check(ask, q, library, /没有写明.*借阅期限.*顺延/)
  assert.doesNotMatch(answer.text, /21:35|开放时间/)
  const ordinary = sample('campus-library', { notes: '普通图书借期为二十天。' })
  const known = sample('campus-library', { notes: '暑假借期顺延至返校日。' })
  assert.match(createCampusTurnAnswerer([ordinary])(q, now).text, /没有写明.*顺延/)
  assert.match(createCampusTurnAnswerer([known])(q, now).text, /顺延至返校日/)
  assert.doesNotMatch(createCampusTurnAnswerer([known])(q.replace('暑假', '寒假'), now).text, /暑假|返校日/)
})

test('询问快递跨假期存放和收费，未提供收费规则时不把取件时间当依据', () => {
  const q = '快递站包裹可以放过暑假再拿吗，收费多少？'
  const ask = createCampusTurnAnswerer([pickup])
  const answer = check(ask, q, pickup, /没有写明.*保管期限.*费/)
  assert.doesNotMatch(answer.text, /取件时段|09:30/)
  const known = sample('jd-express', { notes: '包裹保管三天。' })
  const partial = createCampusTurnAnswerer([known])(q, now)
  assert.match(partial.text, /保管三天.*没有写明.*费/)
})

test('活动场地容量和借用条件不沿用位置或阅览室座位数', () => {
  const q = '想借图书馆里能坐二十人的房间，哪里能看到借用要求？'
  const room = sample('campus-library', { notes: '阅览室有五十个座位。' })
  const response = check(createCampusTurnAnswerer([room]), q, room, /没有写明.*场地容量.*借用/)
  assert.doesNotMatch(response.text, /具体位置|五十|开放时间/)
  const known = sample('campus-library', { notes: '场地借用需登记，限十五人。' })
  assert.match(createCampusTurnAnswerer([known])(q, now).text, /场地借用需登记，限十五人/)
  const partial = sample('campus-library', { notes: '场地借用需本人登记。' })
  assert.match(createCampusTurnAnswerer([partial])(q, now).text, /本人登记.*没有写明.*容量/)
})

test('宿舍报修缺少记录时提示核实工单入口和进度，普通反馈不作为报修回执', () => {
  const ask = createCampusTurnAnswerer([library, pickup])
  const q = '宿舍电灯坏了，在哪里报修，能看接单进度吗？'
  const result = ask(q, now)
  assert.equal(isCampusQuestion(q), true)
  assert.deepEqual(result.sources, [])
  assert.match(result.text, /不能确认.*宿舍报修.*入口.*进度.*宿管/)
  assert.doesNotMatch(ask('我电脑坏了，想找个维修点', now).text, /宿舍报修/)
})
