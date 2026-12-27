<script setup lang="ts">
import type { CampusContext, PostType } from '../types/community'
import { onReady, onShow } from '@dcloudio/uni-app'
import { computed, ref } from 'vue'
import CommunityComposer from '../components/CommunityComposer.vue'
import { useCommunityStore } from '../stores/community'
import { useMessagesStore } from '../stores/messages'
import { useTimetableStore } from '../stores/timetable'
import { getCourseContextsForProfile } from '../utils/campus-context'

const store = useCommunityStore()
onReady(() => useMessagesStore().syncBadge())
const timetableStore = useTimetableStore()
const draftChannel = ref<PostType>()
const draftContext = ref<CampusContext>()
const composer = ref<InstanceType<typeof CommunityComposer>>()
const availableContexts = computed(() => getCourseContextsForProfile(timetableStore.classProfile))
onShow(() => {
  void useMessagesStore().refreshOnForeground()
  timetableStore.load()
  void store.initialize().catch(() => undefined)
  const pendingContext = store.consumePendingPublishContext()
  const channel = store.pendingPublishChannel
  store.pendingPublishChannel = undefined
  if (pendingContext) {
    draftChannel.value = undefined
    draftContext.value = pendingContext
  }
  else if (channel) {
    draftContext.value = undefined
    draftChannel.value = channel === 'all' ? undefined : channel
  }
  composer.value?.applyActivityChoice()
})

function clearPublishedDraft() {
  draftContext.value = undefined
  draftChannel.value = undefined
}
</script>

<template>
  <CommunityComposer
    ref="composer"
    :context="draftContext" :draft-channel="draftChannel"
    :available-contexts="availableContexts" context-selectable
    @context-consumed="draftContext = undefined"
    @published="clearPublishedDraft"
  />
</template>
