<script setup lang="ts">
import type { CommunityPost } from '../types/community'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, onScopeDispose, ref } from 'vue'
import { shopDetailUrl, shopFeatureAvailable } from '../repositories/shops'
import { beginPostNavigation, setMediaNavigationTarget } from '../services/media/navigation-reads'
import { useCommunityStore } from '../stores/community'
import { navigateToCommunityContext } from '../utils/campus-context'
import { formatCommunityTime, formatEditedTime, statusLabel, typeLabel } from '../utils/community'
import { reducedMotion } from '../utils/motion'
import CommunityAvatar from './CommunityAvatar.vue'
import CommunityMediaDisplay from './CommunityMediaDisplay.vue'

const props = withDefaults(defineProps<{ post: CommunityPost, detail?: boolean, copyable?: boolean, mediaVisible?: boolean, wall?: boolean }>(), { detail: false })
const emit = defineEmits<{ openDetail: [] }>()
const store = useCommunityStore()
const shopsAvailable = shopFeatureAvailable()
const author = computed(() => store.loaded && props.post.authorId === store.currentUser.id
  ? store.currentUser
  : props.post.author ?? store.getUser(props.post.authorId))
const commentCount = computed(() => store.commentCountIssues[props.post.id] ? '待同步' : props.post.commentCount ?? store.cachedCommentCount(props.post.id))
const liked = computed(() => props.post.likedBy.includes(store.currentUser.id))
const favorited = computed(() => props.post.favoritedBy.includes(store.currentUser.id))
const status = computed(() => statusLabel(props.post))
const mediaScope = computed(() => JSON.stringify([store.backendMode, store.backendEnvironment, store.currentUser.id, store.accountRevision, props.post.id, props.post.mediaRevision]))
const details = computed(() => {
  const post = props.post
  const entries = post.type === 'task'
    ? [{ label: '酬谢', value: post.reward }, { label: '截止', value: post.deadline }, { label: '地点', value: post.location }]
    : [{ label: '地点', value: post.location }, { label: '时间', value: post.eventTime }]
  return entries.filter(item => item.value)
})
const pendingInteraction = ref<'likedBy' | 'favoritedBy'>()
const confirmedInteraction = ref<'likedBy' | 'favoritedBy'>()
const media = ref<InstanceType<typeof CommunityMediaDisplay>>()
let mounted = true
onScopeDispose(() => {
  mounted = false
})
const wallExcerpt = computed(() => props.post.content.replace(/\r?\n(?:[ \t]*\r?\n)+/g, '\n'))
const paragraphs = computed(() => {
  const content = props.post.content.trim()
  const breakAt = content.indexOf('\n')
  return breakAt < 0
    ? { lead: content, rest: '' }
    : { lead: content.slice(0, breakAt).trimEnd(), rest: content.slice(breakAt + 1).trimStart() }
})

async function open(comments = false) {
  if (props.detail)
    return
  const navigation = beginPostNavigation()
  if (!navigation)
    return
  const done: () => void = navigation
  const scope = mediaScope.value
  const postId = props.post.id
  setMediaNavigationTarget(props.wall && props.post.media?.length ? scope : undefined)
  const mask = props.wall && media.value?.suspendForDetail()
  if (mask)
    await mask
  function restoreCover() {
    setMediaNavigationTarget()
    media.value?.detailNavigationFailed()
  }
  if (!mounted || props.detail || mediaScope.value !== scope) {
    restoreCover()
    done()
    return
  }
  function failed() {
    restoreCover()
    done()
    uni.showToast({ title: '帖子打开失败，请重试', icon: 'none' })
  }
  try {
    uni.navigateTo({
      url: `/pages/community/post-detail?id=${encodeURIComponent(postId)}${comments ? '&section=comments' : ''}`,
      success: () => {
        done()
        emit('openDetail')
      },
      fail: failed,
      complete: done,
    })
  }
  catch {
    failed()
  }
}

async function toggle(field: 'likedBy' | 'favoritedBy') {
  if (store.interactionIssue) {
    uni.showToast({ title: '本机标记暂不可用，请在校园页或我的页面重试读取。', icon: 'none' })
    return
  }
  if (pendingInteraction.value)
    return
  const scope = mediaScope.value
  confirmedInteraction.value = undefined
  pendingInteraction.value = field
  try {
    const saved = await store.toggleInteraction(props.post.id, field)
    if (mounted && scope === mediaScope.value && !store.interactionIssue && !reducedMotion.value && saved[field].includes(store.currentUser.id))
      confirmedInteraction.value = field
  }
  catch (error) {
    uni.showToast({ title: error instanceof Error ? error.message : '操作失败', icon: 'none' })
  }
  finally {
    pendingInteraction.value = undefined
  }
}

function openContext() {
  if (props.post.context)
    navigateToCommunityContext(props.post.context)
}

