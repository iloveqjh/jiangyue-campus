<script setup lang="ts">
import type { MotionAction } from './motion'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { eyeGlints, motionBody } from './motion'

const props = defineProps<{ action: MotionAction, ticket: string, compact?: boolean }>()
const emit = defineEmits<{ ready: [ticket: string], unavailable: [] }>()
const expressionImage = '/pages/assistant-motion/static/expressions.png'
type ImageState = 'pending' | 'loaded' | 'failed'
const body = ref<ImageState>('pending')
const face = ref<ImageState>('pending')
const ready = computed(() => body.value === 'loaded' && face.value === 'loaded')

function unavailable(layer: 'body' | 'face') {
  if (layer === 'body')
    body.value = 'failed'
  else
    face.value = 'failed'
  emit('unavailable')
}

// Keep a good layer in memory. Remount only the failed image on a new
// action, never in a timer loop or when hiding the page.
watch(() => props.ticket, () => {
  if (props.action === 'still')
    return
  if (body.value === 'failed')
    body.value = 'pending'
  if (face.value === 'failed')
    face.value = 'pending'
})

const playing = ref(false)
let restart: ReturnType<typeof setTimeout> | undefined
let previousGroup: MotionAction | undefined

// Different poses can share the same star animation. Restart it with the body.
function animationGroup(action: MotionAction) {
  if (action === 'greet' || action === 'wake')
    return 'tap'
  if (action === 'celebrate')
    return 'success'
  return action
}

watch([ready, () => props.ticket], ([available, ticket]) => {
  clearTimeout(restart)
  if (!available)
    return
  const group = animationGroup(props.action)
  const start = () => {
    previousGroup = group
    playing.value = true
    emit('ready', ticket)
  }
  if (previousGroup === group && playing.value) {
    playing.value = false
    restart = setTimeout(start, 24)
  }
  else {
    start()
  }
}, { flush: 'post' })
onScopeDispose(() => clearTimeout(restart))
</script>

<template>
  <view
    class="yue-motion"
    :class="[`yue-motion--${action}`, { 'yue-motion--ready': ready, 'yue-motion--playing': playing, 'yue-motion--compact': compact }]"
    :data-action="action"
    aria-hidden="true"
  >
    <view v-if="!compact" class="yue-shadow" />
    <view class="yue-motion-body">
      <image v-if="body !== 'failed'" class="yue-material" :src="motionBody" mode="aspectFit" alt="" @load="body = 'loaded'" @error="unavailable('body')" />
      <view class="yue-expression-window">
        <view class="yue-expression">
          <image v-if="face !== 'failed'" class="yue-atlas" :src="expressionImage" mode="scaleToFill" alt="" @load="face = 'loaded'" @error="unavailable('face')" />
          <template v-if="!compact">
            <view v-for="point in eyeGlints" :key="point.left + point.top" class="yue-glint" :style="{ left: point.left, top: point.top }" />
          </template>
        </view>
      </view>
      <view v-if="!compact" class="yue-cheeks" />
    </view>
    <view v-if="!compact && action !== 'think' && action !== 'listen'" :key="action" class="yue-stars">
      <view class="yue-star" />
      <view class="yue-satellite" />
    </view>
    <view v-if="action === 'think'" class="yue-thought">
      <view v-for="dot in 3" :key="dot" class="yue-dot" />
    </view>
    <view v-else-if="action === 'listen'" class="yue-wave">
      <view v-for="bar in 3" :key="bar" class="yue-bar" />
    </view>
    <view v-else-if="action === 'check'" class="yue-reading-page">
      <view class="yue-line" />
      <view class="yue-line" />
    </view>
    <view v-else-if="action === 'success' || action === 'celebrate'" :key="`sparks-${action}`" class="yue-sparks">
      <view class="yue-star" />
      <view class="yue-star" />
    </view>
  </view>
</template>

<style src="./motion.css"></style>

