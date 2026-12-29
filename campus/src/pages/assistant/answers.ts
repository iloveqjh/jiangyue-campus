import type { CourseResourceGroup } from '../../types/course-resources'
import type { CampusMaterial } from '../../types/materials'
import type { SearchResult } from '../../types/search'
import type { StudentAffair } from '../../types/student-affairs'
import type { AcademicAccess, AcademicDestination, AcademicKind } from './academic-guidance'
import type { TripContext } from './boarding'
import type { CampusContext } from './campus-scope'
import type { ProductLink } from './product-guide'
import type { ServiceContext } from './service-capability'
import { isNoticeFactFollowUp, noticeFactEvidence, noticeFactMissing, noticeFactQuestion } from '../../../cloudfunctions/communityApi/lib/campus-notice-facts.mjs'
import { campusBoundaryReply } from '../../../cloudfunctions/communityApi/lib/campus-request-scope.mjs'
import { asksAboutReceivedPrivateReply, asksForOthersCourses, asksForOthersPrivateMessages, boardingDirections, credentialQuestion, facilityEvidence, rankSections, requestedAppDeliveryChannel } from '../../../cloudfunctions/communityApi/lib/campus-sections.mjs'
import { spokenScoreAudience } from '../../../cloudfunctions/communityApi/lib/spoken-score.mjs'
import { COURSE_RESOURCE_GROUPS } from '../../data/course-resources'
import { isWorkshopMaterial } from '../../repositories/materials/workshop'
import { courseResourceTopics } from '../../utils/course-resources'
import { materialTitle } from '../../utils/nearby'
import { createCampusSearch, normalizeSearchText } from '../../utils/search'
import { periodLabel, weekdayLabel } from '../../utils/services'
import { affairTimeStatus, formatAffairDate } from '../../utils/student-affairs'
import { academicGuidance, examAudience } from './academic-guidance'
import { boardingAnswer, busArrivalText, busScheduleAnswer, matchesTransitLine, numberedLines } from './boarding'
import { answerCalendarQuestion, asksMakeupSource, calendarTitleAnswer, peerMakeupScope } from './calendar-answers'
import { createCampusScopes } from './campus-scope'
import { asksLiveArrival, contextualQuestion, detailAnswer, detailQuestion, schedulePassage } from './evidence'
import { answerCourseResourceQuestion } from './learning-resources'
import { clearlyAsksProductUI, localAccountOperation, localProductTopicFor, nextLessonLookup, productAnswer, receivedPrivateReplyAnswer, suggestedProductTopicFor, unrelatedToLocalGuide } from './product-guide'
import { asksToChangeOthersLostPost, earlierTimetable, localTimetablePage, taskStep, unclearProductChange } from './product-navigation'
import { compareServiceHours, confirmService, currentServiceQuestion, parcelChoice, roomName, serviceCapabilityAnswer, servicePurpose, suggestedService } from './service-capability'
import { campusPickupTime, explainServiceHours, listedServiceHours, mealFollowup, pickupPeriod } from './service-hours'
import { createExactMaterialLookup, directoryQuery } from './unified-query'

export interface CampusAnswer {
  text: string
  sources: SearchResult[]
  boundary?: true
  openAcademic?: true
  academicKind?: AcademicKind
  academicDestination?: AcademicDestination
  product?: ProductLink
  tripContext?: TripContext
  campusContext?: CampusContext
  serviceContext?: ServiceContext
}

// The 我 in 我同桌 names a relationship, not the owner of the requested lesson.
export const peerLesson = /(?:同桌|室友|舍友|同学|朋友|别人|他人|[他她]).{0,12}(?:上(?:什么|啥|哪门|的)课|有(?:没有|什么)?课|第[一二三四五六七八九十\d]{1,2}节课?(?:在哪[儿里]?上?|几点上课?|什么课))[吗呢呀啊？！?。!]*$/
export const ownLesson = /(?:我自己|自己|我|本人).{0,4}(?:今[天早晚]|明[天早晚]|后天|下周).{0,4}(?:上(?:什么|哪门|的)课|有(?:没有|什么)?课)/

const transferThreshold = /^(?:请问)?(?:我想?)?(?:[转换]专业|从原专业转出去?)(?:至少|最低)?(?:需?要|得)多少绩点[呢呀啊?？]*$/

