export type NoticeFact = 'publisher' | 'prize' | 'team'

interface NoticeFacts {
  publisher?: string
  amount?: string
  benefit?: string
  requirements?: readonly string[]
  originalText?: string
  summary?: string
}

export function noticeFactQuestion(question: string): NoticeFact | undefined
export function isNoticeFactFollowUp(question: string): boolean
export function noticeFactMissing(kind: NoticeFact): string
export function noticeFactEvidence(content: NoticeFacts, kind: NoticeFact): string | undefined
