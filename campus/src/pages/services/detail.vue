<script setup lang="ts">
import type { HomeShortcutTarget } from '../../stores/home-preferences'
import type {
  CampusMaterial,
} from '../../types/materials'
import type { MaterialReadState } from '../../utils/material-display'
import {
  onHide,
  onLoad,
  onShareAppMessage,
  onShareTimeline,
  onShow,
  onUnload,
} from '@dcloudio/uni-app'
import {
  computed,
  ref,
} from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import HomePinButton from '../../components/HomePinButton.vue'
import { createMaterialPlacePhotoRead } from '../../components/material-place-photo-read'
// #ifndef JY_MP_LOCAL
import MaterialDiscussion from '../../components/MaterialDiscussion.vue'
// #endif
import MaterialPlacePhotoGallery from '../../components/MaterialPlacePhotoGallery.vue'
// #ifndef MP-WEIXIN
import { createResourcePreview } from '../../components/resource-preview'
// #endif
// #ifdef MP-WEIXIN
import ServicePhotoViewer from '../../components/ServicePhotoViewer.vue'
// #endif
import {
  SERVICE_CATEGORIES,
  SERVICE_DATA_STATUS_LABELS,
} from '../../data/services'
import { materialAvailability } from '../../repositories/materials/availability'
import { materialDiscussionsAvailable } from '../../repositories/materials/discussions'
import { materialPlacePhotosEnabled, readMaterialPlacePhotos } from '../../repositories/materials/place-photos'
import { shopDetailUrl, shopFeatureAvailable, shopRepository } from '../../repositories/shops'
import { useHomePreferences } from '../../stores/home-preferences'
import {
  useMaterialsStore,
} from '../../stores/materials'
import { createMaterialCopy } from '../../utils/material-copy'
import { materialPeriodLabel, materialReadNotice, tickMaterialClock } from '../../utils/material-display'
import { reducedMotion } from '../../utils/motion'
import {
  SERVICE_NOTICE,
  serviceDateLabel,
  TRANSPORT_NOTICE,
} from '../../utils/service-content'
import {
  SERVICE_IMAGES,
} from '../../utils/service-images'
import {
  openingStatus,
  periodLabel,
  weekdayLabel,
} from '../../utils/services'
import {
  shareQuery,
} from '../../utils/share'

// #ifndef MP-WEIXIN
const album = createResourcePreview()
// #endif
const serviceId = ref('')
const decoded = ref<Partial<Record<keyof typeof SERVICE_IMAGES, boolean>>>({})
const now = ref(new Date())
const materials = useMaterialsStore()
const prefs = useHomePreferences()
const material = ref<CampusMaterial>()
const state = ref<MaterialReadState>('loading')
const validityLabel = computed(() => materialPeriodLabel(material.value))
const loadMessage = ref('')
const showDiscussion = ref(false)
const service = computed(() => material.value?.kind === 'service' ? material.value.content : undefined)
const pinTarget = computed<HomeShortcutTarget>(() => ({ kind: 'service', id: material.value?.id ?? serviceId.value, title: service.value?.name ?? '' }))
let loadRequest = 0
let visible = false
const placePhotos = ref<string[]>([])
const photoRead = createMaterialPlacePhotoRead(readMaterialPlacePhotos, photos => placePhotos.value = photos)
const copy = createMaterialCopy(() => state.value === 'published' ? service.value : undefined, refresh, () => loadRequest, () => visible)

function openPlacePhotos(token: number, preview = false) {
  const current = material.value
  if (!materialPlacePhotosEnabled || materials.backendMode !== 'cloud' || !current?.placePhotoCount)
    return []
  return photoRead.readCurrent(current.id, () => visible && token === loadRequest
    && material.value === current && state.value === 'published' && materialAvailability(current) === 'published', preview)
}

