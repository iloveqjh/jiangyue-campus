/** Compare the public example with the TypeScript used in the mini program. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import '../campus/tests/helpers/app-loader.mjs'

const { publicGroupSlots, rangeIssue } = await import('../campus/src/pages/availability/slots.ts')
const { findCommonTime } = createRequire(import.meta.url)('../availability.js')
const date = '2026-12-01'
const clock = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')
const time = v => Number(v.slice(0, 2)) * 60 + Number(v.slice(3))
const dateLess = ({ start, end }) => ({ start, end })
const result = { seed: 88253, checks: 0, complete: 0, unknown: 0, windows: 0, options: 0, offGrid: 0 }
let seed = result.seed
function pick(n) {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
  return Math.floor(seed / 4294967296 * n)
}

function verify(query, people) {
  const range = { date, through: date, ...query }
  const context = JSON.stringify({ case: result.checks + 1, query, people })
  assert.equal(rangeIssue(range), '', context)
  const groups = people.map((row, index) => ({
    id: 'syn' + index,
    coverage: row ? 'complete' : 'partial',
    name: '模拟组' + index,
    busy: (row ?? []).map(([start, end]) => ({ date, start, end, kind: 'temporary' })),
  }))
  const payload = {
    groups, dateFrom: date, dateThrough: date,
    verifiedAt: '2026-11-29T00:00Z', validUntil: '2026-12-04T00:00Z',
  }
  const { commonRanges, candidates, missing } = publicGroupSlots(
    payload, range, groups.map(g => g.id), Date.parse('2026-12-01T08:00Z'),
  )
  const demo = findCommonTime(query, people)
  const unknown = !people.length || missing.length > 0
  assert.equal(demo.state, unknown ? 'unknown' : 'ready', context)
  assert.deepEqual(demo.windows.map(dateLess), commonRanges.map(dateLess), context)
  assert.deepEqual(demo.windows.flatMap(x => x.options), candidates.map(dateLess), context)
  result[unknown ? 'unknown' : 'complete']++
  result.checks++
  result.windows += commonRanges.length
  result.options += candidates.length
  result.offGrid += candidates.filter(t => (time(t.start) - time(query.start)) % 30).length
}

const durations = [30, 60, 90, 120]
for (let i = 0; i < 5000; i++) {
  const duration = durations[i % durations.length]
  const start = pick(1190)
  const end = start + duration + pick(1440 - start - duration)
  const people = Array.from({ length: 1 + pick(5) }, () => Array.from({ length: pick(9) }, () => {
    const from = pick(1439)
    return [clock(from), clock(Math.min(1439, from + 1 + pick(180)))]
  }))
  if (i % 13 === 0) people[pick(people.length)] = null
  verify({ start: clock(start), end: clock(end), duration }, i % 83 === 0 ? [] : people)
}
for (const duration of durations) {
  const query = { start: '13:00', end: '17:00', duration }
  for (const person of [[], null, [['14:35', '15:50']], [['15:50', '16:15']]])
    verify(query, [[['12:30', '13:10']], [['14:10', '14:40']], person])
}
console.log(JSON.stringify(result))