function privateGuidance(query: string, access?: AcademicAccess): CampusAnswer | undefined {
  if (asksForOthersPrivateMessages(query))
    return { text: '学生页面的私密回复只对参与双方可见。你可以在「我的 → 我的消息」查看自己的站内消息，校园助手无法读取他人的消息或私密回复。', sources: [] }
  if (asksToChangeOthersLostPost(query))
    return { text: '只有发帖人能更新这条失物帖的状态，其他同学不能代改。请让发帖人在原帖确认。', sources: [] }
  const lesson = nextLessonLookup(query)
  if (asksForOthersCourses(query) || lesson === 'other' || peerLesson.test(query))
    return academicGuidance(false, 'timetable', access)
  if (lesson === 'academic')
    return academicGuidance(true, 'timetable', access)
  // A student may already know an identifier. Answer the question about the
  // requested academic record before treating that identifier as a contact query.
  const exam = examAudience(query)
  if (exam)
    return academicGuidance(exam === 'self', 'exams', access)
  // Questions about demo labels and local backups can mention “my student
  // number” or “this semester's timetable” without asking for a record.
  const operation = localAccountOperation(query)
  if (operation && !/联系方式|电话|微信|住址|同学[甲乙]的学号/.test(query)) {
    const topic = localProductTopicFor(query)
    if (topic?.id === operation)
      return productAnswer(topic)
  }
  // A destination in a delivery question is distinct from someone's contact details.
  const contactQuery = query.replace(/(?:推送?|发送?|寄)[到至给](?:我|本人)的?(?:微信(?!号)|手机(?!号)|邮箱)/g, '')
  const personalContact = /(?:个人|私人|本人|自己|[我你他她]|同学|同事|室友|舍友|辅导员|老师|同桌|别人|他人|工作人员|店员|店长|快递员|馆员)的?(?:联系方式|联系电话|手机号码?|电话|微信号?|学号|住址)/
  const namedContact = /的(?:联系方式|联系电话|手机号码?|微信号|电话|学号|住址)/
  const withoutOfficeContact = contactQuery.replace(/(?:学校|部门|处|办公室|中心|服务台|[办馆站店]|医院|学院|食堂|商家|书屋)(?:(?:有|有没有)?(?:能|可以|可)拨?打)?的(?:联系方式|联系电话|手机号码?|微信号|电话)/g, '')
  if (personalContact.test(contactQuery) || namedContact.test(withoutOfficeContact)) {
    const step = taskStep(query)
    const policy = step === 'contact' || step === 'newPartner' ? localProductTopicFor(query) : undefined
    if (policy?.id === 'community-help')
      return productAnswer(policy)
    return { text: '个人联系方式请直接向本人索取。学校部门的公开联系方式可以按部门名称查询。', sources: [] }
  }
  const spoken = spokenScoreAudience(query)
  if (spoken && !transferThreshold.test(query))
    return academicGuidance(spoken === 'self', 'grades', access)
  if (ownLesson.test(query))
    return academicGuidance(true, 'timetable', access)
  // Creating one's own empty timetable is a local editing operation.
  const recordQuery = query.replace(/(?:新建|创建|自建|手建|怎么建|如何建)(?:一[个张份])?(?:(?:我自己|自己|我|个人|本机|本地)的?)?(?:空白?)?课程?表/gu, '建表')
  if (/课程?表|排课/.test(recordQuery)) {
    const peerScope = peerMakeupScope(recordQuery)
    if (peerScope)
      return peerScope === 'calendar' ? undefined : academicGuidance(false, 'timetable', access)
    const localPage = localTimetablePage(recordQuery)
    if (localPage)
      return productAnswer(localPage)
    if (!/本人|个人|自己|我的|同学|室友|舍友|他人|别人|同桌|[他她你]的/.test(recordQuery)) {
      if (/校历/.test(recordQuery) && /怎么|如何|哪[里儿]|在哪/.test(recordQuery) && /(?:那天|当天|当日|所选日期)的?课表/.test(recordQuery))
        return { text: '在校历选中学期内的日期，点所选日期旁的「当天课表」。', sources: [] }
      if (asksMakeupSource(recordQuery, true))
        return
    }
    const personalRecord = /(?:[我你他她]|同学|同桌|室友|学生|别人|他人|本人|个人|自己)(?:的|这学期|上学期|本学期|明天|今天|期末|期中)*(?:课程?表|排课)|的(?:个人)?课程?表(?!办理|申请|查询流程)/
    const recordRequest = /(?:查|看|调取|列出|发给).*(?:课程?表|排课)/
    const publicProcedure = /流程|办理|手续|材料|申请|复核|什么时候公布|查询入口|怎么查|如何查/
    // A possessive can name the page or a semester. Never treat a record lookup as an edit.
    const ownPage = /我的课程?表/.test(recordQuery)
    const semesterLabel = /(?:[春秋]季|下个?学期|[本新这]学期)的?课程?表/.test(recordQuery) || earlierTimetable.test(recordQuery)
    if ((ownPage || semesterLabel) && !recordRequest.test(recordQuery)
      && !/同学|同桌|室友|舍友|他人|别人|[他她]的|教务|成绩|考试|同步|导入/.test(recordQuery)) {
      const operation = localProductTopicFor(recordQuery)
      if (operation?.id === 'timetable-semester')
        return productAnswer(operation)
      if (ownPage && operation && (['timetable-occurrence', 'common-availability'].includes(operation.id)
        || (operation.id === 'learning-resources' && /配套/.test(recordQuery))
        || (operation.id === 'timetable' && /加|录入|新增/.test(recordQuery)))) {
        return productAnswer(operation)
      }
    }
    if (personalRecord.test(recordQuery) || (recordRequest.test(recordQuery) && !publicProcedure.test(recordQuery))) {
      const ownRecord = /我(?:的|这学期|本学期|上学期|期末|期中|明天|今天|成绩|分数|课表|考了|绩点)|本人|自己的/.test(recordQuery)
      return academicGuidance(ownRecord && !/别人|他人|同学的|室友的|舍友的|[他她你]的/.test(recordQuery), 'timetable', access)
    }
  }
  if (asksAboutReceivedPrivateReply(query))
    return receivedPrivateReplyAnswer()
}

function weekendDays(query: string): (6 | 7)[] {
  const saturday = /(?:周|星期|礼拜)六/.test(query)
  const sunday = /(?:周|星期|礼拜)[日天]/.test(query)
  if (/周末|双休日/.test(query) || (saturday && sunday))
    return [6, 7]
  return saturday ? [6] : sunday ? [7] : []
}

function weekendAnswer(item: CampusMaterial, days: (6 | 7)[]): string {
  const place = materialTitle(item)
  if (item.kind !== 'service')
    return `${place}的资料未单列周末开放时段，请查看下方来源并向维护方核实。`
  const { openingHours } = item.content
  const openingText = schedulePassage(item)
  const label = (day: 6 | 7) => day === 6 ? '周六' : '周日'
  if (openingHours?.length) {
    const hours = days.map((day) => {
      const slots = openingHours.filter(rule => rule.weekdays.includes(day)).map(periodLabel)
      return `${label(day)}：${slots.length ? slots.join(' · ') : '未登记开放时段，请核实。'}`
    })
    return [place, ...hours].join('\n')
  }
  if (!openingText)
    return `${place}的资料暂无开放时段，请向服务方核实。`
  // Keep oral schedules and exceptions intact. Workdays and public holidays do not establish weekend hours.
  const uncovered = days.filter(day => !/周末|双休日|每天|每日|全天候/.test(openingText)
    && !(day === 6 ? /(?:周|星期|礼拜)六/ : /(?:周|星期|礼拜)[日天]/).test(openingText))
  const note = uncovered.length ? `资料没有单列${uncovered.map(label).join('、')}的安排，请向服务方核实。\n` : ''
  return `${place}：${note}登记说明：\n${openingText}`
}

const buildingQuestion = /几(?:号楼|[栋幢楼层])|哪一?(?:[栋幢层]|号楼)/
const transitWords = /公交|巴士|接驳[车线]|新的?线路/
const openingWords = /开通|新增|增开|首开|首次开行|开线|通车/
const calendarDay = 86400000
const beijingOffset = 8 * 3600000

function openingRouteNumbers(question: string) {
  const bareNumbers = Array.from(question.matchAll(/(?:公交(?:线路?)?|巴士|接驳[车线])([a-z]?\d{1,5}[a-z]?)(?![a-z\d年月日号点时分站])/gi), match => match[1]!.toLowerCase())
  return [...new Set([...numberedLines(question), ...bareNumbers])]
}

export function asksNewTransit(question: string): boolean {
  return (transitWords.test(question) && (openingWords.test(question) || /新开|新的?(?:线路|公交|巴士|接驳[车线])/.test(question)))
    || (openingWords.test(question) && openingRouteNumbers(question).length > 0)
}

interface OpeningWindow { start: number, end: number }

