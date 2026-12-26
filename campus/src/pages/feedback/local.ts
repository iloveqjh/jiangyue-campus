import type { LocalData, StoredFeedback } from '../../repositories/product-feedback-local'
import type { FeedbackActor, FeedbackChange, FeedbackOperations, FeedbackPage, ProductFeedback, ProductFeedbackSummary } from '../../types/product-feedback'
import { clientRequestId } from '../../repositories/community/contract'
import { createLocalNotifications } from '../../repositories/community/local-notifications'
import { apiError } from '../../repositories/community/runtime'
import { communityImageMime } from '../../services/media-files'

const pageSize = 20
const maxImageBytes = 650000
const localImagePrefix = 'pf_img_'

export function writeFeedbackStorage(key: string, value: unknown) {
  try {
    uni.setStorageSync(key, value)
  }
  catch (cause) {
    const issue = cause as { name?: string, message?: string, errMsg?: string } | null
    if (issue?.name === 'QuotaExceededError' || /exceeded the quota|存储空间不足/i.test(issue?.errMsg || issue?.message || ''))
      throw new Error('本机存储空间不足，请腾出空间后重试。', { cause })
    throw cause
  }
}

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[\w-]{1,100}$/.test(id)
}
function cleanText(value: unknown, maximum: number, optional = false) {
  if (value === undefined && optional)
    return ''
  if (typeof value !== 'string' || value.trim().length > maximum || (!optional && !value.trim()))
    throw apiError('INVALID_INPUT')
  return value.trim()
}
function attached(row: StoredFeedback) {
  return [...row.mediaAssetIds, ...row.entries.flatMap(entry => entry.mediaAssetIds)]
}
function summary(row: StoredFeedback, actor: FeedbackActor): ProductFeedbackSummary {
  const { id, category, status, revision, createdAt, updatedAt, assigneeUserId } = row
  return { id, category, status, revision, createdAt, updatedAt, assigneeUserId, assignedToMe: actor.isMaintainer && actor.id === assigneeUserId, contactMasked: row.contact ? '***' : '' }
}
function canRead(row: StoredFeedback, actor: FeedbackActor) {
  return actor.id === row.ownerId || (actor.isMaintainer && actor.id === row.assigneeUserId)
}
function detail(row: StoredFeedback, actor: FeedbackActor): ProductFeedback {
  if (!canRead(row, actor))
    throw apiError('FORBIDDEN')
  return { ...summary(row, actor), content: row.content, contact: row.contact, sourcePage: row.sourcePage, appVersion: row.appVersion, mediaAssetIds: [...row.mediaAssetIds], entries: row.entries.map(entry => ({ ...entry, mediaAssetIds: [...entry.mediaAssetIds] })) }
}
function currentRow(data: LocalData, feedbackId: string) {
  const row = data.rows.find(row => row.id === feedbackId)
  if (!row)
    throw apiError('NOT_FOUND')
  return row
}
function available(row: StoredFeedback, expectedRevision: number) {
  if (row.revision !== expectedRevision || row.status === 'closed')
    throw apiError('CONFLICT')
}
function listPage(rows: StoredFeedback[], actor: FeedbackActor, scope: string, cursor?: string): FeedbackPage<ProductFeedbackSummary> {
  rows.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
  if (cursor !== undefined) {
    let anchor: unknown
    try {
      anchor = JSON.parse(cursor)
    }
    catch { throw apiError('INVALID_INPUT') }
    if (!Array.isArray(anchor) || anchor[0] !== scope || anchor[1] !== actor.id || typeof anchor[2] !== 'number' || !validId(anchor[3]))
      throw apiError('INVALID_INPUT')
    const [, , time, id] = anchor
    rows = rows.filter(row => row.createdAt < time || (row.createdAt === time && row.id.localeCompare(id) < 0))
  }
  const items = rows.slice(0, pageSize).map(row => summary(row, actor))
  const hasMore = rows.length > pageSize
  const last = items.at(-1)
  return { items, hasMore, ...(hasMore && last && { cursor: JSON.stringify([scope, actor.id, last.createdAt, last.id]) }) }
}

