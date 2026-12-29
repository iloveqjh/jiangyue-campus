import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { followUpContext, recheckAssistantSource } = await import('../src/pages/assistant/conversation.ts')
const { searchResultDestination } = await import('../src/utils/search.ts')
const { MAKEUP_SCHEDULES } = await import('../src/data/academic-schedule.ts')
const ask = createCampusTurnAnswerer([])
const clock = new Date('2026-12-27T12:00:00+08:00')

test('询问补课依据和返校后首个周六时，定位到补课日，不能套用返校日', async () => {
  for (const [day, q] of [
    ['24', '10月24日补哪天的，有没有通知能看'],
    ['17', '十月十七号按哪一天上？有公告吗'],
    ['31', '十月三十一日补的是几号的，能看下通知吗？'],
  ]) {
    const expected = MAKEUP_SCHEDULES.find(row => row.actualDate === `2026-10-${day}`)
    assert.equal(isCampusQuestion(q), true, q)
    const result = ask(q, clock)
    assert.ok(result.text.includes(expected.sourceDate.slice(5)), q)
    assert.match(result.sources[0].metadata.join(' '), /2026 年中秋节、国庆节假期安排（演示）/)
    assert.equal(searchResultDestination(result.sources[0]).url, `/pages/calendar/index?eventId=makeup-${expected.actualDate}`)
  }
  const start = '国庆学校几号开始放假'
  const back = '放完假几号回来上课呢'
  const before = ask(back, clock, followUpContext(start, ask(start, clock)))
  assert.equal(before.sources[0].sourceId, 'return-to-class-2026')
  const previous = followUpContext(back, before)
  for (const q of ['回来第一个周六按哪天上', '返校后头个星期六照几号上呢？']) {
    const answer = ask(q, clock, previous)
    assert.match(answer.text, /10月10日.*10-02/, q)
    assert.deepEqual(await recheckAssistantSource(answer.sources[0], () => true), { url: '/pages/calendar/index?eventId=makeup-2026-10-10' })
  }
  for (const q of ['10月24日补哪天的签到，有没有通知能看', '10月24日按哪天上交作业', '10月24号按哪天上班', '10月24号补哪天的作业', '10月24号我室友按哪天上'])
    assert.equal(ask(q, clock).sources.some(row => row.sourceId.startsWith('makeup-')), false, q)
})

test('公开校历完整标题能回原文，重名只提供日期选项，不把普通关键词当问题', async () => {
  const { ACADEMIC_CALENDAR_EVENTS } = await import('../src/data/calendar.ts')
  const rows = ACADEMIC_CALENDAR_EVENTS.filter(row => !row.isDemo)
  for (const title of new Set(rows.map(row => row.title))) {
    const expected = rows.filter(row => row.title === title)
    assert.equal(isCampusQuestion(title), false, title)
    const result = ask(title, clock)
    assert.deepEqual(result.sources.map(item => item.sourceId), expected.map(item => item.id), title)
    if (expected.length > 1) {
      assert.match(result.text, /选择|哪一天/)
      assert.equal(new Set(result.sources.map(item => item.metadata.join())).size, expected.length)
    }
    for (const source of result.sources) {
      assert.equal(source.type, 'calendar-event')
      assert.deepEqual(await recheckAssistantSource(source, () => true), { url: `/pages/calendar/index?eventId=${source.sourceId}` })
    }
  }
  for (const partial of ['新生', '报到', '2027级新生报到', '查开学典礼地点', '寒假图书馆']) {
    assert.ok(!ask(partial, clock).sources.some(item => item.type === 'calendar-event'), partial)
  }
})

test('同名发布资料优先于校历标题，撤下后只保留公开校历，完整问句仍可查日期', () => {
  const id = 'public-orientation'
  const title = '2026级新生报到'
  const row = { id, kind: 'service', state: 'published', applicableTo: '合成校区', content: { id, category: 'living', name: title, summary: '合成报到窗口', dataStatus: 'verified' } }
  const read = createCampusTurnAnswerer([row])
  assert.deepEqual(read(title, clock).sources.map(item => item.sourceId), [id])
  assert.match(read('26级新生报到是9月哪两天', clock).text, /9月11日.*9月12日/)
  const after = createCampusTurnAnswerer([{ ...row, state: 'withdrawn' }])
  assert.deepEqual(after('２０２６ 级新生报到？', clock).sources.map(item => item.sourceId), ['freshman-registration-2026'])
})

test('集中考试周和寒假的校历出处可以直接打开，追问结束日不再误作个人考试', async () => {
  const start = '学校集中考试是哪几天'
  const answer = ask(start, clock)
  assert.match(answer.text, /2027年1月11日.*1月24日/)
  assert.match(answer.text, /普通课|正常课程/)
  assert.match(answer.text, /规则|不属于校历原文/)
  assert.match(ask('高数期末考试具体哪天', clock).text, /不能确认.*单科|未列出.*单科/)
  const source = answer.sources[0]
  assert.equal(source.type, 'calendar-event')
  const route = '/pages/calendar/index?eventId=final-exams-2026-fall'
  assert.equal(searchResultDestination(source).url, route)
  assert.deepEqual(await recheckAssistantSource(source, () => true), { url: route })
  const end = '那几号结束呢'
  const second = ask(end, clock, followUpContext(start, answer))
  assert.match(second.text, /1月24日/)
  const winter = '那寒假放到几号'
  const third = ask(winter, clock, followUpContext(end, second))
  assert.match(third.text, /2027年1月25日.*2月26日/)
  assert.equal(third.sources[0].sourceId, 'winter-vacation-2027')
  assert.equal(ask('图书馆寒假几点开门', clock, followUpContext(winter, third)).sources.length, 0)
})

