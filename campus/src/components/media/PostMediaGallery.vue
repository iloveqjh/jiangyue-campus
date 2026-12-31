<script setup lang="ts">
import type { createMediaViewer, MediaVariant, PostMediaItem } from '@/services/media/view'
import type { WallMediaStageTimer, WallMediaVisit } from '@/services/media/wall-diagnostics'
import { computed, getCurrentInstance, onUnmounted, reactive, ref, watch } from 'vue'
import { mediaAccessErrors } from '@/services/media/view'
import { createDetailPreview, errorCode } from './detail-preview'
import { useGalleryGestures } from './gallery-gestures'
import PostMediaViewerFrame from './PostMediaViewerFrame.vue'
import { useThumbnailGrid } from './thumbnail-grid'

const props = withDefaults(defineProps<{
  postId: string
  items: PostMediaItem[]
  scopeKey: string
  viewer: ReturnType<typeof createMediaViewer>
  active?: boolean
  animate?: boolean
  privateThumbnails?: boolean
  preloadFirstPreview?: boolean
  inline?: boolean
  inViewport?: boolean
  suspended?: boolean
  local?: boolean
  browserDownload?: boolean
  diagnostic?: WallMediaVisit
}>(), { active: true, inViewport: true })
const emit = defineEmits<{ coverReady: [loaded: boolean], checkPostAccess: [] }>()
const readTimeoutMessage = '图片读取超时，请重试。'
const readLimitMessage = '今天的图片读取用量已达上限。'
const readLimitErrors = new Set(['MEDIA_DAILY_READ_LIMIT', 'MEDIA_DAILY_REQUEST_LIMIT', 'MEDIA_ENV_DAILY_LIMIT'])
const galleryAccessErrors = new Set(['POST_HIDDEN', 'POST_DELETED', 'ACCOUNT_REQUIRED', 'ACCOUNT_DELETING', 'MEDIA_ACCOUNT_UNAVAILABLE', 'UNAUTHORIZED'])
const saveErrors = new Map([
  ['MEDIA_ALBUM_DENIED', '相册权限未开启，请在小程序右上角的设置中授权后重试。'],
  ['MEDIA_ALBUM_PRIVACY', '保存图片需要小程序隐私保护指引授权。'],
  ['MEDIA_ALBUM_UNKNOWN', '未收到保存结果，请先查看相册。'],
  ['MEDIA_UNAVAILABLE', '图片已撤回或当前不可访问。'],
  ['MEDIA_READ_TIMEOUT', readTimeoutMessage],
])
const thumbs = ref<Record<string, string>>({})
const thumbTickets = ref<Record<string, number>>({})
const decodedThumbs = reactive(new Set<string>())
const unverifiedThumbs = reactive(new Set<string>())
const gridSuspended = ref(false)
const previews = ref<Record<string, string>>({})
const previewFrame = ref({ ticket: 0, ready: false })
const original = ref<{ id: string, path: string, ticket: number, ready: boolean }>()
const failed = ref<Record<string, boolean>>({})
const current = ref(0)
const opened = ref(false)
const canZoom = computed(() => {
  const item = props.items[current.value]
  return opened.value && isActive() && !!item && !failed.value[`access:${item.id}`]
    && (!!thumbs.value[item.id] || previewFrame.value.ready || !!original.value?.ready)
})
const {
  zoomed,
  initialScale,
  zoomRevision,
  resetZoom,
  toggleZoom,
  onScale,
  startSwipe,
  cancelSwipe,
  endSwipe,
} = useGalleryGestures(opened, canZoom, step)
const activeFrames = computed(() => {
  const item = props.items[current.value]
  return item && opened.value ? [{ id: item.id, key: zoomRevision.value }] : []
})
const notice = ref('')
const savingId = ref('')
const savingProgress = ref(0)
const originalProgress = ref(0)
const pending = reactive(new Set<string>())
const readLimited = reactive(new Set<string>())
let epoch = 0
let loadEpoch = 0
let decodeTicket = 0
let borrowedPreviewId: string | undefined
let retainedPreview: { id: string, path: string } | undefined
const firstPreview = createDetailPreview(discardInaccessibleImage)
let previewTiming: WallMediaStageTimer | undefined
let originalTiming: WallMediaStageTimer | undefined
const instance = getCurrentInstance()?.proxy
const grid = useThumbnailGrid(props, {
  active: isActive,
  opened,
  skip: id => !!(thumbs.value[id] && !unverifiedThumbs.has(id)) || isFailed('thumb', id),
  load: id => load(id, 'thumb'),
})
const { layout } = grid

