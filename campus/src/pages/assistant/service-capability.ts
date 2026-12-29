import type { CampusMaterial } from '../../types/materials'
import type { SearchResult } from '../../types/search'
import type { CampusAnswer } from './answers'
import { normalizeSearchText } from '../../utils/campus-query'
import { explainServiceHours, listedServiceHours } from './service-hours'

type Service = Extract<CampusMaterial, { kind: 'service' }>
type Capability = 'print' | 'order' | 'delivery' | 'payment' | 'reservation' | keyof typeof policies

// A match identifies what to check. Only a passage in the selected record can answer it.
const policies = {
  实时余位: /[空余]位|(?:现在|还[有剩]|剩余|空着).{0,8}(?:座位|自习位|桌子)/,
  当日菜单: /(?:什么|哪些|啥|几道)菜|(?:今[天日]|明天|当[天日]).{0,6}菜单/,
  电话预订: /(?:电话|致电).{0,5}(?:[订定]|下单)/,
  单品价格: /(?:[一每][杯份]|美式|拿铁).{0,8}(?:价格|几块|多少钱|元)|(?:几块|多少钱)[一每]?[杯份]/,
  代领规定: /代[领取拿]|(?:必须|非得|限|一定要)本人|(?:同学|朋友|室友|舍友|别人|他人).{0,10}[领拿取捎]/,
  保管期限: /保管(?!好)|保留|暂存|滞留|[存放](?:到|至|多久|[几多一二三四五六七八九十两\d]{1,3}[天日]|过夜)/,
  自带杯规定: /[带备].{0,3}杯|(?:自己|我)的.{0,2}杯/,
  优惠: /优惠|打折|折扣|便宜|半价|立减|学生价/,
  夜宵供应: /夜宵|宵夜/,
  取件码要求: /取件码/,
  自习桌椅数量: /(?:几|多少|\d+).{0,5}(?:桌|座位|自习位)|(?:桌|座位|自习位).{0,4}(?:几|多少|数量|\d+)/,
}

// Carry the question and selected record, never an answer or a copied passage.
interface ServiceRequest {
  capability: Capability
  subject: string
  materialId?: string
}

export type ServiceContext = ServiceRequest | { capability: 'hours', subject: string, materialId?: undefined }

const printing = /打印|复印|文印|彩印|黑白印|印(?:[下点图]|出来)|[打印][一二两三四五六七八九十几\d]*[份张页]|打(?:图|作业|材料)|a[0-6](?!\d)|双面印/i
const delivery = /配送|外卖|送餐|送饭|送[到至进上来不]|给.{0,6}送|往.{0,8}送|[饭菜餐].{0,6}送|送.{0,8}(?:宿舍|寝室|楼下|楼上|门口|生活区)|送一[趟份]/
const ordering = /点[餐单]|点[好饭菜]|订[餐饭]|预订|预定|下单|订一份|点一?份[饭菜餐]/
const payment = /支付(?!宝)|付[款钱]|(?:手机|微信|支付宝|扫码|现金|刷卡).{0,3}(?:付|结[账帐]|买单)|[刷收]微信(?!号|小程序|公众号|通知|登录)|[用刷收]支付宝|[刷插用](?:(?:校园|学生|饭)?卡|一卡通)|现金|刷脸|扫码(?![点取登])|用微信[嘛吗么？?呀啊]*$/
const reservation = /预约|提前约|预?[订定]座|占座/
const roomName = /研讨室|讨论室|阅览室|自习室|会议室/
const changePayment = /^(?:那么?|换成|用)?(?:微信|支付宝|现金|刷卡|校园卡|饭卡|学生卡|手机|扫码)(?:呢|行吗|可以吗|能用吗|行不行)[？?。]*$/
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

function capabilityText(value: string) {
  return normalizeSearchText(value.normalize('NFKC'))
}

