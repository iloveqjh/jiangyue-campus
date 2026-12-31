<script setup lang="ts">
import type { FeedbackActor, FeedbackCategory, FeedbackMaintainer, FeedbackStatus, FeedbackUpdate, ProductFeedback, ProductFeedbackDraft, ProductFeedbackSummary } from '../../types/product-feedback'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, ref, watch } from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import { appVersionStamp } from '../../data/app-version'
import { clientRequestId } from '../../repositories/community/contract'
import { PendingRequest } from '../../repositories/community/pending-request'
import { getProductFeedbackDemoActor, productFeedbackDemoEnabled, setProductFeedbackDemoActor } from '../../repositories/product-feedback-session'
import { useCommunityStore } from '../../stores/community'
import { reducedMotion } from '../../utils/motion'
import FeedbackPictures from './FeedbackPictures.vue'
import { createProductFeedbackRepository } from './repository'

type Tab = 'new' | 'mine' | 'queue'
const categories: Record<FeedbackCategory, string> = { suggestion: '功能建议', bug: '使用故障', other: '其他' }
const statuses: Record<FeedbackStatus, string> = { pending: '待处理', processing: '处理中', replied: '已回复', closed: '已办结' }
const categoriesInOrder = Object.keys(categories) as FeedbackCategory[]
const statusesInOrder = Object.keys(statuses) as FeedbackStatus[]
const managerStates = ['processing', 'replied', 'closed'] as const
const demoRoles = { 'student-a': '同学甲', 'student-b': '同学乙', 'maintainer': '维护者' } as const
const community = useCommunityStore()
const repository = createProductFeedbackRepository(() => community.currentUser)
const localOnly = repository.mode === 'local' && !productFeedbackDemoEnabled
const actor = ref<FeedbackActor>({ id: '', isMaintainer: false })
watch(repository.actor, (next) => {
  actor.value = next
}, { immediate: true, flush: 'sync' })
const verifyRole = ref(false)
const canManage = computed(() => actor.value.isMaintainer && !verifyRole.value)
const demoActor = computed(getProductFeedbackDemoActor)
const tab = ref<Tab>('new')
const detailId = ref('')
const detail = ref<ProductFeedback>()
const detailVerified = ref(false)
const ready = ref(false)
const loading = ref(false)
const busy = ref(false)
const submitLabel = computed(() => {
  if (busy.value)
    return localOnly ? '保存中…' : '提交中…'
  if (localOnly)
    return detailId.value ? '保存补充到本机' : '保存到本机'
  return detailId.value ? '提交补充' : '提交反馈'
})

function statusLabel(status: FeedbackStatus) {
  return localOnly && status === 'pending' ? '仅存本机' : statuses[status]
}

const error = ref('')
const notice = ref('')
const draftError = ref('')
const rows = ref<ProductFeedbackSummary[]>([])
const nextCursor = ref('')
const filter = ref<FeedbackStatus>()
const maintainers = ref<FeedbackMaintainer[]>([])
const otherMaintainers = computed(() => maintainers.value.filter(person => person.id !== actor.value.id))
const reply = ref('')
const nextStatus = ref<typeof managerStates[number]>('replied')
const sourcePage = ref('pages/feedback/index')
const draft = ref<ProductFeedbackDraft>(blankDraft())
const pictures = ref<{ submission: () => Promise<string[]>, committed: () => void }>()
const editorRevision = ref(0)
const mediaScope = computed(() => JSON.stringify([community.backendEnvironment, actor.value.id, community.accountRevision, detailId.value || tab.value, editorRevision.value]))
const freeSlots = computed(() => detail.value ? 3 - detail.value.mediaAssetIds.length - detail.value.entries.reduce((n, item) => n + item.mediaAssetIds.length, 0) : 3)
const pending = new PendingRequest(clientRequestId)
let pendingReply: FeedbackUpdate | undefined
let generation = 0
let readRevision = 0
let visible = false
let draftTarget: string | undefined
let storedDraftRequestId: string | undefined