function isActive() {
  return props.active !== false && !gridSuspended.value
}

function clear(viewer = props.viewer) {
  cancelTimings()
  firstPreview.reset()
  resetZoom()
  epoch++
  loadEpoch++
  grid.reset()
  viewer.reset()
  pending.clear()
  readLimited.clear()
  thumbs.value = {}
  thumbTickets.value = {}
  decodedThumbs.clear()
  unverifiedThumbs.clear()
  previews.value = {}
  borrowedPreviewId = undefined
  retainedPreview = undefined
  previewFrame.value = { ticket: ++decodeTicket, ready: false }
  original.value = undefined
  failed.value = {}
  opened.value = false
  notice.value = ''
  savingId.value = ''
}

function cancelTimings() {
  previewTiming?.finish('cancelled')
  originalTiming?.finish('cancelled')
  previewTiming = undefined
  originalTiming = undefined
}

function cancelViewLoads() {
  loadEpoch++
  props.viewer.cancelLoads(true)
  for (const key of pending) {
    if (!key.startsWith('thumb:'))
      pending.delete(key)
  }
}

function preloadDetailPreview(id: string) {
  if (!props.preloadFirstPreview || !isActive() || opened.value || props.items.length < 2
    || props.items[0]?.id !== id || !props.viewer.revalidatePreviewFile) {
    return
  }
  firstPreview.prepare(id, props.postId, props.viewer)
}

function releaseImage(id: string, variant: 'thumb' | 'preview', viewer = props.viewer) {
  if (props.privateThumbnails && variant === 'preview') {
    const path = previews.value[id]
    if (borrowedPreviewId === id)
      borrowedPreviewId = undefined
    else if (path)
      viewer.release(path)
    delete previews.value[id]
    return
  }
  const path = thumbs.value[id]
  if (path)
    viewer.release(path)
  delete thumbs.value[id]
  delete thumbTickets.value[id]
  decodedThumbs.delete(id)
  unverifiedThumbs.delete(id)
  if (!props.privateThumbnails || borrowedPreviewId === id)
    delete previews.value[id]
  if (borrowedPreviewId === id) {
    borrowedPreviewId = undefined
    previewFrame.value.ready = false
  }
}

function releaseOriginal(viewer = props.viewer) {
  if (original.value)
    viewer.release(original.value.path)
  original.value = undefined
}

function releaseRetainedPreview(viewer = props.viewer) {
  if (retainedPreview)
    viewer.release(retainedPreview.path)
  retainedPreview = undefined
}

function retainCurrentPreview(nextId?: string) {
  const id = props.items[current.value]?.id
  // In fallback mode the grid owns the only lease for every opened preview.
  if (!props.privateThumbnails || !props.viewer.revalidatePreviewFile || !previewFrame.value.ready || !id || id === borrowedPreviewId
    || (nextId && retainedPreview?.id === nextId)) {
    return
  }
  const path = previews.value[id]
  if (!path)
    return
  // Keep one already decoded file for a fresh per-photo receipt check on return.
  releaseRetainedPreview()
  retainedPreview = { id, path }
  delete previews.value[id]
}

function releasePreviews() {
  cancelTimings()
  resetZoom()
  releaseOriginal()
  previewFrame.value = { ticket: ++decodeTicket, ready: false }
  if (props.privateThumbnails) {
    for (const id of Object.keys(previews.value)) releaseImage(id, 'preview')
  }
  previews.value = {}
}

