<script setup lang="ts">
import type { ShopReport, ShopReview } from '../../repositories/shops'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { ref, watch } from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import { shopDetailUrl, shopMutationRequest, shopPreviewActorEvent, shopPreviewEnabled, shopRepository } from '../../repositories/shops'
import { useCommunityStore } from '../../stores/community'
import { reducedMotion } from '../../utils/motion'
import { useShopInbox } from './inbox'
import { readPendingPhoto } from './preview-photos'
import ShopDirectoryManager from './ShopDirectoryManager.vue'
import ShopPreviewActor from './ShopPreviewActor.vue'

const labels: Record<string, string> = { dismiss: '已驳回', hide: '已隐藏', restore: '已恢复', approve: '已通过' }
const photoSelection = ref<{ reviewId: string, urls: string[] }>()
const busy = ref(false)
const notice = ref('')
const actionError = ref('')
const mutation = shopMutationRequest()
const { reviews: pending, reports, loading, error, ready, keepDraft, moreError, hasMore, reload, loadMore, clear } = useShopInbox(shopPreviewEnabled ? shopRepository.listPending : undefined, shopRepository.listReports)
let visible = false
let revision = 0
let identity = 0
function refresh() {
  revision++
  photoSelection.value = undefined
  return reload()
}
function reset() {
  ++identity
  ++revision
  clear(true)
  photoSelection.value = undefined
  busy.value = false
  notice.value = ''
  actionError.value = ''
  mutation.clear()
  if (visible)
    void refresh()
}
if (!shopPreviewEnabled) {
  const community = useCommunityStore()
  watch(() => community.accountRevision, reset, { flush: 'sync' })
}
onLoad(() => {
  if (shopPreviewEnabled)
    uni.$on(shopPreviewActorEvent, reset)
})
onShow(() => {
  visible = true
  void refresh()
})
function leave() {
  visible = false
  ++revision
  clear()
  photoSelection.value = undefined
}
onHide(leave)
onUnload(() => {
  leave()
  ++identity
  if (shopPreviewEnabled)
    uni.$off(shopPreviewActorEvent, reset)
})
async function inspectPhotos(review: ShopReview) {
  const viewer = identity
  const seq = ++revision
  actionError.value = ''
  photoSelection.value = undefined
  try {
    const urls = await Promise.all(Array.from({ length: review.photoCount || 0 }, (_, i) => readPendingPhoto(review.id, review.revision, i)))
    if (viewer === identity && seq === revision)
      photoSelection.value = { reviewId: review.id, urls }
  }
  catch (cause) {
    if (viewer === identity && seq === revision)
      actionError.value = cause instanceof Error ? cause.message : '暂时无法读取待审照片。'
  }
}
async function perform(work: () => Promise<unknown>, message: string) {
  if (busy.value)
    return
  const token = identity
  notice.value = ''
  actionError.value = ''
  busy.value = true
  try {
    await work()
    if (token !== identity)
      return
    mutation.clear()
    notice.value = message
    if (visible)
      await refresh()
  }
  catch (cause) {
    if (token === identity)
      actionError.value = cause instanceof Error ? cause.message : '处置未完成，请重试。'
  }
  finally {
    if (token === identity)
      busy.value = false
  }
}
function decideReview(review: ShopReview, decision: 'approve' | 'reject') {
  const input = { reviewId: review.id, revision: review.revision, decision }
  void perform(() => shopRepository.reviewDecision({ ...input, requestId: mutation.id(['review', input]) }), decision === 'approve' ? '审核通过。' : '审核未通过。')
}
function decideReport(item: ShopReport, decision: 'dismiss' | 'hide' | 'restore') {
  const input = { reportId: item.id, decision }
  void perform(() => shopRepository.resolveReport({ ...input, requestId: mutation.id(['report', input]) }), labels[decision] || '已处理。')
}
function open(storeId: string, reviewId?: string, replyId?: string) {
  uni.navigateTo({ url: shopDetailUrl(storeId, reviewId, replyId) })
}
</script>

