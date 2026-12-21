<script setup lang="ts">
withDefaults(defineProps<{ size?: string, decorative?: boolean }>(), { size: '80rpx', decorative: false })
</script>

<template>
  <view class="mark" :style="{ width: size, height: size }" :role="decorative ? undefined : 'img'" :aria-hidden="decorative" :aria-label="decorative ? undefined : '南粤老油条称号标记'">
    <view class="pastry" aria-hidden="true">
      <view class="strand back" />
      <view class="strand front" />
      <view class="ridge upper" />
      <view class="ridge lower" />
      <view class="sleeve">
        <view class="crease" />
      </view>
    </view>
  </view>
</template>

<style scoped>
.mark { position: relative; display: inline-block; flex: none; box-sizing: border-box; vertical-align: middle; overflow: hidden; border-radius: 50%; background: #fff2d2; }
.pastry { position: absolute; top: 8%; left: 33%; width: 34%; height: 84%; transform: rotate(33deg); }
.strand { position: absolute; width: 55%; background: #ecab44; border-radius: 48% 48% 35% 35% / 13% 13% 9% 9%; }
.back { right: 0; top: 4%; height: 93%; background: #c9812b; transform: rotate(3deg); }
.front { left: 0; top: 0; height: 99%; background: #f3b955; transform: rotate(-3deg); }
.ridge { position: absolute; left: 3%; width: 89%; height: 11%; border-radius: 48%; background: #e9a13c; transform: rotate(-28deg); }
.upper { top: 17%; }
.lower { top: 39%; }
.sleeve { position: absolute; left: -9%; bottom: 0; width: 118%; height: 36%; overflow: hidden; border-radius: 8% 8% 26% 26%; background: #52366d; transform: rotate(-4deg); }
.crease { position: absolute; top: 38%; left: -8%; width: 122%; height: 13%; background: #bda6cb; transform: rotate(-24deg); }
</style>
