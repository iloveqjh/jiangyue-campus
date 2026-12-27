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
