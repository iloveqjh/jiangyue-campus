import type { AcademicCalendarEvent, CalendarEventType } from '../types/calendar'
import { ACADEMIC_TERM, EXAM_NO_CLASS_SOURCE, MAKEUP_SCHEDULES, NO_CLASS_RANGES } from './academic-schedule'

const teachingCalendarSource = '2026-2027学年第一学期教学日历（演示）'
const holidayNoticeSource = '2026 年中秋节、国庆节假期安排（演示）'
// 固定日期只用于校历与调休逻辑演示。
const lastVerifiedAt = '2026-10-07'
const holiday = NO_CLASS_RANGES[0]
const weekdayNames = ['日', '一', '二', '三', '四', '五', '六']

const makeupEvents: AcademicCalendarEvent[] = MAKEUP_SCHEDULES.map(({ actualDate, sourceDate }) => ({
  id: `makeup-${actualDate}`,
  title: '调休补课',
  type: 'adjustment',
  startDate: actualDate,
  note: `按 ${sourceDate}（星期${weekdayNames[new Date(`${sourceDate}T00:00:00Z`).getUTCDay()]}）的课程及工作安排执行。具体课程补课安排以教务处、各二级学院最新课表通知为准。`,
  source: holidayNoticeSource,
  lastVerifiedAt,
}))

const calendarEvents: AcademicCalendarEvent[] = [
  { id: 'freshman-registration-2026', title: '2026级新生报到', type: 'other', startDate: '2026-09-11', endDate: '2026-09-12', source: teachingCalendarSource, lastVerifiedAt },
  { id: 'opening-ceremony-2026', title: '开学典礼', type: 'activity', startDate: '2026-09-13', source: teachingCalendarSource, lastVerifiedAt },
  { id: 'term-start-2026-fall', title: '第一学期正式上课', type: 'term', startDate: ACADEMIC_TERM.startDate, note: `本学期教学运行共 ${ACADEMIC_TERM.totalWeeks} 周，第18～19周为集中考试周。`, source: teachingCalendarSource, lastVerifiedAt },
  ...makeupEvents,
  { id: 'mid-autumn-national-day-2026', title: '中秋节、国庆节放假调休', type: 'holiday', startDate: holiday.startDate, endDate: holiday.endDate, note: '放假调休共13天，期间正常课程暂停。', source: holidayNoticeSource, lastVerifiedAt },
  { id: 'return-to-class-2026', title: '正式返校，恢复正常教学', type: 'adjustment', startDate: '2026-10-08', note: '全体师生正式返校，恢复正常教学和办公秩序。', source: holidayNoticeSource, lastVerifiedAt },
  { id: 'new-year-2027', title: '元旦', type: 'holiday', startDate: '2027-01-01', note: '教学日历标注元旦；课程停课、放假调休安排待正式通知确认。', source: teachingCalendarSource, lastVerifiedAt },
  { id: 'final-exams-2026-fall', title: '第18～19周集中考试', type: 'exam', startDate: ACADEMIC_TERM.examStartDate, endDate: ACADEMIC_TERM.examEndDate, note: `${EXAM_NO_CLASS_SOURCE}。停课规则不属于校历原文；具体考试安排以最新通知为准。`, source: teachingCalendarSource, lastVerifiedAt },
  { id: 'winter-vacation-2027', title: '寒假', type: 'vacation', startDate: ACADEMIC_TERM.winterVacationStartDate, endDate: ACADEMIC_TERM.winterVacationEndDate, source: teachingCalendarSource, lastVerifiedAt },
]

export const ACADEMIC_CALENDAR_EVENTS = calendarEvents.sort((a, b) => a.startDate.localeCompare(b.startDate))

export const CALENDAR_EVENT_LABELS: Record<CalendarEventType, string> = {
  term: '学期',
  holiday: '假期',
  adjustment: '调整',
  exam: '考试',
  vacation: '假期',
  activity: '活动',
  other: '其他',
}
