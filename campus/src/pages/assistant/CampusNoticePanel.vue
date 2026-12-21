<script setup lang="ts">
import type { CampusNoticeFact, CampusNoticeSummary } from '../../../cloudfunctions/communityApi/lib/campus-notice.mjs'
import { onScopeDispose, ref, watch } from 'vue'
import { isCloudNoticeFact, maxCloudNoticeFacts } from '../../../cloudfunctions/communityApi/lib/campus-notice-wire.mjs'
import { maxCampusNoticeLength, summarizeCampusNotice } from '../../../cloudfunctions/communityApi/lib/campus-notice.mjs'
import { useTimetableStore } from '../../stores/timetable'
import { peekAssistantOccurrenceDraft, prepareAssistantOccurrenceNotice } from '../../utils/assistant-occurrence-notice'
import { createCopyAction } from '../../utils/clipboard'
import { prioritizeNotice } from './notice-priority'

const props = defineProps<{ initialNotice: string, cloudEnabled: boolean }>()
const emit = defineEmits<{ close: [], occurrenceNavigation: [opening: boolean] }>()
const notice = ref(props.initialNotice)
const summary = ref<CampusNoticeSummary>()
const error = ref('')
const cloudStatus = ref('')
const cloudBusy = ref(false)
const preview = ref<{ fact: CampusNoticeFact, index: number }[]>()
const priorities = ref<number[]>([])
const timetable = useTimetableStore()
const occurrenceDraft = ref<ReturnType<typeof peekAssistantOccurrenceDraft>>()
const occurrenceReview = ref('')
const preparingOccurrence = ref(false)
const openingOccurrence = ref(false)
const copy = createCopyAction()
let revision = 0
let occurrenceRevision = 0

const categories: Record<CampusNoticeFact['category'], string> = {
  audience: '适用对象',
  schedule: '日期和地点',
  eligibility: '报名条件',
  registration: '报名方式',
  deadline: '报名截止',
}
const attribution: Record<CampusNoticeFact['attribution'], string> = {
  notice: '通知原文',
  reported: '转述',
  suggestion: '建议',
}

function invalidateCloud() {
  revision++
  preview.value = undefined
  cloudBusy.value = false
  cloudStatus.value = ''
  priorities.value = []
}

function resetOccurrenceReview() {
  occurrenceRevision++
  occurrenceDraft.value = undefined
  occurrenceReview.value = ''
  preparingOccurrence.value = false
}

watch(notice, () => {
  summary.value = undefined
  error.value = ''
  resetOccurrenceReview()
  invalidateCloud()
}, { flush: 'sync' })
watch(() => props.cloudEnabled, (enabled) => {
  if (!enabled)
    invalidateCloud()
}, { flush: 'sync' })
onScopeDispose(() => {
  invalidateCloud()
  resetOccurrenceReview()
})

async function organize() {
  error.value = ''
  resetOccurrenceReview()
  invalidateCloud()
  const source = notice.value
  try {
    summary.value = summarizeCampusNotice(source)
  }
  catch {
    summary.value = undefined
    error.value = '请粘贴 1–6000 字公开通知。'
    return
  }
  preparingOccurrence.value = true
  const active = occurrenceRevision
  try {
    timetable.load()
    const occurrence = await prepareAssistantOccurrenceNotice(source, timetable)
    if (active !== occurrenceRevision)
      return
    if (occurrence.status === 'ready')
      occurrenceDraft.value = occurrence.draft
    else if (occurrence.status === 'review')
      occurrenceReview.value = occurrence.reason
  }
  catch {
    if (active === occurrenceRevision)
      occurrenceReview.value = '暂时无法核对本机课表，你也可以在课表中手动处理。'
  }
  finally {
    if (active === occurrenceRevision)
      preparingOccurrence.value = false
  }
}

