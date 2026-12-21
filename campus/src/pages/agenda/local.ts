import type { AgendaBook, AgendaDraft, PersonalItem } from '../../services/agenda/local-book'
import { readBook, validDay } from '../../services/agenda/local-book'

export type { AgendaBook, AgendaDraft, PersonalItem } from '../../services/agenda/local-book'
export { agendaKey, readBook, validDay } from '../../services/agenda/local-book'

export interface AgendaRow extends AgendaDraft {
  id: string
  label: string
  done?: boolean
  demo?: boolean
  url?: string
  exportable?: boolean
  end?: string
  seriesId?: string
  legacyReceiptId?: string
}

export function cleanDraft(draft: AgendaDraft): AgendaDraft {
  const { title, date, time, place, note = '' } = draft
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 80)
    throw new Error('请填写 1–80 字的事项名称。')
  if (!validDay(date) || (time !== '' && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)))
    throw new Error('请选择有效日期和时间。')
  if (typeof place !== 'string' || place.trim().length > 100)
    throw new Error('地点最多 100 字。')
  if (typeof note !== 'string' || note.trim().length > 300)
    throw new Error('备注最多 300 字。')
  return { title: title.trim(), date, time, place: place.trim(), note: note.trim() }
}

export function updateBook(key: string, mutate: (book: AgendaBook) => void) {
  const book = readBook(key)
  const next = { items: book.items.map(row => ({ ...row })), activities: [...book.activities], exports: { ...book.exports } }
  mutate(next)
  uni.setStorageSync(key, next)
  return next
}

export const maxWeeklyOccurrences = 52

