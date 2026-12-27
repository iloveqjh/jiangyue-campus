<script setup lang="ts">
import type { CommunityPost, TaskAction, TaskApplication, TaskContact, TaskMutationInput, TaskStatus } from '../../../types/community'
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import CampusState from '../../../components/CampusState.vue'
import { useCommunityStore } from '../../../stores/community'
import { useTasksStore } from '../../../stores/tasks'
import { createCopyAction } from '../../../utils/clipboard'
import { formatCommunityTime } from '../../../utils/community'
import CommunitySubscription from './CommunitySubscription.vue'
import ContactShareSheet from './ContactShareSheet.vue'

const props = defineProps<{ post: CommunityPost, copyBlocked?: boolean }>()
const community = useCommunityStore()
const tasks = useTasksStore()
const state = computed(() => tasks.getDetail(props.post.id))
const detail = computed(() => state.value.detail)
const owner = computed(() => props.post.authorId === community.currentUser.id)
const myApplication = computed(() => detail.value?.applications.find(item => item.applicant.id === community.currentUser.id))
const selected = computed(() => detail.value?.applications.find(item => item.id === detail.value?.selectedApplicationId))
const selectedMe = computed(() => !!selected.value && selected.value.applicant.id === community.currentUser.id)
const pendingApplications = computed(() => detail.value?.applications.filter(item => item.status === 'pending') ?? [])
const active = ref(true)
const canContact = computed(() => active.value && community.accountState === 'active' && !community.ownDataBusy
  && !state.value.error && !!detail.value && !!selected.value && (owner.value || selectedMe.value)
  && ['in_progress', 'awaiting_completion', 'completed'].includes(detail.value.status))
const mayShare = computed(() => canContact.value && detail.value?.status !== 'completed')
const partnerName = computed(() => owner.value ? selected.value?.applicant.nickname || '接任务的同学' : community.getUser(props.post.authorId).nickname)
const applicationOpen = ref(false)
const applicationNote = ref('')
const contactOpen = ref(false)
let viewRevision = 0
let applicationRevision = 0
let contactRevision = 0
watch([applicationOpen, applicationNote], () => applicationRevision++, { flush: 'sync' })
watch(contactOpen, () => contactRevision++, { flush: 'sync' })
const copy = createCopyAction()
const labels: Record<TaskStatus, string> = {
  open: '等待同学接下',
  confirming: '等待接任务的同学确认',
  in_progress: '任务进行中',
  awaiting_completion: '等待发布者确认完成',
  completed: '任务已完成',
  cancelled: '任务已取消',
}
const explanations: Record<TaskStatus, string> = {
  open: '先申请，再由发布者选择；双方确认后交换联系方式。',
  confirming: '被选中的同学确认仍可接下后，才能分享联系方式。',
  in_progress: '双方可以主动分享联系方式，约定交接和酬谢。',
  awaiting_completion: '协助者已提交完成提醒，请发布者核对实际情况。',
  completed: '此状态仅表示任务完成，不代表已经付款。',
  cancelled: '已停止接受申请；需要帮助时，可重新开放。',
}

function refresh() {
  const current = state.value
  if (current.loading)
    return
  const revision = ++viewRevision
  contactOpen.value = false
  tasks.clearPrivate(props.post.id)
  current.loading = true
  current.error = ''
  if (current.submitting) {
    // Returning during a write needs a fresh read, never the previous view's receipt.
    watch(() => current.submitting, () => {
      if (active.value && revision === viewRevision && state.value === current)
        void readTask(revision)
    }, { once: true })
    return
  }
  return readTask(revision)
}
async function readTask(revision: number) {
  try {
    const post = await community.loadPost(props.post.id)
    if (!active.value || revision !== viewRevision)
      return
    if (!post)
      throw new Error('原任务已不可查看。')
    await tasks.loadTask(props.post.id)
  }
  catch (error) {
    if (active.value && revision === viewRevision) {
      tasks.clearPrivate(props.post.id)
      state.value.error = error instanceof Error ? error.message : '任务状态读取失败，请重试。'
    }
  }
  finally {
    if (active.value && revision === viewRevision)
      state.value.loading = false
  }
}
function leave() {
  active.value = false
  viewRevision++
  contactOpen.value = false
  applicationOpen.value = false
  applicationNote.value = ''
  tasks.clearPrivate(props.post.id)
}
onMounted(refresh)
onShow(() => {
  active.value = true
  void refresh()
})
onHide(leave)
onUnload(leave)
onBeforeUnmount(leave)
watch(() => detail.value?.selectedApplicationId, () => contactOpen.value = false)
watch([() => community.accountRevision, () => community.currentUser.id, () => community.accountState], () => {
  viewRevision++
  contactOpen.value = false
}, { flush: 'sync' })

