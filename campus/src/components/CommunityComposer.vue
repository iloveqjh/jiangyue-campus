<script setup lang="ts">
import type { PostDraft } from '../repositories/community/post-draft'
import type { CampusContext, CommunityPost, PostInput, PostType } from '../types/community'
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import WdPopup from '@wot-ui/ui/components/wd-popup/wd-popup.vue'
import { computed, onScopeDispose, reactive, ref, watch } from 'vue'
import { POST_TYPES } from '../data/community'
import { clientRequestId, CommunityApiError } from '../repositories/community/contract'
import { postText } from '../repositories/community/moderation'
import { PendingRequest } from '../repositories/community/pending-request'
import { parsePostDraft, postDraftFingerprint, postDraftKey } from '../repositories/community/post-draft'
import { shopFeatureAvailable } from '../repositories/shops'
import { useCommunityStore } from '../stores/community'
import { takeActivityChoice } from '../utils/activity-choice'
import { normalizeCampusContext } from '../utils/campus-context'
import { normalizePostInput, postMeta } from '../utils/community'
import { mayContainContact } from '../utils/contact-privacy'
import { reducedMotion } from '../utils/motion'
import CampusState from './CampusState.vue'
import CommunityMediaEditor from './CommunityMediaEditor.vue'
import ShopPostPicker from './ShopPostPicker.vue'
import { useLegacyPostDraft } from './use-legacy-post-draft'

const props = withDefaults(defineProps<{
  draftChannel?: PostType
  postId?: string
  initialPost?: CommunityPost
  context?: CampusContext
  availableContexts?: CampusContext[]
  contextSelectable?: boolean
}>(), {
  availableContexts: () => [],
  contextSelectable: false,
})
const emit = defineEmits<{
  contextConsumed: []
  published: []
}>()
const draftStorageKey = ref('')
const draftStorageIssue = ref('')
const draftStorageBlocked = ref(true)
let recoveredDraft: PostDraft | undefined
let persistedDraft: PostDraft | undefined
const pendingMediaRequestId = ref('')
const publishedPhotoDraftPostId = ref('')
let restoringDraft = false
const store = useCommunityStore()
const profileSetupRequired = computed(() => !props.postId && store.currentUser.profileSetupRequired === true)
let openingProfileSetup = false
const shopsAvailable = shopFeatureAvailable()
const activeDraftChannel = ref(props.draftChannel)
const currentDraftStorageKey = computed(() => !props.postId && store.loaded
  ? postDraftKey(store.backendMode, store.backendEnvironment, store.currentUser.id, activeDraftChannel.value)
  : '')
