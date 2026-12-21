<script setup lang="ts">
import WdRootPortal from '@wot-ui/ui/components/wd-root-portal/wd-root-portal.vue'

defineProps<{ opened: boolean, inline: boolean }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <WdRootPortal v-if="inline && opened">
    <view class="wall-image-viewer" @tap.stop @touchmove.stop.prevent>
      <slot />
    </view>
  </WdRootPortal>
  <page-container
    v-else-if="!inline"
    :show="opened" position="center" :z-index="1000" :overlay="false" :duration="0"
    custom-style="width:100%;height:100vh;background:#141316;" @beforeleave="emit('close')"
  >
    <slot />
  </page-container>
</template>

<style scoped>
.wall-image-viewer {
  position: fixed;
  inset: 0;
  z-index: 1000;
  background: #141316;
  overscroll-behavior: contain;
}
</style>