async function resolveBoundStore(materialId: string, token: number, openShop: boolean) {
  try {
    const { storeId } = await shopRepository.findStore({ kind: 'service', materialId })
    if (!visible || token !== loadRequest)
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
  const token = ++loadRequest
  photoRead.clear()
  material.value = undefined
  showDiscussion.value = false
  state.value = 'loading'
  loadMessage.value = ''
  try {
    if (!serviceId.value) {
      state.value = 'not-found'
      return
    }
    await materials.detail(serviceId.value, (result) => {
      if (token !== loadRequest)
        return
      state.value = result.state
      if (result.state === 'published') {
        if (result.material.kind !== 'service') {
          state.value = 'not-found'
          return
        }
        material.value = result.material
        const hasShopDirectory = shopFeatureAvailable()
        showDiscussion.value = materialDiscussionsAvailable && !hasShopDirectory
        if (hasShopDirectory && (openShop || materialDiscussionsAvailable)) {
          void resolveBoundStore(result.material.id, token, openShop).then((redirected) => {
            if (!redirected && token === loadRequest)
              void openPlacePhotos(token)
          })
        }
        else {
          void openPlacePhotos(token)
        }
      }
    })
  }
  catch (error) {
    if (token !== loadRequest)
      return
    state.value = 'error'
    loadMessage.value = error instanceof Error ? error.message : '资料读取失败'
    uni.getNetworkType({
      success: (network) => {
        if (token === loadRequest && network.networkType === 'none')
          state.value = 'offline'
      },
    })
  }
}
const readNotice = computed(() => materialReadNotice(state.value, loadMessage.value))
onShareAppMessage(() => ({
  title: service.value ? service.value.name : '校园服务',
  path: service.value ? `/pages/services/detail?id=${encodeURIComponent(serviceId.value)}` : '/pages/search/index',
}))
// 校园服务是公开资料，适合朋友圈：朋友圈只能带 query，落地仍回到本页。
onShareTimeline(() => ({
  title: service.value ? service.value.name : '校园服务',
  query: shareQuery({ id: serviceId.value }),
}))
function feedback() {
  uni.navigateTo({
    url: `/pages/materials/feedback?id=${encodeURIComponent(serviceId.value)}`,
  })
}
const status = computed(() => openingStatus(service.value?.openingHours, now.value))
const category = computed(() => service.value?.categoryLabel || SERVICE_CATEGORIES.find(item => item.value === service.value?.category)?.label)
const notice = computed(() => service.value?.category === 'transport' ? TRANSPORT_NOTICE : SERVICE_NOTICE)
const imageUrls = computed(() => [...new Set((service.value?.sections || []).flatMap(section => (section.images || []).flatMap(key => SERVICE_IMAGES[key] ? [SERVICE_IMAGES[key].url] : [])))])
// #ifdef MP-WEIXIN
const previewUrl = ref('')
// #endif
let clock: ReturnType<typeof setInterval> | undefined

onLoad((query) => {
  serviceId.value = typeof query?.id === 'string' ? query.id : ''
})
onShow(() => {
  visible = true
  prefs.refresh()
  void refresh(true)
  now.value = new Date()
  if (clock)
    clearInterval(clock)
  clock = setInterval(() => {
    tickMaterialClock(now, new Date(), () => void refresh())
  }, 60000)
})
function leave() {
  // #ifndef MP-WEIXIN
  album.close()
  // #endif
  visible = false
  ++loadRequest
  photoRead.clear()
  // #ifdef MP-WEIXIN
  previewUrl.value = ''
  // #endif
  if (clock)
    clearInterval(clock)
  clock = undefined
}
onHide(leave)
onUnload(leave)

function callPhone(phone: string) {
  uni.makePhoneCall({
    phoneNumber: phone,
    fail: () => uni.showToast({ title: '未能拨打，可复制号码后拨号', icon: 'none' }),
  })
}

function copyField(field: 'location' | 'phone') {
  return copy(service => service[field])
}

function previewPhoto(url: string) {
  // #ifdef MP-WEIXIN
  previewUrl.value = url
  // #endif
  // #ifndef MP-WEIXIN
  album.open({
    current: url,
    urls: imageUrls.value,
    fail: () => uni.showToast({ title: '图片暂时无法打开，请重试', icon: 'none' }),
  })
  // #endif
}

function openDirectory() {
  const pages = getCurrentPages()
  if (pages[pages.length - 2]?.route === 'pages/services/index') {
    uni.navigateBack()
    return
  }
  uni.redirectTo({
    url: '/pages/services/index',
  })
}
</script>

<template>
  <view class="detail-page">
    <CampusHeader :title="service?.name || '校园服务'" :eyebrow="category" :description="service?.openingText ? undefined : service?.summary">
      <template #action>
        <HomePinButton v-if="state !== 'loading'" :target="pinTarget" :remove-only="!service" />
      </template>
    </CampusHeader>
    <template v-if="service">
      <view class="status-line">
        <text class="data-status" :class="{ verified: service.dataStatus === 'verified' }">{{ SERVICE_DATA_STATUS_LABELS[service.dataStatus] }}</text>
        <text>{{ serviceDateLabel(service) }}</text>
        <text v-if="validityLabel">{{ validityLabel }}</text>
      </view>

      <view v-if="materials.backendMode === 'local'" class="local-note">
        <text>{{ materials.workshop && service.id.startsWith('demo_material_') ? '本机演示服务' : '作者整理版本 · 未连接共享资料' }}</text>
      </view>

      <view v-if="service.dataStatus === 'pending' || service.dataStatus === 'demo'" class="notice">
        <text class="notice-title">{{ service.dataStatus === 'demo' ? '这是一条演示信息' : '出发前，请先确认' }}</text>
        <text class="notice-body">{{ service.dataStatus === 'demo' ? '仅用于展示服务信息结构，不代表真实校园安排。' : '此条目属于待采集目录，暂不能据此判断设施位置或开放情况。请以学校正式通知为准。' }}</text>
      </view>

      <view v-if="service.openingText" class="opening-panel">
        <text class="section-caption">{{ service.category === 'study' ? '开放时间' : service.category === 'transport' ? '出行参考' : '时间安排' }}</text>
        <text class="opening-text">{{ service.openingText }}</text>
      </view>

      <view v-if="service.location || service.phone || (!service.openingText && service.openingHours?.length)" class="essentials">
        <view v-if="service.location" class="fact">
          <text class="fact-label">具体位置</text>
          <view class="fact-content">
            <text class="fact-value selectable" user-select>{{ service.location }}</text>
            <button class="inline-action" @click="copyField('location')">
              复制位置
            </button>
          </view>
        </view>
        <view v-if="!service.openingText && service.openingHours?.length" class="fact">
          <text class="fact-label">开放安排</text>
          <view class="fact-content">
            <text class="fact-value" :class="{ available: status.state === 'open' }">{{ status.label }}</text>
            <text v-if="status.nextOpening" class="fact-helper">{{ status.nextOpening }}</text>
          </view>
        </view>
        <view v-if="service.phone" class="fact">
          <text class="fact-label">联系电话</text>
          <view class="fact-content">
            <text class="fact-value selectable" user-select>{{ service.phone }}</text>
            <view class="phone-actions">
              <button class="inline-action" @click="callPhone(service.phone)">
                拨打电话
              </button>
              <button class="inline-action" @click="copyField('phone')">
                复制号码
              </button>
            </view>
          </view>
        </view>
      </view>

      <view v-if="!service.openingText && service.openingHours?.length" class="section">
        <view class="section-heading">
          <text class="section-title">每周开放时间</text>
          <text class="section-meta">北京时间</text>
        </view>
        <view v-for="(rule, index) in service.openingHours" :key="index" class="hours-row">
          <text class="weekday">{{ weekdayLabel(rule.weekdays) }}</text>
          <text class="period">{{ periodLabel(rule) }}</text>
        </view>
      </view>

      <view v-if="placePhotos.length" class="section">
        <text class="section-title">现场照片</text>
        <MaterialPlacePhotoGallery :photos="placePhotos" :authorize-preview="() => openPlacePhotos(loadRequest, true)" />
      </view>
      <view v-if="service.notes" class="section">
        <text class="section-title">到访前了解</text>
        <text class="body">{{ service.notes }}</text>
      </view>

      <view v-for="(section, index) in service.sections" :key="index" class="section content-section">
        <text class="section-title">{{ section.title }}</text>
        <text class="body">{{ section.text }}</text>
        <view v-if="section.images?.length" class="photo-gallery" :class="{ compact: section.images.length > 1 }">
          <template v-for="key in section.images" :key="key">
            <button v-if="SERVICE_IMAGES[key]" class="photo-button" hover-class="ny-pressed" @click="previewPhoto(SERVICE_IMAGES[key].url)">
              <image
                class="source-photo" :class="{ 'resource-photo': !reducedMotion, 'pending': !decoded[key] }"
                :src="SERVICE_IMAGES[key].url" :mode="section.images.length > 1 ? 'aspectFit' : 'widthFix'" @load="decoded[key] = true"
              />
              <view class="photo-caption">
                <text>{{ SERVICE_IMAGES[key].caption }}</text>
                <text class="enlarge-label">点击放大</text>
              </view>
            </button>
          </template>
        </view>
      </view>

      <view class="source-section">
        <text class="source-title">资料说明与来源</text>
        <text class="source-body">{{ notice }}</text>
        <text v-if="service.source" class="source-body">来源：{{ service.source }}</text>
        <text v-if="material?.applicableTo" class="source-helper">适用范围：{{ material.applicableTo }}</text>
      </view>
      <!-- #ifndef JY_MP_LOCAL -->
      <MaterialDiscussion v-if="showDiscussion" :key="serviceId" :material-id="serviceId" place-review />
      <!-- #endif -->
      <view class="directory-action">
        <button class="ny-button-secondary" open-type="share">
          分享当前资料
        </button>
        <button class="ny-button-secondary" @click="feedback">
          信息有误？反馈给维护者
        </button>
        <text v-if="materials.backendMode === 'local'" class="feedback-helper">{{ materials.workshop && service.id.startsWith('demo_material_') ? '反馈仅保存在本机模拟收件箱。' : '当前未连接共享资料，反馈暂不能送达维护者。' }}</text>
        <button class="ny-button-secondary" @click="openDirectory">
          浏览其他校园服务
        </button>
      </view>
      <!-- #ifdef MP-WEIXIN -->
      <ServicePhotoViewer v-model:active-url="previewUrl" :urls="imageUrls" />
      <!-- #endif -->
    </template>
    <template v-else>
      <CampusState :title="readNotice.title" :description="readNotice.description" :tone="state === 'loading' ? 'loading' : state === 'error' || state === 'offline' ? 'error' : 'empty'">
        <button v-if="state === 'error' || state === 'offline'" class="ny-button-secondary" @click="refresh(true)">
          重新读取
        </button>
        <button class="ny-button" @click="openDirectory">
          返回服务目录
        </button>
      </CampusState>
    </template>
  </view>
</template>

<style scoped src="../../styles/resource-photo.css"></style>

<style scoped>
.detail-page { min-height: 100vh; padding-bottom: calc(56rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
button::after { border: 0; }
.selectable { user-select: text; }
.status-line { display: flex; align-items: center; flex-wrap: wrap; gap: 16rpx; padding: 12px 16px; color: var(--ny-ink-tertiary); font-size: 13px; }
.data-status { padding: 6rpx 14rpx; border: 1rpx solid var(--ny-line); border-radius: 6rpx; color: var(--ny-ink-secondary); }
.data-status.verified { color: var(--ny-success); }
.local-note { margin: 0 16px 24rpx; padding: 18rpx 22rpx; border-left: 3rpx solid var(--ny-purple); background: var(--ny-surface-tint); color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.7; }
.local-note text { display: block; }
.notice { margin: 0 16px 28rpx; padding: 24rpx; border-left: 4rpx solid var(--ny-magenta); border-radius: 0 12rpx 12rpx 0; background: var(--ny-surface-tint); }
.notice-title { display: block; font-size: 26rpx; font-weight: 600; }
.notice-body { display: block; margin-top: 8rpx; color: var(--ny-ink-secondary); font-size: 24rpx; line-height: 1.7; }
.essentials { padding: 28rpx 16px 4rpx; background: var(--ny-surface); }
.opening-panel { padding: 30rpx 16px; background: var(--ny-surface); }
.opening-text { display: block; margin-top: 14rpx; color: var(--ny-ink); font-size: 33rpx; font-weight: 550; line-height: 1.9; white-space: pre-wrap; font-variant-numeric: tabular-nums; }
.section-caption { display: block; padding-bottom: 6rpx; color: var(--ny-purple); font-size: 13px; letter-spacing: 2rpx; }
.fact { display: flex; align-items: flex-start; gap: 28rpx; padding: 26rpx 0; border-bottom: 1rpx solid var(--ny-line); }
.fact:last-child { border: 0; }
.fact-label { flex: 0 0 128rpx; padding-top: 3rpx; color: var(--ny-ink-secondary); font-size: 26rpx; line-height: 1.65; }
.fact-content { flex: 1; min-width: 0; }
.fact-value { display: block; font-size: 29rpx; font-weight: 550; line-height: 1.6; overflow-wrap: anywhere; }
.fact-value.pending { color: var(--ny-ink-tertiary); font-weight: 400; }
.fact-value.available { color: var(--ny-success); }
.fact-helper { display: block; margin-top: 8rpx; color: var(--ny-ink-tertiary); font-size: 13px; line-height: 1.7; }
.inline-action { width: max-content; min-height: 44px; margin: 0; padding: 0; background: transparent; color: var(--ny-purple); text-align: left; font-size: 25rpx; line-height: 88rpx; }
.phone-actions { display: flex; flex-wrap: wrap; column-gap: 32rpx; }
.section { margin-top: 20rpx; padding: 30rpx 16px; background: var(--ny-surface); }
.section-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 12rpx; }
.section-title { display: block; font-size: 16px; font-weight: 650; }
.section-meta { color: var(--ny-ink-tertiary); font-size: 22rpx; }
.hours-row { display: flex; gap: 24rpx; padding: 22rpx 0; border-bottom: 1rpx solid var(--ny-line); font-size: 27rpx; line-height: 1.65; }
.hours-row:last-child { padding-bottom: 0; border: 0; }
.weekday { flex: 0 0 170rpx; color: var(--ny-ink-secondary); }
.period { flex: 1; min-width: 0; }
.body { display: block; margin-top: 18rpx; color: var(--ny-ink-secondary); font-size: 15px; line-height: 1.8; overflow-wrap: anywhere; white-space: pre-wrap; }
.photo-gallery { margin-top: 26rpx; }
.photo-gallery.compact { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: 24rpx; }
.photo-button { display: block; width: 100%; margin: 0; padding: 0; border-radius: 8rpx; background: transparent; text-align: left; line-height: 1.5; }
.source-photo { display: block; width: 100%; height: auto; border-radius: 8rpx; }
.compact .source-photo { height: 340rpx; background: var(--ny-paper); }
.photo-caption { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8rpx 20rpx; margin-top: 12rpx; color: var(--ny-ink-tertiary); font-size: 13px; }
.compact .photo-caption { display: block; }
.compact .enlarge-label { display: block; margin-top: 8rpx; }
.enlarge-label { flex-shrink: 0; color: var(--ny-purple); }
.source-section { padding: 16px; }
.source-title { display: block; color: var(--ny-ink); font-size: 15px; font-weight: 600; }
.source-body, .source-helper { overflow-wrap: anywhere; display: block; margin-top: 10rpx; color: var(--ny-ink-tertiary); font-size: 13px; line-height: 1.7; }
.directory-action { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; margin: 4px 16px 0; }
.feedback-helper { display: block; margin: 0 0 6px; color: var(--ny-ink-tertiary); font-size: 13px; line-height: 1.7; }
</style>
