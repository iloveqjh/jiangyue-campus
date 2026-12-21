<script setup lang="ts">
import { onHide } from '@dcloudio/uni-app'
import { onUnmounted, ref, watch } from 'vue'
// #ifdef MP-WEIXIN
import ServicePhotoViewer from './ServicePhotoViewer.vue'
// #endif

const props = withDefaults(defineProps<{
  photos: readonly string[]
  previewLabel?: string
  authorizePreview?: (index: number) => readonly string[] | Promise<readonly string[]>
}>(), { previewLabel: '查看照片' })
const opening = ref(false)
const failed = ref<string[]>([])
// #ifdef MP-WEIXIN
const previewList = ref<readonly string[]>([])
const previewUrl = ref('')
// #endif
let generation = 0

function close() {
  generation++
  opening.value = false
  // #ifdef MP-WEIXIN
  previewList.value = []
  previewUrl.value = ''
  // #endif
}

watch(() => props.photos, () => {
  close()
  failed.value = []
}, { flush: 'sync' })
onUnmounted(close)
onHide(close)

async function open(index: number) {
  const current = props.photos[index]
  if (!current || opening.value)
    return
  const request = ++generation
  opening.value = true
  try {
    const urls = props.authorizePreview ? await props.authorizePreview(index) : props.photos
    if (request !== generation || !urls.includes(current))
      return
    const distinctUrls = [...new Set(urls)]
    failed.value = failed.value.filter(url => url !== current)
    // #ifdef MP-WEIXIN
    previewList.value = distinctUrls
    previewUrl.value = current
    // #endif
    // #ifndef MP-WEIXIN
    uni.previewImage({ current, urls: distinctUrls, fail: showUnavailable })
    // #endif
  }
  catch {
    if (request === generation)
      showUnavailable()
  }
  finally {
    if (request === generation)
      opening.value = false
  }
}

function showUnavailable() {
  uni.showToast({ title: '照片暂时无法打开，请重试', icon: 'none' })
}

function imageFailed(url: string) {
  if (!failed.value.includes(url))
    failed.value = [...failed.value, url]
}

// #ifdef MP-WEIXIN
function selectPreview(url: string) {
  previewUrl.value = url
  if (!url)
    previewList.value = []
}
// #endif
</script>

<template>
  <view class="material-place-photo-gallery" :class="{ single: photos.length === 1 }">
    <button
      v-for="(url, index) in photos" :key="index" class="material-place-photo-item"
      :aria-label="`${previewLabel} ${index + 1}`" :disabled="opening" @tap="open(index)"
    >
      <text v-if="failed.includes(url)" class="material-place-photo-error">点击重试</text>
      <image v-else class="material-place-photo-image" :src="url" mode="aspectFill" :show-menu-by-longpress="false" @error="imageFailed(url)" />
    </button>
    <!-- #ifdef MP-WEIXIN -->
    <ServicePhotoViewer v-if="previewList.length" :active-url="previewUrl" :urls="previewList" @update:active-url="selectPreview" />
    <!-- #endif -->
  </view>
</template>

<style scoped>
.material-place-photo-gallery { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12rpx; }
.material-place-photo-gallery.single { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.material-place-photo-item { display: block; width: 100%; min-width: 0; height: 158rpx; margin: 0; padding: 0; overflow: hidden; border-radius: 12rpx; background: var(--ny-surface); color: var(--ny-ink-secondary); }
.material-place-photo-gallery.single .material-place-photo-item { height: 184rpx; }
.material-place-photo-item::after { border: 0; }
.material-place-photo-image { display: block; width: 100%; height: 100%; }
.material-place-photo-error { display: block; font-size: 24rpx; line-height: 158rpx; }
</style>