const existing = props.postId ? props.initialPost ?? store.getPost(props.postId) : undefined
// This belongs to the form that was opened, never the changing store cache.
const expectedRevision = ref(existing?.editRevision ?? 0)
const editConflict = ref(false)
const reviewLoading = ref(false)
const reviewError = ref('')
const reviewedPost = ref<CommunityPost>()
const availableTypes = computed(() => props.postId ? POST_TYPES.filter(item => item.value === existing?.type) : POST_TYPES)
const selectedContext = ref<CampusContext | undefined>(existing?.context ? { ...existing.context } : undefined)
const contextPickerOpen = ref(false)
const form = reactive<PostInput>({
  type: existing?.type ?? activeDraftChannel.value ?? 'dynamic',
  content: existing?.content ?? '',
  lostFoundMode: existing?.lostFoundMode ?? 'lost',
  location: existing?.location ?? '',
  eventTime: existing?.eventTime ?? '',
  reward: existing?.reward ?? '',
  deadline: existing?.deadline ?? '',
  ...(existing?.media?.length && { mediaAssetIds: existing.media.map(item => item.id) }),
})
const mediaEditor = ref<InstanceType<typeof CommunityMediaEditor>>()
// Submission intent must not reset the live upload queue before its post commits.
const retainedMediaIds = ref(existing?.media?.map(item => item.id) ?? [])
const mediaEditorRevision = ref(0)
const preparingMedia = ref(false)
const localOnly = computed(() => store.backendMode === 'local')
const submitLabel = computed(() => {
  if (store.submitting)
    return localOnly.value ? '保存中…' : '正在提交…'
  if (preparingMedia.value)
    return '正在检查内容…'
  if (profileSetupRequired.value)
    return localOnly.value ? '完善资料后保存到本机' : '完善资料后发布'
  if (editConflict.value)
    return '核对当前内容后再保存'
  if (props.postId)
    return '保存修改'
  return localOnly.value ? '保存到本机' : '发布到校园'
})
const mediaScope = computed(() => JSON.stringify([store.backendMode, store.backendEnvironment, store.currentUser.id, store.accountRevision, props.postId, activeDraftChannel.value]))
let planning: { draft: string, scope: string } | undefined
const candidateRoom = ref('')
function updateActivityInput(field: 'eventTime' | 'location', event: { detail: { value: string } }) {
  const next = event.detail.value
  if (next === form[field])
    return
  candidateRoom.value = ''
  form[field] = next
}
function openActivityPlanner() {
  if (store.submitting || form.type !== 'activity')
    return
  const draft = clientRequestId()
  planning = { draft, scope: mediaScope.value }
  uni.navigateTo({
    url: `/pages/availability/index?draft=${encodeURIComponent(draft)}`,
    fail: () => {
      planning = undefined
      uni.showToast({ title: '暂时无法打开，请重试', icon: 'none' })
    },
  })
}
function applyActivityChoice() {
  if (!planning)
    return
  const { draft, scope } = planning
  if (scope !== mediaScope.value || form.type !== 'activity') {
    planning = undefined
    return
  }
  let choice: ReturnType<typeof takeActivityChoice>
  try {
    choice = takeActivityChoice(draft)
  }
  catch {
    uni.showToast({ title: '读取已选时段失败，请返回发布页重试', icon: 'none' })
    return
  }
  planning = undefined
  if (!choice)
    return
  candidateRoom.value = ''
  form.eventTime = `${choice.date} ${choice.start}–${choice.end}`
  if (choice.room) {
    form.location = '地点待确认'
    candidateRoom.value = `${choice.sample ? '示例 · ' : ''}${choice.room.name}`.slice(0, 100)
  }
  retainDraft({ ...form, context: selectedContext.value })
}
defineExpose({ applyActivityChoice })
let visible = true
let disposed = false
let viewRevision = 0
let saveRevision = 0
function invalidateView() {
  viewRevision++
  saveRevision++
  preparingMedia.value = false
  reviewLoading.value = false
  reviewError.value = ''
  reviewedPost.value = undefined
}
function isViewCurrent(version: number, scope: string) {
  return visible && !disposed && version === viewRevision && scope === mediaScope.value
}
function hide() {
  visible = false
  invalidateView()
}
onHide(hide)
onUnload(hide)
onShow(() => {
  if (disposed)
    return
  visible = true
  invalidateView()
})
onScopeDispose(() => {
  disposed = true
  hide()
})
watch(() => [store.accountState, store.ownDataBusy], invalidateView, { flush: 'sync' })
const placeholders: Record<PostType, string> = {
  'dynamic': '分享点什么……',
  'help': '把问题说清楚，更容易得到帮助',
  'lost-found': '说说物品的特征，方便大家认领或寻找',
  'task': '需要帮什么忙？写清要做的事、交接要求，以及是否需要代垫费用。',
  'activity': '说说想组织的活动吧',
}
const placeholder = computed(() => placeholders[form.type])
const typeIndex = computed(() => availableTypes.value.findIndex(item => item.value === form.type))
const pendingPostRequest = new PendingRequest(clientRequestId)
const {
  legacyDraftNotice,
  legacyOpen,
  legacyBackup,
  legacyInput,
  legacyBackedUp,
  legacyIssue,
  readLegacyDraft,
  openLegacyDraft,
  backupLegacyDraft,
  confirmLegacyBackup,
  recoverLegacyDraft,
} = useLegacyPostDraft(store, {
  currentDraftStorageKey,
  draftStorageBlocked,
  mediaScope,
  visibleRevision: () => visible && !disposed ? viewRevision : undefined,
  isViewCurrent,
  input: () => ({ ...form, context: selectedContext.value }),
  apply(restored) {
    restoringDraft = true
    try {
      Object.assign(form, restored.input)
      selectedContext.value = restored.input.context
      recoveredDraft = restored
      persistedDraft = restored
    }
    finally {
      restoringDraft = false
    }
    draftStorageIssue.value = ''
  },
})
watch(() => store.accountRevision, () => {
  invalidateView()
  candidateRoom.value = ''
  draftStorageBlocked.value = true
  draftStorageKey.value = ''
  recoveredDraft = undefined
  persistedDraft = undefined
  pendingMediaRequestId.value = ''
  publishedPhotoDraftPostId.value = ''
  pendingPostRequest.abandon()
  restoringDraft = true
  Object.assign(form, { type: 'dynamic', content: '', lostFoundMode: 'lost', location: '', eventTime: '', reward: '', deadline: '' })
  delete form.mediaAssetIds
  delete form.storeId
  retainedMediaIds.value = []
  selectedContext.value = undefined
  reviewedPost.value = undefined
  legacyBackup.value = ''
  legacyInput.value = undefined
  legacyOpen.value = false
  restoringDraft = false
}, { flush: 'sync' })
function resetDraftForm(channel?: PostType) {
  restoringDraft = true
  candidateRoom.value = ''
  try {
    Object.assign(form, { type: channel ?? 'dynamic', content: '', lostFoundMode: 'lost', location: '', eventTime: '', reward: '', deadline: '' })
    delete form.mediaAssetIds
    delete form.storeId
    retainedMediaIds.value = []
    selectedContext.value = undefined
    recoveredDraft = undefined
    persistedDraft = undefined
    pendingMediaRequestId.value = ''
    publishedPhotoDraftPostId.value = ''
    pendingPostRequest.abandon()
  }
  finally {
    restoringDraft = false
  }
}
watch(() => props.draftChannel, (channel) => {
  if (props.postId || activeDraftChannel.value === channel)
    return
  if (form.content.trim() && (draftStorageBlocked.value || draftStorageIssue.value)) {
    uni.showToast({ title: '当前草稿未保存，请先保留正文。', icon: 'none' })
    return
  }
  invalidateView()
  resetDraftForm(channel)
  activeDraftChannel.value = channel
}, { flush: 'sync' })