function discardInaccessibleImage(id: string, code: string, viewer = props.viewer) {
  if (galleryAccessErrors.has(code)) {
    clear(viewer)
    for (const item of props.items)
      failed.value[`thumb:${item.id}`] = true
    return
  }
  if (opened.value && props.items[current.value]?.id === id)
    resetZoom()
  if (original.value?.id === id)
    releaseOriginal(viewer)
  if (retainedPreview?.id === id)
    releaseRetainedPreview(viewer)
  releaseImage(id, 'preview', viewer)
  releaseImage(id, 'thumb', viewer)
  failed.value[`preview:${id}`] = true
  failed.value[`thumb:${id}`] = true
  failed.value[`access:${id}`] = true
  if (code === 'MEDIA_UNAVAILABLE' && !props.local)
    emit('checkPostAccess')
}

function offersOriginal(id: string) {
  const item = props.items[current.value]
  return isActive() && opened.value && item?.id === id && item.originalAvailable === true && !failed.value[`access:${id}`]
}

function canLoadOriginal(id: string) {
  return offersOriginal(id) && !original.value && !pending.has(`original:${id}`)
    && (!!previews.value[id] || isFailed('preview', id))
}

function canHoldCover() {
  return props.items.slice(0, layout.value.columns).some(({ id }) => decodedThumbs.has(id) && !unverifiedThumbs.has(id))
}

function suspendGrid() {
  if (gridSuspended.value)
    return
  gridSuspended.value = true
  epoch++
  loadEpoch++
  props.viewer.cancelPending()
  opened.value = false
  firstPreview.release()
  releasePreviews()
  releaseRetainedPreview()
  pending.clear()
  savingId.value = ''
  notice.value = ''
  grid.reset()
  const firstRow = props.items.slice(0, layout.value.columns)
  for (const id of Object.keys(thumbs.value)) {
    if (decodedThumbs.has(id) && firstRow.some(item => item.id === id))
      unverifiedThumbs.add(id)
    else
      releaseImage(id, 'thumb')
  }
}

async function maskCommitted() {
  if (!instance)
    return false
  // Set the mask in this component before waiting for the WeChat view update.
  suspendGrid()
  await instance.$nextTick()
  return true
}

defineExpose({ canHoldCover, maskCommitted })

