export function privateTaskContent(value: string): boolean
type CourseField = 'name' | 'weekday' | 'startPeriod' | 'endPeriod' | 'weeks' | 'location'
export function numericCourseField(value: string): number
export function spokenDateNumber(part: string): number
export function selectedCalendarChange(question: string, selected?: string): { days: number } | { day: number, months?: number } | undefined
export function invalidCalendarDate(question: string): boolean
export function explicitCourseWeekdays(question: string): Set<number>
export function explicitCourseValues(question: string, unit: '节' | '周', max: number): number[][]
export function courseDraftEvidence(question: string): { unresolved: Set<CourseField>, revised: Set<CourseField>, text: (field: CourseField) => string }
export function keepConfirmedCourseFields<T extends object>(question: string, draft: T): Partial<T>
export type CampusTaskScope = { mode: 'calendar' | 'course', usePrevious: boolean } | { mode: 'clarify' | 'local' }
export function campusTaskScope(question: string, previousMode?: 'calendar' | 'course'): CampusTaskScope | undefined
