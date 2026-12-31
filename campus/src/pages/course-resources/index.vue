<script setup lang="ts">
import type { CourseResourceGroup, CourseResourceType } from '../../types/course-resources'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, ref, watch } from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import CampusState from '../../components/CampusState.vue'
import { RESOURCE_STATUS_LABELS, RESOURCE_TYPE_LABELS } from '../../data/course-resources'
import { courseResourceCatalog, liveCourseResourceLinks } from '../../repositories/course-resources'
import { materialProposalEntry, materialProposalsEnabled } from '../../repositories/materials/proposal-entry'
import { createCopyAction } from '../../utils/clipboard'
import { courseResourceLink, courseResourceSummary, decodeCourseResourceParam, filterCourseResources, resolveCourseResourceLink, resourceCopyActions, searchCourseResources } from '../../utils/course-resources'
import { reducedMotion } from '../../utils/motion'
import CourseDiscussionAction from './CourseDiscussionAction.vue'

function recommendResource() {
  uni.navigateTo({ url: materialProposalEntry('course-resource') })
}

const courseName = ref('')
const explicitCourseLink = ref(false)
const groupId = ref('')
const resourceId = ref('')
const searchQuery = ref('')
const selectedType = ref<CourseResourceType | 'all'>('all')
let copy = createCopyAction()
const isDirectory = computed(() => !courseName.value && !groupId.value && !resourceId.value)
const searchTerms = computed(() => searchQuery.value.trim().toLowerCase().split(/\s+/).filter(Boolean))
const allGroups = computed(() => courseResourceCatalog.groups.filter(item => item.resources.length > 0))
const totalResources = computed(() => allGroups.value.reduce((total, item) => total + item.resources.length, 0))
const directoryGroups = computed(() => allGroups.value.map(item => ({
  group: item,
  matchingResources: searchTerms.value.length ? searchCourseResources(item, searchQuery.value) : item.resources,
})).filter(item => item.matchingResources.length))
const current = computed(() => resolveCourseResourceLink(courseResourceCatalog, { courseName: courseName.value, groupId: groupId.value, resourceId: resourceId.value, explicit: explicitCourseLink.value }))
const group = computed(() => current.value.group)
const typeOptions = computed(() => {
  const resources = group.value?.resources ?? []
  return (Object.keys(RESOURCE_TYPE_LABELS) as CourseResourceType[])
    .filter(type => resources.some(resource => resource.type === type))
})
watch(() => courseResourceCatalog.groups, () => {
  if (courseResourceCatalog.status === 'ready' && selectedType.value !== 'all' && !typeOptions.value.includes(selectedType.value))
    selectedType.value = 'all'
})
const resources = computed(() => {
  const course = group.value
  if (!course)
    return []
  if (resourceId.value)
    return course.resources.filter(item => item.id === resourceId.value)
  return filterCourseResources(searchCourseResources(course, searchQuery.value), selectedType.value)
})
const unavailableTitle = computed(() => current.value.state === 'withdrawn' ? '这份学习资料已撤下' : current.value.state === 'invalid' ? '课程链接不可用' : '这门课的资源还在整理中')

onLoad((query) => {
  const course = decodeCourseResourceParam(query?.course, 80)
  explicitCourseLink.value = Boolean(course)
  courseName.value = course || decodeCourseResourceParam(query?.courseName, 80)
  searchQuery.value = decodeCourseResourceParam(query?.q, 100)
  groupId.value = decodeCourseResourceParam(query?.groupId, 128)
  resourceId.value = decodeCourseResourceParam(query?.resourceId, 128)
  selectedType.value = 'all'
})
onShow(() => void courseResourceCatalog.refresh())
function cancelCopy() {
  copy = createCopyAction()
}
watch([searchQuery, selectedType, resourceId], cancelCopy, { flush: 'sync' })
onHide(cancelCopy)
onUnload(cancelCopy)

function openGroup(group: CourseResourceGroup) {
  uni.navigateTo({ url: courseResourceLink(group, searchQuery.value) })
}

function resetSearch() {
  resourceId.value = ''
  searchQuery.value = ''
  selectedType.value = 'all'
}