function openOccurrenceReview() {
  const shown = occurrenceDraft.value
  if (!shown || openingOccurrence.value)
    return
  const latest = peekAssistantOccurrenceDraft(shown.id)
  if (latest?.version !== shown.version) {
    occurrenceDraft.value = undefined
    occurrenceReview.value = '草稿已更新、保存或过期，请重新整理后核对。'
    return
  }
  openingOccurrence.value = true
  occurrenceReview.value = ''
  emit('occurrenceNavigation', true)
  uni.navigateTo({
    url: `/pages/timetable/occurrence-edit?assistantTask=${encodeURIComponent(shown.id)}`,
    fail: () => {
      emit('occurrenceNavigation', false)
      occurrenceReview.value = '暂时无法打开确认页，请重试。'
    },
    complete: () => {
      openingOccurrence.value = false
    },
  })
}

function prepareCloud() {
  if (!props.cloudEnabled || !summary.value || cloudBusy.value)
    return
  cloudStatus.value = ''
  const facts = summary.value.facts.map((fact, index) => ({ fact, index }))
    .filter(({ fact }) => fact.attribution === 'notice' && isCloudNoticeFact(fact))
    .slice(0, maxCloudNoticeFacts)
  if (!facts.length) {
    cloudStatus.value = '暂无适合发送的通知摘录。'
    return
  }
  preview.value = facts
}

async function confirmCloud() {
  if (!props.cloudEnabled || !preview.value || cloudBusy.value)
    return
  const selected = preview.value
  preview.value = undefined
  const active = ++revision
  cloudBusy.value = true
  cloudStatus.value = ''
  try {
    const indices = await prioritizeNotice(selected.map(({ fact }) => fact))
    if (active !== revision)
      return
    priorities.value = indices.map(index => selected[index]!.index)
    if (!indices.length)
      cloudStatus.value = '云端未标出可用重点，当前整理结果仍可核对。'
  }
  catch {
    if (active === revision)
      cloudStatus.value = '云端暂时无法标注重点，当前整理结果仍可核对。'
  }
  finally {
    if (active === revision)
      cloudBusy.value = false
  }
}

function copySummary() {
  const value = summary.value
  if (!value)
    return
  const lines = [
    value.title,
    ...value.facts.map(fact => `[${categories[fact.category]} · ${attribution[fact.attribution]}] ${fact.text}`),
    ...value.checks.map(check => `待核实：${check}`),
    ...value.sources.map(source => `${source.kind === 'official-label' ? '原文标注来源' : '原文提到的链接'}：${source.url}`),
  ]
  void copy(lines.filter(Boolean).join('\n'), () => summary.value === value)
}
</script>

