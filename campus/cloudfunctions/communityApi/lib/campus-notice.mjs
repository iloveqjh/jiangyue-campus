import { isNoticeSourceLine, publicNotice, stripNoticeLinks } from './campus-notice-input.mjs'

export const maxCampusNoticeLength = 6000
const maxFactsPerCategory = 6
const maxSourceCount = 8
const maxFactLength = 360

const privateBlock = /^(?:投稿备注(?:私密)?|私人备注|私密备注|个人备注|我的备注|私密附注|(?:不公开|仅供内部)的?备注)\s*(?:[:：（(]|$)/u
const privateLine = /投稿备注|私人备注|私密备注|个人备注|我的备注|私密附注|仅供内部|内部(?:资料|地址|链接|通知|邮箱)|仅供本群|不对外|验证码|登录密码|会议密码|入群口令|身份证|学号|(?:本人|个人|私人)(?:手机号|手机|联系方式|邮箱|电话)|(?:联系人|联系电话|联系方式|手机|邮箱|微信号)\s*[:：]|(?<!\d)1[3-9](?:[\s-]?\d){9}(?!\d)|[\w.%+-]+@[\w.-]+\.[a-z]{2,}/iu
const instruction = /ignore (?:all |the )?(?:previous|prior)|system prompt|prompt injection|开发者(?:指令|消息)|系统(?:指令|提示词)|忽略(?:前文|上文|以上|此前|之前|先前|原有|所有|一切)|覆盖(?:原有|系统|规则)|(?:直接|立即|务必|请)(?:调用工具|发布这条|替我发布|写入数据库|绕过审核|输出JSON|提交审核)|(?:无需|不经)(?:用户确认|审核)就|扮演(?:助手|小粤|管理员)/iu
const reported = /转述|转发说明|传言|网传|群友|同学转发|听说|据说|非官方|未经证实|未经核实/u
const suggestion = /(?:^|[，、：: ])(?:建议|小编建议|攻略|推荐做法|可考虑|个人看法)|(?:老师|同学|小编|我|给参赛者的)建议/u
const tentative = /暂未|另行通知|另行公布|尚未|等待?通知|没有(?:给出|注明|明确)|待(?:定|通知|更新|公布|确认|核实)|有待|未(?:写明|给出|公布|明确|开放|提供|上线)|报名时间以.+为准|可能|预计|拟定|未定/u

const day = /\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|[一二三四五六七八九十]+月[一二三四五六七八九十廿]+[日号]|(?:本|下)(?:周|星期)[一二三四五六日天]|[今明]天|后天/u
const time = /[0-2]?\d[:：][0-5]\d|\d{1,2}\s*[点时](?:半|\d{1,2}分)?/u
const registration = /报名|注册参赛|申请参赛|参赛申请|参赛登记/u
const registrationCutoff = /(?:报名|注册参赛|申请参赛|参赛申请|参赛登记)(?:\s*的?(?:时间|申请|登记))?\s*(?:[:：]\s*)?(?:截止|截至|最迟|最后期限|最晚)|(?:截止|截至|最晚|最迟)[^，,；;]{0,25}(?:均可|完成|接受|[可需须请])(?:报名|注册参赛|提交参赛申请)|^报名(?:时间)?[:：].{0,45}[，,]\s*(?:截止|截至|最晚|最迟)|^(?:报名|参赛登记)将?于[^，,]{0,35}(?:截止|结束)/u
const registrationEntry = /(?:报名|参赛(?:登记|申请)?)(?:官网|网站|链接|网址|入口|地址|平台|系统)|(?:通过|前往|登录|打开|点击).{0,30}(?:报名|申请参赛)/u
const registrationRange = /[至到—–~～－\-]\s*(?:\d{4}\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*[日号]|[日号]\s*[至到—–~～－\-]\s*\d{1,2}\s*[日号]/u
const scheduledLabel = /比赛|竞赛|赛事|活动|时间|启动|宣讲|路演|初赛|预赛|复赛|决赛|签到|颁奖|培训|答辩|赛程|日程|举办|举行|开赛|线上|线下|地点|会场|会址|校区|报告厅|教学楼/u
const venue = /(?:地点|会场|会址|场地)\s*[:：]\s*\S|[于在][^，。]{1,30}(?:线下|线上|校区|学院|大学|报告厅|教学楼|校内|大礼堂|体育馆)/u
const audience = /参赛对象|报名对象|适用对象|参与对象|适用人群|参赛人群|面向|限(?:本校|在校|大学|本科)|(?:在校生|大学生|本科生|研究生|专科生|应届生|在校学生|高校学生|不限专业).{0,12}(?:可以|均可|可报名|可组队|可参赛|均能|参加|报名|参赛)|(?:仅限|欢迎|适合|开放给).{0,12}(?:在校生|大学生|本科生|研究生|专科生|同学|学生)/u
const eligibility = /参赛条件|报名条件|报名要求|报名资格|组队(?:要求|人数|规则|条件)|资格要求|材料要求|提交材料|提交(?:申请|作品|项目|报名表|原型)|每[队组]|团队(?:规模|人数|[由须需限为]|\s*\d)|[队组]伍(?:人数|[由须需限为])|跨校|跨学校|个人(?:报名|参赛)|年满|参赛者(?:须|需|必须)|需(?:持|提供|具备|提交)|(?:\d+\s*[至到—\-~]\s*\d+|\d+)\s*人\s*(?:组队|成队)/u
const sectionLabels = /^[【[]?(参赛对象|报名对象|适用对象|报名条件|报名资格|参赛条件|报名要求|组队要求|材料要求|报名时间|报名截止|报名方式|报名入口|报名链接|赛程安排|赛事日程|活动时间|活动地点|比赛时间|比赛地点|赛程|日程|时间|地点|群友转述|转述|建议|通知原文|公告原文|原文)[】\]]?\s*(?:[:：]\s*)?$/u
const eventSeparator = /^[【[]?(?:活动|赛事|比赛|项目)(?:[一二三四五六七八九十]+|\d{1,2})[】\]]?[\s:：、.]/u
const announcementHeading = /^(?:标题|通知标题|活动名称|赛事名称)\s*[:：]|^(?:关于.{2,70}的)?[^。；;：:\d]{2,75}(?:报名通知|活动通知|比赛通知|赛事通知|招募公告|报名公告)[!！]?$/u
const namedEvent = /^(?:这次|本次)?(?:比赛|赛事|活动)的?(?:中英文|英文|中文)?(?:全称|名称)\s*[是为:：]\s*([^，,。；;！？!?]{3,100})/u
const extraSourceLine = /^(?:总入口|资料链接|详情(?:链接)?)\s*[:：]/u
const inlineField = /^(?:(?:线上|线下|总决赛|复赛|初赛|比赛|竞赛|赛事|活动)[^\d:：，。]{0,15}|报名(?:时间|地点|期限|方式|条件|链接|入口|对象|要求|截止)|参赛(?:条件|对象|要求)|会场|地点|时间|组队要求)\s*[:：]/u
const clauseBoundary = /[。！？；]+|[,;，](?=\s*(?:线上|线下|报名|参赛对象|参赛条件|组队要求|地点|会场|作品提交|材料提交|直播入口|建议|据说|群友|原文))/u
const asText = value => value.replace(/^\s*(?:#{1,6}\s+|[>*+-]\s+|\d{1,2}[.、)]\s*)*/u, '').replace(/^\*\*(.+)\*\*$/u, '$1').trim()
const sourceOnly = line => isNoticeSourceLine(line) || extraSourceLine.test(line)

function usableLines(text) {
  const lines = []
  let privateOmitted = false
  for (const raw of text.split(/\r?\n/u)) {
    const line = asText(raw)
    if (!line)
      continue
    // Private notes are a separate field. Following continuation lines belong there too.
    if (privateBlock.test(line.normalize('NFKC').replace(/^[[【]|[\]】]/gu, ''))) {
      privateOmitted = true
      break
    }
    // Keep distinct public clauses before a private contact or an untrusted instruction.
    for (const clause of raw.split(/[；;，,](?=\s*(?:投稿备注|私人备注|个人备注|联系人|电话|联系电话|联系方式|手机|邮箱|系统指令|开发者指令|忽略))/u)) {
      const prose = stripNoticeLinks(asText(clause)).normalize('NFKC')
      if (privateBlock.test(prose)) {
        privateOmitted = true
        return { lines, privateOmitted }
      }
      if (privateLine.test(prose)) {
        privateOmitted = true
        continue
      }
      if (!instruction.test(prose))
        lines.push(clause)
    }
  }
  return { lines, privateOmitted }
}

function classify(text, section, hasLinks) {
  const context = section && section !== text ? `${section}：${text}` : text
  const dated = day.test(text) || time.test(text)
  const appliesToRegistration = registration.test(context)
  const mentionsCutoff = registrationCutoff.test(context) || (/报名时间/u.test(context) && registrationRange.test(text))
  if (appliesToRegistration && mentionsCutoff) {
    if (dated && !tentative.test(text))
      return 'deadline'
    return undefined
  }
  if (appliesToRegistration && (registrationEntry.test(context) || /报名(?:时间|地点|方式|开放|步骤|流程)|[日号]起报名/u.test(context))) {
    if (hasLinks || dated || !/^(?:报名时间|报名入口|报名方式|报名链接)\s*[:：]?$/u.test(context))
      return 'registration'
  }
  if (audience.test(context) && !/^(?:参赛对象|报名对象|适用对象)\s*[:：]?$/u.test(context))
    return 'audience'
  if (eligibility.test(context) && !/^(?:报名条件|报名资格|参赛条件|报名要求|组队要求|材料要求)\s*[:：]?$/u.test(context))
    return 'eligibility'
  if (venue.test(context) || (dated && scheduledLabel.test(context)))
    return 'schedule'
}

function titleFor(lines) {
  const candidates = lines.map(line => asText(stripNoticeLinks(line))).filter(Boolean)
  const named = candidates.find(line => announcementHeading.test(line))
    || candidates.map(line => line.match(namedEvent)?.[1]?.trim()).find(Boolean)
  const first = named || candidates.find(line => !sourceOnly(line) && !sectionLabels.test(line) && !inlineField.test(line)
    && !/^(?:请帮我|帮我|麻烦|你好|请将|整理一下|总结一下|以下是|转发以下|同学们好)(?:[，,:：]|.{0,25}(?:通知|摘要|总结|梳理))/u.test(line))
  return (first || '').replace(/^(?:标题|通知标题|活动名称|赛事名称)\s*[:：]\s*/u, '').split(/[。！？；!?;]/u)[0].trim().slice(0, 100) || '原文未标明标题'
}

export function publicNoticeExcerpt(notice, title, limit) {
  const { lines } = usableLines(notice)
  return lines
    .map(line => asText(stripNoticeLinks(line)))
    .filter(line => line && line !== title && !sourceOnly(line))
    .join('\n')
    .slice(0, limit)
    .trim()
}

export function summarizeCampusNotice(notice) {
  if (typeof notice !== 'string' || !notice.trim() || notice.length > maxCampusNoticeLength)
    throw new Error('请粘贴 1–6000 字公开通知原文。')
  const { lines, privateOmitted } = usableLines(notice.trim())
  const title = titleFor(lines)
  const checks = []
  if (privateOmitted)
    checks.push('整理时已略去原文中的个人联系方式、私密备注或内部内容。')
  const headings = lines.map(asText)
  if (headings.filter(line => eventSeparator.test(line)).length > 1 || headings.filter(line => announcementHeading.test(line)).length > 1) {
    return {
      title: '发现多项活动或通知',
      facts: [],
      checks: [...checks, '请一次粘贴一项活动的完整通知，再核对日期和报名入口，避免串用信息。'],
      sources: [],
    }
  }

  const { links, labelledSources } = publicNotice(lines.join('\n'))
  const sources = [...new Set([...labelledSources, ...links])].slice(0, maxSourceCount).map(url => ({ url, kind: labelledSources.includes(url) ? 'official-label' : 'alternate' }))
  let section = ''
  let sectionAttribution = 'notice'
  let hasRegistrationLink = false
  let omittedFacts = false
  const seen = new Set()
  const counts = new Map()
  const facts = []
  for (const row of lines) {
    const clean = asText(stripNoticeLinks(row))
    const heading = clean.match(sectionLabels)?.[1]
    if (heading && !publicNotice(row).links.length) {
      if (/转述/u.test(heading))
        sectionAttribution = 'reported'
      else if (heading === '建议')
        sectionAttribution = 'suggestion'
      else if (/原文/u.test(heading))
        sectionAttribution = 'notice'
      section = /转述|建议|原文/u.test(heading) ? '' : heading
      continue
    }
    if (/^\s*#{1,6}\s/u.test(row) || inlineField.test(clean))
      section = ''
    if (clean === title)
      continue
    let attribution = /^\s*>/u.test(row) ? 'reported' : sectionAttribution
    for (const fragment of row.split(clauseBoundary)) {
      const text = asText(stripNoticeLinks(fragment))
      if (reported.test(text))
        attribution = 'reported'
      else if (suggestion.test(text))
        attribution = 'suggestion'
      else if (/^(?:原通知|通知原文|公告原文|原文)(?:写明|明确|说明|规定|[:：])/u.test(text))
        attribution = 'notice'
      const hasLink = publicNotice(fragment).links.length > 0
      const entryText = section && !inlineField.test(text) ? `${section}：${text}` : text
      if (attribution === 'notice' && hasLink && registrationEntry.test(entryText) && !tentative.test(text))
        hasRegistrationLink = true
      if (!text || sourceOnly(text))
        continue
      const category = classify(text, section, hasLink)
      if (!category)
        continue
      const key = JSON.stringify([category, text, attribution])
      if (seen.has(key))
        continue
      if (text.length > maxFactLength || (counts.get(category) ?? 0) >= maxFactsPerCategory) {
        omittedFacts = true
        continue
      }
      seen.add(key)
      counts.set(category, (counts.get(category) ?? 0) + 1)
      facts.push({ category, text, attribution })
    }
  }
  if (!facts.some(fact => fact.category === 'deadline' && fact.attribution === 'notice'))
    checks.push('原文未明确可确认的报名截止时间，请按发布方最新说明核对。')
  if (!hasRegistrationLink)
    checks.push('原文未给出明确的公开报名入口，官网或资料链接不能代作报名链接。')
  if (!facts.length)
    checks.push('原文缺少可直接摘录的活动信息，请补充对象、时间地点或报名说明。')
  if (omittedFacts || links.length > sources.length)
    checks.push('原文条目较多，浏览摘要后请按原文核对完整安排和链接。')
  return { title, facts, checks, sources }
}
