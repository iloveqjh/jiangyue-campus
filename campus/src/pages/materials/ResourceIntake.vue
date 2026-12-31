<script setup lang="ts">
import type { CourseResource, CourseResourceGroup, CourseResourceSnapshot, CourseResourceType } from '../../types/course-resources'
import type { MaterialProposal } from './proposals'
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { courseResourceCatalog, courseResourceWorkshop, saveWorkshopCourseResourceSnapshot } from '../../repositories/course-resources'
import { campusMaterialDay, isMaterialDay } from '../../repositories/materials/availability'
import { useProposalReviewBadge } from '../../stores/proposal-review-badge'
import { createCopyAction } from '../../utils/clipboard'
import { reducedMotion } from '../../utils/motion'
import { materialProposalsEnabled, materialProposalWorkshop, withWorkshopPublication } from './proposals'
import { callPublication, generatePublicationDraft, record, resourceTypes } from './publication-intake'

const props = defineProps<{ scope: string, isCurrent: () => boolean, proposal?: MaterialProposal }>()
const reviewBadge = useProposalReviewBadge()
const ownsForm = props.isCurrent
const draftKey = props.proposal ? `${props.scope}:learning:proposal:${props.proposal.id}:${props.proposal.revision}` : `${props.scope}:learning`
const form = reactive(blankForm())
const groupId = ref('')
const resourceId = ref('')
const revision = ref(0)
const running = ref(false)
const message = ref('')
const notice = ref('')
const noticeOpen = ref(false)
const showDirectory = ref(false)
const hasDraft = ref(false)
const reviewFinished = ref(false)
const editReviewDetails = ref(false)
const copySource = createCopyAction()
let active = true
let retry: { id: string, body: string } | undefined

const fields = [
  { key: 'title', label: '资源标题', limit: 100 },
  { key: 'publisher', label: '作者或发布者', limit: 100 },
  { key: 'platform', label: '平台', limit: 80 },
  { key: 'source', label: '可核对的来源', limit: 300 },
  { key: 'sourceUrl', label: '原通知链接', limit: 500 },
  { key: 'url', label: '资源链接', limit: 500 },
  { key: 'searchKeyword', label: '备用搜索词', limit: 160 },
  { key: 'appliesTo', label: '适用对象', limit: 300 },
] as const
const courses = computed(() => courseResourceCatalog.groups)
const courseOptions = computed(() => ['新建课程组', ...courses.value.map(item => item.canonicalName)])
const courseIndex = computed(() => Math.max(0, courses.value.findIndex(item => item.id === groupId.value) + 1))
const typeIndex = computed(() => resourceTypes.findIndex(item => item.value === form.type))
const isCurrent = () => active && ownsForm()

function blankForm() {
  return {
    groupName: '',
    title: '',
    type: 'other' as CourseResourceType,
    source: '',
    sourceUrl: '',
    url: '',
    searchKeyword: '',
    platform: '',
    publisher: '',
    description: '',
    appliesTo: '',
    verifiedAt: '',
  }
}

function persistDraft() {
  uni.setStorageSync(draftKey, { form: { ...form }, groupId: groupId.value, resourceId: resourceId.value, revision: revision.value, retry })
  hasDraft.value = true
}

function restoreDraft() {
  try {
    const saved = record(uni.getStorageSync(draftKey))
    const fields = record(saved.form)
    const restored = blankForm()
    for (const key of Object.keys(restored) as (keyof typeof restored)[]) {
      const value = fields[key]
      if (key === 'type')
        restored.type = resourceTypes.find(item => item.value === value)?.value || 'other'
      else if (typeof value === 'string')
        restored[key] = value
    }
    Object.assign(form, restored)
    groupId.value = typeof saved.groupId === 'string' ? saved.groupId : ''
    resourceId.value = typeof saved.resourceId === 'string' ? saved.resourceId : ''
    revision.value = Number.isSafeInteger(saved.revision) ? Number(saved.revision) : courseResourceCatalog.catalogRevision
    const savedRetry = saved.retry as typeof retry
    retry = savedRetry && typeof savedRetry.id === 'string' && typeof savedRetry.body === 'string' ? savedRetry : undefined
    message.value = '已打开本机资源草稿。'
  }
  catch {
    message.value = '无法读取本机资源草稿。'
  }
}

