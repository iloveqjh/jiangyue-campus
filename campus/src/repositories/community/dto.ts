import type { CommunityComment, CommunityPost, CommunityReport, CommunityUser, PostStatus, PostType, ReportTextIssue, TaskApplication, TaskContact, TaskDetail, TaskStatus } from '../../types/community'
import type { CommunityNotification } from '../../types/messages'
import type { Page } from './contract'
import { normalizeCampusContext } from '../../utils/campus-context'
import { validProfileAvatar, validStoreId } from '../../utils/community'
import { apiError } from './runtime'

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw apiError('INVALID_RESPONSE')
  return value as Record<string, unknown>
}
function text(value: unknown, optional = false): string {
  if (optional && (value === undefined || value === null))
    return ''
  if (typeof value !== 'string' || (!optional && !value))
    throw apiError('INVALID_RESPONSE')
  return value
}
function date(value: unknown): string {
  const result = text(value)
  if (!Number.isFinite(Date.parse(result)))
    throw apiError('INVALID_RESPONSE')
  return result
}
export function count(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw apiError('INVALID_RESPONSE')
  return value as number
}
export function userDto(raw: unknown, includeRole = false): CommunityUser {
  const u = object(raw)
  if (u.profileSource !== 'self_reported' || (includeRole ? !['user', 'admin'].includes(u.role as string) : u.role !== undefined))
    throw apiError('INVALID_RESPONSE')
  const avatar = validProfileAvatar(u.avatar, 8215) ? u.avatar : undefined
  return { id: text(u.publicUserId), nickname: text(u.displayName), major: text(u.major, true), className: text(u.className, true), profileSource: 'self_reported', role: includeRole ? u.role as 'user' | 'admin' : undefined, ...(avatar && { avatar }), ...(u.usesDefaultNickname === true && { usesDefaultNickname: true }), ...(includeRole && u.profileSetupComplete === true && { profileSetupComplete: true }), ...(includeRole && u.profileSetupRequired === true && { profileSetupRequired: true }) }
}
const statuses: Record<PostType, (PostStatus | undefined)[]> = {
  'dynamic': [undefined],
  'help': ['pending', 'resolved', 'closed'],
  'lost-found': ['processing', 'returned', 'closed'],
  'task': ['open', 'confirming', 'in_progress', 'awaiting_completion', 'completed', 'cancelled'],
  'activity': ['upcoming', 'ended', 'cancelled'],
}
export function postDto(raw: unknown): CommunityPost {
  const p = object(raw)
  const type = text(p.category) as PostType
  if (!Object.hasOwn(statuses, type) || !statuses[type].includes(p.progressStatus as PostStatus | undefined))
    throw apiError('INVALID_RESPONSE')
  const author = userDto(p.author)
  const context = normalizeCampusContext(p.context)
  if (p.context != null && (!context || context.type !== 'course'))
    throw apiError('INVALID_RESPONSE')
  const feedMeta = p.feedMeta === undefined ? undefined : object(p.feedMeta)
  const media = p.media === undefined ? undefined : mediaDto(p.media)
  const storeId = p.storeId
  const linkedStore = p.linkedStore === undefined ? undefined : object(p.linkedStore)
  if ((storeId !== undefined && (type !== 'dynamic' || !validStoreId(storeId)))
    || (linkedStore && (!validStoreId(storeId) || linkedStore.id !== storeId))) {
    throw apiError('INVALID_RESPONSE')
  }
  return {
    id: text(p.id),
    authorId: author.id,
    author,
    type,
    content: text(p.content),
    createdAt: date(p.createdAt),
    updatedAt: p.updatedAt ? date(p.updatedAt) : undefined,
    editedAt: p.editedAt ? date(p.editedAt) : undefined,
    editRevision: count(p.editRevision ?? 0),
    ...(media && { media }),
    ...(validStoreId(storeId) && { storeId }),
    ...(linkedStore && validStoreId(storeId) && { linkedStore: { id: storeId, name: text(linkedStore.name) } }),
    ...(p.mediaRevision !== undefined && { mediaRevision: count(p.mediaRevision) }),
    ...(p.lifecycleRevision !== undefined && { lifecycleRevision: count(p.lifecycleRevision) }),
    ...(p.pinned === true && { pinned: true }),
    ...(feedMeta && { feedMeta: {
      archivedAt: feedMeta.archivedAt === undefined ? undefined : date(feedMeta.archivedAt),
      expiresAt: feedMeta.expiresAt === undefined ? undefined : date(feedMeta.expiresAt),
      pinnedAt: feedMeta.pinnedAt === undefined ? undefined : date(feedMeta.pinnedAt),
      pinUntil: feedMeta.pinUntil === undefined ? undefined : date(feedMeta.pinUntil),
    } }),
    status: p.progressStatus as PostStatus | undefined,
    context,
    commentCount: count(p.commentCount),
    lostFoundMode: p.lostFoundMode === 'found' ? 'found' : p.lostFoundMode === 'lost' ? 'lost' : undefined,
    location: text(p.location, true),
    eventTime: text(p.eventTime, true),
    reward: text(p.reward, true),
    deadline: text(p.deadline, true),
    likedBy: [],
    favoritedBy: [],
  }
}
function mediaDto(raw: unknown): NonNullable<CommunityPost['media']> {
  if (!Array.isArray(raw) || raw.length > 10)
    throw apiError('INVALID_RESPONSE')
  const items = raw.map((value) => {
    const item = object(value)
    const id = text(item.id)
    const width = count(item.width)
    const height = count(item.height)
    const mime = text(item.mime)
    if (!/^[\w-]{1,128}$/.test(id) || !width || !height || !['image/jpeg', 'image/png'].includes(mime))
      throw apiError('INVALID_RESPONSE')
    return { id, width, height, mime, ...(item.originalAvailable === true && { originalAvailable: true as const }) }
  })
  if (new Set(items.map(item => item.id)).size !== items.length)
    throw apiError('INVALID_RESPONSE')
  return items
}
export function commentDto(raw: unknown): CommunityComment {
  const c = object(raw)
  const author = userDto(c.author)
  const audience = c.audience ?? 'public'
  if (!['public', 'private'].includes(audience as string) || (audience === 'private' && !c.recipientUserId) || (audience === 'public' && c.recipientUserId != null))
    throw apiError('INVALID_RESPONSE')
  return { id: text(c.id), postId: text(c.postId), authorId: author.id, author, audience: audience as CommunityComment['audience'], recipientUserId: audience === 'private' ? text(c.recipientUserId) : undefined, content: text(c.content), createdAt: date(c.createdAt), parentCommentId: text(c.parentCommentId, true) || undefined, replyToCommentId: text(c.replyToCommentId, true) || undefined, replyToUserId: text(c.replyToUserId, true) || undefined, unavailable: c.unavailable === true }
}
export function taskDto(raw: unknown): TaskDetail {
  const t = object(raw)
  if (!['open', 'confirming', 'in_progress', 'awaiting_completion', 'completed', 'cancelled'].includes(t.status as string)
    || !Array.isArray(t.applications) || t.applications.length > 50 || !Array.isArray(t.contacts) || t.contacts.length > 4) {
    throw apiError('INVALID_RESPONSE')
  }
  const postId = text(t.postId)
  const applications: TaskApplication[] = t.applications.map((rawApplication) => {
    const a = object(rawApplication)
    if (!['pending', 'selected', 'accepted', 'withdrawn', 'declined'].includes(a.status as string) || a.postId !== postId)
      throw apiError('INVALID_RESPONSE')
    return { id: text(a.id), postId, applicant: userDto(a.applicant), note: text(a.note, true), status: a.status as TaskApplication['status'], createdAt: date(a.createdAt), updatedAt: date(a.updatedAt) }
  })
  const contacts: TaskContact[] = t.contacts.map((rawContact) => {
    const c = object(rawContact)
    if (!['wechat', 'phone'].includes(c.kind as string))
      throw apiError('INVALID_RESPONSE')
    return { id: text(c.id), ownerUserId: text(c.ownerUserId), kind: c.kind as TaskContact['kind'], value: text(c.value), createdAt: date(c.createdAt) }
  })
  if (new Set(applications.map(a => a.id)).size !== applications.length || new Set(contacts.map(c => c.id)).size !== contacts.length)
    throw apiError('INVALID_RESPONSE')
  return { postId, status: t.status as TaskStatus, revision: count(t.revision), applications, contacts, selectedApplicationId: text(t.selectedApplicationId, true) || undefined }
}
export function notificationDto(raw: unknown): CommunityNotification {
  const n = object(raw)
  if (n.type === 'system') {
    const feedbackId = text(n.feedbackId)
    if (!/^[\w-]{1,128}$/.test(feedbackId))
      throw apiError('INVALID_RESPONSE')
    return {
      id: text(n.id),
      recipientUserId: text(n.recipientUserId),
      type: 'system',
      feedbackId,
      content: text(n.preview),
      createdAt: date(n.createdAt),
      readAt: n.readAt ? date(n.readAt) : undefined,
    }
  }
  if (!['post_comment', 'comment_reply', 'task_update'].includes(n.type as string) || (n.privateComment !== undefined && typeof n.privateComment !== 'boolean'))
    throw apiError('INVALID_RESPONSE')
  const actor = userDto(n.actor)
  return {
    id: text(n.id),
    recipientUserId: text(n.recipientUserId),
    type: n.type === 'task_update' ? 'task' : n.type === 'post_comment' ? 'comment' : 'reply',
    actor,
    actorUserId: actor.id,
    postId: text(n.postId),
    commentId: n.type === 'task_update' ? undefined : text(n.commentId),
    privateComment: n.privateComment === true,
    commentUnavailable: n.commentUnavailable === true,
    content: n.privateComment === true ? '你收到一条仅双方可见的回复' : n.type === 'task_update' ? '任务状态有更新，请查看详情' : text(n.preview, true),
    postPreview: text(n.postPreview, true),
    targetUnavailable: n.targetUnavailable === true,
    createdAt: date(n.createdAt),
    readAt: n.readAt ? date(n.readAt) : undefined,
  }
}
export function reportTextIssueDto(value: unknown): ReportTextIssue | undefined {
  if (value === undefined || value === 'CONTENT_REJECTED' || value === 'MODERATION_UNAVAILABLE' || value === 'RATE_LIMITED' || value === 'ALREADY_HANDLED')
    return value
  throw apiError('INVALID_RESPONSE')
}

