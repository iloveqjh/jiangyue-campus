<script setup lang="ts">
import type { CommunityPost } from '../../types/community'
import { onLoad } from '@dcloudio/uni-app'
import { computed, ref } from 'vue'
import CampusState from '../../components/CampusState.vue'
import CommunityComposer from '../../components/CommunityComposer.vue'
import { useCommunityStore } from '../../stores/community'
import { canEditPost, POST_EDIT_EXPIRED_MESSAGE } from '../../utils/community'

const store = useCommunityStore()
const postId = ref('')
const loading = ref(false)
const loadError = ref('')
// Keep the opened form mounted when an unrelated list refresh clears its cache.
const post = ref<CommunityPost>()
const canEdit = computed(() => !!post.value && post.value.authorId === store.currentUser.id && canEditPost(post.value))
const missingMessage = computed(() => {
  if (store.storageIssue)
    return '本地数据读取异常，请到校园页重试读取。'
  if (!post.value || post.value.authorId !== store.currentUser.id)
    return '帖子不存在，或你无权编辑。'
  return POST_EDIT_EXPIRED_MESSAGE
})

function openCampus() {
  uni.switchTab({ url: '/pages/campus' })
}
async function loadPost() {
  if (!postId.value)
    return
  loading.value = true
  loadError.value = ''
  try {
    post.value = await store.loadPost(postId.value)
  }
  catch (error) {
    loadError.value = error instanceof Error ? error.message : '帖子加载失败，请稍后重试。'
  }
  finally {
    loading.value = false
  }
}

onLoad(async (query) => {
  store.clearPendingPublishContext()
  postId.value = typeof query?.id === 'string' ? query.id : ''
  await loadPost()
})
</script>

<template>
  <view class="edit-page">
    <CampusState v-if="loading" tone="loading" title="正在打开编辑页" />
    <CampusState v-else-if="loadError" tone="error" title="这条分享暂时打不开" :description="loadError">
      <button class="ny-button" @click="loadPost">
        重新加载
      </button>
    </CampusState>
    <CommunityComposer v-else-if="canEdit" :post-id="postId" :initial-post="post" />
    <CampusState v-else title="这条分享暂时无法编辑" :description="missingMessage" icon="edit">
      <button class="ny-button-secondary" @click="openCampus">
        回到校园
      </button>
    </CampusState>
  </view>
</template>

<style scoped>
.edit-page { min-height: 100vh; background: var(--ny-paper); color: var(--ny-ink); }
</style>
