import type { CredentialQuestion } from '../../../cloudfunctions/communityApi/lib/campus-sections.mjs'
import type { CampusMaterial } from '../../types/materials'
import { credentialQuestion, mentionsCredential } from '../../../cloudfunctions/communityApi/lib/campus-sections.mjs'

// A matching title identifies the record. A student's specific question still needs
// a supporting field or passage inside that record.
interface WechatChannelQuestion { kind: 'account' | 'delivery', frequency?: RegExp, subject?: RegExp }
type CredentialDetail = CredentialQuestion & { carry: boolean }
export type DetailQuestion = 'documents' | 'steps' | 'cost' | 'location' | 'proxy' | 'phone' | CredentialDetail | WechatChannelQuestion | { kind: 'expense', subject: string }

function carryRequirement(text: string, document: string) {
  const requirements = text.split(/(?:[须需应要得请]|不必|不用)(?:携带|带上?)/).slice(1)
  return requirements.some(part => mentionsCredential(part.split(/[，,。；;！？!?\n或但凭用可]/)[0]!, document))
}

export function detailQuestion(q: string): DetailQuestion | undefined {
  const credential = credentialQuestion(q)
  if (credential)
    return { ...credential, carry: carryRequirement(q, credential.documents[0]!) }
  if (/微信(?!小程序)/.test(q)) {
    if (/推送|推到|(?:发|送)(?:给|到)|发送|微信.{0,4}通知|通过微信.{0,8}通知/.test(q)) {
      const frequency = [/每周|每星期|每礼拜/, /每天|每日/].find(pattern => pattern.test(q))
      const subject = [/菜单|菜谱|餐单/, /营业时间|营业时段/, /活动通知|活动公告/, /办理进度|办理进展/].find(pattern => pattern.test(q))
      return { kind: 'delivery', frequency, subject }
    }
    if (/微信号|公众号|公开微信|官方微信/.test(q))
      return { kind: 'account' }
  }
  if (/代[办领取拿]|(?:同学|室友|舍友|朋友|别人)(?:帮|替)我(?:去|过去)?[办领拿取]|一定要本人|必须本人/.test(q))
    return 'proxy'
  if (/电话|怎么联系|联系方式/.test(q))
    return 'phone'
  const expense = /(住宿|交通|车旅)(?:费|费用)?(?:谁来?(?:掏钱|出钱|承担|负责|出)|要自理|自理)/.exec(q)
  if (expense)
    return { kind: 'expense', subject: expense[1]! }
  if (/多少钱|收多少钱|怎么收费|收费吗|要收费|收费标准|要钱吗|免费吗|工本费|票价|费用|报名费|参赛费|[要得用][交缴给花]钱|收不收费|要不要钱/.test(q))
    return 'cost'
  if (/要带|带[点些上]?(?:什么|啥|哪些)|要什么材料|需要.{0,4}材料|哪些材料|什么证件|(?:提交|递交|上传|交|准备)(?:什么|啥|哪些)/.test(q))
    return 'documents'
  if (/怎么办理|怎么补办|如何办理|怎么办手续|怎么申请|办理流程|报名流程|怎么报名|如何报名/.test(q))
    return 'steps'
  if (/在哪|在什么地方|哪里|哪儿|几楼|几层|哪层|哪一层|哪栋|哪一栋|地址|位置|哪一?个(?:窗口|报告厅|会场|教室|场馆)|几号窗口/.test(q))
    return 'location'
}

const details = {
  proxy: { label: '是否允许他人代办或代领', evidence: /代[办领取拿]|本人(?:亲自|到场)|[须由限]本人(?:办理|领取|取件)|委托他人/ },
  documents: { label: '办理材料', evidence: /携带|需带|带上|带齐|出示|(?:提交|上传)[^，。；\n]{0,15}(?:证|表|材料|复印件|信息|说明|文件|作品|附件)|所需材料|无需材料/ },
  steps: { label: '办理步骤', evidence: /办理流程|依次|第一步|登录|填写|提交|领取|办理手续/ },
  cost: { label: '收费金额或标准', evidence: /免费|免收|不收费|不收取|[\d一二两三四五六七八九十]+(?:\.\d+)?\s*(?:元|块钱)|另行收费|收费标准待/ },
  location: { label: '具体位置', evidence: /位于|坐落|在[^。\n]{0,22}(?:[层楼门侧旁室栋座街]|路口)|[一二三四五六七八九十\d]+\s*(?:[楼层室]|号门)/ },
}

function evidenceTexts(item: CampusMaterial): string[] {
  const c = item.content
  return [c.summary, c.notes, ...(item.kind === 'affair'
    ? [item.content.originalText, ...(item.content.process || [])]
    : (item.content.sections || []).map(part => part.text))]
    .filter((value): value is string => Boolean(value?.trim()))
}