function restoreDraft(key: string) {
  candidateRoom.value = ''
  const identityChanged = !!draftStorageKey.value && draftStorageKey.value !== key
  draftStorageKey.value = key
  draftStorageBlocked.value = true
  recoveredDraft = undefined
  persistedDraft = undefined
  pendingMediaRequestId.value = ''
  publishedPhotoDraftPostId.value = ''
  if (!key)
    return
  try {
    const raw: unknown = uni.getStorageSync(key)
    const saved = parsePostDraft(raw)
    if (raw !== '' && raw !== null && raw !== undefined && !saved) {
      draftStorageIssue.value = '保存的发帖草稿格式异常，原数据已保留；本页不会覆盖，请自行备份输入后重试。'
      return
    }
    if (form.content.trim() && (saved || identityChanged)) {
      draftStorageIssue.value = '请先自行备份当前输入，再清空正文后重试读取当前身份的草稿；设备原数据仍未改动。'
      return
    }
    restoringDraft = true
    delete form.storeId
    if (saved) {
      candidateRoom.value = saved.candidateRoom ?? ''
      Object.assign(form, saved.input)
      retainedMediaIds.value = saved.input.mediaAssetIds ?? []
      selectedContext.value = saved.input.context
    }
    else if (identityChanged) {
      selectedContext.value = undefined
    }
    recoveredDraft = saved
    persistedDraft = saved
    if (store.backendMode === 'cloud' && saved)
      pendingMediaRequestId.value = saved.pendingMediaRequestId ?? (saved.input.mediaAssetIds?.length && !saved.stagedPhotos ? saved.requestId : '')
    draftStorageBlocked.value = false
    draftStorageIssue.value = ''
  }
  catch {
    draftStorageIssue.value = '发帖草稿暂时无法读取，原记录不会覆盖；请保留当前输入并重试读取。'
  }
  finally {
    restoringDraft = false
  }
}
function saveDraftPhotos(ids: string[], scope: string) {
  if (props.postId || disposed || scope !== mediaScope.value || preparingMedia.value || store.submitting || draftStorageBlocked.value || pendingMediaRequestId.value)
    return false
  const input = { ...form, context: selectedContext.value, mediaAssetIds: ids }
  if (!retainDraft(input, true, '', true))
    return false
  restoringDraft = true
  try {
    form.mediaAssetIds = ids
  }
  finally {
    restoringDraft = false
  }
  return true
}
function retryDraftRead() {
  if (form.content.trim()) {
    draftStorageIssue.value = '请先自行备份当前输入，再清空正文后重试读取原草稿；设备原数据仍未改动。'
    return
  }
  restoreDraft(currentDraftStorageKey.value)
}
function retainDraft(input: PostInput, requireSaved = false, pendingRequest = pendingMediaRequestId.value, stagedPhotos = recoveredDraft?.stagedPhotos === true) {
  if (draftStorageBlocked.value || !draftStorageKey.value || draftStorageKey.value !== currentDraftStorageKey.value)
    return
  const key = postDraftFingerprint(input)
  const requestId = recoveredDraft?.key === key ? recoveredDraft.requestId : pendingPostRequest.requestId(key)
  // Text changes need a fresh submission ID. Keep the original photo receipt
  // through autosave and reopening until the server has resolved it.
  const next = { input, key, requestId, ...(stagedPhotos && !pendingRequest && input.mediaAssetIds?.length && { stagedPhotos: true as const }), ...(pendingRequest && pendingRequest !== requestId && { pendingMediaRequestId: pendingRequest }), ...(input.type === 'activity' && input.location === '地点待确认' && candidateRoom.value && { candidateRoom: candidateRoom.value }) }
  try {
    uni.setStorageSync(draftStorageKey.value, next)
    persistedDraft = next
    draftStorageIssue.value = ''
  }
  catch {
    draftStorageIssue.value = '草稿暂时无法保存在设备，离开应用前请自行保留正文。'
    if (requireSaved)
      return
  }
  recoveredDraft = next
  return { key, requestId }
}
watch([() => ({ ...form }), () => selectedContext.value], () => {
  if (props.postId || restoringDraft)
    return
  // A cached tab may clear its context prop after publication has completed.
  // Do not put that empty, already-submitted form back into draft storage.
  if (!recoveredDraft && !form.content && !form.location && !form.reward && !form.eventTime && !form.deadline && !form.mediaAssetIds?.length && !selectedContext.value && !form.storeId)
    return
  retainDraft({ ...form, context: selectedContext.value })
}, { flush: 'sync' })
watch(currentDraftStorageKey, restoreDraft, { immediate: true, flush: 'sync' })

// A course link is a one-time request. Read the owner's draft first, including
// when this tab is cached and its channel and course change together.
watch([() => props.context, draftStorageBlocked], async ([incoming, blocked]) => {
  if (!incoming || blocked || props.postId)
    return
  emit('contextConsumed')
  const course = normalizeCampusContext(incoming)
  const original = selectedContext.value
  if (!course || original?.id === course.id || props.draftChannel !== activeDraftChannel.value || store.submitting || preparingMedia.value)
    return
  if (form.content.trim() || form.mediaAssetIds?.length || form.storeId || form.location || form.eventTime || form.reward || form.deadline) {
    const scope = mediaScope.value
    const revision = viewRevision
    const before = postDraftFingerprint({ ...form, context: original })
    const choice = await uni.showModal({
      title: '更改草稿关联？',
      content: `这份草稿${original ? `已关联「${original.title}」` : '还未关联课程'}。要关联到「${course.title}」吗？正文和图片会保留。`,
      cancelText: '保留原稿',
      confirmText: '更改关联',
    }).catch(() => {
      if (isViewCurrent(revision, scope))
        uni.showToast({ title: '原稿已保留，可在关联课程中更改', icon: 'none' })
    })
    if (!choice?.confirm || !isViewCurrent(revision, scope) || store.submitting || preparingMedia.value
      || before !== postDraftFingerprint({ ...form, context: selectedContext.value })) {
      return
    }
  }
  selectedContext.value = course
}, { flush: 'post', immediate: true })
if (!props.postId)
  readLegacyDraft()
