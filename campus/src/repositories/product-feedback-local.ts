import type { CommunityNotification } from '../types/messages'
import type { ProductFeedback } from '../types/product-feedback'
import { apiError } from './community/runtime'

export interface StoredFeedback extends Omit<ProductFeedback, 'assignedToMe' | 'contactMasked'> { ownerId: string }
export interface LocalData {
  version: 1
  rows: StoredFeedback[]
  receipts: { actor: string, key: string, payload: string, feedbackId: string }[]
  notifications: CommunityNotification[]
}

// The ordinary community account owns every local generation of this identity.
// Preserve the separate synthetic workspace when removing real local data.
export function eraseLocalProductFeedback(ownerId: string) {
  if (!ownerId)
    throw apiError('INVALID_INPUT')
  const storageKey = 'nanyue:product-feedback:v1:local'
  const belongs = (id: string) => id === ownerId || id.startsWith(`${ownerId}:generation:`)
  const keys = uni.getStorageInfoSync().keys
  const draftPrefix = 'nanyue:product-feedback:draft:v1:local:'
  function remove(key: string) {
    uni.removeStorageSync(key)
    const rest = uni.getStorageSync(key)
    if (rest !== '' && rest != null)
      throw new Error('本机反馈未能清除，请重试。')
  }
  for (const key of keys) {
    if (key.startsWith(`${storageKey}:image:`)) {
      const image = uni.getStorageSync(key)
      if (typeof image?.ownerId === 'string' && belongs(image.ownerId))
        remove(key)
    }
    else if (key.startsWith(draftPrefix)) {
      const encodedOwner = key.slice(draftPrefix.length).split(':')[1]
      if (encodedOwner === encodeURIComponent(ownerId) || encodedOwner?.startsWith(encodeURIComponent(`${ownerId}:generation:`)))
        remove(key)
    }
  }
  const data: LocalData = uni.getStorageSync(storageKey)
  if (data) {
    if (data.version !== 1 || !Array.isArray(data.rows) || !Array.isArray(data.receipts) || !Array.isArray(data.notifications))
      throw new Error('本机反馈未能清除，请重试。')
    const removed = new Set(data.rows.filter(row => belongs(row.ownerId)).map(row => row.id))
    uni.setStorageSync(storageKey, {
      version: 1,
      rows: data.rows.filter(row => !removed.has(row.id)),
      receipts: data.receipts.filter(receipt => !belongs(receipt.actor) && !removed.has(receipt.feedbackId)),
      notifications: data.notifications.filter(notice => !belongs(notice.recipientUserId)),
    })
  }
}
