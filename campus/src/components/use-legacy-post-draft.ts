import type { Ref } from 'vue'
import type { PostDraft } from '../repositories/community/post-draft'
import type { useCommunityStore } from '../stores/community'
import type { PostInput } from '../types/community'
import { ref } from 'vue'
import { clientRequestId } from '../repositories/community/contract'
import { LEGACY_POST_DRAFT_KEY, legacyPostDraftInput, parsePostDraft, postDraftFingerprint } from '../repositories/community/post-draft'
import { copyText } from '../utils/clipboard'

interface DraftDestination {
  currentDraftStorageKey: Readonly<Ref<string>>
  draftStorageBlocked: Readonly<Ref<boolean>>
  mediaScope: Readonly<Ref<string>>
  visibleRevision: () => number | undefined
  isViewCurrent: (revision: number, scope: string) => boolean
  input: () => PostInput
  apply: (restored: PostDraft) => void
}

// Legacy drafts predate account and channel scoping. Recovery always creates
// a new scoped request after backup and confirmation, leaving the source intact.
export function useLegacyPostDraft(
  store: Pick<ReturnType<typeof useCommunityStore>, 'backendMode' | 'currentUser' | 'submitting'>,
  destination: DraftDestination,
) {
  const { currentDraftStorageKey, draftStorageBlocked, mediaScope, visibleRevision, isViewCurrent } = destination
  const legacyDraftNotice = ref('')
  const legacyOpen = ref(false)
  const legacyBackup = ref('')
  const legacyInput = ref<PostInput>()
  const legacyBackedUp = ref(false)
  const legacyIssue = ref('')

  function backupText(record: unknown) {
    return typeof record === 'string' ? record : JSON.stringify(record, null, 2)
  }
  function readLegacyDraft() {
    legacyBackedUp.value = false
    legacyBackup.value = ''
    legacyInput.value = undefined
    legacyIssue.value = ''
    try {
      const legacy: unknown = uni.getStorageSync(LEGACY_POST_DRAFT_KEY)
      if (legacy !== '' && legacy !== null && legacy !== undefined) {
        legacyDraftNotice.value = '发现旧版草稿。请查看、备份并确认归属后再恢复。'
        legacyBackup.value = backupText(legacy)
        legacyInput.value = legacyPostDraftInput(legacy)
        if (!legacyInput.value)
          legacyIssue.value = '此记录的类型或字段不完整，无法直接恢复。请备份下面的完整记录，再把需要的内容复制到发布页。'
      }
      else {
        legacyDraftNotice.value = ''
        legacyIssue.value = '设备上已没有旧版草稿。'
      }
    }
    catch {
      legacyDraftNotice.value = '旧版草稿暂时无法读取，原记录仍保留，不会由本页覆盖。'
      legacyIssue.value = legacyDraftNotice.value
    }
  }
  function openLegacyDraft() {
    readLegacyDraft()
    legacyOpen.value = true
  }
  async function backupLegacyDraft() {
    const version = visibleRevision()
    if (version === undefined || !legacyBackup.value)
      return
    const scope = mediaScope.value
    const backup = legacyBackup.value
    const result = await copyText(backup)
    if (!isViewCurrent(version, scope) || backup !== legacyBackup.value)
      return
    if (result.ok)
      legacyBackedUp.value = true
    else
      legacyIssue.value = '复制失败。可长按选择下面的记录，自行保存后点击“已自行备份”。'
  }
  async function confirmLegacyBackup() {
    const version = visibleRevision()
    if (version === undefined)
      return
    const scope = mediaScope.value
    const backup = legacyBackup.value
    const result = await uni.showModal({ title: '已保存完整记录？', content: '请先长按选择记录，复制并保存到你自己的备份位置。仅查看本页不算备份。', confirmText: '已备份' })
    if (isViewCurrent(version, scope) && result.confirm && backup && backup === legacyBackup.value)
      legacyBackedUp.value = true
  }
  async function recoverLegacyDraft() {
    const input = legacyInput.value
    const backup = legacyBackup.value
    const scopeKey = currentDraftStorageKey.value
    const version = visibleRevision()
    if (version === undefined || !input || !legacyBackedUp.value || !scopeKey || draftStorageBlocked.value || store.submitting)
      return
    const scope = mediaScope.value
    if (destination.input().content.trim()) {
      legacyIssue.value = '当前正文已有输入。请先备份当前输入并清空，再恢复旧稿；不会覆盖当前内容。'
      return
    }
    const formKey = postDraftFingerprint(destination.input())
    try {
      const before: unknown = uni.getStorageSync(scopeKey)
      const saved = parsePostDraft(before)
      if ((before !== '' && before !== null && before !== undefined && !saved) || saved?.input.content.trim()) {
        legacyIssue.value = '当前身份已有草稿或记录异常。请先处理当前草稿，再恢复旧稿。'
        return
      }
      const result = await uni.showModal({
        title: '确认旧稿属于你？',
        content: `将内容恢复给当前${store.backendMode === 'cloud' ? '共享社区' : '本机'}身份“${store.currentUser.nickname}”。旧稿可能已发布，请先核对我的帖子；恢复使用新的提交标识，不会自动发布，旧记录继续保留。`,
        confirmText: '确认归属',
      })
      if (version !== visibleRevision() || !result.confirm)
        return
      const legacy: unknown = uni.getStorageSync(LEGACY_POST_DRAFT_KEY)
      const latestBackup = backupText(legacy)
      if (scopeKey !== currentDraftStorageKey.value || draftStorageBlocked.value || store.submitting
        || formKey !== postDraftFingerprint(destination.input())
        || JSON.stringify(before) !== JSON.stringify(uni.getStorageSync(scopeKey))
        || latestBackup !== backup || legacyBackup.value !== backup) {
        legacyIssue.value = '身份、输入或保存记录已变化，请重新查看并备份后再恢复。'
        legacyBackedUp.value = false
        return
      }
      const restoredInput = legacyPostDraftInput(legacy)
      if (!restoredInput)
        return
      const key = postDraftFingerprint(restoredInput)
      const restored: PostDraft = { input: restoredInput, key, requestId: clientRequestId() }
      // Persist first. A write failure leaves both the original and current input.
      uni.setStorageSync(scopeKey, restored)
      destination.apply(restored)
      legacyOpen.value = false
      uni.showToast({ title: '旧稿已恢复，请核对后手动发布', icon: 'none' })
    }
    catch {
      if (isViewCurrent(version, scope))
        legacyIssue.value = '恢复时读取或保存失败，原记录与当前输入保留，请重试。'
    }
  }

  return {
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
  }
}
