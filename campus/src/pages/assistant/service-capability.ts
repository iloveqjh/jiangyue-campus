import type { CampusMaterial } from '../../types/materials'
import type { SearchResult } from '../../types/search'
import type { CampusAnswer } from './answers'
import { normalizeSearchText } from '../../utils/campus-query'
import { contextualQuestion } from './evidence'
import { explainServiceHours, listedServiceHours, openingDifference } from './service-hours'

type Service = Extract<CampusMaterial, { kind: 'service' }>
type Capability = 'print' | 'order' | 'delivery' | 'payment' | 'reservation' | '柜台' | keyof typeof policies

// A match identifies what to check. Only a passage in the selected record can answer it.
const policies = {
  实时余位: /[空余]位|(?:还有|有没有|剩余)(?:没有|空的?)?位置|(?:现在|还[有剩]|剩余|空着).{0,8}(?:座位|自习位|桌子)/,
  菜品供应窗口: /(?:哪[一个家号]{0,2}|几号)(?:窗口|档口)(?:有|能?买|卖|供应)/,
  当日菜单: /(?:什么|哪些|啥|几道)菜|(?:今[天日]|明天|当[天日]).{0,6}菜单/,
  电话预订: /(?:电话|致电).{0,5}(?:[订定]|下单)/,
  线上点单: /(?:线上|网上|在线|手机|小程序|微信)(?:[上里能先]|可以|提前){0,3}(?:下单|[订定]餐|点(?:[好餐单]|(?=[吗么嘛不?])))/,
  充电插座: /插座|插排|充电口|(?:电脑|笔记本|手机).{0,4}充电(?!宝)/,
  自助还书箱: /还书(?:[箱机]|柜(?!台))|自助借?还[书机]/,
  续借规定: /续借/,
  借阅期限: /借[书阅]?期|借(?:阅|图?书)?(?:到哪天|到几号|多久|多长时间|(?:多少|[几一二三四五六七八九十两\d]{1,3})[天日周月])/,
  还书: /还(?:一本|本|图)?书|把(?:借的)?书还|借还[处台]|(?:柜台|前台|窗口|服务台).{0,5}收书/,
  借书: /借书|借阅图书/,
  占位规定: /占(?:住|着|[这那一]个?)?位|离座|保留座位/,
  退货寄件: /寄(?:出|回)?退[件货]|退货.{0,5}寄|寄回.{0,4}[商卖]家/,
  退回规则: /退回|退件|退还寄件人/,
  寄件服务: /寄件|寄.{0,6}(?:包裹|快递)|到付|寄(?!存|宿)\p{Script=Han}{2,6}(?:回家|[吗么呢?。]|$)/u,
  推车借用: /借[^，,。；;\n]{0,6}(?:推车|平板车)|(?:推车|平板车)[^，,。；;\n]{0,6}借/,
  微信查件: /微信.{0,8}(?:查件|查询?快递)/,
  截单规则: /截单|停止接单|最晚.{0,4}[下接]单/,
  打包和预留: /打包|提前留(?:一份|[餐饭菜])|预留[饭餐菜]/,
  单品价格: /(?:[一每][杯份]|美式|拿铁).{0,8}(?:价格|几块|多少钱|元)|(?:几块|多少钱)[一每]?[杯份]/,
  换奶规定: /换(?:成|为)?[^,，。?]{0,4}奶(?!茶)/,
  在售商品和库存: /有卖|在卖|卖不卖|[现有]货|[缺断]货|库存|售罄|卖完/,
  饮品菜单: /(?:有(?:没有)?|卖|供应|提供)(\p{Script=Han}{0,6}(?:饮料|果汁|茶|咖啡|拿铁|美式))(?=[吗么没?，,。]|$)/u,
  外食规定: /外食|(?:自带|带外面买的?).{0,6}(?:食[物品]|吃的|[早午晚]餐|饮料)|带.{1,10}进[去来馆]吃/,
  代领规定: /代[领取拿]|(?:必须|非得|限|一定要)本人|(?:同学|朋友|室友|舍友|别人|他人).{0,10}[领拿取捎]/,
  保管期限: /保管(?!好)|保留|暂存|滞留|(?<!开)[存放](?:到|至|多久|[几多一二三四五六七八九十两\d]{1,3}[天日]|过夜|过[寒暑长]假)/,
  自带杯规定: /[带备].{0,3}杯|(?:自己|我)的.{0,2}杯/,
  优惠: /优惠|打折|折扣|便宜|半价|立减|学生价/,
  夜宵供应: /夜宵|宵夜/,
  取件码要求: /取件码/,
  自习桌椅数量: /(?:几|多少|\d+).{0,5}(?:桌|座位|自习位)|(?:桌|座位|自习位).{0,4}(?:几|多少|数量|\d+)/,
  研讨空间使用条件: /(?:研讨|讨论)[室间].{0,16}(?:[使能可]用|直接用|开放|限[制于]|预约|需要)/,
  场地借用: /(?:场地|房间|活动室).{0,8}借用|借用?.{0,12}(?:场地|房间|活动室)/,
  讨论空间: /(?:研讨|讨论)的?(?:[室间]|房间|空间|地方|教室)|(?:房间|教室|空间).{0,8}(?:研讨|讨论)/,
}

