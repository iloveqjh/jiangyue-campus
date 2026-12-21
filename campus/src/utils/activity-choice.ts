export interface ActivityChoice {
  date: string
  start: string
  end: string
  room?: { id: string, name: string }
  sample: boolean
}

export function validDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day))
    return false
  const d = new Date(`${day}T00:00:00Z`)
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === day
}

export function validTime(time: unknown): time is string {
  return typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
}

export function validDraft(draft: unknown): draft is string {
  return typeof draft === 'string' && /^[\w.:-]{1,128}$/.test(draft)
}

function choiceValue(raw: unknown): ActivityChoice | undefined {
  if (!raw || typeof raw !== 'object')
    return
  const x = raw as Partial<ActivityChoice>
  if (!validDay(x.date) || !validTime(x.start) || !validTime(x.end) || x.end <= x.start || typeof x.sample !== 'boolean')
    return
  if (x.room !== undefined && (!x.room || typeof x.room.id !== 'string' || !x.room.id || typeof x.room.name !== 'string' || !x.room.name))
    return
  return { date: x.date, start: x.start, end: x.end, sample: x.sample, ...(x.room && { room: { id: x.room.id, name: x.room.name } }) }
}

export function saveActivityChoice(draft: string, choice: ActivityChoice) {
  const value = choiceValue(choice)
  if (!value || !validDraft(draft))
    throw new Error('活动草稿或时段无效，请返回活动重试。')
  uni.setStorageSync(`nanyue:activity-choice:${draft}`, value)
}

export function readActivityChoice(draft: string) {
  if (validDraft(draft))
    return choiceValue(uni.getStorageSync(`nanyue:activity-choice:${draft}`))
}

export function clearActivityChoice(draft: string) {
  if (validDraft(draft))
    uni.removeStorageSync(`nanyue:activity-choice:${draft}`)
}

export function takeActivityChoice(draft: string) {
  const value = readActivityChoice(draft)
  if (value)
    clearActivityChoice(draft)
  return value
}