function ownsStoredPhotoDraft(requestId: string) {
  const saved = parsePostDraft(uni.getStorageSync(draftStorageKey.value))
  const current = persistedDraft
  return !!saved && !!current && (saved.pendingMediaRequestId ?? saved.requestId) === requestId
    && saved.key === current.key && saved.requestId === current.requestId
}
async function resolvePhotoDraft(requestId: string, isCurrent: () => boolean) {
  try {
    if (!ownsStoredPhotoDraft(requestId)) {
      draftStorageIssue.value = '保存记录已变化，请保留正文并重新打开草稿。'
      return false
    }
    const result = await store.closePostDraftRequest(requestId)
    if (!isCurrent() || pendingMediaRequestId.value !== requestId)
      return false
    if (!ownsStoredPhotoDraft(requestId)) {
      draftStorageIssue.value = '保存记录已变化，请保留正文并重新打开草稿。'
      return false
    }
    if (result.status === 'published') {
      publishedPhotoDraftPostId.value = result.postId
      return false
    }
    return true
  }
  catch {
    if (isCurrent())
      draftStorageIssue.value = '暂时无法核对这份草稿的发布结果。原草稿已保留，请稍后重试。'
    return false
  }
}
async function removeDraftPhotos() {
  const requestId = pendingMediaRequestId.value
  const staged = !!persistedDraft?.stagedPhotos && retainedMediaIds.value.length > 0
  if ((!requestId && !staged) || !visible || disposed || preparingMedia.value || store.submitting || draftStorageBlocked.value || publishedPhotoDraftPostId.value)
    return
  const operation = ++saveRevision
  const version = viewRevision
  const scope = mediaScope.value
  const isCurrent = () => operation === saveRevision && isViewCurrent(version, scope)
  preparingMedia.value = true
  try {
    if (requestId && !await resolvePhotoDraft(requestId, isCurrent))
      return
    const { mediaAssetIds: _images, ...input } = { ...form, context: selectedContext.value }
    const replacement = { input, key: postDraftFingerprint(input), requestId: clientRequestId() }
    uni.setStorageSync(draftStorageKey.value, replacement)
    restoringDraft = true
    try {
      delete form.mediaAssetIds
      retainedMediaIds.value = []
      mediaEditorRevision.value++
      recoveredDraft = replacement
      persistedDraft = replacement
      pendingMediaRequestId.value = ''
      pendingPostRequest.abandon()
      draftStorageIssue.value = ''
    }
    finally {
      restoringDraft = false
    }
  }
  catch {
    if (isCurrent())
      draftStorageIssue.value = '未能保存去图后的草稿。原草稿和正文已保留，请重试。'
  }
  finally {
    if (operation === saveRevision)
      preparingMedia.value = false
  }
}
function openPublishedPhotoDraft() {
  if (publishedPhotoDraftPostId.value)
    uni.navigateTo({ url: `/pages/community/post-detail?id=${encodeURIComponent(publishedPhotoDraftPostId.value)}` })
}
async function clearPublishedPhotoDraft() {
  const requestId = pendingMediaRequestId.value
  const savedDraft = persistedDraft
  if (!publishedPhotoDraftPostId.value || !requestId || preparingMedia.value || store.submitting)
    return
  const operation = ++saveRevision
  const version = viewRevision
  const scope = mediaScope.value
  const isCurrent = () => operation === saveRevision && isViewCurrent(version, scope)
  preparingMedia.value = true
  try {
    const confirm = await uni.showModal({
      title: '清除本机草稿？',
      content: '本机草稿及保存在其中的改动会被清除。已发布帖子会保留。',
      confirmText: '清除草稿',
    })
    if (!confirm.confirm || !isCurrent())
      return
    if (persistedDraft !== savedDraft || !ownsStoredPhotoDraft(requestId)) {
      draftStorageIssue.value = '保存记录已变化，请保留正文并重新打开草稿。'
      return
    }
    uni.removeStorageSync(draftStorageKey.value)
    resetDraftForm(activeDraftChannel.value)
    draftStorageIssue.value = ''
  }
  catch {
    if (isCurrent())
      draftStorageIssue.value = '暂时无法清除本机草稿，请重试。'
  }
  finally {
    if (operation === saveRevision)
      preparingMedia.value = false
  }
}
function selectPostType(type: PostType) {
  if (store.submitting || preparingMedia.value)
    return
  if (type !== 'dynamic')
    delete form.storeId
  form.type = type
}

function openProfileSetup() {
  if (openingProfileSetup)
    return
  const input = { ...form, context: selectedContext.value }
  if ((input.content || input.mediaAssetIds?.length || input.context || input.storeId || input.location || input.eventTime || input.reward || input.deadline)
    && !retainDraft(input, true)) {
    uni.showToast({ title: '草稿暂时无法保存，请先保留当前内容', icon: 'none' })
    return
  }
  openingProfileSetup = true
  uni.navigateTo({
    url: '/pages/profile/edit?required=1',
    fail: () => uni.showToast({ title: '暂时无法打开资料页，请重试', icon: 'none' }),
    complete: () => { openingProfileSetup = false },
  })
}

