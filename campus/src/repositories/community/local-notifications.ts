import type { CommunityNotification, MessagesSnapshot } from '../../types/messages'
import { seedMessages } from '../../data/messages'
import { compareNotificationPosition, parseMessagesSnapshot, sortNotifications } from '../../utils/messages'
import { getProductFeedbackActor } from '../product-feedback-session'
import { CommunityApiError } from './contract'

export const MESSAGES_STORAGE_KEY = 'nanyue:messages:v1'
const PAGE_SIZE = 20

function pageStart(rows: CommunityNotification[], cursor: string | undefined, recipient: string): number {
  if (cursor === undefined)
    return 0
  if (/^\d+$/.test(cursor))
    return Number(cursor) // Previously issued numeric offsets.
  let boundary: unknown
  try {
    boundary = JSON.parse(cursor)
  }
  catch { /* Invalid and cross-inbox cursors both require a refresh. */ }
  if (!Array.isArray(boundary) || boundary.length !== 3 || boundary[0] !== recipient
    || typeof boundary[1] !== 'string' || !Number.isFinite(Date.parse(boundary[1])) || typeof boundary[2] !== 'string' || !boundary[2]) {
    throw new CommunityApiError('INVALID_INPUT', '消息续页位置无效，请刷新后重试。')
  }
  const anchor = { createdAt: boundary[1], id: boundary[2] }
  const index = rows.findIndex(item => compareNotificationPosition(item, anchor) > 0)
  return index < 0 ? rows.length : index
}

export function createLocalNotifications(getUserId: () => string, options: { demo?: boolean } = {}) {
  const data = { value: { version: 1, notifications: [] } as MessagesSnapshot }
  const loaded = { value: false }
  const storageIssue = { value: '' }
  function recipientOf(item: CommunityNotification) {
    const id = getUserId()
    return item.feedbackId ? getProductFeedbackActor({ id }).id : id
  }
  const notifications = { get value() {
    return sortNotifications(data.value.notifications.filter(item => item.recipientUserId === recipientOf(item)))
  } }
  const unreadCount = { get value() {
    return notifications.value.filter(item => !item.readAt).length
  } }
  function load() {
    if (loaded.value)
      return
    data.value = { version: 1, notifications: [] }
    storageIssue.value = ''
    try {
      const raw: unknown = uni.getStorageSync(MESSAGES_STORAGE_KEY)
      if (raw === '' || raw === null || raw === undefined) {
        data.value = options.demo ? seedMessages() : { version: 1, notifications: [] }
      }
      else {
        const parsed = parseMessagesSnapshot(raw)
        if (parsed)
          data.value = parsed
        else
          storageIssue.value = '本地数据读取异常。为保护已有消息，已暂停写入。'
      }
    }
    catch {
      storageIssue.value = '本地数据读取异常。为保护已有消息，已暂停写入。'
    }
    loaded.value = true
  }

  function persist(next: MessagesSnapshot) {
    try {
      uni.setStorageSync(MESSAGES_STORAGE_KEY, JSON.parse(JSON.stringify(next)))
    }
    catch {
      throw new Error('消息保存失败，请检查设备存储空间。')
    }
    data.value = next
  }

  function retryLoad() {
    loaded.value = false
    load()
  }
  function readFresh() {
    // Another Local window may have removed or changed notifications since the
    // last visit. Never write from that older in-memory snapshot.
    retryLoad()
    if (storageIssue.value)
      throw new Error(storageIssue.value)
  }

  function resetLocalData() {
    persist(options.demo ? seedMessages() : { version: 1, notifications: [] })
    storageIssue.value = ''
    loaded.value = true
  }

  function save(next: MessagesSnapshot) {
    load()
    if (storageIssue.value)
      throw new Error('本地消息异常，已暂停写入。请先处理存储问题。')
    persist(next)
  }

  function markAsRead(id: string) {
    readFresh()
    const item = notifications.value.find(notification => notification.id === id)
    if (!item || item.readAt)
      return
    const readAt = new Date().toISOString()
    save({ ...data.value, notifications: data.value.notifications.map(notification => notification.id === id ? { ...notification, readAt } : notification) })
  }

  function markAllAsRead(readBefore?: number, seenIds: string[] = []) {
    readFresh()
    if (!unreadCount.value)
      return
    const readAt = new Date().toISOString()
    const seen = new Set(seenIds)
    const updated = data.value.notifications.map((notification) => {
      const known = readBefore === undefined || Date.parse(notification.createdAt) < readBefore || seen.has(notification.id)
      return known && notification.recipientUserId === recipientOf(notification) && !notification.readAt ? { ...notification, readAt } : notification
    })
    save({ ...data.value, notifications: updated })
  }

  function deleteNotifications(ids: string[]) {
    readFresh()
    if (!ids.length)
      return
    const selected = new Set(ids)
    const remaining = data.value.notifications.filter(item => item.recipientUserId !== recipientOf(item) || !selected.has(item.id))
    if (remaining.length !== data.value.notifications.length)
      save({ ...data.value, notifications: remaining })
  }

  return {
    add(notice: CommunityNotification) {
      readFresh()
      if (data.value.notifications.some(item => item.id === notice.id))
        return
      // Bodies are resolved only after checking the recipient's current access.
      const safe = { ...notice, ...(notice.privateComment ? { content: undefined } : {}) }
      save({ ...data.value, notifications: [...data.value.notifications, safe] })
    },
    list(cursor?: string) {
      const readBefore = Date.now()
      readFresh()
      const rows = notifications.value
      const userId = getUserId()
      const feedbackId = getProductFeedbackActor({ id: userId }).id
      const scopeKey = feedbackId === userId ? userId : `${userId}:${feedbackId}`
      const start = pageStart(rows, cursor, scopeKey)
      const items = rows.slice(start, start + PAGE_SIZE)
      const hasMore = start + PAGE_SIZE < rows.length
      const last = items.at(-1)
      return {
        items,
        hasMore,
        readBefore,
        unreadCount: rows.filter(item => !item.readAt).length,
        ...(hasMore && last ? { cursor: JSON.stringify([scopeKey, last.createdAt, last.id]) } : {}),
      }
    },
    markRead(ids?: string[], readBefore?: number) {
      if (readBefore !== undefined)
        markAllAsRead(readBefore, ids)
      else if (ids)
        ids.forEach(markAsRead)
      else markAllAsRead()
    },
    remove: deleteNotifications,
    retry: retryLoad,
    reset: resetLocalData,
    eraseOwn(userId: string, postIds: Set<string>, commentIds: Set<string>) {
      readFresh()
      persist({ ...data.value, notifications: data.value.notifications.filter(item => item.recipientUserId !== userId
        && !(item.feedbackId && item.recipientUserId.startsWith(`${userId}:generation:`))
        && item.actorUserId !== userId && item.actor?.id !== userId
        && !postIds.has(item.postId ?? '') && !commentIds.has(item.commentId ?? '')) })
    },
  }
}
