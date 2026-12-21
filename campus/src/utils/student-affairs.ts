import type { StudentAffair, StudentAffairTimeStatus } from '../types/student-affairs'
import { STUDENT_AFFAIRS } from '../data/student-affairs'

// School dates are Beijing calendar days, independent of the device time zone.
function beijingDate(date: Date): Date {
  return new Date(date.getTime() + 8 * 3600000)
}

function parseAffairDate(value: string | undefined, endOfDay = false): Date | undefined {
  if (!value)
    return undefined
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match) {
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    const date = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+08:00`)
    const calendar = beijingDate(date)
    return calendar.getUTCFullYear() === year && calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day ? date : undefined
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))
    return undefined
  const day = value.slice(0, 10)
  if (!Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day)
    return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

export function affairTimeStatus(affair: StudentAffair, now: Date = new Date()): StudentAffairTimeStatus {
  if (Number.isNaN(now.getTime()))
    return 'unknown'
  const start = parseAffairDate(affair.startAt)
  const deadline = parseAffairDate(affair.deadline, true)
  if ((affair.startAt && !start) || (affair.deadline && !deadline))
    return 'unknown'
  if (start && deadline && start > deadline)
    return 'unknown'
  if (deadline && now > deadline)
    return 'ended'
  if (start && now < start)
    return 'upcoming'
  if (deadline)
    return 'open'
  if (!start && affair.status === 'long-term')
    return 'long-term'
  return 'unknown'
}

export function affairDeadlineHint(affair: StudentAffair, now: Date = new Date()): string {
  const deadline = parseAffairDate(affair.deadline, true)
  if (!deadline || Number.isNaN(now.getTime()))
    return ''
  const start = parseAffairDate(affair.startAt)
  if ((affair.startAt && !start) || (start && start > deadline))
    return ''
  if (now > deadline)
    return '已截止'
  const calendarNow = beijingDate(now)
  const calendarDeadline = beijingDate(deadline)
  const today = Date.UTC(calendarNow.getUTCFullYear(), calendarNow.getUTCMonth(), calendarNow.getUTCDate())
  const due = Date.UTC(calendarDeadline.getUTCFullYear(), calendarDeadline.getUTCMonth(), calendarDeadline.getUTCDate())
  const days = Math.round((due - today) / 86400000)
  if (days === 0)
    return '今天截止'
  if (days === 1)
    return '明天截止'
  return `还有 ${days} 天`
}

export function formatAffairDate(value: string | undefined): string {
  const date = parseAffairDate(value)
  if (!date)
    return ''
  const calendar = beijingDate(date)
  const day = `${calendar.getUTCFullYear()}年${calendar.getUTCMonth() + 1}月${calendar.getUTCDate()}日`
  return value?.length === 10 ? day : `${day} ${String(calendar.getUTCHours()).padStart(2, '0')}:${String(calendar.getUTCMinutes()).padStart(2, '0')}`
}

const STATUS_ORDER: Record<StudentAffairTimeStatus, number> = {
  'open': 0,
  'upcoming': 1,
  'long-term': 2,
  'unknown': 3,
  'ended': 4,
}

export function sortStudentAffairs(affairs: readonly StudentAffair[], now: Date = new Date()): StudentAffair[] {
  // Date parsing is linear in the number of rows even for an unsorted directory.
  return affairs.map(affair => ({
    affair,
    status: affairTimeStatus(affair, now),
    deadline: parseAffairDate(affair.deadline, true)?.getTime() ?? Number.POSITIVE_INFINITY,
  })).sort((a, b) => {
    const statusDifference = STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
    if (statusDifference)
      return statusDifference
    const deadlineDifference = a.status === 'ended' ? b.deadline - a.deadline : a.deadline - b.deadline
    return deadlineDifference || a.affair.title.localeCompare(b.affair.title, 'zh-CN')
  }).map(item => item.affair)
}

export function findStudentAffair(id: string, affairs: readonly StudentAffair[] = STUDENT_AFFAIRS): StudentAffair | undefined {
  return affairs.find(affair => affair.id === id)
}