<template>
  <view class="shop-page" :class="{ 'shop-motion': !reducedMotion }">
    <CampusHeader title="点评管理" />
    <view class="shop-content">
      <ShopPreviewActor />
      <text v-if="notice" class="shop-muted" :class="{ 'ny-enter': !reducedMotion }" role="status">{{ notice }}</text>
      <text v-if="actionError" class="shop-error" role="alert">{{ actionError }}</text>
      <view v-if="keepDraft" v-show="ready">
        <ShopDirectoryManager />
      </view>
      <CampusState v-if="loading && !hasMore" title="正在读取处置队列" tone="loading" />
      <CampusState v-else-if="error" title="无法读取点评管理" :description="error" tone="error">
        <button class="shop-button" @click="refresh">
          重试
        </button>
      </CampusState>
      <template v-else-if="ready">
        <view v-if="shopPreviewEnabled" class="shop-panel">
          <text class="shop-section-title">合成审核</text>
          <text v-if="!pending.length && !hasMore" class="shop-muted">暂无候审评价。</text>
          <view v-for="review in pending" :key="review.id" class="shop-entry">
            <view class="shop-entry-heading">
              <text>{{ review.storeName || '门店评价' }}</text><text>{{ review.score }} 分</text>
            </view>
            <text class="shop-text">{{ review.content }}</text>
            <button v-if="review.photoCount" class="shop-link" @click="inspectPhotos(review)">
              查看 {{ review.photoCount }} 张待审照片
            </button>
            <view v-if="photoSelection?.reviewId === review.id">
              <image v-for="url in photoSelection.urls" :key="url" class="pending-photo" :src="url" mode="widthFix" />
            </view>
            <view class="shop-actions">
              <button class="shop-button shop-primary" :disabled="busy" @click="decideReview(review, 'approve')">
                通过
              </button>
              <button class="shop-button" :disabled="busy" @click="decideReview(review, 'reject')">
                拒绝
              </button>
            </view>
          </view>
        </view>
        <view class="shop-panel">
          <text class="shop-section-title">举报和申诉</text>
          <text v-if="!reports.length && !hasMore" class="shop-muted">暂无举报或申诉。</text>
          <view v-for="item in reports" :key="item.id" class="shop-entry">
            <view class="shop-entry-heading">
              <text>{{ item.storeName || '门店评价' }}</text><text>{{ item.type === 'appeal' ? '申诉' : item.replyId ? '回复举报' : '评价举报' }}</text>
            </view>
            <text class="shop-text">{{ item.reason }}</text>
            <text v-if="item.targetPreview" class="shop-muted">原内容 {{ item.targetPreview }}</text>
            <text v-if="item.status === 'open' && item.type === 'report' && item.currentRevision && item.currentRevision !== item.revision" class="shop-muted">公开版本已变化，请复核当前内容。</text>
            <text class="shop-muted">评价版本 {{ item.revision }} · {{ item.status === 'open' ? '待处理' : labels[item.decision || ''] || '已处理' }}</text>
            <view class="shop-actions">
              <button class="shop-link" @click="open(item.storeId, item.reviewId, item.replyId)">
                查看门店评价
              </button>
              <template v-if="item.status === 'open'">
                <button class="shop-button" :disabled="busy" @click="decideReport(item, 'dismiss')">
                  驳回
                </button>
                <button v-if="item.type === 'report'" class="shop-button shop-danger" :disabled="busy" @click="decideReport(item, 'hide')">
                  隐藏内容
                </button>
                <button v-else class="shop-button shop-primary" :disabled="busy" @click="decideReport(item, 'restore')">
                  恢复评价
                </button>
              </template>
            </view>
          </view>
        </view>
      </template>
      <text v-if="moreError" class="shop-error" role="alert">{{ moreError }}</text>
      <button v-if="hasMore" class="shop-button" :disabled="loading || busy" @click="loadMore">
        {{ loading ? '正在读取…' : '查看更多记录' }}
      </button>
    </view>
  </view>
</template>

<style scoped src="./shop-page.css"></style>

<style scoped>
.pending-photo { display: block; width: 100%; max-width: 640rpx; margin-top: 12rpx; border-radius: 12rpx; }
</style>
