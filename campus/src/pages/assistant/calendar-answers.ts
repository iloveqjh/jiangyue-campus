import type { AcademicCalendarEvent } from '../../types/calendar'
import type { CampusAnswer } from './answers'
import { MAKEUP_SCHEDULES } from '../../data/academic-schedule'
import { ACADEMIC_CALENDAR_EVENTS } from '../../data/calendar'
import { normalizeSearchText } from '../../utils/campus-query'
import { directoryQuery } from './unified-query'

const events = ACADEMIC_CALENDAR_EVENTS.filter(item => !item.isDemo)
const calendarYears = [...new Set(events.map(event => event.startDate.slice(0, 4)))]
const holiday = events.find(event => event.type === 'holiday' && /中秋|国庆/.test(event.title))
const returnDay = events.find(event => event.title.includes('返校'))
const winter = events.find(event => event.type === 'vacation' && event.title.includes('寒假'))
const exams = events.find(event => event.type === 'exam')
const registration = events.find(event => event.title.includes('新生报到'))
const term = events.find(event => event.type === 'term')
const dayMs = 86400000
const digits = '零一二三四五六七八九'
const holidays = /中秋|国庆|十一(?:假|长假|放假)/
const termStart = /正式(?:开课|上(?:第[一1][节堂])?课)|秋季.{0,14}上课/
const examPeriod = /集中考试|考试周|期末(?:考试|.{0,14}周考(?![勤研证核])|考(?:定?在)?第?[几哪]周)/
const schoolTerm = /开学典礼|报到|寒假|元旦/
const schedule = /补课|调课|调休|上不上|停课|上课|补周|挪到|调到/
const followUp = /^(?:那[么天]?|所以|说错了|(?:回来|返校|回校)后?|放完假)?[,，]?(?:我是?问)?(?:\d{1,2}[号日]|几号|哪天|什么时候|何时|多久|到(?:几号|哪一?天|什么时候)|恢复(?:正常)?(?:上课|教学)|放到|一共|放几天|(?:第一个|头个|最后一个)(?:周|星期|礼拜)|不用|[几哪]月[几哪]号)/
const makeupCorrection = /^(?:我?(?:刚才?)?(?:[看说记搞]错|记岔)了?[,，]?)?[那我]?[想要是]?(?:[问查找看]|改成|换成)?(?:\d{1,2}月)?\d{1,2}[号日](?:那[次天个])?[呢呀啊吗?。!]*$/
const relativeDays = ['前天', '昨天', '今天', '明天', '后天']

function calendarNumber(label: string) {
  const [start = '', end] = label.split('十')
  if (end === undefined)
    return String(digits.indexOf(start))
  return String((digits.indexOf(start) || 1) * 10 + digits.indexOf(end))
}

function calendarText(input: string) {
  return input.normalize('NFKC')
    .replace(/(?:[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])(?=[月日号])/g, calendarNumber)
    .replace(/月([一二三]?十[一二三四五六七八九]?|[一二三四五六七八九])(?=放假|那天|当天|的课|补课|上课|提前|周|星期|礼拜)/g, (_, day) => `月${calendarNumber(day)}日`)
}

function weekShift(q: string) {
  const shift = /(?:往|向)([前后])([一二三四五六七八九两1-9])个?(?:周|星期|礼拜)/.exec(q)
  if (shift) {
    const count = shift[2]!.replace('两', '二')
    return (shift[1] === '前' ? -1 : 1) * (Number(count) || digits.indexOf(count))
  }
  const adjacent = /(?:^|[^最])([上下前后])(?:一个?|个)(?:周|星期|礼拜)/.exec(q)?.[1]
  return adjacent ? (/[上前]/.test(adjacent) ? -1 : 1) : 0
}

function asksMakeupDate(q: string) {
  if (/每周|每个?星期|[单双]周|以后都/.test(q) && /怎么|如何|怎样|咋/.test(q) && !/校历|补课|调休/.test(q))
    return false
  if (/[按照](?:哪一?天|几号|(?:哪个)?(?:周|星期|礼拜)几)补课/.test(q))
    return false
  const moved = /[改换]到了?(?:哪一?[天日周]|几[号月]|什么时候|啥时候|何时|[上下这本]?(?:周|星期|礼拜)|[昨今明后前]天|\d)/.test(q)
  return /课/.test(q) && (moved || /挪到|调到|补到|提前到|(?:什么时候|啥时候|何时|哪一?天|几号|(?:周|星期|礼拜)几)[再才要]?补(?:[课上回]|[呢呀啊吗?。!]*$)/.test(q))
}