function openDirectory() {
  const pages = getCurrentPages<{ options?: Record<string, string | undefined> }>()
  const previousPage = pages[pages.length - 2]
  const previous = previousPage?.options
  // The directory keeps its live input and scroll position. Route options only contain the initial query.
  if (previousPage?.route === 'pages/course-resources/index' && !previous?.course && !previous?.courseName && !previous?.groupId && !previous?.resourceId) {
    uni.navigateBack()
    return
  }
  const filter = searchQuery.value.trim() ? `?q=${encodeURIComponent(searchQuery.value)}` : ''
  uni.redirectTo({ url: `/pages/course-resources/index${filter}` })
}

function copyCurrent(resource: string, label: string, value: string) {
  const action = copy
  const isCurrent = () => action === copy
  if (!liveCourseResourceLinks) {
    void action(value, isCurrent)
    return
  }
  const activeGroup = group.value?.id
  void action(async () => {
    await courseResourceCatalog.refresh()
    const latest = group.value?.id === activeGroup && group.value?.resources.find(item => item.id === resource)
    return latest ? resourceCopyActions(latest).find(action => action.label === label)?.value : undefined
  }, isCurrent)
}
</script>

<template>
  <view class="resources-page" :class="{ 'directory-motion': !reducedMotion }">
    <CampusHeader v-if="!isDirectory" :title="group?.canonicalName || courseName || '学习资源'">
      <template #action>
        <button class="ny-button-secondary directory-button" hover-class="ny-pressed" @click="openDirectory">
          课程目录
        </button>
      </template>
    </CampusHeader>

    <view v-if="courseResourceCatalog.status === 'ready' && (isDirectory || (group?.resources.length && !resourceId))" class="search-section">
      <view class="search-field">
        <WdIcon name="search-line" size="32rpx" />
        <input
          v-model="searchQuery" class="search-input" type="text" :maxlength="100"
          :placeholder="isDirectory ? '搜索课程、别名或资源关键词' : '在这门课中搜索资源'"
          :aria-label="isDirectory ? '搜索课程和资源' : '搜索本课程资源'"
          placeholder-class="search-placeholder" confirm-type="search"
        >
        <button v-if="searchQuery" class="clear-search" aria-label="清空搜索" hover-class="ny-pressed" @click="searchQuery = ''">
          <WdIcon name="close" size="26rpx" />
        </button>
      </view>
      <text v-if="!isDirectory && group?.description" class="course-description">{{ group.description }}</text>
    </view>

    <CampusState v-if="courseResourceCatalog.status === 'loading'" title="正在读取学习资源" tone="loading" />
    <CampusState v-else-if="courseResourceCatalog.status === 'unavailable'" title="暂时无法读取学习资源" tone="error">
      <button class="ny-button-secondary" @click="courseResourceCatalog.refresh()">
        重试
      </button>
    </CampusState>

    <template v-else-if="isDirectory">
      <view class="section-heading">
        <view>
          <text class="section-title">{{ searchTerms.length ? '搜索结果' : '课程目录' }}</text>
          <text class="section-count" aria-live="polite">{{ directoryGroups.length }} 门课程<text v-if="!searchTerms.length"> · {{ totalResources }} 项资源</text></text>
        </view>
        <button v-if="materialProposalsEnabled" class="ny-button-secondary resource-proposal" hover-class="ny-pressed" @click="recommendResource">
          <text>推荐资料</text>
        </button>
      </view>
      <view v-if="directoryGroups.length" class="course-directory">
        <button v-for="item in directoryGroups" :key="item.group.id" class="course-entry" hover-class="ny-pressed" @click="openGroup(item.group)">
          <view class="course-entry-main">
            <view class="course-entry-heading">
              <text class="course-entry-title">{{ item.group.canonicalName }}</text>
              <text class="course-entry-count">{{ item.matchingResources.length }} 项{{ searchTerms.length ? '匹配' : '资源' }}</text>
            </view>
            <text class="course-preview">{{ item.matchingResources[0]?.title }}</text>
            <text v-if="item.matchingResources.length > 1 && searchTerms.length" class="course-preview">{{ item.matchingResources[1]?.title }}{{ item.matchingResources.length > 2 ? ' 等' : '' }}</text>
          </view>
          <WdIcon name="arrow-right" size="28rpx" />
        </button>
      </view>
      <CampusState v-else :title="searchTerms.length ? '没有找到相关课程或资源' : '课程资源还在整理中'" :description="searchTerms.length ? '试试课程简称，如「高数」，也可以搜索「听力」或「Python」。' : '后续会逐步补充公开、可核验的学习资料。'" icon="search-line">
        <CourseDiscussionAction />
        <button v-if="searchTerms.length" class="ny-button-secondary" @click="resetSearch">
          查看全部课程
        </button>
      </CampusState>
    </template>

    <template v-else-if="group?.resources.length">
      <view class="section-heading">
        <text class="section-title">{{ searchTerms.length ? '匹配的资源' : '课程资源' }}</text>
        <text class="section-count" aria-live="polite">{{ resources.length }} / {{ group.resources.length }} 项</text>
      </view>
      <scroll-view v-if="!resourceId && typeOptions.length > 1" scroll-x class="filters" enable-flex>
        <view class="filter-row">
          <button class="filter" :class="{ active: selectedType === 'all' }" :aria-pressed="selectedType === 'all'" hover-class="ny-pressed" @click="selectedType = 'all'">
            全部
          </button>
          <button
            v-for="type in typeOptions" :key="type" class="filter"
            :class="{ active: selectedType === type }" :aria-pressed="selectedType === type"
            hover-class="ny-pressed" @click="selectedType = type"
          >
            {{ RESOURCE_TYPE_LABELS[type] }}
          </button>
        </view>
      </scroll-view>
      <view v-if="resources.length" class="resource-list">
        <view v-for="resource in resources" :key="resource.id" class="resource">
          <view class="resource-meta">
            <text class="resource-type">{{ RESOURCE_TYPE_LABELS[resource.type] }}</text>
            <text v-if="resource.platform" class="platform">{{ resource.platform }}</text>
            <text class="resource-status" :class="`status-${resource.status}`">{{ RESOURCE_STATUS_LABELS[resource.status] }}</text>
          </view>
          <text class="resource-title">{{ resource.title }}</text>
          <text v-if="courseResourceSummary(resource)" class="resource-description">{{ courseResourceSummary(resource) }}</text>
          <text v-if="resource.appliesTo" class="resource-description">适用范围 · {{ resource.appliesTo }}</text>
          <view v-if="resource.publisher || resource.source || resource.verifiedAt || resource.reviewer" class="resource-source">
            <text v-if="resource.publisher">作者或发布者 · {{ resource.publisher }}</text>
            <text v-if="resource.source">来源：{{ resource.source }}</text>
            <text v-if="resource.reviewer">核验人 · {{ resource.reviewer }}</text>
            <text v-if="resource.verifiedAt">核验时间 · {{ resource.verifiedAt }}</text>
          </view>
          <view v-if="resourceCopyActions(resource).length" class="resource-actions">
            <view v-for="action in resourceCopyActions(resource)" :key="action.label" class="resource-action">
              <text class="resource-copy-value" user-select>{{ action.value }}</text>
              <button class="ny-button-secondary copy-button" hover-class="ny-pressed" @click="copyCurrent(resource.id, action.label, action.value)">
                {{ action.label }}
              </button>
            </view>
          </view>
        </view>
      </view>
      <CampusState v-else title="没有匹配的资源" description="换一个关键词，或清除筛选查看这门课的全部资源。" icon="search-line">
        <CourseDiscussionAction :course-name="explicitCourseLink || groupId ? '' : courseName" />
        <button class="ny-button-secondary" @click="resetSearch">
          清除筛选
        </button>
      </CampusState>
      <text v-if="resources.length" class="copy-hint">复制到浏览器打开。链接失效时，可用资源的搜索词查找。</text>
      <button v-if="resourceId && group.resources.length > 1" class="ny-button-secondary" @click="resetSearch">
        查看本课程全部资源
      </button>
    </template>

    <CampusState
      v-else
      :title="unavailableTitle"
      icon="book"
    >
      <CourseDiscussionAction v-if="current.state === 'preparing' || current.state === 'available'" :course-name="explicitCourseLink || groupId ? '' : courseName" />
      <button v-else class="ny-button-secondary" @click="openDirectory">
        浏览课程目录
      </button>
    </CampusState>

    <text class="resource-note">资源来自公开网络，请结合本校教学进度选用。</text>
  </view>
