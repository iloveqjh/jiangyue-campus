<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type { Range, Slot } from './slots'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useAcademicRecords } from '../../services/academic-records'
import { useAcademicSession } from '../../stores/academic-preview-session'
import { useCampusAccount } from '../../stores/campus-account'
import { useCommunityStore } from '../../stores/community'
import { useTimetableStore } from '../../stores/timetable'
import { schoolClock } from '../../utils/academic-timetable'
import { saveActivityChoice, validDay, validDraft, validTime } from '../../utils/activity-choice'
import { approvedSnapshot, coverageIssue } from '../../utils/availability-public'
import { dateKey } from '../../utils/calendar'
import { reducedMotion } from '../../utils/motion'
import { localDate, scheduleForDate, sectionRange } from '../../utils/timetable'
import { pollDeadline, slotStart } from './poll'
import RangeEditor from './RangeEditor.vue'
import { groupSlots, prefillMarks, publicGroupSlots, rangeIssue, sampleDate, sampleGroups, templateGroups, templateSlots } from './slots'
import VotePanel from './VotePanel.vue'

const academic = useAcademicSession()
const records = useAcademicRecords(academic)
const timetable = useTimetableStore()
const account = useCampusAccount()
const community = useCommunityStore()
const today = dateKey(schoolClock(new Date()))
const range = reactive<Range>({ date: today, through: today, start: '13:00', end: '17:00', duration: 60 })
let keepDate = false
const tab = ref<'compare' | 'poll'>('compare')
const memberEntry = ref(false)
const sample = ref(false)
const sampleRange = reactive<Range>({ ...range, date: sampleDate, through: sampleDate })
const activeRange = computed(() => sample.value && tab.value === 'compare' ? sampleRange : range)
const schoolData = approvedSnapshot()
const schoolGroups = ref(!!schoolData?.groups.length)
const checkedAt = ref(Date.now())
const draft = ref('')
const selected = ref<string[]>([])
const groupsOpen = ref(true)
const gradeFilter = ref('')
const majorFilter = ref('')
const picked = ref<Slot>()
type PickSource = 'school' | 'template' | 'sample' | 'member'
const sourceOfPick = ref<PickSource>()
const pickedPast = computed(() => !!picked.value && sourceOfPick.value !== 'sample' && slotStart(picked.value) <= checkedAt.value)
const canAddToAgenda = computed(() => !!picked.value && !draft.value && sourceOfPick.value !== 'sample' && slotStart(picked.value) > checkedAt.value)
const expandedBlock = ref<Slot>()
const limit = ref(8)
const message = ref('')
const registration = ref('')
const localGuest = ref(false)
const pageRoot = ref<ComponentPublicInstance | HTMLElement>()
const validation = computed(() => rangeIssue(activeRange.value))
const roster = computed(() => schoolGroups.value ? schoolData?.groups : sample.value ? sampleGroups : undefined)
const gradeOptions = computed(() => ['全部年级', ...new Set(roster.value?.map(g => g.grade) || [])])
const byGrade = computed(() => roster.value?.filter(g => !gradeFilter.value || g.grade === gradeFilter.value))
const majorOptions = computed(() => ['全部专业', ...new Set(byGrade.value?.map(g => g.major) || [])])
const groups = computed(() => byGrade.value
  ? byGrade.value.filter(g => !majorFilter.value || g.major === majorFilter.value).map(g => ({ id: g.id, name: [g.grade, g.major, g.name].join(' · ') }))
  : templateGroups)
