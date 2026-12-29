import type { SearchResult } from '../../types/search'
import type { AgentReply } from './agent'
import type { CampusAnswer } from './answers'
import type { ProductContext } from './product-guide'
import type { PreviousQuestion } from './turns'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { ACADEMIC_CALENDAR_EVENTS } from '../../data/calendar'
import { courseResourceCatalog, liveCourseResourceLinks } from '../../repositories/course-resources'
import { useAcademicSession } from '../../stores/academic-preview-session'
import { useCampusAccount } from '../../stores/campus-account'
import { useMaterialsStore } from '../../stores/materials'
import { createCampusSearch, searchResultDestination } from '../../utils/search'
import { academicDestination } from './academic-guidance'
import { resolveAgentReply } from './agent'
import { taskStep } from './product-navigation'
import { createCampusTurnAnswerer } from './turns'

interface ConversationTurn {
  id: number
  question: string
  context?: PreviousQuestion
  surface: 'full' | 'compact'
  reply?: AgentReply
  shownSources?: { id: string, revision?: number }[]
  taskText?: string
}

export function shortSourceTitle(source: SearchResult, choices: SearchResult[]) {
  const peers = choices.filter(item => item.id !== source.id && item.title === source.title)
  const hint = peers.length && source.metadata.find(value => peers.every(item => !item.metadata.includes(value)))
  return hint ? `${source.title} · ${hint}` : source.title
}

export function followUpContext(question: string, answer: CampusAnswer, guide?: ProductContext, clarified = false): PreviousQuestion | undefined {
  if (answer.academicKind)
    return { question: '', sourceIds: [], academicKind: answer.academicKind }
  const product = guide ?? answer.product
  if (product) {
    const productContext: ProductContext = { topicId: product.topicId, revision: product.revision, lastFollowUp: product.lastFollowUp }
    // Lost posts and tasks share one handbook article.
    if (product.topicId === 'community-help' && /任务|跑腿|接单|协助/.test(question))
      productContext.taskThread = taskStep(question) === 'accept' ? 'invited' : 'task'
    return { question, sourceIds: [], productContext }
  }
  const source = answer.sources.length === 1 && answer.sources[0]
  if (source && source.type === 'calendar-event') {
    const event = ACADEMIC_CALENDAR_EVENTS.find(item => !item.isDemo && item.id === source.sourceId)
    const day = event && (source.calendarDate || (!event.endDate || event.endDate === event.startDate ? event.startDate : undefined))
    if (day && event && day >= event.startDate && day <= (event.endDate || event.startDate))
      return { question, sourceIds: [source.sourceId], calendarDay: day }
  }
  if (answer.sources.length || answer.serviceContext || answer.campusContext || clarified)
    return { question, sourceIds: answer.sources.map(source => source.sourceId), resourceId: answer.sources.length === 1 ? answer.sources[0]?.resourceId : undefined, tripContext: answer.tripContext, campusContext: answer.campusContext, serviceContext: answer.serviceContext }
}

export const useAssistantConversation = defineStore('assistant-conversation', () => {
  const account = useCampusAccount()
  const materials = useMaterialsStore()
  const academic = useAcademicSession()
  const draft = ref('')
  const current = shallowRef<ConversationTurn>()
  const earlier = shallowRef<ConversationTurn[]>([])
  const agentReply = shallowRef<AgentReply>()
  const revisions = computed(() => new Map(materials.items.map(item => [item.id, item.revision])))
  const revisionOf = (source: SearchResult) => source.type === 'course-resource' || source.type === 'calendar-event' ? undefined : revisions.value.get(source.sourceId)
  const answerer = computed(() => createCampusTurnAnswerer(materials.items, kind => academicDestination(kind, academic, account), courseResourceCatalog.groups, liveCourseResourceLinks, courseResourceCatalog.status === 'unavailable'))
  let count = 0

  function start(question: string, context: PreviousQuestion | undefined, surface: ConversationTurn['surface'], displayed: SearchResult[]) {
    if (current.value) {
      const shownSources = displayed.map(source => ({ id: source.id, revision: revisionOf(source) }))
      earlier.value = [...earlier.value.slice(-5), { ...current.value, reply: agentReply.value, shownSources }]
    }
    agentReply.value = undefined
    draft.value = ''
    current.value = { id: ++count, question, context, surface }
    return count
  }

  // A task is a transcript, never a reusable command. Keep only its displayed
  // text in this account's short-lived history. School sources stay live.
  function rememberTask(turnId: number, text: string) {
    if (current.value?.id === turnId && current.value.surface === 'full' && text)
      current.value = { ...current.value, taskText: text }
  }

  function resolve(turn: ConversationTurn | undefined, now: Date, reply = turn?.reply): CampusAnswer {
    if (turn?.taskText)
      return { text: turn.taskText, sources: [] }
    const answer = (reply && resolveAgentReply(reply, materials.items, now))
      || answerer.value(turn?.question ?? '', now, turn?.context)
    // Recheck old citations against live data. A new match must never replace
    // a withdrawn card or lend its text to an earlier turn.
    const shown = turn?.shownSources
    if (!shown)
      return answer
    const sources = answer.sources.filter(source => shown.some(entry => entry.id === source.id && entry.revision === revisionOf(source)))
    if (sources.length !== shown.length || sources.length !== answer.sources.length)
      return { text: '资料有更新，请重新提问确认。', sources }
    return answer
  }

  function reset() {
    draft.value = ''
    agentReply.value = undefined
    current.value = undefined
    earlier.value = []
  }

  watch(() => account.generation, reset, { flush: 'sync' })
  return { draft, current, earlier, agentReply, answerer, start, rememberTask, resolve, reset }
})

export async function recheckAssistantSource(result: SearchResult, stillCurrent: () => boolean): Promise<{ url?: string, error?: string }> {
  const target = searchResultDestination(result)
  if (!target)
    return {}
  if (result.type === 'course-resource' || result.type === 'calendar-event')
    return { url: target.url }
  const failed = '暂时无法核对原资料，请重新查询后再试。'
  try {
    const detail = await useMaterialsStore().detail(result.sourceId)
    if (!stillCurrent())
      return {}
    if (detail.state !== 'published') {
      return {
        error: {
          'withdrawn': '这条资料已撤回。',
          'expired': '这条资料的有效期已结束。',
          'not-yet-effective': '这条资料尚未生效。',
          'not-found': '这条原资料已找不到。',
        }[detail.state],
      }
    }
    if (detail.material.id !== result.sourceId)
      return { error: failed }
    const [source] = createCampusSearch([detail.material])('', new Date())
    return { url: source && searchResultDestination(source)?.url }
  }
  catch {
    return stillCurrent() ? { error: failed } : {}
  }
}
