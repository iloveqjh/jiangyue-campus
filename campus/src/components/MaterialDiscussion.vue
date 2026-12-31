<script setup lang="ts">
import type { MaterialDiscussionItem } from '../repositories/materials/discussions'
import { onHide, onShow } from '@dcloudio/uni-app'
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { CommunityApiError } from '../repositories/community/contract'
import { materialDiscussionReviewsAvailable, materialDiscussions, materialDiscussionsAvailable } from '../repositories/materials/discussions'
import { useCommunityStore } from '../stores/community'
import { formatShopTime } from '../utils/shop-time'
import { createDiscussionPhotoPreviews } from './material-discussion-photo-preview'
import MaterialPlacePhotoGallery from './MaterialPlacePhotoGallery.vue'

const props = defineProps<{ materialId: string, placeReview?: boolean }>()
const community = useCommunityStore()
const rows = ref<MaterialDiscussionItem[]>([])
const cursor = ref<string>()
const loading = ref(false)
const saving = ref(false)
const listError = ref('')
const writeError = ref('')
const available = computed(() => materialDiscussionsAvailable && !!props.materialId)
const reviewsAvailable = computed(() => available.value && !!props.placeReview && materialDiscussionReviewsAvailable)
const activeAccount = computed(() => community.accountState === 'active' && community.loaded)
const photoRow = ref('')
const photos = ref<string[]>([])
const photoStatus = ref<'idle' | 'loading' | 'unavailable' | 'error'>('idle')
const previewPhotos = shallowRef(new Map<string, string[]>())
const instance = getCurrentInstance()?.proxy
let observer: ReturnType<typeof uni.createIntersectionObserver> | undefined
let pageVisible = true
let generation = 0
let photoRequest = 0
const automatic = createDiscussionPhotoPreviews(
  id => materialDiscussions.readPhotoPreview(props.materialId, id),
  photos => previewPhotos.value = photos,
  id => pageVisible && reviewsAvailable.value && photoRow.value !== id && rows.value.some(row => row.id === id && row.photoCount),
)

function disconnectObserver() {
  observer?.disconnect()
  observer = undefined
  automatic.disconnect()
}

function refreshObserver() {
  disconnectObserver()
  if (!instance || !pageVisible || !reviewsAvailable.value || !rows.value.some(row => row.photoCount)
    || typeof uni === 'undefined' || typeof uni.createIntersectionObserver !== 'function') {
    return
  }
  try {
    const slot = uni.createIntersectionObserver(instance, { observeAll: true, thresholds: [0, 0.2] })
    observer = slot
    slot.relativeToViewport().observe('.discussion-preview-slot', (entry) => {
      const id = (entry as typeof entry & { dataset?: { discussionId?: unknown } }).dataset?.discussionId
      if (observer === slot && typeof id === 'string')
        automatic.intersect(id, entry.intersectionRatio >= 0.2)
    })
  }
  catch {
    disconnectObserver()
  }
}

function resetPhotoSession() {
  disconnectObserver()
  automatic.reset()
  clearPhotos()
}

function message(error: unknown) {
  return error instanceof Error ? error.message : '暂时无法完成，请稍后重试。'
}

function clearPhotos() {
  photoRequest++
  photoRow.value = ''
  photos.value = []
  photoStatus.value = 'idle'
}

