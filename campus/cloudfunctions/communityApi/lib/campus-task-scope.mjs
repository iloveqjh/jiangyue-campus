import { campusBoundaryReply } from './campus-request-scope.mjs'
import { asksForOthersCourses, keepsAccountOrInboxLocal } from './campus-sections.mjs'
import { spokenScoreAudience } from './spoken-score.mjs'

// These tools only accept public calendar navigation or a student's own
// manually supplied course. They never read an account, a class list or a timetable.
export function privateTaskContent(value) {
  const q = value.normalize('NFKC').replace(/\s+/gu, '')
  const withoutDates = q.replace(/(?:19|20)\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}(?!\d)日?/gu, '')
  return Boolean(campusBoundaryReply(q)) || keepsAccountOrInboxLocal(q) || Boolean(spokenScoreAudience(q))
    || /学号|考号|准考证|身份证|学生证|手机号|电话|邮箱|邮件|微信号|账号|帐号|密码|密钥|令牌|验证码|动态码|口令|姓名|我叫|住址|私信|私聊|个人资料|成绩|学分绩|绩点|排名|挂科|考场|学籍|名单|绑定|教务|校方|学校的?(?:系统|排课|课表|安排的课)|(?:真实|官方|学校下发的)课表|导入|同步课表|室友|舍友|同桌|同学的|同学们的|他人|别人|[他她]们?的(?:个人|本机|课表|课程|课)|[替帮给]其他?人|[替帮给][他她]/u.test(q)
    || /(?:查|调出|调取|读取|看|拉取)[^,;。!?]{0,8}(?:本人的?|我的|学校的)[^,;。!?]{0,4}(?:课表|课程安排|个人排课|考试安排)|(?:查|调取|读取)[^,;。!?]{0,12}(?:的课表|的排课|的考试安排)/u.test(q)
    || /(?:\d[-()·.]?){7,}|[\w.+-]+@[\w.-]+|https?:\/\/|(?:password|token|secret|api[_-]?key|bearer)\s*[:=]/iu.test(withoutDates)
}

const calendar = /校历|日历/u
const navigation = /打开|切[到回至换]|跳[到转至]|回到|返回|翻|转到|定位|调到|挪到|看|显示/u
const dateWords = /今[天日]|明[天日]|[后昨前]天|[上下这本当个]+(?:月|周|星期|礼拜)|月[初底末]|元旦|[一二三四五六七八九十\d]+[月日号]|\d{4}-\d{1,2}-\d{1,2}/u
const calendarFragment = /^(?:那[么就]?再?|[就再])?[往过第页\d一二两三四五六七八九十零年月日号上下前后个本今明昨天当周星期礼拜初底末元旦./-]+[呢吧啊？?。！!]*$/u
const addCourse = /(?:添加|新增|新加|[建加添]|录入|录|记入|记|填[进入到]?|排[进入到上]|加进去|放进|放到|存[到进]|写[到入进]).{0,14}(?:课表|课程|门课|节课|堂课)|(?:课表|课程).{0,12}(?:[加添记]|新建|新增|录入|排进)|[加添录记](?:一下|上)?[一两二]?门/u
const fieldMention = /周[一二三四五六日天\d]|星期|礼拜|\d\s*(?:[周节]|[-~—–至到]\s*\d)|第.{0,6}[周节]|单双周|单周|双周|每周|整学期|全学期|教室|地点|课程名|课名|课叫|叫作|叫做|教学楼|周次|教学周|节次|上课时间|上课的?地方/u
const sameCourse = /(?:刚才|刚刚|前面)(?:的|说的)?[这那一]?(?:门课|节课|个课程|课程)|[这那]门课|上一门课/u
const declinesAction = /^我?(?:不(?:需要|[用必要想])?|别)再?(?:打开|切到|添加|新增|[翻看加添录填记])/u
const bareCourseTime = /^(?:(?:周|星期|礼拜)[一二三四五六日天1-7])?第?[\d一二三四五六七八九十]+(?:[到至~—–-][\d一二三四五六七八九十]+)?[节周][呢吧啊?]*$/u
const unspecifiedTask = /^(?:(?:[帮替给]我)?(?:安排|处理|办)[^,;。!?]*(?:的|[这那]一?件)事|[^,;。!?]*(?:的|[这那]一?件)事(?:[帮替给]我)?先?(?:安排|处理|办)(?:一下)?)[呢吧啊?]*$/u

