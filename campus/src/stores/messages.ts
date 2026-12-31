import type { NotificationPage } from '../repositories/community/contract'
import type { CommunityNotification, NotificationFilter } from '../types/messages'
import { defineStore } from 'pinia'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { getCommunityRepository } from '../repositories/community'
import { getProductFeedbackDemoActor, productFeedbackDemoEnabled } from '../repositories/product-feedback-session'
import { getShopPreviewActor, shopFeatureAvailable, shopPreviewActorEvent, shopPreviewEnabled, shopRepository } from '../repositories/shops'
import { LatestRequest } from '../utils/latest-request'
import { filterNotifications, waitForInbox } from '../utils/messages'
import { updateDock } from '../utils/motion'
import { uniqueById } from '../utils/pagination'
import { useCommunityStore } from './community'
import { useProposalReviewBadge } from './proposal-review-badge'

const profileTabIndex = 4
const foregroundBatchMs = 100

export const MESSAGES_STORAGE_KEY = 'nanyue:messages:v1'
export const useMessagesStore = defineStore('messages', () => {
  const repository = getCommunityRepository()
  const community = useCommunityStore()
  const proposalReview = useProposalReviewBadge()
  const notifications = ref<CommunityNotification[]>([])
  const unreadCount = ref(0)
  const shopUnreadCount = ref(0)
  const totalUnreadCount = computed(() => unreadCount.value + shopUnreadCount.value)
  const shopAvailable = shopFeatureAvailable()
  const loaded = ref(false)
  const loading = ref(false)
  const storageIssue = ref('')
  const partialInbox = ref(false)
  const nextCursor = ref<string>()
  const hasMore = ref(false)
  const loadingMore = ref(false)
  const acknowledging = ref(false)
  const loadMoreError = ref('')
  const loadRequests = new LatestRequest()
  const shopReads = new LatestRequest()
  let shopIdentity = 0
  let shopRefreshPromise: Promise<void> | undefined
  let previewActor = shopPreviewEnabled ? getShopPreviewActor() : undefined
  let resumeRequest: { promise: ReturnType<typeof load>, prepareInbox: () => void } | undefined
  let confirmedUnreadIds = new Set<string>()
  let inboxVisit = 0
  let inboxOpen = false
  let pendingAcknowledgement: Promise<boolean> | undefined
  let keepUnreadOnEntry = false
  let inboxGeneration = 0
  let scheduledForeground: { timer: ReturnType<typeof setTimeout>, promise: Promise<void>, finish: () => void } | undefined
  let legacyBadgeCleared = false
  function communityScope() {
    const revision = community.accountRevision
    const userId = community.currentUser.id
    return () => revision === community.accountRevision && userId === community.currentUser.id
      && community.accountState === 'active' && !community.ownDataBusy
  }
  function accountScope() {
    const isCurrent = communityScope()
    const generation = inboxGeneration
    return () => isCurrent() && generation === inboxGeneration
  }
  function setUnreadCount(count: number) {
    unreadCount.value = count
    if (!count)
      keepUnreadOnEntry = false
  }
  function clearCommunityCache() {
    inboxGeneration++
    inboxOpen = false
    pendingAcknowledgement = undefined
    acknowledging.value = false
    confirmedUnreadIds = new Set()
    invalidateAccountReads()
    notifications.value = []
    setUnreadCount(0)
    nextCursor.value = undefined
    hasMore.value = false
    loaded.value = false
    partialInbox.value = false
    storageIssue.value = ''
    loadMoreError.value = ''
    syncBadge()
  }
  function invalidateShopRead() {
    shopReads.begin()
    shopRefreshPromise = undefined
  }
  function clearShopCount() {
    invalidateShopRead()
    shopUnreadCount.value = 0
  }
  function syncPreviewActor() {
    if (!shopPreviewEnabled)
      return
    const next = getShopPreviewActor()
    if (next !== previewActor) {
      previewActor = next
      shopIdentity++
      clearShopCount()
      syncBadge()
    }
  }
  function shopScope() {
    if (!shopAvailable)
      return
    syncPreviewActor()
    if (previewActor === 'guest')
      return
    const isCurrent = communityScope()
    const actor = previewActor
    const generation = shopIdentity
    return () => isCurrent() && generation === shopIdentity && (!shopPreviewEnabled || actor === getShopPreviewActor())
  }
  function onShopPreviewActor() {
    void refreshShopUnread()
  }
  watch(() => community.accountRevision, () => {
    clearShopCount()
    clearCommunityCache()
  }, { flush: 'sync' })
  if (productFeedbackDemoEnabled)
    watch(getProductFeedbackDemoActor, clearCommunityCache, { flush: 'sync' })
  if (shopPreviewEnabled)
    uni.$on?.(shopPreviewActorEvent, onShopPreviewActor)
  onScopeDispose(() => {
    invalidateAccountReads()
    invalidateShopRead()
    if (shopPreviewEnabled)
      uni.$off?.(shopPreviewActorEvent, onShopPreviewActor)
  })
  function refreshShopUnread(): Promise<void> {
    const isCurrent = shopScope()
    if (!isCurrent?.())
      return Promise.resolve()
    if (shopRefreshPromise)
      return shopRefreshPromise
    const request = shopReads.begin()
    const pending = waitForInbox(shopRepository.listNotifications({ limit: 1 })).then(({ unreadCount: count }) => {
      if (isCurrent() && shopReads.isCurrent(request) && Number.isSafeInteger(count) && count >= 0) {
        shopUnreadCount.value = count
        syncBadge()
      }
    }).catch(() => { /* Keep the last confirmed count while this source is unavailable. */ }).finally(() => {
      if (shopRefreshPromise === pending)
        shopRefreshPromise = undefined
    })
    shopRefreshPromise = pending
    return pending
  }
  function refreshShopUnreadAfterRead() {
    invalidateShopRead()
    return refreshShopUnread()
  }
  function takeScheduledForeground() {
    const pending = scheduledForeground
    if (pending) {
      clearTimeout(pending.timer)
      scheduledForeground = undefined
    }
    return pending
  }
  function invalidateAccountReads() {
    takeScheduledForeground()?.finish()
    invalidateReads()
  }
  function invalidateReads() {
    resumeRequest = undefined
    loadRequests.begin()
    loading.value = false
    loadingMore.value = false
  }
  function syncBadge() {
    try {
      if (updateDock({ dot: totalUnreadCount.value > 0 || proposalReview.hasPending }))
        return
      const applyDot = () => {
        const options = { index: profileTabIndex, fail: () => {} }
        if (totalUnreadCount.value > 0 || proposalReview.hasPending)
          uni.showTabBarRedDot?.(options)
        else
          uni.hideTabBarRedDot?.(options)
      }
      if (legacyBadgeCleared || !uni.removeTabBarBadge) {
        applyDot()
        return
      }
      // The old numbered badge and the native dot occupy the same position.
      // Only clear the old badge once a tab page actually accepts the request.
      uni.removeTabBarBadge({
        index: profileTabIndex,
        success: () => { legacyBadgeCleared = true },
        fail: () => {},
        complete: applyDot,
      })
    }
    catch { }
  }
  watch(() => proposalReview.hasPending, syncBadge, { flush: 'sync' })

  function invalidateUnavailablePosts(items: CommunityNotification[]) {
    const ids = new Set(items.filter(item => item.targetUnavailable && item.postId).map(item => item.postId!))
    ids.forEach(id => community.forgetPost(id))
  }
  async function prepareUnreadBatch(first: NotificationPage, collectTail: () => boolean) {
    const entryIds = new Set(first.items.filter(item => !item.readAt).map(item => item.id))
    const confirmedIds = new Set(entryIds)
    const cursors = new Set<string>()
    let page = first
    while (confirmedIds.size < first.unreadCount && page.hasMore && page.cursor
      && !cursors.has(page.cursor) && collectTail()) {
      cursors.add(page.cursor)
      page = await waitForInbox(repository.listNotifications(page.cursor))
      if (!collectTail())
        break
      for (const item of page.items) {
        if (item.readAt)
          continue
        confirmedIds.add(item.id)
        // A later page can contain new rows from the cutoff millisecond.
        // Leave those for an explicit click, even after confirming their IDs.
        if (first.readBefore === undefined || Date.parse(item.createdAt) < first.readBefore)
          entryIds.add(item.id)
      }
    }
    return { confirmedIds, entryIds: [...entryIds], unreadCount: page.unreadCount }
  }
  async function load(prepareInbox = () => true) {
    const foreground = takeScheduledForeground()
    resumeRequest = undefined
    const request = loadRequests.begin()
    const visit = inboxVisit
    partialInbox.value = false
    let firstPageReady = false
    loading.value = true
    loadingMore.value = false
    storageIssue.value = ''
    loadMoreError.value = ''
    try {
      await waitForInbox(community.initialize())
      if (!loadRequests.isCurrent(request))
        return
      const isCurrentAccount = accountScope()
      void refreshShopUnread()
      const page = await waitForInbox(repository.listNotifications())
      if (loadRequests.isCurrent(request) && community.ownDataBusy)
        await waitForInbox(community.refreshOwnDataStatus())
      const current = () => loadRequests.isCurrent(request) && isCurrentAccount()
      if (current()) {
        // Paint this account's first page immediately. Only a complete walk
        // can supply the IDs acknowledged by enterInbox.
        notifications.value = page.items
        nextCursor.value = page.cursor
        hasMore.value = page.hasMore
        setUnreadCount(page.unreadCount)
        confirmedUnreadIds = new Set(page.items.filter(item => !item.readAt).map(item => item.id))
        loaded.value = true
        syncBadge()
        invalidateUnavailablePosts(page.items)
        firstPageReady = true
        const batch = await prepareUnreadBatch(page, () => prepareInbox() && visit === inboxVisit && current())
        if (!current())
          return
        confirmedUnreadIds = batch.confirmedIds
        if (batch.unreadCount !== unreadCount.value) {
          setUnreadCount(batch.unreadCount)
          syncBadge()
        }
        return { entryIds: batch.entryIds, isCurrentAccount }
      }
    }
    catch (error) {
      if (loadRequests.isCurrent(request)) {
        partialInbox.value = firstPageReady
        storageIssue.value = error instanceof Error ? error.message : '消息加载失败。'
        syncBadge()
      }
      throw error
    }
    finally {
      if (loadRequests.isCurrent(request))
        loading.value = false
      foreground?.finish()
    }
  }
  function refreshNotifications(prepareInbox: boolean) {
    if (!resumeRequest) {
      let collectInbox = prepareInbox
      const pending = load(() => collectInbox).finally(() => {
        if (resumeRequest?.promise === pending)
          resumeRequest = undefined
      })
      resumeRequest = {
        promise: pending,
        prepareInbox: () => {
          collectInbox = true
        },
      }
    }
    else if (prepareInbox) {
      resumeRequest.prepareInbox()
    }
    return resumeRequest.promise
  }
  function refreshOnResume() {
    inboxOpen = true
    return refreshNotifications(true)
  }
  function refreshOnForeground(): Promise<void> {
    syncBadge()
    if (resumeRequest)
      return resumeRequest.promise.then(() => undefined, () => undefined)
    if (loading.value || loadingMore.value || community.accountState === 'absent' || community.accountState === 'deleting')
      return Promise.resolve()
    if (!scheduledForeground) {
      let finish!: () => void
      const promise = new Promise<void>((resolve) => {
        finish = resolve
      })
      // App and tab onShow events can arrive together. An explicit inbox read
      // consumes the same scheduled refresh immediately.
      const timer = setTimeout(() => {
        if (loadingMore.value)
          takeScheduledForeground()?.finish()
        else
          void refreshNotifications(inboxOpen).catch(() => undefined)
      }, foregroundBatchMs)
      scheduledForeground = { timer, promise, finish }
    }
    return scheduledForeground.promise
  }
  function leaveInbox() {
    inboxVisit++
    inboxOpen = false
    resumeRequest = undefined
  }
  async function enterInbox(isVisible: () => boolean) {
    const previousAcknowledgement = pendingAcknowledgement
    const snapshot = await refreshOnResume()
    if (!snapshot || !isVisible() || !snapshot.isCurrentAccount())
      return false
    if (previousAcknowledgement || keepUnreadOnEntry)
      return true
    return acknowledgeBatch(snapshot.entryIds, snapshot.isCurrentAccount, isVisible)
  }
  function acknowledgeBatch(ids: string[], isCurrentAccount: () => boolean, isVisible: () => boolean) {
    if (pendingAcknowledgement)
      return pendingAcknowledgement
    const pending = markSnapshot(ids, isCurrentAccount, isVisible).finally(() => {
      if (pendingAcknowledgement === pending) {
        pendingAcknowledgement = undefined
        acknowledging.value = false
      }
    })
    pendingAcknowledgement = pending
    acknowledging.value = true
    return pending
  }
  async function markSnapshot(ids: string[], isCurrentAccount: () => boolean, isVisible: () => boolean) {
    if (!ids.length)
      return true
    // A receipt from the previous visit may arrive after returning from a
    // detail. Only the original visit may write, but refresh the visible inbox.
    const collectUnread = () => inboxOpen || isVisible()
    // Do not pass a timestamp to markNotificationsRead. A transaction may
    // assign createdAt before the inbox read but commit after the click.
    try {
      for (let i = 0; i < ids.length; i += 50) {
        if (!isCurrentAccount())
          return false
        if (!isVisible())
          break
        await waitForInbox(repository.markNotificationsRead(ids.slice(i, i + 50)), '已读状态未确认，请重试。')
        if (!isCurrentAccount())
          return false
        // Keep arrivals for an explicit attempt even if a later batch fails.
        keepUnreadOnEntry = true
      }
    }
    catch (error) {
      // An earlier batch or a request with a lost reply may have committed.
      // Show the current unread count without acknowledging any further IDs.
      if (collectUnread() && isCurrentAccount()) {
        const readback = await load(collectUnread).catch(() => undefined)
        if (readback && collectUnread() && isCurrentAccount() && unreadCount.value
          && ids.some(id => !confirmedUnreadIds.has(id))) {
          keepUnreadOnEntry = true
        }
      }
      throw error
    }
    await load(collectUnread)
    return isCurrentAccount() && isVisible()
  }
  async function loadMore() {
    if (!hasMore.value || loading.value || loadingMore.value)
      return
    const cursor = nextCursor.value
    const isCurrentAccount = accountScope()
    if (!isCurrentAccount())
      return
    const request = loadRequests.begin()
    loadingMore.value = true
    loadMoreError.value = ''
    try {
      const page = await waitForInbox(repository.listNotifications(cursor))
      if (loadRequests.isCurrent(request) && isCurrentAccount() && cursor === nextCursor.value) {
        for (const item of page.items) {
          if (item.readAt)
            confirmedUnreadIds.delete(item.id)
          else
            confirmedUnreadIds.add(item.id)
        }
        notifications.value = uniqueById(notifications.value, page.items)
        setUnreadCount(page.unreadCount)
        nextCursor.value = page.cursor
        hasMore.value = page.hasMore
        syncBadge()
        invalidateUnavailablePosts(page.items)
      }
    }
    catch (error) {
      if (loadRequests.isCurrent(request))
        loadMoreError.value = error instanceof Error ? error.message : '更多消息加载失败。'
      throw error
    }
    finally {
      if (loadRequests.isCurrent(request))
        loadingMore.value = false
    }
  }
  function visibleNotifications(filter: NotificationFilter) {
    return filterNotifications(notifications.value, filter)
  }
  async function markAsRead(id: string) {
    const isCurrentAccount = accountScope()
    if (!isCurrentAccount() || notifications.value.some(item => item.id === id && item.readAt))
      return
    await waitForInbox(repository.markNotificationsRead([id]), '已读状态未确认，请重试。')
    if (!isCurrentAccount())
      return
    invalidateReads()
    confirmedUnreadIds.delete(id)
    const item = notifications.value.find(row => row.id === id)
    if (item && !item.readAt) {
      item.readAt = new Date().toISOString()
      setUnreadCount(Math.max(0, unreadCount.value - 1))
      syncBadge()
    }
  }
  async function markAllCommunityAsRead() {
    const isCurrentAccount = accountScope()
    if (!isCurrentAccount() || !loaded.value || loading.value || storageIssue.value || !unreadCount.value)
      return
    await acknowledgeBatch([...confirmedUnreadIds], isCurrentAccount, isCurrentAccount)
  }
  async function markAllAsRead() {
    const isCurrentShop = shopScope()
    if (!shopUnreadCount.value || !isCurrentShop?.())
      return markAllCommunityAsRead()
    const shopRead = waitForInbox(shopRepository.markAllNotificationsRead(), '探店已读状态未确认，请重试。').then(() => {
      if (isCurrentShop())
        return refreshShopUnreadAfterRead()
    })
    const communityRead = unreadCount.value ? markAllCommunityAsRead() : undefined
    const operations = await Promise.allSettled([shopRead, communityRead])
    const failure = operations.find(operation => operation.status === 'rejected')
    if (failure)
      throw failure.reason
  }
  async function deleteNotifications(ids: string[]) {
    const isCurrentAccount = accountScope()
    const uniqueIds = [...new Set(ids)]
    let completed = 0
    for (let start = 0; start < uniqueIds.length; start += 50) {
      if (!isCurrentAccount())
        return
      const batch = uniqueIds.slice(start, start + 50)
      try {
        await waitForInbox(repository.deleteNotifications(batch), '删除结果未确认，请刷新后重试。')
      }
      catch (error) {
        if (!isCurrentAccount())
          return
        throw new Error(`${completed ? `已删除 ${completed} 条；` : ''}剩余 ${uniqueIds.length - completed} 条尚未确认删除，可重试。${error instanceof Error ? error.message : '删除失败。'}`)
      }
      // An already committed operation on the old account remains committed;
      // its receipt must neither edit the next account nor dispatch more batches.
      if (!isCurrentAccount())
        return
      invalidateReads()
      const selected = new Set(batch)
      batch.forEach(id => confirmedUnreadIds.delete(id))
      const removedUnread = notifications.value.filter(item => selected.has(item.id) && !item.readAt).length
      notifications.value = notifications.value.filter(item => !selected.has(item.id))
      setUnreadCount(Math.max(0, unreadCount.value - removedUnread))
      if (hasMore.value) {
        // New cursors use an ordering boundary that survives deletion. Numeric
        // Local cursors from older callers can only be safely restarted.
        if (repository.mode === 'local' && nextCursor.value && /^\d+$/.test(nextCursor.value))
          nextCursor.value = undefined
        loadMoreError.value = ''
      }
      completed += batch.length
      syncBadge()
    }
  }
  async function retryLoad() {
    loaded.value = false
    await load()
  }
  async function resetLocalData() {
    const local = repository as unknown as {
      resetMessages?: () => void
    }
    local.resetMessages?.()
    await retryLoad()
  }
  return { enterInbox, refreshOnResume, refreshOnForeground, leaveInbox, notifications, unreadCount, shopUnreadCount, totalUnreadCount, refreshShopUnreadAfterRead, loaded, loading, loadingMore, acknowledging, loadMoreError, storageIssue, partialInbox, hasMore, load, loadMore, syncBadge, retryLoad, resetLocalData, visibleNotifications, markAsRead, markAllAsRead, deleteNotifications }
})
