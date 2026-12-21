export interface AcademicLesson {
  courseCode: string
  courseName: string
  credits?: number
  weekday: number
  sections: number[]
  weeks: number[]
  room: string | null
}

export interface AcademicPublication {
  state: 'ready'
  termId: string
  revision: number
  sourceExportedAt: string
  verifiedAt: string
  publishedAt: string
  items: AcademicLesson[]
}

export type AcademicTimetableResponse = AcademicPublication | { state: 'pending' }

export interface AcademicExam {
  id: string
  course: string
  date: string
  start: string
  end: string
  room: string
  seat: string
  method: string
  note: string
}

export interface AcademicGrade {
  code: string
  name: string
  kind: string
  published: string
  score: number | null
}

export interface AcademicRecords {
  termId: string
  exams: AcademicExam[]
  grades: AcademicGrade[]
}

export type AcademicRecordsState = 'loading' | 'ready' | 'denied' | 'error'