function startNew() {
  Object.assign(form, blankForm())
  groupId.value = ''
  resourceId.value = ''
  revision.value = courseResourceCatalog.catalogRevision
  retry = undefined
  message.value = ''
}

function chooseCourse(event: { detail: { value: string | number } }) {
  const group = courses.value[Number(event.detail.value) - 1]
  groupId.value = group?.id || ''
  form.groupName = group?.canonicalName || ''
}

function chooseType(event: { detail: { value: string | number } }) {
  form.type = resourceTypes[Number(event.detail.value)]?.value || 'other'
}

function keepDraft() {
  if (!isCurrent() || running.value)
    return
  try {
    if (!form.title.trim())
      throw new Error('先填写资源标题。')
    persistDraft()
    message.value = '已存为本机资源草稿。'
  }
  catch (error) {
    message.value = error instanceof Error ? error.message : '暂时无法保存草稿。'
  }
}

async function generate() {
  if (!isCurrent() || running.value || !notice.value.trim())
    return
  message.value = ''
  running.value = true
  try {
    const draft = record(await generatePublicationDraft('course-resource', notice.value, courseResourceWorkshop))
    if (!isCurrent())
      return
    const title = draft.title
    if (draft.schema !== 'jy-course-resource-draft/v1' || typeof title !== 'string' || !title.trim())
      throw new Error('没有生成可用的资源草稿，请核对原文。')
    if (form.title) {
      const choice = await uni.showModal({ title: '用新草稿填写表单？', content: '当前未保存的输入会被替换。' })
      if (!choice.confirm || !isCurrent())
        return
    }
    const parsed = blankForm()
    for (const field of fields) {
      const value = draft[field.key]
      if (typeof value === 'string')
        parsed[field.key] = value.slice(0, field.limit)
    }
    parsed.description = typeof draft.description === 'string' ? draft.description.slice(0, 600) : ''
    parsed.groupName = typeof draft.groupName === 'string' ? draft.groupName.slice(0, 100) : ''
    parsed.type = resourceTypes.find(entry => entry.value === draft.type)?.value || 'other'
    startNew()
    Object.assign(form, parsed)
    groupId.value = courses.value.find(entry => entry.canonicalName === parsed.groupName)?.id || ''
    persistDraft()
    noticeOpen.value = false
    notice.value = ''
    message.value = '已存本机草稿。请核对课程、来源和资源入口。'
  }
  catch (error) {
    if (isCurrent())
      message.value = error instanceof Error ? error.message : '暂时无法生成，原文已保留。'
  }
  finally {
    running.value = false
  }
}

function editResource(group: CourseResourceGroup, resource: CourseResource) {
  startNew()
  Object.assign(form, {
    groupName: group.canonicalName,
    title: resource.title,
    type: resource.type,
    source: resource.source || '',
    sourceUrl: resource.sourceUrl || '',
    url: resource.url || '',
    searchKeyword: resource.searchKeyword || '',
    platform: resource.platform || '',
    publisher: resource.publisher || '',
    description: resource.description || '',
    appliesTo: resource.appliesTo || '',
    verifiedAt: resource.verifiedAt || '',
  })
  groupId.value = group.id
  resourceId.value = resource.id
}

