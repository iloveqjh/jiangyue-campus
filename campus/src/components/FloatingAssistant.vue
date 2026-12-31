<script setup lang="ts">
import type { Ref } from 'vue'
import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue'
import { campusAssistantPage, useHomePreferences } from '../stores/home-preferences'
import { reducedMotion } from '../utils/motion'
import AssistantConversation from './AssistantConversation.vue'
import AssistantMark from './AssistantMark.vue'

interface Point { x: number, y: number }
type ElementRef = HTMLElement | { $el?: HTMLElement }

const props = withDefaults(defineProps<{ preview?: boolean, active?: boolean }>(), { active: true })

const prefs = useHomePreferences()
const expanded = ref(false)
const opening = ref(false)
const launcher = ref<ElementRef>()
const panel = ref<ElementRef>()
const edge = 12
const size = 58
const dragDistance = 8
const bounds = ref(readBounds())
const finger = ref<Point>()
const range = computed(() => bounds.value.bottom - bounds.value.top - size)
const x = computed(() => finger.value?.x ?? (prefs.preferences.side === 'left' ? bounds.value.left : bounds.value.right - size))
const y = computed(() => finger.value?.y ?? bounds.value.top + prefs.preferences.height * range.value)
const launcherStyle = computed(() => ({
  left: '0px',
  top: '0px',
  transform: `translate3d(${x.value}px, ${y.value}px, 0)`,
  transition: finger.value || reducedMotion.value || props.preview ? 'none' : 'transform 195ms cubic-bezier(.22,.75,.25,1)',
}))
const panelStyle = computed(() => {
  const { left, right, top, bottom } = bounds.value
  const width = Math.min(380, right - left)
  const height = Math.min(382, bottom - top)
  return {
    left: `${prefs.preferences.side === 'left' ? left : right - width}px`,
    top: `${clamp(y.value + (size - height) / 2, top, bottom - height)}px`,
    width: `${width}px`,
    height: `${height}px`,
  }
})

let origin: { pointer: Point, button: Point } | undefined
let blockTap = false
let activeId: number | undefined
// #ifdef H5
let pointerStartedAt = 0
let openingTouch: (Point & { until: number }) | undefined
// #endif

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function readBounds() {
  const info = uni.getWindowInfo()
  const safe = info.safeAreaInsets
  const left = edge + (safe?.left ?? 0)
  const right = Math.max(left + size, info.windowWidth - edge - (safe?.right ?? 0))
  let top = edge + (safe?.top ?? 0)
  let bottom = info.windowHeight - edge - (safe?.bottom ?? 0)
  // #ifdef MP-WEIXIN
  if (typeof wx !== 'undefined')
    bottom -= 72
  // #endif
  // #ifdef H5
  const viewport = typeof window === 'undefined' ? undefined : window.visualViewport
  const windowTop = info.windowTop ?? 0
  const viewportTop = viewport?.offsetTop ?? 0
  top = edge + Math.max(top - edge, windowTop, viewportTop)
  bottom += windowTop
  if (viewport)
    bottom = Math.min(bottom, viewportTop + viewport.height - edge)
  // #endif
  return { left, right, top, bottom: Math.max(top + size, bottom) }
}

function refreshBounds() {
  bounds.value = readBounds()
}

watch(() => props.active, (active) => {
  if (active)
    refreshBounds()
  else if (activeId !== undefined)
    finish(activeId, true)
})

onMounted(() => {
  refreshBounds()
  uni.onWindowResize?.(refreshBounds)
  // #ifdef H5
  window.visualViewport?.addEventListener('resize', refreshBounds)
  window.visualViewport?.addEventListener('scroll', refreshBounds)
  document.addEventListener('pointerdown', clearOpeningTouch, true)
  document.addEventListener('click', suppressOpeningClick, true)
  // #endif
})
onScopeDispose(() => {
  uni.offWindowResize?.(refreshBounds)
  // #ifdef H5
  if (typeof window !== 'undefined') {
    window.visualViewport?.removeEventListener('resize', refreshBounds)
    window.visualViewport?.removeEventListener('scroll', refreshBounds)
    document.removeEventListener('pointerdown', clearOpeningTouch, true)
    document.removeEventListener('click', suppressOpeningClick, true)
  }
  // #endif
})

function begin(id: number, clientX: number, clientY: number) {
  if (activeId !== undefined)
    return false
  refreshBounds()
  blockTap = false
  activeId = id
  origin = { pointer: { x: clientX, y: clientY }, button: { x: x.value, y: y.value } }
  return true
}

