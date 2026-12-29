import type { CampusAnswer } from './answers'
import guide from '../../../cloudfunctions/communityApi/lib/campus-product-guide.json' with { type: 'json' }
import { clearlyAsksProductUI, findProductGuideTopic, mayConsultProductGuide, suggestProductGuideTopic } from '../../../cloudfunctions/communityApi/lib/campus-product-match.mjs'
import { otherPlatformAction } from '../../../cloudfunctions/communityApi/lib/campus-request-scope.mjs'
import { asksAboutReceivedPrivateReply, asksForOthersPrivateMessages, keepsAccountOrInboxLocal } from '../../../cloudfunctions/communityApi/lib/campus-sections.mjs'
import { appFeedback, asksOwnGroup, asksToChangeOthersLostPost, cancelOnce, customWeeks, followedOnHome, groupHint, guideExcerpt, isTaskStep, lostStatus, memberGuide, noBallot, noticeFact, otherCourseOwner, otherTaskApplication, outsideCourseEdit, postRecovery, productNavigation, publicReplyChange, sharedInvite, stayPrivate, taskContactQuestion, taskGuide, taskStep, weekHint } from './product-navigation'

export { clearlyAsksProductUI, mayConsultProductGuide }

const tabPages = new Set(['/pages/index', '/pages/campus', '/pages/publish', '/pages/assistant/index', '/pages/profile'])
const messageTopic = 'my-messages'
const privateTopic = 'private-reply'
const communityTopic = 'community-help'
const agendaTopic = 'personal-agenda'
const availabilityTopic = 'common-availability'
const occurrenceTopic = 'timetable-occurrence'
const feedbackTopic = 'product-feedback'
const correctionTopic = 'material-feedback'
const proposalTopic = 'material-proposal'
const outsideFeedback = /(?:同学|同桌|[室舍]友|他人|别人|[他她])(?:提交|发过)?的(?:意见)?反馈|[向给](?:店主|店家|商家).{0,5}(?:反馈|反映)|(?:反馈|反映)给(?:店主|店家|商家)/
const outsideProposal = /杂志|报社|公众号|校外|网站|网页|代投|[替帮代](?:别人|他人|同学)|帮我查|(?:同学|[室舍]友|别人|他人|[他她])的?(?:投稿|待审稿|退回稿)/
const affairTopic = 'student-affairs'
const reviewTopic = 'shop-reviews'
const timetableTopic = 'timetable'
const semesterTopic = 'timetable-semester'
const assistantTopic = 'assistant-search'
const accessTopic = 'community-access'
const calendarTopic = 'calendar'
const homeTopic = 'home-layout'
const favoriteTopic = 'my-favorites'
const learningTopic = 'learning-resources'
const publicationTopic = 'publishing-messages'
const localOnly = new Set([feedbackTopic, privateTopic, proposalTopic, reviewTopic])
const mixed = /顺便|另外(?![一两三四五六七八九十\d]+[条项件])|同时(?!段)|还想问|再帮我/

type FollowUpStep = 'entry' | 'next' | 'personal' | 'back' | 'privateReply' | 'markAllRead' | 'selectedDate' | 'undo' | 'leaveChange' | 'otherCourse'
type FollowUpKind = FollowUpStep | 'save' | 'addCourse' | 'customWeeks' | 'group' | 'stuck' | 'unsupported' | keyof typeof articleSteps | NonNullable<ReturnType<typeof taskStep>>
type FollowUpHint = string | { text: string, route?: string }
export type ProductTopic = typeof guide.topics[number] & { followUp?: Partial<Record<FollowUpStep, FollowUpHint>> }

export interface ProductContext {
  topicId: string
  revision: number
  lastFollowUp?: FollowUpKind
  taskThread?: 'invited' | 'task'
}
export interface ProductLink extends ProductContext {
  title: string
  source: string
  version: string
  route: string
  isTab: boolean
}

export function productTopicFor(question: string) {
  if (asksAboutReceivedPrivateReply(question) && !asksForOthersPrivateMessages(question))
    return guide.topics.find(topic => topic.id === messageTopic)
  const topic = findProductGuideTopic(question, guide)
  if (topic?.id === communityTopic && otherTaskApplication(question))
    return
  // A topic-only reply cannot carry the member or publishing destination.
  if (topic?.id === availabilityTopic || topic?.id === communityTopic) {
    const local = productNavigation(question.normalize('NFKC').replace(/\s+/g, ''))
    if (local?.id === topic.id && local.route !== topic.route)
      return
  }
  // New local workflows must not become model permissions, even if a student
  // types the whole article title or the old matcher sees a material correction.
  if (topic?.id === correctionTopic && (appFeedback(question) || outsideFeedback.test(question)))
    return
  if (topic && !localOnly.has(topic.id))
    return topic
}

export function receivedPrivateReplyAnswer() {
  return productFollowUpAnswer('privateReply', { topicId: messageTopic, revision: guide.revision })
}

export function suggestedProductTopicFor(question: string) {
  const topic = suggestProductGuideTopic(question, guide)
  if (topic?.id === availabilityTopic && !/空[档闲当]|有空|没课|约[课时]|邀[请同]|填报|答复|回的码|汇总|[选找凑]时间|班组|时段|教室/.test(question))
    return
  return topic
}

export function unrelatedToLocalGuide(q: string) {
  return /(?:[替帮代]我|代为).{0,5}(?:发|转告|回复).{0,4}微信/.test(q)
    || /(?:退款|付款|收款|支付|兑换)码|(?:同桌|同学|舍友|室友|他人|别人|[他她]的).{0,8}(?:连续签|漏签|没签到|签到记录|[春秋]季的?课)|(?:学习通|钉钉|考勤|课堂).{0,8}(?:连续签|打卡)/.test(q)
    || (/投票/.test(q) && /选举|竞选|班委|评选|选秀|微信群|腾讯文档/.test(q))
    || (/答复码|邀请码/.test(q) && /选课|注册|招新|教务|选举|腾讯会议/.test(q))
    || (/微信|学习通|公众号/.test(q) && /复制搜索词/.test(q))
    || otherPlatformAction(q)
    || /(?:课程|[调停选补]课)通知/.test(q) || otherTaskApplication(q)
    || (/链接/.test(q) && /微信|公众号|订单|交易|视频|电影/.test(q) && /维护|反馈|纠错/.test(q))
    || (/近期|关注/.test(q) && /通知/.test(q) && /微信|公众号|学习通|钉钉|近期日程/.test(q))
    || /(?:微信|公众号)[首主]页/.test(q) || (/失物|[找领]回/.test(q) && /银行|挂失|补办/.test(q) && !/帖|发布/.test(q))
    || /招领处|失物处/.test(q)
    || (/微信|微博|抖音|公众号|小红书/.test(q) && /星标|点.{0,3}星|收藏的帖/.test(q))
    || (/回收站/.test(q) && /微信|微博|抖音|相册|电脑|[室舍]友|同学的|他人|别人|[他她]的/.test(q))
    || /(?:[室舍]友|同学|朋友|别人|他人|[他她])的收藏/.test(q)
    || (/资料|材料/.test(q) && /身份证|个人信息|论文|作业|申请资料/.test(q) && /反馈|纠错|报错|有[错误]/.test(q))
    || (/申请材料/.test(q) && !/事务|通知|页面|清单/.test(q) && /提交|收到|交给|交到/.test(q))
    || outsideFeedback.test(q) || mixed.test(appFeedback(q) ? q.replace(/^另外,?/, '') : q) || (/投稿/.test(q) && outsideProposal.test(q))
    || /(?:微信|微博|抖音).{0,6}(?:意见反馈|私密回复|投稿)|(?:朋友|室友|同学|他人|别人).{0,6}收藏的帖|材料.{0,9}(?:盖|通过审核)|(?:查一下|删除).*意见反馈/.test(q)
    || (!postRecovery(q) && /(?:帖子?|回复|评论)(?!通知).{0,8}删除|已删[除了]?的?帖/.test(q))
    || /(?:他人|别人|同学|[室舍]友|同桌|朋友|[他她])的(?:寻物|招领|失物帖)|(?:作业|道题|习题|课后题)的?答案/.test(q)
}