function openingWindow(question: string, now: Date): OpeningWindow | null | undefined {
  const text = question.replace(/((?:\d{4}年)?\d{1,2}月)(\d{1,2}[日号])(还是|或是?|[和至到、])(\d{1,2}[日号])/g, '$1$2$3$1$4')
  const matches = [...text.matchAll(/(?:(?<year>\d{4})年)?(?<month>\d{1,2})月(?<day>\d{1,2})[日号]|(?<isoYear>\d{4})-(?<isoMonth>\d{1,2})-(?<isoDay>\d{1,2})(?!\d)|(?<week>[下本这])个?(?:周|星期|礼拜)(?<weekday>[一二三四五六日天]|[1-7](?![\d月日号]))?|(?:周|星期|礼拜)(?<bareWeekday>[一二三四五六日天]|[1-7](?![\d月日号]))|今[天日早晚儿]|明[天日早晚儿]|后天/g)]
  if (!matches.length)
    return undefined
  const local = new Date(now.getTime() + beijingOffset)
  const today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate())
  let window: OpeningWindow | undefined
  for (const [index, date] of matches.entries()) {
    const [label] = date
    const { year, month, day, isoYear, isoMonth, isoDay, week, weekday, bareWeekday } = date.groups!
    const after = text.slice(date.index + label.length, matches[index + 1]?.index)
    // In “今天想确认明天…”, the first date qualifies the inquiry, not the opening.
    const inquiryTime = /^(?:早上|上午|下午|晚上)?[，,。]?(?:我们?)?(?:打算|[想先再来要])*(?:请|帮我)?(?:核对|确认|了解|打听|咨询|[问查看])[^。？！?]*$/
    const publicationTime = /^(?:[刚所]|已经?|新近)?(?:发布|发出|刊登|公布)[了的]?[^。？！?]{0,12}(?:公告|通知|通告)/
    if (matches.length > 1 && ((inquiryTime.test(after) && !openingWords.test(after)) || publicationTime.test(after)))
      continue
    let start = today
    let length = 1
    if (month || isoMonth) {
      const expectedYear = Number(year || isoYear || local.getUTCFullYear())
      const expectedMonth = Number(month || isoMonth)
      const expectedDay = Number(day || isoDay)
      start = Date.UTC(expectedYear, expectedMonth - 1, expectedDay)
      const computed = new Date(start)
      if (computed.getUTCFullYear() !== expectedYear || computed.getUTCMonth() + 1 !== expectedMonth || computed.getUTCDate() !== expectedDay)
        return null
    }
    else if (week || bareWeekday) {
      const dayName = weekday || bareWeekday
      const weekdayNumber = dayName ? Number(dayName) || '一二三四五六日'.indexOf(dayName) + 1 || 7 : 1
      const offset = weekdayNumber - (local.getUTCDay() || 7)
      start += ((week === '下' || (!week && offset < 0) ? 7 : 0) + offset) * calendarDay
      length = dayName ? 1 : 7
    }
    else if (label.startsWith('明') || label === '后天') {
      start += (label === '后天' ? 2 : 1) * calendarDay
    }
    const end = start + length * calendarDay
    window = window ? { start: Math.max(window.start, start), end: Math.min(window.end, end) } : { start, end }
  }
  return window && window.start >= window.end ? null : window
}

function relevantNoticeDates(affair: StudentAffair, now: Date, window: OpeningWindow | undefined): boolean {
  const status = affairTimeStatus(affair, now)
  if (!['open', 'upcoming'].includes(status) || affair.verificationStatus !== 'verified')
    return false
  const clauses = [affair.title, affair.summary, affair.originalText].flatMap(text => text?.normalize('NFKC').split(/[，,。；;\n]/u) ?? [])
  const opening = /开通|新开|新增|增开|首开|开行|通车/
  const changes = /(?:取消|延期|推迟|暂缓|暂停|尚?未|不再).{0,18}(?:开通|新开|新增|增开|首开|开行|通车)|(?:开通|新开|新增|增开|首开|开行|通车).{0,8}(?:取消|延期|推迟|暂缓|暂停)/
  if (clauses.some(clause => changes.test(clause)))
    return false
  // An explicit opening day in the verified notice takes precedence over its display window.
  const declaredDates = clauses.filter(clause => opening.test(clause) && !/(?:发布|刊登|公布).*(?:公告|通知)/.test(clause))
    .flatMap(clause => clause.match(/(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]/g) ?? [])
  if (declaredDates.length) {
    const declared = openingWindow(declaredDates.join('，'), now)
    return !!declared && (!window || (declared.start < window.end && declared.end > window.start))
  }
  if (!window)
    return true
  const before = affairTimeStatus(affair, new Date(window.start - beijingOffset - 1))
  const end = affairTimeStatus(affair, new Date(window.end - beijingOffset - 1))
  // An old announcement still visible during the window is not a new opening.
  return before === 'upcoming' && end !== 'upcoming'
}

function asksAboutPrinting(text: string): boolean {
  return /彩印|文印|复印|打印|双面印|黑白印|打a[0-6]/.test(text) || (/a[0-6](?!\d)/.test(text) && /双面|彩色|黑白|纸张/.test(text))
}

const signupEntry = /(?:报名|参赛|申报|申请)的?(?:入口|链接|网站|网址|地址|渠道|平台|在哪|哪里)|(?:从哪[里儿]?|去哪[里儿]?|在哪[里儿]?|哪里)(?:可以|能|能去)?(?:报名|申报|申请)/
const signupStep = /(?:报名|申报)(?:入口|链接|平台|系统|网站|网址|渠道)|(?:填[写报]|提交).{0,12}(?:报名表|申请表)|(?:通过|登录|打开|访问|进入|到|在|前往).{2,28}(?:现场报名|报名登记|报名|办理申请)/

function signupEntryAnswer(affair: StudentAffair) {
  const steps = affair.process?.filter(step => signupStep.test(step))
  if (steps?.length)
    return steps.join('\n')
  const excerpt = [affair.originalText, affair.summary].flatMap(text => text?.split(/[。；\n]/) ?? []).find(text => signupStep.test(text))
  return excerpt || '这份资料没有写明报名入口，可以打开原件或向发布方核实。'
}

