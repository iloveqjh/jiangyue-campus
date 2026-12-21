<script setup lang="ts">
import type { CommunityReport } from '../../types/community'
import { onHide, onReachBottom, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { CommunityApiError } from '../../repositories/community/contract'
import { clearReportDraft, readReportDraft, reportDraftPrefix, saveReportDraft, showReportTextIssue } from '../../repositories/community/report-draft'
import { useCommunityStore } from '../../stores/community'

const store = useCommunityStore()
const pageVisible = ref(false)
let pageRevision = 0
const loading = ref(false)
const loadingMore = ref(false)
const error = ref('')
const loadMoreError = ref('')
const noteDrafts = ref<{ key: string, text: string }[]>([])
const showDrafts = ref(false)
const reasonLabels = { spam: '垃圾广告', abuse: '攻击或骚扰', privacy: '隐私泄露', other: '其他问题' }
const resolutionLabels = { dismissed: '举报已驳回', content_hidden: '内容已隐藏', already_hidden: '内容已处于隐藏状态', content_unavailable: '原内容已不可用' }
const openReports = computed(() => store.reports)
const allHandled = computed(() => !openReports.value.length && !store.reportsHasMore)

async function load() {
  loading.value = true
  error.value = ''
  try {
    await store.loadReports()
  }
  catch (cause) { error.value = cause instanceof Error ? cause.message : '举报队列加载失败。' }
  finally { loading.value = false }
}
const notePrefix = computed(() => `${reportDraftPrefix(store.backendMode, store.backendEnvironment, store.currentUser.id)}note:`)
function refreshDrafts() {
  noteDrafts.value = []
  if (store.currentUser.role !== 'admin' || store.accountState !== 'active')
    return
  try {
    const keys = uni.getStorageInfoSync().keys.filter(key => key.startsWith(notePrefix.value))
    noteDrafts.value = keys.map(key => ({ key, text: readReportDraft(key) })).filter(draft => draft.text)
  }
  catch { /* The device could not list local drafts. */ }
}
watch(() => store.accountRevision, () => {
  showDrafts.value = false
  noteDrafts.value = []
}, { flush: 'sync' })
function leave() {
  pageVisible.value = false
  pageRevision++
}
onHide(leave)
onUnload(leave)
onShow(async () => {
  pageVisible.value = true
  await load()
  refreshDrafts()
})

function removeDraft(draft: { key: string, text: string }) {
  clearReportDraft(draft.key, draft.text)
  refreshDrafts()
}

async function loadMore() {
  if (!store.reportsHasMore || loading.value || loadingMore.value)
    return
  loadingMore.value = true
  loadMoreError.value = ''
  try {
    await store.loadMoreReports()
  }
  catch (cause) {
    loadMoreError.value = cause instanceof Error ? cause.message : '更多举报加载失败。'
  }
  finally {
    loadingMore.value = false
  }
}

onReachBottom(() => {
  void loadMore()
})

function resolve(report: CommunityReport, action: 'dismiss' | 'hide') {
  const destructive = action === 'hide'
  const revision = store.accountRevision
  const page = pageRevision
  const isCurrent = () => pageVisible.value && page === pageRevision && revision === store.accountRevision
    && store.accountState === 'active' && store.currentUser.role === 'admin'
  if (!isCurrent())
    return
  const key = `${notePrefix.value}${report.id}`
  uni.showModal({
    title: destructive ? '隐藏被举报内容？' : '确认无需处置？',
    content: readReportDraft(key),
    editable: true,
    placeholderText: '管理员备注（选填，最多 300 字）',
    success: async (result) => {
      if (!result.confirm || !isCurrent())
        return
      const adminNote = result.content?.slice(0, 300).trim() ?? ''
      const saved = saveReportDraft(key, adminNote)
      try {
        const resolved = await store.resolveReport(report.id, action, adminNote)
        if (revision !== store.accountRevision)
          return
        const title = resolved.target.visibility === 'active' && resolved.resolution !== 'dismissed'
          ? '内容当前仍可见'
          : resolved.resolution ? resolutionLabels[resolved.resolution] : '举报已处理'
        if (resolved.textIssue) {
          if (isCurrent())
            await showReportTextIssue(resolved.textIssue, title, adminNote, saved, isCurrent)
          return
        }
        clearReportDraft(key, adminNote)
        if (isCurrent())
          uni.showToast({ title, icon: 'none' })
      }
      catch (cause) {
        if (!isCurrent())
          return
        if (cause instanceof CommunityApiError && cause.code === 'CONFLICT') {
          uni.showToast({ title: destructive ? '处置冲突，本次隐藏未执行' : '处置冲突，本次驳回未执行', icon: 'none' })
          await load()
        }
        else {
          uni.showToast({ title: cause instanceof Error ? cause.message : '处理失败', icon: 'none' })
        }
      }
      finally {
        if (isCurrent())
          refreshDrafts()
      }
    },
  })
}
</script>

<template>
  <view class="page">
    <view class="queue-heading">
      <text>待处理举报</text><text class="queue-count">{{ openReports.length }} 条已加载</text>
    </view>
    <view v-if="noteDrafts.length" class="report">
      <button class="ny-button-secondary" @click="showDrafts = !showDrafts">
        {{ showDrafts ? '收起本机备注草稿' : `本机备注草稿（${noteDrafts.length}）` }}
      </button>
      <view v-for="draft in showDrafts ? noteDrafts : []" :key="draft.key" class="report-detail">
        <text class="detail" selectable>{{ draft.text }}</text>
        <button class="retry-button" @click="removeDraft(draft)">
          删除本机草稿
        </button>
      </view>
    </view>
    <CampusState v-if="loading && !openReports.length" tone="loading" title="正在加载举报队列" />
    <CampusState v-else-if="error" tone="error" title="暂时无法加载举报" :description="error">
      <button class="ny-button" @click="load">
        重新加载
      </button>
    </CampusState>
    <CampusState v-else-if="allHandled" title="暂无待处理举报" icon="check" />
    <CampusState v-else-if="!openReports.length" title="本页举报已处理，仍有待处理举报" description="请继续加载下一页，确认剩余举报。" />
    <view v-else class="list">
      <view v-for="report in openReports" :key="report.id" class="report">
        <view class="meta">
          <text class="reason">{{ reasonLabels[report.reason] }}</text><text>{{ report.targetType === 'post' ? '帖子' : '评论' }} · {{ report.target.visibility === 'active' ? '当前可见' : '当前不可见' }}</text>
        </view>
        <view class="report-content">
          <text class="content-caption">被举报的内容</text><text class="preview">{{ report.target.preview }}</text>
        </view>
        <view v-if="report.detail" class="report-detail">
          <text class="content-caption">举报说明</text><text class="detail">{{ report.detail }}</text>
        </view>
        <view class="actions">
          <button class="ny-button-secondary action-button" :disabled="store.submitting" @click="resolve(report, 'dismiss')">
            无需处置
          </button>
          <button class="action-button danger" :disabled="store.submitting" @click="resolve(report, 'hide')">
            隐藏内容并完成
          </button>
        </view>
      </view>
    </view>
    <view v-if="!loading && !error && !allHandled" class="page-status">
      <text v-if="loadingMore">正在加载更多…</text>
      <button v-else-if="loadMoreError" class="retry-button" @click="loadMore">
        加载更多失败 · 点击重试
      </button>
      <button v-else-if="store.reportsHasMore" class="retry-button" @click="loadMore">
        加载更多举报
      </button>
      <text v-else>已加载全部待处理举报</text>
    </view>
  </view>
</template>

<style scoped>
.page { box-sizing: border-box; min-height: 100vh; padding-bottom: calc(36rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.queue-heading { display: flex; align-items: center; justify-content: space-between; min-height: 94rpx; padding: 0 36rpx; font-size: 26rpx; font-weight: 600; }
.queue-count { color: var(--ny-ink-tertiary); font-size: 23rpx; font-weight: 400; }
.report { padding: 30rpx 36rpx; border-bottom: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.report + .report { margin-top: 16rpx; }
.meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12rpx 20rpx; color: var(--ny-ink-tertiary); font-size: 23rpx; }
.reason { color: var(--ny-danger); font-size: 27rpx; font-weight: 650; }
.report-content { margin-top: 24rpx; padding: 20rpx 24rpx; border-left: 3rpx solid var(--ny-line); background: var(--ny-paper); }
.content-caption { display: block; color: var(--ny-ink-tertiary); font-size: 22rpx; }
.preview { display: block; margin-top: 10rpx; font-size: 29rpx; line-height: 1.75; overflow-wrap: anywhere; }
.report-detail { margin-top: 22rpx; }
.detail { display: block; margin-top: 10rpx; color: var(--ny-ink-secondary); font-size: 26rpx; line-height: 1.7; overflow-wrap: anywhere; }
.actions { display: flex; gap: 16rpx; margin-top: 28rpx; }
.action-button { display: flex; flex: 1; align-items: center; justify-content: center; min-height: 88rpx; margin: 0; padding: 0 20rpx; border-radius: 14rpx; font-size: 25rpx; line-height: 1.4; }
.danger { background: var(--ny-danger); color: #fff; }
@media (prefers-color-scheme: dark) { .danger { color: var(--ny-paper); } }
.page-status { padding: 30rpx 36rpx; color: var(--ny-ink-tertiary); font-size: 22rpx; text-align: center; }
.retry-button { min-height: 88rpx; background: transparent; color: var(--ny-purple); font-size: 24rpx; }
@media (prefers-color-scheme: dark) { .danger { color: #241332; } }
</style>
