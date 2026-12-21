export type CampusNoticeCategory = 'audience' | 'schedule' | 'eligibility' | 'registration' | 'deadline'
export type CampusNoticeAttribution = 'notice' | 'reported' | 'suggestion'

export interface CampusNoticeFact {
  category: CampusNoticeCategory
  text: string
  attribution: CampusNoticeAttribution
}

export interface CampusNoticeSummary {
  title: string
  facts: CampusNoticeFact[]
  checks: string[]
  sources: { url: string, kind: 'official-label' | 'alternate' }[]
}

export const maxCampusNoticeLength: 6000
export function summarizeCampusNotice(notice: string): CampusNoticeSummary
export function publicNoticeExcerpt(notice: string, title: string, limit: number): string