function syncLocalOwner() {
  // Other windows can change local storage without updating this Pinia session.
  if (!localOnly)
    return true
  const next = repository.actor()
  if (next.id === actor.value.id)
    return true
  const wasReady = ready.value
  actor.value = next
  if (wasReady && next.id)
    notice.value = '本机账号已切换，请重新核对反馈内容。'
  return false
}
function blankDraft(): ProductFeedbackDraft {
  return { category: 'suggestion', content: '', contact: '', mediaAssetIds: [], sourcePage: sourcePage.value, appVersion: appVersionStamp.split(':').pop()!, clientRequestId: clientRequestId() }
}
function problem(cause: unknown) {
  return cause instanceof Error ? cause.message : '暂时无法连接，请稍后再试。'
}
function timestamp(time: number) {
  const date = new Date(time)
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
function sourceLabel(path: string) {
  const labels: Record<string, string> = { 'pages/profile': '我的', 'pages/messages': '我的消息', 'pages/feedback/index': '意见反馈', 'pages/index': '首页' }
  return labels[path.replace(/^\//, '')] || path
}
function openDirectory() {
  uni.navigateTo({ url: '/pages/search/index?browse=1' })
}
function openCampus() {
  uni.switchTab({ url: '/pages/campus' })
}
function restoreDraft(target?: string) {
  draftTarget = target
  storedDraftRequestId = undefined
  draftError.value = ''
  draft.value = blankDraft()
  try {
    const saved = repository.readDraft(target)
    storedDraftRequestId = saved?.clientRequestId
    if (saved)
      draft.value = saved
  }
  catch (cause) {
    draftError.value = `未能读取本机草稿。${problem(cause)}`
  }
}
function persistDraft() {
  try {
    repository.saveDraft(draft.value, draftTarget)
    storedDraftRequestId = draft.value.clientRequestId
    draftError.value = ''
  }
  catch (cause) {
    draftError.value = `草稿仅保留在本页。${problem(cause)}`
  }
}
function editDraft(change: Partial<ProductFeedbackDraft>) {
  if (!ready.value || !syncLocalOwner())
    return
  if (Object.entries(change).every(([key, value]) => JSON.stringify(draft.value[key as keyof ProductFeedbackDraft]) === JSON.stringify(value)))
    return
  draft.value = { ...draft.value, ...change, expectedRevision: undefined, clientRequestId: clientRequestId() }
  persistDraft()
}
function resetView() {
  ++readRevision
  ++editorRevision.value
  detail.value = undefined
  detailVerified.value = false
  rows.value = []
  nextCursor.value = ''
  maintainers.value = []
  loading.value = false
  notice.value = ''
  error.value = ''
  reply.value = ''
  nextStatus.value = 'replied'
  draftTarget = undefined
  storedDraftRequestId = undefined
  draftError.value = ''
  draft.value = blankDraft()
  pending.abandon()
  pendingReply = undefined
}
async function confirmRole() {
  const version = generation
  verifyRole.value = true
  try {
    await community.refreshCurrentUser()
    if (generation === version)
      verifyRole.value = false
  }
  catch (cause) {
    if (generation === version)
      error.value = problem(cause)
  }
}
async function showFailure(cause: unknown) {
  const code = (cause as { code?: string } | null)?.code
  const denied = code === 'FORBIDDEN' || code === 'NOT_FOUND'
  if (denied && (detailId.value || tab.value === 'queue'))
    resetView()
  notice.value = ''
  error.value = problem(cause)
  // A reassigned ticket also returns FORBIDDEN. Only the account can confirm role loss.
  if (code === 'FORBIDDEN' && repository.mode === 'cloud' && actor.value.isMaintainer)
    await confirmRole()
}
// Reopening a ticket remounts all galleries. A missing file must not cause
// a reload loop or suppress an access change reported by a different image.
const checkedImages = new Set<string>()
async function loadCurrent(more = false, afterImageError = false) {
  if (!visible || !ready.value || (more && (!nextCursor.value || loading.value)))
    return
  const version = ++readRevision
  error.value = ''
  loading.value = true
  try {
    if (detailId.value) {
      detailVerified.value = false
      const item = await repository.get(detailId.value)
      if (version === readRevision) {
        detail.value = item
        if (!afterImageError)
          checkedImages.clear()
        detailVerified.value = true
        if (!item.assignedToMe && item.status !== 'closed' && draftTarget !== item.id)
          restoreDraft(item.id)
      }
    }
    else if (tab.value !== 'new') {
      const cursor = more ? nextCursor.value : undefined
      const page = tab.value === 'mine' ? await repository.listMine(cursor) : await repository.listQueue(filter.value, cursor)
      if (version !== readRevision)
        return
      rows.value = more ? [...rows.value, ...page.items] : page.items
      nextCursor.value = page.hasMore ? page.cursor || '' : ''
      if (tab.value === 'queue' && !more) {
        const all: FeedbackMaintainer[] = []
        let after: string | undefined
        do {
          const page = await repository.listMaintainers(after)
          if (version !== readRevision)
            return
          all.push(...page.items)
          after = page.hasMore ? page.cursor : undefined
        } while (after)
        maintainers.value = all
      }
    }
  }
  catch (cause) {
    if (version === readRevision) {
      if (detailId.value)
        detail.value = undefined
      await showFailure(cause)
    }
  }
  finally {
    if (version === readRevision)
      loading.value = false
  }
}
function recheckPictureAccess(id: string, assetId: string, manual = false) {
  if (!manual && checkedImages.has(assetId))
    return
  if (!visible || !ready.value || !detailVerified.value || id !== detailId.value)
    return
  checkedImages.add(assetId)
  detailVerified.value = false
  notice.value = ''
  if (!busy.value)
    return loadCurrent(false, true)
}
function go(next: Tab, id = '') {
  if (busy.value || !ready.value || !syncLocalOwner())
    return
  resetView()
  tab.value = next
  detailId.value = id
  if (!id && next === 'new')
    restoreDraft()
  return loadCurrent()
}
function setFilter(status?: FeedbackStatus) {
  filter.value = status
  return go('queue')
}
async function activate() {
  const version = generation
  try {
    await community.initialize()
    if (generation === version && visible && verifyRole.value)
      await confirmRole()
    if (generation !== version || !visible || verifyRole.value)
      return
    if (community.accountState !== 'active' || !actor.value.id)
      throw new Error('请前往「我的」确认账号后重试。')
    if (!ready.value) {
      ready.value = true
      if (actor.value.isMaintainer)
        tab.value = 'queue'
      if (!detailId.value && tab.value === 'new')
        restoreDraft()
    }
    if (!busy.value)
      await loadCurrent()
  }
  catch (cause) {
    if (generation === version && visible)
      error.value = problem(cause)
  }
}
watch([() => actor.value.id, () => actor.value.isMaintainer, () => community.accountRevision, () => community.accountState], ([id, manager, revision, state], [previousId, wasManager, previousRevision]) => {
  if (!ready.value)
    return
  generation++
  verifyRole.value = false
  ready.value = false
  busy.value = false
  resetView()
  detailId.value = ''
  const lostRole = wasManager && !manager && id === previousId && revision === previousRevision && state === 'active'
  tab.value = lostRole ? 'mine' : 'new'
  if (lostRole)
    notice.value = '处理权限已变更，已返回我的反馈。'
  filter.value = undefined
  if (visible)
    void Promise.resolve().then(activate)
}, { flush: 'sync' })
onLoad((query) => {
  const stack = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  const route = stack[stack.length - 2]?.route ?? ''
  if (/^pages\/[\w-]+(?:\/[\w-]+)*$/.test(route))
    sourcePage.value = route
  if (typeof query?.id === 'string' && query.id) {
    tab.value = 'mine'
    detailId.value = query.id
  }
})
onShow(() => {
  syncLocalOwner()
  visible = true
  return activate()
})
onHide(() => {
  visible = false
  detailVerified.value = false
  ++readRevision
  loading.value = false
})
onUnload(() => {
  visible = false
  ++readRevision
  ++generation
})
async function write(operation: (current: () => boolean) => Promise<void>) {
  if (busy.value || !ready.value || (detailId.value && !detailVerified.value) || !syncLocalOwner())
    return
  const version = generation
  const current = () => generation === version && syncLocalOwner()
  busy.value = true
  ++readRevision
  loading.value = false
  error.value = ''
  notice.value = ''
  try {
    await operation(current)
  }
  catch (cause) {
    if (current())
      await showFailure(cause)
  }
  finally {
    if (current()) {
      busy.value = false
      if (visible && detailId.value && !detailVerified.value && !error.value)
        void loadCurrent()
    }
  }
}
function sendDraft() {
  if (!draft.value.content.trim())
    return
  return write(async (current) => {
    const detailReadRevision = readRevision
    const item = detail.value
    const editor = pictures.value
    const ids = editor ? await editor.submission() : draft.value.mediaAssetIds
    if (!current())
      return
    editDraft({ mediaAssetIds: ids })
    if (item && draft.value.expectedRevision === undefined) {
      draft.value = { ...draft.value, expectedRevision: item.revision }
      persistDraft()
    }
    const input = { ...draft.value, content: draft.value.content.trim(), contact: draft.value.contact.trim() }
    // A full device may still hold an earlier edit. Never clear a newer draft from another window.
    const cleanupRequestId = storedDraftRequestId ?? input.clientRequestId
    let saved: ProductFeedback
    try {
      saved = item
        ? await repository.append({ feedbackId: item.id, expectedRevision: input.expectedRevision!, clientRequestId: input.clientRequestId, content: input.content, mediaAssetIds: ids })
        : await repository.submit(input)
    }
    catch (cause) {
      if (item && current() && (cause as { code?: string } | null)?.code === 'CONFLICT') {
        draft.value = { ...draft.value, expectedRevision: undefined, clientRequestId: clientRequestId() }
        persistDraft()
        await loadCurrent()
        throw new Error('处理记录已变化，请核对最新记录后重新提交补充。')
      }
      throw cause
    }
    if (!current())
      return
    let cleanup = ''
    try {
      repository.clearDraft(draftTarget, cleanupRequestId)
      editor?.committed()
    }
    catch (cause) { cleanup = `本机草稿未能清理。${problem(cause)}` }
    const canShowReceipt = visible && detailReadRevision === readRevision
    resetView()
    tab.value = 'mine'
    detailId.value = saved.id
    detail.value = saved
    detailVerified.value = canShowReceipt
    restoreDraft(saved.id)
    if (canShowReceipt)
      uni.pageScrollTo?.({ scrollTop: 0, duration: 0 })
    notice.value = (localOnly ? '已保存在本机。当前未连接共享收件箱。' : item ? '补充说明已收到。' : '已收到你的意见反馈。') + cleanup
  })
}
function assign(item: ProductFeedbackSummary, assigneeUserId: string) {
  return write(async (current) => {
    const key = JSON.stringify(['assign', item.id, item.revision, assigneeUserId])
    const request = pending.requestId(key)
    const assigned = await repository.assign({ feedbackId: item.id, assigneeUserId, expectedRevision: item.revision, clientRequestId: request })
    if (!current())
      return
    pending.succeeded(key, request)
    if (assigned.assignedToMe) {
      resetView()
      detailId.value = item.id
    }
    await loadCurrent()
    if (current() && !error.value)
      notice.value = assigned.assignedToMe ? '已由你负责。' : '已分配负责人。'
  })
}
function chooseAssignee(item: ProductFeedbackSummary, value: number | string) {
  const choice = otherMaintainers.value[Number(value)]
  if (choice)
    return assign(item, choice.id)
}
function canSaveReply() {
  return !!reply.value.trim() || (nextStatus.value !== 'replied' && detail.value?.status !== nextStatus.value)
}
function saveReply() {
  const item = detail.value
  if (!item?.assignedToMe || !canSaveReply())
    return
  return write(async (current) => {
    const content = reply.value.trim()
    const status = nextStatus.value
    // A reread after a lost receipt may already contain the saved reply.
    // Replay the exact request until the server confirms it or reports a conflict.
    if (!pendingReply || pendingReply.feedbackId !== item.id || pendingReply.status !== status || pendingReply.content !== content)
      pendingReply = { feedbackId: item.id, status, content, expectedRevision: item.revision, clientRequestId: clientRequestId() }
    try {
      const updated = await repository.update(pendingReply)
      if (current()) {
        pendingReply = undefined
        detail.value = updated
        reply.value = ''
        notice.value = '处理结果已保存。'
      }
    }
    catch (cause) {
      if (current() && (cause as { code?: string } | null)?.code === 'CONFLICT')
        pendingReply = undefined
      throw cause
    }
  })
}
</script>

<template>
  <view class="feedback-page" :class="{ 'feedback-motion': !reducedMotion }">
    <CampusHeader v-if="detailId" title="反馈详情" />
    <view v-if="productFeedbackDemoEnabled" class="role-switch">
      <text>本机体验身份</text>
      <button v-for="(label, key) in demoRoles" :key="key" :aria-pressed="demoActor === key" class="choice" :class="{ selected: demoActor === key }" @tap="setProductFeedbackDemoActor(key)">
        {{ label }}
      </button>
    </view>
    <view v-if="ready" class="tabs resource-tabs" :class="{ 'thirds': canManage, 'mine': tab === 'mine', 'queue': canManage && tab === 'queue', 'tab-motion': !reducedMotion }">
      <button class="tab" :aria-pressed="tab === 'new'" :class="{ selected: tab === 'new' }" :disabled="busy" @tap="go('new')">
        写反馈
      </button>
      <button class="tab" :aria-pressed="tab === 'mine'" :class="{ selected: tab === 'mine' }" :disabled="busy" @tap="go('mine')">
        我的反馈
      </button>
      <button v-if="canManage" class="tab" :aria-pressed="tab === 'queue'" :class="{ selected: tab === 'queue' }" :disabled="busy" @tap="go('queue')">
        处理队列
      </button>
    </view>
    <view v-if="notice" class="notice" :class="{ 'ny-enter': !reducedMotion }" role="status">
      {{ notice }}
    </view>
    <view v-if="error" class="error" role="alert">
      <text>{{ error }}</text>
      <button class="ny-link" :disabled="busy || loading" @tap="activate">
        重新读取
      </button>
    </view>
    <CampusState v-if="(!ready && !error) || (loading && (detailId ? !detailVerified : !rows.length))" tone="loading" title="正在读取反馈" />
    <template v-if="ready">
      <view v-if="detailId && detail && detailVerified" class="panel">
        <view class="line">
          <text class="title">{{ categories[detail.category] }}</text><text class="status">{{ statusLabel(detail.status) }}</text>
        </view>
        <text class="meta">{{ timestamp(detail.createdAt) }} {{ localOnly ? '保存' : '提交' }}</text>
        <text class="body-text">{{ detail.content }}</text>
        <FeedbackPictures v-if="detail.mediaAssetIds.length" :repository="repository" :scope-key="mediaScope" :feedback-id="detail.id" :asset-ids="detail.mediaAssetIds" readonly @access-denied="recheckPictureAccess" />
        <text class="meta">发起页面 · {{ sourceLabel(detail.sourcePage) }} · 版本 {{ detail.appVersion }}</text>
        <text v-if="detail.contact" class="meta">联系方式 · {{ detail.contact }}</text>
        <view v-if="detail.entries.length" class="section">
          <text class="title">处理记录</text>
          <view v-for="(entry, index) in detail.entries" :key="index" class="entry">
            <view class="line">
              <text class="label">{{ entry.author === 'student' ? '学生补充' : '维护者' }} · {{ statusLabel(entry.status) }}</text>
              <text class="meta">{{ timestamp(entry.createdAt) }}</text>
            </view>
            <text v-if="entry.content" class="body-text">{{ entry.content }}</text>
            <FeedbackPictures v-if="entry.mediaAssetIds.length" :repository="repository" :scope-key="mediaScope" :feedback-id="detail.id" :asset-ids="entry.mediaAssetIds" readonly @access-denied="recheckPictureAccess" />
          </view>
        </view>
        <view v-if="detail.assignedToMe && canManage && detail.status !== 'closed'" class="section">
          <text class="title">处理反馈</text>
          <view class="choices">
            <button v-for="state in managerStates" :key="state" class="choice" :class="{ selected: nextStatus === state }" :disabled="busy" @tap="nextStatus = state">
              {{ statuses[state] }}
            </button>
          </view>
          <textarea v-model="reply" class="ny-field" :disabled="busy" aria-label="处理回复" placeholder="填写给学生的处理回复" :maxlength="500" />
          <button class="ny-button" :disabled="busy || !canSaveReply()" @tap="saveReply">
            {{ busy ? '保存中…' : '保存处理结果' }}
          </button>
        </view>
      </view>
      <view v-if="(!detailId && tab === 'new') || (detail && !detail.assignedToMe && detail.status !== 'closed')" v-show="!detailId || detailVerified" class="panel">
        <template v-if="!detailId">
          <text class="title">反馈类型</text>
          <view class="choices">
            <button v-for="key in categoriesInOrder" :key="key" class="choice" :aria-pressed="draft.category === key" :class="{ selected: draft.category === key }" :disabled="busy" @tap="editDraft({ category: key })">
              {{ categories[key] }}
            </button>
          </view>
        </template>
        <text class="title">{{ detailId ? '追加说明' : '反馈内容' }}</text>
        <text v-if="localOnly" class="meta">仅保存在本机，维护者收不到。请勿填写真实联系方式。</text>
        <textarea class="ny-field" :value="draft.content" :disabled="busy" :aria-label="detailId ? '追加说明' : '反馈内容'" :placeholder="detailId ? '补充情况或提供线索' : '遇到了什么问题，或希望如何改进？'" :maxlength="500" @input="editDraft({ content: $event.detail.value })" />
        <text class="label">截图（选填）</text>
        <FeedbackPictures v-if="freeSlots > 0" :key="mediaScope" ref="pictures" :repository="repository" :scope-key="mediaScope" :asset-ids="draft.mediaAssetIds" :max-images="freeSlots" :disabled="busy" @change="editDraft({ mediaAssetIds: $event })" />
        <text v-else class="meta">这条反馈已有 3 张截图。</text>
        <template v-if="!detailId">
          <text class="label">联系方式（选填）</text>
          <input class="ny-field" :value="draft.contact" :disabled="busy" aria-label="联系方式" :placeholder="localOnly ? '演示可留空' : '电话、微信或邮箱，任选一种'" :maxlength="120" @input="editDraft({ contact: $event.detail.value })">
          <text class="meta">随单附上 · {{ sourceLabel(draft.sourcePage) }} · 版本 {{ draft.appVersion }}</text>
          <text v-if="!localOnly" class="meta">仅你和负责处理的维护者可查看内容与截图。</text>
        </template>
        <text v-if="draftError" class="draft-error" role="alert">{{ draftError }}</text>
        <button class="ny-button" :disabled="busy || !draft.content.trim()" @tap="sendDraft">
          {{ submitLabel }}
        </button>
      </view>
      <view v-if="!detailId && (tab === 'mine' || (tab === 'queue' && canManage))" class="panel">
        <view v-if="tab === 'queue'" class="choices">
          <button class="choice" :class="{ selected: !filter }" :disabled="busy" @tap="setFilter()">
            全部
          </button>
          <button v-for="state in statusesInOrder" :key="state" class="choice" :class="{ selected: filter === state }" :disabled="busy" @tap="setFilter(state)">
            {{ statuses[state] }}
          </button>
        </view>
        <CampusState v-if="!loading && !rows.length && !error" :title="tab === 'mine' ? (localOnly ? '还没有保存的反馈' : '还没有提交过反馈') : '当前没有待查看的反馈'" />
        <view v-for="item in rows" :key="item.id" class="entry">
          <view class="line">
            <text class="label">{{ categories[item.category] }}</text><text class="status">{{ statusLabel(item.status) }}</text>
          </view>
          <text class="meta">{{ timestamp(item.createdAt) }} · 编号 {{ item.id }}</text>
          <text v-if="tab === 'queue' && item.contactMasked" class="meta">联系方式 · {{ item.contactMasked }}</text>
          <view class="choices">
            <button v-if="tab === 'mine' || item.assignedToMe" class="ny-link" :disabled="busy" @tap="go(tab, item.id)">
              查看详情
            </button>
            <template v-if="tab === 'queue' && item.status !== 'closed'">
              <button v-if="!item.assigneeUserId" class="ny-link" :disabled="busy" @tap="assign(item, actor.id)">
                认领并查看
              </button>
              <text v-else class="meta">{{ item.assignedToMe ? '由我负责' : '已有负责人' }}</text>
              <picker v-if="otherMaintainers.length && (!item.assigneeUserId || item.assignedToMe)" :range="otherMaintainers" range-key="name" :disabled="busy" @change="chooseAssignee(item, $event.detail.value)">
                <view class="ny-link" role="button">
                  {{ item.assignedToMe ? '转派负责人' : '分配负责人' }}
                </view>
              </picker>
            </template>
          </view>
        </view>
        <button v-if="nextCursor" class="ny-button-secondary" :disabled="busy || loading" @tap="loadCurrent(true)">
          {{ loading ? '加载中…' : '加载更多' }}
        </button>
      </view>
      <view v-if="!detailId && tab === 'new'" class="other-links">
        <button class="ny-link" @tap="openDirectory">
          到资料详情纠错
        </button>
        <button class="ny-link" @tap="openCampus">
          到校园墙举报原帖
        </button>
      </view>
    </template>
  </view>
</template>

<style scoped src="../../styles/resource-tabs.css"></style>

<style scoped>
.feedback-page { min-height: 100vh; padding-bottom: calc(36rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.choices, .role-switch, .other-links, .line { display: flex; align-items: center; flex-wrap: wrap; gap: 12rpx; }
.tab, .choice { display: flex; align-items: center; justify-content: center; margin: 0; min-height: 44px; padding: 6px 10px; background: transparent; color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.4; }
.tab { flex: 1 1 0; min-width: 0; padding: 6px 2px; overflow-wrap: anywhere; border-bottom: 4rpx solid transparent; border-radius: 0; font-weight: 650; }
.tab.selected { color: var(--ny-purple); }
.choice { border: 1rpx solid var(--ny-line); border-radius: 12rpx; }
.choice.selected, .status { background: var(--ny-surface-tint); color: var(--ny-purple); }
.feedback-motion .choice { transition: background-color var(--ny-motion-fast) var(--ny-motion-out); }
.choice.selected { border-color: var(--ny-purple); }
.panel, .role-switch, .notice, .error { margin: 14px var(--ny-page-gutter) 0; padding: 14px; background: var(--ny-surface); border: 1rpx solid var(--ny-line); border-radius: var(--ny-radius-lg); }
.panel, .section, .entry { display: flex; flex-direction: column; gap: 16rpx; }
.section, .entry { border-top: 1rpx solid var(--ny-line); padding-top: 22rpx; }
.role-switch { margin-bottom: 18rpx; padding: 12rpx 16rpx; color: var(--ny-ink-secondary); font-size: 23rpx; }
.choices .choice { flex: 1 0 auto; }
.line { justify-content: space-between; }
.title, .label { color: var(--ny-ink); font-size: 16px; font-weight: 650; }
.label { font-size: 14px; }
.status { padding: 5rpx 14rpx; border-radius: 12rpx; font-size: 23rpx; }
.meta, .draft-error { color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.body-text { color: var(--ny-ink); font-size: 29rpx; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
textarea.ny-field { height: 124px; }
.notice, .error { font-size: 26rpx; line-height: 1.6; }
.notice { color: var(--ny-success); }
.error, .draft-error { color: var(--ny-danger); }
.other-links { justify-content: space-evenly; margin: 12px; }
.other-links button { padding: 0 4px; margin: 0; }
</style>
