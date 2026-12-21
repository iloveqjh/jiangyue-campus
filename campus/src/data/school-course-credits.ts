// Example of a term-scoped fallback for old imports with no explicit credits.
const creditsByCourseCode: Readonly<Record<string, number>> = {
  SAMPLE01: 0.5,
  SAMPLE02: 2,
  SAMPLE03: 3,
}

export function verifiedCourseCredit(termId: string, courseCode: string) {
  return termId === '2026-2027-1' && Object.hasOwn(creditsByCourseCode, courseCode)
    ? creditsByCourseCode[courseCode]
    : undefined
}
