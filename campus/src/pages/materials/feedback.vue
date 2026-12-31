<script setup lang="ts">
import type { WorkshopActor } from '../../repositories/materials/workshop'
import type {
  CampusMaterial,
  MaterialFeedback,
} from '../../types/materials'
import {
  onHide,
  onLoad,
  onShow,
} from '@dcloudio/uni-app'
import {
  computed,
  reactive,
  ref,
  watch,
} from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import {
  materialsRepository,
} from '../../repositories/materials'
import {
  allMaterialPages,
} from '../../repositories/materials/load-all'
import { getWorkshopActor, isWorkshopMaterial, setWorkshopActor } from '../../repositories/materials/workshop'
import {
  useCommunityStore,
} from '../../stores/community'
import { unavailableMaterialTitles } from '../../utils/material-display'
import { reducedMotion } from '../../utils/motion'
import { materialTitle } from '../../utils/nearby'

const community = useCommunityStore()
const materialId = ref('')
const managed = ref(false)
const material = ref<CampusMaterial>()
const content = ref('')
const feedback = ref<MaterialFeedback[]>([])
const results = reactive<Record<string, string>>({})
const loading = ref(false)
const targetLoading = ref(false)
const busy = ref(false)
const error = ref('')
const message = ref('')
const targetMessage = ref('')
const workshopActor = computed(() => materialsRepository.workshop ? getWorkshopActor() : undefined)
const canManage = computed(() => workshopActor.value === 'maintainer' || (community.currentUser.role === 'admin' && materialsRepository.mode === 'cloud'))
const inboxAvailable = computed(() => materialsRepository.mode === 'cloud' || (!!materialsRepository.workshop && (!materialId.value || isWorkshopMaterial(materialId.value))))
const chooseStudent = computed(() => !managed.value && workshopActor.value === 'maintainer')
const visibleFeedback = computed(() => managed.value && !canManage.value ? [] : materialId.value && !managed.value ? feedback.value.filter(item => item.materialId === materialId.value) : feedback.value)
const pending = new Map<string, string>()
let refreshRevision = 0
let identityRevision = 0
let receiptsDuringRead: Map<string, MaterialFeedback> | undefined
const accessErrors = new Set(['FORBIDDEN', 'UNAUTHORIZED', 'ACCOUNT_REQUIRED', 'ACCOUNT_DELETING', 'DELETION_IN_PROGRESS'])

function withReceipt(rows: MaterialFeedback[], receipt: MaterialFeedback) {
  const existing = rows.find(item => item.id === receipt.id)
  if (!existing)
    return [receipt, ...rows]
  return existing.revision >= receipt.revision ? rows : rows.map(item => item.id === receipt.id ? receipt : item)
}

function publishReceipt(receipt: MaterialFeedback) {
  const previous = receiptsDuringRead?.get(receipt.id)
  if (!previous || previous.revision <= receipt.revision)
    receiptsDuringRead?.set(receipt.id, receipt)
  feedback.value = withReceipt(feedback.value, receipt)
  loading.value = false
  error.value = ''
}