function credentialAnswer(item: CampusMaterial, request: CredentialDetail): string {
  if (request.documents.length > 1)
    return '你提到了多种凭证，请先选一种，并告诉我想用它办理哪件事。'
  const document = request.documents[0]!
  if ((item.kind === 'affair' && item.content.verificationStatus === 'pending')
    || (item.kind === 'service' && item.content.dataStatus === 'pending')) {
    const question = request.carry ? `是否需要携带${document}` : `能否凭${document}这样办理`
    return `这份资料仍待核实，无法确认${question}，请向受理方确认。`
  }
  const texts = evidenceTexts(item)
  if (item.kind === 'affair')
    texts.push(...(item.content.requirements || []), ...(item.content.materials || []))
  return request.operations.map(({ label, pattern }) => {
    const supported = (body: string, title = '') => {
      const clauses = body.replace(/[，,]\s*(?=即可|才可|方可|方能)/g, '').split(/[，,。；;！？!?\n]/u)
      return clauses.some((clause) => {
        if (!mentionsCredential(clause, document) || !(pattern.test(clause) || pattern.test(title)))
          return false
        // Acceptance alone does not establish a requirement to bring the document.
        if (request.carry)
          return carryRequirement(clause, document)
        return /凭|出示|持|携带|需带|使用|可以|可用|接受|认可|允许|不得|不能|不可|不收|不认|不适用/.test(clause)
      })
    }
    const matches = new Set(texts.filter(body => supported(body)))
    if (item.kind !== 'affair') {
      for (const { title, text } of item.content.sections || []) {
        if (!matches.has(text) && supported(text, title))
          matches.add(`「${title}」${text}`)
      }
    }
    if (matches.size === 1)
      return request.operations.length > 1 ? `${label}：${[...matches][0]}` : [...matches][0]!
    const question = request.carry ? `${label}是否需要携带${document}` : `能否凭${document}${label}`
    return matches.size
      ? `资料中有多条涉及${document}${label}的说明，请打开原文向受理方确认适用条件。`
      : `这份资料没有写明${question}，请向受理方核实。`
  }).join('\n')
}

export function detailAnswer(item: CampusMaterial, kind: DetailQuestion): string {
  if (kind === 'phone') {
    const phone = item.kind === 'service' && item.content.dataStatus !== 'pending' && item.content.dataStatus !== 'demo' && item.content.phone
    return phone ? `${item.content.name}的联系电话是 ${phone}。` : '这份资料没有可核实的联系电话。'
  }
  if (typeof kind === 'object' && 'kind' in kind) {
    if (kind.kind === 'expense') {
      const text = evidenceTexts(item).flatMap(part => part.split(/[。！？；;\n]/u)).find(line => line.split(/[，,]/u).some(clause => clause.includes(kind.subject) && /自理|承担|报销|自费|由.{1,12}(?:支付|负责)|免[收费]/.test(clause)))
      return text || `这份资料没有写明${kind.subject}费由谁承担，请向主办方核实。`
    }
    if ((item.kind === 'affair' && item.content.verificationStatus === 'pending') || (item.kind === 'service' && item.content.dataStatus === 'pending'))
      return '这份资料仍待核实，请向部门核实当前的微信渠道。'
    const passages = evidenceTexts(item).flatMap(part => part.match(/[^。！？\n]+[。！？]?/g) || [])
    if (kind.kind === 'account') {
      const account = passages.find(part => /(?:公开微信号?|官方微信号?|微信公众号|公众号|微信号)[为是叫：:\s][^。，\n]+/.test(part)
        && !/个人|私人|辅导员|老师|同学|工作人员/.test(part))
      return account || '这份资料没有列出部门的公开微信账号，请向该部门核实。'
    }
    const statement = passages.find(part => part.split(/[，,。；;\n]/u).some(clause =>
      /(?:通过|使用|经|用)?微信(?:公众号)?(?:向.{1,12})?(?:推送|通知|发送)|(?:发送?|推送?|通知)[到至给](?:本人|个人|学生)?的?微信/.test(clause)
      && !/提交|上报|报送|交给|(?:同学|申请人|学生|你)(?:每周|每天|[需请应须要可]|自行)*(?:通过|使用|用)?微信(?:发送|推送)/.test(clause)
      && (!kind.subject || kind.subject.test(clause))
      && (!kind.frequency || kind.frequency.test(clause) || /不(?:会|再)?(?:通过|使用)?微信(?:通知|推送|发送)/.test(clause))))
    return statement || '这份资料没有写明是否会按你问的方式通过微信发送，请向发布部门核实。'
  }
  if (typeof kind === 'object')
    return credentialAnswer(item, kind)
  if (kind === 'location' && item.kind === 'nearby' && !item.content.locationVerified)
    return item.content.outbound || '这份资料还没有核实具体位置或前往路线。'
  if (kind === 'location' && item.content.location)
    return item.content.location
  if (item.kind === 'affair') {
    const lines = kind === 'documents' ? item.content.materials : kind === 'steps' ? item.content.process : undefined
    if (lines?.length)
      return lines.join('\n')
  }
  const field = details[kind]
  // Keep qualification and exceptions with the original paragraph.
  const excerpt = evidenceTexts(item).find(part => field.evidence.test(part)
    && (kind !== 'cost' || /收费|费用|报名费|参赛费|工本费|票价|价格|售价|定价|免费|免收|每[份张页次人]/.test(part)))
  return excerpt || `这份资料没有写明${field.label}，请向维护方核实。`
}

