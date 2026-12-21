import type { Course, LocalOccurrenceAdjustment, LocalOccurrenceChange, TimetableSettings } from '../types/timetable'
import { localDate, parseLocalOccurrenceChange, scheduleForDate, validLocalDateKey } from './timetable'

interface OccurrenceNoticeSource {
  mergedCourses: readonly Course[]
  settings: TimetableSettings
  getLocalOccurrence: (courseId: string, originalDate: string) => { course: Course, adjustment?: LocalOccurrenceAdjustment } | undefined
  coursesOnDate: (date: Date) => readonly Course[]
}

export interface AssistantOccurrenceDraft {
  id: string
  version: number
  courseId: string
  courseName: string
  originalDate: string
  originalStartSection: number
  originalEndSection: number
  change: LocalOccurrenceChange
  sourceText: string
}

type NoticeResult
  = | { status: 'ready', draft: AssistantOccurrenceDraft }
    | { status: 'review', reason: string }
    | { status: 'unrelated' }

interface DraftEntry {
  key: string
  expiresAt: number
  draft: AssistantOccurrenceDraft
  oldSources: string[]
}

const drafts = new Map<string, DraftEntry>()
const pending = new Map<string, object>()
const maxEntries = 8
const lifetime = 15 * 60 * 1000
const moveWords = '调至|调到|调整至|调整到|改至|改到|改为|移至'
const cancelWords = '停课(?!通知|安排)|取消(?:本次|这次)(?:课程|上课)'
const datePattern = /(\d{4})(?:\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]|-(\d{2})-(\d{2}))/g
const sectionPattern = /^[\s,:]*(?:的\s*)?第\s*(\d{1,2})(?:(?:\s*节)?\s*[-–—~至到]\s*(?:第\s*)?(\d{1,2}))?\s*节/
const uncertain = /暂定|暂拟|拟调整|待定|待确认|另行通知|可能|预计|尚未确定|如果|如遇|取消调课|恢复上课|恢复原安排|照常上课|是否停课|是否调课/
const negativeAction = /(?:不[再会得予要是]?|暂不|尚未|并未|并非|未|无需|无须|停止|取消)\s*$/

function review(reason: string): NoticeResult {
  return { status: 'review', reason }
}

function expire(now: number) {
  for (const [id, entry] of drafts) {
    if (entry.expiresAt <= now)
      drafts.delete(id)
  }
}

function copyDraft(draft: AssistantOccurrenceDraft): AssistantOccurrenceDraft {
  return { ...draft, change: { ...draft.change } }
}

export function peekAssistantOccurrenceDraft(id: string, now = Date.now()): AssistantOccurrenceDraft | undefined {
  expire(now)
  const draft = drafts.get(id)?.draft
  return draft ? copyDraft(draft) : undefined
}

export function clearAssistantOccurrenceDraft(id: string, version?: number, now = Date.now()): boolean {
  expire(now)
  const entry = drafts.get(id)
  return !!entry && (version === undefined || entry.draft.version === version) && drafts.delete(id)
}

async function randomToken(): Promise<string | undefined> {
  let bytes: Uint8Array | undefined
  try {
    bytes = globalThis.crypto?.getRandomValues(new Uint8Array(16))
  }
  catch {
    // A Mini Program can provide system randomness through wx below.
  }
  if (!bytes && typeof wx !== 'undefined' && typeof wx.getRandomValues === 'function') {
    const values = await new Promise<ArrayBuffer | undefined>((resolve) => {
      const waiting = setTimeout(resolve, 2500, undefined)
      function finish(value?: ArrayBuffer) {
        clearTimeout(waiting)
        resolve(value)
      }
      try {
        wx.getRandomValues({ length: 16, success: result => finish(result.randomValues), fail: () => finish() })
      }
      catch {
        finish()
      }
    })
    if (values?.byteLength === 16)
      bytes = new Uint8Array(values)
  }
  return bytes && Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
}