async function load(id: string, variant: MediaVariant) {
  const request = `${variant}:${id}`
  const heldPath = variant === 'thumb' && unverifiedThumbs.has(id) ? thumbs.value[id] : undefined
  if ((props.inline && (!props.privateThumbnails || props.inViewport === false))
    || (variant !== 'thumb' && (!opened.value || props.items[current.value]?.id !== id))
    || !isActive() || !props.items.some(item => item.id === id) || pending.has(request)
    || (variant === 'original' && !canLoadOriginal(id))
    || (variant === 'thumb' && thumbs.value[id] && !heldPath) || (variant === 'preview' && previews.value[id])) {
    return
  }
  const currentEpoch = () => variant === 'thumb' ? epoch : loadEpoch
  const version = currentEpoch()
  const viewer = props.viewer
  pending.add(request)
  readLimited.delete(request)
  failed.value[request] = false
  if (variant === 'original') {
    originalTiming = props.diagnostic?.start('original', current.value)
    notice.value = ''
    originalProgress.value = 0
  }
  try {
    // The single-photo layout spans most of the card. Ask for its display
    // copy directly, while multi-photo grids only fetch small thumbnails.
    const gridVariant = variant === 'thumb' && props.items.length === 1 ? 'preview' : variant
    if (heldPath) {
      await viewer.recheckGrid({ postId: props.postId, assetId: id, variant: gridVariant }, heldPath)
      if (version === currentEpoch() && isActive() && thumbs.value[id] === heldPath && !failed.value[`access:${id}`]) {
        unverifiedThumbs.delete(id)
        const index = props.items.findIndex(item => item.id === id)
        if (index >= 0)
          props.diagnostic?.firstGridImage(index, 'retained')
      }
      return
    }
    const usingPreparation = variant === 'preview' && firstPreview.id === id
    const prepared = usingPreparation ? await firstPreview.take(id, viewer) : undefined
    if (usingPreparation && (version !== currentEpoch() || failed.value[`access:${id}`])) {
      if (prepared)
        viewer.release(prepared)
      return
    }
    const path = prepared ?? await viewer.load({ postId: props.postId, assetId: id, variant: gridVariant }, (percent) => {
      if (variant === 'original' && version === loadEpoch)
        originalProgress.value = percent
    }, variant === 'thumb')
    if (version !== currentEpoch() || !isActive() || (variant !== 'thumb' && (!opened.value || props.items[current.value]?.id !== id))) {
      viewer.release(path)
      return
    }
    delete failed.value[`access:${id}`]
    if (variant === 'original') {
      originalTiming?.fileReady()
      const alreadyDecoded = previews.value[id] === path && previewFrame.value.ready
      original.value = { id, path, ticket: ++decodeTicket, ready: alreadyDecoded }
      if (alreadyDecoded)
        originalTiming?.finish('ok', 'reused')
      notice.value = ''
      return
    }
    if (variant === 'preview') {
      if (retainedPreview?.id === id)
        releaseRetainedPreview(viewer)
      previewTiming?.fileReady()
    }
    if (props.privateThumbnails && variant === 'preview') {
      delete failed.value[`thumb:${id}`]
      previews.value = { [id]: path }
      return
    }
    const previous = thumbs.value[id]
    if (previous === path) {
      viewer.release(path)
    }
    else {
      if (previous)
        viewer.release(previous)
      decodedThumbs.delete(id)
      thumbTickets.value[id] = ++decodeTicket
      thumbs.value[id] = path
    }
    // The grid owns exactly one lease per image. This component's modal only
    // borrows that path, and cannot outlive the same grid/scope.
    if (variant === 'preview')
      previews.value = { [id]: path }
  }
  catch (error) {
    if (version === currentEpoch() && (error as { name?: string } | null)?.name !== 'AbortError') {
      if (variant === 'preview')
        previewTiming?.finish('failed')
      else if (variant === 'original')
        originalTiming?.finish('failed')
      const code = errorCode(error)
      if (mediaAccessErrors.has(code)) {
        discardInaccessibleImage(id, code, viewer)
      }
      else {
        if (variant !== 'original')
          releaseImage(id, variant, viewer)
        failed.value[request] = true
        if (readLimitErrors.has(code)) {
          readLimited.add(request)
          if (variant !== 'thumb')
            notice.value = readLimitMessage
        }
        else if (variant === 'original' && code === 'MEDIA_READ_TIMEOUT') {
          notice.value = readTimeoutMessage
        }
      }
    }
  }
  finally {
    if (version === currentEpoch()) {
      if (variant === 'preview' && firstPreview.id === id)
        firstPreview.release()
      pending.delete(request)
    }
  }
}

function thumbDecoded(id: string, success: boolean, event: { currentTarget?: { dataset?: Record<string, unknown> } }) {
  if (!thumbs.value[id] || thumbTickets.value[id] !== Number(event.currentTarget?.dataset?.ticket))
    return
  if (!success) {
    imageError(id, 'thumb')
    return
  }
  decodedThumbs.add(id)
  if (!isActive() || unverifiedThumbs.has(id))
    return
  preloadDetailPreview(id)
  if (props.diagnostic) {
    const index = props.items.findIndex(item => item.id === id)
    if (index >= 0 && (!props.inline || props.inViewport !== false))
      props.diagnostic.firstGridImage(index, 'decoded')
  }
}

function imageError(id: string, variant: 'thumb' | 'preview') {
  if (variant === 'preview') {
    previewFrame.value.ready = false
    if (borrowedPreviewId === id) {
      releaseImage(id, 'thumb')
      failed.value[`thumb:${id}`] = true
    }
  }
  else if (borrowedPreviewId === id) {
    previewTiming?.finish('failed')
    failed.value[`preview:${id}`] = true
  }
  releaseImage(id, variant)
  failed.value[`${variant}:${id}`] = true
}

function previewDecoded(id: string, success: boolean, event: { currentTarget?: { dataset?: Record<string, unknown> } }) {
  if (!opened.value || props.items[current.value]?.id !== id || !previews.value[id]
    || previewFrame.value.ticket !== Number(event.currentTarget?.dataset?.ticket)) {
    return
  }
  // When an authorized original resolves to the displayed file, keep one native image.
  const shared = original.value?.id === id && original.value.path === previews.value[id]
  if (success) {
    previewFrame.value.ready = true
    previewTiming?.finish('ok', 'decoded')
    if (shared && original.value) {
      original.value.ready = true
      originalTiming?.finish('ok', 'reused')
    }
  }
  else {
    previewTiming?.finish('failed')
    if (shared) {
      originalTiming?.finish('failed')
      releaseOriginal()
      failed.value[`original:${id}`] = true
    }
    imageError(id, 'preview')
  }
}