const courseFieldLabels = [
  [/课程名|课名/u, ['name']],
  [/星期|礼拜|周[几一二三四五六日天1-7]|哪天/u, ['weekday']],
  [/节次|第[\d一二三四五六七八九十到至~—–-]+节|第几节/u, ['startPeriod', 'endPeriod']],
  [/上课时间/u, ['weekday', 'startPeriod', 'endPeriod']],
  [/周次|教学周|第[\d一二三四五六七八九十到至~—–-]+周|[第哪上]几周/u, ['weeks']],
  [/地点|教室|上课位置|上课的?地方/u, ['location']],
]
const tentativeField = /(?:没有?|未)(?:最终|正式)?(?:选|想好|决定|确定|定|确认|弄清|公布|排好|敲定|落实)|不(?:确定|清楚|知道|记得|晓得)|待(?:定|确认|核实|通知)|等(?:老师)?通知|未知|不详|可能|也许|说不准|二选一/u
const rejectedField = /不是|并非|不算|[不别][选填]|排除|作废|取消|无效|去掉|撤回|留空/u
const formerValue = /原[来本先定]|原计划|以前|先前|之前|起初|最初/u
const replacementValue = /^(?:现在|现已|现改|现确认|目前|后来|最终)|[改换调][到为成]/u
const newValue = /明确|确认|确定|^就是|^[是为].+/u
const hesitation = /^(?:嗯+|呃+|啊+|那个|怎么说呢)$/u
const courseDigits = '一二三四五六七八九'
const courseNumber = /\d+|[一二三四五六七八九]|十[一二三四五六七八九]?/gu
const weekdayNames = '一二三四五六日天'

export function explicitCourseWeekdays(question) {
  return new Set(Array.from(question.matchAll(/(?:周|星期|礼拜)\s*([一二三四五六日天]|[1-7](?!\d))/gu), ([, day]) =>
    /\d/u.test(day) ? Number(day) : Math.min(weekdayNames.indexOf(day) + 1, 7)))
}

export function numericCourseField(value) {
  if (/^\d+$/u.test(value))
    return Number(value)
  if (value.startsWith('十'))
    return 10 + (value.length === 2 ? courseDigits.indexOf(value[1]) + 1 : 0)
  return courseDigits.indexOf(value) + 1
}

export function explicitCourseValues(question, unit, max) {
  const number = `(?:${courseNumber.source})`
  const prefix = String.raw`(?<![\d一二三四五六七八九十、,])(?:第\s*|(?=\d))`
  const range = String.raw`${number}(?:\s*${unit}?\s*[到至~—–-]\s*第?\s*${number})?`
  const phrase = new RegExp(String.raw`${prefix}(${range}(?:\s*[、,]\s*第?\s*${range})*)\s*${unit}`, 'gu')
  // Keep joined periods as a list so the adjacency check still rejects gaps.
  const schedule = unit === '节'
    ? question.replace(/([\d一二三四五六七八九十])\s*(?:节\s*)?[和及]\s*(?:第\s*)?(?=[\d一二三四五六七八九十]+\s*节)/gu, '$1、')
    : question
  return Array.from(schedule.matchAll(phrase), ([, values]) =>
    values.split(/[、,]/u).flatMap((part) => {
      const [first, last = first] = part.match(courseNumber).map(numericCourseField)
      if (first < 1 || last < first || last > max)
        return [Number.NaN]
      return Array.from({ length: last - first + 1 }, (_, offset) => first + offset)
    }))
}