export function createLocalProductFeedback(currentActor: () => FeedbackActor, demo: boolean) {
  const storageKey = `nanyue:product-feedback:v1:${demo ? 'demo' : 'local'}`
  const notices = createLocalNotifications(() => currentActor().id)
  function actor(admin = false) {
    const user = currentActor()
    if (!user.id)
      throw apiError('ACCOUNT_REQUIRED')
    if (admin && !user.isMaintainer)
      throw apiError('FORBIDDEN')
    return user
  }
  function store(data: LocalData) {
    writeFeedbackStorage(storageKey, data)
  }
  function read(): LocalData {
    const value = uni.getStorageSync(storageKey)
    if (value === '' || value == null)
      return { version: 1, rows: [], receipts: [], notifications: [] }
    if (value.version !== 1 || !Array.isArray(value.rows) || !Array.isArray(value.receipts) || !Array.isArray(value.notifications))
      throw new Error('本机产品反馈暂时无法读取。')
    return JSON.parse(JSON.stringify(value))
  }
  function deliver(data: LocalData) {
    if (data.notifications.length) {
      for (const notice of data.notifications) notices.add(notice)
      data.notifications = []
      store(data)
    }
  }
  function mutate(user: FeedbackActor, key: string, payload: unknown[], change: (data: LocalData) => StoredFeedback) {
    if (!validId(key))
      throw apiError('INVALID_INPUT')
    const data = read()
    const fingerprint = JSON.stringify(payload)
    const previous = data.receipts.find(r => r.actor === user.id && r.key === key)
    if (previous) {
      if (previous.payload !== fingerprint)
        throw apiError('CONFLICT')
      deliver(data)
      return currentRow(data, previous.feedbackId)
    }
    const row = change(data)
    data.receipts.push({ actor: user.id, key, payload: fingerprint, feedbackId: row.id })
    store(data)
    deliver(data)
    return row
  }
  function imageKey(id: string) {
    if (!validId(id) || !id.startsWith(localImagePrefix))
      throw apiError('INVALID_INPUT')
    return `${storageKey}:image:${id}`
  }
  function image(id: string) {
    const item = uni.getStorageSync(imageKey(id))
    if (!item || typeof item.ownerId !== 'string' || typeof item.dataUrl !== 'string')
      throw apiError('NOT_FOUND')
    return item as { ownerId: string, dataUrl: string }
  }
  function checkImages(data: LocalData, user: FeedbackActor, ids: string[] = [], remaining = 3) {
    if (!Array.isArray(ids) || ids.length > remaining || new Set(ids).size !== ids.length)
      throw apiError('INVALID_INPUT')
    for (const id of ids) {
      if (image(id).ownerId !== user.id || data.rows.some(row => attached(row).includes(id)))
        throw apiError('FORBIDDEN')
    }
    return [...ids]
  }
  function getMutable(data: LocalData, input: FeedbackChange, check: (row: StoredFeedback) => boolean) {
    const row = currentRow(data, input.feedbackId)
    if (!check(row))
      throw apiError('FORBIDDEN')
    available(row, input.expectedRevision)
    row.revision++
    row.updatedAt = Date.now()
    return row
  }
  const operations: FeedbackOperations = {
    async submit(input) {
      const user = actor()
      const { category, sourcePage, appVersion } = input
      const content = cleanText(input.content, 500)
      const contact = cleanText(input.contact, 120, true)
      if (!['suggestion', 'bug', 'other'].includes(category) || typeof sourcePage !== 'string' || sourcePage.length > 140 || !/^\/?pages\/[\w-]+(?:\/[\w-]+)*$/.test(sourcePage)
        || typeof appVersion !== 'string' || !/^[\w.+:-]{1,60}$/.test(appVersion)) {
        throw apiError('INVALID_INPUT')
      }
      const row = mutate(user, input.clientRequestId, ['submit', category, content, contact, sourcePage, appVersion, input.mediaAssetIds ?? []], (data) => {
        const now = Date.now()
        const row: StoredFeedback = { id: `pf_${clientRequestId()}`, category, sourcePage, appVersion, content, contact, mediaAssetIds: checkImages(data, user, input.mediaAssetIds), status: 'pending', entries: [], createdAt: now, updatedAt: now, revision: 1, ownerId: user.id }
        data.rows.unshift(row)
        return row
      })
      return detail(row, user)
    },
    async listMine(cursor) {
      const user = actor()
      const data = read()
      deliver(data)
      return listPage(data.rows.filter(row => row.ownerId === user.id), user, 'mine', cursor)
    },
    async listQueue(status, cursor) {
      const user = actor(true)
      return listPage(read().rows.filter(row => !status || row.status === status), user, `queue:${status ?? ''}`, cursor)
    },
    async listMaintainers() {
      const user = actor(true)
      return { items: [{ id: user.id, name: demo ? '演示维护者' : '本机维护者' }], hasMore: false }
    },
    async get(id) { return detail(currentRow(read(), id), actor()) },
    async assign(input) {
      const user = actor(true)
      if (input.assigneeUserId !== undefined && input.assigneeUserId !== user.id)
        throw apiError('INVALID_INPUT')
      const row = mutate(user, input.clientRequestId, ['assign', input.feedbackId, input.expectedRevision, user.id], (data) => {
        const row = getMutable(data, input, row => !row.assigneeUserId || row.assigneeUserId === user.id)
        if (row.assigneeUserId === user.id)
          throw apiError('CONFLICT')
        row.assigneeUserId = user.id
        if (row.status === 'pending')
          row.status = 'processing'
        return row
      })
      return summary(row, user)
    },
    async update(input) {
      const user = actor(true)
      const content = cleanText(input.content, 500, true)
      if (!['processing', 'replied', 'closed'].includes(input.status) || (input.status === 'replied' && !content))
        throw apiError('INVALID_INPUT')
      const row = mutate(user, input.clientRequestId, ['update', input.feedbackId, input.expectedRevision, input.status, content], (data) => {
        const row = getMutable(data, input, row => row.assigneeUserId === user.id)
        if (row.status === input.status && !content)
          throw apiError('INVALID_INPUT')
        row.status = input.status
        row.entries.push({ author: 'maintainer', content, status: row.status, createdAt: row.updatedAt, mediaAssetIds: [] })
        const notice = content ? '你的意见反馈有新回复。' : '你的意见反馈有状态更新。'
        data.notifications.push({ id: `pf-notice-${row.id}-${row.revision}`, type: 'system', feedbackId: row.id, recipientUserId: row.ownerId, content: notice, createdAt: new Date(row.updatedAt).toISOString() })
        return row
      })
      return detail(row, user)
    },
    async append(input) {
      const user = actor()
      const content = cleanText(input.content, 500)
      const row = mutate(user, input.clientRequestId, ['append', input.feedbackId, input.expectedRevision, content, input.mediaAssetIds ?? []], (data) => {
        const row = getMutable(data, input, row => row.ownerId === user.id)
        const mediaAssetIds = checkImages(data, user, input.mediaAssetIds, 3 - attached(row).length)
        if (row.status === 'replied')
          row.status = 'processing'
        row.entries.push({ author: 'student', content, status: row.status, createdAt: row.updatedAt, mediaAssetIds })
        return row
      })
      return detail(row, user)
    },
  }
  return {
    ...operations,
    saveLocalImage(dataUrl: string) {
      const ownerId = actor().id
      if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(maxImageBytes / 3) * 4 + 24)
        throw new Error('请将反馈图片缩小后再试。')
      const match = /^data:(image\/(?:jpeg|png));base64,([A-Za-z\d+/]+={0,2})$/.exec(dataUrl)
      if (!match || match[2]!.length % 4 !== 0)
        throw apiError('INVALID_INPUT')
      const encoded = match[2]!
      const bytes = typeof uni.base64ToArrayBuffer === 'function' ? new Uint8Array(uni.base64ToArrayBuffer(encoded)) : Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
      if (bytes.length > maxImageBytes || communityImageMime(bytes) !== match[1])
        throw apiError('INVALID_INPUT')
      const id = localImagePrefix + clientRequestId()
      writeFeedbackStorage(imageKey(id), { ownerId, dataUrl })
      return id
    },
    readLocalImage(id: string, feedbackId?: string) {
      const user = actor()
      const data = read()
      if (feedbackId) {
        const row = currentRow(data, feedbackId)
        if (!canRead(row, user) || !attached(row).includes(id))
          throw apiError('FORBIDDEN')
      }
      const file = image(id)
      if (!feedbackId && (file.ownerId !== user.id || data.rows.some(row => attached(row).includes(id))))
        throw apiError('FORBIDDEN')
      return file.dataUrl
    },
    discardLocalImage(id: string) {
      if (image(id).ownerId !== actor().id || read().rows.some(row => attached(row).includes(id)))
        throw apiError('FORBIDDEN')
      uni.removeStorageSync(imageKey(id))
    },
  }
}
