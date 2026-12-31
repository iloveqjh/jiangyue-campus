<script setup lang="ts">
import type { ReviewActor, ReviewReport, ReviewView, ShopReview } from './workshop-reviews'
import { computed, ref, watch } from 'vue'
import { reducedMotion } from '../../utils/motion'
import { createWorkshopReviews, reviewActors } from './workshop-reviews'

const props = defineProps<{ shop: string }>()
const actors: { id: ReviewActor, name: string }[] = [
  { id: 'guest', name: '访客' },
  { id: 'a', name: '同学甲' },
  { id: 'b', name: '同学乙' },
  { id: 'c', name: '同学丙' },
  { id: 'moderator', name: '维护者' },
]
const scores = [1, 2, 3, 4, 5]
const actor = ref<ReviewActor>('guest')
// H5 resolves individual uni calls at build time. Passing the namespace loses these methods.
const storage: Pick<Uni, 'getStorageSync' | 'setStorageSync'> = {
  getStorageSync: key => uni.getStorageSync(key),
  setStorageSync: (key, value) => uni.setStorageSync(key, value),
}
const repository = computed(() => createWorkshopReviews(storage, props.shop, actor.value))
const view = ref<ReviewView>()
const error = ref('')
const busy = ref(false)
const writing = ref(false)
const score = ref(0)
const content = ref('')
const target = ref<ShopReview>()
const reason = ref('')
let revision = 0
let editingRevision = 0
function resetForms() {
  writing.value = false
  content.value = ''
  score.value = 0
  reason.value = ''
  target.value = undefined
}
function textOf(cause: unknown) {
  return cause instanceof Error ? cause.message : '点评读取或保存失败，请重试。'
}
async function refresh() {
  const token = ++revision
  const source = repository.value
  try {
    const latest = await source.view()
    if (token === revision && source === repository.value)
      view.value = latest
  }
  catch (cause) {
    if (token === revision) {
      view.value = undefined
      error.value = textOf(cause)
    }
  }
}
watch(repository, () => {
  view.value = undefined
  error.value = ''
  busy.value = false
  resetForms()
  void refresh()
}, { immediate: true, flush: 'sync' })
async function submit(action: () => Promise<void>) {
  if (busy.value)
    return
  const source = repository.value
  busy.value = true
  error.value = ''
  try {
    await action()
    if (source === repository.value)
      resetForms()
  }
  catch (cause) {
    if (source === repository.value)
      error.value = textOf(cause)
  }
  finally {
    if (source === repository.value) {
      await refresh()
      busy.value = false
    }
  }
}
function startReview() {
  resetForms()
  const own = view.value?.own
  editingRevision = own?.revision ?? 0
  score.value = own?.state === 'public' ? own.score : 0
  content.value = own?.state === 'public' ? own.content : ''
  writing.value = true
  error.value = ''
}
function save() {
  return submit(() => repository.value.save(score.value, content.value, editingRevision))
}
async function withdraw() {
  const own = view.value?.own
  const repo = repository.value
  if (!own)
    return
  const choice = await uni.showModal({ title: '撤回这条评价？', content: '撤回后会从店铺评价与均分中移除。', confirmText: '撤回' })
  if (choice.confirm && repo === repository.value)
    await submit(() => repo.withdraw(own.revision))
}
function startReport(row: ShopReview) {
  resetForms()
  target.value = row
  error.value = ''
}
function sendReport() {
  const row = target.value
  if (row)
    return submit(() => repository.value.report(row.author, row.revision, reason.value))
}
function processReport(report: ReviewReport, decision: 'dismissed' | 'hidden') {
  return submit(() => repository.value.resolve(report, decision))
}
</script>

