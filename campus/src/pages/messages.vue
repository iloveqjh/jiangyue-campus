<script setup lang="ts">
import type { CommunityComment } from '../types/community'
import type { CommunityNotification, NotificationFilter } from '../types/messages'
import { onHide, onReachBottom, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import WdPopup from '@wot-ui/ui/components/wd-popup/wd-popup.vue'
import { computed, ref, watch } from 'vue'
import CampusState from '../components/CampusState.vue'
import FollowedAffairUpdates from '../components/FollowedAffairUpdates.vue'
import ShopInboxUpdates from '../components/ShopInboxUpdates.vue'
import { getProductFeedbackDemoActor, productFeedbackDemoEnabled } from '../repositories/product-feedback-session'
import { shopFeatureAvailable } from '../repositories/shops'
import { useCommunityStore } from '../stores/community'
import { useMessagesStore } from '../stores/messages'
import { createCopyAction } from '../utils/clipboard'
import { formatCommunityTime } from '../utils/community'
import { reducedMotion } from '../utils/motion'

const community = useCommunityStore()
const messages = useMessagesStore()
const filter = ref<NotificationFilter>('all')
const affairUpdates = ref(0)
const affairRefreshTick = ref(0)
const shopsAvailable = shopFeatureAvailable()
const shopNoticeCount = ref(0)
const shopRefreshTick = ref(0)
const filters: { value: NotificationFilter, label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'interaction', label: '互动' },
  { value: 'system', label: '系统' },
]
const visible = computed(() => messages.visibleNotifications(filter.value))
const filterIndex = computed(() => filters.findIndex(item => item.value === filter.value))
const systemNotice = ref<CommunityNotification>()
const noticeTitle = '校园通知'
const copy = createCopyAction()
const pageVisible = ref(false)
const shopInboxKey = computed(() => `${community.accountRevision}:${affairRefreshTick.value}:${shopRefreshTick.value}`)
let noticeRevision = 0
const canCopyNotice = computed(() => !!noticeBody(systemNotice.value) && pageVisible.value && community.accountState === 'active'
  && !community.ownDataBusy && messages.loaded && !messages.loading && !messages.loadingMore && !messages.storageIssue
  && messages.notifications.some(item => item.id === systemNotice.value?.id && !!noticeBody(item)))
const managing = ref(false)
function isShopInboxCurrent(key: string) {
  return pageVisible.value && key === shopInboxKey.value && community.accountState === 'active'
    && !community.ownDataBusy && !managing.value && filter.value !== 'system'
}
const selectedIds = ref<string[]>([])
const allSelected = computed(() => visible.value.length > 0 && visible.value.every(item => selectedIds.value.includes(item.id)))
const acting = ref(false)
const refreshingInbox = ref(false)
const ordinarySummaryAvailable = computed(() => messages.loaded && !messages.storageIssue)
const canMarkAll = computed(() => pageVisible.value
  && ((ordinarySummaryAvailable.value && messages.unreadCount > 0) || messages.shopUnreadCount > 0)
  && !managing.value && !acting.value && !refreshingInbox.value && !messages.loading && !messages.acknowledging
  && community.accountState === 'active' && !community.ownDataBusy)
let pageRevision = 0
let actionRevision = 0
let inboxVisit = 0
let acknowledgedAccount: number | undefined

