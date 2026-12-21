import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusAnswerer } = await import('../src/pages/assistant/answers.ts')
const { CAMPUS_SERVICE_MATERIALS } = await import('../src/data/campus-services.ts')
const { searchResultDestination } = await import('../src/utils/search.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')

const station = CAMPUS_SERVICE_MATERIALS.find(row => row.id.endsWith('jd-express'))
const canteen = CAMPUS_SERVICE_MATERIALS.find(row => row.id.endsWith('campus-canteen'))
function previousTurn(question, answer) {
  return { question, sourceIds: answer.sources.map(row => row.sourceId), serviceContext: answer.serviceContext, campusContext: answer.campusContext }
}

test('a service follow-up keeps its own source, gives a verification step, and can change subject', () => {
  const withPhone = { ...station, content: { ...station.content, phone: '00000000000' } }
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS.map(item => item.id === station.id ? withPhone : item))
  const first = '京东驿站下午几点取件？'
  const second = '在这儿还能印张 A3 么？'
  const printed = ask(second, new Date(), previousTurn(first, ask(first, new Date())))
  assert.match(printed.text, /没有写明.*A3.*电话/)
  const offline = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const withoutPhone = offline(second, new Date(), previousTurn(first, offline(first, new Date())))
  assert.match(withoutPhone.text, /没有写明.*A3.*工作人员/)
  assert.doesNotMatch(withoutPhone.text, /电话|00000000000/)
  assert.equal(searchResultDestination(printed.sources[0]).url, `/pages/services/detail?id=${station.id}`)
  const contact = ask('那我要问谁？', new Date(), previousTurn(second, printed))
  assert.ok(contact.text.includes(withPhone.content.phone))
  const newTopic = ask('学校食堂午餐几点开？', new Date(), previousTurn(second, printed))
  assert.match(newTopic.text, /11:00/)
  assert.equal(newTopic.serviceContext, undefined)
  const delivery = ask('想让他们把饭送到宿舍，行不行？', new Date(), previousTurn('学校食堂午餐几点开？', newTopic))
  assert.match(delivery.text, /没有写明.*送餐到宿舍.*档口/)
  assert.deepEqual(delivery.sources.map(row => row.sourceId), [canteen.id])
  const parcel = ask('快递送到哪？', new Date(), previousTurn('食堂送饭？', delivery))
  assert.doesNotMatch(parcel.text, /食堂|送餐/)
})

test('the same service question reads restrictions from a revised record and drops a withdrawn record', () => {
  const question = '驿站能顺便打印A3彩色吗？'
  const revised = { ...station, content: { ...station.content, phone: '00000000000', notes: '柜台打印只支持 A4 黑白，不能打 A3。仅在上午受理。隔壁文印店可以 A3 彩印。' } }
  const answer = createCampusTurnAnswerer([revised])(question, new Date())
  assert.match(answer.text, /只支持 A4 黑白，不能打 A3。仅在上午受理/)
  assert.doesNotMatch(answer.text, /隔壁文印店/)
  const removed = createCampusTurnAnswerer([{ ...revised, state: 'withdrawn' }, canteen])('那要多少钱？', new Date(), previousTurn(question, answer))
  assert.deepEqual(removed.sources, [])
  assert.doesNotMatch(removed.text, /A4|00000000000/)
  const menu = { ...canteen, content: { ...canteen.content, sections: [{ title: '提前点餐', text: '可线上点餐，仅支持自取。' }] } }
  const order = createCampusTurnAnswerer([menu])('食堂能提前下单再送到宿舍吗？', new Date())
  assert.match(order.text, /仅支持自取/)
  assert.match(order.text, /没有写明.*送餐到宿舍/)
  const limited = { ...menu, content: { ...menu.content, sections: [{ title: '送餐', text: '仅送至宿舍楼下，不能送上楼。' }] } }
  assert.match(createCampusTurnAnswerer([limited])('食堂送到宿舍吗？', new Date()).text, /仅送至宿舍楼下，不能送上楼/)
})

