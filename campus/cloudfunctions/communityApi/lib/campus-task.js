const { reserveCall } = require('./campus-assistant')
const { includesProviderOptions } = require('./campus-request-scope.mjs')
const { campusTaskScope, courseDraftEvidence, explicitCourseValues, explicitCourseWeekdays, invalidCalendarDate, keepConfirmedCourseFields, privateTaskContent, selectedCalendarChange, spokenDateNumber } = require('./campus-task-scope.mjs')
const { record, text } = require('./validation')

const lookup = { mode: 'lookup' }
const calendarName = 'open_public_calendar'
const courseName = 'prepare_local_course'
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max
const bounded = (minimum, maximum) => ({ type: 'integer', minimum, maximum })
const courseFields = {
  name: { type: 'string', maxLength: 60, description: '学生亲自给出的课名原话' },
  weekday: bounded(1, 7),
  startPeriod: bounded(1, 12),
  endPeriod: bounded(1, 12),
  weeks: { type: 'array', items: bounded(1, 19), maxItems: 19, description: '学生明确给出的教学周。仅说每周二不能推出周次。' },
  location: { type: 'string', maxLength: 60, description: '学生亲自给出的上课地点原话' },
}
function definition(name, description, properties) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, additionalProperties: false } } }
}
const calendarTool = definition(calendarName, '定位公开校历。明确日期用date。相对或翻月用base（当日today、当前已选日期selected）与months/days偏移。只提月份定位到该月一日，可用day指定几号。', {
  date: { type: 'string', description: '明确的公历 YYYY-MM-DD；与其余参数互斥' },
  base: { type: 'string', enum: ['today', 'selected'] },
  months: bounded(-120, 120),
  days: bounded(-366, 366),
  day: bounded(1, 31),
})
const courseTool = definition(courseName, '准备本机手填课程，不查询或保存课程。仅传本句明示的字段，已有草稿由程序合并。未提供课程信息时传空对象。', courseFields)
const taskTools = { calendar: calendarTool, course: courseTool }
const prompt = '你是江粤校园的小粤。按用户本句从可用函数中选择一个，提出下一步。若无法确定其中一项或问题不适合这些函数，不调用。提议不表示已经打开、保存或办完。前态只用于延续，课程只传本句明示的字段。缺课程名、节次或教学周就省略相应字段，绝不猜默认值。星期一=1，星期日=7。数字节次不是教学周，单节起止相同，周次范围逐周展开。校历以提供的上海日期为今天，从已选日期往前或往后用 selected。'

function objectWithKeys(obj, keys) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).every(key => keys.includes(key))
}
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value))
    return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}
