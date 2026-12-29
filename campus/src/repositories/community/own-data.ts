import type { BackendMode, OwnDataDeletionStatus } from './contract'
import { object } from './dto'
import { postDraftKey } from './post-draft'
import { reportDraftPrefix } from './report-draft'
import { apiError } from './runtime'

export function ownDataStatusDto(raw: unknown): OwnDataDeletionStatus {
  const value = object(raw)
  if (!['active', 'deleting', 'absent'].includes(value.status as string)
    || typeof value.hasMore !== 'boolean'
    || (value.status !== 'deleting' && value.hasMore)
    || (value.processed !== undefined && (!Number.isSafeInteger(value.processed) || (value.processed as number) < 0))
    || (value.stage !== undefined && typeof value.stage !== 'string')) {
    throw apiError('INVALID_RESPONSE')
  }
  return { status: value.status as OwnDataDeletionStatus['status'], hasMore: value.hasMore, processed: value.processed as number | undefined, stage: value.stage as string | undefined }
}

export function pendingDeletionKey(environment: string, userId: string, version: 1 | 2) {
  return `nanyue:community:pending-delete:v${version}:${environment}:${userId}`
}

export function ownCommunityCacheKeys(mode: BackendMode, environment: string, userId: string, keys: string[]) {
  const draft = postDraftKey(mode, environment, userId)
  const replies = `nanyue:reply-draft:v1:${encodeURIComponent(mode)}:${encodeURIComponent(userId)}:`
  const markers = `nanyue:community:cloud-marks:v1:${environment}:${userId}`
  const pending = [pendingDeletionKey(environment, userId, 1), pendingDeletionKey(environment, userId, 2)]
  const reports = reportDraftPrefix(mode, environment, userId)
  const productFeedbackDraft = `nanyue:product-feedback:draft:v1:${[mode, environment, userId].map(encodeURIComponent).join(':')}:`
  return keys.filter(key => key === draft || key.startsWith(`${draft}:channel:`) || key.startsWith(replies) || key.startsWith(reports)
    || key.startsWith(productFeedbackDraft)
    || (mode === 'cloud' && (pending.includes(key) || key === markers || key.startsWith(`${markers}:backup:`))))
}

// Enumerate only keys belonging to this identity. Never clear all app storage:
// timetable, shared materials, other identities and unscoped legacy drafts stay.
export function clearOwnCommunityCaches(mode: BackendMode, environment: string, userId: string) {
  try {
    const keys = ownCommunityCacheKeys(mode, environment, userId, uni.getStorageInfoSync().keys)
    for (const key of keys) {
      uni.removeStorageSync(key)
      const remaining: unknown = uni.getStorageSync(key)
      if (remaining !== '' && remaining !== undefined && remaining !== null)
        throw new Error('Cache remains')
    }
  }
  catch {
    throw new Error('本机社区缓存尚未清理完成，请保留此页面并重试。课表和校园资料不会清除。')
  }
}
