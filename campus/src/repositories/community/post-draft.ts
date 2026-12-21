import type { PostInput, PostType } from '../../types/community'
import { normalizeCampusContext } from '../../utils/campus-context'
import { normalizeMediaRefs, OPEN_POST_TYPES, validStoreId } from '../../utils/community'

export interface PostDraft {
  input: PostInput
  key: string
  requestId: string
  pendingMediaRequestId?: string
  stagedPhotos?: true
  candidateRoom?: string
}

export const LEGACY_POST_DRAFT_KEY = 'nanyue:post-draft:v1'

export function postDraftKey(mode: string, environment: string, userId: string, channel?: PostType) {
  const accountKey = `nanyue:post-draft:v2:${encodeURIComponent(mode)}:${encodeURIComponent(environment)}:${encodeURIComponent(userId)}`
  return channel ? `${accountKey}:channel:${channel}` : accountKey
}

export function postDraftFingerprint(input: PostInput): string {
  return JSON.stringify({
    type: input.type,
    content: input.content,
    lostFoundMode: input.lostFoundMode ?? 'lost',
    location: input.location ?? '',
    eventTime: input.eventTime ?? '',
    reward: input.reward ?? '',
    deadline: input.deadline ?? '',
    context: normalizeCampusContext(input.context),
    ...(input.mediaAssetIds !== undefined && { mediaAssetIds: input.mediaAssetIds }),
    ...(input.storeId !== undefined && { storeId: input.storeId }),
  })
}

export function parsePostDraft(raw: unknown): PostDraft | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return
  const draft = raw as Partial<PostDraft>
  const input = draft.input
  const pendingMediaRequestId = draft.pendingMediaRequestId
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || !OPEN_POST_TYPES.includes(input.type) || typeof input.content !== 'string' || input.content.length > 1000
    || typeof draft.requestId !== 'string' || !/^[\w-]{1,128}$/.test(draft.requestId)
    || (pendingMediaRequestId !== undefined && (typeof pendingMediaRequestId !== 'string' || !/^[\w-]{1,128}$/.test(pendingMediaRequestId)))) {
    return
  }
  for (const [field, maximum] of [['location', 60], ['eventTime', 60], ['reward', 40], ['deadline', 60]] as const) {
    if (input[field] !== undefined && (typeof input[field] !== 'string' || input[field].length > maximum))
      return
  }
  if (input.lostFoundMode !== undefined && !['lost', 'found'].includes(input.lostFoundMode))
    return
  const context = normalizeCampusContext(input.context)
  if (input.context !== undefined && !context)
    return
  if (input.storeId !== undefined && (input.type !== 'dynamic' || !validStoreId(input.storeId)))
    return
  const saved: PostInput = {
    type: input.type,
    content: input.content,
    lostFoundMode: input.lostFoundMode,
    location: input.location,
    eventTime: input.eventTime,
    reward: input.reward,
    deadline: input.deadline,
    context,
    ...(input.storeId !== undefined && { storeId: input.storeId }),
  }
  if (input.mediaAssetIds !== undefined) {
    try {
      saved.mediaAssetIds = normalizeMediaRefs(input.mediaAssetIds)
    }
    catch {
      return
    }
  }
  if (draft.stagedPhotos !== undefined && (draft.stagedPhotos !== true || !saved.mediaAssetIds?.length || pendingMediaRequestId))
    return
  if (draft.key !== postDraftFingerprint(saved))
    return
  const candidateRoom = saved.type === 'activity' && saved.location === '地点待确认'
    && typeof draft.candidateRoom === 'string' && draft.candidateRoom.length <= 100
    ? draft.candidateRoom
    : undefined
  return { input: saved, key: draft.key, requestId: draft.requestId, ...(draft.stagedPhotos && { stagedPhotos: true }), ...(pendingMediaRequestId && { pendingMediaRequestId }), ...(candidateRoom && { candidateRoom }) }
}

// V1 has no trustworthy identity or request mapping. Only validate its content;
// explicit recovery creates a fresh V2 request and leaves the V1 backup intact.
export function legacyPostDraftInput(raw: unknown): PostInput | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return
  const input = (raw as Partial<PostDraft>).input
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return
  return parsePostDraft({ input, key: postDraftFingerprint(input), requestId: 'legacy-preview' })?.input
}
