import type { OpeningRule, ServiceWeekday } from '../types/services'

export type OpeningState = 'unknown' | 'open' | 'later' | 'ended' | 'closed-today'

export interface OpeningStatus {
  state: OpeningState
  label: string
  nextOpening?: string
}

const weekdays: Record<ServiceWeekday, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
}

function minutes(value: string): number | undefined {
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  if (!match)
    return undefined
  const hour = Number(match[1])
  const minute = Number(match[2])
  return hour <= 23 && minute <= 59 ? hour * 60 + minute : undefined
}

export function openingStatus(openingHours: OpeningRule[] | undefined, now: Date): OpeningStatus {
  if (!openingHours?.length || !Number.isFinite(now.getTime()))
    return { state: 'unknown', label: '时间待核实' }

  // The service operates on campus time, including when the device is abroad.
  const campusClock = new Date(now.getTime() + 8 * 60 * 60 * 1000)
  const today = (campusClock.getUTCDay() || 7) as ServiceWeekday
  const todayRules = openingHours.filter(rule => rule.weekdays.includes(today))
  if (!todayRules.length)
    return { state: 'closed-today', label: '排班未列今日开放' }

  const periods = todayRules.flatMap(rule => rule.periods)
    .map(period => ({ ...period, startMinute: minutes(period.start), endMinute: minutes(period.end) }))
    .filter((period): period is typeof period & { startMinute: number, endMinute: number } =>
      period.startMinute !== undefined && period.endMinute !== undefined && period.startMinute < period.endMinute)
    .sort((a, b) => a.startMinute - b.startMinute)
  if (!periods.length)
    return { state: 'unknown', label: '时间待核实' }

  const currentMinute = campusClock.getUTCHours() * 60 + campusClock.getUTCMinutes()
  if (periods.some(period => currentMinute >= period.startMinute && currentMinute < period.endMinute))
    return { state: 'open', label: '按排班应开放' }
  const next = periods.find(period => currentMinute < period.startMinute)
  if (next)
    return { state: 'later', label: '按排班稍后开放', nextOpening: `今天 ${next.start}` }
  return { state: 'ended', label: '今日排班时段已结束' }
}

export function weekdayLabel(days: ServiceWeekday[]): string {
  const unique = [...new Set(days)].sort((a, b) => a - b)
  if (unique.length === 7)
    return '每天'
  if (unique.length === 5 && unique.every((day, index) => day === index + 1))
    return '周一至周五'
  if (unique.length === 2 && unique[0] === 6 && unique[1] === 7)
    return '周末'
  return unique.map(day => weekdays[day]).join('、')
}

export function periodLabel(rule: OpeningRule): string {
  return rule.periods.map(period => `${period.start}–${period.end}`).join(' · ')
}
