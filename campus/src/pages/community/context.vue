<script setup lang="ts">
import type { CampusContext } from '../../types/community'
import { onHide, onLoad, onPullDownRefresh, onReachBottom, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, ref } from 'vue'
import CampusState from '../../components/CampusState.vue'
import CommunityPost from '../../components/CommunityPost.vue'
import { useCommunityStore } from '../../stores/community'
import { contextFromRoute, navigateToContextPublisher } from '../../utils/campus-context'
import { useCommunityFeedPage } from '../../utils/community-feed-page'

const store = useCommunityStore()
const context = ref<CampusContext>()
const loadError = ref('')
const view = ref<'latest' | 'history'>('latest')
const feed = useCommunityFeedPage(store, () => ({ context: context.value, view: view.value }))
const queryState = computed(() => store.feedV2Enabled ? feed.state : context.value ? store.getPostQuery({ context: context.value }) : undefined)
const posts = computed(() => queryState.value?.items ?? [])
const pinned = computed(() => store.feedV2Enabled ? feed.state.pinned : [])
const hasPosts = computed(() => posts.value.length + pinned.value.length > 0)
const error = computed(() => store.feedV2Enabled ? feed.state.error : loadError.value)

async function loadContext() {
  if (!context.value)
    return
  if (store.feedV2Enabled)
    return feed.refresh()
  loadError.value = ''
  try {
    await store.loadContext(context.value)
  }
  catch (error) {
    loadError.value = error instanceof Error ? error.message : '课程讨论加载失败，请稍后重试。'
  }
}

onLoad(async (query) => {
  context.value = contextFromRoute(query)
  uni.setNavigationBarTitle({ title: context.value?.title || '相关讨论' })
  if (!store.feedV2Enabled)
    await loadContext()
})
function loadMore() {
  if (store.feedV2Enabled)
    return feed.loadMore()
  if (context.value)
    return store.loadMore({ context: context.value }).catch(() => undefined)
}
onReachBottom(loadMore)
onShow(() => {
  if (context.value)
    return feed.show()
})
onHide(feed.hide)
onUnload(feed.dispose)
onPullDownRefresh(async () => {
  try {
    await loadContext()
  }
  finally {
    uni.stopPullDownRefresh()
  }
})

function switchView() {
  view.value = view.value === 'latest' ? 'history' : 'latest'
  void loadContext()
}

function askClassmates() {
  if (context.value)
    navigateToContextPublisher(context.value, store)
}

function openCampus() {
  uni.switchTab({ url: '/pages/campus' })
}
</script>

<template>
  <view class="context-page">
    <CampusState v-if="!context" title="还没有找到这个讨论" description="关联信息缺失或无效，请从校园页重新打开。" icon="message">
      <button class="ny-button" @click="openCampus">
        回到校园
      </button>
    </CampusState>
    <template v-else>
      <view class="conversation-invite">
        <text class="invite-title">{{ context.type === 'course' ? '课程讨论' : '校园讨论' }}</text>
        <button class="ny-button ask-button" @click="askClassmates">
          问问同学
        </button>
      </view>
      <view class="feed-heading">
        <text>{{ view === 'history' ? '历史讨论' : '最新讨论' }}</text>
        <button v-if="store.feedV2Enabled" class="retry-button" @click="switchView">
          {{ view === 'latest' ? '查看历史' : '返回最新' }}
        </button>
        <text v-else-if="posts.length" class="feed-count">已加载 {{ posts.length }} 条</text>
      </view>
      <button v-if="store.feedV2Enabled && (feed.state.hasNew || feed.state.restart)" class="feed-notice" @click="loadContext">
        {{ feed.state.restart ? '讨论列表需要刷新 · 点击继续' : '有新动态 · 点击刷新' }}
      </button>
      <CampusState v-if="error && !hasPosts" tone="error" title="讨论暂时加载失败" :description="error">
        <button class="ny-button-secondary" @click="loadContext">
          重新加载
        </button>
      </CampusState>
      <button v-else-if="error" class="feed-notice" @click="loadContext">
        更新失败，已保留内容 · 点击重试
      </button>
      <CampusState v-else-if="queryState?.loading && !hasPosts" tone="loading" title="正在加载同学们的讨论" />
      <view v-if="pinned.length" class="feed pinned-feed">
        <text class="pinned-title">置顶</text>
        <CommunityPost v-for="post in pinned" :key="post.id" :post="post" />
      </view>
      <view v-if="posts.length" class="feed">
        <CommunityPost v-for="post in posts" :key="post.id" :post="post" />
      </view>
      <CampusState v-else-if="!error && !queryState?.loading && !hasPosts && !queryState?.nextCursor" :title="view === 'history' ? '暂无历史讨论' : '还没有人开启讨论'" :description="view === 'history' ? '归档的讨论会显示在这里。' : '遇到难题，或有一点新发现，就来与同学分享。'" icon="message">
        <button v-if="view === 'latest'" class="ny-button-secondary" @click="askClassmates">
          发起第一个话题
        </button>
      </CampusState>
      <view v-if="hasPosts || queryState?.nextCursor" class="page-status">
        <text v-if="queryState?.loadingMore">正在加载更多…</text>
        <button v-else-if="queryState?.loadMoreError && !feed.state.restart" class="retry-button" @click="loadMore">
          加载更多失败 · 点击重试
        </button>
        <button v-else-if="queryState?.nextCursor && !posts.length && !feed.state.restart" class="retry-button" @click="loadMore">
          继续查找更多讨论
        </button>
        <text v-else-if="queryState && !queryState.hasMore">已看完</text>
      </view>
    </template>
  </view>
</template>

<style scoped>
.context-page { min-height: 100vh; padding-bottom: 60rpx; background: var(--ny-paper); color: var(--ny-ink); }
.conversation-invite { display: flex; align-items: center; justify-content: space-between; gap: 24rpx; padding: 24rpx 36rpx 32rpx; border-bottom: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.invite-title { font-size: 17px; font-weight: 650; }
.ask-button { flex-shrink: 0; margin: 0; padding: 0 30rpx; }
.feed-heading { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; min-height: 90rpx; padding: 0 36rpx; color: var(--ny-ink-secondary); font-size: 25rpx; }
.feed-count { color: var(--ny-ink-tertiary); font-size: 22rpx; }
.feed { background: var(--ny-surface); }
.pinned-feed { margin-bottom: 20rpx; border-bottom: 1rpx solid var(--ny-line); }
.pinned-title { display: block; padding: 18rpx 36rpx 0; color: var(--ny-purple); font-size: 22rpx; }
.feed-notice { margin: 0 36rpx 16rpx; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 24rpx; }
.page-status { padding: 30rpx 36rpx; color: var(--ny-ink-tertiary); font-size: 22rpx; text-align: center; }
.retry-button { min-height: 88rpx; background: transparent; color: var(--ny-purple); font-size: 24rpx; }
</style>
