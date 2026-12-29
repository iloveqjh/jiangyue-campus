import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { readingRequest } = await import('../src/pages/assistant/cloud-reading.ts')
const now = new Date('2026-11-28T10:00:00+08:00')
function service(id, applicableTo, text, name = '拾光服务点') {
  return {
    id,
    applicableTo,
    revision: 1,
    state: 'published',
    kind: 'service',
    content: { name, category: 'living', dataStatus: 'verified', summary: '地点说明', sections: [{ title: '地点说明', text }] },
  }
}
const east = service('east', '东区', '位于青石楼 101 室，西区师生可预约。')
const west = service('west', '西区', '位于望月楼 307 室。')
const other = service('another', '西校区', '位于新楼 201 室。')
const question = '拾光服务点在哪？'
const ask = createCampusTurnAnswerer([east, west])
const choices = followUpContext(question, ask(question, now))
const ids = answer => answer.sources.map(row => row.sourceId).sort()

test('JY-18 只有对侧资料时，首问、追问和撤回不产生错区地址或链接', () => {
  for (const changes of [[], [{ ...west, state: 'withdrawn' }]]) {
    const read = createCampusTurnAnswerer([east, ...changes])
    for (const q of ['拾光服务点西区在哪？', '西校区的拾光服务点在哪', '拾光服务点西校区在哪儿', '西区那个呢？']) {
      for (const previous of [undefined, choices]) {
        const answer = read(q, now, previous)
        assert.deepEqual(ids(answer), [], q)
        assert.doesNotMatch(answer.text, /青石楼|望月楼/, q)
        assert.match(answer.text, /没有|核对|确认|哪个地点/, q)
      }
    }
  }
  const wrong = ask('拾光服务点南区在哪？', now)
  const corrected = ask('换成西区呢？', now, followUpContext('拾光服务点南区在哪？', wrong))
  assert.deepEqual(ids(corrected), ['west'])
  assert.match(corrected.text, /307/)
  assert.equal(ask('东区和西区的拾光服务点在哪？', now).sources.length, 0)
})

test('JY-01 选校区继承原问题并保留地址、出处和继续追问的能力', () => {
  for (const q of ['西区', '西校区', '西 区那个呢？', '那西区呢', '西区那家', '我指的是西区那个', '西区那一个呀？', '东区那个呢？']) {
    const picked = ask(q, now, choices)
    assert.equal(isCampusQuestion(q, choices), true, q)
    assert.deepEqual(ids(picked), [q.includes('东') ? 'east' : 'west'], q)
    assert.match(picked.text, q.includes('东') ? /青石楼 101/ : /望月楼 307/, q)
    assert.equal(readingRequest(q, picked.sources, [east, west]), undefined, q)
  }
  const westAnswer = ask('西区那个呢？', now, choices)
  const correction = ask('东区呢？', now, followUpContext('西区那个呢？', westAnswer))
  assert.match(correction.text, /青石楼 101/)
  assert.deepEqual(ids(correction), ['east'])
  assert.deepEqual(ids(ask('西区', now)), [])
  assert.equal(isCampusQuestion('西区'), false)
  assert.deepEqual(ids(ask('拾光服务点西校区在哪？', now)), ['west'])
})

test('原候选失效后说明应重新查询，同一校区新增同名地点不代替旧选择', () => {
  const next = createCampusTurnAnswerer([east, { ...west, state: 'withdrawn' }, other])
  const stale = next('西区那个', now, choices)
  assert.deepEqual(ids(stale), [])
  assert.match(stale.text, /上次.*西校区.*重新/)
  assert.doesNotMatch(stale.text, /青石楼|望月楼|新楼/)
  assert.deepEqual(ids(next('西校区的拾光服务点在哪？', now)), ['another'])
})

