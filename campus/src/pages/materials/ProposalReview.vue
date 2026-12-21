<script setup lang="ts">
import type { MaterialProposal } from './proposals'
import { onHide } from '@dcloudio/uni-app'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import MaterialPlacePhotoGallery from '../../components/MaterialPlacePhotoGallery.vue'
import { campusMaterialDay } from '../../repositories/materials/availability'
import { materialsRepository } from '../../repositories/materials/index'
import { materialPlacePhotosEnabled, readMaterialPlacePhotos } from '../../repositories/materials/place-photos'
import { materialProposalKinds } from '../../repositories/materials/proposal-entry'
import { useProposalReviewBadge } from '../../stores/proposal-review-badge'
import { createCopyAction } from '../../utils/clipboard'
import { placePhotoWorkshop } from './place-photo-workshop'
import { materialProposals, materialProposalWorkshop, newProposalRequestId, withWorkshopPublication } from './proposals'

const props = defineProps<{ isCurrent: () => boolean, disabled?: boolean }>()
const emit = defineEmits<{ open: [proposal: MaterialProposal], published: [materialId: string] }>()
const reviewBadge = useProposalReviewBadge()
const proposals = ref<MaterialProposal[]>([])
const cursor = ref<string>()
const loading = ref(false)
const returning = ref(false)
const returnTarget = ref<MaterialProposal>()
const returnReason = ref('')
const publishing = ref(false)
const publishTarget = ref<MaterialProposal>()
const publicTitle = ref('')
const publicSummary = ref('')
const error = ref('')
const status = ref('')
const photoTarget = ref<MaterialProposal>()
const photoLoading = ref(false)
const photoError = ref('')
const cloudPhotos = ref<string[]>([])
let photoRequest = 0
const copySource = createCopyAction()
const busy = computed(() => loading.value || returning.value || publishing.value || props.disabled)
const draftPhotos = computed(() => {
  const byProposal = new Map<string, string[]>()
  if (!materialProposalWorkshop || !props.isCurrent())
    return byProposal
  for (const proposal of proposals.value) {
    if (proposal.kind !== 'service' && proposal.kind !== 'nearby')
      continue
    try {
      const photos = placePhotoWorkshop.read(proposal.id)
      if (photos.length)
        byProposal.set(proposal.id, photos)
    }
    catch { /* Optional photo storage cannot block the review queue. */ }
  }
  return byProposal
})

function previewDraftPhotos(id: string) {
  if (!materialProposalWorkshop || !props.isCurrent())
    return []
  try {
    const urls = placePhotoWorkshop.read(id)
    if (urls.length)
      return urls
  }
  catch { /* Reload when the temporary copy cannot be read. */ }
  void load()
  return []
}

function clearPhotos() {
  ++photoRequest
  photoTarget.value = undefined
  photoLoading.value = false
  photoError.value = ''
  cloudPhotos.value = []
}

async function openCloudPhotos(proposal: MaterialProposal, preview = false) {
  const valid = stillCurrent()
  if (!valid() || !materialPlacePhotosEnabled || !proposal.placePhotoCount || busy.value)
    return []
  if (!preview) {
    clearPhotos()
    photoTarget.value = proposal
    photoLoading.value = true
  }
  const request = ++photoRequest
  const sameTarget = () => valid() && request === photoRequest && photoTarget.value?.id === proposal.id
    && photoTarget.value.revision === proposal.revision && proposals.value.some(row => row.id === proposal.id && row.revision === proposal.revision)
  try {
    const photos = await readMaterialPlacePhotos({ proposalId: proposal.id })
    if (!sameTarget())
      return []
    if (!preview) {
      cloudPhotos.value = photos
      if (!photos.length)
        photoError.value = '这份稿件的照片已不可查看。'
    }
    else if (!photos.length) {
      clearPhotos()
      void load()
    }
    return photos
  }
  catch {
    if (sameTarget()) {
      cloudPhotos.value = []
      photoError.value = '照片读取失败，请重试。'
    }
    return []
  }
  finally {
    if (sameTarget())
      photoLoading.value = false
  }
}

let active = true
let returnAttempt: { key: string, id: string } | undefined
let publishAttempt: { key: string, id: string } | undefined

function stillCurrent() {
  const current = props.isCurrent
  return () => active && current()
}

