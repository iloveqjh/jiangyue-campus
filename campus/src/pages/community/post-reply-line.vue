<script setup lang="ts">
import type { CommunityComment } from '../../types/community'
import { computed } from 'vue'
import CommunityAvatar from '../../components/CommunityAvatar.vue'
import { useCommunityStore } from '../../stores/community'
import { formatCommunityTime } from '../../utils/community'

const props = defineProps<{ comment: CommunityComment, postAuthorId: string, copyable: boolean, nested?: boolean }>()
const emit = defineEmits<{ reply: [comment: CommunityComment], menu: [comment: CommunityComment] }>()
const store = useCommunityStore()
const author = computed(() => store.loaded && !props.comment.unavailable && props.comment.authorId === store.currentUser.id
  ? store.currentUser
  : props.comment.author ?? store.getUser(props.comment.authorId))
const nickname = computed(() => author.value.nickname)
const replyTo = computed(() => props.comment.replyToUserId ? store.getUser(props.comment.replyToUserId).nickname : '')
const privatePeer = computed(() => {
  const comment = props.comment
  if (comment.audience !== 'private' || comment.unavailable)
    return ''
  const peer = comment.authorId === store.currentUser.id ? comment.recipientUserId : comment.authorId
  return peer ? store.getUser(peer).nickname : ''
})
const selectable = computed(() => props.copyable && props.comment.audience !== 'private' && !props.comment.unavailable)
</script>

<template>
  <view class="reply-line" :class="{ nested }">
    <view class="initial">
      <CommunityAvatar :user="author" lazy />
    </view>
    <view class="reply-main">
      <view class="byline" @longpress="!comment.unavailable && emit('menu', comment)">
        <text class="name">{{ nickname }}</text>
        <text v-if="comment.authorId === postAuthorId" class="author">楼主</text>
        <button v-if="!comment.unavailable" class="more" aria-label="回复操作" @click="emit('menu', comment)">
          ···
        </button>
      </view>
      <view class="words" :class="{ tombstone: comment.unavailable }">
        <text v-if="!comment.unavailable && replyTo && (nested || comment.audience === 'private')" class="to">回复 {{ replyTo }}：</text>
        <text :user-select="selectable" :class="{ selectable }">{{ comment.content }}</text>
      </view>
      <view class="footer">
        <text>{{ formatCommunityTime(comment.createdAt) }}</text>
        <text v-if="privatePeer" class="peer">仅我和{{ privatePeer }}可见</text>
        <button v-if="!comment.unavailable" class="reply" :aria-label="`回复${nickname}`" @click="emit('reply', comment)">
          回复
        </button>
      </view>
    </view>
  </view>
</template>

<style scoped>
.reply-line { display: flex; align-items: flex-start; gap: 18rpx; padding: 20rpx 0 16rpx; color: var(--ny-ink); }
.initial { position: relative; flex: 0 0 32px; overflow: hidden; height: 32px; border-radius: 50%; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 25rpx; font-weight: 600; }
.nested .initial { flex-basis: 24px; height: 24px; font-size: 12px; }
.reply-main { flex: 1; min-width: 0; }
.byline, .footer { display: flex; align-items: center; gap: 12rpx; }
.byline { min-height: 48rpx; }
.name { overflow: hidden; color: var(--ny-ink); font-size: 14px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.author { flex-shrink: 0; padding: 1rpx 9rpx; border-radius: 5rpx; color: var(--ny-purple); background: var(--ny-surface-tint); font-size: 19rpx; }
.more, .reply { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; min-width: 44px; min-height: 44px; margin: 0; padding: 0; background: transparent; color: var(--ny-ink-secondary); font: inherit; }
.more { margin: -7px 0 -7px auto; color: var(--ny-ink-tertiary); font-size: 30rpx; }
.more::after, .reply::after { border: 0; }
.words { margin-top: 2rpx; font-size: 15px; line-height: 1.62; overflow-wrap: anywhere; white-space: pre-wrap; }
.nested .words { font-size: 14px; }
.to { color: var(--ny-purple); }
.tombstone, .footer { color: var(--ny-ink-secondary); }
.footer { min-height: 56rpx; gap: 10px; font-size: 12px; }
.peer { min-width: 0; color: var(--ny-purple); overflow-wrap: anywhere; }
.reply { margin: -5px 0; color: var(--ny-purple); font-size: 13px; font-weight: 550; }
.selectable { user-select: text; }
</style>