// Only route a request to check the next lesson. An edit or an errand between
// classes is a separate question, even when it mentions the same time.
export function nextLessonLookup(q: string) {
  const request = /下(?:[一1]?[节堂]课?|次上课)(?:[的是要该去到在]|教室|时间|上课地点|上课|上){0,4}(?:哪(?:[里儿间个门]|一间|一门)?|几点|几时|什么时候|什么课|什么地方)(?:[上看课]|上课|教室|开始|查看)?[呢呀啊嘛?。！!]*$/u
  const text = q.normalize('NFKC').replace(/\s+/g, '')
  // A subject can sit between “下节” and the room question. Require a
  // classroom or an explicit lesson verb so errands and edits stay separate.
  const room = /(?:[下这上][一1]?|第[一二三四五六七八九十\d]{1,2})[节堂](?![^,。!?]*(?:考试|补考|安排|自习|改到|调到))[^,。!?]{0,12}?(?:哪[一个间]{0,2}教室(?:上课?)?|哪[儿里]?上课?|教室在哪[儿里]?)[呢呀啊嘛?。!]*$/u
  const match = request.exec(text) ?? room.exec(text)
  if (!match)
    return
  const subject = match.input.slice(0, match.index).replace(/^(?:[室舍]友|同学|朋友)说/, '')
  if (/同桌|同学|室友|舍友|他人|别人|朋友|[他她]/.test(subject))
    return 'other'
  if (/教务|学校|校方|排课/.test(subject))
    return 'academic'
  if (/^(?:请问|帮我看看?|我想知道)?(?:我的?|本[机地]课表[里上]?的?)?$/.test(subject))
    return 'local'
  return 'unclear'
}

const clearCommunity = /清[空理掉]|删[掉除]/
const leaveDemo = /解绑|哪[里儿]?退|退[出掉]/

// An account or demo label can look like a request for a record. Only match
// how the demo works or how to manage a local semester, never a lookup.
export function localAccountOperation(q: string) {
  const demo = q.replace(/演示同学[甲乙]?的?课[程表]?/g, '演示课表')
  if (mixed.test(q) || /同桌|[室舍]友|朋友|同学(?![甲乙])|别人|他人|[他她]的|调取|几分|多少|学校规定|校园网|教务系统|自动|同步|导[入出]|[查:：=]|\d{4}/.test(demo))
    return
  if (demo !== q && /成绩|电话|学号|联系方式/.test(q))
    return
  if (/本[地机]|这台(?:设备|手机)/.test(q) && /社区数据/.test(q) && clearCommunity.test(q)
    && !/微信|云端|替|代删|帮我删|账号|注销/.test(q)) {
    return accessTopic
  }
  if (/演示(?:[账帐]号)?登录/.test(q) && /填|用|真实|虚构/.test(q))
    return 'campus-account'
  if ((/演示(?:身份|课表|成绩)/.test(demo) && (leaveDemo.test(q) || /保留|手填|虚构|真实|[是算]我|本人/.test(q)))
    || /同学[甲乙].*(?:排课|成绩).{0,4}[是算]我/.test(q)) {
    return 'academic-access'
  }
  if (/课程?表/.test(q) && !/教务|学校|成绩|考试|密码|学号/.test(q) && /备份|学期.*切回/.test(q))
    return semesterTopic
}

function studentAction(q: string) {
  const account = localAccountOperation(q)
  if (account)
    return account
  if (keepsAccountOrInboxLocal(q) || /代[办交签发]|替我|学校规定|导出|批量|他人的|别人的|[室舍]友的|同桌的/.test(q))
    return
  if (appFeedback(q))
    return feedbackTopic
  if (/投稿/.test(q) && !/查.*通过/.test(q) && /想|如何|怎么|提交|草稿|退回|打回|待审|撤回|第一步|备注|选哪类|类型/.test(q))
    return proposalTopic
  if (/推荐.{0,6}资料库/.test(q) && /讲义|教程|公开课/.test(q))
    return proposalTopic
  if (/门店评价|我的评价/.test(q) && /自己|我|查看|分享/.test(q))
    return reviewTopic
  if (/回(?:复|给)?我的私密(?:消息|回复)/.test(q))
    return messageTopic
  if ((/私密回复|私密发送|待选同学|仅双方可见/.test(q) && /选|怎么(?:发|私密回)|发送|设成/.test(q))
    || (/帖子|楼主|留言/.test(q) && /只回[复给]|单独回|私下回/.test(q))
    || (/回复框/.test(q) && /只想?[让给]?(?:那位|一位|一个|对方)(?:同学)?(?:看[见到]|可见)/.test(q))) {
    return privateTopic
  }
  if (/通知/.test(q) && /删/.test(q) && /消息|评论通知|互动通知|回复通知/.test(q) && !/微信|推送/.test(q) && !asksToMarkInboxRead(q))
    return messageTopic
  if (/收藏/.test(q) && /帖子|原帖/.test(q) && /换.{0,3}(?:机|手机|设备)|同步|跟过来/.test(q))
    return favoriteTopic
  if ((/回收站/.test(q) && /帖/.test(q)) || /(?:我|自己).{0,6}发过的帖/.test(q))
    return publicationTopic
  if ((/社区/.test(q) && /开通|在哪开/.test(q) && /评论|发帖/.test(q))
    || (/数据与隐私/.test(q) && /删除|清掉/.test(q))) {
    return accessTopic
  }
  if (/材料.*(?:打.{0,2}[勾钩]|[勾钩]选|勾完)|报名截止.*比赛日|(?:比赛|竞赛).*演示.{0,12}日期|(?:事务|办事指南).*(?:改期|修订|复制链接)|(?:栏目|入口).*找通知/.test(q))
    return affairTopic
  if (/日程.*(?:改时间|改期|日历|移出|每周)|待办.*完成.{0,16}(?:[撤改]|恢复)|活动帖.*日程|校园墙.*(?:讲座|活动).{0,12}点哪/.test(q))
    return agendaTopic
  if (/教室.*(?:资料不足|活动草稿)|活动草稿.*教室|(?:班|专业|大家|大伙).{0,20}都(?:有空|没排课|没课)/.test(q))
    return availabilityTopic
  if (/校历.*[点选跳].{0,12}[看查找].{0,7}课/.test(q))
    return calendarTopic
  if ((/组/.test(q) && /课|专业/.test(q) && /区别|预览|分不清|差异/.test(q) && !/作业/.test(q))
    || (/[单双]周/.test(q) && /添加|录|填/.test(q) && /课/.test(q))
    || (/课表/.test(q) && asksToAddCourse(q))) {
    return timetableTopic
  }
  if (/(?:节课|课次|课程详情).*(?:讲义|教材)|课程讨论.*怎么发|课程资料.*(?:提问|发.{0,3}问题)|小程序.*[找进].{0,5}复习资料/.test(q))
    return learningTopic
  if (/校园服务|资料|地点/.test(q) && /报错|纠错|反馈/.test(q) && /写错|有误|不对|私下|私密/.test(q))
    return correctionTopic
}

