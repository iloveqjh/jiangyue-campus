<script setup lang="ts">
import type { createMediaUploadQueue, PickedMedia, UploadRow } from '@/services/media/upload'
import { computed, onUnmounted, ref, watch } from 'vue'
import { mediaPickerNotice } from '@/services/community-media-ui'
import { queuedPhotoKey } from '@/services/media/photo-order'
import { reducedMotion } from '@/utils/motion'

const props = defineProps<{
  queue: ReturnType<typeof createMediaUploadQueue>
  pick: (retry?: boolean) => Promise<PickedMedia[]>
  releaseUnselected?: (path: string) => void
  imageLimits?: string
  maxImages: number
  retainedCount: number
  positions?: Record<string, number>
  pickFailed?: boolean
  canRetrySelection?: boolean
  busy?: boolean
}>()
const emit = defineEmits<{ pickRejected: [], keepAdded: [], removeFailed: [], keepReady: [], textOnly: [] }>()
const rows = ref(props.queue.snapshot())
const picking = ref(false)
const notice = ref('')
const usedSlots = computed(() => props.retainedCount + rows.value.length)
const canChoose = computed(() => !props.busy && !picking.value && usedSlots.value < props.maxImages)
const hasFailedRows = computed(() => rows.value.some(row => row.state === 'failed'))
const hasMixedReview = computed(() => rows.value.some(row => row.state === 'ready')
  && rows.value.some(row => row.state !== 'ready' && row.state !== 'failed'))
const hasKeptPhotos = computed(() => props.retainedCount > 0 || rows.value.some(row => row.state !== 'failed'))
let revision = 0

const failureMessages: Record<string, string> = {
  NETWORK_ERROR: '网络连接中断，请重试。',
  INTERNAL_ERROR: '图片上传服务暂时异常，请重试。',
  MEDIA_REVIEW_NEEDED: '这张图片需要复核，暂时无法发布。',
  MEDIA_REVIEW_BLOCKED: '这张图片未通过内容审核，请移除或更换。',
  MEDIA_REVIEW_FAILED: '审核服务未能完成检查，可移除图片后继续。',
  MEDIA_REVIEW_TIMED_OUT: '图片审核已超时，可移除图片后继续。',
  MEDIA_RETRY: '图片服务暂时忙，请重试。',
  MEDIA_QUOTA_EXCEEDED: '暂时达到图片上传限制，可以稍后再试。',
  MEDIA_DAILY_WECHAT_REVIEW_LIMIT: '你今天的图片送审次数已用完，明天可重新选图，也可移除图片继续发布。',
  MEDIA_DAILY_UPLOAD_LIMIT: '今天的上传次数已用完，明天可重新选图。',
  MEDIA_DAILY_UPLOAD_BYTES: '今天的图片上传用量已用完，明天可重新选图。',
  MEDIA_DAILY_REQUEST_LIMIT: '今天的图片操作次数已用完。',
  MEDIA_MINUTE_REQUEST_LIMIT: '图片操作较频繁，请等约 1 分钟再试。',
  MEDIA_ENV_DAILY_LIMIT: '今天的图片服务用量已达上限。',
  MEDIA_DAILY_READ_LIMIT: '今天的图片读取用量已达上限。',
  MEDIA_SESSION_EXPIRED: '图片上传已过期，请移除后重新选择。',
  MEDIA_FILE_UNAVAILABLE: '无法读取手机上的图片，请移除后重新选择。',
  MEDIA_INVALID_IMAGE: '图片无法识别，请换一张。',
  MEDIA_IMAGE_TOO_LARGE: '图片超过上传上限，请移除后重新选图。',
  MEDIA_UNSUPPORTED_IMAGE: '暂不支持这种图片，请换一张。',
  MEDIA_UNSUPPORTED_PROFILE: '暂不支持这种图片，请换一张。',
  MEDIA_REQUEST_CONFLICT: '图片内容已变化，请移除后重新选择。',
  MEDIA_UNAVAILABLE: '这张图片已不可用，请移除后重新选择。',
  MEDIA_DISABLED: '图片上传暂未开放。',
  MEDIA_ACCOUNT_UNAVAILABLE: '暂时无法确认社区账号，请重新进入小程序。',
}
function failureNotice(row: UploadRow) {
  if (row.error === 'MEDIA_READ_TIMEOUT')
    return row.state === 'pending_review' ? '读取审核状态超时，请刷新审核状态。' : '读取图片状态超时，请重试。'
  if (row.error === 'MEDIA_DAILY_REQUEST_LIMIT' || row.error === 'MEDIA_ENV_DAILY_LIMIT' || row.error === 'MEDIA_DAILY_READ_LIMIT') {
    const next = row.state === 'pending_review' ? '明天可刷新审核状态。' : '明天可重新选图。'
    return failureMessages[row.error] + next
  }
  if (row.error && Object.hasOwn(failureMessages, row.error))
    return failureMessages[row.error]
  return row.retryable ? '图片暂时无法上传，请重试。' : '这张图片暂时无法使用，请移除或更换。'
}

