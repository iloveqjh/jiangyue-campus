<script setup lang="ts">
import type { PostLifecycleInput } from '../../repositories/community/contract'
import type { CommunityComment, CommunityPost as Post } from '../../types/community'
import { onHide, onLoad, onReachBottom, onReady, onShareAppMessage, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, getCurrentInstance, nextTick, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import CommunityPost from '../../components/CommunityPost.vue'
import { clientRequestId } from '../../repositories/community/contract'
import { clearReportDraft, readReportDraft, reportDraftPrefix, saveReportDraft, showReportTextIssue } from '../../repositories/community/report-draft'
import { cloudTransport } from '../../repositories/community/runtime'
import { activityRow } from '../../services/agenda/sources'
import { readDisplayCapabilities } from '../../services/community-media-ui'
import { withMediaReadTimeout } from '../../services/media/cloud'
import { useCommunityStore } from '../../stores/community'
import { createCopyAction } from '../../utils/clipboard'
import { canEditPost, statusActions } from '../../utils/community'
import { reducedMotion } from '../../utils/motion'
import { postCopyText } from '../../utils/post-copy'
import { CAMPUS_SHARE_COVER } from '../../utils/share'
import CommunitySubscription from './components/CommunitySubscription.vue'
import ContactShareSheet from './components/ContactShareSheet.vue'
import TaskPanel from './components/TaskPanel.vue'
import PostReplyLine from './post-reply-line.vue'
import { useCommentThreads } from './use-comment-threads'
import { useReplyComposer } from './use-reply-composer'

const store = useCommunityStore()
const detailPage = getCurrentInstance()?.proxy
const postId = ref('')
const commentsFirst = ref(false)
let pageReady = false
let pendingReplyScroll: { selector: string, duration: number, isCurrent: () => boolean } | undefined
const contactSheetOpen = ref(false)
const detailLoading = ref(false)
const detailError = ref('')
const unavailable = ref(false)
const confirmed = ref(false)
const unavailableReason = ref('')
const targetCommentId = ref('')
const spotlight = ref(false)
let followLink = true
function stopFollowingLink() {
  followLink = false
  spotlight.value = false
}
const targetIssue = ref('')
const deletingCommentId = ref('')
const visible = ref(false)
let detailRevision = 0
let actionViewRevision = 0
const post = computed(() => unavailable.value || !confirmed.value ? undefined : store.getPost(postId.value))
const commentState = computed(() => store.getCommentQuery(postId.value))
const { comments, privateComments, publicChildren, roots, expandedThreads, toggleThread } = useCommentThreads(commentState)
const {
  draft,
  draftIssue,
  draftStorageBlocked,
  retainDraft,
  retryDraftRead,
  changeDraft,
  replying,
  audience,
  recipientId,
  recipientName,
  privateRecipientId,
  publicLabel,
  awaitingRecipient,
  privateTargetIssue,
  privateSendBlocked,
  composerFocused,
  composerOpen,
  openComposer,
  closeComposer,
  resetComposer,
  prepareResume,
  reply,
  cancelReply,
  chooseAudience,
  send,
} = useReplyComposer(store, {
  postId,
  post,
  visible,
  detailLoading,
  detailError,
  loadDetail,
  viewRevision: () => actionViewRevision,
  expandThread: id => expandedThreads.value.add(id),
  revealReply: (id, isCurrent) => scrollToReply(`#comment-${id}`, 200, isCurrent),
})
const retryablePrivateTarget = '暂时无法核对收件人。重试不会发送。'
const unavailablePrivateTarget = '原回复已不可用。私密草稿已保留，请在对方的其他留言下点「回复」。'
const mine = computed(() => post.value?.authorId === store.currentUser.id)
const canViewMedia = computed(() => visible.value && !!post.value
  && store.accountState === 'active' && !store.ownDataBusy)
const canCopy = computed(() => canViewMedia.value && !store.submitting && !detailLoading.value && !detailError.value)
function openActivityAgenda(current: Post) {
  if (canCopy.value && activityRow(current))
    uni.navigateTo({ url: `/pages/agenda/index?activityId=${encodeURIComponent(current.id)}` })
}
const copy = createCopyAction()
const reportReasons = [
  { label: '垃圾广告', value: 'spam' },
  { label: '攻击或骚扰', value: 'abuse' },
  { label: '隐私泄露', value: 'privacy' },
  { label: '其他问题', value: 'other' },
] as const
watch(() => store.accountRevision, () => {
  // The account reset also replaces the public cache. Do not let that
  // watcher reopen the previous account's deep link or comment target.
  visible.value = false
  actionViewRevision++
  detailLoading.value = false
  detailError.value = ''
  unavailableReason.value = '账号已切换，请从校园页重新打开。'
  contactSheetOpen.value = false
  targetCommentId.value = ''
  resetComposer()
  expandedThreads.value.clear()
  confirmed.value = false
  detailRevision++
}, { flush: 'sync' })
function reportTarget(targetType: 'post' | 'comment', targetId: string) {
  const current = post.value
  if (!current)
    return
  const { isSessionCurrent } = postActionScope(current)
  const revision = detailRevision
  const isCurrent = () => isSessionCurrent() && revision === detailRevision && !!post.value
  if (!isCurrent())
    return
  uni.showActionSheet({
    itemList: reportReasons.map(item => item.label),
    success: (choice) => {
      const reason = reportReasons[choice.tapIndex]
      if (!reason || !isCurrent())
        return
      const key = `${reportDraftPrefix(store.backendMode, store.backendEnvironment, store.currentUser.id)}detail:${targetType}:${targetId}`
      uni.showModal({
        title: `举报 · ${reason.label}`,
        content: readReportDraft(key),
        editable: true,
        placeholderText: '补充说明（选填，最多 300 字）',
        success: async (result) => {
          if (!result.confirm || !isCurrent())
            return
          const detail = result.content?.slice(0, 300).trim() ?? ''
          const saved = saveReportDraft(key, detail)
          try {
            const response = await store.report({ targetType, targetId, reason: reason.value, detail })
            if (!isCurrent())
              return
            const title = response.created ? '举报已提交' : response.status === 'open' ? '你已举报过，正在处理中' : '该举报已处理'
            if (response.textIssue) {
              await showReportTextIssue(response.textIssue, title, detail, saved, isCurrent)
              return
            }
            clearReportDraft(key, detail)
            uni.showToast({ title, icon: 'none' })
          }
          catch (error) {
            if (isCurrent())
              uni.showToast({ title: error instanceof Error ? error.message : '举报失败', icon: 'none' })
          }
        },
      })
    },
  })
}
function retryPrivateTarget() {
  if (!detailLoading.value && !store.submitting && privateTargetIssue.value === retryablePrivateTarget)
    return loadDetail()
}
async function loadDetail() {
  if (!postId.value)
    return
  const revision = ++detailRevision
  spotlight.value = false
  detailLoading.value = true
  detailError.value = ''
  targetIssue.value = ''
  confirmed.value = false
  unavailable.value = false
  if (typeof wx !== 'undefined' && store.backendMode === 'cloud' && store.accountState === 'active' && !store.ownDataBusy
    && store.getPost(postId.value)?.media?.some(item => !item.id.startsWith('lp_'))) {
    // Only start metadata early. The detail and each image still get fresh access checks.
    void readDisplayCapabilities(store, () => withMediaReadTimeout(() => cloudTransport('getMediaCapabilities', {}))).catch(() => {})
  }
  try {
    const loadedPost = await store.loadPost(postId.value)
    if (revision !== detailRevision || !visible.value)
      return
    if (loadedPost) {
      confirmed.value = true
      await store.loadComments(postId.value)
      if (revision !== detailRevision || !visible.value)
        return
      if (replying.value) {
        const replyId = replying.value.targetCommentId
        try {
          const target = await store.loadComment(replyId, postId.value)
          if (revision !== detailRevision || !visible.value || replying.value?.targetCommentId !== replyId)
            return
          if (!target || target.unavailable) {
            if (audience.value === 'private') {
              privateTargetIssue.value = unavailablePrivateTarget
            }
            else {
              replying.value = undefined
              draftIssue.value = '原回复对象已不可用，正文已保留；发送将作为新评论。'
            }
          }
          else if (audience.value === 'private') {
            const actualRecipient = target.audience === 'private' && target.authorId === store.currentUser.id ? target.recipientUserId : target.authorId
            if (actualRecipient !== privateRecipientId.value)
              privateTargetIssue.value = '私密回复的接收人未能核对，请重新选择。'
            else
              privateTargetIssue.value = ''
          }
        }
        catch {
          if (revision !== detailRevision || !visible.value || replying.value?.targetCommentId !== replyId)
            return
          if (audience.value === 'private')
            privateTargetIssue.value = retryablePrivateTarget
          else
            draftIssue.value = '回复对象暂时未能核对，正文已保留；请重新加载后发送。'
        }
      }
      if (audience.value === 'private' && !awaitingRecipient.value && !replying.value && privateRecipientId.value !== loadedPost.authorId)
        privateTargetIssue.value = '私密回复的接收人已变化，请重新选择。'
      if (targetCommentId.value) {
        try {
          const target = await store.loadComment(targetCommentId.value, postId.value)
          if (revision !== detailRevision || !visible.value)
            return
          if (!target) {
            targetIssue.value = '这条回应已不存在，仍可查看其他回复。'
          }
          else {
            if (target.unavailable)
              targetIssue.value = '这条回应已删除或隐藏。'
            if (target.parentCommentId && target.audience !== 'private')
              expandedThreads.value.add(target.parentCommentId)
            await scrollToReply(`#comment-${target.id}`, 200, () => followLink && revision === detailRevision && visible.value)
          }
        }
        catch (error) {
          if (revision !== detailRevision || !visible.value)
            return
          targetIssue.value = error instanceof Error ? `回应定位失败：${error.message}` : '回应暂时无法加载，请重试。'
        }
      }
    }
    else {
      unavailable.value = true
      unavailableReason.value = '这条分享不存在。'
    }
  }
  catch (error) {
    if (revision !== detailRevision || !visible.value)
      return
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (['POST_DELETED', 'POST_HIDDEN', 'FORBIDDEN', 'NOT_FOUND'].includes(code)) {
      unavailable.value = true
      unavailableReason.value = code === 'POST_DELETED' ? '作者已删除这条分享。' : code === 'POST_HIDDEN' ? '这条分享已被隐藏，暂不公开。' : code === 'FORBIDDEN' ? '你没有权限查看这条分享。' : '这条分享不存在。'
    }
    else {
      detailError.value = error instanceof Error ? error.message : '内容加载失败，请稍后重试。'
    }
  }
  finally {
    if (revision === detailRevision)
      detailLoading.value = false
  }
}
async function scrollToReply(selector: string, duration: number, isCurrent: () => boolean) {
  await nextTick()
  if (!isCurrent())
    return
  if (reducedMotion.value)
    duration = 0
  function reveal() {
    if (selector === `#comment-${targetCommentId.value}` && isCurrent()) {
      followLink = false
      spotlight.value = !targetIssue.value && !reducedMotion.value
    }
  }
  if (typeof uni.createSelectorQuery !== 'function') {
    uni.pageScrollTo({ selector, duration })
    reveal()
    return
  }
  if (!pageReady) {
    pendingReplyScroll = { selector, duration, isCurrent }
    return
  }
  // WeChat's selector form can run before the native page tree is ready.
  // Measure the rendered element and scroll to its absolute page position.
  function measure(retry: boolean) {
    if (!isCurrent())
      return
    const query = uni.createSelectorQuery()
    if (detailPage)
      query.in(detailPage)
    query.select(selector).boundingClientRect()
    query.selectViewport().scrollOffset(() => {})
    query.exec(([element, viewport]) => {
      if (!isCurrent())
        return
      if (typeof element?.top === 'number' && typeof viewport?.scrollTop === 'number') {
        uni.pageScrollTo({ scrollTop: Math.max(0, element.top + viewport.scrollTop), duration })
        reveal()
      }
      else if (retry) {
        setTimeout(measure, 80, false)
      }
    })
  }
  setTimeout(measure, 250, true)
}
onLoad((query) => {
  actionViewRevision++
  postId.value = typeof query?.id === 'string' ? query.id : ''
  targetCommentId.value = typeof query?.commentId === 'string' ? query.commentId : ''
  commentsFirst.value = query?.section === 'comments'
})
onReady(() => {
  pageReady = true
  const pending = pendingReplyScroll
  pendingReplyScroll = undefined
  if (pending)
    void scrollToReply(pending.selector, pending.duration, pending.isCurrent)
})
onShow(async () => {
  const revision = ++actionViewRevision
  const resumeComposer = prepareResume()
  confirmed.value = false
  visible.value = true
  try {
    await store.initialize()
    if (!visible.value || revision !== actionViewRevision)
      return
    resumeComposer()
  }
  catch { /* loadDetail renders the initialization error */ }
  if (visible.value && revision === actionViewRevision)
    void loadDetail()
})
onHide(() => {
  spotlight.value = false
  actionViewRevision++
  if (visible.value)
    retainDraft()
  visible.value = false
  detailRevision++
  detailLoading.value = false
  contactSheetOpen.value = false
  closeComposer()
  store.clearPrivateComments(postId.value)
})
onUnload(() => {
  actionViewRevision++
  if (visible.value)
    retainDraft()
  visible.value = false
  detailRevision++
  store.clearPrivateComments(postId.value)
})
// A list's first page (including a different category) cannot confirm deletion.
// Clear the stale body while rechecking the active detail against the server.
watch([
  () => visible.value && confirmed.value && !unavailable.value && !detailLoading.value && !store.getPost(postId.value),
  () => store.publicCacheRevision,
], ([needsConfirmation, revision], [, previousRevision]) => {
  // A delayed feed can clear this post's comment query while retaining its
  // summary. Re-confirm the active detail after every public-cache replacement.
  if (visible.value && postId.value && (needsConfirmation || revision !== previousRevision))
    void loadDetail()
})
onShareAppMessage(() => store.backendMode === 'local'
  ? { title: '江粤校园', path: '/pages/index', imageUrl: CAMPUS_SHARE_COVER }
  : { title: '江粤校园 · 同学分享（最新状态请看详情）', path: `/pages/community/post-detail?id=${encodeURIComponent(postId.value)}`, imageUrl: CAMPUS_SHARE_COVER })
onReachBottom(() => {
  if (visible.value && post.value && !detailLoading.value && !detailError.value && !commentState.value.loadMoreError)
    void store.loadMoreComments(postId.value).catch(() => undefined)
})
function openContactSheet() {
  if (!recipientId.value || recipientId.value === store.currentUser.id) {
    uni.showToast({ title: '请先选择要分享联系方式的同学。', icon: 'none' })
    return
  }
  if (privateTargetIssue.value)
    return
  contactSheetOpen.value = true
}
function insertContact(contact: { kind: 'wechat' | 'phone', value: string }) {
  const content = `${draft.value.trim()}${draft.value.trim() ? '\n' : ''}${contact.kind === 'wechat' ? '微信号' : '手机号'}：${contact.value}`
  if (content.length > 500) {
    uni.showToast({ title: '加入联系方式后超过 500 字，请先精简。', icon: 'none' })
    return
  }
  audience.value = 'private'
  privateRecipientId.value = recipientId.value
  draft.value = content
  contactSheetOpen.value = false
  changeDraft()
}
function openCampus() {
  uni.switchTab({ url: '/pages/campus' })
}
function deleteMine(current = post.value) {
  if (!current || current.authorId !== store.currentUser.id || store.submitting)
    return
  const scope = postActionScope(current)
  if (!scope.isCurrent())
    return
  const expected = { source: 'detail' as const, lifecycleRevision: current.lifecycleRevision ?? 0, editRevision: current.editRevision ?? 0, status: current.status ?? null }
  uni.showModal({
    title: '永久删除这条帖子？',
    content: '删除后帖子和相关评论将无法访问，也无法恢复。',
    confirmText: '永久删除',
    success: async (result) => {
      if (!result.confirm || !scope.isCurrent())
        return
      try {
        await store.deletePost(current.id, expected)
        if (!scope.isSessionCurrent())
          return
        uni.showToast({ title: '帖子已删除', icon: 'success' })
        uni.navigateBack()
      }
      catch (error) {
        if (!scope.isSessionCurrent())
          return
        uni.showToast({ title: error instanceof Error ? error.message : '删除失败', icon: 'none' })
        if (['CONFLICT', 'NOT_FOUND'].includes((error as { code?: string })?.code ?? ''))
          await loadDetail()
      }
    },
  })
}
function copyScope() {
  const revision = detailRevision
  const accountRevision = store.accountRevision
  const userId = store.currentUser.id
  const id = postId.value
  return () => canCopy.value && revision === detailRevision && accountRevision === store.accountRevision
    && userId === store.currentUser.id && id === postId.value
}

function postActionScope(current: Post) {
  const viewRevision = actionViewRevision
  const accountRevision = store.accountRevision
  const userId = store.currentUser.id
  const isReadCurrent = copyScope()
  const version = (value: Post) => JSON.stringify([value.id, value.authorId, value.editRevision ?? 0, value.lifecycleRevision ?? 0, value.status, value.content, value.reward, value.deadline])
  const expected = version(current)
  // An accepted mutation may invalidate its own detail read. Feedback uses the
  // page session; opening/accepting a decision also requires the original read.
  const isSessionCurrent = () => visible.value && viewRevision === actionViewRevision
    && accountRevision === store.accountRevision && userId === store.currentUser.id
    && current.id === postId.value && store.accountState === 'active' && !store.ownDataBusy
  return {
    isSessionCurrent,
    isCurrent: () => isSessionCurrent() && isReadCurrent() && !!post.value && expected === version(post.value),
  }
}

function copyPost(id: string, isCurrent: () => boolean) {
  return copy(async () => {
    const latest = await store.loadPost(id)
    return latest && postCopyText(latest)
  }, isCurrent)
}

function canCopyComment(comment: CommunityComment) {
  return canCopy.value && !commentState.value.loading && !commentState.value.error
    && deletingCommentId.value !== comment.id && !comment.unavailable && !!comment.content.trim()
}

interface LifecycleChoice { action: PostLifecycleInput['action'], label: string, days?: number }

function postManagementChoices(current: Post): LifecycleChoice[] {
  if (!store.postLifecycleEnabled || !canCopy.value)
    return []
  const choices: LifecycleChoice[] = []
  const archived = !!current.feedMeta?.archivedAt
  const expired = current.type === 'activity' && (current.status === 'ended'
    || (current.feedMeta?.expiresAt && Date.parse(current.feedMeta.expiresAt) <= Date.now()))
  if (store.currentUser.role === 'admin' && !archived && !expired) {
    if (current.feedMeta?.pinnedAt && (!current.feedMeta.pinUntil || Date.parse(current.feedMeta.pinUntil) > Date.now()))
      choices.push({ action: 'unpin', label: '取消置顶' })
    else
      choices.push({ action: 'pin', label: '置顶 1 天', days: 1 }, { action: 'pin', label: '置顶 7 天', days: 7 })
  }
  if (mine.value && current.type !== 'task')
    choices.push(archived ? { action: 'unarchive', label: '取消归档' } : { action: 'archive', label: '归档' })
  if (mine.value && store.postTrashEnabled)
    choices.push({ action: 'trash', label: '移入回收站' })
  return choices
}

function confirmLifecycle(title: string, content: string, confirmText: string, cancelText = '取消') {
  return new Promise<boolean>(resolve => uni.showModal({
    title,
    content,
    confirmText,
    cancelText,
    success: result => resolve(result.confirm),
    fail: () => resolve(false),
  }))
}

function openPostManagement(current: Post, choices: LifecycleChoice[]) {
  const scope = postActionScope(current)
  uni.showActionSheet({
    itemList: choices.map(choice => choice.label),
    success: async ({ tapIndex }) => {
      const choice = choices[tapIndex]
      if (!choice || !scope.isCurrent())
        return
      if (choice.action === 'trash' && !await confirmLifecycle('移入回收站？', '帖子将从校园隐藏。你可以在「我的 → 我的回收站」查看恢复期限。', '移入'))
        return
      if (!scope.isCurrent())
        return
      try {
        const request = { postId: current.id, clientRequestId: clientRequestId() }
        const result = await store.changePostLifecycle({
          ...request,
          action: choice.action,
          expectedRevision: current.lifecycleRevision ?? 0,
          ...(choice.days && { pinUntil: new Date(Date.now() + choice.days * 86_400_000).toISOString() }),
        })
        if (!scope.isSessionCurrent())
          return
        if (choice.action === 'trash') {
          const undo = await confirmLifecycle('帖子已移入回收站', '恢复前会重新检查内容。你也可以稍后在回收站恢复。', '恢复', '知道了')
          if (undo && scope.isSessionCurrent()) {
            await store.changePostLifecycle({ postId: current.id, action: 'restore', expectedRevision: result.revision, clientRequestId: clientRequestId() })
            if (scope.isSessionCurrent())
              await loadDetail()
          }
        }
        else {
          uni.showToast({ title: '帖子状态已更新', icon: 'none' })
        }
      }
      catch (error) {
        if (scope.isSessionCurrent())
          uni.showToast({ title: error instanceof Error ? error.message : '操作失败，请重试', icon: 'none' })
      }
    },
  })
}

async function showFollowingMenu(current: Post, open: () => void) {
  const scope = postActionScope(current)
  // #ifdef H5
  // H5 reuses the same sheet. Finish handling the closing touch before replacing its choices.
  await new Promise<void>(resolve => setTimeout(resolve, 0))
  // #endif
  if (scope.isCurrent())
    open()
}

function authorMenu() {
  const current = post.value
  if (!current || !mine.value)
    return
  const actions = statusActions(current)
  const editable = canEditPost(current)
  const allowCopy = canCopy.value && !!postCopyText(current)
  const isCurrent = copyScope()
  const scope = postActionScope(current)
  const choices = postManagementChoices(current)
  const actionOffset = editable ? 1 : 0
  const allowPermanentDelete = !choices.some(choice => choice.action === 'trash')
  const deleteIndex = actions.length + actionOffset
  const managementIndex = deleteIndex + Number(allowPermanentDelete)
  uni.showActionSheet({
    itemList: [
      ...(allowCopy ? ['复制全文'] : []),
      ...(editable ? ['编辑'] : []),
      ...actions.map(action => action.label),
      ...(allowPermanentDelete ? ['永久删除'] : []),
      ...(choices.length ? ['帖子管理'] : []),
    ],
    success: async (result) => {
      if (!scope.isCurrent())
        return
      if (allowCopy && result.tapIndex === 0) {
        await copyPost(current.id, isCurrent)
        return
      }
      const index = result.tapIndex - Number(allowCopy)
      try {
        if (editable && index === 0) {
          uni.navigateTo({ url: `/pages/community/post-edit?id=${encodeURIComponent(current.id)}` })
        }
        else if (allowPermanentDelete && index === deleteIndex) {
          deleteMine(current)
        }
        else if (choices.length && index === managementIndex && isCurrent()) {
          return showFollowingMenu(current, () => openPostManagement(current, choices))
        }
        else {
          const action = actions[index - actionOffset]
          if (action) {
            const confirmation = await new Promise<boolean>((resolve) => {
              const content = store.backendMode === 'local'
                ? '状态只保存在本机，同学看不到。误操作可在这里恢复。'
                : '状态会公开展示给查看这条分享的同学。误操作可在这里恢复。'
              uni.showModal({ title: action.label, content, success: choice => resolve(choice.confirm), fail: () => resolve(false) })
            })
            if (!confirmation || !scope.isCurrent())
              return
            await store.setPostStatus(current.id, action.status)
            if (scope.isSessionCurrent())
              uni.showToast({ title: '状态已更新', icon: 'none' })
          }
        }
      }
      catch (error) {
        if (scope.isSessionCurrent())
          uni.showToast({ title: error instanceof Error ? error.message : '操作失败', icon: 'none' })
      }
    },
  })
}
function postMenu() {
  const current = post.value
  if (!current)
    return
  if (mine.value) {
    authorMenu()
    return
  }
  if (!canCopy.value || !postCopyText(current)) {
    reportTarget('post', current.id)
    return
  }
  const isCurrent = copyScope()
  const choices = postManagementChoices(current)
  uni.showActionSheet({
    itemList: ['复制全文', '举报', ...(choices.length ? ['帖子管理'] : [])],
    success: (result) => {
      if (!isCurrent())
        return
      if (result.tapIndex === 0)
        void copyPost(current.id, isCurrent)
      else if (result.tapIndex === 1)
        return showFollowingMenu(current, () => reportTarget('post', current.id))
      else if (choices.length && result.tapIndex === 2 && isCurrent())
        return showFollowingMenu(current, () => openPostManagement(current, choices))
    },
  })
}
function commentMenu(comment: CommunityComment) {
  if (comment.unavailable)
    return
  const own = comment.authorId === store.currentUser.id
  const moderate = () => own ? deleteOwnComment(comment) : reportTarget('comment', comment.id)
  if (!canCopyComment(comment)) {
    moderate()
    return
  }
  const isCurrent = copyScope()
  const { id, postId: parentId } = comment
  uni.showActionSheet({
    itemList: [comment.audience === 'private' ? '复制私密回复' : '复制正文', own ? '删除' : '举报'],
    success: (result) => {
      if (!isCurrent())
        return
      if (result.tapIndex === 1) {
        if (!own && post.value) {
          return showFollowingMenu(post.value, () => {
            if (comments.value.some(item => item.id === id && canCopyComment(item)))
              moderate()
          })
        }
        if (own)
          moderate()
        return
      }
      if (result.tapIndex !== 0 || !isCurrent() || !comments.value.some(item => item.id === id && canCopyComment(item)))
        return
      let verifiedContent: string | undefined
      return copy(async () => {
        const latest = await store.loadComment(id, parentId)
        if (latest && !latest.unavailable)
          verifiedContent = latest.content
        return verifiedContent
      }, () => isCurrent() && deletingCommentId.value !== id && !commentState.value.loading && !commentState.value.error
        && (verifiedContent === undefined || comments.value.some(item => item.id === id && !item.unavailable && item.content === verifiedContent)))
    },
  })
}
function deleteOwnComment(comment: CommunityComment) {
  if (deletingCommentId.value || comment.unavailable || comment.authorId !== store.currentUser.id)
    return
  const current = post.value
  if (!current || comment.postId !== current.id)
    return
  const scope = postActionScope(current)
  const version = (value: CommunityComment) => JSON.stringify([value.id, value.postId, value.authorId, value.content, value.unavailable, value.audience, value.recipientUserId])
  const expected = version(comment)
  const isCurrent = () => scope.isCurrent() && !deletingCommentId.value && !commentState.value.loading && !commentState.value.error
    && comments.value.some(item => item.id === comment.id && !item.unavailable && version(item) === expected)
  if (!isCurrent())
    return
  uni.showModal({
    title: '删除这条评论？',
    content: '删除后评论内容将不可见，已有回复仍会保留。',
    success: async (result) => {
      if (!result.confirm || !isCurrent())
        return
      deletingCommentId.value = comment.id
      try {
        await store.deleteComment(comment.id)
        if (!scope.isSessionCurrent())
          return
        uni.showToast({ title: '评论已删除', icon: 'success' })
        if (replying.value?.targetCommentId === comment.id) {
          if (audience.value === 'private')
            privateTargetIssue.value = unavailablePrivateTarget
          else
            void cancelReply()
        }
      }
      catch (error) {
        if (scope.isSessionCurrent())
          uni.showToast({ title: error instanceof Error ? error.message : '删除失败', icon: 'none' })
      }
      finally {
        deletingCommentId.value = ''
      }
    },
  })
}
</script>

<template>
  <view class="detail-page" :class="{ composing: composerOpen, arriving: spotlight && !reducedMotion && !targetIssue }" @touchmove="stopFollowingLink" @wheel="stopFollowingLink">
    <template v-if="post">
      <text v-if="store.backendMode === 'local'" class="local-note">本机试用 · 同学看不到帖子和回复</text>
      <view v-if="commentsFirst" class="comments-context">
        <button class="comments-post-link" hover-class="ny-pressed" @click="commentsFirst = false">
          查看帖子正文 <WdIcon name="arrow-right" size="24rpx" />
        </button>
      </view>
      <template v-else>
        <CommunityPost :post="post" detail :media-visible="canViewMedia" :copyable="canCopy">
          <template #detail-tools>
            <!-- #ifdef MP-WEIXIN -->
            <button v-if="store.backendMode === 'cloud'" class="post-tool" open-type="share" aria-label="分享帖子">
              <WdIcon name="share-external" size="32rpx" />
            </button>
            <!-- #endif -->
            <button class="post-tool" aria-label="帖子操作" @click="postMenu">
              ···
            </button>
          </template>
        </CommunityPost>
        <button v-if="canCopy && activityRow(post)" class="ny-button-secondary" @click="openActivityAgenda(post)">
          加入我的日程
        </button>
        <CommunitySubscription v-if="canCopy && post.type !== 'task'" :post-id="post.id" event-kind="post_comment" />
        <TaskPanel v-if="post.type === 'task'" :key="post.id" :post="post" :copy-blocked="!canCopy" />
      </template>
      <view id="post-comments" class="comments">
        <view class="comments-heading">
          <text>公开回复</text>
          <text class="comments-count">{{ store.commentCountIssues[postId] ? '总数待同步' : post.commentCount ?? comments.filter(item => !item.unavailable && item.audience !== 'private').length }}</text>
        </view>
        <CampusState v-if="targetIssue" :title="targetIssue" icon="message">
          <button class="ny-link" @click="loadDetail">
            重新定位回应
          </button>
        </CampusState>
        <CampusState v-if="detailError" tone="error" title="部分内容加载失败" :description="detailError">
          <button class="ny-button-secondary" @click="loadDetail">
            重新加载
          </button>
        </CampusState>
        <CampusState v-else-if="detailLoading && !roots.length && !privateComments.length" tone="loading" title="正在加载回复" />
        <text v-else-if="!roots.length" class="comments-empty">{{ commentState.hasMore ? '本页暂无公开回复' : '还没有公开回复' }}</text>
        <view v-for="root in roots" :key="root.id" class="comment-thread">
          <view :id="`comment-${root.id}`" :class="{ targeted: root.id === targetCommentId }">
            <PostReplyLine :comment="root" :post-author-id="post.authorId" :copyable="canCopyComment(root)" :nested="!!root.parentCommentId" @reply="reply" @menu="commentMenu" />
          </view>
          <template v-if="publicChildren.get(root.id)?.length">
            <button class="branch-toggle" :aria-expanded="expandedThreads.has(root.id)" @click="toggleThread(root.id)">
              <text class="branch-stem" aria-hidden="true" />
              {{ expandedThreads.has(root.id) ? '收起回复' : (commentState.hasMore ? '展开回复' : `展开 ${publicChildren.get(root.id)?.length} 条回复`) }}
            </button>
            <view v-if="expandedThreads.has(root.id)" class="thread-replies">
              <view v-for="child in publicChildren.get(root.id)" :id="`comment-${child.id}`" :key="child.id" :class="{ targeted: child.id === targetCommentId }">
                <PostReplyLine :comment="child" :post-author-id="post.authorId" :copyable="canCopyComment(child)" nested @reply="reply" @menu="commentMenu" />
              </view>
            </view>
          </template>
        </view>
        <view v-if="privateComments.length" class="private-section">
          <view class="private-heading">
            <text>我的私密回复</text>
            <text class="private-badge">仅双方可见</text>
          </view>
          <text class="private-copy-note">复制后，文字会留在系统剪贴板。</text>
          <view v-for="item in privateComments" :id="`comment-${item.id}`" :key="item.id" :class="{ targeted: item.id === targetCommentId }">
            <PostReplyLine :comment="item" :post-author-id="post.authorId" :copyable="false" @reply="reply" @menu="commentMenu" />
          </view>
        </view>
        <view v-if="!detailError && (roots.length || privateComments.length || (commentState.hasMore && !commentState.loading))" class="page-status">
          <text v-if="commentState.loading">正在加载回复…</text>
          <text v-else-if="commentState.loadingMore">正在加载更多回复…</text>
          <button v-else-if="commentState.loadMoreError" class="retry-button" @click="store.loadMoreComments(postId).catch(() => undefined)">
            回复加载失败 · 点击重试
          </button>
          <button v-else-if="commentState.hasMore" class="retry-button" @click="store.loadMoreComments(postId).catch(() => undefined)">
            {{ comments.length ? '加载更多回复' : '继续查找可见回复' }}
          </button>
          <text v-else-if="!detailLoading && !detailError">已加载全部回复</text>
        </view>
      </view>
      <view class="comment-entry" :class="{ expanded: composerOpen }">
        <text v-if="draftIssue" class="draft-issue" role="status">{{ draftIssue }}</text>
        <text v-if="privateTargetIssue" class="draft-issue" role="status">{{ privateTargetIssue }}</text>
        <button v-if="privateTargetIssue === retryablePrivateTarget" class="retry-button" :disabled="detailLoading || store.submitting" @click="retryPrivateTarget">
          {{ detailLoading ? '正在核对…' : '重新核对收件人' }}
        </button>
        <button v-if="draftStorageBlocked" class="retry-button" @click="retryDraftRead">
          重试读取原草稿
        </button>
        <text v-if="store.commentCountIssues[postId]" class="draft-issue" role="status">{{ store.commentCountIssues[postId] }}</text>
        <button v-if="!composerOpen" class="compose-start" @click="openComposer">
          <WdIcon name="edit" size="32rpx" />
          <text v-if="awaitingRecipient">{{ draft.trim() ? '私密草稿' : '私密回复' }} · 待选同学…</text>
          <text v-else>{{ draft.trim() ? (audience === 'private' ? '继续写私密草稿…' : '继续写回复草稿…') : audience === 'private' ? `私密回复 ${recipientName}…` : replying ? `回复 ${replying.nickname}…` : '写公开回复…' }}</text>
        </button>
        <template v-else>
          <view class="composer-heading">
            <text class="composer-title">{{ replying ? `回复 ${replying.nickname}` : audience === 'private' ? '写私密回复' : '写公开回复' }}</text>
            <button v-if="replying" class="cancel-reply" @click="cancelReply">
              {{ audience === 'private' ? '结束私密' : '取消定向' }}
            </button>
            <button class="collapse" @click="closeComposer">
              收起
            </button>
          </view>
          <view class="privacy-tools">
            <button class="scope-button" :class="{ private: audience === 'private' }" :disabled="store.submitting" @click="chooseAudience">
              {{ awaitingRecipient ? '私密 · 待选同学' : audience === 'private' ? `仅我和${recipientName}可见` : publicLabel }} ▾
            </button>
            <button class="contact-entry" :disabled="store.submitting || privateSendBlocked" @click="openContactSheet">
              分享联系方式
            </button>
          </view>
          <view class="entry-row">
            <textarea v-model="draft" class="comment-input" :aria-label="audience === 'private' ? '私密回复内容' : '公开回复内容'" :placeholder="replying ? `回复 ${replying.nickname}…` : '说说你的想法…'" :maxlength="500" :focus="composerFocused" :cursor-spacing="24" fixed auto-height confirm-type="send" @input="changeDraft" @blur="composerFocused = false" @confirm="send" />
            <button class="send" :disabled="store.submitting || !draft.trim() || privateSendBlocked" @click="send">
              {{ store.submitting ? '处理中' : audience === 'public' && store.currentUser.profileSetupRequired === true ? '完善资料' : store.backendMode === 'local' ? '保存' : audience === 'private' ? '私密发送' : '发送' }}
            </button>
          </view>
          <text v-if="awaitingRecipient" class="privacy-note recipient-hint" role="status">点其他同学留言下的「回复」选人。</text>
          <text v-else-if="audience === 'private'" class="privacy-note">{{ store.backendMode === 'local' ? '仅在本机演示，不会送达同学。' : '举报时，授权管理员可核查这条私密回复。' }}</text>
        </template>
      </view>
      <ContactShareSheet v-model="contactSheetOpen" :recipient-name="recipientName" :disabled="store.submitting" @share="insertContact" />
    </template>
    <CampusState v-else-if="detailLoading" tone="loading" title="正在打开这条分享" />
    <CampusState v-else-if="detailError" tone="error" title="这条分享暂时打不开" :description="detailError">
      <button class="ny-button" @click="loadDetail">
        重新加载
      </button>
    </CampusState>
    <CampusState v-else title="这条分享暂不可查看" :description="postId ? unavailableReason : '链接不完整，请从校园页重新打开。'" icon="message">
      <button class="ny-button" @click="openCampus">
        回到校园
      </button>
    </CampusState>
  </view>
</template>

<style scoped>
.detail-page { box-sizing: border-box; min-height: 100vh; padding-bottom: calc(144rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.detail-page.composing { padding-bottom: calc(246px + env(safe-area-inset-bottom)); }
.post-tool, .retry-button, .branch-toggle, .scope-button, .contact-entry, .collapse, .cancel-reply { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; margin: 0; padding: 0; background: transparent; font-size: 13px; line-height: 1.4; }
.post-tool::after, .retry-button::after, .branch-toggle::after, .scope-button::after, .contact-entry::after, .collapse::after, .cancel-reply::after, .compose-start::after { border: 0; }
.post-tool { min-width: 44px; color: var(--ny-ink-secondary); font-size: 36rpx; }
.local-note { display: block; padding: 16rpx var(--ny-page-gutter); color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.5; }
.comments-context { display: flex; justify-content: flex-end; padding: 0 var(--ny-page-gutter); border-bottom: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.comments-post-link { display: inline-flex; align-items: center; gap: 10rpx; min-height: 44px; margin: 0; padding: 0; background: transparent; color: var(--ny-purple); font-size: 14px; }
.comments-post-link::after { border: 0; }
.comments { margin-top: 16rpx; padding: 0 var(--ny-page-gutter) 24rpx; background: var(--ny-surface); }
.comments-heading, .private-heading, .composer-heading, .privacy-tools, .entry-row { display: flex; align-items: center; gap: 14rpx; }
.comments-heading { justify-content: flex-start; min-height: 50px; font-size: 16px; font-weight: 650; }
.comments-count { color: var(--ny-ink-secondary); font-size: 14px; font-weight: 500; }
.comments-empty { display: block; padding: 20rpx 0 34rpx; color: var(--ny-ink-secondary); font-size: 26rpx; }
.comment-thread { border-top: 1rpx solid var(--ny-line); }
.targeted { border-radius: 12rpx; background: var(--ny-surface-tint); box-shadow: inset 3rpx 0 0 var(--ny-purple); }
.arriving .targeted { position: relative; }
.arriving .targeted::after { content: ''; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; background: var(--ny-purple); opacity: 0; animation: reply-focus 520ms 145ms ease-out; }
@keyframes reply-focus { 0%, 24% { opacity: .16; } 100% { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .arriving .targeted::after { animation: none; } }
.branch-toggle { min-height: 44px; gap: 14rpx; margin: -6rpx 0 10rpx 78rpx; color: var(--ny-purple); font-weight: 550; }
.branch-stem { width: 30rpx; height: 2rpx; background: var(--ny-line); }
.thread-replies { margin: 0 0 18rpx 78rpx; padding-left: 18rpx; border-left: 2rpx solid var(--ny-line); }
.private-section { margin: 22rpx 0 0; padding: 20rpx 22rpx 2rpx; border-radius: 18rpx; background: var(--ny-paper); }
.private-heading { justify-content: space-between; font-size: 27rpx; font-weight: 650; }
.private-badge, .private-copy-note { color: var(--ny-ink-secondary); font-size: 22rpx; font-weight: 400; }
.private-copy-note { display: block; margin-top: 8rpx; }
.page-status { padding: 18rpx 0 8rpx; color: var(--ny-ink-secondary); font-size: 22rpx; text-align: center; }
.retry-button, .contact-entry, .scope-button.private { color: var(--ny-purple); }
.comment-entry { position: fixed; z-index: 20; right: 0; bottom: 0; left: 0; box-sizing: border-box; padding: 12rpx var(--ny-page-gutter) calc(12rpx + env(safe-area-inset-bottom)); border-top: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.compose-start { display: flex; align-items: center; gap: 16rpx; width: 100%; min-height: 44px; margin: 0; padding: 12rpx 26rpx; border: 1rpx solid var(--ny-line); border-radius: 44rpx; background: var(--ny-paper); color: var(--ny-ink-secondary); font-size: 15px; line-height: 1.45; text-align: left; }
.compose-start text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.composer-heading { min-height: 76rpx; }
.composer-title { flex: 1; min-width: 0; overflow: hidden; font-size: 15px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.collapse, .cancel-reply { min-width: 44px; color: var(--ny-ink-secondary); }
.privacy-tools { justify-content: space-between; }
.scope-button { min-width: 0; color: var(--ny-ink-secondary); text-align: left; overflow-wrap: anywhere; }
.contact-entry { flex-shrink: 0; }
.entry-row { align-items: center; }
.comment-input { box-sizing: border-box; flex: 1; width: auto; min-width: 0; min-height: 44px; max-height: 90px; padding: 10px; border: 1rpx solid var(--ny-line); border-radius: 16rpx; background: var(--ny-paper); color: var(--ny-ink); font-size: 15px; line-height: 1.6; }
.send { display: flex; align-items: center; justify-content: center; flex: 0 0 76px; min-height: 44px; margin: 0; padding: 0 10rpx; border-radius: 16rpx; background: var(--ny-purple); color: #fff; font-size: 14px; font-weight: 600; line-height: 1.4; }
.send[disabled] { background: var(--ny-surface-tint); color: var(--ny-ink-tertiary); }
.privacy-note, .draft-issue { display: block; margin: 8rpx 0; font-size: 22rpx; }
.privacy-note { color: var(--ny-ink-secondary); }
.recipient-hint { font-size: 13px; line-height: 1.45; }
.draft-issue { color: var(--ny-warning); }
@media (prefers-color-scheme: dark) { .send:not([disabled]) { color: #241332; } }
</style>
