<script setup lang="ts">
import type { PostStoreLink } from '../repositories/community/shop-references'
import type { CommunityPost as CommunityPostModel, PostType } from '../types/community'
import * as lifecycle from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, ref, shallowRef, watch } from 'vue'
import CampusState from '../components/CampusState.vue'
import CommunityPost from '../components/CommunityPost.vue'
import CommunityStorageRecovery from '../components/CommunityStorageRecovery.vue'
import ShopWallShares from '../components/ShopWallShares.vue'
import { POST_TYPES } from '../data/community'
import { cloudTransport } from '../repositories/community/runtime'
import { readPostStoreLinks, withPostStoreLink } from '../repositories/community/shop-references'
import { shopFeatureAvailable } from '../repositories/shops'
import { readDisplayCapabilities } from '../services/community-media-ui'
import { withMediaReadTimeout } from '../services/media/cloud'
import { useCommunityStore } from '../stores/community'
import { useMessagesStore } from '../stores/messages'
import { sortPosts } from '../utils/community'
import { useCommunityFeedPage } from '../utils/community-feed-page'
import { reducedMotion } from '../utils/motion'
import { uniqueById } from '../utils/pagination'

const store = useCommunityStore()
lifecycle.onReady(() => useMessagesStore().syncBadge())
const filter = ref<PostType | 'all'>('all')
const filters = [{ value: 'all' as const, label: '全部' }, ...POST_TYPES]
const filterIndex = computed(() => filters.findIndex(item => item.value === filter.value))
const activeQuery = computed(() => filter.value === 'all' ? {} : { type: filter.value })
const view = ref<'latest' | 'history'>('latest')
const feed = useCommunityFeedPage(store, () => ({ ...activeQuery.value, view: view.value }))
const queryState = computed(() => store.feedV2Enabled ? feed.state : store.getPostQuery(activeQuery.value))
const loadedPosts = computed(() => queryState.value.items as CommunityPostModel[])
const loadedPinned = computed(() => store.feedV2Enabled ? feed.state.pinned : [])
const checkedStoreLinks = shallowRef(new WeakMap<CommunityPostModel, PostStoreLink | undefined>())
// Both page loaders already deduplicate regular rows across cursors.
const chronologicalPosts = computed(() => sortPosts(loadedPinned.value.length ? uniqueById(loadedPinned.value, loadedPosts.value) : loadedPosts.value))
const visiblePosts = computed(() => chronologicalPosts.value.map((post) => {
  const item = displayStoreLink(post)
  return item.pinned ? { ...item, pinned: undefined } : item
}))
const hasPosts = computed(() => visiblePosts.value.length > 0)
const shopsAvailable = shopFeatureAvailable()
const shopsRefreshTick = ref(0)
let detailAccount: number | undefined
let storeLinkRequest = 0
const legacyRevisitMs = 12_000
const wallFirstPageSize = 8
let lastLegacyRead: {
  state: typeof queryState.value
  revision: number
  account: number
  startedAt: number
} | undefined

function canReuseLegacyWall() {
  const current = lastLegacyRead
  const now = Date.now()
  return !!current && current.state === queryState.value && current.revision === current.state.revision
    && current.account === store.accountRevision && store.accountState === 'active' && !store.ownDataBusy
    && !store.storageIssue && !current.state.error && now >= current.startedAt && now - current.startedAt < legacyRevisitMs
}

async function loadLegacyWall() {
  const state = queryState.value
  const account = store.accountRevision
  const startedAt = Date.now()
  const stillSelected = () => queryState.value === state && account === store.accountRevision
  await store.load({ ...activeQuery.value, limit: wallFirstPageSize }, stillSelected)
  if (stillSelected() && !state.error && !state.loading)
    lastLegacyRead = { state, revision: state.revision, account, startedAt }
}

function invalidateStoreLinkRead() {
  storeLinkRequest++
}
watch([filter, view, () => store.accountRevision], invalidateStoreLinkRead, { flush: 'sync' })

function displayStoreLink(post: CommunityPostModel) {
  const checked = checkedStoreLinks.value
  return checked.has(post) ? withPostStoreLink(post, checked.get(post)) : post
}

