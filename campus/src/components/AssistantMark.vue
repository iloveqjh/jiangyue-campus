<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'
import AssistantMotion from '../pages/assistant-motion/AssistantMotion.vue'
import { useHomePreferences } from '../stores/home-preferences'
import { reducedMotion } from '../utils/motion'

const props = withDefaults(defineProps<{
  size?: number
  animated?: boolean
  interactive?: boolean
  engaged?: boolean
  busy?: 'think' | 'check'
  answerTurn?: number
  answerPose?: 'reply' | 'success' | 'sorry'
}>(), { size: 26 })

const durations = { greet: 1350, tap: 900, reply: 900, success: 1450, sorry: 1550, wake: 1500 }
type Reaction = keyof typeof durations
const prefs = useHomePreferences()
const playing = computed(() => props.animated && prefs.preferences.motion && !reducedMotion.value)
const reaction = ref<Reaction>()
const sleeping = ref(false)
const visibleBusy = ref<typeof props.busy>()
const revision = ref(0)
const loaded = ref('')
const action = computed(() => {
  if (playing.value)
    return visibleBusy.value ?? reaction.value ?? (props.interactive ? sleeping.value ? 'sleep' : 'idle' : undefined)
  return props.interactive && props.animated ? 'still' : undefined
})
const ticket = computed(() => action.value ? `${action.value}-${revision.value}` : '')
let reactionTimer: ReturnType<typeof setTimeout> | undefined
let busyTimer: ReturnType<typeof setTimeout> | undefined
let greeted = false

function stop() {
  clearTimeout(reactionTimer)
  reaction.value = undefined
}

function play(next: Reaction) {
  if (!playing.value || props.busy)
    return
  stop()
  reaction.value = next
  revision.value++
}

function touch() {
  const next = sleeping.value ? 'wake' : 'tap'
  sleeping.value = false
  play(next)
}

function reveal(token: string) {
  if (token !== ticket.value || token === loaded.value)
    return
  loaded.value = token
  if (reaction.value && !props.busy)
    reactionTimer = setTimeout(stop, durations[reaction.value])
}

watch(action, (next) => {
  if (!next)
    loaded.value = ''
})
watch([playing, () => props.busy], ([enabled, busy]) => {
  clearTimeout(busyTimer)
  if (!enabled || busy)
    stop()
  if (!enabled || !busy) {
    visibleBusy.value = undefined
    return
  }
  if (visibleBusy.value) {
    visibleBusy.value = busy
    return
  }
  busyTimer = setTimeout(() => {
    visibleBusy.value = busy
  }, 160)
}, { immediate: true })
watch(() => props.answerTurn, (turn) => {
  if (turn)
    play(props.answerPose ?? 'reply')
}, { immediate: true })
watch([playing, () => props.interactive, () => props.engaged, reaction], ([enabled, interactive, engaged, reacting], _, cleanup) => {
  if (!enabled || !interactive) {
    sleeping.value = false
    return
  }
  if (engaged) {
    if (sleeping.value) {
      sleeping.value = false
      play('wake')
    }
    return
  }
  if (!greeted && !reacting && !props.busy) {
    greeted = true
    play('greet')
    return
  }
  if (!reacting && !sleeping.value) {
    const timer = setTimeout(() => {
      sleeping.value = true
    }, 30_000)
    cleanup(() => clearTimeout(timer))
  }
}, { immediate: true })
onScopeDispose(() => {
  clearTimeout(busyTimer)
  stop()
})
</script>

<template>
  <view class="mark" :style="{ width: `${size}px`, height: `${size}px` }">
    <image class="moon" :class="{ 'motion-ready': action && loaded }" src="/static/assistant/xiaoyue-portrait.png" mode="aspectFit" alt="" />
    <AssistantMotion v-if="action" :action="action" :ticket="ticket" :compact="!interactive" @ready="reveal" @unavailable="loaded = ''" />
    <button v-if="interactive && playing" class="moon-touch" aria-label="点一下小粤" @click.stop="touch" />
  </view>
</template>

<style scoped>
.mark { position: relative; display: flex; flex: none; align-items: center; justify-content: center; overflow: hidden; font-size: 0; line-height: 0; }
.moon { width: 100%; height: 100%; }
.moon.motion-ready { visibility: hidden; }
.moon-touch { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; padding: 0; background: transparent; }
.moon-touch::after { border: 0; }
</style>
