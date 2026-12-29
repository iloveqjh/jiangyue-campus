import type { PreviousQuestion } from './turns'
import { campusBoundaryReply } from '../../../cloudfunctions/communityApi/lib/campus-request-scope.mjs'
import { spokenScoreAudience } from '../../../cloudfunctions/communityApi/lib/spoken-score.mjs'
import { isCourseResourceQuery } from '../../utils/course-resources'
import { examAudience } from './academic-guidance'
import { asksTransitQuestion, tripFollowup } from './boarding'
import { isCalendarQuestion } from './calendar-answers'
import { localCampusChoice } from './campus-scope'
import { contextualQuestion } from './evidence'
import { asksClassChoice, needsLearningCatalog } from './learning-resources'
import { localProductTopicFor, productFollowUpKind } from './product-guide'
import { localTimetablePage, unclearProductChange } from './product-navigation'
import { asksServiceCapability, serviceCapabilityFollowup } from './service-capability'
import { mealFollowup } from './service-hours'
import { academicFollowUpAudience } from './turns'

// The directory accepts punctuation around a name. A question mark alone does not select Q&A.
const questionWords = /怎么|怎样|咋[样办走去用弄找看查改填]|如何|为啥|为什么|什么|啥时|啥用|干[嘛啥]|哪[里儿个些边天栋层站家种一门条间所路]|[在从去往到上找]哪|多少|多久|多远|多长时间|多晚关|几[点号天站层楼份次分块元时张个折米]|(?:块钱?|元)[钱还能]?够(?:不够|[吗么])|何时|要啥|有啥|是谁|找谁|问谁/
const alternatives = /(?:营业|开放)时间$|课程?表呢$|能否|是否|可否|有无|有没有|是不是|会不会|可不可以|支不支持|([开关能行收用贵忙远近好要])[没不]\1|[开关收行]不$|.{1,8}还是.{1,8}$|能(?:赶上|坐上|上车)吧$|(?:等|地方等|位置等|对|上车|搭车|下车|预约|订座|代取|收费)吗$/
const questionEnding = /(?:[能还会有]|可以|需要|支持|允许|必须|已经|正在|没有|接受|提供|开着|开门|关门|开放|营业|卖到|供[餐应]到|上班|办理|报名|参加|回复|处理|更新|取消|提交|看见|找到|进去|坐车|收费|免费|来得及|赶得上|要带|给我|帮我).{0,16}(?:[吗么嘛不没]|没有)(?:$|[,;。!?])/
const implicitQuestion = /(?:还能|也能|还可以|也可以|现在还|今天还|周末还).{0,9}(?:[进看用]|报名|进去|开着|开门|营业|上班|办理|提交|看.{1,4})$/
const request = /^(?:(?:我|我现在|我这会儿)(?:想|打算|准备|需要|要)(?:知道|了解|确认|核实|[去找看查领办补]|报名|申请|取消|收藏|跟踪)|(?:能否|可以)?(?:请|麻烦)?帮我(?:看看|查|找|确认|核对)|想(?:知道|了解|确认)|求教|想请教).+/
const detailFollowup = /^(?:那|那么)?(?:材料|费用|地点|地址|时间|截止日期|报名条件|办理步骤|返程|回程|另一[个条]方向)[呢呐呀]$/

