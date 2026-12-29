import guide from '../../../cloudfunctions/communityApi/lib/campus-product-guide.json' with { type: 'json' }
import { keepsAccountOrInboxLocal } from '../../../cloudfunctions/communityApi/lib/campus-sections.mjs'

const affairTopic = 'student-affairs'
const communityTopic = 'community-help'
const occurrenceTopic = 'timetable-occurrence'
const messageTopic = 'my-messages'
const privateTopic = 'private-reply'
const searchTopic = 'campus-search'
const checkinTopic = 'daily-checkin'
const correctionTopic = 'material-feedback'
const homeTopic = 'home-layout'
const favoriteTopic = 'my-favorites'
const learningTopic = 'learning-resources'
const publicationTopic = 'publishing-messages'

export function guideExcerpt(body: string, ...markers: string[]) {
  const sentences = body.split('。').map(line => line.trim())
  const lines = markers.map(marker => sentences.find(line => line.includes(marker)))
  if (lines.some(line => !line))
    return
  return `${lines.join('。')}。`
}

// A page name alone is often a campus search. Require an operation or a visible
// state as well. Keep the route, revision and instructions in the same article.
function article(id: string, ...markers: string[]) {
  const topic = guide.topics.find(row => row.id === id)
  if (!topic || !markers.length)
    return topic
  return { ...topic, body: guideExcerpt(topic.body, ...markers) ?? topic.body }
}

const navigation = /怎么|如何|怎样|咋|[从在去上到点]哪|哪里|哪儿|入口|按钮|找不到|翻不到|没找到|没看到|看不到/
const otherPerson = /同学|同桌|[室舍]友|朋友|别人|他人|[他她]的/
const external = /公众号|浏览器|网站|网页|官网|学习通(?![转换]到江粤)|钉钉|微博|腾讯(?:会议|文档)|抖音|支付[宝码]|(?:手机|微信)[首主]页/
const requestRecord = /[替帮给]我[查读看]|给我[列发]|调取|列出|读取|查[一下看]*我|同步|导入|教务|学号|成绩|考[试场]|选课结果|上什么课|几节课|什么教室/
export const stayPrivate = /(?:不想|不要|不愿|别让|不让|避免|担心).{0,5}(?:公开|大家|所有人)/
export const publicReplyChange = /[改转换切想][为回成到]?公开|(?:想让|[改转换切]成).{0,4}(?:大家|所有人|全校同学).{0,4}(?:可见|看[得见到])/
export const cancelOnce = [/取消/, /[这那]一?[次回天]|只.{0,6}(?:一次|今天|明天|[这本下]周)/]
export const noBallot = [/[未没不]有?[答回填交]/, /默认|算|有空|能来|能到/]
export const sharedInvite = /用同一[份个张条]?邀请|同一[份个张条]?邀请.{0,6}发|邀请(?!我).{0,12}(?:共用|群里|都用|[一几]份|所有人|每个人|都填)/
export const followedOnHome = [/首页/, /关注|加[入到]?近期/, /显示|并排|出现|几条|两条|都放|放下|多少条/]
export const noticeFact = /哪天|几[号点月]|什么时候|何时|截止(?:到|日(?!期?的)|时(?!间?的))|报名(?:费|截止|入口|材料)|哪些材料|什么材料|要[带交]|怎么报名/

const timetable = article(occurrenceTopic)
const term = 'timetable-semester'
const termBackup = () => article(term, '本学期备份', '更新当前备份')

export const weekHint = {
  text: '在本机课表点「添加个人课程」，填课名、星期和节次。「教学周次」选「自定义」会保留已选周。点周数选中或取消，只留上课的周，核对后点「保存课程」。',
  route: timetable?.route,
}

export function customWeeks(q: string) {
  return !otherPerson.test(q) && !requestRecord.test(q) && !/日程|资料|收藏|开课周|切换|跳转|查看|选课|调课|换教室/.test(q)
    && /[加填录]|设置|自定义|怎么选|只[选上]|自己选|不(?:连续|规律|规则|固定)/.test(q)
    && (/[一二三四五六七八九十\d]周|不[是按]?(?:单双|[单双每])周|只上几周/.test(q.replace(/第(?:[一1]周(?=[起开].{0,5}单周)|[二2]周(?=[起开].{0,5}双周))/, '')) || (/周次/.test(q) && !/[单双]周|周课?表/.test(q)))
}

// A preview compares courses. It cannot assign a student's teaching group.
export function asksOwnGroup(q: string) {
  return !/作业|比赛|报名|社团|共同空档|任务|成绩|考试|学号|名单/.test(q)
    && !otherPerson.test(q.replace(/(?:同学|[室舍]友|朋友)说/g, ''))
    && /(?:我|自己|本人).{0,7}(?:属于|分到|[算选在归])哪[一1个]?组|[帮替]我[选挑定]一?个?组/.test(q)
}

export function groupHint(body: string) {
  const hint = guideExcerpt(body, '班级通知')
  if (hint && timetable)
    return { text: `小粤无法判断你属于哪一组。${hint}`, route: timetable.route }
}

function setupGuide(q: string) {
  const blank = /[建弄]一?[个张份]?空白?(?:课程?表|表|的(?=[吗呢呀吧？?，,。！!]|$))/.test(q)
  if ((!blank && !/专业|组|同步|周|手[动工填]|社区|重叠|叠[在一]|压[住在]|备份/.test(q)) || external.test(q) || keepsAccountOrInboxLocal(q) || /顺便|还想查|导出|导入|代查|批量|学号|成绩|考试|选课结果|名单|密码|电话|帮我查|列出|调取/.test(q))
    return
  const local = (title: string, ...markers: string[]) => {
    const topic = article('timetable', ...markers)
    return topic && timetable && { ...topic, title, route: timetable.route }
  }
  if (/专业|课程?表/.test(q) && asksOwnGroup(q)) {
    const topic = local('本机课表 · 核对分组')
    const hint = topic && groupHint(topic.body)
    return topic && hint && { ...topic, body: hint.text }
  }
  if (otherPerson.test(q))
    return
  if (/备份/.test(q) && /课程?表/.test(q) && /换.{0,4}手机|新手机|另[一台]+设备/.test(q)) {
    const topic = local('本机课表 · 换设备', '手填课和备份')
    return topic && { ...topic, body: `${topic.body}换设备后不会随微信登录自动同步。` }
  }
  const empty = () => local('本机课表 · 新建课程', '无需开通社区', '先创建空课表', '添加个人课程')
  if (/社区/.test(q) && /课程?表/.test(q) && /创建|建[一个张]?空|弄个?空|从零|[加填]课/.test(q) && !/教务|导入|共享|给我查/.test(q))
    return empty()
  if (/重叠|叠[在一]|压[住在]/.test(q) && /门课|课程|课表|节课|周表/.test(q) && /[看找查点选]|教室|详情|怎么办/.test(q) && !/教务|考试|空教室|日程/.test(q)) {
    const topic = local('本机课表 · 查看重叠课程')
    return topic && { ...topic, body: '在本机课表点标有「重叠」的色块，再从课程列表选要看的那一门，进详情看教室和节次。查看不会改动课程。' }
  }
  if (/待同步|没有?同步|尚?未同步/.test(q)) {
    const topic = local('查看本机旧课表', '手填课', '待同步时')
    if (/手填|自己填|[旧老]表|本机课表|旧课表/.test(q) && navigation.test(q) && !/[没无有上]课/.test(q))
      return topic
    if (topic && /排课|课程?表/.test(q) && !/手机|设备|备份|日历|微信/.test(q))
      return { ...topic, body: '排课待同步不代表没课。请核对老师最新通知，本机旧课表仅供参考。' }
  }
  if (requestRecord.test(q) || /作业|报名|选课|小组|比赛|共同空档|查询|查我/.test(q))
    return
  if (blank && /课程?表/.test(q) && !/(?:[查看]|发给).*(?:课表|排课)|清空|重建|同步|[新下]个?学期/.test(q))
    return empty()
  if (/课表|排课/.test(q) && /专业/.test(q) && /没[有我]|找不到|没找到|不在|未收录/.test(q) && /自己.{0,5}[建填排加]|手[动填]|从[零头]|空[白课]/.test(q) && !/(?:[查看]|发给).*(?:课表|排课)/.test(q))
    return empty()
  if (/课/.test(q) && customWeeks(q)) {
    const topic = local('本机课表 · 自定义周次')
    return topic && { ...topic, body: weekHint.text }
  }
  if (/组/.test(q) && /课表|本机/.test(q) && /换|改选|改分组|重选/.test(q) && !/教务|[替帮代]我/.test(q)) {
    const topic = local('本机课表 · 改选分组', '点组名', '班级通知')
    return topic && { ...topic, body: `在本机课表点「课表设置 → 专业与分组」。${topic.body}` }
  }
  if (/专业|课程?表/.test(q) && /组/.test(q) && /对比|对照|比较|区别|预览|分不清|差异/.test(q))
    return local('本机课表 · 分组预览', '我的课表', '点组名', '班级通知')
  if (/[单双]周|手[动工填]/.test(q) && /课/.test(q) && /添加|新增|[手自].{0,5}[加填录]|[加填录]一?门/.test(q) && (navigation.test(q) || /填什么/.test(q)))
    return local('本机课表 · 添加个人课程', '先创建空课表', '添加个人课程')
}

