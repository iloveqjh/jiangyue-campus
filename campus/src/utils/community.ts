import type { CommunityComment, CommunityPost, CommunitySnapshot, PostInput, PostStatus, PostType, TaskDetail } from '../types/community'
import { COMMUNITY_USERS, POST_TYPES } from '../data/community'
import { normalizeCampusContext } from './campus-context'

const statusByType: Record<PostType, PostStatus[]> = {
  'dynamic': [],
  'help': ['pending', 'resolved', 'closed'],
  'lost-found': ['processing', 'returned', 'closed'],
  'task': ['open', 'confirming', 'in_progress', 'awaiting_completion', 'completed', 'cancelled'],
  'activity': ['upcoming', 'ended', 'cancelled'],
}

export const OPEN_POST_TYPES: PostType[] = POST_TYPES.map(item => item.value)
export const POST_EDIT_EXPIRED_MESSAGE = '这条内容当前不能编辑，请刷新确认状态。'

export function canEditPost(post: Pick<CommunityPost, 'createdAt'> & Partial<Pick<CommunityPost, 'type' | 'status'>>): boolean {
  return Number.isFinite(Date.parse(post.createdAt)) && (post.type !== 'task' || (post.status ?? 'open') === 'open')
}

export function formatEditedTime(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime()))
    return ''
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export const STATUS_LABELS: Record<PostStatus, string> = {
  pending: '待解决',
  resolved: '已解决',
  closed: '已关闭',
  processing: '处理中',
  returned: '已找回 / 已归还',
  open: '待响应',
  confirming: '待接单确认',
  in_progress: '进行中',
  awaiting_completion: '待确认完成',
  completed: '已完成',
  cancelled: '已取消',
  upcoming: '待开始',
  ended: '已结束',
}

export function typeLabel(type: PostType): string {
  return POST_TYPES.find(item => item.value === type)?.label ?? '动态'
}

export function statusLabel(post: CommunityPost): string {
  return post.status ? STATUS_LABELS[post.status] : ''
}

export function statusActions(post: CommunityPost): { status: PostStatus, label: string }[] {
  if (post.type === 'help')
    return post.status === 'pending' ? [{ status: 'resolved', label: '标记已解决' }, { status: 'closed', label: '关闭需求（不再需要）' }] : [{ status: 'pending', label: '恢复待解决' }]
  if (post.type === 'lost-found')
    return post.status === 'processing' ? [{ status: 'returned', label: post.lostFoundMode === 'found' ? '标记已归还' : '标记已找回' }, { status: 'closed', label: '关闭线索' }] : [{ status: 'processing', label: '恢复处理中' }]
  if (post.type === 'task')
    return []
  if (post.type === 'activity')
    return post.status === 'upcoming' ? [{ status: 'ended', label: '标记已结束' }, { status: 'cancelled', label: '取消活动' }] : [{ status: 'upcoming', label: '恢复待开始' }]
  return []
}

export function sortPosts(posts: CommunityPost[]): CommunityPost[] {
  return [...posts].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
    || b.id.localeCompare(a.id))
}

export function commentsForPost(comments: CommunityComment[], postId: string): CommunityComment[] {
  return comments.filter(item => item.postId === postId).sort(compareCommentsNewest)
}

export function compareCommentsNewest(a: Pick<CommunityComment, 'createdAt' | 'id'>, b: Pick<CommunityComment, 'createdAt' | 'id'>): number {
  return Date.parse(b.createdAt) - Date.parse(a.createdAt) || (b.id < a.id ? -1 : Number(b.id > a.id))
}

