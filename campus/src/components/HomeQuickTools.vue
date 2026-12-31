<script setup lang="ts">
import type { HomeTool } from '../stores/home-preferences'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import WdPopup from '@wot-ui/ui/components/wd-popup/wd-popup.vue'
import { computed, ref } from 'vue'
import { homeTools, homeToolView, maxQuickTools } from '../stores/home-preferences'
import { reducedMotion } from '../utils/motion'

const props = defineProps<{ tools?: HomeTool[] }>()
const emit = defineEmits<{ edit: [] }>()
const directoryOpen = ref(false)
const shortcuts = computed(() => (props.tools ?? []).slice(0, maxQuickTools).map(homeToolView))
const directoryTools = computed(() => [
  ...homeTools,
  ...(props.tools ?? []).slice(maxQuickTools).filter(tool => typeof tool !== 'string').map(homeToolView),
])

function openTool(url: string) {
  uni.navigateTo({
    url,
    success: () => { directoryOpen.value = false },
    fail: () => uni.showToast({ title: '暂时无法打开，请重试', icon: 'none' }),
  })
}
function edit() {
  directoryOpen.value = false
  emit('edit')
}
</script>

<template>
  <view class="quick-section" aria-label="常用工具">
    <view class="quick-grid" :class="{ kinetic: !reducedMotion }">
      <button v-for="tool in shortcuts" :key="tool.id" class="quick-tool" hover-class="ny-pressed" :aria-label="tool.title" @click="openTool(tool.url)">
        <view class="quick-icon">
          <WdIcon :name="tool.icon" size="25px" />
        </view>
        <text class="quick-title">{{ tool.title }}</text>
      </button>
      <button class="quick-tool" hover-class="ny-pressed" aria-label="更多工具" :aria-expanded="directoryOpen" @click="directoryOpen = true">
        <view class="quick-icon">
          <WdIcon name="apps" size="25px" />
        </view>
        <text class="quick-title">更多</text>
      </button>
    </view>
    <WdPopup v-model="directoryOpen" :duration="reducedMotion ? 0 : 220" :z-index="999" position="bottom" safe-area-inset-bottom custom-style="bottom: var(--window-bottom, 0px)">
      <view class="sheet">
        <view class="sheet-head">
          <text class="heading">全部工具</text>
          <button class="edit" hover-class="ny-pressed" @click="edit">
            编辑首页
          </button>
          <button class="close" aria-label="关闭全部工具" hover-class="ny-pressed" @click="directoryOpen = false">
            <WdIcon name="close" size="30rpx" />
          </button>
        </view>
        <scroll-view class="sheet-scroll" scroll-y>
          <view class="directory-grid">
            <button v-for="tool in directoryTools" :key="tool.id" class="directory-tool" hover-class="ny-pressed" @click="openTool(tool.url)">
              <WdIcon :name="tool.icon" size="20px" /><text class="directory-title">{{ tool.title }}</text>
            </button>
          </view>
        </scroll-view>
      </view>
    </WdPopup>
  </view>
</template>

<style scoped>
.quick-section { margin: 16px 0 12px; }
.heading { display: block; color: var(--ny-ink); font-size: 31rpx; font-weight: 700; line-height: 1.4; }
.quick-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px 0; padding: 10px 0; background: var(--ny-surface); border-radius: var(--ny-radius-lg); }
.quick-tool, .directory-tool, .edit, .close { box-sizing: border-box; margin: 0; border: 0; background: transparent; font-weight: 500; }
.quick-tool::after, .directory-tool::after, .edit::after, .close::after { border: 0; }
.quick-tool { display: flex; min-width: 0; min-height: 68px; flex-direction: column; justify-content: center; align-items: center; gap: 7px; padding: 6px 2px; color: var(--ny-purple); }
.quick-icon { display: flex; align-items: center; justify-content: center; height: 28px; }
.kinetic .quick-icon { transition: transform 130ms var(--ny-motion-out); }
.kinetic .ny-pressed .quick-icon, .kinetic .quick-tool:active .quick-icon { transform: scale(.92) translateY(1px); transition-duration: 80ms; }
.quick-title { display: -webkit-box; overflow: hidden; width: 100%; max-height: 2.9em; color: var(--ny-ink); font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.sheet { padding: 12rpx var(--ny-page-gutter) 24rpx; background: var(--ny-surface); color: var(--ny-ink); }
.sheet-head { display: flex; align-items: center; gap: 12rpx; }
.sheet-head .heading { flex: 1; }
.sheet-head .edit, .sheet-head .close { display: flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 12rpx; color: var(--ny-purple); font-size: 26rpx; }
.close { min-width: 44px; }
.sheet-scroll { max-height: 60vh; }
.directory-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 24rpx; }
.directory-tool { display: flex; align-items: center; gap: 14rpx; min-height: 50px; width: 100%; padding: 6rpx 4rpx; color: var(--ny-purple); text-align: left; }
.directory-title { color: var(--ny-ink); font-size: 14px; line-height: 1.45; }
</style>
