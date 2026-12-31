<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type { SearchResult } from '../../types/search'
import type { ProductLink } from './product-guide'
import type { PreviousQuestion } from './turns'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { courseResourceCatalog, courseResourceWorkshop, liveCourseResourceLinks } from '../../repositories/course-resources'
import { materialProposalPage, materialProposalsEnabled } from '../../repositories/materials/proposal-entry'
import { useCampusAccount } from '../../stores/campus-account'
import { useMaterialsStore } from '../../stores/materials'
import { isCourseResourceQuery } from '../../utils/course-resources'
import { tickMaterialClock } from '../../utils/material-display'
import { reducedMotion } from '../../utils/motion'
import { createCampusSearch, normalizeSearchText, searchResultDestination } from '../../utils/search'
import { calendarTitleAnswer } from './calendar-answers'
import { followUpContext } from './conversation'
import { needsLearningCatalog } from './learning-resources'
import { productTopicFor } from './product-guide'
import { isCampusQuestion } from './query-intent'
import { resumableQuestion, useQueryReturn } from './query-return'
import { createCampusTurnAnswerer } from './turns'
import { createExactMaterialLookup, directoryQuery } from './unified-query'

const materials = useMaterialsStore()
const account = useCampusAccount()
const queryReturn = useQueryReturn()
const input = ref('')
const searchField = ref<ComponentPublicInstance | HTMLElement>()
const inputFocused = ref(false)
const submitted = ref('')
const answering = ref(false)
const checking = ref<'materials' | 'course' | false>(false)
const opening = ref(false)
const queryNotice = ref('')
const pageSize = 24
const shown = ref(pageSize)
const shownResources = ref(pageSize)
const now = ref(Date.now())
const previousQuestion = ref<PreviousQuestion>()
const checkedCourseResources = ref(false)
const search = computed(() => createCampusSearch(materials.items, courseResourceCatalog.groups, liveCourseResourceLinks))
const hasInput = computed(() => Boolean(normalizeSearchText(directoryQuery(input.value))))
const exactLookup = computed(() => createExactMaterialLookup(materials.items))
const exactIds = computed(() => exactLookup.value(input.value))
const results = computed(() => hasInput.value ? search.value(directoryQuery(input.value), new Date(now.value)) : [])
const calendarMatches = computed(() => calendarTitleAnswer(input.value)?.sources ?? [])
const materialMatches = computed(() => {
  if (materials.loading || materials.error)
    return calendarMatches.value
  const matches = results.value.filter(item => item.type !== 'course-resource')
  const exact = matches.filter(item => exactIds.value.has(item.sourceId))
  if (exact.length < exactIds.value.size) {
    for (const item of search.value('', new Date(now.value))) {
      if (exactIds.value.has(item.sourceId) && !exact.some(row => row.id === item.id))
        exact.push(item)
    }
  }
  return [...exact, ...calendarMatches.value, ...matches.filter(item => !exactIds.value.has(item.sourceId))]
})
const resourceMatches = computed(() => checking.value === 'course' ? [] : results.value.filter(item => item.type === 'course-resource'))
const answerer = computed(() => createCampusTurnAnswerer(materials.items, undefined, courseResourceCatalog.groups, liveCourseResourceLinks, courseResourceCatalog.status === 'unavailable'))
const answer = computed(() => answerer.value(submitted.value, new Date(now.value), previousQuestion.value))
const independentAnswer = computed(() => answer.value.sources.some(source => source.type === 'calendar-event')
  || (!!answer.value.product && (!!productTopicFor(submitted.value) || (materials.loaded && !materials.error))))
