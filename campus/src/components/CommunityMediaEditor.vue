<script setup lang="ts">
import type { CommunityImageSelection, createCommunityMediaDraft, PhotoChoice } from '../services/community-media-ui'
import type { MediaAbortController } from '../services/media/cancellation'
import type { MediaUploadPolicy, UploadRow } from '../services/media/upload'
import { onHide, onShow } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, getCurrentInstance, onUnmounted, ref, shallowRef, watch } from 'vue'
// #ifdef H5
import { canUseBrowserPhotos } from '../repositories/community/browser-media'
import { browserPhotoSession } from '../repositories/community/browser-media-editor'
// #endif
import { clientRequestId } from '../repositories/community/contract'
import { localPhotoPolicy, localPhotoSession, releaseLocalPhotos } from '../repositories/community/local-media'
import { cloudTransport } from '../repositories/community/runtime'
import { communityCopyLimits, communityCopyPolicy, createCommunityMediaDraft as createDraft, mediaPickerNotice, parseCommunityMediaCapabilities, pickCommunityCopies } from '../services/community-media-ui'
import { createWeChatMediaFiles, weChatMediaFailure } from '../services/media-files'
import { createMediaAbortController } from '../services/media/cancellation'
import { createCloudMediaPorts, withMediaReadTimeout } from '../services/media/cloud'
import { movePhotoTo, queuedPhotoKey, retainedPhotoKey } from '../services/media/photo-order'
import { createMediaViewer } from '../services/media/view'
import { useCommunityStore } from '../stores/community'
// #ifndef JY_MP_LOCAL
import MediaUploadPanel from './media/MediaUploadPanel.vue'
// #endif
import PostPhotoGrid from './media/PostPhotoGrid.vue'