export function courseDraftEvidence(question) {
  const statements = new Map()
  const unresolved = new Set()
  const revised = new Set()
  let recentFields = []
  const clauses = question.normalize('NFKC').split(/[,。;!?\n]|但是|不过|而是|但|(?:并且|而且|且|同时|以及|和)(?=地点|教室|上课位置|教学周|周次|节次|课程名)|(?=(?:现在|现已|现改|现确认|后来|最终)(?:[还仍尚未要改第]|确认|确定|明确|位于))/u)
  for (const clause of clauses) {
    const probe = clause.replace(/\s+/gu, '').replace(/《[^》]*》|「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"/gu, '')
    if (!probe || hesitation.test(probe))
      continue
    const labelled = courseFieldLabels.flatMap(([label, keys]) => {
      const match = label.exec(probe)
      return match ? [{ keys, tail: probe.slice(match.index + match[0].length).replace(/^[用是为:：]/u, '') }] : []
    })
    const pending = tentativeField.test(probe) || rejectedField.test(probe)
      || labelled.some(({ tail }) => /\S+(?:还是|或者|或)\S+/u.test(tail))
    const old = formerValue.test(probe)
    const replacement = replacementValue.test(probe)
    const confirms = replacement || newValue.test(probe)
    const fields = labelled.length ? [...new Set(labelled.flatMap(item => item.keys))] : (pending || old || confirms) ? recentFields : []
    recentFields = fields
    for (const field of fields) {
      if (pending || old) {
        unresolved.add(field)
        revised.add(field)
        statements.delete(field)
        continue
      }
      const supersedes = unresolved.delete(field) || replacement
      if (confirms || supersedes)
        revised.add(field)
      if (supersedes)
        statements.set(field, [])
      // An explicit change replaces the old value of that field only.
      const updated = clause.split(/[改换调][到为成]/u).at(-1)
      const current = updated !== clause && courseFieldLabels.some(([pattern, keys]) => keys.includes(field) && pattern.test(updated))
        ? updated
        : clause
      statements.set(field, [...statements.get(field) ?? [], current])
    }
  }
  return { unresolved, revised, text: field => (statements.get(field) ?? []).join(',') }
}

// A verbatim candidate can still be a historical, rejected, or tentative value.
export function keepConfirmedCourseFields(question, draft) {
  const confirmed = { ...draft }
  const evidence = courseDraftEvidence(question)
  for (const field of evidence.unresolved)
    delete confirmed[field]
  for (const field of evidence.revised) {
    const proposed = confirmed[field]
    if (proposed === undefined)
      continue
    const text = evidence.text(field)
    if (field === 'weekday') {
      const days = explicitCourseWeekdays(text)
      if (days.size !== 1 || !days.has(proposed))
        delete confirmed[field]
    }
    if (field === 'startPeriod' || field === 'endPeriod') {
      const periods = explicitCourseValues(text, '节', 12)
      const limit = field === 'startPeriod' ? periods[0]?.[0] : periods[0]?.at(-1)
      if (periods.length !== 1 || limit !== proposed)
        delete confirmed[field]
    }
    if (field === 'weeks') {
      const values = explicitCourseValues(text, '周', 19)
      if (values.length !== 1 || values[0].length !== proposed.length || !proposed.every(week => values[0].includes(week)))
        delete confirmed[field]
    }
    if ((field === 'name' || field === 'location') && !text.replace(/\s+/gu, '').toLowerCase().includes(proposed.normalize('NFKC').replace(/\s+/gu, '').toLowerCase()))
      delete confirmed[field]
  }
  return confirmed
}

function taskIntentText(question) {
  return question
    .replace(/「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"/gu, quoted => /^(?:公开)?(?:日历|校历)$/u.test(quoted.slice(1, -1)) ? quoted : '')
    .split(/[,;。!]/u)
    .filter(clause => clause && !declinesAction.test(clause))
    .join('，')
}

// Keep the anchor explicit. Only a complete, subjectless correction can
// inherit a selected day. A course reschedule is a different operation.
export function selectedCalendarChange(question, selected) {
  const plain = question.normalize('NFKC').replace(/\s+/gu, '').replace(/^[哎噢哦啊][,。]?/u, '')
  const q = plain.replace(/^(?:(?:不对){1,2}|说错了|我记错了|改一下)[,。]?/u, '').replace(/[啊呢呀吧。!?]+$/u, '').replace(/(?:看看|才对|,我(?:要|得|打算)(?:出发|回家|回校|返校|离校))$/u, '')
  const move = /^(?:那[么就]?)?[从按在]?(?:刚才|刚刚|上次|前面)?(?:选的|[这那]一?天|这个日期)?(?:的基础上)?[再就]?[往向]?([前后回]|提前|推迟|延后|顺延)[移推挪数翻退]?(\d{1,3}|[一二两三四五六七八九]|十[一二三四五六七八九]?)个?(天|周|星期|礼拜)$/u.exec(q)
  if (move) {
    const count = move[2] === '两' ? 2 : numericCourseField(move[2])
    const days = count * (move[3] === '天' ? 1 : 7)
    return { days: /前|回/u.test(move[1]) ? -days : days }
  }
  const date = /^(?:那|是|改成|改到|换到|我要看)?(?:刚才|上面|原来|刚刚)?(?:选的)?(?:那个?月|同(?:一个)?月|那个?(\d{1,2}|[一二三四五六七八九]|十[一二]?)月)?的?(\d{1,2}|[二三]?十[一二三四五六七八九]?|[一二三四五六七八九])[号日]$/u.exec(q)
  if (date) {
    const day = spokenDateNumber(date[2])
    if (date[1] && selected) {
      const month = spokenDateNumber(date[1])
      return { day, months: month > 0 && month <= 12 ? month - Number(selected.slice(5, 7)) : Number.NaN }
    }
    return { day }
  }
}

export function invalidCalendarDate(question) {
  const date = /(?<!\d)(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/u.exec(question.normalize('NFKC'))
  if (!date)
    return false
  const [, year, month, day] = date.map(Number)
  const value = new Date(Date.UTC(year, month - 1, day))
  return value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day
}

export function spokenDateNumber(part) {
  return part.indexOf('十') === 1
    ? numericCourseField(part[0]) * 10 + (part[2] ? numericCourseField(part[2]) : 0)
    : numericCourseField(part)
}

export function campusTaskScope(question, previousMode) {
  if (typeof question !== 'string' || !question.trim() || question.length > 140)
    return
  if (campusBoundaryReply(question))
    return { mode: 'local' }
  const q = question.normalize('NFKC').replace(/\s+/gu, '')
  if (asksForOthersCourses(q))
    return { mode: 'local' }
  if (privateTaskContent(question))
    return previousMode || (calendar.test(q) && (navigation.test(q) || dateWords.test(q))) || addCourse.test(q) ? { mode: 'local' } : undefined
  const intent = taskIntentText(q)
  if (!intent)
    return
  if (calendar.test(intent) && /从哪|在哪|哪里|入口|哪个按钮|怎么进/u.test(intent))
    return
  const opensCalendar = calendar.test(intent) && (navigation.test(intent) || dateWords.test(intent))
  const addsCourse = addCourse.test(intent)
  const dateCorrection = /^(?:日期|日子|时间|月份)?我?(?:说错|选错|讲错|记错|弄错|写错)了?[,。]?(?:是|改[成到为]|应该是)?/u
  const followsCalendar = previousMode === 'calendar' && (selectedCalendarChange(q) || calendarFragment.test(q.replace(dateCorrection, '').replace(/[。!]$/u, '')) || (navigation.test(q) && dateWords.test(q)) || /再往?[前后左右]翻|[上下]一页/u.test(q))
  // Having a draft does not make any short utterance a course update.
  const bareField = /^(?:[一二三四五六七八九十\d至到、,~—–-]+|[a-z]?\d{2,4}|\p{Script=Han}{1,8}[楼馆区座][a-z]?\d{1,4})[。!]?$/iu
  const followsCourse = previousMode === 'course' && (fieldMention.test(q) || bareField.test(q.replace(/^(?:改[成为到]|补[个上])/u, '')))
    && !/什么|如何|怎么|哪里|哪儿|在哪|能否|可以吗|几[点号]|[吗呢？?]|图书馆|去哪里|查[询看]|我想问|顺便问|换个问题|帮我查/u.test(q)
  const pendingCourseNotice = (addsCourse || followsCourse) && /待通知|等(?:老师)?通知/u.test(intent) && courseDraftEvidence(question).unresolved.size > 0
  if (/取消|算了|别[再加录存翻]|不[要想用](?:再|帮我)?(?:[加录存翻]|打开)|删[掉除]|怎么|怎样|如何|教程|教我|首次配置|初始化|设置入口|哪个按钮|哪里点|在哪[里儿]?点|哪[个一]?(?:页|入口)|(?:新?建|创建|生成).{0,8}(?:空白?|自己的|本机的?)?课表/u.test(intent))
    return
  if (/有没有|是否|是不是真的|真的有|有课吗|上什么课|几节课|哪[几一]节有课|[我他她].{0,6}(?:有什么课|有哪[几门些]课)|规定|政策|放几天|放假时间|补课吗|要上课吗|报名|查成绩|查课表|查(?:我|一下我)的?(?:课|考试)|凭证/u.test(intent)
    || (!pendingCourseNotice && /通知/u.test(intent))) {
    return
  }
  if (opensCalendar && addsCourse)
    return { mode: 'clarify' }
  if (opensCalendar)
    return { mode: 'calendar', usePrevious: Boolean(followsCalendar) }
  if (addsCourse)
    return { mode: 'course', usePrevious: previousMode === 'course' && sameCourse.test(q) }
  if (unspecifiedTask.test(intent) && dateWords.test(intent))
    return { mode: 'clarify' }
  if (!previousMode && bareCourseTime.test(intent))
    return { mode: 'clarify' }
  if (followsCalendar)
    return { mode: 'calendar', usePrevious: true }
  if (followsCourse)
    return { mode: 'course', usePrevious: true }
}
