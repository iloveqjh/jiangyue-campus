import type { ClassProfile, Course, SectionTime, TimetableSettings } from '../types/timetable'
import type { LawGroup, RealTemplateCourse, RealTimetableTemplateKey } from './timetable-demo'
import { ACADEMIC_TERM } from './academic-schedule'
import { MAJOR_TEMPLATE_KEY, REAL_TIMETABLE_TEMPLATES } from './timetable-demo'

// 2026-2027-1 学期演示配置，使用虚构课程模板。
export const TOTAL_WEEKS = ACADEMIC_TERM.totalWeeks
export const SEMESTER_START_DATE = ACADEMIC_TERM.startDate
export const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
export const ALL_WEEKS = Array.from({ length: TOTAL_WEEKS }, (_, index) => index + 1)

export const ARTIFICIAL_INTELLIGENCE_PROFILE_ID = 'artificial-intelligence'
export const LAW_GROUP_NAMES = ['分组01', '分组02'] as const

// 当前只确认专业名称，尚未录入学院、年级或真实班级；className 保留供未来增加班级层级。
export const CLASS_PROFILES: ClassProfile[] = [
  { college: '', major: '国际经济与贸易', classId: 'international-trade', className: '' },
  { college: '', major: '会计学', classId: 'accounting', className: '' },
  { college: '', major: '人工智能', classId: ARTIFICIAL_INTELLIGENCE_PROFILE_ID, className: '' },
  { college: '', major: '电子科学与技术', classId: 'electronic-science', className: '' },
  { college: '', major: '机械电子工程', classId: 'mechatronic-engineering', className: '' },
  { college: '', major: '机器人工程', classId: 'robotics-engineering', className: '' },
  { college: '', major: '法学', classId: 'law', className: '' },
]

// 全部页面共用的示例节次。
// 2026-10-20 用户更正：第 10—12 节的上课、下课时间统一顺延 10 分钟。
export const SECTION_TIMES: SectionTime[] = [
  { section: 1, start: '08:00', end: '08:45' },
  { section: 2, start: '08:50', end: '09:35' },
  { section: 3, start: '09:55', end: '10:40' },
  { section: 4, start: '10:45', end: '11:30' },
  { section: 5, start: '11:35', end: '12:20' },
  { section: 6, start: '14:00', end: '14:45' },
  { section: 7, start: '14:50', end: '15:35' },
  { section: 8, start: '15:55', end: '16:40' },
  { section: 9, start: '16:45', end: '17:30' },
  { section: 10, start: '18:40', end: '19:25' },
  { section: 11, start: '19:30', end: '20:15' },
  { section: 12, start: '20:20', end: '21:05' },
]

export function defaultSettings(): TimetableSettings {
  return { semesterStartDate: SEMESTER_START_DATE, totalWeeks: TOTAL_WEEKS, setupCompleted: false }
}

export function isLawProfile(profile?: Pick<ClassProfile, 'classId'> | null): boolean {
  return profile?.classId === 'law'
}

export function lawGroupFromClassName(className?: string): LawGroup | undefined {
  if (className === '分组01')
    return '01'
  if (className === '分组02')
    return '02'
  return undefined
}

function templateKeyForProfile(profile: Pick<ClassProfile, 'classId'>): RealTimetableTemplateKey | undefined {
  const known = CLASS_PROFILES.find(item => item.classId === profile.classId)
  return known ? MAJOR_TEMPLATE_KEY[known.major as keyof typeof MAJOR_TEMPLATE_KEY] : undefined
}

function cloneTemplate({ group: _group, ...template }: RealTemplateCourse): Course {
  return {
    ...template,
    weeks: [...template.weeks],
    ...(template.weekDetails ? { weekDetails: Object.fromEntries(Object.entries(template.weekDetails).map(([week, detail]) => [week, { ...detail }])) } : {}),
  }
}

// 每次返回独立副本，用户 override 不会触碰演示模板源。
export function getTemplateCourses(profile?: Pick<ClassProfile, 'classId' | 'className'> | null): Course[] {
  if (!profile)
    return []
  const key = templateKeyForProfile(profile)
  if (!key)
    return []
  const lawGroup = key === 'law' ? lawGroupFromClassName(profile.className) : undefined
  if (key === 'law' && !lawGroup)
    return []
  return REAL_TIMETABLE_TEMPLATES[key]
    .filter(course => course.group === undefined || course.group === lawGroup)
    .map(cloneTemplate)
}

// 快照校验需要识别所有合法模板 ID，包括法学两个分组，但只读取同一真实源。
export function getAllTemplateCourses(): Course[] {
  return Object.values(REAL_TIMETABLE_TEMPLATES).flatMap(courses => courses.map(cloneTemplate))
}
