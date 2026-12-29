export type SearchResultType = 'community-post' | 'course-resource' | 'student-affair' | 'calendar-event' | 'campus-service' | 'nearby-place' | 'feature'

export interface SearchFeature {
  id: string
  name: string
  description: string
  keywords: string[]
  url: string
  isTab?: boolean
}

export interface SearchResult {
  id: string
  type: SearchResultType
  sourceId: string
  title: string
  snippet: string
  metadata: string[]
  badge?: string
  /** A specific day within a multi-day calendar source, in YYYY-MM-DD form. */
  calendarDate?: string
  resourceQuery?: string
  resourceGroupName?: string
  resourceId?: string
  relevance: number
}
