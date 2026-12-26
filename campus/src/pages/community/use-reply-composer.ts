import type { Ref } from 'vue'
import type { ReplyTarget } from '../../repositories/community/reply-draft'
import type { useCommunityStore } from '../../stores/community'
import type { CommunityComment, CommunityPost as Post } from '../../types/community'
import { computed, nextTick, ref, watch } from 'vue'
import { sameCommentSubmission } from '../../repositories/community/comment-state'
import { clientRequestId } from '../../repositories/community/contract'
import { parseReplyDraft, replyDraftKey } from '../../repositories/community/reply-draft'
import { mayContainContact } from '../../utils/contact-privacy'

interface ReplyPage {
  postId: Ref<string>
  post: Readonly<Ref<Post | undefined>>
  visible: Ref<boolean>
  detailLoading: Ref<boolean>
  detailError: Ref<string>
  viewRevision: () => number
  loadDetail: () => Promise<void>
  revealReply: (id: string, isCurrent: () => boolean) => Promise<void>
  expandThread: (id: string) => void
}

// One draft belongs to a single view and account. Keep its idempotency token
// with its audience and target, including while the profile editor is open.
export function useReplyComposer(store: ReturnType<typeof useCommunityStore>, page: ReplyPage) {
  const { postId, post, visible, detailLoading, detailError } = page
  const draft = ref('')
  const draftIssue = ref('')
  let draftKey = ''
  let restoringReplyDraft = false
  const draftStorageBlocked = ref(false)
  let pendingDraftRequest: { key: string, requestId: string } | undefined
  const composerFocused = ref(false)
  const composerOpen = ref(false)
  const replying = ref<ReplyTarget>()
  const audience = ref<'public' | 'private'>('public')
  const privateRecipientId = ref('')
  const privateTargetIssue = ref('')
  const submissionRevision = ref(0)
  let profileSetupHandoff: { account: number, userId: string, postId: string } | undefined
  const recipientId = computed(() => replying.value?.userId || post.value?.authorId || '')
  const recipientName = computed(() => replying.value?.nickname || (post.value ? store.getUser(post.value.authorId).nickname : '对方'))
  const publicLabel = computed(() => store.backendMode === 'local' ? '公开回复 · 仅本机' : '公开 · 所有同学可见')
  const awaitingRecipient = computed(() => audience.value === 'private' && !privateRecipientId.value)
  const privateSendBlocked = computed(() => audience.value === 'private'
    && (!!privateTargetIssue.value || detailLoading.value || !!detailError.value || !recipientId.value || privateRecipientId.value !== recipientId.value || recipientId.value === store.currentUser.id))

  function retainDraft() {
    if (!store.loaded || ['absent', 'deleting'].includes(store.accountState) || !draftKey || draftStorageBlocked.value || restoringReplyDraft)
      return false
    try {
      uni.setStorageSync(draftKey, { content: draft.value, audience: audience.value, recipientUserId: audience.value === 'private' ? privateRecipientId.value : undefined, target: replying.value ? { ...replying.value } : undefined, pending: pendingDraftRequest })
      draftIssue.value = ''
      return true
    }
    catch {
      draftIssue.value = '回复草稿未能保存到设备，离开前请自行保留输入。'
      return false
    }
  }
  function restoreDraft(retry = false) {
    const key = replyDraftKey(store.backendMode, store.currentUser.id, postId.value)
    if (draftKey === key && !retry)
      return
    draftKey = ''
    draftStorageBlocked.value = false
    restoringReplyDraft = true
    try {
      const raw = uni.getStorageSync(key)
      const saved = parseReplyDraft(raw)
      if (raw && !saved) {
        draftStorageBlocked.value = true
        draftIssue.value = '保存的回复草稿格式异常，原数据已保留；本页不会覆盖，请自行备份输入。'
      }
      else {
        draftIssue.value = ''
      }
      draft.value = saved?.content || ''
      replying.value = saved?.target
      audience.value = saved?.audience ?? 'public'
      privateRecipientId.value = saved?.recipientUserId ?? ''
      privateTargetIssue.value = ''
      pendingDraftRequest = saved?.pending
    }
    catch {
      draftStorageBlocked.value = true
      draftIssue.value = '回复草稿暂时无法读取，请重试后再离开页面。'
    }
    finally {
      restoringReplyDraft = false
    }
    draftKey = key
  }
  function retryDraftRead() {
    if (draft.value.trim() || replying.value || pendingDraftRequest) {
      draftIssue.value = '请先自行备份当前输入，再清空回复框后重试读取原草稿；设备原数据仍未改动。'
      return
    }
    restoreDraft(true)
  }
  watch([draft, replying, audience, privateRecipientId], () => {
    if (visible.value)
      retainDraft()
  }, { deep: true, flush: 'sync' })

  function resetComposer() {
    closeComposer()
    profileSetupHandoff = undefined
    draftKey = ''
    draftStorageBlocked.value = true
    draft.value = ''
    replying.value = undefined
    pendingDraftRequest = undefined
    audience.value = 'public'
    privateRecipientId.value = ''
    privateTargetIssue.value = ''
    draftIssue.value = ''
  }

  function prepareResume() {
    const returning = profileSetupHandoff
    profileSetupHandoff = undefined
    return () => {
      restoreDraft()
      if (returning && returning.account === store.accountRevision && returning.userId === store.currentUser.id
        && returning.postId === postId.value && store.accountState === 'active' && draft.value.trim()) {
        composerOpen.value = true
      }
    }
  }

  async function openComposer() {
    composerOpen.value = true
    composerFocused.value = false
    await nextTick()
    if (composerOpen.value && visible.value)
      composerFocused.value = true
  }
  function closeComposer() {
    composerOpen.value = false
    composerFocused.value = false
  }
  async function reply(comment: CommunityComment) {
    const userId = comment.audience === 'private' && comment.authorId === store.currentUser.id ? comment.recipientUserId : comment.authorId
    if (!userId || comment.unavailable)
      return
    if (audience.value === 'private' && userId === store.currentUser.id) {
      uni.showToast({ title: '请选择其他同学的留言。', icon: 'none' })
      return
    }
    const previousRecipient = audience.value === 'private' ? privateRecipientId.value : recipientId.value
    if (draft.value.trim() && previousRecipient && previousRecipient !== userId) {
      if (!await confirmDiscard('切换回复对象会清空当前输入，避免把内容误发给其他人。'))
        return
      draft.value = ''
    }
    const author = store.getUser(userId)
    store.abandonPendingComment()
    submissionRevision.value++
    replying.value = { rootId: comment.parentCommentId ?? comment.id, targetCommentId: comment.id, userId: author.id, nickname: author.nickname, privateOnly: comment.audience === 'private' }
    audience.value = comment.audience === 'private' ? 'private' : audience.value
    privateRecipientId.value = audience.value === 'private' ? userId : ''
    privateTargetIssue.value = ''
    await openComposer()
  }
  function changeDraft() {
    store.abandonPendingComment()
    submissionRevision.value++
    // The input watcher already persisted the text. Only a changed retry token
    // needs another synchronous write before this input handler returns.
    if (pendingDraftRequest) {
      pendingDraftRequest = undefined
      retainDraft()
    }
  }
  function confirmDiscard(content: string) {
    const view = page.viewRevision()
    const revision = submissionRevision.value
    return new Promise<boolean>((resolve) => {
      uni.showModal({
        title: '确认切换',
        content,
        confirmText: '清空并继续',
        success: result => resolve(result.confirm && view === page.viewRevision() && revision === submissionRevision.value),
        fail: () => resolve(false),
      })
    })
  }
  async function cancelReply() {
    if (audience.value === 'private' && draft.value.trim()) {
      if (!await confirmDiscard('结束定向回复会清空当前私密草稿，并改回公开回复。'))
        return
      draft.value = ''
    }
    store.abandonPendingComment()
    pendingDraftRequest = undefined
    submissionRevision.value++
    replying.value = undefined
    audience.value = 'public'
    privateRecipientId.value = ''
    privateTargetIssue.value = ''
  }
  function chooseAudience() {
    if (replying.value?.privateOnly) {
      uni.showToast({ title: '这段回复仅双方可见，不能转为公开。', icon: 'none' })
      return
    }
    const view = page.viewRevision()
    const revision = submissionRevision.value
    const peer = recipientId.value === store.currentUser.id ? '' : recipientId.value
    uni.showActionSheet({
      itemList: [publicLabel.value, peer ? `仅我和${recipientName.value}可见` : '私密回复 · 稍后选人'],
      success: async ({ tapIndex }) => {
        if (view !== page.viewRevision() || revision !== submissionRevision.value || (tapIndex !== 0 && tapIndex !== 1))
          return
        const next = tapIndex === 1 ? 'private' : 'public'
        if (next === audience.value && !(awaitingRecipient.value && peer))
          return
        if (next === 'public' && draft.value.trim()) {
          if (!await confirmDiscard('改为公开会清空当前私密草稿，请重新填写公开内容。'))
            return
          draft.value = ''
        }
        if (next === 'private' && !peer)
          replying.value = undefined
        audience.value = next
        privateRecipientId.value = next === 'private' ? peer : ''
        privateTargetIssue.value = ''
        changeDraft()
      },
    })
  }

  function openRequiredProfile(isCurrent: () => boolean) {
    if (profileSetupHandoff || !isCurrent() || store.accountState !== 'active' || store.ownDataBusy)
      return
    if (!retainDraft()) {
      if (!draftIssue.value)
        draftIssue.value = '请先保留回复草稿，再完善个人资料。'
      return
    }
    const handoff = { account: store.accountRevision, userId: store.currentUser.id, postId: postId.value }
    profileSetupHandoff = handoff
    const fail = () => {
      if (profileSetupHandoff !== handoff)
        return
      profileSetupHandoff = undefined
      if (isCurrent())
        uni.showToast({ title: '个人资料暂时无法打开，回复草稿已保留。', icon: 'none' })
    }
    try {
      uni.navigateTo({ url: '/pages/profile/edit?required=1', fail })
    }
    catch {
      fail()
    }
  }
  async function send() {
    if (!visible.value || profileSetupHandoff || store.submitting || !draft.value.trim() || privateSendBlocked.value)
      return
    const sendingView = page.viewRevision()
    const sendingAccount = store.accountRevision
    const sendingUser = store.currentUser.id
    const sendingPost = postId.value
    const isCurrent = () => visible.value && sendingView === page.viewRevision() && sendingAccount === store.accountRevision
      && sendingUser === store.currentUser.id && sendingPost === postId.value
    const currentSubmission = () => ({ content: draft.value, replyToCommentId: replying.value?.targetCommentId, revision: submissionRevision.value, audience: audience.value, recipientUserId: audience.value === 'private' ? privateRecipientId.value : undefined })
    const submitted = currentSubmission()
    if (submitted.audience === 'public' && store.currentUser.profileSetupRequired === true) {
      openRequiredProfile(isCurrent)
      return
    }
    if (submitted.audience === 'public' && mayContainContact(submitted.content)) {
      const confirmedPublic = await new Promise<boolean>((resolve) => {
        const local = store.backendMode === 'local'
        uni.showModal({
          title: local ? '检查本机试用内容' : '这条内容将公开',
          content: local ? '检测到可能的联系方式。仅本机可见，建议使用虚构内容。' : '检测到可能的联系方式，所有同学都能看到。可取消后改为仅双方可见。',
          confirmText: local ? '仍然保存' : '仍然公开',
          success: result => resolve(result.confirm),
          fail: () => resolve(false),
        })
      })
      if (!confirmedPublic || !isCurrent() || !sameCommentSubmission(currentSubmission(), submitted))
        return
    }
    const key = JSON.stringify({ postId: postId.value, content: submitted.content.trim(), replyToCommentId: submitted.replyToCommentId, ...(submitted.audience === 'private' ? { audience: submitted.audience, recipientUserId: submitted.recipientUserId } : {}) })
    if (pendingDraftRequest?.key !== key)
      pendingDraftRequest = { key, requestId: clientRequestId() }
    const requestId = pendingDraftRequest.requestId
    retainDraft()
    try {
      const comment = await store.addComment(sendingPost, submitted.content, submitted.replyToCommentId, requestId, submitted.audience)
      if (sendingAccount !== store.accountRevision || sendingUser !== store.currentUser.id)
        return
      if (pendingDraftRequest?.requestId === requestId)
        pendingDraftRequest = undefined
      const current = currentSubmission()
      if (sameCommentSubmission(current, submitted)) {
        const rootId = replying.value?.rootId
        if (submitted.audience === 'public' && rootId)
          page.expandThread(rootId)
        closeComposer()
        draft.value = ''
        // Continue a directed conversation without silently switching the next
        // message to public after a successful send.
        if (submitted.audience === 'public') {
          replying.value = undefined
          privateRecipientId.value = ''
        }
        privateTargetIssue.value = ''
      }
      if (visible.value) {
        retainDraft()
        if (sameCommentSubmission(current, submitted)) {
          const revision = page.viewRevision()
          await page.revealReply(comment.id, () => revision === page.viewRevision() && visible.value)
        }
      }
      else {
        // An older, hidden page may finish after another instance edited this
        // draft. Clear only the exact saved submission, never its newer input.
        try {
          const saved = parseReplyDraft(uni.getStorageSync(draftKey))
          if (!draftStorageBlocked.value && saved?.pending?.requestId === requestId && saved.content === submitted.content && saved.target?.targetCommentId === submitted.replyToCommentId && (saved.audience ?? 'public') === submitted.audience && saved.recipientUserId === submitted.recipientUserId) {
            uni.setStorageSync(draftKey, submitted.audience === 'private'
              ? { content: '', audience: 'private', recipientUserId: saved.recipientUserId, target: saved.target }
              : { content: '' })
          }
        }
        catch { /* A failed clear retains the same idempotent request for retry. */ }
      }
      uni.showToast({ title: store.backendMode === 'local' ? '回复仅保存在本机' : submitted.audience === 'private' ? '私密回复已发送' : '评论已发布', icon: 'none' })
    }
    catch (error) {
      if (store.accountRevision !== sendingAccount)
        return
      const code = (error as { code?: string } | null)?.code
      if (code === 'PROFILE_SETUP_REQUIRED' && submitted.audience === 'public') {
        if (isCurrent() && sameCommentSubmission(currentSubmission(), submitted))
          openRequiredProfile(isCurrent)
        return
      }
      if (!store.handleAccountError(error) && visible.value && postId.value === sendingPost
        && code && ['POST_DELETED', 'POST_HIDDEN', 'NOT_FOUND', 'FORBIDDEN'].includes(code)) {
        // A missing reply target can still belong to a readable post.
        void page.loadDetail()
      }
      uni.showToast({ title: error instanceof Error ? error.message : '评论失败', icon: 'none' })
    }
  }

  return {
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
  }
}