// A new named procedure must not inherit an earlier document.
// Only a complete subjectless follow-up may inherit a single current notice.
// Use the same field for routing and evidence, including negative answers.
function affairField(question: string): ReturnType<typeof detailQuestion> | 'deadline' {
  const q = question.normalize('NFKC').replace(/\s+/gu, '').replace(/^(?:那(?:么|(?=[这它刚上]))|我说的?是?)?(?:刚才|刚刚|上面)?(?:[这那它][场个件份项]?(?:事[项情]?|证明|通知|比赛|活动)?的?)?[,。]?/u, '').replace(/(?:来着|(?<!什)么|[不吗呢呀啊吧?。!])+$/u, '')
  const expense = /^(?:有没有说|说了没|有说)?(住宿?|路|交通|车旅)(?:的?费用?|钱)?(?:有没有说|有说)?(?:谁来?(?:[掏付出]钱?|承担|负责)|(?:也?是|[得要])?(?:咱们?|我们)?(?:自己|自个儿?)?(?:[掏付出]钱?|自理))$/u.exec(q)
  if (expense)
    return { kind: 'expense', subject: expense[1] === '路' ? '交通' : expense[1]!.startsWith('住') ? '住宿' : expense[1]! }
  if (/^(?:到底|我?还|到底还|办下来)?(?:收不收费|要?收费|(?:工本费|手续费)多少|要不要钱|(?:需不需要|需要|[得要用])?[交缴给付花]?(?:多少)?(?:工本费|手续费|钱))$/u.test(q))
    return 'cost'
  if (/^(?:现场|当天|决赛|比赛)?(?:我?要|定)?[去到在]哪一?个(?:报告厅|会场|教室|场馆)$/u.test(q)
    || /^(?:决赛|比赛|活动)?是?在哪[儿里]?(?:举行|举办|办|比|比赛)$/u.test(q)
    || /^(?:我该|要|得)?[去找在]?(?:哪一?个|几号)窗口?(?:办|办理|盖章?)?$/u.test(q)) {
    return 'location'
  }
  if (/^(?:能不能|可不可以|可以|能|允许)?[叫让找]?(?:(?:同学|室友|舍友|朋友|别人)(?:跑一趟,?能?)?[帮替]我(?:去|过去)?[办领拿取]|(?:委托|找)?(?:别人|他人|人)?代[办领取拿]|(?:必须|一定要)本人(?:到场|去)?)$/u.test(q))
    return 'proxy'
  if (/^(?:到底|还)?(?:要|得|需要)?[带交][点些上]?(?:什么|啥|哪些)(?:材料|证件|东西)?(?:去|过去)?$/u.test(q))
    return 'documents'
  if (/^(?:(?:报名|申请|提交)?最[迟晚](?:到|是)?|(?:报名|申请|提交)(?:截止)?到)(?:哪天|几号|什么时候)(?:截止|为止)?$/u.test(q))
    return 'deadline'
}

export function affairFieldFollowUp(question: string) {
  return !!affairField(question)
}

function affairFollowUp(question: string) {
  if (affairFieldFollowUp(question))
    return true
  if (isNoticeFactFollowUp(question))
    return true
  const text = question.replace(/^(?:[这那][场个条份项]?(?:比赛|竞赛|事项|通知|公告|申请)的?|那么?)?/, '').replace(/[吗么呢呀啊吧?？。！!]+$/, '')
  return /^(?:(?:从哪[里儿]?|去哪[里儿]?|在哪[里儿]?|哪里)(?:办理|办|报名|申请)|报名(?:入口|链接|平台|时间|截止时间|要多少钱|费多少)|还(?:能|可以)报名|(?:什么|啥)时候截止|几号截止|(?:怎么|如何)(?:办理|报名|申请)|(?:要|需要)?(?:带|提交|准备|上传)(?:什么|哪些|啥)(?:材料|证件)?)$/.test(text)
}

function demoAffairHint(subject: string) {
  const contest = /[竞比]赛/.test(subject) ? '报名截止不等于比赛日期。' : ''
  return `演示资料中的日期随演示变化，无法据此确认真实截止时间。${contest}示例材料和流程不能作为办理依据，请核对学校当期正式通知。`
}

function sourceAnswer(item: CampusMaterial, question: string, now: Date, field?: ReturnType<typeof affairField>): string {
  const text = normalizeSearchText(question.normalize('NFKC'))
  const detail = field === 'deadline' ? undefined : field ?? detailQuestion(text.replace('进图书馆', '进馆'))
  const specPattern = /a[0-6](?!\d)|双面|彩印|彩色|黑白/g
  const specs = [...new Set(text.match(specPattern) ?? [])]
  const sections = item.kind === 'affair' ? [] : item.content.sections ?? []
  if (specs.length && asksAboutPrinting(text)) {
    const evidence = [item.content.summary, item.content.notes, ...sections.map(s => s.text)]
      .filter((s): s is string => !!s)
      .flatMap(s => s.split(/[。；\n]/))
    return specs.map((spec) => {
      const names = ['彩印', '彩色'].includes(spec) ? ['彩印', '彩色'] : [spec]
      const related = evidence.filter(sentence => (normalizeSearchText(sentence).match(specPattern) ?? []).some(term => names.includes(term)))
      return `${spec.toUpperCase()} · ${related.length ? related.join('。') : '这条资料没有写明，请向服务方核实。'}`
    }).join('\n')
  }
  if (item.kind === 'affair') {
    const affair = item.content
    const state = affairTimeStatus(affair, now)
    const start = formatAffairDate(affair.startAt)
    const deadline = formatAffairDate(affair.deadline)
    if (affair.verificationStatus === 'demo')
      return demoAffairHint(affair.title)
    if (state === 'ended')
      return `这份通知的截止时间已过（${deadline}）。可以查阅原件，请另行核对新一期通知。`
    const startHint = state === 'upcoming' ? `这份通知从 ${start} 开始。` : ''
    const fact = noticeFactQuestion(text)
    const answer = fact
      ? noticeFactEvidence(affair, fact) || noticeFactMissing(fact)
      : signupEntry.test(text)
        ? signupEntryAnswer(affair)
        : detail && detailAnswer(item, detail)
    if (answer)
      return [startHint, affair.verificationStatus === 'pending' ? '这份资料仍待核实。' : '', answer].filter(Boolean).join('\n')
    if (state === 'upcoming' && !/截止|报名时间|报名期限/.test(text))
      return `${startHint}适用对象和办理流程见原件。`
    if (/报名|截止|本学期|还能|最[迟晚]/.test(text))
      return state === 'open' || (state === 'upcoming' && deadline) ? `${startHint}这份通知登记的截止时间为 ${deadline}。请核对原件中的学期、对象和报名要求。` : '资料未给出可据以确认本期报名的完整起止时间，请查看原件。'
    return affair.summary || affair.process?.[0] || '可在资料详情查看办理材料和流程。'
  }
  const transport = item.kind === 'service' && item.content.category === 'transport'
  if (transport && asksLiveArrival(text))
    return busArrivalText(item)
  if (transport && /首班|始班|末班|头一?班|第一班|班次|到站|几点到|何时到/.test(text))
    return busScheduleAnswer(item, text)
  const facility = facilityEvidence(text, [item.content.summary, item.content.notes, ...sections.map(s => s.text)]
    .filter((s): s is string => Boolean(s?.trim())))
  if (facility !== undefined)
    return facility || `这份资料没有明确说明${/充电宝|移动电源/.test(text) ? '是否提供充电宝' : '你问的设施或服务'}，请向服务点核实。`
  const clock = /[一二两三四五六七八九十\d]点|\d:\d{2}/.test(text)
  const asksServiceHours = /几点|时间|开门|关门|营业|开放|锁门|什么点|供[应餐]到|[早晚]班|一早|(?:早上|晚上|[上中下]午)呢[?。]*$/.test(text)
    || (item.kind === 'service' && !transport && (clock || /还开|几时|何时|啥时|什么时候|多晚关|打烊|收[摊档]|[开关][馆店]|开不开|闭馆|开着|[早午晚][餐饭][呢啊呀吗没?？]*$|开饭|供餐|有饭|能进|能去|还能买/.test(text)))
  const days = weekendDays(text)
  if (item.kind === 'service' && !transport && (asksServiceHours || days.length)
    && (item.content.dataStatus === 'demo' || item.content.dataStatus === 'pending')) {
    return `${item.content.name}的时段${item.content.dataStatus === 'demo' ? '为演示资料' : '仍待核实'}，请向工作人员确认。`
  }
  if (days.length && (asksServiceHours || /时段|开不开|开吗|开到|供餐|吃.*饭/.test(text)))
    return weekendAnswer(item, days)
  if (detail && !(transport && detail === 'location'))
    return detailAnswer(item, detail)
  if (item.kind === 'service' && !transport && /怎么走|如何前往|怎么过去/.test(text) && !/流程|手续|程序|申请|办理/.test(text))
    return detailAnswer(item, 'location')
  if (item.kind === 'service' && asksServiceHours) {
    const hours = item.content.openingHours
    const special = /节假日|假期|工作日|放假/.exec(text)?.[0]
    const schedule = schedulePassage(item)
    const missing = special === '放假' && schedule?.includes('节假日')
      ? '放假时请先确认是否按节假日营业。\n'
      : special && !schedule?.includes(special) ? `资料没有单列${special}时段，请核实。\n` : ''
    const conclusion = !transport && explainServiceHours(item.content, text)
    const condition = item.content.notes?.match(/[^。\n]*(?:浮动|暂停|临时|除外|休息|不开放|歇业)[^。\n]*。?/)?.[0]
      || (/还有|晚到|来得及|没饭|吃上|打[到上]|买[得不]到吃的/.test(text) && item.content.notes?.match(/[^。\n]*(?:供应以现场|晚到)[^。\n]*。?/)?.[0])
    const note = condition || (clock || /现在|还[有开能]|[今明][晚天早]/.test(text) ? '登记时段仅供参考，以现场实际为准。' : '')
    const listed = listedServiceHours(schedule, text) || hours?.map(rule => `${weekdayLabel(rule.weekdays)}：${periodLabel(rule)}`).join('\n')
    const stock = (/买得到|买到|有货/.test(text) || (clock && text.includes('买'))) && item.content.category === 'living' && '库存未核实。'
    return missing + [conclusion, listed || '资料暂未给出开放时段。', note, stock].filter(Boolean).join('\n')
  }
  const sectionsRanked = rankSections(text, sections)
  const boarding = transport && boardingDirections(text, sectionsRanked)
  if (boarding)
    return boarding.text
  if (sectionsRanked[0]?.score)
    return sectionsRanked[0].section.text
  if (item.kind === 'nearby' && /在哪|怎么走|怎么去/.test(text))
    return item.content.outbound || (item.content.locationVerified && item.content.location) || '当前资料还没有核实前往路线。'
  return item.content.summary || item.content.location || '请打开资料详情查看已登记的内容。'
}

