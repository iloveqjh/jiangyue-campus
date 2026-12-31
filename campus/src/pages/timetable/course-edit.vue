<script setup lang="ts">
import type { Course, CourseFields } from '../../types/timetable'
import { onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, reactive, ref } from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import { SECTION_TIMES, WEEKDAYS } from '../../data/timetable'
import { useCommunityStore } from '../../stores/community'
import { TimetableChangedError, useTimetableStore } from '../../stores/timetable'
import { getCanonicalCourseContext, navigateToCommunityContext, navigateToContextPublisher } from '../../utils/campus-context'
import { typeLabel } from '../../utils/community'
import { reducedMotion } from '../../utils/motion'
import { formatDate, formatWeeks, localDate, scheduleForDate, sectionRange, validLocalDateKey } from '../../utils/timetable'
import { cancelAssistantTask, finishAssistantTask, readAssistantCourseDraft } from '../assistant/tool-state'

const store = useTimetableStore()
const communityStore = useCommunityStore()
const editingId = ref('')
const openedSemesterId = ref('')
const semesterChanged = computed(() => !!openedSemesterId.value && openedSemesterId.value !== store.activeSemesterId)
const changedSemesterMessage = '当前学期已切换。请回课表，切回原学期后重新打开课程编辑。'
const missingCourse = ref(false)
const assistantTask = ref<string>()
const fromAssistant = computed(() => assistantTask.value !== undefined)
const draftUnavailable = ref(false)
let leaving = false
let savedReturn: ReturnType<typeof setTimeout> | undefined
const saving = ref(false)
const saveError = ref('')
const dateHint = ref('')
const concurrentChange = ref(false)
const reviewedCourse = ref<Course>()
const weekMode = ref<'all' | 'odd' | 'even' | 'custom'>('all')
const form = reactive({
  name: '',
  teacher: '',
  room: '',
  weekday: 1,
  startSection: 1,
  endSection: 2,
  weeks: [] as number[],
} satisfies CourseFields)
const weeksInSemester = computed(() => Array.from({ length: store.settings.totalWeeks }, (_, index) => index + 1))
const range = computed(() => sectionRange(form))
const selectedWeeks = computed(() => formatWeeks(form.weeks))
const editingCourse = computed(() => store.mergedCourses.find((item: Course) => item.id === editingId.value))
const editingTemplate = computed(() => editingCourse.value?.source === 'class-template')
const historicalWeeks = computed(() => form.weeks.filter(week => week > store.settings.totalWeeks))
const courseContext = computed(() => getCanonicalCourseContext(editingCourse.value, store.classProfile))
const recentDiscussions = computed(() => courseContext.value ? communityStore.getPostsByContext(courseContext.value).slice(0, 2) : [])

function showSelectedWeeks() {
  const same = (weeks: number[]) => weeks.length === form.weeks.length && weeks.every(week => form.weeks.includes(week))
  const weeks = weeksInSemester.value
  weekMode.value = same(weeks) ? 'all' : same(weeks.filter(week => week % 2 === 1)) ? 'odd' : same(weeks.filter(week => week % 2 === 0)) ? 'even' : 'custom'
}