async function load(next?: string) {
  const valid = stillCurrent()
  if (!valid() || loading.value)
    return
  clearPhotos()
  loading.value = true
  error.value = ''
  try {
    const response = await materialProposals.list('pending', next)
    if (!valid())
      return
    if (next) {
      const previous = new Set(proposals.value.map(item => item.id))
      proposals.value = [...proposals.value, ...response.items.filter(item => !previous.has(item.id))]
    }
    else {
      proposals.value = response.items
      if (returnTarget.value && !response.items.some(item => item.id === returnTarget.value?.id && item.revision === returnTarget.value.revision))
        cancelReturn()
      if (publishTarget.value && !response.items.some(item => item.id === publishTarget.value?.id && item.revision === publishTarget.value.revision))
        cancelPublish()
    }
    cursor.value = response.hasMore ? response.cursor : undefined
  }
  catch (cause) {
    if (valid())
      error.value = cause instanceof Error ? cause.message : '暂时无法读取待审核推荐。'
  }
  finally {
    if (valid())
      loading.value = false
  }
}

function cancelReturn() {
  returnTarget.value = undefined
  returnReason.value = ''
  returnAttempt = undefined
}

function prepareReturn(proposal: MaterialProposal) {
  if (!stillCurrent()() || busy.value || returnTarget.value?.id === proposal.id)
    return
  cancelPublish()
  cancelReturn()
  error.value = ''
  status.value = ''
  returnTarget.value = proposal
}

async function returnProposal() {
  const valid = stillCurrent()
  const proposal = returnTarget.value
  const reason = returnReason.value.trim()
  if (!valid() || busy.value || !proposal || !reason)
    return
  const key = JSON.stringify([proposal.id, proposal.revision, reason])
  if (returnAttempt?.key !== key)
    returnAttempt = { key, id: newProposalRequestId() }
  returning.value = true
  clearPhotos()
  error.value = ''
  status.value = ''
  try {
    await materialProposals.return({ proposalId: proposal.id, expectedRevision: proposal.revision, reason, clientRequestId: returnAttempt.id })
    if (!valid())
      return
    if (!materialProposalWorkshop)
      reviewBadge.refreshAfterReview()
    proposals.value = proposals.value.filter(item => item.id !== proposal.id)
    cancelReturn()
    status.value = '已退回给投稿人。'
    if (materialProposalWorkshop && (proposal.kind === 'service' || proposal.kind === 'nearby')) {
      try {
        placePhotoWorkshop.remove(proposal.id)
      }
      catch {
        status.value = '已退回给投稿人。本机照片未能清理，将在到期后失效。'
      }
    }
    await load()
  }
  catch (cause) {
    if (valid())
      error.value = cause instanceof Error ? cause.message : '退回尚未确认，请重试。'
  }
  finally {
    if (valid())
      returning.value = false
  }
}

function cancelPublish() {
  publishTarget.value = undefined
  publicTitle.value = ''
  publicSummary.value = ''
  publishAttempt = undefined
}

function preparePublish(proposal: MaterialProposal) {
  if (!stillCurrent()() || busy.value || proposal.kind !== 'affair')
    return
  cancelReturn()
  cancelPublish()
  error.value = ''
  status.value = ''
  publishTarget.value = proposal
  publicTitle.value = proposal.title
}

function openAdvanced(proposal: MaterialProposal) {
  if (!stillCurrent()() || busy.value)
    return
  cancelReturn()
  cancelPublish()
  clearPhotos()
  emit('open', proposal)
}