async function refreshWallStoreLinks() {
  if (!shopsAvailable)
    return
  const rows = chronologicalPosts.value.flatMap(post => post.storeId ? [{ post, storeId: post.storeId }] : [])
  if (!rows.length)
    return
  const request = ++storeLinkRequest
  const links = await readPostStoreLinks(rows)
  if (request !== storeLinkRequest)
    return
  // Store display checks are local to this wall and the rows that were read.
  // A newer feed response can keep its own projection without being overwritten.
  const checked = new WeakMap<CommunityPostModel, PostStoreLink | undefined>()
  for (const { post, storeId } of rows) {
    if (post.storeId === storeId)
      checked.set(post, links.get(storeId))
  }
  checkedStoreLinks.value = checked
}

let wallShown = false
let warmedAccount: number | undefined
async function warmWallPolicy() {
  const account = store.accountRevision
  if (warmedAccount === account || typeof wx === 'undefined' || store.backendMode !== 'cloud'
    || !queryState.value.loading || loadedPosts.value.length || loadedPinned.value.length) {
    return
  }
  try {
    // Join the list's initialization on a direct visit. Never guess a post or photo.
    await store.initialize()
    if (!wallShown || account !== store.accountRevision || store.accountState !== 'active' || store.ownDataBusy)
      return
    warmedAccount = account
    await readDisplayCapabilities(store, () => withMediaReadTimeout(() => cloudTransport('getMediaCapabilities', {})))
  }
  catch {
    // Visible galleries retry on demand. File permissions are still checked per image.
  }
}

function rememberDetail() {
  detailAccount = store.accountRevision
}

lifecycle.onShow(async () => {
  wallShown = true
  void useMessagesStore().refreshOnForeground()
  shopsRefreshTick.value++
  const publishedId = store.consumePublishedPost()
  const channel = store.pendingCampusChannel
  store.pendingCampusChannel = undefined
  const fromDetail = detailAccount !== undefined && detailAccount === store.accountRevision
  detailAccount = undefined
  if (channel || publishedId) {
    filter.value = channel ?? (publishedId ? store.getPost(publishedId)?.type : undefined) ?? 'all'
    view.value = 'latest'
    uni.pageScrollTo?.({ scrollTop: 0, duration: 0 })
  }
  if (store.feedV2Enabled) {
    const replacingFeed = !!publishedId || !!channel
    const storeLinks = !replacingFeed && feed.state.headToken ? refreshWallStoreLinks() : undefined
    const page = feed.show(replacingFeed)
    void warmWallPolicy()
    await Promise.all([page, storeLinks])
    return
  }
  // The legacy query refresh replaces every loaded page with page one.
  // A normal back from detail should keep the current filter, records and scroll.
  if (fromDetail && !channel && !publishedId && hasPosts.value && !store.storageIssue && !queryState.value.error)
    return refreshWallStoreLinks()
  // A quick tab switch can retain the verified rows and their pagination cursor.
  if (!channel && !publishedId && canReuseLegacyWall())
    return refreshWallStoreLinks()
  if (!channel && !publishedId && queryState.value.loading)
    return
  try {
    const state = queryState.value
    const account = store.accountRevision
    const page = loadLegacyWall()
    void warmWallPolicy()
    await page
    if (publishedId && account === store.accountRevision && queryState.value === state && !state.items.some(post => post.id === publishedId)) {
      const revision = state.revision
      const published = await store.loadPost(publishedId)
      if (published && account === store.accountRevision && queryState.value === state && revision === state.revision
        && (filter.value === 'all' || published.type === filter.value) && !state.items.some(post => post.id === publishedId)) {
        state.items.unshift(published)
      }
    }
  }
  catch {
    // The query state renders the isolated error.
  }
})
lifecycle.onHide(() => {
  wallShown = false
  invalidateStoreLinkRead()
  feed.hide()
})
lifecycle.onUnload(() => {
  wallShown = false
  invalidateStoreLinkRead()
  feed.dispose()
})
lifecycle.onPullDownRefresh?.(() => {
  // Release the native gesture immediately. The wall shows its own update state.
  uni.stopPullDownRefresh()
  if (!queryState.value.loading)
    return retry()
})

