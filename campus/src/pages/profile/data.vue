<script setup lang="ts">
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, ref, watch } from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import { productFeedbackDemoEnabled } from '../../repositories/product-feedback-session'
import { useCommunityStore } from '../../stores/community'

const store = useCommunityStore()
const visible = ref(false)
const confirming = ref(false)
const cloud = computed(() => store.backendMode === 'cloud')
const title = computed(() => cloud.value ? '我的云端数据' : '我的本机社区数据')
const storageScope = computed(() => cloud.value
  ? '社区反馈归当前微信的社区账号。本机课表、个人日程、点赞收藏和草稿不会自动迁移到新设备。'
  : '本机社区身份不随学号切换。反馈、点赞收藏、草稿、本机课表和个人日程不会自动迁移到新设备。')
const feedbackScope = productFeedbackDemoEnabled ? '独立演示的意见反馈、截图和草稿会保留。' : '本人的意见反馈和截图也会删除。'
const status = computed(() => store.ownDataStatus?.status)
const processed = computed(() => store.ownDataStatus?.processed ?? 0)
let viewRevision = 0
watch([() => store.backendMode, () => store.backendEnvironment, () => store.currentUser.id, () => store.accountState], ([mode, environment, userId, state], [previousMode, previousEnvironment, previousUserId, previousState]) => {
  if (mode !== previousMode || environment !== previousEnvironment || (store.loaded && userId && userId !== previousUserId)
    || (state === 'active' && previousState !== 'active' && previousState !== 'unknown')) {
    viewRevision++
  }
}, { flush: 'sync' })

function pageScope() {
  const revision = viewRevision
  const mode = store.backendMode
  const environment = store.backendEnvironment
  return () => visible.value && revision === viewRevision
    && mode === store.backendMode && environment === store.backendEnvironment
}
function accountScope(expected: 'active' | 'absent') {
  const isPageCurrent = pageScope()
  const revision = store.accountRevision
  const userId = store.currentUser.id
  return () => isPageCurrent() && revision === store.accountRevision && userId === store.currentUser.id
    && status.value === expected && store.accountState === expected
}
function deletionScope(isPageCurrent: () => boolean) {
  // Starting deletion intentionally clears the local account identity and
  // advances its revision on each batch. Only that deleting state can continue.
  return () => isPageCurrent() && store.accountState === 'deleting'
    && status.value === 'deleting' && !store.currentUser.id
}

async function refresh() {
  const isPageCurrent = pageScope()
  try {
    const result = await store.refreshOwnDataStatus()
    if (!isPageCurrent())
      return
    if (result?.status === 'deleting')
      await store.continueOwnDataDeletion(false, deletionScope(isPageCurrent))
    else if (result?.status === 'active')
      await store.loadPendingContentDeletions()
  }
  catch { /* The page retains server progress and renders the retry action. */ }
}
onShow(() => {
  viewRevision++
  visible.value = true
  void refresh()
})
onHide(() => {
  viewRevision++
  visible.value = false
})
onUnload(() => {
  viewRevision++
  visible.value = false
})

async function removeOwnData() {
  const isAccountCurrent = accountScope('active')
  const isCurrent = () => isAccountCurrent() && !store.ownDataBusy && !store.submitting
  const isPageCurrent = pageScope()
  if (confirming.value || !isCurrent())
    return
  confirming.value = true
  try {
    const first = await uni.showModal({
      title: cloud.value ? '删除本人云端数据？' : '删除本机本人社区数据？',
      content: cloud.value
        ? `将永久删除你的社区账号、本人内容及关联副本、消息、举报和资料纠错记录。${feedbackScope}课表与校园资料保留。请先自行保存需要的内容。`
        : `只清理本机当前身份的社区内容、资料、相关消息、标记和草稿。${feedbackScope}不会向云端发出删除请求。课表、校园资料和他人无关数据保留。`,
      confirmText: '继续核对',
    })
    if (!first.confirm || !isCurrent())
      return
    const second = await uni.showModal({
      title: '最后确认，无法恢复',
      content: '确认后立即开始分批删除，不能取消或恢复。离开页面会在当前批次结束后暂停，再次打开可继续。删除完成后，社区只会在你明确同意时重新开通。',
      confirmText: '确认删除',
      confirmColor: '#ac3550',
    })
    if (second.confirm && isCurrent())
      await store.continueOwnDataDeletion(true, deletionScope(isPageCurrent))
  }
  catch { /* Store error remains visible; cancellation never sends a request. */ }
  finally { confirming.value = false }
}
async function activate() {
  const isAccountCurrent = accountScope('absent')
  const isCurrent = () => isAccountCurrent() && !store.ownDataBusy && !store.submitting
  const isPageCurrent = pageScope()
  if (confirming.value || !isCurrent())
    return
  confirming.value = true
  try {
    const result = await uni.showModal({
      title: cloud.value ? '开通云端社区？' : '重新开通本机社区？',
      content: cloud.value ? '同意后会建立新的社区账号，用于发布、评论、消息和私密纠错。资料由你自行填写；此前删除的数据不会恢复。仅查看课表、校历和校园资料无需开通。' : '将重新开启本机社区，数据仍仅保存在本机。此前删除的社区内容不会恢复。',
      confirmText: '同意开通',
    })
    if (result.confirm && isCurrent()) {
      await store.activateAccount()
      if (isPageCurrent())
        await store.loadPendingContentDeletions()
    }
  }
  catch { /* Store error remains visible. */ }
  finally { confirming.value = false }
}
function retryContentDeletion() {
  const isCurrent = accountScope('active')
  if (isCurrent() && !store.ownDataBusy && !store.submitting)
    void store.continueContentDeletions(isCurrent).catch(() => undefined)
}
function editProfile() {
  uni.navigateTo({ url: store.currentUser.profileSetupRequired ? '/pages/profile/edit?required=1' : '/pages/profile/edit?setup=1' })
}
</script>