export function isCampusQuestion(query: string, previous?: PreviousQuestion): boolean {
  const plain = query.normalize('NFKC').trim().replace(/[?!。！…]+$/u, '').trim().replace(/\s+/g, '')
  if (!plain || /^《[^》]+》$/.test(plain))
    return false
  const visibility = /谁(?:(?:[能会]|可以)?[看刷收]得?[到见]|可见)/.test(plain)
  if ((visibility || /[帮替代给]我/.test(plain) || /[吗呢么]$/.test(plain)) && campusBoundaryReply(query))
    return true
  if ((previous?.productContext && productFollowUpKind(query, previous.productContext)) || (previous?.academicKind && academicFollowUpAudience(query)))
    return true
  if (/毕业证|学位证|[转换]专业|专业转[入出走]|奖学金|报名示例/.test(plain) && /[吗吧]|够不够|准不准|想看/.test(plain))
    return true
  const owner = spokenScoreAudience(plain)
  if (owner === 'self' || owner === 'other' || examAudience(plain) || unclearProductChange(plain) || localTimetablePage(plain))
    return true
  const action = visibility || /[吗么咋没呢吧?想]|[点按选][哪啥]|[要找]谁|不可访问|无法访问|访问不了|取消了|我[要把点]|说反|改口|会不会|[到完好]了$/.test(plain)
  if (/想.{0,4}(?:收藏|关注)/.test(plain) || (action && localProductTopicFor(query)))
    return true
  if (isCalendarQuestion(plain, previous?.sourceIds[0]) && (/[几哪吗呢么没吧]|多久|多长|还是|上不上|说错|要不要|能确定|告诉我|发我/.test(plain) || (previous && /[\d一二三四五六七八九十][号日]/.test(plain))))
    return true
  const course = isCourseResourceQuery(plain)
  const followingCourse = previous?.sourceIds.length === 1 && (previous.resourceId || isCourseResourceQuery(previous.question))
  if (((course || followingCourse) && (asksClassChoice(plain) || /哪[版套]|来得及|[看听]得?完/.test(plain)))
    || (course && /[想吗呢么没找换]|帮我|只要|不要|别推|来个|只剩|就剩|有谁|谁来?[讲教]|哪[位本]|哪几[门套]|几小时|几个钟|核[实验]/.test(plain))
    || (followingCourse && !course && needsLearningCatalog(plain, previous))
    || (followingCourse && /轻松|平台|精听|听力|阅读|谁来?[讲教]|哪位|核[实验]|讲到|全包|题型|不要|别推/.test(plain))
    || (previous?.sourceIds.length === 1 && /太长|长一点|短一点|他家|这门课?|换成|换个/.test(plain))) {
    return true
  }
  if (/(?:下车|步行).{0,26}(?:米|公里)(?:多|远)?[吗么]|[坐开等走要](?:那么|这么)久[吗么]?$|车头.{0,8}哪(?:头|边)|站名.{0,6}下车|能上不[,，]|按站数/.test(plain))
    return true
  if (/站(?:点|牌)?全名.{0,4}[搜查填]啥|车头.{0,6}写啥|(?:直达|直接到).{1,18}[吗么]$|车程[吗么]$/.test(plain))
    return true
  if (/[馆店堂站]|[早午晚][餐饭]/.test(plain) && /[一二两三四五六七八九十\d]点|\d:\d{2}/.test(plain) && /(?:收[餐摊]?|关门)了?吗|可以吧$/.test(plain))
    return true
  if (asksTransitQuestion(plain) || questionWords.test(plain) || alternatives.test(plain) || questionEnding.test(plain) || request.test(plain) || asksServiceCapability(query, !!previous))
    return true
  if (/(?:节假日|工作日|周末).{0,12}(?:时间|收工|打烊|营业|开放)[吗么呢]$|(?:[食饭]堂|[早午晚]饭).{0,16}(?:[没有]饭|吃[不得]上)[了吗么呢]*$/.test(plain))
    return true
  if (/(?:[早午晚][餐饭]|(?:早上|中午|晚上)[那这一]顿|小卖部|[买卖]零食).{0,20}(?:时间呢|一早呢|早了?[么吗]|晚了?[么吗]|买得到吧)$/.test(plain))
    return true
  if (/(?:肯定|一定|保证(?!金))./.test(plain) && (/[吗么嘛吧]$/.test(plain) || /[?？]\s*$/u.test(query)))
    return true
  if (/[?？]\s*$/u.test(query) && implicitQuestion.test(plain))
    return true
  // An unresolved clarification can have no source cards. Its question still provides context.
  return !!previous?.question.trim() && (!!contextualQuestion(plain) || !!mealFollowup(plain) || !!localCampusChoice(plain) || detailFollowup.test(plain)
    || /(?:[馆店堂站]|快递|咖啡|奶茶|小卖部|[早午晚][餐饭]|早上|晚上|[这那][家个])呢$|[取拿领](?:件|快递)的$/.test(plain)
    || (!!previous.campusContext && /^(?:那|换成|改问)?\p{Script=Han}{1,8}呢$/u.test(plain))
    || serviceCapabilityFollowup(plain.toLowerCase(), previous.serviceContext)
    || (!!previous.tripContext && (tripFollowup(plain) || /^(?:说错了|我?改去|换成去)/.test(plain))))
}