async function readPhotos(row: MaterialDiscussionItem, preview = false) {
  if (!reviewsAvailable.value || !row.photoCount || saving.value || !rows.value.some(item => item.id === row.id))
    return []
  if (!preview) {
    clearPhotos()
    photoRow.value = row.id
    photoStatus.value = 'loading'
  }
  const ticket = ++photoRequest
  const current = generation
  const materialId = props.materialId
  const valid = () => current === generation && ticket === photoRequest && photoRow.value === row.id
  try {
    const urls = await materialDiscussions.readPhotos(materialId, row.id)
    if (!valid())
      return []
    if (!preview || !urls.length) {
      if (!urls.length)
        automatic.forget(row.id)
      photos.value = urls
      photoStatus.value = urls.length ? 'idle' : 'unavailable'
    }
    return urls
  }
  catch (error) {
    if (valid()) {
      photos.value = []
      photoStatus.value = error instanceof CommunityApiError && (error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND') ? 'unavailable' : 'error'
      if (photoStatus.value === 'unavailable')
        automatic.forget(row.id)
    }
    return []
  }
}

async function read(more = false) {
  if (!available.value || loading.value || (more && !cursor.value))
    return
  const current = generation
  if (!more)
    resetPhotoSession()
  loading.value = true
  listError.value = ''
  try {
    const page = await materialDiscussions.list(props.materialId, more ? cursor.value : undefined)
    if (current !== generation)
      return
    const existing = new Set(more ? rows.value.map(row => row.id) : [])
    rows.value = [...(more ? rows.value : []), ...page.items.filter(row => !existing.has(row.id))]
    cursor.value = page.cursor
  }
  catch (error) {
    if (current !== generation)
      return
    if (error instanceof CommunityApiError && ['NOT_FOUND', 'FORBIDDEN', 'CONFLICT'].includes(error.code)) {
      rows.value = []
      cursor.value = undefined
      resetPhotoSession()
    }
    listError.value = message(error)
  }
  finally {
    if (current === generation)
      loading.value = false
  }
}

function reset() {
  generation++
  resetPhotoSession()
  rows.value = []
  cursor.value = undefined
  listError.value = ''
  writeError.value = ''
  loading.value = false
  saving.value = false
}

watch([() => props.materialId, () => community.accountRevision], () => {
  reset()
  void read()
}, { immediate: true, flush: 'sync' })
watch([() => community.currentUser.id, reviewsAvailable], () => {
  resetPhotoSession()
  void nextTick(refreshObserver)
}, { flush: 'sync' })
watch(rows, refreshObserver, { flush: 'post' })
watch(photoRow, automatic.schedule)
onHide(() => {
  pageVisible = false
  resetPhotoSession()
})
onShow(() => {
  if (!pageVisible) {
    pageVisible = true
    void nextTick(refreshObserver)
  }
})
onBeforeUnmount(() => {
  pageVisible = false
  generation++
  resetPhotoSession()
})

if (available.value) {
  // Load remove permissions without holding up public comments.
  void community.refreshOwnDataStatus().then(() => {
    if (community.accountState === 'active')
      return community.initialize()
  }).catch(() => undefined)
}

function openEditor() {
  uni.navigateTo({ url: `/pages/materials/discuss?materialId=${encodeURIComponent(props.materialId)}${reviewsAvailable.value ? '&placeReview=1' : ''}` })
}

async function remove(row: MaterialDiscussionItem) {
  if (saving.value)
    return
  const current = generation
  const result = await uni.showModal({ title: '移除这条评论？', confirmText: '移除' })
  if (!result.confirm || current !== generation || saving.value)
    return
  saving.value = true
  automatic.forget(row.id)
  if (photoRow.value === row.id)
    clearPhotos()
  writeError.value = ''
  try {
    await materialDiscussions.remove(props.materialId, row.id)
    if (current === generation) {
      rows.value = rows.value.filter(item => item.id !== row.id)
      generation++
      loading.value = false
      saving.value = false
      void read()
    }
  }
  catch (error) {
    if (current === generation) {
      writeError.value = message(error)
      saving.value = false
    }
  }
}
</script>

<template>
  <view v-if="available" class="discussions" :class="{ 'place-reviews': reviewsAvailable }" aria-label="同学评论">
    <view class="discussion-head">
      <text class="discussion-title">同学评论</text>
      <button class="ny-button-secondary write-action" :disabled="saving" @click="openEditor">
        {{ reviewsAvailable ? '写评价' : '写评论' }}
      </button>
    </view>
    <text v-if="writeError" class="discussion-error" role="alert">{{ writeError }}</text>
    <view v-for="row in rows" :key="row.id" class="discussion-row">
      <view class="discussion-byline">
        <text class="discussion-author">{{ row.authorName }}</text>
        <text class="discussion-time">{{ formatShopTime(row.createdAt) }}</text>
      </view>
      <view v-if="reviewsAvailable && row.rating" class="discussion-rating" :aria-label="`${row.rating} 分，满分 5 分`">
        <text class="discussion-stars" aria-hidden="true">{{ '★'.repeat(row.rating) }}{{ '☆'.repeat(5 - row.rating) }}</text>
        <text class="discussion-score" aria-hidden="true">{{ row.rating }}/5</text>
      </view>
      <text v-if="row.content" class="discussion-content">{{ row.content }}</text>
      <view v-if="reviewsAvailable && row.photoCount" class="discussion-photos discussion-preview-slot" :data-discussion-id="row.id">
        <button v-if="photoRow !== row.id" class="ny-link discussion-photo-action discussion-preview-button" :disabled="saving" @click="readPhotos(row)">
          <image v-for="(url, index) in previewPhotos.get(row.id)" :key="index" :src="url" class="discussion-preview-image" mode="aspectFill" :show-menu-by-longpress="false" aria-hidden="true" />
          <text>查看 {{ row.photoCount }} 张照片</text>
        </button>
        <template v-else>
          <button class="ny-link discussion-photo-action" @click="clearPhotos">
            收起照片
          </button>
          <text v-if="photoStatus === 'loading'" class="discussion-state ny-await" role="status">正在读取照片…</text>
          <text v-else-if="photoStatus === 'unavailable'" class="discussion-state" role="status">照片已不可查看。</text>
          <button v-else-if="photoStatus === 'error'" class="ny-link discussion-photo-action" :disabled="saving" @click="readPhotos(row)">
            重试读取照片
          </button>
          <MaterialPlacePhotoGallery v-else-if="photos.length" :photos="photos" preview-label="查看评论照片" :authorize-preview="() => readPhotos(row, true)" />
        </template>
      </view>
      <button v-if="activeAccount && (community.currentUser.id === row.authorUserId || community.currentUser.role === 'admin')" class="ny-link" :disabled="saving" @click="remove(row)">
        移除评论
      </button>
    </view>
    <text v-if="listError" class="discussion-error" role="alert">{{ listError }}</text>
    <text v-else-if="loading" class="discussion-state ny-await" role="status">正在读取评论…</text>
    <text v-else-if="!rows.length && !cursor" class="discussion-state">暂无评论</text>
    <button v-if="listError" class="ny-link" :disabled="loading" @click="read()">
      重新读取
    </button>
    <button v-else-if="cursor && !loading" class="ny-link" @click="read(true)">
      查看更多
    </button>
  </view>
</template>

<style scoped>
.discussions { padding: 30rpx 0; border-top: 1rpx solid var(--ny-line); }
.place-reviews { padding-right: 16px; padding-left: 16px; }
.discussion-head, .discussion-byline { display: flex; align-items: center; justify-content: space-between; gap: 18rpx; }
.discussion-byline { flex-wrap: wrap; gap: 6rpx 18rpx; }
.discussion-title { font-size: 31rpx; font-weight: 700; }
.discussion-author { min-width: 0; font-size: 26rpx; font-weight: 650; overflow-wrap: anywhere; }
.discussion-time, .discussion-state { color: var(--ny-ink-secondary); font-size: 13px; }
.discussion-time { flex: none; }
.discussion-row { padding: 22rpx 0; border-bottom: 1rpx solid var(--ny-line); }
.place-reviews .discussion-row { margin-top: 16rpx; padding: 22rpx; border: 1rpx solid var(--ny-line); border-radius: 14px; background: var(--ny-surface); }
.discussion-content, .discussion-error, .discussion-state { display: block; margin-top: 14rpx; line-height: 1.65; }
.discussion-content { font-size: 15px; white-space: pre-wrap; overflow-wrap: anywhere; }
.discussion-rating { display: flex; align-items: baseline; gap: 12rpx; margin-top: 12rpx; color: var(--ny-purple); }
.discussion-stars { font-size: 29rpx; letter-spacing: 2rpx; }
.discussion-score { font-size: 13px; font-weight: 650; }
.discussion-photos { margin-top: 12rpx; }
.discussions .ny-link { margin: 0; min-height: 44px; padding: 0; background: transparent; }
.discussions .discussion-photo-action { min-height: 44px; margin: 0; padding: 0 16rpx; border-radius: 10rpx; background: var(--ny-surface-tint); }
.discussion-preview-button { justify-content: flex-start; gap: 10rpx; height: 116rpx; white-space: nowrap; }
.discussion-preview-image { flex: none; width: 96rpx; height: 96rpx; border-radius: 8rpx; }
.discussion-photos .material-place-photo-gallery { margin-top: 12rpx; }
.discussion-error { color: var(--ny-danger); }
.write-action { flex: none; min-height: 44px; }
</style>
