<script setup lang="ts">
import type { ShopDetail, ShopReply, ShopReview } from '../../repositories/shops'
import type { CommunityPost } from '../../types/community'
import { onHide, onLoad, onShareAppMessage, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, nextTick, ref, watch } from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import { createResourcePreview } from '../../components/resource-preview'
import { getCommunityRepository } from '../../repositories/community'
import { getShopPreviewActor, shopDetailUrl, shopMutationRequest, shopPhotoUrl, shopPreviewActorEvent, shopPreviewEnabled, shopPreviewPhotos, shopRepository } from '../../repositories/shops'
import { useCommunityStore } from '../../stores/community'
import { reducedMotion } from '../../utils/motion'
import { uniqueById } from '../../utils/pagination'
import { choosePhotos, readPendingPhoto, registerPhoto } from './preview-photos'
import ShopPreviewActor from './ShopPreviewActor.vue'

const album = createResourcePreview()
const reviewsPerPage = 12
const storeId = ref('')
const detail = ref<Omit<ShopDetail, 'rating'> & { rating?: ShopDetail['rating'] }>()
const pinnedReview = ref<ShopReview>()
const nextReviewCursor = ref<string>()
const reviewsLoadingMore = ref(false)
const reviewsPageError = ref('')
const reviewsChanged = ref(false)
const reviewCursors = new Set<string>()
const linkedPosts = ref<CommunityPost[]>([])
const postsState = ref<'loading' | 'ready' | 'error'>('loading')
const loading = ref(true)
const error = ref('')
const notices = ref('')
const actionError = ref('')
const busy = ref(false)
const editor = ref(false)
const editRevision = ref(0)
const score = ref(0)
const content = ref('')
const photos = ref<string[]>([])
const selectedThumbs = ref<Record<string, string>>({})
const addingPhotos = ref(false)
const threadId = ref('')
const threadRevision = ref<number>()
const detached = ref<{ reason: string, text: string }[]>([])
const replies = ref<ShopReply[]>([])
const repliesLoading = ref(false)
const repliesError = ref('')
const replySeekId = ref('')
const replyUnavailable = ref(false)
const parent = ref<ShopReply>()
const replyText = ref('')
const reportTarget = ref<{ reviewId: string, expectedPublicRevision: number, replyId?: string }>()
const reportText = ref('')
const highlightedReply = ref('')
const mutation = shopMutationRequest()
let requestSequence = 0
let threadSequence = 0
let actorSequence = 0
let visible = false
let requestEditor = false
let deepLink: { reviewId: string, replyId?: string } | undefined
let routeReviewId: string | undefined
let photoReviewId: string | undefined
let discussionToRestore: string | undefined

const reviews = computed(() => {
  if (!detail.value)
    return []
  const rows = detail.value.reviews
  const pinned = pinnedReview.value
  return pinned ? [rows.find(item => item.id === pinned.id) ?? pinned, ...rows.filter(item => item.id !== pinned.id)] : rows
})
const mine = computed(() => detail.value?.myReview ?? reviews.value.find(review => review.mine))
const staleDraft = computed(() => editor.value && editRevision.value !== (mine.value?.revision ?? 0))
const correction = computed(() => detail.value?.store.primaryMaterial ?? detail.value?.store.materialRefs?.[0])
const rating = computed(() => detail.value?.rating)
const reviewStatus: Record<ShopReview['status'], string> = {
  pending: '审核中',
  public: '已公开',
  rejected: '审核未通过',
  withdrawn: '已撤回',
  hidden: '已隐藏',
}