const groupResult = computed(() => schoolGroups.value && schoolData ? publicGroupSlots(schoolData, range, selected.value, checkedAt.value) : sample.value ? groupSlots(sampleRange, selected.value) : templateSlots(range, selected.value))
const rangeDeadline = computed(() => pollDeadline(range, Infinity))
const lastStart = computed(() => {
  const slots = tab.value === 'compare' ? groupResult.value.candidates : []
  return slots.length ? slotStart(slots[slots.length - 1]!) : rangeDeadline.value
})
const rangePast = computed(() => activeRange.value === range && !validation.value && lastStart.value <= checkedAt.value)
const selectedNames = computed(() => {
  const names = new Map((roster.value || templateGroups).map(group => [group.id, group.name]))
  const labels = selected.value.slice(0, 2).map(id => names.get(id) || id)
  return labels.join('、') + (selected.value.length > 2 ? `等 ${selected.value.length} 个班组` : '')
})
const resultDays = computed(() => {
  const days = new Map<string, Slot[]>()
  for (const slot of groupResult.value.commonRanges.slice(0, limit.value)) {
    const items = days.get(slot.date)
    if (items)
      items.push(slot)
    else
      days.set(slot.date, [slot])
  }
  return Array.from(days, ([date, blocks]) => ({ date, blocks }))
})
const expandedOptions = computed(() => {
  const block = expandedBlock.value
  return block
    ? groupResult.value.candidates.filter(slot => slot.date === block.date && slot.start >= block.start && slot.end <= block.end)
    : []
})
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const missingNames = computed(() => [...new Set(groupResult.value.missing.map(g => g.name))].join('、'))
const groupSource = computed(() => schoolGroups.value ? 'school' : sample.value ? 'sample' : 'template')
const schoolCoverageIssue = computed(() => schoolData && schoolGroups.value ? coverageIssue(schoolData, range.date, checkedAt.value) : '')
const scope = computed(() => {
  const identity = account.identity?.bindingId || (localGuest.value ? 'offline-guest' : community.loaded ? community.currentUser.id : '')
  return identity ? JSON.stringify([community.backendMode, community.backendEnvironment, identity]) : ''
})
let visible = false
let coverageTimer: ReturnType<typeof setTimeout> | undefined

function isGroupCandidate(slot: Slot) {
  return groupResult.value.candidates.some(s => s.date === slot.date && s.start === slot.start && s.end === slot.end)
}

function isPicked(slot: Slot) {
  return picked.value?.date === slot.date && picked.value.start === slot.start && picked.value.end === slot.end
}

function isExpanded(block: Slot) {
  return expandedBlock.value?.date === block.date && expandedBlock.value.start === block.start && expandedBlock.value.end === block.end
}

function dayLabel(value: string) {
  const date = localDate(value)
  return `${date.getMonth() + 1}月${date.getDate()}日 · ${weekdays[date.getDay()]}`
}

function clearPicked() {
  picked.value = undefined
  sourceOfPick.value = undefined
}

function toggleBlock(block: Slot) {
  expandedBlock.value = isExpanded(block) ? undefined : block
  clearPicked()
  message.value = ''
}

function invalidateExpiredChoice() {
  checkedAt.value = Date.now()
  if (picked.value && sourceOfPick.value === 'member' && slotStart(picked.value) <= checkedAt.value) {
    clearPicked()
    message.value = '已选时段已开始，请重新选择。'
  }
  if (picked.value && sourceOfPick.value === 'school' && !isGroupCandidate(picked.value)) {
    clearPicked()
    message.value = '已选时段超出有效资料，请重新选择。'
  }
}

function refreshCoverage() {
  clearTimeout(coverageTimer)
  invalidateExpiredChoice()
  if (!visible)
    return
  // 仅跟随尚未修改的默认范围。课表传来的日期和已经选定的时段允许回查。
  if (!keepDate && !picked.value && rangeDeadline.value <= checkedAt.value) {
    const day = schoolClock(new Date(checkedAt.value))
    const date = dateKey(day)
    if (pollDeadline({ ...range, date, through: date }, Infinity) <= checkedAt.value)
      day.setDate(day.getDate() + 1)
    range.date = range.through = dateKey(day)
  }
  const changes = [rangeDeadline.value]
  if (tab.value === 'compare' && schoolData && schoolGroups.value)
    changes.push(Date.parse(schoolData.verifiedAt), Date.parse(schoolData.validUntil))
  if (tab.value === 'compare' && !sample.value)
    changes.push(lastStart.value)
  if (picked.value && sourceOfPick.value !== 'sample')
    changes.push(slotStart(picked.value))
  const next = Math.min(...changes.filter(at => at > checkedAt.value))
  if (Number.isFinite(next))
    coverageTimer = setTimeout(refreshCoverage, Math.min(next - checkedAt.value, 2147483647))
}

