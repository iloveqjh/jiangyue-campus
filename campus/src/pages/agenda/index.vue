<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type { Slot } from '../availability/slots'
import type { AgendaBook, AgendaDraft, AgendaRow, PersonalItem } from './local'
import { onHide, onLoad, onReady, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { agendaStorageKey, confirmedAgendaStorageKey } from '../../services/agenda/local-book'
import { useAcademicSession } from '../../stores/academic-preview-session'
import { useCampusAccount } from '../../stores/campus-account'
import { useCommunityStore } from '../../stores/community'
import { useTimetableStore } from '../../stores/timetable'
import { schoolClock } from '../../utils/academic-timetable'
import { validTime } from '../../utils/activity-choice'
import { dateKey } from '../../utils/calendar'
import { useDayRefresh } from '../../utils/day-refresh'
import { reducedMotion } from '../../utils/motion'
import { localDate, sectionRange } from '../../utils/timetable'
import AgendaWeekPlanner from './AgendaWeekPlanner.vue'
import { calendarReceiptState, changePersonal, maxWeeklyOccurrences, readBook, receiptKey, savePersonal, updateBook, validDay } from './local'
import { fullDate, shortDate, useAgendaSchedule } from './useAgendaSchedule'
import { useAgendaSources } from './useAgendaSources'
import { useCalendarExport } from './useCalendarExport'

const academic = useAcademicSession()
const account = useCampusAccount()
const community = useCommunityStore()
const timetable = useTimetableStore()
const agendaRoot = ref<ComponentPublicInstance | HTMLElement>()
const visible = ref(false)
const ready = ref(false)
const viewReady = computed(() => visible.value && ready.value)
const scope = computed(() => agendaStorageKey(community, academic, account))
const confirmedPersonalScope = computed(() => confirmedAgendaStorageKey(community, academic, account))
const emptyBook = (): AgendaBook => ({ items: [], activities: [], exports: {} })
const book = ref<AgendaBook>(emptyBook())
const storeError = ref('')
const note = ref('')
const noteRowId = ref('')
const {
  requestedId,
  requested,
  activePosts,
  unavailable,
  sourcesError,
  refreshing,
  attended,
  refreshSources,
  clearSources,
  recheckActivity,
} = useAgendaSources(community, book, scope, viewReady)
const {
  date,
  today,
  mode,
  weekDays,
  weekSummary,
  nextDay,
  daysRows,
  dateGroups,
  groupTitle,
} = useAgendaSchedule(academic, timetable, attended, viewReady)
const focusedPersonalId = ref('')
const visiblePersonalId = computed(() => confirmedPersonalScope.value ? focusedPersonalId.value : '')
const personalLinkUnavailable = ref(false)
const form = ref<AgendaDraft>()
const editing = ref<PersonalItem>()
const extraFields = ref(false)
const openActionsId = ref('')
const weekly = ref(false)
const repeatCount = ref(4)
const countOptions = Array.from({ length: maxWeeklyOccurrences - 1 }, (_, index) => `共 ${index + 2} 次`)
const {
  exportId,
  exporting,
  leadIndex,
  leadLabels,
  allDayLabels,
  calendarPermission,
  copyableId,
  copyCalendarDetails,
  clearExport,
  selectExport,
  exportRow,
  openCalendarPermissionSettings,
} = useCalendarExport({ scope, viewReady, book, daysRows, note, noteRowId, openActionsId, setDate, recheckActivity })
let showRevision = 0
let pageRendered = false
let personalLink: { id: string, fallbackDay: string, scope?: string } | undefined
let requestedSlot: Slot | undefined
// The note is editable. Check the original range only while the selected start is unchanged.
const studySlot = ref<Slot>()
const studyConflict = computed(() => {
  const slot = studySlot.value
  const draft = form.value
  if (!slot || !viewReady.value || !draft || !validDay(draft.date) || !validTime(draft.time)
    || academic.timetableSource !== 'legacy' || timetable.storageIssue) {
    return
  }
  const original = draft.date === slot.date && draft.time === slot.start
  for (const course of timetable.coursesOnDate(localDate(draft.date))) {
    const { start, end } = sectionRange(course)
    if (validTime(start) && validTime(end) && start < end && draft.time < end
      && (original ? start < slot.end : start <= draft.time)) {
      return { title: course.name, time: start, end }
    }
  }
  return undefined
})
// Page-local only. Keep the original item for the normal stale-edit check on save.
let pausedEditor: { key: string, draft: AgendaDraft, item?: PersonalItem } | undefined

onLoad((query) => {
  if (typeof query?.date === 'string' && validDay(query.date))
    date.value = query.date
  if (typeof query?.activityId === 'string' && /^[\w-]{1,128}$/.test(query.activityId))
    requestedId.value = query.activityId
  if (typeof query?.personalId === 'string' && query.personalId)
    personalLink = { id: query.personalId, fallbackDay: date.value }
  if (query?.from === 'availability' && !personalLink && !requestedId.value && query.date === date.value
    && validTime(query.start) && validTime(query.end) && query.start < query.end) {
    requestedSlot = { date: query.date, start: query.start, end: query.end }
  }
})

function clearPersonalLink() {
  personalLink = undefined
  focusedPersonalId.value = ''
  personalLinkUnavailable.value = false
}

function resolvePersonalLink() {
  const key = confirmedPersonalScope.value
  if (!personalLink || !key || storeError.value || (personalLink.scope && personalLink.scope !== key))
    return
  personalLink.scope = key
  const { id, fallbackDay } = personalLink
  const matches = book.value.items.filter(item => item.id === id)
  if (!matches.length && id.includes('%')) {
    // Depending on the host, route parameters can arrive already decoded.
    try {
      const decoded = decodeURIComponent(id)
      matches.push(...book.value.items.filter(item => item.id === decoded))
    }
    catch { /* A malformed route parameter has no target. */ }
  }
  if (matches.length !== 1) {
    date.value = fallbackDay
    personalLinkUnavailable.value = true
    focusedPersonalId.value = ''
    return
  }
  mode.value = 'day'
  date.value = matches[0]!.date
  personalLinkUnavailable.value = false
  focusedPersonalId.value = matches[0]!.id
}

async function revealPersonalItem() {
  const id = visiblePersonalId.value
  if (!pageRendered || !id)
    return
  const link = personalLink
  const revision = showRevision
  const current = () => link === personalLink && link?.scope === confirmedPersonalScope.value && visible.value && ready.value && visiblePersonalId.value === id
    && revision === showRevision && !form.value
  await nextTick()
  if (current()) {
    const target = { selector: '#agenda-personal-target', duration: 0 }
    uni.pageScrollTo?.({ ...target, fail: () => setTimeout(() => {
      if (current())
        uni.pageScrollTo(target)
    }, 80) })
  }
}

watch(visiblePersonalId, () => void revealPersonalItem(), { flush: 'post' })
onReady(() => {
  pageRendered = true
  void revealPersonalItem()
})

function loadBook() {
  book.value = emptyBook()
  storeError.value = ''
  if (!visible.value || !ready.value || !scope.value)
    return
  try {
    book.value = readBook(scope.value)
  }
  catch (error) {
    storeError.value = error instanceof Error ? error.message : '本机日程读取失败，请重试。'
  }
}

function clearView() {
  clearSources()
  clearExport()
  form.value = undefined
  editing.value = undefined
  note.value = ''
  noteRowId.value = ''
  openActionsId.value = ''
  book.value = emptyBook()
  focusedPersonalId.value = ''
}

watch(scope, () => {
  pausedEditor = undefined
  if (personalLink?.scope && personalLink.scope !== scope.value) {
    date.value = personalLink.fallbackDay
    clearPersonalLink()
    personalLinkUnavailable.value = true
  }
  clearView()
  loadBook()
  if (visible.value && ready.value)
    void refreshSources()
}, { flush: 'sync' })

function resumeEditor() {
  if (storeError.value || form.value || !confirmedPersonalScope.value)
    return
  if (pausedEditor && pausedEditor.key === confirmedPersonalScope.value) {
    editing.value = pausedEditor.item
    form.value = pausedEditor.draft
    pausedEditor = undefined
  }
  else if (requestedSlot) {
    const slot = requestedSlot
    requestedSlot = undefined
    if (Date.parse(`${slot.date}T${slot.start}:00+08:00`) <= Date.now())
      note.value = '这个时段已开始，请返回共同空档重新选择。'
    else
      startEdit(undefined, slot.date, slot)
  }
}

watch(confirmedPersonalScope, (key) => {
  if (key && visible.value && ready.value)
    resumeEditor()
  if (key && personalLink && visible.value && ready.value && !form.value) {
    loadBook()
    resolvePersonalLink()
  }
}, { flush: 'post' })

async function refresh() {
  const revision = ++showRevision
  ready.value = false
  clearView()
  timetable.load()
  await Promise.allSettled([academic.refresh(), community.initialize()])
  if (revision !== showRevision || !visible.value)
    return
  ready.value = true
  loadBook()
  if (!scope.value)
    storeError.value = '当前身份未能确认，请重试。'
  resumeEditor()
  resolvePersonalLink()
  await Promise.allSettled([academic.refreshRecords(), refreshSources()])
}
function refreshToday() {
  // Keep the viewed date and any draft or linked item when the day changes.
  today.value = dateKey(schoolClock(new Date()))
}
const dayRefresh = useDayRefresh(refreshToday)
onShow(() => {
  refreshToday()
  dayRefresh.start()
  visible.value = true
  void refresh()
})
function hide() {
  dayRefresh.stop()
  showRevision++
  visible.value = false
  ready.value = false
  clearView()
}
onHide(() => {
  requestedSlot = undefined
  const key = confirmedPersonalScope.value
  if (key && form.value)
    pausedEditor = { key, draft: form.value, item: editing.value }
  hide()
})
onUnload(() => {
  pausedEditor = undefined
  hide()
})

const personalById = computed(() => new Map(book.value.items.map(item => [item.id, item])))
const calendarReceipts = computed(() => new Map(daysRows.value.map(row => [row.id, calendarReceiptState(book.value, row)])))
const pageNote = computed(() => note.value && !daysRows.value.some(row => row.id === noteRowId.value) ? note.value : '')
const weekTitle = computed(() => {
  const start = weekDays.value[0]!
  const end = weekDays.value[6]!
  const year = start.slice(0, 4)
  if (year !== end.slice(0, 4))
    return `${year}年${shortDate(start)} – ${end.slice(0, 4)}年${shortDate(end)}`
  const prefix = year === today.value.slice(0, 4) ? '' : `${year}年`
  return `${prefix}${shortDate(start)} – ${shortDate(end)}`
})

function clearRowControls() {
  exportId.value = ''
  openActionsId.value = ''
  note.value = ''
  noteRowId.value = ''
  calendarPermission.value = undefined
}

function setMode(value: typeof mode.value) {
  mode.value = value
  clearPersonalLink()
  clearRowControls()
}

function setDate(value: string, period: 'day' | 'week' = 'day') {
  if (validDay(value)) {
    date.value = value
    setMode(period)
  }
}

function stepDay(amount: number) {
  const day = localDate(date.value)
  day.setDate(day.getDate() + amount * 7)
  setDate(dateKey(day), mode.value === 'week' ? 'week' : 'day')
}

function toggleActions(row: AgendaRow) {
  openActionsId.value = openActionsId.value === row.id ? '' : row.id
  exportId.value = ''
}

let timedStart = '09:00'
function setAllDay(allDay: boolean) {
  const draft = form.value
  if (!draft)
    return
  if (allDay && draft.time)
    timedStart = draft.time
  draft.time = allDay ? '' : timedStart
}

function startEdit(item?: PersonalItem, day = date.value, slot?: Slot) {
  requestedSlot = undefined
  pausedEditor = undefined
  clearRowControls()
  editing.value = item
  studySlot.value = slot
  timedStart = '09:00'
  extraFields.value = !!(item?.place || item?.note || slot)
  weekly.value = false
  repeatCount.value = 4
  form.value = item
    ? { title: item.title, date: item.date, time: item.time, place: item.place, note: item.note || '' }
    : { title: slot ? '自习' : '', date: day, time: slot?.start || '', place: '', note: slot ? `原选时段 ${slot.start}–${slot.end}` : '' }
  uni.pageScrollTo?.({ scrollTop: 0, duration: 0 })
}

function closeEditor() {
  form.value = undefined
  editing.value = undefined
  note.value = ''
}
function mutate(action: () => AgendaBook, message: string) {
  if (!ready.value || !visible.value || !scope.value || storeError.value)
    return false
  try {
    book.value = action()
    note.value = message
    return true
  }
  catch (error) {
    note.value = error instanceof Error ? error.message : '本机保存失败，请重试。'
    return false
  }
}
function save() {
  const draft = form.value
  if (!draft)
    return
  const exported = editing.value && book.value.exports[receiptKey(editing.value.id)]
  const count = weekly.value && !editing.value ? repeatCount.value : 1
  const message = count > 1 ? `已添加 ${count} 次每周事项。` : '已保存到本机。'
  if (mutate(() => savePersonal(scope.value, draft, editing.value, count), exported ? '已保存。请在手机日历中同步修改已添加的事项。' : message)) {
    date.value = draft.date
    mode.value = 'day'
    form.value = undefined
    editing.value = undefined
  }
}
function mark(item: PersonalItem) {
  if (exportId.value === item.id)
    exportId.value = ''
  noteRowId.value = item.id
  mutate(() => changePersonal(scope.value, item, false), item.done ? '已恢复。' : '已完成。')
}
async function remove(item: PersonalItem) {
  const key = scope.value
  const revision = showRevision
  const exported = book.value.exports[receiptKey(item.id)]
  const answer = await uni.showModal({ title: item.seriesId ? '取消这一次事项？' : '删除个人事项？', content: exported ? '已写入手机日历的事项需要在系统日历中另行删除。' : `${item.date} · ${item.title}`, confirmText: item.seriesId ? '确认取消' : '删除' })
  if (answer.confirm && key === scope.value && revision === showRevision) {
    noteRowId.value = item.id
    if (mutate(() => changePersonal(key, item, true), '已删除。') && focusedPersonalId.value === item.id)
      clearPersonalLink()
  }
}
function toggleActivity(id: string, add: boolean) {
  if (add && !activePosts.value[id])
    return
  noteRowId.value = ''
  if (mutate(() => updateBook(scope.value, (current) => {
    current.activities = current.activities.filter(value => value !== id)
    if (add)
      current.activities.push(id)
  }), add ? '活动已加入我的日程。' : '活动已移出日程。已写入手机的记录请到系统日历修改。')) {
    if (add) {
      date.value = activePosts.value[id]!.date
      mode.value = 'day'
    }
    openActionsId.value = ''
    exportId.value = ''
    requestedId.value = ''
  }
}
function openSource(url: string) {
  uni.navigateTo({ url })
}

// #ifdef H5
function activateFromKeyboard(event: KeyboardEvent) {
  // uni-app renders these H5 controls as custom elements.
  const target = event.target as HTMLElement | null
  if (!target?.matches?.('uni-button:not([disabled]), uni-switch, .picker-key') || !['Enter', ' '].includes(event.key))
    return
  event.preventDefault()
  if (!event.repeat)
    target.click()
}

let keyboardRoot: HTMLElement | undefined
onMounted(() => {
  const root = agendaRoot.value
  keyboardRoot = root instanceof HTMLElement ? root : root?.$el
  keyboardRoot?.addEventListener('keydown', activateFromKeyboard)
})
onBeforeUnmount(() => keyboardRoot?.removeEventListener('keydown', activateFromKeyboard))

watch([form, extraFields], () => {
  // uni-app applies the template labels to the wrappers on H5.
  for (const wrapper of keyboardRoot?.querySelectorAll('.field [aria-label]') ?? []) {
    const label = wrapper.getAttribute('aria-label')
    if (label)
      wrapper.querySelector('input, textarea')?.setAttribute('aria-label', label)
  }
}, { flush: 'post' })
// #endif
</script>

<template>
  <view ref="agendaRoot" class="agenda agenda-controls" :class="{ 'motion-on': !reducedMotion }">
    <view v-if="form" class="editor">
      <text class="editor-title">{{ editing ? (editing.seriesId ? '编辑本次事项' : '编辑事项') : '新建事项' }}</text>
      <label class="field">
        事项名称
        <input v-model="form.title" aria-label="事项名称" :maxlength="80" placeholder="例如，归还图书" confirm-type="done">
      </label>
      <view class="editor-row">
        <text>日期</text>
        <picker mode="date" :value="form.date" @change="form.date = $event.detail.value">
          <view class="picker-value picker-key" role="button" tabindex="0" :aria-label="`日期，${fullDate(form.date)}`">
            {{ form.date }} ▾
          </view>
        </picker>
      </view>
      <view class="editor-row">
        <text>全天</text>
        <switch :checked="!form.time" color="#54398c" role="switch" tabindex="0" aria-label="全天事项" :aria-checked="!form.time" @change="setAllDay($event.detail.value)" />
      </view>
      <view v-if="form.time" class="editor-row">
        <text>开始时间</text>
        <picker mode="time" :value="form.time" @change="form.time = $event.detail.value">
          <view class="picker-value picker-key" role="button" tabindex="0" :aria-label="`开始时间，${form.time}`">
            {{ form.time }} ▾
          </view>
        </picker>
      </view>
      <text v-if="studyConflict" class="notice study-conflict" role="status">
        与本机课表「{{ studyConflict.title }}」{{ studyConflict.time }}–{{ studyConflict.end }} 重叠，可改时间或照常保存。
      </text>
      <button role="button" tabindex="0" class="quiet options-button" :aria-expanded="extraFields" @click="extraFields = !extraFields">
        {{ extraFields ? '收起选项' : '更多选项' }}
      </button>
      <view v-if="extraFields" class="extra-fields">
        <template v-if="!editing">
          <view class="editor-row">
            <text>每周重复</text>
            <switch :checked="weekly" color="#54398c" role="switch" tabindex="0" aria-label="每周重复" :aria-checked="weekly" @change="weekly = $event.detail.value" />
          </view>
          <view v-if="weekly" class="editor-row">
            <text>次数</text>
            <picker :range="countOptions" :value="repeatCount - 2" @change="repeatCount = Number($event.detail.value) + 2">
              <view class="picker-value picker-key" role="button" tabindex="0">
                {{ countOptions[repeatCount - 2] }} ▾
              </view>
            </picker>
          </view>
        </template>
        <label class="field">
          地点（选填）
          <input v-model="form.place" aria-label="地点（选填）" :maxlength="100" placeholder="填写地点">
        </label>
        <label class="field">
          备注（选填）
          <textarea v-model="form.note" aria-label="备注（选填）" :maxlength="300" placeholder="填写备注" />
        </label>
      </view>
      <text v-if="note" class="notice form-error" role="alert">{{ note }}</text>
      <view class="control-row">
        <button role="button" tabindex="0" class="primary" @click="save">
          保存事项
        </button>
        <button role="button" tabindex="0" class="quiet" @click="closeEditor">
          取消
        </button>
      </view>
      <text class="hint">个人事项保存在本机。</text>
    </view>

    <template v-else>
      <AgendaWeekPlanner
        :mode="mode"
        :date="date"
        :today="today"
        :week-title="weekTitle"
        :week-summary="weekSummary"
        :can-add="ready && !storeError"
        @pick="setDate($event, mode === 'week' ? 'week' : 'day')"
        @day="setDate"
        @step="stepDay"
        @mode="setMode"
        @add="startEdit()"
      />

      <view class="schedule">
        <text v-if="pageNote" class="notice" role="status">{{ pageNote }}</text>
        <text v-if="!ready" class="notice" role="status">正在读取日程…</text>
        <text v-if="ready && !storeError && confirmedPersonalScope && personalLinkUnavailable" class="notice" role="status">当前日程找不到这项个人事项。</text>
        <view v-if="storeError || sourcesError" class="message">
          <text class="hint" role="status">{{ storeError || sourcesError }}</text>
          <button role="button" tabindex="0" class="quiet" @click="refresh">
            重新读取
          </button>
        </view>

        <view v-if="requestedId && ready && (requested || !refreshing)" class="activity-prompt">
          <template v-if="requested">
            <text class="source">校园活动</text>
            <text class="item-title">{{ requested.title }}</text>
            <text class="hint">{{ groupTitle(requested.date) }} · {{ requested.time || '全天' }}</text>
            <button v-if="!book.activities.includes(requestedId)" role="button" tabindex="0" class="primary" @click="toggleActivity(requestedId, true)">
              确认加入活动
            </button>
            <button v-else role="button" tabindex="0" class="quiet" @click="setDate(requested.date); requestedId = ''">
              查看已加入的活动
            </button>
          </template>
          <text v-else class="hint">活动尚未确认日期、已经结束或暂不可见。</text>
        </view>
        <view v-for="id in unavailable.filter(id => book.activities.includes(id))" :key="id" class="message">
          <text class="hint">已加入的活动已结束、变更为待定或不可见。</text>
          <button role="button" tabindex="0" class="quiet" @click="toggleActivity(id, false)">
            移除此记录
          </button>
        </view>

        <view v-if="ready && !storeError" class="date-list">
          <view v-for="group in dateGroups" :key="group.day" class="date-group">
            <view class="group-heading">
              <view class="group-label">
                <text class="group-date">{{ groupTitle(group.day) }}</text>
                <text v-if="group.day === today" class="today-label">今天</text>
              </view>
              <button v-if="mode === 'week'" role="button" tabindex="0" class="quiet group-add" :aria-label="`新建事项，${fullDate(group.day)}`" @click="startEdit(undefined, group.day)">
                ＋
              </button>
            </view>
            <view v-if="!group.rows.length && !refreshing && !sourcesError" class="empty">
              <text>这一天没有日程</text>
              <button v-if="nextDay" role="button" tabindex="0" class="quiet" @click="setDate(nextDay.day)">
                查看 {{ shortDate(nextDay.day) }}
              </button>
              <button v-else role="button" tabindex="0" class="quiet" @click="startEdit()">
                添加到这一天
              </button>
            </view>
            <view v-for="row in group.rows" :id="row.done !== undefined && row.id === visiblePersonalId ? 'agenda-personal-target' : undefined" :key="row.id" class="entry">
              <view class="time">
                <text class="start-time">{{ row.time || '全天' }}</text>
                <text v-if="row.end && row.end !== row.time" class="end-time">至 {{ row.end }}</text>
              </view>
              <view class="event-content" :class="{ finished: row.done }">
                <view v-if="row.done !== undefined" class="done-mark" aria-hidden="true" />
                <view class="item-meta">
                  <text class="source" :class="{ 'source-personal': row.done !== undefined, 'source-activity': row.id.startsWith('activity:') }">{{ row.label }}</text>
                  <text v-if="row.demo" class="hint">演示</text>
                  <text v-if="row.done" class="hint">已完成</text>
                  <text v-if="row.done !== undefined && row.id === visiblePersonalId" class="source source-personal" role="status">已定位</text>
                </view>
                <text class="item-title" :class="{ completed: row.done }">{{ row.title }}</text>
                <text v-if="row.place" class="item-detail">{{ row.place }}</text>
                <text v-if="row.note" class="item-detail memo">{{ row.note }}</text>
                <view class="item-controls">
                  <button v-if="row.done !== undefined" role="button" tabindex="0" class="item-button item-primary" :aria-label="(row.done ? '恢复，' : '完成，') + row.title" @click="mark(personalById.get(row.id)!)">
                    {{ row.done ? '恢复' : '完成' }}
                  </button>
                  <button v-if="row.url" role="button" tabindex="0" class="item-button item-primary" :aria-label="`查看来源，${row.title}`" @click="openSource(row.url)">
                    查看来源
                  </button>
                  <button v-if="!row.demo && !row.done && row.exportable !== false" role="button" class="item-button calendar-button" :disabled="exporting || calendarReceipts.get(row.id) === 'current'" :tabindex="exporting || calendarReceipts.get(row.id) === 'current' ? -1 : 0" @click="selectExport(row)">
                    {{ calendarReceipts.get(row.id) === 'current' ? '已添加到手机日历' : '添加到手机日历' }}
                  </button>
                  <button v-if="row.done !== undefined || row.id.startsWith('activity:')" role="button" tabindex="0" class="item-button more-button" :aria-label="`更多操作，${row.title}`" :aria-expanded="openActionsId === row.id" @click="toggleActions(row)">
                    更多
                  </button>
                </view>
                <view v-if="openActionsId === row.id" class="subpanel control-row study-reveal">
                  <template v-if="row.done !== undefined">
                    <button role="button" tabindex="0" class="quiet" @click="startEdit(personalById.get(row.id))">
                      {{ row.seriesId ? '编辑这次' : '编辑' }}
                    </button>
                    <button role="button" tabindex="0" class="quiet danger" @click="remove(personalById.get(row.id)!)">
                      {{ row.seriesId ? '取消这次' : '删除' }}
                    </button>
                  </template>
                  <button v-else role="button" tabindex="0" class="quiet danger" @click="toggleActivity(row.id.slice(9), false)">
                    移出日程
                  </button>
                </view>
                <view v-if="exportId === row.id" class="subpanel export">
                  <text class="hint">{{ row.seriesId ? '仅添加这一次。改期或取消后，请在手机日历中更新。' : '会将名称、时间和地点写入手机日历。' }}</text>
                  <text v-if="calendarReceipts.get(row.id) === 'changed'" class="hint">此项已修改，请先删除手机中的旧记录。</text>
                  <picker :range="row.time ? leadLabels : allDayLabels" :value="leadIndex" @change="leadIndex = Number($event.detail.value)">
                    <view class="picker-value picker-key" role="button" tabindex="0">
                      提醒 · {{ (row.time ? leadLabels : allDayLabels)[leadIndex] }} ▾
                    </view>
                  </picker>
                  <view class="control-row">
                    <button role="button" class="primary" :disabled="exporting" :tabindex="exporting ? -1 : 0" @click="exportRow(row)">
                      {{ exporting ? '正在写入…' : '写入手机日历' }}
                    </button>
                    <button role="button" tabindex="0" class="quiet" @click="exportId = ''">
                      取消
                    </button>
                  </view>
                </view>
                <text v-if="note && noteRowId === row.id" class="row-notice" role="status">{{ note }}</text>
                <button v-if="copyableId === row.id" role="button" tabindex="0" class="quiet" :aria-label="`复制日程信息，${row.title}`" @click="copyCalendarDetails(row)">
                  复制日程信息
                </button>
                <button v-if="noteRowId === row.id && calendarPermission?.settings && calendarPermission.message === note" role="button" tabindex="0" class="quiet" @click="openCalendarPermissionSettings">
                  {{ calendarPermission.settings === 'system' ? '打开手机设置' : '打开小程序设置' }}
                </button>
              </view>
            </view>
          </view>
          <text v-if="refreshing && !daysRows.length" class="notice" role="status">正在读取日程来源…</text>
          <view v-else-if="!dateGroups.length && !sourcesError" class="empty">
            <text>{{ mode === 'mine' ? '还没有新建、加入或关注的事项' : '这一周没有日程' }}</text>
            <button role="button" tabindex="0" class="quiet" @click="startEdit()">
              添加到 {{ shortDate(date) }}
            </button>
          </view>
        </view>
        <text v-if="ready && academic.timetableSource === 'pending' && mode !== 'mine'" class="footer-hint">{{ academic.unavailableTitle }}</text>
      </view>
    </template>
  </view>
</template>

<style scoped src="./agenda-controls.css"></style>

<style scoped src="../timetable/section-motion.css"></style>

<style scoped>
.agenda {
  min-height: 100vh;
  color: var(--ny-ink);
  background: var(--ny-paper);
  padding-bottom: calc(44rpx + env(safe-area-inset-bottom));
}
.editor, .schedule { box-sizing: border-box; max-width: 600px; margin: 0 auto; }
.group-heading, .group-label, .editor-row, .control-row, .message {
  display: flex;
  align-items: center;
}
.schedule { padding: 0 16px; }
.date-group { margin-bottom: 22rpx; }
.group-heading {
  justify-content: space-between;
  min-height: 50px;
  border-bottom: 1px solid var(--ny-line);
}
.group-label { flex-wrap: wrap; column-gap: 14rpx; }
.group-date { font-size: 16px; font-weight: 750; }
.today-label { font-size: 12px; font-weight: 650; color: var(--ny-purple); }
.agenda .group-add { width: 44px; padding: 0; font-size: 19px; }
.entry {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr);
  column-gap: 18rpx;
  padding: 22rpx 0 10rpx;
  border-bottom: 1px solid var(--ny-line);
}
.time { padding-top: 2rpx; color: var(--ny-ink); font-variant-numeric: tabular-nums; }
.start-time { display: block; font-size: 15px; font-weight: 700; }
.end-time { display: block; margin-top: 4rpx; color: var(--ny-ink-secondary); font-size: 11px; }
.event-content { position: relative; min-width: 0; padding-left: 18rpx; border-left: 2px solid var(--ny-line); }
.done-mark {
  position: absolute;
  top: 3px;
  left: -8px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  pointer-events: none;
  background: var(--ny-success);
  opacity: 0;
  transform: scale(.5);
}
.done-mark::before {
  content: '';
  position: absolute;
  top: 3px;
  left: 5px;
  width: 3px;
  height: 6px;
  border-right: 2px solid var(--ny-paper);
  border-bottom: 2px solid var(--ny-paper);
  transform: rotate(45deg);
}
.finished .done-mark { opacity: 1; transform: scale(1); }
.motion-on .done-mark {
  transition: transform 195ms cubic-bezier(.22,.95,.36,1.3), opacity var(--ny-motion-fast, 100ms);
}
.motion-on #agenda-personal-target { animation: arrive 950ms ease-out; }
@keyframes arrive {
  0%, 35% { background-color: var(--ny-surface-tint); }
  to { background-color: transparent; }
}
@media (prefers-reduced-motion: reduce) {
  .motion-on .done-mark { transition: none; }
  .motion-on #agenda-personal-target { animation: none; }
}
#agenda-personal-target .event-content { border-left-color: var(--ny-purple); }
.item-meta, .item-controls { display: flex; flex-wrap: wrap; align-items: center; column-gap: 14rpx; }
.item-meta { margin-bottom: 6rpx; }
.source { color: var(--ny-ink-secondary); font-size: 12px; font-weight: 600; }
.source-personal { color: var(--ny-purple); }
.source-activity { color: var(--ny-magenta); }
.item-title {
  display: block;
  color: var(--ny-ink);
  font-size: 16px;
  font-weight: 650;
  line-height: 1.45;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.item-title.completed { color: var(--ny-ink-secondary); text-decoration: line-through; }
.item-detail { display: block; margin-top: 6rpx; font-size: 13px; color: var(--ny-ink-secondary); overflow-wrap: anywhere; word-break: break-word; }
.memo { white-space: pre-wrap; }
.item-controls { margin-left: -8rpx; column-gap: 6rpx; }
.agenda .item-button { min-width: 44px; padding: 0 8rpx; font-size: 12px; }
.agenda .item-primary { font-weight: 700; }
.agenda .more-button { color: var(--ny-ink-secondary); }
.control-row { gap: 12rpx; flex-wrap: wrap; }
.subpanel { margin-bottom: 10rpx; padding: 8rpx 12rpx; background: var(--ny-surface); border-radius: 12rpx; }
.export { padding: 14rpx; }
.export .hint { display: block; margin-bottom: 4rpx; }
.agenda .danger { color: var(--ny-danger); }
.empty, .activity-prompt { display: flex; flex-direction: column; align-items: flex-start; gap: 8rpx; padding: 20rpx 0; }
.empty { align-items: center; gap: 12px; padding: 26px 0; color: var(--ny-ink-secondary); font-size: 14px; }
.agenda .empty button { padding: 0 16px; border-radius: 10px; background: var(--ny-surface-tint); }
.hint, .footer-hint, .notice, .row-notice {
  color: var(--ny-ink-secondary);
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.notice, .row-notice, .footer-hint { display: block; margin: 12rpx 0; }
.notice.form-error { color: var(--ny-danger); }
.notice.study-conflict { color: var(--ny-purple); font-weight: 600; }
.message { justify-content: space-between; gap: 12rpx; margin: 12rpx 0; }
.message button { flex-shrink: 0; }
.editor { padding: 16px; }
.editor-title { display: block; margin-bottom: 12rpx; font-size: 19px; font-weight: 750; }
.field { display: block; margin: 16rpx 0; font-size: 14px; }
.field input, .field textarea {
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-height: 44px;
  margin-top: 8rpx;
  padding: 12rpx 16rpx;
  border: 1px solid var(--ny-line);
  border-radius: 10rpx;
  background: var(--ny-surface);
  color: var(--ny-ink);
  font-size: 16px;
}
.field textarea { height: 92px; }
.editor-row { justify-content: space-between; min-height: 48px; border-bottom: 1px solid var(--ny-line); font-size: 14px; }
.picker-value { display: flex; align-items: center; min-height: 44px; color: var(--ny-purple); font-size: 13px; font-weight: 600; }
.agenda .options-button { margin-left: -16rpx; }
.editor > .control-row { margin: 12px 0; }
.editor > .control-row .primary { flex: 1; border-radius: 10px; font-size: 15px; }
.editor > .control-row .quiet { min-width: 70px; }
</style>