async function publishWorkshopProposal(proposal: MaterialProposal, { title, summary, clientRequestId }: { title: string, summary: string, clientRequestId: string }) {
  const source = proposal.sourceUrl.replace(/^https:\/\//i, '').split(/[/?#]/, 1)[0]
  const saved = await withWorkshopPublication(proposal, () => materialsRepository.save({
    kind: 'affair',
    applicableTo: '参见公开来源',
    content: {
      id: '',
      title,
      category: /黑客松|竞赛|比赛|大赛|hackathon/i.test(title) ? 'competition' : 'other',
      summary: summary || '请以来源页面公布的信息为准。',
      source,
      sourceUrl: proposal.sourceUrl,
      verifiedAt: campusMaterialDay(),
      verificationStatus: 'verified',
    },
  }, clientRequestId), result => ({ materialId: result.id }))
  return saved.id
}

async function publishProposal() {
  const valid = stillCurrent()
  const proposal = publishTarget.value
  const title = publicTitle.value.trim()
  const summary = publicSummary.value.trim()
  if (!valid() || busy.value || !proposal || !title)
    return
  const key = JSON.stringify([proposal.id, proposal.revision, title, summary])
  if (publishAttempt?.key !== key)
    publishAttempt = { key, id: newProposalRequestId() }
  publishing.value = true
  error.value = ''
  status.value = ''
  try {
    const input = { title, summary, clientRequestId: publishAttempt.id }
    const materialId = materialProposalWorkshop ? await publishWorkshopProposal(proposal, input) : await materialProposals.publishAffair(proposal, input)
    if (!valid())
      return
    if (!materialProposalWorkshop)
      reviewBadge.refreshAfterReview()
    proposals.value = proposals.value.filter(item => item.id !== proposal.id)
    cancelPublish()
    status.value = '已发布。投稿人可在「我的投稿」查看。'
    emit('published', materialId)
    await load()
  }
  catch (cause) {
    if (valid())
      error.value = cause instanceof Error ? cause.message : '发布结果暂未确认，请重试。'
  }
  finally {
    if (valid())
      publishing.value = false
  }
}

onMounted(() => void load())
onHide(clearPhotos)
onUnmounted(() => {
  active = false
  clearPhotos()
})
</script>

<template>
  <view class="proposal-review" aria-label="待审核推荐">
    <view class="review-heading">
      <text>待审核推荐</text>
      <button class="ny-link" :disabled="busy" @click="load()">
        重新读取
      </button>
    </view>
    <text v-if="error" class="review-message" role="alert">{{ error }}</text>
    <text v-if="status" class="review-message" role="status">{{ status }}</text>
    <text v-if="loading" class="review-message" role="status">正在读取待审核推荐…</text>
    <text v-else-if="!proposals.length && !error" class="review-message">暂无待审核推荐。</text>
    <view v-for="proposal in proposals" :key="proposal.id" class="review-row">
      <text class="review-kind">{{ materialProposalKinds[proposal.kind] }}</text>
      <text class="review-title">{{ proposal.title }}</text>
      <text v-if="proposal.placeDetails?.location" class="review-place">{{ proposal.placeDetails.location }}</text>
      <text v-if="proposal.placeDetails?.description" class="review-place">{{ proposal.placeDetails.description }}</text>
      <text v-if="proposal.sourceUrl" class="review-link" user-select>{{ proposal.sourceUrl }}</text>
      <text v-else class="review-link">无公开链接，请核对地点信息。</text>
      <view v-if="proposal.note" class="review-private">
        <text class="review-label">投稿备注（仅审核可见）</text>
        <text class="review-note">{{ proposal.note }}</text>
      </view>
      <view v-if="draftPhotos.has(proposal.id)" class="review-private">
        <text class="review-label">本机样稿照片</text>
        <MaterialPlacePhotoGallery class="review-photos" :photos="draftPhotos.get(proposal.id) || []" preview-label="查看待审照片" :authorize-preview="() => previewDraftPhotos(proposal.id)" />
      </view>
      <view v-if="materialPlacePhotosEnabled && proposal.placePhotoCount" class="review-private">
        <button v-if="photoTarget?.id !== proposal.id" class="ny-link" :disabled="busy" @click="openCloudPhotos(proposal)">
          查看投稿照片（{{ proposal.placePhotoCount }} 张）
        </button>
        <template v-else>
          <button class="ny-link" @click="clearPhotos">
            收起照片
          </button>
          <text v-if="photoLoading" class="review-label" role="status">正在读取照片…</text>
          <template v-else-if="photoError">
            <text class="review-label" role="status">{{ photoError }}</text>
            <button class="ny-link" :disabled="busy" @click="openCloudPhotos(proposal)">
              重试读取照片
            </button>
          </template>
          <MaterialPlacePhotoGallery v-else-if="cloudPhotos.length" class="review-photos" :photos="cloudPhotos" preview-label="查看待审照片" :authorize-preview="() => openCloudPhotos(proposal, true)" />
        </template>
      </view>
      <view class="review-controls">
        <button v-if="proposal.kind === 'affair' && publishTarget?.id !== proposal.id" class="ny-button" :disabled="busy" @click="preparePublish(proposal)">
          核对并发布
        </button>
        <button v-if="proposal.sourceUrl" class="ny-link" :disabled="busy" @click="copySource(proposal.sourceUrl, stillCurrent())">
          复制来源链接
        </button>
        <button class="ny-link" :disabled="busy" @click="openAdvanced(proposal)">
          {{ proposal.kind === 'course-resource' ? '选择课程并发布' : proposal.kind === 'affair' ? '打开审核表单' : '核对地点信息' }}
        </button>
        <button v-if="returnTarget?.id !== proposal.id" class="ny-link" :disabled="busy" @click="prepareReturn(proposal)">
          退回
        </button>
      </view>
      <view v-if="publishTarget?.id === proposal.id" class="review-publish">
        <text class="review-label">核对上方来源链接后，可直接发布。</text>
        <text class="review-label">公开标题</text>
        <input v-model="publicTitle" aria-label="公开标题" :maxlength="100" :disabled="busy">
        <text class="review-label">公开简介（选填）</text>
        <textarea v-model="publicSummary" aria-label="公开简介" placeholder="简介留空时，会提示同学查看来源。" :maxlength="600" :disabled="busy" />
        <view class="review-controls">
          <button v-if="proposal.note && !publicSummary.trim()" class="ny-link" :disabled="busy" @click="publicSummary = proposal.note">
            采用投稿备注为公开简介
          </button>
          <button class="ny-link" :disabled="busy" @click="cancelPublish">
            取消
          </button>
          <button class="ny-button" :disabled="busy || !publicTitle.trim()" @click="publishProposal">
            {{ publishing ? '正在发布…' : '确认公开发布' }}
          </button>
        </view>
      </view>
      <view v-if="returnTarget?.id === proposal.id" class="review-return">
        <text class="review-label">退回原因</text>
        <textarea v-model="returnReason" aria-label="退回原因" placeholder="写明需要核对或补充什么" :maxlength="300" :disabled="busy" />
        <view class="review-controls">
          <button class="ny-link" :disabled="busy" @click="cancelReturn">
            取消退回
          </button>
          <button class="ny-button" :disabled="busy || !returnReason.trim()" @click="returnProposal">
            {{ returning ? '正在退回…' : '确认退回' }}
          </button>
        </view>
      </view>
    </view>
    <button v-if="cursor" class="ny-link" :disabled="busy" @click="load(cursor)">
      加载更多推荐
    </button>
  </view>
</template>

<style scoped>
.proposal-review { margin-top: 24rpx; padding: 20rpx; border: 1rpx solid var(--ny-line); border-radius: 12rpx; }
.proposal-review .ny-link { min-height: 44px; margin: 0; padding: 0 6px; background: transparent; font-size: 14px; }
.review-heading { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; font-size: 16px; font-weight: 650; }
.review-row { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10rpx; padding: 24rpx 0; border-top: 1rpx solid var(--ny-line); }
.review-title { overflow-wrap: anywhere; color: var(--ny-ink); font-size: 16px; line-height: 1.45; font-weight: 600; }
.review-kind, .review-link, .review-note, .review-message, .review-label { display: block; color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
.review-place { display: -webkit-box; overflow: hidden; color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.5; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.review-photos { margin-top: 12rpx; }
.review-message { padding: 10rpx 0; }
.review-private .review-label { font-weight: 650; }
.review-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8rpx 20rpx; }
.review-controls button { box-sizing: border-box; min-height: 44px; margin: 0; }
.review-controls .ny-button { padding: 8rpx 20rpx; font-size: 14px; }
.review-publish, .review-return { margin-top: 8rpx; padding-top: 12rpx; border-top: 1rpx solid var(--ny-line); }
.review-publish .review-label { margin-bottom: 8rpx; }
.review-publish input, .review-publish textarea, .review-return textarea { box-sizing: border-box; display: block; width: 100%; padding: 14rpx; margin: 8rpx 0 14rpx; border: 1rpx solid var(--ny-line); border-radius: 8rpx; color: var(--ny-ink); font-size: 26rpx; }
.review-publish input { min-height: 44px; }
.review-publish textarea, .review-return textarea { min-height: 150rpx; }
</style>