// Carry the question and selected record, never an answer or a copied passage.
interface ServiceRequest {
  capability: Capability
  subject: string
  materialId?: string
  choices?: string[]
}

export type ServiceContext = ServiceRequest | { capability: 'hours', subject: string, materialId?: undefined, suggestedName?: string, choices?: string[] }

const printing = /打印|复印|文印|彩印|黑白印|印(?:[下点图]|出来)|[打印][一二两三四五六七八九十几\d]*[份张页]|打(?:图|作业|材料)|a[0-6](?!\d)|双面印/i
const delivery = /配送|外卖|送餐|送饭|送[到至进上来不]|给.{0,6}送|往.{0,8}送|[饭菜餐].{0,6}送|送.{0,8}(?:宿舍|寝室|楼下|楼上|门口|生活区)|送一[趟份]/
const ordering = /点[餐单]|点[好饭菜]|订[餐饭]|预订|预定|下单|订一份|点一?份[饭菜餐]/
const payment = /支付(?!宝)|付[款钱]|(?:手机|微信|支付宝|扫码|现金|刷卡).{0,3}(?:付|结[账帐]|买单)|[刷收]微信(?!号|小程序|公众号|通知|登录)|[用刷收]支付宝|[刷插用](?:(?:校园|学生|饭)?卡|一卡通)|现金|刷脸|扫码(?![点取登])|用微信[嘛吗么？?呀啊]*$/
const reservation = /预约|提前约|预?[订定]座|占座/
export const roomName = /(?:研讨|讨论)[室间]|阅览室|自习室|会议室/
const changePayment = /^(?:那么?|换成|用)?(?:微信|支付宝|现金|刷卡|校园卡|饭卡|学生卡|手机|扫码)(?:呢|行吗|可以吗|能用吗|行不行)[？?。]*$/
export const parcelChoice = /^(?:我?[说指问](?:的?是)?|就是|改问|换成)?(?:[寄暂]?[存放]|存放|保管)(?:包裹|快递)(?:的?[这那][家个]|的)[呢啊呀?。]*$/
const studyChoice = /^(?:我?[说指问]的?是|就是)?(?:[看读]书|自习)的(?:[这那]个)?(?:地方|场所|馆)?[呢?。]*$/
const express = /^快递|驿站|快递[点站]|[取拿领](?:件|[个完]?(?:包裹|快递))/
const canteen = /食堂|餐厅|档口|饭堂|打饭(?:窗口|的?地方)/
const referenceWords = /那[里儿边家个]|这[里儿边家个]|他们|他家|刚[才刚]|顺[便带]|一[起块]|也[能可]|顺路|取件时/
const verifyAnswer = /出处|原文|哪(?:份|条)资料|哪里写|哪儿写|依据|来源|确定吗|就是说(?:能|不能)|所以.{0,5}(?:行|不能|可以)|也就是说/
const askContact = /电话|打给谁|联系|找谁问|问谁|怎么问/
const askPrice = /保管费|[交缴]费|费用|收[费钱]|多少钱|几块|价格|价钱|要钱|加钱|免费|起[送订]|几份/
const askTiming = /时段|几[点时]|多久|多长时间|截单/
const printSpecs = /a[0-6](?!\d)|双面|单面|彩印|彩色|黑白/g
const parcel = /快递|包裹|收件/
const food = /[饭菜餐]|食堂|档口|外卖/
const bookDesk = /人工(?!智能)|柜台|前台|服务台|窗口|借还[处台]|流通[处台]/
const hallHours = /[进开闭入]馆|还开|开门|关门|开放/
const returnPeriod = /^(?:「(?:柜台还书|人工还书窗口)」)?(?:柜台还书|还书柜台|服务台还书|人工还书窗口)?(?:办理时间|仅在)?(\d\d:\d\d[–-]\d\d:\d\d)(?:办理还书)?(?:，其他时[段间]柜台(?:不办理还书|关闭))?。?$/

function bookService(capability: Capability) {
  return capability === '还书' || capability === '借书' || capability === '柜台'
}

function capabilityText(value: string) {
  return normalizeSearchText(value.normalize('NFKC'))
}

function recognize(q: string, venue?: Service): Capability | undefined {
  // A print shop's name alone does not mean the question is about printing services.
  if (printing.test(q.replace(/(?:打印|文印|复印)[店点铺室]/g, '')))
    return 'print'
  if (reservation.test(q))
    return 'reservation'
  for (const key of Object.keys(policies) as (keyof typeof policies)[]) {
    if (key === '菜品供应窗口' && (payment.test(q) || !/[吃买卖]|供应|餐品|菜品|饮料/.test(q)))
      continue
    if (policies[key].test(q))
      return key === '线上点单' && delivery.test(q) ? 'delivery' : key
  }
  if (payment.test(q) && !/进(?:图书)?馆|入馆|借书/.test(q))
    return 'payment'
  if (delivery.test(q))
    return 'delivery'
  if (ordering.test(q))
    return 'order'
  if (venue?.content.category === 'study' && bookDesk.test(q) && /[开关班]|时[间段]|几时|[几一二两三四五六七八九十\d]点|\d:\d/.test(q))
    return '柜台'
}