test('a short venue selection resolves an ungrounded service question', () => {
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const q = '那里能印一张 A3 吗？'
  const unclear = ask(q, new Date())
  assert.deepEqual(unclear.sources, [])
  assert.match(unclear.text, /哪家/)
  const resolved = ask('学校驿站', new Date(), previousTurn(q, unclear))
  assert.match(resolved.text, /A3/)
  assert.equal(resolved.sources[0].sourceId, station.id)
  const unspecified = '从那里送到楼下可以么？'
  const waiting = ask(unspecified, new Date())
  assert.match(waiting.text, /送的是什么.*哪个服务点/)
  assert.doesNotMatch(waiting.text, /食堂|档口|驿站|快递/)
  const packageReply = ask('我的包裹', new Date(), previousTurn(unspecified, waiting))
  assert.match(packageReply.text, /哪个驿站或快递公司/)
  const foodReply = ask('是午饭', new Date(), previousTurn(unspecified, waiting))
  assert.match(foodReply.text, /哪家食堂或档口/)
})

test('spoken print quantities and mixed-width paper sizes preserve the exact published excerpt', () => {
  const note = '可打印Ａ３图纸（仅黑白）。'
  const row = { ...station, content: { ...station.content, notes: note } }
  const ask = createCampusTurnAnswerer([row])
  const first = '快递站下午几点取件？'
  const previous = previousTurn(first, ask(first, new Date()))
  for (const size of ['Ａ３', 'Ａ3', 'A３', '']) {
    const q = `我还得印两张${size}图纸，在取件的柜台能一起搞定么？`
    const answer = ask(q, new Date(), previous)
    assert.equal(answer.sources[0]?.sourceId, station.id)
    assert.match(answer.text, /可打印Ａ３图纸（仅黑白）/)
    assert.doesNotMatch(answer.text, /没有写明/)
  }
})

test('explicit campus constrains the applicable record, including matched topics, common notices and scope changes', () => {
  const library = CAMPUS_SERVICE_MATERIALS.find(row => row.id.endsWith('campus-library'))
  const remote = { ...library, id: 'remote-library', applicableTo: '清远校区', content: { ...library.content, openingText: '09:00–18:00' } }
  const unrelated = { ...remote, id: 'remote-office', content: { ...remote.content, name: '教务窗口', aliases: [], summary: '位于图书馆旁', openingText: '07:00–15:00' } }
  const missing = createCampusAnswerer([library, unrelated, { ...remote, state: 'withdrawn' }])('我在清远校区，图书馆晚上几点锁门？')
  assert.deepEqual(missing.sources, [])
  assert.match(missing.text, /没有.*清远校区/)
  assert.doesNotMatch(missing.text, /22:00|15:00|18:00/)
  const ask = createCampusAnswerer([library, remote, unrelated])
  const found = ask('清远校区的图书馆几点关？')
  assert.deepEqual(found.sources.map(row => row.sourceId), [remote.id])
  assert.equal(found.text, '09:00–18:00')
  assert.equal(ask('恩平校区的图书馆几点开？').sources[0].sourceId, library.id)
  const enping = ask('恩平校区的图书馆几点开？')
  const withdrawn = createCampusAnswerer([{ ...library, state: 'withdrawn' }, remote])
  const later = withdrawn('恩平这边的图书馆几点？', undefined, library.id, '恩平校区的图书馆几点开？', undefined, enping.campusContext)
  assert.match(later.text, /没有.*恩平校区/)
  assert.deepEqual(later.sources, [])
  const corrected = withdrawn('换成清远的图书馆呢？', undefined, undefined, '恩平这边的图书馆几点？', undefined, later.campusContext)
  assert.deepEqual(corrected.sources.map(row => row.sourceId), [remote.id])
  assert.equal(ask('清远校区，我去哪里看我的成绩？').openAcademic, true)
  const common = { ...library, kind: 'affair', id: 'common', applicableTo: '所有校区', content: { title: '书画大赛报名', category: 'competition', summary: '作品清单', verificationStatus: 'verified' } }
  assert.equal(createCampusAnswerer([remote, common])('清远校区的书画大赛报名怎么办？').sources[0].sourceId, common.id)
  assert.deepEqual(createCampusAnswerer([common])('外校区的书画大赛报名怎么办？').sources, [])
})