function localWorkflow(q: string) {
  if (nextLessonLookup(q) === 'local') {
    const next = /下(?:[一1]?[节堂]|次上课)/.test(q) ? '首页「下一节课」或「下次上课」可看日期、时间和教室。' : ''
    return { id: timetableTopic, body: `${next}打开课表，选教学周和日期，点课程核对教室。临时调课请核对老师的最新通知。` }
  }
  if (/校历/.test(q) && /选|点|日期/.test(q) && asksWhereToSeeSelectedDay(q)) {
    const calendar = guide.topics.find(topic => topic.id === calendarTopic)
    if (calendar?.followUp?.selectedDate)
      return { id: calendar.id, body: calendar.followUp.selectedDate }
  }
  // The assistant, a community post and a support request each have their own draft.
  const action = studentAction(q)
  if (action)
    return action
  if (/(?:浮窗|小窗|悬浮).{0,24}(?:助手页|展开|接着问|继续问)/.test(q) && /小粤|助手|展开对话/.test(q))
    return assistantTopic
  if (/发帖|帖子|发动态|发布页/.test(q) && /(?:草稿|保存|仅).{0,5}本机/.test(q) && !/收藏|私密|评论|回复/.test(q))
    return publicationTopic
  if (!/推送|微信|手机|他人|别人的|(?:同桌|同学|[室舍]友|朋友|[他她])的(?:站内通知|消息|收件箱)/.test(q)) {
    if (/一键已读/.test(q) || (/消息|互动提醒|站内通知/.test(q) && asksToMarkInboxRead(q))) {
      const inbox = guide.topics.find(item => item.id === messageTopic)
      if (inbox?.followUp?.markAllRead)
        return { id: inbox.id, body: inbox.followUp.markAllRead }
    }
    if (/小程序.{0,8}系统通知|回我的评论.{0,8}消息|消息.{0,8}(?:分类|互动)/.test(q))
      return messageTopic
  }
  if (/资料纠错|反馈资料错误/.test(q) && /处理|回[复执]|维护者|写/.test(q))
    return correctionTopic
  if (/互助任务|任务帖/.test(q) && /在哪申请|怎么申请|如何申请/.test(q))
    return communityTopic
  if (/收藏.{0,6}帖子.{0,4}取消/.test(q))
    return favoriteTopic
  if (!/学校|教务|审批|全班|别人|同学|同步|导入|公告|通知/.test(q)) {
    if (/课|[这那][堂节]/.test(q) && /停掉?一[次回]|停课.{0,16}(?:恢复|找回)|[换改].{0,8}教室.{0,8}(?:照旧|不变)/.test(q))
      return occurrenceTopic
    if (/自己.{0,4}空白?课表|专业列表.{0,8}没.{0,8}自己|没开通社区.{0,12}课排/.test(q))
      return timetableTopic
    if (/每周.{0,3}记.{0,18}(?:重复|填.{0,2}遍)/.test(q))
      return agendaTopic
  }
  if (/教务|学校|老师|考试|申请|审批|通知|公告|报名|考勤|缺勤|代签|补签|自动|替我|导出|批量|发给|打印|同步|隐私|私人|电话|学号|成绩|同桌|室友|舍友|他人|别人|同学的|[他她]的|几[点号]|什么时候|哪天(?!能看)/.test(q))
    return
  if (!/浏览器|微信|官网|网页|网站|快递|作业|论文|删除|付款|选修|退课|选课|公交|\d{3}/.test(q)) {
    if (/底栏|(?:下[边方]|底部)的?[五5]个?(?:标签|栏目|入口|图标)/.test(q) && /什么用|干嘛|负责什么|做什么|有[啥何]用/.test(q))
      return 'getting-started'
    if (/[首主]页.{0,10}(?:重新?排|还原|恢复默认|回到原样|变回|校园动态.{0,3}藏)/.test(q)
      || /(?:常用工具|首页.{0,5}快捷).{0,10}(?:满|挪|占[了满]|换一个)/.test(q)) {
      return homeTopic
    }
    if (/(?:回答|答案|答复|回复).{0,8}(?:出处|原文|来源|引用的资料)/.test(q) && /看|核对|点开|打开|有.{0,6}吗/.test(q))
      return { id: assistantTopic, body: '回答下方有资料名时，点开就能核对原文。没有列出资料时，请补充具体地点、课程或事项再查。' }
    if (/(?:搜[索完过]|查完资料).{0,10}[切换改].{0,4}(?:问答|问小粤|问助手)/.test(q))
      return { id: assistantTopic, body: '从「查校园」返回首页，点底栏「助手」，输入问题后点「发送」。' }
    if (/(?:助手|小粤).{0,8}(?:补充?|哪个|哪一处)校区/.test(q) && /输入|打字|回[复校]|怎么回|继续|接着/.test(q))
      return { id: assistantTopic, body: '小粤刚问你哪个校区时，可以直接回复完整校区名。中间问过别的问题，请把校区和原问题一起发来。' }
    if (/(?:同一?时[间段]|重叠).{0,8}[门节的]课|门课.{0,6}重叠/.test(q) && /点|选一门|怎么选/.test(q))
      return { id: timetableTopic, body: '在周课表点标有「重叠」的课程块，再从「同时段的课程」选一门查看详情。' }
    if (/周(?:视图|课表)/.test(q) && /[点切看].{0,8}(?:当天|当日)的?(?:安排|日程)/.test(q))
      return { id: timetableTopic, body: '在周课表选好教学周，点表头的日期就能看那天的课程安排。' }
    if (/设施(?:列表|目录)/.test(q) && /打开|点进|进入|怎么进|详情/.test(q))
      return 'places-services'
    if ((/公开课|网课|课程资源/.test(q) && /网址|链接|地址/.test(q) && /复制/.test(q))
      || /课程?表.{0,10}[找进看].{0,4}配套(?:学习)?(?:资源|资料)/.test(q)) {
      return learningTopic
    }
    if (/资料.{0,8}(?:写漏|少写|遗漏|有误)/.test(q) && /私下|悄悄|私密|报错|纠错/.test(q))
      return correctionTopic
    if (/(?:纠错|反馈).{0,8}[没未](?:接通|连接)/.test(q) && /送[达过到]|[收接]得?到|能[否不]?发|提交/.test(q))
      return { id: correctionTopic, body: '共享收件箱未接通时，资料纠错暂不能送达维护者。若你用的是「我的 → 意见反馈」，页面提示仅保存到本机时，维护者也收不到。' }
  }
  const how = /怎么|怎样|如何|哪[里儿]|[在从去点]哪|能不能|能否|可以|我想|选什么|能.{0,12}[吗么]/.test(q)
  if (/(?:江粤周边|周边目录|校外去处)(?:的?(?:入口|目录))?(?:[从在]哪[里儿]?|怎么)点?(?:进去?|开|打开|查看|看[啊呢呀?。!]*$)/.test(q))
    return 'nearby-places'
  if (how && /本机课表|本地课表/.test(q)) {
    if (/[开建创]个?新学期|新建.{0,4}学期/.test(q))
      return semesterTopic
    if (/手[动工].{0,4}(?:添加|录入|加).{0,6}(?:选修|必修|个人)课/.test(q))
      return timetableTopic
  }
  if (how && /学习资源/.test(q) && /入口|怎么进|从哪里进/.test(q) && /小程序|江粤校园/.test(q))
    return learningTopic
  if (how && /(?:调休|补课|放假)[^?。!]*(?:从哪|在哪|哪里).{0,6}[翻看查]校历[呢呀啊吗?。!]*$/.test(q))
    return calendarTopic
  if (how && /校园墙/.test(q) && /给我.{0,4}(?:评论|留言|回复)/.test(q) && /消息入口|看消息/.test(q))
    return messageTopic
  if (/课程?表|[节门堂调停]课|(?:周[一二三四五六日天]?|星期[一二三四五六日天]?|今天|明天)的课/.test(q)) {
    const once = /只[调改停]课?(?:本次|这回|这?一[回次节堂])|(?:临时|本次|一次|这[节堂])(?:调|停|改期)|[节堂]课.{0,4}改期/.test(q)
    const keepWeeks = /(?:其他|别的|后面|以后)几?周(?:不[变动改]|照旧)|不(?:动|影响)(?:以后|其他|别的|后面)几?周/.test(q)
    if ((once && (how || /课表|还原|撤[回销]|改回|恢复/.test(q))) || (keepWeeks && /[停调挪改]|移到|换教室/.test(q)))
      return occurrenceTopic
    if (/[春秋]季|学期/.test(q) && /课程?表/.test(q) && /(?:设[为成]|切[换到]).{0,4}(?:当前|现在)|(?:旧|原来|以前|上个?学期).{0,6}课.{0,8}(?:还在|留着|保留|覆盖|丢失)/.test(q))
      return semesterTopic
  }
  if (!how)
    return
  const votes = /(?:大家|组员|大伙|成员|同学们).{0,5}[选填报].{0,4}(?:时段|时间)/.test(q)
  if ((votes && /汇总|合并|统计/.test(q)) || /(?:收到|拿到|收取|粘贴).{0,4}答复码|答复码.{0,8}(?:粘贴|收取|汇总|怎么用)/.test(q))
    return availabilityTopic
  if (/连续签[过了到]?.{0,4}(?:几天|多少天|天数)|[主首]页.{0,5}打卡.{0,12}记录/.test(q))
    return 'daily-checkin'
  if (/待办.{0,8}勾(?:掉|完成)|要办的.{0,3}事.{0,6}自己记/.test(q))
    return agendaTopic
  if (/校历.{0,12}[换翻].{0,6}月/.test(q))
    return calendarTopic
  if (/校园服务(?:列表|目录).{0,8}(?:点开|打开|进入)/.test(q))
    return 'places-services'
  if (/发布?(?:寻物|招领).{0,6}选什么/.test(q))
    return communityTopic
}

