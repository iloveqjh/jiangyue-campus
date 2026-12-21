import type { Course } from '../types/timetable'

// Fictional schedules for the public edition. Keep the same persistence keys as the app.
export const MAJOR_TEMPLATE_KEY = {
  国际经济与贸易: 'international-trade',
  会计学: 'accounting',
  人工智能: 'artificial-intelligence',
  电子科学与技术: 'electronic-science',
  机械电子工程: 'mechatronic-engineering',
  机器人工程: 'robotics-engineering',
  法学: 'law',
} as const

export type RealTimetableTemplateKey = typeof MAJOR_TEMPLATE_KEY[keyof typeof MAJOR_TEMPLATE_KEY]
export type LawGroup = '01' | '02'
export interface RealTemplateCourse extends Course {
  group?: LawGroup
}

const full = Array.from({ length: 16 }, (_, index) => index + 1)
const odd = full.filter(n => n % 2 === 1)
const even = full.filter(n => n % 2 === 0)

function lesson(id: string, name: string, weekday: number, startSection: number, credits = 2, weeks = full, length = 2): RealTemplateCourse {
  return {
    id,
    name,
    source: 'class-template',
    templateCourseId: id,
    weekday,
    startSection,
    endSection: startSection + length - 1,
    weeks: [...weeks],
    credits,
    teacher: `示例讲师0${weekday}`,
    room: `模拟教室 S${weekday}0${startSection > 5 ? 2 : 1}`,
  }
}

function seminar(id: string, weekday: number, section: number): RealTemplateCourse {
  return {
    ...lesson(id, '形势与政策', weekday, section, 1, [10, 11, 12, 13]),
    room: '演示报告厅',
    teacher: '',
    weekDetails: {
      10: { topic: '党建思想', teacher: '示例讲师21、示例讲师22' },
      11: { topic: '长征精神', teacher: '示例讲师08、示例讲师22' },
      12: { topic: '新大众文艺', teacher: '示例讲师22、示例讲师21' },
      13: { topic: '全球治理', teacher: '示例讲师21、示例讲师22' },
    },
  }
}

// Shared shapes exercise split-week rooms without distributing a school's export.
function sampleTrack(key: string, intro: string, day: number, section: number) {
  return [
    seminar(`${key}-policy`, day, section),
    lesson(`${key}-intro`, intro, 1, 1, 3),
    lesson(`${key}-english`, '大学英语', 2, 3),
    lesson(`${key}-lab-odd`, '项目实践', 3, 6, 1, odd),
    { ...lesson(`${key}-lab-even`, '项目实践', 3, 6, 1, even), room: '示例实验室 L02' },
    lesson(`${key}-seminar`, '学术写作', 4, 1, 1.5),
    lesson(`${key}-reading`, '跨学科阅读', 5, 3, 1, even),
  ]
}

const law: RealTemplateCourse[] = [
  lesson('law-intro', '法学导论', 1, 6, 3),
  lesson('law-literacy', '法律文书', 4, 1),
  { ...lesson('law-a', '模拟法庭', 2, 3, 1, odd), group: '01' },
  { ...lesson('law-b', '模拟法庭', 3, 3, 1, even), group: '02' },
  { ...seminar('law-a-policy', 5, 8), group: '01' },
  { ...seminar('law-b-policy', 5, 6), group: '02' },
]

export const REAL_TIMETABLE_TEMPLATES: Record<RealTimetableTemplateKey, readonly RealTemplateCourse[]> = {
  'international-trade': sampleTrack('trade', '国际贸易案例', 2, 6),
  'accounting': sampleTrack('accounting', '管理会计入门', 2, 6),
  'artificial-intelligence': [
    ...sampleTrack('ai', '数据科学入门', 5, 6),
    lesson('ai-programming-tue-10', '程序设计基础及应用', 2, 10, 3),
  ],
  'electronic-science': sampleTrack('electronics', '传感器基础', 5, 6),
  'robotics-engineering': sampleTrack('robotics', '智能控制', 5, 8),
  'mechatronic-engineering': [
    seminar('mechatronic-policy', 5, 8),
    lesson('mechatronic-calculus-mon-03', '微积分实践', 1, 3, 3),
    lesson('mechatronic-drawing-tue-10', '设计制图', 2, 10),
    lesson('mechatronic-english-thu-03', '专业英语', 4, 3),
    lesson('mechatronic-drawing-fri-03', '设计制图', 5, 3),
    lesson('mechatronic-ethics-law-tue-03', '工程伦理', 2, 3, 2, odd, 3),
    lesson('mechatronic-military-theory-wed-10', '国防教育', 3, 10, 2, full, 3),
  ],
  law,
}