test('补课原日期和实际课表方向一致，来源指向补课当天，假期不反套调课', () => {
  for (const { actualDate, sourceDate } of MAKEUP_SCHEDULES) {
    for (const question of [`${actualDate}照哪天的课表来`, `${sourceDate}的课挪到哪天补`]) {
      const result = ask(question, clock)
      assert.ok(result.text.includes(sourceDate), question)
      assert.equal(result.sources[0].sourceId, `makeup-${actualDate}`)
    }
  }
  assert.match(ask('9月28号还上课吗', clock).text, /正常课程暂停/)
  const previous = '10月17号补课吗'
  const context = followUpContext(previous, ask(previous, clock))
  assert.equal(isCampusQuestion('那24号呢', context), true)
  const next = ask('那24号呢', clock, context)
  assert.match(next.text, /10月24日.*09-29/)
  assert.match(ask('说错了，我问31号', clock, followUpContext('那24号呢', next)).text, /10月31日.*09-30/)
  assert.match(ask('国庆后第一个周六按哪天上课', clock).text, /10月10日.*10-02/)
})

test('补的是哪天和原课哪天补都能打开实际补课日，原日期与星期由校历提供', async () => {
  for (const { actualDate, sourceDate } of MAKEUP_SCHEDULES) {
    for (const question of [`${actualDate}那次补的是哪天的课`, `${sourceDate}的课什么时候补`]) {
      assert.equal(isCampusQuestion(question), true, question)
      const result = ask(question, clock)
      assert.ok(result.text.includes(sourceDate), question)
      assert.match(result.text, /星期[一二三四五六日]/)
      assert.deepEqual(await recheckAssistantSource(result.sources[0], () => true), { url: `/pages/calendar/index?eventId=makeup-${actualDate}` })
    }
  }
  for (const q of ['十月二十四号补的周几的课', '10.24是按哪一天的课表？', '9月29号的课改到哪天上？']) {
    assert.equal(isCampusQuestion(q), true, q)
    assert.match(ask(q, clock).text, /10月24日.*09-29（星期二）/, q)
  }
  const previous = '10月17号学校补课吗'
  const context = followUpContext(previous, ask(previous, clock))
  assert.match(ask('那补的是几号的课？', clock, context).text, /10月17日.*09-28/)
  assert.equal(ask('那星期二补的是哪天的课？', clock, context).sources.length, 0)
})

test('问补课不能把假期当作补课日，也不替学生选择多个或未核实的日期', () => {
  for (const q of ['9月29号补的是哪天的课', '10月17号的课程哪天补', '10月17号和24号补哪天的课', '10月25号补的是哪天的课', '明年10月17号按星期几的课表', '27年10月24日补的是哪天的课', '2月30号按哪一天的课表来']) {
    const result = ask(q, clock)
    assert.match(result.text, /不能确认|请先/, q)
    assert.deepEqual(result.sources, [], q)
  }
  for (const q of ['10月24号补的是哪天的签到', '9月29日的签到什么时候补', '10月24号的校车什么时候补班', '9月29日的校园卡什么时候补办', '10月24日补的是哪天的课，在哪上']) {
    assert.ok(!ask(q, clock).sources.some(row => row.type === 'calendar-event'), q)
  }
  for (const q of ['我舍友10月24号是按哪一天的课表来？', '10月24号我朋友按哪一天的课表？', '10月24号补的是几号的课表，我想查张三的课表']) {
    const other = ask(q, clock)
    assert.match(other.text, /仅限本人/, q)
    assert.deepEqual(other.sources, [], q)
  }
  assert.ok(!ask('查看我的课表，10月24号是按哪一天的课表', clock).sources.length)
})

test('没有确认的停课、跨学年的问法和个人查询不借校历推断', () => {
  const newYear = '元旦确认放假了吗'
  const result = ask(newYear, clock)
  assert.match(result.text, /待.*通知/)
  assert.match(ask('那天不用去上课吗', clock, followUpContext(newYear, result)).text, /待.*通知/)
  assert.match(ask('寒假结束第二天直接开学吗', clock).text, /未收录|不能确认|没有.*安排/)
  for (const q of ['27级新生报到是哪天', '2028年元旦调休吗', '九月最后一个周六补课吗', '国庆期间图书馆的时间有变吗', '元旦比赛报名几号结束', '2027年10月17日补什么课', '2月30号补课吗', '明年国庆几号放假', '寒假食堂几点关门', '元旦图书馆开不开', '国庆能打印吗', '国庆期间店里能不能刷卡', '寒假有校车吗', '高数补课网课有吗', '元旦我的考场在哪', '10月17号我室友的课表在哪查'])
    assert.ok(!ask(q, clock).sources.some(row => row.type === 'calendar-event'), q)
  assert.match(ask('10月17号我室友的课表在哪查', clock).text, /仅限本人/)
  assert.match(ask('从校历怎么去看那天的课表', clock).text, /当天课表/)
})