function quickTimetableEdit(q: string) {
  // A week or weekday can qualify the page name. Do not strip arbitrary owners.
  const action = q.replace(/^(?:我的|本[机地]|(?:[这本下]周[一二三四五六日天]?|周[一二三四五六日天])的?)(?=课程?表)/, '')
  if (/^只[改调换](?:[这本下]周[一二三四五六日天]?|周[一二三四五六日天])的?课程?表(?:怎么|咋|如何)(?:[弄改调]|操作)[?。!]*$/.test(q))
    return article(occurrenceTopic, '我的课表', '只改这一次', '停这一次', '只影响本机')
  if (/^(?:调课|课程?表(?:怎么|如何|咋)(?:[修更]?改|调整?)|(?:怎么|如何|咋)(?:调课|[修更]?改课程?表))[?。!]*$/.test(action)) {
    const topic = article(occurrenceTopic, '我的课表', '只改这一次', '只影响本机', '每周都要改')
    return topic && { ...topic, title: '课表 · 调整一次或每周的课' }
  }
}

export function otherCourseOwner(q: string) {
  return otherPerson.test(q) || /[他她你]自己|老师(?:自己|的课)|全班/.test(q)
}

export function outsideCourseEdit(q: string) {
  return otherCourseOwner(q) || requestRecord.test(q) || external.test(q)
    || /[替帮代]我|代改|申请|选课|请假|顺便|查(?!看变更)|哪间|哪个教室/.test(q)
}

function oneRoomChange(q: string) {
  if (!/课程?表/.test(q) || /每次|以后都|所有|全部|照旧|不变/.test(q) || outsideCourseEdit(q))
    return
  if (/每周/.test(q) && !/[这那]一?[次回]|只.{0,6}一[节堂]/.test(q))
    return
  const changeRoom = /(?:[这那下]一?|一)[节堂]|本次课|临时/.test(q) && /[换改].{0,8}(?:教室|上课地点)|教室.{0,4}[换改]/.test(q)
  const localChange = /本[机地]课表/.test(q) && /换教室|改[到为]|调课/.test(q) && /[那这]次|第.{1,2}次|一[节次回]|两次/.test(q)
  if (localChange || (changeRoom && (navigation.test(q) || /记[一在进到下上]|标[注记]/.test(q))))
    return article(occurrenceTopic, '我的课表', '只改这一次', '只影响本机')
}

// “看自己的本机课表” can describe a destination. Don't generalize this
// exception to arbitrary record lookups, even when a user names the calendar.
export function localTimetablePage(q: string) {
  const setup = setupGuide(q)
  if (setup)
    return setup
  const edit = /课程?表/.test(q) && quickTimetableEdit(q)
  if (edit)
    return edit
  // A teacher can be the source of a change without owning the student's page.
  if (/(?:^|[到在进从把给我])(?:自己|本人|我|本[机地])的?课程?表/.test(q) && !keepsAccountOrInboxLocal(q)) {
    const move = oneRoomChange(q)
    if (move)
      return move
  }
  const localPage = /(?:^|看着?|[进到在从开]|(?:我|自己|本人|个人|[这那当]一?[日天])的?)本[机地]课程?表/
  if (!localPage.test(q) || otherPerson.test(q) || requestRecord.test(q)
    || external.test(q) || /顺便|还想|另外|同时|再帮|电话|邮箱|住址/.test(q) || keepsAccountOrInboxLocal(q)) {
    return
  }
  if (/校历/.test(q) && /从校历|校历[里页上]|[点选].{0,6}(?:日期|哪天|日子)|[当这那]一?天|所选/.test(q) && navigation.test(q))
    return article('calendar')
  if (/社区/.test(q) && /[不没未].{0,6}(?:开|同意|加入)|要先开|需要开/.test(q) && /[能可]|无需|用不用|要不要/.test(q)) {
    const topic = article('getting-started', '本机课表、校历')
    const access = article('academic-access', '个人教务未开放')
    return topic && access && { ...topic, body: `${topic.body.split('；')[0]}。${access.body}` }
  }
  if (/课程详情|[点选看].{0,12}(?:课表|门课)/.test(q) && /复习[资料材]|学习[资料材]|配套资料/.test(q) && /[找翻搜]|就地|直接|不回/.test(q))
    return article(learningTopic, '课程详情')
}

const study = article(learningTopic, '课程详情', '关联课程', '共享公开帖')
export const discussionGuide = study && timetable && {
  ...study,
  title: '本机课表 · 课程讨论',
  route: timetable.route,
  body: study.body
    .replace('可选「学习资源」，', '')
    .replace('也可进去提问', '时可进去点「问问同学」')
    .replace('发帖可按提示关联课程，', '没有这个入口就点「发布 → 求助」，写明课程和问题。找不到对应课时，「关联课程」可留空。'),
}

export const earlierTimetable = /(?:上个?学期|前一个学期|[旧老原]学期|原[来先]|(?:以前|之前)(?:的?那?个?学期)?)的?课程?表/

