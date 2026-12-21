/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { default: fixture } = await import('./fixtures/academic-availability-first-batch.json', { with: { type: 'json' } })
const { approvedSnapshot, coverageIssue, officialRoomRows } = await import('../src/utils/availability-public.ts')
const { publicGroupSlots } = await import('../src/pages/availability/slots.ts')
const { academicSettings } = await import('../src/utils/academic-timetable.ts')
const { localDate, scheduleForDate } = await import('../src/utils/timetable.ts')
const now = Date.parse('2026-12-03T09:30:00+08:00')
const start = '14:00'
const end = '15:00'
const selected = ['fixture-group-a', 'fixture-group-b']
const dates = ['2026-12-03', '2026-12-10', '2026-12-17']
const range = date => ({ date, through: date, start, end, duration: 60 })

test('同一星期三次按民用日期读取，临时考试只阻挡当周，覆盖缺口不给建议', () => {
  const published = approvedSnapshot(fixture)
  assert.ok(published)
  assert.ok(dates.every(date => localDate(date).getDay() === 4))
  const results = dates.map((date) => {
    const room = officialRoomRows(published, date, start, end, now)[0]
    const groups = publicGroupSlots(published, range(date), selected, now)
    return { state: room.state, detail: room.reason, suggestions: groups.candidates.length, uncovered: groups.uncoveredDates }
  })
  assert.deepEqual(results.map(r => r.state), ['clear', 'busy', 'unknown'])
  assert.deepEqual(results.map(r => r.suggestions), [1, 0, 0])
  assert.match(results[1].detail, /考试/)
  assert.match(results[2].detail, /覆盖待确认/)
  assert.deepEqual(results[2].uncovered, [dates[2]])
  assert.equal(coverageIssue(published, '2026-12-18', now), '')
})

test('班组建议、学校封场、开放自习和过期各自独立', () => {
  const published = approvedSnapshot(fixture)
  const makeUp = '2026-10-10'
  const closure = '2026-12-18'
  assert.equal(scheduleForDate(localDate(makeUp), academicSettings).kind, 'makeup')
  assert.equal(officialRoomRows(published, makeUp, start, end, now)[0].state, 'busy')
  assert.equal(publicGroupSlots(published, range(makeUp), selected, now).candidates.length, 0)
  assert.equal(officialRoomRows(published, closure, start, end, now)[0].state, 'closed')
  assert.equal(publicGroupSlots(published, range(closure), selected, now).candidates.length, 1)
  assert.equal(officialRoomRows(published, dates[0], start, end, now)[0].selfStudy, true)
  assert.equal(officialRoomRows(published, dates[0], start, end, now)[1].state, 'unknown')
  const expired = Date.parse(published.validUntil)
  assert.match(officialRoomRows(published, dates[0], start, end, expired)[0].reason, /过期/)
  assert.equal(publicGroupSlots(published, range(dates[0]), selected, expired).candidates.length, 0)
})

test('日期清单拒绝重复和越界，旧版连续快照仍可读取', () => {
  assert.equal(approvedSnapshot({ ...fixture, coveredDates: [dates[0], dates[0]] }), undefined)
  assert.equal(approvedSnapshot({ ...fixture, coveredDates: ['2026-12-30'] }), undefined)
  const { coveredDates: _covered, rooms, ...metadata } = fixture
  const legacy = { ...metadata, rooms: rooms.map(({ completeDates: _complete, ...room }) => room) }
  const previous = approvedSnapshot(legacy)
  assert.ok(previous)
  assert.equal(coverageIssue(previous, dates[2], now), '')
  assert.equal(officialRoomRows(previous, dates[0], start, end, now)[0].state, 'unknown')
  assert.equal(officialRoomRows(previous, dates[1], start, end, now)[0].state, 'busy')
  assert.equal(approvedSnapshot({ ...legacy, coveredDates: [] }), undefined)
  const noDates = approvedSnapshot({ ...legacy, coveredDates: [], rooms: [], groups: [] })
  assert.ok(noDates)
  assert.equal(coverageIssue(noDates, dates[2], now), '该日期的资料覆盖待确认')
})