export function formatCommunityTime(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime()))
    return ''
  const now = new Date()
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60000)
  if (minutes >= 0 && minutes < 1)
    return '刚刚'
  if (minutes >= 1 && minutes < 60)
    return `${minutes} 分钟前`
  if (minutes >= 60 && minutes < 1440)
    return `${Math.floor(minutes / 60)} 小时前`
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export function postMeta(post: CommunityPost): string {
  if (post.type === 'lost-found')
    return [post.lostFoundMode === 'found' ? '招领' : '寻物', post.location, post.eventTime].filter(Boolean).join(' · ')
  if (post.type === 'task')
    return [post.reward, post.deadline, post.location].filter(Boolean).join(' · ')
  if (post.type === 'activity')
    return [post.eventTime, post.location].filter(Boolean).join(' · ')
  return ''
}

export function normalizePostInput(input: PostInput): PostInput {
  const content = input.content.trim()
  if (!POST_TYPES.some(item => item.value === input.type) || !content || content.length > 1000)
    throw new Error('请选择类型并填写 1～1000 字的正文。')
  const optional = (value: string | undefined, max: number) => {
    if (value && value.trim().length > max)
      throw new Error(`补充信息不能超过 ${max} 字。`)
    return value?.trim() || undefined
  }
  const context = normalizeCampusContext(input.context)
  const media = input.mediaAssetIds === undefined ? {} : { mediaAssetIds: normalizeMediaRefs(input.mediaAssetIds) }
  if (input.storeId !== undefined && (input.type !== 'dynamic' || !validStoreId(input.storeId)))
    throw new Error('请重新选择要关联的门店。')
  if (input.type === 'lost-found')
    return { type: input.type, content, lostFoundMode: input.lostFoundMode === 'found' ? 'found' : 'lost', location: optional(input.location, 60), eventTime: optional(input.eventTime, 60), context, ...media }
  if (input.type === 'task')
    return { type: input.type, content, reward: optional(input.reward, 40), deadline: optional(input.deadline, 60), location: optional(input.location, 60), context, ...media }
  if (input.type === 'activity')
    return { type: input.type, content, eventTime: optional(input.eventTime, 60), location: optional(input.location, 60), context, ...media }
  return { type: input.type, content, context, ...media, ...(input.storeId && { storeId: input.storeId }) }
}

export function validStoreId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,128}$/.test(value)
}

export const MAX_POST_IMAGES = 9

export function normalizeMediaRefs(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > MAX_POST_IMAGES || new Set(raw).size !== raw.length
    || !raw.every(id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id))) {
    throw new Error('图片引用格式异常，请重新选择。')
  }
  return [...raw]
}

export function defaultStatus(type: PostType): PostStatus | undefined {
  return statusByType[type][0]
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function optionalText(value: unknown, max: number): boolean {
  return value === undefined || (typeof value === 'string' && value.length <= max)
}

function knownIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(id => typeof id === 'string' && COMMUNITY_USERS.some(user => user.id === id)) && new Set(value).size === value.length
}

function validPost(value: unknown): value is CommunityPost {
  if (!record(value))
    return false
  const type = value.type
  if (typeof type !== 'string' || !POST_TYPES.some(item => item.value === type))
    return false
  return typeof value.id === 'string' && value.id.length > 0
    && typeof value.authorId === 'string' && COMMUNITY_USERS.some(user => user.id === value.authorId)
    && typeof value.content === 'string' && value.content.trim().length > 0 && value.content.length <= 1000
    && timestamp(value.createdAt) && (value.updatedAt === undefined || timestamp(value.updatedAt))
    && (value.editedAt === undefined || timestamp(value.editedAt))
    && (value.pinned === undefined || typeof value.pinned === 'boolean')
    && (value.lifecycleRevision === undefined || (Number.isSafeInteger(value.lifecycleRevision) && (value.lifecycleRevision as number) >= 0))
    && (value.feedMeta === undefined || (record(value.feedMeta) && Object.values(value.feedMeta).every(timestamp)))
    && (value.status === undefined ? type === 'dynamic' : statusByType[type as PostType].includes(value.status as PostStatus))
    && knownIds(value.likedBy) && knownIds(value.favoritedBy)
    && (value.lostFoundMode === undefined || (type === 'lost-found' && (value.lostFoundMode === 'lost' || value.lostFoundMode === 'found')))
    && optionalText(value.location, 60) && optionalText(value.eventTime, 60)
    && optionalText(value.reward, 40) && optionalText(value.deadline, 60)
    && (value.storeId === undefined || (type === 'dynamic' && validStoreId(value.storeId)))
    && (value.linkedStore === undefined || (record(value.linkedStore) && validStoreId(value.storeId)
      && value.linkedStore.id === value.storeId && typeof value.linkedStore.name === 'string' && !!value.linkedStore.name.trim()))
    && (value.tags === undefined || (Array.isArray(value.tags) && value.tags.every(tag => typeof tag === 'string' && tag.length <= 30)))
    && (value.images === undefined || (Array.isArray(value.images) && value.images.every(image => typeof image === 'string' && image.length <= 500)))
}

