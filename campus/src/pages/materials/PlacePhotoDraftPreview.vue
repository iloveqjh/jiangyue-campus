<script setup lang="ts">
import type { MediaAbortController, MediaAbortSignal } from '../../services/media/cancellation'
import { computed, getCurrentInstance, onUnmounted, ref, watch } from 'vue'
import { createWeChatMediaFiles, weChatMediaFailure } from '../../services/media-files'
import { createMediaAbortController } from '../../services/media/cancellation'
import { isPlacePhotoThumbnail, materialPlacePhotoLimit, placePhotoPreviewLimit, placePhotoPreviewPaths, placePhotoThumbnailBytes, placePhotoThumbnailEdge, updatePlacePhotoPreview } from './place-photo-preview'

// Scope belongs to the current local editor and must change when its identity changes.
const props = defineProps<{ scope: string, cloud?: boolean, disabled?: boolean, photoMode?: 'review' }>()
const photos = ref<string[]>([])
const picking = ref(false)
const capturing = ref(false)
const hasSelection = computed(() => picking.value || capturing.value || photos.value.length > 0)
const captureDone = ref(0)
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

function remove(path: string) {
  if (props.disabled || capturing.value || picking.value)
    return
  photos.value = photos.value.filter(photo => photo !== path)
  preparedPhotos.delete(path)
  message.value = ''
  release(path)
}

function preview(path: string) {
  uni.previewImage({ current: path, urls: photos.value })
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
    <view class="place-photos-grid">
      <view v-for="(path, index) in photos" :key="path" class="place-photos-item">
        <button class="place-photos-open" :aria-label="`预览第 ${index + 1} 张照片`" :disabled="disabled || capturing || picking" @tap="preview(path)">
          <image :src="path" mode="aspectFill" lazy-load class="place-photos-thumb" />
        </button>
        <button class="place-photos-remove" :aria-label="`移除第 ${index + 1} 张照片`" :disabled="disabled || capturing || picking" @tap="remove(path)">
          <text class="place-photos-remove-icon" aria-hidden="true">×</text>
        </button>
      </view>
      <view v-if="remaining > 0" class="place-photos-item">
        <button class="place-photos-add" :disabled="!canPick" @tap="choose">
          <text class="place-photos-plus" aria-hidden="true">+</text>
          <text>{{ picking ? '正在打开' : photos.length ? '继续添加' : '添加照片' }}</text>
        </button>
      </view>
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
.place-photos-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12rpx; width: 100%; }
.place-photos-item { position: relative; min-width: 0; height: 0; padding-bottom: 100%; }
.place-photos-open, .place-photos-add { position: absolute; top: 0; left: 0; width: 100%; height: 100%; padding: 0; border-radius: 12rpx; overflow: hidden; }
.place-photos-thumb { display: block; width: 100%; height: 100%; }
.place-photos-add { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6rpx; border: 1rpx dashed var(--ny-line); background: var(--ny-surface); color: var(--ny-purple); font-size: 24rpx; line-height: 1.3; }
.place-photos-plus { font-size: 42rpx; font-weight: 400; line-height: 1; }
.place-photos-remove { position: absolute; top: 0; right: 0; display: flex; justify-content: flex-end; align-items: flex-start; min-width: 44px; width: 88rpx; height: 88rpx; padding: 8rpx; background: transparent; }
.place-photos-remove-icon { display: flex; justify-content: center; align-items: center; width: 42rpx; height: 42rpx; border-radius: 50%; background: rgb(20 18 25 / 76%); color: #fff; font-size: 32rpx; line-height: 1; }
.place-photos-open::after, .place-photos-add::after, .place-photos-remove::after { border: 0; }
.place-photos-canvas { position: fixed; top: -10000px; left: -10000px; width: 1px; height: 1px; }
</style>