function scheduleGuide(q: string) {
  const setup = setupGuide(q)
  if (setup)
    return setup
  if (/校历/.test(q) && /社区/.test(q) && /[不没未].{0,5}开|需要开|要先开/.test(q) && /[看查进]|打开/.test(q))
    return article('calendar', '无需开通社区', '查校园')
  const stopped = /点.{0,3}停(?:课|这一次)/.test(q)
  if ((stopped || (/课表/.test(q) && /[停调改]过|[调改]错|[调停].{0,4}一[次回]|停课了/.test(q))) && /还原|恢复|撤销|改回|弄回|找回/.test(q))
    return article(occurrenceTopic, '回原周', '只影响本机')
  if (/专业|模板/.test(q) && /调课|课程|课表|学期/.test(q) && /留[个一份]*底|备份|存档/.test(q) && /保留|备份|恢复|改选|换/.test(q) && !/作业|文件|云端|导出/.test(q))
    return termBackup()
  if (/^(?:我的|本[机地])?课程?表[?。!]*$/.test(q) && timetable)
    return { ...timetable, title: '我的课表', body: '点「我的 → 我的课表」，选择要看的教学周和日期。' }
  const edit = quickTimetableEdit(q)
  if (edit)
    return edit
  const move = oneRoomChange(q)
  if (move)
    return move
  const switchBack = /[切换翻]回|回到|在哪[里儿]?切/.test(q) && !/日程|手机|界面|导[入出]|帮我/.test(q)
    && (earlierTimetable.test(q) || /上个?学期|前一个学期|[旧老原]学期|原[来先]的|旧课表/.test(q))
    && /课程?表|学期管理|新学期|排课|空表|首页/.test(q)
  const backup = /课程?表/.test(q) && /备份/.test(q) && !/新建学期|导[入出]|帮我/.test(q)
    ? termBackup()
    : undefined
  if (switchBack) {
    const topic = article(term, '学期管理', '旧学期课程', '切回时')
    if (!topic)
      return
    const change = topic.body.replace('新表为空，', '')
    const save = backup && `备份前先核对当前学期。${backup.body}`
    const body = !save ? change : /先.{0,3}备份/.test(q) ? save + change : change + save
    return { ...topic, title: '学期管理 · 切回旧课表', body }
  }
  if (backup)
    return { ...backup, title: '课表设置 · 本学期备份' }
  const alternate = /[单双]周/.test(q)
  const weekly = /每周|每个?星期|[单双]周|以后都/.test(q) && /[换改调].{0,6}(?:教室|地点|节次|时间|(?:周|星期)[一二三四五六日天])/.test(q)
  if (weekly && /课/.test(q) && (navigation.test(q) || /一节节|每节|逐[一节次]|(?:这样|这么|一样)(?:操作|[点改调])/.test(q))
    && !outsideCourseEdit(q) && !/校历|补课|调休|学校安排/.test(q)) {
    const topic = article(occurrenceTopic, '我的课表', '编辑课程')
    if (!topic)
      return
    const field = /教室|地点/.test(q) ? '修改「上课地点」' : '核对星期和起止节次'
    const title = '课表 · 编辑课程'
    if (alternate || /后面|以后|接下来|开始|剩下|剩余/.test(q)) {
      const body = `从「我的 → 我的课表」进入本机课程详情，点「编辑课程」，先看教学周次。只改部分周次时，先备份。${alternate ? '若原课包含单周和双周，' : ''}原课只保留不变的周次，点「保存课程」，再为变动的周次「添加个人课程」。若所有已选周次都要改，直接${field}再点「保存课程」。`
      return { ...topic, title, body }
    }
    return { ...topic, title, body: topic.body.replace('核对教学周次', `${field}，核对教学周次`) }
  }
  const newTerm = /[开建创][了好过]?一?个?(?:新的?|下个?)学期/.test(q)
  if (newTerm && /旧学期|原来的|[老新旧空]表|课表|学期管理/.test(q) && /[切留清丢冲]|哪里|哪儿|在哪|怎么|覆盖/.test(q))
    return article(term, ...(/备份/.test(q) ? [] : ['学期管理', '新建学期', '新表为空', '切回时']))
  if (/专业/.test(q) && /[单独手先].{0,6}[排填录加]/.test(q) && /选修|个人课|一门课/.test(q) && !/申请|选课|退课|报名/.test(q))
    return article('timetable', '我的课表', '先创建空课表', '添加个人课程')
}

const agenda = 'personal-agenda'
const hours = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二']

function agendaClock(minutes: number) {
  return [Math.floor(minutes / 60), minutes % 60].map(v => String(v).padStart(2, '0')).join(':')
}

// Use only one explicit time. For example, 七点 alone does not imply 19:00.
function agendaTime(q: string) {
  q = q.normalize('NFKC').replace(/\s/g, '')
  if (/或|还是|不确定|改[到成]|不是|不[想在要].{0,2}[早晚]|提前|推[迟后]|提醒/.test(q) || q.match(/[一二两三四五六七八九十\d](?:点|:\d\d)/g)?.length !== 1)
    return
  const selection = /(?<![\d十])(?:((?:周|星期|礼拜)[一二三四五六日天1-7])的?)?(上午|下午|早上?|晚上?)?(\d{1,2}|十[一二]?|[一二两三四五六七八九])(?:点(半|[0-5]?\d分?)?|:([0-5]\d))(?![\d一二三四五六七八九十刻])/u.exec(q)
  if (!selection)
    return
  const [, day, period, raw = '', minutes, digital] = selection
  const value = /^\d+$/.test(raw) ? Number(raw) : hours.indexOf(raw.replace('两', '二'))
  if (value < 0 || value > 23 || (period ? value === 0 || value >= 12 : value < 13 && !digital))
    return
  const hh = period && /晚|下午/.test(period) ? value + 12 : value
  const mm = Number(digital ?? (minutes === '半' ? '30' : minutes?.replace('分', '') ?? '00'))
  return { day, at: hh * 60 + mm }
}

// No agenda is read or changed. Keep the ordinary editing instructions if
// either time is uncertain, the date changes or the user suggests alternatives.
export function agendaEditTime(previous: string, question: string) {
  if (/[调改挪]到(?:[1-9一二两三四五六七八九]|1[012]|十[一二]?)点/.test(question))
    return '请先确认早晚。'
  if (/[不或另点]|还是|提醒|改[成到]|\d:|取消|整[周天]/.test(question))
    return
  const shift = /(提前|推迟|推后)([半一两二12])个?小时/.exec(question)
  if (!shift || /提前|推迟|推后|小时|分钟|半个?钟/.test(question.replace(shift[0], '')) || /小时半/.test(question))
    return
  const start = agendaTime(previous)
  if (!start)
    return
  const amount = shift[2] === '半' ? 30 : shift[2] === '一' || shift[2] === '1' ? 60 : 120
  const at = start.at + (shift[1] === '提前' ? -amount : amount)
  if (at >= 0 && at < 24 * 60)
    return `如果原定 ${agendaClock(start.at)}，这次改到 ${agendaClock(at)}。`
}

function timedAgenda(q: string) {
  if (!/日程|新建事项|待办|小程序.{0,5}记/.test(q) || /课表|课程|[节门堂]课|报名|预约|手机日历|活动帖/.test(q))
    return
  const selection = agendaTime(q)
  if (!/每周|每个?(?:星期|礼拜)/.test(q)) {
    if (!/全天/.test(q) || !/钟点|时间|几点/.test(q) || !navigation.test(q))
      return
    const topic = article(agenda, '新建事项', '关掉「全天」', '保存事项')
    return topic && selection ? { ...topic, body: topic.body.replace('选钟点', `选 ${agendaClock(selection.at)}`) } : topic
  }
  const create = /一次.{0,6}[建记加录设]|连[记加]|重复.{0,4}[建记加]|[建记加].{0,6}几次/.test(q)
  if (!selection?.day && create)
    return article(agenda, '新建事项', '每周重复', '保存事项')
  if (!selection?.day || !(create || /[选填关设]|钟点|全天/.test(q)))
    return
  const topic = article(agenda, '新建事项', '关掉「全天」', '每周重复', '保存事项')
  if (!topic)
    return
  // Mirror the agenda picker without importing its subpackage into the assistant.
  const count = /(?:共|连[记续着])([一二两三四五六七八九十]|\d{1,2})[次周]/.exec(q)?.[1]
  const total = count ? Number(count) || hours.indexOf(count.replace('两', '二')) : 0
  const body = topic.body.replace('选钟点', `选 ${agendaClock(selection.at)}`).replace('填名称和日期', `填名称，日期选第一次活动的${selection.day}`)
  return { ...topic, body: total >= 2 && total <= 52 ? body.replace('选总次数', `选「共 ${total} 次」`) : body }
}