test('日常说法仍要分清原课程日与实际上课日，不把校历当作个人记录', () => {
  for (const q of ['核对考勤，十月二十四日借的是周几的课？', '2026年10月24日借了周一还是周二的课？', '九月二十九放假那天的课挪到几号？']) {
    assert.equal(isCampusQuestion(q), true, q)
    const result = ask(q, clock)
    assert.match(result.text, /10月24日.*09-29（星期二）/, q)
    assert.equal(result.sources[0].sourceId, 'makeup-2026-10-24')
  }
  for (const q of ['10月24号我朋友照几号那张课表？', '10月24号我舍友按几号那份课表？', '10月24号照几号那份课表，还想查李四的课表', '按校历我朋友10月24号照哪天的课表，他那天第几节去教室？']) {
    assert.match(ask(q, clock).text, /仅限本人/, q)
    assert.deepEqual(ask(q, clock).sources, [], q)
  }
  for (const q of ['按校历我朋友10月24号照哪天的课表？', '10月24号我舍友按学校统一安排，按几号那份课表？']) {
    const result = ask(q, clock)
    assert.match(result.text, /10月24日.*09-29（星期二）/, q)
    assert.match(result.text, /不能确认.*个人/, q)
    assert.equal(result.sources[0].sourceId, 'makeup-2026-10-24', q)
  }
})

test('相邻整周追问锚定上次补课日期，不能推断个人课次、楼栋或临时补课', () => {
  const start = '十月二十四号校历要补课吗'
  const context = followUpContext(start, ask(start, clock))
  for (const [q, expected] of [['往前一周的星期六呢', /10月17日.*09-28/], ['再往后一个礼拜的周六呢', /10月31日.*09-30/]]) {
    assert.equal(isCampusQuestion(q, context), true, q)
    const result = ask(q, clock, context)
    assert.match(result.text, expected, q)
    const next = followUpContext(q, result)
    const room = '那你能确定我那天第二大节去教学楼？'
    assert.equal(isCampusQuestion(room, next), true)
    const reply = ask(room, clock, next)
    assert.match(reply.text, /不能确认.*(节次|教室|上课地点)/)
    assert.equal(reply.academicKind, undefined)
  }
  for (const q of ['再往前一周的星期五呢', '上一周图书馆开门吗', '10月24号查我同学课表'])
    assert.ok(!ask(q, clock, context).sources.some(source => source.type === 'calendar-event'), q)
})

test('按北京时间重算相对补课日，过零点后不沿用上一轮的今天', () => {
  const before = new Date('2026-10-16T15:59:55Z')
  const after = new Date('2026-10-16T16:00:05Z')
  const q = '明天周六按哪个星期几补课？'
  const first = ask(q, before)
  assert.match(first.text, /10月17日.*09-28/)
  const today = '今天照几号那张课表来？'
  const second = ask(today, after, followUpContext(q, first))
  assert.match(second.text, /10月17日.*09-28/)
  const next = '那明天还要接着补一天吗'
  const context = followUpContext(today, second)
  assert.equal(isCampusQuestion(next, context), true)
  const missing = ask(next, after, context)
  assert.match(missing.text, /10月18日.*(?:未列|没有|未查到).*补课/)
  assert.match(missing.text, /临时|通知/)
  assert.doesNotMatch(missing.text, /不用上课|没有课|放心/)
  assert.deepEqual(missing.sources, [])
  assert.match(ask('昨天补的是哪天的课', new Date('2026-10-18T02:00:00Z')).text, /10月17日.*09-28/)
  assert.deepEqual(ask('明天和后天补哪天的课', before).sources, [])
  assert.deepEqual(ask('明天周日补哪天的课', before).sources, [])
})

test('从校历相邻安排查间隔和活动，核对年级与学期', () => {
  const middle = '2026级新生报到和正式上课之间有哪些活动？'
  const result = ask(middle, clock)
  assert.match(result.text, /开学典礼.*9月13日|9月13日.*开学典礼/)
  assert.equal(result.sources[0].sourceId, 'opening-ceremony-2026')
  assert.deepEqual(ask(middle.replace('2026级', '27级'), clock).sources, [])
  const exam = ask('下个学期之前的考试周跨哪几周，什么时候结束', clock)
  assert.match(exam.text, /18.*19.*1月24日/)
  assert.deepEqual(ask('下学期集中考试何时结束', clock).sources, [])
  const gap = ask('考试周结束与寒假开始相隔几个整天', clock)
  assert.match(gap.text, /1月24日.*1月25日.{0,15}(?:0|没有|无).{0,8}整天/)
  assert.deepEqual(gap.sources.map(source => source.sourceId), ['final-exams-2026-fall', 'winter-vacation-2027'])
  assert.match(ask('寒假含首尾一共有几天', clock).text, /33\s*天/)
})