// Only discard an explicitly abandoned field. Keep named places, negated
// factual questions and the ordinary request boundaries intact.
export function currentServiceQuestion(q: string) {
  return q.replace(/放假的?节日/g, '节假日').replace(/不[再是要想]?[问查]([^,。]{1,12}?)了?,(?=.)/, (clause, field: string) => {
    if (/[馆店堂站校楼]/.test(field))
      return clause
    return recognize(field) || askContact.test(field) || /^(?:位置|地址|地点)$/.test(field) ? '' : clause
  })
}

function serviceNames(row: Service) {
  const { name, category, aliases = [] } = row.content
  const shortNames = category === 'express' ? [name.replace(/校园|驿站/g, ''), name.replace(/驿站$/, '')] : []
  return [name, ...shortNames, ...aliases]
}

function venueWords(row: Service) {
  // Capability words and words such as 午餐 are not names of service providers.
  return serviceNames(row).map(capabilityText).filter(name => name.length >= 2 && !/^(?:早餐|午餐|晚餐|吃饭|购物|打印|文印|复印)$/.test(name))
}

// Keep aliases that double as objects (e.g. 图书 in 归还图书). A name
// containing an action cannot itself establish a request or support an answer.
function withoutServiceName(text: string, row: Service) {
  return venueWords(row).reduce((part, name) =>
    part.includes(name) && (name === capabilityText(row.content.name) || recognize(name)) ? part.replaceAll(name, ' ') : part, text)
}

function candidates(q: string, rows: Service[]) {
  const named = rows.map(row => ({
    row,
    length: Math.max(0, ...venueWords(row).filter(name => q.includes(name)).map(name => name.length)),
  }))
  const best = Math.max(0, ...named.map(match => match.length))
  if (best)
    return named.filter(match => match.length === best).map(match => match.row)
  if (express.test(q))
    return rows.filter(row => row.content.category === 'express')
  if (canteen.test(q) || (q.includes('吃饭') && !policies.外食规定.test(q)))
    return rows.filter(row => row.content.category === 'dining' && canteen.test(row.content.name))
  return []
}

export function servicePurpose(q: string, choices = false) {
  if (/不[是问去用].{0,4}[取拿领买卖]/.test(q))
    return
  const pick = choices && /(?:^|[。,])(?:换成|改问)?([取拿领](?:件|快递|包裹)|[买卖]\p{Script=Han}{0,3}[水液露膏皂巾纸笔]的)[这那][家个](?:呢?[?。]*$|[,。].{0,3}(?:点|几时|最[早晚迟]|\d:))/u.exec(q)
  if (pick)
    return /^[买卖]/.test(pick[1]!) ? '小卖部' : '驿站'
  const pickup = /[取拿领](?:件|快递|包裹)(?:[这那]个|的)/.test(q)
  const shopping = /[买卖](?:零食|东西|日用品)(?:的|[这那][个家])/.test(q)
  if (pickup !== shopping)
    return pickup ? '驿站' : '小卖部'
}

export const confirmService = /^(?:对|是的?|没错|就是这家|就是这个)[啊呀。!]*$/

// Suggest only a unique mix of registered spellings or a common homophone
// of a place-name suffix. A suggestion must never count as a selection.
export function suggestedService(q: string, published: CampusMaterial[]) {
  if (!/开|营业|关门|多晚关|打烊|几点|几时/.test(q))
    return
  const term = /^(?:算了,?)?(?:请问|改[去喝买问]|换成|换到|我?先?去|[那喝买])?(\p{Script=Han}{3,8}?)(?=[,?。]|几点|几时|开放|营业|周末|什么时候|打烊)/u.exec(q)?.[1]
  if (!term || published.some(row => row.kind === 'service' && serviceNames(row).includes(term)))
    return
  const options = published.filter((row): row is Service => {
    if (row.kind !== 'service' || row.content.category === 'transport' || row.content.dataStatus === 'pending' || row.content.dataStatus === 'demo')
      return false
    const names = [row.content.name, ...(row.content.aliases ?? [])].filter(name => name.length === term.length)
    const positions = new Set<number>()
    for (const name of names) {
      const differences = [...name].flatMap((c, i) => c === term[i] ? [] : [i])
      if (differences.length === 1)
        positions.add(differences[0]!)
    }
    return positions.size > 1 || names.includes(term.replace(/[糖塘]$/, '堂').replace(/管$/, '馆'))
  })
  return options.length === 1 ? options[0] : undefined
}

// The shared time must be separate from both subjects. Resolve each name
// exactly and display both sources, even when only one place is still open.
const timedPair = /^([^,]{1,32}),(?:在?校内|学校)?([^和跟与,]{2,16})[和跟与]([^,]{2,16}?)(?:还?能选)?哪[个家](?:按时段)?(?:还?(?:开着|来得及|营业|赶得上))?[呢呀啊?。!]*$/

