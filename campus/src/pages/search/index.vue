<script setup lang="ts">
import type {
  SearchResult,
} from '../../types/search'
import {
  onHide,
  onLoad,
  onShow,
  onUnload,
} from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import {
  computed,
  onScopeDispose,
  ref,
  watch,
} from 'vue'
import CampusState from '../../components/CampusState.vue'
import { courseResourceCatalog, liveCourseResourceLinks } from '../../repositories/course-resources'
import { materialsPreviewEnabled } from '../../repositories/materials'
import {
  useMaterialsStore,
} from '../../stores/materials'
import { tickMaterialClock } from '../../utils/material-display'
import { reducedMotion } from '../../utils/motion'
import {
  createCampusSearch,
  normalizeSearchText,
  searchResultDestination,
} from '../../utils/search'

const materials = useMaterialsStore()
const forwarding = ref(false)
const forwardError = ref(false)
const now = ref(new Date())
const query = ref('')
const pageSize = 24
const shown = ref(pageSize)
watch(query, () => {
  shown.value = pageSize
})
const hasQuery = computed(() => !!normalizeSearchText(query.value))
const search = computed(() => createCampusSearch(materials.items, courseResourceCatalog.groups, liveCourseResourceLinks))
const results = computed(() => search.value(query.value, now.value))
const answers = computed(() => {
  const matches = results.value.filter(item => item.type !== 'course-resource')
  return hasQuery.value ? matches : matches.slice(0, 8)
})
const resources = computed(() => results.value.filter(item => item.type === 'course-resource'))
const visibleAnswers = computed(() => answers.value.slice(0, shown.value))
let clock: ReturnType<typeof setInterval> | undefined
function stopClock() {
  if (clock !== undefined)
    clearInterval(clock)
  clock = undefined
}
function openCampusQuery() {
  forwardError.value = false
  const forward = () => uni.redirectTo({
    url: '/pages/assistant/query',
    fail: () => { forwardError.value = true },
  })
  const pages = getCurrentPages()
  const earlierQuery = pages.slice(0, -1).reverse().findIndex(page => page.route === 'pages/assistant/query')
  if (earlierQuery >= 0)
    uni.navigateBack({ delta: earlierQuery + 1, fail: forward })
  else
    forward()
}
onLoad((options) => {
  if (options?.browse === '1')
    return
  forwarding.value = true
  openCampusQuery()
})
function showDirectory() {
  void refresh(false)
  void courseResourceCatalog.refresh()
  now.value = new Date()
  stopClock()
  clock = setInterval(() => {
    tickMaterialClock(now, new Date(), () => void refresh())
  }, 60000)
}
onShow(() => {
  if (!forwarding.value)
    showDirectory()
})
onHide(stopClock)
onUnload(stopClock)
onScopeDispose(stopClock)
async function refresh(force = true) {
  try {
    await (force ? materials.refresh() : materials.enterDirectory())
  }
  catch {
    /* store exposes the failure */
  }
}
function openResult(result: SearchResult) {
  const destination = searchResultDestination(result)
  if (destination) {
    uni.navigateTo({
      url: destination.url,
    })
  }
}
function open(url: string) {
  uni.navigateTo({
    url,
  })
}
</script>

