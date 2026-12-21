import type { AcademicLesson, AcademicPublication } from '../types/academic'
import { ACADEMIC_TERM } from '../data/academic-schedule'
import { verifiedCourseCredit } from '../data/school-course-credits'
import { dateKey } from './calendar'
import { localDate, scheduleForDate, sectionRange, timeToMinutes } from './timetable'

export const academicSettings = { semesterStartDate: ACADEMIC_TERM.startDate, totalWeeks: ACADEMIC_TERM.totalWeeks, setupCompleted: true }

// Existing calendar helpers take a civil date in local fields. Convert instants once,
// at the clock boundary; dates already selected in a calendar must not be converted.
export function schoolClock(instant: Date) {
  const china = new Date(instant.getTime() + 8 * 3600000)
  return new Date(china.getUTCFullYear(), china.getUTCMonth(), china.getUTCDate(), china.getUTCHours(), china.getUTCMinutes(), china.getUTCSeconds())
}

export function consecutiveSections(sections: number[]) {
  const groups: { startSection: number, endSection: number }[] = []
  for (const section of sections) {
    const tail = groups[groups.length - 1]
    if (tail && tail.endSection === section - 1)
      tail.endSection = section
    else
      groups.push({ startSection: section, endSection: section })
  }
  return groups
}

// v1 has no lesson ID. For the selected teaching day, only a unique match in
// both full snapshots can establish that the same lesson changed rooms.
function lessonsBySlot(publication: AcademicPublication | undefined, week: number | null, weekday: number) {
  const slots = new Map<string, AcademicLesson[]>()
  if (week === null || publication?.termId !== ACADEMIC_TERM.id)
    return slots
  for (const lesson of publication.items) {
    if (lesson.weekday !== weekday || !lesson.weeks.includes(week))
      continue
    const slot = JSON.stringify([lesson.courseCode, lesson.courseName, lesson.sections])
    const existing = slots.get(slot)
    if (existing)
      existing.push(lesson)
    else
      slots.set(slot, [lesson])
  }
  return slots
}

function lessonBlocks(item: AcademicLesson, key: string, previousRoom: string | null) {
  const credits = item.credits ?? verifiedCourseCredit(ACADEMIC_TERM.id, item.courseCode)
  return consecutiveSections(item.sections).map((group) => {
    const { startSection: first, endSection: last } = group
    return {
      ...item,
      credits,
      key: `${key}-${first}`,
      first,
      last,
      previousRoom,
      slot: first === last ? `第 ${first} 节` : `第 ${first}–${last} 节`,
      ...sectionRange(group),
    }
  })
}

export function publishedDay(publication: AcademicPublication | undefined, date: Date, previous?: AcademicPublication, slotKey = (slot: string) => slot) {
  const schedule = scheduleForDate(date, academicSettings)
  const day = dateKey(date)
  const slots = lessonsBySlot(publication, schedule.week, schedule.weekday)
  const oldSlots = lessonsBySlot(previous, schedule.week, schedule.weekday)
  const blocks = Array.from(slots).flatMap(([slot, rows]) => {
    const key = `${day}-${slotKey(slot)}`
    if (rows.length === 1) {
      const item = rows[0]!
      const old = oldSlots.get(slot)
      const oldRoom = old?.length === 1 ? old[0]!.room : null
      return lessonBlocks(item, key, item.room && item.room !== oldRoom ? oldRoom : null)
    }
    // Overlapping rows are legal. Keep each one addressable without guessing
    // which previous row it came from, even if the exporter reorders them.
    const ordered = rows.map(item => ({ item, tie: JSON.stringify([item.room, item.weeks]) }))
      .sort((a, b) => a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0)
    return ordered.flatMap(({ item }, index) => lessonBlocks(item, `${key}-${index}`, null))
  }).sort((a, b) => a.first - b.first)
  return { schedule, blocks }
}

export function nextPublishedLesson(publication: AcademicPublication | undefined, instant: Date, previous?: AcademicPublication, slotKey?: (slot: string) => string) {
  if (!publication?.items.length || publication.termId !== ACADEMIC_TERM.id)
    return
  const now = schoolClock(instant)
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (scheduleForDate(date, academicSettings).kind === 'outside-term')
    return
  const end = localDate(academicSettings.semesterStartDate)
  end.setDate(end.getDate() + academicSettings.totalWeeks * 7)
  let minute = now.getHours() * 60 + now.getMinutes()
  while (date.getTime() < end.getTime()) {
    for (const block of publishedDay(publication, date, previous, slotKey).blocks) {
      if (timeToMinutes(block.end) > minute)
        return { block, date, ongoing: minute >= timeToMinutes(block.start) }
    }
    date.setDate(date.getDate() + 1)
    minute = -1
  }
}
