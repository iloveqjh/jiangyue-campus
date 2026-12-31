<script setup lang="ts">
import type { MediaUploadPolicy } from '../../services/media/upload'
import type { createProductFeedbackRepository } from './repository'
import { onHide, onShow } from '@dcloudio/uni-app'
import { computed, getCurrentInstance, onUnmounted, ref, shallowRef, watch } from 'vue'
// #ifndef JY_MP_LOCAL
import MediaUploadPanel from '../../components/media/MediaUploadPanel.vue'
// #endif
import PostPhotoGrid from '../../components/media/PostPhotoGrid.vue'
import { createResourcePreview } from '../../components/resource-preview'
import { clientRequestId } from '../../repositories/community/contract'
import { cloudTransport, communityBackend } from '../../repositories/community/runtime'
import { mediaPickerNotice, parseCommunityMediaCapabilities, pickCommunityCopies } from '../../services/community-media-ui'
import { communityImageMime, createWeChatMediaFiles, weChatMediaFailure } from '../../services/media-files'
import { createMediaAbortController } from '../../services/media/cancellation'
import { withMediaReadTimeout } from '../../services/media/cloud'
import { mergePhotoOrder, movePhotoTo, queuedPhotoKey, retainedPhotoKey } from '../../services/media/photo-order'
import { createMediaUploadQueue } from '../../services/media/upload'
import { createMediaViewer, mediaAccessErrors } from '../../services/media/view'
import { reducedMotion } from '../../utils/motion'
import { createProductFeedbackMediaPorts } from './repository'

const props = withDefaults(defineProps<{
  repository: ReturnType<typeof createProductFeedbackRepository>
  assetIds: string[]
  scopeKey: string
  feedbackId?: string
  readonly?: boolean
  disabled?: boolean
  maxImages?: number
}>(), { maxImages: 3 })
const emit = defineEmits<{ change: [ids: string[]], accessDenied: [feedbackId: string, assetId: string, manual?: boolean] }>()
const local = communityBackend === 'local'
const vm = getCurrentInstance()
const notice = ref('')
const picking = ref(false)
const visible = ref(true)
const album = createResourcePreview()
const pictures = ref<Record<string, string>>({})
const reserved = ref<string[]>([])
const queue = shallowRef<ReturnType<typeof createMediaUploadQueue>>()
const order = ref<string[]>([])
const uploads = shallowRef<{ key: string, path: string }[]>([])
const tiles = computed(() => {
  if (local)
    return props.assetIds.map(key => ({ key, path: pictures.value[key] }))
  const sources = new Map(uploads.value.map(item => [item.key, item.path]))
  const keys = [...reserved.value.map(retainedPhotoKey), ...sources.keys()]
  return mergePhotoOrder(order.value, keys).map(key => ({ key, path: sources.get(key) }))
})
const positions = computed(() => Object.fromEntries(tiles.value.map((tile, index) => [tile.key, index + 1])))
let ports: ReturnType<typeof createProductFeedbackMediaPorts> | undefined
let viewer: ReturnType<typeof createMediaViewer> | undefined
let files: ReturnType<typeof createWeChatMediaFiles> | undefined
let policy: MediaUploadPolicy | undefined
let controller = createMediaAbortController()
let unsubscribe: (() => void) | undefined
let opening = false

function photoCanvas() {
  return new Promise<WechatMiniprogram.Canvas | undefined>((resolve) => {
    const component = vm?.proxy
    if (!component) {
      resolve(undefined)
      return
    }
    const timer = setTimeout(resolve, 1500, undefined)
    uni.createSelectorQuery().in(component).select('#feedback-compression').fields({ node: true }, (result) => {
      clearTimeout(timer)
      resolve((result as { node?: WechatMiniprogram.Canvas } | null)?.node)
    }).exec()
  })
}

function clear() {
  album.close()
  controller.abort()
  controller = createMediaAbortController()
  unsubscribe?.()
  unsubscribe = undefined
  queue.value?.dispose()
  queue.value = undefined
  uploads.value = []
  order.value = []
  viewer?.reset()
  viewer = undefined
  ports = undefined
  picking.value = false
  opening = false
  pictures.value = {}
  notice.value = ''
}

