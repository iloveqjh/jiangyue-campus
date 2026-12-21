<script setup lang="ts">
import { useCommunityStore } from '../stores/community'
import CampusState from './CampusState.vue'

const store = useCommunityStore()
async function recover(reset = false) {
  try {
    if (reset)
      await store.resetInteractions()
    else
      await store.retryInteractions()
  }
  catch (error) {
    uni.showToast({ title: error instanceof Error ? error.message : '恢复失败，请重试。', icon: 'none' })
  }
}
</script>

<template>
  <CampusState v-if="store.interactionIssue" title="本机点赞和收藏暂不可用" :description="store.interactionIssue" tone="error">
    <button class="ny-button-secondary" :disabled="store.interactionRecoveryPending" @click="recover()">
      {{ store.interactionRecoveryPending ? '处理中…' : '重试读取标记' }}
    </button>
    <button class="ny-link" :disabled="store.interactionRecoveryPending" @click="recover(true)">
      备份后重置标记
    </button>
  </CampusState>
</template>