function confirm(title: string, content: string, buttons?: { confirmText: string, cancelText: string }) {
  return new Promise<boolean>((resolve) => {
    uni.showModal({ title, content, ...buttons, success: result => resolve(result.confirm), fail: () => resolve(false) })
  })
}
function actionScope() {
  const postId = props.post.id
  const postRevision = props.post.editRevision ?? 0
  const revision = viewRevision
  const stateRevision = state.value.revision
  const taskRevision = detail.value?.revision
  const identity = `${community.accountRevision}:${community.currentUser.id}:${community.accountState}`
  const isSessionCurrent = () => active.value && revision === viewRevision && props.post.id === postId
    && identity === `${community.accountRevision}:${community.currentUser.id}:${community.accountState}`
    && community.accountState === 'active' && !community.ownDataBusy
  return {
    postId,
    postRevision,
    isSessionCurrent,
    isCurrent: () => isSessionCurrent()
      && (props.post.editRevision ?? 0) === postRevision && state.value.revision === stateRevision
      && detail.value?.revision === taskRevision && taskRevision !== undefined,
  }
}
async function perform(action: TaskAction, fields: Pick<TaskMutationInput, 'applicationId' | 'note' | 'kind' | 'value'> = {}, scope = actionScope()) {
  if (state.value.submitting || !scope.isCurrent())
    return false
  try {
    await tasks.act(scope.postId, action, { ...fields, expectedPostRevision: scope.postRevision }, scope.isCurrent)
    if (!scope.isSessionCurrent())
      return false
    uni.showToast({ title: action === 'share_contact' ? '已定向分享联系方式' : '任务状态已更新', icon: 'none' })
    return true
  }
  catch (error) {
    if (scope.isSessionCurrent())
      uni.showToast({ title: error instanceof Error ? error.message : '操作失败，请重新加载任务。', icon: 'none' })
    return false
  }
}
async function apply() {
  const scope = actionScope()
  const note = applicationNote.value
  const revision = applicationRevision
  if (await perform('apply', { note }, scope) && scope.isSessionCurrent()
    && applicationRevision === revision && applicationNote.value === note) {
    applicationOpen.value = false
    applicationNote.value = ''
  }
}
async function select(application: TaskApplication) {
  const scope = actionScope()
  if (await confirm(`邀请${application.applicant.nickname}接下`, '对方确认后任务才会开始，联系方式仍需各自主动分享。'))
    await perform('select', { applicationId: application.id }, scope)
}
async function accept() {
  const scope = actionScope()
  const terms = [props.post.reward ? `酬谢：${props.post.reward}` : '酬谢：尚未约定', props.post.deadline ? `截止：${props.post.deadline}` : '截止：尚未约定'].join('；')
  if (await confirm('确认现在可以接下', `${terms}。请确认已阅读任务正文，重要条件如有疑问可先在评论中询问。`))
    await perform('accept', {}, scope)
}
async function finish() {
  const scope = actionScope()
  if (await confirm('确认任务已完成', '请先核对实际交接情况。确认完成不会标记已付款，酬谢仍由双方自行约定。'))
    await perform('complete', {}, scope)
}
async function end(action: 'cancel' | 'release' | 'decline' | 'withdraw') {
  const scope = actionScope()
  const text = {
    cancel: ['取消这项任务', selected.value
      ? '会通知已选同学，双方不能再查看联系方式。已复制的内容无法收回。'
      : '取消后不再接受申请。重新开放后，同学需要重新申请。'],
    release: [owner.value ? '重新寻找协助' : '退出这项协助', '将通知当前合作对象，任务重新开放。后续合作需要重新确认和分享联系方式。'],
    decline: ['暂时无法接下', '将通知发布者，任务重新开放。'],
    withdraw: ['撤回申请', '撤回后不会再被选中，需要时可以重新申请。'],
  } as const
  const buttons = action === 'cancel' ? { cancelText: '保留任务', confirmText: '确认取消' } : undefined
  if (await confirm(text[action][0], text[action][1], buttons))
    await perform(action, {}, scope)
}
async function share(contact: { kind: 'wechat' | 'phone', value: string }) {
  const scope = actionScope()
  const revision = contactRevision
  if (await perform('share_contact', contact, scope) && scope.isSessionCurrent() && contactRevision === revision)
    contactOpen.value = false
}
function copyContact(id: string) {
  const previous = detail.value?.contacts.find(item => item.id === id)
  if (props.copyBlocked || !canContact.value || state.value.loading || state.value.submitting || !previous?.value.trim())
    return
  const partner = detail.value?.selectedApplicationId
  let revision = viewRevision
  let verified: number | undefined
  const postId = props.post.id
  return copy(async () => {
    const request = refresh()
    revision = viewRevision
    await request
    if (!canContact.value || detail.value?.selectedApplicationId !== partner)
      return
    const contact = detail.value?.contacts.find(item => item.id === id)
    verified = state.value.revision
    return contact?.value === previous.value ? contact.value : undefined
  }, () => active.value && viewRevision === revision && props.post.id === postId && !props.copyBlocked
    && community.accountState === 'active' && !community.ownDataBusy && !state.value.submitting
    && (verified === undefined || (state.value.revision === verified && canContact.value)))
}
async function revoke(contact: TaskContact) {
  const scope = actionScope()
  if (await confirm('撤回这项联系方式', '对方将无法继续在这里查看；已被复制或截图的内容无法收回。'))
    await perform('revoke_contact', { kind: contact.kind }, scope)
}
function goMyTasks() {
  uni.navigateTo({ url: '/pages/community/my-tasks' })
}
</script>