test('prints each requested specification with its own evidence or missing status', () => {
  const item = { id: 'print', kind: 'service', state: 'published', applicableTo: '演示', content: { name: '打印', category: 'living', dataStatus: 'verified', summary: '现场可用 A3 打印。暂不支持双面。', source: '演示' } }
  const answer = createCampusAnswerer([item])('打印支持 A3、双面和彩印吗？')
  assert.match(answer.text, /A3 · 现场可用 A3/)
  assert.match(answer.text, /双面 · 暂不支持双面/)
  assert.match(answer.text, /彩印 · 这条资料没有写明/)
  assert.equal(answer.sources[0]?.sourceId, 'print')
})

test('course questions accept canonical or colloquial names and lead to the shared course directory', () => {
  const ask = createCampusAnswerer([])
  for (const question of ['高等数学资料', '请问高数有哪些复习资料？']) {
    const answer = ask(question)
    assert.match(answer.text, /待核实/)
    assert.equal(answer.sources[0]?.type, 'course-resource')
    assert.equal(searchResultDestination(answer.sources[0]).url, `/pages/course-resources/index?course=${encodeURIComponent('高等数学')}`)
  }
  assert.equal(ask('我明天几点上高数？').sources.length, 0)
})

test('assistant references the published route, and a missing question gets no invented citation', () => {
  const ask = createCampusAnswerer(CAMPUS_SERVICE_MATERIALS)
  const bus = ask('907 去高铁站在哪等？')
  assert.match(bus.text, /让.*字牌/)
  assert.equal(bus.sources[0]?.type, 'campus-service')
  const landmark = ask('搭907去恩平站，应该到路牌旁边等车吗？')
  assert.ok(landmark.text.includes('右手边有一个三角形“让”字牌'))
  assert.match(landmark.text, /站牌位置与实际候车点不同/)
  assert.match(landmark.text, /恩平高铁站方向/)
  assert.deepEqual(ask('天文台接驳直升机').sources, [])
})

test('new store, changed fact and withdrawal feed the same assistant without adding a question rule', () => {
  const place = {
    id: 'demo:store',
    kind: 'nearby',
    state: 'published',
    applicableTo: '示例校区',
    revision: 1,
    content: { name: '青禾书铺', aliases: ['青禾'], summary: '从北门进，第一家。', verifiedAt: '2026-11-28', evidence: 'maintainer-visit' },
  }
  assert.match(createCampusAnswerer([place])('请问青禾在哪里？').text, /路线|北门/)
  place.content.summary = '门店迁至西门。'
  place.revision++
  assert.match(createCampusAnswerer([place])('青禾').text, /西门/)
  place.state = 'withdrawn'
  assert.equal(createCampusAnswerer([place])('青禾').sources.length, 0)
})

test('print capability is not inferred from a place and expired registration is identified', () => {
  const items = [
    { id: 'p', kind: 'service', state: 'published', applicableTo: '测试', content: { name: '打印', category: 'living', dataStatus: 'verified', summary: '教学楼有打印服务。', source: '测试' } },
    { id: 'a', kind: 'affair', state: 'published', applicableTo: '测试', content: { title: '重修报名', category: 'procedure', summary: '旧学期通知', deadline: '2026-04-01', source: '测试' } },
  ]
  assert.match(createCampusAnswerer(items)('打印支持A3吗').text, /没有写明/)
  assert.match(createCampusAnswerer(items)('重修报名', new Date('2026-11-28T10:00:00+08:00')).text, /已过/)
})

