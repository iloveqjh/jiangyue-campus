export type NotificationType = 'comment' | 'reply' | 'like' | 'system' | 'task'
export type NotificationFilter = 'all' | 'interaction' | 'system'

export interface CommunityNotification {
  privateComment?: boolean
  commentUnavailable?: boolean
  actor?: import('./community').CommunityUser
  postPreview?: string
  targetUnavailable?: boolean
  id: string
  recipientUserId: string
  type: NotificationType
  actorUserId?: string
  postId?: string
  commentId?: string
  feedbackId?: string
  content?: string
  createdAt: string
  readAt?: string
}

export interface MessagesSnapshot {
  version: 1
  notifications: CommunityNotification[]
}