function recognize(q: string): Capability | undefined {
  // A print shop's name alone does not mean the question is about printing services.
  if (printing.test(q.replace(/(?:打印|文印|复印)[店点铺室]/g, '')))
    return 'print'
  if (reservation.test(q))
    return 'reservation'
  for (const key of Object.keys(policies) as (keyof typeof policies)[]) {
    if (policies[key].test(q))
      return key
  }
  if (payment.test(q) && !/进(?:图书)?馆|入馆|借书/.test(q))
    return 'payment'
  if (delivery.test(q))
    return 'delivery'
  if (ordering.test(q))
    return 'order'
}

function serviceNames(row: Service) {
  return [row.content.name, row.content.category === 'express' ? row.content.name.replace(/校园|驿站/g, '') : '', ...(row.content.aliases ?? [])]
}

function candidates(q: string, rows: Service[]) {
  // Capability words and words such as 午餐 are not names of service providers.
  const named = rows.map(row => ({
    row,
    length: Math.max(0, ...serviceNames(row)
      .map(capabilityText)
      .filter(name => name.length >= 2 && !/^(?:早餐|午餐|晚餐|吃饭|购物|打印|文印|复印)$/.test(name) && q.includes(name))
      .map(name => name.length)),
  }))
  const best = Math.max(0, ...named.map(match => match.length))
  if (best)
    return named.filter(match => match.length === best).map(match => match.row)
  if (express.test(q))
    return rows.filter(row => row.content.category === 'express')
  if (canteen.test(q) || q.includes('吃饭'))
    return rows.filter(row => row.content.category === 'dining' && canteen.test(row.content.name))
  return []
}

export function servicePurpose(q: string) {
  if (/不[是问去用].{0,4}[取拿领买卖]/.test(q))
    return
  const pickup = /[取拿领](?:件|快递|包裹)(?:[这那]个|的)/.test(q)
  const shopping = /[买卖](?:零食|东西|日用品)(?:的|[这那]家)/.test(q)
  if (pickup !== shopping)
    return pickup ? '驿站' : '小卖部'
}

// The shared time must be separate from both subjects. Resolve each name
// exactly and display both sources, even when only one place is still open.
const timedPair = /^([^,]{1,32}),(?:在?校内|学校)?([^和跟与,]{2,16})[和跟与]([^,]{2,16}?)(?:还?能选)?哪[个家](?:按时段)?(?:还?(?:开着|来得及|营业|赶得上))?[呢呀啊?。!]*$/

export function compareServiceHours(q: string, published: CampusMaterial[], reference: (row: CampusMaterial) => SearchResult | undefined): CampusAnswer | undefined {
  const timed = /[一二两三四五六七八九十\d]点|\d:\d{2}/.test(q) && timedPair.exec(q)
  const pair = timed ? timed.slice(2) : /^(?:请问,?)?([^和跟比与,]+)[和跟比与]([^,]+),?哪[个家](?:先(?:[开关]门?|闭馆|打烊)|[开关]门?得?[早晚])[呢呀啊?。!]*$/.exec(q)?.slice(1)
  if (!pair)
    return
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
    const close = range && range[1]! < range[2]! ? range[2] : undefined
    return { source, close, label: row.content.name, text: `${row.content.name}：${openingText}` }
  }
  const left = venue(pair[0]!)
  const right = venue(pair[1]!)
  if (!left || !right || left.source.sourceId === right.source.sourceId)
    return { text: '想先查哪个服务点的时段？', sources: [] }
  let hint = '以上为登记时段，请按当天安排核实。'
  if (left.close && right.close && left.close !== right.close && /哪[个家]先?(?:关|打烊|闭馆)/.test(q)) {
    const earlier = left.close < right.close ? left : right
    hint = `按登记时段，${earlier.label}先关门。`
  }
  return { text: [left.text, right.text, hint].join('\n'), sources: [left.source, right.source] }
}

