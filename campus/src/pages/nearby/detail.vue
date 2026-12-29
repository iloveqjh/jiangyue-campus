<script setup lang="ts">
import type { HomeShortcutTarget } from '../../stores/home-preferences'
import type { CampusMaterial } from '../../types/materials'
import type { MaterialReadState } from '../../utils/material-display'
import { onHide, onLoad, onShareAppMessage, onShareTimeline, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, ref } from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import HomePinButton from '../../components/HomePinButton.vue'
import { createMaterialPlacePhotoRead } from '../../components/material-place-photo-read'
// #ifndef JY_MP_LOCAL
import MaterialDiscussion from '../../components/MaterialDiscussion.vue'
// #endif
import MaterialPlacePhotoGallery from '../../components/MaterialPlacePhotoGallery.vue'
import { materialsPreviewEnabled } from '../../repositories/materials'
import { materialAvailability } from '../../repositories/materials/availability'
import { materialDiscussionsAvailable } from '../../repositories/materials/discussions'
import { materialPlacePhotosEnabled, readMaterialPlacePhotos } from '../../repositories/materials/place-photos'
import { shopDetailUrl, shopFeatureAvailable, shopRepository } from '../../repositories/shops'
import { useHomePreferences } from '../../stores/home-preferences'
import { useMaterialsStore } from '../../stores/materials'
import { useDayRefresh } from '../../utils/day-refresh'
import { createMaterialCopy } from '../../utils/material-copy'
import { materialPeriodLabel, materialReadNotice } from '../../utils/material-display'
import { isNearbyDemo, NEARBY_CATEGORIES, nearbyEvidenceLabel } from '../../utils/nearby'
import { shareQuery } from '../../utils/share'
import ShopReviews from './ShopReviews.vue'

const materials = useMaterialsStore()
const prefs = useHomePreferences()
const id = ref('')
const material = ref<CampusMaterial>()
const place = computed(() => material.value?.kind === 'nearby' ? material.value.content : undefined)
const pinTarget = computed<HomeShortcutTarget>(() => ({ kind: 'nearby', id: material.value?.id ?? id.value, title: place.value?.name ?? '' }))
const categoryLabel = computed(() => place.value?.categoryLabel || NEARBY_CATEGORIES.find(item => item.value === place.value?.category)?.label)
const state = ref<MaterialReadState>('loading')
const periodLabel = computed(() => materialPeriodLabel(material.value))
const error = ref('')
const showDiscussion = ref(false)
const mapAvailable = process.env.UNI_PLATFORM === 'mp-weixin'
let revision = 0
let visible = false
const dayRefresh = useDayRefresh(refresh)
const placePhotos = ref<string[]>([])
const photoRead = createMaterialPlacePhotoRead(readMaterialPlacePhotos, photos => placePhotos.value = photos)
const copy = createMaterialCopy(() => state.value === 'published' ? place.value : undefined, refresh, () => revision, () => visible)
onLoad((query) => {
  id.value = typeof query?.id === 'string' ? query.id : ''
})
onShow(() => {
  visible = true
  dayRefresh.start()
  prefs.refresh()
  void refresh(true)
})
function leave() {
  visible = false
  ++revision
  photoRead.clear()
  dayRefresh.stop()
}
onHide(leave)
onUnload(leave)
onShareAppMessage(() => ({ title: place.value?.name || '江粤周边', path: place.value ? `/pages/nearby/detail?id=${encodeURIComponent(id.value)}` : '/pages/nearby/index' }))
// 周边资料是公开内容，适合朋友圈：朋友圈只能带 query，落地仍回到本页。
onShareTimeline(() => ({ title: place.value?.name || '江粤周边', query: shareQuery({ id: id.value }) }))

function openPlacePhotos(token: number, preview = false) {
  const current = material.value
  if (!materialPlacePhotosEnabled || materials.backendMode !== 'cloud' || !current?.placePhotoCount)
    return []
  return photoRead.readCurrent(current.id, () => visible && token === revision
    && material.value === current && state.value === 'published' && materialAvailability(current) === 'published', preview)
}