function publicService(id, name, content = {}) {
  return { id, state: 'published', kind: 'service', applicableTo: '示例校区', content: { name, category: 'living', dataStatus: 'verified', summary: '', ...content } }
}

test('spoken pickup and meal time questions use the current service hours, including weekend uncertainty', () => {
  const ask = createCampusAnswerer(CAMPUS_SERVICE_MATERIALS)
  const pickup = ask('京东校园快递驿站下午啥时候能取件？')
  assert.match(pickup.text, /下午 15:00–19:30/)
  assert.equal(pickup.sources[0].sourceId, 'material_initial_jd-express')
  assert.match(ask('学校食堂午饭大概啥时开？').text, /午餐约11:00–13:00/)
  assert.match(ask('周日京东校园快递驿站啥时候能取件？').text, /未.*(?:登记|核实)|没有单列/)
  assert.doesNotMatch(ask('京东校园快递驿站啥时候开始给宿舍送件？').text, /15:00/)
})

test('private queries are routed before even an exact public-title hit; general procedures and department numbers remain searchable', () => {
  const questions = ['我的成绩', '张三的成绩', '查别人的课表', '我上学期的绩点', '张三的手机号', '她的联系方式', '教务处的电话和同学的微信号']
  const publicQuestions = ['成绩查询办理流程', '教务处电话', '教务处的联系方式']
  const records = [...questions, ...publicQuestions].map((q, i) => publicService(String(i), q, { summary: '公开资料占位' }))
  const ask = createCampusAnswerer(records)
  for (const q of questions) {
    const result = ask(q)
    assert.deepEqual(result.sources, [], q)
    assert.match(result.text, /学业中心|向本人索取/)
  }
  assert.equal(ask('我的成绩').openAcademic, true)
  assert.equal(ask('查别人的课表').openAcademic, undefined)
  assert.equal(ask('张三的手机号').openAcademic, undefined)
  for (const q of publicQuestions)
    assert.equal(ask(q).sources[0]?.title, q)
})

test('spoken individual marks stay local and public grade-review procedures keep their school source', async () => {
  const { askCampusAgent, localOnlyQuestion } = await import('../src/pages/assistant/agent.ts')
  const { readingRequest } = await import('../src/pages/assistant/cloud-reading.ts')
  const others = [
    '你能直接给我看看我同桌这学期高数考了多少吗？',
    '帮我查一下同学的物理期中拿了几分',
    '我想知道张同学的线代几分呀',
  ]
  const own = '我这学期线代考了多少呀？'
  const procedure = '学校的成绩复核需要带什么材料？'
  const items = [procedure, ...others, own].map((query, i) => ({ ...publicService(String(i), query), revision: 2 }))
  const ask = createCampusAnswerer(items)
  const target = [{ type: 'campus-service', sourceId: items[0].id }]
  for (const q of [...others, own]) {
    const result = ask(q)
    assert.equal(!!result.openAcademic, q === own)
    assert.match(result.text, /学业中心/)
    assert.deepEqual(result.sources, [])
    assert.ok(localOnlyQuestion(q))
    assert.equal(await askCampusAgent(async () => assert.fail('personal marks left the student page'), q), undefined)
    assert.equal(readingRequest(q, target, items), undefined)
    await askCampusAgent(async (_, input) => {
      assert.deepEqual(input, { question: '服务楼在哪？' })
      return { ok: true, data: { mode: 'lookup' } }
    }, '服务楼在哪？', { question: q, sourceIds: ['old'] })
  }
  assert.equal(ask(procedure).sources[0]?.sourceId, items[0].id)
  assert.equal(ask('这门测试考多少分才算及格？').openAcademic, undefined)
  assert.doesNotMatch(ask('这门测试考多少分才算及格？').text, /仅限本人/)
})

