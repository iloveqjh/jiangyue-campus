<script setup lang="ts">
import type { MediaReadPort, PostMediaItem } from '../services/media/view'
import { onHide, onShow } from '@dcloudio/uni-app'
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
// #ifdef H5
import { browserPhotoReadPort, canUseBrowserPhotos } from '../repositories/community/browser-media'
// #endif
import { COMMUNITY_ACTIONS } from '../repositories/community/cloud'
import { localPhotoReadPort } from '../repositories/community/local-media'
import { cloudTransport } from '../repositories/community/runtime'
import { parseCommunityMediaCapabilities, readDisplayCapabilities } from '../services/community-media-ui'
import { createWeChatMediaFiles } from '../services/media-files'
import { createCloudMediaPorts, withMediaReadTimeout } from '../services/media/cloud'
import { discardNavigationRead, findNavigationRead, findRecentNavigationRead, holdNavigationCover, parkNavigationRead, setMediaNavigationTarget } from '../services/media/navigation-reads'
import { createMediaViewer, postMediaLayout, setGridOffscreen } from '../services/media/view'
import { beginWallMediaVisit } from '../services/media/wall-diagnostics'
import { useCommunityStore } from '../stores/community'
import { reducedMotion } from '../utils/motion'
import PostMediaGallery from './media/PostMediaGallery.vue'

