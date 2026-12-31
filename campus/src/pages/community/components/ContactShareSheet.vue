<script setup lang="ts">
import WdPopup from '@wot-ui/ui/components/wd-popup/wd-popup.vue'
import { ref, watch } from 'vue'
import { reducedMotion } from '../../../utils/motion'

const props = defineProps<{ modelValue: boolean, recipientName: string, disabled?: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'share': [contact: { kind: 'wechat' | 'phone', value: string }]
}>()
const kind = ref<'wechat' | 'phone'>('wechat')
const value = ref('')
const issue = ref('')
watch(() => props.modelValue, () => {
  value.value = ''
  issue.value = ''
})
function share() {
  const contact = kind.value === 'phone' ? value.value.trim().replace(/[ ()-]/g, '') : value.value.trim()
  if (!contact || contact.length > 40) {
    issue.value = '请填写 1～40 字的联系方式。'
    return
  }
  if (kind.value === 'phone' && !/^\+?\d{6,20}$/.test(contact)) {
    issue.value = '请核对手机号，可包含国家区号、空格和短横线。'
    return
  }
  if (/\s/.test(contact)) {
    issue.value = '请填写连续的微信号，不要包含空格或换行。'
    return
  }
  emit('share', { kind: kind.value, value: contact })
}
</script>

<template>
  <WdPopup :model-value="modelValue" position="bottom" :duration="reducedMotion ? 0 : 220" :z-index="999" safe-area-inset-bottom @update:model-value="emit('update:modelValue', $event)">
    <view class="contact-sheet">
      <view class="sheet-top">
        <text class="sheet-title">分享我的联系方式</text>
        <button class="ny-link" :disabled="disabled" @click="emit('update:modelValue', false)">
          关闭
        </button>
      </view>
      <text class="recipient">仅分享给 {{ recipientName }}</text>
      <view class="kind-row">
        <button :class="{ active: kind === 'wechat' }" :disabled="disabled" @click="kind = 'wechat'; value = ''">
          微信号
        </button>
        <button :class="{ active: kind === 'phone' }" :disabled="disabled" @click="kind = 'phone'; value = ''">
          手机号
        </button>
      </view>
      <input v-model="value" class="ny-field contact-field" :disabled="disabled" :maxlength="40" :placeholder="kind === 'wechat' ? '填写你愿意提供的微信号' : '填写你愿意提供的手机号'" :aria-label="kind === 'wechat' ? '我的微信号' : '我的手机号'">
      <text v-if="issue" class="issue" role="status">{{ issue }}</text>
      <text class="note">选一种即可。对方可以复制或截图，请确认接收人；举报时，授权管理员可按需核查。</text>
      <button class="ny-button" :disabled="disabled || !value.trim()" @click="share">
        {{ disabled ? '正在处理…' : '确认接收人并继续' }}
      </button>
    </view>
  </WdPopup>
</template>

<style scoped>
.contact-sheet { padding: 28rpx 36rpx 40rpx; background: var(--ny-surface); color: var(--ny-ink); }
.sheet-top { display: flex; align-items: center; justify-content: space-between; }
.sheet-title { font-size: 32rpx; font-weight: 650; }
.sheet-top button { margin: 0; }
.recipient { display: block; margin: 8rpx 0 24rpx; color: var(--ny-purple); font-size: 25rpx; }
.kind-row { display: flex; gap: 20rpx; margin-bottom: 20rpx; }
.kind-row button { flex: 1; min-height: 84rpx; margin: 0; border: 1rpx solid var(--ny-line); background: var(--ny-paper); color: var(--ny-ink-secondary); font-size: 26rpx; }
.kind-row button.active { border-color: var(--ny-purple); color: var(--ny-purple); }
.contact-field { box-sizing: border-box; width: 100%; min-height: 94rpx; padding: 20rpx; background: var(--ny-paper); }
.note { display: block; margin: 20rpx 0 30rpx; color: var(--ny-ink-tertiary); font-size: 23rpx; line-height: 1.7; }
.issue { display: block; margin-top: 14rpx; color: var(--ny-warning); font-size: 24rpx; }
</style>