const resourceStatus = computed(() => {
  if (checking.value === 'course')
    return 'loading'
  if (!checkedCourseResources.value || courseResourceCatalog.status === 'ready')
    return 'ready'
  const relevant = needsLearningCatalog(input.value, answering.value ? previousQuestion.value : undefined) || (!answering.value && !materialMatches.value.length)
  return relevant ? courseResourceCatalog.status : 'ready'
})
const showAnswer = computed(() => {
  if (checking.value === 'course')
    return false
  if (!answering.value || resourceStatus.value === 'ready')
    return answering.value
  const { sources, boundary, academicKind, openAcademic } = answer.value
  return Boolean(independentAnswer.value || sources.length || boundary || academicKind || openAcademic)
})
function canSubmit(question: string) {
  return !!question.trim() && !opening.value && !checking.value
}
let sequence = 0
let entryQuery = ''
let clock: ReturnType<typeof setInterval> | undefined
const examples = ['江粤校园有什么用？', '907 去高铁站在哪等？', '饭堂几点开门？']
const directoryLinks = [
  { title: '校园服务', url: '/pages/services/index' },
  { title: '学生事务', url: '/pages/student-affairs/index' },
  { title: '江粤周边', url: '/pages/nearby/index' },
  { title: '公开学习资源', url: '/pages/course-resources/index' },
  { title: '校历', url: '/pages/calendar/index' },
  { title: '我的课表', url: '/pages/timetable/index' },
  { title: '我的私密纠错与结果', url: '/pages/materials/feedback' },
]
async function load(force = false) {
  try {
    await (force ? materials.refresh() : materials.enterDirectory())
    now.value = Date.now()
  }
  catch {
    // The store exposes a retryable read error.
  }
}
async function loadCourseResources() {
  checkedCourseResources.value = true
  const active = sequence
  // A ready catalog still exposes its previous revision during a refresh.
  const checkAnswer = answering.value && answer.value.sources.some(source => source.type === 'course-resource')
  if (checkAnswer)
    checking.value = 'course'
  await courseResourceCatalog.refresh()
  if (checkAnswer && active === sequence)
    checking.value = false
}
onLoad((options) => {
  if (typeof options?.q === 'string') {
    queryReturn.clear()
    try {
      entryQuery = decodeURIComponent(options.q)
    }
    catch {
      entryQuery = options.q
    }
  }
})
onShow(() => {
  queryReturn.check()
  now.value = Date.now()
  stopClock()
  clock = setInterval(() => {
    tickMaterialClock(now, Date.now(), () => void load(true))
  }, 60000)
  const question = entryQuery
  entryQuery = ''
  void load()
  if (courseResourceWorkshop || checkedCourseResources.value)
    void loadCourseResources()
  if (question)
    void submitQuery(question)
})
function cancelWork() {
  sequence++
  checking.value = false
}
function stopClock() {
  if (clock !== undefined)
    clearInterval(clock)
  clock = undefined
}
function leave() {
  inputFocused.value = false
  stopClock()
  cancelWork()
  opening.value = false
}
onHide(leave)
onUnload(() => {
  leave()
  if (!input.value && queryReturn.available)
    queryReturn.clear()
})
onScopeDispose(leave)

// #ifdef H5
onMounted(() => {
  // uni-app puts the label on its wrapper. The focusable input needs it too.
  const field = searchField.value
  const root: HTMLElement | undefined = field instanceof HTMLElement ? field : field?.$el
  const wrapper = root?.querySelector('uni-input[aria-label]')
  const label = wrapper?.getAttribute('aria-label')
  if (label)
    wrapper?.querySelector('input')?.setAttribute('aria-label', label)
})
// #endif

watch(() => account.generation, clearQuery, { flush: 'sync' })
watch(input, () => {
  queryReturn.clear()
  cancelWork()
  answering.value = false
  queryNotice.value = ''
  shown.value = pageSize
  shownResources.value = pageSize
  if (!checkedCourseResources.value && isCourseResourceQuery(input.value))
    void loadCourseResources()
}, { flush: 'sync' })
function clearQuery() {
  input.value = ''
  resetAnswer()
}
function resumeQuery() {
  const pending = queryReturn.take()
  if (!pending)
    return
  now.value = Date.now()
  input.value = pending.question
  submitted.value = pending.question
  previousQuestion.value = pending.context ? { question: '', sourceIds: [], productContext: pending.context } : undefined
  answering.value = true
}
async function submitQuery(value = input.value) {
  const query = value.trim().slice(0, 140)
  if (!query || opening.value || (query === input.value.trim() && !canSubmit(query)))
    return
  input.value = query
  queryNotice.value = ''
  const active = ++sequence
  checking.value = 'materials'
  if (!materials.loaded || materials.loading)
    await load()
  if (active !== sequence)
    return
  checking.value = false
  now.value = Date.now()
  const confirmed = materials.loaded && !materials.loading && !materials.error
  const context = submitted.value ? followUpContext(submitted.value, answer.value) : undefined
  const resolvingService = context?.serviceContext && !context.serviceContext.materialId
  const asQuestion = isCampusQuestion(query, exactIds.value.size && !resolvingService ? undefined : context)
  if (asQuestion || (!materialMatches.value.length && /^(?:调课|课表|查?共同空档|邀同学填报)$/.test(query))) {
    previousQuestion.value = context
    submitted.value = query
    answering.value = true
    if (needsLearningCatalog(query, context) && !answer.value.boundary && !answer.value.academicKind)
      void loadCourseResources()
    return
  }
  if (!materialMatches.value.length || isCourseResourceQuery(query))
    void loadCourseResources()
  resetAnswer()
  if (confirmed && exactIds.value.size === 1 && !calendarMatches.value.length) {
    const match = materialMatches.value.find(item => exactIds.value.has(item.sourceId))
    if (match)
      open(match)
  }
}
function resetAnswer() {
  answering.value = false
  submitted.value = ''
  previousQuestion.value = undefined
  cancelWork()
}
function open(result: SearchResult) {
  const target = searchResultDestination(result)
  if (!target || opening.value)
    return
  opening.value = true
  uni.navigateTo({
    url: target.url,
    fail: () => { queryNotice.value = '资料详情未能打开，请重试。' },
    complete: () => { opening.value = false },
  })
}
function openDirectory(url: string) {
  uni.navigateTo({ url })
}
const lostChannel = computed(() => /^(?:失物(?:招领)?|招领|寻物)$/.test(input.value.trim()))
function openProduct(link: Pick<ProductLink, 'route' | 'isTab'>) {
  if (link.route === '/pages/assistant/query' || link.route === '/pages/search/index') {
    input.value = ''
    resetAnswer()
    inputFocused.value = true
  }
  else if (link.isTab) {
    queryNotice.value = ''
    queryReturn.openTab(link.route, resumableQuestion(submitted.value || input.value.trim()), previousQuestion.value?.productContext, () => {
      queryNotice.value = '功能页未能打开，请重试。'
    })
  }
  else {
    uni.navigateTo({ url: link.route })
  }
}
function openAcademic() {
  uni.navigateTo({ url: '/pages/academic/index' })
}
</script>