// Build against the current published snapshot. A revision or withdrawal replaces answers as well as links.
function namedLearningResources(question: string, groups: readonly CourseResourceGroup[]) {
  return groups.flatMap(group => group.resources.flatMap((resource) => {
    const title = normalizeSearchText(resource.title.replace(/^演示\s*[·・]\s*/, ''))
    return resource.status !== 'demo' && title.length >= 4 && question.includes(title) ? [title] : []
  }))
}

function examRegistrationDeadline(q: string) {
  return /截止|最迟|最后/.test(q) && /(?:四六级|[四六]级|cet-?[46])(?:考试)?报名/.exec(q)?.[0]
}

function requestedBrand(item: CampusMaterial | undefined, q: string) {
  if (item?.kind !== 'service')
    return
  const brand = /^(?:学校)?(.{2,4}?)(?:校园)?(?:快递驿站|小卖部)$/.exec(item.content.name)?.[1]
  if (!brand || !q.includes(brand) || /快递|驿站|小卖部/.test(q))
    return
  const pickup = /[领拿取]件|包裹/.test(q)
  const shopping = /买|卖(?:东西|零食|日用品)/.test(q)
  if (pickup === shopping || /不[是去想买取]/.test(q))
    return brand
  if (item.content.name.endsWith(pickup ? '驿站' : '小卖部'))
    return item.content.name
}