test('资料没有登记办事时间、证件材料或打印店位置时，说清需要核对的事', () => {
  for (const [q, evidence] of [
    ['这学年奖学金申请截止到几月几号？', /奖学金.*截止.*通知/],
    ['助学金什么时候截止申请', /助学金.*截止.*通知/],
    ['补办学生证要带哪些材料', /学生证.*材料.*通知/],
    ['学校有没有校园卡挂失说明', /校园卡.*挂失.*通知/],
    ['我在恩平校区想打印几页作业，校内打印店具体在几楼？', /恩平校区.*打印.*位置/],
  ]) {
    const absent = ask(q, now)
    assert.deepEqual(ids(absent), [])
    assert.match(absent.text, evidence, q)
    assert.doesNotMatch(absent.text, /\d+月|\d+楼/)
  }
  const printer = service('copy-shop', '西校区', '位于拾光楼 2 楼。', '打印店')
  const result = createCampusTurnAnswerer([printer])('西校区的打印店在哪？', now)
  assert.deepEqual(ids(result), [printer.id])
  assert.match(result.text, /拾光楼/)
  const paper = createCampusTurnAnswerer([printer])('西校区打印店可以打印 A3 吗？', now)
  assert.deepEqual(ids(paper), [printer.id])
  assert.match(paper.text, /没有写明|无法确认|未注明/)
})

test('JY-19 旧选择仅取原先有效候选，新问题仍可查询后来发布的地点', () => {
  const updated = createCampusTurnAnswerer([east, west, other])
  assert.deepEqual(ids(updated('西区那个呢？', now, choices)), ['west'])
  assert.deepEqual(ids(updated('西校区呢', now, choices)), ['west'])
  const again = followUpContext(question, updated(question, now))
  assert.deepEqual(ids(updated('西区', now, again)), ['another', 'west'])
  assert.deepEqual(ids(updated('西区的拾光服务点在哪？', now, choices)), ['another', 'west'])
  assert.deepEqual(ids(createCampusTurnAnswerer([east, other])('西区', now, choices)), [])
  const choice = '我说西区那边'
  assert.equal(isCampusQuestion(choice, choices), true)
  const selected = updated(choice, now, choices)
  assert.deepEqual(ids(selected), ['west'])
  assert.deepEqual(ids(updated('换成东区呢', now, followUpContext(choice, selected))), ['east'])
  assert.deepEqual(ids(createCampusTurnAnswerer([east, other])(choice, now, choices)), [])
  assert.deepEqual(ids(updated('不是西区', now, choices)), [])
})

test('JY-18 校区取适用范围，不把地名尾字、服务说明、普通分区当成独立校区', () => {
  const original = service('yuan', '河东校区', '位于合成楼三层。')
  const read = createCampusTurnAnswerer([original, east])
  assert.deepEqual(ids(read('河东校区的拾光服务点在哪？', now)), ['yuan'])
  assert.deepEqual(ids(read('东区的拾光服务点在哪？', now)), ['east'])
  for (const topic of ['校园社区', '图书馆自习区', '空中区域']) {
    const answer = createCampusTurnAnswerer([service('topic', '全校', '位于青石楼三层。', topic)])(`${topic}在哪？`, now)
    assert.equal(answer.campusContext, undefined, topic)
  }
})

test('JY-20 位置和标题不能证明有设备或外借服务，负面说明与别名也保留', () => {
  for (const [body, q, expected] of [
    ['位于合成楼一层。', '青灯书角能借充电宝吗？', /没有|未说明|无法确认/],
    ['位于合成楼一层。', '青灯书角能借耳机吗？', /没有|未说明|无法确认/],
    ['位于合成楼一层。', '青灯书角有储物柜吗？', /没有|未说明|无法确认/],
    ['请勿将充电宝带进阅览区。', '青灯书角能借充电宝吗？', /没有|未说明|无法确认/],
    ['可在前台借用移动电源，须当天归还。', '青灯书角能借充电宝吗？', /当天归还/],
    ['不提供充电宝外借。', '青灯书角能借充电宝吗？', /不提供/],
    ['位于合成楼一层。', '青灯书角在哪？', /合成楼一层/],
  ]) {
    const read = createCampusTurnAnswerer([service('lamp', '西区', body, '青灯书角')])
    const answer = read(q, now)
    assert.deepEqual(ids(answer), ['lamp'], q)
    assert.match(answer.text, expected, body)
  }
})
