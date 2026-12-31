<script setup lang="ts">
import type { ShopStore } from '../repositories/shops'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import WdPopup from '@wot-ui/ui/components/wd-popup/wd-popup.vue'
import { onScopeDispose, ref, watch } from 'vue'
import { shopDetailUrl, shopRepository } from '../repositories/shops'
import { reducedMotion } from '../utils/motion'
import { uniqueById } from '../utils/pagination'
import CampusState from './CampusState.vue'

const props = defineProps<{ modelValue?: string, disabled?: boolean, scopeKey: string }>()
const emit = defineEmits<{ 'update:modelValue': [string | undefined] }>()
const visible = ref(false)
const loading = ref(false)
const error = ref('')
const linkedName = ref('')
const stores = ref<ShopStore[]>([])
const selected = ref<ShopStore>()
const nextCursor = ref<string>()
let revision = 0

async function load(cursor?: string) {
  const request = ++revision
  loading.value = true
  error.value = ''
  if (!cursor) {
    stores.value = []
    selected.value = undefined
    nextCursor.value = undefined
  }
  try {
    const result = await shopRepository.listStores({ scope: 'all', cursor })
    if (request !== revision || !visible.value)
      return
    stores.value = uniqueById(stores.value, result.items)
    selected.value ??= stores.value.find(item => item.id === props.modelValue)
    nextCursor.value = result.hasMore && result.cursor !== cursor ? result.cursor : undefined
  }
  catch {
    if (request === revision && visible.value)
      error.value = '门店列表暂时无法读取。'
  }
  finally {
    if (request === revision && visible.value)
      loading.value = false
  }
}

function open() {
  if (!props.disabled) {
    visible.value = true
    void load()
  }
}

function applyLink() {
  if (!selected.value || props.disabled)
    return
  linkedName.value = selected.value.name
  emit('update:modelValue', selected.value.id)
  visible.value = false
}

function openReview() {
  if (!selected.value || props.disabled)
    return
  const storeId = selected.value.id
  visible.value = false
  uni.navigateTo({
    url: `${shopDetailUrl(storeId)}&write=1`,
    fail: () => uni.showToast({ title: '门店暂时无法打开，请重试', icon: 'none' }),
  })
}

watch(() => props.scopeKey, () => {
  revision++
  visible.value = false
})
watch(() => [props.modelValue, props.scopeKey] as const, async ([storeId, scopeKey]) => {
  linkedName.value = ''
  if (!storeId)
    return
  const listed = stores.value.find(item => item.id === storeId)
  if (listed) {
    linkedName.value = listed.name
    return
  }
  try {
    const result = await shopRepository.getStore({ storeId })
    if (props.modelValue === storeId && props.scopeKey === scopeKey)
      linkedName.value = result.store.name
  }
  catch {
    // The selected ID remains in the draft so its author can replace or remove it.
  }
}, { immediate: true })
onScopeDispose(() => {
  revision++
})
</script>

<template>
  <view class="shop-post-picker">
    <button class="shop-post-select" :disabled="disabled" @click="open">
      <WdIcon name="location" size="28rpx" />
      <text>{{ modelValue ? linkedName || '已关联门店' : '探店' }}</text>
      <WdIcon name="arrow-right" size="24rpx" />
    </button>
    <button v-if="modelValue" class="shop-post-clear" :disabled="disabled" @click="emit('update:modelValue', undefined)">
      移除关联
    </button>
  </view>
  <WdPopup
    v-model="visible" position="bottom" :z-index="999" :duration="reducedMotion ? 0 : 220" round custom-class="ny-popup" safe-area-inset-bottom
    custom-style="bottom:var(--window-bottom,0px)"
  >
    <view class="shop-post-popup" :class="{ 'picker-motion': !reducedMotion }">
      <view class="shop-post-header">
        <text>选择门店</text>
        <button class="shop-post-clear" @click="visible = false">
          关闭
        </button>
      </view>
      <CampusState v-if="loading && !stores.length" title="正在加载门店" tone="loading" />
      <CampusState v-else-if="error && !stores.length" :title="error" tone="error">
        <button class="ny-button-secondary" @click="load(nextCursor)">
          重试
        </button>
      </CampusState>
      <CampusState v-else-if="!stores.length && !nextCursor" title="暂无可关联的门店" />
      <template v-else>
        <scroll-view scroll-y class="shop-post-results">
          <button
            v-for="item in stores" :key="item.id" class="shop-post-result" hover-class="ny-pressed"
            :class="{ selected: selected?.id === item.id }"
            :aria-pressed="selected?.id === item.id" @click="selected = item"
          >
            <text>{{ item.name }}</text>
            <text class="shop-post-meta">{{ item.location || item.district || item.campus }}</text>
          </button>
        </scroll-view>
        <button v-if="nextCursor" class="shop-post-clear" :disabled="loading" @click="load(nextCursor)">
          {{ error ? '重试加载更多门店' : '更多门店' }}
        </button>
        <view class="shop-post-actions">
          <button class="ny-button-secondary" :disabled="!selected || disabled" @click="openReview">
            写评价
          </button>
          <button class="ny-button" :disabled="!selected || disabled" @click="applyLink">
            关联到帖子
          </button>
        </view>
      </template>
    </view>
  </WdPopup>
</template>

<style scoped>
.shop-post-picker { display: flex; align-items: center; gap: 12rpx; margin-top: 18rpx; }
.shop-post-select, .shop-post-clear { display: flex; align-items: center; justify-content: center; gap: 10rpx; min-height: 78rpx; margin: 0; padding: 0 18rpx; border-radius: 8rpx; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 24rpx; }
.shop-post-clear { background: transparent; color: var(--ny-ink-secondary); }
.shop-post-select::after, .shop-post-clear::after, .shop-post-result::after { border: 0; }
.shop-post-popup {
  --shop-post-window-padding: calc(var(--window-top, env(safe-area-inset-top, 0px)) + var(--window-bottom, 0px) + env(safe-area-inset-bottom, 0px));
  --shop-post-room: calc(100vh - var(--shop-post-window-padding));
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  max-height: var(--shop-post-room);
  padding: 24rpx 32rpx;
  background: var(--ny-surface);
}
@supports (height: 100dvh) {
  .shop-post-popup { --shop-post-room: calc(100dvh - var(--shop-post-window-padding)); }
}
.shop-post-header { display: flex; flex-shrink: 0; justify-content: space-between; align-items: center; color: var(--ny-ink); font-size: 30rpx; font-weight: 650; }
.shop-post-results {
  /* Reserve the heading, pagination, actions and their spacing before sizing the list. */
  min-height: 0;
  max-height: max(0px, min(52vh, calc(var(--shop-post-room) - 320rpx)));
  overflow: hidden;
}
.shop-post-popup > .shop-post-clear { flex-shrink: 0; }
.shop-post-result { display: flex; flex-direction: column; align-items: flex-start; gap: 4rpx; width: 100%; min-height: 84rpx; margin: 0; padding: 14rpx 18rpx; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: var(--ny-surface); color: var(--ny-ink); font-size: 27rpx; line-height: 1.35; text-align: left; }
.picker-motion .shop-post-result { transition: background-color var(--ny-motion-fast) var(--ny-motion-out); }
.shop-post-result.selected { background: var(--ny-surface-tint); color: var(--ny-purple); }
.shop-post-meta { color: var(--ny-ink-secondary); font-size: 23rpx; }
.shop-post-actions { display: flex; flex-shrink: 0; justify-content: flex-end; gap: 12rpx; margin-top: 24rpx; }
.shop-post-actions button { margin: 0; }
</style>