export function localProductTopicFor(question: string) {
  // “另外一门” can select another local course, without combining two requests.
  const q = question.normalize('NFKC').replace(/\s+/g, '').replace(/^另外(?=一门(?:我?自己|手[填动工]|个人).{0,5}课)/, '')
  if (unrelatedToLocalGuide(q))
    return
  const page = /演示/.test(q) && leaveDemo.test(q) ? undefined : productNavigation(q)
  if (page)
    return page
  const operation = localWorkflow(q)
  if (!operation)
    return productTopicFor(question)
  if (typeof operation === 'string') {
    const topic = guide.topics.find(item => item.id === operation)
    // A status named on the first turn uses the same instructions as a follow-up.
    if (topic?.id === proposalTopic) {
      const step = productFollowUpKind(q, { topicId: proposalTopic, revision: guide.revision })
      const body = step && articleStep(step) && followUpHint(topic, step)
      if (typeof body === 'string')
        return { ...topic, body }
    }
    if (topic?.id === proposalTopic && /之前|以前|上次|交过|提交过/.test(q) && /哪|查看|进度/.test(q) && !/新投稿|重新|重投|再投|退回|撤回/.test(q)) {
      const state = guideExcerpt(topic.body, '已收录才进目录')
      if (state)
        return { ...topic, title: '我的 · 投稿进度', body: `投稿开放时，打开「我的 → 我的投稿」。${state}` }
    }
    if (topic?.id === 'academic-access' && /演示/.test(q) && leaveDemo.test(q))
      return { ...topic, title: '我的 · 演示课表与身份', route: '/pages/profile', body: guideExcerpt(topic.body, '虚构学生', '解绑演示身份') ?? topic.body }
    if (topic?.id === accessTopic && /社区数据/.test(q) && clearCommunity.test(q))
      return { ...topic, title: '数据与隐私 · 清理前核对', body: guideExcerpt(topic.body, '删除本人本机社区数据', '意见反馈和截图', '删除本人云端数据', '删除不可撤销') ?? topic.body }
    return topic
  }
  const topic = guide.topics.find(item => item.id === operation.id)
  return topic && { ...topic, body: operation.body }
}

export function productAnswer(topic: ProductTopic): CampusAnswer & { product: ProductLink } {
  return {
    text: topic.body,
    sources: [],
    product: {
      topicId: topic.id,
      title: topic.title,
      source: guide.title,
      version: guide.version,
      revision: guide.revision,
      route: topic.route,
      isTab: tabPages.has(topic.route),
    },
  }
}

export function citedProductAnswer(topicId: string, revision: number) {
  if (revision !== guide.revision)
    return
  const topic = guide.topics.find(item => item.id === topicId)
  return topic && productAnswer(topic)
}

function asksHowToSaveEdits(question: string) {
  const afterEdit = question.replace(/^(?:我|我都|都)?(?:[弄排改摆填]|调整?|设置)(?:完了?|好了?)(?:以后|之后|后)?[,，]?/, '')
  const result = afterEdit.replace(/^我?(?:还要|还得|需要|[要该得])?(?:[点按选](?:什么|哪个|哪[里儿])(?:按钮|选项|键)?|怎么样?|怎样|如何|在哪[里儿]?)?/, '')
    .replace(/(?:刚才的|这[些次个]?)(?:改动|设置|布局|顺序|调整)/, '')
  return /^(?:才[能会算]?|可以|能|会)?(?:把|让)?它?(?:保存|保留|留下|留住|存下|存住|存好|存起来|生效|不丢)(?:下来|起来|来)?$/.test(result)
}

function asksToAddCourse(question: string) {
  // Retrieving someone's records or importing a school timetable is a different operation.
  if (/同桌|室友|舍友|同学的|别人的|他人的|[他她]的|教务|校方|学校|排课|导入|同步|自动|批量|选课|报名|资源|收藏|发帖|发布|成绩|考试|(?:查询?|查看|调取|读取).{0,12}课|有(?:没有|什么)课|上(?:什么|哪[堂门节])课/.test(question) || keepsAccountOrInboxLocal(question))
    return false
  return /(?:添加|新增|新加|补录|录入)[\p{Script=Han}\da-z]{0,8}课(?!表|程表|件)|(?:加上?|录|填入?|补上)(?:一门|那门|这门|新的?|一[节堂]|个人的?|自己的?)?课(?!表|程表|件)|课程?给?[加填录补放](?:进去|入|上去|上|到表里|进表)/iu.test(question)
}

// A subjectless question can inherit the article. Removing only the step and
// ordinary conversational words leaves any newly named object intact.
function onlyDescribesStep(question: string, operation: RegExp) {
  const remaining = question.replace(/请问|需要|必须|非得|一定|可以|这些|那些|它们|怎么|一下子|一下|这样|接下来|然后|接着|应该|位置/g, '')
    .replace(operation, '')
    .replace(/[我那这把都还要得能不该再就会想才行了的给完掉吗呢吧呀啊，,。]/g, '')
  return remaining.length === 0
}

function asksToMarkInboxRead(question: string) {
  const action = question.replace(/不[想要用]?删[除掉]?/g, '')
  if (/删[除掉]|清空(?:收件箱|列表|消息|通知|内容)|屏蔽|退订|关闭通知|不再接收|推送|微信|收藏|课程|成绩|别人的|他人的|(?:单独|只想|只要|仅)[^，,。]{0,5}一条/.test(action) || keepsAccountOrInboxLocal(question))
    return false
  const badge = /红点|角标/.test(question)
  const clear = /消(?:[掉除失]|$)|清(?:[掉除理完零空光]|一下|$)|[清消](?:这些|所有)?(?:红点|角标|未读)|去[掉除]|[弄除]掉/.test(question)
  const bulk = /一[键次起并块]|一口气|全[部都]|全(?=[标清消])|所有|批量|统统/.test(question)
  const markRead = /(?:标记?|[设改变点])[成为]?(?:已读|读过|看过)/.test(question)
  // "未读" already names the state; the student need not say "已读" a second time.
  const unreadItems = /未读|没(?:看过?|点开|读过?)的/.test(question)
  const markUnreadItems = unreadItems && /标记?(?:[完掉了光]|一下|$)/.test(question)
  const openOneByOne = /(?:[挨逐][个条]|一[个条]一[个条]|一[个条][个条]|每一?条).{0,5}(?:[点按看]|打开)/.test(question)
  // An unnamed object can still refer to the inbox, but opening or clearing a named item elsewhere cannot.
  const bareItems = onlyDescribesStep(question, /每一?条|[挨逐][个条]|一[个条]一?[个条]|一次性|一口气|一[并键次起块]|批量|全部|全都|全|点进去|点开|打开|[点看]|变成|标记|已读|清掉|清除|清完|消掉|处理/g)
  return (badge && clear) || (bulk && (markRead || markUnreadItems || (clear && unreadItems)))
    || (openOneByOne && (/未读|红点|通知|消息|提醒/.test(question) || bareItems))
    || (bareItems && bulk && clear)
}

function asksWhereToSeeSelectedDay(question: string) {
  if (/课表|我的课|几节课|课程安排|成绩|考场|座位|室友|舍友|同学的|别人的|报名|办理|截止|开放时间|几[号点]/.test(question) || keepsAccountOrInboxLocal(question))
    return false
  const chosenDay = /选[中了好完]|点[了过完]|选的|所选|点的|[这那某]一?[天日]|(?:其中|指定的?|选的?)一[天日]|当[天日]|日期|日子/.test(question)
  const whereToSee = /哪[里儿边块栏]|哪一?(?:个位置|个地方|个区)|哪[看找]|(?:怎么|如何)(?:[看翻找]|查看|知道|确认)|在哪|没看到|没找到|看不到/.test(question)
  const bareSelection = onlyDescribesStep(question, /选[中了好过完]|点[了好过完]|以后|之后|[前后上下]|哪[里儿边块栏]?|一栏|一块|显示|翻到|[往从到在去看找翻查]/g)
  return (chosenDay && whereToSee && /安排|日程|活动|调休|补课|假期|来源|出处/.test(question))
    || (whereToSee && bareSelection)
}