function move(id: number, clientX: number, clientY: number) {
  if (!origin || id !== activeId)
    return
  const dx = clientX - origin.pointer.x
  const dy = clientY - origin.pointer.y
  if (!finger.value && Math.hypot(dx, dy) < dragDistance)
    return
  finger.value = {
    x: clamp(origin.button.x + dx, bounds.value.left, bounds.value.right - size),
    y: clamp(origin.button.y + dy, bounds.value.top, bounds.value.bottom - size),
  }
}

function finish(id: number, cancelled = false) {
  if (!origin || id !== activeId)
    return
  const position = finger.value
  blockTap = cancelled || !!position
  if (position && !cancelled) {
    prefs.update({
      side: position.x + size / 2 < (bounds.value.left + bounds.value.right) / 2 ? 'left' : 'right',
      height: range.value ? clamp((position.y - bounds.value.top) / range.value, 0, 1) : prefs.preferences.height,
    })
  }
  finger.value = undefined
  origin = undefined
  activeId = undefined
}

// #ifdef H5
function webElement(value: ElementRef | undefined) {
  if (typeof HTMLElement !== 'undefined')
    return value instanceof HTMLElement ? value : value?.$el
}

function bindWebEvents(target: Ref<ElementRef | undefined>, listeners: Record<string, ((event: PointerEvent) => void) | ((event: KeyboardEvent) => void)>) {
  // Uni's template event adapter omits pointer coordinates and keyboard keys.
  watch(target, (value, _, onCleanup) => {
    const element = webElement(value)
    if (!element)
      return
    const entries = Object.entries(listeners) as [string, EventListener][]
    for (const [type, listener] of entries)
      element.addEventListener(type, listener)
    onCleanup(() => {
      for (const [type, listener] of entries)
        element.removeEventListener(type, listener)
    })
  }, { flush: 'post' })
}

function pointerDown(event: PointerEvent) {
  if (event.isPrimary && event.button === 0 && begin(event.pointerId, event.clientX, event.clientY)) {
    pointerStartedAt = event.timeStamp
    const element = event.currentTarget as HTMLElement | null
    if (element && origin) {
      const box = element.getBoundingClientRect()
      origin.button = { x: box.left, y: box.top }
    }
    element?.setPointerCapture(event.pointerId)
  }
}
function pointerMove(event: PointerEvent) {
  move(event.pointerId, event.clientX, event.clientY)
}
function pointerUp(event: PointerEvent) {
  if (activeId !== event.pointerId)
    return
  finish(event.pointerId)
  if (event.pointerType !== 'touch')
    return
  const shouldOpen = !blockTap && event.timeStamp - pointerStartedAt < 500
  blockTap = true
  if (shouldOpen && props.active !== false) {
    openingTouch = { x: event.clientX, y: event.clientY, until: performance.now() + 450 }
    openPanel()
  }
}
function pointerCancel(event: PointerEvent) {
  finish(event.pointerId, true)
}
function clearOpeningTouch() {
  openingTouch = undefined
}
function suppressOpeningClick(event: MouseEvent) {
  // A short touch may lack a click immediately after a drag. When there is a
  // compatibility click, it must not activate a control at the opening point.
  if (!openingTouch || performance.now() >= openingTouch.until || (!event.detail && (event as PointerEvent).pointerType !== 'touch'))
    return
  if (Math.hypot(event.clientX - openingTouch.x, event.clientY - openingTouch.y) <= 18) {
    clearOpeningTouch()
    event.preventDefault()
    event.stopImmediatePropagation()
  }
}
function launcherKey(event: KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    if (!event.repeat)
      openPanel()
    return
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    prefs.update({ side: event.key === 'ArrowLeft' ? 'left' : 'right' })
  }
  else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()
    prefs.update({ height: clamp(prefs.preferences.height + (event.key === 'ArrowUp' ? -0.08 : 0.08), 0, 1) })
  }
}
bindWebEvents(launcher, {
  pointerdown: pointerDown,
  pointermove: pointerMove,
  pointerup: pointerUp,
  pointercancel: pointerCancel,
  lostpointercapture: pointerCancel,
  keydown: launcherKey,
})
bindWebEvents(panel, { keydown: panelKey })
// #endif