// Only a question about which day's timetable applies can bypass a record lookup.
export function asksMakeupSource(q: string, timetableOnly = false) {
  if (!timetableOnly && /借(?:用|了|的是)?(?:周|星期|礼拜)[一二三四五六日天几].{0,10}课/.test(q))
    return true
  // An optional request for the source does not change the direction of a makeup date.
  const base = q.replace(/[,，?？。](?:有(?:没有)?|有无|能(?:不能)?看下?|可以看下?)?(?:学校)?(?:通知|公告|通告|出处|依据)(?:能看|可以看|吗|呢)?[?？。!]*$/, '')
  const phrase = /(?:[按照补](?:的是|的|是)?(?:原来)?|上原[来定])(?:哪一?天|几号|哪一?个(?:周|星期|礼拜)|(?:周|星期|礼拜)几)(?:的|那一?[份张])?(课程?表|课|上课|上?[呢呀啊吗?。!]*$)/.exec(base)
  return !!phrase && (!timetableOnly || (!!phrase[1]?.endsWith('表') && !/课程?表/.test(q.replace(phrase[0], ''))))
}

const peer = /朋友|同学|室友|舍友|同桌|他人|别人|[他她]的/

export function peerMakeupScope(q: string) {
  if (!peer.test(q) || !asksMakeupSource(q, true))
    return
  return /校历|学校统一|全校/.test(q) && !/具体|个人|本人|第.{1,3}节|地点|教室|课室|去哪|哪[里儿]|还有|顺便|另外|成绩|排课/.test(q)
    ? 'calendar'
    : 'private'
}

function betweenRegistrationAndTerm(q: string) {
  return /报到/.test(q) && /正式上课/.test(q) && /中间|之间/.test(q)
}

function previousMakeup(previous?: AcademicCalendarEvent) {
  return MAKEUP_SCHEDULES.find(row => row.actualDate === previous?.startDate)
}

// The source card always opens the actual makeup date. A day-only correction
// can instead refer to the original lesson, including after another correction.
function correctedOriginal(previous?: AcademicCalendarEvent, question = '') {
  const plan = previousMakeup(previous)
  if (!plan)
    return
  const q = calendarText(question.replace(/\s+/g, ''))
  const day = makeupCorrection.test(q) && /(\d+)[号日]/.exec(q)?.[1]?.padStart(2, '0')
  if (asksMakeupDate(q) || (day && plan.sourceDate.endsWith(day) && !plan.actualDate.endsWith(day)))
    return plan.sourceDate
}

function continuesEvent(q: string, previous?: AcademicCalendarEvent) {
  return followUp.test(q) || (!!holiday && previous === holiday
    && /^(?:完了|结束|放完假)以?后.{0,8}(?:回来|返校|回校|恢复(?:正常)?(?:上课|教学))/.test(q))
}

function vacationQuestion(q: string, previous?: AcademicCalendarEvent) {
  if (!/寒假/.test(q) && !(previous && previous === winter))
    return
  if (/报到|返校|注册|开学|回校/.test(q) && /寒假|假后|放完假|下学期|第二学期/.test(q))
    return 'return'
  if (/包车/.test(q) && /出发|发车|班次|几点|时间|时刻/.test(q))
    return 'coach'
  if (/留宿|留校住宿|住校|宿舍.{0,10}住/.test(q) && /允许|能|可以|资格|安排|可否|怎么办|办理/.test(q))
    return 'stay'
}

function asksPersonalLesson(q: string) {
  return /[这那当]一?[天日]/.test(q) && /第.{1,3}大?节|教室|上课地点|教学楼|实训楼/.test(q)
}

function asksEventDate(q: string) {
  return q.includes('校历') && /哪一?天|几号|什么日期|什么时候|何时/.test(q) && !/[点选翻跳].{0,8}(?:哪天|日期)/.test(q)
}

function asksTermLength(q: string) {
  return /(?:学期|[春秋]季|校历|教学日历).{0,14}(?:几|多少)个?(?:教学)?周|(?:几|多少)个?(?:教学)?周.{0,12}(?:整个|完整|全)学期|教学周数[是有为]?多少/.test(q)
    && !/新建|创建|自定义|本机|设置|填|修改|上限|最多|管理|第几|剩|还有|已经|过了|已过|上了|实习|课程|门课/.test(q)
    && (!/到(?:今天|现在)|截至|目前/.test(q) || /(?:整个|完整|全)学期/.test(q))
}

