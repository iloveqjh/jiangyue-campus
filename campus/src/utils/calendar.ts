import type { AcademicCalendarEvent, CalendarDay } from '../types/calendar'
import type { TimetableSettings } from '../types/timetable'
import { dateStamp, localDate, teachingWeek, weekdayOf } from './timetable'

const DAY_MS = 86400000

function dayStamp(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    return null
  const date = localDate(value)
  if (!Number.isFinite(date.getTime()) || dateKey(date) !== value)
    return null
  return dateStamp(date)
}

export function dateKey(date: Date): string {
  if (!Number.isFinite(date.getTime()))
    return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function monthDays(year: number, month: number): CalendarDay[] {
  if (!Number.isInteger(year) || !Number.isInteger(month))
    return []
  const offset = weekdayOf(new Date(year, month, 1)) - 1
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const count = Math.max(35, Math.ceil((offset + daysInMonth) / 7) * 7)
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(year, month, index + 1 - offset)
    return { date, key: dateKey(date), day: date.getDate(), inMonth: date.getMonth() === month }
  })
}

export function eventsOnDate(events: AcademicCalendarEvent[], key: string): AcademicCalendarEvent[] {
  const day = dayStamp(key)
  if (day === null)
    return []
  return events.filter((event) => {
    const start = dayStamp(event.startDate)
    const end = dayStamp(event.endDate ?? event.startDate)
    return start !== null && end !== null && start <= day && day <= end
  })
}

export function calendarEventDays(year: number, month: number, events: readonly AcademicCalendarEvent[]) {
  const grid = monthDays(year, month)
  if (!grid.length)
    return []
  const first = dateStamp(grid[0]!.date)
  const ranks = grid.map(() => 0)
  const tones = ['', 'other', 'adjustment', 'holiday', 'exam'] as const
  const priority: Partial<Record<AcademicCalendarEvent['type'], number>> = { exam: 4, holiday: 3, vacation: 3, adjustment: 2 }
  for (const event of events) {
    const start = dayStamp(event.startDate)
    const end = event.endDate == null ? start : dayStamp(event.endDate)
    if (start === null || end === null)
      continue
    const rank = priority[event.type] ?? 1
    const lastSlot = Math.min(grid.length - 1, (end - first) / DAY_MS)
    for (let slot = Math.max(0, (start - first) / DAY_MS); slot <= lastSlot; slot++)
      ranks[slot] = Math.max(ranks[slot]!, rank)
  }
  return grid.map((day, i) => ({ ...day, eventTone: tones[ranks[i]!]! }))
}

export function upcomingEvents(events: AcademicCalendarEvent[], today: Date, days = 60): AcademicCalendarEvent[] {
  if (!Number.isFinite(today.getTime()))
    return []
  const from = dateStamp(today)
  const until = from + Math.max(0, days) * DAY_MS
  return events.filter((event) => {
    const start = dayStamp(event.startDate)
    const end = dayStamp(event.endDate ?? event.startDate)
    return start !== null && end !== null && start <= end && end >= from && start <= until
  }).sort((a, b) => (dayStamp(a.startDate) ?? 0) - (dayStamp(b.startDate) ?? 0) || a.id.localeCompare(b.id))
}

export function countdownLabel(event: AcademicCalendarEvent, today: Date): string {
  const start = dayStamp(event.startDate)
  const end = dayStamp(event.endDate ?? event.startDate)
  if (start === null || end === null || end < start || !Number.isFinite(today.getTime()))
    return '日期待确认'
  const current = dateStamp(today)
  if (current > end)
    return '已结束'
  if (current === start)
    return '今天'
  if (current > start)
    return '进行中'
  const days = (start - current) / DAY_MS
  return days === 1 ? '明天' : `还有 ${days} 天`
}

export function termProgress(today: Date, settings?: TimetableSettings | null): { week: number | null, percent: number, valid: boolean } {
  const startDate = settings?.semesterStartDate
  const start = dayStamp(startDate ?? '')
  const weeks = settings?.totalWeeks ?? 0
  if (!startDate || start === null || !Number.isInteger(weeks) || weeks <= 0 || !Number.isFinite(today.getTime()))
    return { week: null, percent: 0, valid: false }
  const elapsedDays = (dateStamp(today) - start) / DAY_MS + 1
  const percent = Math.round(Math.max(0, Math.min(1, elapsedDays / (weeks * 7))) * 100)
  const week = teachingWeek(today, startDate)
  return { week: week >= 1 && week <= weeks ? week : null, percent, valid: true }
}

export function academicTermName(startDate: string): string {
  const start = dayStamp(startDate)
  if (start === null)
    return '学期待设置'
  const date = localDate(startDate)
  const firstTerm = date.getMonth() >= 7
  const year = firstTerm ? date.getFullYear() : date.getFullYear() - 1
  return `${year}-${year + 1} 学年${firstTerm ? '第一' : '第二'}学期`
}

export function displayDate(key: string): string {
  if (dayStamp(key) === null)
    return '日期待确认'
  const date = localDate(key)
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

export function eventDateLabel(event: AcademicCalendarEvent): string {
  const start = dayStamp(event.startDate)
  const end = dayStamp(event.endDate ?? event.startDate)
  if (start === null || end === null || end < start)
    return '日期待确认'
  const first = localDate(event.startDate)
  const last = localDate(event.endDate ?? event.startDate)
  const crossesYear = first.getFullYear() !== last.getFullYear()
  const startText = `${crossesYear ? `${first.getFullYear()}年` : ''}${first.getMonth() + 1}月${first.getDate()}日`
  if (start === end)
    return startText
  const endText = `${crossesYear ? `${last.getFullYear()}年` : ''}${last.getMonth() + 1}月${last.getDate()}日`
  return `${startText}—${endText}`
}
