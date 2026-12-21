import type { CommunityNotification, MessagesSnapshot, NotificationFilter, NotificationType } from '../types/messages'
import { COMMUNITY_USERS } from '../data/community'

const notificationReadTimeoutMs = 15_000

export async function waitForInbox<T>(request: Promise<T>, message = '消息加载超时，请重试。'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), notificationReadTimeoutMs)
    })
    return await Promise.race([request, timeout])
  }
  finally {
    clearTimeout(timer)
  }
}

const types: NotificationType[] = ['comment', 'reply', 'like', 'system', 'task']

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function knownUser(id: unknown): id is string {
  return typeof id === 'string' && COMMUNITY_USERS.some(user => user.id === id)
}

function validNotification(value: unknown): value is CommunityNotification {
  if (!record(value))
    return false
  const feedback = value.type === 'system' && typeof value.feedbackId === 'string' && /^[\w-]{1,128}$/.test(value.feedbackId)
  const feedbackRecipient = feedback && typeof value.recipientUserId === 'string'
    && (/^feedback-demo-(?:student-[ab]|maintainer)$/.test(value.recipientUserId)
      || (/^[\w-]+:generation:\d+$/.test(value.recipientUserId) && knownUser(value.recipientUserId.split(':')[0])))
  if (typeof value.id !== 'string' || !value.id || (!knownUser(value.recipientUserId) && !feedbackRecipient)
    || !types.includes(value.type as NotificationType) || !timestamp(value.createdAt)
    || (value.feedbackId !== undefined && !feedback)
    || (value.readAt !== undefined && !timestamp(value.readAt)) || (value.privateComment !== undefined && typeof value.privateComment !== 'boolean')) {
    return false
  }
  if (value.type === 'system') {
    return value.actorUserId === undefined && value.postId === undefined && value.commentId === undefined
      && typeof value.content === 'string' && value.content.trim().length > 0 && value.content.length <= 500
  }
  return knownUser(value.actorUserId) && value.actorUserId !== value.recipientUserId
    && typeof value.postId === 'string' && value.postId.length > 0
    && (value.type === 'like' || value.type === 'task' ? value.commentId === undefined : typeof value.commentId === 'string' && value.commentId.length > 0)
    && (value.type === 'task' ? value.content === '任务状态有更新，请查看详情' : value.content === undefined)
}

export function parseMessagesSnapshot(raw: unknown): MessagesSnapshot | null {
  try {
    const value: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!record(value) || value.version !== 1 || !Array.isArray(value.notifications) || !value.notifications.every(validNotification))
      return null
    const notifications: CommunityNotification[] = value.notifications
    if (new Set(notifications.map(item => item.id)).size !== notifications.length)
      return null
    return { version: 1, notifications: notifications.map(item => ({ ...item })) }
  }
  catch {
    return null
  }
}

type NotificationPosition = Pick<CommunityNotification, 'createdAt' | 'id'>
export function compareNotificationPosition(a: NotificationPosition, b: NotificationPosition): number {
  const order = Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id)
  if (order || a.id === b.id)
    return order
  // Distinct IDs can collate equally (for example, composed Unicode).
  return a.id < b.id ? 1 : -1
}

export function sortNotifications(notifications: CommunityNotification[]): CommunityNotification[] {
  return [...notifications].sort(compareNotificationPosition)
}

export function filterNotifications(notifications: CommunityNotification[], filter: NotificationFilter): CommunityNotification[] {
  if (filter === 'all')
    return notifications
  return notifications.filter(item => filter === 'system' ? item.type === 'system' : item.type !== 'system')
}