function textError(cause: unknown) {
  return cause instanceof Error ? cause.message : '操作暂未完成，请重试。'
}
function open(url: string) {
  uni.navigateTo({ url })
}
function showPost(id: string) {
  open(`/pages/community/post-detail?id=${encodeURIComponent(id)}`)
}
function copyAddress() {
  const address = detail.value?.store.location
  if (address)
    uni.setClipboardData({ data: address })
}
function correctionPage() {
  if (correction.value)
    open(`/pages/materials/feedback?id=${encodeURIComponent(correction.value.materialId)}`)
}
function resetReviewPages() {
  nextReviewCursor.value = undefined
  reviewsLoadingMore.value = false
  reviewsPageError.value = ''
  reviewsChanged.value = false
  reviewCursors.clear()
}
function reviewCursor(page: ShopDetail['reviewPage']) {
  if (!page?.hasMore)
    return undefined
  if (!page.cursor || reviewCursors.has(page.cursor))
    throw new Error('未能读取后续评价，请重试。')
  reviewCursors.add(page.cursor)
  return page.cursor
}
async function refresh(preferredReviewId?: string) {
  if (!visible)
    return
  const serial = ++requestSequence
  const currentStore = storeId.value
  if (!currentStore) {
    loading.value = false
    error.value = '门店链接不完整，请从目录中重新选择门店。'
    return
  }
  const reviewId = deepLink?.reviewId || preferredReviewId || threadId.value || discussionToRestore || routeReviewId
  loading.value = true
  resetReviewPages()
  error.value = ''
  linkedPosts.value = []
  postsState.value = 'loading'
  try {
    const result = await shopRepository.getStore({ storeId: currentStore, limit: reviewsPerPage, ...(reviewId && { reviewId }) })
    if (serial !== requestSequence)
      return
    nextReviewCursor.value = reviewCursor(result.reviewPage)
    const firstPage = uniqueById([], result.reviews)
    const focus = result.focusedReview
    pinnedReview.value = focus && focus.id === reviewId && focus.storeId === currentStore && !firstPage.some(row => row.id === focus.id) ? focus : undefined
    detail.value = { ...result, reviews: firstPage }
    // Re-entering a store may return a different publication under the same ID.
    if (threadId.value && !reviews.value.some(row => row.id === threadId.value && row.publicRevision === threadRevision.value))
      detachReply()
    const target = reportTarget.value
    if (target && !reviews.value.some(row => row.id === target.reviewId && row.publicRevision === target.expectedPublicRevision))
      detachReport()
    const discussion = discussionToRestore
    discussionToRestore = undefined
    if (!deepLink && discussion && reviews.value.some(review => review.id === discussion))
      void loadThread(discussion)
    if (requestEditor && result.canWrite)
      startEdit()
    requestEditor = false
    void readLinkedPosts(currentStore, serial)
    if (deepLink) {
      const target = deepLink
      if (reviews.value.some(review => review.id === target.reviewId)) {
        void focusDiscussion(target, serial)
      }
      else {
        deepLink = undefined
        notices.value = '原评价已不可查看。'
      }
    }
  }
  catch (cause) {
    if (serial === requestSequence) {
      detail.value = undefined
      error.value = textError(cause)
    }
  }
  finally {
    if (serial === requestSequence)
      loading.value = false
  }
}
async function readLinkedPosts(storeId: string, serial: number) {
  try {
    const page = await getCommunityRepository().listPosts({ storeId, limit: 8 })
    if (serial === requestSequence) {
      linkedPosts.value = page.items
      postsState.value = 'ready'
    }
  }
  catch {
    if (serial === requestSequence)
      postsState.value = 'error'
  }
}
async function focusDiscussion(target: NonNullable<typeof deepLink>, serial: number) {
  await loadThread(target.reviewId, target.replyId)
  if (serial !== requestSequence || deepLink !== target)
    return
  deepLink = undefined
  if (threadId.value === target.reviewId && !highlightedReply.value)
    uni.pageScrollTo({ selector: `#shop-review-${target.reviewId}`, duration: 150 })
}
async function loadMoreReviews() {
  const current = detail.value
  const cursor = nextReviewCursor.value
  if (!current || !cursor || loading.value || busy.value || reviewsLoadingMore.value || reviewsChanged.value)
    return
  const serial = requestSequence
  const isCurrent = () => serial === requestSequence && cursor === nextReviewCursor.value
  reviewsLoadingMore.value = true
  reviewsPageError.value = ''
  try {
    const result = await shopRepository.getStore({ storeId: current.store.id, cursor, limit: reviewsPerPage })
    if (!isCurrent())
      return
    const next = reviewCursor(result.reviewPage)
    detail.value = { ...current, reviews: uniqueById(current.reviews, result.reviews), rating: result.rating }
    nextReviewCursor.value = next
  }
  catch (cause) {
    if (isCurrent()) {
      if ((cause as { code?: string })?.code === 'CONFLICT') {
        reviewsChanged.value = true
        detail.value = { ...current, reviews: [], focusedReview: undefined, rating: undefined }
        pinnedReview.value = undefined
        nextReviewCursor.value = undefined
        discussionToRestore = threadId.value || undefined
        detachReply()
      }
      else {
        reviewsPageError.value = textError(cause)
      }
    }
  }
  finally {
    if (serial === requestSequence)
      reviewsLoadingMore.value = false
  }
}
function detachReply() {
  if (replyText.value.trim())
    detached.value.push({ reason: '回复未发送', text: replyText.value })
  closeDiscussion()
}
function detachReport() {
  if (reportText.value.trim())
    detached.value.push({ reason: '举报未提交', text: reportText.value })
  reportText.value = ''
  reportTarget.value = undefined
}
function copyNote(text: string) {
  uni.setClipboardData({ data: text })
}
function closeDiscussion() {
  ++threadSequence
  threadId.value = ''
  threadRevision.value = undefined
  replies.value = []
  repliesLoading.value = false
  repliesError.value = ''
  replySeekId.value = ''
  replyUnavailable.value = false
  parent.value = undefined
  replyText.value = ''
  highlightedReply.value = ''
}
function resetContext() {
  album.close()
  ++requestSequence
  ++actorSequence
  resetReviewPages()
  closeDiscussion()
  detached.value = []
  photoReviewId = undefined
  discussionToRestore = undefined
  addingPhotos.value = false
  selectedThumbs.value = {}
  photos.value = []
  busy.value = false
  editor.value = false
  detail.value = undefined
  pinnedReview.value = undefined
  linkedPosts.value = []
  postsState.value = 'loading'
  reportTarget.value = undefined
  reportText.value = ''
  actionError.value = ''
  notices.value = ''
  mutation.clear()
  loading.value = true
}
function resetIdentity() {
  resetContext()
  if (visible)
    void refresh()
}
if (shopPreviewEnabled) {
  uni.$on(shopPreviewActorEvent, resetIdentity)
}
else {
  const community = useCommunityStore()
  watch([() => community.accountRevision, () => community.currentUser.id, () => community.accountState, () => community.ownDataBusy], resetIdentity, { flush: 'sync' })
}
onLoad((query) => {
  const currentStore = typeof query?.id === 'string' ? query.id.trim() : ''
  if (storeId.value && storeId.value !== currentStore)
    resetContext()
  storeId.value = currentStore
  requestEditor = query?.write === '1'
  routeReviewId = typeof query?.reviewId === 'string' ? query.reviewId : undefined
  deepLink = routeReviewId ? { reviewId: routeReviewId, replyId: typeof query?.replyId === 'string' ? query.replyId : undefined } : undefined
})
onShow(() => {
  visible = true
  notices.value = ''
  const reviewId = photoReviewId
  photoReviewId = undefined
  void refresh(reviewId)
})
function leave() {
  album.close()
  visible = false
  ++requestSequence
  ++threadSequence
  if (repliesLoading.value && !deepLink)
    discussionToRestore = threadId.value || undefined
  repliesLoading.value = false
}
onHide(leave)
onUnload(() => {
  leave()
  ++actorSequence
  if (shopPreviewEnabled)
    uni.$off(shopPreviewActorEvent, resetIdentity)
})
onShareAppMessage(() => ({ title: detail.value?.store.name || '江粤探店', path: detail.value ? shopDetailUrl(detail.value.store.id) : '/pages/shops/index' }))