function clearPrivateState() {
  ++identityRevision
  ++refreshRevision
  busy.value = false
  loading.value = false
  targetLoading.value = false
  material.value = undefined
  message.value = ''
  targetMessage.value = ''
  error.value = '账号状态已变化，请重新读取纠错记录。'
  content.value = ''
  feedback.value = []
  receiptsDuringRead = undefined
  pending.clear()
  for (const key of Object.keys(results))
    delete results[key]
}
watch([() => community.accountRevision, workshopActor], clearPrivateState, { flush: 'sync' })
watch(() => [community.currentUser.id, community.currentUser.role] as const, ([id, role], [oldId, oldRole]) => {
  if (community.loaded && (id !== oldId || (managed.value && oldRole === 'admin' && role !== 'admin')))
    clearPrivateState()
}, { flush: 'sync' })
function switchWorkshopActor(actor: WorkshopActor) {
  setWorkshopActor(actor)
  return refresh()
}
function requestId(key: string) {
  if (!pending.has(key))
    pending.set(key, `feedback_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`)
  return pending.get(key)!
}
onLoad((query) => {
  materialId.value = typeof query?.id === 'string' ? query.id : ''
  managed.value = query?.manage === '1'
})
onShow(() => {
  void refresh()
})
onHide(() => {
  ++refreshRevision
  receiptsDuringRead = undefined
  loading.value = false
  targetLoading.value = false
})
async function readTarget(id: string, revision: number, hasInbox: boolean) {
  targetLoading.value = true
  const availability = hasInbox ? '你仍可查看此前的反馈结果。' : '当前整理版本尚未连接共享纠错收件箱。'
  try {
    const target = await materialsRepository.get(id)
    if (revision !== refreshRevision)
      return
    if (target.state === 'published')
      material.value = target.material
    else
      targetMessage.value = `${unavailableMaterialTitles[target.state]}。${availability}`
  }
  catch (cause) {
    if (revision !== refreshRevision)
      return
    if (accessErrors.has((cause as { code?: string } | null)?.code ?? '')) {
      clearPrivateState()
      error.value = cause instanceof Error ? cause.message : '资料读取权限尚未确认。'
      return
    }
    targetMessage.value = `暂时无法核对对应资料。${availability}`
  }
  finally {
    if (revision === refreshRevision)
      targetLoading.value = false
  }
}
async function refresh() {
  const revision = ++refreshRevision
  const receipts = new Map<string, MaterialFeedback>()
  let targetRead: Promise<void> | undefined
  receiptsDuringRead = receipts
  loading.value = true
  targetLoading.value = false
  error.value = ''
  material.value = undefined
  targetMessage.value = ''
  try {
    if (!inboxAvailable.value) {
      feedback.value = []
      targetMessage.value = '当前整理版本尚未连接共享纠错收件箱。'
      if (materialId.value && !managed.value)
        targetRead = readTarget(materialId.value, revision, false)
      return
    }
    if (chooseStudent.value)
      return
    if (managed.value && !materialsRepository.workshop)
      await community.initialize()
    if (revision !== refreshRevision)
      return
    if (managed.value && !canManage.value) {
      feedback.value = []
      targetMessage.value = materialsRepository.workshop ? '' : '仅云端维护者可读取待处理反馈。'
      return
    }
    if (materialId.value && !managed.value)
      targetRead = readTarget(materialId.value, revision, true)
    const rows = await allMaterialPages(cursor => materialsRepository.listFeedback(managed.value, cursor), () => revision === refreshRevision)
    if (revision === refreshRevision) {
      // Retain receipts accepted while this snapshot was in flight, including
      // a new item the snapshot has not seen. Other absent rows stay absent.
      feedback.value = [...receipts.values()].reduce(withReceipt, rows)
    }
  }
  catch (cause) {
    if (revision === refreshRevision) {
      if (accessErrors.has((cause as { code?: string } | null)?.code ?? ''))
        clearPrivateState()
      error.value = cause instanceof Error ? cause.message : '私密反馈读取失败，状态尚未确认。'
    }
  }
  finally {
    if (revision === refreshRevision) {
      receiptsDuringRead = undefined
      loading.value = false
    }
    await targetRead
  }
}
async function submit() {
  if (!inboxAvailable.value || chooseStudent.value || busy.value || !material.value || !content.value.trim())
    return
  busy.value = true
  message.value = ''
  const submittedContent = content.value
  const identity = identityRevision
  const text = submittedContent.trim()
  const key = `${materialId.value}:${text}`
  try {
    const created = await materialsRepository.submitFeedback(materialId.value, text, requestId(key))
    if (identity !== identityRevision)
      return
    pending.delete(key)
    if (content.value === submittedContent)
      content.value = ''
    publishReceipt(created)
    message.value = materialsRepository.workshop ? '已提交本机演示纠错，可回到这里查看回复。' : '已私密提交给维护者，可回到这里查看回复。'
  }
  catch (cause) {
    if (identity === identityRevision)
      message.value = `${cause instanceof Error ? cause.message : '提交失败，尚未确认送达。'} 草稿已保留，可重新提交。`
  }
  finally {
    if (identity === identityRevision)
      busy.value = false
  }
}
async function resolve(item: MaterialFeedback) {
  if (busy.value || !canManage.value || !results[item.id]?.trim())
    return
  busy.value = true
  message.value = ''
  const result = results[item.id]!.trim()
  const identity = identityRevision
  const key = `resolve:${item.id}:${item.revision}:${result}`
  try {
    const updated = await materialsRepository.resolveFeedback(item.id, result, item.revision, requestId(key))
    if (identity !== identityRevision)
      return
    pending.delete(key)
    publishReceipt(updated)
    if (results[item.id]?.trim() === result)
      delete results[item.id]
    message.value = '处理回复已保存。'
  }
  catch (cause) {
    if (identity === identityRevision)
      message.value = `${cause instanceof Error ? cause.message : '处理结果保存失败。'} 已保留填写内容。`
  }
  finally {
    if (identity === identityRevision)
      busy.value = false
  }
}
function openMaterials() {
  uni.navigateTo({
    url: '/pages/search/index',
  })
}
function openMaintenance(id: string) {
  uni.navigateTo({
    url: `/pages/materials/manage?id=${encodeURIComponent(id)}`,
  })
}
function hasUnknownSubmitter(item: MaterialFeedback) {
  return materialsRepository.workshop && !('submittedBy' in item)
}
function time(value: number) {
  const date = new Date(value)
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}
</script>

