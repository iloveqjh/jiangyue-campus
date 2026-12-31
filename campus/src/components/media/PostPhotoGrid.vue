<script setup lang="ts">
import { onHide } from '@dcloudio/uni-app'
import { computed, getCurrentInstance, onBeforeUnmount, ref, watch } from 'vue'
import { reducedMotion } from '../../utils/motion'

const props = defineProps<{ photos: { key: string, path?: string, missing?: boolean }[], disabled?: boolean, removable?: boolean, previewable?: boolean }>()
const emit = defineEmits<{ move: [from: string, to: string], remove: [key: string], preview: [key: string], imageError: [key: string] }>()
const proxy = getCurrentInstance()?.proxy
const selected = ref('')
const active = ref('')
const target = ref('')
const interrupted = ref(false)
const delta = ref({ x: 0, y: 0 })
const chosen = computed(() => props.photos.findIndex(photo => photo.key === selected.value))
const from = computed(() => props.photos.findIndex(photo => photo.key === active.value))
const to = computed(() => props.photos.findIndex(photo => photo.key === target.value))
interface Point { clientX: number, clientY: number }
interface Tile { left: number, right: number, top: number, bottom: number }
let gesture: { key: string, start: Point, tiles: (Tile | undefined)[], position: Point } | undefined
let dragged = false