// Consume only a completed UI step and a transition. A named object left over
// (e.g. "接下来怎么查成绩") starts a fresh request instead of inheriting a guide.
function asksNextStep(q: string) {
  const afterEntry = q.replace(/^我?(?:刚才|刚|已经|已|现在)?(?:点?进[去来]|打开|点开|[填选点]好)了?(?:以后|之后|后)?,?/, '')
  const next = afterEntry.replace(/^(?:然后|接下来|下一步|接着|接下去|再),?/, '')
  if (!next)
    return /^(?:然后|接下来|下一步|接着|接下去)$/.test(afterEntry)
  return next !== q && /^我?(?:还要|应该|[该要得])?再?(?:怎么(?:[办做弄]|操作)|干嘛|做什么|[点按选](?:哪[里儿个]?|什么)(?:按钮|选项|键)?)$/.test(next)
}

function asksToUndoChange(q: string) {
  const action = q.replace(/^我?(?:已经|刚才|刚刚|刚)?(?:手滑|不小心)?(?:[改停点选填弄]错(?:日期)?了?|改完了?|停了)?,?/, '').replace('把它', '')
  return /^(?:还?能|怎么|怎样|如何|能不能|可以|想)?(?:撤销|撤回|还原|恢复|改回[去来]?)(?:这次调整|原来的安排|原来那样|原来|原样)?$/.test(action)
}

function asksAboutPreviousSemester(q: string) {
  if (/原来的|旧的|老的|之前的|旧表/.test(q) && /切回|换回|回去看|在哪切/.test(q) && !/同学|室友|别人|他人|教务|成绩|考试|消息|帖子|日程|备份|页面|界面|手机/.test(q))
    return true
  if (/^我?(?:原来)?(?:怎么|还能|可以|如何)?[切换]回[去来]$/.test(q))
    return true
  const target = q.replace(/^我?(?:怎么|还能|可以|如何)?/, '')
  const earlier = target.replace(/^(?:原来|之前|上个?学期|旧)(?:[录填加建](?:进去|[入过好])?)?的?/, '')
  if (earlier === target)
    return false
  const state = earlier.replace(/^(?:课程?表?|[那这]一?[份个张])/, '')
  return (!state && earlier !== state) || /^(?:(?:会不会|会)?(?:丢[失掉]?|没有?|不见|被?(?:覆盖|清掉|清空))了?|还在(?:不在)?|在哪|还有)$/.test(state)
}