const props = withDefaults(defineProps<{ retainedIds: string[], scopeKey: string, postId?: string, active?: boolean, busy?: boolean, saveDraftPhotos?: (ids: string[], scope: string) => boolean }>(), { active: true })
const community = useCommunityStore()
const instance = getCurrentInstance()
const draft = shallowRef<ReturnType<typeof createCommunityMediaDraft>>()
const notice = ref('')
const retainedRevision = ref(0)
const visible = ref(true)
const retryCapability = ref(false)
const checking = ref(false)
const editorBusy = computed(() => checking.value || props.busy || community.submitting)
const picking = ref(false)
const pickFailed = ref(false)
const retryPhotos = shallowRef<PhotoChoice[]>([])
const imagePolicy = shallowRef<MediaUploadPolicy>()
const imageLimits = computed(() => imagePolicy.value ? communityCopyLimits(imagePolicy.value) : '')
const releaseUnselected = shallowRef<(path: string) => void>()
const retained = computed(() => {
  void retainedRevision.value
  return draft.value?.retained() ?? props.retainedIds
})
let epoch = 0
let submissionRevision = 0
let unsubscribeQueue: (() => void) | undefined
let savedIds: string[] = []
let controller: MediaAbortController | undefined
let picker: ((photos?: PhotoChoice[]) => Promise<CommunityImageSelection>) | undefined
const photoSelectionIncomplete = '请先处理未添加的图片，或确认使用已添加的图片。'
function photoSelectionNotice(failed: number, { reduced, rejected }: CommunityImageSelection) {
  const category = rejected?.[0]?.reason
  const sameReason = category && rejected?.length === failed && rejected.every(item => item.reason === category)
  const details = { read: '暂时无法读取', size: '尺寸或大小超出可处理范围', format: '格式或方向暂不支持', process: '未能处理' }
  const detail = sameReason ? details[category] : '未能添加'
  return [
    failed ? `有 ${failed} 张图片${detail}。` : '',
    reduced ? `有 ${reduced} 张较大的图片已压缩后添加。` : '',
  ].filter(Boolean).join(' ')
}
type LocalPhotoSession = ReturnType<typeof localPhotoSession | typeof import('../repositories/community/browser-media-editor').browserPhotoSession>
const localSession = shallowRef<LocalPhotoSession>()
// #ifdef H5
const browserEditor = shallowRef<ReturnType<typeof browserPhotoSession>>()
const keepBrowserOriginal = ref(false)
// #endif
const localRows = ref<{ id: string, path: string, original: boolean, removed: boolean, selectionOrder?: number }[]>([])
const localCount = computed(() => localRows.value.filter(row => !row.removed).length)
const localPhotos = computed(() => localRows.value.filter(row => !row.removed).map(row => ({ key: row.id, path: row.path, missing: !row.path })))
const uploadRows = shallowRef<UploadRow[]>([])
const retainedPaths = ref<Record<string, string>>({})
const cloudPhotos = computed(() => {
  void retainedRevision.value
  const rows = uploadRows.value
  const sources = new Map(rows.map(row => [queuedPhotoKey(row.id), row.file.path]))
  for (const id of retained.value)
    sources.set(retainedPhotoKey(id), retainedPaths.value[id] ?? '')
  return (draft.value?.orderedPhotos(rows) ?? []).map(key => ({ key, path: sources.get(key) }))
})
const cloudPositions = computed(() => Object.fromEntries(cloudPhotos.value.map(({ key }, index) => [key, index + 1])))
let localManuallySorted = false
let retainedViewer: ReturnType<typeof createMediaViewer> | undefined
let submitted: ReturnType<typeof createCommunityMediaDraft> | undefined
function clear() {
  epoch++
  controller?.abort()
  controller = undefined
  unsubscribeQueue?.()
  unsubscribeQueue = undefined
  retainedViewer?.reset()
  retainedViewer = undefined
  retainedPaths.value = {}
  uploadRows.value = []
  draft.value?.dispose(savedIds)
  savedIds = []
  draft.value = undefined
  // #ifdef H5
  if (browserEditor.value) {
    browserEditor.value.release(localRows.value.map(row => row.id))
    browserEditor.value.dispose()
    browserEditor.value = undefined
    localSession.value = undefined
  }
  keepBrowserOriginal.value = false
  // #endif
  if (localSession.value)
    releaseLocalPhotos(localSession.value.owner, localRows.value.filter(row => !row.original).map(row => row.id))
  localSession.value = undefined
  localRows.value = []
  localManuallySorted = false
  picker = undefined
  retryCapability.value = false
  checking.value = false
  picking.value = false
  pickFailed.value = false
  retryPhotos.value = []
  imagePolicy.value = undefined
  releaseUnselected.value = undefined
  notice.value = ''
}
function getCompressionCanvas() {
  return new Promise<WechatMiniprogram.Canvas | undefined>((resolve) => {
    const component = instance?.proxy
    if (!component) {
      resolve(undefined)
      return
    }
    const timer = setTimeout(resolve, 1500, undefined)
    uni.createSelectorQuery().in(component).select('#community-photo-compression').fields({ node: true }, (result) => {
      clearTimeout(timer)
      resolve((result as { node?: WechatMiniprogram.Canvas } | null)?.node)
    }).exec()
  })
}
function persistPhotos() {
  if (!props.saveDraftPhotos)
    return
  const current = draft.value
  const ids = localSession.value
    ? localRows.value.filter(row => !row.removed).map(row => row.id)
    : current?.draftPhotos(uploadRows.value) ?? []
  if (ids.length === savedIds.length && ids.every((id, i) => id === savedIds[i]))
    return
  if (props.saveDraftPhotos(ids, props.scopeKey))
    savedIds = ids
}
async function configure() {
  clear()
  if (!visible.value || !props.active || community.accountState !== 'active' || community.ownDataBusy)
    return
  const version = epoch
  const active = createMediaAbortController()
  controller = active
  try {
    savedIds = [...(props.retainedIds ?? [])]
    // #ifdef H5
    if (community.backendMode === 'local' && canUseBrowserPhotos()) {
      const session = browserPhotoSession(community.currentUser.id)
      browserEditor.value = session
      localSession.value = session
      session.release([])
      releaseUnselected.value = session.releaseCopy
      picker = photos => session.pick(localPhotoPolicy.maxImages - localCount.value, keepBrowserOriginal.value, active.signal, photos)
      checking.value = savedIds.length > 0
      const rows = await Promise.all(savedIds.map(async (id) => {
        let path = ''
        try {
          path = await session.path(id)
        }
        catch { /* Keep a missing picture removable. */ }
        return { id, path, original: true, removed: false }
      }))
      if (version === epoch) {
        localRows.value = rows
        checking.value = false
      }
      return
    }
    // #endif
    if (typeof wx === 'undefined' || !wx.chooseMedia)
      return
    const files = createWeChatMediaFiles(getCompressionCanvas)
    let policy: MediaUploadPolicy
    let remaining: () => number
    if (community.backendMode === 'local') {
      if (!wx.env?.USER_DATA_PATH || !wx.getFileSystemManager)
        return
      const session = localPhotoSession(community.currentUser.id)
      releaseLocalPhotos(session.owner)
      localSession.value = session
      localRows.value = (props.retainedIds ?? []).map((id) => {
        let path = ''
        try {
          path = session.path(id)
        }
        catch { /* Keep an unreadable original removable by its owner. */ }
        return { id, path, original: true, removed: false }
      })
      policy = localPhotoPolicy
      remaining = () => policy.maxImages - localCount.value
    }
    else {
      const envelope = await withMediaReadTimeout(() => cloudTransport('getMediaCapabilities', {}), active.signal)
      const capability = parseCommunityMediaCapabilities(envelope)
      if (version !== epoch || !visible.value || active.signal.aborted || !capability.upload || !capability.policy)
        return
      policy = communityCopyPolicy(capability.policy)
      const ports = createCloudMediaPorts(cloudTransport, files, envelope)
      const ids = props.retainedIds ?? []
      if (ids.some(id => id.startsWith('lp_')))
        return
      const current = createDraft(ports.upload, policy, ids, clientRequestId)
      draft.value = current
      unsubscribeQueue = current.queue.subscribe(() => {
        uploadRows.value = current.queue.snapshot()
        persistPhotos()
      })
      if (props.postId && capability.access && capability.privateThumbnails) {
        const postId = props.postId
        const viewer = createMediaViewer(ports.read)
        retainedViewer = viewer
        for (const id of ids) {
          void viewer.load({ postId, assetId: id, variant: 'thumb' }).then((path) => {
            if (version === epoch)
              retainedPaths.value[id] = path
          }).catch(() => {})
        }
      }
      remaining = () => policy.maxImages - current.retained().length - current.queue.snapshot().length
    }
    imagePolicy.value = policy
    releaseUnselected.value = files.remove
    let selectionOrder = 0
    const choose = (count: number) => new Promise<PhotoChoice[]>((resolve, reject) => wx.chooseMedia({
      count,
      mediaType: ['image'],
      sizeType: ['original', 'compressed'],
      success: value => resolve(value.tempFiles.map(file => ({ tempFilePath: file.tempFilePath, size: file.size, selectionOrder: ++selectionOrder }))),
      fail: reject,
    }))
    picker = photos => pickCommunityCopies(files, policy, active.signal, remaining(), photos ? async () => photos : choose, {
      localPreview: community.backendMode === 'local',
      confirmReduction: () => new Promise(resolve => uni.showModal({
        title: '改用压缩图？',
        content: '本次有原图超出可处理范围。可保留其他图片，并将超限图片压缩后添加。',
        confirmText: '用压缩图',
        cancelText: '跳过',
        success: value => resolve(value.confirm),
        fail: () => resolve(false),
      })),
    })
  }
  catch (error) {
    const code = (error as { code?: string } | null)?.code
    if (version === epoch && (code === 'NETWORK_ERROR' || code === 'MEDIA_READ_TIMEOUT'))
      retryCapability.value = true
  }
}
async function chooseLocal(retry = false) {
  const session = localSession.value
  const signal = controller?.signal
  const select = picker
  if (!session || !signal || !select || picking.value || checking.value || community.submitting || localCount.value >= localPhotoPolicy.maxImages
    || (retry && !retryPhotos.value.length)) {
    return
  }
  const release = releaseUnselected.value
  picking.value = true
  const previousNotice = notice.value
  notice.value = ''
  try {
    const selection = await select(retry ? retryPhotos.value : undefined)
    let failed = selection.failed
    let reason = ''
    try {
      signal.throwIfAborted()
      retryPhotos.value = [...(retry ? [] : retryPhotos.value), ...(selection.rejected?.map(item => item.photo) ?? [])]
      for (const file of selection.files) {
        signal.throwIfAborted()
        try {
          const saved = await session.save(file, file.width, file.height, file.previewCopy)
          signal.throwIfAborted()
          localRows.value.push({ ...saved, original: false, removed: false, selectionOrder: file.selectionOrder })
        }
        catch (error) {
          signal.throwIfAborted()
          failed++
          if (file.choice)
            retryPhotos.value = [...retryPhotos.value, file.choice]
          reason = error instanceof Error ? error.message : ''
        }
      }
      if (!localManuallySorted)
        localRows.value.sort((a, b) => (a.selectionOrder ?? 0) - (b.selectionOrder ?? 0))
      persistPhotos()
    }
    finally {
      for (const file of selection.files) {
        release?.(file.path)
        if (file.previewCopy)
          release?.(file.previewCopy.path)
      }
    }
    pickFailed.value = failed > 0 || retryPhotos.value.length > 0
    notice.value = reason || photoSelectionNotice(failed, selection)
    // #ifdef H5
    if (browserEditor.value && keepBrowserOriginal.value && selection.rejected?.some(item => item.reason === 'size'))
      notice.value += ' 可取消「保留原图」，再重试未添加的图片。'
    // #endif
  }
  catch (error) {
    if (!signal.aborted) {
      if (weChatMediaFailure(error) === 'cancelled') {
        notice.value = previousNotice
      }
      else {
        notice.value = mediaPickerNotice(error)
        pickFailed.value = true
      }
    }
  }
  finally {
    if (!signal.aborted)
      picking.value = false
  }
}
function toggleLocal(id: string) {
  const index = localRows.value.findIndex(row => row.id === id)
  const row = localRows.value[index]
  const session = localSession.value
  if (!row || !session || community.submitting || picking.value || (row.removed && localCount.value >= localPhotoPolicy.maxImages))
    return
  if (row.original) {
    row.removed = !row.removed
    persistPhotos()
  }
  else {
    localRows.value.splice(index, 1)
    persistPhotos()
    // #ifdef H5
    if (browserEditor.value) {
      browserEditor.value.release([row.id])
      return
    }
    // #endif
    releaseLocalPhotos(session.owner, [row.id])
  }
}