function validComment(value: unknown): value is CommunityComment {
  return record(value) && typeof value.id === 'string' && value.id.length > 0
    && typeof value.postId === 'string' && typeof value.authorId === 'string'
    && COMMUNITY_USERS.some(user => user.id === value.authorId)
    && typeof value.content === 'string' && value.content.trim().length > 0 && value.content.length <= 500
    && timestamp(value.createdAt)
    && (value.parentCommentId === undefined || typeof value.parentCommentId === 'string')
    && (value.replyToUserId === undefined || (typeof value.replyToUserId === 'string' && COMMUNITY_USERS.some(user => user.id === value.replyToUserId)))
    && (value.audience === undefined || ['public', 'private'].includes(value.audience as string))
    && (value.audience === 'private' ? typeof value.recipientUserId === 'string' && COMMUNITY_USERS.some(user => user.id === value.recipientUserId) : value.recipientUserId === undefined)
}

function validTask(value: unknown): value is TaskDetail {
  if (!record(value) || typeof value.postId !== 'string' || !['open', 'confirming', 'in_progress', 'awaiting_completion', 'completed', 'cancelled'].includes(value.status as string)
    || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0
    || !Array.isArray(value.applications) || value.applications.length > 50 || !Array.isArray(value.contacts) || value.contacts.length > 4) {
    return false
  }
  if (!value.applications.every(a => record(a) && typeof a.id === 'string' && !!a.id && a.postId === value.postId
    && record(a.applicant) && COMMUNITY_USERS.some(user => user.id === (a.applicant as Record<string, unknown>).id)
    && typeof a.applicant.nickname === 'string' && a.applicant.profileSource === 'self_reported'
    && typeof a.note === 'string' && a.note.length <= 200 && ['pending', 'selected', 'accepted', 'withdrawn', 'declined'].includes(a.status as string)
    && timestamp(a.createdAt) && timestamp(a.updatedAt))) {
    return false
  }
  if (!value.contacts.every(c => record(c) && typeof c.id === 'string' && !!c.id && COMMUNITY_USERS.some(user => user.id === c.ownerUserId)
    && ['wechat', 'phone'].includes(c.kind as string) && typeof c.value === 'string' && !!c.value.trim() && c.value.length <= 40 && timestamp(c.createdAt))) {
    return false
  }
  return new Set(value.applications.map(a => a.id)).size === value.applications.length
    && new Set(value.contacts.map(c => c.id)).size === value.contacts.length
    && (value.selectedApplicationId === undefined || (typeof value.selectedApplicationId === 'string' && value.applications.some(a => a.id === value.selectedApplicationId)))
}

export function validProfileAvatar(value: unknown, maxLength = 43715): value is string {
  return typeof value === 'string' && value.length <= maxLength && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(value)
}

function validProfile(value: unknown): value is NonNullable<CommunitySnapshot['currentUserProfile']> {
  return record(value) && typeof value.nickname === 'string'
    && value.nickname.trim().length >= 1 && value.nickname.trim().length <= 20
    && optionalText(value.major, 40) && optionalText(value.className, 40)
    && (value.avatar === undefined || validProfileAvatar(value.avatar))
    && (value.usesDefaultNickname === undefined || value.usesDefaultNickname === true)
    && (value.profileSetupComplete === undefined || value.profileSetupComplete === true)
}