<template>
  <view class="campus-query">
    <view ref="searchField" class="field" :class="{ focused: inputFocused, motion: !reducedMotion }">
      <input v-model="input" aria-label="输入校园资料关键词或问题" placeholder="找地点、查资料，或直接提问" :focus="inputFocused" confirm-type="search" :maxlength="140" @focus="inputFocused = true" @blur="inputFocused = false" @confirm="submitQuery($event.detail.value)">
      <button v-if="input" class="clear-input" hover-class="ny-pressed" aria-label="清空查询" @click="clearQuery">
        清空
      </button>
      <button class="ask" hover-class="ny-pressed" :disabled="!canSubmit(input)" @click="submitQuery()">
        查询
      </button>
    </view>
    <text v-if="queryNotice" class="note" role="status">{{ queryNotice }}</text>
    <view v-if="showAnswer">
      <CampusState v-if="!independentAnswer && materials.loading" title="正在核对校园资料" tone="loading" />
      <CampusState v-else-if="!independentAnswer && materials.error" title="资料暂时无法核对" :description="materials.error" tone="error">
        <button class="ny-button-secondary" @click="load(true)">
          重新读取
        </button>
      </CampusState>
      <view v-else-if="submitted && (materials.loaded || independentAnswer)" class="answer">
        <text class="question">{{ submitted }}</text>
        <text class="body" :class="{ 'ny-enter': !reducedMotion }" aria-live="polite">{{ answer.text }}</text>
        <button v-if="answer.product" class="source product-source" hover-class="ny-pressed" @click="openProduct(answer.product)">
          <text class="source-title">{{ answer.product.title }}</text>
          <text class="meta">{{ answer.product.source }} · {{ answer.product.version }} ›</text>
        </button>
        <button v-if="answer.openAcademic" class="secondary" @click="openAcademic">
          打开我的学业中心
        </button>
        <button v-for="source in answer.sources" :key="source.id" class="source" hover-class="ny-pressed" @click="open(source)">
          <text class="source-title">{{ source.title }} ›</text>
          <text class="meta">{{ [source.badge, ...source.metadata].filter(Boolean).join(' · ') }}</text>
        </button>
      </view>
    </view>
    <template v-else-if="hasInput">
      <CampusState v-if="materials.loading" title="正在读取校园资料" tone="loading" />
      <CampusState v-else-if="materials.error" title="校园资料暂时无法读取" :description="materials.error" tone="error">
        <button class="ny-button-secondary" @click="load(true)">
          重新读取
        </button>
      </CampusState>
      <view v-if="materialMatches.length" class="matches">
        <text class="section-title">{{ exactIds.size + calendarMatches.length > 1 ? '请选择要查看的资料' : '校园资料' }}</text>
        <button v-for="result in materialMatches.slice(0, shown)" :key="result.id" class="source" hover-class="ny-pressed" @click="open(result)">
          <text class="source-title">{{ result.title }} ›</text>
          <text v-if="result.snippet" class="result-summary">{{ result.snippet }}</text>
          <text class="meta">{{ [result.badge, ...result.metadata].filter(Boolean).join(' · ') }}</text>
        </button>
        <button v-if="shown < materialMatches.length" class="secondary more" @click="shown += pageSize">
          显示更多
        </button>
      </view>
      <view v-if="resourceMatches.length" class="matches">
        <text class="section-title">公开学习资源</text>
        <button v-for="result in resourceMatches.slice(0, shownResources)" :key="result.id" class="source" hover-class="ny-pressed" @click="open(result)">
          <text class="source-title">{{ result.title }} ›</text>
          <text class="meta">{{ result.snippet }}</text>
        </button>
        <button v-if="shownResources < resourceMatches.length" class="secondary more" @click="shownResources += pageSize">
          更多学习资源
        </button>
      </view>
      <CampusState v-if="resourceStatus === 'loading' && !materials.loading" title="正在核对学习资源" tone="loading" />
      <CampusState v-if="materials.loaded && !materials.error && !materials.loading && !materialMatches.length && !resourceMatches.length && resourceStatus === 'ready'" title="暂无匹配资料" description="试试更短的关键词，也可以直接提交一个问题。">
        <button v-if="lostChannel" class="secondary" @click="openProduct({ route: '/pages/campus', isTab: true })">
          去校园看失物
        </button>
        <button v-if="materialProposalsEnabled" class="secondary" @click="openDirectory(materialProposalPage)">
          推荐资料
        </button>
      </CampusState>
      <view v-if="resourceStatus === 'unavailable'" class="matches">
        <text class="meta">学习资源暂时无法读取</text>
        <button class="secondary" @click="loadCourseResources()">
          重试学习资源
        </button>
      </view>
    </template>
    <template v-else>
      <button v-if="queryReturn.available" class="secondary resume" @click="resumeQuery">
        继续上次查询
      </button>
      <text class="section-title">常见问题</text>
      <view class="examples">
        <button v-for="example in examples" :key="example" hover-class="ny-pressed" @click="submitQuery(example)">
          {{ example }}
        </button>
      </view>
      <text class="section-title">校园目录</text>
      <view class="directory">
        <button class="directory-link" hover-class="ny-pressed" @click="openDirectory('/pages/search/index?browse=1')">
          浏览校园资料 ›
        </button>
        <button v-for="link in directoryLinks" :key="link.url" class="directory-link" hover-class="ny-pressed" @click="openDirectory(link.url)">
          {{ link.title }}
        </button>
        <button v-if="materials.workshop" class="directory-link" hover-class="ny-pressed" @click="openDirectory('/pages/materials/manage')">
          资料演示台
        </button>
      </view>
    </template>
  </view>
