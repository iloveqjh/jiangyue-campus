import type { useAcademicSession } from '../stores/academic-preview-session'
import type { AcademicRecords } from '../types/academic'
import { computed } from 'vue'
import { demoRecordsFor } from '../data/academic-preview-records'

export function useAcademicRecords(session: ReturnType<typeof useAcademicSession>) {
  return computed<Pick<AcademicRecords, 'exams' | 'grades'> | undefined>(() => {
    if (session.recordsScope === 'demo')
      return demoRecordsFor(session.student)
    if (session.recordsScope === 'fixture')
      return session.academicRecords
  })
}