// Keep the hit areas fixed while the keyed photos move between them. The
// actual order stays untouched until a valid drop reaches the parent.
function placement(index: number) {
  let slot = index
  if (from.value >= 0 && to.value >= 0 && !reducedMotion.value) {
    if (index > from.value && index <= to.value)
      slot--
    if (index < from.value && index >= to.value)
      slot++
  }
  const drag = index === from.value ? ` translate(${delta.value.x}px, ${delta.value.y}px)` : ''
  return { transform: `translate(${slot % 3 * 100}%, ${Math.floor(slot / 3) * 100}%)${drag}` }
}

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
  interrupted.value = false
  const next = { key, start: point, position: point, tiles: [] as (Tile | undefined)[] }
  gesture = next
  uni.createSelectorQuery().in(proxy).selectAll('.post-photo-slot').boundingClientRect((boxes) => {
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
  if (event.touches.length > 1)
    return cancel()
  const touch = point(event)
  if (touch)
    begin(key, touch)
}

function move(event: TouchEvent) {
  if (event.touches.length > 1)
    return cancel()
  const touch = point(event)
  if (gesture && touch) {
    gesture.position = touch
    hit(touch)
  }
}

function resetDrag() {
  gesture = undefined
  active.value = ''
  target.value = ''
}

function cancel() {
  // A new press following blur must hit the actual handle immediately.
  // Normal drops still animate from the pointer to their final slot.
  if (active.value)
    interrupted.value = true
  resetDrag()
}

function finish(event?: TouchEvent) {
  if (active.value && event?.changedTouches[0])
    hit(event.changedTouches[0])
  const key = active.value
  const destination = target.value
  dragged = !!key
  resetDrag()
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

onBeforeUnmount(detachMouse)
// #endif

function mouseStart(key: string, event: Point) {
  // #ifdef H5
  if (gesture)
    return
  begin(key, event)
  if (gesture) {
    mouseWindowTop = uni.getWindowInfo().windowTop ?? 0
    document.addEventListener('mousemove', mouseMove)
    document.addEventListener('mouseup', mouseEnd)
    window.addEventListener('blur', cancelMouse)
  }
  // #endif
}

function choose(key: string) {
  if (dragged) {
    dragged = false
    return
  }
  selected.value = selected.value === key ? '' : key
}

function shift(direction: number) {
  interrupted.value = false
  const current = props.photos[chosen.value]
  const next = props.photos[chosen.value + direction]
  if (!props.disabled && current && next)
    emit('move', current.key, next.key)
}

onHide(cancel)
// Replacing upload snapshots must not interrupt a drag when the keys are unchanged.
watch([() => props.disabled, () => JSON.stringify(props.photos.map(photo => photo.key))], cancel)
</script>

<template>
  <view class="post-photo-layout">
    <text v-if="photos.length > 1" class="post-photo-hint">按住排序按钮拖动，或点按后前移、后移。</text>
    <view class="post-photo-grid" :class="{ motion: !reducedMotion && !interrupted }">
      <view v-for="(photo, index) in photos" :key="index" class="post-photo-slot" :class="{ target: target === photo.key }" aria-hidden="true" />
      <view v-for="(photo, index) in photos" :key="photo.key" class="post-photo-tile" :class="{ selected: selected === photo.key, dragging: active === photo.key }" :style="placement(index)">
        <view class="post-photo-face">
          <image v-if="photo.path" :src="photo.path" class="post-photo-image" :aria-label="`第 ${index + 1} 张图片`" mode="aspectFill" @error="emit('imageError', photo.key)" />
          <text v-else class="post-photo-placeholder">{{ photo.missing ? '图片无法读取' : `图片 ${index + 1}` }}</text>
          <button
            v-if="previewable && photo.path" class="post-photo-open" :disabled="disabled" :aria-label="`预览第 ${index + 1} 张照片`" tabindex="0"
            @tap.stop="!disabled && emit('preview', photo.key)" @keydown.space.prevent @keyup.enter.space.prevent="!disabled && emit('preview', photo.key)"
          />
          <button v-if="removable" class="post-photo-remove" :disabled="disabled" :aria-label="`移除第 ${index + 1} 张图片`" @tap.stop="emit('remove', photo.key)">
            ×
          </button>
          <button
            v-if="photos.length > 1" class="post-photo-handle" :disabled="disabled" :aria-label="`调整第 ${index + 1} 张图片的顺序`" :aria-pressed="selected === photo.key"
            role="button" tabindex="0" @tap.stop="choose(photo.key)" @keydown.space.prevent @keyup.enter.space.prevent="choose(photo.key)"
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
.post-photo-grid { position: relative; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); margin: 2rpx -6rpx -6rpx; }
.post-photo-slot { position: relative; padding-top: 100%; }
.post-photo-tile { position: absolute; top: 0; left: 0; width: 33.333333%; padding-top: 33.333333%; }
.post-photo-face, .post-photo-slot::before { position: absolute; inset: 6rpx; border-radius: 12rpx; background: var(--ny-surface-tint); }
.post-photo-slot.target::before { content: ''; }
.post-photo-tile.selected .post-photo-face, .post-photo-slot.target::before { outline: 2px solid var(--ny-purple); outline-offset: -2px; }
.post-photo-face { display: grid; place-items: center; }
.post-photo-image { position: absolute; top: 0; left: 0; width: 100%; height: 100%; border-radius: inherit; }
.motion .post-photo-tile { transition: transform var(--ny-motion-slide, 165ms) var(--ny-motion-ease, ease-out); }
.post-photo-grid .dragging { z-index: 3; opacity: .9; transition: none; }
.motion .dragging .post-photo-face { transform: scale(1.035); box-shadow: 0 4px 15px #20113730; }
@media (prefers-reduced-motion: reduce) {
  .motion .post-photo-tile { transition: none; }
  .motion .dragging .post-photo-face { transform: none; box-shadow: none; }
}
.post-photo-placeholder { color: var(--ny-purple); font-size: 23rpx; }
.post-photo-remove, .post-photo-handle { position: absolute; right: 4rpx; display: grid; place-items: center; width: 44px; height: 44px; margin: 0; padding: 0; border: 0; border-radius: 12rpx; background: transparent; color: #fff; line-height: 1; }
.post-photo-remove { top: 4rpx; width: 35px; height: 35px; text-shadow: 0 1px 3px #000; font-size: 48rpx; }
/* Leave the photo centre available for preview on narrow phones. */
.post-photo-handle { right: 0; bottom: 0; border-top-left-radius: 30px; touch-action: none; cursor: grab; }
.post-photo-handle text { min-width: 24px; padding: 3px 0; border-radius: 8rpx; background: #000b; text-align: center; font-size: 34rpx; }
.post-photo-open { position: absolute; inset: 0; margin: 0; padding: 0; background: transparent; }
.post-photo-open:focus-visible, .post-photo-handle:focus-visible { outline: 2px solid var(--ny-purple); }
.post-photo-position { display: flex; align-items: center; gap: 12rpx; }
.post-photo-position button { min-height: 44px; margin: 0; }
</style>
