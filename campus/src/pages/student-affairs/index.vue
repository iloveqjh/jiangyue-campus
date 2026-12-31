<script setup lang="ts">
import type {
  StudentAffair,
  StudentAffairCategory,
  StudentAffairTimeStatus,
} from '../../types/student-affairs'
import {
  onHide,
  onShow,
  onUnload,
} from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import {
  computed,
  onScopeDispose,
  ref,
} from 'vue'
import CampusState from '../../components/CampusState.vue'
import HomePinButton from '../../components/HomePinButton.vue'
import {
  AFFAIR_CATEGORIES,
  AFFAIR_TIME_STATUS_LABELS,
  AFFAIR_VERIFICATION_LABELS,
} from '../../data/student-affairs'
import { materialProposalEntry, materialProposalsEnabled } from '../../repositories/materials/proposal-entry'
import { useHomePreferences } from '../../stores/home-preferences'
import {
  useMaterialsStore,
} from '../../stores/materials'
import { normalizeSearchText } from '../../utils/campus-query'
import { tickMaterialClock } from '../../utils/material-display'
import { reducedMotion } from '../../utils/motion'
import {
  affairDeadlineHint,
  affairTimeStatus,
  formatAffairDate,
  sortStudentAffairs,
} from '../../utils/student-affairs'

const materials = useMaterialsStore()
const prefs = useHomePreferences()
const pinTarget = { kind: 'affairs' } as const
const entries = computed<StudentAffair[]>(() => materials.affairs)
async function refresh(force = true) {
  try {
    await (force ? materials.refresh() : materials.enterDirectory())
  }
  catch {
    /* store exposes the failure */
  }
}

const category = ref<StudentAffairCategory | 'all'>('all')
const timeFilter = ref<StudentAffairTimeStatus | 'all'>('all')
const keyword = ref('')
const now = ref(new Date())
const categories = computed(() => AFFAIR_CATEGORIES.filter(item => entries.value.some(affair => affair.category === item.value)))
const timeFilters: Array<{
  value: StudentAffairTimeStatus | 'all'
  label: string
}> = [
  {
    value: 'all',
    label: '全部安排',
  },
  {
    value: 'open',
    label: '进行中',
  },
  {
    value: 'upcoming',
    label: '即将开始',
  },
  {
    value: 'long-term',
    label: '长期办理',
  },
  {
    value: 'ended',
    label: '已截止',
  },
  {
    value: 'unknown',
    label: '时间待定',
  },
]
const isDemoOnly = computed(() => entries.value.length > 0 && entries.value.every(affair => affair.verificationStatus === 'demo'))
const hasUnverified = computed(() => entries.value.some(affair => affair.verificationStatus !== 'verified'))
const sorted = computed(() => sortStudentAffairs(entries.value, now.value))
const statuses = computed(() => new Map(entries.value.map(item => [item.id, affairTimeStatus(item, now.value)])))
const availableTimes = computed(() => {
  const values = new Set(statuses.value.values())
  return timeFilters.filter(item => item.value === 'all' || item.value === timeFilter.value || values.has(item.value))
})
const searchFields = computed(() => new Map(entries.value.map(affair => [
  affair.id,
  [affair.title, affair.summary, categoryLabel(affair.category), affair.applicableTo, affair.publisher, ...(affair.aliases ?? []), ...(affair.requirements ?? []), ...(affair.materials ?? [])]
    .map(value => normalizeSearchText(value || '')),
])))
const visibleAffairs = computed(() => {
  const search = normalizeSearchText(keyword.value)
  return sorted.value.filter(affair =>
    (category.value === 'all' || affair.category === category.value)
    && (timeFilter.value === 'all' || statuses.value.get(affair.id) === timeFilter.value)
    && (!search || searchFields.value.get(affair.id)?.some(value => value.includes(search))))
})
let clock: ReturnType<typeof setInterval> | undefined
function stopClock() {
  if (clock !== undefined)
    clearInterval(clock)
  clock = undefined
}

onShow(() => {
  prefs.refresh()
  void refresh(false)
  now.value = new Date()
  stopClock()
  clock = setInterval(() => {
    tickMaterialClock(now, new Date(), () => void refresh())
  }, 60000)
})
onHide(stopClock)
onUnload(stopClock)
onScopeDispose(stopClock)

function categoryLabel(value: StudentAffairCategory): string {
  return AFFAIR_CATEGORIES.find(item => item.value === value)?.label ?? '其他'
}

function openAffair(id: string) {
  uni.navigateTo({
    url: `/pages/student-affairs/detail?id=${encodeURIComponent(id)}`,
  })
}