function relevantEvidence(row: Service, capability: Capability, specific?: RegExp) {
  const match = { ...policies, print: /打印|复印|文印|彩印|印制|印刷/, delivery, order: ordering, payment, reservation }[capability]
  const { summary, notes, sections = [] } = row.content
  // A direction to a neighbouring business cannot establish this provider's services.
  const anotherProvider = /(?:隔壁|对面|旁边|附近|校外|其他|别家|另一家)(?:的|有家|有)?[^，。；\n]{0,8}(?:店|铺|商家|餐厅|食堂|窗口|档口|平台|驿站)/
  const passages: string[] = []
  for (const field of [summary, notes]) {
    let part = ''
    for (const sentence of field?.match(/[^。\n]+[。\n]*/gu) ?? []) {
      if (part && /^(?:仅|只[限能可供接]|限[于工作]|最晚|每[份张单]|需[要提]|收费|起送|不[接送提支]|周[一二三四五六日末])/.test(sentence.trimStart()) && !anotherProvider.test(sentence)) {
        part += sentence
        continue
      }
      if (part)
        passages.push(part)
      const subject = capability === 'payment' ? sentence.split(/[，,]/).find(clause => match.test(clause)) : sentence
      part = subject && match.test(subject) && !anotherProvider.test(subject) ? sentence : ''
    }
    if (part)
      passages.push(part)
  }
  for (const section of sections) {
    if ((match.test(section.title) || match.test(section.text)) && !anotherProvider.test(`${section.title}${section.text}`))
      passages.push(section.text)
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
  if (askContact.test(q) && !policies.电话预订.test(q))
    return row.content.phone ? `${label}的联系电话是 ${row.content.phone}。` : `${label}的资料没有登记联系电话。${next}`
  if (capability === '实时余位' || capability === '当日菜单')
    return `无法从${label}的登记资料确认${capability}。${next}`
  const focus = capability === 'payment'
    ? /支付宝|微信|现金|刷卡|刷脸|校园卡|学生卡|饭卡|一卡通|手机|扫码/.exec(subject.replace(/(?:没带|没拿|忘带|没有)(?:校园|学生|饭)卡/g, ''))?.[0]
    : capability === 'reservation' ? roomName.exec(subject)?.[0] ?? /借书|座位|入馆/.exec(subject)?.[0] : undefined
  let request = capability === 'payment' ? `${focus ?? '这种方式'}支付` : capability === 'reservation' ? `${focus ?? ''}预约要求` : capability
  let specific = focus === '手机' ? /手机|微信|支付宝|扫码/ : focus && new RegExp(focus)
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
  if (capability === '保管期限' && askPrice.test(subject)) {
    request = '保管费用'
    specific = /费|元/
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
  if (capability in policies || capability === 'payment' || capability === 'reservation') {
    if (evidence.length)
      return `${label}的资料写道：“${evidence.join('”\n“')}”`
    return `${label}的现有资料没有写明${/周末|周[六日天]/.exec(subject)?.[0] ?? ''}${request}。${next}`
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
  const orderEvidence = capability === 'delivery' && ordering.test(subject) ? relevantEvidence(row, 'order') : []
  if (capability === 'delivery' && ordering.test(subject) && !orderEvidence.length)
    missing.push('能否提前下单')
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

export function serviceCapabilityFollowup(q: string, context?: ServiceContext): boolean {
  if (!context)
    return false
  if (context.capability === 'hours')
    return /[馆店堂站部室]$|咖啡|奶茶|快递|取件|零食/.test(q)
  if (!context.materialId && context.capability === 'delivery' && (parcel.test(q) || food.test(q)))
    return true
  if (/取件|营业|开门|关门|开饭|供餐|[早午晚][餐饭]|打烊|收档|闭馆|关店|开店/.test(q) && !recognize(q))
    return false
  if (context.capability === 'payment' && changePayment.test(q))
    return true
  const selectsVenue = !context.materialId && (express.test(q) || canteen.test(q))
  return verifyAnswer.test(q) || askContact.test(q) || askPrice.test(q) || askTiming.test(q) || !!recognize(q) || selectsVenue
    || /^那?(?:黑白|彩色|双面|单面|楼下|门口|送上楼|寝室门口|自取)(?:呢|行吗|可以吗)?[？?。]*$/.test(q)
}

export function asksServiceCapability(q: string, hasPrevious: boolean) {
  const text = capabilityText(q)
  return !!recognize(text) && (hasPrevious || /[馆店铺]|咖啡|奶茶/.test(text) || express.test(text) || canteen.test(text) || referenceWords.test(text))
    && /[？?呢吗么嘛不]|能不能|可否|行不行/.test(text)
}

export function serviceCapabilityAnswer(question: string, published: CampusMaterial[], reference: (row: CampusMaterial) => SearchResult | undefined, previousId?: string, previous?: ServiceRequest): CampusAnswer | undefined {
  const q = capabilityText(question)
  const rows = published.filter((row): row is Service => row.kind === 'service' && row.content.category !== 'transport')
  const named = candidates(q, rows)
  if (!named.length && /公交|巴士|[乘坐上]车|车票/.test(q))
    return
  // A generic alias like 驿站 must not turn another operator's name into a match.
  const operator = /^(?:请问|换成|改问|那)?(?!学校|校园|校内|快递|今天|明天|现在)([^我去到在问找取]{2})(?:驿站|快递站)/.exec(q)?.[1]
  if (operator && !named.some(row => [row.content.name, ...(row.content.aliases ?? [])].some(name => name.includes(operator))))
    return { text: '未查到这家驿站，请核对名称。', sources: [] }
  const anchored = named.length > 0 || express.test(q) || canteen.test(q)
  const oldId = previous?.materialId || previousId
  const old = oldId ? rows.find(row => row.id === oldId) : undefined
  const direct = previous?.capability === 'payment' && changePayment.test(q) ? 'payment' : recognize(q)
  // Only a bare venue switch carries the old request. A new task can also end with 呢.
  const venueOnly = previous && named.some(row => serviceNames(row)
    .some(name => /^(?:那|换成|改问)?呢[?。]*$/.test(q.replace(name, ''))))
  const followup = serviceCapabilityFollowup(q, previous) || venueOnly
  if (!direct && !followup)
    return
  if (direct === 'print' && /教室/.test(q) && !/打印|复印|文印|彩印/.test(q))
    return
  if (!anchored && /[馆店铺站厅场院]|服务点|快递/.test(q) && !referenceWords.test(q) && direct !== 'delivery')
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
  if (!anchored && !previous && !referenceWords.test(q) && !old && (direct !== 'delivery' || !/[食餐饭菜]|外卖|宿舍|寝室/.test(q)))
    return
  const capability = direct ?? previous!.capability
  const sameTopic = previous && previous.capability === capability && capability !== 'payment' && capability !== 'reservation' && capability !== '单品价格' && !named.some(row => row.id !== oldId)
  const context: ServiceRequest = { capability, subject: sameTopic || !direct ? `${previous!.subject} ${q}`.slice(-200) : q }
  if (direct === '自习桌椅数量') {
    const sameRoom = !anchored && previous?.materialId && previous.materialId === old?.id
      && (previous.capability === 'reservation' || previous.capability === capability)
      && /^那?(?:里面|那里)?(?:一共|总共)?有?(?:几|多少)[张个]?(?:桌子?|座位|自习位)[呢呀?。!]*$/.test(q)
    context.subject = (sameRoom ? roomName.exec(previous.subject)?.[0] ?? '' : '') + q
  }
  const venues = anchored ? named : old ? [old] : []
  if (venues.length !== 1) {
    const sources = venues.flatMap(row => reference(row) ?? [])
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