export function compareServiceHours(q: string, published: CampusMaterial[], reference: (row: CampusMaterial) => SearchResult | undefined): CampusAnswer | undefined {
  const timed = /[一二两三四五六七八九十\d]点|\d:\d{2}/.test(q) && timedPair.exec(q)
  const orderQuery = q.replace(/^[^,馆店堂站部假周]{1,38},(?=[^,]+[和跟与])/, '')
  const pair = timed ? timed.slice(2) : /^(?:请问,?)?(?:(?:在学校|在校内)?我?想?先[去买喝]?)?([^和跟比与再,]+)(?:[和跟比与]|再[去买喝]?)([^,]+?),?(?:这?两[家处])?(?:早上|上午|晚上)?哪[个家](?:先(?:[开关]门?|闭馆|打烊)|[开关]门?得?[早晚])[呢呀啊?。!]*$/.exec(orderQuery)?.slice(1)
  if (!pair)
    return
  const opening = /哪[个家]先?开/.test(q)
  const rows = published.filter((row): row is Service => row.kind === 'service' && row.content.category !== 'transport')
  const venue = (subject: string) => {
    const name = timed ? subject.replace(/^[去吃买喝]/, '').replace(/^([早午晚])饭$/, '$1餐').replace(/^[拿领]快递$/, '取快递') : subject
    const matches = rows.filter(row => serviceNames(row).some(alias => capabilityText(alias) === name))
    const row = matches[0]
    if (matches.length !== 1 || !row || name.length < 2)
      return
    const { dataStatus, openingText, notes } = row.content
    const source = reference(row)
    if (!source || !openingText || dataStatus === 'pending' || dataStatus === 'demo')
      return
    if (timed) {
      const status = explainServiceHours(row.content, timed[1]! + name)
      if (!status)
        return
      return { source, label: row.content.name, text: `${row.content.name}：${status}\n${listedServiceHours(openingText, name)}` }
    }
    // Never rank approximate times, split periods, dated schedules or overnight ranges.
    const range = !notes && /^(?:开放|营业)时间\s*([01]\d:[0-5]\d|2[0-3]:[0-5]\d)[–-]([01]\d:[0-5]\d|2[0-3]:[0-5]\d)$/.exec(openingText)
    const edge = range && range[1]! < range[2]! ? range[opening ? 1 : 2] : undefined
    return { source, edge, label: row.content.name, text: `${row.content.name}：${openingText}` }
  }
  const left = venue(pair[0]!)
  const right = venue(pair[1]!)
  if (!left || !right || left.source.sourceId === right.source.sourceId)
    return { text: '想先查哪个服务点的时段？', sources: [] }
  let hint = '以上为登记时段，请按当天安排核实。'
  if (left.edge && right.edge) {
    const action = opening ? '开门' : '关门'
    const [first, last] = left.edge < right.edge ? [left, right] : [right, left]
    const order = left.edge === right.edge
      ? `两处${action}时间相同`
      : /哪[个家][开关]门?得?晚/.test(q) ? `${last.label}${action}更晚` : `${first.label}先${action}`
    hint = `按登记时段，${order}。`
  }
  const sources = [left.source, right.source]
  return { text: [left.text, right.text, hint].join('\n'), sources, serviceContext: { capability: 'hours', subject: q, choices: sources.map(s => s.sourceId) } }
}

function relevantEvidence(row: Service, capability: Capability, specific?: RegExp) {
  const match = { ...policies, 柜台: bookDesk, print: /打印|复印|文印|彩印|印制|印刷/, delivery, order: ordering, payment, reservation }[capability]
  const mentions = (text: string) => match.test(withoutServiceName(capabilityText(text), row))
  const { summary, notes, sections = [] } = row.content
  // A direction to a neighbouring business cannot establish this provider's services.
  const anotherProvider = /(?:隔壁|对面|旁边|附近|校外|其他|别家|另一家)(?:的|有家|有)?[^，。；\n]{0,8}(?:店|铺|商家|餐厅|食堂|窗口|档口|平台|驿站)/
  const passages: string[] = []
  const books = bookService(capability)
  for (const field of [summary, notes, books ? row.content.openingText : undefined]) {
    let part = ''
    for (const sentence of field?.match(/[^。\n]+[。\n]*/gu) ?? []) {
      if (part && /^(?:仅|只[限能可供接]|限[于工作]|最晚|每[份张单]|需[要提]|收费|起送|不[接送提支]|周[一二三四五六日末])/.test(sentence.trimStart()) && !anotherProvider.test(sentence)) {
        part += sentence
        continue
      }
      if (part)
        passages.push(part)
      const subject = (capability === 'payment' ? sentence.split(/[，,]/) : [sentence]).find(mentions)
      part = subject && !anotherProvider.test(subject) ? sentence : ''
    }
    if (part)
      passages.push(part)
  }
  for (const section of sections) {
    if ((mentions(section.title) || mentions(section.text)) && !anotherProvider.test(`${section.title}${section.text}`))
      passages.push(books ? `「${section.title}」${section.text}` : section.text)
  }
  return [...new Set(passages.map(s => s.trim()).filter(s => s && (!specific || specific.test(s))))]
}