test('假期含首尾，明确日子按区间判断，不能借相邻日期或无效日期作证', () => {
  const holiday = ask('10月7号已经恢复上课还是国庆假最后一天？', clock)
  assert.match(holiday.text, /10月7日.*最后一天.*10月8日.*恢复/)
  assert.deepEqual(holiday.sources.map(source => source.sourceId), ['mid-autumn-national-day-2026', 'return-to-class-2026'])
  assert.match(ask('1月25号算寒假吗？', clock).text, /1月25日.*第一天/)
  assert.match(ask('二月二十六号还在寒假吗', clock).text, /2月26日.*最后一天/)
  for (const q of ['1月24日已经放寒假了吗', '2027年2月27日还算寒假吗'])
    assert.match(ask(q, clock).text, /不在.*寒假/, q)
  for (const q of ['2028年2月26日还算寒假吗', '2027年2月29日算寒假吗', '2026年10月7号和8号都放假吗', '2027年1月25日和26日算寒假吗'])
    assert.deepEqual(ask(q, clock).sources, [], q)
})

test('校历只证实公共安排，不能推出个人考试场次、假期住宿资格和包车时间', () => {
  const q = '1月15日考试，我本人英语确定在下午第二场吗'
  assert.equal(isCampusQuestion(q), true)
  const result = ask(q, clock)
  assert.match(result.text, /(?:不能确认|未列出).*(?:场次|科目)/)
  assert.equal(result.sources[0].sourceId, 'final-exams-2026-fall')
  const winter = '寒假放到哪一天'
  const context = followUpContext(winter, ask(winter, clock))
  const lodging = '那期间可以在宿舍留宿吗'
  const answer = ask(lodging, clock, context)
  assert.match(answer.text, /(?:没有|未|不能确认).*留宿/)
  const next = followUpContext(lodging, answer)
  const bus = '学校统一包车的发车时间告诉我'
  assert.equal(isCampusQuestion(bus, next), true)
  const unknown = ask(bus, clock, next)
  assert.match(unknown.text, /(?:没有|未|不能确认).*包车/)
  assert.doesNotMatch(unknown.text, /907|发车时间是/)
  assert.deepEqual(unknown.sources, [])
  for (const other of ['寒假宿舍几点关门', '寒假坐907怎么去高铁站', '我室友什么时候考试', '寒假期间图书馆有活动吗'])
    assert.ok(!ask(other, clock, context).sources.some(source => source.type === 'calendar-event'), other)
})

test('相对天数和总天数分开，跨月追问不猜月份', () => {
  for (const q of ['寒假总共多少天', '寒假有多长？']) {
    assert.equal(isCampusQuestion(q), true, q)
    assert.match(ask(q, clock).text, /33\s*天/, q)
  }
  const countdown = '今天离寒假还有几天'
  assert.match(ask(countdown, new Date('2027-01-23T15:59:59Z')).text, /还有\s*2\s*天/)
  assert.match(ask(countdown, new Date('2027-01-23T16:00:00Z')).text, /还有\s*1\s*天/)
  assert.match(ask('寒假还剩几天', new Date('2027-02-25T16:00:00Z')).text, /含今天.*1\s*天/)
  assert.match(ask('寒假还剩几天', new Date('2027-02-26T16:00:00Z')).text, /已结束/)
  const start = '寒假几号结束'
  const reply = ask('那27号还算吗', clock, followUpContext(start, ask(start, clock)))
  assert.match(reply.text, /几月|月份/)
  assert.deepEqual(reply.sources, [])
})

test('调休核对不采信矛盾或残缺的日期，保留跨周的日期方向', () => {
  for (const q of ['10月17日周二按几号的课表', '2月30号要补课吗', '9月31号要补课吗', '24号我补哪天的课？', '国庆放假的课什么时候补？']) {
    const result = ask(q, clock)
    assert.match(result.text, /日期|星期|几月|月份|月日/, q)
    assert.deepEqual(result.sources, [], q)
  }
  assert.match(ask('2026年十月十七星期六补课吗？', clock).text, /10月17日.*09-28/)
  assert.match(ask('九月二十五的课提前到几号上？', clock).text, /9月20日.*09-25/)
  const start = '10月31日按哪一天的课表'
  const context = followUpContext(start, ask(start, clock))
  assert.match(ask('往前两周的周六呢', clock, context).text, /10月17日.*09-28/)
  assert.match(ask('上一周的周六呢', clock, context).text, /10月24日.*09-29/)
  assert.match(ask('那天我在哪个教室上课？', clock, context).text, /不能确认.*教室/)
})

test('多日事件带日期的出处落在当天，下一条返校安排保留自己的日期', async () => {
  for (const [q, day] of [
    ['1月25号在寒假里吗', '2027-01-25'],
    ['2月14日还在寒假吗', '2027-02-14'],
    ['二月二十六号算寒假吗', '2027-02-26'],
    ['1月17号考试周我英语确定是下午第一场吗', '2027-01-17'],
    ['集中考试几号结束', '2027-01-24'],
  ]) {
    const source = ask(q, clock).sources[0]
    assert.equal(source.calendarDate, day, q)
    const route = { url: `/pages/calendar/index?date=${day}` }
    assert.deepEqual(searchResultDestination(source), route)
    assert.deepEqual(await recheckAssistantSource(source, () => true), route)
  }
  const last = ask('10月7号是假期最后一天还是恢复上课了', clock)
  assert.deepEqual(last.sources.map(source => searchResultDestination(source).url), [
    '/pages/calendar/index?date=2026-10-07',
    '/pages/calendar/index?eventId=return-to-class-2026',
  ])
  const returned = ask('10月8号是国庆假期吗，还是已经恢复上课？', clock)
  assert.equal(searchResultDestination(returned.sources[0]).url, '/pages/calendar/index?eventId=return-to-class-2026')
  assert.equal(returned.sources[1].calendarDate, undefined)
  const gap = ask('考试周结束与寒假开始相隔几个整天', clock)
  assert.deepEqual(gap.sources.map(source => searchResultDestination(source).url), [
    '/pages/calendar/index?date=2027-01-24',
    '/pages/calendar/index?eventId=winter-vacation-2027',
  ])
})

