<script setup lang="ts">
import type { ShopReview } from '../../repositories/shops'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { ref, watch } from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import { shopDetailUrl, shopMutationRequest, shopPreviewActorEvent, shopPreviewEnabled, shopRepository } from '../../repositories/shops'
import { useCommunityStore } from '../../stores/community'
import { reducedMotion } from '../../utils/motion'
import { useShopInbox } from './inbox'
import ShopPreviewActor from './ShopPreviewActor.vue'

const statuses: Record<ShopReview['status'], string> = {
  pending: '审核中',
  public: '已公开',
  rejected: '审核未通过',
  withdrawn: '已撤回',
  hidden: '已隐藏',
}
const caseLabels: Record<string, string> = { dismiss: '已驳回', hide: '已隐藏', restore: '已恢复' }
const actionError = ref('')
const notice = ref('')
const appealId = ref('')
const reason = ref('')
const busy = ref(false)
const mutation = shopMutationRequest()
const { reviews: rows, reports: cases, loading, error, moreError, hasMore, reload, loadMore, clear } = useShopInbox(shopRepository.listMine, shopRepository.listMyReports)
let visible = false
let revision = 0
let identity = 0
function refresh() {
  revision++
  return reload()
}
function reset() {
  ++identity
  ++revision
  clear()
  busy.value = false
  notice.value = ''
  actionError.value = ''
  appealId.value = ''
  reason.value = ''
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
}
onHide(leave)
onUnload(() => {
  leave()
  ++identity
  if (shopPreviewEnabled)
    uni.$off(shopPreviewActorEvent, reset)
})
async function perform(work: () => Promise<unknown>, message: string) {
  if (busy.value)
    return
  const token = identity
  busy.value = true
  notice.value = ''
  actionError.value = ''
  try {
    await work()
    if (token !== identity)
      return
    notice.value = message
    appealId.value = ''
    reason.value = ''
    mutation.clear()
    if (visible)
      await refresh()
  }
  catch (cause) {
    if (token === identity)
      actionError.value = cause instanceof Error ? cause.message : '操作未完成，请重试。'
  }
  finally {
    if (token === identity)
      busy.value = false
  }
}
function withdraw(review: ShopReview) {
  const serial = revision
  uni.showModal({
    title: '撤回评价',
    content: '门店和校园墙都将停止展示这条评价，分数会重新计算。',
    success: ({ confirm }) => {
      if (!confirm || !visible || serial !== revision)
        return
      const input = { reviewId: review.id, expectedRevision: review.revision }
      void perform(() => shopRepository.withdraw({ ...input, requestId: mutation.id(['withdraw', input]) }), '已撤回评价。')
    },
  })
}
function appeal(review: ShopReview) {
  const input = { reviewId: review.id, reason: reason.value.trim() }
  void perform(() => shopRepository.appeal({ ...input, requestId: mutation.id(['appeal', input]) }), '申诉已提交给负责人。')
}
function open(url: string) {
  uni.navigateTo({ url })
}
</script>

<template>
  <view class="shop-page" :class="{ 'shop-motion': !reducedMotion }">
    <CampusHeader title="我的评价" />
    <view class="shop-content">
      <ShopPreviewActor />
      <text v-if="notice" class="shop-muted" :class="{ 'ny-enter': !reducedMotion }" role="status">{{ notice }}</text>
      <text v-if="actionError" class="shop-error" role="alert">{{ actionError }}</text>
      <CampusState v-if="loading && !hasMore" title="正在读取评价" tone="loading" />
      <CampusState v-else-if="error" title="无法读取我的评价" :description="error" tone="error">
        <button class="shop-button" @click="refresh">
          重试
        </button>
        <button class="shop-button" @click="open('/pages/shops/index')">
          浏览门店
        </button>
      </CampusState>
      <CampusState v-else-if="!rows.length && !hasMore" title="还没有写过评价">
        <button class="shop-button" @click="open('/pages/shops/index')">
          去看门店
        </button>
      </CampusState>
      <view v-for="review in rows" :key="review.id" class="shop-panel">
        <view class="shop-entry-heading">
          <text>{{ review.storeName || '门店评价' }}</text><text class="shop-score">{{ statuses[review.status] }}</text>
        </view>
        <text class="shop-text">{{ review.score }} 分 · {{ review.content }}</text>
        <text v-if="review.moderationReason" class="shop-muted">{{ review.moderationReason }}</text>
        <text v-if="review.status === 'pending' && review.visible" class="shop-muted">上次过审的版本仍公开。</text>
        <view class="shop-actions">
          <button class="shop-link" @click="open(shopDetailUrl(review.storeId))">
            查看门店
          </button>
          <button v-if="review.status !== 'withdrawn'" class="shop-link shop-danger" :disabled="busy" @click="withdraw(review)">
            撤回评价
          </button>
          <button v-if="review.status === 'hidden'" class="shop-link" :disabled="busy" @click="appealId = review.id; reason = ''">
            提交申诉
          </button>
        </view>
        <view v-if="appealId === review.id" class="shop-entry" :class="{ 'ny-enter': !reducedMotion }">
          <textarea v-model="reason" class="shop-field" :maxlength="300" aria-label="申诉理由" placeholder="写下需要负责人复核的情况。" />
          <view class="shop-actions">
            <button class="shop-button" :disabled="busy || !reason.trim()" @click="appeal(review)">
              发送申诉
            </button>
            <button class="shop-button" :disabled="busy" @click="appealId = ''">
              取消
            </button>
          </view>
        </view>
      </view>
      <view v-if="cases.length" class="shop-panel">
        <text class="shop-section-title">举报和申诉回执</text>
        <view v-for="item in cases" :key="item.id" class="shop-entry">
          <view class="shop-entry-heading">
            <text>{{ item.storeName || '门店评价' }} · {{ item.type === 'appeal' ? '申诉' : '举报' }}</text><text>{{ item.status === 'open' ? '待处理' : caseLabels[item.decision || ''] || '已处理' }}</text>
          </view>
          <text class="shop-text">{{ item.reason }}</text>
        </view>
      </view>
      <text v-if="moreError" class="shop-error" role="alert">{{ moreError }}</text>
      <button v-if="hasMore" class="shop-button" :disabled="loading || busy" @click="loadMore">
        {{ loading ? '正在读取…' : '查看更多记录' }}
      </button>
    </view>
  </view>
</template>

<style scoped src="./shop-page.css"></style>