function movePhoto(from: string, to: string) {
  if (!visible.value || editorBusy.value || picking.value)
    return
  if (localSession.value) {
    const rows = localRows.value.filter(row => !row.removed)
    const source = rows.find(row => row.id === from)
    const target = rows.find(row => row.id === to)
    const next = source && target && movePhotoTo(rows, source, target)
    if (!next)
      return
    localManuallySorted = true
    let index = 0
    localRows.value = localRows.value.map(row => row.removed ? row : next[index++]!)
  }
  else if (!draft.value?.movePhoto(from, to)) {
    return
  }
  retainedRevision.value++
  persistPhotos()
}

function photoUnavailable(id: string) {
  const local = localRows.value.find(row => row.id === id)
  if (local) {
    local.path = ''
  }
  else {
    const saved = props.retainedIds.find(value => retainedPhotoKey(value) === id)
    if (saved)
      delete retainedPaths.value[saved]
  }
}
async function pick(retry = false) {
  if (!picker)
    throw new Error('MEDIA_DISABLED')
  const version = epoch
  picking.value = true
  try {
    const selection = await picker(retry ? retryPhotos.value : undefined)
    if (version === epoch) {
      retryPhotos.value = [...(retry ? [] : retryPhotos.value), ...(selection.rejected?.map(item => item.photo) ?? [])]
      pickFailed.value = selection.failed > 0 || retryPhotos.value.length > 0
      notice.value = photoSelectionNotice(selection.failed, selection)
    }
    return selection.files
  }
  catch (error) {
    if (version === epoch && (error as { code?: string } | null)?.code !== 'MEDIA_IMAGE_LIMIT' && weChatMediaFailure(error) !== 'cancelled')
      pickFailed.value = true
    throw error
  }
  finally {
    if (version === epoch)
      picking.value = false
  }
}
function keepAddedPictures() {
  // #ifdef H5
  browserEditor.value?.dropSources()
  // #endif
  pickFailed.value = false
  retryPhotos.value = []
  notice.value = ''
}
function removeFailedPictures(readyOnly = false) {
  const current = draft.value
  if (!current || checking.value || picking.value || community.submitting)
    return
  const rows = current.queue.snapshot()
  if (readyOnly ? !rows.some(row => row.state === 'ready') : !current.retained().length && !rows.some(row => row.state !== 'failed'))
    return
  keepAddedPictures()
  for (const row of rows) {
    if (row.state === 'failed' || (readyOnly && row.state !== 'ready'))
      void current.queue.remove(row.id).catch(() => {})
  }
}
function toggleRetained(id: string) {
  if (!draft.value || community.submitting)
    return
  if (retained.value.includes(id)) {
    draft.value.removeRetained(id)
  }
  else {
    if (retained.value.length + draft.value.queue.snapshot().length >= (imagePolicy.value?.maxImages ?? 0)) {
      notice.value = mediaPickerNotice({ code: 'MEDIA_IMAGE_LIMIT' })
      return
    }
    draft.value.restoreRetained(id)
  }
  retainedRevision.value++
  persistPhotos()
}
async function onlyText() {
  const current = draft.value
  if (!current)
    return
  const canSkip = () => draft.value === current && !community.submitting && !checking.value && !picking.value
    && !current.retained().length && current.queue.snapshot().every(row => row.state === 'failed')
  if (!canSkip())
    return
  try {
    const confirm = () => new Promise<boolean>(resolve => uni.showModal({
      title: '移除本次添加的图片？',
      content: '移除后可以继续编辑，或发布文字。',
      confirmText: '移除',
      success: value => resolve(value.confirm && canSkip()),
      fail: () => resolve(false),
    }))
    const accepted = current.queue.snapshot().length ? await current.textOnly(confirm) : pickFailed.value && await confirm()
    if (accepted && draft.value === current) {
      keepAddedPictures()
    }
  }
  catch { /* A switched page no longer owns this draft. */ }
}
async function submission(): Promise<string[] | undefined> {
  if (localSession.value) {
    if (picking.value || checking.value || pickFailed.value)
      throw new Error(photoSelectionIncomplete)
    const ids = localRows.value.filter(row => !row.removed).map(row => row.id)
    // #ifdef H5
    if (browserEditor.value) {
      const current = browserEditor.value
      await Promise.all(ids.map(id => current.item(id)))
      if (localSession.value !== current)
        throw new Error('当前账号或编辑页面已变化。')
      return ids.length || props.retainedIds?.length ? ids : undefined
    }
    // #endif
    for (const id of ids) localSession.value.path(id)
    return ids.length || props.retainedIds?.length ? ids : undefined
  }
  const current = draft.value
  if (!current)
    return undefined
  if (picking.value || pickFailed.value) {
    notice.value = photoSelectionIncomplete
    throw Object.assign(new Error(photoSelectionIncomplete), { code: 'MEDIA_NOT_READY' })
  }
  const revision = ++submissionRevision
  const isCurrent = () => revision === submissionRevision && draft.value === current
  checking.value = true
  try {
    notice.value = ''
    const ids = await current.submission()
    if (!isCurrent())
      throw Object.assign(new Error('MEDIA_UNAVAILABLE'), { code: 'MEDIA_UNAVAILABLE' })
    submitted = current
    return ids
  }
  catch (error) {
    const code = (error as { code?: string })?.code ?? 'MEDIA_NOT_READY'
    const message = code === 'MEDIA_READ_TIMEOUT'
      ? '确认图片状态超时，请重试。'
      : code === 'MEDIA_REVIEW_PENDING' ? '草稿图片仍在等待审核，请稍后重试。' : '请等图片审核通过，或移除未能上传的图片后继续。'
    if (isCurrent())
      notice.value = message
    throw Object.assign(new Error(message), { code })
  }
  finally {
    if (isCurrent())
      checking.value = false
  }
}
function committed() {
  if (localSession.value) {
    clear()
    void Promise.resolve().then(configure)
    return
  }
  const accepted = submitted
  submitted = undefined
  accepted?.committed()
  if (draft.value === accepted) {
    draft.value = undefined
    picker = undefined
    // A new post can reuse the same editor scope after its text is cleared.
    // Only replace the submitted draft; never commit a newer switched draft.
    void Promise.resolve().then(configure)
  }
}
defineExpose({ submission, committed })
watch(() => [props.scopeKey, props.retainedIds?.join(','), props.active, community.accountRevision, community.accountState, community.backendMode, community.ownDataBusy], () => void configure(), { immediate: true, flush: 'sync' })
// Native photo selection can temporarily hide the page. Scope changes and
// unmount still dispose the draft, but returning to the same editor resumes it.
onHide(() => {
  visible.value = false
  // A save attempt ends on hide even while native photo selection keeps the draft.
  submissionRevision++
  // Local draft restoration continues while hidden. Do not submit an empty grid.
  if (!localSession.value)
    checking.value = false
})
onShow(() => {
  if (visible.value)
    return
  visible.value = true
  if (!draft.value && !localSession.value)
    void configure()
})
onUnmounted(() => {
  visible.value = false
  clear()
})
</script>