onLoad(async (query) => {
  store.load()
  openedSemesterId.value = store.activeSemesterId
  form.weeks = [...weeksInSemester.value]
  if (query?.assistantTask !== undefined) {
    assistantTask.value = typeof query.assistantTask === 'string' ? query.assistantTask : ''
    const draft = readAssistantCourseDraft(assistantTask.value)
    if (!draft || query.id !== undefined) {
      draftUnavailable.value = true
      return
    }
    Object.assign(form, {
      name: draft.name ?? '',
      room: draft.location ?? '',
      weekday: draft.weekday ?? 0,
      startSection: draft.startPeriod ?? 0,
      endSection: draft.endPeriod ?? 0,
      weeks: [...(draft.weeks ?? [])],
    })
    showSelectedWeeks()
    return
  }
  let id = ''
  try {
    id = typeof query?.id === 'string' ? decodeURIComponent(query.id) : ''
  }
  catch {
    missingCourse.value = true
    return
  }
  if (!id) {
    if (validLocalDateKey(query?.date)) {
      const date = localDate(query.date)
      const schedule = scheduleForDate(date, store.settings)
      if (schedule.week === null) {
        dateHint.value = `${formatDate(date)} 不排普通课，请核对其他教学周的上课星期。`
      }
      else {
        form.weekday = schedule.weekday
        if (schedule.kind === 'makeup')
          dateHint.value = `${formatDate(date)} 补第 ${schedule.week} 周的${WEEKDAYS[schedule.weekday - 1]}课程。`
      }
    }
    return
  }
  editingId.value = id
  const course = store.mergedCourses.find((item: Course) => item.id === id)
  if (!course) {
    missingCourse.value = true
    return
  }
  Object.assign(form, {
    name: course.name,
    teacher: course.teacher || '',
    room: course.room || '',
    weekday: course.weekday,
    startSection: course.startSection,
    endSection: course.endSection,
    weeks: [...course.weeks],
  })
  showSelectedWeeks()
  try {
    await communityStore.initialize()
    if (courseContext.value)
      await communityStore.loadContext(courseContext.value)
  }
  catch { /* course editor remains available */ }
})

onShow(() => {
  if (fromAssistant.value && !saving.value && !readAssistantCourseDraft(assistantTask.value))
    draftUnavailable.value = true
})
onUnload(() => clearTimeout(savedReturn))

function setWeeks(mode: typeof weekMode.value) {
  weekMode.value = mode
  if (mode === 'all')
    form.weeks = [...weeksInSemester.value]
  else if (mode === 'odd')
    form.weeks = weeksInSemester.value.filter(week => week % 2 === 1)
  else if (mode === 'even')
    form.weeks = weeksInSemester.value.filter(week => week % 2 === 0)
}

function toggleWeek(week: number) {
  weekMode.value = 'custom'
  form.weeks = form.weeks.includes(week) ? form.weeks.filter(item => item !== week) : [...form.weeks, week].sort((a, b) => a - b)
}

function selectWeekday(event: { detail: { value: string | number } }) {
  form.weekday = Number(event.detail.value) + 1
}

function selectStart(event: { detail: { value: string | number } }) {
  form.startSection = Number(event.detail.value) + 1
  if (form.endSection > 0 && form.endSection < form.startSection)
    form.endSection = form.startSection
}

function selectEnd(event: { detail: { value: string | number } }) {
  form.endSection = Number(event.detail.value) + 1
}

