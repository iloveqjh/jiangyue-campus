<script setup lang="ts">
import type { MediaAbortController, MediaAbortSignal } from '../../services/media/cancellation'
import { onHide } from '@dcloudio/uni-app'
import { computed, getCurrentInstance, onUnmounted, ref, watch } from 'vue'
import PostPhotoGrid from '../../components/media/PostPhotoGrid.vue'
import { createResourcePreview } from '../../components/resource-preview'
import { createWeChatMediaFiles, weChatMediaFailure } from '../../services/media-files'
import { createMediaAbortController } from '../../services/media/cancellation'
import { movePhotoTo } from '../../services/media/photo-order'
import { reducedMotion } from '../../utils/motion'
import { isPlacePhotoThumbnail, materialPlacePhotoLimit, placePhotoPreviewLimit, placePhotoPreviewPaths, placePhotoThumbnailBytes, placePhotoThumbnailEdge, updatePlacePhotoPreview } from './place-photo-preview'

// Scope belongs to the current local editor and must change when its identity changes.
const props = defineProps<{ scope: string, cloud?: boolean, disabled?: boolean, photoMode?: 'review', uploaded?: number }>()
const album = createResourcePreview()
const photos = ref<string[]>([])
const tiles = computed(() => photos.value.map(path => ({ key: path, path })))
const picking = ref(false)
const capturing = ref(false)
const hasSelection = computed(() => picking.value || capturing.value || photos.value.length > 0)
const captureDone = ref(0)
const completed = computed(() => capturing.value ? captureDone.value : props.uploaded)
const message = ref('')
const limit = computed(() => props.cloud ? materialPlacePhotoLimit : placePhotoPreviewLimit)
const remaining = computed(() => limit.value - photos.value.length)
const canPick = computed(() => !!props.scope && !props.disabled && !picking.value && !capturing.value && remaining.value > 0)
const wechat = process.env.UNI_PLATFORM === 'mp-weixin'
const instance = getCurrentInstance()
let version = 0
let captureController: MediaAbortController | undefined
const preparedPhotos = new Map<string, string>()