watch(() => props.queue, (queue, _previous, cleanup) => {
  revision++
  picking.value = false
  notice.value = ''
  const refresh = () => {
    rows.value = queue.snapshot()
  }
  cleanup(queue.subscribe(refresh))
  refresh()
}, { immediate: true, flush: 'sync' })
watch(() => props.pickFailed, (failed, wasFailed) => {
  if (wasFailed && !failed)
    notice.value = ''
})
onUnmounted(() => {
  revision++
})

async function choose(retry = false) {
  if (!canChoose.value)
    return
  const current = revision
  const queue = props.queue
  const releaseUnselected = props.releaseUnselected
  picking.value = true
  notice.value = ''
  try {
    const files = await props.pick(retry)
    if (current !== revision) {
      for (const file of files) releaseUnselected?.(file.path)
      return
    }
    const { added, rejected } = queue.add(files)
    for (const path of rejected) releaseUnselected?.(path)
    if (rejected.length) {
      notice.value = '部分图片超过张数或大小限制，或格式暂不支持。'
      emit('pickRejected')
    }
    for (const id of added) void queue.run(id)
  }
  catch (error) {
    if (current === revision)
      notice.value = mediaPickerNotice(error)
  }
  finally {
    if (current === revision)
      picking.value = false
  }
}
</script>

