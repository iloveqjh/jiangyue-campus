import type { useAcademicSession } from '../../stores/academic-preview-session'
import type { useCampusAccount } from '../../stores/campus-account'
import type { useCommunityStore } from '../../stores/community'

export interface AgendaDraft {
  title: string
  date: string
  time: string
  place: string
  note?: string
}

export interface PersonalItem extends AgendaDraft {
  id: string
  done: boolean
  seriesId?: string
}

export interface AgendaBook {
  items: PersonalItem[]
  activities: string[]
  exports: Record<string, string>
}

export function validDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
    return false
  const date = new Date(`${day}T00:00:00Z`)
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day
}

export function agendaOwner(backend: string, accountState: string, communityId: string, school: boolean, binding: string | undefined, demo: string | null) {
  if (school)
    return binding ? JSON.stringify(['student', binding, accountState === 'active' ? communityId : '']) : ''
  if (demo)
    return `demo:${demo}:${communityId}`
  if (accountState === 'active' && communityId)
    return `community:${communityId}`
  return backend === 'local' || accountState === 'absent' ? 'device-guest' : ''
}

export function agendaKey(env: string, owner: string) {
  return owner && `jiangyue:agenda:v1:${encodeURIComponent(env)}:${encodeURIComponent(owner)}`
}

type CommunityScope = Pick<ReturnType<typeof useCommunityStore>, 'backendEnvironment' | 'backendMode' | 'accountState' | 'currentUser' | 'loaded' | 'ownDataBusy'>
type AcademicScope = Pick<ReturnType<typeof useAcademicSession>, 'school' | 'student'>
type AccountScope = Pick<ReturnType<typeof useCampusAccount>, 'identity' | 'checking' | 'submitting' | 'statusIssue'>

export function agendaStorageKey(community: Pick<CommunityScope, 'backendEnvironment' | 'backendMode' | 'accountState' | 'currentUser'>, academic: AcademicScope, account: Pick<AccountScope, 'identity'>) {
  const { backendEnvironment, backendMode, accountState, currentUser } = community
  return agendaKey(backendEnvironment || backendMode, agendaOwner(backendMode, accountState, currentUser.id, academic.school, account.identity?.bindingId, academic.student))
}

export function confirmedAgendaStorageKey(community: CommunityScope, academic: AcademicScope, account: AccountScope) {
  if (account.checking || account.submitting || account.statusIssue || community.ownDataBusy)
    return ''
  if (community.accountState === 'absent' || (community.accountState === 'active' && community.loaded && community.currentUser.id))
    return agendaStorageKey(community, academic, account)
  return ''
}

export function readBook(key: string): AgendaBook {
  if (!key)
    throw new Error('正在确认当前身份，请稍后重试。')
  const raw = uni.getStorageSync(key) as AgendaBook | '' | null
  if (raw === '' || raw == null)
    return { items: [], activities: [], exports: {} }
  if (!Array.isArray(raw.items) || !raw.exports || typeof raw.exports !== 'object' || Array.isArray(raw.exports)
    || !Array.isArray(raw.activities) || !raw.activities.every(id => typeof id === 'string' && id.length > 0)
    || !Object.values(raw.exports).every(value => typeof value === 'string')
    || !raw.items.every(row => row && typeof row.id === 'string' && row.id && typeof row.done === 'boolean'
      && (row.seriesId === undefined || (typeof row.seriesId === 'string' && row.seriesId.length > 0))
      && typeof row.title === 'string' && typeof row.time === 'string' && typeof row.place === 'string'
      && (row.note === undefined || typeof row.note === 'string') && validDay(row.date))) {
    throw new Error('本机日程记录无法读取，原记录已保留。')
  }
  return raw
}

export function readUpcomingPersonal(key: string, today: string): Pick<PersonalItem, 'id' | 'title' | 'date' | 'time'> | undefined {
  let next: PersonalItem | undefined
  for (const item of readBook(key).items) {
    if (item.done || item.date < today)
      continue
    if (!next || item.date < next.date || (item.date === next.date && item.time < next.time))
      next = item
  }
  if (next) {
    const { id, title, date, time } = next
    return { id, title, date, time }
  }
}