function explain(row: Service, q: string, context: ServiceRequest): string {
  const { capability, subject } = context
  const label = row.content.name
  const next = row.content.phone
    ? `可拨打登记电话 ${row.content.phone} 确认。`
    : `请向${canteen.test(label) && capability !== 'print' ? '食堂档口' : '工作人员'}确认。`
  if (row.content.dataStatus === 'pending' || row.content.dataStatus === 'demo')
    return `${label}的这份资料${row.content.dataStatus === 'pending' ? '仍待核实' : '为演示资料'}，请先向现场工作人员核实。`
  if (capability === '微信查件') {
    const phone = askContact.test(q) ? (row.content.phone ? `登记电话是 ${row.content.phone}。` : '未登记联系电话。') : ''
    const channels = relevantEvidence(row, capability).filter(s => !/个人|私人|同学|辅导员|老师|工作人员/.test(s))
    const wechat = channels.length ? `资料写道：“${channels.join('”\n“')}”` : '现有资料没有写明能否通过微信查件。'
    const sameNumber = channels.length && /电话|号码/.test(q) && !channels.some(s => /(?:电话|号码).{0,8}微信/.test(s))
    return `${label}：${phone}${wechat}${sameNumber ? '无法确认这个号码能否加微信。' : ''}`
  }
  if (askContact.test(q) && !policies.电话预订.test(q))
    return row.content.phone ? `${label}的联系电话是 ${row.content.phone}。` : `${label}的资料没有登记联系电话。${next}`
  if (capability === '菜品供应窗口')
    return `无法从${label}的登记资料确认是否供应这道餐品或在哪个窗口售卖。请现场核对菜单和窗口。`
  if (capability === '实时余位' || capability === '当日菜单' || capability === '在售商品和库存')
    return `无法从${label}的登记资料确认${capability}。${next}`
  if (bookService(capability)) {
    // Require the time in the same clause, but quote the full passage with its exceptions.
    const desk = capability !== '柜台' && bookDesk.test(subject)
    const operation = capability === '柜台' ? bookDesk : policies[capability]
    const clauses = (text: string) => text.split(/[,，;；。\n]/).filter(s => operation.test(s) && (!desk || bookDesk.test(s)) && !policies.自助还书箱.test(s))
    const passages = relevantEvidence(row, capability).filter(s => clauses(s).length)
    const hall = q.split(/[,。?吗]/).some(s => !bookDesk.test(s) && hallHours.test(s))
    // Only a complete, standalone return schedule can be separated from building notes.
    const { notes, sections = [], summary, openingText } = row.content
    const only = passages.length === 1 && passages[0]
    const isolated = only && (notes ? !sections.length && only === notes.trim() : sections.length === 1 && only.startsWith('「'))
    const period = isolated && desk && capability === '还书' && !/[周假限需凭]|预约|星期|礼拜|多久|小时/.test(summary + q)
      && returnPeriod.exec(only.replace(/\s/g, ''))?.[1]
    const bounds = period && /^(?:开放时间\s*)?(\d\d:\d\d)[–-](\d\d:\d\d)$/.exec(openingText || '')
    const within = bounds && period.slice(0, 5) >= bounds[1]! && period.slice(-5) <= bounds[2]!
    const building = (hall || within) && explainServiceHours(within ? { ...row.content, notes: summary } : row.content, q)
    const hours = hall && [openingText?.split('\n').filter(s => !bookDesk.test(s)).join('\n'), building].filter(Boolean).join('\n')
    const counter = within && building && explainServiceHours({ ...row.content, notes: undefined, openingText: period }, q)
    const quote = passages.length ? `资料写道“${passages.join('”\n“')}”` : ''
    const missing = !passages.flatMap(clauses).some(s => /\d[:：点时]|[一二两三四五六七八九十]点|全天|通宵|不(?:提供|办理|接受|支持)/.test(s))
    const gap = missing ? `现有资料没有写明${desk ? '柜台' : ''}${capability}的办理时段。${next}` : ''
    return `${label}${hours ? `${hours}\n` : '的'}${quote}${gap}${counter ? `\n柜台还书 ${counter}` : ''}`
  }
  const focus = capability === 'payment'
    ? /支付宝|微信|现金|刷卡|刷脸|校园卡|学生卡|饭卡|一卡通|手机|扫码/.exec(subject.replace(/(?:没带|没拿|忘带|没有)(?:校园|学生|饭)卡/g, ''))?.[0]
    : capability === 'reservation' ? roomName.exec(subject)?.[0] ?? /借书|座位|入馆/.exec(subject)?.[0] : undefined
  let request = capability === 'payment' ? `${focus ?? '这种方式'}支付` : capability === 'reservation' ? `${focus ?? ''}预约要求` : capability
  let specific = focus === '手机' ? /手机|微信|支付宝|扫码/ : focus && new RegExp(focus)
  if (capability === '饮品菜单') {
    const drink = policies.饮品菜单.exec(subject)?.[1]
    specific = drink && new RegExp(drink)
  }
  if (capability === '线上点单')
    request = '能否线上点单'
  if (capability === '自助还书箱' && /通宵|夜间|闭馆后|全天/.test(subject)) {
    const allNight = /通宵|全天/.test(subject)
    request = allNight ? '通宵自助还书箱' : '闭馆后使用还书箱的安排'
    specific = allNight ? /通宵|全天|24小时/ : /通宵|全天|24小时|夜间|闭馆后/
  }
  if (capability === '寄件服务') {
    const carrier = /寄(?![件回出到给送退]|包裹|快递)(\p{Script=Han}{2,6}?)(?=快递|包裹|回家|[吗么呢?。]|$)/u.exec(subject)?.[1]
    if (subject.includes('到付')) {
      request = '到付寄件服务'
      specific = /到付/
    }
    else if (carrier) {
      request = `${carrier}寄件服务`
      specific = new RegExp(`寄${carrier}|${carrier}(?:快递)?寄件`)
    }
  }
  if (capability === '续借规定' && /几回|几次|次数|多少次/.test(subject)) {
    request = '续借次数'
    specific = /续借[^，,。；;\n]{0,8}[一二两三四五六七八九十\d][次回]|(?:不[能可]|禁止|不支持)续借|续借不限次/
  }
  if (capability === '续借规定' && /多久|多长时间|[多少几][天日周月]/.test(subject)) {
    request = '续借期限'
    specific = /续借[^，,。；;\n]{0,8}[一二两三四五六七八九十\d][天日周月]|(?:不[能可]|禁止|不支持)续借/
  }
  if (capability === '研讨空间使用条件') {
    const room = roomName.exec(subject)?.[0]
    request = `${room}的使用条件`
    specific = room && new RegExp(room)
  }
  if (capability === '自习桌椅数量') {
    const room = roomName.exec(subject)?.[0] ?? ''
    const item = /桌|座位|自习位/.exec(subject)?.[0] ?? '桌椅'
    request = `${room}${item === '桌' ? '桌子' : item}数量`
    specific = new RegExp(`${room}[^，,。；;\n]*${item}`)
  }
  if (capability === '自带杯规定' && policies.优惠.test(subject)) {
    request = '自带杯优惠'
    specific = policies.优惠
  }
  if (capability === '借阅期限' && /假期|[寒暑长]假|顺延/.test(subject)) {
    request = '假期借阅期限和顺延规则'
    const season = /[寒暑]假/.exec(subject)?.[0]
    specific = season ? new RegExp(season) : /假期|[寒暑长]假|顺延/
  }
  if (capability === '代领规定' && /材料|带什么|证件|学生证/.test(subject)) {
    request = '代领要求和所需材料'
    specific = /材料|携带|出示/
  }
  if (capability === '单品价格') {
    const item = subject.split(/(?:卖|要)?(?:价格|几块|多少钱)/)[0]?.replace(/[一每][杯份]/g, '').split(/[的店,]/).pop()
    if (item && /^\p{Script=Han}+$/u.test(item))
      specific = new RegExp(item)
  }
  const evidence = relevantEvidence(row, capability, specific || undefined)
  let missingDetail = ''
  const capacity = /容量|容纳|[几少一二三四五六七八九十百两\d]人/
  if (capability === '场地借用' && capacity.test(subject) && !evidence.some(s => capacity.test(s)))
    missingDetail = evidence.length ? '场地容量' : '场地容量和借用要求'
  if (capability === '保管期限' && askPrice.test(subject) && !evidence.some(s => /费|元/.test(s)))
    missingDetail = evidence.length ? '保管费用' : '保管期限和费用'
  if (capability === '打包和预留' || capability === '截单规则') {
    const checks = capability === '截单规则'
      ? [['外卖', /外卖|配送/], ['到店', /到店|自取/]] as const
      : [['打包', /打包/], ['提前预留', /提前留|预留/]] as const
    const missing = checks.filter(([, pattern]) => pattern.test(subject) && !evidence.some(s => pattern.test(s))).map(([name]) => name)
    if (missing.length) {
      const excerpt = evidence.length ? `资料写道：“${evidence.join('”\n“')}”` : ''
      const detail = capability === '截单规则' ? '的截单规则' : '的安排'
      return `${label}：${excerpt}现有资料没有写明${missing.join('和')}${detail}。${next}`
    }
  }
  if (capability in policies || capability === 'payment' || capability === 'reservation') {
    const excerpt = evidence.length ? `资料写道：“${evidence.join('”\n“')}”` : ''
    const gap = missingDetail || (!excerpt && request)
    return `${label}的${excerpt}${gap ? `现有资料没有写明${/周末|周[六日天]/.exec(subject)?.[0] ?? ''}${gap}。${next}` : ''}`
  }
  const specs = [...new Set(subject.match(printSpecs) ?? [])]
  const wantsDorm = /宿舍|寝室|公寓|宿楼|楼[上下]|门口/.test(subject)
  const shipment = row.content.category === 'express' ? '送件' : '送餐'
  const topic = capability === 'print' ? `${specs.map(s => s.toUpperCase().replace('彩印', '彩色')).join('、')}打印` : capability === 'delivery' ? `${shipment}${wantsDorm ? '到宿舍' : ''}` : '提前点餐或下单'
  const missing: string[] = []
  if (capability === 'print' && evidence.length && !evidence.some(text => /(?:不提供|不支持|没有|暂停|无法)(?:任何|文件|纸质)?(?:打印|文印)|(?:仅|只)(?:支持|提供|能印|能打|可印|可打)[^。，；]{0,8}a[0-6]/i.test(text))) {
    for (const spec of specs) {
      if (!evidence.some(text => (capabilityText(text).match(printSpecs) ?? []).some(term => term === spec || (/彩印|彩色/.test(spec) && /彩印|彩色/.test(term)))))
        missing.push(spec.toUpperCase())
    }
  }
  if (capability === 'delivery' && wantsDorm && evidence.length && !evidence.some(text => /宿[舍楼]|寝室|公寓|生活区|楼[上下]|门口/.test(text)))
    missing.push('能否送到宿舍')
  const online = policies.线上点单.test(subject)
  const withOrder = capability === 'delivery' && (online || ordering.test(subject))
  const orderEvidence = withOrder ? relevantEvidence(row, online ? '线上点单' : 'order') : []
  if (withOrder && !orderEvidence.length)
    missing.push(online ? '能否线上点单' : '能否提前下单')
  if (askPrice.test(q) && !evidence.some(text => /[费钱元价]|起[订送]/.test(text)))
    missing.push('这项服务的收费或起订条件')
  if (askTiming.test(q) && !evidence.some(text => /截单|\d+[：:点时分]|分钟|时段|工作日|周末/.test(text)))
    missing.push('这项服务的时段')
  if (!evidence.length) {
    const order = orderEvidence.length ? `关于点餐，资料写道：“${orderEvidence.join('”\n“')}”\n` : ''
    return `${order}${label}的现有资料没有写明是否提供${topic}。${missing.length ? `关于${missing.join('、')}也没有说明。` : ''}${next}`
  }
  const quote = [...evidence, ...orderEvidence]
  return `${label}的资料写道：“${[...new Set(quote)].join('”\n“')}”${missing.length ? `\n资料没有写明${missing.join('、')}。${next}` : ''}`
}

