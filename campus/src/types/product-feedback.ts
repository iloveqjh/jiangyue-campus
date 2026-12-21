export type FeedbackCategory = 'suggestion' | 'bug' | 'other'
export type FeedbackStatus = 'pending' | 'processing' | 'replied' | 'closed'
export interface ProductFeedbackSummary {
  id: string
  category: FeedbackCategory
  status: FeedbackStatus
  revision: number
  createdAt: number
  updatedAt: number
  assignedToMe: boolean
  assigneeUserId?: string
  contactMasked: string
}
export interface FeedbackEntry {
  author: 'student' | 'maintainer'
  content: string
  status: FeedbackStatus
  createdAt: number
  mediaAssetIds: string[]
}
export interface ProductFeedback extends ProductFeedbackSummary {
  content: string
  contact: string
  sourcePage: string
  appVersion: string
  mediaAssetIds: string[]
  entries: FeedbackEntry[]
}
export interface FeedbackSubmission {
  category: FeedbackCategory
  content: string
  contact?: string
  sourcePage: string
  appVersion: string
  mediaAssetIds?: string[]
  clientRequestId: string
}
export interface ProductFeedbackDraft extends FeedbackSubmission {
  contact: string
  mediaAssetIds: string[]
  expectedRevision?: number
}
export interface FeedbackChange {
  feedbackId: string
  expectedRevision: number
  clientRequestId: string
}
export interface FeedbackAssignment extends FeedbackChange { assigneeUserId?: string }
export interface FeedbackUpdate extends FeedbackChange { status: Exclude<FeedbackStatus, 'pending'>, content?: string }
export interface FeedbackAppend extends FeedbackChange { content: string, mediaAssetIds?: string[] }
export interface FeedbackPage<T> { items: T[], hasMore: boolean, cursor?: string }
export interface FeedbackMaintainer { id: string, name: string }
export interface FeedbackActor { id: string, isMaintainer: boolean }
export interface FeedbackOperations {
  listMine: (cursor?: string) => Promise<FeedbackPage<ProductFeedbackSummary>>
  listQueue: (status?: FeedbackStatus, cursor?: string) => Promise<FeedbackPage<ProductFeedbackSummary>>
  listMaintainers: (cursor?: string) => Promise<FeedbackPage<FeedbackMaintainer>>
  get: (feedbackId: string) => Promise<ProductFeedback>
  submit: (input: FeedbackSubmission) => Promise<ProductFeedback>
  assign: (input: FeedbackAssignment) => Promise<ProductFeedbackSummary>
  update: (input: FeedbackUpdate) => Promise<ProductFeedback>
  append: (input: FeedbackAppend) => Promise<ProductFeedback>
}
