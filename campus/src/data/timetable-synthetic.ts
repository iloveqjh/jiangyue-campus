import type { RealTemplateCourse, RealTimetableTemplateKey } from './timetable-demo'

export const MAJOR_TEMPLATE_KEY = {
  国际经济与贸易: 'international-trade',
  会计学: 'accounting',
  人工智能: 'artificial-intelligence',
  电子科学与技术: 'electronic-science',
  机械电子工程: 'mechatronic-engineering',
  机器人工程: 'robotics-engineering',
  法学: 'law',
} as const satisfies Record<string, RealTimetableTemplateKey>

function legacySample(profile: RealTimetableTemplateKey): readonly RealTemplateCourse[] {
  return [{
    id: `synthetic-legacy-${profile}`,
    name: '本机课表示例',
    room: '模拟教室 S101',
    weekday: 3,
    startSection: 9,
    endSection: 9,
    weeks: [10, 11, 12],
    source: 'class-template',
  }]
}

export const REAL_TIMETABLE_TEMPLATES: Record<RealTimetableTemplateKey, readonly RealTemplateCourse[]> = {
  'international-trade': legacySample('international-trade'),
  'accounting': legacySample('accounting'),
  'artificial-intelligence': legacySample('artificial-intelligence'),
  'electronic-science': legacySample('electronic-science'),
  'mechatronic-engineering': legacySample('mechatronic-engineering'),
  'robotics-engineering': legacySample('robotics-engineering'),
  'law': legacySample('law'),
}
