import type { CloudTransport } from '../../repositories/community/runtime'
import type { AssistantCourseDraft, AssistantTaskPlan, AssistantTaskReceipt } from './tool-state'
import { campusTaskScope, keepConfirmedCourseFields } from '../../../cloudfunctions/communityApi/lib/campus-task-scope.mjs'
import { ALL_WEEKS, SECTION_TIMES, WEEKDAYS } from '../../data/timetable'
import { dateKey } from '../../utils/calendar'
import { formatWeeks, localDate } from '../../utils/timetable'

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function boundedInteger(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max
}

const calendarChoice = /^(?:看(?:一下|看)?|查看|打?开|翻(?:一下|[看到开])?|切到|跳到|定位到)?(?:(?:公开)?[校日]历|日期)$/u
const courseChoice = /^(?:(?:本[机地])?(?:课表|课程(?:录入|预填)?|[录加添]课)|(?:预填|录入|添加|新增|[录加添记填])(?:一下)?(?:[一这那]门)?(?:本[机地])?(?:课程|课)|(?:把(?:[这那一]门)?(?:课程|课))?(?:[加添放存记写填][到进入]|录入)(?:本[机地])?课表)$/u
const calendarDay = /(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|[今明昨][天日]|[后前]天/gu
const calendarPeriod = /[上下本这]个?月|(?<!\d)(?:\d{4}年)?(?:1[0-2]|0?[1-9]|十[一二]?|[一二三四五六七八九])月(?!\d)|[上下本这]个?(?:周|星期|礼拜)[一二三四五六日天]/gu
const dateDetails = new RegExp(`^(?:日期(?:是|为)?[:：]?|就)?(?:${calendarDay.source})$`, 'u')
// Accept standalone schedule fields after the course clause without absorbing another request.
const scheduleDetails = /^(?:(?:星期|礼拜|[\d一二两三四五六七八九十日天从到至第每单双周节\s~—–-])+|(?:地点[是在]?|教室是|在)[\p{L}\d-]{1,24})$/u

type TaskMode = AssistantTaskPlan['mode']
type TaskChoice = { mode: TaskMode, question?: string } | { mode: 'clarify', question?: undefined }

const clarifyChoice = { mode: 'clarify' } as const

function choiceSubject(answer: string): string {
  const normalized = answer.normalize('NFKC').replace(/\s+|[。.!！?]+$/gu, '')
  const selection = normalized.replace(/^(?:那[么就]?|就)?(?:我[想要]?|请)?(?:先|优先)?(?:[帮替给]我)?/u, '').replace(/(?:吧|就好|好了?)$/u, '')
  const priority = /(?:优先|排在?第[一1]|先(?:[来走做办看]|处理)?|[放排]在?前面(?:[做办看]|处理)?)$/u
  const subject = priority.test(selection) ? selection.replace(priority, '').replace(/^把/u, '') : selection
  return subject.replace(/^(?:处理|办理?|做|弄|选择?)/u, '').replace(/(?:[这那](?:个|一?项|一?件事|一?步)|的事情?)$/u, '')
}

function selectedTask(answer: string): TaskMode | undefined {
  const target = choiceSubject(answer)
  if (calendarChoice.test(target.replace(/(?:先|优先)(?:打?开|翻[开到]?|显示)$/u, '')))
    return 'calendar'
  if (courseChoice.test(target))
    return 'course'
}

function selectedOrder(answer: string): number | undefined {
  const subject = choiceSubject(answer)
  const position = /^第([一二三四五六七八九十\d]+)[个项件步]?$/u.exec(subject)?.[1]
  if (position === '一' || position === '1' || /^前一[个项件步]$/u.test(subject))
    return 0
  if (position === '二' || position === '2' || /^后一[个项件步]$/u.test(subject))
    return 1
  if (position)
    return -1
}

function taskClauses(question: string): string[] | undefined {
  const clauses: string[] = []
  let start = 0
  const boundaries = /(?<quoted>「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*")|(?<unmatched>[「」『』“”"])|[，,；;。！？!?]+|同时|另外|然后|顺便|并且|以及|[再也](?=[帮替给]我|[请把]|要把)/gu
  for (const match of question.matchAll(boundaries)) {
    if (match.groups?.unmatched)
      return
    if (match.groups?.quoted)
      continue
    clauses.push(question.slice(start, match.index).trim())
    start = match.index + match[0].length
  }
  clauses.push(question.slice(start).trim())
  return clauses.filter(Boolean)
}

