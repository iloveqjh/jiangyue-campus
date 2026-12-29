import type { CloudTransport } from '../../repositories/community/runtime'
import type { CampusMaterial } from '../../types/materials'
import type { CampusAnswer } from './answers'
import type { PreviousQuestion } from './turns'
import { campusBoundaryReply, campusInquiry, hasAppOperation, newCampusSubject } from '../../../cloudfunctions/communityApi/lib/campus-request-scope.mjs'
import { asksForOthersCourses, credentialQuestion, keepsAccountOrInboxLocal, requestedAppDeliveryChannel } from '../../../cloudfunctions/communityApi/lib/campus-sections.mjs'
import { spokenScoreAudience } from '../../../cloudfunctions/communityApi/lib/spoken-score.mjs'
import { createCampusSearch } from '../../utils/search'
import { affairTimeStatus } from '../../utils/student-affairs'
import { examAudience } from './academic-guidance'
import { asksNewTransit, ownLesson, peerLesson } from './answers'
import { numberedLines } from './boarding'
import { asksLiveArrival } from './evidence'
import { citedProductAnswer, clearlyAsksProductUI, localProductTopicFor, mayConsultProductGuide, nextLessonLookup, productFollowUpKind, productTopicFor, suggestedProductTopicFor, unrelatedToLocalGuide } from './product-guide'
import { asksToChangeOthersLostPost } from './product-navigation'
import { academicFollowUpAudience } from './turns'

interface MaterialReply {
  mode: 'answer' | 'clarify' | 'missing'
  text: string
  sources: { materialId: string, revision: number }[]
}

interface ProductReply {
  mode: 'product'
  topicId: string
  revision: number
}

export type AgentReply = MaterialReply | ProductReply

export function privateCampusQuestion(question: string): boolean {
  if (campusBoundaryReply(question))
    return true
  const q = question.normalize('NFKC').replace(/[\s-]/g, '')
  return /成绩|分数|绩点|课表|排课|学籍|学号|考试安排|考场|座位号|准考证|身份证|手机|电话|联系|微信|邮箱|住址|1[3-9]\d{9}|\d{17}[\dx]|[\w.+]+@[\w.]+\.[a-z]{2,}/i.test(q)
    || keepsAccountOrInboxLocal(question) || asksForOthersCourses(question) || peerLesson.test(q) || ownLesson.test(q) || !!nextLessonLookup(q) || !!spokenScoreAudience(q) || !!examAudience(q) || !!credentialQuestion(q) || !!requestedAppDeliveryChannel(q)
}

export function localOnlyQuestion(question: string): boolean {
  if (privateCampusQuestion(question))
    return true
  const q = question.normalize('NFKC').replace(/[\s-]/g, '')
  return asksToChangeOthersLostPost(q) || asksLiveArrival(q) || asksNewTransit(q) || numberedLines(q).length > 0
}

export async function askCampusAgent(transport: CloudTransport, question: string, previous?: PreviousQuestion, hasSchoolSource = false): Promise<AgentReply | undefined> {
  if (localOnlyQuestion(question) || (previous?.academicKind && academicFollowUpAudience(question)) || (previous?.productContext && productFollowUpKind(question, previous.productContext)))
    return
  // A previous guide reference is local UI context. A fresh campus task has no school citation from it.
  const schoolPrevious = previous?.productContext || previous?.academicKind || newCampusSubject(question) ? undefined : previous
  const productTopic = productTopicFor(question)
  if (!hasSchoolSource && !productTopic && (localProductTopicFor(question) || unrelatedToLocalGuide(question)))
    return
  const canExploreGuide = !hasSchoolSource && !schoolPrevious && (mayConsultProductGuide(question) || (hasAppOperation(question) && !!suggestedProductTopicFor(question)))
  const productQuestion = !!productTopic || clearlyAsksProductUI(question) || canExploreGuide
  const context = schoolPrevious && !productQuestion && !localOnlyQuestion(schoolPrevious.question) && !productTopicFor(schoolPrevious.question) && !clearlyAsksProductUI(schoolPrevious.question) ? schoolPrevious : undefined
  // With no local match, require an identifiable school or app purpose
  // before sending even the question. The server checks its own sources.
  if (!hasSchoolSource && !productQuestion && !campusInquiry(question, [], !!context))
    return
  const result = await transport('askCampusAgent', { question, ...(context ? { previous: { question: context.question, sourceIds: context.sourceIds } } : {}) }) as {
    ok?: boolean
    data?: AgentReply | { mode: 'lookup' }
  }
  const reply = result?.data
  if (!result?.ok || !reply || reply.mode === 'lookup')
    return
  if (reply.mode === 'product') {
    if (Object.keys(reply).length !== 3 || !productQuestion || (productTopic && productTopic.id !== reply.topicId) || !citedProductAnswer(reply.topicId, reply.revision))
      return
    return { mode: 'product', topicId: reply.topicId, revision: reply.revision }
  }
  if (!['answer', 'clarify', 'missing'].includes(reply.mode))
    return
  if (typeof reply.text !== 'string' || !reply.text.trim())
    return
  const sources = reply.sources ?? []
  if (!Array.isArray(sources) || sources.length > 4 || (reply.mode === 'answer' && !sources.length)
    || sources.some(s => !s || typeof s.materialId !== 'string' || !Number.isSafeInteger(s.revision) || s.revision < 1)) {
    return
  }
  return { ...reply, sources }
}

export function resolveAgentReply(reply: AgentReply, items: CampusMaterial[], now: Date): CampusAnswer | undefined {
  if (reply.mode === 'product')
    return citedProductAnswer(reply.topicId, reply.revision)
  const listed = createCampusSearch(items)('', now)
  const sources = []
  for (const citation of reply.sources) {
    const item = items.find(row => row.id === citation.materialId && row.state === 'published' && row.revision === citation.revision)
    if (item?.kind === 'affair' && (item.content.verificationStatus !== 'verified' || !['open', 'long-term'].includes(affairTimeStatus(item.content, now))))
      return
    const source = item && listed.find(s => s.sourceId === item.id)
    if (!source)
      return
    sources.push(source)
  }
  return { text: reply.text, sources }
}
