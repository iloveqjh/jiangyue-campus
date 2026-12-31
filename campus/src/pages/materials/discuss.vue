<script setup lang="ts">
import { onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { clientRequestId, CommunityApiError } from '../../repositories/community/contract'
import { PendingRequest } from '../../repositories/community/pending-request'
import { materialDiscussionReviewsAvailable, materialDiscussions, materialDiscussionsAvailable } from '../../repositories/materials/discussions'
import { useCommunityStore } from '../../stores/community'
import { reducedMotion } from '../../utils/motion'
import PlacePhotoDraftPreview from './PlacePhotoDraftPreview.vue'

const community = useCommunityStore()
const materialId = ref('')
const reviewEntry = ref(false)
const content = ref('')
const contentLimit = 500
const ratings = [1, 2, 3, 4, 5] as const
const rating = ref<typeof ratings[number]>()
const photoEditor = ref<InstanceType<typeof PlacePhotoDraftPreview>>()
const photoScope = ref(0)
const checking = ref(false)
const saving = ref(false)
const preparingPhotos = ref(false)
const photoProgress = ref<{ complete: number, total: number }>()
const accountError = ref('')
const error = ref('')
const request = new PendingRequest(clientRequestId)
const eligible = computed(() => community.accountState === 'active' && community.loaded)
const placeReview = computed(() => materialDiscussionReviewsAvailable && reviewEntry.value)
const hasDraft = computed(() => !!content.value.trim() || (placeReview.value && rating.value !== undefined))
let submitRevision = 0
let disposed = false
let photoUpload: { id: string, digests: string[] } | undefined

onLoad((query) => {
  if (typeof query?.materialId === 'string' && /^[\w-]{1,100}$/.test(query.materialId))
    materialId.value = query.materialId
  reviewEntry.value = query?.placeReview === '1'
  if (materialId.value && placeReview.value)
    uni.setNavigationBarTitle({ title: '写评价' })
})
onShow(() => {
  void loadAccount()
})
onUnload(() => {
  disposed = true
})
watch(() => [community.accountRevision, community.currentUser.id], () => {
  submitRevision++
  saving.value = false
  preparingPhotos.value = false
  photoProgress.value = undefined
  accountError.value = ''
  error.value = ''
  clearDraft()
  request.abandon()
}, { flush: 'sync' })

function clearDraft() {
  content.value = ''
  rating.value = undefined
  photoUpload = undefined
  photoScope.value++
}

async function loadAccount() {
  if (disposed || !materialDiscussionsAvailable || !materialId.value || checking.value)
    return
  checking.value = true
  accountError.value = ''
  try {
    await community.refreshOwnDataStatus()
    if (!disposed && community.accountState === 'active')
      await community.initialize()
  }
  catch (cause) {
    if (!disposed) {
      accountError.value = cause instanceof CommunityApiError && cause.code === 'NETWORK_ERROR'
        ? '暂时无法确认社区账号，请重试。'
        : cause instanceof Error ? cause.message : '暂时无法确认社区账号。'
    }
  }
  finally {
    checking.value = false
  }
}

function goAccount() {
  uni.navigateTo({ url: '/pages/profile/data' })
}

async function publish() {
  const text = content.value.trim()
  const target = materialId.value
  const score = placeReview.value ? rating.value : undefined
  if (!eligible.value || saving.value || checking.value || !target || (!text && score === undefined))
    return
  const identity = community.currentUser.id
  const revision = ++submitRevision
  const isCurrent = () => !disposed && revision === submitRevision && target === materialId.value && community.currentUser.id === identity && eligible.value
  saving.value = true
  error.value = ''
  try {
    await loadAccount()
    if (!isCurrent() || accountError.value)
      return
    let photos: string[] = []
    if (placeReview.value && photoEditor.value) {
      preparingPhotos.value = true
      try {
        photos = await photoEditor.value.capture()
      }
      finally {
        if (revision === submitRevision)
          preparingPhotos.value = false
      }
      if (!isCurrent())
        return
    }
    const options = { ...(score !== undefined && { rating: score }), ...(photos.length > 0 && { photos }) }
    const key = JSON.stringify([target, identity, text, options])
    const id = request.requestId(key)
    if (placeReview.value) {
      if (photoUpload?.id !== id)
        photoUpload = { id, digests: [] }
      await materialDiscussions.create(target, text, id, options, {
        digests: photoUpload.digests,
        isCurrent,
        progress: (complete, total) => {
          if (isCurrent())
            photoProgress.value = { complete, total }
        },
      })
    }
    else {
      await materialDiscussions.create(target, text, id)
    }
    if (!isCurrent())
      return
    request.succeeded(key, id)
    clearDraft()
    uni.navigateBack({ fail: () => uni.switchTab({ url: '/pages/profile' }) })
  }
  catch (cause) {
    if (isCurrent()) {
      if (cause instanceof CommunityApiError && cause.code === 'CONFLICT') {
        photoUpload = undefined
        request.abandon()
      }
      if (!community.handleAccountError(cause))
        error.value = cause instanceof Error ? cause.message : placeReview.value ? '暂时无法提交评价，请稍后重试。' : '暂时无法提交评论，请稍后重试。'
    }
  }
  finally {
    if (revision === submitRevision) {
      saving.value = false
      photoProgress.value = undefined
    }
  }
}
</script>

<template>
  <CampusState v-if="!materialDiscussionsAvailable || !materialId" title="评论入口不可用" />
  <CampusState v-else-if="!eligible && checking" title="正在确认社区账号" tone="loading" />
  <CampusState v-else-if="!eligible && accountError" title="暂时无法确认社区账号" :description="accountError" tone="error">
    <button class="ny-button-secondary" @click="loadAccount">
      重试
    </button>
  </CampusState>
  <CampusState v-else-if="!eligible" :title="community.accountState === 'deleting' ? '正在处理你的社区数据' : '先开通校园社区'">
    <button class="ny-button-secondary" @click="goAccount">
      {{ community.accountState === 'deleting' ? '继续处理我的数据' : '查看并开通社区' }}
    </button>
  </CampusState>
  <view v-else class="discussion-editor">
    <view v-if="placeReview" class="rating">
      <view class="rating-heading">
        <text class="rating-label">评分（选填）</text>
        <button v-if="rating !== undefined" class="rating-clear ny-link" :disabled="saving || checking" @click="rating = undefined">
          清除评分
        </button>
      </view>
      <view class="rating-stars" role="group" aria-label="评分">
        <button v-for="star in ratings" :key="star" class="rating-star" :class="{ selected: rating !== undefined && star <= rating }" :aria-label="`评分 ${star} 星`" :aria-pressed="rating === star" :disabled="saving || checking" @click="rating = star">
          <text :class="{ 'rating-pick': !reducedMotion && rating === star }" aria-hidden="true">{{ rating !== undefined && star <= rating ? '★' : '☆' }}</text>
        </button>
      </view>
      <text v-if="rating !== undefined" class="discussion-helper" role="status">已选 {{ rating }} 星</text>
    </view>
    <view class="discussion-field-heading">
      <text class="discussion-label">{{ placeReview ? '评价内容' : '评论内容' }}</text>
      <text class="discussion-count">{{ content.length }}/{{ contentLimit }}</text>
    </view>
    <textarea v-model="content" class="discussion-input" :disabled="saving" :maxlength="contentLimit" :aria-label="placeReview ? '评价内容' : '评论内容'" :placeholder="placeReview ? '说说你的体验，有什么值得推荐？' : '说说你实际了解的情况'" placeholder-style="color: var(--ny-ink-tertiary);" />
    <template v-if="placeReview">
      <text class="discussion-helper">评分和文字填一项即可。</text>
      <view class="discussion-photo">
        <PlacePhotoDraftPreview ref="photoEditor" :scope="`${materialId}:${photoScope}`" :cloud="true" :disabled="saving || checking" :uploaded="photoProgress?.complete" photo-mode="review" />
      </view>
    </template>
    <text v-if="photoProgress" class="discussion-helper" role="status">照片已上传 {{ photoProgress.complete }}/{{ photoProgress.total }} 张</text>
    <text v-if="accountError" class="discussion-error" role="alert">{{ accountError }}</text>
    <text v-if="error" class="discussion-error" role="alert">{{ error }}</text>
    <button class="ny-button discussion-submit" :disabled="checking || saving || !hasDraft" @click="publish">
      {{ preparingPhotos ? '正在处理照片…' : photoProgress && photoProgress.complete < photoProgress.total ? '正在上传照片…' : saving ? '提交中…' : placeReview ? '发布评价' : '发布评论' }}
    </button>
  </view>
</template>

<style scoped>
.discussion-editor { box-sizing: border-box; min-height: calc(100vh - var(--window-top, 0px)); padding: 16px 16px calc(24px + env(safe-area-inset-bottom)); background: var(--ny-paper); }
.discussion-input { box-sizing: border-box; display: block; width: 100%; min-height: 220rpx; padding: 18rpx; border: 1rpx solid var(--ny-line); border-radius: 14px; background: var(--ny-surface); color: var(--ny-ink); font-size: 15px; }
.rating { margin-bottom: 26rpx; padding: 0 16rpx 16rpx; border: 1rpx solid var(--ny-line); border-radius: 14px; background: var(--ny-surface); }
.rating-heading, .discussion-field-heading { display: flex; justify-content: space-between; align-items: center; }
.rating-heading { min-height: 44px; }
.discussion-field-heading { gap: 16rpx; margin-bottom: 10rpx; }
.rating-label, .discussion-label { color: var(--ny-ink); font-size: 15px; font-weight: 650; }
.rating-clear { min-height: 44px; margin: 0; padding: 6rpx 0 6rpx 12rpx; color: var(--ny-purple); background: transparent; font-size: 13px; }
.rating-stars { display: grid; grid-template-columns: repeat(5, minmax(44px, 1fr)); gap: 8rpx; margin-top: 4rpx; }
.rating-star { display: flex; align-items: center; justify-content: center; min-height: 44px; width: 100%; margin: 0; padding: 0; border: 0; background: transparent; color: var(--ny-ink-secondary); font-size: 30px; line-height: 1; }
.rating-pick { display: inline-block; animation: pick-score 210ms var(--ny-motion-ease); }
@keyframes pick-score { 0% { transform: scale(.88); } 54% { transform: scale(1.12); } 100% { transform: scale(1); } }
.rating-star.selected { color: var(--ny-purple); }
.rating-star::after, .rating-clear::after { border: 0; }
.discussion-count, .discussion-helper { color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.55; }
.discussion-helper { display: block; margin-top: 10rpx; }
.discussion-photo { margin-top: 26rpx; padding-top: 20rpx; border-top: 1rpx solid var(--ny-line); }
.discussion-error { display: block; margin-top: 16rpx; color: var(--ny-danger); }
.discussion-submit { width: 100%; min-height: 44px; margin: 24rpx 0 0; }
</style>