function denied(cause: unknown) {
  return mediaAccessErrors.has((cause as { code?: string } | null)?.code ?? '')
}

function screenshotFailure(cause: unknown, id: string, assetId: string, manual: boolean) {
  notice.value = '部分截图暂时无法读取，可重试。'
  if (denied(cause))
    emit('accessDenied', id, assetId, manual)
}

async function configure(manual = false) {
  clear()
  reserved.value = [...props.assetIds]
  if (local)
    return readLocal(manual)
  if (!visible.value || (!props.readonly && props.maxImages < 1) || (props.readonly && !props.assetIds.length))
    return
  const { signal } = controller
  try {
    if (typeof wx === 'undefined' || !wx.getFileSystemManager)
      throw new Error()
    const envelope = await withMediaReadTimeout(() => cloudTransport('getMediaCapabilities', {}), signal)
    signal.throwIfAborted()
    const capability = parseCommunityMediaCapabilities(envelope)
    if (!capability.access)
      throw new Error()
    files = createWeChatMediaFiles(photoCanvas)
    ports = createProductFeedbackMediaPorts(files, envelope)
    if (props.readonly && props.feedbackId) {
      const reader = createMediaViewer(ports.read)
      viewer = reader
      const feedbackId = props.feedbackId
      await Promise.all(props.assetIds.map(async (assetId) => {
        try {
          const path = await reader.load({ postId: feedbackId, assetId, variant: 'preview' })
          if (!signal.aborted)
            pictures.value = { ...pictures.value, [assetId]: path }
        }
        catch (cause) {
          if (signal.aborted)
            return
          screenshotFailure(cause, feedbackId, assetId, manual)
        }
      }))
      return
    }
    if (!capability.upload || !capability.policy)
      throw new Error()
    policy = { ...capability.policy, maxImages: Math.min(props.maxImages, capability.policy.maxImages) }
    const current = createMediaUploadQueue(ports.upload, policy, clientRequestId)
    queue.value = current
    unsubscribe = current.subscribe(() => {
      const rows = current.snapshot()
      if (rows.length !== uploads.value.length || rows.some((row, i) => uploads.value[i]?.key !== queuedPhotoKey(row.id)))
        uploads.value = rows.map(row => ({ key: queuedPhotoKey(row.id), path: row.file.path }))
      saveOrder()
    })
  }
  catch {
    if (!signal.aborted)
      notice.value = props.readonly ? '截图暂时无法读取，可重试。' : '截图暂时不可用，仍可提交文字。'
  }
}

interface SelectedPhoto { tempFilePath: string, file?: File }

function choose(count: number) {
  return new Promise<SelectedPhoto[]>((resolve, reject) => {
    // #ifdef H5
    if (local && typeof document !== 'undefined') {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'image/png,image/jpeg'
      input.multiple = count > 1
      input.style.display = 'none'
      input.onchange = () => {
        const photos = Array.from(input.files ?? []).slice(0, count)
        input.remove()
        resolve(photos.map(file => ({ tempFilePath: '', file })))
      }
      input.oncancel = () => {
        input.remove()
        resolve([])
      }
      document.body.append(input)
      input.click()
      return
    }
    // #endif
    uni.chooseImage({
      count,
      sizeType: ['compressed'],
      sourceType: ['album'],
      success: ({ tempFilePaths }) => resolve([tempFilePaths].flat().filter(Boolean).map(tempFilePath => ({ tempFilePath }))),
      fail: reject,
    })
  })
}

async function pickCloud() {
  const current = queue.value
  if (!current || !files || !policy)
    return []
  const count = policy.maxImages - reserved.value.length - current.snapshot().length
  const result = await pickCommunityCopies(files, policy, controller.signal, count, choose)
  if (result.failed)
    notice.value = `${result.failed} 张截图未能添加，请重新选择。`
  return result.files
}

