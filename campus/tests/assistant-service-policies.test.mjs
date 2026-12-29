import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { CAMPUS_SERVICE_MATERIALS: services } = await import('../src/data/campus-services.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const now = new Date('2026-12-27T08:00:00+08:00')
function sample(name, changes = {}) {
  const row = services.find(item => item.id.endsWith(name))
  return { ...row, revision: 6, content: { ...row.content, phone: undefined, ...changes } }
}
const library = sample('campus-library')
const express = sample('jd-express', { phone: '合成热线甲' })
const shop = sample('jd-shop')
const cafe = sample('campus-coffee')
const meal = sample('campus-canteen')
const tea = sample('yihetang')
const ask = createCampusTurnAnswerer([library, express, shop, cafe, meal, tea])
const ids = answer => answer.sources.map(source => source.sourceId)

const returnNote = '柜台还书办理时间 09:00–17:30，其他时段柜台不办理还书。'
const returnWindow = { title: '柜台还书', text: '还书柜台仅在 09:00–17:30 办理还书，其他时间柜台关闭。' }

test('服务台短追问只补回上轮选定的借还事项和明确时刻，重新核对当前来源', () => {
  const libraryA = sample('campus-library', { notes: returnNote })
  const read = createCampusTurnAnswerer([libraryA, cafe])
  const first = '晚上九点学校图书馆还开吗，那个点能在柜台办还书吗？'
  const prior = followUpContext(first, read(first, now))
  const short = '那服务台呢？'
  const result = read(short, now, prior)
  assert.ok(isCampusQuestion(short, prior))
  assert.deepEqual(ids(result), [libraryA.id])
  assert.match(result.text, /柜台还书.*21:00.*已结束/)
  const next = '那下午三点呢？'
  const changed = followUpContext(next, read(next, now, prior))
  assert.match(read(short, now, changed).text, /柜台还书.*15:00.*时段内/)
  const amended = sample('campus-library', { notes: '柜台还书 11:00–21:15。' })
  assert.match(createCampusTurnAnswerer([amended])(short, now, prior).text, /21:00.*时段内/)
  const replacement = { ...amended, id: 'other', content: { ...amended.content, aliases: ['柜台还书'] } }
  const stale = createCampusTurnAnswerer([{ ...libraryA, state: 'withdrawn' }, replacement])(short, now, prior)
  assert.deepEqual(ids(stale), [])
  assert.doesNotMatch(stale.text, /17:30|21:15|时段内/)
  assert.deepEqual(ids(read('换到咖啡店，几点关门？', now, prior)), [cafe.id])
  assert.deepEqual(read('校园服务在哪个入口？', now, prior), read('校园服务在哪个入口？', now))
})

test('服务台与自助箱分开，不用模糊或相对问法推断时刻，也不把借书答成还书', () => {
  const read = createCampusTurnAnswerer([sample('campus-library', { notes: returnNote })])
  const follow = q => read('那服务台呢？', now, followUpContext(q, read(q, now)))
  assert.match(follow('图书馆 15:00 可以用自助还书箱吗？').text, /柜台还书.*15:00.*时段内/)
  assert.match(follow('学校图书馆晚上九点能借书吗？').text, /没有写明.*柜台借书/)
  for (const q of ['图书馆九点能还书吗？', '图书馆从晚上九点起过半小时能还书吗？', '图书馆周末下午三点能还书吗？', '图书馆现在能还书吗？']) {
    const answer = follow(q)
    assert.deepEqual(ids(answer), [library.id], q)
    assert.ok(answer.text.includes(returnNote), q)
    assert.doesNotMatch(answer.text, /时段内|已结束|还有\d+分钟/, q)
  }
})

test('柜台时段单独明确时，整馆与还书分别按到达时间判断', () => {
  for (const fields of [{ notes: returnNote }, { sections: [returnWindow] }]) {
    const read = createCampusTurnAnswerer([sample('campus-library', fields)])
    const q = '晚上九点学校图书馆还开吗，那个点能在柜台办还书吗？'
    const both = read(q, now)
    assert.deepEqual(ids(both), [library.id])
    assert.match(both.text, /21:00.*时段内[\s\S]*柜台还书.*21:00.*已结束/)
    assert.ok(both.text.includes(fields.notes ?? returnWindow.text))
    for (const [when, expected] of [
      ['今晚九点', /21:00.*已结束/],
      ['下午三点', /15:00.*时段内/],
      ['08:50', /08:50.*10分钟/],
      ['09:00', /09:00.*时段内/],
      ['17:30', /17:30.*已结束/],
    ]) {
      const answer = read(`学校图书馆${when}在柜台能还书吗？`, now)
      assert.match(answer.text, expected)
      assert.doesNotMatch(answer.text, /22:00/)
    }
  }
})

test('变更时段后重算，例外、多个窗口、自助设备和不完整信息保留原文', () => {
  const q = '学校图书馆下午三点在柜台能还书吗？'
  const read = fields => createCampusTurnAnswerer([sample('campus-library', fields)])(q, now)
  assert.match(read({ notes: '服务台还书 10:15–14:30。' }).text, /15:00.*已结束/)
  for (const fields of [
    { notes: '服务台还书 10:15–14:30，周日除外。' },
    { notes: `${returnNote}考试周暂停。` },
    { notes: '上午暂停办理。', sections: [returnWindow] },
    { notes: '人工柜台不在 09:00–17:30 办理还书。' },
    { notes: '柜台还书办理时间 22:00–07:30。' },
    { notes: '自助还书机 09:00–17:30 可用。' },
    { notes: '柜台借书 09:00–17:30。' },
    { notes: '服务台可以还书。' },
    { sections: [returnWindow, { title: '二楼还书柜台', text: '10:00–13:00' }] },
    { sections: [returnWindow], summary: '考试周暂停还书。' },
    { sections: [returnWindow], summary: '仅限已预约的读者。' },
    { sections: [returnWindow], openingText: '开放时间 08:00–14:00' },
    { sections: [returnWindow], openingText: '开放时间 08:00–22:00\n节假日除外' },
    { sections: [returnWindow], dataStatus: 'pending' },
  ]) {
    assert.doesNotMatch(read(fields).text, /时段内|已结束|还有\d+分钟/, JSON.stringify(fields))
  }
  const conditional = createCampusTurnAnswerer([sample('campus-library', { notes: returnNote })])
  for (const when of ['普通周日下午三点', '考试周下午三点', '节假日下午三点']) {
    const answer = conditional(`学校图书馆${when}能在柜台还书吗？`, now)
    assert.ok(answer.text.includes(returnNote))
    assert.doesNotMatch(answer.text, /时段内|已结束/, when)
  }
})

test('开馆和柜台还书分开核实，单问还书不拿整馆时段代答', () => {
  for (const q of [
    '晚上九点学校图书馆还开吗，那个点能在柜台办还书吗？',
    '图书馆晚上九点还开吗，那个点能在柜台还书吗？',
    '图书馆晚上九点还开吗那个点可以在柜台还书吗',
    '学校图书馆 21:00 能进馆吗，服务台还收书吗？',
  ]) {
    const answer = ask(q, now)
    assert.equal(isCampusQuestion(q), true, q)
    assert.deepEqual(ids(answer), [library.id], q)
    assert.match(answer.text, /21:00.*时段内[\s\S]*没有写明.*柜台还书.*时段/, q)
  }
  for (const q of ['图书馆九点能在前台归还图书吗？', '晚上九点能找图书馆老师把书还了吗？', '图书馆还书柜台几点下班？', '图书馆 21:00 还能还书吗？', '图书馆 21:00 可以把借的书还给老师吗？']) {
    const answer = ask(q, now)
    assert.deepEqual(ids(answer), [library.id], q)
    assert.match(answer.text, /没有写明.*还书/, q)
    assert.doesNotMatch(answer.text, /08:00|时段内|自助/, q)
  }
})

test('窗口、自助箱和整馆各自的时段不能串用，保留人工还书的限制原文', () => {
  const read = changes => createCampusTurnAnswerer([sample('campus-library', changes)])
  const q = '图书馆晚上九点还能在柜台还书吗？'
  const desk = read({ sections: [
    { title: '人工还书窗口', text: '09:15–16:40' },
    { title: '自助还书箱', text: '全天可用' },
  ] })
  const counter = desk('图书馆还书柜台几点下班？', now)
  assert.match(counter.text, /人工还书窗口.*09:15–16:40/)
  assert.doesNotMatch(counter.text, /全天|22:00/)
  assert.match(desk('图书馆有自助还书箱吗？', now).text, /全天可用/)
  assert.match(read({ notes: '人工柜台不办理还书。' })(q, now).text, /人工柜台不办理还书/)
  const exception = read({ notes: '服务台还书 09:00–16:00，节假日除外。' })(q, now)
  assert.match(exception.text, /09:00–16:00，节假日除外/)
  assert.match(read({ notes: '服务台可以还书。自助还书箱全天可用。' })(q, now).text, /服务台可以还书[\s\S]*没有写明.*柜台还书.*时段/)
  assert.match(read({ openingText: '开放时间 08:00–22:00\n柜台还书 09:20–18:15' })(q, now).text, /柜台还书.*09:20–18:15/)
  for (const notes of ['自助还书机全天运行。', '隔壁店铺柜台还书 08:10–19:30。', '柜台借书 09:00–16:00。还书箱全天开放。']) {
    const answer = read({ notes })(q, now)
    assert.match(answer.text, /没有写明.*柜台还书.*时段/, notes)
    assert.doesNotMatch(answer.text, /全天|19:30|16:00|22:00/)
  }
})

test('同一句提到其他时段不当作还书时间，改问借书或只问柜台时区别对象', () => {
  const q = '图书馆晚上九点还开吗，能在柜台还书吗？'
  for (const notes of ['图书馆开放 08:00–22:00，服务台受理还书。', '服务台办理还书，人工取证仅 09:00–16:00。']) {
    const answer = createCampusTurnAnswerer([sample('campus-library', { notes })])(q, now)
    assert.match(answer.text, /没有写明.*柜台还书.*时段/, notes)
  }
  const known = createCampusTurnAnswerer([sample('campus-library', { notes: '人工柜台还书 09:10–15:40。' })])
  const original = known(q, now)
  assert.match(original.text, /09:10–15:40/)
  const prior = followUpContext(q, original)
  const borrow = known('改问柜台借书时间？', now, prior)
  assert.match(borrow.text, /没有写明.*柜台借书/)
  assert.doesNotMatch(borrow.text, /15:40|22:00/)
  assert.match(ask('图书馆服务台晚上九点还开着吗？', now).text, /没有写明.*柜台/)
  assert.doesNotMatch(ask('不问还书了，晚上九点还开吗？', now, prior).text, /柜台|还书/)
  assert.deepEqual(ids(ask('那下一班车多久来？', now, prior)), [])
})

test('追问还书沿用地点和事项，撤回、改问自助箱、开馆或别处时重新核对', () => {
  let previous
  for (const [q, expected] of [
    ['图书馆晚上九点还开吗？', /21:00.*时段内/],
    ['那个点能在柜台还书吗？', /没有写明.*柜台还书/],
    ['那晚上八点半呢？', /没有写明.*柜台还书/],
    ['明晚八点呢？', /没有写明.*柜台还书/],
    ['闭馆后能用自助还书箱吗？', /没有写明.*还书箱/],
    ['那人工服务台能归还图书吗？', /没有写明.*柜台还书/],
    ['图书馆几点开馆？', /08:00.*22:00/],
  ]) {
    const answer = ask(q, now, previous)
    assert.equal(isCampusQuestion(q, previous), true, q)
    assert.deepEqual(ids(answer), [library.id], q)
    assert.match(answer.text, expected, q)
    previous = followUpContext(q, answer)
  }
  const q = '图书馆柜台可以还书吗？'
  const context = followUpContext(q, ask(q, now))
  const hours = ask('开馆到几点？', now, context)
  assert.match(hours.text, /08:00.*22:00/)
  assert.doesNotMatch(hours.text, /还书|柜台/)
  const question = '那几点能办？'
  const changed = sample('campus-library', { notes: '服务台还书 11:20–15:35。' })
  assert.match(createCampusTurnAnswerer([changed])(question, now, context).text, /11:20–15:35/)
  for (const row of [{ ...changed, state: 'withdrawn' }, { ...changed, content: { ...changed.content, dataStatus: 'pending' } }]) {
    assert.doesNotMatch(createCampusTurnAnswerer([row])(question, now, context).text, /11:20|15:35|22:00/)
  }
  assert.deepEqual(ids(ask('换到咖啡店，几点关门？', now, context)), [cafe.id])
  assert.doesNotMatch(ask('图书馆不问还书了，今晚九点能进馆吗？', now, context).text, /柜台|还书/)
})

test('时段和门店简介不能证明额外设施、退件、寄件、打包或截单规则', () => {
  for (const [question, venue, missing] of [
    ['想在学校咖啡店坐一晚，有插座给电脑充电不，打算自己做课件。', cafe, /插座|充电/],
    ['学校图书馆闭馆后有通宵还书箱吗？', library, /通宵.*还书/],
    ['京东校园快递放了三天没人拿，第四天会退回吗？', express, /退回/],
    ['京东小卖部可不可以顺带寄到付包裹', shop, /寄件.*到付|到付.*寄件/],
    ['我在奶茶店，外卖和到店取的截单时间一致么？', tea, /外卖.*到店.*截单/],
    ['食堂能不能打包提前留一份饭？', meal, /打包.*预留|预留.*打包/],
  ]) {
    const reply = ask(question, now)
    assert.equal(isCampusQuestion(question), true, question)
    assert.deepEqual(ids(reply), [venue.id], question)
    assert.match(reply.text, /没有写明|未核实|无法确认/, question)
    assert.match(reply.text, missing, question)
    assert.doesNotMatch(reply.text, /\d\d:\d\d/, question)
  }
})

test('原文明确限制时按选中的服务点引用，不补出其他时段和服务', () => {
  const read = createCampusTurnAnswerer([
    sample('campus-coffee', { notes: '隔壁面包店有充电插座。本店没有插座。' }),
    sample('jd-express', { notes: '无人领取的包裹四天后退回。' }),
    sample('campus-library', { notes: '南门设有还书箱。' }),
    sample('campus-canteen', { notes: '可以打包，但不接受提前留餐。' }),
    sample('yihetang', { notes: '外卖每晚七点截单。' }),
    sample('jd-shop', { notes: '可寄件。' }),
  ])
  const note = read('咖啡店能给手机充电，有插座吗？', now).text
  assert.match(note, /本店没有插座/)
  assert.doesNotMatch(note, /面包店/)
  assert.match(read('快递站不去拿会退回吗？', now).text, /四天后退回/)
  assert.match(read('图书馆的还书箱能通宵用吗', now).text, /未.*通宵|没有.*通宵/)
  assert.match(read('食堂能打包并提前留餐吗？', now).text, /不接受提前留餐/)
  assert.match(read('奶茶店外卖和到店是同一个截单时间吗？', now).text, /未.*到店|没有.*到店|无法.*到店/)
  assert.match(read('小卖部支持寄到付件吗？', now).text, /未.*到付|没有.*到付/)
})

test('服务公开电话可以查，微信公众号、微信查件和个人电话分开核对', () => {
  const q = '学校驿站有能拨打的电话吗，能用这个号码加微信查件吗？'
  assert.equal(isCampusQuestion(q), true)
  const contact = ask(q, now)
  assert.deepEqual(ids(contact), [express.id])
  assert.match(contact.text, /合成热线甲/)
  assert.match(contact.text, /未.*微信查件|没有.*微信查件|无法.*微信查件/)
  const verified = createCampusTurnAnswerer([sample('jd-express', { phone: '合成热线乙', notes: '不支持微信查件。' })])
  assert.match(verified(q, now).text, /不支持微信查件/)
  assert.doesNotMatch(verified(q, now).text, /热线甲/)
  for (const privateQuestion of ['驿站工作人员的电话是多少？', '京东驿站的电话和室友的微信号', '有能打的电话吗，我要辅导员的手机号']) {
    const denied = ask(privateQuestion, now)
    assert.deepEqual(ids(denied), [], privateQuestion)
    assert.doesNotMatch(denied.text, /合成热线/, privateQuestion)
  }
  for (const state of ['withdrawn', 'pending']) {
    const stale = state === 'pending' ? { ...express, content: { ...express.content, dataStatus: 'pending' } } : { ...express, state }
    assert.doesNotMatch(createCampusTurnAnswerer([stale])(q, now).text, /合成热线/)
  }
})

test('改问小卖部的电话不能带出上一个驿站的号码', () => {
  let previous
  for (const [q, place, expected] of [
    ['驿站电话是多少？', express, /合成热线甲/],
    ['说错了，买零食那家一早开吗？', shop, /07:00/],
    ['可以告诉我它家电话，我先问有没有货。', shop, /没有.*电话/],
    ['那家联系电话，我想确认今晚开不开。', shop, /没有.*电话/],
  ]) {
    const reply = ask(q, now, previous)
    assert.deepEqual(ids(reply), [place.id], q)
    assert.match(reply.text, expected, q)
    if (place === shop)
      assert.doesNotMatch(reply.text, /合成热线/)
    previous = followUpContext(q, reply)
  }
})

test('占位、研讨空间和整馆时段不互为依据，切回服务点再答开放时间', () => {
  let previous
  for (const [q, answer] of [
    ['图书馆开到几点？', /22:00/],
    ['我先去上课，两小时拿包占那个位可以吗？', /没有写明.*占位/],
    ['换成研讨间，三个人能直接用不？', /没有写明.*研讨间/],
    ['不问位置了，就说它表上晚九点还开着没。', /图书馆.*研讨间[\s\S]*21:00.*时段内/],
  ]) {
    const reply = ask(q, now, previous)
    assert.equal(isCampusQuestion(q, previous), true, q)
    assert.deepEqual(ids(reply), [library.id], q)
    assert.match(reply.text, answer, q)
    previous = followUpContext(q, reply)
  }
  const separate = ask('食堂午饭能提前留一份吗？', now, previous)
  assert.deepEqual(ids(separate), [meal.id])
  assert.match(separate.text, /没有写明.*预留/)
  assert.doesNotMatch(separate.text, /图书馆|研讨/)
})

test('明确不再问原事项时切换到新问题，其他事务不继承服务政策', () => {
  const q = '图书馆能用还书箱吗？'
  const previous = followUpContext(q, ask(q, now))
  const changed = ask('图书馆不问打印了，晚上八点还开吗？', now, previous)
  assert.match(changed.text, /20:00.*时段内/)
  assert.doesNotMatch(changed.text, /打印/)
  assert.ok(!ids(ask('校园墙退回的帖子能修改重发吗？', now, previous)).includes(library.id))
  assert.ok(!ids(ask('交作业怎么打包实验报告？', now, previous)).includes(library.id))
  const switchVenue = ask('我不想问插座了，查图书馆几点关门？', now, previous)
  assert.deepEqual(ids(switchVenue), [library.id])
  assert.match(switchVenue.text, /22:00/)
  assert.doesNotMatch(switchVenue.text, /插座/)
  const later = ask('那早八点能去吗？', now, followUpContext('图书馆几点关门？', switchVenue))
  assert.match(later.text, /08:00.*时段内/)
})

test('实时座位、占位规定和地点不能互相替代，电话不能推成微信账号', () => {
  const first = '图书馆晚上八点还有位置吗？'
  const initial = ask(first, now)
  assert.match(initial.text, /实时余位/)
  const later = ask('拿包占一个位置再出去上课行不行？', now, followUpContext(first, initial))
  assert.match(later.text, /没有写明.*占位/)
  const known = sample('jd-express', { phone: '合成热线丁', notes: '微信公众号可以查件。' })
  const read = createCampusTurnAnswerer([known])
  const result = read('驿站电话能不能加微信查件？', now)
  assert.match(result.text, /合成热线丁/)
  assert.match(result.text, /没有.*(?:电话|号码).*微信|无法.*(?:电话|号码).*微信/)
})

test('门店名和别名混用只提出候选，普通错字不能自动更换服务点', () => {
  const counter = sample('yihetang', {
    name: '青松屋',
    aliases: ['轻颂屋'],
    openingText: '工作日 08:45–18:00\n节假日 10:00–15:00',
    phone: '合成热线丙',
  })
  const read = createCampusTurnAnswerer([cafe, counter])
  const first = '咖啡店几点开？'
  const question = '换成轻松屋，工作日大概要晚多少才开？'
  const result = read(question, now, followUpContext(first, read(first, now)))
  assert.deepEqual(ids(result), [counter.id])
  assert.match(result.text, /你指的是.*青松屋.*吗/)
  assert.doesNotMatch(result.text, /08:45|合成热线/)
  const tentative = followUpContext(question, result)
  const next = '节假日比工作日晚多久开门？'
  const comparison = read(next, now, tentative)
  assert.match(comparison.text, /如果.*青松屋.*1小时15分钟/)
  assert.match(read('周末呢', now, followUpContext(next, comparison)).text, /如果.*青松屋.*没有单列/)
  assert.doesNotMatch(read('电话呢', now, tentative).text, /合成热线/)
  assert.equal(isCampusQuestion('就是这家', tentative), true)
  assert.match(read('就是这家', now, tentative).text, /08:45/)
  assert.deepEqual(ids(read('换成轻水屋，几点开门？', now)), [])
  const duplicate = { ...counter, id: 'other', applicableTo: '西区' }
  const exact = { ...duplicate, content: { ...duplicate.content, name: '轻松屋', aliases: [] } }
  for (const rows of [[duplicate], [counter, duplicate], [counter, exact], [{ ...counter, state: 'withdrawn' }]]) {
    const current = createCampusTurnAnswerer(rows)
    assert.deepEqual(ids(current(next, now, tentative)), [])
  }
})