test('只在日期真实且仍属于该事件时使用按日入口，普通过期行为和非校历搜索不受影响', async () => {
  const result = ask('寒假放几天', clock)
  const card = result.sources[0]
  assert.equal(card.calendarDate, undefined)
  assert.deepEqual(searchResultDestination(card), { url: '/pages/calendar/index?eventId=winter-vacation-2027' })
  const outside = ask('2月27日还是寒假吗', clock)
  assert.equal(outside.sources[0].calendarDate, undefined)
  assert.equal(searchResultDestination(outside.sources[0]).url, '/pages/calendar/index?eventId=winter-vacation-2027')
  const holiday = ask('国庆调休共几天', clock).sources[0]
  for (const stale of [
    { ...card, sourceId: 'missing', calendarDate: '2027-02-20' },
    { ...card, calendarDate: '2027-02-27' },
    { ...card, calendarDate: '2027-01-24' },
    { ...holiday, calendarDate: '2026-09-31' },
    { ...holiday, calendarDate: '2026-10-07&date=2026-10-08' },
    { ...holiday, calendarDate: '' },
  ]) {
    assert.equal(searchResultDestination(stale), undefined)
    assert.deepEqual(await recheckAssistantSource(stale, () => true), {})
  }
  const ordinary = { type: 'campus-service', sourceId: 'local-demo', calendarDate: '2027-02-14' }
  assert.deepEqual(searchResultDestination(ordinary), { url: '/pages/services/detail?id=local-demo' })
})

test('两位年只对应已收录年份，开学典礼和授课起点分别有出处', () => {
  const first = ask('26年秋开学典礼和正式上课是同一天吗', clock)
  assert.match(first.text, /典礼.*9月13日.*上课.*9月14日/)
  assert.deepEqual(first.sources.map(row => row.sourceId), ['opening-ceremony-2026', 'term-start-2026-fall'])
  assert.match(ask('２６年九月二十九日的课换到哪天上', clock).text, /10月24日.*09-29/)
  const winter = ask('27年寒假最后一天几号', clock)
  assert.match(winter.text, /2月26日/)
  assert.equal(winter.sources[0].calendarDate, '2027-02-26')
  for (const q of ['28年寒假放到几号', '26年寒假是什么时候', '1926年秋开学典礼什么时候', '27年9月29日的课挪到哪天补'])
    assert.deepEqual(ask(q, clock).sources, [], q)
})

test('学期起始年和自然年分开核对，集中考试跨年不代表某一科的排考时间', () => {
  for (const q of ['2026年秋这学期集中考试从哪天到哪天', '26年秋季学期考试周从几号开始', '2026-2027学年第一学期期末考试是什么时候', '今年秋季学期的考试周是几号']) {
    const result = ask(q, clock)
    assert.match(result.text, /2027年1月11日.*1月24日/, q)
    assert.match(result.text, /未列出.*个人/, q)
    assert.equal(result.sources[0].sourceId, 'final-exams-2026-fall')
  }
  for (const q of ['2026年1月17号还是考试周吗', '27年秋学期集中考试在几月', '2027年春季学期考试周几号开始', '第二学期集中考试是哪几天', '2026-2028学年第一学期考试周几号开始', '明年秋季学期期末考试几号开始'])
    assert.deepEqual(ask(q, clock).sources, [], q)
})

test('换到相邻周六要校验更正的日号，继续追问个人教室不猜地点', () => {
  const first = '十月十七号学校补哪天的课'
  const prior = followUpContext(first, ask(first, clock))
  const correction = '我记岔了，是后一个周六，24号那个'
  assert.equal(isCampusQuestion(correction, prior), true)
  const reply = ask(correction, clock, prior)
  assert.match(reply.text, /10月24日.*09-29/)
  assert.equal(reply.sources[0].sourceId, 'makeup-2026-10-24')
  const next = followUpContext(correction, reply)
  assert.match(ask('那天第一节我在哪间教室上', clock, next).text, /10月24日.*不能确认.*教室.*课表/)
  assert.match(ask('前一个周六，17号呢', clock, next).text, /10月17日.*09-28/)
  for (const q of ['后一个周六，31号呢', '后一个周五，24号呢', '前一个周六，10号还是24号', '下一个周六图书馆开门吗'])
    assert.deepEqual(ask(q, clock, prior).sources, [], q)
})