<template>
  <view class="reviews" :class="{ 'review-motion': !reducedMotion }">
    <view class="head">
      <text class="heading">同学点评</text>
      <text v-if="view" class="count">{{ view.average ? `${view.average} 分 · ` : '' }}{{ view.reviews.length }} 人评价</text>
    </view>
    <text class="note">本机演示 · 选择角色体验写评与处理举报。</text>
    <view class="roles">
      <button v-for="item in actors" :key="item.id" class="tag" :class="{ active: actor === item.id }" :aria-pressed="actor === item.id" @click="actor = item.id">
        {{ item.name }}
      </button>
    </view>
    <view v-if="error" class="error">
      <text>{{ error }}</text><button class="link" @click="refresh">
        刷新评价
      </button>
    </view>
    <template v-if="view">
      <view v-if="!view.reviews.length" class="note">
        暂无公开评价
      </view>
      <view v-for="row in view.reviews" :key="row.author" class="row">
        <view class="head">
          <text class="author">{{ reviewActors[row.author] }}</text><text class="score">{{ row.score }} 分</text>
        </view>
        <text class="copy">{{ row.content }}</text>
        <button v-if="actor !== 'guest' && actor !== 'moderator' && actor !== row.author" class="link" :disabled="busy || view.reported.includes(row.author)" @click="startReport(row)">
          {{ view.reported.includes(row.author) ? '已举报此版本' : '举报评价' }}
        </button>
      </view>
      <template v-if="actor !== 'guest' && actor !== 'moderator'">
        <view v-if="target" class="form">
          <text class="author">举报{{ reviewActors[target.author] }}的评价</text>
          <textarea v-model="reason" class="field" :maxlength="160" placeholder="说明需要处理的问题" />
          <view class="roles">
            <button class="primary" :disabled="busy || !reason.trim()" @click="sendReport">
              提交举报
            </button><button class="link" @click="resetForms">
              取消
            </button>
          </view>
        </view>
        <view v-else-if="writing" class="form">
          <text class="author">我的评分</text>
          <view class="roles">
            <button v-for="n in scores" :key="n" class="tag" :class="{ active: score === n }" :aria-pressed="score === n" @click="score = n">
              {{ n }} 分
            </button>
          </view>
          <textarea v-model="content" class="field" :maxlength="300" placeholder="写下到店体验，哪些事值得同学提前知道？" />
          <view class="roles">
            <button class="primary" :disabled="busy || !score || !content.trim()" @click="save">
              保存评价
            </button><button class="link" @click="resetForms">
              取消
            </button>
          </view>
        </view>
        <view v-else class="roles">
          <text v-if="view.own?.state === 'hidden'" class="note">你的这条评价已被演示维护者隐藏。</text>
          <button v-else class="primary" @click="startReview">
            {{ view.own?.state === 'public' ? '编辑我的评价' : '写评价' }}
          </button>
          <button v-if="view.own && view.own.state !== 'withdrawn'" class="link" :disabled="busy" @click="withdraw">
            撤回我的评价
          </button>
        </view>
      </template>
      <view v-if="actor === 'moderator'" class="form">
        <text class="author">待处理举报 · {{ view.reports.length }}</text>
        <view v-for="report in view.reports" :key="report.reporter + report.author + report.reviewRevision" class="row">
          <text class="copy">{{ reviewActors[report.reporter] }} 举报了{{ reviewActors[report.author] }}的第 {{ report.reviewRevision }} 版评价</text>
          <text class="note">{{ report.reason }}</text>
          <view class="roles">
            <button class="link" :disabled="busy" @click="processReport(report, 'dismissed')">
              结案
            </button><button class="tag" :disabled="busy" @click="processReport(report, 'hidden')">
              隐藏被举报版本
            </button>
          </view>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.reviews { margin: 16rpx 0; padding: 28rpx 36rpx; color: var(--ny-ink); background: var(--ny-surface); }
.head,.roles { display: flex; align-items: center; gap: 12rpx; }.head { justify-content: space-between; }
.roles { flex-wrap: wrap; margin: 12rpx 0; }.heading { font-size: 31rpx; font-weight: 650; }
.note,.count { display: block; color: var(--ny-ink-secondary); font-size: 24rpx; }.note { margin: 8rpx 0; }
.author,.score { font-size: 26rpx; font-weight: 600; }.score { color: var(--ny-purple); }
.row,.form { border-top: 1rpx solid var(--ny-line); margin-top: 16rpx; padding-top: 20rpx; }
.copy { display: block; font-size: 28rpx; overflow-wrap: anywhere; white-space: pre-wrap; }
.tag,.link,.primary { margin: 0; padding: 14rpx 16rpx; border: 0; border-radius: 10rpx; line-height: 1.5; font-size: 24rpx; color: var(--ny-ink-secondary); background: var(--ny-surface-tint); }
.review-motion .tag { transition: color var(--ny-motion-fast) var(--ny-motion-out); }
.tag.active,.link { color: var(--ny-purple); }.tag.active { box-shadow: inset 0 0 0 2rpx var(--ny-purple); }.link { background: transparent; }.primary { background: var(--ny-brand-purple); color: var(--ny-on-brand); }
.field { display: block; box-sizing: border-box; width: 100%; min-height: 120rpx; height: 155rpx; margin: 14rpx 0; padding: 14rpx; color: var(--ny-ink); background: var(--ny-paper); font-size: 27rpx; }.error { color: var(--ny-danger); font-size: 24rpx; }
</style>