async function refreshInbox() {
  const visit = ++inboxVisit
  refreshingInbox.value = true
  const account = community.loaded ? community.accountRevision : undefined
  const current = () => pageVisible.value && visit === inboxVisit && (account === undefined || account === community.accountRevision)
  try {
    if (acknowledgedAccount === community.accountRevision)
      await messages.refreshOnResume()
    else if (await messages.enterInbox(current) && current())
      acknowledgedAccount = community.accountRevision
  }
  catch (error) {
    if (current() && !messages.storageIssue)
      uni.showToast({ title: error instanceof Error ? error.message : '未读状态暂未更新，可重试', icon: 'none' })
  }
  finally {
    if (visit === inboxVisit)
      refreshingInbox.value = false
  }
}
onShow(() => {
  affairRefreshTick.value++
  pageVisible.value = true
  clearPageActions()
  return refreshInbox()
})
function closeNotice() {
  noticeRevision++
  systemNotice.value = undefined
}
function leave() {
  inboxVisit++
  refreshingInbox.value = false
  pageVisible.value = false
  messages.leaveInbox()
  clearPageActions()
}
function clearPageActions() {
  pageRevision++
  actionRevision++
  acting.value = false
  managing.value = false
  selectedIds.value = []
  closeNotice()
}
function beginAction() {
  if (acting.value || !pageVisible.value || community.accountState !== 'active' || community.ownDataBusy)
    return
  const page = pageRevision
  const account = community.accountRevision
  const userId = community.currentUser.id
  const action = ++actionRevision
  acting.value = true
  return {
    isCurrent: () => pageVisible.value && page === pageRevision && action === actionRevision
      && account === community.accountRevision && userId === community.currentUser.id
      && community.accountState === 'active' && !community.ownDataBusy,
    finish: () => {
      if (action === actionRevision)
        acting.value = false
    },
  }
}
onHide(leave)
onUnload(leave)
watch([() => community.currentUser.id, () => community.accountRevision, () => community.accountState, () => community.ownDataBusy], clearPageActions, { flush: 'sync' })
if (productFeedbackDemoEnabled) {
  watch(getProductFeedbackDemoActor, () => {
    inboxVisit++
    refreshingInbox.value = false
    acknowledgedAccount = undefined
    clearPageActions()
  }, { flush: 'sync' })
}
onReachBottom(() => {
  if (pageVisible.value && !systemNotice.value)
    void messages.loadMore().catch(() => undefined)
})

function noticeBody(item?: CommunityNotification) {
  return item?.type === 'system' && !item.privateComment && !item.targetUnavailable && item.content?.trim()
    ? item.content
    : undefined
}

function copyNotice() {
  const shown = systemNotice.value
  if (!shown || !canCopyNotice.value)
    return
  const revision = noticeRevision
  const isCurrent = () => pageVisible.value && revision === noticeRevision && community.accountState === 'active' && !community.ownDataBusy
  return copy(async () => {
    await messages.load()
    while (isCurrent()) {
      const current = messages.notifications.find(item => item.id === shown.id)
      const body = noticeBody(current)
      if (body && current) {
        systemNotice.value = current
        return [noticeTitle, body].join('\n')
      }
      if (current || !messages.hasMore || messages.notifications.some(item => Date.parse(item.createdAt) < Date.parse(shown.createdAt))) {
        systemNotice.value = undefined
        return
      }
      const count = messages.notifications.length
      await messages.loadMore()
      if (messages.notifications.length <= count)
        return
    }
  }, isCurrent)
}

function toggleManagement() {
  if (acting.value)
    return
  if (!managing.value)
    filter.value = 'all'
  managing.value = !managing.value
  selectedIds.value = []
}

function toggleSelection(id: string) {
  if (acting.value)
    return
  selectedIds.value = selectedIds.value.includes(id)
    ? selectedIds.value.filter(item => item !== id)
    : [...selectedIds.value, id]
}

function toggleAll() {
  if (acting.value)
    return
  selectedIds.value = allSelected.value ? [] : visible.value.map(item => item.id)
}

function deleteSelected() {
  if (!selectedIds.value.length || acting.value)
    return
  const ids = [...selectedIds.value]
  const action = beginAction()
  if (!action)
    return
  uni.showModal({
    title: '删除所选通知？',
    content: `将删除 ${ids.length} 条通知，无法恢复；帖子和评论不会删除。`,
    success: async (result) => {
      try {
        if (!result.confirm || !action.isCurrent())
          return
        await messages.deleteNotifications(ids)
        if (!action.isCurrent())
          return
        selectedIds.value = []
        managing.value = false
      }
      catch (error) {
        if (!action.isCurrent())
          return
        selectedIds.value = selectedIds.value.filter(id => messages.notifications.some(item => item.id === id))
        uni.showToast({ title: error instanceof Error ? error.message : '删除失败', icon: 'none' })
      }
      finally { action.finish() }
    },
    fail: () => action.finish(),
  })
}

function actorName(item: CommunityNotification) {
  return item.actor?.nickname || (item.actorUserId ? community.getUser(item.actorUserId).nickname : '江粤校园')
}

function actionText(item: CommunityNotification) {
  if (item.feedbackId)
    return '意见反馈'
  if (item.type === 'task')
    return '更新了与你有关的任务'
  if (item.privateComment)
    return '给你发来了私密回复'
  if (item.type === 'comment')
    return '评论了你的帖子'
  if (item.type === 'reply')
    return '回复了你的评论'
  if (item.type === 'like')
    return '赞了你的帖子'
  return '系统通知'
}