// A short follow-up inherits only a documented step in the current topic.
// Multiple clues must all be present. Remaining fields select guide sentences.
const articleSteps = {
  discussionScope: [learningTopic, [/本机试用/, /发[完出帖]|发布|讨论/, /同学|班|全校|别人/, /看[得不]?[见到]|可见|送达/], '共享公开帖'],
  preview: [homeTopic, /预览(?:一下)?(?:首页|效果)?(?:$|.*(?:算|保存|存上|存好|存起来|生效|改好))|看(?:看|下)?效果$/, '预览首页'],
  hide: [homeTopic, /(?:工具栏|常用工具).{0,8}(?:隐藏|关掉|不显示)/, '始终显示'],
  section: [homeTopic, [/区块|整块|近期事务|校园动态/, /隐藏|关掉|不显示|藏起来/], '首页区块', '保存首页'],
  resetLayout: [homeTopic, [/还原|恢复/, /排列|布局|排序|原样/, /保存|生效|确定|首页|最初|默认/], '恢复默认布局'],
  deviceLayout: [homeTopic, [/(?:另|其他|别的|换).{0,4}(?:设备|手机|平板)|另一台|用平板/, /排列|布局|排序|排好|位置|摆好|保存好/, /同步|自动|会|跟着/], '保存首页'],
  resume: ['assistant-motion', /(?:再|重新|继续|恢复|换回).{0,5}(?:动起来|动效|动画)(?:该?怎么办|怎么[开调弄]|行不行)?$/, '在右上角', '同一个开关'],
  compareGroups: [timetableTopic, [/分组|[两几]个?组/, /不一样|不同|对[照比]|区[分别]|差[别异]|预览/], '点组名', '班级通知'],
  leavePreview: [timetableTopic, [/预览|分组/, /返回|不[选换改]|退出|回去|取消/], '点组名'],
  keepChanges: [timetableTopic, [/个人课|自己[添手加填]|原[有来].{0,5}调整/, /改选|[换改].{0,5}组|清空|保留|丢/], '点组名'],
  parity: [timetableTopic, [/[单双]周/, /(?:怎么|如何|咋)[选填设]|(?:在哪[儿里]?|哪儿|哪里)[点选填设]|[点选]哪[个里儿]/], '添加个人课程'],
  termFields: [semesterTopic, [/开课日期|开课那天|教学周数|开课周一/, /填|选|输入|设置/], '开课周一'],
  termHome: [semesterTopic, /^(?:这样|[切换]回去|[切换]完|设为当前)?首页(?:的?课程?)?也?会?(?:跟着|自动|一起)?(?:变[化动]?|切换|改变)了?$/, '首页跟着切换'],
  nextWeek: [occurrenceTopic, [/停了|停课|改完|调完/, /下(?:周|个?(?:星期|礼拜))|后[面续]/, /还|影响|会|正常/], '只影响本机'],
  skipOnce: [occurrenceTopic, /[这那]一?[次节堂].{0,4}(?:不上|停[了课])|这次.{0,3}取消/, '我的课表', '停这一次', '只影响本机'],
  oneLesson: [occurrenceTopic, [/只[换调改]|临时换/, /[这下本]周/, /[一这那][回次节堂]/], '我的课表', '只改这一次'],
  scope: [occurrenceTopic, /^(?:这样|改完|我?点了?确认,?)?会?把?(?:学校|教务|同班|其他同学|班里其他人|别人).{0,8}[改变][动了]?$/, '只影响本机'],
  retainSemester: [semesterTopic, [/(?:原来|上个?学期|之前|旧)/, /清掉|清空/], '旧学期课程和调整会保留', '切回时'],
  backupSemester: [semesterTopic, [/备份/, /[哪怎]|按钮|留[一下个]/], '本学期备份', '更新当前备份'],
  weekly: [occurrenceTopic, /(?:每周|每个?星期|以后都).{0,5}(?:换教室|改时间|改课|调课|都改(?:怎么|咋|如何))/, '编辑课程'],
  time: [agendaTopic, /全天.{0,3}怎么[关办改]|几点.{0,6}一整天/, '全天'],
  cancelOnce: [agendaTopic, cancelOnce, '确认取消'],
  editOnce: [agendaTopic, [/每周|重复|这条|事项|[这那]一?[次回]/, /只.{0,6}(?:[这本下上]周|[这下]个?星期|[这那]一?[次回])/, /[调改挪]到|只想?改|[改换]时间|编辑|提前|推[迟后]|[早晚].{1,3}小时/], '编辑这次'],
  restoreItem: [agendaTopic, [/[点勾标].{0,5}完成|完成.{0,3}点错/, /手滑|误点|不小心|改回|恢复|撤[销回]/], '误点「完成」'],
  exportOnce: [agendaTopic, [/手机日历/, /重复|每周|[几本后]周|这次|其[他余]周/, /[写加]|同步/], '重复事项只加这次', '不会自动同步'],
  calendarSync: [agendaTopic, [/(?:手机|系统)日历/, /(?:跟着|自动|一起|也会?)[改变]|改期/], '不会自动同步'],
  removeActivity: [agendaTopic, /移出(?:我的?)?日程/, '不删原帖'],
  remind: [agendaTopic, /手机(?:日历)?[也能上设置]*提醒(?:我|一下)?$/, '提醒'],
  onePass: [availabilityTopic, [/[份张]|邀请/, /群里|共用/, /填|大家|每人|所有人|一人/], '下一份邀请'],
  noTimes: [availabilityTopic, [/没[有得]?空|都不行|都去不了|全没时间/, /[交填选答]|确认/], '没有空档时'],
  takeBack: [availabilityTopic, [/答复|看错|填错|发[出过了]|交[了完错回]/, /撤[回销掉]|收回|撤$/], '复制撤回码'],
  invite: [availabilityTopic, [/^邀请|[一这那同][份个张条]?邀请|邀请码|投票/, sharedInvite], '下一份邀请'],
  unanswered: [availabilityTopic, noBallot, '未答不能算能到'],
  replyCount: [availabilityTopic, [/已答|答复码/, /人数.{0,5}[没未不]有?(?:变|更新|增加)/], '收取答复'],
  pendingVotes: [availabilityTopic, /[收答填回].{0,12}(?:全员|都能到|到齐|都同意|汇总|统计$)/, '已答', '时段汇总'],
  expired: [availabilityTopic, /^(?:它|页面|邀请码?)?(?:说|显示|提示)?已?过期/, '邀请过期'],
  member: [availabilityTopic, [/邀请码|被[叫邀].{0,4}填|别人建的|[他她]给的码/, /选时[间段]|怎么填|咋填/], '成员填报'],
  voteCode: [availabilityTopic, [/[拿收]到[了一串份个]*码/, /[贴填]|怎么用/], '成员填报', '当前投票'],
  send: [availabilityTopic, /[选填][好完了](?:时间|时段).{0,9}[给交]|答复码给谁/, '答复码'],
  collect: [availabilityTopic, /(?:统计|汇总).{0,3}没(?:变|更新)/, '收取答复', '时段汇总'],
  audience: [correctionTopic, /^(?:我[交提].{0,6}|(?:共享)?收件箱.{0,6}接通[了后]?,?)?(?:这条)?(?:会给)?(?:普通同学|其他人|别人|(?:别的|其他)(?:学生|同学)).{0,4}看[到见]?(?:这条)?$/, '仅提交者'],
  pending: [correctionTopic, /等待维护者处理/, '还没回复'],
  disconnected: [correctionTopic, [/^(?:反馈|页面|系统|收件箱|[这那][边里]|还是|明明|显示|提示|写着|说是?|[它还,]){0,5}[未没]有?(?:接通|连接共享资料)/, /[收看]到|看见|送达|发出/], '未接通'],
  read: [messageTopic, /进.{0,6}未读.{0,5}(?:没了|消失)/, '标记为已读'],
  unfollow: [affairTopic, /(?:不想|取消|不再)关注(?:这条)?了?$/, '移出近期'],
  follow: [affairTopic, [/截止|按钮|没找到|^(?:怎么|为什么)?不显示/, /加[入到]?近期/], '加入近期'],
  revision: [affairTopic, [/^(?:要是|如果)?(?:[这那]条?|原来的|刚才的)?通知|事务|它|关注的|已经?关注|截止日|加过/, /改了?|修订|有更新/, /哪.{0,4}[看找]|新版|最新版本/], '查看修订'],
  brokenSource: [affairTopic, [/原文|链接/, /失效|[打点]不开|无法打开/, /反馈|反映|纠错|私下|告诉|维护/], '原文打不开'],
  showFollowed: [affairTopic, followedOnHome, '近期事务'],
  registered: [affairTopic, /^(?:我?(?:点了?)?(?:加入近期|关注)[了后]?,?)?[这样我就算已经是能了]*报上?名(?:(?:就算)?成功)?了?没?$/, '不等于报名'],
  contestPlace: [affairTopic, [/^(?:我?这样|我?(?:点了?)?(?:加入近期|关注))/, /(?:能|有了?|得到|算|获得|拿到)(?:参赛(?:名额|资格)|资格参赛)了?没?$/], '不等于报名'],
  accept: [communityTopic, /对方邀请我.{0,3}(?:接|还要|确认)/, '确认接下'],
  applicant: [communityTopic, [/交[过了完]?申请|报[了过]名/, /直接|就[能可]|开始|接下/], '提交申请', '确认接下'],
  handover: [communityTopic, [/确认[之以]?前|[没未]确认/, /交接信息|我的联系方式/, /定向|分享/], '主动分享'],
  lost: [communityTopic, /(?:我|自己).{0,6}(?:丢了|不见了)$|(?:自己|我)[掉丢](?:了|的).{0,14}(?:类型|选哪)/, '我在寻找'],
  pickedUp: [communityTopic, /(?:自己|我)[捡拾](?:到|了).{0,14}(?:类型|选哪)/, '我捡到了'],
  found: [communityTopic, /(?:找到了|找回了|归还了).{0,8}(?:结|关|标记|状态)/, '标记已找回'],
  unavailablePost: [favoriteTopic, /(?:内容|帖子?|收藏).{0,5}(?:不可访问|访问不了|无法访问)/, '不可访问'],
  favoriteDevice: [favoriteTopic, [/(?:换|新).{0,3}(?:手机|设备)/, /收藏|星星|星标/], '收藏保存在本机', '共享社区需'],
  unstar: [favoriteTopic, /取消.*(?:帖|发帖人).{0,10}(?:删|没了|还在)/, '不删原帖'],
  editReview: [reviewTopic, [/改|编辑/, /审|上次通过/], '修改评价'],
  pendingReview: [reviewTopic, [/待审|新[版稿]/, /旧版|仍公开|同学|看[到见]/], '上次通过'],
  removeReview: [reviewTopic, [/评价|两版|公开/, /撤下|撤回|不想.{0,10}公开/], '我的评价', '撤回评价'],
  localReply: [privateTopic, [/本机试用|只有.{0,4}保存|只能.{0,4}保存/, /收[不没得]?到|送达|看[得不]?[见到]/], '本机试用'],
  keepPrivate: [privateTopic, stayPrivate, '打开原帖', '待选同学', '本机试用'],
  visibility: [privateTopic, publicReplyChange, '清空'],
  reported: [privateTopic, [/举报|管理员/, /看|查阅|核查|可见|读到/], '举报'],
  proposalKind: [proposalTopic, /选哪类|选什么类|投稿类型/, '投稿开放时', '教程选'],
  proposalDraft: [proposalTopic, [/草稿/, /整理|生成/, /审核|送审|提交|收到|看[见到]/], '只生成草稿', '已收录才进目录'],
  withdrawProposal: [proposalTopic, [/待审|等审|还没审|还在审核/, /撤|取消/], '撤回投稿'],
  keepReceipt: [proposalTopic, [/回执/, /改|重投|保留|留着/], '修改后重投'],
  returnedProposal: [proposalTopic, [/[退打]回/, /重投|再投|修改|原因|[看哪]|照片|附图/], '修改后重投'],
  retryPhotos: [proposalTopic, [/照片|图片|附图|张.{0,5}[照图]|相片/, /带[回过]|跟[来过]|重新选/], '照片需重新选择'],
  note: [proposalTopic, [/备注/, /[看读]|可见|公开/], '仅审核'],
  review: [proposalTopic, /提交.{0,10}(?:目录|收录|公开)/, '待审核'],
  localContact: [feedbackTopic, /[仅只]保?存[在到]?本机|保存到本机/, '维护者收不到'],
  feedbackProgress: [feedbackTopic, [/共享收件箱|提交|再交|重新?交/, /进度|结果|回复|回执/, /哪|怎么|如何|查看/], '我的反馈'],
  retractFeedback: [feedbackTopic, [/提交(?:之后|[完后了])/, /整[单条].{0,4}撤|撤回整[单条]/], '没有整单撤回'],
  pictures: [feedbackTopic, /几张截?图|截图.*(?:几张|多少张)/, '三张'],
  remove: [feedbackTopic, /^(?:对了,?)?(?:[那这]?个|截图|反馈)?怎么撤[销回掉]?$/, '移除'],
} as const

function articleStep(kind: string): kind is keyof typeof articleSteps {
  return Object.hasOwn(articleSteps, kind)
}

