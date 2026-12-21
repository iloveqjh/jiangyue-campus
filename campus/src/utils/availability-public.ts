import type { PublicAvailability } from './availability-public-validation'
import published from '../data/activity-availability-public.json' with { type: 'json' }
import { validDay, validTime } from './activity-choice'
import { isPublicAvailability, occupancyLabels } from './availability-public-validation'

export type { PublicAvailability } from './availability-public-validation'

export function approvedSnapshot(input: unknown = published): PublicAvailability | undefined {
  if (isPublicAvailability(input))
    return input
}

export function coverageIssue(snapshot: PublicAvailability, date: string, now: number) {
  if (now < Date.parse(snapshot.verifiedAt) || now >= Date.parse(snapshot.validUntil))
    return '资料未生效或已过期'
  if (!validDay(date) || date < snapshot.dateFrom || date > snapshot.dateThrough)
    return '该日期超出资料范围'
  if (snapshot.coveredDates && !snapshot.coveredDates.includes(date))
    return '该日期的资料覆盖待确认'
  return ''
}

export function officialRoomRows(snapshot: PublicAvailability, date: string, start: string, end: string, now = Date.now()) {
  return snapshot.rooms.map((room) => {
    const row = { id: room.id, name: room.name, building: room.building, selfStudy: false }
    const issue = coverageIssue(snapshot, date, now)
    if (issue || !validTime(start) || !validTime(end) || start >= end)
      return { ...row, state: 'unknown' as const, reason: issue || '时段无效' }
    const matches = room.busy.filter(b => b.date === date && b.start < end && start < b.end)
    if (matches.length) {
      const closed = matches.some(b => b.kind === 'closure')
      return { ...row, state: closed ? 'closed' as const : 'busy' as const, reason: [...new Set(matches.map(b => occupancyLabels[b.kind]))].join('、') }
    }
    if (!room.completeDates?.includes(date))
      return { ...row, state: 'unknown' as const, reason: '当天占用资料尚待核对' }
    const openings = room.open.filter(s => s.date === date).sort((a, b) => a.start.localeCompare(b.start))
    if (!openings.length)
      return { ...row, state: 'unknown' as const, reason: '开放时间尚待核对' }
    let reached = start
    for (const period of openings) {
      if (period.start <= reached && period.end > reached)
        reached = period.end
    }
    if (reached < end)
      return { ...row, state: 'closed' as const, reason: '所选时段超出已公布开放时间' }
    return { ...row, state: 'clear' as const, selfStudy: room.selfStudy, reason: room.selfStudy ? '整段未见占用，开放自习' : '整段未见占用，自习开放待确认' }
  })
}