function commentPreview(item: CommunityNotification) {
  if (item.commentUnavailable)
    return '原回复已不可见，可查看原帖'
  if (item.privateComment)
    return '仅双方可见 · 点击查看回复'
  if (item.type === 'task')
    return item.content || '任务有新进展，点击查看详情'
  if (item.content)
    return `“${item.content}”`
  if (!item.commentId)
    return ''
  if (community.storageIssue)
    return '校园内容读取异常'
  const comment = community.comments.find((row: CommunityComment) => row.id === item.commentId)
  return comment?.audience === 'private' ? '仅双方可见 · 点击查看回复' : comment ? `“${comment.content.length > 45 ? `${comment.content.slice(0, 45)}…` : comment.content}”` : '原评论已不存在'
}

function postPreview(item: CommunityNotification) {
  if (item.postPreview)
    return `相关帖子 · ${item.postPreview}`
  if (!item.postId)
    return ''
  if (community.storageIssue)
    return '校园内容读取异常'
  const post = community.getPost(item.postId)
  return post ? `相关帖子 · ${post.content.length > 34 ? `${post.content.slice(0, 34)}…` : post.content}` : '原内容已不存在'
}

async function openNotice(item: CommunityNotification) {
  const action = beginAction()
  if (!action)
    return
  const revision = noticeRevision
  try {
    await messages.markAsRead(item.id)
    if (!action.isCurrent())
      return
    const current = messages.notifications.find(row => row.id === item.id)
    if (current?.type === 'system' && current.feedbackId) {
      uni.navigateTo({
        url: `/pages/feedback/index?id=${encodeURIComponent(current.feedbackId)}`,
        fail: () => {
          if (action.isCurrent())
            uni.showToast({ title: '暂时无法打开反馈，请重试', icon: 'none' })
        },
      })
      return
    }
    if (current?.type === 'system') {
      if (revision === noticeRevision)
        systemNotice.value = current
      return
    }
    if (current?.postId && !current.targetUnavailable) {
      uni.navigateTo({
        url: `/pages/community/post-detail?id=${encodeURIComponent(current.postId)}${current.commentId ? `&commentId=${encodeURIComponent(current.commentId)}` : ''}`,
        fail: () => {
          if (action.isCurrent())
            uni.showToast({ title: '暂时无法打开帖子，请重试', icon: 'none' })
        },
      })
    }
    else {
      uni.showToast({ title: current?.targetUnavailable ? '原帖已不可访问' : '这条通知已失效', icon: 'none' })
    }
  }
  catch (error) {
    if (action.isCurrent())
      uni.showToast({ title: error instanceof Error ? error.message : '操作失败', icon: 'none' })
  }
  finally { action.finish() }
}

async function markAll() {
  if (!canMarkAll.value)
    return
  const action = beginAction()
  if (!action)
    return
  try {
    await messages.markAllAsRead()
  }
  catch (error) {
    if (action.isCurrent())
      uni.showToast({ title: error instanceof Error ? error.message : '操作失败', icon: 'none' })
  }
  finally {
    if (shopsAvailable && action.isCurrent())
      shopRefreshTick.value++
    action.finish()
  }
}

function resetLocalData() {
  const action = beginAction()
  if (!action)
    return
  uni.showModal({
    title: '重置本地消息？',
    content: '当前消息存储可能损坏。确认后会覆盖原消息，重新建立空的本地通知，无法撤销。',
    success: async (result) => {
      try {
        if (!result.confirm || !action.isCurrent())
          return
        await messages.resetLocalData()
      }
      catch (error) {
        if (action.isCurrent())
          uni.showToast({ title: error instanceof Error ? error.message : '重置失败', icon: 'none' })
      }
      finally { action.finish() }
    },
    fail: () => action.finish(),
  })
}
</script>

