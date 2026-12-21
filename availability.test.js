'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { findCommonTime } = require('./availability.js')

const search = { start: '13:00', end: '17:00', duration: 60 }
const people = [[['12:30', '13:10']], [['14:10', '14:40']], []]
const span = (start, end) => ({ start, end })
const empty = { state: 'ready', windows: [] }
const unknown = { state: 'unknown', windows: [] }

test('a meeting can start at 13:10 and finish the minute the next class begins', () => {
  assert.deepEqual(findCommonTime(search, people), {
    state: 'ready',
    windows: [
      { ...span('13:10', '14:10'), options: [span('13:10', '14:10')] },
      { ...span('14:40', '17:00'), options: [
        span('14:40', '15:40'), span('15:00', '16:00'),
        span('15:30', '16:30'), span('16:00', '17:00'),
      ] },
    ],
  })
})

test('a missing schedule and a confirmed free schedule mean different things', () => {
  assert.deepEqual(findCommonTime(search, []), unknown)
  assert.deepEqual(findCommonTime(search, [[], null]), unknown)
  assert.deepEqual(findCommonTime(search, [[['13:00', '17:00']], null]), unknown)
  assert.deepEqual(findCommonTime(search, [[['13:00', '17:00']], []]), empty)
  assert.equal(findCommonTime(search, [[]]).windows[0].options.length, 7)
})

test('clip outside classes, ignore exact boundaries and keep the final minute', () => {
  const late = { start: '23:58', end: '24:00', duration: 1 }
  const result = findCommonTime(late, [[['20:00', '23:58'], ['23:57', '23:59']]])
  assert.deepEqual(result.windows, [{ ...span('23:59', '24:00'), options: [span('23:59', '24:00')] }])
  assert.deepEqual(findCommonTime(search, [[['12:00', '13:00'], ['17:00', '19:00']]]),
    findCommonTime(search, [[]]))
  assert.deepEqual(findCommonTime(search, [[['12:00', '18:00']]]), empty)
})

test('overlap, order, duplicates and touching classes do not change the union', () => {
  const data = [[['14:00', '15:00'], ['14:30', '15:30'], ['14:00', '15:00']],
    [['13:30', '14:00'], ['13:45', '13:55'], ['15:30', '16:00']]]
  const original = JSON.stringify(data)
  const result = findCommonTime(search, data)
  assert.deepEqual(result.windows, [{ ...span('16:00', '17:00'), options: [span('16:00', '17:00')] }])
  assert.equal(JSON.stringify(data), original)
  assert.deepEqual(findCommonTime(search, data.slice().reverse()), result)
})

test('grid starts at the requested minute and never duplicates an aligned opening', () => {
  const range = { start: '09:07', end: '11:07', duration: 30 }
  const [window] = findCommonTime(range, [[['09:00', '09:37']]]).windows
  assert.deepEqual(window.options.map(x => x.start), ['09:37', '10:07', '10:37'])
  assert.deepEqual(findCommonTime({ ...range, duration: 121 }, [[]]), empty)
})

test('one minute too short is not a match, including across multiple people', () => {
  const result = findCommonTime(search, [[['13:00', '14:00']], [['14:59', '17:45']]])
  assert.deepEqual(result, empty)
  const day = { start: '00:00', end: '24:00', duration: 1440 }
  assert.deepEqual(findCommonTime(day, [[]]).windows[0].options, [span('00:00', '24:00')])
})

test('invalid data is rejected even when another person has no data', () => {
  for (const value of ['7:00', '08:60', '24:01', '14:5', '10:00 ', 1234, null]) {
    assert.throws(() => findCommonTime({ ...search, start: value }, [[]]), TypeError)
  }
  for (const duration of [0, -1, 1.5, '60', 1441, NaN, Infinity]) {
    assert.throws(() => findCommonTime({ ...search, duration }, [[]]), RangeError)
  }
  for (const value of [null, {}, [undefined], new Array(1), [null, [['12:00']]],
    [[['23:00', '01:00']]], [[['08:00', '08:00']]], [[['17:00', 'bad']]]]) {
    assert.throws(() => findCommonTime(search, value))
  }
  assert.throws(() => findCommonTime({ ...search, start: '17:00' }, [[]]), RangeError)
})

// A slow independent reference: inspect each minute against every original class.
// It uses neither boundary counts nor the core's candidate generation loop.
const clock = t => String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0')

function reference(first, last, duration, busy) {
  const free = t => !busy.some(([a, b]) => a <= t && t < b)
  const windows = []
  for (let t = first; t < last;) {
    if (!free(t)) { t++; continue }
    const left = t
    while (t < last && free(t)) t++
    if (t - left < duration) continue
    const options = []
    for (let candidate = left; candidate <= t - duration; candidate++) {
      if (candidate === left || (candidate - first) % 30 === 0) {
        options.push(span(clock(candidate), clock(candidate + duration)))
      }
    }
    windows.push({ ...span(clock(left), clock(t)), options })
  }
  return { state: 'ready', windows }
}

test('2,000 deterministic schedules agree with the minute-by-minute reference', () => {
  let seed = 909
  function pick(limit) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed / 4294967296 * limit)
  }
  for (let i = 0; i < 2000; i++) {
    const first = pick(1440)
    const last = first + 1 + pick(1440 - first)
    const duration = 1 + pick(120)
    const input = Array.from({ length: 1 + pick(5) }, () =>
      Array.from({ length: pick(6) }, () => {
        const a = pick(1440)
        return [a, Math.min(a + 1 + pick(180), 1440)]
      }))
    const query = { start: clock(first), end: clock(last), duration }
    const actual = findCommonTime(query, input.map(row => row.map(pair => pair.map(clock))))
    assert.deepEqual(actual, reference(first, last, duration, input.flat()), 'case ' + i)
  }
})