function createDirectoryAnswerer(published: CampusMaterial[], groups: readonly CourseResourceGroup[], stableResourceLinks: boolean, resourcesUnavailable: boolean) {
  const search = createCampusSearch(published, groups, stableResourceLinks)
  const byId = new Map(published.map(item => [item.id, item]))
  const answer = (question: string, now = new Date(), previousSourceId?: string, previousQuestion?: string, previousTrip?: TripContext, previousService?: ServiceContext): CampusAnswer => {
    const reference = (item: CampusMaterial) => search(materialTitle(item), now).find(r => r.sourceId === item.id && r.type !== 'course-resource')
    const q = currentServiceQuestion(normalizeSearchText(question.normalize('NFKC')))
    if (previousService?.capability === 'hours' && previousService.suggestedName) {
      const confirmed = confirmService.test(q)
      const followup = contextualQuestion(q)
      if (confirmed || followup === 'hours' || followup === 'weekend') {
        const proposed = suggestedService(previousService.subject, published)
        const source = proposed && reference(proposed)
        if (!source || !proposed || source.sourceId !== previousSourceId || source.title !== previousService.suggestedName)
          return { text: '刚才的候选地点已无法确认，请重新查询地点名称。', sources: [] }
        const text = sourceAnswer(proposed, confirmed ? '营业时间' : `${q}开放时间`, now)
        return confirmed
          ? { text, sources: [source] }
          : { text: `如果你问的是${source.title}，${text.replace(`${source.title}：`, '')}`, sources: [source], serviceContext: previousService }
      }
      previousSourceId = undefined
      previousService = undefined
    }
    if (affairFollowUp(q) && previousSourceId) {
      const item = byId.get(previousSourceId)
      if (!item)
        return { text: '刚才的资料已无法核对。请重新查找这项事务或比赛的当前通知。', sources: [] }
      const field = affairField(q)
      const serviceField = item.kind === 'service' && item.content.category !== 'transport' && !previousService && field && field !== 'deadline'
      const source = (item.kind === 'affair' || serviceField) && reference(item)
      if (source)
        return { text: sourceAnswer(item, q, now, field), sources: [source] }
    }
    const named = stableResourceLinks ? namedLearningResources(q, groups) : []
    const learning = Boolean(named.length) || /资料|复习|练习|网课|教材|笔记|学习资源/.test(q)
    const credential = credentialQuestion(q)
    if (asksNewTransit(q)) {
      const window = openingWindow(q, now)
      if (window === null)
        return { text: '你想核对哪一天开通的公交线路？请告诉我一个日期。', sources: [] }
      const routeNumbers = openingRouteNumbers(q)
      const notices = published.filter((item) => {
        if (item.kind !== 'affair' || !relevantNoticeDates(item.content, now, window))
          return false
        const statement = [item.content.title, item.content.summary, item.content.originalText].filter(Boolean).join('\n').normalize('NFKC')
        const announcedRoute = /(?:增开|开通|新开|新增)[^。,;\n]{0,12}(?:公交|巴士|接驳[车线]|快线|专线|\d+(?:路|号线))|(?:公交线路|公交线|巴士线路|接驳[车线]|\d+(?:路|号线))[^。,;\n]{0,12}(?:开通|增开|新开)/
        if (!/公交|巴士|接驳[车线]/.test(statement) || !announcedRoute.test(statement))
          return false
        const openingLine = /(?:增开|新增|新开通?|开通)(?:一条)?(?:公交(?:线路?)?)?\s*([a-z]?\d{1,5}[a-z]?)\s*(?:路|号线)|([a-z]?\d{1,5}[a-z]?)\s*(?:路|号线)(?:公交)?(?:将|拟|即将|正式)?(?:增开|新增|新开|开通)/gi
        const numbered = Array.from(statement.matchAll(openingLine), match => (match[1] || match[2])!.toLowerCase())
        return routeNumbers.every(number => numbered.includes(number))
      })
      const sources = notices.flatMap(item => reference(item) ?? []).slice(0, 4)
      if (!sources.length)
        return { text: '当前公开资料没有能确认这个时段开通新公交线路的公告，请向运营方核实。', sources: [] }
      const notice = notices[0]!
      const excerpt = sources.length === 1 ? notice.content.summary || materialTitle(notice) : '有多份相关公告，请选择对应线路。'
      return { text: `${excerpt}\n具体开通日期和线路请核对下方公告原件。`, sources }
    }
    const lines = numberedLines(q)
    if (lines.length > 1)
      return { text: '你想先核对哪条线路？请告诉我准备乘坐的线路号。', sources: [] }
    const line = lines[0]
    if (!line && /[和跟比与再].+哪[个家]/.test(q)) {
      const comparison = compareServiceHours(q, published, reference)
      if (comparison)
        return comparison
    }
    const prior = previousService?.capability === 'hours' ? previousService : undefined
    const parcelQuestion = prior?.choices && parcelChoice.test(q) ? prior.subject : ''
    const capability = !parcelQuestion && !line && !credential && serviceCapabilityAnswer(q, published, reference, previousSourceId, previousService)
    if (capability)
      return capability
    const previous = previousSourceId ? byId.get(previousSourceId) : undefined
    const mealChange = /^(?:那|改问)?(?:早上|中午|晚上)[这那一]?顿(?:比(?:早上|中午|晚上)[早晚][,，]?)?(?:开始|结束)?的?(?:时间|时候|几点)?[呢吗呀?。]*$/.test(q)
    const meal = previous?.kind === 'service' && previous.content.category === 'dining'
      && (mealChange ? q : mealFollowup(q, previousQuestion))
    const followup = !line && (meal ? 'hours' : contextualQuestion(q))
    if (followup) {
      const item = previous
      const source = item && reference(item)
      if (previousSourceId && !source && followup !== 'arrival')
        return { text: '刚才的资料已无法核对，请重新查询当前的服务点。', sources: [] }
      if (followup === 'arrival') {
        if (item?.kind === 'service' && item.content.category === 'transport' && source)
          return { text: sourceAnswer(item, q, now), sources: [source], tripContext: previousTrip?.materialId === item.id ? previousTrip : undefined }
        return { text: '你在等哪条线路？请告诉我车次或站点名称。', sources: [] }
      }
      if (followup === 'hours' || followup === 'phone') {
        if (!item || !source || item.kind !== 'service' || item.content.category === 'transport')
          return { text: '你想查哪个服务点？请告诉我地点名称。', sources: [], serviceContext: followup === 'hours' ? { capability: 'hours', subject: q } : undefined }
        if (followup === 'phone')
          return { text: detailAnswer(item, 'phone'), sources: [source] }
        const room = previousService?.materialId === item.id && roomName.exec(previousService.subject)?.[0]
        const hint = room && !source.title.includes(room) ? `以下是${source.title}整体时段，无法据此确认${room}是否开放。\n` : ''
        const serviceContext = previousService?.capability === 'hours' && previousService.choices?.includes(item.id) ? previousService : undefined
        return { text: hint + sourceAnswer(item, `${meal || q}开放时间`, now), sources: [source], serviceContext }
      }
      if (!item || !source)
        return { text: '你想查哪个地点的开放时间？请告诉我地点名称，重名时也请注明校区。', sources: [] }
      return { text: weekendAnswer(item, weekendDays(q)), sources: [source] }
    }
    const boarding = boardingAnswer(question, published, reference, now, previous, previousQuestion, previousTrip)
    if (boarding)
      return boarding
    // A directory hit may mention the same gate, landmark, or destination.
    // An explicit service number must still match the actual published route.
    const matchingResults = (term: string) => search(term, now).filter(result => !line || matchesTransitLine(byId.get(result.sourceId), line))
    const registration = examRegistrationDeadline(q)
    let results = parcelQuestion ? [] : matchingResults(registration || question)
    // A prefix like 学校 is not enough to distinguish two services sharing a name.
    const brand = results.length === 1 && requestedBrand(byId.get(results[0]!.sourceId), q)
    if (brand) {
      const shared = matchingResults(brand).filter(r => requestedBrand(byId.get(r.sourceId), q) === brand)
      if (shared.length > 1)
        results = shared
    }
    // A course or a seminar mentioned in the question has its own deadline.
    if (registration) {
      results = results.filter(result => result.type === 'student-affair' && result.relevance >= 2)
      if (!results.length)
        return { text: '学习资料不能确认本次报名截止时间，请核对学校当期考试报名通知。', sources: [] }
    }
    let period = ''
    if (!results.length && !line && (parcelQuestion || campusPickupTime(q))) {
      const stops = published.filter(row => row.kind === 'service' && row.content.category === 'express' && (!prior?.choices || prior.choices.includes(row.id)))
      results = stops.flatMap(row => reference(row) ?? [])
      if (prior?.choices && !results.length)
        return { text: '刚才的选项里已无法核对驿站资料，请重新查询。', sources: [] }
      if (prior?.choices)
        period = pickupPeriod(q, prior.subject, previousQuestion)
      if (results.length > 1)
        return { text: '你想去哪个驿站取件？', sources: results.slice(0, 4) }
    }
    if (!results.length) {
      const terms = new Set<string>()
      const purpose = servicePurpose(q, !!prior?.choices)
      if (purpose)
        terms.add(purpose)
      // A procedure can be named as “证件补办” or asked as “补办证件”.
      const procedure = /补办(\p{Script=Han}{1,8}?[卡证])/u.exec(q)?.[1]
      if (procedure)
        terms.add(`${procedure}补办`)
      const contest = /^([\p{Script=Han}\da-z×·]{2,36})[这那][场个]?(?:比赛|竞赛|赛事|黑客松)/u.exec(q)?.[1]
      if (contest)
        terms.add(contest)
      if (asksAboutPrinting(q)) {
        for (const name of ['打印', '文印', '复印']) terms.add(name)
      }
      if (learning) {
        for (const title of named) terms.add(title)
        const topics = stableResourceLinks ? courseResourceTopics(q) : []
        if (topics.length) {
          for (const topic of topics) terms.add(topic)
        }
        else {
          for (const group of groups) {
            const names = [group.canonicalName, ...group.aliases, ...(stableResourceLinks ? group.resources.map(item => item.title) : [])].map(normalizeSearchText)
            const termsInQuestion = names.filter(name => name.length >= 2 && q.includes(name))
            if (termsInQuestion.length) {
              if (stableResourceLinks)
                termsInQuestion.forEach(term => terms.add(term))
              terms.add(normalizeSearchText(group.canonicalName))
            }
          }
        }
      }
      const subjects = q.replace(/请问|本学期|现在|请帮我|今天|支持|可以|在哪儿|在哪里|在哪|还能|有没有|怎么|如何|报名吗|[吗？?，,。]/g, ' ').split(/\s+/)
      for (const word of subjects.filter(t => t.length >= 2 && !/^(?:学校|校园)$/.test(t))) terms.add(word)
      for (const item of published) {
        const name = requestedBrand(item, q)
        if (name)
          terms.add(name)
        if (item.kind === 'service' && item.content.category === 'express' && /快递/.test(q) && q.includes(item.content.name.replace(/校园|驿站/g, '')))
          terms.add(item.content.name)
        const names = [materialTitle(item), ...(item.content.aliases ?? [])]
        for (const name of names) {
          const term = normalizeSearchText(name)
          if (term.length >= 2 && q.includes(term))
            terms.add(term)
        }
      }
      const seen = new Map<string, SearchResult>()
      for (const term of terms) {
        for (const result of matchingResults(term)) {
          if (prior?.choices && purpose && !prior.choices.includes(result.sourceId))
            continue
          const previous = seen.get(result.id)
          const samePrecision = Boolean(previous?.resourceId) === Boolean(result.resourceId)
          if ((result.type !== 'course-resource' || learning) && result.relevance >= 2 && (!previous || (!previous.resourceId && result.resourceId) || (samePrecision && previous.relevance < result.relevance)))
            seen.set(result.id, result)
        }
      }
      results = [...seen.values()]
    }
    const affairMentions = new Map(results.flatMap((result) => {
      const item = result.type === 'student-affair' && byId.get(result.sourceId)
      if (!item || item.kind !== 'affair')
        return []
      const names = [result.title, ...(item.content.aliases ?? [])]
        .map(name => normalizeSearchText(name.normalize('NFKC')))
        .filter(name => name.length >= 2 && q.includes(name))
      return names.length ? [[result.sourceId, names] as const] : []
    }))
    if (affairMentions.size) {
      const mentionedNames = [...new Set([...affairMentions.values()].flat())]
      // An explicitly named edition outranks a different edition that only contains the same short name.
      results = results.filter(result => result.type !== 'student-affair' || affairMentions.get(result.sourceId)?.some((name) => {
        const longer = mentionedNames.filter(other => other.length > name.length && other.includes(name))
        return longer.reduce((remaining, other) => remaining.replaceAll(other, ''), q).includes(name)
      }))
    }
    results.sort((a, b) => b.relevance - a.relevance)
    if (!results.length) {
      if (line)
        return { text: '当前公开资料没有能确认这条线路的记录，请核对线路号或向运营方查询。', sources: [] }
      if (/[那这][儿里边家].{0,12}(?:几点|几时|何时)(?:锁门|关门|打烊|开门)/.test(q))
        return { text: '你想查哪个服务点？请告诉我地点名称。', sources: [], serviceContext: { capability: 'hours', subject: q } }
      if (credential)
        return { text: '还没有找到能确认这种证件用法的公开说明。请补充服务点或事项名称。', sources: [] }
      const venue = suggestedService(q, published)
      const proposed = venue && reference(venue)
      if (proposed && venue) {
        const hours = /(?:多晚|几[点时])关/.test(q) && listedServiceHours(venue.content.openingText, q)
        const text = hours ? `如果你问的是${proposed.title}，${hours}` : `你指的是「${proposed.title}」吗？请先确认店名。`
        return { text, sources: [proposed], serviceContext: { capability: 'hours', subject: q, suggestedName: proposed.title } }
      }
      if (/哪[儿里家]|地点|地方/.test(q) && /维修|修理|修.{0,3}[车机脑]/.test(q))
        return { text: '未查到校内维修点，请向校方核实。', sources: [] }
      if (resourcesUnavailable && /课程|学习|网课|教材|复习|练习/.test(q) && learning)
        return { text: '学习资源暂时无法读取，可以稍后再查。', sources: [] }
      const asksForCampusFact = signupEntry.test(q) || noticeFactQuestion(q) || buildingQuestion.test(q)
        || /[去在从]?哪[里儿]?(?:可以|能)?(?:办|补办|领取)|(?:怎么|如何)(?:办理|补办|报名|申请)|[要得须需](?:带|交|提交|上传)(?:什么|哪些|啥)/.test(q)
        || (learning && /有没有|是否有|有.{1,60}(?:吗|么)[？?。]?$/.test(q))
      const suggestion = !unrelatedToLocalGuide(q) && (!asksForCampusFact || clearlyAsksProductUI(question)) && suggestedProductTopicFor(question)
      if (suggestion)
        return productAnswer(suggestion)
      return { text: missingCampusFact(q) || '当前公开资料里还没有找到能回答这个问题的记录。可以换一个地点名、课程名或事项名再查。', sources: [] }
    }
    const sources = results.filter(r => r.relevance === results[0]!.relevance).slice(0, 4)
    const hoursQuery = /几点|几时|打烊|营业|闭馆|[开关]门|[一二两三四五六七八九十\d]点|[取拿]快递的$/
    if (sources.length === 2 && sources.every(r => r.type === 'campus-service') && sources[0]!.title !== sources[1]!.title)
      return { text: `你想问${sources[0]!.title}还是${sources[1]!.title}？`, sources, serviceContext: hoursQuery.test(q) ? { capability: 'hours', subject: q, choices: sources.map(s => s.sourceId) } : undefined }
    if (sources.length > 1)
      return { text: '找到了几份可能相关的资料，请按地点、校区或事项选一份核对。', sources }
    const first = sources[0]!
    if (first.type === 'course-resource') {
      const group = groups.find(item => item.id === first.sourceId)
      const pending = group?.resources.some(item => (!first.resourceId || first.resourceId === item.id) && item.status === 'pending')
      return { text: `${first.resourceId ? '已找到这条学习资源，可以点开核对来源和适用章节。' : `${first.title}的辅助学习资料可从下方课程目录打开。`}${pending ? '资料仍待核实，请留意来源。' : first.resourceId ? '' : '可在目录里查看来源和适用章节。'}`, sources }
    }
    const item = byId.get(first.sourceId)
    const changeVenue = item?.kind === 'service' && item.content.category !== 'transport' && previousQuestion
      && (previousService?.capability === 'hours'
        || (/呢[?。]*$|[取拿领](?:件|快递)(?:那个|的)/.test(q) && hoursQuery.test(previousQuestion)))
    const serviceContext = !previousSourceId && previousService?.capability === 'hours' && previousService.choices?.includes(first.sourceId) ? previousService : undefined
    return { text: item ? sourceAnswer(item, parcelQuestion || (changeVenue ? `${period}${q}开放时间` : q), now) : first.snippet, sources, serviceContext }
  }
  // A route or a follow-up (for example “周日呢”) can bypass the normal hours check.
  return (...args: Parameters<typeof answer>) => {
    const result = answer(...args)
    const source = result.sources.length === 1 ? result.sources[0] : undefined
    const service = source?.type === 'campus-service' && byId.get(source.sourceId)
    if (service && service.kind === 'service' && service.content.dataStatus === 'demo')
      return { ...result, text: '这是本机演示资料，无法据此确认实际服务安排。' }
    return result
  }
}