export function deskFollowup(q: string, context?: ServiceContext) {
  if (context?.materialId && /^(?:借书|还书|自助还书箱)$/.test(context.capability) && /^那?(?:服务台|柜台|前台)呢[?？]?$/.test(q.trim()))
    return context.capability === '借书' ? '柜台借书' : '柜台还书'
}

export function serviceCapabilityFollowup(q: string, context?: ServiceContext): boolean {
  if (!context)
    return false
  if (deskFollowup(q, context))
    return true
  if (context.capability === 'hours')
    return (!!context.suggestedName && confirmService.test(q)) || (!!context.choices && (parcelChoice.test(q) || !!servicePurpose(q, true))) || /[馆店堂站部室]$|咖啡|奶茶|快递|取件|零食/.test(q)
  if (bookService(context.capability) && !recognize(q)) {
    if (hallHours.test(q) || /班车|车次/.test(q))
      return false
    if (contextualQuestion(q))
      return true
  }
  if (!context.materialId && context.capability === 'delivery' && (parcel.test(q) || food.test(q)))
    return true
  if (/取件|营业|[开关]门|几[点时](?:才|再)?[开关]|开饭|供餐|[早午晚][餐饭]|打烊|收档|闭馆|关店|开店/.test(q) && !recognize(q))
    return false
  if (context.capability === 'payment' && changePayment.test(q))
    return true
  const selectsVenue = !context.materialId && (express.test(q) || canteen.test(q) || (!!context.choices && (studyChoice.test(q) || /[馆店堂站部室]$/.test(q))))
  return verifyAnswer.test(q) || askContact.test(q) || askPrice.test(q) || askTiming.test(q) || !!recognize(q) || selectsVenue
    || /^那?(?:黑白|彩色|双面|单面|楼下|门口|送上楼|寝室门口|自取)(?:呢|行吗|可以吗)?[？?。]*$/.test(q)
}