const props = withDefaults(defineProps<{ postId: string, items: PostMediaItem[], scopeKey: string, active?: boolean, inline?: boolean, diagnose?: boolean }>(), { active: true })
const community = useCommunityStore()
const browserLocal = computed(() => {
  // #ifdef H5
  if (community.backendMode === 'local' && canUseBrowserPhotos())
    return true
  // #endif
  return false
})
const visible = ref(true)
const privateThumbnails = ref(false)
const reserveCover = ref(false)
const unavailable = ref<false | 'media' | 'post'>(false)
const layout = computed(() => postMediaLayout(props.items))
const cardInView = ref(false)
const coverReady = ref(false)
const retryDetails = ref(false)
const viewer = shallowRef<ReturnType<typeof createMediaViewer>>()
const gallery = ref<InstanceType<typeof PostMediaGallery>>()
const suspended = ref(false)
const diagnostic = shallowRef<ReturnType<typeof beginWallMediaVisit>>()
const instance = getCurrentInstance()?.proxy
const postAccessDenials = new Set(['NOT_FOUND', 'FORBIDDEN', 'POST_HIDDEN', 'POST_DELETED', 'UNAUTHORIZED', 'ACCOUNT_REQUIRED', 'ACCOUNT_DELETING'])
let observer: ReturnType<typeof uni.createIntersectionObserver> | undefined
let epoch = 0
let checkingPostEpoch: number | undefined
let covered: ReturnType<typeof holdNavigationCover>
let activeCloudRead: { scope: string, policy: string, port: MediaReadPort } | undefined
function clearViewer() {
  epoch++
  covered?.release()
  covered = undefined
  suspended.value = false
  setGridOffscreen(clearViewer, false)
  coverReady.value = false
  retryDetails.value = false
  unavailable.value = false
  viewer.value?.reset()
  viewer.value = undefined
  activeCloudRead = undefined
  privateThumbnails.value = false
}
function disconnectObserver() {
  observer?.disconnect()
  observer = undefined
}
function clear() {
  disconnectObserver()
  cardInView.value = false
  diagnostic.value = undefined
  clearViewer()
}
function startDiagnostic() {
  if (props.diagnose)
    diagnostic.value = beginWallMediaVisit(props.scopeKey, props.inline ? 'wall' : 'detail')
}
async function checkPostAccess() {
  const version = epoch
  if (community.backendMode !== 'cloud' || !viewer.value || checkingPostEpoch === version)
    return
  checkingPostEpoch = version
  try {
    // The media endpoint deliberately uses the same error for an individual
    // attachment and a hidden post. Reuse the post endpoint without changing
    // the feed cache or accepting an obsolete account's response.
    const result = await withMediaReadTimeout(() => cloudTransport(COMMUNITY_ACTIONS.detail, { postId: props.postId })) as {
      ok?: unknown
      error?: { code?: unknown }
    } | null
    const code = result?.error?.code
    if (version === epoch && result?.ok === false && typeof code === 'string' && postAccessDenials.has(code)) {
      discardNavigationRead(props.scopeKey)
      clearViewer()
      reserveCover.value = false
      unavailable.value = 'post'
    }
  }
  catch { /* A transport failure supplies no post access decision. */ }
  finally {
    if (checkingPostEpoch === version)
      checkingPostEpoch = undefined
  }
}
async function configureViewer() {
  const version = epoch
  try {
    if (community.backendMode === 'local') {
      let port
      // #ifdef H5
      if (browserLocal.value)
        port = browserPhotoReadPort(community.currentUser.id)
      // #endif
      viewer.value = createMediaViewer(port ?? localPhotoReadPort(community.currentUser.id))
      privateThumbnails.value = true
      reserveCover.value = !!props.inline
      return
    }
    if (props.items.some(item => item.id.startsWith('lp_')))
      return
    const parked = findRecentNavigationRead(props.scopeKey)
    if (parked) {
      // Continue the same private gallery. Each file still gets a fresh server check.
      privateThumbnails.value = true
      reserveCover.value = !!props.inline
      activeCloudRead = parked
      viewer.value = createMediaViewer(parked.port)
      return
    }
    const envelope = await readDisplayCapabilities(community, () => withMediaReadTimeout(() => cloudTransport('getMediaCapabilities', {})))
    const capability = parseCommunityMediaCapabilities(envelope)
    if (version !== epoch)
      return
    if (!capability.access || (props.inline && !capability.privateThumbnails)) {
      discardNavigationRead(props.scopeKey)
      reserveCover.value = false
      unavailable.value = 'media'
      return
    }
    privateThumbnails.value = capability.privateThumbnails === true
    reserveCover.value = !!props.inline && privateThumbnails.value
    const scope = props.scopeKey
    const policy = JSON.stringify(envelope)
    const port = findNavigationRead(scope, policy) ?? createCloudMediaPorts(cloudTransport, createWeChatMediaFiles(), envelope).read
    activeCloudRead = { scope, policy, port }
    viewer.value = createMediaViewer(port)
  }
  catch (error) {
    const code = (error as { code?: string } | null)?.code
    if (version === epoch) {
      reserveCover.value = false
      retryDetails.value = code === 'MEDIA_READ_TIMEOUT' || code === 'NETWORK_ERROR'
      unavailable.value = retryDetails.value ? false : 'media'
    }
  }
}
async function configure() {
  clear()
  if (!visible.value || !props.active || !props.items?.length || community.accountState !== 'active' || community.ownDataBusy || (!browserLocal.value && typeof wx === 'undefined'))
    return
  if (!props.inline) {
    startDiagnostic()
    await configureViewer()
    return
  }
  await observeInline()
}
async function observeInline() {
  // Do not charge a capability query for every post merely added to a feed.
  const version = epoch
  await nextTick()
  if (version !== epoch || observer)
    return
  if (typeof uni === 'undefined' || typeof uni.createIntersectionObserver !== 'function') {
    reserveCover.value = false
    return
  }
  try {
    const slot = uni.createIntersectionObserver(instance)
    observer = slot
    slot.relativeToViewport().observe('.inline-media-slot', (entry) => {
      const intersects = entry.intersectionRatio > 0
      if (observer !== slot || intersects === cardInView.value)
        return
      cardInView.value = intersects
      if (unavailable.value === 'post')
        return
      if (intersects) {
        startDiagnostic()
        setGridOffscreen(clearViewer, false)
        if (!viewer.value)
          void configureViewer()
      }
      else if (coverReady.value) {
        diagnostic.value = undefined
        setGridOffscreen(clearViewer, true)
      }
      else {
        diagnostic.value = undefined
        clearViewer()
      }
    })
  }
  catch {
    clear()
    reserveCover.value = false
  }
}
watch([
  () => props.scopeKey,
  () => props.postId,
  () => props.items?.map(item => item.id).join(','),
  () => props.active,
  () => props.inline,
  () => community.backendEnvironment,
  () => community.currentUser?.id,
  () => community.accountRevision,
  () => community.accountState,
  () => community.backendMode,
  () => community.ownDataBusy,
], (_, previous) => {
  if (previous?.[0] && (previous[0] !== props.scopeKey || community.accountState !== 'active' || community.ownDataBusy))
    discardNavigationRead(previous[0])
  reserveCover.value = !!props.inline && (browserLocal.value || typeof wx !== 'undefined') && community.accountState === 'active' && !community.ownDataBusy
  void configure()
}, { immediate: true, flush: 'sync' })
function retainReadWhenLeaving() {
  const current = activeCloudRead
  if (current && privateThumbnails.value && (!props.inline || cardInView.value) && community.accountState === 'active' && !community.ownDataBusy)
    parkNavigationRead(current.scope, current.policy, current.port, props.items)
  if (!props.inline)
    setMediaNavigationTarget()
}