function deferredTask(clause: string): TaskMode | 'ordinal' | undefined {
  const normalized = clause.normalize('NFKC').replace(/\s+|[了吧]+$/gu, '')
  const trailing = normalized.replace(/(?:(?:先|暂时?)?(?:(?:不[要用]?|别)再?[动改做办看开录加存]|缓一缓|放一放|搁置)|(?:晚点|稍后|回头|等会儿?)再(?:[动改做办看开录加存弄]|处理))$/u, '')
  const subject = trailing !== normalized ? trailing : normalized.replace(/^(?:(?:先|暂时?)?(?:不[要用想]?|别)再?|先?暂缓)/u, '')
  if (subject !== normalized) {
    const target = subject.replace(/^把/u, '')
    return selectedTask(target) ?? (selectedOrder(target) !== undefined ? 'ordinal' : undefined)
  }
}

function hasSingleCalendarTarget(question: string, { allowPeriod = false } = {}): boolean {
  const normalized = question.normalize('NFKC').replace(/\s+/gu, '')
  const days = new Set(normalized.match(calendarDay)).size
  const periods = new Set(normalized.match(calendarPeriod)).size
  return days + periods === 1 && (allowPeriod || days === 1) && !/或|还是|任选|不确定|还没定/u.test(normalized)
}

function selectionWithDeferral(answer: string): TaskChoice | undefined {
  const clauses = taskClauses(answer)
  if (!clauses || clauses.length < 2)
    return
  const deferred = clauses.map(deferredTask)
  if (!deferred.some(Boolean))
    return
  // A postponement alone doesn't authorize starting the other task.
  if (clauses.length !== 2 || deferred.includes('ordinal') || Boolean(deferred[0]) === Boolean(deferred[1]))
    return clarifyChoice
  const other = clauses[deferred[0] ? 1 : 0]!
  const mode = selectedTask(other)
  if (mode)
    return deferred.includes(mode) ? clarifyChoice : { mode }
  const scope = campusTaskScope(other)
  if ((scope?.mode === 'course' || (scope?.mode === 'calendar' && hasSingleCalendarTarget(other, { allowPeriod: true }))) && !deferred.includes(scope.mode))
    return { mode: scope.mode, question: other }
  return clarifyChoice
}

export function resolveAssistantTaskChoice(previous: string, answer: string): TaskChoice | undefined {
  const namedMode = selectedTask(answer)
  const choice: TaskChoice | undefined = namedMode ? { mode: namedMode } : selectionWithDeferral(answer)
  if (choice?.mode === 'clarify' || choice?.question)
    return choice
  const order = choice ? undefined : selectedOrder(answer)
  const isPending = campusTaskScope(previous)?.mode === 'clarify'
  if (!choice && order === undefined) {
    const normalized = answer.normalize('NFKC').replace(/\s+|[。.!！?]+$/gu, '')
    if (isPending && /^(?:这?(?:两个|两项|两件事))?(?:随便|随意|任选)先?[开做选挑办]?(?:一个|一项)?[吧呢啊]?$/u.test(normalized))
      return clarifyChoice
    // An unclear reply must not act as a new, undated calendar request.
    if (isPending && campusTaskScope(answer)?.mode === 'calendar') {
      const requests = taskClauses(answer)?.filter(clause => campusTaskScope(clause)?.mode === 'calendar')
      if (requests?.length !== 1 || !hasSingleCalendarTarget(requests[0]!, { allowPeriod: true }))
        return clarifyChoice
    }
    return
  }
  const fallback = choice ?? clarifyChoice
  if (!isPending)
    return fallback
  const clauses = taskClauses(previous)
  if (!clauses)
    return fallback
  const branches = new Map<TaskMode, string>()
  let lastMode: TaskMode | undefined
  for (const clause of clauses) {
    const scope = campusTaskScope(clause)
    if (scope?.mode === 'calendar' || scope?.mode === 'course') {
      if (branches.has(scope.mode))
        return fallback
      branches.set(scope.mode, clause)
      lastMode = scope.mode
    }
    else if ((lastMode === 'course' && scheduleDetails.test(clause)) || (lastMode === 'calendar' && dateDetails.test(clause.normalize('NFKC').replace(/\s+/gu, '')))) {
      branches.set(lastMode, `${branches.get(lastMode)}，${clause}`)
    }
    else {
      return fallback
    }
  }
  const mode = choice?.mode ?? Array.from(branches.keys())[order ?? -1]
  const question = mode && branches.get(mode)
  if (branches.size !== 2 || !mode || !question || campusTaskScope(question)?.mode !== mode)
    return fallback
  if (mode === 'calendar' && !hasSingleCalendarTarget(question))
    return { mode }
  return { mode, question }
}