async function loadSlide(id: string, thumbnail: Promise<void> | undefined) {
  const version = loadEpoch
  if (thumbnail) {
    await thumbnail
    if (version !== loadEpoch)
      return
    if (failed.value[`access:${id}`]) {
      previewTiming?.finish('failed')
      return
    }
    // The grid's one-photo cover already requested this exact clear variant.
    const cover = props.items.length === 1 && thumbs.value[id]
    if (cover) {
      borrowedPreviewId = id
      previewTiming?.fileReady()
      previews.value = { [id]: cover }
      return
    }
  }
  await load(id, 'preview')
}

function originalDecoded(id: string, success: boolean, event: { currentTarget?: { dataset?: Record<string, unknown> } }) {
  const image = original.value
  if (!image || image.id !== id || image.ticket !== Number(event.currentTarget?.dataset?.ticket))
    return
  if (success) {
    image.ready = true
    originalTiming?.finish('ok', 'decoded')
    return
  }
  releaseOriginal()
  originalTiming?.finish('failed')
  failed.value[`original:${id}`] = true
}

function open(index: number) {
  const item = props.items[index]
  if (!isActive() || !item || !Number.isSafeInteger(index) || unverifiedThumbs.has(item.id))
    return
  if (props.inline && (props.inViewport === false || !props.privateThumbnails))
    return
  if (opened.value && current.value === index && (previews.value[item.id] || pending.has(`preview:${item.id}`) || pending.has(`thumb:${item.id}`)))
    return
  const thumbnail = grid.pending(item.id)
  const promoted = props.viewer.prioritizePreview(item.id)
  const leavingPrepared = firstPreview.id !== undefined && firstPreview.id !== item.id
  if (leavingPrepared)
    firstPreview.release()
  if (opened.value)
    retainCurrentPreview(item.id)
  if (opened.value || leavingPrepared)
    cancelViewLoads()
  releasePreviews()
  notice.value = ''
  current.value = index
  opened.value = true
  previewTiming = props.diagnostic?.start('clear-preview', index)
  void loadSlide(item.id, promoted ? undefined : thumbnail)
}

function close() {
  if (!opened.value)
    return
  retainCurrentPreview()
  firstPreview.release()
  opened.value = false
  notice.value = ''
  cancelViewLoads()
  releasePreviews()
  grid.resume()
}

function step(delta: number) {
  if (opened.value)
    open(current.value + delta)
}

function loadingThumbnail(id: string) {
  if (isActive() && opened.value && props.items[current.value]?.id === id && !previewFrame.value.ready
    && !failed.value[`access:${id}`] && thumbs.value[id] !== previews.value[id]) {
    return thumbs.value[id]
  }
}

function canSave(id: string) {
  return !savingId.value && isActive() && opened.value && props.items[current.value]?.id === id
    && (!!previews.value[id] || (original.value?.id === id && original.value.ready))
}

function offerSave(id: string) {
  if (!canSave(id))
    return
  const version = loadEpoch
  uni.showActionSheet({
    itemList: [props.browserDownload ? '下载图片' : '保存图片'],
    success: ({ tapIndex }) => {
      if (tapIndex === 0 && version === loadEpoch)
        void save(id)
    },
  })
}

