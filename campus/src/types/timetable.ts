export interface CourseFields {
  name: string
  teacher?: string
  room?: string
  weekday: number
  startSection: number
  endSection: number
  weeks: number[]
}

export interface Course extends CourseFields {
  id: string
  source: 'class-template' | 'personal'
  credits?: number
  templateCourseId?: string
  weekDetails?: Record<number, { topic: string, teacher: string }>
  topic?: string
  localOccurrence?: { courseId: string, originalDate: string }
}

export type LocalOccurrenceChange
  = | { kind: 'move', date: string, startSection: number, endSection: number, room?: string }
    | { kind: 'cancel' }

export interface LocalOccurrenceAdjustment {
  courseId: string
  originalDate: string
  change: LocalOccurrenceChange
}

export interface ClassProfile {
  college: string
  major: string
  classId: string
  className: string
}

export interface CourseOverride {
  courseId: string
  hidden?: boolean
  changes?: Partial<CourseFields>
}

export interface SectionTime {
  section: number
  start: string
  end: string
}

export interface TimetableSettings {
  semesterStartDate: string
  totalWeeks: number
  setupCompleted: boolean
  academicCalendar?: TimetableAcademicCalendar | null
}

export interface TimetableAcademicCalendar {
  examStartDate: string
  examEndDate: string
  winterVacationStartDate: string
  winterVacationEndDate: string
  makeup: readonly { actualDate: string, sourceDate: string }[]
  noClass: readonly { startDate: string, endDate: string }[]
}

export type ScheduleKind = 'normal' | 'makeup' | 'no-class' | 'exam' | 'outside-term'

export interface DateSchedule {
  actualDate: Date
  scheduleDate: Date
  week: number | null
  weekday: number
  kind: ScheduleKind
  winterVacation?: boolean
  beforeTerm?: boolean
}

export interface TimetableSnapshot {
  version: 1
  classProfile: ClassProfile | null
  personalCourses: Course[]
  overrides: CourseOverride[]
  localAdjustments?: LocalOccurrenceAdjustment[]
  settings: TimetableSettings
  backup?: TimetableBackup
}

export interface TimetableBackup {
  createdAt: string
  classProfile: ClassProfile | null
  personalCourses: Course[]
  overrides: CourseOverride[]
  localAdjustments?: LocalOccurrenceAdjustment[]
  settings: TimetableSettings
}

export interface TimetableSemester {
  id: string
  bundled: boolean
  snapshot: TimetableSnapshot
  templates?: { classId: string, className: string, courses: Course[] }[]
}

export interface TimetableSemesterBook {
  version: 2
  activeSemesterId: string
  semesters: TimetableSemester[]
}

export interface CourseOccurrence {
  course: Course
  date: Date
  start: Date
  end: Date
}

export interface NextCourseState {
  status: 'empty' | 'ongoing' | 'upcoming' | 'finished'
  occurrence?: CourseOccurrence
  minutes?: number
}
