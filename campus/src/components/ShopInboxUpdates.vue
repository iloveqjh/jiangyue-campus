<script setup lang="ts">
import { onScopeDispose, ref, watch } from 'vue'
import { getShopPreviewActor, shopDetailUrl, shopPreviewActorEvent, shopPreviewEnabled, shopRepository } from '../repositories/shops'
import { waitForInbox } from '../utils/messages'
import { uniqueById } from '../utils/pagination'
import { formatShopTime } from '../utils/shop-time'

type Notice = Awaited<ReturnType<typeof shopRepository.listNotifications>>['items'][number]
const props = defineProps<{ refreshKey: string, isCurrent?: (key: string) => boolean }>()
const emit = defineEmits<{ count: [number], read: [] }>()
const notices = ref<Notice[]>([])
const loading = ref(false)
const failed = ref(false)
const acting = ref(false)
const nextCursor = ref<string>()
const unreadCount = ref(0)
let loadRevision = 0

function isCurrent(revision: number, key: string) {
  return revision === loadRevision && key === props.refreshKey && (props.isCurrent?.(key) ?? true)
}

async function load(cursor?: string) {
  const revision = ++loadRevision
  const key = props.refreshKey
  if (!cursor) {
    notices.value = []
    nextCursor.value = undefined
    unreadCount.value = 0
  }
  failed.value = false
  acting.value = false
  if (shopPreviewEnabled && getShopPreviewActor() === 'guest') {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const page = await waitForInbox(shopRepository.listNotifications({ cursor }))
    if (isCurrent(revision, key)) {
      notices.value = uniqueById(notices.value, page.items)
      nextCursor.value = page.hasMore && page.cursor !== cursor ? page.cursor : undefined
      unreadCount.value = page.unreadCount ?? notices.value.filter(item => !item.readAt).length
    }
  }
  catch {
    if (isCurrent(revision, key))
      failed.value = true
  }
  finally {
    if (isCurrent(revision, key))
      loading.value = false
  }
}

function refresh() {
  return load()
}

async function markAll() {
  if (acting.value || loading.value)
    return
  const revision = loadRevision
  const key = props.refreshKey
  acting.value = true
  try {
    await waitForInbox(shopRepository.markAllNotificationsRead())
    if (isCurrent(revision, key)) {
      emit('read')
      await refresh()
    }
  }
  catch {
    if (isCurrent(revision, key))
      uni.showToast({ title: '暂时无法标为已读，请重试', icon: 'none' })
  }
  finally {
    if (isCurrent(revision, key))
      acting.value = false
  }
}

async function open(notice: Notice) {
  if (acting.value || loading.value)
    return
  const revision = loadRevision
  const key = props.refreshKey
  acting.value = true
  try {
    if (!notice.readAt)
      await waitForInbox(shopRepository.markNotificationRead({ id: notice.id }))
    if (!isCurrent(revision, key))
      return
    if (!notice.readAt) {
      notices.value = notices.value.map(item => item.id === notice.id ? { ...item, readAt: Date.now() } : item)
      unreadCount.value = Math.max(0, unreadCount.value - 1)
      emit('read')
    }
    if (notice.targetUnavailable) {
      if (notice.type !== 'store_review_resolution')
        uni.showToast({ title: '原评价已不可查看', icon: 'none' })
      return
    }
    uni.navigateTo({
      url: shopDetailUrl(notice.storeId, notice.reviewId, notice.replyId),
      fail: () => {
        if (isCurrent(revision, key))
          uni.showToast({ title: '评价暂时无法打开，请重试', icon: 'none' })
      },
    })
  }
  catch {
    if (isCurrent(revision, key))
      uni.showToast({ title: '消息打开失败，请重试', icon: 'none' })
  }
  finally {
    if (isCurrent(revision, key))
      acting.value = false
  }
}

uni.$on?.(shopPreviewActorEvent, refresh)
onScopeDispose(() => {
  loadRevision++
  uni.$off?.(shopPreviewActorEvent, refresh)
  emit('count', 0)
})
watch(() => props.refreshKey, refresh, { immediate: true })
watch(() => notices.value.length, count => emit('count', count))
</script>

<template>
  <view v-if="notices.length || failed || nextCursor" class="shop-inbox">
    <view class="shop-notices-heading">
      <text>探店评价</text>
      <button v-if="unreadCount" class="shop-notice-action" :disabled="acting || loading" @click="markAll">
        探店消息全部已读
      </button>
    </view>
    <view v-for="notice in notices" :key="notice.id" class="shop-notice" :hover-class="acting || loading ? 'none' : 'ny-pressed'" role="button" :aria-disabled="acting || loading" @click="open(notice)">
      <view class="shop-notice-heading">
        <text v-if="!notice.readAt" class="shop-notice-unread" aria-label="未读" />
        <text class="shop-notice-actor">{{ notice.actorName || '江粤校园' }}</text>
        <text class="shop-notice-time">{{ formatShopTime(notice.createdAt) }}</text>
      </view>
      <text class="shop-notice-text">{{ notice.targetUnavailable && notice.type !== 'store_review_resolution' ? '原评价已不可查看' : notice.text || '探店评价收到新回复' }}</text>
    </view>
    <button v-if="failed || nextCursor" class="shop-notice-action shop-notice-retry" :disabled="acting || loading" @click="load(nextCursor)">
      {{ failed ? '探店消息暂时没有加载，重试' : '更多探店消息' }}
    </button>
  </view>
</template>

<style scoped>
.shop-inbox { margin: 20rpx 0 10rpx; background: var(--ny-surface); }
.shop-notices-heading, .shop-notice-heading { display: flex; align-items: center; gap: 12rpx; min-height: 72rpx; }
.shop-notices-heading { justify-content: space-between; padding: 0 36rpx; color: var(--ny-ink-secondary); font-size: 24rpx; }
.shop-notice { padding: 8rpx 36rpx 24rpx; border-top: 1rpx solid var(--ny-line); }
.shop-notice-actor { flex: 1; color: var(--ny-ink); font-size: 27rpx; font-weight: 650; }
.shop-notice-unread { width: 12rpx; height: 12rpx; border-radius: 50%; background: var(--ny-magenta); }
.shop-notice-time { color: var(--ny-ink-tertiary); font-size: 22rpx; }
.shop-notice-text { display: block; color: var(--ny-ink-secondary); font-size: 25rpx; overflow-wrap: anywhere; }
.shop-notice-action { min-height: 72rpx; margin: 0; padding: 0; background: transparent; color: var(--ny-purple); font-size: 23rpx; }
.shop-notice-action::after { border: 0; }
.shop-notice-retry { margin: 0 36rpx; }
</style>