async function save() {
  if (!visible || disposed || preparingMedia.value || !store.loaded || store.accountState !== 'active' || store.ownDataBusy || store.storageIssue || store.submitting)
    return
  if (profileSetupRequired.value) {
    openProfileSetup()
    return
  }
  if (!form.content.trim() || editConflict.value || publishedPhotoDraftPostId.value || (!props.postId && draftStorageBlocked.value))
    return
  if (form.storeId && !shopsAvailable) {
    uni.showToast({ title: '门店关联暂不可用，请移除后再发布', icon: 'none' })
    return
  }
  const operation = ++saveRevision
  const version = viewRevision
  const scope = mediaScope.value
  const postId = props.postId
  const revision = expectedRevision.value
  const editor = mediaEditor.value
  const isCurrent = () => operation === saveRevision && isViewCurrent(version, scope)
  preparingMedia.value = true
  try {
    const before = postDraftFingerprint({ ...form, context: selectedContext.value })
    const ids = await editor?.submission()
    if (!isCurrent() || revision !== expectedRevision.value || before !== postDraftFingerprint({ ...form, context: selectedContext.value }))
      return
    const input: PostInput = { ...form, context: selectedContext.value }
    if (ids !== undefined)
      input.mediaAssetIds = ids
    else if (retainedMediaIds.value.length)
      input.mediaAssetIds = [...retainedMediaIds.value]
    else
      delete input.mediaAssetIds
    const fingerprint = postDraftFingerprint(input)
    const local = localOnly.value
    if (mayContainContact(postText(normalizePostInput(input)))) {
      const publishPublicly = await new Promise<boolean>((resolve) => {
        uni.showModal({
          title: local ? '检查本机试用内容' : '检查公开内容',
          content: local ? '检测到可能的联系方式。本机试用仅这台设备可见，建议使用虚构内容。' : '检测到可能的联系方式，发布后所有同学都能看到。建议先移除，等回复或任务确认后定向分享。',
          confirmText: local ? '仍然保存' : '仍然公开',
          success: result => resolve(result.confirm),
          fail: () => resolve(false),
        })
      })
      if (!isCurrent() || !publishPublicly || revision !== expectedRevision.value || before !== postDraftFingerprint({ ...form, context: selectedContext.value }))
        return
    }
    if (postId) {
      await store.updatePost(postId, input, revision, [...retainedMediaIds.value])
      if (!isCurrent())
        return
      editor?.committed()
      uni.showToast({ title: local ? '仅保存到本机' : '已保存', icon: 'success' })
      uni.navigateBack()
    }
    else {
      const originalMediaRequestId = pendingMediaRequestId.value
      const replacingPhotoPost = !!originalMediaRequestId && (originalMediaRequestId !== recoveredDraft?.requestId || recoveredDraft.key !== fingerprint)
      if (replacingPhotoPost) {
        if (!await resolvePhotoDraft(originalMediaRequestId, isCurrent) || before !== postDraftFingerprint({ ...form, context: selectedContext.value }))
          return
      }
      const cloudPhotoPost = store.backendMode === 'cloud' && !!input.mediaAssetIds?.length
      const retained = retainDraft(input, cloudPhotoPost || replacingPhotoPost, replacingPhotoPost ? '' : originalMediaRequestId, false)
      if (!retained)
        return
      restoringDraft = true
      try {
        if (input.mediaAssetIds !== undefined)
          form.mediaAssetIds = input.mediaAssetIds
        else
          delete form.mediaAssetIds
      }
      finally {
        restoringDraft = false
      }
      const { key, requestId } = retained
      const submittedStorageKey = draftStorageKey.value
      pendingMediaRequestId.value = cloudPhotoPost ? requestId : ''
      const published = await store.createPost(input, requestId)
      // A sent mutation may finish after leaving. Keep its original request ID
      // retryable, but never apply its UI completion to a different view.
      if (!isCurrent())
        return
      const unchanged = currentDraftStorageKey.value === submittedStorageKey && postDraftFingerprint({ ...form, context: selectedContext.value }) === key
      editor?.committed()
      store.setPublishedPost(published)
      pendingPostRequest.succeeded(key, requestId)
      try {
        const saved = parsePostDraft(uni.getStorageSync(submittedStorageKey))
        if (saved?.requestId === requestId && saved.key === key)
          uni.removeStorageSync(submittedStorageKey)
      }
      catch {
        draftStorageIssue.value = `${local ? '已保存到本机' : '发布成功'}，但旧草稿未能清除，请勿重复提交。`
      }
      if (unchanged) {
        resetDraftForm(activeDraftChannel.value)
        emit('published')
      }
      uni.showToast({ title: local ? '仅保存到本机' : '发布成功', icon: 'success' })
      if (unchanged) {
        const account = store.accountRevision
        const showPublishedLocation = () => {
          if (store.accountRevision === account)
            uni.showToast({ title: local ? '已存本机，可到「我的发布」查看' : '已发布，可到「我的发布」查看', icon: 'none' })
        }
        // Keep the channel underneath the new detail, so Back returns to the wall.
        uni.switchTab({
          url: '/pages/campus',
          success: () => {
            if (store.accountRevision === account) {
              uni.navigateTo({
                url: `/pages/community/post-detail?id=${encodeURIComponent(published.id)}`,
                fail: showPublishedLocation,
              })
            }
          },
          fail: showPublishedLocation,
        })
      }
    }
  }
  catch (error) {
    if (!isCurrent())
      return
    if (!postId && error instanceof CommunityApiError && error.code === 'PROFILE_SETUP_REQUIRED') {
      openProfileSetup()
      return
    }
    if (postId && error instanceof CommunityApiError && error.code === 'CONFLICT') {
      editConflict.value = true
      reviewedPost.value = undefined
      reviewError.value = ''
      uni.showToast({ title: '内容已被更新，输入已保留，请先核对当前内容', icon: 'none', duration: 3000 })
      return
    }
    uni.showToast({ title: error instanceof Error ? error.message : '保存失败', icon: 'none', duration: 3000 })
  }
  finally {
    if (operation === saveRevision)
      preparingMedia.value = false
  }
}
async function readCurrentForReview() {
  const postId = props.postId
  if (!visible || disposed || !postId || reviewLoading.value || store.submitting)
    return
  const version = viewRevision
  const scope = mediaScope.value
  reviewLoading.value = true
  reviewError.value = ''
  reviewedPost.value = undefined
  try {
    const current = await store.loadPost(postId)
    if (!isViewCurrent(version, scope))
      return
    if (!current)
      throw new Error('这条分享已不存在。你的输入仍保留在本页。')
    if (current.authorId !== store.currentUser.id)
      throw new Error('你已无权修改这条分享。你的输入仍保留在本页。')
    reviewedPost.value = current
  }
  catch (error) {
    if (isViewCurrent(version, scope))
      reviewError.value = error instanceof Error ? error.message : '当前内容读取失败，请稍后重试。'
  }
  finally {
    if (isViewCurrent(version, scope))
      reviewLoading.value = false
  }
}
async function confirmReviewedVersion() {
  const current = reviewedPost.value
  if (!visible || disposed || !current || reviewLoading.value || store.submitting)
    return
  const version = viewRevision
  const scope = mediaScope.value
  const currentIds = current.media?.map(item => item.id) ?? []
  const changedPhotos = JSON.stringify(currentIds) !== JSON.stringify(retainedMediaIds.value)
  const result = await uni.showModal({
    title: '已核对当前内容？',
    content: changedPhotos ? '帖子的图片已变化。确认后会载入最新图片，本次尚未保存的选图需重新添加。正文输入会保留。' : '请对照刚读取的内容调整下面的输入。确认后可手动保存；若期间再次更新，仍会提示冲突。',
    confirmText: '已核对',
  })
  if (!isViewCurrent(version, scope) || !result.confirm || reviewedPost.value !== current)
    return
  if (changedPhotos) {
    retainedMediaIds.value = currentIds
    form.mediaAssetIds = currentIds
    uni.showToast({ title: '已载入当前图片，请核对后保存', icon: 'none' })
  }
  expectedRevision.value = current.editRevision ?? 0
  editConflict.value = false
  reviewedPost.value = undefined
}
function retryCommunityRead() {
  return store.initialize().catch(() => undefined)
}

function openCampus() {
  uni.switchTab({ url: '/pages/campus' })
}
function openOwnData() {
  uni.navigateTo({ url: '/pages/profile/data' })
}
function removeContext() {
  if (store.submitting)
    return
  selectedContext.value = undefined
}
function openContextPicker() {
  if (props.contextSelectable && !store.submitting)
    contextPickerOpen.value = true
}
function chooseContext(context: CampusContext) {
  if (store.submitting)
    return
  selectedContext.value = { ...context }
  contextPickerOpen.value = false
}
</script>

