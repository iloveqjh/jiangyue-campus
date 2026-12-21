'use strict'

// A single civil day, at minute resolution. Busy spans are half-open [start, end).
// A person's [] means confirmed free. null means no reliable data for the day.
function findCommonTime({ start, end, duration }, people) {
  function minute(value) {
    if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(value)) {
      throw new TypeError('Expected HH:mm, with 24:00 allowed only as an end')
    }
    return Number(value.slice(0, 2)) * 60 + Number(value.slice(3))
  }

  function clock(value) {
    return String(Math.floor(value / 60)).padStart(2, '0') + ':' +
      String(value % 60).padStart(2, '0')
  }

  const from = minute(start)
  const to = minute(end)
  if (from >= to) throw new RangeError('The window must start before it ends')
  if (!Number.isInteger(duration) || duration < 1 || duration > 1440) {
    throw new RangeError('Duration must be a whole number of minutes between 1 and 1440')
  }
  if (!Array.isArray(people)) throw new TypeError('Expected an array of schedules')

  // Accumulate boundary changes, even for overlapping or unsorted intervals.
  const width = to - from
  const delta = new Float64Array(width + 1)
  let complete = people.length > 0
  for (const schedule of people) {
    if (schedule === null) {
      complete = false
      continue
    }
    if (!Array.isArray(schedule)) throw new TypeError('Expected an array or null per person')
    for (const pair of schedule) {
      if (!Array.isArray(pair) || pair.length !== 2) throw new TypeError('Expected [start, end]')
      const left = minute(pair[0])
      const right = minute(pair[1])
      if (left >= right) throw new RangeError('Busy spans must start before they end')
      if (right <= from || left >= to) continue
      delta[Math.max(from, left) - from]++
      delta[Math.min(to, right) - from]--
    }
  }
  if (!complete) return { state: 'unknown', windows: [] }

  const windows = []
  let busy = 0
  let open = null
  for (let i = 0; i <= width; i++) {
    busy += delta[i]
    // The exclusive upper bound also closes a final stretch of free time.
    if (i < width && busy === 0) {
      if (open === null) open = i
      continue
    }
    if (open === null) continue
    if (i - open >= duration) {
      const slot = t => ({ start: clock(from + t), end: clock(from + t + duration) })
      // Keep the exact end of the last class, then use the search window's grid.
      const options = [slot(open)]
      const nextTick = (Math.floor(open / 30) + 1) * 30
      for (let t = nextTick; t + duration <= i; t += 30) options.push(slot(t))
      windows.push({ start: clock(from + open), end: clock(from + i), options })
    }
    open = null
  }
  return { state: 'ready', windows }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { findCommonTime }