<template>
  <view class="data-page">
    <CampusHeader :title="title" :description="storageScope" />
    <view class="data-body">
      <text class="scope-title">{{ cloud ? '本次删除的范围' : '仅影响本机' }}</text>
      <text v-if="cloud" class="scope-line">你的账号及自填资料、本人帖子与评论、编辑历史与关联副本、相关消息、举报、私密资料纠错及本人标识会分批清理。{{ feedbackScope }}本机能确认归属的社区草稿、点赞和收藏也会清理。</text>
      <text v-else class="scope-line">清理当前本机身份的社区资料、帖子、评论、相关消息、点赞收藏和可归属本人的草稿。{{ feedbackScope }}不会删除云端账号或云端内容。</text>
      <text class="scope-line">个人课表、学校课程模板、校园公开资料和他人无关内容保留。无法确认归属的旧版草稿不会自动清除。</text>
      <text class="scope-line">删除不可撤销。请先自行保存需要的内容；你另行导出的文件和复制的文本需自行处理。</text>
      <text v-if="cloud" class="scope-line">如你是管理员，管理权限也会移除，重新开通不会自动恢复。</text>

      <CampusState v-if="store.ownDataBusy" title="正在处理" :description="status === 'deleting' ? `正在清理${cloud ? '云端' : '本机'}数据，已检查 ${processed} 条。离开后可再次打开继续。` : '正在确认处理结果，请稍候。'" tone="loading" />
      <view v-if="store.ownDataError" class="error-note">
        <text>{{ store.ownDataError }}</text>
        <text v-if="status === 'absent'" class="scope-line">{{ cloud ? '云端已无账号；本机清理尚需重试。' : '请重试确认本机清理结果。' }}</text>
        <button class="ny-button-secondary" :disabled="store.ownDataBusy || confirming" @click="refresh">
          重新确认并继续
        </button>
      </view>
      <template v-if="!store.ownDataBusy">
        <view v-if="status === 'active'" class="actions">
          <text class="status-line">{{ cloud ? '云端社区已开通' : '本机社区身份可用' }}</text>
          <button v-if="store.loaded && (store.currentUser.profileSetupRequired || !store.currentUser.avatar || store.currentUser.usesDefaultNickname)" class="ny-button-secondary" @click="editProfile">
            完善头像和昵称
          </button>
          <view v-if="store.pendingContentDeletes.length" class="pending-content">
            <text>有 {{ store.pendingContentDeletes.length }} 项内容删除尚待清理相关副本。</text>
            <button class="ny-button-secondary" :disabled="confirming" @click="retryContentDeletion">
              继续清理已删除内容
            </button>
          </view>
          <button class="delete-button" :disabled="confirming || store.submitting" @click="removeOwnData">
            {{ confirming ? '请完成确认…' : cloud ? '删除本人云端数据' : '删除本人本机社区数据' }}
          </button>
        </view>
        <view v-else-if="status === 'deleting'" class="actions">
          <text class="status-line">删除已开始，已检查 {{ processed }} 条，尚未全部完成。</text>
          <button class="ny-button" :disabled="confirming" @click="refresh">
            继续删除
          </button>
        </view>
        <view v-else-if="status === 'absent' && !store.ownDataError" class="actions">
          <text class="status-line">{{ cloud ? '当前没有云端社区账号，已删除的数据不会恢复。' : '本人本机社区数据已清理。' }}</text>
          <text class="scope-line">课表、校历与公开校园资料仍可使用。需要社区时，由你明确同意后开通。</text>
          <button class="ny-button-secondary" :disabled="confirming" @click="activate">
            同意并开通社区
          </button>
        </view>
      </template>
    </view>
  </view>
</template>

<style scoped>
.data-page { min-height: 100vh; background: var(--ny-paper); color: var(--ny-ink); }
.data-body { padding: 18px var(--ny-page-gutter) calc(48rpx + env(safe-area-inset-bottom)); }
.scope-title { display: block; font-size: 30rpx; font-weight: 650; }
.scope-line { display: block; margin: 18rpx 0; color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.7; }
.actions, .error-note { margin-top: 30rpx; padding-top: 28rpx; border-top: 1rpx solid var(--ny-line); }
.status-line { display: block; margin-bottom: 24rpx; font-size: 27rpx; }
.error-note { color: var(--ny-danger); font-size: 25rpx; }
.delete-button { min-height: 46px; width: 100%; margin: 18px 0 0; border: 1rpx solid var(--ny-danger); background: var(--ny-surface); color: var(--ny-danger); font-size: 14px; }
.pending-content { padding: 24rpx 0; color: var(--ny-ink-secondary); font-size: 25rpx; }
.pending-content button { margin-top: 18rpx; }
</style>