test('a weekend follow-up uses the previous unique material ID, reads current hours, and ignores it when the next question names a new subject', () => {
  const library = publicService('library', '新馆', { openingHours: [
    { weekdays: [6], periods: [{ start: '10:00', end: '12:00' }] },
    { weekdays: [7], periods: [{ start: '14:00', end: '17:00' }] },
  ] })
  const cafe = publicService('cafe', '新咖啡店', { openingText: '周末 11:00 开门' })
  const ask = createCampusAnswerer([library, cafe])
  const id = ask('新馆').sources[0].sourceId
  assert.match(ask('那周末呢？', undefined, id).text, /周六：10:00–12:00\n周日：14:00–17:00/)
  assert.doesNotMatch(ask('星期天几点开门？', undefined, id).text, /10:00/)
  const nextSubject = ask('新咖啡店周末几点开门？', undefined, id)
  assert.equal(nextSubject.sources[0]?.sourceId, 'cafe')
  assert.match(nextSubject.text, /11:00/)
  const revised = { ...library, content: { ...library.content, openingText: '周日 15:00 开门', openingHours: undefined } }
  const followup = createCampusAnswerer([revised])('那周末呢？', undefined, id)
  assert.equal(followup.sources[0]?.sourceId, id)
  assert.match(followup.text, /周六.*核实/)
  assert.match(followup.text, /周日 15:00/)
})

test('unclear or withdrawn references ask for a place; general opening hours never become confirmed weekend hours', () => {
  const east = publicService('east', '教学服务点', { openingText: '工作日 07:30–20:00\n节假日 11:00–19:00' })
  const west = publicService('west', '教学服务点')
  const ask = createCampusAnswerer([east, west])
  assert.equal(ask('教学服务点').sources.length, 2)
  assert.deepEqual(ask('周末呢？').sources, [])
  assert.match(ask('周末呢？').text, /哪个地点/)
  assert.deepEqual(createCampusAnswerer([{ ...east, state: 'withdrawn' }, west])('那周末呢？', undefined, east.id).sources, [])
  assert.deepEqual(ask('另一本书的价格', undefined, east.id).sources, [])
  const answer = createCampusAnswerer([east])('那么周末营业吗？', undefined, east.id)
  assert.match(answer.text, /没有单列周六、周日.*核实/)
  assert.match(answer.text, /工作日 07:30–20:00/)
  const partial = publicService('sat', '周六资料', { openingHours: [{ weekdays: [6], periods: [{ start: '09:00', end: '12:00' }] }] })
  assert.match(createCampusAnswerer([partial])('周末呢', undefined, partial.id).text, /周日：未登记/)
  assert.match(createCampusAnswerer(CAMPUS_SERVICE_MATERIALS)('周末呢', undefined, 'material_initial_campus-library').text, /没有单列周六、周日.*核实/)
})

test('new bus service needs a matching dated notice, and a boarding guide cannot confirm a future route', () => {
  const now = new Date('2026-11-28T10:00:00+08:00')
  const question = '下周会开通哪条新公交？'
  const notice = { id: 'new-line', kind: 'affair', state: 'published', applicableTo: '测试', content: { title: '新开公交试运行公告', summary: '运营方公告预计增开 808 路。', category: 'other', verificationStatus: 'verified', startAt: '2026-11-30' } }
  const expired = { ...notice, id: 'old', content: { ...notice.content, startAt: '2025-01-01', deadline: '2025-02-01' } }
  const later = { ...notice, id: 'later', content: { ...notice.content, startAt: '2026-12-07' } }
  const unrelated = { ...notice, id: 'plan', content: { ...notice.content, title: '公交站亭新开报刊服务', summary: '周末新增三种刊物。' } }
  for (const docs of [CAMPUS_SERVICE_MATERIALS, [expired, later]]) {
    const miss = createCampusAnswerer(docs)(question, now)
    assert.deepEqual(miss.sources, [])
    assert.match(miss.text, /确认.*公告/)
  }
  const valid = createCampusAnswerer([...CAMPUS_SERVICE_MATERIALS, expired, later, notice])(question, now)
  assert.equal(valid.sources.length, 1)
  assert.equal(valid.sources[0]?.sourceId, 'new-line')
  assert.match(valid.text, /预计增开 808 路/)
  assert.deepEqual(createCampusAnswerer([notice])('下周会新开 701 路公交吗？', now).sources, [])
  assert.deepEqual(createCampusAnswerer([unrelated])(question, now).sources, [])
})

