<script setup lang="ts">
import type { MyTaskRole } from '../../types/community'
import { onReachBottom, onShow } from '@dcloudio/uni-app'
import { computed, ref } from 'vue'
import CampusState from '../../components/CampusState.vue'
import CommunityPost from '../../components/CommunityPost.vue'
import { useCommunityStore } from '../../stores/community'
import { useTasksStore } from '../../stores/tasks'
import { reducedMotion } from '../../utils/motion'

const community = useCommunityStore()
const tasks = useTasksStore()
const active = ref<MyTaskRole>('published')
const tabs: { value: MyTaskRole, label: string }[] = [
  { value: 'published', label: '我发布的' },
  { value: 'applied', label: '我申请的' },
  { value: 'accepted', label: '我接下的' },
]
const state = computed(() => tasks.getMine(active.value))
async function refresh() {
  try {
    await tasks.loadMine(active.value)
  }
  catch { /* Render the query error. */ }
}
async function select(role: MyTaskRole) {
  if (active.value === role)
    return
  active.value = role
  await refresh()
}
function more() {
  void tasks.loadMoreMine(active.value).catch(() => undefined)
}
function goCampus() {
  if (active.value === 'published')
    community.openChannelPublisher('task')
  else
    community.openCampusChannel('task')
}
function goAccount() {
  uni.navigateTo({ url: '/pages/profile/data' })
}
onShow(refresh)
onReachBottom(more)
</script>

<template>
  <view class="my-tasks">
    <view class="task-tabs" :class="[active, { motion: !reducedMotion }]">
      <button v-for="tab in tabs" :key="tab.value" class="task-tab" :class="{ active: active === tab.value }" :aria-pressed="active === tab.value" @click="select(tab.value)">
        {{ tab.label }}
      </button>
    </view>
    <CampusState v-if="community.accountState === 'absent' || community.accountState === 'deleting'" :title="community.accountState === 'deleting' ? '正在清理你的社区数据' : '先开通校园社区'" description="任务协作使用校园社区账号，按你的选择开通或继续处理已有数据。">
      <button class="ny-button-secondary" @click="goAccount">
        {{ community.accountState === 'deleting' ? '继续处理我的数据' : '查看并开通社区' }}
      </button>
    </CampusState>
    <CampusState v-else-if="state.loading" tone="loading" title="正在整理任务" />
    <CampusState v-else-if="state.error" tone="error" title="任务暂未加载" :description="state.error">
      <button class="ny-button-secondary" @click="refresh">
        重新加载
      </button>
    </CampusState>
    <template v-else>
      <view v-if="state.items.length" class="task-list">
        <CommunityPost v-for="post in state.items" :key="post.id" :post="post" />
      </view>
      <CampusState v-else-if="!state.hasMore" :title="active === 'published' ? '还没有发布任务' : active === 'applied' ? '还没有申请记录' : '还没有接下任务'" :description="active === 'published' ? '需要同学帮忙时，发布一项任务。' : '到校园的任务里看看，找到自己方便帮忙的事。'" icon="message">
        <button class="ny-button-secondary" @click="goCampus">
          {{ active === 'published' ? '发布任务' : '去任务频道' }}
        </button>
      </CampusState>
      <view v-if="state.hasMore || state.items.length" class="page-status">
        <text v-if="state.loadingMore">正在加载更多…</text>
        <button v-else-if="state.loadMoreError" class="ny-link" @click="more">
          加载失败 · 点击重试
        </button>
        <button v-else-if="state.hasMore" class="ny-link" @click="more">
          查看更早的任务
        </button>
        <text v-else>已看到全部任务</text>
      </view>
    </template>
  </view>
</template>

<style scoped>
.my-tasks { min-height: 100vh; background: var(--ny-paper); color: var(--ny-ink); }
.task-tabs { display: flex; position: relative; gap: 30rpx; padding: 0 36rpx; border-bottom: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.task-tabs::after { content: ""; position: absolute; bottom: 0; left: 36rpx; width: calc(33.33333% - 44rpx); height: 4rpx; border-radius: 4rpx; background: var(--ny-purple); pointer-events: none; }
.task-tabs.motion::after { transition: transform var(--ny-motion-slide) var(--ny-motion-ease); }
.task-tabs.applied::after { transform: translateX(calc(100% + 30rpx)); }
.task-tabs.accepted::after { transform: translateX(calc(200% + 60rpx)); }
.task-tab { flex: 1; min-height: 46px; display: flex; align-items: center; justify-content: center; margin: 0; padding: 0; border-bottom: 4rpx solid transparent; border-radius: 0; background: transparent; color: var(--ny-ink-secondary); font-size: 14px; }
.task-tab.active { color: var(--ny-purple); font-weight: 600; }
.task-list { margin-top: 18rpx; background: var(--ny-surface); }
.page-status { padding: 26rpx 36rpx 40rpx; color: var(--ny-ink-tertiary); font-size: 23rpx; text-align: center; }
</style>