<template>
  <view v-if="draft || localSession" class="community-media-editor" :class="{ 'media-busy': editorBusy }">
    <template v-if="localSession">
      <button class="local-photo-add" :disabled="checking || picking || community.submitting || localCount >= localPhotoPolicy.maxImages" @tap="chooseLocal()">
        <WdIcon name="image" size="18px" />
        <text>{{ picking ? '正在处理照片…' : '添加图片' }}</text>
      </button>
      <!-- #ifdef H5 -->
      <checkbox-group v-if="browserEditor" class="browser-photo-quality" @change="keepBrowserOriginal = !!$event.detail.value.length">
        <label><checkbox value="original" :checked="keepBrowserOriginal" :disabled="checking || picking || community.submitting" />保留原图</label>
      </checkbox-group>
      <!-- #endif -->
      <text class="media-notice">仅保存到本机 · {{ localCount }}/{{ localPhotoPolicy.maxImages }} 张</text>
      <PostPhotoGrid v-if="localPhotos.length" :photos="localPhotos" :disabled="editorBusy || picking" removable @move="movePhoto" @remove="toggleLocal" @image-error="photoUnavailable" />
      <view v-for="row in localRows.filter(photo => photo.removed)" :key="row.id" class="retained-image local-photo-row">
        <text>提交后移除</text>
        <button class="ny-link" :disabled="picking || community.submitting || localCount >= localPhotoPolicy.maxImages" @tap="toggleLocal(row.id)">
          撤销移除
        </button>
      </view>
      <view v-if="pickFailed" class="local-photo-actions">
        <button v-if="retryPhotos.length" class="ny-link" :disabled="picking || community.submitting || localCount >= localPhotoPolicy.maxImages" @tap="chooseLocal(true)">
          重试未添加的图片
        </button>
        <button class="ny-link" :disabled="picking || community.submitting" @tap="keepAddedPictures">
          {{ localCount ? '使用已添加的图片' : '跳过图片，继续编辑' }}
        </button>
      </view>
    </template>
    <template v-if="draft">
      <PostPhotoGrid v-if="cloudPhotos.length > 1 || (retained.length && cloudPhotos[0]?.path)" :photos="cloudPhotos" :disabled="editorBusy || picking" @move="movePhoto" @image-error="photoUnavailable" />
      <view v-for="(id, index) in retainedIds" :key="id" class="retained-image">
        <text>{{ retained.includes(id) ? `图片 ${cloudPositions[retainedPhotoKey(id)]} · 保留` : `原有图片 ${index + 1} · 提交后移除` }}</text>
        <button class="ny-link" :disabled="community.submitting" @tap="toggleRetained(id)">
          {{ retained.includes(id) ? '移除' : '撤销移除' }}
        </button>
      </view>
      <!-- #ifndef JY_MP_LOCAL -->
      <MediaUploadPanel
        :queue="draft.queue"
        :pick="pick"
        :release-unselected="releaseUnselected"
        :image-limits="imageLimits"
        :max-images="imagePolicy?.maxImages ?? 0"
        :retained-count="retained.length"
        :positions="cloudPhotos.length > 1 ? cloudPositions : undefined"
        :pick-failed="pickFailed"
        :can-retry-selection="retryPhotos.length > 0"
        :busy="editorBusy"
        @pick-rejected="pickFailed = true"
        @keep-added="keepAddedPictures"
        @remove-failed="removeFailedPictures"
        @keep-ready="removeFailedPictures(true)"
        @text-only="onlyText"
      />
      <!-- #endif -->
    </template>
    <canvas id="community-photo-compression" type="2d" class="community-photo-compression" />
    <text v-if="notice" class="media-notice">{{ notice }}</text>
  </view>
  <button v-else-if="retryCapability" class="local-photo-add photo-retry" :disabled="editorBusy" @tap="retryCapability && configure()">
    图片功能加载失败，点此重试
  </button>
</template>

<style scoped>
.community-media-editor { margin-top: 24rpx; }
/* #ifdef H5 */
.browser-photo-quality { display: inline-flex; margin-left: 12px; vertical-align: middle; color: var(--ny-ink-secondary); font-size: 13px; }
/* #endif */
.local-photo-add {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  margin: 0;
  padding: 0 14px;
  border-radius: 12px;
  background: var(--ny-surface-tint);
  color: var(--ny-purple);
  font-size: 14px;
  line-height: 1.4;
  vertical-align: middle;
}
.local-photo-row { margin-top: 14rpx; }
.local-photo-actions { display: flex; flex-wrap: wrap; gap: 12rpx; }
.community-photo-compression { position: fixed; top: -10000px; left: 0; width: 1px; height: 1px; pointer-events: none; }
.media-busy { pointer-events: none; opacity: 0.6; }
.retained-image { display: flex; align-items: center; justify-content: space-between; gap: 20rpx; margin-bottom: 16rpx; color: var(--ny-ink-secondary); font-size: 25rpx; }
.media-notice { display: block; margin-top: 8px; color: var(--ny-ink-secondary); font-size: 12px; line-height: 1.6; }
</style>