function mediaText(bytes: ArrayBuffer) {
  if (bytes.byteLength > 650_000)
    throw new Error('本机单张截图须在 650 KB 以内，请选较小的图片。')
  const mime = communityImageMime(new Uint8Array(bytes))
  const base64 = typeof uni.arrayBufferToBase64 === 'function'
    ? uni.arrayBufferToBase64(bytes)
    : btoa(Array.from(new Uint8Array(bytes), byte => String.fromCharCode(byte)).join(''))
  return `data:${mime};base64,${base64}`
}

async function localImage(path: string) {
  if (typeof wx !== 'undefined' && wx.getFileSystemManager) {
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      wx.getFileSystemManager().readFile({ filePath: path, success: result => resolve(result.data as ArrayBuffer), fail: reject })
    })
    return mediaText(bytes)
  }
  if (!path.startsWith('blob:') && !path.startsWith('data:'))
    throw new Error('无法读取本机截图，请重新选择。')
  const response = await fetch(path)
  return mediaText(await response.arrayBuffer())
}

async function pickLocal() {
  if (picking.value || props.disabled)
    return
  const ids = [...props.assetIds]
  const remaining = props.maxImages - ids.length
  if (remaining < 1)
    return
  const { signal } = controller
  picking.value = true
  notice.value = ''
  try {
    const owner = props.repository.actor().id
    for (const photo of await choose(remaining)) {
      try {
        const data = photo.file ? mediaText(await photo.file.arrayBuffer()) : await localImage(photo.tempFilePath)
        signal.throwIfAborted()
        if (owner !== props.repository.actor().id) {
          notice.value = '账号已变更，请重新打开反馈后再选择截图。'
          return
        }
        ids.push(await props.repository.saveLocalImage(data))
        if (!signal.aborted)
          emit('change', [...ids])
      }
      catch (error) {
        if (!signal.aborted)
          notice.value = error instanceof Error ? error.message : '截图暂时无法保存。'
      }
    }
  }
  catch (error) {
    if (!signal.aborted && weChatMediaFailure(error) !== 'cancelled')
      notice.value = mediaPickerNotice(error)
  }
  finally {
    if (!signal.aborted)
      picking.value = false
  }
}

async function readLocal(manual = false) {
  if (!local || !visible.value)
    return
  const { signal } = controller
  const ids = [...props.assetIds]
  pictures.value = {}
  await Promise.all(ids.map(async (id) => {
    try {
      const path = await props.repository.readLocalImage(id, props.feedbackId)
      if (path && !signal.aborted && props.assetIds.includes(id))
        pictures.value = { ...pictures.value, [id]: path }
    }
    catch (cause) {
      if (signal.aborted || !props.assetIds.includes(id))
        return
      if (props.readonly && props.feedbackId)
        screenshotFailure(cause, props.feedbackId, id, manual)
      else
        notice.value = '截图读取失败，请移除后重新选择。'
    }
  }))
}

// Only apply the display order to IDs after the queue verifies every upload.
// Reserved screenshots are placeholders until the ticket itself is re-authorized.
function orderedIds(current: ReturnType<typeof createMediaUploadQueue>) {
  const ready = current.submission()
  const ids = new Map(reserved.value.map(id => [retainedPhotoKey(id), id]))
  current.snapshot().forEach((row, index) => ids.set(queuedPhotoKey(row.id), ready[index]!))
  return mergePhotoOrder(order.value, [...ids.keys()]).map(key => ids.get(key)!)
}

function saveOrder() {
  if (!queue.value)
    return
  let ids: string[]
  try {
    ids = orderedIds(queue.value)
  }
  catch (error) {
    // Pending and failed rows are already explained by the upload panel.
    if (error instanceof Error && error.message === 'MEDIA_NOT_READY')
      return
    throw error
  }
  emit('change', ids)
}

function move(from: string, to: string) {
  if (!visible.value || props.readonly || props.disabled || picking.value)
    return
  const next = movePhotoTo(tiles.value.map(tile => tile.key), from, to)
  if (!next)
    return
  if (local) {
    emit('change', next)
  }
  else {
    order.value = next
    saveOrder()
  }
}

