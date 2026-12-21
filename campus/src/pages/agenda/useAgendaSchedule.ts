import type { ComputedRef } from 'vue'
import type { useAcademicSession } from '../../stores/academic-preview-session'
import type { useTimetableStore } from '../../stores/timetable'
import type { AgendaRow } from './local'
import { computed, ref } from 'vue'
import { ACADEMIC_CALENDAR_EVENTS } from '../../data/calendar'
import { useAcademicRecords } from '../../services/academic-records'
import { schoolClock } from '../../utils/academic-timetable'
import { dateKey, eventsOnDate } from '../../utils/calendar'
import { localDate, sectionRange } from '../../utils/timetable'

export type AgendaMode = 'day' | 'week' | 'mine'

const weekdays = ['一', '二', '三', '四', '五', '六', '日']

export function shortDate(day: string) {
  return `${Number(day.slice(5, 7))}月${Number(day.slice(8))}日`
}

export function fullDate(day: string) {
  return `${day.slice(0, 4)}年${shortDate(day)} 星期${weekdays[(localDate(day).getDay() + 6) % 7]}`
}

export function useAgendaSchedule(
  academic: ReturnType<typeof useAcademicSession>,
  timetable: ReturnType<typeof useTimetableStore>,
  attended: ComputedRef<AgendaRow[]>,
  viewReady: ComputedRef<boolean>,
) {
  const records = useAcademicRecords(academic)
  const date = ref(dateKey(schoolClock(new Date())))
  const today = ref(date.value)
  const mode = ref<AgendaMode>('day')

  const weekStart = computed(() => {
    const monday = localDate(date.value)
    monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
    return dateKey(monday)
  })
  const weekDays = computed(() => {
    const monday = localDate(weekStart.value)
    return Array.from({ length: 7 }, (_, offset) => {
      const day = new Date(monday)
      day.setDate(day.getDate() + offset)
      return dateKey(day)
    })
  })

  function rowsForDay(selected: string, personal: AgendaRow[]) {
    const day = localDate(selected)
    const url = `/pages/timetable/index?date=${selected}`
    const occurrences = new Map<string, number>()
    const lessons: AgendaRow[] = academic.timetableSource === 'legacy'
      ? timetable.coursesOnDate(day).map((item) => {
          const { start, end } = sectionRange(item)
          const original = item.localOccurrence
          const currentId = `local-course:${item.id}:${selected}`
          return {
            // Receipts follow the original occurrence. The link targets the displayed slot.
            id: original ? `local-course:${original.courseId}:${original.originalDate}` : currentId,
            legacyReceiptId: original ? currentId : undefined,
            title: item.name,
            place: item.room || '',
            date: selected,
            time: start,
            end,
            label: '本机课表',
            url: `${url}&source=legacy&lesson=${encodeURIComponent(item.id)}`,
          }
        })
      : academic.lessonsForDay(day).blocks.map((item) => {
        // The timetable focus token is session-local. Native calendar receipts
        // must also recognize the same dated lesson after reopening the app.
          const slot = JSON.stringify([selected, item.courseCode, item.courseName, item.first, item.last])
          const number = occurrences.get(slot) ?? 0
          occurrences.set(slot, number + 1)
          return {
            id: `course:${slot}:${number}`,
            title: item.courseName,
            place: item.room || '',
            date: selected,
            time: item.start,
            end: item.end,
            label: '教务课表',
            demo: !!academic.recordsScope,
            url: `${url}&source=personal&lesson=${encodeURIComponent(item.key)}`,
          }
        })
    const exams: AgendaRow[] = (records.value?.exams || []).filter(exam => exam.date === selected).map(exam => ({
      id: `exam:${exam.id}`,
      date: exam.date,
      time: exam.start,
      end: exam.end,
      title: exam.course,
      place: exam.room,
      label: '本人考试',
      demo: !!academic.recordsScope,
      url: '/pages/academic/exams',
    }))
    const events: AgendaRow[] = eventsOnDate(ACADEMIC_CALENDAR_EVENTS, selected).map(item => ({
      id: `calendar:${item.id}`,
      date: selected,
      time: '',
      title: item.title,
      place: item.location || '',
      label: '学校校历',
      demo: item.isDemo,
      exportable: !item.endDate || item.endDate === item.startDate,
      url: `/pages/calendar/index?eventId=${encodeURIComponent(item.id)}`,
    }))
    return [...personal, ...lessons, ...exams, ...events]
      .sort((a, b) => a.time.localeCompare(b.time))
  }

  const weekSchedule = computed(() => {
    const byDay = new Map(weekDays.value.map(day => [day, [] as AgendaRow[]]))
    if (viewReady.value) {
      for (const row of attended.value)
        byDay.get(row.date)?.push(row)
    }
    return Array.from(byDay, ([day, personal], index) => {
      const rows = viewReady.value ? rowsForDay(day, personal) : []
      return { day, weekday: weekdays[index], rows, count: rows.filter(row => !row.done).length }
    })
  })
  const nextDay = computed(() => weekSchedule.value.find(item => item.day > date.value && item.count > 0))
  const daysRows = computed<AgendaRow[]>(() => {
    if (!viewReady.value)
      return []
    if (mode.value === 'mine')
      return [...attended.value].sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time))
    const days = mode.value === 'week' ? weekSchedule.value : weekSchedule.value.filter(item => item.day === date.value)
    return days.flatMap(item => item.rows)
  })
  const dateGroups = computed(() => {
    const groups = new Map<string, AgendaRow[]>()
    if (mode.value === 'day')
      groups.set(date.value, [])
    for (const row of daysRows.value) {
      const group = groups.get(row.date)
      if (group)
        group.push(row)
      else
        groups.set(row.date, [row])
    }
    return Array.from(groups, ([day, rows]) => ({ day, rows }))
  })

  function groupTitle(day: string) {
    const prefix = day.slice(0, 4) === today.value.slice(0, 4) ? '' : `${day.slice(0, 4)}年`
    return `${prefix}${shortDate(day)} · 周${weekdays[(localDate(day).getDay() + 6) % 7]}`
  }

  // Keep course details and notes out of the navigation component's props.
  const weekSummary = computed(() => weekSchedule.value.map(({ day, weekday, count }) => ({ day, weekday, count })))
  return { date, today, mode, weekDays, weekSummary, nextDay, daysRows, dateGroups, groupTitle }
}
