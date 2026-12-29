import type { AcademicCalendarEvent } from '../../types/calendar'
import type { CampusAnswer } from './answers'
import { MAKEUP_SCHEDULES } from '../../data/academic-schedule'
import { ACADEMIC_CALENDAR_EVENTS } from '../../data/calendar'

const events = ACADEMIC_CALENDAR_EVENTS.filter(item => !item.isDemo)
const holiday = events.find(event => event.type === 'holiday' && /中秋|国庆/.test(event.title))
const returnDay = events.find(event => event.title.includes('返校'))
const monthNames = '一 二 三 四 五 六 七 八 九 十 十一 十二'.split(' ')
const holidays = /中秋|国庆|十一(?:假|长假|放假)/
const termStart = /正式上课|秋季.{0,14}上课|学期.{0,14}(?:几周|多少周)/
const schoolTerm = /开学典礼|报到|集中考试|考试周|期末考试|寒假|元旦/
const schedule = /补课|调课|调休|上不上|停课|上课|补周|[按照补]哪天|挪到|调到/
const followUp = /^(?:那[么天]?|所以|说错了|回来|放完假)?[,，]?(?:我是?问)?(?:\d{1,2}[号日]|几号|哪天|什么时候|何时|多久|放到|一共|放几天|第一个周|头个周|最后一个周|不用|[几哪]月[几哪]号)/

export function isCalendarQuestion(q: string, previousId?: string) {
  if (!termStart.test(q) && !schoolTerm.test(q) && !holidays.test(q) && !schedule.test(q)
    && !(previousId && events.some(event => event.id === previousId) && followUp.test(q))) {
    return false
  }
  // A holiday can qualify a question about a service, exam venue or course.
  return !/图书馆|驿站|快递|食堂|饭堂|校车|公交|高铁|宿舍|自习室|开放|营业|关门|开门|几点|地点|在哪|哪[里儿]|教室|考场|座位|成绩|同学|室友|舍友|同桌|他人|别人|[他她]的|我的课|老师|请假|申请|网课|资料|材料|证件|视频|复习课|习题|入口|按钮|小程序|报名|截止|比赛|活动|讲座|收费|多少钱/.test(q)
    && /日期|[几哪](?:[天号日月周两]|个周)|时间|什么时候|何时|多久|啥时|开始|结束|放假|上课|补课|调休|调课|停课|补周|返校|学期|多少周|安排|通知|挪到|调到|[按照补]哪天|\d{1,2}[号日]|上不上/.test(q)
}

function describe(event: AcademicCalendarEvent, extra = ''): CampusAnswer {
  const date = (key: string) => key.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, '$1年$2月$3日')
  const period = date(event.startDate) + (event.endDate ? `至${date(event.endDate)}` : '')
  const note = event.type === 'exam'
    ? `校历未列出单科和个人考试日期。${event.note?.replace(/^用户明确确认[：:]/, '按当前课表规则，') ?? ''}`
    : event.note ?? ''
  const text = `${event.title}，${period}。${note}${extra}`
  const metadata = ['校历', ...(event.source ? [event.source.replace('（用户提供资料）', '')] : [])]
  return { text, sources: [{ type: 'calendar-event', sourceId: event.id, id: `calendar-event:${event.id}`, title: event.title, snippet: text, metadata, relevance: 3 }] }
}

export function answerCalendarQuestion(input: string, now: Date, previousId?: string): CampusAnswer | undefined {
  const q = input.normalize('NFKC').replace(/(十[一二]?|[一二三四五六七八九])月/g, (_, m) => `${monthNames.indexOf(m) + 1}月`)
  if (!isCalendarQuestion(q, previousId))
    return
  const previous = events.find(event => event.id === previousId)
  const prior = followUp.test(q) ? previous : undefined
  const makeupOn = (key?: string) => events.find(event => event.startDate === key && event.type === 'adjustment')
  const date = /(?:^|\D)(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})(?:[号日]|(?!\d))/.exec(q)
  const day = date?.[3] ?? (prior && /(\d{1,2})[号日]/.exec(q)?.[1])
  const month = date?.[2] ?? (day && prior?.startDate.slice(5, 7))
  const year = date?.[1] ?? /(?:^|\D)(\d{4})(?!\d)/.exec(q)?.[1]
  const relative = /([去今明])年/.exec(q)?.[1]
  const askedYear = year ?? (relative && String(new Date(now.getTime() + 28800000).getUTCFullYear() + (relative === '去' ? -1 : relative === '明' ? 1 : 0)))
  let event: AcademicCalendarEvent | undefined
  let extra = ''
  if (month && day && (schedule.test(q) || prior || /放假|校历/.test(q))) {
    const suffix = `-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
    // A holiday can be the *original* date of a moved class. Only reverse
    // the mapping when asked when that lesson is made up.
    if (/挪到|调到|什么时候补|哪天补|几号补|补到/.test(q))
      event = makeupOn(MAKEUP_SCHEDULES.find(row => row.sourceDate.endsWith(suffix))?.actualDate)
    else
      event = events.find(row => row.startDate.slice(4) <= suffix && (row.endDate ?? row.startDate).slice(4) >= suffix)
  }
  else if (/(?:周|星期|礼拜)六/.test(q) && schedule.test(q)) {
    const first = /(?:头|第一)个/.test(q) && (holidays.test(q) || (prior && prior === returnDay))
    const lastMonth = /最后/.test(q) && /(\d{1,2})月/.exec(q)?.[1]
    event = makeupOn(MAKEUP_SCHEDULES.find(({ actualDate }) => {
      const saturday = new Date(actualDate)
      if (saturday.getUTCDay() !== 6)
        return false
      if (first && holiday?.endDate) {
        const days = (saturday.getTime() - Date.parse(holiday.endDate)) / 86400000
        return days > 0 && days <= 7
      }
      return lastMonth && saturday.getUTCMonth() + 1 === Number(lastMonth)
        && new Date(saturday.getTime() + 7 * 86400000).getUTCMonth() !== saturday.getUTCMonth()
    })?.actualDate)
  }
  else if (/寒假/.test(q)) {
    event = events.find(item => item.type === 'vacation' && item.title.includes('寒假'))
    if (/开学|新学期|上课|返校/.test(q))
      extra = '暂不能确认下学期的返校或上课日期，请看学校最新通知。'
  }
  else if (/元旦/.test(q)) {
    event = events.find(item => item.title === '元旦')
  }
  else if (/集中考试|考试周|期末考试/.test(q)) {
    event = events.find(item => item.type === 'exam')
  }
  else if (/开学典礼/.test(q)) {
    event = events.find(item => item.title.includes('开学典礼'))
  }
  else if (/报到/.test(q) && /新生|级|开学/.test(q)) {
    event = events.find(item => item.title.includes('新生报到'))
  }
  else if (holidays.test(q) || (prior && prior === holiday)) {
    event = /回来|返校|回校|恢复/.test(q) ? returnDay : holiday
  }
  else if (termStart.test(q)) {
    event = events.find(item => item.type === 'term')
  }
  else {
    event = prior
  }
  if (!event)
    return
  const cohort = /(\d{2,4})级/.exec(q)?.[1]
  if ((askedYear && !event.startDate.startsWith(askedYear)) || (cohort && !event.title.includes(`${cohort}级`))
    || /[上下]学年|[上下]个?学期/.test(q)) {
    return { text: '当前收录的校历还不能确认你问的学期安排，请按对应学期的学校通知核对。', sources: [] }
  }
  return describe(event, extra)
}