async function startEdit() {
  editRevision.value = mine.value?.revision ?? 0
  const review = mine.value?.status === 'withdrawn' ? undefined : mine.value
  notices.value = ''
  score.value = review?.score ?? 0
  content.value = review?.content ?? ''
  photos.value = detail.value?.imagesEnabled ? [...(review?.photos ?? [])] : []
  selectedThumbs.value = {}
  editor.value = true
  actionError.value = ''
  if (!review || !['pending', 'rejected'].includes(review.status))
    return
  const serial = actorSequence
  for (const [index, token] of (review.photos ?? []).entries()) {
    if (!token.startsWith('shop_local_'))
      continue
    try {
      const src = await readPendingPhoto(review.id, review.revision, index, storeId.value)
      if (serial !== actorSequence || !editor.value)
        return
      selectedThumbs.value[token] = src
    }
    catch (cause) {
      if (serial === actorSequence && editor.value)
        actionError.value = textError(cause)
    }
  }
}
function copyDraft() {
  uni.setClipboardData({ data: content.value })
}
function togglePhoto(id: string) {
  if (photos.value.includes(id))
    photos.value = photos.value.filter(photo => photo !== id)
  else if (photos.value.length < 3)
    photos.value = [...photos.value, id]
}
async function addPhotos() {
  if (addingPhotos.value || !editor.value || photos.value.length >= 3)
    return
  const serial = actorSequence
  const actor = getShopPreviewActor()
  addingPhotos.value = true
  actionError.value = ''
  let failures = 0
  try {
    for (const photo of await choosePhotos(3 - photos.value.length)) {
      if (serial !== actorSequence || !editor.value)
        break
      try {
        const id = await registerPhoto(storeId.value, photo, actor)
        if (serial !== actorSequence || !editor.value)
          break
        selectedThumbs.value[id] = photo.path
        if (!photos.value.includes(id))
          photos.value.push(id)
      }
      catch (cause) {
        failures++
        if (serial === actorSequence)
          actionError.value = `${failures} 张照片未添加。${textError(cause)}`
      }
    }
  }
  catch (cause) {
    if (serial === actorSequence)
      actionError.value = textError(cause)
  }
  finally {
    if (serial === actorSequence)
      addingPhotos.value = false
  }
}
function draftThumb(token: string) {
  return selectedThumbs.value[token] || (mine.value?.status === 'public' ? shopPhotoUrl(storeId.value, mine.value.id, token) : undefined)
}
async function action(work: () => Promise<unknown>, message: string, then?: () => void, reviewId?: string, onChanged?: () => void) {
  if (busy.value)
    return
  const serial = actorSequence
  busy.value = true
  actionError.value = ''
  notices.value = ''
  try {
    await work()
    if (serial !== actorSequence)
      return
    mutation.clear()
    then?.()
    notices.value = message
    await refresh(reviewId)
  }
  catch (cause) {
    if (serial === actorSequence) {
      if (onChanged && changedTarget(cause)) {
        onChanged()
        await refresh(reviewId)
      }
      else {
        actionError.value = textError(cause)
      }
    }
  }
  finally {
    if (serial === actorSequence)
      busy.value = false
  }
}
function submit() {
  if (!editor.value || loading.value || staleDraft.value || !detail.value?.canWrite)
    return
  const input = { storeId: storeId.value, score: score.value, content: content.value.trim(), expectedRevision: editRevision.value, photos: photos.value }
  void action(() => shopRepository.submit({ ...input, requestId: mutation.id(['submit', input]) }), '评价已提交。', () => {
    editor.value = false
  }, mine.value?.id)
}
function share(review: ShopReview, removing = false) {
  const input = { reviewId: review.id, expectedRevision: mine.value?.revision ?? review.revision }
  const operation = removing ? 'unshare' : 'share'
  void action(() => shopRepository[operation]({ ...input, requestId: mutation.id([operation, input]) }), removing ? '已取消墙上分享，门店讨论仍可查看。' : '已分享到校园墙。', undefined, review.id)
}
function withdraw(review: ShopReview) {
  const serial = requestSequence
  uni.showModal({
    title: '撤回评价',
    content: '门店和校园墙都将停止展示这条评价，分数会重新计算。',
    success: ({ confirm }) => {
      if (!confirm || !visible || serial !== requestSequence)
        return
      const input = { reviewId: review.id, expectedRevision: review.revision }
      void action(() => shopRepository.withdraw({ ...input, requestId: mutation.id(['withdraw', input]) }), '评价已撤回。', () => {
        closeDiscussion()
        editor.value = false
      })
    },
  })
}
function changedTarget(cause: unknown) {
  const code = (cause as { code?: string })?.code
  return code === 'CONFLICT' || code === 'NOT_FOUND'
}
async function loadThread(reviewId: string, replyId?: string) {
  if (!visible)
    return
  const serial = ++threadSequence
  const isCurrent = () => serial === threadSequence && threadId.value === reviewId
  threadId.value = reviewId
  threadRevision.value = reviews.value.find(row => row.id === reviewId)?.publicRevision
  replySeekId.value = replyId || ''
  repliesLoading.value = true
  repliesError.value = ''
  replyUnavailable.value = false
  highlightedReply.value = ''
  try {
    const targetVersion = threadRevision.value === undefined ? { reviewId } : { reviewId, expectedPublicRevision: threadRevision.value }
    const first = await shopRepository.listReplies({ ...targetVersion, ...(replyId && { replyId }) })
    if (!isCurrent())
      return
    const firstItems = uniqueById([], first.items)
    if (!replyId) {
      replies.value = firstItems
      return
    }
    const matchesTarget = (item: ShopReply) => item.id === replyId && (!item.reviewId || item.reviewId === reviewId)
    const hasExactResult = Object.hasOwn(first, 'focusedReply')
    let target: ShopReply | undefined
    if (hasExactResult) {
      const focus = first.focusedReply
      if (focus?.reviewId === reviewId && matchesTarget(focus))
        target = focus
      // The targeted response includes a later authority check than the page.
      const position = firstItems.findIndex(item => item.id === replyId)
      if (position >= 0)
        firstItems.splice(position, 1, ...(target ? [target] : []))
    }
    else {
      // A previously deployed service can still locate older public replies
      // using its existing cursor. Display only the target with the first page.
      target = firstItems.find(matchesTarget)
      const used = new Set<string>()
      let current = first
      while (!target && current.hasMore) {
        if (!current.cursor || used.has(current.cursor))
          throw new Error('讨论列表暂时无法继续读取。')
        used.add(current.cursor)
        current = await shopRepository.listReplies({ ...targetVersion, cursor: current.cursor })
        if (!isCurrent())
          return
        target = current.items.find(matchesTarget)
      }
    }
    replies.value = target && !firstItems.some(item => item.id === target.id) ? [target, ...firstItems] : firstItems
    replyUnavailable.value = !target
    if (target) {
      highlightedReply.value = target.id
      await nextTick()
      if (isCurrent())
        uni.pageScrollTo({ selector: `#shop-reply-${target.id}`, duration: 150 })
    }
  }
  catch (cause) {
    if (isCurrent() && changedTarget(cause)) {
      deepLink = undefined
      detachReply()
      notices.value = '原评价已变化或不可查看，请重新核对。'
      await refresh(reviewId)
    }
    else if (isCurrent()) {
      replies.value = []
      repliesError.value = textError(cause)
    }
  }
  finally {
    if (isCurrent())
      repliesLoading.value = false
  }
}
function toggleReplies(reviewId: string) {
  const closing = threadId.value === reviewId
  closeDiscussion()
  if (!closing)
    void loadThread(reviewId)
}
function sendReply() {
  if (!threadId.value || !replyText.value.trim() || loading.value || threadRevision.value === undefined)
    return
  const input = { reviewId: threadId.value, expectedPublicRevision: threadRevision.value, content: replyText.value.trim(), parentId: parent.value?.id }
  void action(() => shopRepository.reply({ ...input, requestId: mutation.id(['reply', input]) }), '已发送回复。', () => {
    parent.value = undefined
    replyText.value = ''
    void loadThread(input.reviewId)
  }, input.reviewId, detachReply)
}
function report(reviewId: string, replyId?: string) {
  const expectedPublicRevision = reviews.value.find(row => row.id === reviewId)?.publicRevision
  if (expectedPublicRevision === undefined)
    return
  reportTarget.value = { reviewId, expectedPublicRevision, replyId }
  reportText.value = ''
}
function sendReport() {
  if (loading.value || !reportTarget.value || !reportText.value.trim())
    return
  const input = { ...reportTarget.value, reason: reportText.value.trim() }
  void action(() => shopRepository.report({ ...input, requestId: mutation.id(['report', input]) }), '已提交给负责人。', () => {
    reportTarget.value = undefined
    reportText.value = ''
  }, input.reviewId, detachReport)
}
function publicPhotos(review: ShopReview): string[] {
  return (review.photos ?? []).map(token => shopPhotoUrl(storeId.value, review.id, token)).filter((url): url is string => !!url)
}
function showPhoto(url: string, review: ShopReview) {
  photoReviewId = review.id
  album.open({ current: url, urls: publicPhotos(review) })
}
</script>

