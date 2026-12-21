import type { AgendaRow } from '../../pages/agenda/local'
import type { CommunityPost } from '../../types/community'
import type { StudentAffair } from '../../types/student-affairs'
import { validDay } from '../../utils/activity-choice'
import { affairTimeStatus } from '../../utils/student-affairs'

export { agendaOwner } from './local-book'

export function eventSchedule(value: string | undefined) {
  const match = /^(\d{4}-\d\d-\d\d)(?:\s+([01]\d|2[0-3]):([0-5]\d)(?:\s*[–—-]\s*([01]\d|2[0-3]):([0-5]\d))?)?$/.exec(value?.trim() || '')
  if (!match || !validDay(match[1]!))
    return
  const time = match[2] ? `${match[2]}:${match[3]}` : ''
  const end = match[4] ? `${match[4]}:${match[5]}` : ''
  if (end && end < time)
    return
  return { date: match[1]!, time, end }
}

export function activityRow(post?: CommunityPost, now = Date.now()): AgendaRow | undefined {
  if (post?.type !== 'activity' || post.status === 'ended' || post.status === 'cancelled' || post.feedMeta?.archivedAt
    || (post.feedMeta?.expiresAt && Date.parse(post.feedMeta.expiresAt) <= now)) {
    return
  }
  const timing = eventSchedule(post.eventTime)
  if (!timing)
    return
  const end = Date.parse(`${timing.date}T${timing.end || timing.time || '23:59'}:59+08:00`)
  if (end < now)
    return
  return { ...timing, id: `activity:${post.id}`, title: post.content.trim().split(/[\r\n]/)[0]?.slice(0, 80) || '校园活动', place: post.location || '', label: '校园活动', url: `/pages/community/post-detail?id=${encodeURIComponent(post.id)}` }
}

export function followedRows(affairs: StudentAffair[], follows: { id: string }[]): AgendaRow[] {
  const ids = new Set(follows.map(follow => follow.id))
  return affairs.flatMap((affair) => {
    if (!ids.has(affair.id) || affair.verificationStatus === 'pending' || !affair.deadline || affairTimeStatus(affair) === 'unknown')
      return []
    const instant = new Date(affair.deadline)
    const iso = new Date(instant.getTime() + 8 * 3600000).toISOString()
    const dateOnly = affair.deadline.length === 10
    return [{ id: `affair:${affair.id}`, label: '已关注事务 · 截止', title: affair.title, place: affair.location || '', date: dateOnly ? affair.deadline : iso.slice(0, 10), time: dateOnly ? '' : iso.slice(11, 16), demo: affair.verificationStatus === 'demo', url: `/pages/student-affairs/detail?id=${encodeURIComponent(affair.id)}` }]
  })
}