function openServices() {
  const pages = getCurrentPages()
  if (pages[pages.length - 2]?.route === 'pages/services/index') {
    uni.navigateBack()
    return
  }
  uni.navigateTo({ url: '/pages/services/index' })
}
function resetFilters() {
  category.value = 'all'
  timeFilter.value = 'all'
  keyword.value = ''
}
function recommendAffair() {
  uni.navigateTo({ url: materialProposalEntry('affair') })
}
</script>

<template>
  <view class="affairs-page" :class="{ 'directory-motion': !reducedMotion }">
    <view class="filter-area">
      <view class="search-field">
        <WdIcon name="search-line" size="32rpx" />
        <input v-model="keyword" class="search-input" :maxlength="60" confirm-type="search" aria-label="搜索学生事务" placeholder="搜索事务、申请对象或材料" placeholder-class="search-placeholder">
        <button v-if="keyword" class="clear-search" hover-class="ny-pressed" aria-label="清空搜索" @click="keyword = ''">
          清除
        </button>
      </view>
      <scroll-view v-if="categories.length > 1 || category !== 'all'" class="category-scroll" scroll-x enable-flex>
        <view class="categories">
          <button class="category" :class="{ active: category === 'all' }" :aria-pressed="category === 'all'" @click="category = 'all'">
            全部
          </button>
          <button v-for="item in categories" :key="item.value" class="category" :class="{ active: category === item.value }" :aria-pressed="category === item.value" @click="category = item.value">
            {{ item.label }}
          </button>
        </view>
      </scroll-view>
    </view>

    <CampusState v-if="materials.loading" title="正在读取学生事务" tone="loading" />
    <CampusState v-else-if="materials.error" :title="materials.offline ? '当前离线，资料状态未确认' : '资料读取失败'" :description="`${materials.error} 最新状态未确认，暂不展示旧摘要。`" tone="error">
      <button class="ny-button" @click="refresh()">
        重试
      </button>
    </CampusState>
    <view v-else class="directory">
      <view class="directory-heading">
        <text>{{ isDemoOnly ? '事务示例' : '事务目录' }}</text>
        <HomePinButton :target="pinTarget" />
        <button v-if="materialProposalsEnabled" class="ny-button-secondary affair-proposal" hover-class="ny-pressed" @click="recommendAffair">
          <text>推荐资料</text>
        </button>
      </view>
      <text v-if="hasUnverified" class="notice">{{ isDemoOnly ? '以下为演示，实际申报请以学校通知为准。' : '请留意每项事务的核验状态，办理条件与时间以学校正式通知为准。' }}</text>
      <view v-if="availableTimes.length > 2 || timeFilter !== 'all'" class="time-filters">
        <button v-for="item in availableTimes" :key="item.value" class="time-filter" :class="{ selected: timeFilter === item.value }" :aria-pressed="timeFilter === item.value" @click="timeFilter = item.value">
          {{ item.label }}
        </button>
      </view>
      <text v-if="visibleAffairs.length > 1" class="count">{{ visibleAffairs.length }} 项 · 按办理时间排序</text>
      <button v-for="affair in visibleAffairs" :key="affair.id" class="affair-row" hover-class="ny-pressed" @click="openAffair(affair.id)">
        <view class="row-meta">
          <text class="category-label">{{ categoryLabel(affair.category) }}</text>
          <text class="verification">{{ AFFAIR_VERIFICATION_LABELS[affair.verificationStatus] }}</text>
        </view>
        <view class="title-line">
          <text class="affair-title">{{ affair.title }}</text>
          <WdIcon name="arrow-right" size="24rpx" />
        </view>
        <text class="summary">{{ affair.summary }}</text>
        <text v-if="affair.applicableTo" class="applicable">适用对象 · {{ affair.applicableTo }}</text>
        <view class="row-bottom">
          <text class="time-status" :class="{ ended: affairTimeStatus(affair, now) === 'ended' }">
            {{ AFFAIR_TIME_STATUS_LABELS[affairTimeStatus(affair, now)] }}
          </text>
          <text v-if="affair.deadline && formatAffairDate(affair.deadline)" class="deadline">
            {{ affair.verificationStatus === 'demo' ? '示例截止' : '截止' }} {{ formatAffairDate(affair.deadline) }}
          </text>
          <text v-else class="deadline">{{ affair.periodText || '查看办理说明' }}</text>
        </view>
        <text v-if="affair.verificationStatus === 'verified' && affairTimeStatus(affair, now) === 'open' && affairDeadlineHint(affair, now)" class="deadline-hint">{{ affairDeadlineHint(affair, now) }}</text>
      </button>
      <CampusState
        v-if="!visibleAffairs.length"
        :title="entries.length ? '没有符合条件的事务' : '暂未发布学生事务资料'"
        :description="entries.length ? '试试其他关键词或时间范围。' : '维护者核对来源、适用对象与时间后再发布，不展示虚构申报安排。'"
        icon="search-line"
      >
        <button v-if="entries.length" class="ny-button-secondary" @click="resetFilters">
          查看全部事务
        </button>
        <button v-else class="ny-button-secondary" @click="openServices">
          查校园服务
        </button>
      </CampusState>
    </view>

    <view v-if="visibleAffairs.length && !materials.error && !materials.loading" class="reading-guide">
      <text class="guide-label">办理前，先核对这三件事</text>
      <view class="guide-row">
        <text class="guide-number">01</text><text>是否符合申请对象与条件</text>
      </view>
      <view class="guide-row">
        <text class="guide-number">02</text><text>材料是否完整，时间是否有效</text>
      </view>
      <view class="guide-row">
        <text class="guide-number">03</text><text>正式通知中的受理渠道与要求</text>
      </view>
    </view>
  </view>