test('北京时间过零点重新判断集中考试周与寒假，校历不承诺个人考试', () => {
  const before = new Date('2027-01-24T15:59:59Z')
  const after = new Date('2027-01-24T16:00:00Z')
  const q = '今天还算集中考试周吗'
  const old = ask(q, before)
  assert.match(old.text, /1月24日.*集中考试/)
  assert.equal(old.sources[0].calendarDate, '2027-01-24')
  const previous = followUpContext(q, old)
  const outside = ask(q, after, previous)
  assert.match(outside.text, /1月25日.*不在.*集中考试/)
  assert.equal(outside.sources[0].calendarDate, undefined)
  const holiday = '那现在开始放寒假了吧'
  assert.equal(isCampusQuestion(holiday, previous), true)
  assert.match(ask(holiday, before, previous).text, /1月24日.*不在.*寒假/)
  assert.match(ask(holiday, after, previous).text, /1月25日.*第一天/)
})

test('元旦仅标注节日，寒假返校时限和校历未列活动需另核实', () => {
  const holiday = '2027元旦已经确定不用上原来的课了吧'
  assert.equal(isCampusQuestion(holiday), true)
  assert.match(ask(holiday, clock).text, /元旦.*停课.{0,20}待.*通知/)
  const back = ask('27年寒假过后第二学期要求几点前回宿舍报到', clock)
  assert.match(back.text, /未|不能确认/)
  assert.match(back.text, /报到|返校/)
  assert.match(back.text, /通知/)
  assert.doesNotMatch(back.text, /新生报到|9月11日/)
  const absent = ask('校历里的新生军训开营是哪天', clock)
  assert.match(absent.text, /校历.{0,10}(?:未|不能确认).*通知/)
  assert.deepEqual(absent.sources, [])
})

test('问校历具体时刻不猜课铃，点日期看课保留操作指引', () => {
  const q = '开学典礼那天就开始上课吗'
  assert.match(ask(q, clock).text, /9月13日.*9月14日/)
  assert.match(ask('26年9月14日是开学典礼还是正式上课？', clock).text, /9月13日.*9月14日/)
  assert.match(ask('学校开学典礼几点开始', clock).text, /9月13日.{0,15}(?:未|不能确认).*通知/)
  assert.match(ask('十月十七号上原来哪天的课？', clock).text, /10月17日.*09-28/)
  assert.match(ask('从校历点哪天能看上课安排', clock).text, /当天课表/)
  const next = '国庆后第一个周六按哪天上课'
  const last = ask('那十月最后一个周六按哪天上课', clock, followUpContext(next, ask(next, clock)))
  assert.match(last.text, /10月31日.*09-30/)
})

test('教学周总数取自开课校历，保留考试周和自然年的界限', () => {
  for (const q of ['26年秋季学期算多少个教学周', '第一学期一共有几个教学周啊', '校历上的教学周数是多少']) {
    assert.equal(isCampusQuestion(q), true, q)
    const result = ask(q, clock)
    assert.match(result.text, /19\s*周.*18.*19.*集中考试/, q)
    assert.equal(result.sources[0]?.sourceId, 'term-start-2026-fall')
  }
  for (const q of ['27年秋季学期多少个教学周', '2027年春季学期有几个教学周', '新建学期教学周数填多少', '本机课表在哪设置教学周数', '这个学期实习有几个教学周', '这学期还剩几个教学周']) {
    assert.deepEqual(ask(q, clock).sources, [], q)
  }
})

test('核对集中考试周停课的出处，不能把课表补充规则说成校历原文', () => {
  for (const q of ['教学日历原文写了考试周停正常课吗', '26年秋季集中考试停普通课是课表规则还是学校原文？']) {
    assert.equal(isCampusQuestion(q), true, q)
    const result = ask(q, clock)
    assert.match(result.text, /集中考试.*正常课程停课.*课表.*补充规则.*不属于校历原文/, q)
    assert.equal(result.sources[0]?.sourceId, 'final-exams-2026-fall')
  }
  assert.deepEqual(ask('考试周我室友的考场在哪', clock).sources, [])
})

test('追问结束日和恢复上课分别指向放假通知的两项，不能套用到其他假期', () => {
  const first = '中秋国庆假期从几号开始'
  const holiday = followUpContext(first, ask(first, clock))
  for (const end of ['到几号结束', '那到哪一天', '放到什么时候']) {
    assert.equal(isCampusQuestion(end, holiday), true, end)
    const second = ask(end, clock, holiday)
    assert.match(second.text, /10月7日/, end)
    assert.equal(second.sources[0]?.calendarDate, '2026-10-07')
    const context = followUpContext(end, second)
    for (const q of ['那恢复上课是哪天', '恢复正常教学是几号']) {
      assert.equal(isCampusQuestion(q, context), true, q)
      const back = ask(q, clock, context)
      assert.match(back.text, /10月8日.*恢复/, q)
      assert.equal(back.sources[0]?.sourceId, 'return-to-class-2026')
    }
  }
  assert.equal(ask('新生报到几号开始', clock).sources[0].calendarDate, undefined)
  const winter = '寒假到几号结束'
  const back = ask('那恢复上课是哪一天', clock, followUpContext(winter, ask(winter, clock)))
  assert.match(back.text, /不能确认.*上课日期/)
  assert.doesNotMatch(back.text, /10月8日/)
  for (const q of ['那图书馆到几号结束闭馆', '那我室友哪天恢复上课', '我想问27年国庆的恢复上课日期'])
    assert.deepEqual(ask(q, clock, holiday).sources, [], q)
})