// Keep workshop writes on the same revision and tombstone contract as the cloud directory.
function saveWorkshop(withdraw: boolean, targetGroup: string, targetResource: string, resource: Omit<ReturnType<typeof blankForm>, 'groupName'>) {
  const groups = courseResourceCatalog.groups.map(item => ({ ...item, resources: [...item.resources] }))
  const tombstones = {
    groups: [...courseResourceCatalog.tombstones.groups],
    resources: [...courseResourceCatalog.tombstones.resources],
  }
  const index = groups.findIndex(item => item.id === targetGroup)
  const group = groups[index]
  if (withdraw) {
    if (!group?.resources.some(item => item.id === targetResource))
      throw new Error('原资源已撤下或不存在。')
    group.resources = group.resources.filter(item => item.id !== targetResource)
    tombstones.resources.push({ groupId: targetGroup, resourceId: targetResource })
    if (!group.resources.length) {
      groups.splice(index, 1)
      tombstones.groups.push({ id: group.id, canonicalName: group.canonicalName, aliases: group.aliases })
    }
  }
  else {
    const entry: CourseResource = {
      ...resource,
      url: resource.url.trim() || undefined,
      sourceUrl: resource.sourceUrl.trim() || undefined,
      id: targetResource,
      status: 'verified',
    }
    if (group) {
      const index = group.resources.findIndex(item => item.id === targetResource)
      if (index < 0)
        group.resources.push(entry)
      else
        group.resources[index] = entry
    }
    else {
      groups.push({ id: targetGroup, canonicalName: form.groupName.trim(), aliases: [], resources: [entry] })
    }
  }
  const snapshot: CourseResourceSnapshot = {
    schemaVersion: 1,
    catalogRevision: revision.value + 1,
    publishedAt: Date.now(),
    groups,
    tombstones,
  }
  saveWorkshopCourseResourceSnapshot(snapshot)
}