<template>
  <view class="composer" :class="{ publishing: !postId }">
    <view v-if="legacyDraftNotice" class="legacy-entry">
      <text class="review-content">{{ legacyDraftNotice }}</text>
      <button class="ny-button-secondary" :disabled="store.submitting" @click="openLegacyDraft">
        查看与恢复旧版草稿
      </button>
    </view>
    <CampusState v-if="store.accountState === 'absent' || store.accountState === 'deleting'" title="社区当前不可用" :description="store.accountState === 'deleting' ? '请先完成本人数据删除。' : '由你明确同意开通后，才能发布与评论。'">
      <button class="ny-button-secondary" @click="openOwnData">
        前往我的社区数据
      </button>
    </CampusState>
    <CampusState v-else-if="store.storageIssue" tone="error" title="暂时无法发布" description="暂时无法读取校园内容，已保存的草稿会保留。">
      <button v-if="store.backendMode === 'cloud' && !postId" class="ny-button" @click="retryCommunityRead">
        重试读取
      </button>
      <button v-else class="ny-button" @click="openCampus">
        前往校园页
      </button>
    </CampusState>
    <CampusState v-else-if="!store.loaded" tone="loading" title="正在读取校园资料" />
    <template v-else>
      <view class="composer-content">
        <view v-if="editConflict" class="edit-conflict">
          <CampusState tone="error" title="这条分享已在另一处更新" description="你的输入保留在下面。请先读取当前内容并核对，系统不会自动覆盖或重新提交。">
            <button class="ny-button-secondary" :disabled="reviewLoading || store.submitting" @click="readCurrentForReview">
              {{ reviewLoading ? '正在读取当前内容…' : '读取当前内容' }}
            </button>
          </CampusState>
          <text v-if="reviewError" class="review-error">{{ reviewError }}</text>
          <view v-if="reviewedPost" class="current-review">
            <text class="section-caption">已保存的当前内容 / 请与下面的输入核对</text>
            <text class="review-content">{{ reviewedPost.content }}</text>
            <text v-if="postMeta(reviewedPost)" class="review-meta">{{ postMeta(reviewedPost) }}</text>
            <button class="ny-button-secondary" :disabled="reviewLoading || store.submitting" @click="confirmReviewedVersion">
              已核对，继续修改我的输入
            </button>
          </view>
        </view>
        <view class="type-section">
          <text v-if="postId" class="section-caption">内容类型 · {{ availableTypes[0]?.label || '原帖' }}</text>
          <view v-else class="type-row" role="group" aria-label="内容类型">
            <view class="type-track" aria-hidden="true">
              <view class="type-fill" :class="{ slide: !reducedMotion }" :style="{ width: `${100 / availableTypes.length}%`, transform: `translateX(${typeIndex * 100}%)` }" />
            </view>
            <button v-for="item in availableTypes" :key="item.value" class="type-item" :class="{ selected: form.type === item.value }" :aria-pressed="form.type === item.value" :disabled="store.submitting || preparingMedia" hover-class="ny-pressed" @click="selectPostType(item.value)">
              <text>{{ item.label }}</text>
            </button>
          </view>
        </view>

        <view class="writing-section">
          <view class="section-heading">
            <text class="section-caption">{{ localOnly ? '正文 · 仅本机可见' : '正文' }}</text>
            <text class="count">{{ form.content.length }} / 1000</text>
          </view>
          <view class="writing-area">
            <textarea v-model="form.content" class="body-input" :placeholder="placeholder" :maxlength="1000" :disabled="store.submitting" :cursor-spacing="100" aria-label="分享正文，最多1000字" />
          </view>
          <ShopPostPicker v-if="shopsAvailable && !postId && form.type === 'dynamic'" v-model="form.storeId" :scope-key="mediaScope" :disabled="store.submitting || preparingMedia || draftStorageBlocked" />
          <button v-else-if="!postId && form.storeId" class="ny-link" :disabled="store.submitting || draftStorageBlocked" @click="form.storeId = undefined">
            移除暂不可用的门店关联
          </button>
          <text v-if="draftStorageIssue" class="draft-feedback issue" role="status">{{ draftStorageIssue }}</text>
          <text v-else-if="!postId && form.content.trim() && draftStorageKey && !draftStorageBlocked" class="draft-feedback">草稿已保存在本机</text>
          <button v-if="!postId && draftStorageBlocked" class="ny-button-secondary" :disabled="store.submitting || !store.loaded" @click="retryDraftRead">
            重试读取草稿
          </button>
        </view>

        <CommunityMediaEditor :key="mediaEditorRevision" ref="mediaEditor" :post-id="postId" :retained-ids="retainedMediaIds" :scope-key="mediaScope" :busy="preparingMedia" :save-draft-photos="postId ? undefined : saveDraftPhotos" />
        <view v-if="pendingMediaRequestId || (!postId && retainedMediaIds.length && persistedDraft?.stagedPhotos)" class="draft-photos">
          <template v-if="publishedPhotoDraftPostId">
            <text class="draft-feedback" role="status">原稿已发布。</text>
            <button class="ny-button-secondary" :disabled="preparingMedia" @click="openPublishedPhotoDraft">
              查看已发布帖子
            </button>
            <button class="ny-link" :disabled="preparingMedia" @click="clearPublishedPhotoDraft">
              清除本机草稿
            </button>
          </template>
          <button v-else class="ny-button-secondary" :disabled="preparingMedia || store.submitting" @click="removeDraftPhotos">
            移除草稿图片，保留正文
          </button>
        </view>

        <view v-if="form.type === 'lost-found'" class="extras">
          <view class="section-heading">
            <text class="section-caption">补充线索</text><text class="optional">选填</text>
          </view>
          <view class="mode-row">
            <view class="mode" :class="{ active: form.lostFoundMode === 'lost' }" role="button" :aria-pressed="form.lostFoundMode === 'lost'" :aria-disabled="store.submitting" @click="!store.submitting && (form.lostFoundMode = 'lost')">
              我在寻找
            </view>
            <view class="mode" :class="{ active: form.lostFoundMode === 'found' }" role="button" :aria-pressed="form.lostFoundMode === 'found'" :aria-disabled="store.submitting" @click="!store.submitting && (form.lostFoundMode = 'found')">
              我捡到了
            </view>
          </view>
          <view class="field-list">
            <view class="field-row">
              <text class="field-label">地点</text><input v-model="form.location" class="extra-input" :maxlength="60" :disabled="store.submitting" placeholder="在哪丢失或捡到？">
            </view>
            <view class="field-row">
              <text class="field-label">时间</text><input v-model="form.eventTime" class="extra-input" :maxlength="60" :disabled="store.submitting" placeholder="例如：今天下午 3 点">
            </view>
          </view>
        </view>
        <view v-else-if="form.type === 'task'" class="extras">
          <view class="section-heading">
            <text class="section-caption">任务信息</text><text class="optional">选填</text>
          </view>
          <view class="field-list">
            <view class="field-row">
              <text class="field-label">酬谢</text><input v-model="form.reward" class="extra-input" :maxlength="40" :disabled="store.submitting" placeholder="例如：请喝一杯奶茶">
            </view>
            <view class="field-row">
              <text class="field-label">截止</text><input v-model="form.deadline" class="extra-input" :maxlength="60" :disabled="store.submitting" placeholder="希望什么时间前完成？">
            </view>
            <view class="field-row">
              <text class="field-label">地点</text><input v-model="form.location" class="extra-input" :maxlength="60" :disabled="store.submitting" placeholder="大致地点，例如三号门；详细地址留到确认后">
            </view>
          </view>
          <text class="footnote">同学先申请，由你选择。请分开写酬谢和代垫费用，确认后再定向分享交接信息。平台不提供支付或担保。</text>
        </view>
        <view v-else-if="form.type === 'activity'" class="extras">
          <view class="section-heading">
            <text class="section-caption">活动安排</text><text class="optional">选填</text>
          </view>
          <button v-if="!postId" class="ny-button-secondary" hover-class="ny-pressed" :disabled="store.submitting" @click="openActivityPlanner">
            找时间和教室
          </button>
          <text v-if="candidateRoom && form.location === '地点待确认'" class="footnote">草稿候选教室：{{ candidateRoom }}。发布后显示「地点待确认」。</text>
          <view class="field-list">
            <view class="field-row">
              <text class="field-label">时间</text><input :value="form.eventTime" class="extra-input" :maxlength="60" :disabled="store.submitting" placeholder="什么时候一起参加？" @input="updateActivityInput('eventTime', $event)">
            </view>
            <view class="field-row">
              <text class="field-label">地点</text><input :value="form.location" class="extra-input" :maxlength="60" :disabled="store.submitting" placeholder="在哪里集合？" @input="updateActivityInput('location', $event)">
            </view>
          </view>
        </view>

        <view v-if="contextSelectable || selectedContext" class="context-area">
          <view class="section-heading">
            <text class="section-caption">关联课程</text><text class="optional">{{ postId ? '发布后固定' : '选填' }}</text>
          </view>
          <view class="context-row" :class="{ linked: selectedContext }" role="button" :aria-disabled="store.submitting || !contextSelectable" @click="openContextPicker">
            <WdIcon name="book" size="32rpx" />
            <view class="context-main">
              <text class="context-title">{{ selectedContext ? selectedContext.title : '选择课表中的课程' }}</text>
              <text v-if="selectedContext" class="context-note">同时显示在该课程讨论中</text>
            </view>
            <WdIcon v-if="contextSelectable" name="arrow-right" size="24rpx" />
          </view>
          <view v-if="selectedContext && !postId" class="context-remove" role="button" :aria-disabled="store.submitting" @click="removeContext">
            取消关联
          </view>
        </view>

        <view class="publish-footer">
          <text class="identity">{{ profileSetupRequired ? '请先完善头像和昵称' : localOnly ? `本机试用 · ${store.currentUser.nickname}` : `以「${store.currentUser.nickname}」公开发布` }}</text>
          <text class="publish-note">{{ store.backendMode === 'cloud' ? '专业和班级由本人填写。请勿公开取件码、证件或详细住址。' : '同学看不到这条内容，请使用虚构资料。' }}</text>
          <button class="ny-button ny-button-accent submit" :disabled="preparingMedia || store.submitting || (!profileSetupRequired && (!form.content.trim() || editConflict || !!publishedPhotoDraftPostId || (!postId && draftStorageBlocked)))" @click="save">
            {{ submitLabel }}
          </button>
        </view>
      </view>
    </template>

    <WdPopup v-model="legacyOpen" position="bottom" :duration="reducedMotion ? 0 : 220" :z-index="999" custom-style="bottom: var(--window-bottom, 0px)" safe-area-inset-bottom>
      <view class="context-picker">
        <view class="picker-heading">
          <text class="picker-title">旧版草稿</text>
          <button class="picker-cancel" @click="legacyOpen = false">
            关闭
          </button>
        </view>
        <text class="review-content">旧版记录没有身份信息，请自行确认归属。先保存备份，再恢复；不会自动发布或删除旧记录。</text>
        <text v-if="legacyInput" class="review-content">{{ legacyInput.content }}</text>
        <text v-if="legacyBackup" selectable class="legacy-backup">{{ legacyBackup }}</text>
        <text v-if="legacyIssue" class="review-error">{{ legacyIssue }}</text>
        <button v-if="legacyBackup" class="ny-button-secondary" @click="backupLegacyDraft">
          复制完整记录备份
        </button>
        <button v-if="legacyBackup" class="ny-link" @click="confirmLegacyBackup">
          已自行备份
        </button>
        <button v-if="legacyInput" class="ny-button" :disabled="!legacyBackedUp || draftStorageBlocked || store.submitting" @click="recoverLegacyDraft">
          确认归属并恢复为新草稿
        </button>
        <button class="ny-link" @click="readLegacyDraft">
          重新读取旧版草稿
        </button>
      </view>
    </WdPopup>
    <WdPopup v-model="contextPickerOpen" position="bottom" :duration="reducedMotion ? 0 : 220" :z-index="999" custom-style="bottom: var(--window-bottom, 0px)" safe-area-inset-bottom>
      <view class="context-picker">
        <view class="picker-heading">
          <view><text class="picker-title">与哪门课程有关？</text><text class="picker-note">来自你当前课表的课程</text></view>
          <view class="picker-cancel" role="button" @click="contextPickerOpen = false">
            取消
          </view>
        </view>
        <view v-if="availableContexts.length" class="context-options">
          <view v-for="item in availableContexts" :key="item.id" class="context-option" :class="{ selected: selectedContext?.id === item.id }" role="button" @click="chooseContext(item)">
            <text>{{ item.title }}</text><WdIcon v-if="selectedContext?.id === item.id" name="check" size="30rpx" />
          </view>
        </view>
        <CampusState v-else title="先选择你的课表" description="完成专业和分组设置后，就能关联正在上的课程。" icon="book" />
      </view>
    </WdPopup>
  </view>
