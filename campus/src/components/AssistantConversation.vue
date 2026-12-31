<script setup lang="ts">
import type { SearchResult } from '../types/search'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { followUpContext, recheckAssistantSource, shortSourceTitle, useAssistantConversation } from '../pages/assistant/conversation'
import { needsLearningCatalog } from '../pages/assistant/learning-resources'
import { clearlyAsksProductUI, productFollowUpKind, productTopicFor } from '../pages/assistant/product-guide'
import { courseResourceCatalog } from '../repositories/course-resources'
import { useMaterialsStore } from '../stores/materials'
import { reducedMotion } from '../utils/motion'
import AssistantMark from './AssistantMark.vue'

const props = defineProps<{ compact?: boolean, active?: boolean }>()
const emit = defineEmits<{ close: [], expand: [] }>()
const conversation = useAssistantConversation()
const materials = useMaterialsStore()
const checking = ref(false)
const sendDisabled = computed(() => checking.value || !conversation.draft.trim())
const opening = ref(false)
const checkingSource = ref(false)
const answerTurn = ref<number>()
const navigationError = ref('')
const now = ref(Date.now())
const clock = setInterval(() => {
  now.value = Date.now()
}, 60000)
let disposed = false
let exposure = 0
let lastSubmission: { question: string, at: number } | undefined

const examples = ['907 去高铁站在哪等？', '常用工具怎么放到首页？']
const recent = computed(() => conversation.earlier.slice(-2))
const anchor = computed(() => conversation.current ? `compact-turn-${conversation.current.id}` : '')
const answer = computed(() => {
  const reply = conversation.agentReply
  const publishedReply = reply && reply.mode !== 'product' && reply.sources.length ? reply : undefined
  return conversation.resolve(conversation.current, new Date(now.value), publishedReply)
})
const answerPose = computed(() => materials.error && !answer.value.boundary && !answer.value.sources.length && !answer.value.product && !answer.value.academicKind
  ? 'sorry'
  : 'reply')

watch(() => conversation.current?.id, () => {
  exposure++
  navigationError.value = ''
  checking.value = false
  checkingSource.value = false
}, { flush: 'sync' })
watch(() => props.active, () => {
  exposure++
  checkingSource.value = false
}, { flush: 'sync' })

function currentTurn(id: number | undefined) {
  return !disposed && conversation.current?.id === id
}

async function ask(value: string) {
  const question = value.trim()
  const at = Date.now()
  if (!question || checking.value || opening.value || checkingSource.value
    || (lastSubmission?.question === question && at - lastSubmission.at < 450)) {
    return
  }
  lastSubmission = { question, at }
  now.value = at
  const previous = conversation.current
  const context = previous && followUpContext(previous.question, answer.value)
  const id = conversation.start(question, context, 'compact', answer.value.sources)
  const generation = exposure
  if (answer.value.boundary || answer.value.academicKind || productTopicFor(question)
    || (context?.productContext && productFollowUpKind(question, context.productContext))) {
    answerTurn.value = id
    return
  }

  checking.value = true
  try {
    if (needsLearningCatalog(question, context) && !clearlyAsksProductUI(question))
      await courseResourceCatalog.refresh()
    else
      await materials.enterDirectory()
  }
  catch {
    // The directory exposes a retryable read error.
  }
  finally {
    if (currentTurn(id)) {
      now.value = Date.now()
      checking.value = false
      if (exposure === generation && props.active !== false)
        answerTurn.value = id
    }
  }
}

function navigate(url: string, isTab = false) {
  if (opening.value || disposed || props.active === false)
    return
  // The compact panel already covers Home. Switching to the same tab leaves it open.
  if (props.compact && url === '/pages/index') {
    emit('close')
    return
  }
  if (url === '/pages/assistant/index') {
    emit('expand')
    return
  }
  opening.value = true
  navigationError.value = ''
  const options = {
    url: url === '/pages/search/index' ? '/pages/assistant/query' : url,
    fail: () => { navigationError.value = '页面未能打开，请重试。' },
    complete: () => { opening.value = false },
  }
  if (isTab)
    uni.switchTab(options)
  else
    uni.navigateTo(options)
}

async function openSource(source: SearchResult) {
  if (checkingSource.value || opening.value || props.active === false)
    return
  const turn = conversation.current?.id
  const generation = ++exposure
  const stillCurrent = () => currentTurn(turn) && exposure === generation && props.active !== false
  navigationError.value = ''
  checkingSource.value = true
  try {
    const target = await recheckAssistantSource(source, stillCurrent)
    if (!stillCurrent())
      return
    if (target.url)
      navigate(target.url)
    else
      navigationError.value = target.error || '原资料暂时无法打开，请重新查询。'
  }
  finally {
    if (exposure === generation)
      checkingSource.value = false
  }
}

onScopeDispose(() => {
  disposed = true
  clearInterval(clock)
})
</script>