</template>

<style scoped src="../search/directory-field.css"></style>

<style scoped>
.resource-proposal { flex: none; margin: 0; min-height: 44px; padding: 0 12px; font-size: 14px; text-align: center; }
.resources-page { box-sizing: border-box; min-height: 100vh; padding-bottom: calc(48rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.directory-button { min-height: 44px; padding: 0 20rpx; border: 1rpx solid var(--ny-line); border-radius: 12rpx; background: transparent; font-size: 13px; }
.search-section { padding: 12px 16px 0; }
.course-description { display: block; margin-top: 22rpx; color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.7; }
.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 14px 16px; }
.section-title { display: block; font-size: 17px; font-weight: 700; }
.section-count { display: block; flex-shrink: 0; color: var(--ny-ink-secondary); font-size: 13px; }
.course-directory, .resource-list { margin: 0 14px; padding: 0 14px; border: 1px solid var(--ny-line); border-radius: 18px; background: var(--ny-surface); }
.course-entry { display: flex; align-items: center; gap: 6px; width: 100%; margin: 0; padding: 30rpx 0; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink-tertiary); text-align: left; line-height: 1.5; font-weight: 400; }
.course-entry:last-child { border-bottom: 0; }
.course-entry-main { flex: 1; min-width: 0; }
.course-entry-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; margin-bottom: 5px; }
.course-entry-title { color: var(--ny-ink); font-size: 16px; font-weight: 650; overflow-wrap: anywhere; }
.course-entry-count { margin-left: auto; color: var(--ny-ink-secondary); font-size: 13px; white-space: nowrap; }
.course-preview { display: block; overflow: hidden; color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.6; text-overflow: ellipsis; white-space: nowrap; }
.filters { width: 100%; white-space: nowrap; }
.filter-row { display: flex; gap: 12rpx; padding: 0 16px 20rpx; }
.filter { display: flex; align-items: center; justify-content: center; flex-shrink: 0; min-width: 104rpx; min-height: 44px; margin: 0; padding: 16rpx 24rpx; border: 1rpx solid var(--ny-line); border-radius: 12rpx; background: var(--ny-surface); color: var(--ny-ink-secondary); font-size: 13px; font-weight: 500; line-height: 1.5; }
.directory-motion .filter { transition: background-color var(--ny-motion-fast) var(--ny-motion-out), color var(--ny-motion-fast) var(--ny-motion-out); }
.filter.active { border-color: var(--ny-purple); background: var(--ny-purple); color: var(--ny-on-brand); }
.resource:last-child { border-bottom: 0; }
.resource { padding: 32rpx 0; border-bottom: 1rpx solid var(--ny-line); }
.resource:last-child { border-bottom: 0; }
.resource-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 10rpx 18rpx; color: var(--ny-ink-secondary); font-size: 13px; }
.resource-type { color: var(--ny-purple); font-weight: 650; }
.platform { min-width: 0; overflow-wrap: anywhere; }
.resource-status { margin-left: auto; color: var(--ny-ink-tertiary); font-size: 12px; white-space: nowrap; }
.status-pending { color: var(--ny-warning); }
.status-verified { color: var(--ny-success); }
.resource-title { display: block; margin-top: 14rpx; font-size: 17px; font-weight: 700; line-height: 1.5; overflow-wrap: anywhere; }
.resource-description { display: block; margin-top: 14rpx; color: var(--ny-ink-secondary); font-size: 15px; line-height: 1.75; overflow-wrap: anywhere; }
.resource-source { display: flex; flex-wrap: wrap; gap: 6rpx 20rpx; margin-top: 16rpx; color: var(--ny-ink-tertiary); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.resource-actions { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16rpx; margin-top: 24rpx; }
.resource-action { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; }
.resource-copy-value { min-width: 0; color: var(--ny-ink-secondary); font-size: 13px; overflow-wrap: anywhere; user-select: text; }
.copy-button { flex: none; min-height: 44px; padding: 0 12px; white-space: nowrap; border: 1rpx solid var(--ny-line); border-radius: 12rpx; background: var(--ny-surface); font-size: 13px; }
.resource-action:first-child .copy-button { background: var(--ny-surface-tint); border-color: var(--ny-surface-tint); }
.copy-hint { display: block; padding: 20rpx 16px 0; color: var(--ny-ink-tertiary); font-size: 13px; line-height: 1.7; }
.resource-note { display: block; margin: 16px 16px 0; padding-top: 24rpx; border-top: 1rpx solid var(--ny-line); color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.75; }
@media (prefers-color-scheme: dark) { .filter.active { color: #241332; } }
</style>
