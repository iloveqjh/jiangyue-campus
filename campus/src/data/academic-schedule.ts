// 固定学期演示时钟，供补课、跨年与考试周回归。
export const ACADEMIC_TERM = {
  id: '2026-2027-1',
  startDate: '2026-09-14',
  totalWeeks: 19,
  examStartDate: '2027-01-11',
  examEndDate: '2027-01-24',
  winterVacationStartDate: '2027-01-25',
  winterVacationEndDate: '2027-02-26',
} as const

// 补课按 sourceDate 的基础教学周和星期选课，不递归应用源日期的假期。
// 具体课程补课安排以教务处、各二级学院最新课表通知为准。
export const MAKEUP_SCHEDULES = [
  { actualDate: '2026-09-20', sourceDate: '2026-09-25' },
  { actualDate: '2026-10-10', sourceDate: '2026-10-02' },
  { actualDate: '2026-10-17', sourceDate: '2026-09-28' },
  { actualDate: '2026-10-24', sourceDate: '2026-09-29' },
  { actualDate: '2026-10-31', sourceDate: '2026-09-30' },
] as const

// 完整放假区间包含周六、周日。元旦仅有校历标注，尚无停课通知。
export const NO_CLASS_RANGES = [
  { startDate: '2026-09-25', endDate: '2026-10-07' },
] as const

// 集中考试周停普通课来自用户明确确认，不是教学日历原文。
export const EXAM_NO_CLASS_SOURCE = '用户明确确认：第18～19周集中考试期间，正常课程停课'