async function submit(withdraw = false) {
  if (!isCurrent() || running.value || reviewFinished.value)
    return
  message.value = ''
  running.value = true
  try {
    if (courseResourceCatalog.status !== 'ready')
      throw new Error('学习资源目录暂不可读，请重试。')
    if (!revision.value)
      revision.value = courseResourceCatalog.catalogRevision
    const proposal = props.proposal
    if (!withdraw) {
      if (!form.groupName.trim())
        throw new Error('请选择所属课程，或填写新课程名称。')
      if (!form.title.trim())
        throw new Error('请填写资源标题。')
      if (!form.source.trim())
        throw new Error('请填写可核对的资源来源。')
      if (!form.url.trim() && !form.searchKeyword.trim())
        throw new Error('请提供资源链接或备用搜索词。')
      if ((!proposal || form.verifiedAt) && !isMaterialDay(form.verifiedAt))
        throw new Error('请选择实际核实日期。')
    }
    if (withdraw) {
      const choice = await uni.showModal({ title: '撤下这条资源？', content: '学生将无法继续打开原资源链接。' })
      if (!choice.confirm || !isCurrent())
        return
    }
    if (proposal) {
      if (!materialProposalsEnabled || withdraw || resourceId.value)
        throw new Error('这份推荐暂不可发布，请从待审核推荐重新打开。')
      const verifiedAt = form.verifiedAt || campusMaterialDay()
      const choice = await uni.showModal({ title: '确认已核对来源并发布？', content: `发布到「${form.groupName.trim()}」，核实日期为 ${verifiedAt}。` })
      if (!choice.confirm || !isCurrent())
        return
      form.verifiedAt = verifiedAt
    }
    const { groupName, ...resource } = form
    const id = `resource_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
    const fields = {
      resourceId: resourceId.value || undefined,
      expectedCatalogRevision: revision.value,
      ...(proposal && { proposalId: proposal.id, expectedProposalRevision: proposal.revision }),
      ...(!withdraw && { resource, ...(!groupId.value && { group: { canonicalName: groupName.trim() } }) }),
    }
    const body = JSON.stringify([withdraw, groupId.value, fields])
    if (retry?.body !== body)
      retry = { id, body }
    const request = {
      ...fields,
      groupId: groupId.value || `group_${retry.id}`,
      clientRequestId: retry.id,
    }
    persistDraft()
    let latest = revision.value + 1
    if (courseResourceWorkshop) {
      if (revision.value !== courseResourceCatalog.catalogRevision)
        throw new Error('目录已更新，请打开最新条目核对。')
      const targetResource = request.resourceId || retry.id
      const publish = () => {
        saveWorkshop(withdraw, request.groupId, targetResource, resource)
        return { groupId: request.groupId, resourceId: targetResource }
      }
      if (materialProposalWorkshop && proposal)
        await withWorkshopPublication(proposal, publish, result => result)
      else
        publish()
    }
    else {
      const receipt = record(await callPublication(withdraw ? 'withdrawCourseResource' : 'saveCourseResource', request))
      if (!Number.isSafeInteger(receipt.catalogRevision) || Number(receipt.catalogRevision) <= revision.value)
        throw new Error('发布结果暂未确认，请重试。')
      if (proposal && isCurrent())
        reviewBadge.refreshAfterReview()
      latest = Number(receipt.catalogRevision)
      await courseResourceCatalog.refresh(latest)
    }
    if (isCurrent()) {
      uni.removeStorageSync(draftKey)
      hasDraft.value = false
      startNew()
      reviewFinished.value = !!proposal
      message.value = courseResourceCatalog.catalogRevision >= latest && courseResourceCatalog.status === 'ready'
        ? (withdraw ? '学习资源已撤下。' : '学习资源已发布。')
        : (withdraw ? '已撤下，目录暂未刷新。' : '已发布，目录暂未刷新。')
    }
  }
  catch (error) {
    if (isCurrent())
      message.value = error instanceof Error ? error.message : '操作未确认，表单已保留。'
  }
  finally {
    running.value = false
  }
}

async function refresh() {
  await courseResourceCatalog.refresh()
  if (isCurrent() && !form.title)
    revision.value = courseResourceCatalog.catalogRevision
}

onMounted(() => {
  try {
    hasDraft.value = !!uni.getStorageSync(draftKey)
  }
  catch {
    message.value = '暂时无法读取本机草稿。'
  }
  if (props.proposal) {
    if (hasDraft.value)
      restoreDraft()
    form.title ||= props.proposal.title
    form.sourceUrl ||= props.proposal.sourceUrl
    form.source ||= /^https:\/\/([^/?#]+)/i.exec(form.sourceUrl)?.[1] || '投稿来源页面'
    if (!form.searchKeyword)
      form.url ||= form.sourceUrl
  }
  void refresh()
})
onUnmounted(() => {
  active = false
})
</script>

<template>
  <view class="resource-editor" aria-label="学习资源维护">
    <text v-if="reviewFinished" class="resource-status" role="status">{{ message }}</text>
    <template v-else>
      <view v-if="proposal">
        <text class="resource-label">审核学习资源推荐</text>
        <text class="resource-status">{{ form.title }}</text>
        <text class="resource-status resource-review-link" user-select>{{ form.sourceUrl }}</text>
        <button class="ny-link" :disabled="running" @click="copySource(form.sourceUrl, isCurrent)">
          复制来源链接
        </button>
        <text v-if="proposal.note" class="resource-status">投稿备注（仅审核可见）：{{ proposal.note }}</text>
        <button class="ny-link" :aria-expanded="editReviewDetails" :disabled="running" @click="editReviewDetails = !editReviewDetails">
          {{ editReviewDetails ? '收起资源详情' : '编辑资源详情' }}
        </button>
      </view>
      <view class="resource-actions">
        <button v-if="!proposal" class="ny-link" :aria-expanded="noticeOpen" :disabled="running" @click="noticeOpen = !noticeOpen">
          粘贴资源介绍起草
        </button>
        <button v-if="hasDraft" class="ny-link" :disabled="running" @click="restoreDraft">
          继续本机资源草稿
        </button>
        <button v-if="resourceId" class="ny-link" :disabled="running" @click="startNew">
          新建另一条资源
        </button>
      </view>
      <view v-if="noticeOpen" class="resource-notice" :class="{ 'ny-enter': !reducedMotion }">
        <textarea v-model="notice" :disabled="running" :maxlength="6000" aria-label="资源原文" placeholder="粘贴可公开的资源介绍" />
        <button class="ny-button" :disabled="running || !notice.trim()" @click="generate">
          {{ running ? '正在生成草稿…' : '生成资源草稿' }}
        </button>
      </view>
      <text class="resource-label">所属课程</text>
      <picker :range="courseOptions" :value="courseIndex" :disabled="running || !!resourceId" @change="chooseCourse">
        <view class="resource-field">
          {{ courseOptions[courseIndex] }}
        </view>
      </picker>
      <input v-if="!groupId" v-model="form.groupName" :disabled="running" :maxlength="100" class="resource-field" aria-label="新课程名称" placeholder="填写新课程名称">
      <template v-if="!proposal || editReviewDetails">
        <text class="resource-label">资源类型</text>
        <picker :range="resourceTypes" :value="typeIndex" range-key="label" :disabled="running" @change="chooseType">
          <view class="resource-field">
            {{ resourceTypes[typeIndex]?.label }}
          </view>
        </picker>
        <view v-for="field in fields" :key="field.key">
          <text class="resource-label">{{ field.label }}</text>
          <input v-model="form[field.key]" class="resource-field" :disabled="running" :maxlength="field.limit" :aria-label="field.label" :placeholder="field.label">
        </view>
        <text class="resource-label">资源简介</text>
        <textarea v-model="form.description" :disabled="running" :maxlength="600" aria-label="资源简介" placeholder="可留空" />
        <text class="resource-label">实际核实日期</text>
        <picker mode="date" :value="form.verifiedAt" :disabled="running" @change="form.verifiedAt = $event.detail.value">
          <view class="resource-field">
            {{ form.verifiedAt || (proposal ? '发布时记为当天' : '选择资源核实日期') }}
          </view>
        </picker>
      </template>
      <text v-if="message" class="resource-status" role="status">{{ message }}</text>
      <button v-if="courseResourceCatalog.status === 'unavailable'" class="ny-link" :disabled="running" @click="refresh">
        重试读取资源目录
      </button>
      <view class="resource-actions resource-actions--publish">
        <button class="ny-button-secondary" :disabled="running" @click="keepDraft">
          存为本机资源草稿
        </button>
        <button class="ny-button" :disabled="running" @click="submit()">
          核对并发布资源
        </button>
        <button v-if="resourceId" class="ny-link" :disabled="running" @click="submit(true)">
          撤下资源
        </button>
      </view>
      <button v-if="!proposal" class="ny-link" :aria-expanded="showDirectory" :disabled="running" @click="showDirectory = !showDirectory">
        {{ showDirectory ? '收起已发布资源' : '管理已发布资源' }}
      </button>
      <template v-if="showDirectory">
        <view v-for="group in courses" :key="group.id" class="resource-group">
          <text class="resource-label">{{ group.canonicalName }}</text>
          <button v-for="resource in group.resources" :key="resource.id" class="ny-link" :disabled="running" @click="editResource(group, resource)">
            {{ resource.title }}
          </button>
        </view>
      </template>
    </template>
  </view>
</template>

<style scoped>
.resource-editor { margin-top: 24rpx; padding-top: 18rpx; border-top: 1rpx solid var(--ny-line); }
.resource-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 0 24rpx; margin: 0 0 10rpx; }
.resource-editor .ny-link { justify-content: flex-start; min-height: 44px; max-width: 100%; margin: 0; padding: 8rpx 0; background: transparent; text-align: left; line-height: 1.45; }
.resource-actions--publish { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12rpx 16rpx; margin: 24rpx 0 10rpx; }
.resource-actions--publish > .ny-link { grid-column: 1 / -1; justify-self: start; }
.resource-actions--publish > button, .resource-notice > .ny-button { box-sizing: border-box; width: 100%; min-width: 0; min-height: 44px; margin: 0; padding: 14rpx 12rpx; font-size: 26rpx; line-height: 1.45; white-space: normal; }
.resource-label { display: block; margin: 24rpx 0 10rpx; font-size: 26rpx; font-weight: 600; line-height: 1.45; }
.resource-field, textarea { box-sizing: border-box; display: block; width: 100%; min-height: 44px; margin-bottom: 12rpx; padding: 16rpx 20rpx; border: 1rpx solid var(--ny-line); border-radius: 12rpx; font-size: 26rpx; line-height: 1.5; }
picker .resource-field { display: flex; align-items: center; }
textarea { min-height: 140rpx; }
.resource-notice { display: grid; gap: 12rpx; margin-bottom: 12rpx; }
.resource-notice textarea { min-height: 200rpx; margin: 0; }
.resource-status { display: block; margin: 12rpx 0; color: var(--ny-purple); font-size: 26rpx; line-height: 1.5; }
.resource-review-link { overflow-wrap: anywhere; }
.resource-group { padding: 12rpx 0; border-bottom: 1rpx solid var(--ny-line); }
.resource-group > button { display: flex; width: 100%; white-space: normal; }
button::after { border: 0; }
</style>