function save() {
  if (saving.value)
    return
  if (semesterChanged.value) {
    saveError.value = changedSemesterMessage
    return
  }
  if (fromAssistant.value) {
    if (!readAssistantCourseDraft(assistantTask.value))
      draftUnavailable.value = true
    if (draftUnavailable.value || !store.settings.setupCompleted)
      return
  }
  saving.value = true
  saveError.value = ''
  try {
    if (concurrentChange.value && !reviewedCourse.value)
      throw new TimetableChangedError()
    if (missingCourse.value)
      throw new Error('课程不存在，请返回课表重试。')
    if (editingId.value) {
      store.updateCourse(editingId.value, form)
    }
    else {
      const courseId = store.addCourse(form)
      if (fromAssistant.value) {
        const course = store.personalCourses.find((item: Course) => item.id === courseId)!
        finishAssistantTask(assistantTask.value, {
          mode: 'course',
          courseId,
          name: course.name,
          weekday: course.weekday,
          startPeriod: course.startSection,
          endPeriod: course.endSection,
          weeks: [...course.weeks],
        })
      }
    }
  }
  catch (error) {
    if (error instanceof TimetableChangedError) {
      concurrentChange.value = true
      reviewedCourse.value = undefined
    }
    saving.value = false
    saveError.value = error instanceof Error ? error.message : '保存失败，请稍后重试。'
    uni.showToast({ title: saveError.value, icon: 'none', duration: 3500 })
    return
  }
  uni.showToast({ title: '已保存', icon: 'success' })
  // Keep the disabled button in place during an H5 double click so its
  // second press cannot land on a tab revealed by the return.
  if (fromAssistant.value && process.env.UNI_PLATFORM === 'h5')
    savedReturn = setTimeout(backToTimetable, 250)
  else
    backToTimetable()
}
function reviewCurrentCourse() {
  store.retryLoad()
  if (store.storageIssue || semesterChanged.value) {
    saveError.value = store.storageIssue || changedSemesterMessage
    return
  }
  const current = store.mergedCourses.find((item: Course) => item.id === editingId.value)
  if (editingId.value && !current) {
    saveError.value = '原课程已被移除，输入仍保留；请核对后另行新建。'
    return
  }
  reviewedCourse.value = current ? { ...current, weeks: [...current.weeks] } : undefined
  if (!editingId.value)
    concurrentChange.value = false
  saveError.value = '已重新读取课表，表单输入未改动；请核对最新资料后再决定是否保存。'
}

function backToTimetable() {
  if (leaving)
    return
  leaving = true
  uni.navigateBack({
    fail: () => {
      leaving = false
      if (fromAssistant.value)
        uni.switchTab({ url: '/pages/assistant/index' })
      else
        uni.redirectTo({ url: '/pages/timetable/index' })
    },
  })
}

function cancelDraft() {
  cancelAssistantTask(assistantTask.value)
  backToTimetable()
}

function openLocalTimetable() {
  uni.navigateTo({ url: '/pages/timetable/index?source=legacy' })
}

function openDiscussion(postId: string) {
  uni.navigateTo({ url: `/pages/community/post-detail?id=${encodeURIComponent(postId)}` })
}

function openAllDiscussions() {
  if (courseContext.value)
    navigateToCommunityContext(courseContext.value)
}

function askClassmates() {
  if (courseContext.value)
    navigateToContextPublisher(courseContext.value, communityStore)
}
</script>