test('月份和日号分开也能查调休，改口沿用实际补课月，明示月日优先', () => {
  const first = '26年十月周六要补课，十七号补的是哪一天？'
  const result = ask(first, clock)
  assert.match(result.text, /10月17日.*09-28.*星期一/)
  const prior = followUpContext(first, result)
  for (const q of ['我刚看错了，我要找31号那次', '记错了，是二十四号那天', '我问9月20号那次']) {
    const expected = q.includes('31') ? /10月31日.*09-30/ : q.includes('9月') ? /9月20日.*09-25/ : /10月24日.*09-29/
    assert.equal(isCampusQuestion(q, prior), true, q)
    assert.match(ask(q, clock, prior).text, expected, q)
  }
  const september = '九月那次周日补课，20号补哪天的课'
  const next = followUpContext(september, ask(september, clock, prior))
  assert.deepEqual(next.sourceIds, ['makeup-2026-09-20'])
  assert.match(ask('看错了，我想查24号', clock, next).text, /9月24日.*未列/)
  assert.match(ask('看错了，我想查31号', clock, next).text, /日期.*无效/)
  assert.match(ask('那24号呢', clock, prior).text, /10月24日.*09-29/)
})

test('多个月份、矛盾的星期和无关事务不继承调休日期', () => {
  const q = '10月17号周六按哪天的课表'
  const context = followUpContext(q, ask(q, clock))
  for (const other of ['十月周六补课，17号还是24号', '九月或十月的补课，24号补哪天', '十月周日补课，24号按哪天', '27年10月那几次补课，17号补哪天', '我刚看错了，我要找31号那次签到', '那24号的图书馆呢', '那31号的签到呢', '补习班考试周停正常课吗', '我室友31号那天的课表呢'])
    assert.deepEqual(ask(other, clock, context).sources, [], other)
  const correction = '我刚看错了，我要找31号那次'
  assert.deepEqual(ask(correction, clock).sources, [])
  const winter = '寒假放到几号'
  assert.deepEqual(ask(correction, clock, followUpContext(winter, ask(winter, clock))).sources, [])
})

test('改口只给日号时沿用所问的一侧，连续纠正原课日期也不跳到补课月', () => {
  const original = '9月29号的课调整到哪天补'
  const start = followUpContext(original, ask(original, clock))
  assert.deepEqual(start.sourceIds, ['makeup-2026-10-24'])
  const correction = '我想问30号那次'
  const fixed = ask(correction, clock, start)
  assert.match(fixed.text, /10月31日.*09-30/)
  assert.match(ask('那28号呢', clock, followUpContext(correction, fixed)).text, /10月17日.*09-28/)
  assert.match(ask('那24号呢', clock, start).text, /9月24日.*未列/)
  assert.match(ask('我想查10月17号那次', clock, start).text, /10月17日.*09-28/)
  const actual = '10月24号补哪天的课'
  assert.match(ask(correction, clock, followUpContext(actual, ask(actual, clock))).text, /10月30日.*未列/)
  const september = '9月25日的课提前到哪天上'
  assert.match(ask('我问29号那次', clock, followUpContext(september, ask(september, clock))).text, /10月24日.*09-29/)
})

test('报到只是背景时优先打开开学典礼，分别查两天时仍有两个来源', () => {
  for (const q of ['报到完还要去开学典礼，典礼定在几号', '新生报到结束后，开学典礼什么时候举行？', '报到以后开学典礼几点开始']) {
    const result = ask(q, clock)
    assert.equal(result.sources[0].sourceId, 'opening-ceremony-2026', q)
    assert.match(result.text, /开学典礼.*9月13日/)
    assert.doesNotMatch(result.text, /报到.*9月11日/)
    if (q.includes('几点'))
      assert.match(result.text, /未列.*时刻/)
  }
  const both = ask('新生报到完还有开学典礼，两项分别几号？', clock)
  assert.deepEqual(both.sources.map(row => row.sourceId), ['freshman-registration-2026', 'opening-ceremony-2026'])
  assert.deepEqual(ask('27级新生报到后开学典礼几号', clock).sources, [])
})

test('核对报到和典礼的日期分别给出两条校历，不套用到别的年级或学年', () => {
  for (const q of ['26级报到是九月十三那天吗，还是开学典礼？', '开学典礼和2026级报到分别几号？']) {
    const result = ask(q, clock)
    assert.match(result.text, /新生报到.*9月11日.*9月12日.*典礼.*9月13日/)
    assert.deepEqual(result.sources.map(row => row.sourceId), ['freshman-registration-2026', 'opening-ceremony-2026'])
  }
  for (const q of ['27级报到和开学典礼同一天吗', '2024年报到和开学典礼分别几号', '新生报到和典礼要带哪些材料'])
    assert.deepEqual(ask(q, clock).sources, [], q)
  assert.match(ask('26级报到和开学典礼分别几点', clock).text, /未列.*时刻/)
})

test('期末按周提问只给集中考试区间，校历不能决定个人或单科考期', () => {
  for (const q of ['期末我到底是第十八周考还是第十九周考？现在只看得到校历那一条。', '期末高数第几周考啊']) {
    const result = ask(q, clock)
    assert.match(result.text, /18.*19.*1月11日.*1月24日.*未列出.*单科.*个人.*通知/)
    assert.equal(result.sources[0]?.sourceId, 'final-exams-2026-fall')
    assert.equal(isCampusQuestion(q), true, q)
  }
  for (const q of ['下学期期末我第几周考', '我室友期末第几周考', '期末第几周考英语四级', '期末第几周考勤结束', '期末考勤是哪几周'])
    assert.deepEqual(ask(q, clock).sources, [], q)
})