export function asksServiceCapability(q: string, hasPrevious: boolean) {
  const text = capabilityText(q)
  return !!recognize(text) && (hasPrevious || /[馆店铺]|咖啡|奶茶|小卖部/.test(text) || express.test(text) || canteen.test(text) || referenceWords.test(text))
    && /[？?呢吗么嘛不]|能不能|可否|行不行|几[回次]/.test(text)
}

export function serviceCapabilityAnswer(question: string, published: CampusMaterial[], reference: (row: CampusMaterial) => SearchResult | undefined, previousId?: string, prior?: ServiceContext): CampusAnswer | undefined {
  const q = capabilityText(question)
  const previous = prior?.capability === 'hours' ? undefined : prior
  const rows = published.filter((row): row is Service => row.kind === 'service' && row.content.category !== 'transport')
  const choiceIds = prior?.choices
  const choices = choiceIds ? rows.filter(row => choiceIds.includes(row.id)) : []
  // Compare only the two choices the student saw, resolving their schedules again.
  if (prior?.capability === 'hours' && choiceIds && /比(?:它|这家|那个)[早晚]开门?(?:多久|多少分钟|几小时)/.test(q)) {
    const local = /^(?:[好行],?)?那?(?:旁边|隔壁|边)?[买卖取拿领]/.test(q)
    const purpose = local && servicePurpose(q)
    const old = choices.find(row => row.id === previousId)
    const peer = purpose && choices.find(row => row !== old && row.content.name.endsWith(purpose))
    const text = old && peer && choices.length === 2 && openingDifference(peer.content, old.content)
    const sources = choices.flatMap(row => reference(row) ?? [])
    return text && sources.length === 2 ? { text, sources } : { text: '无法核对两处开门时间，请重新说明地点。', sources: [] }
  }
  const reading = previous?.choices && studyChoice.test(q)
  const named = reading ? choices.filter(row => row.content.category === 'study') : candidates(q, rows)
  if (reading && named.length !== 1)
    return { text: '刚才列出的地点里无法确认你指的是哪一处，请说明地点名称。', sources: [] }
  const request = named.reduce(withoutServiceName, q).trim()
  if (!named.length && /公交|巴士|[乘坐上]车|车票/.test(q))
    return
  // A generic alias like 驿站 must not turn another operator's name into a match.
  const operator = /^(?:请问|[换改][成问到去]|那)?(?!学校|校园|校内|快递|今天|明天|现在)([^我去到在问找取]{2})(?:驿站|快递站)/.exec(q)?.[1]
  if (operator && !named.some(row => [row.content.name, ...(row.content.aliases ?? [])].some(name => name.includes(operator))))
    return { text: '未查到这家驿站，请核对名称。', sources: [] }
  const anchored = named.length > 0 || express.test(q) || canteen.test(q)
  const oldId = previous?.materialId || previousId
  const old = oldId ? rows.find(row => row.id === oldId) : undefined
  const direct = previous?.capability === 'payment' && changePayment.test(q) ? 'payment' : recognize(request, named[0] ?? old)
  // Only a subjectless phone question may reuse the previous service.
  if (!direct && !anchored && /电话|联系方式/.test(q))
    return
  if (direct === '菜品供应窗口' && !canteen.test(q) && (named[0] ?? old)?.content.category !== 'dining')
    return
  if (direct === '退回规则' && !parcel.test(q) && !express.test(q) && (old?.content.category !== 'express' || /投稿|校园墙|帖子|活动|反馈|申请/.test(q)))
    return
  if (direct === '打包和预留' && ((!anchored && old?.content.category !== 'dining') || /资料|文件|报告|作业|行李/.test(q)))
    return
  // Only a bare venue switch carries the old request. A new task can also end with 呢.
  const venueOnly = previous && named.some(row => serviceNames(row)
    .some(name => /^(?:那|换成|改问)?呢[?。]*$/.test(q.replace(name, ''))))
  const followup = serviceCapabilityFollowup(previous?.choices ? q : request, previous) || venueOnly
  if (!direct && !followup)
    return
  if (direct === 'print' && /教室/.test(q) && !/打印|复印|文印|彩印/.test(q))
    return
  const location = direct === '自助还书箱' ? q.replace('闭馆后', '') : q
  if (!anchored && /[馆店铺站厅场院]|服务点|快递/.test(location) && !referenceWords.test(q) && direct !== 'delivery')
    return
  if (direct === 'delivery' && /骑手|校外/.test(q) && !anchored)
    return { text: '校外配送范围未登记，请向门岗核实。', sources: [] }
  if (direct === 'delivery' && parcel.test(q) && !anchored)
    return { text: '你指哪个驿站或快递公司？', sources: [], serviceContext: { capability: direct, subject: q } }
  if (!direct && !venueOnly && old && named.some(row => row.id !== old.id))
    return
  // A general request for a print shop should still go through directory search.
  if (/(?:哪里|哪儿|哪家|哪里有|还有哪|换个地方).{0,10}(?:打印|印|能打)|(?:打印|文印)店/.test(q) && !anchored)
    return
  if (!anchored && !previous && !referenceWords.test(q) && !old && !choices.length && (direct !== 'delivery' || !/[食餐饭菜]|外卖|宿舍|寝室/.test(q)))
    return
  const capability = direct ?? previous!.capability
  const sameTopic = previous && previous.capability === capability && !['payment', 'reservation', '单品价格', '饮品菜单', '寄件服务', '续借规定'].includes(capability) && !named.some(row => row.id !== oldId)
  const context: ServiceRequest = { capability, subject: sameTopic || !direct ? `${previous!.subject} ${request}`.slice(-200) : request }
  if (direct === '自习桌椅数量') {
    const sameRoom = !anchored && previous?.materialId && previous.materialId === old?.id
      && (previous.capability === 'reservation' || previous.capability === capability)
      && /^那?(?:里面|那里)?(?:一共|总共)?有?(?:几|多少)[张个]?(?:桌子?|座位|自习位)[呢呀?。!]*$/.test(q)
    context.subject = (sameRoom ? roomName.exec(previous.subject)?.[0] ?? '' : '') + q
  }
  if (choiceIds && ((!anchored && choices.length !== choiceIds.length) || (previous && !direct && named.some(row => !choiceIds.includes(row.id)))))
    return { text: '刚才的地点资料已有变化，请重新确认地点。', sources: [] }
  const venues = anchored ? named : old ? [old] : choices
  if (venues.length !== 1) {
    const sources = venues.flatMap(row => reference(row) ?? [])
    if (venues === choices && sources.length === 2)
      return { text: `你想问${sources[0]!.title}还是${sources[1]!.title}？`, sources, serviceContext: { ...context, choices: choiceIds } }
    let text: string
    if (sources.length)
      text = '你想问哪个服务点？请补充名称或校区。'
    else if (previous?.materialId && !anchored)
      text = '刚才的资料已无法核对，请补充服务点名称。'
    else if (anchored)
      text = '没查到这个服务点，请核对名称或校区。'
    else if (capability in policies || capability === 'reservation' || capability === 'payment')
      text = '你想问哪个服务点？'
    else if (capability === 'print')
      text = '你想问哪家服务点能否打印？'
    else if (capability === 'order' || food.test(context.subject))
      text = '你指哪家食堂或档口？'
    else if (parcel.test(context.subject))
      text = '你指哪个驿站或快递公司？'
    else
      text = '你想送的是什么，从哪个服务点送过来？'
    return { text, sources, serviceContext: context }
  }
  const row = venues[0]!
  const source = reference(row)
  if (!source)
    return { text: '资料暂时无法核对，请确认服务点名称。', sources: [], serviceContext: context }
  return { text: explain(row, q, context), sources: [source], serviceContext: { ...context, materialId: row.id } }
}