// Some words describe steps in several unrelated flows. Don't carry a
// layout over to a course, an availability vote to registration, or a task
// application to a student service.
const differentSubject = new Map([
  [reviewTopic, /作业|投稿|任务|申请|纠错|反馈|小红书|外卖|别人的|[室舍]友的/],
  [favoriteTopic, /消息|聊天|好友|联系人|门店|评分|同学的|别人|[室舍]友|微信|课程|日程|资料|微博|抖音/],
  [homeTopic, /课程|课表|日程|推送|论文|文档|帖子|发帖|投稿|草稿|动作|动效|评价|图片|照片/],
  [agendaTopic, /(?:[室舍]友|同学|别人|他人|[他她])的(?:手机|系统)日历|课表|课程|[调上节门堂次的]课|教室|考试|预约|预订|报名|退订|任务|签到|打卡/],
  [affairTopic, /交易通知|订单|课程|课表|调课|考试|推送|[替帮代]我|代办/],
  [occurrenceTopic, /日程|活动|预约|考试|报名|事项|开会/],
  [learningTopic, /私密|私信|纠错|投稿|任务|申请/],
  [privateTopic, /私密对话|寻物帖|招领帖|求助帖|投稿|评价|纠错|反馈|任务|资料|收藏|举报人|举报者|头像|昵称|课程|日程|课表|成绩/],
  [feedbackTopic, /投稿|纠错|资料|发帖|帖子|寻物|招领|校园墙|私密回复|申请|订单|报名|任务|评价|学习通|网站|网页|[帮替代]我|(?:同学|[室舍]友|别人|他人|[他她])的/],
  [proposalTopic, /任务|申请|请假|报名|评价|发帖|校园墙|回复|课表|日程|纠错|反馈|[替帮代]我|(?:同学|[室舍]友|别人|他人|[他她])的/],
  [timetableTopic, /成绩|考试|报名|教务|申请|[室舍]友的|同学的|哪门课|上什么课|几节课|学号/],
  [semesterTopic, /成绩|考试|报名|教务|申请|草稿|资料|日程|消息|照片|反馈|文件|联系人|设备|同学|[室舍]友/],
  [availabilityTopic, /帖子?|聊天|消息|评论|投稿|问卷|反馈|报名|选修|选课|网课|注册|助学|招新|班委|选举|评选|任务|[帮替代]我|代发|不[是问].{0,5}(?:投票|共同空档)/],
  [communityTopic, /课表|日程|校历|成绩|学号|奖学金|助学|社团|社联|事务|竞赛|比赛|办证|学生证|证件|请假/],
])

// Short steps inherit their subject from the current article. A new task goes back to the normal answerer.
export function productFollowUpKind(question: string, context?: ProductContext): FollowUpKind | undefined {
  const compact = question.normalize('NFKC').replace(/\s+/g, '').replace(/[?!.。！]+$/u, '')
  const q = compact.replace(/^(?:那么?|所以)[，,]?/u, '').replace(/干嘛$/, '做什么').replace(/[呢呀啊吗嘛]$/u, '')
  // A device alone can refer to the layout, but a named item on that device cannot.
  if (context?.topicId === homeTopic && /^我?(?:换[了成]?另?|用|另)一?[台部个]?新?(?:手机|平板|设备)(?:[以之]?后)?,?[也还能会]*(?:自动|跟着|一起)?(?:同步|变|一样|保留|跟过来)?$/.test(q))
    return 'deviceLayout'
  let scope = q
  if (context?.topicId === favoriteTopic)
    scope = q.replace(/((?:换[台部个]?|新)(?:手机|设备))(?:重新)?登录/, '$1')
  if (context?.taskThread || (context?.lastFollowUp && isTaskStep(context.lastFollowUp)))
    scope = taskContactQuestion(q).replace(/^换个情况[,，]?/, '')
  if (otherPlatformAction(q) || mixed.test(q) || /还有个?问题|还想查|换个(?!人接)|再问个|视频|游戏|作业|名单|账号|登录|腾讯(?:会议|文档)|微信(?!号)|公众号|打印店/.test(scope) || keepsAccountOrInboxLocal(q))
    return
  if (context?.topicId === communityTopic && asksToChangeOthersLostPost(q))
    return
  if (context && differentSubject.get(context.topicId)?.test(q))
    return
  if ((context?.topicId === proposalTopic && outsideProposal.test(q)) || (context?.topicId === feedbackTopic && outsideFeedback.test(q)))
    return
  const task = context?.topicId === communityTopic && taskStep(q, true, context.taskThread === 'invited' || context.lastFollowUp === 'accept')
  if (task)
    return task
  if (/电话|微信号/.test(q)) {
    if (context?.topicId === feedbackTopic && /[填留].{0,4}电话/.test(q) && articleSteps.localContact[1].test(q) && !/查|帮我|他人|别人|[他她]的|\d{5}/.test(q))
      return 'localContact'
    return
  }
  if (context?.topicId === timetableTopic && customWeeks(q))
    return 'customWeeks'
  if (context?.topicId === occurrenceTopic) {
    if (articleSteps.scope[1].test(q))
      return 'scope'
    if (otherCourseOwner(q) && articleSteps.weekly[1].test(q) && !/课表|教务|成绩|学号/.test(q))
      return 'otherCourse'
    if (outsideCourseEdit(q) || (/是不是|真的|到底|原因|(?:不上|停课)了?[吗么]/.test(compact) && !/[选点按]|怎么[改调填设]/.test(q)))
      return
    const asUsual = /照常|照旧|正常上|又要上/.test(q)
    const reversal = asUsual && /怎么|如何|咋|[选点按]哪/.test(q) && !/其他周|后面几周|以后几周/.test(q)
    const restore = /撤销|还原|恢复|改回/.test(q)
    if ((reversal || restore) && /[没未].{0,4}(?:确认|保存)/.test(q))
      return 'leaveChange'
    const confirmed = /[点按]了?确认|(?:已经?|刚才?)(?:确认|确定|保存)|(?:确认|确定|保存)[了完过]/.test(q)
    const savedLesson = confirmed && (asUsual || /[这那]一?[节堂]|原定/.test(compact))
    if (asksToUndoChange(q) || (restore && /停课|停了|调课/.test(q)) || (savedLesson && (restore || reversal)))
      return 'undo'
  }
  for (const step in articleSteps) {
    if (!articleStep(step) || articleSteps[step][0] !== context?.topicId)
      continue
    if (step === 'proposalDraft' && /已提交|提交[了过完后]|[又再].{0,5}提交|点了.{0,3}提交/.test(q))
      continue
    if (step === 'takeBack' && /[是当]发起人|[收拿]到.*撤回|(?<!给)(?:同学|[室舍]友|别人|他人|[他她])的答复/.test(q))
      continue
    if (step === 'weekly' && /课表|自己[加添填]|手[填动工]|个人课/.test(q))
      continue
    if ((step === 'revision' || step === 'showFollowed') && noticeFact.test(q))
      continue
    if ((step === 'editOnce' || step === 'restoreItem' || step === 'cancelOnce') && /(?:手机|系统)日历|活动帖/.test(q))
      continue
    const clues = articleSteps[step][1]
    // Keep the first character of “那节” when it names a particular lesson.
    const subject = step === 'skipOnce' ? compact : q
    if (clues instanceof RegExp ? clues.test(subject) : clues.every(rule => rule.test(subject)))
      return step
  }
  if (context?.topicId === messageTopic && asksToMarkInboxRead(q))
    return 'markAllRead'
  if (context?.topicId === calendarTopic && asksWhereToSeeSelectedDay(q))
    return 'selectedDate'
  if (context?.topicId === semesterTopic && asksAboutPreviousSemester(q))
    return 'personal'
  if (context?.topicId === availabilityTopic && /^我?(?:收到|拿到|有)了?(?:一份)?邀请码?,?(?:怎么填|在哪填|然后|怎么办|下一步|接下来|怎么用|往哪粘贴)?$/.test(q))
    return 'member'
  if (context?.topicId === timetableTopic && asksOwnGroup(q))
    return 'group'
  if (context?.topicId === timetableTopic && asksToAddCourse(q))
    return 'addCourse'
  // Only these next steps document an explicit save. A draft, bookmark or feedback submission has a different action.
  if ((context?.topicId === homeTopic || context?.topicId === timetableTopic || context?.topicId === agendaTopic) && asksHowToSaveEdits(q))
    return 'save'
  if (/^(?:(?:我(?:还是|这里|这边)?)?(?:找不到|没找到|没看到|找不着|看不到|没有)(?:这个|那个|这项)?(?:入口|按钮|选项)|(?:从哪[里儿]?|在哪[里儿]?|怎么)(?:进[去入]?|打开)|(?:入口|按钮)(?:在哪[里儿]?|找不到))$/.test(q))
    return 'entry'
  if (/^(?:我(?:这边|这里)?)?(?:(?:还是?|仍然)?(?:没有?(?:看到|看见|找到)|找不着|找不到|看不到)(?:这个|那个|它)?|(?:点进去|点开|进去)(?:后|以后|之后)?(?:还是)?(?:没有|没看到|找不到)(?:这个|这项|那个))$/.test(q))
    return 'stuck'
  if (asksNextStep(q))
    return 'next'
  if (/^(?:(?:我|要)?怎么(?:回去|返回|退回去)|回到刚才那页|怎么回到上一页|从哪[里儿]?回去)$/.test(q))
    return 'back'
  if (/^(?:我的|我自己的?|我之前的)(?:[要该]?[从在]?哪[里儿]?(?:看|找|查看)|怎么(?:看|找)|记录在哪[里儿]?)$/.test(q))
    return 'personal'
  if (/^(?:它|这里|这个(?:功能|页面)?)?(?:能不能|是否能|可以|可不可以|能|支持|怎么)?(?:把它|把这些)?(?:自动|批量|全部)?(?:导出|下载|同步|打印|转发|推送|加密|共享|设提醒)[到成给为]?(?:pdf|excel|文档|文件|电脑|桌面|锁屏|其他设备|别人|同学)?$/i.test(q))
    return 'unsupported'
}