test('正式开课和完整教学周数可换序问，不能把个人首课或经过周数当学期总长', () => {
  const q = '校历这学期从哪天正式上第一节课算起的呀，我只记得九月'
  const start = ask(q, clock)
  assert.match(start.text, /正式上课.*9月14日/)
  const next = ask('到现在一共排了多少周？我指整个学期', clock, followUpContext(q, start))
  assert.match(next.text, /教学运行共\s*19\s*周/)
  assert.equal(next.sources[0]?.sourceId, 'term-start-2026-fall')
  assert.match(ask('这学期正式开课是哪天', clock).text, /9月14日/)
  const holiday = '国庆几号结束'
  const total = ask('一共排了几个教学周？我问的是整个学期', clock, followUpContext(holiday, ask(holiday, clock)))
  assert.equal(total.sources[0]?.sourceId, 'term-start-2026-fall')
  for (const other of ['我这学期第一节课在哪天', '这学期已经上了几周课', '我这门课上几个教学周', '这学期到现在过了多少周', '本学期到现在多少周'])
    assert.deepEqual(ask(other, clock).sources, [], other)
})

test('跨月调休仅在提到紧邻假期的返校日时核对补课，保留明确月日和原课方向', () => {
  const q = '国庆假期几号结束'
  const prior = followUpContext(q, ask(q, clock))
  for (const follow of ['八号要补哪个星期的？', '那8号要补课吗', '10月8日按哪天的课？']) {
    const result = ask(follow, clock, prior)
    assert.match(result.text, /10月8日.*恢复正常教学.*未列.*补课/, follow)
    assert.deepEqual(result.sources.map(row => row.sourceId), ['return-to-class-2026'])
  }
  assert.match(ask('10月10日要补哪个星期的', clock).text, /10月10日.*10-02.*星期五/)
  assert.match(ask('八号要补哪个星期的？', clock).text, /几月|月日/)
  assert.match(ask('那九号按哪天的课', clock, prior).text, /几月|月份/)
  for (const other of ['9月8号补哪天的课', '2027年10月8日补课吗', '10月8号的课挪到哪天补', '10月8号周六补哪天课', '8号图书馆开门吗'])
    assert.deepEqual(ask(other, clock, prior).sources, [], other)
})

test('新生按入学学期问集中考试时核对同一份校历，不把年级当作考试年份或个人考期', () => {
  for (const q of ['2026级入学第一学期，集中考试是第几周到第几周？', '26级第一学期的考试周从几号开始', '26级大一上学期考试周是几号', '2026级入学第一个学期的期末考试是哪几周', '26级入学第1学期高数期末考试是第几周']) {
    const result = ask(q, clock)
    assert.match(result.text, /18.*19.*2027年1月11日.*1月24日.*未列出.*单科.*个人/, q)
    assert.equal(result.sources[0]?.sourceId, 'final-exams-2026-fall')
    assert.equal(isCampusQuestion(q), true, q)
  }
  for (const q of ['2025级入学第一学期期末考试几号', '2027级第1学期考试周是几月', '26级入学第二学期集中考试哪几周', '25级大一上学期集中考试是第几周', '大一上学期考试周是哪几号', '26级第一学期2026年1月份集中考试是哪天', '26级第一学期我的考场在哪', '2026级和2027级入学第一学期考试周分别是几号', '26级大二第一学期的集中考试是第几周'])
    assert.ok(!ask(q, clock).sources.some(row => row.type === 'calendar-event'), q)
})

test('跨月长假结束后问返校日可省略假期名，换问其他服务和寒假不借用返校日', () => {
  const first = '翻以前校历，2026年中秋国庆合起来放了几天？'
  const prior = followUpContext(first, ask(first, clock))
  for (const q of ['完了以后哪天正式回来上课的？', '结束后几号返校？', '放完假以后哪天恢复上课？']) {
    assert.ok(isCampusQuestion(q, prior), q)
    const answer = ask(q, clock, prior)
    assert.equal(answer.sources[0]?.sourceId, 'return-to-class-2026', q)
    assert.match(answer.text, /10月8日/)
  }
  for (const q of ['结束后几号图书馆开门', '寒假结束后几号返校', '结束后几号期末考试', '结束后几号恢复报名'])
    assert.ok(!ask(q, clock, prior).sources.some(s => s.sourceId === 'return-to-class-2026'), q)
  assert.ok(!ask('结束后几号返校？', clock).sources.some(s => s.sourceId === 'return-to-class-2026'))
})

test('改换课程不追问补课日期，换到哪天上课仍能反查', () => {
  const first = '高数有考前突击视频吗'
  const prior = followUpContext(first, ask(first, clock))
  for (const q of ['换到会计原理也有类似的课吗？', '改到微积分有什么课能学'])
    assert.doesNotMatch(ask(q, clock, prior).text, /原来那节课|补课日/, q)
  assert.match(ask('九月二十九日的课改到什么时候上？', clock).text, /10月24日.*09-29/)
  assert.match(ask('这周原来的课换到哪天上？', clock).text, /几月几号/)
})