test('a stop arrival question uses the transport schedule evidence, preserving the difference between termini and stops', () => {
  const answer = createCampusAnswerer(CAMPUS_SERVICE_MATERIALS)('这里907末班几点到三号门？')
  assert.equal(answer.sources[0]?.sourceId, 'material_initial_campus-bus-907')
  assert.match(answer.text, /未单独提供本站的到站时间/)
  assert.match(answer.text, /掌上公交/)
  assert.doesNotMatch(answer.text, /21:20|16:20/)
  const route = publicService('city', '城市接驳', { category: 'transport', openingText: '咨询台 09:00 开门', sections: [{ title: '时刻参考', text: '始发站末班 18:10。校门到站时间请查现场电子牌。' }] })
  const current = createCampusAnswerer([route])('城市接驳末班几点到？')
  assert.match(current.text, /未单独提供本站的到站时间.*现场电子牌/)
  assert.doesNotMatch(current.text, /09:00|18:10|21:20/)
  assert.match(createCampusAnswerer([route])('城市接驳线路末班几点发车？').text, /始发站末班 18:10/)
  route.content.sections.push({ title: '南门站首末班', text: '南门站首班 08:12 到站，周日改为 08:30。' })
  assert.match(createCampusAnswerer([route])('城市接驳几点到南门站？').text, /南门站首班 08:12 到站，周日改为 08:30/)
})

test('printing shorthand without the word 打印 retrieves a print shop, while a classroom number does not', () => {
  const print = publicService('print', '一楼文印室', { summary: '本店可以 A3 打印。暂不支持双面。' })
  const room = publicService('room-a3', 'A3 教室')
  const ask = createCampusAnswerer([print, room])
  const spec = ask('哪里能 A3 双面彩印？')
  assert.equal(spec.sources[0]?.sourceId, 'print')
  assert.match(spec.text, /A3 · 本店可以 A3 打印/)
  assert.match(spec.text, /双面 · 暂不支持双面/)
  assert.match(spec.text, /彩印 · 这条资料没有写明/)
  assert.equal(ask('A3 教室在哪？').sources[0]?.sourceId, 'room-a3')
  assert.deepEqual(createCampusAnswerer([print])('A3 教室在哪？').sources, [])
})

test('an entitlement needs the proposed credential and the requested use in the same statement, including conditions', async () => {
  const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
  const item = { ...publicService('locker', '云杉服务点', { summary: '出示学生证照片可以借书，凭取件码开柜。' }), revision: 1 }
  const q = '在云杉服务点能不能拿学生证的照片开柜？'
  const ask = row => createCampusTurnAnswerer([row])(q)
  const unknown = ask(item)
  assert.match(unknown.text, /没有写明.*学生证照片/)
  assert.deepEqual(unknown.sources.map(s => s.sourceId), ['locker'])
  const original = '仅在柜台核对本人身份后才可凭学生证照片开柜，不支持代办。'
  const withRule = { ...item, revision: 2, content: { ...item.content, sections: [{ title: '取件', text: original }] } }
  assert.equal(ask(withRule).text, original)
  const section = { title: '开柜所需材料', text: '出示学生证照片。仅在柜台有人值班时办理。' }
  assert.equal(ask({ ...item, content: { ...item.content, sections: [section] } }).text, `「${section.title}」${section.text}`)
  const denied = '学生证照片不能开柜。请到服务台补办。'
  assert.equal(ask({ ...item, content: { ...item.content, summary: denied } }).text, denied)
  const multi = createCampusAnswerer([publicService('lib', '春桥图书馆', { summary: '凭借阅证可以进馆。' })])
  const both = multi('在春桥图书馆，能不能拿借阅证进馆和借书？')
  assert.match(both.text, /进馆：凭借阅证可以进馆/)
  assert.match(both.text, /没有写明能否凭借阅证借书/)
  assert.match(ask({ ...withRule, content: { ...withRule.content, dataStatus: 'pending' } }).text, /仍待核实/)
  assert.deepEqual(ask({ ...withRule, state: 'withdrawn' }).sources, [])
})