function calendarIntent(q: string, previous?: AcademicCalendarEvent) {
  if (peer.test(q) && peerMakeupScope(q) !== 'calendar')
    return false
  if (/图书馆|驿站|快递|食堂|饭堂|校车|公交|高铁|自习室|开放|营业|关门|开门|成绩|我的课|老师|请假|申请|网课|资料|材料|证件|视频|复习课|习题|入口|按钮|小程序|签到|补习班|培训班|报名|截止|比赛|讲座|收费|多少钱/.test(q))
    return false
  if (vacationQuestion(q, previous))
    return true
  if (/宿舍|考场|座位|[四六]级|cet-?[46]|加到日程/i.test(q))
    return false
  if (previousMakeup(previous) && (makeupCorrection.test(q) || weekShift(q) || asksPersonalLesson(q) || /补一?天/.test(q)))
    return true
  if (/在哪|哪[里儿]|地点|教室/.test(q) || (/活动/.test(q) && !betweenRegistrationAndTerm(q)))
    return false
  if (/几点/.test(q))
    return /集中考试|考试周|期末考试|开学典礼|正式上课/.test(q)
  if (/考试/.test(q) && /[上下]午|第.{1,3}场|场次/.test(q))
    return true
  const asksSchedule = schedule.test(q) || asksMakeupDate(q) || asksMakeupSource(q)
  if (asksEventDate(q) || asksTermLength(q) || (examPeriod.test(q) && /周考|停(?:正常|普通)课|(?:正常|普通)课程?.{0,4}停/.test(q)))
    return true
  return asksSchedule || ((termStart.test(q) || schoolTerm.test(q) || examPeriod.test(q) || holidays.test(q) || (!!previous && continuesEvent(q, previous)))
    && /日期|[几哪](?:[天号日月周两]|一[天日]|个周)|时间|什么时候|何时|多久|多长|啥时|开始|结束|放假|返校|开学|学期|[前昨今明后]天|不用上|还上|现在|还算|算不算|多少[周天]|安排|通知|\d{1,2}[号日]/.test(q))
}

export function isCalendarQuestion(q: string, previousId?: string) {
  return calendarIntent(calendarText(q), events.find(event => event.id === previousId))
}

function dateLabel(key: string) {
  return key.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, '$1年$2月$3日')
}

function eventDates(event: AcademicCalendarEvent) {
  return dateLabel(event.startDate) + (event.endDate ? `至${dateLabel(event.endDate)}` : '')
}

function facts(event: AcademicCalendarEvent) {
  const period = eventDates(event)
  const note = event.type === 'exam'
    ? `校历未列出单科和个人考试日期、场次。${event.note?.replace(/^用户明确确认[：:]/, '按当前课表规则，') ?? ''}`
    : event.note ?? ''
  return `${event.title}，${period}。${note}`
}

function answer(text: string, ...rows: AcademicCalendarEvent[]): CampusAnswer {
  return answerOn(undefined, text, ...rows)
}

// Each card quotes only its own entry and links to a day within that entry.
function answerOn(day: string | undefined, text: string, ...rows: AcademicCalendarEvent[]): CampusAnswer {
  return {
    text,
    sources: rows.map((event) => {
      const metadata = ['校历', ...(event.source ? [event.source.replace('（用户提供资料）', '')] : [])]
      const calendarDate = day && event.endDate && inside(event, day) ? day : undefined
      return { type: 'calendar-event', sourceId: event.id, id: `calendar-event:${event.id}`, title: event.title, snippet: facts(event), metadata, relevance: 3, calendarDate }
    }),
  }
}

function calendarTitleKey(input: string) {
  return normalizeSearchText(directoryQuery(input))
}

const titledEvents = events.map(event => ({ event, key: calendarTitleKey(event.title) }))

export function calendarTitleAnswer(input: string): CampusAnswer | undefined {
  const key = calendarTitleKey(input)
  const matches = titledEvents.filter(row => row.key === key).map(row => row.event)
  if (!matches.length)
    return
  const result = answer(matches.length === 1 ? facts(matches[0]!) : '校历有多条同名安排，请按日期选择。', ...matches)
  for (const [i, source] of result.sources.entries()) {
    const dates = eventDates(matches[i]!)
    source.snippet = matches.length === 1 ? dates : ''
    if (matches.length > 1)
      source.metadata.unshift(dates)
  }
  return result
}

