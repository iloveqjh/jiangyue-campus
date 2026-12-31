<script setup lang="ts">
import type { NearbyCategory, NearbyPlace } from '../../types/nearby'
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, ref } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { materialsPreviewEnabled } from '../../repositories/materials'
import { materialProposalEntry, materialProposalsEnabled } from '../../repositories/materials/proposal-entry'
import { shopFeatureAvailable } from '../../repositories/shops'
import { useMaterialsStore } from '../../stores/materials'
import { useDayRefresh } from '../../utils/day-refresh'
import { reducedMotion } from '../../utils/motion'
import { NEARBY_CATEGORIES, nearbyEvidenceLabel, nearbyRouteSummary } from '../../utils/nearby'

const materials = useMaterialsStore()
const category = ref<NearbyCategory | 'all'>('all')
const entries = computed<NearbyPlace[]>(() => materials.nearby)
const categories = computed(() => NEARBY_CATEGORIES.filter(item => entries.value.some(place => place.category === item.value)))
const visible = computed(() => entries.value.filter(place => category.value === 'all' || place.category === category.value))
const dayRefresh = useDayRefresh(refresh)
onShow(() => {
  dayRefresh.start()
  void refresh(false)
})
onHide(dayRefresh.stop)
onUnload(dayRefresh.stop)
async function refresh(force = true) {
  try {
    await (force ? materials.refresh() : materials.enterDirectory())
  }
  catch { /* store keeps failure separate from an empty directory */ }
}
function open(id: string) {
  uni.navigateTo({ url: `/pages/nearby/detail?id=${encodeURIComponent(id)}` })
}
function openShops() {
  uni.navigateTo({ url: '/pages/shops/index?scope=nearby' })
}
function recommendPlace() {
  uni.navigateTo({ url: materialProposalEntry('nearby') })
}
function openSearch() {
  const pages = getCurrentPages()
  if (pages[pages.length - 2]?.route === 'pages/search/index') {
    uni.navigateBack()
    return
  }
  uni.redirectTo({ url: '/pages/search/index' })
}
</script>

<template>
  <view class="nearby-page">
    <view class="nearby-actions">
      <text class="heading">周边去处</text>
      <button v-if="shopFeatureAvailable()" class="ny-button-secondary shops-entry" @click="openShops">
        探店
      </button>
      <button v-if="materialProposalsEnabled" class="ny-button-secondary recommend-entry" hover-class="ny-pressed" @click="recommendPlace">
        <text>推荐周边去处</text>
      </button>
    </view>
    <view v-if="materialsPreviewEnabled" class="intro preview">
      隔离预览：以下为合成测试条目，不对应真实地点，不是已发布推荐。
    </view>
    <view v-if="materials.backendMode === 'local' && !materialsPreviewEnabled && !materials.workshop" class="intro">
      本地模式尚无正式周边条目。
    </view>
    <CampusState v-if="materials.loading" title="正在更新周边资料" tone="loading" />
    <CampusState v-else-if="materials.error" :title="materials.offline ? '当前离线，周边状态未确认' : '周边资料读取失败'" :description="`${materials.error} 暂不展示未经刷新确认的旧交通或预算信息。`" tone="error">
      <button class="ny-button" @click="refresh()">
        重新读取
      </button>
    </CampusState>
    <template v-else>
      <view v-if="(categories.length > 1 && entries.length > 3) || category !== 'all'" class="filters" :class="{ 'filter-motion': !reducedMotion }">
        <button hover-class="ny-pressed" :aria-pressed="category === 'all'" :class="{ active: category === 'all' }" @click="category = 'all'">
          全部去处
        </button><button v-for="item in categories" :key="item.value" hover-class="ny-pressed" :aria-pressed="category === item.value" :class="{ active: category === item.value }" @click="category = item.value">
          {{ item.label }}
        </button>
      </view>
      <view v-if="visible.length" class="directory">
        <button v-for="place in visible" :key="place.id" class="place-row" hover-class="ny-pressed" @click="open(place.id)">
          <view class="place-heading">
            <text class="title">{{ place.name }}</text>
            <WdIcon name="arrow-right" size="16px" />
          </view>
          <text class="category">{{ place.categoryLabel || NEARBY_CATEGORIES.find(item => item.value === place.category)?.label }} · {{ nearbyEvidenceLabel(place) }}</text>
          <text v-if="place.summary" class="summary">{{ place.summary }}</text>
          <text v-if="place.departurePoint || place.outbound || place.travelTime" class="meta">{{ nearbyRouteSummary(place) }}</text>
          <text v-if="place.budget" class="meta">预算 · {{ place.budget }}</text>
        </button>
      </view>
      <CampusState v-else :title="entries.length ? '当前分类没有可用资料' : '周边资料尚未发布'" :description="entries.length ? '可查看其他分类。' : undefined">
        <button v-if="entries.length" class="ny-button-secondary" @click="category = 'all'">
          查看全部
        </button>
      </CampusState>
    </template>
    <view class="footer">
      <button class="ny-button-secondary" @click="openSearch">
        查校园资料
      </button>
    </view>
  </view>
</template>

<style scoped>
.nearby-page { min-height: 100vh; padding-bottom: calc(56rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.nearby-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 16px; }
.heading { margin-right: auto; font-size: 18px; font-weight: 650; }
.shops-entry, .recommend-entry { margin: 0; min-height: 44px; padding: 0 10px; font-size: 14px; }
.intro { padding: 0 16px 24rpx; color: var(--ny-ink-secondary); font-size: 24rpx; line-height: 1.8; }
.preview { color: var(--ny-purple); font-weight: 600; }
.filters { display: flex; flex-wrap: wrap; gap: 12rpx; padding: 0 16px 24rpx; }
.filters button { display: flex; align-items: center; justify-content: center; min-height: 44px; margin: 0; padding: 12rpx 20rpx; background: var(--ny-surface); color: var(--ny-ink-secondary); font-size: 24rpx; line-height: 1.8; }
.filter-motion button { transition: background-color var(--ny-motion-fast) var(--ny-motion-out); }
.filters .active { background: var(--ny-surface-tint); color: var(--ny-purple); }
.directory { margin: 0 16px; padding: 0 16px; border: 1px solid var(--ny-line); border-radius: 18px; background: var(--ny-surface); }
.place-row:last-child { border-bottom: 0; }
.place-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.place-heading :deep(.wd-icon) { flex: none; color: var(--ny-ink-tertiary); }
.place-row { overflow-wrap: anywhere; font-weight: 400; width: 100%; margin: 0; padding: 32rpx 0; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink); text-align: left; line-height: 1.8; }
.category { display: block; color: var(--ny-purple); font-size: 13px; }
.title { min-width: 0; display: block; font-size: 17px; font-weight: 650; }
.summary { display: -webkit-box; margin-top: 8px; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 3; color: var(--ny-ink-secondary); font-size: 14px; }
.meta { display: block; margin-top: 12rpx; color: var(--ny-ink-tertiary); font-size: 13px; }
.footer { padding: 30rpx 16px; }
button::after { border: 0; }
</style>