// Name the missing fact only after neither a published record nor a guide answered it.
function missingCampusFact(q: string, campus = '') {
  if (/宿舍|寝室/.test(q) && /报修|维修工单/.test(q))
    return `现有资料还不能确认${campus}宿舍报修入口和工单进度，请向宿管或学校后勤核实。`
  const diploma = /毕业证|学位证/.exec(q)?.[0]
  if (diploma && /寄|快递|收件/.test(q))
    return `这里没有可核实的${diploma}邮寄流程或申请入口。请查学校离校通知，或向学院核实。`
  if (/[转换]专业|专业转[入出走]/.test(q) && /绩点|gpa|条件|门槛|资格|原[话文]|政策|要求/.test(q))
    return '现有资料没有转专业通知原文，无法确认绩点要求或申请资格。请核对学校当年正式通知。'
  if (/示例|演示(?!文稿)/.test(q) && /奖学金|[比竞]赛|考试报名/.test(q) && /日期|时间|截止|来得及|错过|进行中|材料|流程/.test(q))
    return demoAffairHint(q)
  const subject = /奖学金|助学金|学生证|校园卡/.exec(q)?.[0]
  if (subject) {
    const item = /截止|最迟|最后一天/.test(q) ? '截止日期' : /挂失/.test(q) ? '挂失流程' : /补办|办理|申请/.test(q) ? '办理材料和流程' : ''
    if (item)
      return `现有资料还不能确认${campus}${subject}的${item}。请查看学校当期正式通知，或向辅导员核实。`
  }
  if (/打印店|打印点|文印店|文印室/.test(q) && /几楼|几层|位置|[在去]哪|哪[儿里栋]/.test(q))
    return `现有资料还不能确认${campus}打印店的具体位置。请向校内工作人员核实楼栋和楼层。`
  if (buildingQuestion.test(q))
    return '现有资料还不能确认具体楼栋和楼层，请向校内工作人员核实。'
}