function openStore() {
  if (props.post.linkedStore) {
    uni.navigateTo({
      url: shopDetailUrl(props.post.linkedStore.id),
      fail: () => uni.showToast({ title: '门店暂时无法打开，请重试', icon: 'none' }),
    })
  }
}
</script>

<template>
  <view class="post" :class="{ detail, wall }" @click="open()">
    <view class="author-row">
      <view class="avatar">
        <CommunityAvatar :user="author" :lazy="!detail" />
      </view>
      <view class="author-main">
        <text class="author-name">{{ author.nickname }}</text>
        <text class="author-meta">{{ formatCommunityTime(post.createdAt) }}<text v-if="author.major"> · {{ author.major }}（自填）</text></text>
      </view>
      <text v-if="post.pinned" class="pinned">置顶</text>
      <text class="type-label">{{ typeLabel(post.type) }}{{ post.type === 'lost-found' ? ` · ${post.lostFoundMode === 'found' ? '招领' : '寻物'}` : '' }}</text>
    </view>
    <view class="post-body">
      <text v-if="detail || wall" class="content" :class="{ selectable: detail && copyable }" :user-select="detail && copyable">{{ detail ? post.content : wallExcerpt }}</text>
      <view v-else-if="paragraphs.lead" class="excerpt" role="button">
        <text class="lead" :class="{ 'lead-only': !paragraphs.rest }">{{ paragraphs.lead }}</text>
        <text v-if="paragraphs.rest" class="summary">{{ paragraphs.rest }}</text>
      </view>
      <CommunityMediaDisplay v-if="post.media?.length && (!detail || mediaVisible)" ref="media" :post-id="post.id" :items="post.media" :scope-key="mediaScope" :inline="!detail" :diagnose="wall || detail" />
      <view v-if="details.length" class="structured">
        <view v-for="item in details" :key="item.label" class="detail-field">
          <text class="detail-label">{{ item.label }}</text><text class="detail-value" :class="{ selectable: detail && copyable }" :user-select="detail && copyable">{{ item.value }}</text>
        </view>
      </view>
      <view v-if="post.context" class="context-chip" role="button" @click.stop="openContext">
        <WdIcon name="message" size="26rpx" />
        <text class="context-title">{{ post.context.title }}</text>
        <text class="context-action">课程讨论</text>
        <WdIcon name="arrow-right" size="22rpx" />
      </view>
      <view v-if="shopsAvailable && post.linkedStore" class="context-chip" role="button" @click.stop="openStore">
        <WdIcon name="location" size="26rpx" />
        <text class="context-title">{{ post.linkedStore.name }}</text>
        <text class="context-action">查看门店</text>
        <WdIcon name="arrow-right" size="22rpx" />
      </view>
      <view v-if="status || post.editedAt" class="post-status">
        <text v-if="status" class="status-label"><text class="status-dot">·</text>{{ status }}</text>
        <text v-if="post.editedAt" class="edit-meta">{{ detail ? `${formatEditedTime(post.editedAt)} 已编辑` : '已编辑' }}</text>
      </view>
      <view class="actions">
        <view v-if="!detail" class="action" role="button" aria-label="查看公开回复" @click.stop="open(true)">
          <WdIcon name="message" size="17px" /><text>{{ commentCount === '待同步' ? '回复待同步' : commentCount ? `${commentCount} 回复` : '回复' }}</text>
        </view>
        <view class="action" :class="{ active: !store.interactionIssue && liked, disabled: pendingInteraction === 'likedBy' || store.interactionIssue }" role="button" :aria-disabled="!!pendingInteraction || !!store.interactionIssue" :aria-label="store.interactionIssue ? '赞同状态未知' : liked ? '取消赞同' : '赞同'" hover-class="ny-pressed" @click.stop="toggle('likedBy')">
          <view class="mark" :class="{ pop: !reducedMotion && confirmedInteraction === 'likedBy' }" @animationend="confirmedInteraction = undefined">
            <WdIcon :name="!store.interactionIssue && liked ? 'thumb-up-fill' : 'thumb-up'" size="17px" />
          </view><text>{{ store.interactionIssue ? '赞同待恢复' : store.backendMode === 'cloud' ? (liked ? '已赞同' : '赞同') : post.likedBy.length || '赞同' }}</text>
        </view>
        <view class="action favorite" :class="{ active: !store.interactionIssue && favorited, disabled: pendingInteraction === 'favoritedBy' || store.interactionIssue }" role="button" :aria-disabled="!!pendingInteraction || !!store.interactionIssue" :aria-label="store.interactionIssue ? '收藏状态未知' : favorited ? '取消收藏' : '收藏帖子'" hover-class="ny-pressed" @click.stop="toggle('favoritedBy')">
          <view class="mark" :class="{ pop: !reducedMotion && confirmedInteraction === 'favoritedBy' }" @animationend="confirmedInteraction = undefined">
            <WdIcon :name="!store.interactionIssue && favorited ? 'star-fill' : 'star'" size="17px" />
          </view><text>{{ store.interactionIssue ? '收藏待恢复' : favorited ? '已收藏' : '收藏' }}</text>
        </view>
        <slot v-if="detail" name="detail-tools" />
      </view>
    </view>
  </view>