function followUpHint(topic: ProductTopic, kind?: FollowUpKind) {
  if (kind === 'leaveChange')
    return '还没确认时，本机课表没有改动。点「返回」即可。'
  if (kind && isTaskStep(kind))
    return taskGuide(kind)?.body
  if (kind && articleStep(kind)) {
    const [, , ...markers] = articleSteps[kind]
    const text = guideExcerpt(topic.body, ...markers)
    if (!text)
      return
    if (kind === 'brokenSource')
      return `在通知详情，${text}写明变化和时间再私密提交，未接通时不能送达。`
    if (kind === 'nextWeek')
      return `${text}下周仍按原来的教学周安排。`
    if (kind === 'leavePreview')
      return `${text}改选时也可点「返回我的课表」退出，不要点「使用」。`
    if (kind === 'keepChanges')
      return '在本机课表里正常改选分组会保留个人课和原有调整。'
    if (kind === 'parity' || kind === 'compareGroups')
      return { text, route: guide.topics.find(item => item.id === occurrenceTopic)?.route }
    if (kind === 'discussionScope') {
      const route = guide.topics.find(item => item.id === communityTopic)?.route
      return { text: text.replace(/^([^，]+)，([^。]+)。$/, '$2。$1。'), route }
    }
    if (kind === 'revision' || kind === 'showFollowed') {
      const target = kind === 'revision' ? messageTopic : homeTopic
      return { text, route: guide.topics.find(item => item.id === target)?.route }
    }
    if (kind === 'lost' || kind === 'pickedUp') {
      const role = text.split('，').find(part => part.includes(markers[0]))
      return { text: role ? `${role}。` : text, route: guide.topics.find(item => item.id === publicationTopic)?.route }
    }
    if (kind === 'resume')
      return text.replace('同一个开关', '「使用动效」')
    if (kind === 'applicant')
      return text.replace(/^.*?提交申请」，/, '')
    if (kind === 'contestPlace')
      return `${text}参赛资格和名额请按原通知核实。`
    if (kind === 'backupSemester')
      return `先核对当前学期，确认是想备份的那一份。${text}`
    if (kind === 'reported')
      return `私密回复限双方查看。${text}`
    if (kind === 'unanswered')
      return text.replace(/^.*，(?=未答)/, '')
    if (kind === 'member' || kind === 'takeBack') {
      const entry = memberGuide()
      return { text: kind === 'member' ? entry?.body ?? text : `点「继续上次填报」或打开原邀请。${text}`, route: entry?.route }
    }
    if (kind === 'voteCode')
      return `你拿到的是邀请码还是答复码？${text}`
    if (kind === 'proposalDraft')
      return text.replace('只生成草稿', '只生成草稿，还没送审').replace('提交后先待审核', '提交后到「我的投稿」看进度，先待审核')
    if (kind === 'note')
      return `${text}公开简介另行填写，备注里也请勿填写私人信息。`
    if (kind === 'withdrawProposal')
      return `投稿开放时，打开「我的 → 我的投稿」。${text}撤回后这条投稿会结束审核。`
    if (kind === 'returnedProposal')
      return `投稿开放时，打开「我的 → 我的投稿」。${text}`
    if (kind === 'feedbackProgress')
      return text.replace('后核对再点「提交反馈」', '并确认「提交反馈」成功后')
    return text
  }
  if (kind === 'customWeeks')
    return weekHint
  if (kind === 'group')
    return groupHint(topic.body)
  if (kind === 'addCourse') {
    const next = topic.followUp?.next
    return next?.match(/[^。！？]*「添加个人课程」.*/u)?.[0]
  }
  if (kind && kind !== 'unsupported' && kind !== 'stuck')
    return topic.followUp?.[kind === 'save' ? 'next' : kind]
}

export function productFollowUpAnswer(kind: FollowUpKind, context: ProductContext): CampusAnswer {
  const topic: ProductTopic | undefined = guide.topics.find(item => item.id === context.topicId)
  if (!topic || context.revision !== guide.revision)
    return { text: '刚才引用的手册已更新。你想打开哪项功能？', sources: [] }
  if (kind === 'otherCourse')
    return { text: '本机课表只影响自己的安排，无法替别人改课。请对方在自己的设备上核对。', sources: [] }
  if (kind === 'found' && (context.lastFollowUp === 'lost' || context.lastFollowUp === 'pickedUp')) {
    const status = lostStatus(context.lastFollowUp === 'pickedUp')
    if (status)
      return productAnswer(status)
  }
  const answer = productAnswer(topic)
  const hint = followUpHint(topic, kind)
  const previousHint = followUpHint(topic, context.lastFollowUp)
  const onAnotherPage = (kind === 'next' || kind === 'stuck') && typeof previousHint === 'object' && previousHint.route && previousHint.route !== topic.route
  if (onAnotherPage)
    answer.text = '你刚打开的页面上有哪些选项？你希望从那里查看什么？'
  else if (kind === 'unsupported')
    answer.text = '这条手册没有说明能否这样操作。你想在这个功能里完成什么事？'
  else if (kind === 'back' && !hint && topic.route !== '/pages/assistant/index')
    answer.text = '要回到刚才说的功能，可点下方手册卡重新打开。你要回的是其中哪一页？'
  else if (!hint || context.lastFollowUp === kind)
    answer.text = '你现在看到哪个页面，或者卡在哪个按钮？'
  else
    answer.text = typeof hint === 'string' ? hint : hint.text
  const route = (onAnotherPage ? previousHint.route : typeof hint === 'object' && hint.route) || topic.route
  answer.product = { ...answer.product, route, isTab: tabPages.has(route), lastFollowUp: onAnotherPage ? context.lastFollowUp : kind }
  if (topic.id === agendaTopic && articleStep(kind) && kind !== 'time')
    answer.product.title = '我的日程 · 查看原事项'
  if (isTaskStep(kind))
    answer.product.title = '校园 · 任务协助'
  if (route.endsWith('&role=member'))
    answer.product.title = '共同空档 · 成员填报'
  if (answer.product.lastFollowUp === 'weekly')
    answer.product.title = '课表 · 编辑课程'
  if (answer.product.lastFollowUp === 'discussionScope')
    answer.product.title = '校园 · 本机试用提示'
  return answer
}