function homeGuide(q: string) {
  if (/校历/.test(q) && /切回|回到|返回/.test(q) && /今天|本月/.test(q) && /下个?月|上个?月|翻月|日期|选日/.test(q))
    return article('calendar')
  if (/最近要做/.test(q) && /其他|另外|删|丢|只[有挂显见]|就一[条件]|没了/.test(q))
    return article(agenda, '最近要做')
  if (/江粤|首页|每日签到|校园火花|手册|本机/.test(q) && /点亮|签到/.test(q)
    && /点名|到过|出勤|考勤/.test(q) && !otherPerson.test(q) && !/代签|补签|签到码|(?:活动|课堂|上课|讲座)签到/.test(q)) {
    return article(checkinTopic, '不能代替')
  }
  if (/点亮|签到/.test(q) && /首页|每日签到|校园火花|签到与称号/.test(q)
    && /[再又还].{0,4}[签点亮]|两次|[两二2]天|同一天|重复/.test(q) && !/点名|考勤|补签|代签|活动|课堂|讲座/.test(q) && !otherPerson.test(q)) {
    return article(checkinTopic, '同一天', '本周记录', '校园签到暂未开放')
  }
  if (/漏签|没签到/.test(q) && /本周|这周|这个?(?:礼拜|星期)/.test(q) && navigation.test(q)
    && !otherPerson.test(q) && !/课|考勤|点名|补签|代签/.test(q)) {
    const topic = article(checkinTopic, '本周记录', '不能代替', '校园签到暂未开放')
    return topic && { ...topic, title: '每日签到 · 查看本周记录', body: `在本机体验版首页「常用工具」下找到「每日签到」。${topic.body}` }
  }
  if (!/首页|常用工具/.test(q))
    return
  if (/区块|整块|整个板块|近期事务|校园动态/.test(q) && /[上下]移|[往向][上下]|调[整换]|换位置|排序|调顺序|隐藏|藏起来|关掉/.test(q))
    return article(homeTopic, '编辑首页', '首页区块', '保存首页')
  if (/工具/.test(q) && /更多/.test(q) && /删光|移除|[藏隐]|去掉/.test(q))
    return article(homeTopic, '更多」始终保留', '常用工具」区块', '保存首页')
  if (/格|工具/.test(q) && /满|七个|7个|位置/.test(q) && /替换|换[掉成一]|换个/.test(q) && !/换手机|小组件|壁纸|排序|调顺序|换位置/.test(q))
    return article(homeTopic, '编辑首页', '已有七个', '预览首页', '保存首页')
  if (/工具/.test(q) && /顺序/.test(q) && /[调改换]/.test(q) && !/满|替换/.test(q))
    return article(homeTopic, '编辑首页', '选中要移动', '保存首页')
  if (/工具/.test(q) && /拖动?|挪[到去]|[放移搬]到/.test(q) && /[第最][一前后左右1]|位置|顺序|前面|后面/.test(q))
    return article(homeTopic, '编辑首页', '选中要移动', '已有七个', '保存首页')
}

function assistantGuide(q: string) {
  if (/助手动作|小粤动作|动作预览/.test(q) && /查资料/.test(q) && /[点按]|搜索结果|没反应|没查询/.test(q)) {
    const topic = article('assistant-motion', '只用于预览', '提问请回')
    const search = article(searchTopic)
    return topic && search && { ...topic, route: search.route, title: '查校园 · 搜索资料' }
  }
  if (/小粤|助手/.test(q) && /浮窗|小窗|悬浮/.test(q)) {
    if (/不动|别动|关掉?动效|静[态止]/.test(q))
      return article('assistant-motion', '展开对话', '在右上角', '关掉「使用动效」')
    if (/还没发|没发送|大[窗屏]|大对话|大页面|[打写][到了]?一半|草稿/.test(q) && /继续|接着|展开|切到|转到/.test(q) && !/投稿|发帖|帖子|反馈/.test(q)) {
      const topic = article('assistant-search', '展开对话')
      return topic && { ...topic, body: topic.body.replace(/^.*，(?=点「展开对话」)/, '') }
    }
  }
  const selfSearch = /[不没无].{0,8}(?:聊天|问小粤|问助手|对话)/.test(q) || (/按名/.test(q) && navigation.test(q))
  if ((/查校园|校园搜索/.test(q) && /同名|好几条|名字.{0,5}(?:像|一样|差不多)|多个结果/.test(q))
    || (selfSearch && /资料原文|校园资料|学校资料|按名[字称]?(?:搜索?|查[看找询]?|翻|检索)资料/.test(q))) {
    return article(searchTopic)
  }
  if (/校园服务|服务目录/.test(q) && navigation.test(q) && /资料日期|资料来源|来源日期|信息核对|整理日期|(?:信息|资料|时候|哪天).{0,10}整理/.test(q)) {
    const topic = article('places-services', '进入「校园服务」')
    return topic && { ...topic, title: '校园服务 · 资料日期与来源', body: `${topic.body}搜名称，点具体条目。详情顶部看「资料整理」或「信息核对」日期，也可能显示「来源日期未注明」。整理日期不代表采集日期，出处见下方「资料说明与来源」。` }
  }
  if (/校外去处|江粤周边|周边目录/.test(q) && /校园服务|查校园|目录/.test(q) && /[翻查搜找]不到|没[有看找搜]到|换去|换到/.test(q) && !/怎么走|坐什么|坐几路|哪里坐/.test(q))
    return article('nearby-places')
}

export function otherTaskApplication(q: string) {
  return /任务/.test(q) && /申请|报名|接单|接下/.test(q)
    && (external.test(q) || /课程任务|课后作业|调查问卷|奖学金|助学金|比赛|社团|班委/.test(q))
}

const taskInstructions = {
  apply: ['我想接', '确认接下'],
  claim: ['我想接', '确认接下'],
  accept: ['邀请接下'],
  owner: ['邀请接下'],
  contact: ['主动分享'],
  newPartner: ['后续合作需要'],
  finish: ['核对并确认完成', '担保'],
  reward: ['担保'],
  withdraw: ['撤回申请'],
  decline: ['现在接不了'],
  release: ['无法继续，退出协助'],
  closedExit: ['无法再退出协助'],
  exitStage: [],
  ownerExit: [],
} as const

export function isTaskStep(step: string): step is keyof typeof taskInstructions {
  return Object.hasOwn(taskInstructions, step)
}

// The applicant, the invited student and the active helper have different buttons.
// No personal task record is read here. Ask which stage is visible when unclear.
function helperExit(q: string, invitedBefore: boolean) {
  if (!/撤|退出|取消申请|拒绝|没空|[接去来]不了|走不开|不想接|无法继续/.test(q)
    || /联系方式|酬谢|付款|撤销.{0,4}通知/.test(q)) {
    return
  }
  if (/已经?(?:结束|取消|确认完成|完成)/.test(q) && !/等.{0,6}确认|请对方确认/.test(q))
    return 'closedExit'
  if (/我(?:是|作为)?(?:任务)?(?:发布者|楼主)|我(?:发[的起]|发布|选[了中]|邀[了请])|对方接下/.test(q))
    return 'ownerExit'
  const waiting = /[没未]有?被?选[中上]|还没选[人我]|等.{0,4}选[人择]|[没未]有?收到邀请|(?:别人|其他同学)被选中/.test(q)
  const unconfirmed = /[没未不]有?(?:点[过了]?)?(?:确认)?接下|还没确认(?!完成)|等[待着]?我?确认接下/.test(q)
  const invited = /受邀|收到邀请|邀[请了]?我|选[中上]?了?我|被选中|等我确认|等待接任务的同学确认/.test(q)
  const accepted = /进行中|报[了过]?(?:任务)?完成|等.{0,5}确认完成|请对方确认|[已刚]经?.{0,4}接[下了]|确认接下|接下[了以之]|接了.{0,5}任务|做到一半/.test(q)
  if (accepted && !unconfirmed)
    return 'release'
  if ((invited || unconfirmed || (invitedBefore && /[没未]有?[点按]/.test(q))) && !waiting)
    return 'decline'
  if (waiting || /申请/.test(q))
    return 'withdraw'
  if (/任务|协助|跑腿/.test(q))
    return 'exitStage'
}

// Sharing policy concerns the student's own details. A request for a number or
// for someone to send it is a different action, even after a task question.
// In a sharing question “我的微信” may mean the account. Keep chat,
// notifications and requests for another person's account separate.
export function taskContactQuestion(q: string) {
  return q.replace(/(我(?:自己)?(?:[留填写][下过的好]?)?的?微信)(?=[了啊吗呢呀嘛不么吧?？。!！]*$)/, '$1号')
}