</template>

<style scoped src="../search/directory-field.css"></style>

<style scoped>
.affair-proposal { margin: 0; min-height: 44px; padding: 0 10px; font-size: 14px; text-align: center; }
.affairs-page { min-height: 100vh; padding-bottom: calc(56rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
button::after { border: 0; }
.notice { display: block; margin: 8px 0 0; padding: 10px 12px; border-radius: 12px; background: var(--ny-surface-tint); color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.65; }
.filter-area { padding: 12px 16px; }
.category-scroll { width: 100%; }
.directory { padding: 12px 16px 0; background: var(--ny-surface); }
.directory-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 0 12px; font-size: 17px; font-weight: 650; }
.directory-heading > text { margin-right: auto; }
.count { display: block; color: var(--ny-ink-secondary); font-size: 13px; }
.time-filters { display: flex; flex-wrap: wrap; gap: 4px; margin: 12px 0; }
.time-filter { display: flex; align-items: center; justify-content: center; flex: 1 0 31%; min-height: 44px; margin: 0; padding: 0; border-radius: 12px; background: var(--ny-paper); color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.4; font-weight: 500; }
.directory-motion .time-filter { transition: background-color var(--ny-motion-fast) var(--ny-motion-out); }
.time-filter.selected { background: var(--ny-surface-tint); color: var(--ny-purple); font-weight: 650; box-shadow: inset 0 0 0 1px var(--ny-purple); }
.affair-row { overflow-wrap: anywhere; font-weight: 400; margin: 0; padding: 30rpx 0 36rpx; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink); text-align: left; line-height: 1.5; }
.affair-row:last-child { border: 0; }
.affair-row .time-status { font-weight: 600; }
.row-meta { display: flex; align-items: center; gap: 16rpx; font-size: 13px; }
.category-label { color: var(--ny-purple); font-weight: 600; }
.verification { padding-left: 16rpx; border-left: 1rpx solid var(--ny-line); color: var(--ny-ink-tertiary); }
.title-line { display: flex; align-items: center; justify-content: space-between; gap: 20rpx; margin-top: 12rpx; }
.title-line :deep(.wd-icon) { color: var(--ny-ink-tertiary); }
.affair-title { min-width: 0; font-size: 17px; font-weight: 650; line-height: 1.5; }
.summary { display: block; margin-top: 10rpx; color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.75; }
.applicable { display: block; margin-top: 14rpx; color: var(--ny-ink-tertiary); font-size: 13px; line-height: 1.7; }
.row-bottom { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10rpx 20rpx; margin-top: 22rpx; font-size: 13px; }
.time-status { color: var(--ny-purple); }
.time-status.ended, .deadline { color: var(--ny-ink-tertiary); }
.deadline-hint { display: block; margin-top: 10rpx; color: var(--ny-magenta); font-size: 13px; font-weight: 600; }
.reading-guide { margin: 16px 16px 0; padding-top: 28rpx; border-top: 1rpx solid var(--ny-line); }
.guide-label { display: block; margin-bottom: 16rpx; font-size: 15px; font-weight: 600; }
.guide-row { display: flex; align-items: baseline; gap: 20rpx; padding: 12rpx 0; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.65; }
.guide-number { flex-shrink: 0; color: var(--ny-purple); font-size: 13px; font-weight: 600; letter-spacing: 2rpx; }
</style>
