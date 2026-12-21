export type CalendarEventType = 'term' | 'holiday' | 'adjustment' | 'exam' | 'vacation' | 'activity' | 'other'

export interface AcademicCalendarEvent {
  id: string
  title: string
  type: CalendarEventType
  startDate: string
  endDate?: string
  note?: string
  location?: string
  source?: string
  lastVerifiedAt?: string
  isDemo?: boolean
}

export interface CalendarDay {
  date: Date
  key: string
  day: number
  inMonth: boolean
}