<template>
  <view class="messages-page" :class="{ motion: !reducedMotion }">
    <view v-if="!messages.storageIssue || messages.partialInbox" class="filters">
      <view class="filter-group">
        <view class="filter-line" aria-hidden="true" :style="{ width: `${100 / filters.length}%`, transform: `translateX(${filterIndex * 100}%)` }" />
        <button v-for="item in filters" :key="item.value" class="filter" :class="{ active: filter === item.value }" :aria-pressed="filter === item.value" :disabled="managing" @click="filter = item.value">
          {{ item.label }}
        </button>
      </view>
      <button v-if="messages.notifications.length || managing" class="header-button" :disabled="acting" @click="toggleManagement">
        {{ managing ? '完成' : '管理' }}
      </button>
    </view>
    <view v-if="(ordinarySummaryAvailable || messages.shopUnreadCount) && !managing" class="inbox-summary">
      <text class="summary-title">{{ messages.loading || refreshingInbox ? '正在更新…' : messages.totalUnreadCount ? `${messages.totalUnreadCount} 条未读` : messages.notifications.length ? '全部已读' : community.backendMode === 'local' ? '仅本机可见' : '0 条未读' }}</text>
      <button class="mark-all" :disabled="!canMarkAll" aria-label="一键已读" @click="markAll">
        <WdIcon name="doublecheck" size="28rpx" aria-hidden="true" /><text>一键已读</text>
      </button>
    </view>
    <text v-if="community.backendMode === 'local' && messages.notifications.length" class="demo-note">试用通知仅本机可见</text>
    <CampusState v-if="messages.storageIssue && !messages.partialInbox" title="消息暂未加载" :description="messages.storageIssue" tone="error">
      <button class="ny-button-secondary" @click="refreshInbox">
        重试读取
      </button>
      <button v-if="community.backendMode === 'local'" class="reset-link" @click="resetLocalData">
        重置本地通知
      </button>
    </CampusState>
    <template v-else>
      <view v-if="community.storageIssue" class="storage-warning">
        校园内容读取异常，关联帖子暂不可打开；请到社区页重试读取。
      </view>
      <view v-if="managing" class="manage-bar">
        <button class="select-all" :disabled="acting" @click="toggleAll">
          {{ allSelected ? '取消全选' : messages.hasMore ? '全选已加载' : '全选' }}
        </button><text class="selected-count">已选 {{ selectedIds.length }} 条</text>
        <button class="delete-button" :disabled="!selectedIds.length || acting" @click="deleteSelected">
          {{ acting ? '处理中' : '删除' }}
        </button>
      </view>
      <FollowedAffairUpdates v-if="!managing && filter !== 'interaction'" :refresh-tick="affairRefreshTick" @count="affairUpdates = $event" />
    </template>
    <ShopInboxUpdates
      v-if="shopsAvailable && isShopInboxCurrent(shopInboxKey)" :refresh-key="shopInboxKey" :is-current="isShopInboxCurrent"
      @count="shopNoticeCount = $event" @read="messages.refreshShopUnreadAfterRead()"
    />
    <template v-if="!messages.storageIssue || messages.partialInbox">
      <CampusState v-if="messages.loading && !messages.notifications.length" title="正在收取消息" tone="loading" />
      <view v-else-if="visible.length" class="list">
        <view v-for="item in visible" :key="item.id" class="notice" :role="managing ? 'checkbox' : 'button'" :aria-checked="managing ? selectedIds.includes(item.id) : undefined" :class="{ unread: !item.readAt }" hover-class="ny-pressed" @click="managing ? toggleSelection(item.id) : openNotice(item)">
          <view v-if="managing" class="selection-box" :class="{ selected: selectedIds.includes(item.id) }">
            <WdIcon v-if="selectedIds.includes(item.id)" name="check" size="24rpx" />
          </view>
          <view class="avatar" :class="{ system: item.type === 'system' }">
            <WdIcon v-if="item.type === 'system'" name="notification" size="32rpx" /><text v-else>{{ Array.from(actorName(item))[0] }}</text>
          </view>
          <view class="notice-main">
            <view class="notice-title">
              <text class="actor">{{ actorName(item) }}</text><text class="time">{{ formatCommunityTime(item.createdAt) }}</text>
            </view>
            <text class="action">{{ actionText(item) }}</text>
            <text v-if="item.targetUnavailable" class="unavailable">原帖已不可访问</text>
            <template v-else>
              <text class="preview">{{ item.type === 'system' ? item.content : item.type === 'like' ? postPreview(item) : commentPreview(item) }}</text>
              <text v-if="item.type !== 'system' && item.type !== 'like'" class="post-preview">{{ postPreview(item) }}</text>
            </template>
          </view>
          <view v-if="!managing" class="unread-dot" aria-hidden="true" />
        </view>
      </view>
      <CampusState v-else-if="!shopNoticeCount && (filter === 'interaction' || managing || !affairUpdates)" :title="messages.hasMore ? '已加载的消息中暂无此类通知' : filter === 'interaction' ? '还没有收到互动' : filter === 'system' ? '暂无系统通知' : '暂无消息'" icon="notification" />
      <view v-if="messages.partialInbox" class="page-status">
        <button class="reset-link" @click="refreshInbox">
          未读状态暂未同步，点击重试
        </button>
      </view>
      <view v-else-if="messages.notifications.length || messages.hasMore" class="page-status">
        <text v-if="messages.loadingMore">正在加载更多…</text><button v-else-if="messages.loadMoreError" class="reset-link" @click="messages.loadMore().catch(() => undefined)">
          加载更多失败，点击重试
        </button>
        <button v-else-if="messages.hasMore" class="reset-link" :disabled="messages.loading" @click="messages.loadMore().catch(() => undefined)">
          加载更早的消息
        </button>
        <text v-else>已经看到全部消息</text>
      </view>
    </template>
    <WdPopup :model-value="!!systemNotice" position="bottom" :duration="reducedMotion ? 0 : 220" safe-area-inset-bottom @update:model-value="closeNotice">
      <view v-if="systemNotice" class="system-sheet">
        <view class="sheet-handle" />
        <view class="sheet-heading">
          <view class="sheet-heading-copy">
            <text class="sheet-title">{{ noticeTitle }}</text>
            <text class="sheet-time">{{ formatCommunityTime(systemNotice.createdAt) }}</text>
          </view>
          <button class="sheet-close" aria-label="关闭校园通知" @click="closeNotice">
            <WdIcon name="close" size="32rpx" />
          </button>
        </view>
        <view class="sheet-body">
          <scroll-view class="sheet-scroll" scroll-y>
            <text class="sheet-content" :class="{ selectable: canCopyNotice }" :user-select="canCopyNotice">{{ systemNotice.content }}</text>
          </scroll-view>
        </view>
        <view class="sheet-footer">
          <button v-if="canCopyNotice" class="ny-link" @click="copyNotice">
            复制公告
          </button>
          <button class="ny-button-secondary" @click="closeNotice">
            知道了
          </button>
        </view>
      </view>
    </WdPopup>
  </view>