<template>
  <view class="task-panel">
    <CommunitySubscription :post-id="post.id" event-kind="task_update" :refresh-key="detail?.revision" />
    <view class="task-heading">
      <text class="eyebrow">同学互助 / 任务进展</text>
      <button class="ny-link" :disabled="state.loading || state.submitting" @click="refresh">
        刷新
      </button>
    </view>
    <CampusState v-if="state.loading" tone="loading" title="正在核对任务状态" />
    <CampusState v-else-if="state.error || !detail" tone="error" title="任务信息暂时无法读取" :description="state.error">
      <button class="ny-button-secondary" @click="refresh">
        重新读取
      </button>
    </CampusState>
    <template v-else>
      <text class="task-status">{{ labels[detail.status] }}</text>
      <text class="task-explanation">{{ explanations[detail.status] }}</text>
      <text v-if="owner && selected" class="partner">当前邀请：{{ selected.applicant.nickname }}</text>
      <text v-else-if="selectedMe" class="partner">发布者：{{ partnerName }}</text>

      <template v-if="!owner && detail.status === 'open'">
        <template v-if="myApplication?.status === 'pending'">
          <text class="application-state">你已申请，正在等发布者选择。联系方式尚未分享。</text>
          <button class="ny-button-secondary" :disabled="state.submitting" @click="end('withdraw')">
            撤回申请
          </button>
        </template>
        <template v-else>
          <button v-if="!applicationOpen" class="ny-button" :disabled="state.submitting" @click="applicationOpen = true">
            我想接
          </button>
          <view v-else class="application-form">
            <text class="subheading">给发布者的一句话 · 仅对方可见</text>
            <textarea v-model="applicationNote" class="application-input" :maxlength="200" :disabled="state.submitting" placeholder="例如：我六点顺路，可以帮取。请勿在此填写联系方式。" aria-label="申请说明，最多200字" />
            <text class="small-note">申请后还需要双方确认，暂不会占用任务。</text>
            <view class="actions">
              <button class="ny-button-secondary" :disabled="state.submitting" @click="applicationOpen = false; applicationNote = ''">
                取消
              </button>
              <button class="ny-button" :disabled="state.submitting" @click="apply">
                提交申请
              </button>
            </view>
          </view>
        </template>
      </template>

      <template v-if="owner && detail.status === 'open'">
        <text class="subheading">申请的同学 · 名单仅你可见</text>
        <text v-if="!pendingApplications.length" class="small-note">还没有同学申请，可以先在评论里解答任务问题。</text>
        <view v-for="application in pendingApplications" :key="application.id" class="applicant-row">
          <view class="applicant-copy">
            <text class="applicant-name">{{ application.applicant.nickname }}</text>
            <text class="applicant-note">{{ application.note || '愿意按当前说明提供帮助' }}</text>
            <text class="small-note">{{ formatCommunityTime(application.createdAt) }}</text>
          </view>
          <button class="ny-button-secondary select-button" :disabled="state.submitting" @click="select(application)">
            邀请接下
          </button>
        </view>
      </template>

      <view v-if="detail.status === 'confirming' && selectedMe" class="actions">
        <button class="ny-button-secondary" :disabled="state.submitting" @click="end('decline')">
          现在接不了
        </button>
        <button class="ny-button" :disabled="state.submitting" @click="accept">
          确认接下
        </button>
      </view>
      <text v-if="!owner && !selectedMe && myApplication?.status === 'pending' && detail.status !== 'open'" class="small-note">发布者已选择其他同学，你的申请仅自己和发布者可见，可随时撤回。</text>

      <view v-if="canContact" class="contact-area">
        <text class="subheading">联系与交接 · 仅你和{{ partnerName }}可见</text>
        <text v-if="!detail.contacts.length" class="small-note">还没有分享联系方式。双方各自决定提供微信号或手机号，无需都填。</text>
        <view v-for="contact in detail.contacts" :key="contact.id" class="contact-row">
          <view class="contact-copy">
            <text class="small-note">{{ contact.ownerUserId === community.currentUser.id ? '我分享的' : '对方分享的' }}{{ contact.kind === 'wechat' ? '微信号' : '手机号' }}</text>
            <text class="contact-value">{{ contact.value }}</text>
          </view>
          <button v-if="contact.value.trim()" class="ny-link" :aria-label="contact.kind === 'wechat' ? '复制微信号' : '复制手机号'" :disabled="state.submitting || copyBlocked" @click="copyContact(contact.id)">
            复制
          </button>
          <button v-if="contact.ownerUserId === community.currentUser.id" class="ny-link" :disabled="state.submitting" @click="revoke(contact)">
            撤回
          </button>
        </view>
        <button v-if="mayShare" class="ny-button-secondary" :disabled="state.submitting" @click="contactOpen = true">
          分享我的联系方式
        </button>
        <text class="small-note">复制后，联系方式会留在系统剪贴板。请在微信中约定交接、酬谢及代垫费用；平台不提供支付或担保。</text>
      </view>

      <button v-if="selectedMe && detail.status === 'in_progress'" class="ny-button" :disabled="state.submitting" @click="perform('request_completion')">
        我已完成，请对方确认
      </button>
      <button v-if="owner && detail.status === 'awaiting_completion'" class="ny-button" :disabled="state.submitting" @click="finish">
        核对并确认完成
      </button>
      <view class="task-footer">
        <button v-if="owner && ['open', 'confirming', 'in_progress', 'awaiting_completion'].includes(detail.status)" class="ny-link" :disabled="state.submitting" @click="end('cancel')">
          取消任务
        </button>
        <button v-if="selectedMe && ['in_progress', 'awaiting_completion'].includes(detail.status)" class="ny-link" :disabled="state.submitting" @click="end('release')">
          无法继续，退出协助
        </button>
        <button v-if="owner && ['confirming', 'in_progress', 'awaiting_completion'].includes(detail.status)" class="ny-link" :disabled="state.submitting" @click="end('release')">
          重新寻找协助
        </button>
        <button v-if="!owner && !selectedMe && myApplication?.status === 'pending' && detail.status !== 'open'" class="ny-link" :disabled="state.submitting" @click="end('withdraw')">
          撤回我的申请
        </button>
        <button v-if="owner && ['completed', 'cancelled'].includes(detail.status)" class="ny-link" :disabled="state.submitting" @click="perform('reopen')">
          重新开放，寻找新的协助
        </button>
        <button class="ny-link" @click="goMyTasks">
          我的任务
        </button>
      </view>
      <text v-if="state.submitting" class="small-note" role="status">正在提交，请稍候…</text>
    </template>
    <ContactShareSheet v-model="contactOpen" :recipient-name="partnerName" :disabled="state.submitting" @share="share" />
  </view>