<template>
  <CampusState v-if="forwarding" :title="forwardError ? '校园查询暂时无法打开' : '正在打开校园查询'" :tone="forwardError ? 'error' : 'loading'">
    <button v-if="forwardError" class="ny-button" @click="openCampusQuery">
      重试
    </button>
  </CampusState>
  <view v-else class="search-page" :class="{ 'directory-motion': !reducedMotion }">
    <view class="search-tools">
      <view class="search-field">
        <WdIcon name="search-line" size="34rpx" />
        <input v-model="query" class="search-input" confirm-type="search" :maxlength="80" placeholder="输入问题、地点或办理事项" placeholder-class="search-placeholder" aria-label="搜索校园资料" @confirm="refresh(false)">
        <button v-if="query" class="clear-search" hover-class="ny-pressed" aria-label="清空搜索" @click="query = ''">
          清除
        </button>
      </view>
      <text class="search-scope">服务、事务和周边资料按来源标注，个人体验不代表学校推荐。</text>
      <text v-if="materials.backendMode === 'local'" class="search-scope">{{ materials.workshop ? '标有“演示”的记录仅存本机，可在资料演示台更新。' : '当前为本地整理版，反馈尚未接入共享收件箱。' }}</text>
      <text v-if="materialsPreviewEnabled" class="search-scope">已显式开启开发隔离预览。标有「隔离预览」的周边条目均为合成测试，不是正式资料。</text>
    </view>
    <view class="nearby-entry">
      <button class="nearby-link" hover-class="ny-pressed" @click="open('/pages/nearby/index')">
        <view><text class="shortcut-title">江粤周边</text><text class="shortcut-description">从学校出发，吃点什么、周末去哪、出校办事。</text></view>
        <WdIcon name="arrow-right" size="28rpx" />
      </button>
    </view>
    <CampusState v-if="materials.loading" title="正在读取校园资料" description="等完整目录更新后再提供答案。" tone="loading" />
    <CampusState v-else-if="materials.error" :title="materials.offline ? '当前离线，资料状态未确认' : '校园资料读取失败'" :description="`${materials.error} 最新状态未确认，暂不展示旧资料。请检查网络后重试。`" tone="error">
      <button class="ny-button" @click="refresh()">
        重新读取
      </button>
    </CampusState>
    <template v-else>
      <view v-if="answers.length" class="result-group" :class="{ 'ny-enter': !reducedMotion }">
        <text class="section-title">{{ hasQuery ? '相关资料' : materials.backendMode === 'local' ? '作者整理资料' : '已发布资料' }}</text>
        <button v-for="result in visibleAnswers" :key="result.id" class="result-item" hover-class="ny-pressed" @click="openResult(result)">
          <view class="result-title-row">
            <text class="result-title">{{ result.title }}</text><WdIcon name="arrow-right" size="24rpx" />
          </view>
          <text v-if="result.snippet" class="result-snippet">{{ result.snippet }}</text>
          <text v-if="result.badge" class="search-scope">{{ result.badge }}</text>
          <text class="result-meta">{{ result.metadata.join(' · ') }}</text>
        </button>
        <button v-if="visibleAnswers.length < answers.length" class="ny-button-secondary" @click="shown += pageSize">
          显示更多（{{ visibleAnswers.length }} / {{ answers.length }}）
        </button>
      </view>
      <CampusState v-else-if="hasQuery && courseResourceCatalog.status === 'loading'" title="正在核对学习资源" tone="loading" />
      <CampusState v-else-if="!hasQuery || (!resources.length && courseResourceCatalog.status === 'ready')" :title="materials.items.length ? '已发布资料中暂无这个答案' : '暂未发布校园生活资料'" :description="materials.items.length ? '可以缩短关键词。当前结果只覆盖已发布维护资料。' : '维护者核对来源、适用范围与日期后再发布，暂不提供未经核实的地点或办理安排。'" icon="search-line">
        <button v-if="hasQuery" class="ny-button-secondary" @click="query = ''">
          浏览已发布资料
        </button>
      </CampusState>
    </template>
    <view v-if="resources.length" class="result-group" :class="{ 'ny-enter': !reducedMotion }">
      <text class="section-title">辅助学习资源</text>
      <text class="search-scope">公开学习导航，不作为本校办理或服务答案。</text>
      <button v-for="result in resources" :key="result.id" class="result-item" hover-class="ny-pressed" @click="openResult(result)">
        <text class="result-title">{{ result.title }}</text><text class="result-snippet">{{ result.snippet }}</text>
      </button>
    </view>
    <view v-else-if="hasQuery && courseResourceCatalog.status === 'unavailable'" class="result-group">
      <text class="search-scope">学习资源暂时无法读取</text>
      <button class="ny-button-secondary" @click="courseResourceCatalog.refresh()">
        重试学习资源
      </button>
    </view>
    <view class="community-shortcut">
      <button v-if="materials.workshop" class="ny-link shortcut-link" @click="open('/pages/materials/manage')">
        资料演示台
      </button>
      <text class="shortcut-title">常用操作</text>
      <button class="ny-link shortcut-link" @click="open('/pages/timetable/index')">
        查看课表
      </button>
      <button class="ny-link shortcut-link" @click="open('/pages/calendar/index')">
        查看校历
      </button>
      <button class="ny-link shortcut-link" @click="open('/pages/course-resources/index')">
        公开学习资源
      </button>
      <button class="ny-link shortcut-link" @click="open('/pages/materials/feedback')">
        我的私密纠错与结果
      </button>
    </view>
  </view>
</template>

<style scoped src="./directory-field.css"></style>

<style scoped>
.search-page { min-height: 100vh; padding-bottom: calc(56rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.nearby-entry { padding: 0 16px; background: var(--ny-surface); }
.nearby-link { display: flex; align-items: center; justify-content: space-between; gap: 24rpx; min-height: 100rpx; margin: 0; padding: 24rpx 0; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink); text-align: left; line-height: 1.6; }
button::after { border: 0; }
.search-tools { padding: 12px 16px; background: var(--ny-surface); }
.search-scope { display: block; margin-top: 16rpx; color: var(--ny-ink-tertiary); font-size: 13px; line-height: 1.65; }
.section-title { display: block; font-size: 30rpx; font-weight: 650; }
.community-shortcut { margin: 34rpx 16px 0; padding-top: 26rpx; border-top: 1rpx solid var(--ny-line); }
.shortcut-title { display: block; font-size: 27rpx; font-weight: 600; }
.shortcut-description { display: block; margin-top: 10rpx; color: var(--ny-ink-secondary); font-size: 24rpx; line-height: 1.7; }
.shortcut-link { display: flex; align-items: center; gap: 12rpx; width: max-content; margin: 8rpx 0 0; padding: 0; background: transparent; }
.result-group { margin-bottom: 20rpx; padding: 24rpx 16px 0; background: var(--ny-surface); }
.result-item { margin: 0; padding: 26rpx 0 28rpx; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink); text-align: left; line-height: 1.6; }
.result-item:last-child { border-bottom: 0; }
.result-title-row { display: flex; align-items: center; justify-content: space-between; gap: 24rpx; }
.result-title { min-width: 0; font-size: 30rpx; font-weight: 600; overflow-wrap: anywhere; }
.result-snippet { display: block; margin-top: 10rpx; color: var(--ny-ink-secondary); font-size: 27rpx; font-weight: 400; line-height: 1.75; overflow-wrap: anywhere; }
.result-meta { display: block; margin-top: 6px; font-size: 13px; font-weight: 400; min-width: 0; color: var(--ny-ink-tertiary); overflow-wrap: anywhere; }
</style>