async function save(id: string) {
  if (!canSave(id))
    return
  const version = epoch
  const slide = loadEpoch
  const timing = props.diagnostic?.start('save', current.value)
  savingId.value = id
  savingProgress.value = 0
  notice.value = ''
  try {
    const originalPath = original.value?.id === id && original.value.ready ? original.value.path : undefined
    await props.viewer.save(props.postId, id, originalPath ? 'original' : 'preview', (percent) => {
      if (percent === 100)
        timing?.fileReady()
      if (version === epoch && slide === loadEpoch)
        savingProgress.value = percent
    }, originalPath ?? previews.value[id])
    timing?.finish('ok')
    if (version === epoch && slide === loadEpoch)
      notice.value = props.browserDownload ? '已开始下载，可在浏览器下载记录中查看。' : '图片已保存到相册。'
  }
  catch (error) {
    const cancelled = (error as { name?: string } | null)?.name === 'AbortError'
    timing?.finish(cancelled ? 'cancelled' : 'failed')
    if (cancelled || version !== epoch)
      return
    const code = errorCode(error)
    if (mediaAccessErrors.has(code)) {
      if (pending.has(`preview:${id}`) || pending.has(`thumb:${id}`) || pending.has(`original:${id}`))
        cancelViewLoads()
      discardInaccessibleImage(id, code)
    }
    if (slide === loadEpoch)
      notice.value = readLimitErrors.has(code) ? readLimitMessage : saveErrors.get(code) ?? '保存失败，请稍后重试。'
  }
  finally {
    if (version === epoch)
      savingId.value = ''
  }
}

function isFailed(variant: MediaVariant, id: string) {
  return failed.value[`${variant}:${id}`]
}

watch([
  () => props.scopeKey,
  () => props.postId,
  () => props.viewer,
  () => props.items.map(item => `${item.id}:${item.originalAvailable === true}`).join(','),
  () => props.active,
  () => props.privateThumbnails,
  () => props.inline,
] as const, (_, previous) => {
  clear(previous?.[2])
  void grid.observe()
}, { immediate: true, flush: 'sync' })
watch(() => props.inline && !!thumbs.value[props.items[0]?.id ?? ''], loaded => emit('coverReady', !!loaded), { flush: 'sync' })
watch(() => props.suspended, (suspended) => {
  if (suspended) {
    suspendGrid()
  }
  else {
    gridSuspended.value = false
    void grid.observe()
  }
}, { flush: 'sync' })
watch(() => props.inViewport, (visible) => {
  if (props.inline && visible === false) {
    close()
    props.viewer.cancelLoads()
  }
  else if (props.inline && visible) {
    void grid.observe()
  }
}, { flush: 'sync' })
watch(() => props.diagnostic, (entry) => {
  const index = props.items.findIndex(item => decodedThumbs.has(item.id) && !unverifiedThumbs.has(item.id))
  if (entry && index >= 0)
    entry.firstGridImage(index, 'retained')
})
onUnmounted(() => clear())
</script>

