<script setup lang="ts">
import type { TrashedPostSummary } from '../../repositories/community/contract'
import { onHide, onPullDownRefresh, onReachBottom, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, reactive, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { clientRequestId } from '../../repositories/community/contract'
import { useCommunityStore } from '../../stores/community'
import { createQueryPageState, uniqueById } from '../../utils/pagination'

const community = useCommunityStore()
const state = reactive(createQueryPageState<TrashedPostSummary>())
const busyId = ref('')
const notice = ref('')
const checkedAt = ref(Date.now())
const accountUnavailable = computed(() => ['absent', 'deleting'].includes(community.accountState))
let active = false
let mutation = 0

function clear() {
  Object.assign(state, createQueryPageState<TrashedPostSummary>(), { revision: state.revision + 1 })
  busyId.value = ''
  notice.value = ''
  mutation++
}
function current(revision: number, identity: number) {
  return active && revision === state.revision && identity === community.accountRevision && community.accountState === 'active'
}
function message(error: unknown) {
  community.handleAccountError(error)
  return error instanceof Error ? error.message : '暂时无法读取回收内容，请重试。'
}
async function refresh() {
  if (!active || !community.postTrashEnabled)
    return
  const revision = ++state.revision
  state.loading = true
  state.loadingMore = false
  state.error = ''
  state.loadMoreError = ''
  try {
    await community.initialize()
    const identity = community.accountRevision
    const result = await community.loadMyTrashedPosts()
    if (!current(revision, identity))
      return
    state.items = uniqueById([], result.items)
    state.hasMore = result.hasMore
    state.nextCursor = result.cursor
  }
  catch (error) {
    if (active && revision === state.revision) {
      state.items = []
      state.error = message(error)
    }
  }
  finally {
    if (revision === state.revision)
      state.loading = false
  }
}
async function more() {
  if (!active || state.loading || state.loadingMore || !state.nextCursor || busyId.value)
    return
  const revision = state.revision
  const identity = community.accountRevision
  const cursor = state.nextCursor
  state.loadingMore = true
  state.loadMoreError = ''
  try {
    const result = await community.loadMyTrashedPosts({ cursor })
    if (!current(revision, identity) || state.nextCursor !== cursor)
      return
    state.items = uniqueById(state.items, result.items)
    state.hasMore = result.hasMore
    state.nextCursor = result.cursor
  }
  catch (error) {
    if (current(revision, identity)) {
      state.loadMoreError = message(error)
      if ((error as { code?: string })?.code === 'CONFLICT') {
        state.items = []
        state.hasMore = false
        state.nextCursor = undefined
        state.error = '回收内容已变化，请刷新后重试。'
      }
    }
  }
  finally {
    if (revision === state.revision)
      state.loadingMore = false
  }
}
function confirm(title: string, content: string, confirmText: string) {
  return new Promise<boolean>(resolve => uni.showModal({ title, content, confirmText, success: result => resolve(result.confirm), fail: () => resolve(false) }))
}
function restorable(item: TrashedPostSummary) {
  return item.canRestore && Date.parse(item.restoreUntil) > checkedAt.value
}
function blockedMessage(item: TrashedPostSummary) {
  return item.blockedReason === 'moderated' ? '当前处置状态不允许恢复' : '已过恢复期限，可永久删除'
}
function checkRestore(item: TrashedPostSummary) {
  checkedAt.value = Date.now()
  if (restorable(item))
    return true
  notice.value = blockedMessage(item)
  return false
}
async function perform(item: TrashedPostSummary, action: 'restore' | 'delete') {
  if (!active || busyId.value || community.submitting || community.ownDataBusy || community.accountState !== 'active')
    return
  if (action === 'restore' && !checkRestore(item))
    return
  const revision = state.revision
  const identity = community.accountRevision
  const operation = ++mutation
  const { id, lifecycleRevision } = item
  busyId.value = id
  const agreed = await confirm(action === 'restore' ? '恢复这条帖子？' : '永久删除这条帖子？', action === 'restore' ? '恢复前会重新检查内容，恢复后按原发布时间展示。' : '正文和关联评论将删除，之后无法恢复。', action === 'restore' ? '恢复' : '永久删除')
  if (!agreed || !current(revision, identity) || operation !== mutation) {
    if (operation === mutation)
      busyId.value = ''
    return
  }
  try {
    if (action === 'restore') {
      if (!checkRestore(item))
        return
      await community.changePostLifecycle({ postId: id, action: 'restore', expectedRevision: lifecycleRevision, clientRequestId: clientRequestId() })
    }
    else {
      await community.deletePost(id, { source: 'trash', lifecycleRevision })
    }
    if (!current(revision, identity) || operation !== mutation)
      return
    state.items = state.items.filter(row => row.id !== id)
    notice.value = action === 'restore' ? '帖子已恢复。' : '帖子已永久删除。'
    await refresh()
  }
  catch (error) {
    if (current(revision, identity) && operation === mutation) {
      const code = (error as { code?: string })?.code
      if (code === 'DELETION_IN_PROGRESS')
        state.items = state.items.filter(row => row.id !== id)
      notice.value = message(error)
      if (code === 'CONFLICT' || code === 'NOT_FOUND')
        await refresh()
    }
  }
  finally {
    if (operation === mutation)
      busyId.value = ''
  }
}
function date(value: string, withTime = false) {
  const d = new Date(value)
  const day = `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
  if (!withTime)
    return day
  const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
  return `${day} ${time}`
}
function goAccount() {
  uni.navigateTo({ url: '/pages/profile/data' })
}
function hide() {
  active = false
  clear()
}
watch(() => state.items, (items, _, onCleanup) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  function updateDeadline() {
    const now = Date.now()
    checkedAt.value = now
    let next = Infinity
    for (const item of items) {
      const until = Date.parse(item.restoreUntil)
      if (item.canRestore && until > now && until < next)
        next = until
    }
    if (Number.isFinite(next))
      timer = setTimeout(updateDeadline, Math.min(next - now, 2_147_483_647))
  }
  updateDeadline()
  onCleanup(() => clearTimeout(timer))
}, { flush: 'sync' })
watch(() => community.accountRevision, clear, { flush: 'sync' })
onShow(() => {
  active = true
  void refresh()
})
onHide(hide)
onUnload(hide)
onReachBottom(() => void more())
onPullDownRefresh(async () => {
  try {
    await refresh()
  }
  finally {
    uni.stopPullDownRefresh()
  }
})
</script>

<template>
  <view class="recycle-page">
    <CampusState v-if="accountUnavailable" :title="community.accountState === 'deleting' ? '正在清理你的社区数据' : '社区尚未开通'" description="先到数据页面查看当前状态。">
      <button class="ny-button-secondary" @click="goAccount">
        查看我的社区数据
      </button>
    </CampusState>
    <CampusState v-else-if="!community.postTrashEnabled" title="回收站暂未开放" />
    <template v-else>
      <view v-if="notice" class="notice">
        <text>{{ notice }}</text>
      </view>
      <CampusState v-if="state.loading && !state.items.length" title="正在整理回收内容" tone="loading" />
      <CampusState v-else-if="state.error" title="回收内容暂未加载" :description="state.error" tone="error">
        <button class="ny-button-secondary" @click="refresh">
          重新加载
        </button>
      </CampusState>
      <view v-else-if="state.items.length" class="recycle-list">
        <view v-for="item in state.items" :key="item.id" class="recycle-item">
          <text class="meta">回收于 {{ date(item.trashedAt) }} · 原发布 {{ date(item.createdAt) }}</text>
          <text class="body">{{ item.content }}</text>
          <text class="availability">{{ restorable(item) ? `可恢复至 ${date(item.restoreUntil, true)}` : blockedMessage(item) }}</text>
          <view class="actions">
            <button class="ny-link" :disabled="!!busyId || community.submitting || !restorable(item)" @click="perform(item, 'restore')">
              恢复
            </button>
            <button class="ny-link delete" :disabled="!!busyId || community.submitting" @click="perform(item, 'delete')">
              永久删除
            </button>
          </view>
        </view>
      </view>
      <CampusState v-else-if="!state.loading" title="回收站是空的" description="移入回收的帖子会出现在这里，归档内容仍在历史浏览中。" />
      <view v-if="state.hasMore || state.items.length" class="page-status">
        <text v-if="state.loadingMore">正在加载更多…</text>
        <button v-else-if="state.loadMoreError" class="ny-link" @click="more">
          加载失败 · 点击重试
        </button>
        <button v-else-if="state.hasMore" class="ny-link" @click="more">
          查看更多回收内容
        </button>
        <text v-else>已看到全部回收内容</text>
      </view>
    </template>
  </view>
</template>

<style scoped>
.recycle-page { min-height: 100vh; background: var(--ny-paper); color: var(--ny-ink); }
.notice { margin: 12rpx 36rpx 24rpx; color: var(--ny-purple); font-size: 25rpx; }
.recycle-list { background: var(--ny-surface); }
.recycle-item { padding: 30rpx 36rpx; border-bottom: 1rpx solid var(--ny-line); }
.meta, .availability { display: block; color: var(--ny-ink-tertiary); font-size: 23rpx; line-height: 1.6; }
.body { display: block; margin: 20rpx 0; color: var(--ny-ink); font-size: 29rpx; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
.actions { display: flex; justify-content: flex-end; gap: 32rpx; margin-top: 20rpx; }
.delete { color: var(--ny-danger); }
.page-status { padding: 28rpx 36rpx 40rpx; color: var(--ny-ink-tertiary); font-size: 23rpx; text-align: center; }
</style>