<template>
  <view class="feedback-page">
    <CampusHeader :title="managed ? '处理资料纠错' : '私密资料纠错与结果'" :description="materialsRepository.workshop ? '本机角色演示，请使用虚构内容。' : '内容仅提交者与云端维护者可见，请勿填写个人敏感信息。'" />
    <view v-if="workshopActor && !managed && inboxAvailable" class="section actor-select">
      <text class="label">{{ chooseStudent ? '选择学生查看本人反馈' : '当前演示学生' }}</text>
      <button class="ny-link" :aria-pressed="workshopActor === 'student-a'" :disabled="workshopActor === 'student-a'" @click="switchWorkshopActor('student-a')">
        同学甲
      </button>
      <button class="ny-link" :aria-pressed="workshopActor === 'student-b'" :disabled="workshopActor === 'student-b'" @click="switchWorkshopActor('student-b')">
        同学乙
      </button>
    </view>
    <view v-if="workshopActor && managed && !canManage" class="section">
      <button class="ny-button" @click="switchWorkshopActor('maintainer')">
        以演示维护者身份查看纠错
      </button>
    </view>
    <view v-if="message" class="section" :class="{ 'ny-enter': !reducedMotion }">
      <text class="notice" role="status">{{ message }}</text>
    </view>
    <CampusState v-if="loading" title="正在读取私密反馈" tone="loading" />
    <CampusState v-else-if="error" title="请重新读取纠错记录" :description="error" tone="error">
      <button class="ny-button" @click="refresh">
        重新读取
      </button>
    </CampusState>
    <template v-else>
      <view v-if="targetLoading || targetMessage" class="section" :class="{ 'ny-await': targetLoading }">
        <text class="notice" role="status">{{ targetLoading ? '正在核对对应资料…' : targetMessage }}</text>
      </view>
      <view v-if="material && !managed && !inboxAvailable" class="section">
        <text class="title">对应资料：{{ materialTitle(material) }}</text>
        <text class="helper">当前无法发送；没有提交任何反馈或个人信息。</text>
      </view>
      <view v-if="material && !managed && inboxAvailable" class="section">
        <text class="title">对应资料：{{ materialTitle(material) }}</text>
        <text class="helper">反映具体变化及核对线索。维护者会核实后记录结果，可回到这里查看。</text>
        <textarea v-model="content" :maxlength="800" auto-height placeholder="哪里有变化？何时发现？有何可核对的来源？" />
        <button class="ny-button" :disabled="busy || !content.trim()" @click="submit">
          {{ busy ? '提交中…' : '私密提交给维护者' }}
        </button>
      </view>
      <view v-for="item in visibleFeedback" :key="item.id" class="section">
        <text class="title">{{ item.materialTitle }}</text><text class="helper">{{ time(item.createdAt) }} · {{ item.status === 'open' ? '等待维护者处理' : '已记录处理结果' }}</text>
        <text class="body">{{ item.content }}</text>
        <text v-if="managed && hasUnknownSubmitter(item)" class="helper">这条早期演示记录缺少提交人，回复仅在维护收件箱可见。</text>
        <button v-if="managed && canManage" class="ny-link" @click="openMaintenance(item.materialId)">
          核对并维护这条资料
        </button>
        <template v-if="item.status === 'resolved'">
          <text class="label">维护者的处理结果 · {{ time(item.resolvedAt!) }}</text><text class="body">{{ item.result }}</text>
        </template>
        <template v-else-if="managed && canManage">
          <text class="label">实际处理结果</text><textarea v-model="results[item.id]" :maxlength="800" placeholder="填写核实结论、已做的更正或暂未更正的原因" auto-height /><button class="ny-button-secondary" :disabled="busy || !results[item.id]?.trim()" @click="resolve(item)">
            保存处理回复
          </button>
        </template>
      </view>
      <CampusState v-if="inboxAvailable && !chooseStudent && !visibleFeedback.length && (!managed || canManage)" :title="managed ? '暂没有资料纠错' : '还没有提交过资料纠错'" />
      <view class="section">
        <button class="ny-button-secondary" @click="openMaterials">
          返回查校园资料
        </button>
      </view>
    </template>
  </view>
</template>

<style scoped>
.feedback-page { min-height: 100vh; padding-bottom: calc(28px + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.section { margin: 20rpx 0; padding: 28rpx 16px; background: var(--ny-surface); }
.actor-select { display: flex; align-items: center; flex-wrap: wrap; gap: 20rpx; }
.actor-select button { margin: 0; padding: 0 18rpx; }
.actor-select button[disabled] { background: var(--ny-surface-tint); color: var(--ny-purple); }
.title { display: block; font-size: 29rpx; font-weight: 600; line-height: 1.6; }
.helper, .notice, .body, .label { display: block; margin: 14rpx 0; color: var(--ny-ink-secondary); font-size: 25rpx; line-height: 1.8; overflow-wrap: anywhere; white-space: pre-wrap; }
.label { color: var(--ny-purple); font-weight: 600; }
textarea { background: var(--ny-paper); color: var(--ny-ink); box-sizing: border-box; width: 100%; min-height: 180rpx; margin: 20rpx 0; padding: 20rpx; border: 1rpx solid var(--ny-line); border-radius: 8rpx; font-size: 14px; line-height: 1.7; }
button::after { border: 0; }
</style>