function release(path: string) {
  // The WeChat chooser owns and expires its read-only paths.
  if (!wechat && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function')
    URL.revokeObjectURL(path)
}

function clear() {
  album.close()
  version++
  captureController?.abort()
  captureController = undefined
  preparedPhotos.clear()
  for (const path of photos.value)
    release(path)
  photos.value = []
  message.value = ''
  picking.value = false
  capturing.value = false
  captureDone.value = 0
}

watch([() => props.scope, () => props.cloud], clear, { flush: 'sync' })
onHide(album.close)
onUnmounted(clear)

function choose() {
  if (!canPick.value)
    return
  const current = ++version
  picking.value = true
  message.value = ''
  const count = remaining.value
  function accept(paths: unknown) {
    const chosen = placePhotoPreviewPaths(paths, wechat, Infinity)
    if (current !== version) {
      for (const path of chosen.filter(path => !photos.value.includes(path)))
        release(path)
      return
    }
    picking.value = false
    const previousCount = photos.value.length
    const next = updatePlacePhotoPreview(photos.value, chosen, wechat, limit.value)
    for (const path of chosen.filter(path => !next.includes(path)))
      release(path)
    photos.value = next
    if (!chosen.length)
      message.value = '没有读到选中的照片，请重新选择。'
    else if (next.length === previousCount)
      message.value = '选中的照片已经添加。'
  }
  function failed(cause: unknown) {
    if (current !== version)
      return
    picking.value = false
    switch (weChatMediaFailure(cause)) {
      case 'cancelled': return
      case 'privacy':
        message.value = '请先同意小程序隐私保护指引，再选择照片。'
        break
      case 'undeclared':
        message.value = '此预览暂无法调用微信相册。'
        break
      case 'permission':
        message.value = '微信暂时没有相册或相机权限，请检查手机设置后重试。'
        break
      default: message.value = '暂时无法打开相册或相机，请重试。'
    }
  }
  try {
    // #ifdef MP-WEIXIN
    if (typeof wx !== 'undefined' && typeof wx.chooseMedia === 'function') {
      wx.chooseMedia({
        count,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        sizeType: ['compressed'],
        success: result => accept(result.tempFiles?.map(file => file.tempFilePath)),
        fail: failed,
      })
      return
    }
    // #endif
    uni.chooseImage({
      count,
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: result => accept(result.tempFilePaths),
      fail: failed,
    })
  }
  catch (error) {
    failed(error)
  }
}

function move(from: string, to: string) {
  if (props.disabled || capturing.value || picking.value)
    return
  const next = movePhotoTo(photos.value, from, to)
  if (next)
    photos.value = next
}

function remove(path: string) {
  if (props.disabled || capturing.value || picking.value)
    return
  photos.value = photos.value.filter(photo => photo !== path)
  preparedPhotos.delete(path)
  message.value = ''
  release(path)
}

function preview(path: string) {
  if (!props.disabled && !capturing.value && !picking.value && photos.value.includes(path))
    album.open({ current: path, urls: photos.value })
}

function compressionCanvas() {
  return new Promise<WechatMiniprogram.Canvas | undefined>((resolve) => {
    const component = instance?.proxy
    if (!component) {
      resolve(undefined)
      return
    }
    const timer = setTimeout(resolve, 1500, undefined)
    uni.createSelectorQuery().in(component).select('#place-photo-compression').fields({ node: true }, (result) => {
      clearTimeout(timer)
      resolve((result as { node?: WechatMiniprogram.Canvas } | null)?.node)
    }).exec()
  })
}

async function localThumbnail(path: string, signal: MediaAbortSignal, sources: ReadonlySet<string>): Promise<string> {
  const qualities = [76, 55, 35]
  const unavailable = new Error('有照片无法保存在本机，可移除后再提交。')
  if (wechat) {
    const files = createWeChatMediaFiles(compressionCanvas)
    const { width, height, orientation } = await files.measure(path, signal)
    for (const quality of qualities) {
      let prepared: Awaited<ReturnType<typeof files.compressedCopy>> | undefined
      try {
        prepared = await files.compressedCopy(path, placePhotoThumbnailEdge, width, height, signal, quality, sources, orientation, placePhotoThumbnailBytes)
        if (prepared.mime !== 'image/jpeg' || prepared.size > placePhotoThumbnailBytes)
          continue
        const bytes = await files.read(prepared.tempFilePath, 0, prepared.size, signal)
        const thumbnail = `data:image/jpeg;base64,${wx.arrayBufferToBase64(new Uint8Array(bytes).buffer)}`
        if (bytes.length === prepared.size && isPlacePhotoThumbnail(thumbnail))
          return thumbnail
      }
      catch {
        signal.throwIfAborted()
      }
      finally {
        if (prepared)
          files.remove(prepared.tempFilePath)
      }
    }
    throw unavailable
  }

  const image = new Image()
  image.src = path
  await image.decode()
  signal.throwIfAborted()
  const scale = Math.min(1, placePhotoThumbnailEdge / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context)
    throw unavailable
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  for (const quality of qualities) {
    const thumbnail = canvas.toDataURL('image/jpeg', quality / 100)
    if (isPlacePhotoThumbnail(thumbnail))
      return thumbnail
  }
  throw unavailable
}

async function capture() {
  if (capturing.value || picking.value)
    throw new Error('照片还在处理中，请稍后再试。')
  if (!props.scope || !photos.value.length)
    return []
  const controller = createMediaAbortController()
  captureController = controller
  capturing.value = true
  captureDone.value = 0
  const sources = new Set(photos.value)
  try {
    const result: string[] = []
    for (const path of sources) {
      try {
        const photo = preparedPhotos.get(path) ?? await localThumbnail(path, controller.signal, sources)
        controller.signal.throwIfAborted()
        preparedPhotos.set(path, photo)
        result.push(photo)
        captureDone.value = result.length
      }
      catch {
        controller.signal.throwIfAborted()
        throw new Error(`第 ${result.length + 1} 张照片无法处理，可以重试或换一张。`)
      }
    }
    controller.signal.throwIfAborted()
    return result
  }
  finally {
    if (captureController === controller) {
      captureController = undefined
      capturing.value = false
    }
  }
}

defineExpose({ capture, hasSelection })
</script>

<template>
  <view class="place-photos">
    <view class="place-photos-heading">
      <text class="place-photos-title">{{ photoMode === 'review' ? '评价照片（选填）' : cloud ? '投稿照片（选填）' : '本机照片预览' }}</text>
      <text class="place-photos-count" aria-live="polite">已选 {{ photos.length }}/{{ limit }} 张</text>
    </view>
    <PostPhotoGrid
      v-if="photos.length" :photos="tiles" :disabled="disabled || capturing || picking" removable previewable
      @move="move" @remove="remove" @preview="preview"
    />
    <button v-if="remaining > 0" class="place-photos-add" hover-class="ny-pressed" :disabled="!canPick" @tap="choose">
      <text class="place-photos-plus" aria-hidden="true">+</text>
      <text>{{ picking ? '正在打开' : photos.length ? '继续添加' : '添加照片' }}</text>
    </button>
    <view v-if="completed !== undefined" class="photo-progress" :class="{ moving: !reducedMotion }" aria-hidden="true">
      <view v-for="(path, index) in photos" :key="path" class="photo-step" :class="{ done: index < completed }" />
    </view>
    <text v-if="capturing" class="place-photos-hint" role="status">正在处理照片 {{ captureDone }}/{{ photos.length }} 张</text>
    <text v-else-if="message" class="place-photos-hint" role="status">{{ message }}</text>
    <text v-else class="place-photos-hint">{{ photoMode === 'review' ? '随评价公开。' : cloud ? '经审核后可公开查看。' : '仅在这台设备查看。' }}</text>
    <!-- #ifdef MP-WEIXIN -->
    <canvas id="place-photo-compression" type="2d" class="place-photos-canvas" />
    <!-- #endif -->
  </view>
</template>

<style scoped>
.place-photos { display: flex; flex-direction: column; align-items: flex-start; gap: 12rpx; }
.place-photos-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8rpx 14rpx; width: 100%; }
.place-photos-title { color: var(--ny-ink); font-weight: 600; }
.place-photos-count, .place-photos-hint { color: var(--ny-ink-secondary); font-size: 24rpx; }
.place-photos-count { font-variant-numeric: tabular-nums; }
.place-photos-add { display: flex; align-items: center; justify-content: center; gap: 10rpx; width: 100%; min-height: 44px; border: 1rpx dashed var(--ny-line); background: var(--ny-surface); color: var(--ny-purple); font-size: 26rpx; line-height: 1.3; }
.place-photos-plus { font-size: 42rpx; font-weight: 400; line-height: 1; }
.place-photos-add::after { border: 0; }
.photo-progress { display: flex; gap: 4px; width: 100%; }
.photo-step { flex: 1; height: 4px; background: var(--ny-line); border-radius: 4px; }
.photo-step.done { background: var(--ny-purple); }
.moving .photo-step.done { transform-origin: left; animation: photo-confirmed var(--ny-motion-fast) var(--ny-motion-out); }
@keyframes photo-confirmed { from { transform: scaleX(0); } to { transform: scaleX(1); } }
.place-photos-canvas { position: fixed; top: -10000px; left: -10000px; width: 1px; height: 1px; }
</style>
