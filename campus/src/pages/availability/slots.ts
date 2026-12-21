import type { PublicAvailability } from '../../utils/availability-public'
import { CLASS_PROFILES, getTemplateCourses, isLawProfile, LAW_GROUP_NAMES } from '../../data/timetable'
import { academicSettings } from '../../utils/academic-timetable'
import { validDay, validTime } from '../../utils/activity-choice'
import { coverageIssue } from '../../utils/availability-public'
import { dateKey } from '../../utils/calendar'
import { coursesForDate, localDate, scheduleForDate, sectionRange, timeToMinutes } from '../../utils/timetable'

export interface Slot { date: string, start: string, end: string }
export interface Range { date: string, through: string, start: string, end: string, duration: number }
export const sampleDate = '2026-12-02'
export const durations = [30, 60, 90, 120]

export function clockText(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

export function daysOf(range: Range) {
  if (!validDay(range.date) || !validDay(range.through) || range.date > range.through)
    return []
  const dates: string[] = []
  for (const d = localDate(range.date); dateKey(d) <= range.through; d.setDate(d.getDate() + 1)) {
    if (dates.length === 7)
      return []
    dates.push(dateKey(d))
  }
  return dates
}

export function rangeIssue(range: Range) {
  if (!daysOf(range).length)
    return '请选择连续 1 至 7 天。'
  if (!validTime(range.start) || !validTime(range.end) || range.start >= range.end)
    return '结束时间须晚于开始时间。'
  if (!durations.includes(range.duration) || timeToMinutes(range.end) - timeToMinutes(range.start) < range.duration)
    return '每天的查询时间须能容纳完整活动。'
  return ''
}

export function overlaps(a: Pick<Slot, 'start' | 'end'>, b: Pick<Slot, 'start' | 'end'>) {
  return a.start < b.end && b.start < a.end
}

// Each tile is one independently confirmable half-hour on a specific date.
export function tiles(range: Range): Slot[] {
  if (rangeIssue(range))
    return []
  return daysOf(range).flatMap((date) => {
    const list = []
    for (let t = timeToMinutes(range.start); t + 30 <= timeToMinutes(range.end); t += 30)
      list.push({ date, start: clockText(t), end: clockText(t + 30) })
    return list
  })
}

export function windows(range: Range) {
  const choices = tiles(range)
  const size = range.duration / 30
  return choices.flatMap((slot, index) => {
    const last = choices[index + size - 1]
    return last?.date === slot.date ? [{ ...slot, end: last.end, index, size }] : []
  })
}

export const sampleGroups = [
  { id: 'art', grade: '2026', major: '示例设计专业', name: '设计一班', covered: true },
  { id: 'tech', grade: '2026', major: '示例工程专业', name: '工程一班', covered: true },
  { id: 'lab', grade: '2026', major: '示例工程专业', name: '实验选修二组', covered: true },
  { id: 'older', grade: '2025', major: '示例设计专业', name: '设计二班', covered: false },
]

export const templateGroups = CLASS_PROFILES.flatMap(profile => (isLawProfile(profile) ? [...LAW_GROUP_NAMES] : ['']).map(group => ({
  id: [profile.classId, group].filter(Boolean).join('-'),
  name: [profile.major, group].filter(Boolean).join(' '),
  profile: { ...profile, className: group },
})))

export function freeSlots(range: Range, busyByDate: Map<string, Pick<Slot, 'start' | 'end'>[]>) {
  if (rangeIssue(range))
    return []
  const start = timeToMinutes(range.start)
  const end = timeToMinutes(range.end)
  return daysOf(range).flatMap((date) => {
    const busy = busyByDate.get(date)
    if (!busy)
      return []
    const starts = new Set(busy.map(row => timeToMinutes(row.end)))
    for (let t = start; t + range.duration <= end; t += 30)
      starts.add(t)
    return [...starts].sort((a, b) => a - b).filter(t => t >= start && t + range.duration <= end).map(t => ({ date, start: clockText(t), end: clockText(t + range.duration) })).filter(s => !busy.some(b => overlaps(s, b)))
  })
}

function commonFreeRanges(range: Range, busyByDate: ReadonlyMap<string, Pick<Slot, 'start' | 'end'>[]>) {
  if (rangeIssue(range))
    return []
  const start = timeToMinutes(range.start)
  const end = timeToMinutes(range.end)
  return daysOf(range).flatMap((date) => {
    const busy = busyByDate.get(date)
    if (!busy)
      return []
    const open: Slot[] = []
    let cursor = start
    function addUntil(boundary: number) {
      if (boundary - cursor >= range.duration)
        open.push({ date, start: clockText(cursor), end: clockText(boundary) })
    }
    for (const interval of [...busy].sort((a, b) => a.start.localeCompare(b.start))) {
      const busyEnd = timeToMinutes(interval.end)
      if (busyEnd <= cursor)
        continue
      addUntil(Math.min(timeToMinutes(interval.start), end))
      cursor = busyEnd
      if (cursor >= end)
        return open
    }
    addUntil(end)
    return open
  })
}

function selectedGroups<T extends { id: string, name: string }>(rows: T[], ids: string[], covered: (group: T) => boolean) {
  const available = new Map(rows.map(row => [row.id, row]))
  const selected: T[] = []
  const missing: { id: string, name: string }[] = []
  for (const id of new Set(ids)) {
    const row = available.get(id)
    if (row && covered(row))
      selected.push(row)
    else
      missing.push({ id, name: row?.name ?? '未收录班组' })
  }
  return { selected, missing }
}

export function templateSlots(range: Range, ids: string[]) {
  const requested = new Set(ids)
  const groups = templateGroups.filter(g => requested.has(g.id)).map(g => ({ ...g, courses: getTemplateCourses(g.profile) }))
  const { selected, missing } = selectedGroups(groups, ids, g => g.courses.length > 0)
  const busy = new Map<string, { start: string, end: string }[]>()
  const uncoveredDates: string[] = []
  for (const date of daysOf(range)) {
    const day = localDate(date)
    if (scheduleForDate(day, academicSettings).week === null) {
      uncoveredDates.push(date)
      continue
    }
    if (selected.length && !missing.length)
      busy.set(date, selected.flatMap(g => coursesForDate(g.courses, day, academicSettings).map(sectionRange)))
  }
  return { commonRanges: commonFreeRanges(range, busy), candidates: freeSlots(range, busy), missing, uncoveredDates }
}

export function publicGroupSlots(snapshot: PublicAvailability, range: Range, ids: string[], now = Date.now()) {
  const { selected, missing } = selectedGroups(snapshot.groups, ids, g => g.coverage === 'complete')
  const byDate = new Map<string, Pick<Slot, 'start' | 'end'>[]>()
  const uncoveredDates: string[] = []
  for (const date of daysOf(range)) {
    if (coverageIssue(snapshot, date, now))
      uncoveredDates.push(date)
    else if (selected.length && !missing.length)
      byDate.set(date, selected.flatMap(g => g.busy.filter(b => b.date === date)))
  }
  return { commonRanges: commonFreeRanges(range, byDate), candidates: freeSlots(range, byDate), missing, uncoveredDates }
}

export function groupSlots(range: Range, ids: string[]) {
  const { selected, missing } = selectedGroups(sampleGroups, ids, group => group.covered)
  const selectedIds = new Set(selected.map(group => group.id))
  const byDate = new Map<string, Pick<Slot, 'start' | 'end'>[]>()
  const uncoveredDates: string[] = []
  for (const date of daysOf(range)) {
    // These dates belong only to the synthetic exercise; no school rows are bundled.
    const schedule = scheduleForDate(localDate(date), academicSettings)
    const week = schedule.week
    if (date < '2026-09-14' || date > '2026-12-20' || week === null) {
      uncoveredDates.push(date)
      continue
    }
    if (!selected.length || missing.length)
      continue
    const moved = date === '2026-12-09'
    const busy = [
      { id: 'art', weekday: 3, start: moved ? '14:00' : '13:00', end: moved ? '15:00' : '14:00' },
      { id: 'tech', weekday: 3, start: '14:00', end: '14:30' },
      { id: 'lab', weekday: 3, start: '15:00', end: '16:00', odd: true },
      { id: 'tech', weekday: 5, start: '10:00', end: '11:00' },
    ]
    byDate.set(date, busy.filter(row => selectedIds.has(row.id) && row.weekday === schedule.weekday && (!row.odd || week % 2 === 1)))
  }
  return { commonRanges: commonFreeRanges(range, byDate), candidates: freeSlots(range, byDate), missing, uncoveredDates }
}

export function prefillMarks(slots: Slot[], lessons: ReadonlyMap<string, Pick<Slot, 'start' | 'end'>[]>, exams: Slot[]) {
  return slots.map((slot) => {
    const day = lessons.get(slot.date)
    if (!day)
      throw new Error('所选日期含考试、假期或学期外时段，请自行确认。')
    return day.some(lesson => overlaps(slot, lesson)) || exams.some(exam => exam.date === slot.date && overlaps(slot, exam)) ? '0' : '1'
  }).join('')
}