</template>

<style scoped>
.selectable { user-select: text; }
.post { padding: 28rpx var(--ny-page-gutter) 4rpx; border-bottom: 1rpx solid var(--ny-line); background: var(--ny-surface); color: var(--ny-ink); }
.post.detail { padding-top: 24rpx; border-bottom: 0; }
.author-row { display: flex; align-items: center; gap: 16rpx; min-width: 0; }
.avatar { position: relative; flex: 0 0 38px; width: 38px; height: 38px; overflow: hidden; border-radius: 50%; font-size: 15px; font-weight: 600; }
.author-main { flex: 1; min-width: 0; }
.author-name { display: block; overflow: hidden; color: var(--ny-ink); font-size: 15px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.author-meta { display: block; overflow: hidden; color: var(--ny-ink-secondary); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.type-label { flex-shrink: 0; padding: 2px 8px; border-radius: 6px; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 12px; }
.pinned { flex-shrink: 0; padding: 2rpx 10rpx; border-radius: 6rpx; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 21rpx; font-weight: 650; }
.post-body { margin-top: 10px; }
.content { display: block; font-size: 16px; line-height: 1.65; overflow-wrap: anywhere; white-space: pre-wrap; }
.lead, .summary { display: -webkit-box; overflow: hidden; overflow-wrap: anywhere; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.lead { color: var(--ny-ink); font-size: 36rpx; font-weight: 680; line-height: 1.45; letter-spacing: -.6rpx; }
.lead-only { font-size: 32rpx; font-weight: 540; line-height: 1.6; -webkit-line-clamp: 4; }
.summary { margin-top: 8rpx; color: var(--ny-ink-secondary); font-size: 27rpx; line-height: 1.65; }
.detail .content { font-size: 17px; line-height: 1.75; }
.wall .content { display: -webkit-box; overflow: hidden; -webkit-line-clamp: 5; -webkit-box-orient: vertical; }
.structured { display: flex; flex-wrap: wrap; gap: 8rpx 24rpx; margin-top: 16rpx; color: var(--ny-ink-secondary); font-size: 25rpx; line-height: 1.55; }
.wall .structured { gap: 12rpx 28rpx; margin-top: 20rpx; padding: 8px 12px; border-radius: 10px; background: var(--ny-paper); font-size: 13px; line-height: 1.65; }
.detail-field { display: flex; gap: 14rpx; min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
.detail-value { min-width: 0; }
.wall .detail-value { display: -webkit-box; overflow: hidden; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.detail-label { flex-shrink: 0; color: var(--ny-ink-tertiary); }
.context-chip { display: flex; align-items: center; gap: 10rpx; min-height: 44px; margin-top: 16rpx; border-top: 1rpx solid var(--ny-line); border-bottom: 1rpx solid var(--ny-line); color: var(--ny-purple); font-size: 24rpx; }
.context-title { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.context-action { flex-shrink: 0; color: var(--ny-ink-tertiary); font-size: 22rpx; }
.post-status { display: flex; align-items: center; gap: 18rpx; margin-top: 6px; color: var(--ny-ink-secondary); font-size: 12px; }
.status-label { color: var(--ny-ink-secondary); }
.status-dot { margin-right: 8rpx; color: var(--ny-purple); font-weight: 700; }
.actions { display: flex; align-items: center; flex-wrap: wrap; gap: 0 32rpx; margin-top: 7rpx; }
.wall .actions { justify-content: space-between; column-gap: 8px; }
.wall .action { justify-content: center; min-width: 60px; }
.detail .actions { gap: 0 20rpx; justify-content: space-between; }
.detail .action.favorite, .wall .action.favorite { margin-left: 0; }
.action { display: flex; align-items: center; gap: 10rpx; min-width: 44px; min-height: 44px; color: var(--ny-ink-secondary); font-size: 13px; }
.action.favorite { margin-left: auto; }
.action.active { color: var(--ny-magenta); }
.action.favorite.active { color: var(--ny-purple); }
.action.disabled { opacity: .5; }
.mark { display: flex; }
.active .pop { animation: wall-confirm 235ms ease-out; }
@keyframes wall-confirm {
  0% { transform: scale(.9); }
  45% { transform: scale(1.19) rotate(-7deg); }
  76% { transform: scale(.97); }
  100% { transform: scale(1); }
}
@media (prefers-reduced-motion: reduce) { .active .pop { animation: none; } }
</style>
