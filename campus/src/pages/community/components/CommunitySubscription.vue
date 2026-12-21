<script setup lang="ts">
import type { SubscriptionOffer } from '../../../services/subscriptions/consent'
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import { onUnmounted, ref, watch } from 'vue'
import { createCloudSubscriptionPort } from '../../../services/subscriptions/cloud-port'
import { getWeChatSubscriptionPrompt, prepareSubscriptionOffer } from '../../../services/subscriptions/consent'
import { useCommunityStore } from '../../../stores/community'
import SubscriptionOfferView from './SubscriptionOffer.vue'

const props = defineProps<{ postId: string, eventKind: 'post_comment' | 'task_update', refreshKey?: number }>()
const store = useCommunityStore()
const offer = ref<SubscriptionOffer | null>(null)
const canStop = ref(false)
const stopping = ref(false)
const feedback = ref('')
let active = true
let revision = 0
let disposed = false
const port = createCloudSubscriptionPort()
const scopeKey = () => JSON.stringify([props.postId, props.eventKind, props.refreshKey, store.backendMode, store.backendEnvironment, store.currentUser.id, store.accountRevision])
const enabled = () => active && !disposed && store.backendMode === 'cloud' && store.accountState === 'active'
async function prepare() {
  const token = ++revision
  offer.value = null
  canStop.value = false
  stopping.value = false
  feedback.value = ''
  if (!enabled())
    return
  const scope = scopeKey()
  const current = () => enabled() && token === revision && scope === scopeKey()
  const target = { postId: props.postId, eventKind: props.eventKind }
  try {
    const status = await port.getStatus(target)
    if (!current() || status.status !== 'available')
      return
    if (status.canRevoke) {
      canStop.value = true
      return
    }
  }
  catch { return }
  const result = await prepareSubscriptionOffer(target, port, getWeChatSubscriptionPrompt('cloud'), current)
  if (current())
    offer.value = result
}
async function stop() {
  if (!enabled() || stopping.value || !canStop.value)
    return
  const scope = scopeKey()
  const token = revision
  const current = () => enabled() && token === revision && scope === scopeKey()
  stopping.value = true
  try {
    const result = await port.revoke({ postId: props.postId, eventKind: props.eventKind })
    if (current()) {
      canStop.value = result.status !== 'revoked'
      feedback.value = result.status === 'revoked' ? '已撤回本次提醒。' : '暂未确认撤回，请重试。'
    }
  }
  catch {
    if (current())
      feedback.value = '暂未确认撤回，请重试。'
  }
  finally {
    if (current())
      stopping.value = false
  }
}
async function checkCanStop() {
  if (!enabled())
    return null
  const scope = scopeKey()
  const token = revision
  try {
    const status = await port.getStatus({ postId: props.postId, eventKind: props.eventKind })
    return enabled() && token === revision && scope === scopeKey() && status.status === 'available' ? status.canRevoke : null
  }
  catch { return null }
}
function hide() {
  active = false
  revision++
  offer.value = null
  canStop.value = false
  feedback.value = ''
}
watch(() => [props.postId, props.eventKind, props.refreshKey, store.backendMode, store.backendEnvironment, store.accountState, store.accountRevision, store.currentUser.id], () => {
  void prepare()
}, { immediate: true })
onShow(() => {
  active = true
  void prepare()
})
onHide(hide)
onUnload(hide)
onUnmounted(() => {
  disposed = true
  hide()
})
</script>

<template>
  <view v-if="offer || canStop || feedback" :class="{ 'reminder-row': eventKind === 'post_comment' }">
    <SubscriptionOfferView v-if="offer" :offer="offer" :check-can-stop="checkCanStop" />
    <template v-else>
      <button v-if="canStop" class="reminder-action" :disabled="stopping" @click="stop">
        撤回本次提醒
      </button>
      <text v-if="feedback" class="reminder-feedback">{{ feedback }}</text>
    </template>
  </view>
</template>

<style scoped>
.reminder-row { padding: 0 var(--ny-page-gutter); }
.reminder-action { display: inline-flex; align-items: center; min-height: 88rpx; margin: 0; padding: 0; background: transparent; color: var(--ny-purple); font-size: 25rpx; line-height: 88rpx; }
.reminder-feedback { display: block; padding: 16rpx 0; color: var(--ny-ink-secondary); font-size: 24rpx; }
</style>