</template>

<style scoped>
.selectable { user-select: text; }
.messages-page { min-height: 100vh; padding-bottom: 40rpx; background: var(--ny-paper); color: var(--ny-ink); }
.header-button { min-width: 44px; min-height: 44px; margin: 0 0 0 auto; padding: 0; background: transparent; color: var(--ny-purple); font-size: 14px; line-height: 44px; }
.inbox-summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 44px; padding: 0 var(--ny-page-gutter); }
.summary-title { color: var(--ny-ink-secondary); font-size: 26rpx; }
.mark-all { display: flex; align-items: center; justify-content: center; gap: 8rpx; min-height: 44px; margin: 0; padding: 0; background: transparent; color: var(--ny-purple); font-size: 14px; font-weight: 600; }
button.mark-all[disabled] { opacity: 1; background: transparent; color: var(--ny-ink-tertiary); }
.demo-note { display: block; margin: 8px var(--ny-page-gutter) 12px; color: var(--ny-ink-tertiary); font-size: 12px; }
.storage-warning { margin: 20rpx 36rpx; color: var(--ny-warning); font-size: 25rpx; }
.filters { display: flex; padding: 0 var(--ny-page-gutter); border-bottom: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.filter-group { position: relative; display: flex; margin-left: -8px; }
.filter-line { position: absolute; bottom: 0; left: 0; pointer-events: none; }
.filter-line::after { content: ''; display: block; height: 2px; margin: 0 8px; background: var(--ny-purple); }
.filter { min-width: 62px; margin: 0; padding: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent; color: var(--ny-ink-secondary); font-size: 15px; font-weight: 500; line-height: 46px; }
.filter.active { color: var(--ny-purple); font-weight: 650; }
.manage-bar { display: flex; align-items: center; gap: 20rpx; padding: 12rpx 36rpx; background: var(--ny-surface); }
.select-all { min-width: 88rpx; min-height: 88rpx; margin: 0; padding: 0; background: transparent; color: var(--ny-purple); font-size: 25rpx; line-height: 88rpx; }
.selected-count { flex: 1; color: var(--ny-ink-secondary); font-size: 24rpx; }
.delete-button { min-height: 80rpx; margin: 0; padding: 0 24rpx; background: var(--ny-surface-tint); color: var(--ny-danger); font-size: 25rpx; line-height: 80rpx; }
.list { margin: 0 12px; overflow: hidden; border-radius: 18px; border: 1px solid var(--ny-line); background: var(--ny-surface); }
.notice:last-child { border-bottom: 0; }
.notice { position: relative; display: flex; gap: 10px; padding: 15px 14px; border-bottom: 1rpx solid var(--ny-line); }
.notice.unread { background: var(--ny-surface-tint); }
.selection-box { display: flex; flex: 0 0 34rpx; align-items: center; justify-content: center; width: 34rpx; height: 34rpx; margin-top: 16rpx; border: 2rpx solid var(--ny-line); border-radius: 50%; color: var(--ny-purple); }
.selection-box.selected { border-color: var(--ny-purple); background: var(--ny-surface-tint); }
.avatar { display: flex; flex: 0 0 38px; align-items: center; justify-content: center; width: 38px; height: 38px; border-radius: 50%; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 27rpx; font-weight: 600; }
.avatar.system { color: var(--ny-magenta); background: var(--ny-accent-tint, var(--ny-paper)); }
.notice-main { flex: 1; min-width: 0; }
.notice-title { display: flex; align-items: baseline; justify-content: space-between; gap: 14rpx; }
.actor { min-width: 0; overflow: hidden; color: var(--ny-ink); font-size: 15px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.time { flex-shrink: 0; color: var(--ny-ink-tertiary); font-size: 12px; }
.action { display: block; margin-top: 3px; color: var(--ny-ink-secondary); font-size: 13px; }
.preview { display: -webkit-box; overflow: hidden; margin-top: 14rpx; color: var(--ny-ink); font-size: 15px; line-height: 1.6; overflow-wrap: anywhere; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.post-preview { display: block; overflow: hidden; margin-top: 12rpx; padding-left: 16rpx; border-left: 3rpx solid var(--ny-line); color: var(--ny-ink-secondary); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
.unavailable { display: block; margin-top: 8rpx; color: var(--ny-ink-tertiary); font-size: 22rpx; }
.unread-dot { position: absolute; top: 15px; left: 43px; width: 7px; height: 7px; border: 2px solid var(--ny-surface); border-radius: 50%; background: var(--ny-magenta); }
.notice:not(.unread) .unread-dot { transform: scale(0); opacity: 0; }
.motion .filter-line { transition: transform var(--ny-motion-slide, 165ms) var(--ny-motion-ease, ease-out); }
.motion .notice, .motion .selection-box { transition: background-color var(--ny-motion-fast, 100ms); }
.motion .unread-dot { transition: transform 140ms, opacity 120ms; }
@media (prefers-reduced-motion: reduce) {
  .motion .filter-line, .motion .notice, .motion .selection-box, .motion .unread-dot { transition: none; }
}
.page-status { padding: 32rpx 36rpx; color: var(--ny-ink-tertiary); font-size: 23rpx; text-align: center; }
.reset-link { min-height: 88rpx; margin: 0; padding: 0 12rpx; background: transparent; color: var(--ny-purple); font-size: 24rpx; line-height: 88rpx; }
.system-sheet { box-sizing: border-box; display: flex; flex-direction: column; height: 76vh; max-height: 1080rpx; overflow: hidden; padding: 20rpx 36rpx 24rpx; background: var(--ny-surface); color: var(--ny-ink); }
.sheet-handle { flex-shrink: 0; width: 64rpx; height: 7rpx; margin: 0 auto 22rpx; border-radius: 8rpx; background: var(--ny-line); }
.sheet-heading { display: flex; flex-shrink: 0; align-items: flex-start; justify-content: space-between; gap: 20rpx; padding-bottom: 24rpx; border-bottom: 1rpx solid var(--ny-line); }
.sheet-heading-copy { flex: 1; min-width: 0; }
.sheet-title { display: block; font-size: 36rpx; font-weight: 700; }
.sheet-time { display: block; margin-top: 8rpx; color: var(--ny-ink-secondary); font-size: 23rpx; }
.sheet-close { display: flex; flex-shrink: 0; align-items: center; justify-content: center; width: 88rpx; height: 88rpx; margin: -8rpx -16rpx 0 0; padding: 0; background: transparent; color: var(--ny-ink-secondary); }
.sheet-body { flex: 1; min-height: 0; overflow: hidden; }
.sheet-scroll { height: 100%; }
.sheet-content { display: block; padding: 26rpx 0; font-size: 29rpx; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; }
.sheet-footer { flex-shrink: 0; padding-top: 20rpx; border-top: 1rpx solid var(--ny-line); }
</style>