</template>

<style scoped>
.composer { box-sizing: border-box; min-height: 100vh; padding-bottom: calc(24px + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.composer.publishing { padding-bottom: calc(24px + var(--ny-dock, 0px) + env(safe-area-inset-bottom)); }
.composer-content { padding: 16px var(--ny-page-gutter) 0; }
.edit-conflict { margin-bottom: 28rpx; }
.current-review { padding: 24rpx; border: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.review-content, .review-meta, .review-error { display: block; margin: 18rpx 0; font-size: 25rpx; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
.review-meta { color: var(--ny-ink-secondary); }
.review-error { color: var(--ny-danger); }
.legacy-backup { display: block; max-height: 32vh; overflow-y: auto; margin: 20rpx 0; padding: 18rpx; background: var(--ny-paper); font-size: 24rpx; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.legacy-entry { padding: 0 36rpx 24rpx; }
.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; margin-bottom: 18rpx; }
.section-caption { display: block; color: var(--ny-ink); font-size: 15px; font-weight: 600; }
.type-row { position: relative; display: flex; padding: 4px; border: 1rpx solid var(--ny-line); border-radius: 16px; background: var(--ny-surface); }
.type-track { position: absolute; inset: 4px; pointer-events: none; }
.type-fill { height: 100%; border-radius: 12px; background: var(--ny-surface-tint); }
.type-item { position: relative; display: flex; flex: 1; align-items: center; justify-content: center; min-height: 44px; margin: 0; padding: 0; background: transparent; border-radius: 12px; color: var(--ny-ink-secondary); font-size: 14px; font-weight: 400; }
.type-item.selected { color: var(--ny-purple); font-weight: 650; }
.writing-section, .extras, .context-area { margin-top: 34rpx; }
.count, .optional { color: var(--ny-ink-tertiary); font-size: 12px; }
.writing-area { padding: 26rpx; border: 1rpx solid var(--ny-line); border-radius: 14px; background: var(--ny-surface); }
.body-input { box-sizing: border-box; width: 100%; height: 35vw; max-height: 160px; color: var(--ny-ink); font-size: 16px; line-height: 1.65; }
.mode-row { display: flex; gap: 14rpx; margin-bottom: 18rpx; }
.mode { display: flex; flex: 1; align-items: center; justify-content: center; min-height: 44px; border: 1rpx solid var(--ny-line); border-radius: 12px; background: var(--ny-surface); color: var(--ny-ink-secondary); font-size: 14px; }
.mode.active { border-color: var(--ny-purple); background: var(--ny-surface-tint); color: var(--ny-purple); font-weight: 600; }
.field-list { overflow: hidden; padding: 0 24rpx; border: 1rpx solid var(--ny-line); border-radius: 16rpx; background: var(--ny-surface); }
.field-row { display: flex; align-items: center; gap: 24rpx; min-height: 100rpx; }
.field-row + .field-row { border-top: 1rpx solid var(--ny-line); }
.field-label { flex: 0 0 68rpx; color: var(--ny-ink-secondary); font-size: 26rpx; }
.extra-input { flex: 1; min-width: 0; height: 96rpx; color: var(--ny-ink); font-size: 26rpx; }
.footnote { display: block; margin-top: 14rpx; color: var(--ny-ink-tertiary); font-size: 22rpx; line-height: 1.65; }
.context-row { display: flex; align-items: center; gap: 18rpx; min-height: 44px; padding: 4px 12px; border: 1rpx solid var(--ny-line); border-radius: 14px; background: var(--ny-surface); color: var(--ny-ink-secondary); }
.context-row.linked { color: var(--ny-purple); }
.context-main { flex: 1; min-width: 0; }
.context-title { display: block; overflow: hidden; color: var(--ny-ink); font-size: 14px; text-overflow: ellipsis; white-space: nowrap; }
.context-note { display: block; margin-top: 8rpx; color: var(--ny-ink-tertiary); font-size: 22rpx; line-height: 1.5; }
.context-remove { display: flex; align-items: center; justify-content: flex-end; min-height: 88rpx; color: var(--ny-ink-secondary); font-size: 23rpx; }
.publish-footer { margin-top: 38rpx; padding-top: 28rpx; border-top: 1rpx solid var(--ny-line); }
.identity { display: block; color: var(--ny-ink); font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
.submit { width: 100%; margin-top: 20rpx; }
.publish-note, .draft-feedback { display: block; margin-top: 10rpx; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.6; }
.draft-feedback.issue { color: var(--ny-danger); }
.draft-photos { display: grid; gap: 12rpx; margin-top: 16rpx; }
.context-picker { box-sizing: border-box; overflow-y: auto; max-height: 75vh; padding: 24rpx 36rpx 40rpx; background: var(--ny-surface); color: var(--ny-ink); }
.picker-heading { display: flex; align-items: center; justify-content: space-between; gap: 24rpx; padding-bottom: 22rpx; border-bottom: 1rpx solid var(--ny-line); }
.picker-title, .picker-note { display: block; }
.picker-title { font-size: 34rpx; font-weight: 650; }
.picker-note { margin-top: 8rpx; color: var(--ny-ink-tertiary); font-size: 23rpx; }
.picker-cancel { display: flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; margin: 0; padding: 0; background: transparent; color: var(--ny-purple); font-size: 14px; }
.context-option { display: flex; align-items: center; justify-content: space-between; gap: 20rpx; min-height: 108rpx; border-bottom: 1rpx solid var(--ny-line); font-size: 27rpx; }
.context-option.selected { color: var(--ny-purple); font-weight: 600; }
.slide { transition: transform var(--ny-motion-slide, 165ms) var(--ny-motion-ease, ease-out); }
@media (prefers-reduced-motion: reduce) { .slide { transition: none; } }
</style>