async function selectFilter(value: PostType | 'all') {
  if (filter.value === value)
    return
  filter.value = value
  if (store.feedV2Enabled)
    return feed.refresh()
  try {
    await loadLegacyWall()
  }
  catch {
    // The query state renders the isolated error.
  }
}

function loadMore() {
  return store.feedV2Enabled ? feed.loadMore() : store.loadMore(activeQuery.value).catch(() => undefined)
}
lifecycle.onReachBottom(() => {
  if (queryState.value.nextCursor && !queryState.value.loadMoreError)
    return loadMore()
})

function switchView() {
  view.value = view.value === 'latest' ? 'history' : 'latest'
  void feed.refresh()
}

function openPublisher() {
  store.openChannelPublisher(filter.value)
}

async function retry() {
  invalidateStoreLinkRead()
  shopsRefreshTick.value++
  try {
    if (store.storageIssue)
      await store.retryLoad()
    if (store.feedV2Enabled)
      await feed.refresh()
    else
      await loadLegacyWall()
  }
  catch {
    // Keep the failed query visible with its recovery action.
  }
}

function resetLocalData() {
  uni.showModal({
    title: '重置本地校园内容？',
    content: '当前本地数据可能损坏。确认后会覆盖旧内容，重新建立空的本地数据，无法撤销。',
    success: async (result) => {
      if (!result.confirm)
        return
      try {
        await store.resetLocalData()
        await retry()
      }
      catch (error) {
        uni.showToast({ title: error instanceof Error ? error.message : '重置失败', icon: 'none' })
      }
    },
  })
}
</script>

<template>
  <view class="campus">
    <scroll-view scroll-x class="filter-scroll" :show-scrollbar="false">
      <view class="filter-row" :style="{ minWidth: `${filters.length * 44}px` }">
        <button v-for="item in filters" :key="item.value" class="filter-item" :class="{ selected: filter === item.value }" :aria-pressed="filter === item.value" hover-class="ny-pressed" @click="selectFilter(item.value)">
          <text>{{ item.label }}</text>
        </button>
        <view class="filter-indicator" aria-hidden="true" :class="{ slide: !reducedMotion }" :style="{ width: `${100 / filters.length}%`, transform: `translateX(${filterIndex * 100}%)` }">
          <view class="filter-line" />
        </view>
      </view>
    </scroll-view>

    <CommunityStorageRecovery />
    <view class="feed-heading">
      <view>
        <text class="feed-title">{{ view === 'history' ? '历史分享' : '最新分享' }}</text>
        <text v-if="store.backendMode === 'local'" class="runtime-note">试用内容仅本机可见</text>
      </view>
      <view class="feed-actions">
        <view v-if="store.feedV2Enabled" class="refresh" role="button" @click="switchView">
          {{ view === 'latest' ? '查看历史' : '返回最新' }}
        </view>
        <button class="refresh" :disabled="queryState.loading" aria-label="刷新帖子" @click="retry">
          <WdIcon name="refresh" size="30rpx" />
          <text>{{ queryState.loading ? '更新中' : '刷新' }}</text>
        </button>
        <button class="write-entry" aria-label="发布校园内容" @click="openPublisher">
          <WdIcon name="edit" size="32rpx" />
          <text>发布</text>
        </button>
      </view>
    </view>
    <button v-if="store.feedV2Enabled && (feed.state.hasNew || feed.state.restart)" class="feed-notice" @click="retry">
      {{ feed.state.restart ? '信息流需要刷新 · 点击继续' : '有新动态 · 点击刷新' }}
    </button>
    <CampusState v-if="store.storageIssue || (queryState.error && !hasPosts)" tone="error" title="校园内容暂时没能加载" :description="store.storageIssue || queryState.error">
      <button class="ny-button" :disabled="queryState.loading" @click="retry">
        重新加载
      </button>
      <button v-if="store.storageIssue && store.backendMode === 'local'" class="ny-button-secondary reset-button" @click="resetLocalData">
        重置本地校园数据
      </button>
    </CampusState>
    <template v-else>
      <view v-if="queryState.error" class="refresh-error" role="button" @click="retry">
        <text>更新失败，仍为你保留已加载的内容</text><text class="ny-link">重试</text>
      </view>
      <ShopWallShares v-if="shopsAvailable && filter === 'all' && view === 'latest'" :refresh-tick="shopsRefreshTick" />
      <CampusState v-if="queryState.loading && !hasPosts" tone="loading" title="正在加载帖子" />
      <view v-if="visiblePosts.length" class="feed">
        <CommunityPost v-for="post in visiblePosts" :key="post.id" :post="post" wall @open-detail="rememberDetail" />
      </view>
      <CampusState v-else-if="!queryState.loading && !hasPosts && !queryState.nextCursor" :title="view === 'history' ? '暂无历史分享' : filter === 'all' ? '还没有校园动态' : '这个分类还没有帖子'" :description="view === 'history' ? '归档和已结束的活动会显示在这里。' : undefined" icon="message">
        <button v-if="view === 'latest'" class="ny-button" @click="openPublisher">
          发布帖子
        </button>
      </CampusState>
      <view v-if="hasPosts || queryState.nextCursor" class="page-status">
        <text v-if="queryState.loadingMore">正在加载更多…</text>
        <button v-else-if="queryState.loadMoreError && !feed.state.restart" class="retry-button" @click="loadMore">
          加载更多失败 · 点击重试
        </button>
        <button v-else-if="queryState.nextCursor && !feed.state.restart" class="retry-button" @click="loadMore">
          {{ hasPosts ? '加载更多帖子' : '继续查找更多内容' }}
        </button>
        <text v-else-if="!queryState.hasMore">已看完</text>
      </view>
    </template>
  </view>
