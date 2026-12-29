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
