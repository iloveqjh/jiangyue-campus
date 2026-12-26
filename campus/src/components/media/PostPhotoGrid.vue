<script setup lang="ts">
import { computed, getCurrentInstance, onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{ photos: { key: string, path?: string, missing?: boolean }[], disabled?: boolean, removable?: boolean }>()
const emit = defineEmits<{ move: [from: string, to: string], remove: [key: string], imageError: [key: string] }>()
const proxy = getCurrentInstance()?.proxy
const selected = ref('')
const active = ref('')
const target = ref('')
const delta = ref({ x: 0, y: 0 })
const chosen = computed(() => props.photos.findIndex(photo => photo.key === selected.value))
interface Point { clientX: number, clientY: number }
interface Tile { left: number, right: number, top: number, bottom: number }
let gesture: { key: string, start: Point, tiles: (Tile | undefined)[], position: Point } | undefined
let dragged = false

function hit(touch: Point) {
  if (!gesture)
    return
  const x = touch.clientX - gesture.start.clientX
  const y = touch.clientY - gesture.start.clientY
  if (!active.value && Math.abs(x) + Math.abs(y) < 8)
    return
  active.value = gesture.key
  delta.value = { x, y }
  const index = gesture.tiles.findIndex(tile => tile && touch.clientX >= tile.left && touch.clientX <= tile.right && touch.clientY >= tile.top && touch.clientY <= tile.bottom)
  target.value = props.photos[index]?.key ?? ''
}

function begin(key: string, point: Point) {
  if (props.disabled || props.photos.length < 2 || !proxy || typeof uni.createSelectorQuery !== 'function')
    return
  dragged = false
  const next = { key, start: point, position: point, tiles: [] as (Tile | undefined)[] }
  gesture = next
  uni.createSelectorQuery().in(proxy).selectAll('.post-photo-tile').boundingClientRect((boxes) => {
    if (gesture === next && Array.isArray(boxes)) {
      next.tiles = boxes.map(({ left, right, top, bottom }) => left === undefined || right === undefined || top === undefined || bottom === undefined
        ? undefined
        : { left, right, top, bottom })
      hit(next.position)
    }
  }).exec()
}

function point(event: TouchEvent) {
  return event.touches[0] ?? event.changedTouches[0]
}

function start(key: string, event: TouchEvent) {
  const touch = point(event)
  if (touch)
    begin(key, touch)
}

function move(event: TouchEvent) {
  const touch = point(event)
  if (gesture && touch) {
    gesture.position = touch
    hit(touch)
  }
}

function cancel() {
  gesture = undefined
  active.value = ''
  target.value = ''
}

function finish() {
  const key = active.value
  const destination = target.value
  dragged = !!key
  cancel()
  if (key && destination && key !== destination && !props.disabled) {
    selected.value = ''
    emit('move', key, destination)
  }
}

// #ifdef H5
let mouseWindowTop = 0

function mouseMove(event: MouseEvent) {
  // Uni normalizes button mousedown to page coordinates and omits the mouse
  // button. Check the native held button and align the document's viewport Y.
  if (!gesture || event.buttons !== 1)
    return cancelMouse()
  gesture.position = { clientX: event.clientX, clientY: event.clientY - mouseWindowTop }
  hit(gesture.position)
}

function detachMouse() {
  if (typeof document !== 'undefined') {
    document.removeEventListener?.('mousemove', mouseMove)
    document.removeEventListener?.('mouseup', mouseEnd)
  }
  if (typeof window !== 'undefined')
    window.removeEventListener('blur', cancelMouse)
}

function cancelMouse() {
  detachMouse()
  cancel()
}

function mouseEnd(event: MouseEvent) {
  detachMouse()
  if (event.button === 0)
    finish()
  else
    cancel()
}

function mouseStart(key: string, event: Point) {
  if (gesture)
    return
  begin(key, event)
  if (gesture) {
    mouseWindowTop = uni.getWindowInfo().windowTop ?? 0
    document.addEventListener('mousemove', mouseMove)
    document.addEventListener('mouseup', mouseEnd)
    window.addEventListener('blur', cancelMouse)
  }
}

onBeforeUnmount(detachMouse)
// #endif

function choose(key: string) {
  if (dragged) {
    dragged = false
    return
  }
  selected.value = selected.value === key ? '' : key
}

function shift(direction: number) {
  const current = props.photos[chosen.value]
  const next = props.photos[chosen.value + direction]
  if (!props.disabled && current && next)
    emit('move', current.key, next.key)
}

watch(() => [props.disabled, props.photos.map(photo => photo.key).join(',')], cancel)
</script>

<template>
  <view class="post-photo-layout">
    <text v-if="photos.length > 1" class="post-photo-hint">按住排序按钮拖动，或点按后前移、后移。</text>
    <view class="post-photo-grid">
      <view v-for="(photo, index) in photos" :key="photo.key" class="post-photo-tile" :class="{ selected: selected === photo.key, target: target === photo.key }">
        <view class="post-photo-face" :class="{ dragging: active === photo.key }" :style="active === photo.key ? { transform: `translate(${delta.x}px, ${delta.y}px)` } : undefined">
          <image v-if="photo.path" :src="photo.path" class="post-photo-image" :aria-label="`第 ${index + 1} 张图片`" mode="aspectFill" @error="emit('imageError', photo.key)" />
          <text v-else class="post-photo-placeholder">{{ photo.missing ? '图片无法读取' : `图片 ${index + 1}` }}</text>
          <button v-if="removable" class="post-photo-remove" :disabled="disabled" :aria-label="`移除第 ${index + 1} 张图片`" @tap.stop="emit('remove', photo.key)">
            ×
          </button>
          <button
            v-if="photos.length > 1" class="post-photo-handle" :disabled="disabled" :aria-label="`调整第 ${index + 1} 张图片的顺序`" :aria-pressed="selected === photo.key"
            role="button" tabindex="0" @tap.stop="choose(photo.key)" @keyup.enter.prevent="choose(photo.key)" @keydown.space.prevent @keyup.space.prevent="choose(photo.key)"
            @touchstart="start(photo.key, $event)" @touchmove.stop.prevent="move" @touchend="finish" @touchcancel="cancel"
            @mousedown.stop="mouseStart(photo.key, $event)"
          >
            <text aria-hidden="true">⠿</text>
          </button>
        </view>
      </view>
    </view>
    <view v-if="chosen >= 0" class="post-photo-position">
      <text role="status">已选第 {{ chosen + 1 }} 张</text>
      <button class="ny-link" :disabled="disabled || chosen === 0" @tap="shift(-1)">
        前移
      </button>
      <button class="ny-link" :disabled="disabled || chosen === photos.length - 1" @tap="shift(1)">
        后移
      </button>
    </view>
  </view>
</template>

<style scoped>
.post-photo-layout { width: 100%; margin: 16rpx 0; }
.post-photo-hint, .post-photo-position { color: var(--ny-ink-secondary); font-size: 24rpx; }
.post-photo-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12rpx; margin-top: 8rpx; }
.post-photo-tile { position: relative; padding-top: 100%; border-radius: 12rpx; background: var(--ny-surface-tint); }
.post-photo-tile.selected, .post-photo-tile.target { outline: 2px solid var(--ny-purple); outline-offset: -2px; }
.post-photo-face, .post-photo-image { position: absolute; top: 0; left: 0; width: 100%; height: 100%; border-radius: inherit; }
.post-photo-face { display: grid; place-items: center; }
.post-photo-face.dragging { z-index: 3; opacity: .88; }
.post-photo-placeholder { color: var(--ny-purple); font-size: 23rpx; }
.post-photo-remove, .post-photo-handle { position: absolute; right: 4rpx; display: grid; place-items: center; width: 44px; height: 44px; margin: 0; padding: 0; border: 0; border-radius: 12rpx; background: transparent; color: #fff; line-height: 1; }
.post-photo-remove { top: 4rpx; width: 35px; height: 35px; text-shadow: 0 1px 3px #000; font-size: 48rpx; }
.post-photo-handle { bottom: 4rpx; touch-action: none; cursor: grab; }
.post-photo-handle text { min-width: 24px; padding: 3px 0; border-radius: 8rpx; background: #000b; text-align: center; font-size: 34rpx; }
.post-photo-handle:focus-visible { outline: 2px solid var(--ny-purple); }
.post-photo-position { display: flex; align-items: center; gap: 12rpx; }
.post-photo-position button { min-height: 44px; margin: 0; }
</style>
