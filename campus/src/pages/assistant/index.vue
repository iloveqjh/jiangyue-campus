<script setup lang="ts">
import type { SearchResult } from '../../types/search'
import type { AgentReply } from './agent'
import type { CampusAnswer } from './answers'
import type { ProductContext, ProductLink } from './product-guide'
import type { AssistantTaskPlan, AssistantTaskReceipt } from './tool-state'
import { onHide, onReady, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { storeToRefs } from 'pinia'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { isNoticeFactFollowUp } from '../../../cloudfunctions/communityApi/lib/campus-notice-facts.mjs'
import { maxCampusNoticeLength } from '../../../cloudfunctions/communityApi/lib/campus-notice.mjs'
import { campusTaskScope, invalidCalendarDate, keepConfirmedCourseFields } from '../../../cloudfunctions/communityApi/lib/campus-task-scope.mjs'
import AssistantMark from '../../components/AssistantMark.vue'
import CampusState from '../../components/CampusState.vue'
import { cloudTransport, communityBackend } from '../../repositories/community/runtime'
import { courseResourceCatalog } from '../../repositories/course-resources'
import { useCampusAccount } from '../../stores/campus-account'
import { isCampusAssistantEnabled, useHomePreferences } from '../../stores/home-preferences'
import { useMaterialsStore } from '../../stores/materials'
import { useMessagesStore } from '../../stores/messages'
import { reducedMotion } from '../../utils/motion'
import { askCampusAgent, localOnlyQuestion, resolveAgentReply } from './agent'
import { affairFieldFollowUp } from './answers'
import CampusNoticePanel from './CampusNoticePanel.vue'
import { readingRequest, readWithModel } from './cloud-reading'
import { followUpContext, recheckAssistantSource, shortSourceTitle, useAssistantConversation } from './conversation'
import { needsLearningCatalog } from './learning-resources'
import { clearlyAsksProductUI, nextLessonLookup, productFollowUpKind, productTopicFor } from './product-guide'
import { assistantTaskText, missingCourseFields, requestAssistantTask, resolveAssistantTaskChoice } from './task-tools'
import { beginAssistantTask, cancelAssistantTask, takeAssistantTaskReceipt } from './tool-state'

onReady(() => useMessagesStore().syncBadge())
const prefs = useHomePreferences()
const materials = useMaterialsStore()
const conversation = useAssistantConversation()
const enabled = isCampusAssistantEnabled()
const assistantVisible = ref(false)
const composing = ref(false)
const { draft: input, agentReply, answerer } = storeToRefs(conversation)
const submitted = computed(() => conversation.current?.question ?? '')
const previousQuestion = computed(() => conversation.current?.context)
const scrollTarget = ref('')
const checking = ref<'materials' | 'course' | false>(false)
const opening = ref(false)
const checkingSource = ref(false)
const answerTurn = ref<number>()
const turnAnchor = computed(() => {
  const id = conversation.current?.id
  if (id === undefined)
    return ''
  return `assistant-turn-${id}-${answerTurn.value === id ? 'reply' : 'question'}`
})
let readingEarlierTurn: number | undefined
function pauseFollow() {
  readingEarlierTurn = conversation.current?.id
}
function pausePendingFollow() {
  if (conversation.current?.id !== answerTurn.value)
    pauseFollow()
}
// Set the scroll target only after the anchor is in the rendered scroll-view.
// A gesture to read history takes precedence until the next question.
watch([turnAnchor, assistantVisible, () => materials.loading], ([anchor, visible, loading]) => {
  scrollTarget.value = visible && !loading && readingEarlierTurn !== conversation.current?.id ? anchor : ''
}, { flush: 'post' })
const navigationError = ref('')
const now = ref(Date.now())
const productBeforeModeChange = ref<ProductContext>()
const account = useCampusAccount()
const localAnswer = computed<CampusAnswer>(() => answerer.value(submitted.value, new Date(now.value), previousQuestion.value))
const agentEnabled = enabled && communityBackend === 'cloud' && import.meta.env?.VITE_CAMPUS_ASSISTANT_AGENT === '1'
const noticeCloudEnabled = agentEnabled && import.meta.env?.VITE_CAMPUS_NOTICE_MODEL === '1'
const noticeInput = ref<string>()
let occurrenceNavigationPending = false
const questionField = ref<HTMLElement | { $el?: HTMLElement }>()
// H5 throttles input events on a single field. A new turn needs a fresh
// field so a quick paste and send cannot be swallowed by the previous turn.
const fieldKey = computed(() => process.env.UNI_PLATFORM === 'h5' ? conversation.current?.id ?? 0 : 0)
const useAgent = ref(false)
const agentPending = ref(false)
const agentNote = ref('')
const taskPlan = ref<AssistantTaskPlan>()
const taskReceipt = ref<AssistantTaskReceipt>()
const pausedCourse = ref<Extract<AssistantTaskPlan, { mode: 'course' }>>()
const taskPending = ref(false)
const taskError = ref('')
const taskFallback = ref<AssistantTaskPlan['mode']>()
const taskChoice = ref('')
let taskHandoff: string | undefined
let leftForTask = false
const taskNeedsFields = computed(() => taskPlan.value?.mode === 'course' && missingCourseFields(taskPlan.value.draft).length > 0)
const agentAnswer = computed(() => agentReply.value && resolveAgentReply(agentReply.value, materials.items, new Date(now.value)))
const answer = computed<CampusAnswer>(() => conversation.current?.taskText
  ? { text: conversation.current.taskText, sources: [] }
  : agentAnswer.value ?? localAnswer.value)
const currentPageGuide = computed(() => !agentPending.value && answer.value.product?.route === '/pages/assistant/index')
const continuingGuide = computed(() => !!previousQuestion.value?.productContext && !!productFollowUpKind(submitted.value, previousQuestion.value.productContext))
const lessonLookup = computed(() => nextLessonLookup(submitted.value))
// Ask where to find a source or what to type before starting a task.
const scheduleHelp = computed(() => {
  const topic = localAnswer.value.product?.topicId
  return (topic === 'calendar' || topic === 'timetable') && /哪[里儿]|[从在去点]哪|填什么|怎么填|如何填/.test(submitted.value)
})
const queryingGuide = computed(() => Boolean(localAnswer.value.product) && (continuingGuide.value || !!lessonLookup.value || scheduleHelp.value || !!productTopicFor(submitted.value) || (materials.loaded && !materials.error)))
const localSourceAnswer = computed(() => localAnswer.value.sources.some(source => source.type === 'course-resource' || source.type === 'calendar-event'))
const independentAnswer = computed(() => !!conversation.current?.taskText || !!localAnswer.value.boundary || !!localAnswer.value.academicKind || localSourceAnswer.value || continuingGuide.value || queryingGuide.value || !!agentAnswer.value?.product
  || (useAgent.value && clearlyAsksProductUI(submitted.value) && (agentPending.value || (agentAnswer.value && !agentAnswer.value.sources.length))))
function canAsk(question: string) {
  const q = question.trim()
  return enabled && !!q && !opening.value && !(q === submitted.value && (checking.value || agentPending.value || taskPending.value))
}
const showLocalSources = computed(() => agentReply.value?.mode === 'missing' && !answer.value.sources.length && localAnswer.value.sources.length > 0)
const visibleSources = computed(() => showLocalSources.value ? localAnswer.value.sources : answer.value.sources)
const cloudReadingEnabled = enabled && communityBackend === 'cloud' && import.meta.env?.VITE_CAMPUS_ASSISTANT_MODEL === '1'
const modelRequest = computed(() => cloudReadingEnabled && !useAgent.value && !localOnlyQuestion(submitted.value) && !answer.value.tripContext && !answer.value.serviceContext ? readingRequest(submitted.value, answer.value.sources, materials.items) : undefined)
const reading = ref(false)
const avatarBusy = computed(() => {
  if (checkingSource.value || reading.value || checking.value || (agentPending.value && materials.loading))
    return 'check'
  return agentPending.value || taskPending.value ? 'think' : undefined
})
const answerPose = computed(() => {
  if (taskReceipt.value?.mode === 'course')
    return 'success'
  const lookupFailed = !taskPlan.value && !taskError.value && !independentAnswer.value && materials.error
  return taskFallback.value || lookupFailed ? 'sorry' : 'reply'
})
const readingNote = ref('')
const excerpt = ref<{ question: string, materialId: string, revision: number, text: string }>()
const modelText = computed(() => {
  const request = modelRequest.value
  const result = excerpt.value
  return request && result && request.question === result.question && request.materialId === result.materialId && request.revision === result.revision ? result.text : ''
})
let sequence = 0
let clock: ReturnType<typeof setInterval> | undefined
const examples = [
  { label: '907 候车', detail: '去恩平高铁站', question: '907 去高铁站在哪等？', icon: 'location' },
  { label: '常用工具', detail: '课表和校历入口', question: '常用工具怎么放到首页？', icon: 'calendar-line' },
  { label: '找回收藏', detail: '看收藏过的帖子', question: '怎么找回以前收藏的校园帖子？', icon: 'star' },
  { label: '纠错进度', detail: '在哪看处理结果', question: '怎么查看资料纠错的处理结果？', icon: 'chat' },
]
const earlier = computed(() => materials.loading || materials.error
  ? []
  : conversation.earlier.map(turn => ({
      id: turn.id,
      question: turn.question,
      answer: conversation.resolve(turn, new Date(now.value)),
    })))
async function checkLearningCatalog() {
  const active = sequence
  checking.value = 'course'
  await courseResourceCatalog.refresh()
  if (active === sequence)
    checking.value = false
}
async function load(force = false) {
  try {
    await (force ? materials.refresh() : materials.enterDirectory())
    now.value = Date.now()
  }
  catch {
    // The store exposes a retryable read error.
  }
}
onShow(() => {
  assistantVisible.value = true
  occurrenceNavigationPending = false
  void useMessagesStore().refreshOnForeground()
  prefs.refresh()
  now.value = Date.now()
  const question = prefs.assistantQuestion
  prefs.assistantQuestion = ''
  if (!enabled)
    return
  if (!question && needsLearningCatalog(submitted.value, previousQuestion.value) && !localAnswer.value.boundary && !localAnswer.value.academicKind)
    void checkLearningCatalog()
  if (taskHandoff && leftForTask) {
    taskReceipt.value = takeAssistantTaskReceipt(taskHandoff)
    if (taskReceipt.value && taskPlan.value && conversation.current)
      conversation.rememberTask(conversation.current.id, assistantTaskText(taskPlan.value, taskReceipt.value))
    if (taskReceipt.value?.mode === 'course')
      answerTurn.value = conversation.current?.id
    taskHandoff = undefined
    leftForTask = false
  }
  stopClock()
  clock = setInterval(() => {
    now.value = Date.now()
  }, 60000)
  if (question) {
    // A new prompt from the home widget hasn't opted into this tab's earlier cloud session.
    chooseMode(false)
    return ask(question, false)
  }
  return load()
})
function clearReading() {
  sequence++
  checkingSource.value = false
  answerTurn.value = undefined
  checking.value = false
  reading.value = false
  agentPending.value = false
  taskPending.value = false
  readingNote.value = ''
  excerpt.value = undefined
}
function stopClock() {
  if (clock !== undefined)
    clearInterval(clock)
  clock = undefined
}
function leave() {
  assistantVisible.value = false
  composing.value = false
  leftForTask = !!taskHandoff
  stopClock()
  clearReading()
  opening.value = false
  if (!occurrenceNavigationPending)
    noticeInput.value = undefined
  occurrenceNavigationPending = false
}
onHide(leave)
function dispose() {
  occurrenceNavigationPending = false
  leave()
  resetTask()
}
onUnload(dispose)
onScopeDispose(dispose)
function resetTask() {
  cancelAssistantTask(taskHandoff)
  taskHandoff = undefined
  leftForTask = false
  taskPlan.value = undefined
  pausedCourse.value = undefined
  taskReceipt.value = undefined
  taskError.value = ''
  taskFallback.value = undefined
  taskChoice.value = ''
}
watch(() => account.generation, () => {
  useAgent.value = false
  occurrenceNavigationPending = false
  noticeInput.value = undefined
  if (!taskPlan.value && !pausedCourse.value && !taskPending.value && !taskChoice.value)
    return
  clearReading()
  resetTask()
}, { flush: 'sync' })
watch(() => conversation.current, (turn) => {
  if (turn?.surface === 'full')
    return
  clearReading()
  resetTask()
  productBeforeModeChange.value = undefined
  agentNote.value = ''
  navigationError.value = ''
  if (turn?.surface === 'compact') {
    useAgent.value = false
    noticeInput.value = undefined
  }
}, { flush: 'sync' })
function chooseMode(agent: boolean) {
  if (agent === useAgent.value)
    return
  if (!productBeforeModeChange.value && answer.value.product)
    productBeforeModeChange.value = answer.value.product
  clearReading()
  resetTask()
  useAgent.value = agent
  agentReply.value = undefined
  agentNote.value = ''
}
function openNotice(text = '') {
  occurrenceNavigationPending = false
  // The notice panel is temporary. Cancel in-flight reads, keep the existing turn.
  clearReading()
  navigationError.value = ''
  if (text && text === input.value.trim())
    input.value = ''
  noticeInput.value = text.slice(0, maxCampusNoticeLength + 1)
}
function prepareOccurrenceNavigation(opening: boolean) {
  occurrenceNavigationPending = opening
}
// #ifdef H5
function pasteNotice(event: Event) {
  const text = (event as ClipboardEvent).clipboardData?.getData('text/plain').trim()
  if (!text || text.length <= 140)
    return
  event.preventDefault()
  openNotice(text)
}
watch(questionField, (field, _, cleanup) => {
  const element = field instanceof HTMLElement ? field : field?.$el
  element?.addEventListener('paste', pasteNotice)
  cleanup(() => element?.removeEventListener('paste', pasteNotice))
}, { flush: 'post' })
// #endif
function cancelTaskRequest(question: string) {
  const parts = question.normalize('NFKC').replace(/\s+/gu, '').split(/[,。!?]+/u).filter(Boolean)
  return parts.length > 0 && parts.every(part => /^(?:那我?|我)?(?:还是|就|先)?(?:[这那](?:门课?|个|件事)先?)?(?:取消(?:加课|录入|操作|草稿)?|算了|[不别](?:[往向]课表里?)?(?:[弄加录用看存放填]|打开|录入|保存)(?:[这那]门课?)?了)[吧啦啊]?$/u.test(part))
}

async function ask(question: string, continueConversation = true) {
  const q = question.trim()
  if (!canAsk(q))
    return
  if (q.length > 140) {
    openNotice(q)
    return
  }
  noticeInput.value = undefined
  const priorTask = continueConversation && taskReceipt.value?.mode !== 'course' ? taskPlan.value : undefined
  const unfinished = priorTask?.mode === 'course' ? priorTask : pausedCourse.value
  const priorChoice = taskChoice.value
  const cancel = (priorTask || priorChoice || unfinished) && cancelTaskRequest(q)
  const choosingTask = agentEnabled && useAgent.value && continueConversation && priorChoice
    ? resolveAssistantTaskChoice(priorChoice, q)
    : undefined
  const taskQuestion = choosingTask?.question ?? q
  const taskScope = agentEnabled && useAgent.value ? campusTaskScope(taskQuestion, priorTask?.mode) : undefined
  resetTask()
  const guide = productBeforeModeChange.value || answer.value.product
  const context = continueConversation ? followUpContext(submitted.value, answer.value, guide, agentReply.value?.mode === 'clarify') : undefined
  productBeforeModeChange.value = undefined
  clearReading()
  const active = sequence
  agentNote.value = ''
  navigationError.value = ''
  const turn = conversation.start(q, context, 'full', visibleSources.value)
  now.value = Date.now()
  try {
    if (localAnswer.value.boundary)
      return
    if (cancel) {
      taskError.value = unfinished ? '已取消这次加课，课程没有保存。' : '已取消这次操作。'
      return
    }
    // A room mentioned in an exam question is not a course draft update.
    // Keep the draft separate until the student explicitly resumes it.
    // “加到我的课表” can name the destination of a permitted course entry.
    const kind = localAnswer.value.academicKind
    const addOwnCourse = taskScope?.mode === 'course' && kind === 'timetable' && localAnswer.value.openAcademic
    if ((kind && !addOwnCourse) || lessonLookup.value || scheduleHelp.value) {
      pausedCourse.value = unfinished
      if (useAgent.value)
        agentNote.value = '此问题仅在本机处理。'
      return
    }
    if (choosingTask?.mode === 'clarify' || taskScope?.mode === 'clarify') {
      taskChoice.value = choosingTask?.mode === 'clarify' ? priorChoice : q
      taskError.value = '你想先打开校历，还是先预填本机课程？请告诉我你想先做什么。'
      return
    }
    if (choosingTask && !choosingTask.question) {
      taskError.value = choosingTask.mode === 'calendar'
        ? '你想打开哪天的校历？请把日期和校历一起发来。'
        : '请告诉我想加到本机课表的课程名、星期、节次和教学周。'
      return
    }
    if (taskScope?.mode === 'calendar' || taskScope?.mode === 'course') {
      const taskMode = taskScope.mode
      if (taskMode === 'calendar' && invalidCalendarDate(taskQuestion)) {
        taskError.value = '这个日期不存在，请核对年月日后再告诉我。'
        return
      }
      taskPending.value = true
      const previous = taskScope.usePrevious && priorTask?.mode === taskMode ? priorTask : undefined
      const context = previous?.mode === 'course'
        ? { ...previous, draft: keepConfirmedCourseFields(taskQuestion, previous.draft) }
        : previous
      try {
        const plan = await requestAssistantTask(cloudTransport, taskQuestion, taskMode, context)
        if (active !== sequence)
          return
        taskPlan.value = plan ?? context
        if (!plan)
          taskError.value = '小粤暂时没能整理这一步。可调整说法再试，也可以打开原功能。'
      }
      catch {
        if (active !== sequence)
          return
        taskPlan.value = context
        taskError.value = '暂时无法连接 DeepSeek。可重新发送，也可以打开原功能。'
      }
      if (active === sequence) {
        taskPending.value = false
        if (taskError.value)
          taskFallback.value = taskMode
      }
      return
    }
    if (continuingGuide.value) {
      if (useAgent.value)
        agentNote.value = '已按本机产品手册回答。'
      return
    }
    const explicitInterface = clearlyAsksProductUI(submitted.value)
    const study = needsLearningCatalog(q, context)
    if (study && !explicitInterface) {
      await checkLearningCatalog()
      if (active !== sequence)
        return
    }
    if (localSourceAnswer.value)
      return
    const definiteProduct = productTopicFor(submitted.value)
    const product = !!definiteProduct || (agentEnabled && useAgent.value && !localOnlyQuestion(submitted.value) && explicitInterface)
    if (!product) {
      checking.value = 'materials'
      await load()
      if (active !== sequence)
        return
      checking.value = false
    }
    if (active !== sequence || (!product && !materials.loaded) || !agentEnabled || !useAgent.value || taskScope?.mode === 'local')
      return
    if (localAnswer.value.tripContext) {
      agentNote.value = '已按这条线路的校园资料核对。'
      return
    }
    if (localAnswer.value.campusContext || localAnswer.value.serviceContext)
      return
    if (previousQuestion.value?.sourceIds.length === 1 && localAnswer.value.sources.length === 1
      && localAnswer.value.sources[0]?.type === 'student-affair' && localAnswer.value.sources[0].sourceId === previousQuestion.value.sourceIds[0]
      && (affairFieldFollowUp(q) || isNoticeFactFollowUp(q))) {
      return
    }
    if (study)
      return
    if (localAnswer.value.sources.length === 1 && localAnswer.value.sources[0]?.type === 'student-affair'
      && /截止|报名(?:日期|时间|期限)|(?:什么时候|几号|最迟|还能|还可以).{0,6}报名/.test(q)) {
      return
    }
    if (localAnswer.value.openAcademic || localOnlyQuestion(submitted.value)) {
      agentNote.value = '此问题使用本地查询。'
      return
    }
    agentPending.value = true
    let reply: AgentReply | undefined
    let connectionFailed = false
    try {
      reply = await askCampusAgent(cloudTransport, submitted.value, previousQuestion.value, localAnswer.value.sources.length > 0)
    }
    catch {
      connectionFailed = true
    }
    if (active !== sequence)
      return
    // The server may fall back exactly because a material changed during the call.
    // Recheck the directory before showing either the excerpt or local sources.
    const citesSchool = reply && reply.mode !== 'product' && reply.sources.length > 0
    const needsLocalLookup = !queryingGuide.value && (!reply || reply.mode === 'missing')
    if (!product || citesSchool || needsLocalLookup)
      await load(true)
    if (active === sequence) {
      if (!definiteProduct && !explicitInterface && reply?.mode === 'product' && (materials.error || localAnswer.value.sources.length))
        reply = undefined
      agentPending.value = false
      agentReply.value = reply
      if (!agentAnswer.value) {
        if (queryingGuide.value)
          agentNote.value = connectionFailed ? '云端暂时无法连接，已显示本机产品手册。' : '本次使用本机产品手册。'
        else
          agentNote.value = connectionFailed ? '云端暂时无法连接，已显示本地答复。可以重新发送。' : '本次使用本地校园资料回答。'
      }
    }
  }
  finally {
    if (active === sequence && assistantVisible.value && conversation.current?.id === turn) {
      const taskText = taskError.value || (taskPlan.value && assistantTaskText(taskPlan.value, taskReceipt.value))
      if (taskText)
        conversation.rememberTask(turn, taskText)
      answerTurn.value = turn
    }
  }
}
async function requestReading() {
  const request = modelRequest.value
  if (!request || reading.value)
    return
  const active = ++sequence
  checkingSource.value = false
  reading.value = true
  readingNote.value = ''
  try {
    const text = await readWithModel(cloudTransport, request)
    if (active !== sequence)
      return
    await load(true)
    if (active !== sequence)
      return
    if (text)
      excerpt.value = { ...request, text }
    else
      readingNote.value = '本次没有可补充的原文，可点开下方来源核对。'
  }
  catch {
    if (active === sequence)
      await load(true)
    if (active === sequence)
      readingNote.value = '云端暂时未能回复，仍可查看下方资料。'
  }
  finally {
    if (active === sequence)
      reading.value = false
  }
}
async function open(result: SearchResult) {
  if (opening.value || checkingSource.value)
    return
  const active = sequence
  checkingSource.value = true
  navigationError.value = ''
  try {
    const { url, error } = await recheckAssistantSource(result, () => active === sequence)
    if (active !== sequence)
      return
    now.value = Date.now()
    if (error)
      navigationError.value = error
    if (url)
      navigate(url)
  }
  finally {
    if (active === sequence)
      checkingSource.value = false
  }
}
function navigate(url: string, isTab = false) {
  if (opening.value || url === '/pages/assistant/index')
    return
  opening.value = true
  navigationError.value = ''
  const options = {
    url,
    fail: () => { navigationError.value = '页面未能打开，请重试。' },
    complete: () => { opening.value = false },
  }
  if (isTab)
    uni.switchTab(options)
  else
    uni.navigateTo(options)
}
function openProduct(link: ProductLink) {
  const current = answer.value.product
  if (current?.topicId === link.topicId)
    navigate(current.route === '/pages/search/index' ? '/pages/assistant/query' : current.route, current.isTab)
}
function openAcademic() {
  navigate(answer.value.academicDestination?.route || '/pages/academic/index')
}
function resumeCourse() {
  const plan = pausedCourse.value
  if (!plan || opening.value)
    return
  pausedCourse.value = undefined
  const draft = input.value
  const turn = conversation.start('继续补填课程', undefined, 'full', visibleSources.value)
  input.value = draft
  taskPlan.value = plan
  conversation.rememberTask(turn, assistantTaskText(plan))
  answerTurn.value = turn
}
function openTask() {
  const plan = taskPlan.value
  if (!plan || taskReceipt.value || opening.value || taskNeedsFields.value || taskError.value)
    return
  const id = beginAssistantTask(plan)
  taskHandoff = id
  opening.value = true
  navigationError.value = ''
  uni.navigateTo({
    url: plan.mode === 'calendar'
      ? `/pages/calendar/index?date=${plan.date}&assistantTask=${id}`
      : `/pages/timetable/course-edit?assistantTask=${id}`,
    fail: () => {
      cancelAssistantTask(id)
      if (taskHandoff === id)
        taskHandoff = undefined
      navigationError.value = '页面未能打开，请重试。'
    },
    complete: () => { opening.value = false },
  })
}
function openTaskFallback() {
  navigate(taskFallback.value === 'calendar' ? '/pages/calendar/index' : '/pages/timetable/index?source=legacy')
}
</script>

<template>
  <view class="assistant">
    <template v-if="enabled">
      <view class="top">
        <view v-if="submitted" class="identity">
          <AssistantMark :size="34" :animated="assistantVisible" :busy="avatarBusy" :answer-turn="answerTurn" :answer-pose="answerPose" />
          <text class="role">江粤校园使用助手</text>
        </view>
        <button class="appearance" @click="navigate('/pages/assistant-motion/index')">
          助手动作
        </button>
      </view>
      <scroll-view class="assistant-content" scroll-y :scroll-into-view="noticeInput === undefined ? scrollTarget : ''" @wheel="pauseFollow">
        <CampusNoticePanel v-if="noticeInput !== undefined" :initial-notice="noticeInput" :cloud-enabled="noticeCloudEnabled" @close="noticeInput = undefined" @occurrence-navigation="prepareOccurrenceNavigation" />
        <view v-else class="conversation" @touchstart="pausePendingFollow" @touchmove="pauseFollow">
          <view v-if="agentEnabled" class="modes">
            <button :aria-pressed="!useAgent" :class="{ selected: !useAgent }" @click="chooseMode(false)">
              本地问答
            </button>
            <button :aria-pressed="useAgent" :class="{ selected: useAgent }" @click="chooseMode(true)">
              DeepSeek 助手
            </button>
          </view>
          <text v-if="useAgent" class="meta">使用 DeepSeek 查资料或处理任务时，会发送本轮问题和必要上文。请勿输入密码、学号等个人信息。</text>
          <template v-if="!submitted">
            <view class="welcome">
              <view class="welcome-mark">
                <AssistantMark :size="232" :animated="assistantVisible" :engaged="composing || !!input.trim()" interactive />
              </view>
              <text class="heading">今天想问什么？</text>
              <text class="role">找路线、看校园资料，或问小程序怎么用。</text>
            </view>
            <view class="examples" aria-label="常用提问">
              <button v-for="example in examples" :key="example.question" class="example" :aria-label="example.question" @click="ask(example.question)">
                <WdIcon class="example-icon" :name="example.icon" size="20px" />
                <view class="example-copy">
                  <text>{{ example.label }}</text>
                  <text class="example-detail">{{ example.detail }}</text>
                </view>
              </button>
            </view>
          </template>
          <view v-for="turn in earlier" :key="turn.id" class="answer">
            <text class="question">{{ turn.question }}</text>
            <text v-if="turn.answer.text" class="body">{{ turn.answer.text }}</text>
            <button v-for="source in turn.answer.sources" :key="source.id" class="source" :disabled="opening || checkingSource || (checking === 'course' && source.type === 'course-resource')" @click="open(source)">
              <text class="source-title">{{ shortSourceTitle(source, turn.answer.sources) }} ›</text>
            </button>
          </view>
          <view v-if="submitted" :id="turnAnchor" class="current-turn">
            <view v-if="taskPending || taskPlan || taskError" class="answer">
              <text class="question">{{ submitted }}</text>
              <text v-if="taskPending" class="meta" role="status">DeepSeek 正在核对这一步…</text>
              <template v-else-if="taskError">
                <text class="body" role="status">{{ taskError }}</text>
                <button v-if="taskFallback" class="appearance" @click="openTaskFallback">
                  {{ taskFallback === 'calendar' ? '打开校历' : '打开本机课表' }}
                </button>
              </template>
              <template v-else-if="taskPlan">
                <text class="body" role="status">{{ assistantTaskText(taskPlan, taskReceipt) }}</text>
                <button v-if="!taskReceipt && !taskNeedsFields" class="appearance task-action" :disabled="opening" @click="openTask">
                  {{ taskPlan.mode === 'calendar' ? '打开指定日期的校历' : '核对并编辑课程' }}
                </button>
                <button v-if="taskReceipt?.mode === 'course'" class="appearance" @click="navigate('/pages/timetable/index?source=legacy')">
                  打开本机课表
                </button>
              </template>
            </view>
            <CampusState v-else-if="checking === 'course'" title="正在核对学习资源" tone="loading" />
            <CampusState v-else-if="!independentAnswer && materials.loading" title="正在核对校园资料" tone="loading" />
            <CampusState v-else-if="!independentAnswer && materials.error" title="资料暂时无法核对" :description="materials.error" tone="error">
              <button class="ny-button-secondary" @click="load(true)">
                重新读取
              </button>
            </CampusState>
            <view v-else-if="submitted && (materials.loaded || independentAnswer)" class="answer">
              <text class="question">{{ submitted }}</text>
              <text v-if="agentPending" class="meta">DeepSeek 正在整理答复…</text>
              <text v-else-if="agentAnswer" class="meta">DeepSeek 助手</text>
              <text v-else-if="agentNote" class="meta">{{ agentNote }}</text>
              <text v-if="!agentPending" :key="turnAnchor" class="body" :class="{ 'ny-enter': answerTurn === conversation.current?.id && !reducedMotion }">{{ answer.text }}</text>
              <button v-if="!agentPending && answer.product && !currentPageGuide" class="source product-source" @click="openProduct(answer.product)">
                <text class="source-title">{{ answer.product.title }}</text>
                <text class="meta">{{ answer.product.source }} · {{ answer.product.version }} · 打开对应功能 ›</text>
              </button>
              <view v-else-if="!agentPending && answer.product" class="source product-source">
                <text class="source-title">{{ answer.product.title }}</text>
                <text class="meta">{{ answer.product.source }} · {{ answer.product.version }}</text>
                <button class="appearance" @click="navigate('/pages/assistant/query')">
                  去校园查询 ›
                </button>
              </view>
              <button v-if="answer.openAcademic" class="appearance" @click="openAcademic">
                {{ answer.academicDestination?.label || '查看学业服务状态' }}
              </button>
              <button v-if="pausedCourse" class="appearance" :disabled="opening" @click="resumeCourse">
                继续补填课程
              </button>
              <template v-if="modelRequest">
                <button v-if="!modelText" class="appearance" :disabled="reading" @click="requestReading">
                  {{ reading ? '正在查找原文…' : '将此问题交给云端 AI 找原文' }}
                </button>
                <text v-if="modelText" class="body">AI 选取的原文：{{ modelText }}</text>
                <text v-else-if="readingNote" class="meta">{{ readingNote }}</text>
              </template>
              <text v-if="showLocalSources" class="meta">本地查询找到的资料</text>
              <button v-for="source in visibleSources" :key="source.id" class="source" :disabled="opening || checkingSource" @click="open(source)">
                <text class="source-title">{{ source.title }} ›</text>
                <text class="meta">{{ [source.badge, ...source.metadata].filter(Boolean).join(' · ') }}</text>
              </button>
            </view>
            <text v-if="visibleSources.length" class="note">可点开资料名核对原文。</text>
            <text v-if="navigationError" class="note" role="status">{{ navigationError }}</text>
          </view>
        </view>
      </scroll-view>
      <view v-if="noticeInput === undefined" class="composer">
        <view ref="questionField" class="field">
          <input :key="fieldKey" v-model="input" aria-label="向小粤提问" placeholder="问小粤，或接着追问" confirm-type="send" :cursor-spacing="16" :maxlength="maxCampusNoticeLength + 1" @focus="composing = true" @blur="composing = false" @confirm="ask($event.detail.value)">
          <button class="ask" :disabled="!canAsk(input)" @click="ask(input)">
            <text class="send-label">发送</text>
          </button>
        </view>
        <view class="composer-links">
          <button class="appearance notice-entry" @click="openNotice()">
            整理通知
          </button>
          <button v-if="!currentPageGuide" class="appearance search" @click="navigate('/pages/assistant/query')">
            去校园查询 ›
          </button>
        </view>
      </view>
    </template>
    <template v-else>
      <CampusState title="小粤暂未开放" description="可到校园查询查找已发布的服务、办事与周边资料。" />
      <button class="appearance search" @click="navigate('/pages/assistant/query')">
        去校园查询 ›
      </button>
    </template>
  </view>
</template>

<style scoped>
.assistant { display: flex; flex-direction: column; height: calc(100vh - var(--ny-dock) - env(safe-area-inset-bottom)); box-sizing: border-box; overflow: hidden; color: var(--ny-ink); }
/* #ifdef H5 */
.assistant { height: calc(100dvh - var(--window-top, 0px) - var(--window-bottom, 0px)); }
/* #endif */
.top, .identity, .field { display: flex; align-items: center; gap: 12rpx; }
.top { flex: none; justify-content: flex-end; padding: 6px var(--ny-page-gutter) 2px; }
.identity { flex: 1; }
.heading { display: block; margin-top: 10px; font-size: 25px; font-weight: 750; line-height: 1.25; }
.role { display: block; margin-top: 4px; font-size: 13px; color: var(--ny-ink-secondary); }
.assistant-content { flex: 1; min-height: 0; height: 0; }
.conversation { padding: 0 var(--ny-page-gutter) 16px; }
.welcome { padding: 10px 0 20px; display: flex; flex-direction: column; align-items: center; text-align: center; }
.welcome-mark { position: relative; left: calc(round(nearest, 50vw, 1px) - 50vw); display: grid; place-items: center; }
.appearance, .ask, .example, .source { margin: 0; font-size: 14px; line-height: 1.45; }
.appearance { display: flex; align-items: center; justify-content: center; padding: 6px 10px; min-height: 44px; background: var(--ny-surface); color: var(--ny-purple); }
.appearance::after, .ask::after, .example::after, .source::after { border: 0; }
.top .appearance { margin-left: auto; border: 1rpx solid var(--ny-line); border-radius: 22px; padding-inline: 15px; }
.composer { flex: none; padding: 8px 12px 0; border-top: 1rpx solid var(--ny-line); background: var(--ny-surface); }
.composer-links { display: flex; justify-content: space-between; }
.composer-links .appearance { margin: 0; }
.field { padding: 5px; background: var(--ny-paper); border: 1px solid var(--ny-line); border-radius: 18px; }
.field input { flex: 1; min-width: 0; height: 44px; padding: 0 6px; font-size: 16px; }
.field:focus-within { border-color: var(--ny-purple); }
.field, .ask { transition: background-color var(--ny-motion-fast), color var(--ny-motion-fast), border-color var(--ny-motion-fast); }
.ask { display: flex; flex: none; align-items: center; justify-content: center; min-width: 60px; height: 44px; padding: 0 8px; border-radius: 14px; background: var(--ny-brand-purple); color: var(--ny-on-brand); text-align: center; }
.send-label { display: block; line-height: 1.2; }
.ask[disabled] { opacity: 1; background: var(--ny-surface-tint); color: var(--ny-ink-secondary); }
.examples { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.example { display: flex; align-items: center; gap: 10px; min-height: 68px; text-align: left; padding: 10px 12px; border: 1rpx solid var(--ny-line); border-radius: 15px; background: var(--ny-surface); color: var(--ny-ink); font-weight: 680; }
.example-icon { flex: none; color: var(--ny-purple); }
.example-copy { min-width: 0; }
.example-detail { display: block; margin-top: 3px; color: var(--ny-ink-secondary); font-size: 12px; font-weight: 400; }
.note, .body, .question, .meta, .source-title { display: block; }
.note { margin-top: 14rpx; }
.note, .meta { font-size: 13px; color: var(--ny-ink-secondary); line-height: 1.6; }
.answer { display: flex; flex-direction: column; margin-top: 16rpx; }
.question { align-self: flex-end; max-width: 92%; padding: 8rpx 15rpx; border-radius: 20rpx 20rpx 6rpx 20rpx; background: var(--ny-surface-tint); font-weight: 620; font-size: 29rpx; overflow-wrap: anywhere; }
.body { margin: 12px 0; font-size: 16px; line-height: 1.65; white-space: pre-line; }
.source { width: 100%; text-align: left; background: var(--ny-surface); color: var(--ny-purple); padding: 12px; border: 1rpx solid var(--ny-line); margin-top: 6px; overflow-wrap: anywhere; }
.search { width: max-content; }
.modes { display: flex; gap: 8rpx; margin: 5rpx 0 12rpx; }
.modes button { min-height: 44px; margin: 0; padding: 10rpx 18rpx; font-size: 26rpx; color: var(--ny-ink-secondary); background: var(--ny-surface); }
.modes .selected { background: var(--ny-surface-tint); color: var(--ny-purple); font-weight: 650; }
@media (max-width: 350px) {
  .welcome { padding: 2px 0 14px; }
  .examples { gap: 7px; }
  .example { padding: 8px; gap: 6px; min-height: 60px; }
  .welcome-mark :deep(.mark) { max-width: 196px; max-height: 196px; }
  .heading { font-size: 23px; }
}
/* Reserve room for the composer and keep each image box an even number of pixels. */
@media (max-height: 690px), (min-width: 351px) and (max-height: 760px) {
  .welcome { --mark-limit: 196px; padding: 0 0 12px; }
  .welcome-mark :deep(.mark) { max-width: var(--mark-limit); max-height: var(--mark-limit); }
  .heading { margin-top: 2px; font-size: 22px; }
  .example { min-height: 60px; padding: 8px; }
}
@media (max-height: 680px) {
  .welcome { --mark-limit: 128px; }
}
@media (max-height: 610px) {
  .welcome { --mark-limit: 96px; flex-direction: row; justify-content: center; gap: 10px; padding-bottom: 8px; }
  .welcome-mark { left: 0; }
  .heading { margin: 0; font-size: 20px; }
  .welcome .role { display: none; }
}
@media (max-height: 520px) {
  .welcome { --mark-limit: 48px; padding-bottom: 2px; }
  .examples { gap: 6px; }
  .example { min-height: 44px; }
  .example-detail { display: none; }
}
@media (max-height: 430px) {
  .examples { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .example { justify-content: center; padding: 4px 0; font-size: 13px; text-align: center; }
  .example-icon { display: none; }
}
@media (max-height: 380px) {
  .top { padding: 0 var(--ny-page-gutter); }
  .welcome { --mark-limit: 44px; padding-bottom: 0; }
  .composer { padding-top: 0; }
}
</style>