test('a request for an app delivery channel cannot be answered by a school food-service summary', async () => {
  const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  for (const channel of ['短信', '邮件']) {
    const answer = ask(`怎么让这个小程序每周给我发食堂菜价${channel}？`)
    assert.ok(answer.text.includes(channel))
    assert.match(answer.text, /手册没有.*设置/)
    assert.deepEqual(answer.sources, [])
    assert.equal(answer.product, undefined)
  }
  assert.equal(ask('食堂的营业时间').sources[0]?.type, 'campus-service')
})

test('oral pickup permission retains a current positive or negative rule and flags a missing rule', () => {
  const query = '岭杉寄存点，凭临时学生证能拿走快递不？'
  const base = publicService('depot', '岭杉寄存点', { summary: '营业时间见门牌。' })
  assert.match(createCampusAnswerer([base])(query).text, /没有写明.*临时学生证/)
  for (const rule of ['凭临时学生证可取件。', '领取包裹不接受临时学生证。']) {
    const changed = { ...base, revision: 2, content: { ...base.content, summary: rule } }
    const result = createCampusAnswerer([changed])(query)
    assert.equal(result.text, rule)
    assert.equal(result.sources[0]?.sourceId, base.id)
  }
})

test('a subscription to my inbox is different from asking about an office sending or receiving mail', () => {
  const ask = createCampusAnswerer(CAMPUS_SERVICE_MATERIALS)
  const result = ask('能把学校食堂的菜谱定时寄到我的邮箱么？')
  assert.match(result.text, /手册没有.*邮件/)
  assert.deepEqual(result.sources, [])
  for (const summary of ['岭杉事务台每周会发邮件给登记过的申请人。', '岭杉事务台不通过邮件通知，进度请到柜台核对。']) {
    const office = publicService('office', '岭杉事务台', { summary })
    const check = createCampusAnswerer([office])
    for (const q of ['请问岭杉事务台每周会发给我的邮箱吗？', '岭杉事务台的对外邮箱在哪份说明里写了？']) {
      const reply = check(q)
      assert.equal(reply.sources[0]?.sourceId, office.id)
      assert.doesNotMatch(reply.text, /推送的设置/)
    }
    assert.equal(check('请问岭杉事务台每周会发给我的邮箱吗？').text, summary)
  }
})

test('seen pickup and weekly WeChat requests at the student entry keep the evidence boundary', async () => {
  const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
  const ask = createCampusTurnAnswerer(CAMPUS_SERVICE_MATERIALS)
  const pickup = ask('在京东驿站收件信息找不着了，拿校园一卡通过去领包裹行不行？')
  assert.match(pickup.text, /没有写明能否凭一卡通领包裹/)
  assert.match(pickup.sources[0]?.title, /京东/)
  const recurring = ask('我能在小程序订个提醒，让它每周都把小卖部的营业时间推到微信吗？')
  assert.match(recurring.text, /手册没有提供这项微信推送/)
  assert.deepEqual(recurring.sources, [])
  assert.equal(recurring.product, undefined)
  const inbox = ask('已关注的学生事务修订后在哪里看？')
  assert.match(inbox.text, /消息.*已关注事务有更新/)
})