</template>

<style scoped>
.campus { padding-bottom: calc(48rpx + var(--ny-dock, 0px) + env(safe-area-inset-bottom)); color: var(--ny-ink); }
.filter-scroll { width: 100%; border-bottom: 1rpx solid var(--ny-line); background: var(--ny-surface); white-space: nowrap; }
.filter-row { position: relative; display: flex; margin: 0 16rpx; }
.filter-item { flex: 1 0 44px; display: flex; align-items: center; justify-content: center; min-height: 46px; margin: 0; padding: 0; background: transparent; color: var(--ny-ink-secondary); font-size: 15px; font-weight: 400; }
.filter-item.selected { color: var(--ny-purple); font-weight: 650; }
.filter-indicator { position: absolute; bottom: 0; left: 0; pointer-events: none; }
.filter-line { margin: auto; width: 22px; height: 3px; border-radius: 2px; background: var(--ny-purple); }
.slide { transition: transform var(--ny-motion-slide, 165ms) var(--ny-motion-ease, ease-out); }
@media (prefers-reduced-motion: reduce) { .slide { transition: none; } }
.feed-heading, .feed-actions, .refresh, .write-entry { display: flex; align-items: center; }
.feed-heading { justify-content: space-between; flex-wrap: wrap; gap: 4px 6px; padding: 8px var(--ny-page-gutter); }
.feed-title { font-size: 17px; font-weight: 650; }
.runtime-note { display: block; color: var(--ny-ink-secondary); font-size: 12px; }
.feed-actions { margin-left: auto; flex-shrink: 0; gap: 10px; }
.refresh, .write-entry { justify-content: center; gap: 4px; min-height: 44px; margin: 0; padding: 0; background: transparent; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.4; }
.write-entry { padding: 0 12px; border-radius: 24px; background: var(--ny-magenta-tint); color: var(--ny-magenta); font-size: 14px; }
.feed-notice { margin: 0 36rpx 16rpx; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 24rpx; }
.refresh-error { display: flex; align-items: center; justify-content: space-between; gap: 20rpx; padding: 4px var(--ny-page-gutter); background: var(--ny-surface-tint); color: var(--ny-ink-secondary); font-size: 23rpx; }
.page-status { padding: 30rpx 36rpx; color: var(--ny-ink-tertiary); font-size: 22rpx; text-align: center; }
.retry-button { min-height: 44px; background: transparent; color: var(--ny-purple); font-size: 14px; }
.reset-button { margin-top: 16rpx; }
</style>