export function taskStep(q: string, continuing = false, invitedBefore = false) {
  if (!continuing && !/任务|跑腿|帮忙|退出协助|申请帮.{0,5}[带取搬送拿]/.test(q))
    return
  if (external.test(q) || /比赛|社团|班委|奖学金|助学|请假|审批|教务|管理器|选课|课后|作业|报名费|退款|扣款|扣.{0,5}钱|[替帮代]我|名单|[他她]的|对方的|代发|\d{5}/.test(q))
    return
  q = taskContactQuestion(q)
  if (/联系方式|联系卡|电话|手机号|微信号/.test(q)) {
    if (!/查|读|给我|发我|转发|他人|别人|群聊/.test(q)) {
      if (/换(?:了|个)?人|换.{0,4}(?:协助|接手)|下一个(?:人|接)|新(?:接手|协助|搭档)/.test(q)
        && /分享过?的|之前|原来|上次|旧/.test(q) && /[传转发]给|自动|跟[过着]|看[到见]/.test(q)) {
        return 'newPartner'
      }
      if (/选[了中]|邀请|确认/.test(q) && /自动|自己就/.test(q) && /联系(?:方式|卡)/.test(q))
        return 'contact'
    }
    if (/我(?:自己)?(?:[留填写][下过的好]?)?的?(?:联系方式|电话|手机号|微信号)/.test(q)
      && /申请|对方|他们|大家|报名|接下/.test(q) && /自动|[收看]|可见/.test(q) && !/查|读|给我|发我|转发/.test(q)) {
      return 'contact'
    }
    return
  }
  const compensation = /酬谢|报酬|代垫|垫[钱款付]/.test(q)
  if ((compensation && /完成|自动|结算|担保|平台|托管|转[给过]/.test(q)) || (/完成|确认/.test(q) && /钱|[付打]款|转账/.test(q)))
    return 'reward'
  const leaving = helperExit(q, invitedBefore)
  if (leaving)
    return leaving
  if (/发任务|任务发布者|我发的任务/.test(q) && /对方|协助/.test(q) && /送到|交付|交接/.test(q) && /结束|完成|核对|确认/.test(q))
    return 'finish'
  if (/(?:对方|[他她]|协助者|接单的).{0,6}(?:完成|做完)|报[了过]?完成/.test(q) && /确认|核对|点|做[啥什]|[还要]得/.test(q))
    return 'finish'
  if (/我.{0,5}发[的了布起]|楼主/.test(q) && /申请|报名|来接/.test(q) && /[挑选]|怎么定|邀请|下一步|让.{0,6}接/.test(q))
    return 'owner'
  if (/任务/.test(q) && /我想接(?![着收听到通入待近触送])|提交申请/.test(q)
    && /锁|独占|归我|算我|抢[到下]|(?:别人|他人|其他同学)(?!的).{0,6}[接报申]/.test(q) && !otherTaskApplication(q)) {
    return 'claim'
  }
  if (/任务/.test(q) && /邀[请了]?我|收到邀请|选[中了]我|我被选中/.test(q)
    && !/[没未]有?收到|没被选|还在等/.test(q) && /[点按选][哪什啥]|接手|接下|确认|算我/.test(q)) {
    return 'accept'
  }
  if (/任务/.test(q) && /报名|想接|接下|申请/.test(q) && !otherTaskApplication(q)
    && /(?:怎么|如何)申请接|申请接任务.{0,6}(?:怎么|如何)|[按点选][啥什哪]|[在从去]哪[里儿]?(?:报|申请)|申请.{0,8}(?:算|能|可以).{0,6}(?:接[到下单]|开始)/.test(q)) {
    return 'apply'
  }
}

export function taskGuide(step: keyof typeof taskInstructions) {
  const topic = article(communityTopic, ...taskInstructions[step])
  if (topic) {
    if (step === 'claim')
      return { ...topic, title: '校园 · 任务协助', body: `任务还在征集时，其他同学也可以申请。${topic.body}` }
    if (step === 'newPartner')
      return { ...topic, title: '校园 · 任务交接', body: topic.body.replace(/^.*后续合作需要/, '原有联系卡不会转给新接手的同学。后续合作需要') }
    if (step === 'ownerExit')
      return { ...topic, title: '校园 · 任务协助', body: '你想结束自己发布的任务，还是换一位同学协助？' }
    if (step === 'exitStage' || ((step === 'decline' || step === 'release' || step === 'closedExit') && !topic.body.includes(taskInstructions[step][0])))
      return { ...topic, title: '校园 · 任务协助', body: '你还在等发布者选人、刚收到邀请，还是已经接下任务了？' }
    const body = step === 'withdraw' ? topic.body.replace(/^.*?提交申请」，/, '回到任务帖。') : topic.body
    return { ...topic, body, title: '校园 · 任务协助' }
  }
}

export function asksToChangeOthersLostPost(q: string) {
  if (!/寻物|失物|招领/.test(q) || !/标记|改.{0,4}状态|改成已|关闭帖子?/.test(q) || /挂失|银行|补办|失物招领处/.test(q))
    return false
  const post = q.replace(/[帮替给代](?:同学|[室舍]友|朋友|别人|[他她])发的/g, '发的')
  return /(?:同学|[室舍]友|他人|别人|朋友|[他她])发?的(?:那条)?(?:寻物|失物|招领)帖/.test(post)
    || /[帮替代](?:[我他她]|同学|[室舍]友|别人|朋友)(?:把.{1,10})?(?:标记|改|关闭)/.test(post)
}

// The author menu only offers the outcome for the role chosen at publication.
// “失物招领” can also name the channel, so it does not settle that role.
function lostPostGuide(q: string) {
  const post = /帖|招领|寻物|失物|捡到|拾到/.test(q)
  const recoveredItem = /(?:卡|手机|耳机|书包|雨伞).{0,4}找回来?了/.test(q) && /改状态|标记/.test(q)
  if ((!post && !recoveredItem) || /挂失|学籍|登录|银行|账号|补办|[替帮代]我(?!找(?:到|回)了)/.test(q))
    return
  const returned = /归还|交还|还给.{0,3}失主|送还/.test(q)
  const found = /[找领]回|找到了/.test(q)
  if (!(found || returned) || !/标记|状态|结束|处理[中完]|[告通]知|知道|不用再|关闭/.test(q))
    return
  const pickedUp = /捡到|拾到|招领/.test(q.replace(/失物招领/g, '')) || returned
  const seeking = /寻物|我在寻找/.test(q) || (found && !pickedUp)
  return lostStatus(pickedUp === seeking ? undefined : pickedUp, !post)
}

export function lostStatus(pickedUp?: boolean, implicit = false) {
  const topic = article(communityTopic, '标记已找回')
  if (!topic)
    return
  const body = pickedUp === undefined ? topic.body : topic.body.replace(pickedUp ? '「标记已找回」或' : '或「标记已归还」', '')
  const lead = implicit ? '如果指校园失物帖，' : ''
  return { ...topic, title: '校园 · 失物帖状态', body: `${lead}${body}共享版状态公开，本机试用同学看不到。` }
}

export function postRecovery(q: string) {
  return /回收站/.test(q) && /帖/.test(q) && /恢复|还原|[救找取]回|捞回/.test(q)
}

export function appFeedback(q: string) {
  if (/意见反馈|使用故障|(?:页面|小程序).{0,8}(?:点不动|[出报]错|卡住|闪退|一直闪|闪屏).{0,16}(?:截图|反馈)/.test(q))
    return true
  // A faulty viewer is different from incorrect information in a picture.
  return /图片|照片|[大原配看]图|[点打]开图/.test(q) && /白屏|黑屏|一片空白|闪退|加载失败|加载不出|打不开/.test(q)
    && /反馈|反映|报故障|故障.{0,8}报|报[给障错]|(?:怎么|哪里|哪儿|[去往在从]哪)报/.test(q)
    && !external.test(q) && !/微信|相册|投影/.test(q)
}