// #ifndef H5
function touchStart(event: TouchEvent) {
  // A new single touch supersedes a lost end. A second finger cancels the drag.
  if (activeId !== undefined)
    finish(activeId, true)
  const contact = event.touches[0]
  if (!contact || event.touches.length !== 1) {
    blockTap = true
    return
  }
  begin(contact.identifier, contact.clientX, contact.clientY)
}
function touchMove(event: TouchEvent) {
  const contact = Array.from(event.touches).find(touch => touch.identifier === activeId)
  if (contact)
    move(contact.identifier, contact.clientX, contact.clientY)
}
function touchEnd(event: TouchEvent) {
  if (activeId !== undefined && !Array.from(event.touches).some(touch => touch.identifier === activeId))
    finish(activeId)
}
function touchCancel() {
  if (activeId !== undefined)
    finish(activeId, true)
}
// #endif

function focus(refValue: ElementRef | undefined) {
  // #ifdef H5
  webElement(refValue)?.focus({ preventScroll: true })
  // #endif
}

function openPanel() {
  if (props.active === false || expanded.value || opening.value)
    return
  expanded.value = true
  void nextTick(() => focus(panel.value))
}

function tap() {
  // Desktop clicks and native mini-program taps each open once.
  if (!blockTap)
    openPanel()
}

function close(restoreFocus = true) {
  expanded.value = false
  if (restoreFocus)
    void nextTick(() => focus(launcher.value))
}

function panelKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
  }
}

function expand() {
  if (props.active === false || opening.value)
    return
  opening.value = true
  close(false)
  uni.switchTab({
    url: campusAssistantPage,
    fail: () => {
      opening.value = false
      openPanel()
      uni.showToast({ title: '小粤未打开，请重试', icon: 'none' })
    },
    complete: () => { opening.value = false },
  })
}
</script>

<template>
  <view v-if="preview" class="floating floating-preview" :style="launcherStyle" aria-hidden="true">
    <AssistantMark class="mark-host" :size="56" />
  </view>
  <template v-else-if="!expanded">
    <!-- #ifdef H5 -->
    <button
      ref="launcher" class="floating home-assistant" :style="launcherStyle" role="button" tabindex="0"
      aria-label="打开小粤校园助手，可拖动" aria-haspopup="dialog" aria-expanded="false"
      aria-keyshortcuts="Enter Space ArrowLeft ArrowRight ArrowUp ArrowDown"
      @click="tap"
    >
      <AssistantMark class="mark-host" :size="56" :animated="active" />
    </button>
    <!-- #endif -->
    <!-- #ifndef H5 -->
    <button
      class="floating home-assistant" :style="launcherStyle" aria-label="打开小粤校园助手，可拖动"
      @touchstart="touchStart" @touchmove.stop.prevent="touchMove" @touchend="touchEnd" @touchcancel="touchCancel" @click="tap"
    >
      <AssistantMark class="mark-host" :size="56" :animated="active" />
    </button>
    <!-- #endif -->
  </template>
  <view v-else class="shade">
    <view class="backdrop" aria-hidden="true" @click="close()" />
    <view ref="panel" class="panel yue-float-card" :class="{ 'panel-in': !reducedMotion }" :style="panelStyle" role="dialog" tabindex="-1" aria-label="小粤校园助手">
      <AssistantConversation compact :active="active" @close="close()" @expand="expand" />
    </view>
  </view>
</template>

<style scoped>
.floating { display: flex; align-items: center; justify-content: center; position: fixed; z-index: 5; box-sizing: border-box; width: 58px; height: 58px; padding: 0; margin: 0; border: 0; border-radius: 50%; background: transparent; font-size: 0; line-height: 0; touch-action: none; user-select: none; cursor: grab; }
.floating::after { border: 0; }
.panel-in { animation: assistant-open 180ms var(--ny-motion-out); }
@keyframes assistant-open { from { opacity: .64; transform: translateY(6px) scale(.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
.floating:focus-visible { outline: 2px solid var(--ny-purple); outline-offset: 3px; }
.floating-preview, .mark-host { pointer-events: none; }
.mark-host { display: flex; flex: none; align-items: center; justify-content: center; width: 56px; height: 56px; font-size: 0; line-height: 0; }
.shade { position: fixed; inset: 0; z-index: 9; pointer-events: none; }
.backdrop { position: absolute; inset: var(--window-top, 0px) 0 var(--window-bottom, 0px); pointer-events: auto; }
.panel { position: absolute; box-sizing: border-box; overflow: hidden; border: 1rpx solid var(--ny-line); border-radius: 20px; outline: none; background: var(--ny-surface); color: var(--ny-ink); box-shadow: 0 16px 46px #2e194533, 0 3px 12px #2e194512; pointer-events: auto; }
</style>
