<script setup lang="ts">
import type { ShopStore } from '../../repositories/shops'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, ref } from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import { allMaterialPages } from '../../repositories/materials/load-all'
import { shopDetailUrl, shopFeatureAvailable, shopPreviewEnabled, shopRepository } from '../../repositories/shops'
import { normalizeSearchText } from '../../utils/campus-query'
import { reducedMotion } from '../../utils/motion'

type Scope = ShopStore['scope'] | 'all'

const scope = ref<Scope>('all')
const stores = ref<ShopStore[]>([])
const state = ref<'loading' | 'ready' | 'closed' | 'error'>('loading')
const scanning = ref(false)
const incomplete = ref(false)
const keyword = ref('')
const area = ref('')
const category = ref('')
let request = 0

const title = computed(() => ({ all: '探店与校内店铺', campus: '校内店铺', nearby: '探店' })[scope.value])
const areaLabel = computed(() => ({ all: '地区', campus: '校区', nearby: '商圈' })[scope.value])
const scoped = computed(() => stores.value.filter(store => scope.value === 'all' || store.scope === scope.value))
const areas = computed(() => [...new Set(scoped.value.map(storeArea).filter(Boolean))])
const categories = computed(() => [...new Set(scoped.value.map(store => store.category))])
const visibleStores = computed(() => {
  const search = normalizeSearchText(keyword.value)
  return scoped.value.filter((store) => {
    if ((area.value && storeArea(store) !== area.value) || (category.value && store.category !== category.value))
      return false
    return !search || [store.name, store.category, store.campus, store.district, store.location]
      .some(value => value && normalizeSearchText(value).includes(search))
  })
})

onLoad((query) => {
  if (query?.scope === 'campus' || query?.scope === 'nearby')
    scope.value = query.scope
})
onShow(() => void refresh())
onHide(invalidate)
onUnload(invalidate)

function storeArea(store: ShopStore) {
  return store.scope === 'campus' ? store.campus : store.district || ''
}

function invalidate() {
  request++
}

async function refresh() {
  const token = ++request
  stores.value = []
  scanning.value = false
  incomplete.value = false
  if (!shopFeatureAvailable()) {
    state.value = 'closed'
    return
  }
  state.value = 'loading'
  try {
    const result = await allMaterialPages<ShopStore>(async (cursor) => {
      const page = await shopRepository.listStores({ scope: scope.value, ...(cursor && { cursor }) })
      // Search needs the whole directory. Don't block the first screen on later pages.
      if (token === request && !cursor && page.hasMore && page.items.length) {
        stores.value = page.items
        scanning.value = true
        state.value = 'ready'
      }
      return page
    }, () => token === request)
    if (token !== request)
      return
    stores.value = result
    if (!areas.value.includes(area.value))
      area.value = ''
    if (!categories.value.includes(category.value))
      category.value = ''
    state.value = 'ready'
  }
  catch (error) {
    if (token !== request)
      return
    const code = (error as { code?: string })?.code
    if (stores.value.length && (!code || code === 'NETWORK_ERROR' || code === 'TIMEOUT')) {
      incomplete.value = true
    }
    else {
      stores.value = []
      state.value = code === 'FEATURE_DISABLED' ? 'closed' : 'error'
    }
  }
  finally {
    if (token === request)
      scanning.value = false
  }
}

function resetFilters() {
  keyword.value = ''
  area.value = ''
  category.value = ''
}

function openStore(id: string) {
  uni.navigateTo({ url: shopDetailUrl(id) })
}

function openDirectory(kind: ShopStore['scope']) {
  const route = kind === 'campus' ? 'pages/services/index' : 'pages/nearby/index'
  const pages = getCurrentPages()
  if (pages[pages.length - 2]?.route === route) {
    uni.navigateBack()
    return
  }
  uni.redirectTo({ url: `/${route}` })
}
</script>