</template>

<style scoped>
.task-panel { margin-top: 18rpx; padding: 18rpx 36rpx 28rpx; border-top: 1rpx solid var(--ny-line); border-bottom: 1rpx solid var(--ny-line); background: var(--ny-surface); color: var(--ny-ink); }
.task-heading { display: flex; align-items: center; justify-content: space-between; }
.eyebrow { color: var(--ny-purple); font-size: 23rpx; }
.task-heading button { margin: 0; }
.task-status { display: block; margin: 8rpx 0 14rpx; font-size: 34rpx; font-weight: 650; }
.task-explanation { display: block; margin-bottom: 22rpx; color: var(--ny-ink-secondary); font-size: 25rpx; line-height: 1.7; }
.partner, .application-state { display: block; margin: 16rpx 0; color: var(--ny-purple); font-size: 25rpx; line-height: 1.7; }
.subheading { display: block; margin: 22rpx 0 18rpx; font-size: 26rpx; font-weight: 600; line-height: 1.7; }
.small-note { display: block; margin: 12rpx 0; color: var(--ny-ink-tertiary); font-size: 23rpx; line-height: 1.7; }
.application-input { box-sizing: border-box; width: 100%; min-height: 180rpx; padding: 22rpx; border: 1rpx solid var(--ny-line); border-radius: 10rpx; background: var(--ny-paper); font-size: 26rpx; line-height: 1.7; }
.actions { display: flex; gap: 18rpx; margin: 20rpx 0; }
.actions button { flex: 1; margin: 0; }
.applicant-row { display: flex; align-items: center; gap: 22rpx; padding: 20rpx 0; border-top: 1rpx solid var(--ny-line); }
.applicant-copy { flex: 1; min-width: 0; }
.applicant-name { display: block; font-size: 27rpx; font-weight: 600; }
.applicant-note { display: block; margin-top: 8rpx; font-size: 25rpx; line-height: 1.7; overflow-wrap: anywhere; white-space: pre-wrap; }
.select-button { flex-shrink: 0; margin: 0; padding: 0 18rpx; font-size: 24rpx; }
.contact-area { margin: 24rpx 0; padding-top: 4rpx; border-top: 1rpx solid var(--ny-line); }
.contact-row { display: flex; align-items: center; gap: 12rpx; padding: 16rpx 0; border-top: 1rpx solid var(--ny-line); }
.contact-copy { flex: 1; min-width: 0; }
.contact-value { display: block; margin: 10rpx 0; color: var(--ny-purple); font-size: 30rpx; overflow-wrap: anywhere; }
.contact-row button { flex-shrink: 0; margin: 0; font-size: 23rpx; }
.task-footer { display: flex; align-items: center; flex-wrap: wrap; gap: 8rpx 24rpx; margin-top: 18rpx; }
.task-footer button { margin: 0; padding: 0; font-size: 24rpx; }
</style>
