<script setup lang="ts">
withDefaults(defineProps<{ inverse?: boolean, compact?: boolean }>(), { inverse: false, compact: false })
</script>

<template>
  <view class="campus-brand" :class="{ inverse, compact }">
    <view class="brand-symbol" aria-hidden="true">
      <view class="brand-loop first" />
      <view class="brand-loop second" />
      <view class="brand-seed" />
    </view>
    <view v-if="!compact" class="brand-wordmark">
      <text class="brand-name">江粤校园</text>
      <text class="brand-latin">JIANGYUE CAMPUS</text>
    </view>
  </view>
</template>

<style scoped>
.campus-brand { display: inline-flex; align-items: center; gap: 18rpx; color: var(--ny-ink); }
.brand-symbol { position: relative; flex: 0 0 64rpx; width: 64rpx; height: 60rpx; }
.brand-loop { position: absolute; box-sizing: border-box; width: 42rpx; height: 54rpx; border: 6rpx solid var(--ny-purple); border-radius: 50%; transform: rotate(36deg); }
.first { top: 0; left: 0; border-color: var(--ny-brand-pink); }
.second { top: 8rpx; left: 24rpx; border-color: var(--ny-purple); }
.brand-seed { position: absolute; right: -2rpx; top: 0; width: 10rpx; height: 10rpx; border-radius: 50%; background: var(--ny-brand-pink); }
.brand-wordmark { display: flex; flex-direction: column; }
.brand-name { font-size: 31rpx; font-weight: 750; line-height: 1.35; letter-spacing: 2rpx; }
.brand-latin { margin-top: 4rpx; font-size: 15rpx; font-weight: 650; letter-spacing: 2.2rpx; line-height: 1.2; }
.inverse { color: #fff; }
.inverse .first { border-color: #efa4d0; }
.inverse .second { border-color: #e1d4f4; }
.inverse .brand-seed { background: #efa4d0; }
</style>