function hide() {
  visible = false
  clearTimeout(coverageTimer)
}

function clearVoteChoice() {
  if (sourceOfPick.value === 'member')
    clearPicked()
}

watch([() => ({ ...activeRange.value }), selected, gradeFilter, majorFilter, tab], () => {
  clearPicked()
  expandedBlock.value = undefined
  limit.value = 8
  message.value = ''
}, { deep: true })
watch([() => range.start, () => range.end, () => range.duration], () => {
  keepDate = true
}, { flush: 'sync' })
watch([schoolGroups, tab, picked, selected, range], refreshCoverage)
watch(scope, clearVoteChoice)
onLoad((query) => {
  if (validDay(query?.date)) {
    keepDate = true
    range.date = range.through = query.date
  }
  if (validTime(query?.start) && validTime(query?.end) && query.start < query.end) {
    range.start = query.start
    range.end = query.end
  }
  if (validDraft(query?.draft))
    draft.value = query.draft
  if (query?.mode === 'poll') {
    tab.value = 'poll'
    memberEntry.value = query.role === 'member'
  }
})
onShow(() => {
  visible = true
  refreshCoverage()
  timetable.load()
  void academic.refresh()
})
onHide(hide)
onUnload(hide)
watch(tab, (current) => {
  if (current === 'poll' && !scope.value) {
    void community.initialize().catch(() => {
      registration.value = community.storageIssue || '尚未确认当前账号。'
    })
  }
}, { immediate: true })
function chooseData(demo: boolean, official = false) {
  if (sample.value === demo && schoolGroups.value === official)
    return
  sample.value = demo
  schoolGroups.value = official
  selected.value = []
  groupsOpen.value = true
  gradeFilter.value = ''
  majorFilter.value = ''
}
function chooseGrade(index: string | number) {
  gradeFilter.value = Number(index) ? gradeOptions.value[Number(index)] : ''
  majorFilter.value = ''
}
function chooseMajor(index: string | number) {
  majorFilter.value = Number(index) ? majorOptions.value[Number(index)] : ''
}
function toggle(id: string) {
  selected.value = selected.value.includes(id) ? selected.value.filter(value => value !== id) : [...selected.value, id]
}
function changeDay(field: 'date' | 'through', value: string) {
  const target = activeRange.value
  if (target === range)
    keepDate = true
  if (field === 'date' && (target.through === target.date || value > target.through))
    target.through = value
  target[field] = value
}
function choose(slot: Slot, source: PickSource) {
  if ((source === 'member' ? 'poll' : 'compare') !== tab.value)
    return
  invalidateExpiredChoice()
  if (source === 'member' && slotStart(slot) <= checkedAt.value) {
    clearPicked()
    message.value = '这个时段已开始，请重新选择。'
    return
  }
  if (source !== 'member' && !isGroupCandidate(slot)) {
    clearPicked()
    message.value = '这个时段无法按当前资料确认，请重新选择。'
    return
  }
  picked.value = { date: slot.date, start: slot.start, end: slot.end }
  sourceOfPick.value = source
  message.value = ''
}
function useTime() {
  invalidateExpiredChoice()
  if (!picked.value || !draft.value)
    return
  try {
    saveActivityChoice(draft.value, { ...picked.value, sample: sourceOfPick.value === 'sample' })
    uni.navigateBack({ fail: () => {
      message.value = '候选时段已保存，可返回原活动草稿。'
    } })
  }
  catch { message.value = '未能保存候选时段，请重试。' }
}
function openAgenda() {
  invalidateExpiredChoice()
  const slot = picked.value
  if (!canAddToAgenda.value || !slot)
    return
  uni.navigateTo({
    url: `/pages/agenda/index?date=${slot.date}&from=availability&start=${slot.start}&end=${slot.end}`,
    fail: () => { message.value = '未能打开日程，请重试。' },
  })
}
function rooms() {
  invalidateExpiredChoice()
  if (!picked.value)
    return
  const slot = picked.value
  const args = [`date=${slot.date}`, `start=${slot.start}`, `end=${slot.end}`, 'from=availability']
  if (sourceOfPick.value === 'sample')
    args.push('sample=1')
  if (draft.value)
    args.push(`draft=${encodeURIComponent(draft.value)}`)
  uni.navigateTo({ url: `/pages/rooms/index?${args.join('&')}` })
}
async function prefill(slots: Slot[]) {
  const busy = new Map<string, { start: string, end: string }[]>()
  const generation = academic.bindingGeneration
  const semesterId = timetable.activeSemesterId
  if (academic.timetableSource === 'pending' || (academic.timetableSource === 'legacy' && (!timetable.settings.setupCompleted || !timetable.mergedCourses.length)))
    throw new Error('当前没有已设置或已发布的本人课表，请手填。')
  if (academic.recordsScope === 'fixture')
    await academic.refreshRecords({ keepCurrent: true })
  if (generation !== academic.bindingGeneration || academic.timetableSource === 'pending')
    throw new Error('本人课表已变化，请重新预填或手填。')
  if (academic.timetableSource === 'legacy' && semesterId !== timetable.activeSemesterId)
    throw new Error('本机课表学期已变化，请重新预填或手填。')
  for (const date of new Set(slots.map(s => s.date))) {
    const d = localDate(date)
    const current = academic.timetableSource === 'published' ? academic.lessonsForDay(d) : undefined
    const schedule = current?.schedule || scheduleForDate(d, timetable.settings)
    if (schedule.week !== null)
      busy.set(date, current ? current.blocks : timetable.coursesOnDate(d).map(sectionRange))
  }
  return { marks: prefillMarks(slots, busy, records.value?.exams ?? []), hasExamData: !!records.value }
}

