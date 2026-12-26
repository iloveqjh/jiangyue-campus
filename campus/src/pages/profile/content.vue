<script setup lang="ts">
import { onHide, onLoad, onReachBottom, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import CommunityPost from '../../components/CommunityPost.vue'
import { useCommunityStore } from '../../stores/community'

const store = useCommunityStore()
const kind = ref<'posts' | 'favorites'>('posts')
const posts = computed(() => kind.value === 'posts')
const label = computed(() => posts.value ? '我的发布' : '我的收藏')
const ownPosts = { mine: true } as const
const query = computed(() => posts.value ? store.getPostQuery(ownPosts) : store.favorites)
const visiblePosts = computed(() => query.value.items)
const profileIssue = computed(() => store.ownDataError || store.storageIssue)
const confirmed = ref(false)
const verifying = ref(true)
let visit = 0

onLoad((params) => {
  kind.value = params?.kind === 'favorites' ? 'favorites' : 'posts'
  uni.setNavigationBarTitle?.({ title: label.value })
})

async function loadCollection() {
  if (posts.value)
    await store.load(ownPosts)
  else
    await store.loadFavorites(true)
}

async function refresh() {
  const current = ++visit
  verifying.value = true
  confirmed.value = false
  try {
    const status = await store.refreshOwnDataStatus()
    if (current !== visit || status?.status !== 'active')
      return
    confirmed.value = true
    await loadCollection()
  }
  catch { /* The store exposes the retryable error. */ }
  finally {
    if (current === visit)
      verifying.value = false
  }
}
function invalidate() {
  visit++
  confirmed.value = false
  verifying.value = false
}
onShow(refresh)
onHide(invalidate)
onUnload(invalidate)
watch(() => store.accountRevision, invalidate, { flush: 'sync' })

function loadMore() {
  if (!confirmed.value || verifying.value || store.ownDataBusy || query.value.loading || query.value.error)
    return
  if (posts.value)
    void store.loadMore(ownPosts).catch(() => undefined)
  else
    void store.loadMoreFavorites().catch(() => undefined)
}
onReachBottom(() => {
  if (posts.value || !store.favorites.loadMoreError)
    loadMore()
})

function openStart() {
  uni.switchTab({ url: posts.value ? '/pages/publish' : '/pages/campus' })
}
function openData() {
  uni.navigateTo({ url: '/pages/profile/data' })
}
</script>

<template>
  <view class="collection">
    <CampusState v-if="verifying || store.ownDataBusy || (confirmed && query.loading)" title="正在读取" tone="loading" />
    <CampusState v-else-if="profileIssue || (confirmed && query.error)" title="内容加载失败" :description="profileIssue || query.error" tone="error">
      <button class="ny-button-secondary" @click="refresh">
        重新加载
      </button>
    </CampusState>
    <CampusState v-else-if="!confirmed" title="个人内容暂不可用">
      <button v-if="store.accountState === 'active'" class="ny-button-secondary" @click="refresh">
        重新加载
      </button>
      <button v-else class="ny-button-secondary" @click="openData">
        查看我的社区数据
      </button>
    </CampusState>
    <template v-else>
      <view v-if="posts && visiblePosts.length && store.backendMode === 'local'" class="local-note">
        仅保存在本机，同学看不到这些帖子
      </view>
      <view v-if="visiblePosts.length" class="post-list">
        <CommunityPost v-for="post in visiblePosts" :key="post.id" :post="post" />
      </view>
      <CampusState v-else-if="!posts && store.favorites.hasMore" title="这页收藏暂不可访问" icon="star" />
      <CampusState v-else :title="posts ? '还没有发布' : store.favorites.unavailableCount ? '收藏内容已不可访问' : '还没有收藏'" :description="!posts && store.favorites.unavailableCount ? '原帖可能已删除或隐藏。' : undefined" :icon="posts ? 'edit' : 'star'">
        <button class="ny-button-secondary" @click="openStart">
          {{ posts ? '去发布' : '去校园看看' }}
        </button>
      </CampusState>
      <view v-if="!posts && visiblePosts.length && store.favorites.unavailableCount" class="page-status">
        {{ store.favorites.unavailableCount }} 条收藏已不可访问
      </view>
      <view v-if="!posts && store.favorites.hasMore" class="page-status">
        <button class="ny-link" :disabled="store.favorites.loadingMore" @click="loadMore">
          {{ store.favorites.loadingMore ? '正在读取收藏…' : store.favorites.loadMoreError ? '重新加载更多收藏' : '加载更多收藏' }}
        </button>
      </view>
      <view v-if="posts && visiblePosts.length" class="page-status">
        <text v-if="query.loadingMore">正在加载更多…</text>
        <button v-else-if="query.loadMoreError" class="ny-link" @click="loadMore">
          加载更多失败，点击重试
        </button>
      </view>
    </template>
  </view>
</template>

<style scoped>
.collection { min-height: 100vh; box-sizing: border-box; padding-top: 12px; background: var(--ny-paper); color: var(--ny-ink); }
.local-note { padding: 0 var(--ny-page-gutter) 16rpx; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.5; }
.page-status { padding: 28rpx 34rpx; color: var(--ny-ink-secondary); font-size: 24rpx; text-align: center; }
</style>