function readCourseDraft(value: unknown): AssistantCourseDraft | undefined {
  if (!object(value))
    return
  const { name, weekday, startPeriod, endPeriod, weeks, location } = value
  if ((name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 60))
    || (location !== undefined && (typeof location !== 'string' || !location.trim() || location.length > 60))
    || (weekday !== undefined && !boundedInteger(weekday, WEEKDAYS.length))
    || (startPeriod !== undefined && !boundedInteger(startPeriod, SECTION_TIMES.length))
    || (endPeriod !== undefined && !boundedInteger(endPeriod, SECTION_TIMES.length))
    || (typeof startPeriod === 'number' && typeof endPeriod === 'number' && endPeriod < startPeriod)
    || (weeks !== undefined && (!Array.isArray(weeks) || !weeks.length || weeks.length > ALL_WEEKS.length || !weeks.every(week => boundedInteger(week, ALL_WEEKS.length))))) {
    return
  }
  return {
    ...(typeof name === 'string' && { name }),
    ...(typeof location === 'string' && { location }),
    ...(typeof weekday === 'number' && { weekday }),
    ...(typeof startPeriod === 'number' && { startPeriod }),
    ...(typeof endPeriod === 'number' && { endPeriod }),
    ...(Array.isArray(weeks) && { weeks: [...new Set(weeks as number[])].sort((a, b) => a - b) }),
  }
}

export async function requestAssistantTask(transport: CloudTransport, question: string, mode: AssistantTaskPlan['mode'], previous?: AssistantTaskPlan): Promise<AssistantTaskPlan | undefined> {
  const reply = await transport('planCampusTask', { question, ...(previous && { previous }) })
  if (!object(reply) || reply.ok !== true || !object(reply.data) || reply.data.mode !== mode)
    return
  if (reply.data.mode === 'calendar') {
    const date = reply.data.date
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && dateKey(localDate(date)) === date)
      return { mode: 'calendar', date }
  }
  if (reply.data.mode === 'course') {
    const draft = readCourseDraft(reply.data.draft)
    if (draft)
      return { mode: 'course', draft: keepConfirmedCourseFields(question, draft) }
  }
}

export function missingCourseFields(draft: AssistantCourseDraft) {
  return [
    !draft.name && '课程名称',
    !draft.weekday && '星期',
    (!draft.startPeriod || !draft.endPeriod) && '节次',
    !draft.weeks?.length && '教学周',
  ].filter(Boolean)
}

export function courseDraftSummary(draft: AssistantCourseDraft) {
  return [
    draft.name,
    draft.weekday && WEEKDAYS[draft.weekday - 1],
    draft.startPeriod && draft.endPeriod && (draft.startPeriod === draft.endPeriod
      ? `第 ${draft.startPeriod} 节`
      : `第 ${draft.startPeriod}–${draft.endPeriod} 节`),
    draft.weeks?.length && formatWeeks(draft.weeks),
    draft.location,
  ].filter(Boolean).join(' · ')
}

export function assistantTaskText(plan: AssistantTaskPlan, receipt?: AssistantTaskReceipt) {
  if (receipt?.mode === 'calendar')
    return `校历已打开到 ${receipt.date}。`
  if (receipt?.mode === 'course')
    return `已保存到本机课表。\n${courseDraftSummary(receipt)}`
  if (plan.mode === 'calendar')
    return `打开校历到 ${plan.date}。`
  const known = courseDraftSummary(plan.draft)
  const missing = missingCourseFields(plan.draft)
  if (missing.length)
    return `${known ? `已记下 ${known}。\n` : ''}请补充${missing.join('、')}，我再帮你预填本机课表。`
  return `已准备课程。\n${known}\n打开表单核对后，由你点「保存课程」。`
}