<template>
  <view v-if="items.length" :class="inline ? 'feed-media' : 'post-media'">
    <view class="post-media-grid" :style="layout.grid">
      <button
        v-for="(item, index) in items" :key="item.id" class="post-media-cell"
        :class="index % layout.columns === 0 ? `post-media-row-${index / layout.columns}` : undefined" :style="layout.cell" :disabled="active === false || gridSuspended || unverifiedThumbs.has(item.id)"
        :aria-label="`查看第 ${index + 1} 张图片，共 ${items.length} 张`" @tap.stop="open(index)" @longpress.stop="open(index)"
      >
        <image
          v-if="thumbs[item.id]" class="post-media-image" mode="aspectFill" :lazy-load="index >= layout.columns"
          :class="{ 'post-media-withheld': gridSuspended || unverifiedThumbs.has(item.id), 'post-media-ready': animate && !index && !gridSuspended && !unverifiedThumbs.has(item.id) && decodedThumbs.has(item.id) }"
          :src="thumbs[item.id]" :data-ticket="thumbTickets[item.id]" @load="thumbDecoded(item.id, true, $event)" @error="thumbDecoded(item.id, false, $event)"
        />
        <text v-else-if="readLimited.has(`thumb:${item.id}`)" class="post-media-placeholder">今日读图已达上限</text>
        <text v-else-if="isFailed('preview', item.id) || isFailed('thumb', item.id)" class="post-media-placeholder">重试加载</text>
        <text v-else-if="!privateThumbnails" class="post-media-placeholder">查看图片</text>
        <text v-if="layout.longPhoto" class="long-photo">长图</text>
      </button>
    </view>
    <PostMediaViewerFrame v-if="!inline || opened" :inline="inline === true" :opened="opened" @close="close">
      <view v-if="opened" class="media-viewer" @tap.stop>
        <view class="media-viewer-header">
          <button class="media-viewer-button media-viewer-close" @tap="close">
            关闭
          </button>
          <text v-if="items.length > 1" class="media-viewer-count">{{ current + 1 }} / {{ items.length }}</text>
          <button v-if="canZoom" class="media-viewer-button media-viewer-zoom" :aria-label="zoomed ? '还原图片大小' : '放大图片'" @tap="toggleZoom">
            {{ zoomed ? '还原' : '放大' }}
          </button>
        </view>
        <view class="media-viewer-stage">
          <view v-for="item in activeFrames" :key="item.key" class="media-viewer-slide">
            <movable-area
              class="media-viewer-movable" scale-area
              @touchstart="startSwipe" @touchend="endSwipe" @touchcancel="cancelSwipe"
            >
              <movable-view
                class="media-viewer-movable media-viewer-content" direction="all" scale :scale-min="1" :scale-max="4" :scale-value="initialScale"
                :animation="false" :data-frame="item.key" @scale="onScale"
              >
                <image
                  v-if="loadingThumbnail(item.id)" class="media-viewer-image" mode="aspectFit"
                  :src="loadingThumbnail(item.id)" @error="imageError(item.id, 'thumb')"
                />
                <image
                  v-if="previews[item.id]" :key="previewFrame.ticket" class="media-viewer-image media-viewer-preview" mode="aspectFit"
                  :class="{ 'media-viewer-decoding': loadingThumbnail(item.id) }" :data-ticket="previewFrame.ticket"
                  :src="previews[item.id]" @longpress="offerSave(item.id)" @load="previewDecoded(item.id, true, $event)" @error="previewDecoded(item.id, false, $event)"
                />
                <view v-if="original && original.id === item.id && original.path !== previews[item.id]" :key="original.ticket" class="media-viewer-original" :class="{ 'media-viewer-original-ready': original.ready }">
                  <image
                    class="media-viewer-image" mode="aspectFit" :src="original.path" :data-ticket="original.ticket" @longpress="offerSave(item.id)"
                    @load="originalDecoded(item.id, true, $event)" @error="originalDecoded(item.id, false, $event)"
                  />
                </view>
              </movable-view>
            </movable-area>
            <button v-if="isFailed('preview', item.id) && !readLimited.has(`preview:${item.id}`) && !original?.ready" class="media-viewer-button media-viewer-retry" @tap="open(current)">
              {{ local ? '本机图片丢失或损坏，点此重试' : '图片加载失败，重试' }}
            </button>
            <text v-if="!isFailed('preview', item.id) && !previewFrame.ready && !original?.ready" class="media-viewer-loading">
              {{ loadingThumbnail(item.id) ? '正在加载清晰图片' : '图片加载中' }}
            </text>
          </view>
        </view>
        <view class="media-viewer-footer">
          <text v-if="notice" class="media-viewer-notice" role="status">{{ notice }}</text>
          <view class="media-viewer-actions">
            <button v-if="items.length > 1" class="media-viewer-button" :class="{ 'media-viewer-button-disabled': current === 0 }" :disabled="current === 0" @tap="step(-1)">
              上一张
            </button>
            <button
              v-if="items[current] && offersOriginal(items[current].id)" class="media-viewer-button"
              :disabled="!canLoadOriginal(items[current].id)" @tap="load(items[current].id, 'original')"
            >
              {{ original && original.ready ? '已显示原图' : original ? '显示原图中' : pending.has(`original:${items[current].id}`) ? (originalProgress ? `原图 ${originalProgress}%` : '原图加载中') : isFailed('original', items[current].id) ? '重试原图' : '查看原图' }}
            </button>
            <button v-if="items[current]" class="media-viewer-button media-viewer-save" :class="{ 'media-viewer-button-disabled': !canSave(items[current].id) }" :disabled="!canSave(items[current].id)" @tap="save(items[current].id)">
              {{ savingId === items[current].id ? (savingProgress >= 100 ? (browserDownload ? '开始下载' : '写入相册中') : savingProgress ? `下载 ${savingProgress}%` : '正在准备') : browserDownload ? '下载图片' : '保存图片' }}
            </button>
            <button v-if="items.length > 1" class="media-viewer-button" :class="{ 'media-viewer-button-disabled': current >= items.length - 1 }" :disabled="current >= items.length - 1" @tap="step(1)">
              下一张
            </button>
          </view>
        </view>
      </view>
    </PostMediaViewerFrame>
  </view>