export function createCampusAnswerer(directory: readonly CampusMaterial[], academicAccess?: AcademicAccess, groups: readonly CourseResourceGroup[] = COURSE_RESOURCE_GROUPS, stableResourceLinks = false, resourcesUnavailable = false) {
  // Keep the editable verification flags in storage, never in the local answerer's evidence.
  const published = directory.filter(row => row.state === 'published').map(row =>
    row.kind === 'service' && isWorkshopMaterial(row.id)
      ? { ...row, content: { ...row.content, dataStatus: 'demo' as const } }
      : row)
  const answer = createDirectoryAnswerer(published, groups, stableResourceLinks, resourcesUnavailable)
  const scopes = createCampusScopes(published)
  return (question: string, now = new Date(), previousSourceId?: string, previousQuestion?: string, previousTrip?: TripContext, previousCampus?: CampusContext, previousService?: ServiceContext, previousResourceId?: string): CampusAnswer => {
    const q = normalizeSearchText(question)
    if (!q)
      return { text: '', sources: [] }
    const boundary = campusBoundaryReply(question)
    if (boundary)
      return { text: boundary, sources: [], boundary: true }
    const guidance = privateGuidance(q, academicAccess)
    if (guidance)
      return guidance
    const channel = requestedAppDeliveryChannel(q)
    if (channel)
      return { text: `当前版小程序手册没有提供这项${channel}推送的设置方法，暂时无法确认可以开通。`, sources: [] }
    // The app feedback form can save locally. The material correction inbox is a separate page.
    if (/意见反馈/.test(q) && /[没未](?:接通|连接)|本机保存|保存到本机/.test(q) && /送[达过到]|[收接]得?到|提交|发送/.test(q))
      return { text: '「我的 → 意见反馈」提示仅保存到本机时，内容还没有送达维护者。请在共享收件箱接通后重新提交。', sources: [] }
    const missingTarget = unclearProductChange(q)
    if (missingTarget)
      return { text: missingTarget, sources: [] }
    const namedEvent = calendarTitleAnswer(question)
    if (namedEvent && createExactMaterialLookup(published)(question).size)
      return answer(directoryQuery(question), now)
    const calendar = namedEvent ?? answerCalendarQuestion(q, now, previousSourceId, previousQuestion)
    if (calendar)
      return calendar
    const learningAnswer = answerCourseResourceQuestion(question, groups, stableResourceLinks, previousSourceId, previousQuestion, previousResourceId)
    if (learningAnswer)
      return learningAnswer
    const namedResource = stableResourceLinks && namedLearningResources(q, groups).length > 0
    const topic = credentialQuestion(q) || asksNewTransit(q) || namedResource || examRegistrationDeadline(q) ? undefined : localProductTopicFor(question)
    if (topic)
      return productAnswer(topic)
    const scope = scopes.lookup(question, previousQuestion, previousCampus)
    if (!scope)
      return answer(question, now, previousSourceId, previousQuestion, previousTrip, previousService)
    const campusContext = { campus: scope.campus, question: scope.topic }
    if (scope.campus.includes('、'))
      return { text: `你提到了${scope.campus}。想先核对哪个校区的资料？`, sources: [], campusContext }
    if (!scope.question)
      return { text: `你想查${scope.campus}的哪个地点或事项？`, sources: [], campusContext }
    const matches = scopes.records(scope.campus)
    if (matches.length) {
      const result = createDirectoryAnswerer(matches, groups, stableResourceLinks, resourcesUnavailable)(scope.question, now, previousSourceId, previousQuestion, previousTrip, previousService)
      if (result.serviceContext || (result.sources.length && result.sources.every(source => source.type !== 'course-resource')))
        return { ...result, campusContext }
    }
    return { text: missingCampusFact(scope.question, scope.campus) || `当前已发布的资料里，没有能确认${scope.campus}这件事的记录。可以告诉我具体地点、事项名称，或更正校区。`, sources: [], campusContext }
  }
}