export function schedulePassage(item: CampusMaterial): string | undefined {
  if (item.kind === 'service' && item.content.openingText)
    return item.content.openingText
  return evidenceTexts(item).find(part => /(?:工作日|周末|每天|周[一二三四五六日天]|开放|营业|供餐)[^。\n]{0,20}\d{1,2}[:：]\d{2}/.test(part))
}

// “开到哪里” can mean a destination. “这班车开到哪里了” asks for live progress.
const vehicleProgress = /(?:现在|目前|已经)?[开驶走]?到哪[里儿]?了[呢吗么呀啊吧？?。！!]*$/
function vehicleProgressFollowUp(q: string) {
  if (/^(?:大概|估计|那)?还(?:要|得|需要)?(?:在[这那][里儿边]?)?等(?:多久|多少分钟|几分钟)[呢吗么呀啊吧？?。！!]*$/u.test(q))
    return true
  if (/^(?:那么?|请问)?(?:这[辆趟班]车|公交车?|车)?还[能有要得]?[过走开]?(?:几|多少)站(?:才[能会]?|就)?到(?:我这[里儿边]?|这站|本站)[呢吗么呀啊吧？?。！!]*$/u.test(q))
    return true
  if (/^(?:那|请问)?(?:这[辆趟班]车|公交车?|车)?(?:距离|离)(?:我这[里儿]?|我|本站|这站)(?:大概)?还[有差剩](?:几|多少)站[呢吗么呀啊吧？?。！!]*$/u.test(q))
    return true
  if (!vehicleProgress.test(q))
    return false
  const subject = q.replace(vehicleProgress, '')
  return /^(?:那么?|请问)?我?(?:能不能|可不可以|可以|能)?(?:[看查]到?|告诉我)?(?:现在|目前)?(?:[这那]一?[辆趟班](?:公交车?|巴士|车)?|公交车?|巴士|车)$/.test(subject)
}

export function asksLiveArrival(q: string): boolean {
  if (vehicleProgressFollowUp(q) || (vehicleProgress.test(q) && /\d+[a-z]?(?:路|号线)|公交|巴士/.test(q)))
    return true
  return /实时|还要等多久|还得等多久|还.{0,3}(?:多久|几分钟).{0,5}(?:到|来)|(?:多久|几分钟)[才能会]?到(?:站|我这|这里)|车[开驶]?到哪[儿里]?了/.test(q)
}

