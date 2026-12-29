export type PostType = 'dynamic' | 'help' | 'lost-found' | 'task' | 'activity'
export type TaskStatus = 'open' | 'confirming' | 'in_progress' | 'awaiting_completion' | 'completed' | 'cancelled'
export type PostStatus = 'pending' | 'resolved' | 'closed' | 'processing' | 'returned' | TaskStatus | 'upcoming' | 'ended'
export type CommentAudience = 'public' | 'private'
export type MyTaskRole = 'published' | 'applied' | 'accepted'
export type TaskAction = 'apply' | 'withdraw' | 'select' | 'accept' | 'decline' | 'release' | 'cancel' | 'reopen' | 'request_completion' | 'complete' | 'share_contact' | 'revoke_contact'
export type CampusContextType = 'course' | 'affair' | 'service' | 'event'

export interface CampusContext {
  type: CampusContextType
  id: string
  title: string
}

export interface CommunityUser {
  role?: 'user' | 'admin'
  profileSource: 'self_reported'
  id: string
  nickname: string
  avatar?: string
  usesDefaultNickname?: true
  profileSetupComplete?: true
  profileSetupRequired?: true
  major?: string
  className?: string
}

export interface CommunityProfile {
  nickname: string
  major?: string
  className?: string
  avatar?: string | null
  avatarAssetId?: string | null
  completeProfileSetup?: true
}

export interface CommunityPost {
  media?: { id: string, width: number, height: number, mime: string, originalAvailable?: true }[]
  mediaRevision?: number
  author?: CommunityUser
  commentCount?: number
  id: string
  authorId: string
  type: PostType
  content: string
  createdAt: string
  updatedAt?: string
  editedAt?: string
  editRevision?: number
  pinned?: boolean
  lifecycleRevision?: number
  feedMeta?: { archivedAt?: string, expiresAt?: string, pinnedAt?: string, pinUntil?: string }
  status?: PostStatus
  tags?: string[]
  images?: string[]
  lostFoundMode?: 'lost' | 'found'
  location?: string
  eventTime?: string
  reward?: string
  deadline?: string
  context?: CampusContext
  storeId?: string
  linkedStore?: { id: string, name: string }
  likedBy: string[]
  favoritedBy: string[]
}

export interface CommunityComment {
  audience?: CommentAudience
  recipientUserId?: string
  author?: CommunityUser
  replyToCommentId?: string
  unavailable?: boolean
  id: string
  postId: string
  authorId: string
  content: string
  createdAt: string
  parentCommentId?: string
  replyToUserId?: string
}

export interface TaskApplication {
  id: string
  postId: string
  applicant: CommunityUser
  note: string
  status: 'pending' | 'selected' | 'accepted' | 'withdrawn' | 'declined'
  createdAt: string
  updatedAt: string
}

export interface TaskContact {
  id: string
  ownerUserId: string
  kind: 'wechat' | 'phone'
  value: string
  createdAt: string
}

export interface TaskDetail {
  postId: string
  status: TaskStatus
  revision: number
  applications: TaskApplication[]
  selectedApplicationId?: string
  contacts: TaskContact[]
}

export interface TaskMutationInput {
  postId: string
  action: TaskAction
  expectedRevision: number
  expectedPostRevision?: number
  applicationId?: string
  note?: string
  kind?: TaskContact['kind']
  value?: string
}

export interface CommunitySnapshot {
  version: 1 | 2
  feedRevisions?: Record<string, number>
  currentUserId: string
  currentUserProfile?: { nickname: string, major?: string, className?: string, avatar?: string, usesDefaultNickname?: true, profileSetupComplete?: true }
  posts: CommunityPost[]
  comments: CommunityComment[]
  tasks?: Record<string, TaskDetail>
  taskRequests?: Record<string, { postId: string, fingerprint: string }>
  publicationRequests?: Record<string, { id: string, fingerprint: string, erased?: true }>
  removedPosts?: Record<string, 'deleted' | 'hidden'>
  feedRevision?: number
  lifecycleRequests?: Record<string, { postId: string, intent: string }>
  trashedPosts?: Record<string, { post: CommunityPost, comments: CommunityComment[], task?: TaskDetail, until: number, blocked?: boolean }>
  postChanges?: { postId: string, authorId: string, changedAt: string, kind: 'edit' | 'status', previous: PostInput, status?: PostStatus }[]
}

export type ReportTextIssue = 'CONTENT_REJECTED' | 'MODERATION_UNAVAILABLE' | 'RATE_LIMITED' | 'ALREADY_HANDLED'
export type ReportReason = 'spam' | 'abuse' | 'privacy' | 'other'
export type ReportResolution = 'dismissed' | 'content_hidden' | 'already_hidden' | 'content_unavailable'
export interface CommunityReport {
  id: string
  targetType: 'post' | 'comment'
  targetId: string
  reason: ReportReason
  detail: string
  status: 'open' | 'resolved'
  createdAt: string
  resolvedAt?: string
  resolution?: ReportResolution
  adminNote?: string
  target: { visibility: 'active' | 'hidden' | 'deleted' | 'unavailable', preview: string, postId?: string, author?: CommunityUser }
}

export interface PostInput {
  mediaAssetIds?: string[]
  storeId?: string
  type: PostType
  content: string
  lostFoundMode?: 'lost' | 'found'
  location?: string
  eventTime?: string
  reward?: string
  deadline?: string
  context?: CampusContext
}
