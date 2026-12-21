<script setup lang="ts">
import type { ConsentFeedback, SubscriptionOffer } from '../../../services/subscriptions/consent'
import { ref, watch } from 'vue'

const props = defineProps<{ offer: SubscriptionOffer, checkCanStop: () => Promise<boolean | null> }>()

const action = ref<'subscribe' | 'check' | 'stop' | null>('subscribe')
const busy = ref(false)
const feedback = ref('')

const messages: Record<ConsentFeedback, string> = {
  'accept': '已记录本次订阅，请以站内消息为准。',
  'reject': '已选择不接收本次微信提醒。',
  'ban': '当前微信模板不可用。',
  'disabled': '微信订阅消息已关闭。',
  'error': '暂时无法开启微信提醒。',
  'unavailable': '本次微信提醒入口已失效。',
  'record-failed': '暂未确认本次订阅，可核对提醒状态。',
}

watch(() => props.offer, () => {
  action.value = 'subscribe'
  busy.value = false
  feedback.value = ''
})

async function request() {
  if (action.value !== 'subscribe' || busy.value)
    return
  const offer = props.offer
  busy.value = true
  const result = await offer.request()
  if (props.offer !== offer)
    return
  busy.value = false
  action.value = result === 'accept' ? 'stop' : result === 'record-failed' ? 'check' : null
  feedback.value = messages[result]
}

async function check() {
  if (action.value !== 'check' || busy.value)
    return
  const offer = props.offer
  busy.value = true
  const canStop = await props.checkCanStop()
  if (props.offer !== offer)
    return
  busy.value = false
  if (canStop === null) {
    feedback.value = '暂时无法核对，请稍后重试。'
    return
  }
  action.value = canStop ? 'stop' : null
  feedback.value = canStop ? messages.accept : '当前没有可撤回的微信提醒。'
}

async function stop() {
  if (action.value !== 'stop' || busy.value)
    return
  const offer = props.offer
  busy.value = true
  const success = await offer.stop()
  if (props.offer !== offer)
    return
  busy.value = false
  if (success)
    action.value = null
  feedback.value = success ? '已撤回本次提醒。' : '暂未确认撤回，请重试。'
}
</script>

<template>
  <view class="reminder-offer">
    <button v-if="action === 'subscribe'" class="reminder-action" :disabled="busy" @click="request">
      订阅一次微信提醒
    </button>
    <button v-else-if="action === 'check'" class="reminder-action" :disabled="busy" @click="check">
      核对提醒状态
    </button>
    <button v-else-if="action === 'stop'" class="reminder-action" :disabled="busy" @click="stop">
      撤回本次提醒
    </button>
    <text v-if="feedback" class="reminder-feedback">{{ feedback }}</text>
  </view>
</template>

<style scoped>
.reminder-offer { display: flex; flex-wrap: wrap; align-items: center; gap: 4rpx 20rpx; }
.reminder-action { min-height: 88rpx; margin: 0; padding: 0; background: transparent; color: var(--ny-purple); font-size: 25rpx; line-height: 88rpx; }
.reminder-feedback { color: var(--ny-ink-secondary); font-size: 24rpx; }
</style>