<template>
  <view class="shops-page" :class="{ 'directory-motion': !reducedMotion }">
    <CampusHeader :title="title" :description="shopPreviewEnabled ? '合成演示门店' : undefined" />
    <CampusState v-if="state === 'loading'" title="正在读取门店" tone="loading" />
    <CampusState
      v-else-if="state !== 'ready' || !scoped.length"
      :title="state === 'closed' ? '门店目录暂未开放' : state === 'error' ? '门店目录读取失败' : '此目录暂未收录门店'"
      :tone="state === 'error' ? 'error' : 'empty'"
    >
      <button v-if="state === 'error'" class="ny-button" @click="refresh">
        重试
      </button>
      <button v-if="scope !== 'nearby'" class="ny-button-secondary" @click="openDirectory('campus')">
        查看校园服务
      </button>
      <button v-if="scope !== 'campus'" class="ny-button-secondary" @click="openDirectory('nearby')">
        查看江粤周边
      </button>
    </CampusState>
    <template v-else>
      <view class="directory-tools">
        <view class="search-field">
          <WdIcon name="search-line" size="32rpx" />
          <input v-model="keyword" class="search-input" confirm-type="search" :maxlength="60" placeholder="搜索店名或地点" aria-label="搜索店名或地点">
          <button v-if="keyword" class="clear-search" hover-class="ny-pressed" aria-label="清空搜索" @click="keyword = ''">
            清除
          </button>
        </view>
        <picker v-if="areas.length" mode="selector" :range="[`全部${areaLabel}`, ...areas]" :value="areas.indexOf(area) + 1" @change="area = areas[Number($event.detail.value) - 1] ?? ''">
          <view class="filter-row" hover-class="ny-pressed" role="button" :aria-label="`选择${areaLabel}`">
            <text>{{ areaLabel }}</text>
            <text>{{ area || '全部' }}</text>
            <WdIcon name="arrow-right" size="24rpx" />
          </view>
        </picker>
        <picker mode="selector" :range="['全部类别', ...categories]" :value="categories.indexOf(category) + 1" @change="category = categories[Number($event.detail.value) - 1] ?? ''">
          <view class="filter-row" hover-class="ny-pressed" role="button" aria-label="选择类别">
            <text>类别</text>
            <text>{{ category || '全部' }}</text>
            <WdIcon name="arrow-right" size="24rpx" />
          </view>
        </picker>
      </view>
      <view v-if="scanning || incomplete" role="status" class="directory-progress" :class="{ 'ny-await': scanning && !incomplete }">
        <text>{{ scanning ? '正在读取更多门店…' : '只读到部分门店' }}</text>
        <button v-if="incomplete" class="ny-button-secondary" @click="refresh">
          重新读取
        </button>
      </view>
      <view v-if="visibleStores.length" class="directory">
        <button v-for="store in visibleStores" :key="store.id" class="store-row" hover-class="ny-pressed" @click="openStore(store.id)">
          <view class="row-body">
            <text class="store-name">{{ store.name }}</text>
            <text class="store-area">{{ [store.scope === 'campus' ? '校内' : '校外', storeArea(store), store.category].filter(Boolean).join(' · ') }}</text>
            <text v-if="store.location" class="store-location">{{ store.location }}</text>
          </view>
          <WdIcon class="arrow" name="arrow-right" size="24rpx" />
        </button>
      </view>
      <CampusState v-else-if="!scanning && !incomplete" title="没有符合条件的门店" icon="search-line">
        <button class="ny-button-secondary" @click="resetFilters">
          清除筛选
        </button>
      </CampusState>
    </template>
  </view>
</template>

<style scoped src="../search/directory-field.css"></style>

<style scoped>
.shops-page { min-height: 100vh; padding-bottom: calc(64rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.directory-tools { padding: 16rpx 16px 24rpx; background: var(--ny-surface); }
.filter-row { display: flex; align-items: center; gap: 16rpx; min-height: 44px; border-bottom: 1rpx solid var(--ny-line); color: var(--ny-ink-secondary); font-size: 26rpx; }
.filter-row text:first-child { flex: 1; color: var(--ny-ink); }
.filter-row text:nth-child(2) { max-width: 65%; overflow-wrap: anywhere; color: var(--ny-purple); }
.directory-progress { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px 0; font-size: 14px; color: var(--ny-ink-secondary); }
.directory { margin-top: 20rpx; padding: 0 16px; background: var(--ny-surface); }
.store-row { display: flex; align-items: center; justify-content: space-between; gap: 24rpx; width: 100%; margin: 0; padding: 28rpx 0; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink); text-align: left; line-height: 1.55; }
.store-row:last-child { border-bottom: 0; }
.store-row::after { border: 0; }
.row-body { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.store-name, .store-area, .store-location { display: block; }
.store-name { font-size: 31rpx; font-weight: 650; }
.store-area { margin-top: 4rpx; color: var(--ny-purple); font-size: 23rpx; }
.store-location { margin-top: 8rpx; color: var(--ny-ink-secondary); font-size: 25rpx; }
.arrow { color: var(--ny-ink-tertiary); }
</style>
