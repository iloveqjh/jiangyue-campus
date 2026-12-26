export interface ReplyTarget {
  rootId: string
  targetCommentId: string
  userId: string
  nickname: string
  privateOnly?: boolean
}

export interface ReplyDraft {
  content: string
  audience?: 'public' | 'private'
  recipientUserId?: string
  target?: ReplyTarget
  pending?: { key: string, requestId: string }
}

export function replyDraftKey(mode: string, userId: string, postId: string) {
  return `nanyue:reply-draft:v1:${encodeURIComponent(mode)}:${encodeURIComponent(userId)}:${encodeURIComponent(postId)}`
}

export function parseReplyDraft(value: unknown): ReplyDraft | undefined {
  if (!value || typeof value !== 'object')
    return
  const draft = value as Partial<ReplyDraft>
  if (typeof draft.content !== 'string' || draft.content.length > 500)
    return
  const target = draft.target
  if (target && !['rootId', 'targetCommentId', 'userId', 'nickname'].every(key => typeof target[key as keyof ReplyTarget] === 'string'))
    return
  if (draft.audience !== undefined && draft.audience !== 'public' && draft.audience !== 'private')
    return
  if (target?.privateOnly !== undefined && typeof target.privateOnly !== 'boolean')
    return
  // An explicit empty recipient is a private draft awaiting its first selection.
  if (draft.audience === 'private' && (typeof draft.recipientUserId !== 'string' || (!draft.recipientUserId && (target || draft.pending))))
    return
  if (target?.privateOnly && draft.audience !== 'private')
    return
  if (draft.pending && (typeof draft.pending.key !== 'string' || typeof draft.pending.requestId !== 'string' || !/^[\w-]{1,128}$/.test(draft.pending.requestId)))
    return
  return { content: draft.content, audience: draft.audience ?? 'public', recipientUserId: draft.audience === 'private' ? draft.recipientUserId : undefined, target: target ? { ...target } : undefined, pending: draft.pending ? { ...draft.pending } : undefined }
}