// #ifdef H5
function activateFromKeyboard(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (!target?.matches('uni-button[role="button"]:not([disabled]), .picker-key') || !['Enter', ' '].includes(event.key))
    return
  event.preventDefault()
  if (!event.repeat)
    target.click()
}

let keyboardRoot: HTMLElement | undefined
onMounted(() => {
  const root = pageRoot.value
  keyboardRoot = root instanceof HTMLElement ? root : root?.$el
  keyboardRoot?.addEventListener('keydown', activateFromKeyboard)
})
onBeforeUnmount(() => keyboardRoot?.removeEventListener('keydown', activateFromKeyboard))
// #endif

function showResults() {
  groupsOpen.value = false
  // #ifdef H5
  void nextTick(() => {
    keyboardRoot?.querySelector<HTMLElement>(validation.value ? '.range-editor .summary' : '.result-heading')?.focus()
  })
  // #endif
}
</script>

<template>
  <view ref="pageRoot" class="page" :class="{ 'page-with-selection': picked, 'motion-on': !reducedMotion }">
    <view class="main">
      <view class="mode-switch">
        <view class="mode-track" aria-hidden="true" :class="{ right: tab === 'poll' }" />
        <button role="button" tabindex="0" :class="{ active: tab === 'compare' }" :aria-pressed="tab === 'compare'" @click="tab = 'compare'">
          按课表找
        </button>
        <button role="button" tabindex="0" :class="{ active: tab === 'poll' }" :aria-pressed="tab === 'poll'" @click="tab = 'poll'">
          邀同学填报
        </button>
      </view>
      <template v-if="tab === 'compare'">
        <view class="group-card">
          <view class="section-head">
            <text class="section-title">{{ groupsOpen ? '选择班组' : '已选班组' }}</text>
            <button v-if="!groupsOpen" class="text-action" role="button" tabindex="0" :aria-expanded="groupsOpen" @click="groupsOpen = true">
              修改班组
            </button>
            <text v-else-if="selected.length" class="small-note" role="status">已选 {{ selected.length }} 项</text>
          </view>
          <template v-if="groupsOpen">
            <view class="source-options study-choices" aria-label="班组资料">
              <button v-if="schoolData?.groups.length" role="button" tabindex="0" :class="{ 'source-active': schoolGroups }" :aria-pressed="schoolGroups" @click="chooseData(false, true)">
                学校班组
              </button>
              <button role="button" tabindex="0" :class="{ 'source-active': !sample && !schoolGroups }" :aria-pressed="!sample && !schoolGroups" @click="chooseData(false)">
                本机专业模板
              </button>
              <button role="button" tabindex="0" :class="{ 'source-active': sample }" :aria-pressed="sample" @click="chooseData(true)">
                模拟班组
              </button>
            </view>
            <text v-if="schoolGroups && schoolData" class="small-note">{{ schoolData.source }} · {{ schoolData.campus }} · 核对 {{ schoolData.verifiedAt }} · 有效至 {{ schoolData.validUntil }}</text>
            <text v-else class="small-note">{{ sample ? '示例班组和课次，仅供体验。' : '按示例课表估算，请和同学确认实际安排。' }}</text>
            <view v-if="roster" class="group-filters">
              <picker :range="gradeOptions" :value="Math.max(0, gradeOptions.indexOf(gradeFilter))" @change="chooseGrade($event.detail.value)">
                <view class="filter-control picker-key" role="button" tabindex="0" :aria-label="`筛选年级，${gradeFilter || '全部年级'}`">
                  {{ gradeFilter || '全部年级' }} ›
                </view>
              </picker>
              <picker :range="majorOptions" :value="Math.max(0, majorOptions.indexOf(majorFilter))" @change="chooseMajor($event.detail.value)">
                <view class="filter-control picker-key" role="button" tabindex="0" :aria-label="`筛选专业，${majorFilter || '全部专业'}`">
                  {{ majorFilter || '全部专业' }} ›
                </view>
              </picker>
            </view>
            <view class="chips study-choices">
              <button v-for="g in groups" :key="g.id" role="button" tabindex="0" :class="{ 'group-selected': selected.includes(g.id) }" :aria-label="g.name" :aria-pressed="selected.includes(g.id)" @click="toggle(g.id)">
                <text class="group-mark" aria-hidden="true">{{ selected.includes(g.id) ? '✓' : '+' }}</text>
                <text>{{ g.name }}</text>
              </button>
            </view>
            <text v-if="!groups.length" class="small-note">这个筛选下没有班组，可以换个年级或专业。</text>
            <button v-if="selected.length" class="group-done" role="button" tabindex="0" @click="showResults">
              {{ validation ? '完成班组选择' : '查看连续空档' }}
            </button>
          </template>
          <template v-else>
            <text class="selected-names">{{ selectedNames }}</text>
            <text class="small-note">{{ schoolGroups ? schoolData?.source : sample ? '模拟班组，仅供体验' : '本机专业模板' }}</text>
          </template>
        </view>
        <RangeEditor :range="activeRange" :validation="validation" @date="changeDay" @time="(field, value) => activeRange[field] = value" @duration="activeRange.duration = $event" />
        <text v-if="rangePast" class="notice" role="status">开始时间已过，可回查或修改时间范围。</text>
        <text v-if="schoolCoverageIssue" class="notice">{{ schoolCoverageIssue }}。请选资料覆盖的日期，或邀同学填报。</text>
        <view v-if="selected.length && !validation" class="results">
          <view class="section-head">
            <text class="section-title result-heading" role="heading" aria-level="2" tabindex="-1">连续空档</text>
            <text v-if="groupResult.commonRanges.length" class="secondary-count">{{ groupResult.commonRanges.length }} 段</text>
          </view>
          <text v-if="groupResult.missing.length" class="notice">以下班组资料不足，无法确认共同空档。{{ missingNames }}。可请成员自行填报。</text>
          <text v-if="groupResult.uncoveredDates.length" class="notice">{{ groupResult.uncoveredDates.join('、') }} 缺少可核对的正常课表。</text>
          <text v-if="!resultDays.length" class="notice">没有可确认的连续时段。可更换日期、缩短活动或邀请成员填报。</text>
          <view v-if="resultDays.length" class="result-board">
            <text class="small-note">根据已知排课筛选，仍需向同学确认。</text>
            <view v-for="day in resultDays" :key="day.date" class="result-day">
              <text class="day-label">{{ dayLabel(day.date) }}</text>
              <view v-for="block in day.blocks" :key="block.start" class="result-range">
                <button class="range-option" :class="{ 'range-expanded': isExpanded(block) }" role="button" tabindex="0" :aria-label="`${dayLabel(block.date)} ${block.start} 至 ${block.end} 连续空档`" :aria-expanded="isExpanded(block)" @click="toggleBlock(block)">
                  <text class="range-clock">{{ block.start }}–{{ block.end }}</text>
                  <text class="range-hint" aria-hidden="true">{{ isExpanded(block) ? '收起' : rangePast ? '回查 ›' : '选时间 ›' }}</text>
                </button>
                <view v-if="isExpanded(block)" class="range-detail study-reveal">
                  <text class="small-note">选择 {{ activeRange.duration }} 分钟时段</text>
                  <view class="result-times study-choices">
                    <button v-for="slot in expandedOptions" :key="slot.start" class="option" role="button" tabindex="0" :class="{ 'option-selected': isPicked(slot) }" :aria-label="`${dayLabel(slot.date)} ${slot.start} 至 ${slot.end}`" :aria-pressed="isPicked(slot)" @click="choose(slot, groupSource)">
                      {{ slot.start }}–{{ slot.end }}
                    </button>
                  </view>
                </view>
              </view>
            </view>
            <button v-if="limit < groupResult.commonRanges.length" class="text-action more-times" role="button" tabindex="0" @click="limit += 8">
              更多空档
            </button>
          </view>
        </view>
      </template>
      <VotePanel v-else-if="scope" :key="scope" :scope="scope" :member-entry="memberEntry" :range="range" :prefill="prefill" :picked="picked" @choose="choose($event, 'member')" @invalidate-choice="clearVoteChoice">
        <template #range>
          <RangeEditor :range="range" :validation="validation" @date="changeDay" @time="(field, value) => range[field] = value" @duration="range.duration = $event" />
          <text v-if="rangePast" class="notice" role="status">开始时间已过，请修改时间范围。</text>
        </template>
      </VotePanel>
      <view v-else class="guest-card">
        <text class="small-note">{{ registration || '正在确认当前账号…' }} 访客投票保存在此设备。</text>
        <button class="primary-action" role="button" tabindex="0" @click="localGuest = true">
          用本机访客身份继续
        </button>
      </view>
      <text v-if="message && !picked" class="notice" role="status">{{ message }}</text>
    </view>
    <view v-if="picked" class="selection-dock study-reveal">
      <view class="dock-head">
        <text class="dock-time">已选 {{ dayLabel(picked.date) }} {{ picked.start }}–{{ picked.end }}</text>
        <button class="text-action" role="button" tabindex="0" @click="clearPicked">
          取消选择
        </button>
      </view>
      <text v-if="pickedPast" class="small-note" role="status">这个时段的开始时间已过，可重新选择。</text>
      <text v-else class="small-note">{{ sourceOfPick === 'member' ? '按已收到的答复，请核对到场人数。' : '请成员自行确认能否参加。' }}</text>
      <text v-if="message" class="small-note" role="status">{{ message }}</text>
      <view class="dock-actions">
        <button :class="draft || canAddToAgenda ? 'secondary-action' : 'primary-action'" role="button" tabindex="0" @click="rooms">
          查这个时段的教室
        </button>
        <button v-if="draft" class="primary-action" role="button" tabindex="0" @click="useTime">
          带回活动草稿
        </button>
        <button v-else-if="canAddToAgenda" class="primary-action" role="button" tabindex="0" @click="openAgenda">
          加入日程
        </button>
      </view>
    </view>
  </view>