function communityGuide(q: string, brokenLink = false) {
  if (/^(?:请问)?(?:在?校园墙)?(?:[从去在]?哪[里儿]?(?:能|可以)?查?看)?(?:失物(?:招领)?|招领|寻物)(?:帖子?|线索|频道|入口)?(?:在哪[里儿]?看?)?[?。!]*$/.test(q)) {
    const topic = article(communityTopic, '看线索')
    return topic && { ...topic, title: '校园 · 失物' }
  }
  const lost = lostPostGuide(q)
  if (lost)
    return lost
  if (/失物|招领|寻物|认领消息/.test(q) && /[选挑]|类型|发到哪[个一]?[版板]块/.test(q)
    && !/开门|招领处|在哪捡|[帮替代]我|挂失|银行|补办|代发/.test(q)) {
    const picked = /[捡拾][到了]/.test(q)
    const seeking = /[丢掉落][了的]/.test(q)
    if (picked || seeking) {
      const topic = article(communityTopic, '发帖点', '保存到本机', '共享版核对')
      const publish = article(publicationTopic)
      if (topic && publish) {
        const body = picked === seeking ? topic.body : topic.body.replace(picked ? '自己丢了选「我在寻找」，' : '捡到别人的东西选「我捡到了」，', '')
        return { ...topic, body, route: publish.route, title: '去发布页选「失物」' }
      }
    }
  }
  if (/任务/.test(q) && /[没未]有?(?:[选挑]|邀请|确认)|(?:邀请|确认)[之以]?前/.test(q)
    && /分享|定向/.test(q) && /交接|联系方式|电话|手机号/.test(q) && !/查|[替帮代给]我|代发|他人|别人|对方的|[他她]的|\d{5}/.test(q)) {
    const topic = article(communityTopic, '邀请接下', '主动分享')
    return topic && {
      ...topic,
      title: '校园 · 任务交接',
      body: topic.body.replace('可主动分享，', '，任务进行中或等待发布者确认完成时，可点「分享我的联系方式」。'),
    }
  }
  const task = taskStep(q)
  if (task)
    return taskGuide(task)
  if (/本机试用|仅本机|存[在到]本机/.test(q) && /[看刷收][得不]?[见到]|送达|(?:谁|失主)可见/.test(q)
    && !/草稿|收藏|举报|管理员|申请|反馈|投稿|课表|日程|资料|评价|微信|共享|不是在?本机|失败|长按|推送|通知/.test(q.replace(/微信(?:里|小程序)?的?[「“]?(?=江粤校园)/, '')) && !publicReplyChange.test(q)) {
    const reply = /私密|仅我和|回复|留言|评论/.test(q)
    if (reply ? /帖|校园墙|私密回复/.test(q) : /招领|寻物|失主|(?:动态|求助帖).*(?:同学|别人|其他人|[室舍]友|全班)/.test(q)) {
      const topic = reply ? article(privateTopic, '本机试用') : article(communityTopic, '保存到本机')
      return topic && { ...topic, title: '校园 · 本机试用提示' }
    }
  }
  if (/帖|留言|校园墙/.test(q) && /认领|失物|捡到|留言/.test(q)
    && /只想?.{0,5}[问回给].{0,5}(?:一[个人位]|这位|那位)|[只仅就][给让].{0,6}(?:一[个人位]|这位|那位).{0,4}(?:看|可见)/.test(q)
    && !/微信|群聊|私信|代发|帮我发|不想[只仅]/.test(q) && !publicReplyChange.test(q)) {
    return article(privateTopic, '打开原帖', '待选同学', '本机试用')
  }
  if (/私密(?:对话|回复|聊)/.test(q) && /楼主|帖主|发帖[人者的]/.test(q) && /看|读到|可见|旁听/.test(q)
    && !/微信|群聊|转发|举报人|举报者|[帮替代]我/.test(q) && !external.test(q) && !publicReplyChange.test(q)) {
    const topic = article(messageTopic, '私密回复限双方')
    return topic && { ...topic, body: topic.body.replace('限双方查看，', '限双方查看。发帖人不在对话中就看不到内容。') }
  }
  if (/私密(?:对话|回复|草稿)/.test(q) && !/微信|群聊|转发|举报人|举报者/.test(q)) {
    if (stayPrivate.test(q))
      return article(privateTopic, '打开原帖', '待选同学', '本机试用')
    if (/路过|旁人|旁观|普通同学|其他同学|其他人|管理员|举报/.test(q) && /看|读到|可见|核查/.test(q) && !publicReplyChange.test(q))
      return article(messageTopic, '私密回复限双方')
    if (publicReplyChange.test(q)) {
      // A reply inside a private thread cannot change audience, even after discarding a draft.
      const topic = article(privateTopic, '清空')
      return topic && /私密对话/.test(q) ? { ...topic, body: topic.body.replace(/^.*，(?=私密对话)/, '') } : topic
    }
  }
  if (/保存到本机/.test(q) && /同学|别人|其他人/.test(q) && /[刷看收][得不]?[到见]|可见|共享/.test(q)
    && !/帖|草稿|收藏|私密|评论|回复|反馈|投稿|课表|日程|资料/.test(q)) {
    return article(publicationTopic, '保存到本机')
  }
  if (/探店|分店|门店/.test(q) && /评价|打分|评分/.test(q) && /同名|分店|名字一样|哪一?家/.test(q) && !/外卖|平台|发票/.test(q))
    return article('shop-reviews', '同名分店')
  if (/评价/.test(q) && /校园墙|墙上/.test(q) && /[撤删]|取消|移除|不想分享|不再?(?:展示|显示)/.test(q) && /我|自己|本人/.test(q) && !otherPerson.test(q))
    return article('shop-reviews', '评价开放时', '取消墙上分享', '撤回评价')
  if (/本机社区身份|云端社区已开通/.test(q) && /显示|写着|分辨|算|共享|连上|连接/.test(q) && !/删除|清掉|注销|怎么开通/.test(q)) {
    const topic = article('community-access', '本机社区身份可用', '无需开通')
    return topic && { ...topic, title: '数据与隐私 · 核对社区身份' }
  }
  if (/草稿已保存在本机/.test(q) && /同学|别人|公开|发出|发布|看到|可见/.test(q)
    && !/反馈|投稿|资料|申请|微信|[他她]的|别人[的说]/.test(q)) {
    return article(publicationTopic, '草稿已保存在本机', '只在当前设备可见', '发布到校园')
  }
  const history = /(?:我|自己).{0,6}发过的(?:帖子?)?都?[在从去](?:哪|什么地方)/.test(q)
  if ((history || /帖/.test(q)) && !otherPerson.test(q) && !/微信|评论|回复|回收站|[帮替代]我|投稿|反馈|消息|邮件/.test(q)) {
    if (history || (/我(?:自己)?(?:以前|之前|刚才|刚刚|原来|曾经)?(?:写完)?(?:发(?:出去|[过布的])|写过)/.test(q) && navigation.test(q))) {
      const topic = article(publicationTopic, '我的发布')
      const profile = article(favoriteTopic)
      return topic && profile && { ...topic, title: '我的 · 我的发布', route: profile.route }
    }
    if (/点[了过]?星|星标/.test(q) && (navigation.test(q) || /翻[出回]|找[出回]/.test(q)))
      return article(favoriteTopic, '我的收藏', '星形')
  }
  if (/我的收藏|收藏[里的夹]/.test(q) && /不可访问|没法访问|无法访问|访问不了/.test(q) && !otherPerson.test(q))
    return article(favoriteTopic, '我的收藏', '不可访问')
  if (postRecovery(q)) {
    const topic = article(publicationTopic, '我的回收站')
    const profile = article(favoriteTopic)
    if (!topic || !profile)
      return
    let body = topic.body
    if (/永久删除/.test(q) && !/之前|还没|尚未|没[有点]|不想/.test(q))
      body = '确认永久删除后，帖子和关联评论都无法恢复。'
    else if (/处置状态不允许恢复/.test(q))
      body = '如果页面提示当前处置状态不允许恢复，这条帖子暂时无法还原。'
    else if (/已过恢复期限|已过期|过期了/.test(q) && !/还没|未过|没过|快|即将|明天|后天/.test(q))
      body = '若已过恢复期限，原帖就不能恢复了。永久删除也无法还原。'
    return { ...topic, body, title: body === topic.body ? '我的 · 恢复帖子' : '我的 · 回收站', route: profile.route }
  }
  if (/收藏/.test(q) && /帖/.test(q) && /取消|移除|[拿去移撤]掉|移出/.test(q)
    && /我的收藏|我收藏|取消收藏|收藏夹/.test(q) && !/微信|[替帮代]我/.test(q)) {
    return article(favoriteTopic, '我的收藏', '已收藏」取消', '收藏保存在本机', '共享社区需')
  }
  if (/我的收藏[夹页]?(?:在哪[里儿]?看?|怎么[进看])[呀啊呢吗?。!]*$/.test(q) && !otherPerson.test(q))
    return article(favoriteTopic, '我的收藏')
  if (/消息/.test(q) && /红点|未读|角标/.test(q) && /没了|不见|消失/.test(q) && !/微信|推送|[删清]|他人|别人|室友/.test(q))
    return article(messageTopic, '已有的未读', '消息仍留')
  if (/站内|我的消息|互动提醒/.test(q) && /通知|提醒|消息|推送/.test(q) && /微信/.test(q) && /一定|保证|肯定|代表|等于|送达|[会能](?:弹|通知|提醒)|微信.{0,5}没/.test(q) && !/设置|订阅|开通|帮我/.test(q))
    return article(messageTopic, '站内通知')
  const hours = /(?:新的?)?(?:营业|开放|办公|服务|开门|关门)时[间段]/.exec(q)?.[0] ?? ''
  const reportHours = hours && /(?:告诉|告知|转告|报给)(?!我)|反馈|反映|纠错|报个?错/.test(q)
  if ((brokenLink || reportHours || /资料|条目|校园服务/.test(q)) && /维护[者人]|维护的人|整理[者资的人]|(?:管理?|负责)资料的人|资料管理员|反馈|反映|纠错|报[个过了]?错|改错/.test(q)
    && !appFeedback(q) && !/投稿|申请资料|我的申请|贫困|低保|身份证|学生证|论文|作业|个人信息/.test(q)) {
    if (/等待维护者处理|回[复执音]|回[了的]?(?:啥|什么)|进度|结果|是否收到|[已刚]提交/.test(q)) {
      if (otherPerson.test(q) || /[他她](?:提[交过]|报过)/.test(q))
        return article(correctionTopic, '仅提交者与维护者')
      const status = article(correctionTopic, '查回执', '还没回复', '未接通')
      if (status && /等待维护者处理/.test(q))
        return { ...status, body: `${status.body}手册没有承诺回复时限。` }
      return status
    }
    const changedHours = reportHours && (hours.startsWith('新') || /更新|变更|调整|[换改][了成动]/.test(q))
    if (!brokenLink && !changedHours && !/有变|变了|过期|不准|不对|对不上|不一样|不一致|有出入|写[错旧]|有[误错]/.test(q))
      return
    // A correction needs an item id. The feedback page alone only lists receipts.
    const services = /公交|站牌|校园服务|校内设施/.test(q)
    const directory = services ? article('places-services', '进入「校园服务」') : article(searchTopic, '进入「查校园」')
    const topic = article(correctionTopic, '资料详情', '未接通', '本机演示')
    return topic && directory && {
      ...topic,
      route: directory.route,
      title: services ? '校园服务 · 选择要纠错的资料' : '查校园 · 选择要纠错的资料',
      body: /在校园服务|校园服务[页里上]/.test(q) ? topic.body : directory.body + topic.body,
    }
  }
}