function datedSlot(text: string) {
  const dates = [...text.matchAll(datePattern)]
  if (dates.length !== 1)
    return
  const dateMatch = dates[0]!
  const leading = text.slice(0, dateMatch.index)
  const afterDate = text.slice(dateMatch.index + dateMatch[0].length)
  if (/\d$/.test(leading) || /^\d/.test(afterDate))
    return
  const month = dateMatch[2] ?? dateMatch[4]!
  const day = dateMatch[3] ?? dateMatch[5]!
  const date = `${dateMatch[1]}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  const section = afterDate.match(sectionPattern)
  if (!validLocalDateKey(date) || !section)
    return
  const tail = afterDate.slice(section[0].length)
  if (/(?:第\s*)?\d{1,2}\s*节/.test(tail))
    return
  return { date, startSection: Number(section[1]), endSection: Number(section[2] ?? section[1]), leading, tail }
}

function courseName(leading: string): string | undefined {
  const titles = [...leading.matchAll(/《([^《》]+)》|“([^“”]+)”/g)]
  if (titles.length > 1)
    return
  if (titles.length)
    return (titles[0]![1] ?? titles[0]![2])!.trim()
  return leading
    .replace(/^\s*(?:【(?:调课|停课|课程调整)通知】|(?:调课|停课|课程调整)通知[\s,:]*)/, '')
    .trimStart()
    .replace(/^课程(?:名称)?\s*:\s*/, '')
    .replace(/(?:原定|原计划|原安排|原上课时间|原日期)[\s,:]*$/, '')
    .trimEnd()
    .replace(/[,:]+$/, '')
    .trim()
}

function sameChange(previous: LocalOccurrenceChange | undefined, next: LocalOccurrenceChange, original: Course): boolean {
  if (previous?.kind !== next.kind)
    return false
  if (previous.kind === 'cancel' || next.kind === 'cancel')
    return true
  return previous.date === next.date && previous.startSection === next.startSection && previous.endSection === next.endSection
    && (previous.room ?? original.room ?? '') === (next.room ?? original.room ?? '')
}

export async function prepareAssistantOccurrenceNotice(text: string, source: OccurrenceNoticeSource, now = Date.now()): Promise<NoticeResult> {
  expire(now)
  const sourceText = text.trim()
  if (!sourceText)
    return { status: 'unrelated' }
  if (sourceText.length > 6000)
    return review('请截取单次调停课通知中需要核对的一段，最多 6000 字。')
  const normalized = sourceText.normalize('NFKC')
  const actions = [...normalized.matchAll(new RegExp(`(${moveWords})|(${cancelWords})`, 'g'))]
    .filter(match => !match[1] || !/(?:教室|地点|场地)\s*$/.test(normalized.slice(0, match.index)))
  if (!/调课|停课|补课|课程调整|恢复上课|照常上课/.test(normalized) && !(actions.length && /课程|课表|《|第\s*\d+\s*节/.test(normalized)))
    return { status: 'unrelated' }
  if (actions.length !== 1 || uncertain.test(normalized) || [...normalized.matchAll(/《[^《》]+》|“[^“”]+”/g)].length > 1)
    return review('通知包含多项或尚未确认的安排，请在课表手动核对。')
  const action = actions[0]!
  const leading = normalized.slice(0, action.index)
  if (negativeAction.test(leading))
    return review('这段通知说明原课可能照常或取消调整，请先核对。')
  const original = datedSlot(leading)
  const name = original && courseName(original.leading)
  if (!original || !name)
    return review('请补齐课程名、原上课日期和原节次，再整理这一次调整。')
  if (!/^[\s,:;。]*$/.test(original.tail))
    return review('原日期节次与调停课说明之间还有其他内容，请先核对它们是否对应同一次课程。')
  const matches = [...new Set(source.mergedCourses.filter(course => course.name.normalize('NFKC').trim() === name).map(course => course.id))]
    .flatMap((courseId) => {
      const originalOccurrence = source.getLocalOccurrence(courseId, original.date)
      if (!originalOccurrence || originalOccurrence.course.startSection !== original.startSection || originalOccurrence.course.endSection !== original.endSection)
        return []
      return [{ courseId, ...originalOccurrence }]
    })
  if (matches.length !== 1)
    return review(matches.length ? '本机课表有同名同节次课程，请在课表选中要改的那一次。' : '本机课表找不到同名、同日期且节次一致的课次，请先核对原安排。')
  const { courseId, course, adjustment } = matches[0]!
  const key = `${original.date}:${courseId}`
  const existing = Array.from(drafts.values()).find(entry => entry.key === key)
  if (existing?.oldSources.includes(sourceText))
    return review('同一课次已有更新的通知草稿，请查看最新安排。')
  function reviewUpdate(reason: string) {
    pending.delete(key)
    if (existing)
      drafts.delete(existing.draft.id)
    return review(reason)
  }

  const ending = normalized.slice(action.index + action[0].length)
  let change: LocalOccurrenceChange = { kind: 'cancel' }
  if (action[1]) {
    const target = datedSlot(ending)
    if (!target || /或|任选|二选一/.test(ending))
      return reviewUpdate('待核对新上课日期和节次，两项都有明确值后才能预填。')
    const date = localDate(target.date)
    if (scheduleForDate(date, source.settings).week === null)
      return reviewUpdate('新日期不在本学期可排普通课程的日期内，请核对。')
    const rooms = [...target.tail.matchAll(/(?:教学地点|上课地点|教室|地点|场地)([^,。;!?\n]*)/g)]
    const statedRoom = rooms[0]?.[1]?.trim().replace(/^(?:改为|改至|改到|[:为在])\s*/, '')
    if (rooms.length > 1 || (statedRoom && /(?:教室|地点|场地)\s*\S/.test(statedRoom)))
      return reviewUpdate('通知列出了多个新教室，请先核对。')
    const previousRoom = adjustment?.change.kind === 'move' ? adjustment.change.room ?? course.room : course.room
    const room = statedRoom && !/^(?:不变|同原教室|原教室)$/.test(statedRoom) ? statedRoom : previousRoom
    const parsed = parseLocalOccurrenceChange({ kind: 'move', date: target.date, startSection: target.startSection, endSection: target.endSection, room })
    if (parsed?.kind !== 'move')
      return reviewUpdate('新节次或教室填写不合法，请核对通知。')
    const blocked = source.coursesOnDate(date).some((other) => {
      const origin = other.localOccurrence
      const sameOccurrence = origin ? origin.courseId === courseId && origin.originalDate === original.date : other.id === courseId && parsed.date === original.date
      return !sameOccurrence && other.startSection <= parsed.endSection && other.endSection >= parsed.startSection
    })
    if (blocked)
      return reviewUpdate('新时段与本机课表已有课程冲突，请先核对。')
    change = parsed
  }
  else if ([...ending.matchAll(datePattern)].length) {
    return reviewUpdate('停课通知包含其他日期，请先核对影响的是哪一次课。')
  }
  if (sameChange(adjustment?.change, change, course))
    return reviewUpdate('本机课表已保存这一次的相同安排，无需重复提交。')
  if (existing?.draft.sourceText === sourceText && sameChange(existing.draft.change, change, course))
    return { status: 'ready', draft: copyDraft(existing.draft) }

  const ticket = {}
  let id = existing?.draft.id
  if (!id) {
    pending.set(key, ticket)
    if (pending.size > maxEntries)
      pending.delete(pending.keys().next().value!)
    id = await randomToken()
    if (pending.get(key) !== ticket)
      return review('这一次的通知已更新，请核对最新一份。')
    pending.delete(key)
    if (!id || drafts.has(id))
      return review('当前设备暂时无法打开确认草稿，可从本机课表手动处理。')
  }

  const draft: AssistantOccurrenceDraft = {
    id,
    version: (existing?.draft.version ?? 0) + 1,
    courseId,
    courseName: course.name,
    originalDate: original.date,
    originalStartSection: original.startSection,
    originalEndSection: original.endSection,
    change,
    sourceText,
  }
  const oldSources = existing ? [...existing.oldSources, existing.draft.sourceText].slice(-maxEntries) : []
  drafts.delete(id)
  drafts.set(id, { key, expiresAt: now + lifetime, draft, oldSources })
  if (drafts.size > maxEntries)
    drafts.delete(drafts.keys().next().value!)
  return { status: 'ready', draft: copyDraft(draft) }
}