function daysBetween(from: string, to: string) {
  return (Date.parse(to) - Date.parse(from)) / dayMs
}

function inside(event: AcademicCalendarEvent, key: string) {
  return event.startDate <= key && key <= (event.endDate ?? event.startDate)
}

function holidayDay(event: AcademicCalendarEvent, key: string) {
  const day = dateLabel(key)
  const name = event.title
  const showReturn = event === holiday && returnDay && event.endDate && daysBetween(event.endDate, returnDay.startDate) === 1
    && (key === event.endDate || key === returnDay.startDate)
  const position = key === event.startDate ? '第一天' : key === event.endDate ? '最后一天' : ''
  const text = !inside(event, key)
    ? `${day}不在校历列出的${name}范围内。`
    : position ? `${day}是${name}的${position}。` : `${day}在${name}期间。`
  if (showReturn && returnDay) {
    const rows = key === returnDay.startDate ? [returnDay, event] : [event, returnDay]
    return answerOn(key, `${text}${dateLabel(returnDay.startDate)}恢复正常教学。`, ...rows)
  }
  return answerOn(key, inside(event, key) ? text + (event.note ?? '') : text + facts(event), event)
}

function vacationCountdown(event: AcademicCalendarEvent, today: string) {
  const until = daysBetween(today, event.startDate)
  if (until > 0)
    return answer(`寒假从${dateLabel(event.startDate)}开始，距今天还有 ${until} 天。`, event)
  if (event.endDate && today <= event.endDate)
    return answer(`寒假到${dateLabel(event.endDate)}结束，含今天还剩 ${daysBetween(today, event.endDate) + 1} 天。`, event)
  return answer('当前校历列出的寒假已结束，下一次安排请等学校通知。', event)
}

function makeupOn(key?: string) {
  return events.find(event => event.startDate === key && event.type === 'adjustment')
}

function saturday(q: string, prior?: AcademicCalendarEvent) {
  const first = /(?:头|第一)个/.test(q) && (holidays.test(q) || (prior && prior === returnDay))
  const lastMonth = /最后/.test(q) && /(\d{1,2})月/.exec(q)?.[1]
  return makeupOn(MAKEUP_SCHEDULES.find(({ actualDate }) => {
    const date = new Date(actualDate)
    if (date.getUTCDay() !== 6)
      return false
    if (first && holiday?.endDate) {
      const days = daysBetween(holiday.endDate, actualDate)
      return days > 0 && days <= 7
    }
    return lastMonth && date.getUTCMonth() + 1 === Number(lastMonth)
      && new Date(date.getTime() + 7 * dayMs).getUTCMonth() !== date.getUTCMonth()
  })?.actualDate)
}

function makeupDay(suffix: string, year: string | undefined, byOriginalDay: boolean, forPeer: boolean, weekday?: string) {
  // Only a makeup entry establishes either direction. A holiday on the
  // original day, for example, does not say which lessons to attend.
  const key = byOriginalDay ? 'sourceDate' : 'actualDate'
  const matches = (date: string) => date.endsWith(suffix) && (!year || date.startsWith(year))
  const plan = MAKEUP_SCHEDULES.find(row => matches(row[key]))
  const back = !byOriginalDay && returnDay && matches(returnDay.startDate) ? returnDay : undefined
  const date = plan?.[key] ?? back?.startDate
  if (weekday && date && '日一二三四五六'[new Date(date).getUTCDay()] !== weekday)
    return answer('日期和星期对不上，请先核对要查的日期。')
  const event = makeupOn(plan?.actualDate)
  if (event)
    return answer(facts(event) + (forPeer ? '校历不能确认他人的个人课程。' : ''), event)
  if (back)
    return answer(`${dateLabel(back.startDate)}${back.title}，未列为调休补课日。`, back)
  const day = year ? dateLabel(year + suffix) : suffix.slice(1).replace(/^0?(\d+)-0?(\d+)$/, '$1月$2日')
  return answer(`${day}未列在当前调休补课表中，不能确认当天是否另有临时安排，请核对学校最新通知。`)
}