<template>
  <view class="media-upload-panel" :class="{ motion: !reducedMotion }">
    <view class="media-upload-heading">
      <button class="media-upload-add" :disabled="!canChoose" @tap="choose()">
        {{ picking ? '正在处理照片…' : '添加图片' }}
      </button>
      <text class="media-upload-help">{{ usedSlots }}/{{ maxImages }} 张</text>
    </view>
    <text v-if="imageLimits" class="media-upload-help">{{ imageLimits }}</text>
    <text v-if="notice" class="media-upload-help">{{ notice }}</text>
    <view v-for="(row, index) in rows" :key="row.id" class="media-upload-row">
      <text v-if="positions" class="media-upload-help">{{ positions[queuedPhotoKey(row.id)] }}</text>
      <image v-else :src="row.file.path" mode="aspectFill" class="media-upload-thumb" />
      <view class="media-upload-description">
        <text v-if="row.file.originalAvailable">原图</text>
        <text v-if="row.state === 'ready'" class="media-upload-ready">审核通过</text>
        <text v-else-if="row.phase === 'retrying'">正在重试…</text>
        <text v-else-if="row.phase === 'checking'">正在确认审核结果…</text>
        <text v-else-if="row.state === 'pending_review'">{{ row.error === 'MEDIA_REVIEW_UNCERTAIN' || !row.error ? '等待审核' : failureNotice(row) }}</text>
        <text v-else-if="row.state === 'failed'" class="media-upload-failed">{{ failureNotice(row) }}</text>
        <text v-else-if="row.state === 'queued'">等待上传</text>
        <text v-else-if="row.phase === 'preparing'">正在连接上传服务…</text>
        <text v-else-if="row.progress === 0">正在上传…</text>
        <view v-else class="upload-progress">
          <view class="upload-track" aria-hidden="true">
            <view class="upload-fill" :style="{ transform: `scaleX(${row.progress / 100})` }" />
          </view>
          <text>上传 {{ row.progress }}%</text>
        </view>
        <view class="media-upload-row-actions">
          <button v-if="row.retryable && (row.state === 'pending_review' || row.state === 'failed')" class="media-upload-link" :disabled="busy" @tap="queue.run(row.id)">
            {{ row.state === 'pending_review' ? '刷新审核状态' : '重试' }}
          </button>
          <button class="media-upload-link media-upload-remove" :aria-label="`移除第 ${positions?.[queuedPhotoKey(row.id)] ?? index + 1} 张图片`" :disabled="busy || picking" @tap="queue.remove(row.id)">
            {{ row.state === 'uploading' || row.state === 'queued' ? '取消' : '移除' }}
          </button>
        </view>
      </view>
    </view>
    <button v-if="canRetrySelection" class="media-upload-link" :disabled="!canChoose" @tap="choose(true)">
      重试未添加的图片
    </button>
    <button v-if="hasMixedReview" class="media-upload-add" :disabled="busy || picking" @tap="emit('keepReady')">
      仅保留审核通过的新增图片
    </button>
    <button v-else-if="hasKeptPhotos && hasFailedRows" class="media-upload-add" :disabled="busy || picking" @tap="emit('removeFailed')">
      移除失败图片，保留其余
    </button>
    <button v-else-if="hasKeptPhotos && pickFailed" class="media-upload-add" :disabled="busy || picking" @tap="emit('keepAdded')">
      保留已添加的图片
    </button>
    <button v-else-if="!hasKeptPhotos && (rows.length || pickFailed)" class="media-upload-link" :disabled="busy || picking" @tap="emit('textOnly')">
      跳过图片，继续编辑
    </button>
  </view>
</template>

<style scoped>
.media-upload-panel {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 14rpx;
}

.media-upload-heading,
.media-upload-row-actions {
  display: flex;
  align-items: center;
  gap: 20rpx;
}

.media-upload-add,
.media-upload-link {
  min-height: 72rpx;
  margin: 0;
  padding: 0 20rpx;
  border-radius: 12rpx;
  background: var(--ny-surface-tint);
  color: var(--ny-purple);
  font-size: 25rpx;
  line-height: 72rpx;
}

.media-upload-link { padding: 0; background: transparent; }
.media-upload-remove { color: var(--ny-ink-secondary); }

.media-upload-help {
  color: var(--ny-ink-secondary);
  font-size: 24rpx;
}

.media-upload-row {
  display: flex;
  align-items: flex-start;
  box-sizing: border-box;
  width: 100%;
  gap: 16rpx;
  padding: 14rpx;
  border: 1rpx solid var(--ny-line);
  border-radius: 14rpx;
  background: var(--ny-surface);
}

.media-upload-thumb {
  flex-shrink: 0;
  width: 96rpx;
  height: 96rpx;
  border-radius: 8rpx;
}

.media-upload-description { flex: 1; min-width: 0; padding-top: 5rpx; font-size: 25rpx; line-height: 1.5; }
.media-upload-ready { color: var(--ny-purple); }
.media-upload-failed { color: var(--ny-danger); }
.upload-progress { display: flex; align-items: center; gap: 10rpx; color: var(--ny-ink-secondary); }
.upload-track { flex: 1; height: 4px; border-radius: 2px; overflow: hidden; background: var(--ny-line); }
.upload-fill { height: 100%; background: var(--ny-purple); transform-origin: left; }
.motion .upload-fill { transition: transform var(--ny-motion-fast, 100ms) linear; }
@media (prefers-reduced-motion: reduce) { .motion .upload-fill { transition: none; } }
</style>