<template>
  <view class="editor" :class="{ 'motion-on': !reducedMotion }">
    <CampusHeader :title="editingId ? '编辑课程' : '添加课程'" :description="fromAssistant ? '核对后保存到本机课表。' : editingTemplate ? '按你的实际安排调整，专业原始课表会保留。' : ''" />
    <CampusState v-if="draftUnavailable" title="课程草稿已失效" description="返回小粤可重新填写这门课。" tone="error">
      <button class="ny-button" @click="backToTimetable">
        返回小粤
      </button>
    </CampusState>
    <CampusState v-else-if="store.storageIssue || missingCourse" title="暂时无法编辑课程" :description="store.storageIssue || '这门课程已不存在或已被移除，请回到课表重新选择。'" tone="error">
      <button class="ny-button" @click="fromAssistant ? openLocalTimetable() : backToTimetable()">
        返回课表
      </button>
    </CampusState>
    <CampusState v-else-if="fromAssistant && !store.settings.setupCompleted" title="先建立本机课表" description="在课表页选择专业或点「先创建空课表」，再返回这里保存。">
      <button class="ny-button" @click="openLocalTimetable">
        去建本机课表
      </button>
      <button class="ny-link" @click="cancelDraft">
        取消
      </button>
    </CampusState>
    <template v-else>
      <view class="editor-body">
        <view class="form-section">
          <view class="section-heading">
            <text class="section-index">01</text><text class="section-title">课程信息</text><text class="required-note">* 为必填</text>
          </view>
          <view class="field">
            <text class="label">课程名称 <text class="required">*</text></text>
            <input v-model="form.name" class="ny-field" :maxlength="60" placeholder="例如：高等数学" placeholder-class="field-placeholder">
          </view>
          <view class="field-pair">
            <view class="field">
              <text class="label">授课教师</text>
              <input v-model="form.teacher" class="ny-field" :maxlength="40" placeholder="选填" placeholder-class="field-placeholder">
            </view>
            <view class="field">
              <text class="label">上课地点</text>
              <input v-model="form.room" class="ny-field" :maxlength="60" placeholder="例如：博学楼 301" placeholder-class="field-placeholder">
            </view>
          </view>
        </view>

        <view class="form-section">
          <view class="section-heading">
            <text class="section-index">02</text><text class="section-title">上课时间</text>
          </view>
          <view class="field">
            <text class="label">星期 <text class="required">*</text></text>
            <picker :range="WEEKDAYS" :value="Math.max(0, form.weekday - 1)" @change="selectWeekday">
              <view class="ny-field picker-value">
                <text>{{ WEEKDAYS[form.weekday - 1] || '选择星期' }}</text><WdIcon name="arrow-down" size="25rpx" />
              </view>
            </picker>
            <text v-if="dateHint" class="field-help">{{ dateHint }}</text>
          </view>
          <view class="field-pair">
            <view class="field">
              <text class="label">开始节次 <text class="required">*</text></text>
              <picker :range="SECTION_TIMES.map(item => `第${item.section}节 · ${item.start}`)" :value="Math.max(0, form.startSection - 1)" @change="selectStart">
                <view class="ny-field picker-value">
                  <view><text>{{ form.startSection ? `第 ${form.startSection} 节` : '选择开始节次' }}</text><text v-if="form.startSection" class="picker-time">{{ range.start }}</text></view><WdIcon name="arrow-down" size="23rpx" />
                </view>
              </picker>
            </view>
            <view class="field">
              <text class="label">结束节次 <text class="required">*</text></text>
              <picker :range="SECTION_TIMES.map(item => `第${item.section}节 · ${item.end}`)" :value="Math.max(0, form.endSection - 1)" @change="selectEnd">
                <view class="ny-field picker-value">
                  <view><text>{{ form.endSection ? `第 ${form.endSection} 节` : '选择结束节次' }}</text><text v-if="form.endSection" class="picker-time">{{ range.end }}</text></view><WdIcon name="arrow-down" size="23rpx" />
                </view>
              </picker>
            </view>
          </view>
          <text class="field-help">保存时会检查课程冲突，避免与已有课程重叠。</text>
        </view>

        <view class="form-section">
          <view class="section-heading">
            <text class="section-index">03</text><text class="section-title">教学周次</text><text class="required">*</text>
          </view>
          <view class="preset-row">
            <button v-for="mode in (['all', 'odd', 'even', 'custom'] as const)" :key="mode" class="preset" :class="{ active: weekMode === mode }" @click="setWeeks(mode)">
              {{ { all: '每周', odd: '单周', even: '双周', custom: '自定义' }[mode] }}
            </button>
          </view>
          <view class="week-summary">
            <WdIcon name="calendar-line" size="28rpx" /><text>{{ selectedWeeks }}</text>
          </view>
          <text v-if="historicalWeeks.length" class="field-help">历史第 {{ historicalWeeks.join('、') }} 周超出本学期，将按原周次保留；修改其他信息可直接保存。若重新选择周次，请核对后调整到本学期范围。</text>
          <view v-if="weekMode === 'custom'" class="week-grid study-choices study-reveal">
            <button v-for="week in weeksInSemester" :key="week" class="week-chip" :class="{ selected: form.weeks.includes(week) }" :aria-label="`第${week}周，${form.weeks.includes(week) ? '已选择' : '未选择'}`" @click="toggleWeek(week)">
              {{ week }}
            </button>
          </view>
          <text v-if="weekMode === 'custom'" class="field-help">点击周次选择或取消，至少选择一周。</text>
        </view>

        <view v-if="saveError" class="save-error" role="alert">
          <WdIcon name="exclamation-circle" size="30rpx" /><text>{{ saveError }}</text>
        </view>
        <view v-if="concurrentChange" class="form-section">
          <button class="ny-button-secondary" @click="reviewCurrentCourse">
            重新读取课表，保留当前输入
          </button>
          <text v-if="reviewedCourse" class="field-help">最新已保存：{{ reviewedCourse.name }} · {{ reviewedCourse.teacher || '教师未填' }} · {{ reviewedCourse.room || '地点未填' }} · {{ WEEKDAYS[reviewedCourse.weekday - 1] }} · 第 {{ reviewedCourse.startSection }}—{{ reviewedCourse.endSection }} 节 · {{ formatWeeks(reviewedCourse.weeks) }}</text>
        </view>

        <view v-if="courseContext" class="discussion">
          <view class="discussion-heading">
            <view><text class="section-title">这门课的讨论</text><text class="discussion-course">{{ courseContext.title }}</text></view>
            <button class="discussion-all" @click="openAllDiscussions">
              全部<WdIcon name="arrow-right" size="23rpx" />
            </button>
          </view>
          <text v-if="communityStore.storageIssue" class="discussion-empty">讨论暂时无法读取，课程仍可正常编辑。</text>
          <view v-else-if="recentDiscussions.length" class="discussion-list">
            <button v-for="post in recentDiscussions" :key="post.id" class="discussion-item" @click="openDiscussion(post.id)">
              <text class="discussion-kind">{{ typeLabel(post.type) }}</text><text class="discussion-content">{{ post.content }}</text><WdIcon name="arrow-right" size="23rpx" />
            </button>
          </view>
          <text v-else class="discussion-empty">还没有相关讨论，有问题时可以来这里问问同学。</text>
          <button class="ny-button-secondary ask-button" @click="askClassmates">
            问问同学
          </button>
        </view>
      </view>
      <view class="save-dock">
        <button v-if="fromAssistant" class="ny-link" :disabled="saving" @click="cancelDraft">
          取消
        </button>
        <view v-else class="save-summary">
          <text>{{ WEEKDAYS[form.weekday - 1] }} · {{ range.start }}—{{ range.end }}</text><text class="save-weeks">已选 {{ form.weeks.length }} 个教学周</text>
        </view>
        <button class="ny-button save-button" :disabled="saving" @click="save">
          {{ saving ? '保存中…' : '保存课程' }}
        </button>
      </view>
    </template>
  </view>