export function savePersonal(key: string, draft: AgendaDraft, original?: PersonalItem, count = 1) {
  const clean = cleanDraft(draft)
  if (!Number.isInteger(count) || count < 1 || count > maxWeeklyOccurrences || (original && count !== 1))
    throw new Error('请选择有效的重复次数。')
  return updateBook(key, (book) => {
    if (!original) {
      const baseId = `own-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
      const nextDay = new Date(`${clean.date}T00:00:00Z`)
      for (let i = 0; i < count; i++) {
        const date = nextDay.toISOString().slice(0, 10)
        if (!validDay(date))
          throw new Error('重复事项超出支持的日期范围。')
        const identity = count === 1 ? { id: baseId } : { id: `${baseId}-${i}`, seriesId: baseId }
        book.items.push({ ...clean, ...identity, date, done: false })
        nextDay.setUTCDate(nextDay.getUTCDate() + 7)
      }
      return
    }
    const index = book.items.findIndex(row => row.id === original.id)
    if (index < 0 || JSON.stringify(book.items[index]) !== JSON.stringify(original))
      throw new Error('事项已发生变化，请重新打开编辑。')
    book.items[index] = { ...book.items[index]!, ...clean }
  })
}

export function changePersonal(key: string, original: PersonalItem, remove: boolean) {
  return updateBook(key, (book) => {
    const row = book.items.find(item => item.id === original.id)
    if (!row || JSON.stringify(row) !== JSON.stringify(original))
      throw new Error('事项已发生变化，请重新打开。')
    if (remove) {
      book.items = book.items.filter(item => item.id !== row.id)
      delete book.exports[receiptKey(row.id)]
    }
    else {
      row.done = !row.done
    }
  })
}

// The local export receipt only needs to detect a changed projection. Keep source
// titles, class locations and exam details out of persisted third-party receipts.
function stamp(value: string) {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++)
    hash = Math.imul(hash ^ value.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(36)
}
export function receiptKey(id: string) {
  return `event-${stamp(id)}`
}
export function receiptStamp(row: AgendaRow) {
  return stamp(JSON.stringify([row.title, row.date, row.time, row.end, row.place]))
}

export function calendarReceiptState(book: AgendaBook, row: AgendaRow) {
  const saved = book.exports[receiptKey(row.id)]
  const prior = row.legacyReceiptId && book.exports[receiptKey(row.legacyReceiptId)]
  if (!saved && !prior)
    return
  const fingerprint = receiptStamp(row)
  return saved === fingerprint || prior === fingerprint ? 'current' : 'changed'
}

export class ExpiredCalendarAlarm extends Error {}

export function calendarStart(row: AgendaRow) {
  return Date.parse(`${row.date}T${row.time || '00:00'}:00+08:00`)
}

export function calendarOptions(row: AgendaRow, minutes: number, now = Date.now()) {
  if (row.demo || row.done || row.exportable === false || !validDay(row.date))
    throw new Error('该事项目前不能添加到手机日历。')
  if (!Number.isSafeInteger(minutes) || minutes < -1 || minutes > 1440)
    throw new Error('请选择有效的提醒时间。')
  const startTime = calendarStart(row) / 1000
  if (minutes > 0 && startTime * 1000 > now && (startTime - minutes * 60) * 1000 <= now)
    throw new ExpiredCalendarAlarm('这个提醒时间已过，请重新选择并确认。')
  const endTime = row.end ? Date.parse(`${row.date}T${row.end}:00+08:00`) / 1000 : startTime
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime < startTime
    || (row.time || minutes >= 0 ? (startTime - Math.max(0, minutes) * 60) * 1000 <= now : (startTime + 86400) * 1000 <= now)) {
    throw new Error('这个提醒时间已过，请重新选择。')
  }
  return {
    title: row.title,
    ...(row.place ? { location: row.place } : {}),
    allDay: !row.time,
    startTime,
    ...(row.end ? { endTime } : {}),
    alarm: minutes >= 0,
    alarmOffset: Math.max(0, minutes) * 60,
  }
}

type CalendarSettingsTarget = 'system' | 'mini-program'

export class CalendarWriteError extends Error {}
export class CalendarPermissionError extends CalendarWriteError {
  readonly settings?: CalendarSettingsTarget

  constructor(message: string, settings?: CalendarSettingsTarget) {
    super(message)
    this.settings = settings
  }
}

async function calendarWriteFailure(message: string) {
  if (/cancel/i.test(message))
    return new Error('已取消写入，站内日程已保留。')

  try {
    if (wx.getAppAuthorizeSetting?.().phoneCalendarAuthorized === 'denied') {
      return new CalendarPermissionError(
        '手机系统未允许微信使用日历。请在手机设置中允许微信访问日历，再回来重试。站内日程已保留。',
        typeof wx.openAppAuthorizeSetting === 'function' ? 'system' : undefined,
      )
    }
  }
  catch { /* The system authorization query can be unavailable on older clients. */ }

  if (typeof wx.getSetting === 'function') {
    try {
      const denied = await new Promise<boolean>((resolve) => {
        wx.getSetting({
          success: result => resolve(result.authSetting?.['scope.addPhoneCalendar'] === false),
          fail: () => resolve(false),
        })
      })
      if (denied) {
        return new CalendarPermissionError(
          '小程序没有日历权限。请在小程序设置中允许添加到日历，再回来重试。站内日程已保留。',
          typeof wx.openSetting === 'function' ? 'mini-program' : undefined,
        )
      }
    }
    catch { /* Keep the original write failure when the permission query fails. */ }
  }

  return new CalendarWriteError('写入手机日历失败，请检查微信的日历权限和系统日历是否可用后重试。站内日程已保留。')
}

export function openCalendarSettings(target: CalendarSettingsTarget, onFailure: () => void) {
  try {
    if (target === 'system' && typeof wx.openAppAuthorizeSetting === 'function')
      wx.openAppAuthorizeSetting({ fail: onFailure })
    else if (target === 'mini-program' && typeof wx.openSetting === 'function')
      wx.openSetting({ fail: onFailure })
    else
      onFailure()
  }
  catch {
    onFailure()
  }
}

export function writePhoneCalendar(row: AgendaRow, minutes: number) {
  const options = calendarOptions(row, minutes)
  if (typeof wx === 'undefined' || typeof wx.addPhoneCalendar !== 'function')
    throw new CalendarWriteError('当前环境不支持写入。可在手机微信中重试，或复制后手动添加。')
  // The installed typings use a string for endTime. Keep the existing numeric
  // Unix seconds for explicit intervals only. Do not retry a native write.
  const calendar = wx as unknown as { addPhoneCalendar: (value: typeof options & { success: () => void, fail: (error: { errMsg?: string }) => void }) => void }
  return new Promise<void>((resolve, reject) => {
    function fail(error?: { errMsg?: string }) {
      void calendarWriteFailure(error?.errMsg || '').then(reject, reject)
    }
    try {
      calendar.addPhoneCalendar({ ...options, success: () => resolve(), fail })
    }
    catch {
      fail()
    }
  })
}

// The phone calendar can finish a write after an agenda page has been closed.
let calendarWritePending = false
const unrecordedCalendarWrites = new Map<string, string>()

export async function addAgendaToPhoneCalendar(key: string, row: AgendaRow, minutes: number, canRecord: () => boolean) {
  const receipt = receiptKey(row.id)
  const existing = readBook(key)
  if (calendarReceiptState(existing, row) === 'current')
    return { state: 'already', book: existing } as const
  if (calendarWritePending)
    return { state: 'busy' } as const

  const writeKey = JSON.stringify([key, receipt])
  const fingerprint = receiptStamp(row)
  calendarWritePending = true
  try {
    if (unrecordedCalendarWrites.get(writeKey) !== fingerprint) {
      await writePhoneCalendar(row, minutes)
      unrecordedCalendarWrites.set(writeKey, fingerprint)
    }
    if (canRecord()) {
      try {
        const book = updateBook(key, (current) => {
          current.exports[receipt] = fingerprint
        })
        unrecordedCalendarWrites.delete(writeKey)
        return { state: 'saved', book } as const
      }
      catch { /* Retry the local receipt without writing to the system calendar again. */ }
    }
    return { state: 'unrecorded' } as const
  }
  finally {
    calendarWritePending = false
  }
}