async function resolveBoundStore(materialId: string, token: number, openShop: boolean) {
  try {
    const { storeId } = await shopRepository.findStore({ kind: 'nearby', materialId })
    if (!visible || token !== revision)
      return
    showDiscussion.value = materialDiscussionsAvailable && !storeId
    if (storeId && openShop) {
      uni.redirectTo({ url: shopDetailUrl(storeId) })
      return true
    }
  }
  catch { /* The confirmed material remains usable if the shop lookup fails. */ }
}
async function refresh(openShop = false) {
  const token = ++revision
  photoRead.clear()
  material.value = undefined
  showDiscussion.value = false
  error.value = ''
  state.value = 'loading'
  try {
    if (!id.value) {
      state.value = 'not-found'
      return
    }
    await materials.detail(id.value, (result) => {
      if (token !== revision)
        return
      state.value = result.state
      if (result.state === 'published') {
        if (result.material.kind !== 'nearby') {
          state.value = 'not-found'
          return
        }
        material.value = result.material
        const hasShopDirectory = shopFeatureAvailable()
        showDiscussion.value = materialDiscussionsAvailable && !hasShopDirectory
        if (hasShopDirectory && (openShop || materialDiscussionsAvailable)) {
          void resolveBoundStore(result.material.id, token, openShop).then((redirected) => {
            if (!redirected && token === revision)
              void openPlacePhotos(token)
          })
        }
        else {
          void openPlacePhotos(token)
        }
      }
    })
  }
  catch (cause) {
    if (token !== revision)
      return
    error.value = cause instanceof Error ? cause.message : '资料读取失败'
    state.value = 'error'
    uni.getNetworkType({ success: (network) => {
      if (token === revision && network.networkType === 'none')
        state.value = 'offline'
    } })
  }
}
const readNotice = computed(() => materialReadNotice(state.value, error.value))
function directory() {
  const pages = getCurrentPages()
  if (pages[pages.length - 2]?.route === 'pages/nearby/index') {
    uni.navigateBack()
    return
  }
  uni.redirectTo({ url: '/pages/nearby/index' })
}
function feedback() {
  uni.navigateTo({ url: `/pages/materials/feedback?id=${encodeURIComponent(id.value)}` })
}
function copyAddress() {
  return copy(place => place.locationVerified ? place.location : undefined)
}
function copySource() {
  return copy(place => place.sourceUrl)
}
function navigate() {
  const current = place.value
  if (!current?.locationVerified || !current.location?.trim() || !current.coordinates)
    return
  uni.openLocation({ latitude: current.coordinates.latitude, longitude: current.coordinates.longitude, name: current.name, address: current.location, fail: () => uni.showToast({ title: '导航未能打开，可复制已核对地址。', icon: 'none' }) })
}
</script>