<template>
  <view class="notice-panel">
    <view class="notice-heading">
      <text class="notice-title">整理通知</text>
      <button class="ny-button-secondary" @click="emit('close')">
        返回问答
      </button>
    </view>
    <label class="notice-label" for="campus-notice">
      公开通知原文
    </label>
    <textarea
      id="campus-notice"
      v-model="notice"
      class="notice-input"
      aria-label="公开通知原文"
      :maxlength="maxCampusNoticeLength + 1"
      placeholder="粘贴通知、报名说明和来源，最多 6000 字"
    />
    <view class="notice-actions">
      <button class="ny-button" :disabled="!notice.trim()" @click="organize">
        整理原文
      </button>
      <text class="notice-meta">先在本机整理。请勿粘贴私人信息。</text>
    </view>
    <text v-if="error" class="notice-meta" role="status">{{ error }}</text>
    <view v-if="summary" class="notice-result">
      <text class="notice-title">{{ summary.title || '通知摘要' }}</text>
      <text class="notice-meta">根据你粘贴的文字整理，请核对发布方原文。</text>
      <view v-if="preparingOccurrence || occurrenceDraft || occurrenceReview" class="notice-occurrence">
        <text v-if="preparingOccurrence" class="notice-meta" role="status">正在核对本机课表…</text>
        <button v-if="occurrenceDraft" class="ny-button-secondary" role="button" :disabled="openingOccurrence" @click="openOccurrenceReview">
          {{ occurrenceDraft.change.kind === 'cancel' ? '核对本机停课' : '核对本机调课' }}
        </button>
        <text v-if="occurrenceReview" class="notice-meta notice-occurrence-review" role="status">待核对 · {{ occurrenceReview }}</text>
      </view>
      <view v-for="(fact, index) in summary.facts" :key="index" class="notice-fact">
        <text class="notice-meta">{{ categories[fact.category] }} · {{ attribution[fact.attribution] }}{{ priorities.includes(index) ? ' · 重点' : '' }}</text>
        <text class="notice-body">{{ fact.text }}</text>
      </view>
      <view v-if="summary.checks.length" class="notice-section">
        <text class="notice-label">待核实</text>
        <text v-for="check in summary.checks" :key="check" class="notice-body">{{ check }}</text>
      </view>
      <view v-if="summary.sources.length" class="notice-section">
        <text class="notice-label">原文出处</text>
        <button v-for="source in summary.sources" :key="source.url" class="notice-source" @click="copy(source.url)">
          <text class="notice-meta">{{ source.kind === 'official-label' ? '原文标注来源' : '其他原文链接' }} · 复制链接</text>
          <text class="notice-body">{{ source.url }}</text>
        </button>
      </view>
      <view class="notice-actions">
        <button class="ny-button-secondary" @click="copySummary">
          复制摘要
        </button>
        <button v-if="cloudEnabled && !preview && summary.facts.length" class="ny-button-secondary" :disabled="cloudBusy" @click="prepareCloud">
          {{ cloudBusy ? '正在标注重点…' : '用云端标重点' }}
        </button>
      </view>
      <view v-if="preview" class="notice-section">
        <text class="notice-label">确认发送下面的公开摘录</text>
        <text class="notice-meta">发送给 DeepSeek 标注重点。请先确认摘录中没有私人内容。</text>
        <text v-for="item in preview" :key="item.index" class="notice-body">{{ item.fact.text }}</text>
        <view class="notice-actions">
          <button class="ny-button" @click="confirmCloud">
            确认发送
          </button>
          <button class="ny-button-secondary" @click="preview = undefined">
            取消
          </button>
        </view>
      </view>
      <text v-if="cloudStatus" class="notice-meta" role="status">{{ cloudStatus }}</text>
    </view>
  </view>
</template>

<style scoped>
.notice-panel { padding: 12px var(--ny-page-gutter) 24px; }
.notice-heading, .notice-actions { display: flex; align-items: center; gap: 12rpx; flex-wrap: wrap; }
.notice-heading { justify-content: space-between; margin-bottom: 18rpx; }
.notice-actions { margin-top: 12rpx; }
.notice-title, .notice-label, .notice-body, .notice-meta { display: block; }
.notice-title { font-size: 32rpx; font-weight: 650; }
.notice-label { font-size: 27rpx; font-weight: 650; }
.notice-input { box-sizing: border-box; width: 100%; height: 160px; margin-top: 8px; padding: 12px; background: var(--ny-surface); border: 1rpx solid var(--ny-line); border-radius: var(--ny-radius-md); font-size: 15px; line-height: 1.6; }
.notice-panel .ny-button, .notice-panel .ny-button-secondary { margin: 0; }
.notice-meta { color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.55; }
.notice-result, .notice-section, .notice-fact { margin-top: 18rpx; }
.notice-occurrence { display: flex; flex-direction: column; align-items: flex-start; gap: 8rpx; margin-top: 16rpx; }
.notice-body { font-size: 28rpx; line-height: 1.6; word-break: break-word; }
.notice-source { box-sizing: border-box; width: 100%; padding: 12rpx 14rpx; margin: 8rpx 0; text-align: left; color: var(--ny-purple); background: var(--ny-surface); }
</style>
