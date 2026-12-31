<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { reducedMotion } from '../utils/motion'

const props = defineProps<{ urls: readonly string[], activeUrl: string }>()
const emit = defineEmits<{ 'update:activeUrl': [url: string] }>()
const index = computed(() => props.activeUrl ? props.urls.indexOf(props.activeUrl) : -1)
const zoomed = ref(false)
const failed = ref<string[]>([])
const decoded = ref<boolean[]>([])
const session = ref(0)
const atStart = computed(() => index.value <= 0)
const atEnd = computed(() => index.value >= props.urls.length - 1)
const unavailable = computed(() => failed.value.includes(props.activeUrl))

watch(() => props.activeUrl, (url) => {
  zoomed.value = false
  if (!url) {
    session.value++
    failed.value = []
    decoded.value = []
  }
})

function select(nextIndex: number) {
  const url = props.urls[nextIndex]
  if (url && url !== props.activeUrl)
    emit('update:activeUrl', url)
}

function close() {
  if (props.activeUrl)
    emit('update:activeUrl', '')
}

interface PhotoEvent {
  currentTarget?: { dataset?: Record<string, unknown> }
}

function isCurrent(event: PhotoEvent) {
  return index.value >= 0 && Number(event.currentTarget?.dataset?.session) === session.value
}

function onSlide(event: PhotoEvent & { detail: { current: number, source: string } }) {
  if (event.detail.source === 'touch' && !zoomed.value && isCurrent(event))
    select(event.detail.current)
}

function imageReady(event: PhotoEvent) {
  const position = Number(event.currentTarget?.dataset?.photo)
  if (props.urls[position] && isCurrent(event))
    decoded.value[position] = true
}

function imageFailed(event: PhotoEvent) {
  const url = props.urls[Number(event.currentTarget?.dataset?.photo)]
  if (url && isCurrent(event) && !failed.value.includes(url)) {
    if (url === props.activeUrl)
      zoomed.value = false
    failed.value = [...failed.value, url]
  }
}
</script>

<template>
  <page-container
    :show="index >= 0" position="center" :z-index="1000" :overlay="false" :duration="0"
    custom-style="width:100%;height:100vh;background:#141316;" @beforeleave="close"
  >
    <view v-if="index >= 0" class="photo-viewer">
      <view class="photo-viewer-header">
        <button class="photo-viewer-action" @tap="close">
          关闭
        </button>
        <text v-if="urls.length > 1" class="photo-viewer-count">{{ index + 1 }} / {{ urls.length }}</text>
      </view>

      <view class="photo-viewer-stage">
        <movable-area v-if="zoomed && !unavailable" class="photo-viewer-movable" scale-area>
          <movable-view
            class="photo-viewer-movable" direction="all" scale
            :scale-value="2" :scale-min="1" :scale-max="3" :animation="!reducedMotion"
          >
            <image class="photo-viewer-image" :src="activeUrl" :data-session="session" :data-photo="index" mode="aspectFit" @error="imageFailed" />
          </movable-view>
        </movable-area>
        <swiper v-else class="photo-viewer-swiper" :current="index" :duration="reducedMotion ? 0 : 180" :data-session="session" @change="onSlide">
          <swiper-item v-for="(url, position) in urls" :key="url">
            <view v-if="failed.includes(url)" class="photo-viewer-error" role="status">
              图片暂时无法打开
            </view>
            <image
              v-else class="photo-viewer-image" :class="{ 'resource-photo': !reducedMotion, 'pending': !decoded[position] }"
              :src="url" :data-session="session" :data-photo="position" mode="aspectFit" @load="imageReady" @error="imageFailed"
            />
          </swiper-item>
        </swiper>
      </view>

      <view class="photo-viewer-footer">
        <button v-if="urls.length > 1" class="photo-viewer-action" :class="{ muted: atStart }" :disabled="atStart" @tap="select(index - 1)">
          上一张
        </button>
        <button class="photo-viewer-action" :class="{ muted: unavailable }" :disabled="unavailable" @tap="zoomed = !zoomed">
          {{ zoomed ? '还原' : '放大' }}
        </button>
        <button v-if="urls.length > 1" class="photo-viewer-action" :class="{ muted: atEnd }" :disabled="atEnd" @tap="select(index + 1)">
          下一张
        </button>
      </view>
    </view>
  </page-container>
</template>

<style scoped src="../styles/resource-photo.css"></style>

<style scoped>
.photo-viewer { display: flex; flex-direction: column; height: 100%; box-sizing: border-box; padding-bottom: env(safe-area-inset-bottom); color: #f7f5f9; background: #141316; }
.photo-viewer-header { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; padding: 12rpx 24rpx; }
.photo-viewer-header .photo-viewer-action { justify-self: start; }
.photo-viewer-count { font-size: 28rpx; font-variant-numeric: tabular-nums; }
.photo-viewer-stage { position: relative; flex: 1 1 0; min-height: 0; overflow: hidden; }
.photo-viewer-swiper, .photo-viewer-movable, .photo-viewer-image { display: block; width: 100%; height: 100%; }
.photo-viewer-error { display: flex; align-items: center; justify-content: center; height: 100%; font-size: 28rpx; }
.photo-viewer-footer { display: flex; justify-content: center; gap: 20rpx; padding: 12rpx 24rpx 20rpx; }
.photo-viewer-action { min-width: 116rpx; min-height: 88rpx; margin: 0; padding: 0 22rpx; border-radius: 10rpx; color: #f7f5f9; background: #322f36; font-size: 26rpx; line-height: 88rpx; }
.photo-viewer-action::after { border: 0; }
.photo-viewer-action.muted { opacity: 0.45; }
</style>
