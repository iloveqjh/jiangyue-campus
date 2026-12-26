import type { Course } from '../../types/timetable'
import { WEEKDAYS } from '../../data/timetable'
import { formatWeeks } from '../../utils/timetable'
import { sectionSpan } from './useTimetableSchedule'

export function compareGroupTemplates<T extends string>(groups: { name: T, courses: readonly Course[] }[]) {
  // Compare what students see. Identical public lessons can have different IDs.
  const templates = groups.map(group => ({
    name: group.name,
    rows: [...group.courses]
      .sort((a, b) => a.weekday - b.weekday || a.startSection - b.startSection || a.endSection - b.endSection)
      .map(course => ({
        id: course.id,
        title: `${course.name} · ${course.room || '地点待定'}`,
        schedule: `${WEEKDAYS[course.weekday - 1]} 第 ${sectionSpan(course)} 节 · ${formatWeeks(course.weeks)}`,
      })),
  }))
  const complete = templates.every(group => group.rows.length > 0)
  return templates.map(group => ({
    ...group,
    differences: complete
      ? group.rows.filter(row => templates.some(other => !other.rows.some(item => item.title === row.title && item.schedule === row.schedule)))
      : [],
  }))
}
