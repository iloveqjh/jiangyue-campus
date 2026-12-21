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
import { productFollowUpAnswer, productFollowUpKind } from './product-guide'

export interface PreviousQuestion { question: string, sourceIds: string[], tripContext?: TripContext, campusContext?: CampusContext, serviceContext?: ServiceContext, productContext?: ProductContext, academicKind?: AcademicKind }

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
    if (previous && campusBoundaryReply(question))
      return answer(question, now)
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
      // A short reply naming a campus selects among the previous candidates only.
      const choice = /^(?:是|指的是|我说的是)?[\p{Script=Han}A-Za-z0-9]{1,12}校区的?(?:那家|那个|那边)?(?:呢|吧)?[？?。！!]*$/u.test(question.trim())
      if (choice) {
        const candidates = directory.filter(row => previous.sourceIds.includes(row.id))
        return createCampusAnswerer(candidates, access, groups, stableResourceLinks, resourcesUnavailable)(question, now, undefined, previous.question, undefined, previous.campusContext, previous.serviceContext)
      }
    }
    return answer(question, now, previous?.sourceIds.length === 1 ? previous.sourceIds[0] : undefined, previous?.question, previous?.tripContext, previous?.campusContext, previous?.serviceContext)
  }
}
