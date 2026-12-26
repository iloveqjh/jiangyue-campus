import type { CloudTransport } from '../../repositories/community/runtime'
import type { LocalMediaFiles } from '../../services/media/cloud'
import type { FeedbackEntry, FeedbackOperations, FeedbackPage, ProductFeedback, ProductFeedbackDraft, ProductFeedbackSummary } from '../../types/product-feedback'
import { apiError, cloudTransport, communityBackend, communityEnvId } from '../../repositories/community/runtime'
import { getProductFeedbackActor, productFeedbackDemoEnabled } from '../../repositories/product-feedback-session'
import { createCloudMediaPorts } from '../../services/media/cloud'
import { waitForInbox } from '../../utils/messages'
import { createLocalProductFeedback, writeFeedbackStorage } from './local'

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw apiError('INVALID_RESPONSE')
  return value as Record<string, unknown>
}
function category(value: unknown): value is ProductFeedback['category'] {
  return value === 'bug' || value === 'suggestion' || value === 'other'
}
function status(value: unknown): value is ProductFeedback['status'] {
  return value === 'pending' || value === 'processing' || value === 'replied' || value === 'closed'
}
function ids(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 3 && value.every(id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)) && new Set(value).size === value.length
}
function summary(raw: unknown): ProductFeedbackSummary {
  const s = record(raw)
  if (typeof s.id !== 'string' || !s.id || !category(s.category) || !status(s.status) || typeof s.contactMasked !== 'string'
    || typeof s.assignedToMe !== 'boolean' || typeof s.revision !== 'number' || !Number.isSafeInteger(s.revision)
    || typeof s.createdAt !== 'number' || typeof s.updatedAt !== 'number' || (s.assigneeUserId !== undefined && typeof s.assigneeUserId !== 'string')) {
    throw apiError('INVALID_RESPONSE')
  }
  return { id: s.id, category: s.category, status: s.status, contactMasked: s.contactMasked ? '***' : '', assignedToMe: s.assignedToMe, revision: s.revision, createdAt: s.createdAt, updatedAt: s.updatedAt, ...(s.assigneeUserId && { assigneeUserId: s.assigneeUserId }) }
}
function entry(raw: unknown): FeedbackEntry {
  const e = record(raw)
  if ((e.author !== 'student' && e.author !== 'maintainer') || !status(e.status) || typeof e.content !== 'string' || typeof e.createdAt !== 'number' || !ids(e.mediaAssetIds))
    throw apiError('INVALID_RESPONSE')
  return { author: e.author, status: e.status, content: e.content, createdAt: e.createdAt, mediaAssetIds: e.mediaAssetIds }
}
function detail(raw: unknown): ProductFeedback {
  const d = record(raw)
  if (typeof d.content !== 'string' || typeof d.contact !== 'string' || typeof d.sourcePage !== 'string' || typeof d.appVersion !== 'string' || !ids(d.mediaAssetIds) || !Array.isArray(d.entries))
    throw apiError('INVALID_RESPONSE')
  return { ...summary(raw), content: d.content, contact: d.contact, sourcePage: d.sourcePage, appVersion: d.appVersion, mediaAssetIds: d.mediaAssetIds, entries: d.entries.map(entry) }
}
function page<T>(raw: unknown, read: (value: unknown) => T): FeedbackPage<T> {
  const p = record(raw)
  if (!Array.isArray(p.items) || typeof p.hasMore !== 'boolean' || (p.hasMore && (typeof p.cursor !== 'string' || !p.cursor)))
    throw apiError('INVALID_RESPONSE')
  return { items: p.items.map(read), hasMore: p.hasMore, ...(typeof p.cursor === 'string' && { cursor: p.cursor }) }
}
export function createCloudProductFeedback(transport: CloudTransport): FeedbackOperations {
  async function call(action: string, input: unknown) {
    const reading = action.startsWith('list') || action.startsWith('get')
    const response = record(await waitForInbox(transport(action, input), reading ? '读取反馈超时，请重试。' : '保存结果未确认，请重新读取后再试。'))
    if (response.ok === false)
      throw apiError(String(record(response.error).code))
    if (response.ok !== true)
      throw apiError('INVALID_RESPONSE')
    return response.data
  }
  return {
    async submit(input) { return detail(await call('submitProductFeedback', input)) },
    async listMine(cursor) { return page(await call('listMyProductFeedback', { cursor }), summary) },
    async listQueue(status, cursor) { return page(await call('listProductFeedbackQueue', { status, cursor }), summary) },
    async listMaintainers(cursor) {
      return page(await call('listProductFeedbackMaintainers', { cursor }), (raw) => {
        const m = record(raw)
        if (typeof m.id !== 'string' || typeof m.name !== 'string')
          throw apiError('INVALID_RESPONSE')
        return { id: m.id, name: m.name }
      })
    },
    async get(feedbackId) {
      const result = detail(await call('getProductFeedback', { feedbackId }))
      if (result.id !== feedbackId)
        throw apiError('INVALID_RESPONSE')
      return result
    },
    async assign(input) { return summary(await call('assignProductFeedback', input)) },
    async update(input) { return detail(await call('updateProductFeedback', input)) },
    async append(input) { return detail(await call('appendProductFeedback', input)) },
  }
}
export function createProductFeedbackMediaPorts(files: LocalMediaFiles, capabilityEnvelope?: unknown, transport: CloudTransport = cloudTransport) {
  return createCloudMediaPorts((action, input) => transport(action, action === 'reserveMediaUpload' ? { ...input, scope: 'product_feedback' } : input), files, capabilityEnvelope)
}
export function createProductFeedbackRepository(currentUser: () => { id: string, role?: string }) {
  const actor = () => getProductFeedbackActor(currentUser())
  const local = communityBackend === 'local' ? createLocalProductFeedback(actor, productFeedbackDemoEnabled) : undefined
  const operations = local || createCloudProductFeedback(communityBackend === 'cloud' ? cloudTransport : () => Promise.reject(apiError('CLOUD_NOT_CONFIGURED')))
  function draftKey(target = '') {
    const owner = actor().id
    if (!owner)
      throw apiError('ACCOUNT_REQUIRED')
    return `nanyue:product-feedback:draft:v1:${[communityBackend, communityEnvId, owner, target].map(encodeURIComponent).join(':')}`
  }
  function validDraft(draft: unknown): draft is ProductFeedbackDraft {
    if (!draft || typeof draft !== 'object')
      return false
    const d = draft as Partial<ProductFeedbackDraft>
    return category(d.category) && typeof d.content === 'string' && d.content.length <= 500 && typeof d.contact === 'string' && d.contact.length <= 120
      && typeof d.sourcePage === 'string' && typeof d.appVersion === 'string' && ids(d.mediaAssetIds)
      && typeof d.clientRequestId === 'string' && /^[\w-]{1,100}$/.test(d.clientRequestId)
      && (d.expectedRevision === undefined || (Number.isSafeInteger(d.expectedRevision) && d.expectedRevision > 0))
  }
  function readDraft(target?: string) {
    const stored: unknown = uni.getStorageSync(draftKey(target))
    if (stored == null || stored === '')
      return undefined
    if (!validDraft(stored))
      throw new Error('这份反馈草稿暂时无法读取。')
    return stored
  }
  return {
    ...operations,
    mode: communityBackend,
    actor,
    readDraft,
    saveDraft(draft: ProductFeedbackDraft, target?: string) {
      if (!validDraft(draft))
        throw apiError('INVALID_INPUT')
      writeFeedbackStorage(draftKey(target), JSON.parse(JSON.stringify(draft)))
    },
    clearDraft(target?: string, requestId?: string) {
      if (!requestId || readDraft(target)?.clientRequestId === requestId)
        uni.removeStorageSync(draftKey(target))
    },
    saveLocalImage(dataUrl: string) {
      if (!local)
        throw apiError('FORBIDDEN')
      return local.saveLocalImage(dataUrl)
    },
    readLocalImage(assetId: string, feedbackId?: string) {
      if (!local)
        throw apiError('FORBIDDEN')
      return local.readLocalImage(assetId, feedbackId)
    },
    discardLocalImage(assetId: string) {
      if (!local)
        throw apiError('FORBIDDEN')
      local.discardLocalImage(assetId)
    },
  }
}