test('campus prefix on a pass keeps its form and cannot authorize use of another credential', () => {
  const check = (document, statement) => createCampusAnswerer([publicService('depot', '岭杉寄存点', { summary: statement })])(`岭杉寄存点，拿${document}领包裹行不行？`).text
  for (const [document, statement] of [
    ['校园一卡通', '凭一卡通可领取包裹。'],
    ['一卡通', '领取包裹不接受校园一卡通。'],
    ['临时校园一卡通的原件', '出示临时一卡通原件可领取包裹。'],
  ]) assert.equal(check(document, statement), statement)
  for (const [document, statement] of [
    ['校园一卡通', '学生证可以领取包裹。'],
    ['学生证', '凭校园一卡通可取件。'],
    ['临时校园一卡通', '凭一卡通可取件。'],
    ['校园一卡通', '仅凭电子一卡通截图可取件。'],
    ['电子校园一卡通', '凭校园一卡通原件可取件。'],
  ]) assert.match(check(document, statement), /没有写明/)
})

test('a department public account and its own delivery policy need different evidence from an app subscription', () => {
  const check = summary => createCampusAnswerer([publicService('office', '岭杉事务台', { summary })])
  const question = '岭杉事务台每周会把活动通知推到我的微信吗？'
  for (const statement of ['岭杉事务台每周通过微信推送活动通知。', '岭杉事务台不通过微信推送活动通知。']) {
    const reply = check(statement)(question)
    assert.equal(reply.text, statement)
    assert.equal(reply.sources[0]?.sourceId, 'office')
  }
  const account = '官方微信号为测试专用账号。'
  assert.equal(check(account)('岭杉事务台的公开微信号是什么？').text, account)
  for (const statement of [account, '岭杉事务台每周通过微信推送食堂菜单。', '岭杉事务台每天通过微信推送活动通知。', '申请人每周通过微信发送活动通知到岭杉事务台。'])
    assert.match(check(statement)(question).text, /没有写明.*微信发送/)
  assert.match(check('活动在微信小程序里显示。')('岭杉事务台的公开微信号是什么？').text, /没有列出部门的公开微信/)
  assert.match(check('工作人员的私人微信号为合成测试。')('岭杉事务台的公开微信号是什么？').text, /没有列出部门的公开微信/)
  assert.match(check(account)('每周推送同学的微信号到我的微信可以吗？').text, /个人联系方式/)
})

test('both optional model paths defer credential and notification questions to local evidence; private timetables stay personal', async () => {
  const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
  const { readingRequest } = await import('../src/pages/assistant/cloud-reading.ts')
  const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
  const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
  const db = memoryDb()
  const fakeProvider = () => assert.fail('sent a local-evidence question to the provider')
  const api = createApi(db, { assistantSelector: fakeProvider, assistantAgentCompletion: fakeProvider, assistantApprovedSources: new Map([['locker', 1]]) })
  const row = { ...publicService('locker', '资料柜'), revision: 1 }
  await db.set('materials', 'locker', row)
  const source = [{ type: 'campus-service', sourceId: 'locker' }]
  const privateQuery = '助手能看到我自己的课表安排吗？'
  const personal = createCampusAnswerer([])(privateQuery)
  assert.equal(personal.openAcademic, true)
  assert.match(personal.text, /无法读取你的个人教务记录.*学业中心/)
  for (const question of ['我能拿学生证开柜吗？', '我能拿校园一卡通领包裹吗？', '怎么让这个小程序每周推送食堂邮件？', '我想订个提醒每周推到微信', privateQuery]) {
    assert.equal(await askCampusAgent(fakeProvider, question), undefined)
    assert.equal(readingRequest(question, source, [row]), undefined)
    for (const action of ['answerCampusQuestion', 'askCampusAgent']) {
      const result = await api({ action, input: { question, materialId: 'locker', revision: 1 } }, 'sample-user')
      assert.deepEqual(result, { ok: true, data: { mode: 'lookup' } })
    }
  }
  assert.equal(await db.count('assistant_quotas', {}), 0)
})