export function answerCalendarQuestion(input: string, now: Date, previousId?: string, previousQuestion?: string): CampusAnswer | undefined {
  const schoolNow = now.getTime() + 8 * 3600000
  const q = calendarText(input)
    .replace(/([去今明])年/g, (_, when) => `${new Date(schoolNow).getUTCFullYear() + '去今明'.indexOf(when) - 1}年`)
    .replace(/(^|\D)(\d{2})(?=年)/g, (_, prefix, short) => prefix + (calendarYears.find(year => year.endsWith(short)) ?? short))
  const previous = events.find(event => event.id === previousId)
  if (!calendarIntent(q, previous))
    return
  const byOriginalDay = asksMakeupDate(q)
  const byActualDay = asksMakeupSource(q)
  const sameMakeup = byActualDay && /^(?:那[么天次]?|所以)?[,，]?(?:是|要)?[按照补]/.test(q) && previousMakeup(previous)
  const corrected = previousMakeup(previous) && makeupCorrection.test(q)
  const prior = (continuesEvent(q, previous) && !asksTermLength(q)) || sameMakeup || corrected ? previous : undefined
  const date = /(?:^|\D)(?:(\d{4})[年/.-])?(\d{1,2})[月/.-](\d{1,2})(?:[号日]|(?!\d))/.exec(q)
  const months = q.match(/\d+(?=月)/g)
  const dayNumbers = q.match(/\d+(?=[号日])/g)
  const days = relativeDays.filter(label => q.includes(label))
  if (!days.length && !date && /现在(?:还|已经?)?(?:[算是在]|开始)/.test(q) && /寒假|集中考试|考试周/.test(q))
    days.push('今天')
  const week = previousMakeup(previous) && weekShift(q)
  if ((months?.length ?? 0) > 1 || (dayNumbers?.length ?? 0) > 1 || days.length + Number(!!date || (!!months && !!dayNumbers)) + Number(!!week) > 1
    || (date && /\d{1,2}(?:[号日]|[月/.-]\d{1,2})/.test(q.slice(date.index + date[0].length)))) {
    return answer('请先选一个日期，分别核对校历安排。')
  }
  // A relative week uses the cited makeup day. A supplied day number must agree.
  const shifted = days[0]
    ? new Date(schoolNow + (relativeDays.indexOf(days[0]) - 2) * dayMs)
    : week && previous ? new Date(Date.parse(previous.startDate) + 7 * week * dayMs) : undefined
  if (shifted && dayNumbers && shifted.getUTCDate() !== Number(dayNumbers[0]))
    return answer('周次和日期对不上，请先核对要查的日期。')
  const weekday = /(?:周|星期|礼拜)([一二三四五六日天])/.exec(q.split(/[按照借补]/)[0]!)?.[1]?.replace('天', '日')
  const month = date?.[2] ?? months?.[0]
  const day = date?.[3] ?? dayNumbers?.[0]
  const original = corrected && !month ? correctedOriginal(prior, previousQuestion) : undefined
  let inherited = original ?? prior?.startDate
  if (!month && day && prior?.endDate && prior.startDate.slice(0, 7) !== prior.endDate.slice(0, 7)) {
    if (prior !== holiday || !returnDay || daysBetween(prior.endDate, returnDay.startDate) !== 1
      || !returnDay.startDate.endsWith(day.padStart(2, '0')) || !(byActualDay || /补课/.test(q)) || byOriginalDay) {
      return answer('这段安排跨月，请告诉我是几月几号。')
    }
    inherited = returnDay.startDate
  }
  const selectedMonth = month ?? (day && inherited?.slice(5, 7))
  const suffix = shifted?.toISOString().slice(4, 10) ?? (selectedMonth && day && `-${selectedMonth.padStart(2, '0')}-${day.padStart(2, '0')}`)
  // An autumn term starts in one year, while its exams and winter break may be in the next.
  const schoolYear = /(?:^|\D)(\d{4})年?(?:秋|第[一1]学期|(?:[-~至到](\d{2}|\d{4}))?学年)/.exec(q)
  const calendarPart = schoolYear ? q.replace(schoolYear[0], '') : q
  const year = date?.[1] ?? /(?:^|\D)(\d{4})(?![\d级])/.exec(calendarPart)?.[1]
  const askedYear = year ?? shifted?.toISOString().slice(0, 4) ?? (!month && day ? inherited?.slice(0, 4) : undefined)
  const cohort = /(\d{2,4})级/.exec(q)?.[1]
  const termText = cohort && examPeriod.test(q) ? q.replace('大一上学期', '第一学期') : q
  const termQuestion = examPeriod.test(q) && exams?.endDate && schoolNow <= Date.parse(exams.endDate) + dayMs
    ? termText.replace(/下个?学期(?:开学)?之?前/, '')
    : termText
  const unknown = () => answer('当前收录的校历还不能确认你问的学期安排，请按对应学期的学校通知核对。')
  const service = vacationQuestion(q, previous)
  if (service === 'return')
    return answer('当前校历不能确认寒假后返校报到、注册或正式上课的时间，请核对学校新学期通知。')
  if (schoolYear && (!term?.startDate.startsWith(schoolYear[1]!) || (schoolYear[2] && !exams?.startDate.slice(0, 4).endsWith(schoolYear[2]))))
    return unknown()
  if (/[上下]学年|[上下]个?学期|第[二2]学期|春季?学期|年春(?!节)/.test(termQuestion) || (cohort && !registration?.title.includes(`${cohort}级`)))
    return unknown()
  if (!askedYear && /[前后〇零一二三四五六七八九十\d]年/.test(calendarPart))
    return answer('请先写明四位年份，再核对校历安排。')
  if (suffix) {
    // Without a year only reject impossible month/day pairs. The matched event checks its own year below.
    const key = (askedYear ?? '2000') + suffix
    if (!Number.isFinite(Date.parse(key)) || new Date(key).toISOString().slice(0, 10) !== key)
      return answer('请先核对日期，月份或日数无效。')
    if (askedYear && weekday && '日一二三四五六'[new Date(key).getUTCDay()] !== weekday)
      return answer('日期和星期对不上，请先核对要查的日期。')
  }
  if (betweenRegistrationAndTerm(q) && registration?.endDate && term) {
    const middle = events.filter(item => item.startDate > registration.endDate! && (item.endDate ?? item.startDate) < term.startDate)
    if (middle.length !== 1 || (askedYear && !registration.startDate.startsWith(askedYear)))
      return unknown()
    return answer(facts(middle[0]!), middle[0]!)
  }
  if (!suffix && previous && previousMakeup(previous) && asksPersonalLesson(q))
    return answer(`校历只能说明${dateLabel(previous.startDate)}的调休补课安排，不能确认你个人的课次和教室。请核对本人课表和学院通知。`, previous)
  if (suffix && (byOriginalDay || byActualDay || week || corrected || /补课|补一?天/.test(q)))
    return makeupDay(suffix, askedYear, byOriginalDay || !!original, peer.test(q), weekday)
  if (!suffix && (byOriginalDay || byActualDay) && !sameMakeup && !/(?:周|星期|礼拜)六/.test(q)) {
    // A notice can supply its own date. Let the published directory check it first.
    if (/通知|公告|通告/.test(q))
      return
    return answer(byOriginalDay ? '原来那节课是几月几号？确认原日期后才能核对补课日。' : '要查几月几号的补课安排？请写明月日。')
  }

  let event: AcademicCalendarEvent | undefined
  let extra = ''
  if (service === 'coach')
    return answer('当前校历未列出学校包车的出发时间，请核对学校或学院的乘车通知。')
  if (/寒假/.test(q) || service || (prior && prior === winter)) {
    event = winter
    if (event && !service && !date && !year && (!days.length || days[0] === '今天')
      && /距离?|还[有剩]|倒计时/.test(q) && /几天|多少天|多久/.test(q)) {
      return vacationCountdown(event, new Date(schoolNow).toISOString().slice(0, 10))
    }
    if (event && askedYear && !event.startDate.startsWith(askedYear))
      return unknown()
    if (event && service === 'stay')
      return answer('校历只列出了寒假日期，未说明留宿资格和办理办法。请核对学校的假期住宿通知。', event)
    if (event && exams?.endDate && /考试/.test(q) && /中间|之间|相隔|间隔|整天/.test(q)) {
      const gap = daysBetween(exams.endDate, event.startDate) - 1
      if (gap < 0)
        return unknown()
      return answerOn(exams.endDate, `集中考试于${dateLabel(exams.endDate)}结束，${dateLabel(event.startDate)}开始寒假，中间${gap ? `相隔${gap} 个整天` : '没有空出的整天'}。个人考完的时间要看本人考试安排。`, exams, event)
    }
    if (/开学|新学期|上课|返校|注册/.test(q) || termStart.test(q))
      extra = '暂不能确认下学期的返校、注册或上课日期，请看学校最新通知。'
    else if (event?.endDate && /几天|多少天|一共|多长|多久|首尾|头尾/.test(q))
      extra = `含首尾共 ${daysBetween(event.startDate, event.endDate) + 1} 天。`
  }
  else if (/(?:周|星期|礼拜)六/.test(q) && !suffix && (schedule.test(q) || byActualDay)) {
    event = saturday(q, prior)
  }
  else if (/元旦/.test(q)) {
    event = events.find(item => item.title === '元旦')
  }
  else if (examPeriod.test(q) || (suffix && /考试/.test(q))) {
    event = exams
  }
  else if (/开学典礼/.test(q)) {
    event = events.find(item => item.title.includes('开学典礼'))
    if (event && registration && /报到/.test(q)) {
      if (/老生/.test(q) || (askedYear && !registration.startDate.startsWith(askedYear)))
        return unknown()
      const time = /几点/.test(q) ? '校历未列出具体时刻，请核对学校通知。' : ''
      const afterRegistration = /报到(?:完|结束|[以之]?后).{0,14}开学典礼/.test(q)
      if (afterRegistration && !suffix && !/分别|各[是自在]|同一天|相隔|之间|两[天项]|差几天/.test(q))
        return answer(facts(event) + time, event)
      return answerOn(suffix ? registration.startDate.slice(0, 4) + suffix : undefined, facts(registration) + facts(event) + time, registration, event)
    }
  }
  else if (/报到/.test(q) && /新生|级|开学/.test(q)) {
    event = registration
  }
  else if (holidays.test(q) || (prior && prior === holiday)) {
    event = !suffix && /回来|返校|回校|恢复|正式开课/.test(q) ? returnDay : holiday
  }
  else if (suffix) {
    event = events.find(row => row.startDate.slice(4) <= suffix && (row.endDate ?? row.startDate).slice(4) >= suffix)
  }
  else if (termStart.test(q) || asksTermLength(q)) {
    event = term
    if (/第[一1][节堂]课/.test(q))
      extra = '个人首节课请核对本人课表。'
  }
  else {
    event = prior
  }
  if (!event)
    return asksEventDate(q) ? answer('这份校历未列出该项安排的日期，请核对学校最新通知。') : undefined
  // The cohort was checked against registration. The exam period has no cohort in its title.
  const firstTermExams = event === exams && event.source === registration?.source
    && /第[一1]个?学期/.test(termQuestion) && !/大[二三四五2-5]|[二三四五2-5]年级|\d级.*\d级/.test(q)
  if ((askedYear && !event.startDate.startsWith(askedYear)) || (cohort && !firstTermExams && !event.title.includes(`${cohort}级`)))
    return unknown()
  if (/几点/.test(q) && (event === term || event.title.includes('开学典礼')))
    extra = '校历未列出具体时刻，请核对学校通知或本人课表。'
  if (term && event.title.includes('开学典礼') && /上课|上不上/.test(q) && (!suffix || event.startDate.endsWith(suffix) || term.startDate.endsWith(suffix))) {
    const gap = daysBetween(event.startDate, term.startDate)
    return answer(`开学典礼在${dateLabel(event.startDate)}，正式上课从${dateLabel(term.startDate)}开始，${gap ? `相差 ${Math.abs(gap)} 天` : '是同一天'}。${extra}`, event, term)
  }
  if (suffix) {
    const key = event.startDate.slice(0, 4) + suffix
    if (!Number.isFinite(Date.parse(key)) || new Date(key).toISOString().slice(0, 10) !== key)
      return answer('这个日期无效，请核对年月日。')
    if (event === winter || event === holiday)
      return holidayDay(event, key)
    if (event === exams)
      return answerOn(key, `${dateLabel(key)}${inside(event, key) ? '在' : '不在'}集中考试周内。${facts(event)}`, event)
    if (!inside(event, key))
      return unknown()
    return answerOn(key, facts(event) + extra, event)
  }
  const asksEnd = /(?:哪一?天|几号|什么时候|何时)结束|(?:(?:^|[那放休])到|结束是?)(?:哪一?天|几号|什么时候|何时)|最后一天/.test(q)
  return answerOn(asksEnd ? event.endDate : undefined, facts(event) + extra, event)
}
