import type { AcademicTimetableResponse } from '../types/academic'
import snapshots from './academic-demo-publications.json' with { type: 'json' }

export type DemoStudent = 'a' | 'b'
export type DemoScheduleState = 'published' | 'pending' | 'moved'

interface DemoBinding {
  student: DemoStudent
  state: DemoScheduleState
}

// Only the local preview supplies a binding. The self-query's sole parameter is the term.
export function readDemoTimetable(binding: DemoBinding | null, termId: string): AcademicTimetableResponse {
  if (!binding)
    throw new Error('BINDING_REQUIRED')
  const first = snapshots[binding.student].published
  if (first.termId !== termId)
    throw new Error('ACCESS_DENIED')
  if (binding.state === 'pending') {
    if (snapshots.pending.state !== 'pending')
      throw new Error('INVALID_RESPONSE')
    return { state: snapshots.pending.state }
  }
  const snapshot = binding.student === 'a' && binding.state === 'moved' ? snapshots.a.moved : first
  if (snapshot.state !== 'ready' || snapshot.termId !== termId)
    throw new Error('INVALID_RESPONSE')
  return { ...snapshot, state: snapshot.state }
}
