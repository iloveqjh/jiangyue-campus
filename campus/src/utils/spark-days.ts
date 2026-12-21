const dayMs = 86400000
const shanghaiOffset = 8 * 3600000
// Keep the original fictional student's history under its existing keys.
const recordKey = 'nanyue:academic:local-demo:spark:v1'
const wornKey = 'nanyue:academic:local-demo:spark-worn:v1'
type DemoActor = 'a' | 'b'

function actorKey(key: string, actor: DemoActor) {
  return actor === 'a' ? key : `${key}:${actor}`
}
const retiredIds = ['first', 'three', 'week', 'return', 'founding', 'early']

export const sparkTitle = {
  id: 'nanyue-laoyoutiao',
  name: '南粤老油条',
  days: 30,
  rule: '南粤首届学长学姐，连续签到 30 天可获得。',
} as const

export type SparkCohort = 'unknown' | 'other' | 'first'

interface SparkStorage {
  getStorageInfoSync: () => { keys: string[] }
  getStorageSync: (key: string) => unknown
  setStorageSync: (key: string, value: number[] | string) => void
}

// Explicit calls keep these APIs in the generated H5 runtime.
export const sparkStorage: SparkStorage = {
  getStorageInfoSync: () => uni.getStorageInfoSync(),
  getStorageSync: key => uni.getStorageSync(key),
  setStorageSync: (key, value) => uni.setStorageSync(key, value),
}

export class SparkReadError extends Error {}

export function readSparkDays(storage: SparkStorage, actor: DemoActor = 'a'): number[] {
  const key = actorKey(recordKey, actor)
  let days: unknown
  try {
    if (!storage.getStorageInfoSync().keys.includes(key))
      return []
    days = storage.getStorageSync(key)
  }
  catch {
    throw new SparkReadError('无法读取本机签到记录')
  }
  if (!Array.isArray(days) || !days.every(day => Number.isSafeInteger(day) && day >= 0) || new Set(days).size !== days.length)
    throw new SparkReadError('本机签到记录格式异常')
  return days
}

export function recordSparkDay(storage: SparkStorage, day: number, actor: DemoActor = 'a') {
  const days = readSparkDays(storage, actor)
  if (days.includes(day))
    return { days, added: false }
  const updated = [...days, day]
  storage.setStorageSync(actorKey(recordKey, actor), updated)
  return { days: updated, added: true }
}

export function saveSparkDay(storage: SparkStorage, day: number, actor: DemoActor = 'a'): number[] {
  return recordSparkDay(storage, day, actor).days
}

export function shanghaiDay(time: number) {
  return Math.floor((time + shanghaiOffset) / dayMs)
}

export function nextShanghaiMidnight(time: number) {
  return (shanghaiDay(time) + 1) * dayMs - shanghaiOffset
}

export function sparkWeek(today: number, days: readonly number[]) {
  const weekStart = today - (new Date(today * dayMs).getUTCDay() + 6) % 7
  return Array.from({ length: 7 }, (_, i) => {
    const day = weekStart + i
    const date = new Date(day * dayMs)
    return { day, label: '一二三四五六日'[i], date: date.getUTCDate(), month: date.getUTCMonth() + 1, marked: day <= today && days.includes(day) }
  })
}

export function sparkStats(days: readonly number[], today: number) {
  const ordered = [...new Set(days.filter(day => day <= today))].sort((a, b) => a - b)
  let last: number | undefined
  let run = 0
  let firstThirtyDay: number | undefined
  for (const day of ordered) {
    run = last === day - 1 ? run + 1 : 1
    if (firstThirtyDay === undefined && run === sparkTitle.days)
      firstThirtyDay = day
    last = day
  }
  // Yesterday's run can still be extended until today's Beijing midnight.
  const current = last !== undefined && last >= today - 1 ? run : 0
  return { total: ordered.length, current, litToday: last === today, firstThirtyDay }
}

export function sparkTitleState(cohort: SparkCohort, firstThirtyDay: number | undefined) {
  if (cohort === 'unknown')
    return 'unverified'
  if (cohort === 'other')
    return 'ineligible'
  return firstThirtyDay === undefined ? 'in-progress' : 'earned'
}

function readWearPreference(storage: SparkStorage, actor: DemoActor): boolean {
  const key = actorKey(wornKey, actor)
  let value: unknown
  try {
    if (!storage.getStorageInfoSync().keys.includes(key))
      return false
    value = storage.getStorageSync(key)
  }
  catch {
    throw new SparkReadError('无法读取本机佩戴记录')
  }
  if (value === sparkTitle.id)
    return true
  if (typeof value === 'string' && (value === 'none' || retiredIds.includes(value)))
    return false
  throw new SparkReadError('本机佩戴记录格式异常')
}

export function getWornTitleForPreview(storage: SparkStorage, today: number, cohort: SparkCohort, actor: DemoActor = 'a'): boolean {
  if (cohort !== 'first' || !readWearPreference(storage, actor))
    return false
  return sparkStats(readSparkDays(storage, actor), today).firstThirtyDay !== undefined
}

export function saveWornSpark(storage: SparkStorage, worn: boolean, today: number, cohort: SparkCohort, actor: DemoActor = 'a') {
  if (cohort !== 'first' || sparkStats(readSparkDays(storage, actor), today).firstThirtyDay === undefined)
    throw new Error('尚未获得此称号')
  if (readWearPreference(storage, actor) !== worn)
    storage.setStorageSync(actorKey(wornKey, actor), worn ? sparkTitle.id : 'none')
  return worn
}