</template>

<style scoped>
.campus-query { padding: 14px var(--ny-page-gutter) calc(24px + env(safe-area-inset-bottom)); color: var(--ny-ink); }
.secondary, .ask, .clear-input, .examples button, .source, .directory-link { margin: 0; min-height: 44px; font-size: 14px; line-height: 1.5; }
.secondary, .examples button { padding: 14rpx 18rpx; background: var(--ny-surface); color: var(--ny-purple); }
.field { display: flex; align-items: center; gap: 5px; margin-bottom: 22px; padding: 5px 5px 5px 13px; background: var(--ny-surface); border: 1px solid var(--ny-line); border-radius: 16px; }
.field.motion { transition: border-color var(--ny-motion-fast) var(--ny-motion-out); }
.field.focused { border-color: var(--ny-purple); }
.field.motion .ask { transition: color var(--ny-motion-fast) var(--ny-motion-out), background-color var(--ny-motion-fast) var(--ny-motion-out); }
.field input { flex: 1; min-width: 0; height: 44px; font-size: 15px; }
.ask { padding: 10px 14px; background: var(--ny-brand-purple); color: var(--ny-on-brand); }
button.ask[disabled] { opacity: 1; background: var(--ny-surface-tint); color: var(--ny-ink-secondary); }
.examples { overflow: hidden; margin: 9px 0 24px; border-radius: var(--ny-radius-lg); }
.examples button { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; width: 100%; text-align: left; border-radius: 0; color: var(--ny-ink); font-weight: 500; }
.examples button + button { border-top: 1rpx solid var(--ny-line); }
.examples button::before { content: '›'; order: 1; color: var(--ny-purple); font-size: 19px; }
.note, .body, .question, .meta, .source-title, .result-summary { display: block; }
.note, .matches, .directory, .more { margin-top: 24rpx; }
.note, .meta { font-size: 13px; font-weight: 400; color: var(--ny-ink-secondary); line-height: 1.6; }
.answer { margin-top: 16rpx; }
.resume { margin-bottom: 16px; }
.question { font-weight: 650; font-size: 30rpx; }
.body { margin: 20rpx 0; font-size: 30rpx; line-height: 1.75; white-space: pre-line; }
.source { width: 100%; overflow-wrap: anywhere; text-align: left; background: var(--ny-surface); color: var(--ny-purple); padding: 20rpx; margin-top: 10rpx; }
.clear-input { min-width: 44px; padding: 8px 0; background: transparent; color: var(--ny-purple); }
.result-summary { margin-top: 6rpx; color: var(--ny-ink); overflow-wrap: anywhere; }
.section-title { display: block; font-size: 17px; font-weight: 650; }
.directory { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 10px; }
.directory-link { display: flex; align-items: center; justify-content: center; padding: 10px 6px; background: var(--ny-surface); color: var(--ny-purple); }
</style>
