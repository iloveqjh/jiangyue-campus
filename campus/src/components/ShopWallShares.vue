<script setup lang="ts">
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { onScopeDispose, ref, watch } from 'vue'
import { shopDetailUrl, shopPreviewActorEvent, shopRepository } from '../repositories/shops'
import { uniqueById } from '../utils/pagination'
import { formatShopTime } from '../utils/shop-time'

type Share = Awaited<ReturnType<typeof shopRepository.listWallShares>>['items'][number]
const props = defineProps<{ refreshTick: number }>()
const shares = ref<Share[]>([])
const loading = ref(false)
const failed = ref(false)
const nextCursor = ref<string>()
let loadRevision = 0

async function load(cursor?: string) {
  const revision = ++loadRevision
  if (!cursor) {
    shares.value = []
    nextCursor.value = undefined
  }
  failed.value = false
  loading.value = true
  try {
    const page = await shopRepository.listWallShares({ cursor, limit: 3 })
    if (revision === loadRevision) {
      shares.value = uniqueById(shares.value, page.items)
      nextCursor.value = page.hasMore && page.cursor !== cursor ? page.cursor : undefined
    }
  }
  catch {
    if (revision === loadRevision)
      failed.value = true
  }
  finally {
    if (revision === loadRevision)
      loading.value = false
  }
}

function refresh() {
  void load()
}

function open(share: Share) {
  uni.navigateTo({
    url: shopDetailUrl(share.storeId, share.reviewId),
    fail: () => uni.showToast({ title: '评价暂时无法打开，请重试', icon: 'none' }),
  })
}

uni.$on?.(shopPreviewActorEvent, refresh)
onScopeDispose(() => {
  loadRevision++
  uni.$off?.(shopPreviewActorEvent, refresh)
})
watch(() => props.refreshTick, refresh, { immediate: true })
</script>

<template>
  <view v-if="shares.length || failed || nextCursor" class="shop-wall-shares">
    <text class="shop-wall-heading">同学的探店评价</text>
    <view v-for="share in shares" :key="share.id" class="shop-wall-share" hover-class="ny-pressed" role="button" @click="open(share)">
      <view class="shop-wall-meta">
        <text class="shop-wall-name">{{ share.storeName }}</text>
        <text class="shop-wall-score">{{ share.score }} 分</text>
      </view>
      <text class="shop-wall-content">{{ share.content }}</text>
      <view class="shop-wall-meta shop-wall-foot">
        <text>{{ share.authorName }} · {{ formatShopTime(share.sharedAt) }}</text>
        <text class="shop-wall-open">查看评价 <WdIcon name="arrow-right" size="20rpx" /></text>
      </view>
    </view>
    <button v-if="failed || nextCursor" class="shop-wall-retry" :disabled="loading" @click="load(nextCursor)">
      {{ failed ? '评价暂时没有加载，重试' : '更多探店评价' }}
    </button>
  </view>
</template>

<style scoped>
.shop-wall-shares { margin-bottom: 20rpx; border-top: 1rpx solid var(--ny-line); border-bottom: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.shop-wall-heading { display: block; padding: 26rpx 36rpx 4rpx; color: var(--ny-ink-secondary); font-size: 23rpx; }
.shop-wall-share { display: grid; gap: 12rpx; padding: 24rpx 36rpx 28rpx; }
.shop-wall-share + .shop-wall-share { border-top: 1rpx solid var(--ny-line); }
.shop-wall-meta { display: flex; justify-content: space-between; align-items: baseline; gap: 16rpx; }
.shop-wall-name { font-size: 28rpx; font-weight: 650; }
.shop-wall-score, .shop-wall-open, .shop-wall-retry { flex-shrink: 0; color: var(--ny-purple); }
.shop-wall-content { display: -webkit-box; overflow: hidden; color: var(--ny-ink); font-size: 27rpx; line-height: 1.65; overflow-wrap: anywhere; white-space: pre-line; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.shop-wall-foot { color: var(--ny-ink-tertiary); font-size: 22rpx; }
.shop-wall-retry { min-height: 80rpx; margin: 0 36rpx; padding: 0; background: transparent; font-size: 24rpx; text-align: left; }
.shop-wall-retry::after { border: 0; }
</style>
