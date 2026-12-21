import process from 'node:process'
import '../tests/helpers/app-loader.mjs'

const { ACADEMIC_TERM } = await import('../src/data/academic-schedule.ts')
const { SECTION_TIMES } = await import('../src/data/timetable.ts')
const { dateKey } = await import('../src/utils/calendar.ts')
const { localDate, scheduleForDate, timeToMinutes } = await import('../src/utils/timetable.ts')

const { id: termId, startDate, totalWeeks } = ACADEMIC_TERM
const settings = { semesterStartDate: startDate, totalWeeks, setupCompleted: true }
const days = []
const day = localDate(startDate)
for (let offset = 0; offset < totalWeeks * 7; offset++) {
  const { week, weekday } = scheduleForDate(day, settings)
  days.push({ date: dateKey(day), week, weekday: week === null ? null : weekday })
  day.setDate(day.getDate() + 1)
}

const periods = SECTION_TIMES.map(({ section, start, end }) => ({
  section,
  startMinute: timeToMinutes(start),
  endMinute: timeToMinutes(end),
}))

process.stdout.write(`${JSON.stringify({ schemaVersion: 1, termId, timeZone: 'Asia/Shanghai', days, periods }, null, 2)}\n`)
