import type { CourseResourceGroup } from '../../types/course-resources'
import type { CampusMaterial } from '../../types/materials'
import type { AcademicAccess, AcademicKind } from './academic-guidance'
import type { CampusAnswer } from './answers'
import type { TripContext } from './boarding'
import type { CampusContext } from './campus-scope'
import type { ProductContext } from './product-guide'
import type { ServiceContext } from './service-capability'
import { campusBoundaryReply } from '../../../cloudfunctions/communityApi/lib/campus-request-scope.mjs'
import { academicGuidance } from './academic-guidance'
import { createCampusAnswerer } from './answers'
import { localCampusChoice } from './campus-scope'
import { productFollowUpAnswer, productFollowUpKind } from './product-guide'
import { deskFollowup, servicePurpose } from './service-capability'
import { followupClock } from './service-hours'

export interface PreviousQuestion { question: string, sourceIds: string[], resourceId?: string, tripContext?: TripContext, campusContext?: CampusContext, serviceContext?: ServiceContext, productContext?: ProductContext, academicKind?: AcademicKind }

// Only an explicit change of person can reuse the category of a private question.
function academicClauseAudience(part: string): 'self' | 'other' | 'clarify' | undefined {
  const q = part.replace(/^(?:那么?|要是|如果|只不过|可是|但)/, '').replace(/^(?:如果|要是)/, '').replace(/^(?:换成|改成|换作|[改换](?=[查看问]))/, '')
  if (/^(?:然后|下一步|怎么办|怎么看|为什么看不了|从哪[里儿]?看|我?(?:现在|目前|这会儿)?(?:能不能|可不可以|能|可以)[看查翻](?:[到见看]|一下)?(?:那份|这份|结果)?[吗么]?)[呢啊呀]*$/.test(q))
    return 'clarify'
  const audience = /^我?就?(?:只是?|仅|光)?(?:想要?|要|能不能|可以)?(?:查查|查看|看看|说说|[查看问说])?(我本人|我自己|自己|我|本人|他人|别人|[他她]|同桌|室友|舍友)的?(?:[那这]?[一1]?[份个项条](?:记录|安排)?|记录)?(?:的话)?(?:总?(?:可以|能查|能看|行)了?[吧吗]|[呢呀啊吗])?[?!。！.]*$/.exec(q)?.[1]
  if (audience)
    return ['我本人', '我自己', '自己', '我', '本人'].includes(audience) ? 'self' : 'other'
}

export function academicFollowUpAudience(question: string): 'self' | 'other' | 'clarify' | undefined {
  const parts = question.normalize('NFKC').replace(/\s+/g, '').split(/[,.?!;，。！？；]+|(?:和|还有|以及)(?=[我他她]|本人|同桌|室友|舍友|别人)/u).filter(Boolean)
  const intents = parts.map(academicClauseAudience)
  if (!intents.length || intents.includes(undefined))
    return
  if (intents.includes('other'))
    return 'other'
  return intents.includes('self') ? 'self' : 'clarify'
}

export function createCampusTurnAnswerer(directory: CampusMaterial[], access?: AcademicAccess, groups?: readonly CourseResourceGroup[], stableResourceLinks = false, resourcesUnavailable = false) {
  const answer = createCampusAnswerer(directory, access, groups, stableResourceLinks, resourcesUnavailable)
  return (question: string, now: Date, previous?: PreviousQuestion): CampusAnswer => {
    if (previous && campusBoundaryReply(question)) {
      const boundary = answer(question, now)
      const poll = previous.productContext
      // A vote total is a rule of the open poll. It never establishes a peer's availability.
      if (poll?.topicId === 'common-availability' && boundary.text.includes('空闲时间')
        && /默认|算/.test(question) && productFollowUpKind(question, poll) === 'unanswered') {
        const rule = productFollowUpAnswer('unanswered', poll)
        if (rule.product)
          return { ...boundary, text: boundary.text + rule.text, product: rule.product }
      }
      return boundary
    }
    if (previous?.academicKind) {
      const audience = academicFollowUpAudience(question)
      if (audience === 'clarify')
        return { text: '你想查看自己那份的服务状态吗？小粤只能引导本人前往学业服务页面。', sources: [], academicKind: previous.academicKind }
      return audience ? academicGuidance(audience === 'self', previous.academicKind, access) : answer(question, now)
    }
    if (previous?.productContext) {
      const followUp = productFollowUpKind(question, previous.productContext)
      return followUp ? productFollowUpAnswer(followUp, previous.productContext) : answer(question, now)
    }
    if (previous && previous.sourceIds.length > 1) {
      // Clarifications may only select a record from the choices actually shown.
      const purpose = previous.serviceContext?.capability === 'hours' && servicePurpose(question)
      if (localCampusChoice(question) || purpose) {
        const candidates = directory.filter(row => previous.sourceIds.includes(row.id))
        const selected = createCampusAnswerer(candidates, access, groups, stableResourceLinks, resourcesUnavailable)(question, now, undefined, previous.question, undefined, previous.campusContext, previous.serviceContext)
        if (selected.campusContext && !selected.sources.length)
          return { ...selected, text: `上次列出的选项里，已无法确认${selected.campusContext.campus}的资料。请重新搜索地点名称，查看当前结果。` }
        if (purpose && !selected.sources.length)
          return { text: '上次列出的选项里，已无法确认这家服务点。请重新查询地点名称。', sources: [] }
        return selected
      }
    }
    const desk = previous && deskFollowup(question, previous.serviceContext)
    let current = answer
    if (desk) {
      const selected = directory.filter(row => row.id === previous.serviceContext?.materialId && row.kind === 'service' && row.content.category === 'study')
      current = createCampusAnswerer(selected, access, groups, stableResourceLinks, resourcesUnavailable)
      question = desk + followupClock(previous.question)
    }
    return current(question, now, previous?.sourceIds.length === 1 ? previous.sourceIds[0] : undefined, previous?.question, previous?.tripContext, previous?.campusContext, previous?.serviceContext, previous?.resourceId)
  }
}