export function reportDto(raw: unknown): CommunityReport {
  const r = object(raw)
  const target = object(r.target)
  if (!['post', 'comment'].includes(r.targetType as string) || !['spam', 'abuse', 'privacy', 'other'].includes(r.reason as string) || !['open', 'resolved'].includes(r.status as string) || !['active', 'hidden', 'deleted', 'unavailable'].includes(target.visibility as string))
    throw apiError('INVALID_RESPONSE')
  return {
    id: text(r.id),
    targetType: r.targetType as 'post' | 'comment',
    targetId: text(r.targetId),
    reason: r.reason as CommunityReport['reason'],
    detail: text(r.detail, true),
    status: r.status as CommunityReport['status'],
    createdAt: date(r.createdAt),
    resolvedAt: r.resolvedAt ? date(r.resolvedAt) : undefined,
    resolution: r.resolution as CommunityReport['resolution'],
    adminNote: text(r.adminNote, true),
    target: { visibility: target.visibility as CommunityReport['target']['visibility'], preview: text(target.preview), postId: text(target.postId, true) || undefined, author: target.author ? userDto(target.author) : undefined },
  }
}
export function pageDto<T>(raw: unknown, mapper: (value: unknown) => T): Page<T> {
  const p = object(raw)
  if (!Array.isArray(p.items) || typeof p.hasMore !== 'boolean' || (p.hasMore && !p.cursor))
    throw apiError('INVALID_RESPONSE')
  return { items: p.items.map(mapper), hasMore: p.hasMore, cursor: text(p.cursor, true) || undefined }
}