function suspendForDetail() {
  const component = gallery.value
  if (!props.inline || !visible.value || !cardInView.value || !viewer.value?.canRecheckGrid || !component?.canHoldCover())
    return
  retainReadWhenLeaving()
  const cover = holdNavigationCover(props.scopeKey, clear)
  if (!cover)
    return
  covered = cover
  suspended.value = true
  // Wait for the native image component's setData callback before navigation.
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([
    component.maskCommitted(),
    new Promise<false>((resolve) => { timer = setTimeout(resolve, 180, false) }),
  ]).then((committed) => {
    clearTimeout(timer)
    if (!committed && covered === cover)
      clear()
  }, () => {
    clearTimeout(timer)
    if (covered === cover)
      clear()
  })
}

function resumeCover() {
  if (!covered?.valid())
    return false
  covered.release()
  covered = undefined
  startDiagnostic()
  suspended.value = false
  void observeInline()
  return true
}

function detailNavigationFailed() {
  if (!suspended.value)
    return
  if (!resumeCover())
    void configure()
}

defineExpose({ suspendForDetail, detailNavigationFailed })

onHide(() => {
  visible.value = false
  if (covered?.valid()) {
    disconnectObserver()
    diagnostic.value = undefined
    return
  }
  retainReadWhenLeaving()
  clear()
})
onShow(() => {
  if (visible.value)
    return
  visible.value = true
  if (!resumeCover())
    void configure()
})
onBeforeUnmount(() => {
  visible.value = false
  if (!props.inline)
    retainReadWhenLeaving()
  clear()
})
</script>

<template>
  <view v-if="inline || viewer || retryDetails || unavailable" :class="{ 'inline-media-slot': inline }">
    <PostMediaGallery v-if="viewer" ref="gallery" :post-id="postId" :items="items" :scope-key="scopeKey" :viewer="viewer" :animate="!reducedMotion" :private-thumbnails="privateThumbnails" :preload-first-preview="!inline && community.backendMode === 'cloud'" :active="active && (visible || suspended)" :inline="inline" :in-viewport="cardInView" :suspended="suspended" :local="community.backendMode === 'local'" :browser-download="browserLocal" :diagnostic="diagnostic" @cover-ready="coverReady = $event" @check-post-access="checkPostAccess" />
    <button v-else-if="retryDetails" class="media-retry" @tap.stop="configure">
      图片加载失败，点此重试
    </button>
    <view v-else-if="reserveCover" class="reserved" :style="layout.grid" aria-hidden="true">
      <view v-for="item in items" :key="item.id" class="reserved-cell" :style="layout.cell" />
    </view>
    <view v-else class="inline-media-fallback">
      <text class="inline-media-count">{{ inline && unavailable !== 'post' ? `${items.length} 张图片 · 进入详情查看` : '图片暂不可查看' }}</text>
    </view>
  </view>
</template>

<style scoped>
.inline-media-slot { margin-top: 16rpx; }
.media-retry { display: flex; align-items: center; justify-content: center; min-height: 44px; margin-top: 12rpx; font-size: 14px; color: var(--ny-ink-secondary); background: var(--ny-surface-tint); }
.reserved { display: grid; gap: 6rpx; margin-top: 12rpx; }
.reserved-cell { height: 0; padding-top: 100%; border-radius: 10rpx; background: var(--ny-surface-tint); }
.inline-media-count { color: var(--ny-ink-secondary); font-size: 24rpx; }
</style>
