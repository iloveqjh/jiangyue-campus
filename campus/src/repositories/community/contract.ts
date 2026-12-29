import type { CampusContext, CommentAudience, CommunityComment, CommunityPost, CommunityProfile, CommunityReport, CommunityUser, MyTaskRole, PostInput, PostStatus, PostType, ReportTextIssue, TaskDetail, TaskMutationInput } from '../../types/community'
import type { CommunityNotification } from '../../types/messages'

export type BackendMode = 'local' | 'cloud'
export type CommunityApiErrorCode = 'UNAUTHORIZED' | 'NOT_FOUND' | 'POST_DELETED' | 'POST_HIDDEN' | 'FORBIDDEN' | 'INVALID_INPUT' | 'CONFLICT' | 'RATE_LIMITED' | 'INTERNAL_ERROR' | 'CLOUD_NOT_CONFIGURED' | 'NETWORK_ERROR' | 'INVALID_RESPONSE' | 'CONTENT_REJECTED' | 'MODERATION_UNAVAILABLE' | 'ACCOUNT_REQUIRED' | 'ACCOUNT_DELETING' | 'DELETION_IN_PROGRESS' | 'PROFILE_SETUP_REQUIRED'

export class CommunityApiError extends Error {
  constructor(public code: CommunityApiErrorCode, message: string) {
    super(message)
    this.name = 'CommunityApiError'
  }
}

export interface Page<T> { items: T[], cursor?: string, hasMore: boolean }
export interface PostQuery { cursor?: string, limit?: number, context?: CampusContext, type?: PostType, mine?: boolean, storeId?: string }
export interface FeedQuery extends PostQuery { view?: 'latest' | 'history' }
export interface FeedPage extends Page<CommunityPost> { pinned?: CommunityPost[], headToken?: string }
export interface PostLifecycleInput {
  postId: string
  action: 'pin' | 'unpin' | 'archive' | 'unarchive' | 'trash' | 'restore'
  expectedRevision: number
  pinUntil?: string
  clientRequestId: string
}
export interface PostLifecycleResult { revision: number, post?: CommunityPost }
export type PostDeleteDecision = { source: 'trash', lifecycleRevision: number }
  | { source: 'detail', lifecycleRevision: number, editRevision: number, status: PostStatus | null }
export interface PendingContentDeletion { kind: 'post' | 'comment', id: string, attempt?: string, legacy?: boolean }
export type PostDraftClosure = { status: 'closed' } | { status: 'published', postId: string }
export interface TrashedPostSummary {
  id: string
  type: PostType
  content: string
  createdAt: string
  trashedAt: string
  restoreUntil: string
  lifecycleRevision: number
  canRestore: boolean
  blockedReason?: 'expired' | 'moderated'
}
export interface CommentInput { postId: string, content: string, audience?: CommentAudience, parentCommentId?: string, replyToCommentId?: string, replyToUserId?: string }
export interface ReportInput { targetType: 'post' | 'comment', targetId: string, reason: 'spam' | 'abuse' | 'privacy' | 'other', detail?: string }
export interface ReportResult { created: boolean, status: 'open' | 'resolved', textIssue?: ReportTextIssue }
export type ReportResolutionResult = CommunityReport & { textIssue?: ReportTextIssue }
export interface NotificationPage extends Page<CommunityNotification> { unreadCount: number, readBefore?: number }
export interface OwnDataDeletionStatus {
  status: 'active' | 'deleting' | 'absent'
  stage?: string
  processed?: number
  hasMore: boolean
}

// Synchronous local implementations preserve initial hydration; all mutations are awaited by UI.
export interface CommunityRepository {
  mode: BackendMode
  environment?: string
  feedV2Enabled?: boolean
  postLifecycleEnabled?: boolean
  postTrashEnabled?: boolean
  retry?: () => void
  localInteractions?: {
    issue: () => string
    retry: () => void
    apply: (post: CommunityPost) => CommunityPost
    backup: () => string
    reset: (backupKey: string) => void
  }
  initialize: () => Promise<CommunityUser>
  activateAccount: () => Promise<CommunityUser>
  getOwnDataDeletionStatus: () => Promise<OwnDataDeletionStatus>
  startOwnDataDeletion: () => Promise<OwnDataDeletionStatus>
  processOwnDataDeletion: () => Promise<OwnDataDeletionStatus>
  clearOwnLocalCaches: () => void
  pendingContentDeletions: () => PendingContentDeletion[]
  continueContentDeletion?: (item: PendingContentDeletion) => Promise<boolean>
  updateProfile: (profile: CommunityProfile) => Promise<CommunityUser>
  listPosts: (query?: PostQuery) => Promise<Page<CommunityPost>>
  listFeedV2?: (query: FeedQuery) => Promise<FeedPage>
  probeFeedV2?: (input: { query: FeedQuery, headToken: string }) => Promise<{ hasNew: boolean }>
  changePostLifecycle?: (input: PostLifecycleInput) => Promise<PostLifecycleResult>
  listMyTrashedPosts?: (input?: { cursor?: string, limit?: number }) => Promise<Page<TrashedPostSummary>>
  getPost: (id: string) => Promise<CommunityPost | undefined>
  listComments: (postId: string, cursor?: string) => Promise<Page<CommunityComment>>
  getComment: (id: string) => Promise<CommunityComment | undefined>
  createPost: (input: PostInput, requestId: string) => Promise<CommunityPost>
  closePostDraftRequest?: (requestId: string) => Promise<PostDraftClosure>
  updatePost: (id: string, input: PostInput, expectedRevision: number, expectedMediaAssetIds?: string[]) => Promise<CommunityPost>
  deletePost: (id: string, expected: PostDeleteDecision) => Promise<void>
  setPostStatus: (id: string, status: PostStatus) => Promise<CommunityPost>
  createComment: (input: CommentInput, requestId: string) => Promise<CommunityComment>
  deleteComment: (id: string) => Promise<void>
  getTask: (postId: string) => Promise<TaskDetail>
  mutateTask: (input: TaskMutationInput, clientRequestId: string) => Promise<TaskDetail>
  listMyTasks: (role: MyTaskRole, cursor?: string) => Promise<Page<CommunityPost>>
  toggleInteraction: (id: string, field: 'likedBy' | 'favoritedBy') => Promise<CommunityPost>
  favoriteIds: () => string[]
  listNotifications: (cursor?: string) => Promise<NotificationPage>
  markNotificationsRead: (ids?: string[], readBefore?: number) => Promise<void>
  deleteNotifications: (ids: string[]) => Promise<void>
  report: (input: ReportInput) => Promise<ReportResult>
  listReports: (cursor?: string, status?: 'open' | 'resolved') => Promise<Page<CommunityReport>>
  resolveReport: (reportId: string, action: 'dismiss' | 'hide', adminNote?: string) => Promise<ReportResolutionResult>
}

export function clientRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
}