</template>

<style scoped>
.post-media-withheld { opacity: 0; }
.post-media-ready { animation: reveal-cover 135ms ease-out; }
@keyframes reveal-cover { from { opacity: .68; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .post-media-ready { animation: none; } }
.post-media-grid {
  display: grid;
  gap: 6rpx;
  margin-top: 12rpx;
}

.post-media-cell {
  position: relative;
  display: block;
  width: 100%;
  height: 0;
  margin: 0;
  padding: 100% 0 0;
  border: 0;
  overflow: hidden;
  border-radius: 10rpx;
  background: var(--ny-surface-soft, #f4f2f6);
}

.post-media-cell::after { border: 0; }
.long-photo { position: absolute; bottom: 10rpx; right: 10rpx; padding: 3rpx 10rpx; border-radius: 6rpx; background: rgba(25, 20, 30, .75); color: white; font-size: 22rpx; line-height: 1.4; }

.post-media-image {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
}

.post-media-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  margin: 0;
  padding: 0 8rpx;
  background: transparent;
  color: var(--ny-ink-secondary);
  font-size: 26rpx;
}

.post-media-placeholder::after { border: 0; }

.media-viewer {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: #141316;
  color: #f7f5f9;
}

/* #ifdef H5 */
.media-viewer {
  position: fixed;
  inset: 0;
  z-index: 1000;
  height: auto;
}
/* #endif */

.media-viewer-header {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  flex-shrink: 0;
  align-items: center;
  padding: 12rpx 24rpx;
}

.media-viewer-count {
  font-size: 28rpx;
  font-variant-numeric: tabular-nums;
}

.media-viewer-stage {
  flex: 1 1 0;
  width: 100%;
  min-height: 0;
}

.media-viewer-slide {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  overflow: hidden;
}

.media-viewer-movable {
  width: 100%;
  height: 100%;
}

.media-viewer-content {
  padding: 8rpx 24rpx;
  box-sizing: border-box;
}

.media-viewer-image {
  display: block;
  width: 100%;
  height: 100%;
}

.media-viewer-preview {
  position: absolute;
  top: 8rpx;
  left: 24rpx;
  width: calc(100% - 48rpx);
  height: calc(100% - 16rpx);
}

.media-viewer-decoding { opacity: 0; pointer-events: none; }
.media-viewer-retry { position: absolute; }

.media-viewer-original {
  position: absolute;
  inset: 8rpx 24rpx;
  opacity: 0;
  pointer-events: none;
}

.media-viewer-original-ready {
  background: #141316;
  opacity: 1;
  pointer-events: auto;
}

.media-viewer-loading {
  position: absolute;
  bottom: 16rpx;
  padding: 8rpx 20rpx;
  border-radius: 999rpx;
  background: #25232a;
  color: #f7f5f9;
  font-size: 24rpx;
}

.media-viewer-footer {
  flex-shrink: 0;
  padding: 16rpx 24rpx calc(20rpx + env(safe-area-inset-bottom));
}

.media-viewer-notice {
  display: block;
  margin: 0 0 14rpx;
  color: #e4dce9;
  font-size: 26rpx;
  text-align: center;
}

.media-viewer-actions {
  display: flex;
  justify-content: center;
  gap: 16rpx;
}

.media-viewer-button {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 88rpx;
  margin: 0;
  padding: 0 24rpx;
  border: 0;
  border-radius: 16rpx;
  background: #302d35;
  color: #f7f5f9;
  font-size: 28rpx;
  font-weight: 500;
  line-height: 1.25;
}

.media-viewer-button::after { border: 0; }
.media-viewer-close { justify-self: start; }
.media-viewer-zoom { grid-column: 3; justify-self: end; }
.media-viewer-actions .media-viewer-button { flex: 0 1 228rpx; min-width: 0; padding: 0 12rpx; }
.media-viewer-save { background: #f1e8f8; color: #2b2037; }
.media-viewer-button.media-viewer-button-disabled { background: #211f24; color: #a19aa8; }
</style>