function calendarDate(args, today, selected) {
  if (!objectWithKeys(args, ['date', 'base', 'months', 'days', 'day']))
    return
  if (Object.hasOwn(args, 'date'))
    return Object.keys(args).length === 1 && validDate(args.date) ? args.date : undefined
  if (!['today', 'selected'].includes(args.base) || (args.base === 'selected' && !selected))
    return
  if ((args.months !== undefined && !integer(args.months, -120, 120)) || (args.days !== undefined && !integer(args.days, -366, 366)) || (args.day !== undefined && !integer(args.day, 1, 31)))
    return
  const anchor = args.base === 'today' ? today : selected
  const offset = new Date(`${anchor}T00:00:00.000Z`)
  if (args.months !== undefined)
    offset.setUTCMonth(offset.getUTCMonth() + args.months, 1)
  if (args.day !== undefined) {
    offset.setUTCDate(args.day)
    if (offset.getUTCDate() !== args.day)
      return
  }
  offset.setUTCDate(offset.getUTCDate() + (args.days || 0))
  const date = offset.toISOString().slice(0, 10)
  return validDate(date) ? date : undefined
}
function dateAfterDays(date, days) {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10)
}
function matchesExplicitDate(question, date, today, selected) {
  // Compare the proposed date with spoken month/day corrections too.
  const q = question.normalize('NFKC').replace(/(?<![一二三四五六七八九十])(?:[二三]?十[一二三四五六七八九]?|[一二三四五六七八九])(?=\s*[月日号])/gu, part => String(spokenDateNumber(part)))
  const dates = new Set(Array.from(
    q.matchAll(/(?<!\d)(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/gu),
    ([, year, month, day]) => `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`,
  ))
  if (dates.size)
    return dates.size === 1 && dates.has(date)
  const monthDays = new Set(Array.from(
    q.matchAll(/(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/gu),
    ([, month, day]) => `${month.padStart(2, '0')}-${day.padStart(2, '0')}`,
  ))
  if (monthDays.size)
    return monthDays.size === 1 && monthDays.has(date.slice(5))
  const compact = q.replace(/\s+/gu, '')
  const relative = compact.match(/(?:^|打开到?|回到|看|翻到|跳到|定位到)(今[天日]|明[天日]|昨[天日]|前天|后天)的?(?:校历|日历)?[呢吧啊。！？!?]*$/u)?.[1]
  const shifts = { 今: 0, 明: 1, 昨: -1, 前: -2, 后: 2 }
  if (relative)
    return dateAfterDays(today, shifts[relative[0]]) === date
  const change = selectedCalendarChange(question, selected)
  return !change || calendarDate({ base: 'selected', ...change }, today, selected) === date
}

function courseScheduleText(question, draft) {
  return question.normalize('NFKC').replace(/(?:课程名称?|课名|叫[作做]|地点)([^,。;\n]+)/gu, (clause, value) => {
    const labelValue = value.trim().replace(/^:\s*/u, '')
    return labelValue === draft.name?.normalize('NFKC') || labelValue === draft.location?.normalize('NFKC') ? '' : clause
  })
}
function matchesExplicitCourseFields(q, draft) {
  const evidence = courseDraftEvidence(q)
  const current = field => evidence.revised.has(field) ? evidence.text(field) : q
  const days = explicitCourseWeekdays(current('weekday'))
  if (days.size > 1 || (draft.weekday !== undefined && days.size && !days.has(draft.weekday)))
    return false
  const periods = explicitCourseValues(current('startPeriod'), '节', 12)
  if (periods.length > 1)
    return false
  if (periods.length === 1) {
    const values = periods[0]
    const first = values[0]
    const last = values.at(-1)
    if (!values.length || values.some((value, i) => value !== first + i)
      || (draft.startPeriod !== undefined && draft.startPeriod !== first)
      || (draft.endPeriod !== undefined && draft.endPeriod !== last)) {
      return false
    }
  }
  const weeks = explicitCourseValues(current('weeks'), '周', 19)
  if (weeks.length > 1 || weeks[0]?.some(Number.isNaN))
    return false
  if (!draft.weeks || !weeks.length)
    return true
  const mentioned = new Set(weeks[0])
  return mentioned.size === draft.weeks.length && draft.weeks.every(week => mentioned.has(week))
}
function validDraft(input) {
  if (!objectWithKeys(input, Object.keys(courseFields)))
    return false
  for (const value of [input.name, input.location]) {
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 60 || privateTaskContent(value) || /[\r\n]/u.test(value)))
      return false
  }
  for (const [key, max] of [['weekday', 7], ['startPeriod', 12], ['endPeriod', 12]]) {
    if (input[key] !== undefined && !integer(input[key], 1, max))
      return false
  }
  return !(input.startPeriod > input.endPeriod)
    && (input.weeks === undefined || (Array.isArray(input.weeks) && input.weeks.length > 0 && input.weeks.length <= 19 && input.weeks.every(n => integer(n, 1, 19)) && new Set(input.weeks).size === input.weeks.length))
}
function validPrevious(previous) {
  return (objectWithKeys(previous, ['mode', 'date']) && previous.mode === 'calendar' && validDate(previous.date))
    || (objectWithKeys(previous, ['mode', 'draft']) && previous.mode === 'course' && validDraft(previous.draft))
}
function courseProposal(args, draft, question) {
  if (!validDraft(args))
    return lookup
  const supplied = keepConfirmedCourseFields(question, args)
  const carried = keepConfirmedCourseFields(question, draft)
  if (args.weeks && !supplied.weeks && explicitCourseValues(courseDraftEvidence(question).text('weeks'), '周', 19).length === 1)
    return lookup
  const compact = value => value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase()
  for (const key of ['name', 'location']) {
    if (!supplied[key] || supplied[key] === carried[key] || compact(question).includes(compact(supplied[key])))
      continue
    if (key === 'location' && Object.keys(draft).length) {
      delete supplied.location
      continue
    }
    return lookup
  }
  const merged = { ...carried, ...supplied }
  const schedule = courseScheduleText(question, merged)
  // A model can put editor defaults into an otherwise well-formed call.
  // Keep missing fields missing until the student actually supplies them.
  const bareRange = /^[\d一二三四五六七八九十\s至到、,，~～—–-]+$/u.test(question)
  const evidence = {
    weekday: /周\s*[一二三四五六日天1-7]|星期|礼拜/u.test(schedule),
    startPeriod: /节/u.test(schedule) || (bareRange && carried.startPeriod === undefined),
    endPeriod: /节/u.test(schedule) || (bareRange && carried.endPeriod === undefined),
    weeks: /[\d一二三四五六七八九十单双全]\s*周|[全整]学期/u.test(schedule) || (bareRange && carried.endPeriod !== undefined),
  }
  for (const key of Object.keys(evidence)) {
    if (!evidence[key] && supplied[key] !== undefined) {
      if (carried[key] === undefined)
        delete merged[key]
      else
        merged[key] = carried[key]
    }
  }
  if (!validDraft(merged) || !matchesExplicitCourseFields(schedule, merged))
    return lookup
  if (merged.weeks)
    merged.weeks = [...merged.weeks].sort((a, b) => a - b)
  return { mode: 'course', draft: merged }
}
function createCampusTask(db, { complete, clock = Date.now }) {
  return async (input, actorKey) => {
    if (!complete)
      return lookup
    const args = record(input)
    if (includesProviderOptions(args))
      return lookup
    const question = text(args.question, 140)
    if (args.previous !== undefined && !validPrevious(args.previous))
      return lookup
    const scope = campusTaskScope(question, args.previous?.mode)
    if (scope?.mode !== 'calendar' && scope?.mode !== 'course')
      return lookup
    const context = scope.usePrevious && args.previous?.mode === scope.mode ? args.previous : undefined
    const previous = context?.mode === 'course'
      ? { ...context, draft: keepConfirmedCourseFields(question, context.draft) }
      : context
    const tool = taskTools[scope.mode]
    const now = clock()
    const today = new Date(now + 8 * 3600_000).toISOString().slice(0, 10)
    if (scope.mode === 'calendar' && invalidCalendarDate(question))
      return lookup
    const change = previous?.mode === 'calendar' && selectedCalendarChange(question, previous.date)
    if (change && !calendarDate({ base: 'selected', ...change }, today, previous.date))
      return lookup
    try {
      if (!await reserveCall(db, actorKey, now))
        return lookup
      const choice = await complete({
        tools: previous ? [tool] : Object.values(taskTools),
        tool_choice: 'auto',
        max_tokens: 256,
        messages: [
          { role: 'system', content: change ? `${prompt} 这是对已选日期的改口。selectedChange 是已经核对的函数参数，直接用它调用校历工具。不要自行改用今天的年份或把相对日期算成绝对日期。` : prompt },
          { role: 'user', content: JSON.stringify({ question, today, previous, ...(change && { selectedChange: { base: 'selected', ...change } }) }) },
        ],
      })
      const calls = choice?.message?.tool_calls
      if (choice?.finish_reason !== 'tool_calls' || !Array.isArray(calls) || calls.length !== 1)
        return lookup
      const [call] = calls
      if (call?.type !== 'function' || typeof call.id !== 'string' || !call.id.trim() || call.function?.name !== tool.function.name || typeof call.function.arguments !== 'string' || call.function.arguments.length > 1600)
        return lookup
      const values = JSON.parse(call.function.arguments)
      if (scope.mode === 'course')
        return courseProposal(values, previous?.draft || {}, question)
      const date = calendarDate(values, today, previous?.date)
      return date && matchesExplicitDate(question, date, today, previous?.date) ? { mode: 'calendar', date } : lookup
    }
    catch { return lookup }
  }
}

module.exports = { createCampusTask }