// Keep the old reader's canonical JSON shape on downgrade. The separate flag
// distinguishes a tombstone from an ordinary post with the same wording.
export function erasedPublicationFingerprint(key: string): string {
  return JSON.stringify(key.startsWith('post:')
    ? { type: 'dynamic', content: '已删除' }
    : { postId: 'deleted', content: '已删除' })
}

function validPublicationRequests(value: unknown): boolean {
  if (!record(value))
    return false
  return Object.entries(value).every(([key, entry]) => {
    if (!/^(?:post|comment):me:[\w-]{1,128}$/.test(key) || !record(entry)
      || typeof entry.id !== 'string' || !entry.id || entry.id.length > 200
      || typeof entry.fingerprint !== 'string' || entry.fingerprint.length > 8000) {
      return false
    }
    if (entry.erased !== undefined)
      return entry.erased === true && entry.fingerprint === erasedPublicationFingerprint(key)
    const intent: unknown = JSON.parse(entry.fingerprint)
    if (!record(intent))
      return false
    if (key.startsWith('post:'))
      return JSON.stringify(normalizePostInput(intent as unknown as PostInput)) === entry.fingerprint
    return typeof intent.postId === 'string' && !!intent.postId
      && typeof intent.content === 'string' && !!intent.content.trim() && intent.content.length <= 500
      && (intent.replyToCommentId === undefined || typeof intent.replyToCommentId === 'string')
      && (intent.audience === undefined || ['public', 'private'].includes(intent.audience as string))
      && JSON.stringify({ postId: intent.postId, content: intent.content.trim(), replyToCommentId: intent.replyToCommentId, ...(intent.audience ? { audience: intent.audience } : {}) }) === entry.fingerprint
  })
}