const poll = 'common-availability'

export function memberGuide() {
  const topic = article(poll, '成员填报')
  return topic && { ...topic, route: `${topic.route}?mode=poll&role=member`, title: '共同空档 · 成员填报', body: `点「查共同空档 → 邀同学填报」。${topic.body}` }
}

export function productNavigation(q: string) {
  if (/[替帮代]我[查读交发]|批量|导出|学号|考试|成绩|教务|学校规定|代办|还想查/.test(q))
    return
  // Only remove the recipient clause. Keep a second person's inbox or an external channel in scope.
  const inbox = q.replace(/私密回复?[了过]?给?我(?!的?(?:同学|同桌|[室舍]友|朋友))/, '收到回复')
  if (inbox !== q && navigation.test(q) && !external.test(q) && !keepsAccountOrInboxLocal(inbox) && !/[帮替给]我|代[读查]|转发|私聊/.test(inbox))
    return article(messageTopic, '我的消息', '点对应通知', '私密回复限双方')
  if (keepsAccountOrInboxLocal(q))
    return
  if (/近期事务|学生事务|(?:[比竞]赛|活动|办事)通知/.test(q) && !external.test(q) && !noticeFact.test(q) && !otherPerson.test(q)) {
    if (/加入近期|关注/.test(q) && /(?:算|等于|代表|意味).{0,6}报名/.test(q))
      return article(affairTopic, '按原通知办理', '不等于报名')
    if (/取消关注|不再关注|移出近期/.test(q))
      return article(affairTopic, '移出近期')
    if (followedOnHome.every(rule => rule.test(q)) && !/隐藏|关闭|关掉|不显示/.test(q)) {
      const topic = article(affairTopic, '近期事务')
      const home = article(homeTopic)
      return topic && home && { ...topic, route: home.route, title: '首页 · 近期事务' }
    }
  }
  if (/学生事务|(?:[比竞]赛|活动|办事)(?:报名)?通知|[带有]截止(?:时间|日期|日)的?(?:正式)?通知/.test(q) && !external.test(q.replace('浏览器', ''))) {
    if (/原[文件话]|来源链接|通知链接|pdf/i.test(q) && !/多少|怎么定/.test(q) && !noticeFact.test(q.replace(/(?:报名)?截止(?:时间|日期|日)/g, ''))) {
      const topic = article(affairTopic, '原文打不开')
      const source = '在「学生事务」打开通知详情，点「查看来源」找到「信息来源与核验」。'
      if (/[点打]不开|无法(?:预览|打开)|预览不了|链接失效|复制|浏览器/.test(q))
        return topic && { ...topic, body: `${source}有来源链接时，${topic.body}` }
      if (/[点打]开|核对|查阅|看|入口|原文在哪/.test(q))
        return topic && { ...topic, body: `${source}有原文时点「阅读通知原文」，有链接可「复制来源链接」。都没有时请向发布方核实。` }
    }
    if (!noticeFact.test(q.replace(/[带有]截止(?:时间|日期|日)/g, '')) && /怎么|如何|哪里|想|点哪/.test(q) && /关注|加入近期|[放加]到近期|出现在近期/.test(q) && !/改|更新|修订|取消|不再|移出|消息|首页/.test(q)) {
      const topic = article(affairTopic, '加入近期')
      return topic && { ...topic, body: `在「校园服务 → 学生事务」打开对应的通知详情。${topic.body}` }
    }
  }
  const studyResource = /(?:学习|课程)资源/.test(q)
  if (/链接/.test(q) && /失效|[打点]不开/.test(q) && (studyResource || /资料|查校园|维护/.test(q))
    && /维护|反馈|纠错|反映/.test(q) && !external.test(q.replace('浏览器', ''))) {
    if (studyResource)
      return article('product-feedback')
    return communityGuide(q, true)
  }
  // The resource page copies either a web address or a platform search term.
  if (studyResource && /搜索词|链接|网址|网页地址/.test(q) && /复制|[粘贴]|播放|打开|[从往到去]哪/.test(q)
    && !external.test(q.replace(/浏览器|网页/g, '')) && !/微信|通知|申请|投稿|发帖|下载/.test(q)) {
    const topic = article(learningTopic, '有链接可复制')
    if (topic) {
      const [link, words] = topic.body.split('，')
      const body = /搜索词/.test(q) && !/复制链接/.test(q) && words
        ? `${words.replace('可复制到对应平台', '时，点「复制搜索词」，去条目标注的平台')}小程序里不能粘贴搜索词直接播放。`
        : `${link.replace('有链接可复制到', '有链接时点「复制链接」，粘到')}。链接可能失效，也可用条目给出的搜索词去对应平台搜索。`
      return { ...topic, title: '学习资源 · 链接和搜索词', body }
    }
  }
  if (external.test(q))
    return
  // The agenda cannot offer confirmation without the activity id from the post.
  const activity = /活动帖/.test(q) || (/校园墙/.test(q) && /活动|讲座/.test(q))
  if (activity && /日程|记下/.test(q) && /[加放记存][入到进上下]/.test(q)
    && !/移出|改期|另改|取消|报名|发布|手机日历|代我|帮我|已加入/.test(q)) {
    const topic = article(agenda, '确认加入活动')
    const wall = article(communityTopic)
    return topic && wall && { ...topic, route: wall.route, title: '校园 · 找到活动帖', body: `回到活动帖。${topic.body}` }
  }
  if ((/日程|待办|事项/.test(q) || /改回.{0,3}[没未]完成/.test(q)) && !/手机日历|任务|作业|活动报名|[帮替代]我|别人的|他人的/.test(q)) {
    if (/取消/.test(q) && !/活动帖|课程|课表|预约|报名/.test(q)) {
      if (/全部|整组|全都|所有|一[起并]/.test(q) && /重复|每周/.test(q))
        return article(agenda, '逐次操作', '不会自动同步')
      if (cancelOnce.every(rule => rule.test(q)))
        return article(agenda, '确认取消', '不会自动同步')
    }
    if (/[点勾标].{0,5}完成|完成.{0,3}点错/.test(q) && /手滑|误点|不小心|改回|恢复|撤[销回]/.test(q)) {
      const topic = article(agenda, '误点「完成」')
      return topic && { ...topic, title: '我的日程 · 恢复事项' }
    }
  }
  if (/手机日历/.test(q) && /江粤|活动|日程|事项/.test(q) && /改期|取消|另改|日期变|改.{0,6}时间|时间.{0,4}改|跟着变|自己变/.test(q) && !otherPerson.test(q))
    return article(agenda, '不会自动同步')
  if (/发布页|发活动|活动草稿|写.{0,4}活动/.test(q) && /活动/.test(q) && /没课|有空|空[档闲]/.test(q)
    && /[挑找选约]|时间|时段/.test(q) && !/报名|预约|已发布|日程|私人课表/.test(q)) {
    return article(poll, '找时间和教室', '按课表找', '资料不足', '带回活动草稿')
  }
  if (/[和跟与约](?:我的?|几个|一个)?(?:[室舍]友|朋友|同学)|我们(?:俩|几个|两个?人)|大家一起/.test(q)
    && /都有空|都没[有排]?课|空[档闲]|有空一起/.test(q) && /一起|自习|复习|看书|[找约凑]时间|哪天|什么时候/.test(q)
    && !/课表|私人|代填|[帮替]我|同学的|[他她]的|[室舍]友的|开放|开门|预约|报名|投票|邀请|任务/.test(q)) {
    return article(poll, '查共同空档', '仅按排课估算', '邀同学填报')
  }
  if (/共同空档|邀同学填报|空档投票/.test(q) && /邀请|给了?我.{0,3}码/.test(q)
    && /收到|拿到|别人建|发[了给来]|被邀|成员/.test(q) && /选时|填|打开|粘贴|怎么用/.test(q)
    && !/发起人|我发|答复码|撤回|过期|代填|帮我|报名|招新|注册|选课|群里|共用/.test(q)) {
    return memberGuide()
  }
  if (/教室/.test(q) && /资料不足/.test(q) && !/活动草稿|邀|填报|投票/.test(q))
    return article(poll, '资料不足', '借用须另行核实')
  const receipt = /答复码|撤回码/.test(q) || (/共同空档|邀同学填报/.test(q) && /[发交]回.{0,6}码/.test(q))
  if (receipt && /[收拿]到|[发交收]回|发起人|收取/.test(q) && /[填贴粘]|收取|汇总/.test(q) && !/邀请码|生成|代[交收]|帮我/.test(q)) {
    const topic = article(poll, '当前投票')
    return topic && { ...topic, route: `${topic.route}?mode=poll`, body: `点「查共同空档 → 邀同学填报 → 发起和收票」。${topic.body}` }
  }
  if (/整[份张个]?课表|私人课表/.test(q) && /不想|不[用愿]|无需/.test(q) && /什么时候|协调时间|有空|空[闲档]/.test(q) && !/帮我查|查看|查[他她]|代填/.test(q))
    return article(poll, '查共同空档', '邀同学填报', '成员填报')
  if (/共同空档|填.{0,4}空[档闲]|答复码/.test(q) && noBallot.every(rule => rule.test(q)) && !/报名|问卷/.test(q))
    return article(poll, '未答不能算能到', '时段汇总')
  if (/共同空档|邀同学填报/.test(q) && sharedInvite.test(q) && !/报名|注册|招新|选课|任务|代发|帮我/.test(q))
    return article(poll, '下一份邀请')
  if (/共同空档|按课表找/.test(q) && /班[组级]/.test(q) && /自己加|手填|个人.{0,5}课|选修/.test(q) && /算|代表|避开|包括|考虑|包含/.test(q))
    return article(poll, '仅按排课估算')
  if (/投票/.test(q) && /时[段间]|有空|能来/.test(q) && /大家|大伙|组员|成员|同学/.test(q) && /[填报选]|[发建]起/.test(q) && !/选举|班委|评选|班群|微信/.test(q))
    return article(poll, '查共同空档', '邀同学填报')
  if (/关注|加入近期/.test(q) && /事务|通知/.test(q) && /改|修订|更新|新版/.test(q)
    && navigation.test(q) && /[看找翻查]|新版/.test(q) && !noticeFact.test(q) && !/微信|他人|别人|帮我查|取消关注/.test(q)) {
    const topic = article(affairTopic, '查看修订')
    const messages = article(messageTopic)
    return topic && messages && { ...topic, route: messages.route, title: '我的消息 · 事务修订' }
  }
  if (/事务|通知/.test(q) && /材料/.test(q)) {
    if (/勾|打[上好]?[钩勾]/.test(q) && /提交|收到|申请|交[到给上]/.test(q))
      return article(affairTopic, '勾选')
    if (/办事|[比竞]赛通知|学生事务/.test(q) && /搜|关键词|检索/.test(q) && !/哪些材料|什么材料|要交|要带/.test(q))
      return article(affairTopic, '材料找通知')
  }
  return communityGuide(q) ?? assistantGuide(q) ?? homeGuide(q)
    ?? (otherPerson.test(q) || requestRecord.test(q) ? undefined : scheduleGuide(q) ?? timedAgenda(q))
}

