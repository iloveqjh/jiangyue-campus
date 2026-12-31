<script setup lang="ts">
import type {
  CampusService,
  ServiceCategory,
} from '../../types/services'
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
import {
  SERVICE_CATEGORIES,
  SERVICE_DATA_STATUS_LABELS,
} from '../../data/services'
import { materialProposalEntry, materialProposalsEnabled } from '../../repositories/materials/proposal-entry'
import { shopFeatureAvailable } from '../../repositories/shops'
import {
  useMaterialsStore,
} from '../../stores/materials'
import { normalizeSearchText } from '../../utils/campus-query'
import { tickMaterialClock } from '../../utils/material-display'
import { reducedMotion } from '../../utils/motion'
import {
  commonServiceDate,
  serviceDateLabel,
  serviceSummary,
} from '../../utils/service-content'
import {
  openingStatus,
} from '../../utils/services'

const materials = useMaterialsStore()
const entries = computed<CampusService[]>(() => materials.services)
async function refresh(force = true) {
  try {
    await (force ? materials.refresh() : materials.enterDirectory())
  }
  catch {
    /* store exposes the failure */
  }
}

const category = ref<ServiceCategory | 'all'>('all')
const keyword = ref('')
const choosingFeedback = ref(false)
const feedbackHint = computed(() => {
  if (materials.backendMode === 'cloud')
    return '点选条目后填写反馈。'
  return materials.workshop
    ? '仅演示资料支持模拟纠错，反馈只保存在本机。'
    : '尚未连接共享纠错收件箱，暂时不能提交。'
})
const now = ref(new Date())
const categories = computed(() => SERVICE_CATEGORIES.filter(item => entries.value.some(service => service.category === item.value)))
const searchIndex = computed(() => new Map(entries.value.map(service => [
  service.id,
  [service.name, service.summary, service.openingText, service.location, service.phone, service.notes, categoryLabel(service.category), service.categoryLabel, ...(service.aliases || []), ...(service.sections || []).flatMap(section => [section.title, section.text])]
    .map(value => normalizeSearchText(value || '')),
])))
const visibleServices = computed(() => {
  const search = normalizeSearchText(keyword.value)
  return entries.value.filter(service => (category.value === 'all' || service.category === category.value)
    && (!search || searchIndex.value.get(service.id)?.some(field => field.includes(search))))
})
const sourceNote = computed(() => commonServiceDate(visibleServices.value))
let clock: ReturnType<typeof setInterval> | undefined
function stopClock() {
  if (clock !== undefined)
    clearInterval(clock)
  clock = undefined
}