<template>
  <view class="compact-assistant" :class="{ 'compact-assistant--compact': compact }">
    <view class="compact-header">
      <AssistantMark :size="28" :animated="active !== false" :busy="checkingSource || checking ? 'check' : undefined" :answer-turn="answerTurn" :answer-pose="answerPose" />
      <text class="compact-title">小粤</text>
      <button class="compact-control" @click="emit('expand')">
        展开对话
      </button>
      <button class="compact-control" @click="emit('close')">
        收起
      </button>
    </view>

    <scroll-view class="compact-scroll" scroll-y :scroll-into-view="anchor">
      <view v-if="!conversation.current" class="compact-welcome">
        <text class="compact-welcome-title">想了解什么？</text>
        <button v-for="example in examples" :key="example" class="compact-source" @click="ask(example)">
          {{ example }}
        </button>
      </view>
      <view v-else class="compact-thread" role="log" aria-live="polite">
        <text v-for="turn in recent" :key="turn.id" class="compact-earlier">
          {{ turn.question }}
        </text>
        <view :id="anchor" class="compact-turn">
          <text class="compact-question">{{ conversation.current.question }}</text>
          <text v-if="checking" class="compact-answer ny-await">正在查询…</text>
          <template v-else>
            <text :key="conversation.current.id" class="compact-answer" :class="{ 'ny-enter': answerTurn === conversation.current.id && !reducedMotion }">{{ answer.text }}</text>
            <view v-if="answer.sources.length" class="compact-sources">
              <text class="compact-label">原资料</text>
              <button v-for="source in answer.sources" :key="source.id" class="compact-source" @click="openSource(source)">
                {{ shortSourceTitle(source, answer.sources) }}
              </button>
            </view>
            <button v-if="answer.product" class="compact-source" @click="navigate(answer.product.route, answer.product.isTab)">
              {{ answer.product.title }}
            </button>
            <button v-if="answer.openAcademic" class="compact-source" @click="navigate(answer.academicDestination?.route || '/pages/academic/index')">
              {{ answer.academicDestination?.label || '查看学业服务状态' }}
            </button>
            <text v-if="materials.error && !answer.boundary && !answer.sources.length && !answer.product && !answer.academicKind" class="compact-error">
              {{ materials.error }}
            </text>
          </template>
        </view>
      </view>
    </scroll-view>

    <text v-if="navigationError" class="compact-error" role="status">{{ navigationError }}</text>
    <view class="compact-composer">
      <input v-model="conversation.draft" class="compact-input" placeholder="想问小粤什么？" aria-label="向小粤提问" confirm-type="send" :maxlength="140" @confirm="ask($event.detail.value)">
      <button class="compact-send" :class="{ muted: sendDisabled }" :disabled="sendDisabled" @click="ask(conversation.draft)">
        发送
      </button>
    </view>
  </view>
</template>

<style scoped>
.compact-assistant { box-sizing: border-box; display: flex; flex-direction: column; height: 100%; min-height: 0; padding: 16rpx 24rpx 20rpx; color: var(--ny-ink); }
.compact-assistant--compact { padding-inline: 18rpx; }
.compact-header { display: flex; flex: none; align-items: center; gap: 10rpx; }
.compact-title { flex: 1; min-width: 0; font-size: 31rpx; font-weight: 650; }
.compact-scroll { box-sizing: border-box; flex: 1; width: 100%; height: 0; min-height: 0; }
.compact-welcome, .compact-thread, .compact-turn, .compact-sources { display: flex; flex-direction: column; gap: 12rpx; }
.compact-welcome, .compact-thread { padding: 12rpx 0 16rpx; }
.compact-welcome-title, .compact-question { font-size: 28rpx; font-weight: 600; line-height: 1.5; }
.compact-question { align-self: flex-end; max-width: 90%; padding: 10rpx 14rpx; border-radius: 14rpx; background: var(--ny-surface-tint); overflow-wrap: anywhere; }
.compact-earlier, .compact-label { color: var(--ny-ink-secondary); font-size: 24rpx; line-height: 1.4; }
.compact-earlier { align-self: flex-end; max-width: 90%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.compact-answer { font-size: 27rpx; line-height: 1.55; white-space: pre-line; overflow-wrap: anywhere; }
.compact-control, .compact-source, .compact-send { display: flex; align-items: center; justify-content: center; margin: 0; min-height: 44px; padding: 0 6px; font-size: 13px; line-height: 1.4; }
.compact-control::after, .compact-source::after, .compact-send::after { border: 0; }
.compact-control { background: transparent; color: var(--ny-ink-secondary); }
.compact-source { box-sizing: border-box; width: 100%; justify-content: flex-start; padding: 8rpx 14rpx; border: 1rpx solid var(--ny-line); border-radius: 12rpx; background: transparent; color: var(--ny-purple); text-align: left; overflow-wrap: anywhere; }
.compact-error { display: block; padding: 4rpx 0; color: var(--ny-ink-secondary); font-size: 23rpx; line-height: 1.4; }
.compact-composer { display: flex; flex: none; align-items: stretch; gap: 10rpx; padding-top: 12rpx; border-top: 1rpx solid var(--ny-line); }
.compact-input { box-sizing: border-box; flex: 1; width: 0; height: 44px; min-width: 0; padding: 0 14rpx; border: 1rpx solid var(--ny-line); border-radius: 12rpx; color: var(--ny-ink); font-size: 27rpx; }
.compact-send { flex: none; min-width: 54px; border-radius: 12rpx; background: var(--ny-brand-purple); color: var(--ny-on-brand); }
.compact-send.muted { background: var(--ny-surface-tint); color: var(--ny-ink-secondary); }
</style>