// Batch actions apply only to this queue. Previously attached screenshots
// keep their own authorization and removal flow.
function discardUploads(mode: 'failed' | 'unready' | 'all') {
  const current = queue.value
  const editable = () => current === queue.value && visible.value && !props.readonly && !props.disabled && !picking.value
  if (!current || !editable())
    return
  const rows = current.snapshot()
  if (mode === 'all') {
    if (!rows.length || reserved.value.length || rows.some(row => row.state !== 'failed'))
      return
    uni.showModal({
      title: '移除未上传成功的截图？',
      content: '移除后可以继续填写文字反馈。',
      confirmText: '移除',
      success: ({ confirm }) => {
        if (!confirm || !editable() || reserved.value.length)
          return
        const after = current.snapshot()
        if (rows.length !== after.length || after.some((row, i) => row.id !== rows[i]?.id || row.state !== 'failed'))
          return
        for (const row of rows)
          void current.remove(row.id)
      },
    })
    return
  }
  if (mode === 'unready' ? !rows.some(row => row.state === 'ready') : !reserved.value.length && rows.every(row => row.state === 'failed'))
    return
  for (const row of rows) {
    if (mode === 'unready' ? row.state !== 'ready' : row.state === 'failed')
      void current.remove(row.id)
  }
}

async function remove(id: string) {
  if (props.readonly || props.disabled || picking.value || !visible.value)
    return
  if (local) {
    const { signal } = controller
    picking.value = true
    try {
      await props.repository.discardLocalImage(id)
      if (!signal.aborted)
        emit('change', props.assetIds.filter(item => item !== id))
    }
    catch (error) {
      if (!signal.aborted)
        notice.value = error instanceof Error ? error.message : '截图暂时无法移除。'
    }
    finally {
      if (!signal.aborted)
        picking.value = false
    }
  }
  else {
    reserved.value = reserved.value.filter(item => item !== id)
    emit('change', props.assetIds.filter(item => item !== id))
    void ports?.upload.cancel(id).catch(() => {})
  }
}

async function submission() {
  if (local)
    return [...props.assetIds]
  if (!queue.value || !ports) {
    if (props.assetIds.length)
      throw new Error('截图暂时无法核对，请重试或移除后提交。')
    return []
  }
  const { signal } = controller
  try {
    const ids = orderedIds(queue.value)
    for (const id of reserved.value) {
      const asset = await ports.upload.status(id, signal)
      if (!['ready', 'attached'].includes(asset.state))
        throw new Error()
    }
    return ids
  }
  catch (error) {
    if ((error as { code?: string })?.code === 'MEDIA_READ_TIMEOUT')
      throw new Error('读取截图审核状态超时，请重试。')
    throw new Error('请等待截图审核通过，或移除未能上传的截图。')
  }
}

function committed() {
  clear()
  reserved.value = []
}

async function preview(id: string) {
  if (opening || !visible.value || !pictures.value[id])
    return
  const ids = props.assetIds.filter(key => pictures.value[key])
  const feedbackId = props.feedbackId
  if (!props.readonly) {
    album.open({ current: pictures.value[id], urls: ids.map(key => pictures.value[key]!) })
    return
  }
  const reader = viewer
  if (!feedbackId || (!local && !reader))
    return
  const { signal } = controller
  opening = true
  try {
    // The native preview can swipe through every URL we hand it. Confirm each
    // displayed image again in case the ticket changed hands on another device.
    const urls = await Promise.all(ids.map(key => local
      ? props.repository.readLocalImage(key, feedbackId)
      : reader!.load({ postId: feedbackId, assetId: key, variant: 'preview' })))
    if (signal.aborted)
      return
    for (const [index, key] of ids.entries()) {
      reader?.release(pictures.value[key]!)
      pictures.value[key] = urls[index]!
    }
    album.open({ current: pictures.value[id], urls })
  }
  catch (cause) {
    if (signal.aborted)
      return
    clear()
    notice.value = '当前无法读取这条反馈的截图，请重新读取。'
    if (denied(cause))
      emit('accessDenied', feedbackId, id, true)
  }
  finally {
    if (!signal.aborted)
      opening = false
  }
}