</template>

<style scoped src="../timetable/section-motion.css"></style>

<style scoped>
.editor { box-sizing: border-box; min-height: 100vh; background: var(--ny-paper); color: var(--ny-ink); }
.editor-body { padding: 10rpx 36rpx calc(190rpx + env(safe-area-inset-bottom)); }
.form-section { padding: 30rpx 0 32rpx; border-bottom: 1rpx solid var(--ny-line); }
.section-heading { display: flex; align-items: center; gap: 14rpx; margin-bottom: 26rpx; }
.section-index { color: var(--ny-purple); font-size: 21rpx; letter-spacing: 1rpx; font-weight: 600; }
.section-title { display: block; color: var(--ny-ink); font-size: 30rpx; font-weight: 700; line-height: 1.5; }
.required-note { margin-left: auto; color: var(--ny-ink-secondary); font-size: 12px; }
.required { color: var(--ny-magenta); font-size: 23rpx; }
.field { min-width: 0; }
.field + .field-pair { margin-top: 24rpx; }
.label { display: block; margin-bottom: 12rpx; color: var(--ny-ink-secondary); font-size: 24rpx; }
.ny-field { min-height: 44px; height: 94rpx; line-height: 1.5; }
.field-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20rpx; }
.picker-value { display: flex; align-items: center; justify-content: space-between; gap: 8rpx; height: auto; color: var(--ny-ink); }
.picker-time { display: block; margin-top: 5rpx; color: var(--ny-ink-secondary); font-size: 23rpx; }
.field-help { display: block; margin-top: 20rpx; color: var(--ny-ink-secondary); font-size: 23rpx; line-height: 1.75; }
.preset-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10rpx; }
.preset { width: 100%; min-height: 44px; margin: 0; padding: 20rpx 4rpx; border: 1rpx solid var(--ny-line); border-radius: 12rpx; background: var(--ny-surface); color: var(--ny-ink-secondary); font-size: 25rpx; line-height: 1.6; font-weight: 500; }
.preset.active { border-color: var(--ny-purple); background: var(--ny-purple); color: #fff; font-weight: 650; }
.week-summary { display: flex; align-items: flex-start; gap: 12rpx; margin-top: 26rpx; color: var(--ny-purple); font-size: 24rpx; line-height: 1.7; }
.week-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12rpx; margin-top: 24rpx; }
.week-chip { width: 100%; min-height: 44px; margin: 0; padding: 17rpx 0; border: 1rpx solid var(--ny-line); border-radius: 10rpx; background: var(--ny-surface); color: var(--ny-ink-secondary); font-size: 26rpx; line-height: 1.7; font-weight: 500; }
.week-chip.selected { border-color: var(--ny-purple); background: var(--ny-surface-tint); color: var(--ny-purple); font-weight: 650; }
.save-error { display: flex; align-items: flex-start; gap: 14rpx; margin-top: 26rpx; padding: 24rpx; border: 1rpx solid var(--ny-danger); border-radius: 12rpx; color: var(--ny-danger); font-size: 25rpx; line-height: 1.7; }
.discussion { padding-top: 36rpx; }
.discussion-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 20rpx; }
.discussion-heading > view { flex: 1; min-width: 0; }
.discussion-course { display: block; margin-top: 6rpx; color: var(--ny-ink-secondary); font-size: 22rpx; overflow-wrap: anywhere; }
.discussion-all { display: flex; flex-shrink: 0; align-items: center; gap: 6rpx; min-height: 80rpx; margin: -10rpx 0 0; padding: 16rpx 0 16rpx 12rpx; background: transparent; color: var(--ny-purple); font-size: 24rpx; line-height: 1.8; font-weight: 500; }
.discussion-list { margin-top: 22rpx; border-top: 1rpx solid var(--ny-line); }
.discussion-item { display: flex; align-items: center; gap: 14rpx; width: 100%; min-height: 92rpx; margin: 0; padding: 22rpx 0; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink-tertiary); text-align: left; line-height: 1.7; font-weight: 400; }
.discussion-kind { flex-shrink: 0; color: var(--ny-purple); font-size: 21rpx; }
.discussion-content { flex: 1; min-width: 0; overflow: hidden; color: var(--ny-ink); font-size: 25rpx; text-overflow: ellipsis; white-space: nowrap; }
.discussion-empty { display: block; margin-top: 24rpx; color: var(--ny-ink-secondary); font-size: 24rpx; line-height: 1.8; }
.ask-button { margin-top: 26rpx; }
.save-dock { position: fixed; z-index: 10; right: 0; bottom: 0; left: 0; display: flex; align-items: center; gap: 20rpx; box-sizing: border-box; padding: 22rpx 36rpx calc(22rpx + env(safe-area-inset-bottom)); border-top: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.save-summary { flex: 1; min-width: 0; color: var(--ny-ink); font-size: 23rpx; line-height: 1.6; }
.save-weeks { display: block; margin-top: 4rpx; color: var(--ny-ink-secondary); font-size: 21rpx; }
.save-button { flex-shrink: 0; min-width: 218rpx; }
@media (prefers-color-scheme: dark) {
  .preset.active { color: #241332; }
}
</style>