export function parseCommunitySnapshot(raw: unknown): CommunitySnapshot | null {
  try {
    const value: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!record(value) || ![1, 2].includes(value.version as number) || value.currentUserId !== 'me' || !Array.isArray(value.posts) || !Array.isArray(value.comments))
      return null
    if (value.currentUserProfile !== undefined && !validProfile(value.currentUserProfile))
      return null
    if (value.publicationRequests !== undefined && !validPublicationRequests(value.publicationRequests))
      return null
    if (!value.posts.every(validPost) || !value.comments.every(validComment))
      return null
    const posts: CommunityPost[] = value.posts
    const comments: CommunityComment[] = value.comments
    const postsById = new Map(posts.map(post => [post.id, post]))
    const commentsById = new Map(comments.map(comment => [comment.id, comment]))
    if (postsById.size !== posts.length || commentsById.size !== comments.length)
      return null
    if (value.tasks !== undefined && (!record(value.tasks) || Object.entries(value.tasks).some(([id, task]) => !validTask(task) || task.postId !== id || postsById.get(id)?.type !== 'task')))
      return null
    if (value.taskRequests !== undefined && (!record(value.taskRequests) || Object.entries(value.taskRequests).some(([id, request]) => !/^[\w:-]{1,250}$/.test(id) || !record(request) || typeof request.postId !== 'string' || typeof request.fingerprint !== 'string' || request.fingerprint.length > 2000)))
      return null
    if (value.removedPosts !== undefined && (!record(value.removedPosts) || Object.entries(value.removedPosts).some(([id, visibility]) => !id || !['deleted', 'hidden'].includes(visibility as string))))
      return null
    if (value.feedRevision !== undefined && (!Number.isSafeInteger(value.feedRevision) || (value.feedRevision as number) < 0))
      return null
    if (value.feedRevisions !== undefined && (!record(value.feedRevisions) || Object.values(value.feedRevisions).some(revision => !Number.isSafeInteger(revision) || (revision as number) < 0)))
      return null
    if (value.lifecycleRequests !== undefined && (!record(value.lifecycleRequests) || Object.values(value.lifecycleRequests).some(request => !record(request) || typeof request.postId !== 'string' || typeof request.intent !== 'string')))
      return null
    if (value.trashedPosts !== undefined && (!record(value.trashedPosts) || Object.entries(value.trashedPosts).some(([id, entry]) => {
      if (!record(entry) || !validPost(entry.post) || entry.post.id !== id || !Number.isSafeInteger(entry.until)
        || (entry.blocked !== undefined && typeof entry.blocked !== 'boolean')
        || !record(value.removedPosts) || value.removedPosts[id] !== 'hidden') {
        return true
      }
      // Validate the archived reply and task graph with the same v1 parser.
      return !parseCommunitySnapshot({ version: 1, currentUserId: 'me', posts: [entry.post], comments: entry.comments, tasks: entry.task && { [id]: entry.task } })
    }))) {
      return null
    }
    if (value.postChanges !== undefined && (!Array.isArray(value.postChanges) || value.postChanges.length > 200 || value.postChanges.some(change => !record(change) || typeof change.postId !== 'string' || typeof change.authorId !== 'string' || !timestamp(change.changedAt) || !['edit', 'status'].includes(change.kind as string) || !record(change.previous))))
      return null
    if (record(value.removedPosts) && posts.some(post => Object.hasOwn(value.removedPosts as Record<string, unknown>, post.id)))
      return null
    if (comments.some((comment) => {
      if (!postsById.has(comment.postId))
        return true
      if (!comment.parentCommentId)
        return false
      const parent = commentsById.get(comment.parentCommentId)
      return !parent || !!parent.parentCommentId || parent.postId !== comment.postId
    })) {
      return null
    }
    return {
      version: value.version as 1 | 2,
      ...(value.feedRevisions && { feedRevisions: { ...value.feedRevisions as Record<string, number> } }),
      currentUserId: value.currentUserId,
      ...(value.currentUserProfile ? { currentUserProfile: { ...value.currentUserProfile } } : {}),
      posts: posts.map(({ context, ...post }) => {
        const normalizedContext = normalizeCampusContext(context)
        return {
          ...post,
          ...(normalizedContext ? { context: normalizedContext } : {}),
          likedBy: [...post.likedBy],
          favoritedBy: [...post.favoritedBy],
          tags: post.tags ? [...post.tags] : undefined,
          images: post.images ? [...post.images] : undefined,
        }
      }),
      comments: comments.map(comment => ({ ...comment })),
      ...(value.tasks ? { tasks: JSON.parse(JSON.stringify(value.tasks)) as CommunitySnapshot['tasks'] } : {}),
      ...(value.taskRequests ? { taskRequests: { ...value.taskRequests as CommunitySnapshot['taskRequests'] } } : {}),
      ...(value.publicationRequests ? { publicationRequests: Object.fromEntries(Object.entries(value.publicationRequests as NonNullable<CommunitySnapshot['publicationRequests']>).map(([key, entry]) => [key, { ...entry }])) } : {}),
      ...(value.removedPosts ? { removedPosts: { ...value.removedPosts as CommunitySnapshot['removedPosts'] } } : {}),
      ...(value.feedRevision !== undefined && { feedRevision: value.feedRevision as number }),
      ...(value.lifecycleRequests && { lifecycleRequests: { ...value.lifecycleRequests as CommunitySnapshot['lifecycleRequests'] } }),
      ...(value.trashedPosts && { trashedPosts: { ...value.trashedPosts as CommunitySnapshot['trashedPosts'] } }),
      ...(value.postChanges ? { postChanges: (value.postChanges as NonNullable<CommunitySnapshot['postChanges']>).map(change => ({ ...change, previous: normalizePostInput(change.previous) })) } : {}),
    }
  }
  catch {
    return null
  }
}