watch(() => [props.scopeKey, props.repository, props.readonly, props.feedbackId, props.maxImages], () => {
  void configure()
}, { immediate: true, flush: 'sync' })
watch(() => (local && !props.readonly ? [...props.assetIds].sort() : props.assetIds).join(','), () => {
  if (local)
    void readLocal()
  else if (props.readonly)
    void configure()
})
onShow(() => {
  visible.value = true
  if (props.readonly)
    void configure()
})
onHide(() => {
  album.close()
  visible.value = false
  if (props.readonly)
    clear()
})
onUnmounted(clear)
defineExpose({ submission, committed })
</script>

<template>
  <view v-if="!readonly || assetIds.length" class="feedback-pictures">
    <template v-if="readonly">
      <view v-if="assetIds.length" class="pictures">
        <view v-for="(id, index) in assetIds" :key="id" class="picture">
          <button v-if="pictures[id]" class="photo" :class="{ 'ny-enter': !reducedMotion }" hover-class="ny-pressed" :aria-label="`查看截图 ${index + 1}`" @tap="preview(id)">
            <image :src="pictures[id]" mode="aspectFill" />
          </button>
          <text v-else class="photo-placeholder">截图 {{ index + 1 }}</text>
        </view>
      </view>
    </template>
    <template v-else-if="local">
      <PostPhotoGrid
        v-if="tiles.length" :photos="tiles" :disabled="disabled || picking" removable previewable
        @move="move" @remove="remove" @preview="preview"
      />
      <button v-if="maxImages > 0" class="ny-button-secondary" :disabled="disabled || picking || assetIds.length >= maxImages" @tap="pickLocal">
        添加截图 {{ assetIds.length }}/{{ maxImages }}
      </button>
    </template>
    <template v-else>
      <PostPhotoGrid v-if="tiles.length > 1" :photos="tiles" :disabled="disabled" @move="move" />
      <view v-for="id in reserved" :key="id" class="reserved">
        <text>已保留截图 {{ positions[retainedPhotoKey(id)] }}</text>
        <button class="ny-link" :disabled="disabled" @tap="remove(id)">
          移除
        </button>
      </view>
      <!-- #ifndef JY_MP_LOCAL -->
      <MediaUploadPanel
        v-if="queue" :queue="queue" :pick="pickCloud" :release-unselected="files?.remove"
        :max-images="policy?.maxImages ?? maxImages" :retained-count="reserved.length"
        :positions="tiles.length > 1 ? positions : undefined" :busy="disabled"
        @remove-failed="discardUploads('failed')" @keep-ready="discardUploads('unready')" @text-only="discardUploads('all')"
      />
      <!-- #endif -->
      <!-- #ifdef MP-WEIXIN -->
      <canvas id="feedback-compression" class="compression" type="2d" />
      <!-- #endif -->
    </template>
    <text v-if="notice" class="notice" role="status">{{ notice }}</text>
    <button v-if="notice && readonly" class="ny-link" @tap="configure(true)">
      重试读取
    </button>
  </view>
</template>

<style scoped>
.feedback-pictures { display: grid; gap: 12rpx; margin-top: 16rpx; }
.pictures { display: flex; flex-wrap: wrap; gap: 12rpx; }
.picture { display: grid; gap: 6rpx; justify-items: center; }
.photo { display: block; margin: 0; padding: 0; line-height: 1; overflow: hidden; background: var(--ny-surface-tint); }
.photo image, .photo-placeholder { display: block; width: 120rpx; height: 120rpx; }
.photo-placeholder { align-content: center; text-align: center; color: var(--ny-ink-tertiary); background: var(--ny-surface-tint); }
.reserved { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; }
.notice { display: block; color: var(--ny-ink-secondary); }
.compression { position: fixed; top: -10000px; left: 0; width: 1px; height: 1px; pointer-events: none; }
</style>