<template>
  <view class="shop-page" :class="{ 'shop-motion': !reducedMotion }">
    <CampusHeader :title="detail?.store.name || '门店详情'" :eyebrow="detail ? (detail.store.scope === 'campus' ? '校内店铺' : '江粤周边') : undefined" />
    <view class="shop-content">
      <ShopPreviewActor />
      <CampusState v-if="loading && !detail" title="正在读取门店" tone="loading" />
      <CampusState v-else-if="!detail" title="门店暂不可查看" :description="error" tone="error">
        <button v-if="storeId" class="shop-button" @click="refresh()">
          重试
        </button>
        <button class="shop-button" @click="open('/pages/shops/index')">
          查看门店目录
        </button>
      </CampusState>
      <template v-else>
        <view class="shop-panel facts">
          <text class="shop-text">{{ [detail.store.campus, detail.store.district, detail.store.category].filter(Boolean).join(' · ') }}</text>
          <text class="shop-text">{{ detail.store.location || '位置待核对' }}</text>
          <text class="shop-muted">营业 {{ detail.store.hours || '待核对' }}</text>
          <text class="shop-muted">资料核对 {{ detail.store.verifiedAt || '待核对' }}</text>
          <view class="shop-actions">
            <button v-if="detail.store.location" class="shop-link" @click="copyAddress">
              复制位置
            </button>
            <button v-if="correction" class="shop-link" @click="correctionPage">
              资料纠错
            </button>
          </view>
        </view>
        <view class="shop-panel" aria-live="polite">
          <text class="shop-section-title">同学评价</text>
          <view v-if="rating" class="shop-actions">
            <text v-if="rating?.average !== undefined" class="rating">{{ rating.average.toFixed(1) }} 分</text>
            <text class="shop-muted">{{ rating.count }} 人评价</text>
          </view>
          <view class="shop-actions">
            <button v-if="detail.canWrite && !editor" class="shop-button shop-primary" @click="startEdit">
              {{ mine && mine.status !== 'withdrawn' ? '编辑我的评价' : '写评价' }}
            </button>
            <button class="shop-button" @click="open('/pages/shops/mine')">
              我的评价
            </button>
            <button v-if="detail.canModerate" class="shop-button" @click="open('/pages/shops/manage')">
              点评管理
            </button>
          </view>
          <text v-if="mine && mine.status !== 'public'" class="shop-muted">我的评价{{ reviewStatus[mine.status] }}{{ mine.status === 'pending' && mine.visible ? '，上次通过的版本仍公开。' : '。' }}</text>
          <text v-if="notices" class="shop-muted" :class="{ 'ny-enter': !reducedMotion }" role="status">{{ notices }}</text>
          <text v-if="actionError" class="shop-error" role="alert">{{ actionError }}</text>
          <view v-for="(note, i) in detached" :key="i" class="shop-entry">
            <text class="shop-text" role="status">{{ note.reason }}。原内容已变化或不可查看，请重新核对。</text>
            <text class="shop-text" user-select>{{ note.text }}</text>
            <view class="shop-actions">
              <button class="shop-button" @click="copyNote(note.text)">
                复制文字
              </button>
              <button class="shop-button" @click="detached.splice(i, 1)">
                丢弃草稿
              </button>
            </view>
          </view>
          <view v-if="staleDraft" class="shop-entry">
            <text class="shop-text" role="status">旧稿无法提交。{{ content.trim() ? '重写会清空旧稿，请先复制要保留的文字。' : '请重新填写评价。' }}</text>
            <text v-if="content.trim()" class="shop-text" user-select>{{ content }}</text>
            <view class="shop-actions">
              <button v-if="content.trim()" class="shop-button" @click="copyDraft">
                复制旧稿
              </button>
              <button v-if="detail.canWrite" class="shop-button shop-primary" :disabled="loading || busy || addingPhotos" @click="startEdit">
                {{ mine?.status === 'withdrawn' ? '重新写评价' : '重新编辑' }}
              </button>
            </view>
          </view>
          <view v-else-if="editor" class="shop-entry">
            <text class="shop-text">给这家分店评分</text>
            <view class="shop-actions" aria-label="选择评分">
              <button v-for="n in 5" :key="n" class="shop-button" :class="{ 'shop-primary': score === n }" :aria-pressed="score === n" @click="score = n">
                {{ n }} 分
              </button>
            </view>
            <textarea v-model="content" class="shop-field" aria-label="评价正文" :maxlength="300" placeholder="写下亲身体验，例如分量、价格或等待时间。" />
            <view v-if="detail.imagesEnabled && shopPreviewEnabled" class="shop-actions">
              <button class="shop-button" :disabled="busy || addingPhotos || photos.length >= 3" @click="addPhotos">
                {{ addingPhotos ? '正在添加照片…' : '添加照片' }}
              </button>
              <text class="shop-muted">{{ photos.length }}/3 张</text>
            </view>
            <view v-if="photos.length" class="photos">
              <button v-for="(token, i) in photos.filter(id => id.startsWith('shop_local_'))" :key="token" class="draft-image" :disabled="busy || addingPhotos" :aria-label="`移除照片 ${i + 1}`" @click="togglePhoto(token)">
                <image v-if="draftThumb(token)" :src="draftThumb(token)" mode="aspectFill" /><text>移除</text>
              </button>
            </view>
            <view v-if="detail.imagesEnabled && shopPreviewEnabled" class="shop-actions">
              <button v-for="photo in shopPreviewPhotos" :key="photo.id" class="shop-button" :disabled="busy || addingPhotos || (!photos.includes(photo.id) && photos.length >= 3)" :class="{ 'shop-primary': photos.includes(photo.id) }" :aria-pressed="photos.includes(photo.id)" @click="togglePhoto(photo.id)">
                {{ photo.label }}
              </button>
            </view>
            <view class="shop-actions">
              <button class="shop-button shop-primary" :disabled="loading || busy || addingPhotos || !score || !content.trim()" @click="submit">
                提交审核
              </button>
              <button class="shop-button" :disabled="busy || addingPhotos" @click="editor = false">
                取消
              </button>
              <button v-if="mine && mine.status !== 'withdrawn'" class="shop-button shop-danger" :disabled="busy" @click="withdraw(mine)">
                撤回评价
              </button>
            </view>
          </view>
          <text v-if="rating?.count === 0 && !reviews.length" class="shop-muted">还没有公开评价。</text>
          <view v-for="review in reviews" :id="`shop-review-${review.id}`" :key="review.id" class="shop-entry">
            <view class="shop-entry-heading">
              <text>{{ review.authorName }}</text><text class="shop-score">{{ review.score }} 分</text>
            </view>
            <text class="shop-text">{{ review.content }}</text>
            <view v-if="publicPhotos(review).length" class="photos">
              <button v-for="url in publicPhotos(review)" :key="url" class="photo" hover-class="ny-pressed" aria-label="查看评价图片" @click="showPhoto(url, review)">
                <image :src="url" mode="aspectFill" />
              </button>
            </view>
            <view class="shop-actions">
              <button class="shop-link" :disabled="busy" @click="toggleReplies(review.id)">
                {{ threadId === review.id ? '收起讨论' : '查看讨论' }}
              </button>
              <template v-if="review.mine">
                <button v-if="!review.shared" class="shop-link" :disabled="busy" @click="share(review)">
                  分享到校园墙
                </button>
                <button v-else class="shop-link" :disabled="busy" @click="share(review, true)">
                  取消墙上分享
                </button>
              </template>
              <button v-else-if="detail.canWrite && review.publicRevision !== undefined" class="shop-link" :disabled="busy" @click="report(review.id)">
                举报评价
              </button>
            </view>
            <view v-if="threadId === review.id" class="shop-entry">
              <text v-if="repliesLoading" class="shop-muted ny-await" role="status">正在读取讨论</text>
              <button v-else-if="repliesError" class="shop-link shop-danger" @click="loadThread(review.id, replySeekId || undefined)">
                {{ repliesError }} 点击重试
              </button>
              <text v-else-if="replyUnavailable" class="shop-muted" role="status">原回复已不可查看。</text>
              <text v-else-if="!replies.length" class="shop-muted">还没有回复。</text>
              <view v-for="item in replies" :id="`shop-reply-${item.id}`" :key="item.id" class="reply" :class="{ highlighted: item.id === highlightedReply, nested: item.parentId }">
                <text class="shop-muted">{{ item.authorName }}</text>
                <text class="shop-text">{{ item.content }}</text>
                <view v-if="detail.canWrite && threadRevision !== undefined" class="shop-actions">
                  <button class="shop-link" :disabled="busy" @click="parent = item">
                    回复
                  </button>
                  <button class="shop-link" :disabled="busy" @click="report(review.id, item.id)">
                    举报回复
                  </button>
                </view>
              </view>
              <template v-if="detail.canWrite && threadRevision !== undefined && !repliesLoading && !repliesError">
                <button v-if="parent" class="shop-link" :disabled="busy" @click="parent = undefined">
                  回复 {{ parent.authorName }} · 取消
                </button>
                <textarea v-model="replyText" :disabled="busy" class="shop-field" aria-label="讨论回复" :maxlength="300" placeholder="写回复" />
                <view class="shop-actions">
                  <button class="shop-button" :disabled="busy || !replyText.trim()" @click="sendReply">
                    发送回复
                  </button>
                </view>
              </template>
            </view>
            <view v-if="reportTarget?.reviewId === review.id" class="shop-entry">
              <text class="shop-text">{{ reportTarget.replyId ? '举报这条回复' : '举报这条评价' }}</text>
              <textarea v-model="reportText" :disabled="busy" class="shop-field" aria-label="举报理由" :maxlength="300" placeholder="说明具体问题，理由仅提交给负责人。" />
              <view class="shop-actions">
                <button class="shop-button" :disabled="busy || !reportText.trim()" @click="sendReport">
                  提交举报
                </button>
                <button class="shop-button" :disabled="busy" @click="reportTarget = undefined">
                  取消
                </button>
              </view>
            </view>
          </view>
          <button v-if="reviewsChanged" class="shop-button" @click="refresh()">
            评价有更新，重新加载
          </button>
          <template v-else-if="nextReviewCursor && !loading">
            <text v-if="reviewsPageError" class="shop-error" role="alert">{{ reviewsPageError }}</text>
            <button class="shop-button" :disabled="reviewsLoadingMore || busy" @click="loadMoreReviews">
              {{ reviewsLoadingMore ? '正在加载更多评价…' : reviewsPageError ? '重试加载更多' : '加载更多评价' }}
            </button>
          </template>
        </view>
        <view class="shop-panel">
          <text class="shop-section-title">校园墙相关讨论</text>
          <text v-if="postsState === 'loading'" class="shop-muted ny-await" role="status">正在读取校园墙讨论…</text>
          <text v-else-if="postsState === 'error'" class="shop-muted">校园墙讨论暂时无法读取。</text>
          <text v-else-if="!linkedPosts.length" class="shop-muted">还没有关联探店帖。</text>
          <button v-for="post in linkedPosts" :key="post.id" class="shop-link linked-post" hover-class="ny-pressed" @click="showPost(post.id)">
            {{ post.content }}
          </button>
        </view>
      </template>
    </view>
  </view>
</template>

<style scoped src="./shop-page.css"></style>

<style scoped>
.facts { gap: 10rpx; margin-top: 8rpx; }
.rating { color: var(--ny-purple); font-size: 42rpx; font-weight: 750; }
.photos { display: flex; flex-wrap: wrap; gap: 10rpx; }
.draft-image { display: flex; flex-direction: column; align-items: center; width: 140rpx; margin: 0; padding: 8rpx; font-size: 24rpx; line-height: 1.5; }
.draft-image image { width: 120rpx; height: 120rpx; border-radius: 8rpx; }
.photo { width: 155rpx; height: 115rpx; margin: 0; padding: 0; overflow: hidden; border-radius: 10rpx; }
.photo image { width: 100%; height: 100%; }
.reply { display: grid; gap: 4rpx; padding: 12rpx; border-left: 3rpx solid var(--ny-line); }
.nested { margin-left: 20rpx; }
.highlighted { border-left-color: var(--ny-purple); background: var(--ny-surface-tint); }
.shop-motion .highlighted { animation: locate-reply 520ms var(--ny-motion-out); }
@keyframes locate-reply { from { background-color: var(--ny-magenta-tint); } to { background-color: var(--ny-surface-tint); } }
.linked-post { max-width: 100%; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
</style>