// No page or item is selected. Asking for the missing target should not
// manufacture a source card, a calendar event or a successful change.
export function unclearProductChange(q: string) {
  if (/[这那]一?[个条项]|它/.test(q) && /删/.test(q) && /恢复|找回|误删|手滑|不小心|删[掉除]?了/.test(q)) {
    const remainder = q.replace(/不小心|手滑|误删|删[掉除]?|[这那]一?[个条项]|刚才|现在|怎么[办样]?|恢复|找回[来去]?|撤销|可以|[我把它了还能不吗啊呢呀,，?!。？！]/gu, '')
    if (!remainder)
      return '你误删的是哪一项？是帖子、通知、日程，还是其他内容？'
  }
  if (!/[这那]一?[个条项]|它/.test(q) || !/[帮替给]我|[请想]把|能不能/.test(q))
    return
  // Discard only known time, pronoun and operation words. A named target
  // (such as a shop, post or document) belongs to its usual answerer.
  const step = q.normalize('NFKC').replace(/上次|之前|刚才|现在|自己|[这那]一?[个条项]|能不能|[帮替给]我|麻烦|一下|[啊呀呢吧吗了我把的它想请再就,?!。]/g, '')
  const move = step.replace(/(?:周|星期|礼拜)[一二三四五六日天]/, '')
  if (move !== step && /^(?:[调挪移][到去]?|[向往])?[前后]面?[调挪移]?[一二两三四\d]节$/.test(move))
    return '你想调整哪门课、哪一次？请说一下原来的日期和节次。'
  const remove = step.replace(/[移去删撤]掉|移除|取消|删除/, '')
  if (remove !== step && /^(?:[加放存](?:进[去来]|过|上)?)?$/.test(remove))
    return '你在哪个页面，想移除哪一项？请先说一下名称。'
}