</template>

<style scoped src="../timetable/section-motion.css"></style>

<style scoped>
.page {
  min-height: 100vh;
  box-sizing: border-box;
  padding: 12px 16px calc(42rpx + env(safe-area-inset-bottom));
  background: var(--ny-paper);
  color: var(--ny-ink);
}
.page-with-selection { padding-bottom: calc(170px + env(safe-area-inset-bottom)); }
.main { display: flex; flex-direction: column; gap: 22rpx; }
.page button { box-sizing: border-box; margin: 0; line-height: 1.35; }
.page button::after { border: 0; }
.page :deep([tabindex="0"]:focus-visible) { outline: 2px solid var(--ny-purple); outline-offset: -3px; }
.mode-track {
  position: absolute;
  top: 6rpx;
  bottom: 6rpx;
  left: 6rpx;
  width: calc(50% - 9rpx);
  border: 1px solid var(--ny-line);
  background: var(--ny-surface);
  border-radius: 14rpx;
  box-sizing: border-box;
  pointer-events: none;
}
.mode-track.right { transform: translateX(calc(100% + 6rpx)); }
.motion-on .mode-track { transition: transform var(--ny-motion-slide, 165ms) var(--ny-motion-ease, cubic-bezier(.22,.75,.25,1)); }
@media (prefers-reduced-motion: reduce) {
  .motion-on .mode-track { transition: none; }
}
.mode-switch {
  position: relative;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6rpx;
  padding: 6rpx;
  border-radius: 18rpx;
  background: var(--ny-surface-tint);
}
.mode-switch button {
  display: flex;
  min-height: 44px;
  align-items: center;
  justify-content: center;
  padding: 10rpx 8rpx;
  border: 1px solid transparent;
  border-radius: 14rpx;
  background: transparent;
  color: var(--ny-ink-secondary);
  font-size: 15px;
  font-weight: 650;
}
.mode-switch .active {
  color: var(--ny-purple);
}
.group-card, .guest-card, .result-board {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
  padding: 24rpx;
  border: 1px solid var(--ny-line);
  border-radius: 15px;
  background: var(--ny-surface);
}
.section-head, .dock-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14rpx;
}
.section-title { font-weight: 720; font-size: 18px; }
.small-note, .notice, .secondary-count {
  color: var(--ny-ink-secondary);
  font-size: 13px;
  line-height: 1.45;
}
.notice {
  display: block;
  padding: 16rpx 18rpx;
  border-left: 4rpx solid var(--ny-purple);
  border-radius: 12rpx;
  background: var(--ny-surface-tint);
}
.section-head .small-note { white-space: nowrap; }
.source-options {
  display: flex;
  flex-wrap: wrap;
  gap: 8rpx;
}
.source-options button, .text-action {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 10rpx 14rpx;
  border: 1px solid transparent;
  border-radius: 12rpx;
  background: transparent;
  color: var(--ny-ink-secondary);
  font-size: 14px;
  font-weight: 650;
}
.source-options .source-active {
  background: var(--ny-surface-tint);
  color: var(--ny-purple);
}
.text-action { flex-shrink: 0; color: var(--ny-purple); }
.group-filters, .chips, .result-times {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10rpx;
}
.filter-control {
  display: flex;
  min-height: 44px;
  box-sizing: border-box;
  align-items: center;
  padding: 12rpx;
  border-radius: 12rpx;
  background: var(--ny-surface-tint);
  font-size: 14px;
  line-height: 1.35;
}
.chips button {
  display: flex;
  min-height: 44px;
  justify-content: space-between;
  align-items: center;
  gap: 6rpx;
  padding: 10rpx 12rpx;
  border: 1px solid var(--ny-line);
  border-radius: 14rpx;
  background: var(--ny-surface);
  color: var(--ny-ink);
  text-align: left;
  font-size: 14px;
  font-weight: 600;
}
.chips button text:last-child {
  order: -1;
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}
.chips .group-selected, .result-times .option-selected {
  border-color: var(--ny-purple);
  background: var(--ny-surface-tint);
  color: var(--ny-purple);
}
.group-mark { flex-shrink: 0; color: var(--ny-purple); }
.group-done, .primary-action, .secondary-action {
  display: flex;
  min-height: 44px;
  justify-content: center;
  align-items: center;
  padding: 12rpx 16rpx;
  border: 1px solid transparent;
  border-radius: 15rpx;
  background: var(--ny-purple);
  color: var(--wot-button-main-color, #fff);
  font-size: 14px;
  font-weight: 650;
  text-align: center;
}
.secondary-action {
  border-color: var(--ny-line);
  background: var(--ny-surface-tint);
  color: var(--ny-purple);
}
.day-label {
  position: sticky;
  top: var(--window-top, 0px);
  z-index: 1;
  background: var(--ny-surface);
  padding: 4px 0;
}
.selected-names, .day-label { font-size: 15px; font-weight: 650; }
.results, .result-day {
  display: flex;
  flex-direction: column;
  gap: 12rpx;
}
.result-day + .result-day { padding-top: 14rpx; border-top: 1px solid var(--ny-line); }
.result-range {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--ny-line);
  border-radius: 16rpx;
  background: var(--ny-surface);
}
.range-option {
  display: flex;
  min-height: 52px;
  justify-content: space-between;
  align-items: center;
  gap: 12rpx;
  padding: 12rpx 18rpx;
  border: 0;
  border-left: 5rpx solid var(--ny-purple);
  border-radius: 0;
  background: var(--ny-surface-tint);
  color: var(--ny-ink);
  text-align: left;
}
.range-option.range-expanded { border-bottom: 1px solid var(--ny-line); }
@media (max-width: 350px) {
  .range-option .range-clock { font-size: 19px; }
  .result-times .option { font-size: 14px; }
}
.range-clock { font-size: 22px; line-height: 1.3; white-space: nowrap; font-variant-numeric: tabular-nums; font-weight: 750; }
.range-hint { flex-shrink: 0; color: var(--ny-purple); font-size: 13px; font-weight: 650; }
.range-detail { display: flex; flex-direction: column; gap: 10rpx; padding: 14rpx; }
.option {
  display: flex;
  min-height: 44px;
  justify-content: center;
  align-items: center;
  padding: 10rpx 6rpx;
  border: 1px solid var(--ny-line);
  border-radius: 14rpx;
  background: var(--ny-surface);
  color: var(--ny-ink);
  font-size: 16px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}
.more-times { align-self: center; }
.selection-dock {
  position: fixed;
  z-index: 3;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  flex-direction: column;
  gap: 8rpx;
  padding: 12rpx 28rpx calc(18rpx + env(safe-area-inset-bottom));
  border-top: 1px solid var(--ny-line);
  background: var(--ny-surface);
  box-shadow: 0 -8rpx 28rpx #26184314;
}
.dock-time { font-size: 14px; font-weight: 700; line-height: 1.35; }
.dock-actions { display: flex; gap: 10rpx; }
.dock-actions button { min-width: 0; flex: 1; }
</style>