onShow(() => {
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

function categoryLabel(value: ServiceCategory): string {
  return SERVICE_CATEGORIES.find(item => item.value === value)?.label ?? '校园服务'
}

function openService(id: string) {
  uni.navigateTo({
    url: choosingFeedback.value ? `/pages/materials/feedback?id=${encodeURIComponent(id)}` : `/pages/services/detail?id=${encodeURIComponent(id)}`,
  })
}

function openStudentAffairs() {
  uni.navigateTo({
    url: '/pages/student-affairs/index',
  })
}

function openShops() {
  uni.navigateTo({ url: '/pages/shops/index?scope=campus' })
}

function recommendService() {
  uni.navigateTo({ url: materialProposalEntry('service') })
}

function resetFilters() {
  keyword.value = ''
  category.value = 'all'
}

function chooseFeedback() {
  choosingFeedback.value = !choosingFeedback.value
}
</script>

<template>
  <view class="services-page" :class="{ 'directory-motion': !reducedMotion }">
    <view class="directory-tools">
      <view class="search-field">
        <WdIcon name="search-line" size="32rpx" />
        <input v-model="keyword" class="search-input" confirm-type="search" :maxlength="60" aria-label="搜索校园服务" placeholder="找服务、地点或设施" placeholder-class="search-placeholder">
        <button v-if="keyword" class="clear-search" hover-class="ny-pressed" aria-label="清空搜索" @click="keyword = ''">
          清除
        </button>
      </view>
      <view class="shortcuts">
        <button class="shortcut" hover-class="ny-pressed" @click="openStudentAffairs">
          学生事务 <WdIcon name="arrow-right" size="24rpx" />
        </button>
        <navigator class="shortcut" url="/pages/rooms/index" hover-class="ny-pressed">
          查空教室 <WdIcon name="arrow-right" size="24rpx" />
        </navigator>
        <button v-if="shopFeatureAvailable()" class="shortcut" hover-class="ny-pressed" @click="openShops">
          校内店铺 <WdIcon name="arrow-right" size="24rpx" />
        </button>
      </view>
      <scroll-view v-if="categories.length" class="category-scroll" scroll-x enable-flex>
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
    <CampusState v-if="materials.loading" title="正在读取校园服务" tone="loading" />
    <CampusState v-else-if="materials.error" :title="materials.offline ? '当前离线，资料状态未确认' : '资料读取失败'" :description="`${materials.error} 最新状态未确认，暂不展示旧摘要。`" tone="error">
      <button class="ny-button" @click="refresh()">
        重试
      </button>
    </CampusState>
    <view v-else class="directory">
      <view class="section-heading">
        <text>{{ choosingFeedback ? '选择资料' : keyword ? '搜索结果' : category === 'all' ? '校园日常' : categoryLabel(category) }}</text>
        <text class="count">{{ visibleServices.length }} 项</text>
        <button v-if="entries.length" class="feedback-link" hover-class="ny-pressed" :aria-pressed="choosingFeedback" @click="chooseFeedback">
          {{ choosingFeedback ? '取消选择' : '资料纠错' }}
        </button>
        <button v-if="materialProposalsEnabled && !choosingFeedback" class="ny-button-secondary recommend-entry" hover-class="ny-pressed" @click="recommendService">
          <text>推荐校园服务</text>
        </button>
      </view>
      <text v-if="choosingFeedback" class="local-note" role="status">{{ feedbackHint }}</text>
      <text v-if="sourceNote" class="local-note">{{ sourceNote }}{{ materials.backendMode === 'local' ? '仅本机可见。' : '' }}</text>
      <text v-else-if="materials.backendMode === 'local'" class="local-note">{{ materials.workshop ? '作者整理资料及已标注的本机演示' : '作者整理版本 · 未连接共享资料' }}</text>
      <button v-for="service in visibleServices" :key="service.id" class="service-row" hover-class="ny-pressed" @click="openService(service.id)">
        <view v-if="category === 'all'" class="service-category">
          {{ categoryLabel(service.category) }}
        </view>
        <view class="service-content">
          <view class="row-heading">
            <text class="service-name">{{ service.name }}</text>
            <WdIcon name="arrow-right" size="24rpx" />
          </view>
          <text v-if="service.openingText || service.summary" class="service-summary" :class="{ 'time-summary': service.openingText }">{{ serviceSummary(service) }}</text>
          <view v-if="!sourceNote || service.categoryLabel || service.location || (!service.openingText && service.openingHours?.length)" class="row-meta">
            <text v-if="service.categoryLabel && service.categoryLabel !== categoryLabel(service.category)">{{ service.categoryLabel }}</text>
            <text v-if="!sourceNote" class="data-status" :class="{ verified: service.dataStatus === 'verified' }">{{ SERVICE_DATA_STATUS_LABELS[service.dataStatus] }}</text>
            <text v-if="service.location" class="location">{{ service.location }}</text>
            <text v-if="!sourceNote">{{ serviceDateLabel(service) }}</text>
            <text v-if="!service.openingText && service.openingHours?.length" class="open-status" :class="{ available: openingStatus(service.openingHours, now).state === 'open' }">{{ openingStatus(service.openingHours, now).label }}</text>
          </view>
        </view>
      </button>
      <text v-if="visibleServices.length" class="local-note">营业与出行安排可能临时调整，请留意详情中的来源和日期。</text>
      <CampusState v-if="!visibleServices.length" :title="entries.length ? '没有符合条件的服务' : '暂未发布校园服务资料'" :description="entries.length ? '换个关键词或类别再找。' : undefined" icon="search-line">
        <button v-if="entries.length" class="ny-button-secondary" @click="resetFilters">
          查看全部服务
        </button>
      </CampusState>
    </view>
  </view>
</template>

<style scoped src="../search/directory-field.css"></style>

<style scoped>
.services-page { min-height: 100vh; padding-bottom: calc(64rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.directory-tools { padding: 12px 16px 0; }
.shortcuts { display: flex; gap: 8px; margin-top: 10px; }
.shortcut { display: flex; flex: 1; align-items: center; justify-content: center; gap: 4px; box-sizing: border-box; min-height: 44px; margin: 0; padding: 0; border-radius: 12px; background: var(--ny-surface-tint); color: var(--ny-purple); font-weight: 600; font-size: 14px; line-height: 1.4; }
.recommend-entry { min-height: 44px; margin: 0; padding: 0 10px; font-size: 13px; }
.category-scroll { box-sizing: border-box; width: 100%; }
.directory { padding: 8px 16px 16px; border-radius: 0 0 18px 18px; background: var(--ny-surface); }
.section-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 0 8px; font-size: 17px; font-weight: 650; }
.count { color: var(--ny-ink-secondary); font-size: 13px; font-weight: 400; }
.local-note { display: block; margin: 6px 0; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.6; }
.feedback-link { display: flex; align-items: center; justify-content: center; min-height: 44px; margin: 0 0 0 auto; padding: 0; background: transparent; color: var(--ny-purple); font-size: 13px; line-height: 1.5; }
.service-row { width: 100%; font-weight: 400; overflow-wrap: anywhere; display: flex; align-items: flex-start; gap: 22rpx; margin: 0; padding: 16px 0; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink); text-align: left; line-height: 1.5; }
.service-category { flex: none; min-width: 28px; text-align: center; padding: 4px 8px; border-radius: 8px; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 12px; font-weight: 600; }
.service-content { flex: 1; min-width: 0; }
.row-heading { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; }
.row-heading :deep(.wd-icon) { flex: none; color: var(--ny-ink-tertiary); }
.service-name { min-width: 0; font-size: 16px; font-weight: 650; }
.service-summary { display: block; margin-top: 8rpx; color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.65; white-space: pre-wrap; }
.time-summary { color: var(--ny-ink); font-variant-numeric: tabular-nums; }
.row-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 10rpx 16rpx; margin-top: 6px; color: var(--ny-ink-tertiary); font-size: 12px; }
.data-status { padding: 2rpx 10rpx; border-radius: 4rpx; background: var(--ny-surface-tint); color: var(--ny-ink-secondary); }
.data-status.verified, .open-status.available { color: var(--ny-success); }
.location { overflow-wrap: anywhere; }
</style>