<style scoped>
.yue-motion, .yue-motion-body { position: absolute; inset: 0; }
.yue-motion { visibility: hidden; overflow: hidden; pointer-events: none; }
.yue-motion--ready { visibility: visible; }
/* Keep the whole silhouette in one raster. Only its parent moves. */
.yue-material { position: absolute; inset: 0; display: block; width: 100%; height: 100%; }
/* Leave the interpolation fringe of neighbouring expressions outside the visible area. */
.yue-expression-window { position: absolute; overflow: hidden; clip-path: inset(4%); }
.yue-expression { position: absolute; top: 0; left: 0; max-width: none; }
.yue-atlas { display: block; width: 100%; height: 100%; }
.yue-glint { position: absolute; width: 12.8333%; height: 2%; }
.yue-glint::before, .yue-glint::after { content: ''; position: absolute; top: 0; left: 0; width: 3px; height: 3px; transform: translate(-50%, -50%) scale(.86); border-radius: 50%; background: radial-gradient(circle at 42% 40%, #fff 12%, #fffaf5da 55%, #f1edff00 74%); }
.yue-glint::after { left: 100%; }
.yue-cheeks { position: absolute; inset: 0; background: radial-gradient(ellipse 5.4% 3.2% at 30.4% 45.2%, #fc89b95c, transparent), radial-gradient(ellipse 5.4% 3.2% at 50.3% 45.2%, #fc89b95c, transparent); }
.yue-motion--tap .yue-cheeks, .yue-motion--celebrate .yue-cheeks { filter: saturate(1.4); }
.yue-shadow { position: absolute; top: 91%; left: 27%; width: 46%; height: 6%; background: radial-gradient(ellipse closest-side, #8c61cb36, #9164c800); }
.yue-motion--idle.yue-motion--playing .yue-shadow { animation: yue-hover 4.8s ease-in-out infinite; }
@keyframes yue-hover {
  25% { transform: scaleX(.82); opacity: .62; }
  75% { transform: scaleX(1.12); opacity: 1; }
}
.yue-stars { position: absolute; left: 66%; top: 15%; width: 18%; height: 22%; }
.yue-star, .yue-satellite {
  position: absolute;
  width: 62%;
  height: 59%;
  bottom: 5%;
  border-radius: 50%;
  background: linear-gradient(145deg, #fff3be 5%, #ffce77 42%, #f39a53 86%);
  clip-path: polygon(50% 0, 56% 21%, 62% 34%, 71% 41%, 100% 50%, 71% 59%, 62% 66%, 56% 79%, 50% 100%, 44% 79%, 38% 66%, 29% 59%, 0 50%, 29% 41%, 38% 34%, 44% 21%);
}
.yue-satellite { width: 28%; height: 28%; top: 0; right: 0; background: linear-gradient(#d3bfff, #9261e9); }
.yue-motion--idle.yue-motion--playing .yue-stars { animation: yue-drift 4.8s ease-in-out infinite; }
.yue-motion--idle.yue-motion--playing .yue-satellite { animation: yue-twinkle 4.8s ease-in-out infinite; }
.yue-motion--tap.yue-motion--playing .yue-stars, .yue-motion--wake.yue-motion--playing .yue-stars, .yue-motion--greet.yue-motion--playing .yue-stars { animation: yue-bounce .9s ease-in-out; }
.yue-motion--sleep .yue-stars, .yue-motion--sorry .yue-stars { opacity: .48; transform: scale(.75) translateY(12%); }
@keyframes yue-drift {
  36% { transform: translate(3%, -10%) rotate(5deg); }
  82% { transform: translate(-2%, 5%) rotate(-4deg); }
}
@keyframes yue-twinkle {
  36%, 66% { opacity: .7; transform: scale(.8); }
  50% { opacity: 1; transform: scale(1.14); }
}
@keyframes yue-bounce {
  16% { transform: scale(.72) rotate(-12deg); }
  42% { transform: translate(10%, -19%) scale(1.14) rotate(14deg); }
  70% { transform: translateY(3%) rotate(-5deg); }
}
.yue-wave { position: absolute; top: 24%; left: 71%; display: flex; gap: 12%; width: 10%; height: 10%; }
.yue-bar { width: 16%; border-radius: 6px; background: #9971d8; }
.yue-motion--playing .yue-bar { animation: yue-pulse 1.2s ease-in-out infinite; }
.yue-bar:nth-child(2) { animation-delay: -.24s; }
.yue-bar:nth-child(3) { animation-delay: -.48s; }
@keyframes yue-pulse { 0%, 100% { transform: scaleY(.35); } 50% { transform: scaleY(1); } }
.yue-thought { position: absolute; top: 17.5%; left: 78%; display: flex; gap: 3%; width: 14%; height: 2.4%; }
.yue-dot { width: 21%; height: 100%; border-radius: 50%; background: #895bcc; }
.yue-motion--playing .yue-dot { animation: yue-dot 1.25s ease-in-out infinite; }
.yue-motion--playing .yue-dot:nth-child(2) { animation-delay: .16s; }
.yue-motion--playing .yue-dot:nth-child(3) { animation-delay: .32s; }
.yue-reading-page {
  position: absolute;
  top: 61%;
  left: 6%;
  width: 12%;
  height: 15%;
  box-sizing: border-box;
  border: 1px solid var(--ny-purple);
  border-radius: 12%;
  background: var(--ny-surface);
  opacity: 0;
}
.yue-line { position: absolute; left: 20%; top: 34%; width: 60%; height: 1px; border-radius: 1px; background: var(--ny-purple); opacity: .72; }
.yue-line + .yue-line { top: 58%; width: 44%; }
.yue-motion--playing .yue-reading-page { animation: yue-reading-page 2.4s ease-in-out infinite; }
@keyframes yue-dot { 50% { opacity: .4; transform: translateY(-60%); } }
@keyframes yue-reading-page {
  0%, 100% { opacity: 0; transform: translateY(12%) rotate(-7deg); }
  20%, 74% { opacity: 1; transform: translateY(0) rotate(-7deg); }
}
.yue-sparks { position: absolute; inset: 0; }
.yue-sparks .yue-star { width: 8%; height: 9%; left: 10%; top: 34%; opacity: 0; }
.yue-sparks .yue-star + .yue-star { left: 87%; top: 62%; background: #ad77e9; animation-delay: .21s; }
.yue-motion--playing .yue-sparks .yue-star { animation-name: yue-sparkle; animation-duration: 1.12s; animation-fill-mode: both; }
@keyframes yue-sparkle { 26% { opacity: 1; } 75% { transform: translateY(-128%) scale(1.15) rotate(25deg); } }
@media (prefers-reduced-motion: reduce) {
  .yue-motion--ready .yue-motion-body, .yue-motion--ready .yue-expression,
  .yue-shadow, .yue-stars, .yue-star, .yue-satellite, .yue-dot, .yue-bar, .yue-reading-page { animation: none !important; }
  .yue-thought, .yue-wave, .yue-reading-page, .yue-sparks { display: none; }
}
</style>