<template>
  <view class="detail-page">
    <CampusHeader :title="place?.name || '江粤周边'" :eyebrow="categoryLabel" :description="place?.summary">
      <template #action>
        <HomePinButton v-if="state !== 'loading'" :target="pinTarget" :remove-only="!place" />
      </template>
    </CampusHeader>
    <template v-if="place">
      <view v-if="materialsPreviewEnabled" class="evidence">
        隔离预览：合成测试条目，不对应真实地点，不作为出行依据。
      </view>
      <view class="evidence">
        {{ nearbyEvidenceLabel(place) }}<text v-if="!isNearbyDemo(place)"> · 信息核对 {{ place.verifiedAt }}</text>
        <text v-if="periodLabel" class="helper">{{ periodLabel }}</text>
      </view>
      <view v-if="place.departurePoint || place.outbound || place.travelTime || place.returnTrip" class="section">
        <text class="title">从江粤出发与返校</text>
        <template v-if="place.departurePoint">
          <text class="label">出发位置</text><text class="body">{{ place.departurePoint }}</text>
        </template>
        <template v-if="place.outbound">
          <text class="label">去程</text><text class="body">{{ place.outbound }}</text>
        </template>
        <template v-if="place.travelTime">
          <text class="label">耗时</text><text class="body">{{ place.travelTime }}</text>
        </template>
        <template v-if="place.returnTrip">
          <text class="label">返校</text><text class="body">{{ place.returnTrip }}</text>
        </template>
      </view>
      <view v-if="place.location || place.budget || place.limitations || place.notes" class="section">
        <text class="title">到访信息</text>
        <text v-if="place.location" class="body" :class="{ selectable: place.locationVerified }" :user-select="place.locationVerified">{{ place.location }}</text>
        <text v-if="place.location && !place.locationVerified" class="helper">具体位置待核对</text>
        <view v-if="place.location && place.locationVerified" class="actions">
          <button v-if="place.location?.trim()" class="ny-link" @click="copyAddress">
            复制已核对地址
          </button><button v-if="place.coordinates && mapAvailable" class="ny-link" @click="navigate">
            打开位置导航
          </button>
        </view>
        <template v-if="place.budget">
          <text class="label">预算概况</text><text class="body">{{ place.budget }}</text>
        </template>
        <template v-if="place.limitations">
          <text class="label">注意事项</text><text class="body">{{ place.limitations }}</text>
        </template>
        <text v-if="place.notes" class="body">{{ place.notes }}</text>
      </view>
      <view v-if="placePhotos.length" class="section">
        <text class="title">现场照片</text>
        <MaterialPlacePhotoGallery :photos="placePhotos" :authorize-preview="() => openPlacePhotos(revision, true)" />
      </view>
      <view v-if="place.reason || place.suitableFor" class="section">
        <template v-if="place.reason">
          <text class="title">为什么值得考虑</text><text class="body">{{ place.reason }}</text>
        </template>
        <template v-if="place.suitableFor">
          <text class="label">适合什么情况</text><text class="body">{{ place.suitableFor }}</text>
        </template>
      </view>
      <view v-for="(section, index) in place.sections" :key="index" class="section">
        <text class="title">{{ section.title }}</text><text class="body">{{ section.text }}</text>
      </view>
      <view class="sources">
        <text class="title">来源与核对范围</text><text class="body">{{ place.source }}</text><text v-if="material?.applicableTo" class="helper">适用范围：{{ material.applicableTo }}</text><text v-if="!isNearbyDemo(place)" class="helper">信息核对日期：{{ place.verifiedAt }}。</text>
        <text v-if="!isNearbyDemo(place) && place.evidence === 'student-experience'" class="helper">内容为同学当时的体验。</text>
        <text v-if="place.sourceUrl?.trim()" class="body selectable" user-select>{{ place.sourceUrl }}</text>
        <button v-if="place.sourceUrl?.trim()" class="ny-link" @click="copySource">
          复制来源链接
        </button>
      </view>
      <ShopReviews v-if="materials.workshop && place.reviewPilot === 'local-demo'" :key="id" :shop="id" />
      <!-- #ifndef JY_MP_LOCAL -->
      <MaterialDiscussion v-else-if="showDiscussion" :key="id" :material-id="id" place-review />
      <!-- #endif -->
      <view class="footer">
        <button class="ny-button-secondary" open-type="share">
          分享当前周边资料
        </button><button class="ny-button-secondary" @click="feedback">
          私密反映资料变化
        </button><button class="ny-button-secondary" @click="directory">
          查看其他周边去处
        </button>
      </view>
    </template>
    <template v-else>
      <CampusState :title="readNotice.title" :description="readNotice.description" :tone="state === 'loading' ? 'loading' : state === 'error' || state === 'offline' ? 'error' : 'empty'">
        <button v-if="state === 'error' || state === 'offline'" class="ny-button" @click="refresh(true)">
          重新读取
        </button><button class="ny-button-secondary" @click="directory">
          返回江粤周边
        </button>
      </CampusState>
    </template>
  </view>
</template>

<style scoped>
.selectable { overflow-wrap: anywhere; user-select: text; }
.detail-page { min-height: 100vh; padding-bottom: calc(56rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.evidence { padding: 10px 16px; color: var(--ny-purple); font-size: 13px; line-height: 1.8; }
.section { margin-bottom: 20rpx; padding: 30rpx 16px; background: var(--ny-surface); }
.title { display: block; font-size: 16px; font-weight: 650; line-height: 1.6; }
.label { display: block; margin-top: 24rpx; color: var(--ny-ink-secondary); font-size: 25rpx; font-weight: 600; }
.body { display: block; margin-top: 12rpx; color: var(--ny-ink-secondary); font-size: 15px; line-height: 1.85; white-space: pre-wrap; overflow-wrap: anywhere; }
.helper { display: block; margin-top: 14rpx; color: var(--ny-ink-tertiary); font-size: 24rpx; line-height: 1.8; }
.actions { display: flex; flex-wrap: wrap; gap: 16rpx; }
.sources, .footer { padding: 24rpx 16px; }
.footer button { margin-bottom: 18rpx; }
button::after { border: 0; }
</style>