// Only subjectless follow-ups may inherit a record. Arbitrary words between the
// weekday and the action could name a different place, which needs its own search.
export function contextualQuestion(q: string): 'weekend' | 'arrival' | 'hours' | 'phone' | undefined {
  const plain = q.replace(/^(?:请问|我?想问一?下?|我有点赶|我赶时间)[，,]?/, '').replace(/(?:来着|[不呢吗么呀啊吧？?。！!])+$/, '')
  const bare = plain.replace(/^(?:[那这]个(?:地方|服务点)|[那这][家边里儿]|它|刚才那家|那么?)的?/, '')
  const later = bare.replace(/^(?:不再?(?:问|查)(?:位置|地点|地址)了?[,，]?)?(?:就说)?(?:它|这家|那里)?(?:表上|按表)?/, '')
  if (/^(?:[今明]早|早上|上午)(?:第一趟|头一趟)?(?:过去|去|到)?呢?[,，]?最早几[时点]$/.test(bare))
    return 'hours'
  if (/^(?:上午|下午)(?:[这那]?一?段)?[从到]?(?:几点|几时)(?:开始|结束|(?:再|重新)开门?)?$/.test(bare))
    return 'hours'
  if (/^(?:[早晚]班(?:几点(?:开[始门]?|结束|到几点)?)?|(?:两班)?中间(?:歇|休息|停|间隔)(?:多久|多长时间|多少分钟)|(?:每天|一天)?(?:按表|一般)?(?:开放|营业|开门|开馆)(?:多久|多长时间|多少|几个)个?(?:钟头|小时)?|(?:节假日|工作日)又?比(?:上课日|工作日|节假日)(?:早|晚)(?:多久|几个小时|多少分钟)才?开[门始]?)$/.test(later))
    return 'hours'
  const arrival = later.replace(/^我/, '')
    .replace(/^(?:刚?[记说]错了[.,]*是?)?(?:工作日|节假日)(?:那天)?,?(?:(?:同一时刻|那个点)?去?还开不[?,]?按)?/, '')
    .replace(/算$/, '')
    .replace(/才?(?:走得开|有空|下课|能到|能去)?[,，]?那?还?[得要]?等(?:到(?:几点|几时|什么时候)|多久|多少分钟)$/, '')
  if (/^放?节假日(?:的话)?$/.test(bare) || /^(?:[今明](?:天|(?=[早晚])))?(?:早上?|上午|中午|下午|傍晚|晚上?|凌晨)?(?:[一二两三四五六七八九十零〇\d]{1,3}点(?:半|[一三]刻|[一二两三四五六七八九十零〇\d]{1,3}分?)?|\d{1,2}:\d{2})(?:左右)?(?:过去|去|到|进馆)?(?:还?开[门着]?|还?能[进去]|行|可以|来得及|还营业|还有饭|有饭|没饭了|一定没饭了)?没?$/.test(arrival))
    return 'hours'
  if (/^(?:普通|平常)?(?:周末|(?:周|星期|礼拜)[六日天])也?(?:一定|肯定)?[按套用](?:这个|那个|这|那)(?:点|时间|时段)$/.test(bare))
    return 'weekend'
  if (/^(?:他们|它家)?(?:有(?:没有)?)?(?:联系|业务)?电话(?:号码?|是?多少)?$|^(?:怎么联系|联系方式)$/.test(bare))
    return 'phone'
  if (/^(?:能不能|可以)?(?:给我|发我|告诉我)(?:一?个)?(?:联系|业务)?电话(?:号码?)?(?:[,，]?我?(?:想|自己|直接)?(?:打过去)?(?:问|确认|核实)(?:一下|下|问)?)?$/.test(bare))
    return 'phone'
  if (/^(?:能不能|可以|可不可以)?(?:给我|告诉我|帮我查)?(?:它家|这家|那家|那里|这里|那边)的?(?:联系)?电话(?:号码?)?(?:[,，]我?[先想]?(?:问|确认|核实)[^,，。馆站店校堂处院]{0,12})?$/.test(plain))
    return 'phone'
  if (/^(?:节假日|假期|放假(?:那几天|的时候)?|工作日|早上|上午|中午|午休后|下午|晚上|[早午晚][餐饭])$|^(?:节假日|假期|工作日|平时)?(?:早上|上午|中午|下午|晚上|[今明][天晚早]|最[早晚]|现在)?(?:(?:打烊|开门|关门|闭馆)是?)?(?:几点|几时|什么时候|啥时候|开放时间|营业时间|开[馆门]?到几点|几点钟|还?能[进取]|还?开[着门]|开不开)(?:[开关]|开门|关门|开馆|闭馆|打烊|营业|开放|开始|结束|休息)?$/.test(bare))
    return 'hours'
  if (/^(?:那么?|那家|那里|这里|它)?(?:周末|双休日|(?:周|星期|礼拜)[六日天])(?:早上|上午|中午|下午|晚上|傍晚)?(?:[一二两三四五六七八九十\d]{1,3}点(?:半|\d{1,2}分?)?|\d{1,2}:\d{2})(?:左右)?(?:还能吃上饭|还开着|有饭|供餐|营业|能去)?$/u.test(plain))
    return 'weekend'
  if (/^(?:那么?|那家|那里|这里|它)?(?:周末|双休日|(?:周|星期|礼拜)[六日天])(?:[的也还能]|早上|上午|中午|下午|晚上|晚餐|早餐|午餐|可以|吃上饭|吃饭|有饭|供餐|开到|那么晚|几点|营业时间|开放时间|营业|开门|关门|开放|开不开|开|取件|取快递|能不能)*$/.test(plain))
    return 'weekend'
  if (vehicleProgressFollowUp(plain))
    return 'arrival'
  if (/^(?:现在|那)?(?:这站|本站|学校这站|[这那][辆趟班]|下一班)?(?:公交车?|巴士|车)?(?:[还要得等有才能会来]|大概|多久|几分钟|到站?|到我这[儿里]?|到这[里站]|到哪了)+$/.test(plain) && asksLiveArrival(plain))
    return 'arrival'
}
