<script setup lang="ts">
import type {
  CampusMaterial,
} from '../../types/materials'
import type { MaterialReadState } from '../../utils/material-display'
import {
  onHide,
  onLoad,
  onShareAppMessage,
  onShareTimeline,
  onShow,
  onUnload,
} from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import {
  computed,
  ref,
} from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
// #ifndef JY_MP_LOCAL
import MaterialDiscussion from '../../components/MaterialDiscussion.vue'
// #endif
import {
  AFFAIR_CATEGORIES,
  AFFAIR_TIME_STATUS_LABELS,
  AFFAIR_VERIFICATION_LABELS,
} from '../../data/student-affairs'
import { materialDiscussionsAvailable } from '../../repositories/materials/discussions'
import { useFollowedAffairs } from '../../stores/followed-affairs'
import {
  useMaterialsStore,
} from '../../stores/materials'
import { createMaterialCopy } from '../../utils/material-copy'
import { materialPeriodLabel, materialReadNotice, tickMaterialClock } from '../../utils/material-display'
import { reducedMotion } from '../../utils/motion'
import {
  shareQuery,
} from '../../utils/share'
import {
  affairDeadlineHint,
  affairTimeStatus,
  formatAffairDate,
} from '../../utils/student-affairs'

const follows = useFollowedAffairs()
const followMessage = ref('')
const affairId = ref('')
const now = ref(new Date())
const materials = useMaterialsStore()
const material = ref<CampusMaterial>()
const state = ref<MaterialReadState>('loading')
const fromSearch = ref(false)
const fromDirectory = ref(false)
const periodLabel = computed(() => materialPeriodLabel(material.value))
const loadMessage = ref('')
const affair = computed(() => material.value?.kind === 'affair' ? material.value.content : undefined)
const checkedMaterials = ref<number[]>([])
let loadRequest = 0
let visible = false
const copy = createMaterialCopy(() => state.value === 'published' ? affair.value : undefined, refresh, () => loadRequest, () => visible)
let checklistVersion: string | undefined
const checklistNotice = ref('')
const originalOpen = ref(false)
async function refresh() {
  const token = ++loadRequest
  material.value = undefined
  state.value = 'loading'
  loadMessage.value = ''
  try {
    if (!affairId.value) {
      state.value = 'not-found'
      return
    }
    await materials.detail(affairId.value, (result) => {
      if (token !== loadRequest)
        return
      state.value = result.state
      if (result.state !== 'published') {
        checkedMaterials.value = []
        checklistVersion = undefined
      }
      if (result.state === 'published') {
        if (result.material.kind !== 'affair') {
          state.value = 'not-found'
          checkedMaterials.value = []
          checklistVersion = undefined
          return
        }
        const version = JSON.stringify([result.material.id, result.material.revision, result.material.content])
        if (checklistVersion !== undefined && checklistVersion !== version) {
          checkedMaterials.value = []
          checklistNotice.value = '资料清单已更新，已清空原勾选，请按当前版本重新核对。'
        }
        checklistVersion = version
        material.value = result.material
        try {
          follows.acknowledge(result.material)
        }
        catch (cause) {
          followMessage.value = cause instanceof Error ? cause.message : '未能标记已读。'
        }
      }
    })
  }
  catch (error) {
    if (token !== loadRequest)
      return
    state.value = 'error'
    loadMessage.value = error instanceof Error ? error.message : '资料读取失败'
    uni.getNetworkType({
      success: (network) => {
        if (token === loadRequest && network.networkType === 'none')
          state.value = 'offline'
      },
    })
  }
}
const readNotice = computed(() => materialReadNotice(state.value, loadMessage.value))
onShareAppMessage(() => ({
  title: affair.value ? affair.value.title : '学生事务',
  path: affair.value ? `/pages/student-affairs/detail?id=${encodeURIComponent(affairId.value)}` : '/pages/search/index',
}))
// 学生事务为公开办理资料，适合朋友圈：朋友圈只能带 query，落地仍回到本页。
onShareTimeline(() => ({
  title: affair.value ? affair.value.title : '学生事务',
  query: shareQuery({ id: affairId.value }),
}))
async function toggleFollow() {
  if (material.value?.kind !== 'affair')
    return
  try {
    await follows.toggle(material.value)
    followMessage.value = follows.entries.some(row => row.id === affairId.value) ? '已加入本机近期，修订可在消息中查看。' : '已移出近期。'
  }
  catch (cause) {
    followMessage.value = cause instanceof Error ? cause.message : '未能保存。'
  }
}
function feedback() {
  uni.navigateTo({
    url: `/pages/materials/feedback?id=${encodeURIComponent(affairId.value)}`,
  })
}
const category = computed(() => AFFAIR_CATEGORIES.find(item => item.value === affair.value?.category)?.label ?? '')
// #ifdef MP-WEIXIN
const previewing = ref(false)
const documentMessage = ref('')
const documentUrl = ref('')
async function previewOriginal() {
  if (previewing.value)
    return
  previewing.value = true
  documentMessage.value = ''
  const confirmation = refresh()
  const token = loadRequest
  try {
    await confirmation
    const url = affair.value?.sourceUrl || ''
    if (!visible || token !== loadRequest || !/^https:\/\/.+\.pdf(?:[?#].*)?$/i.test(url))
      return
    documentUrl.value = url
    const file = await uni.downloadFile({ url })
    if (!visible || token !== loadRequest)
      return
    if (file.statusCode === 404 || file.statusCode === 410) {
      documentMessage.value = '来源链接已失效，可私密反映资料变化。'
      return
    }
    if (file.statusCode !== 200 || !file.tempFilePath)
      throw new Error('文件不可读')
    await uni.openDocument({ filePath: file.tempFilePath, fileType: 'pdf' })
  }
  catch {
    if (visible && token === loadRequest)
      documentMessage.value = '暂时无法预览，可复制原文链接查看。'
  }
  finally {
    previewing.value = false
  }
}
// #endif
const timeStatus = computed(() => affair.value ? affairTimeStatus(affair.value, now.value) : 'unknown')
const headerDescription = computed(() => timeStatus.value === 'ended' ? '本次安排已截止，仅供查阅。' : affair.value?.summary)
let clock: ReturnType<typeof setInterval> | undefined

onLoad((query) => {
  affairId.value = typeof query?.id === 'string' ? query.id : ''
  checkedMaterials.value = []
  checklistVersion = undefined
  checklistNotice.value = ''
})
onShow(() => {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  const previous = pages[pages.length - 2]?.route
  fromSearch.value = previous === 'pages/assistant/query' || previous === 'pages/search/index'
  fromDirectory.value = previous === 'pages/student-affairs/index'
  visible = true
  void refresh()
  now.value = new Date()
  if (clock)
    clearInterval(clock)
  clock = setInterval(() => {
    tickMaterialClock(now, new Date(), () => void refresh())
  }, 60000)
})
function leave() {
  visible = false
  ++loadRequest
  if (clock)
    clearInterval(clock)
  clock = undefined
}
onHide(leave)
onUnload(leave)

function copyField(field: 'location' | 'contact' | 'sourceUrl') {
  return copy(affair => affair[field])
}

function toggleMaterial(index: number) {
  checkedMaterials.value = checkedMaterials.value.includes(index)
    ? checkedMaterials.value.filter(item => item !== index)
    : [...checkedMaterials.value, index]
}

function showSource() {
  uni.pageScrollTo({ selector: '#affair-source', duration: 200 })
}

function openDirectory() {
  if (fromSearch.value || fromDirectory.value) {
    uni.navigateBack()
    return
  }
  uni.redirectTo({
    url: '/pages/student-affairs/index',
  })
}
</script>

<template>
  <view class="detail-page">
    <template v-if="affair">
      <CampusHeader :title="affair.title" :eyebrow="category" :description="headerDescription" />
      <view class="status-line">
        <text class="verification">{{ AFFAIR_VERIFICATION_LABELS[affair.verificationStatus] }}</text>
        <text v-if="affair.versionLabel || affair.academicYear || affair.term">{{ [affair.academicYear, affair.term, affair.versionLabel].filter(Boolean).join(' · ') }}</text>
        <button class="source-link" @click="showSource">
          查看来源
        </button>
      </view>
      <view v-if="affair.verificationStatus !== 'verified'" class="notice">
        <text class="notice-title">{{ affair.verificationStatus === 'demo' ? '这是一条演示事务' : '办理前，请先核实信息' }}</text>
        <text class="notice-body">{{ affair.verificationStatus === 'demo' ? '日期随演示变化，材料与流程均为结构示例，不代表学校真实政策或申报安排。' : '此条目的条件、时间和受理安排尚待核实，请以学校正式通知为准。' }}</text>
      </view>

      <view v-if="affair.deadline" class="follow-controls">
        <button class="ny-button-secondary" hover-class="ny-pressed" :aria-pressed="follows.entries.some(row => row.id === affairId)" @click="toggleFollow">
          {{ follows.entries.some(row => row.id === affairId) ? '移出近期' : '加入近期' }}
        </button>
        <text v-if="followMessage" class="source-body" role="status">{{ followMessage }}</text>
      </view>
      <view class="essentials">
        <view class="section-heading">
          <text class="section-title">先看时间与对象</text>
          <text class="time-status" :class="{ muted: timeStatus === 'ended' || timeStatus === 'unknown' }">{{ AFFAIR_TIME_STATUS_LABELS[timeStatus] }}</text>
        </view>
        <view v-if="formatAffairDate(affair.startAt)" class="fact-row">
          <text class="fact-label">开始时间</text><text class="fact-value">{{ formatAffairDate(affair.startAt) }}</text>
        </view>
        <view v-if="formatAffairDate(affair.deadline)" class="fact-row">
          <text class="fact-label">截止时间</text>
          <view class="fact-content">
            <text class="fact-value">{{ formatAffairDate(affair.deadline) }}</text>
            <text v-if="affair.verificationStatus === 'verified' && affairDeadlineHint(affair, now)" class="deadline-hint">{{ affairDeadlineHint(affair, now) }}</text>
          </view>
        </view>
        <text v-if="affair.periodText" class="body">{{ affair.periodText }}</text>
        <text v-if="timeStatus === 'unknown'" class="pending-copy">时间信息尚不完整，暂不能判断是否可办理。</text>
        <text v-else-if="timeStatus === 'long-term'" class="pending-copy">长期办理事项，实际受理时间仍以相关部门通知为准。</text>
        <view class="fact-row applicant-row">
          <text class="fact-label">适用对象</text><text class="fact-value">{{ affair.applicableTo || '尚未补充，请查阅正式通知' }}</text>
        </view>
        <view v-if="affair.requirements?.length" class="requirements">
          <text class="subheading">申请条件</text>
          <view v-for="(item, index) in affair.requirements" :key="index" class="requirement-row">
            <text class="bullet">·</text><text>{{ item }}</text>
          </view>
        </view>
        <view v-if="affair.benefit || affair.amount" class="benefit">
          <text class="subheading">奖励与金额</text>
          <text v-if="affair.benefit" class="body">{{ affair.benefit }}</text>
          <text v-if="affair.amount" class="body">{{ affair.amount }}</text>
        </view>
      </view>

      <view class="section materials-section">
        <text v-if="checklistNotice" class="pending-copy">{{ checklistNotice }}</text>
        <view class="section-heading">
          <text class="section-title">准备材料</text>
          <text v-if="affair.materials?.length" class="section-meta">{{ checkedMaterials.length }} / {{ affair.materials.length }} 已核对</text>
        </view>
        <template v-if="affair.materials?.length">
          <text class="section-description">点击逐项核对。勾选仅在本次页面停留期间保留，不代表材料已提交。</text>
          <button v-for="(item, index) in affair.materials" :key="index" class="material-row" :class="{ checked: checkedMaterials.includes(index) }" :aria-label="`${item}，${checkedMaterials.includes(index) ? '已核对，点击取消' : '未核对，点击标记'}`" @click="toggleMaterial(index)">
            <view class="material-check">
              <WdIcon v-if="checkedMaterials.includes(index)" name="check" size="24rpx" />
            </view>
            <text>{{ item }}</text>
          </button>
          <text v-if="checkedMaterials.length === affair.materials.length" class="check-complete">清单已核对完毕。提交前，再确认正式通知中的材料要求。</text>
        </template>
        <text v-else class="body pending-copy">暂未收录材料清单，请按正式通知准备。</text>
      </view>

      <view class="section">
        <text class="section-title">按步骤办理</text>
        <view v-if="affair.process?.length" class="timeline">
          <view v-for="(item, index) in affair.process" :key="index" class="step">
            <view class="step-track">
              <text class="step-number">{{ String(index + 1).padStart(2, '0') }}</text><view v-if="index < affair.process.length - 1" class="step-line" />
            </view>
            <text class="step-body">{{ item }}</text>
          </view>
        </view>
        <text v-else class="body pending-copy">办理流程尚待补充，请通过正式通知确认受理渠道。</text>
      </view>

      <view class="section">
        <text class="section-title">受理与联系</text>
        <view class="fact-row">
          <text class="fact-label">办理地点</text>
          <view class="fact-content">
            <text class="fact-value" :class="{ selectable: affair.location }" :user-select="!!affair.location">{{ affair.location || '尚未补充，请查阅正式通知' }}</text>
            <button v-if="affair.location?.trim()" class="source-link" @click="copyField('location')">
              复制地点
            </button>
          </view>
        </view>
        <view class="fact-row">
          <text class="fact-label">联系方式</text>
          <view class="fact-content">
            <text class="fact-value" :class="{ selectable: affair.contact }" :user-select="!!affair.contact">{{ affair.contact || '尚未补充，请查阅正式通知' }}</text>
            <button v-if="affair.contact?.trim()" class="source-link" @click="copyField('contact')">
              复制联系方式
            </button>
          </view>
        </view>
        <view v-if="affair.notes" class="notes">
          <text class="subheading">办理前留意</text><text class="body">{{ affair.notes }}</text>
        </view>
      </view>
      <view id="affair-source" class="source-section">
        <text v-if="material && material.revision > 1" class="source-body">资料已修订 · 第 {{ material.revision }} 版</text>
        <text class="source-title">信息来源与核验</text>
        <text v-if="periodLabel" class="source-body">{{ periodLabel }}</text>
        <text v-if="affair.publisher" class="source-body">发布单位 · {{ affair.publisher }}</text>
        <text class="source-body">{{ affair.source || '尚未收录可核验的信息来源' }}</text>
        <text v-if="affair.verifiedAt" class="source-body">核验时间：{{ formatAffairDate(affair.verifiedAt) || affair.verifiedAt }}</text>
        <text class="source-body">平台核实不代表学校官方认证。正式申请条件与受理安排，以学校及相关部门通知为准。</text>
        <template v-if="affair.originalText">
          <button class="source-link" :aria-expanded="originalOpen" @click="originalOpen = !originalOpen">
            {{ originalOpen ? '收起原文' : '阅读通知原文' }}
          </button>
          <text v-if="originalOpen" class="source-body original-text" :class="{ 'ny-enter': !reducedMotion }" user-select>{{ affair.originalText }}</text>
        </template>
        <template v-if="affair.sourceUrl?.trim()">
          <text class="source-body selectable" user-select>{{ affair.sourceUrl }}</text>
          <!-- #ifdef MP-WEIXIN -->
          <button v-if="affair.sourceUrl.toLowerCase().split(/[?#]/)[0]?.endsWith('.pdf')" class="source-link" :disabled="previewing" @click="previewOriginal">
            {{ previewing ? '正在打开…' : '查看 PDF 原文' }}
          </button>
          <text v-if="documentMessage && documentUrl === affair.sourceUrl" class="source-body" role="status">{{ documentMessage }}</text>
          <!-- #endif -->
          <button class="source-link" @click="copyField('sourceUrl')">
            复制来源链接 <WdIcon name="arrow-right" size="24rpx" />
          </button>
        </template>
      </view>
      <!-- #ifndef JY_MP_LOCAL -->
      <MaterialDiscussion v-if="materialDiscussionsAvailable" :key="affairId" :material-id="affairId" />
      <!-- #endif -->
      <view class="directory-action">
        <button class="ny-button-secondary" open-type="share">
          分享当前资料
        </button>
        <button class="ny-button-secondary" @click="feedback">
          私密反映资料变化
        </button>
        <button class="ny-button-secondary" @click="openDirectory">
          {{ fromSearch ? '返回查询' : fromDirectory ? '返回事务目录' : '浏览其他学生事务' }}
        </button>
      </view>
    </template>
    <template v-else>
      <CampusHeader title="学生事务" />
      <CampusState :title="readNotice.title" :description="readNotice.description" :tone="state === 'loading' ? 'loading' : state === 'error' || state === 'offline' ? 'error' : 'empty'">
        <button v-if="state === 'error' || state === 'offline'" class="ny-button-secondary" @click="refresh">
          重新读取
        </button>
        <button class="ny-button" @click="openDirectory">
          {{ fromSearch ? '返回查询' : '返回事务目录' }}
        </button>
      </CampusState>
    </template>
  </view>
</template>

<style scoped>
.original-text { white-space: pre-wrap; }
.follow-controls { padding: 12rpx 16px; }
.selectable { overflow-wrap: anywhere; user-select: text; }
.detail-page { min-height: 100vh; padding-bottom: calc(56rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
button::after { border: 0; }
.status-line { display: flex; align-items: center; flex-wrap: wrap; gap: 16rpx; padding: 12px 16px; color: var(--ny-ink-tertiary); font-size: 13px; }
.verification { padding: 6rpx 14rpx; border: 1rpx solid var(--ny-line); border-radius: 6rpx; color: var(--ny-ink-secondary); }
.notice { margin: 0 16px 28rpx; padding: 24rpx; border-left: 4rpx solid var(--ny-magenta); border-radius: 0 12rpx 12rpx 0; background: var(--ny-surface-tint); }
.notice-title { display: block; font-size: 26rpx; font-weight: 600; }
.notice-body { display: block; margin-top: 8rpx; color: var(--ny-ink-secondary); font-size: 24rpx; line-height: 1.75; }
.essentials, .section { padding: 30rpx 16px; background: var(--ny-surface); }
.section { margin-top: 20rpx; }
.section-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 12rpx 20rpx; }
.section-title { display: block; font-size: 16px; font-weight: 650; }
.section-meta { color: var(--ny-ink-tertiary); font-size: 13px; }
.time-status { color: var(--ny-purple); font-size: 24rpx; font-weight: 600; }
.time-status.muted { color: var(--ny-ink-tertiary); }
.fact-row { display: flex; align-items: baseline; gap: 28rpx; padding-top: 24rpx; font-size: 28rpx; line-height: 1.7; }
.fact-label { flex: 0 0 128rpx; color: var(--ny-ink-secondary); font-size: 26rpx; }
.fact-value, .fact-content { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.deadline-hint { display: block; margin-top: 8rpx; color: var(--ny-magenta); font-size: 24rpx; font-weight: 600; }
.applicant-row { margin-top: 24rpx; border-top: 1rpx solid var(--ny-line); }
.requirements, .benefit, .notes { margin-top: 28rpx; }
.subheading { display: block; color: var(--ny-ink-secondary); font-size: 25rpx; font-weight: 600; }
.requirement-row { display: flex; align-items: baseline; gap: 14rpx; margin-top: 12rpx; color: var(--ny-ink-secondary); font-size: 15px; line-height: 1.8; }
.bullet { flex-shrink: 0; color: var(--ny-purple); font-weight: 700; }
.body { display: block; margin-top: 16rpx; color: var(--ny-ink-secondary); font-size: 15px; line-height: 1.8; overflow-wrap: anywhere; }
.pending-copy { display: block; margin-top: 18rpx; color: var(--ny-ink-tertiary); font-size: 25rpx; line-height: 1.75; }
.section-description { display: block; margin: 14rpx 0 12rpx; color: var(--ny-ink-tertiary); font-size: 24rpx; line-height: 1.75; }
.material-row { display: flex; align-items: center; gap: 22rpx; min-height: 104rpx; margin: 0; padding: 24rpx 0; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink); text-align: left; font-size: 28rpx; font-weight: 400; line-height: 1.7; }
.material-row:last-of-type { border-bottom: 0; }
.material-check { display: flex; flex: 0 0 16px; align-items: center; justify-content: center; height: 16px; border: 2rpx solid var(--ny-line); border-radius: 8rpx; }
.material-row.checked { color: var(--ny-ink-secondary); }
.checked .material-check { border-color: var(--ny-purple); background: var(--ny-purple); color: #fff; }
.check-complete { display: block; padding-top: 20rpx; border-top: 1rpx solid var(--ny-line); color: var(--ny-success); font-size: 24rpx; line-height: 1.75; }
.timeline { margin-top: 28rpx; }
.step { display: flex; gap: 24rpx; }
.step-track { display: flex; flex: 0 0 48rpx; flex-direction: column; align-items: center; }
.step-number { display: flex; align-items: center; justify-content: center; width: 48rpx; height: 48rpx; border: 1rpx solid var(--ny-line); border-radius: 50%; color: var(--ny-purple); font-size: 22rpx; font-weight: 600; }
.step-line { flex: 1; width: 1rpx; min-height: 32rpx; background: var(--ny-line); }
.step-body { flex: 1; min-width: 0; padding: 2rpx 0 32rpx; color: var(--ny-ink-secondary); font-size: 28rpx; line-height: 1.7; overflow-wrap: anywhere; }
.step:last-child .step-body { padding-bottom: 0; }
.source-section { padding: 32rpx 16px; }
.source-title { display: block; color: var(--ny-ink); font-size: 15px; font-weight: 600; }
.source-body { overflow-wrap: anywhere; display: block; margin-top: 12rpx; color: var(--ny-ink-tertiary); font-size: 13px; line-height: 1.75; }
.source-link { display: flex; align-items: center; gap: 12rpx; width: max-content; min-height: 44px; margin: 8rpx 0 0; padding: 0; background: transparent; color: var(--ny-purple); font-size: 26rpx; }
.directory-action { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; margin: 4px 16px 0; }
@media (prefers-color-scheme: dark) { .checked .material-check { color: #241332; } }
</style>
