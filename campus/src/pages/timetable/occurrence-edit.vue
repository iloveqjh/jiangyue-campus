<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import { onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, reactive, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { SECTION_TIMES, WEEKDAYS } from '../../data/timetable'
import { TimetableChangedError, useTimetableStore } from '../../stores/timetable'
import { validDay } from '../../utils/activity-choice'
import { clearAssistantOccurrenceDraft, peekAssistantOccurrenceDraft } from '../../utils/assistant-occurrence-notice'
import { dateKey } from '../../utils/calendar'
import { reducedMotion } from '../../utils/motion'
import { localDate, sectionRange, weekDates, weekdayOf } from '../../utils/timetable'

type Mode = 'move' | 'cancel' | 'undo'
interface Feedback { tone: 'error' | 'info' | 'success', text: string }
interface Placement { date: string, startSection: number, endSection: number, room?: string }

const store = useTimetableStore()
const editorRoot = ref<ComponentPublicInstance | HTMLElement>()
const openedSemesterId = ref('')
const courseId = ref('')
const originalDate = ref('')
const mode = ref<Mode>()
const saving = ref(false)
const feedback = ref<Feedback>()
const reviewRequired = ref(false)
const assistantTask = ref<string>()
const assistantDraft = ref<ReturnType<typeof peekAssistantOccurrenceDraft>>()
const assistantError = ref('')
const sourceExpanded = ref(false)
const receiptBaseline = ref<{ placement: Placement, adjusted: boolean, cancelled: boolean }>()
const form = reactive({ date: '', startSection: 1, endSection: 1, room: '' })
const fromAssistant = computed(() => assistantTask.value !== undefined)
const expandableSource = computed(() => {
  const text = assistantDraft.value?.sourceText ?? ''
  return text.length > 140 || text.split('\n').length > 3
})
const sectionOptions = SECTION_TIMES.map(({ section }) => `第 ${section} 节`)
const occurrence = computed(() => store.getLocalOccurrence(courseId.value, originalDate.value))
const adjustment = computed(() => occurrence.value?.adjustment?.change)
const original = computed(() => {
  const course = occurrence.value?.course
  if (course)
    return { date: originalDate.value, startSection: course.startSection, endSection: course.endSection, room: course.room }
  return undefined
})
const current = computed(() => receiptBaseline.value?.placement ?? (adjustment.value?.kind === 'move'
  ? { ...adjustment.value, room: adjustment.value.room ?? original.value?.room }
  : original.value))
const proposed = computed(() => mode.value === 'move' ? form : mode.value === 'undo' ? original.value : current.value)
const hasAdjustment = computed(() => receiptBaseline.value?.adjusted ?? !!adjustment.value)
const currentLabel = computed(() => hasAdjustment.value ? '当前安排' : '原安排')
const proposedLabel = computed(() => mode.value === 'undo' ? '原安排' : '新安排')
const currentCancelled = computed(() => receiptBaseline.value?.cancelled ?? adjustment.value?.kind === 'cancel')
const proposedCancelled = computed(() => mode.value === 'cancel')
const changed = computed(() => {
  const before = current.value
  const after = proposed.value
  return {
    date: !!before && !!after && before.date !== after.date,
    sections: !!before && !!after && (before.startSection !== after.startSection || before.endSection !== after.endSection),
    room: !!before && !!after && (before.room ?? '') !== (after.room ?? '').trim(),
  }
})
const changeNote = computed(() => {
  if (proposedCancelled.value)
    return '这次课将从本机课表移除，可在周表撤销。'
  if (mode.value === 'undo')
    return '撤销后会恢复这次课的原安排。'
  const fields = [
    changed.value.date ? '日期' : '',
    changed.value.sections ? '节次' : '',
    changed.value.room ? '教室' : '',
  ].filter(Boolean)
  if (currentCancelled.value)
    fields.unshift('上课状态')
  return fields.length ? `将更新${fields.join('、')}。` : ''
})
const lastDate = computed(() => dateKey(weekDates(store.settings.totalWeeks, store.settings.semesterStartDate)[6]!))
const unavailable = computed(() => {
  if (assistantError.value)
    return assistantError.value
  if (store.storageIssue)
    return store.storageIssue
  if (openedSemesterId.value && openedSemesterId.value !== store.activeSemesterId)
    return '当前学期已切换，请回课表切回原学期后重新选择这次课。'
  if (!mode.value || !occurrence.value)
    return fromAssistant.value ? '找不到原课次，请返回小粤重新整理通知。' : '找不到原课次，请返回本机课表重新选择。'
  if (!saving.value && mode.value === 'undo' && !adjustment.value)
    return '这次调整已撤销，请返回课表查看。'
  if (!saving.value && mode.value === 'cancel' && adjustment.value?.kind === 'cancel')
    return '这次课已经停课，请返回课表查看。'
  return ''
})
const pageTitle = computed(() => mode.value === 'cancel' ? '停这一次' : mode.value === 'undo' ? '撤销本次调整' : '只改这一次')
const confirmLabel = computed(() => mode.value === 'cancel' ? '确认停课' : mode.value === 'undo' ? '确认撤销' : '确认调课')
let leaving = false
let returnTimer: ReturnType<typeof setTimeout> | undefined

function dayLabel(day: string) {
  const date = localDate(day)
  return `${date.getMonth() + 1}月${date.getDate()}日 · ${WEEKDAYS[weekdayOf(date) - 1]}`
}

function weekdayLabel(day: string) {
  return WEEKDAYS[weekdayOf(localDate(day)) - 1] ?? ''
}

function sectionLabel(first: number, last: number) {
  return first === last ? `第 ${first} 节` : `第 ${first}—${last} 节`
}

function timeLabel(placement: { startSection: number, endSection: number }) {
  const { start, end } = sectionRange(placement)
  return `${start}–${end}`
}

function loadOccurrence(id: string, date: string, action: Mode) {
  courseId.value = id
  originalDate.value = date
  mode.value = action
  const placement = current.value
  if (placement) {
    form.date = placement.date
    form.startSection = placement.startSection
    form.endSection = placement.endSection
    form.room = placement.room ?? ''
  }
}

const staleDraftMessage = '这份草稿已更新、保存或过期，请返回小粤重新打开核对。'

function loadAssistantDraft(task: string) {
  const draft = peekAssistantOccurrenceDraft(task)
  if (!draft) {
    assistantError.value = staleDraftMessage
    return
  }
  assistantDraft.value = draft
  loadOccurrence(draft.courseId, draft.originalDate, draft.change.kind)
  if (draft.change.kind === 'move') {
    form.date = draft.change.date
    form.startSection = draft.change.startSection
    form.endSection = draft.change.endSection
    form.room = draft.change.room ?? original.value?.room ?? ''
  }
}

function verifyAssistantDraft() {
  if (assistantTask.value === undefined || assistantError.value)
    return
  const draft = peekAssistantOccurrenceDraft(assistantTask.value)
  if (!draft || draft.version !== assistantDraft.value?.version) {
    assistantError.value = staleDraftMessage
    return
  }
  const course = occurrence.value?.course
  if (!course || course.name !== draft.courseName || course.startSection !== draft.originalStartSection || course.endSection !== draft.originalEndSection)
    assistantError.value = '原课程或节次已变动，请返回小粤重新打开核对。'
}

onLoad((query) => {
  store.load()
  openedSemesterId.value = store.activeSemesterId
  if (query?.assistantTask !== undefined) {
    assistantTask.value = typeof query.assistantTask === 'string' ? query.assistantTask : ''
    if (query.id !== undefined || query.date !== undefined || query.mode !== undefined) {
      assistantError.value = staleDraftMessage
      return
    }
    loadAssistantDraft(assistantTask.value)
    verifyAssistantDraft()
    return
  }
  if (typeof query?.id !== 'string' || !query.id || !validDay(query.date))
    return
  if (query.mode !== 'move' && query.mode !== 'cancel' && query.mode !== 'undo')
    return
  try {
    const id = store.getLocalOccurrence(query.id, query.date) ? query.id : decodeURIComponent(query.id)
    loadOccurrence(id, query.date, query.mode)
  }
  catch { /* malformed route parameters cannot select a course */ }
})

onShow(() => {
  if (!saving.value)
    verifyAssistantDraft()
})
onUnload(() => clearTimeout(returnTimer))
watch(form, () => {
  if (!saving.value && !reviewRequired.value)
    feedback.value = undefined
})

function changeStart(value: string | number) {
  form.startSection = Number(value) + 1
  if (form.endSection < form.startSection)
    form.endSection = form.startSection
}

function back() {
  if (leaving)
    return
  leaving = true
  uni.navigateBack({
    fail: () => {
      leaving = false
      if (fromAssistant.value) {
        uni.switchTab({ url: '/pages/assistant/index' })
        return
      }
      const day = originalDate.value ? `&date=${originalDate.value}` : ''
      uni.redirectTo({ url: `/pages/timetable/index?source=legacy&view=week${day}` })
    },
  })
}

function reload() {
  store.retryLoad()
  verifyAssistantDraft()
  if (unavailable.value)
    return
  reviewRequired.value = false
  feedback.value = { tone: 'info', text: '已读取最新课表，你的输入仍在。请核对后再确认。' }
}

function save() {
  if (saving.value)
    return
  verifyAssistantDraft()
  if (reviewRequired.value || unavailable.value || !mode.value)
    return
  const before = current.value && { placement: { ...current.value }, adjusted: hasAdjustment.value, cancelled: currentCancelled.value }
  saving.value = true
  feedback.value = undefined
  try {
    if (mode.value === 'undo') {
      store.undoLocalOccurrenceAdjustment(courseId.value, originalDate.value)
    }
    else if (mode.value === 'cancel') {
      store.setLocalOccurrenceAdjustment(courseId.value, originalDate.value, { kind: 'cancel' })
    }
    else {
      store.setLocalOccurrenceAdjustment(courseId.value, originalDate.value, { kind: 'move', ...form })
    }
  }
  catch (error) {
    reviewRequired.value = error instanceof TimetableChangedError
    feedback.value = { tone: 'error', text: error instanceof Error ? error.message : '保存失败，请重试。' }
    saving.value = false
    return
  }
  if (assistantDraft.value)
    clearAssistantOccurrenceDraft(assistantDraft.value.id, assistantDraft.value.version)
  receiptBaseline.value = before
  feedback.value = {
    tone: 'success',
    text: mode.value === 'undo' ? '已撤销本次调整' : mode.value === 'cancel' ? '已停这一次' : '已保存本次调课',
  }
  returnTimer = setTimeout(back, 500)
}

// #ifdef H5
function activateControl(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (!target || event.isComposing || (event.key !== 'Enter' && event.key !== ' '))
    return
  if (!target.matches('uni-button[role="button"], .occurrence-field[role="button"]'))
    return
  event.preventDefault()
  if (!event.repeat && !saving.value && !target.matches('[disabled], [aria-disabled="true"], [tabindex="-1"]'))
    target.click()
}

watch([editorRoot, mode, unavailable], ([root], _, cleanup) => {
  const element = root instanceof HTMLElement ? root : root?.$el
  if (!element)
    return
  const room = element.querySelector('.occurrence-room input')
  if (room) {
    room.setAttribute('aria-label', '新教室')
    room.closest('uni-input')?.removeAttribute('aria-label')
  }
  element.addEventListener('keydown', activateControl)
  cleanup(() => element.removeEventListener('keydown', activateControl))
}, { flush: 'post' })
// #endif
</script>

<template>
  <view ref="editorRoot" class="occurrence-editor" :class="{ 'motion-on': !reducedMotion }">
    <CampusState v-if="unavailable" title="暂时无法调整这次课" :description="unavailable" tone="error">
      <button class="ny-button-secondary" role="button" tabindex="0" @click="back">
        {{ fromAssistant ? '返回小粤' : '返回本机课表' }}
      </button>
    </CampusState>
    <template v-else-if="original && current && proposed && occurrence">
      <view class="occurrence-heading">
        <text class="occurrence-title">{{ pageTitle }}</text>
        <text class="occurrence-course">{{ occurrence.course.name }}</text>
        <text class="occurrence-note">只影响本机课表里的这一次。</text>
      </view>

      <view class="occurrence-panel occurrence-comparison" role="group" aria-label="核对本次课程安排">
        <view class="occurrence-row occurrence-columns">
          <view aria-hidden="true" />
          <text>{{ currentLabel }}</text>
          <text class="occurrence-proposed">{{ proposedLabel }}</text>
        </view>

        <view class="occurrence-row">
          <text class="occurrence-row-label">日期</text>
          <view class="occurrence-value">
            <text>{{ current.date }}</text>
            <text class="occurrence-meta">{{ weekdayLabel(current.date) }}</text>
          </view>
          <picker v-if="mode === 'move'" class="occurrence-date" mode="date" :start="store.settings.semesterStartDate" :end="lastDate" :value="form.date" :disabled="saving" @change="form.date = String($event.detail.value)">
            <view class="occurrence-field occurrence-date-value" :class="{ 'occurrence-changed': changed.date }" role="button" :tabindex="saving ? -1 : 0" :aria-label="`新日期 ${form.date}`">
              <view class="occurrence-value">
                <text>{{ form.date }}</text>
                <text class="occurrence-meta">{{ weekdayLabel(form.date) }}</text>
              </view>
              <text class="occurrence-caret" aria-hidden="true">›</text>
            </view>
          </picker>
          <view v-else class="occurrence-value" :class="{ 'occurrence-changed': changed.date }">
            <text>{{ proposed.date }}</text>
            <text class="occurrence-meta">{{ weekdayLabel(proposed.date) }}</text>
          </view>
        </view>

        <view class="occurrence-row">
          <text class="occurrence-row-label">节次</text>
          <view class="occurrence-value">
            <text v-if="currentCancelled" class="occurrence-cancelled">已停课</text>
            <template v-else>
              <text>{{ sectionLabel(current.startSection, current.endSection) }}</text>
              <text class="occurrence-meta">{{ timeLabel(current) }}</text>
            </template>
          </view>
          <view v-if="mode === 'move'" class="occurrence-value">
            <view class="occurrence-periods">
              <picker class="occurrence-section-start" :range="sectionOptions" :value="form.startSection - 1" :disabled="saving" @change="changeStart($event.detail.value)">
                <view class="occurrence-field" :class="{ 'occurrence-changed': changed.sections }" role="button" :tabindex="saving ? -1 : 0" :aria-label="`开始节次 第 ${form.startSection} 节`">
                  <text class="occurrence-meta">开始</text>
                  <text>{{ form.startSection }} 节</text>
                </view>
              </picker>
              <picker class="occurrence-section-end" :range="sectionOptions.slice(form.startSection - 1)" :value="form.endSection - form.startSection" :disabled="saving" @change="form.endSection = form.startSection + Number($event.detail.value)">
                <view class="occurrence-field" :class="{ 'occurrence-changed': changed.sections }" role="button" :tabindex="saving ? -1 : 0" :aria-label="`结束节次 第 ${form.endSection} 节`">
                  <text class="occurrence-meta">结束</text>
                  <text>{{ form.endSection }} 节</text>
                </view>
              </picker>
            </view>
            <text class="occurrence-meta">{{ timeLabel(form) }}</text>
          </view>
          <view v-else class="occurrence-value" :class="{ 'occurrence-changed': changed.sections || currentCancelled }">
            <text v-if="proposedCancelled" class="occurrence-cancelled">停这一次</text>
            <template v-else>
              <text>{{ sectionLabel(proposed.startSection, proposed.endSection) }}</text>
              <text class="occurrence-meta">{{ timeLabel(proposed) }}</text>
            </template>
          </view>
        </view>

        <view class="occurrence-row">
          <text class="occurrence-row-label">教室</text>
          <text class="occurrence-value">{{ currentCancelled ? '—' : (current.room || '地点待定') }}</text>
          <view v-if="mode === 'move'" class="occurrence-room" :class="{ 'occurrence-changed': changed.room }">
            <input v-model="form.room" aria-label="新教室" placeholder="地点待定" :maxlength="60" :disabled="saving">
          </view>
          <text v-else class="occurrence-value" :class="{ 'occurrence-changed': changed.room }">{{ proposedCancelled ? '—' : (proposed.room || '地点待定') }}</text>
        </view>
      </view>

      <view v-if="changeNote || (hasAdjustment && mode !== 'undo')" class="occurrence-notes">
        <text v-if="changeNote" class="occurrence-change-note">{{ changeNote }}</text>
        <text v-if="hasAdjustment && mode !== 'undo'" class="occurrence-note">原课次为 {{ dayLabel(original.date) }} · {{ sectionLabel(original.startSection, original.endSection) }} · {{ original.room || '地点待定' }}</text>
      </view>

      <view v-if="assistantDraft" class="occurrence-panel occurrence-source">
        <view class="occurrence-source-heading">
          <text class="occurrence-label">通知原文</text>
          <button v-if="expandableSource" class="occurrence-source-toggle" role="button" :tabindex="saving ? -1 : 0" :aria-expanded="sourceExpanded" :disabled="saving" @click="sourceExpanded = !sourceExpanded">
            {{ sourceExpanded ? '收起通知原文' : '展开通知原文' }}
          </button>
        </view>
        <text class="occurrence-note occurrence-source-text" :class="{ 'source-collapsed': expandableSource && !sourceExpanded }">{{ assistantDraft.sourceText }}</text>
      </view>

      <view class="occurrence-actions">
        <text v-if="feedback" class="occurrence-feedback" :class="[`is-${feedback.tone}`, { 'occurrence-error': feedback.tone === 'error' }]" role="status" aria-live="polite">{{ feedback.text }}</text>
        <button v-if="reviewRequired" class="ny-button-secondary" role="button" tabindex="0" @click="reload">
          读取最新课表
        </button>
        <button class="ny-button" role="button" :tabindex="saving || reviewRequired ? -1 : 0" :loading="saving && feedback?.tone !== 'success'" :disabled="saving || reviewRequired" @click="save">
          {{ confirmLabel }}
        </button>
        <button class="ny-button-secondary" role="button" :tabindex="saving ? -1 : 0" :disabled="saving" @click="back">
          {{ fromAssistant ? '返回小粤' : '返回' }}
        </button>
      </view>
    </template>
  </view>
</template>

<style scoped>
.occurrence-editor {
  display: flex;
  box-sizing: border-box;
  min-height: 100vh;
  flex-direction: column;
  gap: 12px;
  padding: 16px 15px calc(22px + env(safe-area-inset-bottom));
  background: var(--ny-paper);
  color: var(--ny-ink);
}
.occurrence-heading, .occurrence-notes, .occurrence-actions {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 5px;
}
.occurrence-title { color: var(--ny-purple); font-size: 14px; font-weight: 650; line-height: 1.4; }
.occurrence-course { font-size: 24px; font-weight: 750; line-height: 1.3; overflow-wrap: anywhere; }
.occurrence-label { color: var(--ny-ink); font-size: 14px; font-weight: 650; }
.occurrence-note { color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
.occurrence-panel { min-width: 0; border: 1px solid var(--ny-line); border-radius: 14px; background: var(--ny-surface); }
.occurrence-row {
  display: grid;
  grid-template-columns: 32px repeat(2, minmax(0, 1fr));
  align-items: start;
  column-gap: 8px;
  min-width: 0;
  padding: 10px 11px;
  border-top: 1px solid var(--ny-line);
}
.occurrence-columns {
  padding-block: 10px;
  border-top: 0;
  color: var(--ny-ink-secondary);
  font-size: 13px;
  font-weight: 650;
}
.occurrence-proposed, .occurrence-change-note { color: var(--ny-purple); }
.occurrence-change-note { font-size: 13px; font-weight: 600; line-height: 1.5; }
.occurrence-row-label { padding-top: 4px; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.4; }
.occurrence-value {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
  font-size: 14px;
  font-weight: 550;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.occurrence-meta { color: var(--ny-ink-secondary); font-size: 12px; font-weight: 400; line-height: 1.35; }
.occurrence-cancelled { color: var(--ny-danger); font-weight: 650; }
.occurrence-field, .occurrence-room {
  display: flex;
  box-sizing: border-box;
  min-width: 0;
  min-height: 44px;
  gap: 2px;
  padding: 4px 6px;
  border: 1px solid var(--ny-line);
  border-radius: 8px;
  background: var(--ny-surface-tint);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.motion-on .occurrence-field, .motion-on .occurrence-room {
  transition: border-color var(--ny-motion-fast, 100ms), color var(--ny-motion-fast, 100ms);
}
@media (prefers-reduced-motion: reduce) {
  .motion-on .occurrence-field, .motion-on .occurrence-room { transition: none; }
}
.occurrence-changed { border-color: var(--ny-purple); color: var(--ny-purple); }
.occurrence-date, .occurrence-section-start, .occurrence-section-end { min-width: 0; }
.occurrence-date-value { align-items: center; justify-content: space-between; }
.occurrence-date-value .occurrence-value { font-size: 13px; }
.occurrence-caret { flex-shrink: 0; color: var(--ny-purple); font-size: 16px; }
.occurrence-periods { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; }
.occurrence-periods .occurrence-field { flex-direction: column; align-items: flex-start; justify-content: center; }
.occurrence-room { align-items: center; }
.occurrence-room input { min-width: 0; min-height: 34px; flex: 1; color: inherit; font-size: 14px; }
.occurrence-source { padding: 9px 11px 11px; }
.occurrence-source-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
.occurrence-source-text { white-space: pre-wrap; }
.source-collapsed { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 4; }
.occurrence-source-toggle {
  display: flex;
  min-height: 44px;
  flex-shrink: 0;
  align-items: center;
  margin: 0;
  padding: 0 4px;
  background: transparent;
  color: var(--ny-purple);
  font-size: 13px;
  line-height: 1.4;
}
.occurrence-actions { gap: 8px; }
.occurrence-actions button, .occurrence-editor > button {
  box-sizing: border-box;
  width: 100%;
  min-height: 44px;
  margin: 0;
}
.occurrence-field:focus-visible, .occurrence-source-toggle:focus-visible,
.ny-button:focus-visible, .ny-button-secondary:focus-visible {
  outline: 2px solid var(--ny-purple);
  outline-offset: 2px;
}
.occurrence-feedback {
  display: block;
  padding: 9px 10px;
  border-left: 3px solid currentColor;
  border-radius: 6px;
  background: var(--ny-surface);
  color: var(--ny-ink-secondary);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.occurrence-feedback.is-success { color: var(--ny-success); }
.occurrence-error { color: var(--ny-danger); }
</style>
