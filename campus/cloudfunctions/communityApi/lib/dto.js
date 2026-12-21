const { avatarSource } = require('./profile-avatar')
const { defaultNickname, usesDefaultNickname } = require('./profile-name')
const { clean } = require('./validation')

const iso = value => new Date(value).toISOString()
function publicUser(user) {
  const fallback = usesDefaultNickname(user)
  return { publicUserId: user.publicUserId, displayName: fallback ? defaultNickname : user.displayName, ...(fallback && { usesDefaultNickname: true }), major: user.major || '', className: user.className || '', profileSource: 'self_reported' }
}
function currentPublicUser(user) {
  const avatar = avatarSource(user.avatar)
  return { ...publicUser(user), ...(avatar && { avatar }) }
}
function currentAuthor(row, author, id) {
  return author && author.publicUserId === id && typeof author.displayName === 'string' && author.displayName
    ? currentPublicUser(author)
    : publicUser(row)
}
function needsProfileSetup(user) {
  return user.profileSetupComplete !== true || usesDefaultNickname(user) || !user.displayName || !avatarSource(user.avatar)
}
function currentUserDto(user, enforceProfileSetup) {
  return { ...currentPublicUser(user), role: user.role, ...(user.profileSetupComplete === true && { profileSetupComplete: true }), ...(enforceProfileSetup && needsProfileSetup(user) && { profileSetupRequired: true }) }
}
function optionalIso(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15 ? iso(value) : undefined
}
function postDto(p, author) {
  return feedPostDto(p, Date.now(), false, author)
}
function feedPostDto(p, now, pinned, author) {
  const archivedAt = optionalIso(p.archivedAt)
  const expiresAt = p.category === 'activity' ? optionalIso(p.expiresAt) : undefined
  const pinnedAt = !archivedAt && p.progressStatus !== 'ended' && (!expiresAt || p.expiresAt > now)
    && (p.pin?.until === undefined || p.pin.until > now)
    ? optionalIso(p.pin?.at)
    : undefined
  const feedMeta = archivedAt || expiresAt || pinnedAt
    ? { archivedAt, expiresAt, pinnedAt, pinUntil: pinnedAt ? optionalIso(p.pin.until) : undefined }
    : undefined
  const media = Array.isArray(p.media)
    ? p.media.filter(item => item && typeof item.id === 'string'
      && Number.isSafeInteger(item.width) && item.width > 0 && Number.isSafeInteger(item.height) && item.height > 0
      && ['image/jpeg', 'image/png'].includes(item.mime)).map(({ id, width, height, mime, originalAvailable }) => ({ id, width, height, mime, ...(originalAvailable === true && { originalAvailable: true }) }))
    : undefined
  return clean({ id: p._id, category: p.category, content: p.content, author: currentAuthor(p.author, author, p.authorUserId), context: p.context, storeId: p.storeId, linkedStore: p.linkedStore, progressStatus: p.progressStatus, commentCount: p.commentCount, createdAt: iso(p.createdAt), updatedAt: iso(p.updatedAt), editedAt: p.editedAt ? iso(p.editedAt) : undefined, editRevision: p.editRevision ?? 0, lostFoundMode: p.lostFoundMode, location: p.location, eventTime: p.eventTime, reward: p.reward, deadline: p.deadline, lifecycleRevision: p.lifecycleRevision, feedMeta, pinned: pinned === true ? true : undefined, media, mediaRevision: p.mediaRevision })
}
function commentDto(c, author) {
  const unavailable = c.visibility !== 'active'
  return clean({ id: c._id, postId: c.postId, author: currentAuthor(c.author, unavailable ? undefined : author, c.authorUserId), content: unavailable ? '该评论已不可见' : c.content, unavailable, audience: c.audience === 'private' ? 'private' : 'public', recipientUserId: c.audience === 'private' ? c.privateRecipientUserId : undefined, parentCommentId: c.parentCommentId, replyToCommentId: c.replyToCommentId, replyToUserId: c.replyToUserId, createdAt: iso(c.createdAt) })
}
function notificationDto(n, state) {
  if (n.type === 'system' && n.feedbackId) {
    return clean({
      id: n._id,
      recipientUserId: n.recipientUserId,
      type: 'system',
      feedbackId: n.feedbackId,
      preview: n.preview,
      readAt: n.readAt ? iso(n.readAt) : undefined,
      createdAt: iso(n.createdAt),
    })
  }
  const postAvailable = state.post?.visibility === 'active' && !state.post.trash
  const commentAvailable = postAvailable && state.canReadComment && state.comment?.visibility === 'active' && state.comment.postId === n.postId
  const privateComment = n.privateComment === true || state.comment?.audience === 'private'
  const preview = n.type === 'task_update' ? '任务有新进展，请进入查看' : !commentAvailable ? '原评论已不可见' : privateComment ? '收到一条仅你们双方可见的回复' : state.comment.content.slice(0, 80)
  return clean({
    id: n._id,
    recipientUserId: n.recipientUserId,
    type: n.type,
    actor: publicUser(n.actor),
    postId: n.postId,
    commentId: n.commentId,
    privateComment: privateComment || undefined,
    commentUnavailable: n.commentId && !commentAvailable ? true : undefined,
    preview,
    postPreview: postAvailable ? state.post.content.slice(0, 80) : '原内容已不可见',
    targetUnavailable: !postAvailable,
    readAt: n.readAt ? iso(n.readAt) : undefined,
    createdAt: iso(n.createdAt),
  })
}
function reportDto(r, target, parentTrashed = false) {
  const recycled = parentTrashed || !!target?.trash
  return clean({
    id: r._id,
    targetType: r.targetType,
    targetId: r.targetId,
    reason: r.reason,
    detail: r.detail,
    status: r.status,
    createdAt: iso(r.createdAt),
    resolvedAt: r.resolvedAt ? iso(r.resolvedAt) : undefined,
    resolution: r.resolution,
    adminNote: r.adminNote,
    target: {
      visibility: recycled ? 'hidden' : target?.visibility || 'unavailable',
      preview: recycled ? '原内容已不可见' : target?.content ? target.content.slice(0, 160) : r.targetPreview || '原内容已不可见',
      postId: r.targetType === 'comment' ? (target?.postId || r.targetPostId) : undefined,
      author: !recycled && target?.author ? publicUser(target.author) : undefined,
    },
  })
}
module.exports = { publicUser, currentUserDto, needsProfileSetup, postDto, feedPostDto, commentDto, notificationDto, reportDto }
