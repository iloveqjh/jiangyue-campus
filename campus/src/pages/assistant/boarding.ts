import type { CampusMaterial } from '../../types/materials'
import type { SearchResult } from '../../types/search'
import type { CampusAnswer } from './answers'
import { asksBoardingPlace, boardingDirections, rankSections } from '../../../cloudfunctions/communityApi/lib/campus-sections.mjs'
import { normalizeSearchText } from '../../utils/campus-query'
import { affairTimeStatus } from '../../utils/student-affairs'
import { asksLiveArrival } from './evidence'

type Service = Extract<CampusMaterial, { kind: 'service' }>
type Reference = (item: CampusMaterial) => SearchResult | undefined
export interface TripContext { materialId: string, destination?: string, returning: boolean, unknownOrigin?: true, reverseSchedule?: true }

const trainMode = /高铁(?!站)|动车|火车|列车|地铁/
const scheduleComparison = /哪个方向|哪边|两边|分别|相差|差几|晚几/
const back = /返[校程]|回(?:学校|校区|校|程)|[坐搭乘]回[来去]|从那[边里儿]再?回来|回来(?:[呢从要坐哪]|怎么)/
const reverseRide = /(?:反着|反过来|反向|原路)再?[坐搭乘](?:回去)?|[坐搭乘]回去/
const studentDiscount = /^(?:那么?|在?车上|[上乘坐搭]车时?|这[趟辆班]车|可以|能不能|[我能用刷凭拿])*(?:大学生|学生[卡证票]?)(?:能不能|可以|[也还有能])*(?:打几?折|半价|优惠|折扣|免费)[吗呢么嘛不呀啊]*$/
const discountTerms = /优惠|折扣|半价|打.{0,3}折|[一二三四五六七八九\d]折|免票|免费|立减/
const segmentTime = /[这那]一?段(?:路程?|车程)?[也是得还需要有坐花真都]*(?:[这那]么久|多久|几分钟)/
const boardingSide = /往[左右]|向[左右]|左[边侧手]|右[边侧手]|站牌|路牌|牌子|让字牌|(?:路|街)对面|过马路/
const rideDirection = /车头.*哪头|按站数|哪(?:个|一)?方向|什么方向|哪边的车|车头.*(?:什么|啥|哪边)|[坐搭乘数要得](?:过|到)?(?:第?几个?|多少)站|几站下|哪(?:一|个)?站下|在哪[里儿]?下/
const firstOrLastBus = /收车|尾班|最早那班|头一?班|第一[班趟]|首班|始班|末班|最后一[班趟辆]|最[早晚].{0,4}(?:发车|几[时点])/
const fareWords = /车费|票价|车票|多少钱|几块钱?|几元|(?:块钱?|元)[钱还能]?够/
const headway = /(?:固定|每)?隔[一二两三四五六七八九十百半\d]+分钟?一[班趟辆]|班次间隔|发车间隔|(?:多久|多长时间|几分钟|多少分钟).{0,6}一[班趟辆]/
const catchPromise = /(?:担保|保证|肯定).{0,6}(?:赶上|搭上|坐上|上车|有车)/
const payment = /支付|付款|付车费|微信|刷卡|学生卡|扫码|投币|现金|乘车码/
const payFollowup = /^(?:那么?|在?车上|[上乘坐搭]车时?|车费|这[趟辆班]车|可以|能不能|[我能用])*(?:微信|支付宝|手机|乘车码|扫码|刷卡|刷?学生卡|投币|现金)(?:能不能|可以|直接|扫码?|刷卡|付钱|支付|付车费|付款|乘车|上车|[能用行吗呢么嘛不呀啊])*$/
const shortFare = /^(?:[我他她们跟和]|准备|同学|室友|朋友)*[一二两俩三四五六七八九十\d]个?人[，,]?单程(?:一共|总共|准备|[要带备得花])*(?:几块钱?|几元|多少钱)[呢呀啊吗？?。！!]*$|^(?:那么?|这[趟班]车)?(?:站牌上?写的?)?(?:车票|车费|票价)?(?:[得是要收花钱呢呀啊吗？?。！!]|大概|多少|几块|几元|一人)+$/
const compareTrip = /同一个?方向|方向(?:也?一样|相同|相反)/
const campusDestination = /(?:来校|[来向去回到往](?:我们?|咱们?)?的?(?:学校|校区|校园))(?=$|[，,。？?呀啊呢吗能咋要坐搭乘往哪该我看选得走了]|怎么|在哪|方向|可以|应该|的?公交|的车|[东西南北]门|宿舍|的?[a-z]?\d)/
const stopAnnouncement = /(?:语音|自动|车上|司机|喇叭).{0,5}报站|报站.{0,4}[吗么呢]/
const alternate = /另一个?方向|反方向/
const sameDirection = /同方向|这(?:一?个|边)?方向|这边的方向/
const gateName = /[一二三四五六七八九十\d]+号门|[东西南北]门(?!车站)/
const nearestStop = /最近的?(?:公交|巴士|乘车)?站|附近(?:有|的)?(?:哪个|哪一)?(?:公交站|站台)/
const mapStop = /站(?:点|牌)?全名.{0,4}[搜查询填]|(?:地图|导航|掌上公交).*(?:站名|[搜查填输])|(?:站牌|下车的?那?站).*全名|(?:站名|站点名称|公交站全名).*(?:怎么[写填搜]|叫什么|写什么|填什么)/
const unknownLocation = /我(?:现在)?站的(?:这个)?位置|我(?:现在|眼前|面前)的位置|从我这[里儿]|从眼前|从当前位置|不在学校|校外|不在校内/
const formerLocation = /旧址|停用|已撤|已失效|过期|历史(?:资料|安排|路线|站位|站点|站台|候车|版本)|[（(【]历史[）)】]/
const vehicleReference = /[这那]一?[辆班趟台](?:公交车?|巴士|车)?/gu
const priorVehicleReference = /(?:刚[才刚]?|之前)(?:说[过到]?|提[过到])的?(?=[这那]一?[辆班趟])/gu
const offCampusLocation = /(?:我(?:已经|现在|目前)?|人)(?:在校外|不在学校|不在校内)[^，,。？！?]*[，,]/
const priorStopReference = /(?:刚[才刚]|之前)(?:说[过到]?|提[过到])?的?(?:[这那][个块])?(?:站牌|路牌|站台|[候上]车点)/gu
const walkToStop = /[往朝向]哪(?:一?边|个方向)[^，,。？！?]{0,8}(?:等|候车|上车)/
const campusOrigin = /^(?:学校|本校|校园|校内|(?:学校|校园)?(?:校门|大门)(?:口|外)?)$/
const campusGate = /^(?:(?:学校|校园)?[东西南北]门|[一二三四五六七八九十\d]+号门)$/

const rejectedDestination = /不是?去[^，,。？！?]{1,24}[，,](?=[是我想要改换成]{0,4}去)/
const changedDestination = /(?:说[错反]了?|不对|改口)[，,]?[是我想要改换成]{0,4}去|改成?去|换成去|去的是/
const connectionDeadline = /到(?:学校|校门|[东西南北]门).{0,16}前.{0,6}到([^，,。？！?]{1,15}站)/
const movedStop = /修路|施工|[移改换]站|改停|临时.{0,6}(?:[移搬换]|别的门)/
const transferQuestion = /[换转](?:乘|[一\d]?[趟辆]?车)/

function checksStopCount(q: string) {
  return /[坐搭乘是要得][一二两三四五六七八九十\d]{1,3}个?站/.test(q) && !trainMode.test(q)
}

function remainingStops(q: string) {
  return /还[有剩差](?:下|大概)?(?:几个?|多少)站/.test(q) && !trainMode.test(q)
}

function tripEstimate(q: string) {
  return /截图|全程|地图|导航/.test(q) && /分钟|小时/.test(q) && (/在车上|坐[那这]么久|车程|要坐|坐车的?时间/.test(q) || segmentTime.test(q))
}

function departureEstimate(q: string) {
  return /截图|旧图|图[上里]|预[计估]|估[计算]/.test(q) && (!/高铁(?!站)|动车|列车/.test(q) || /公交|\d+路/.test(q))
    && (/发车(?!间隔)|固定班次|开车|(?:\d:\d\d|[一二三四五六七八九十\d]点)[发开](?!门)/.test(q)
      || (/截图|旧图/.test(q) && /公交|\d+路|这条线/.test(q) && /\d:\d\d/.test(q) && !/到站|几分钟/.test(q)))
}

export function asksTransitQuestion(q: string) {
  return connectionDeadline.test(q) || checksStopCount(q)
    || (/站|公交/.test(q) && /哪趟车|看哪头/.test(q))
    || (transferQuestion.test(q) && /[吗不么]/.test(q))
    || ((departureEstimate(q) || remainingStops(q) || tripEstimate(q)) && (/公交/.test(q) || !!lineNumber(q)))
    || (/公交|\d+路/.test(q) && (movedStop.test(q) || (mapStop.test(q) && /啥|全名/.test(q))))
}

const shopEntrance = /^(?:那我?|我)?下了?车(?:后|以后)?就(?:是|在|到[了达]?)(?:那家|这家)?(商场|超市|店)的?门口[了呢吗么呀啊？?。]*$/
const walkingDistance = /^(?:下了?车|下车后|然后|[那还要得再]|大概|步行|走路|走)+(?:多远|多久|几分钟|多长时间|几米|多少米|好久|远不远)[呢啊吗呀不]*$/

// Elliptical replies can reuse one published journey. An explicit origin, unrelated
// place or a new route still has to match the current directory on its own.
export function tripFollowup(question: string) {
  const q = normalizeSearchText(question.normalize('NFKC')).replace(/[？?！!。]+$/u, '')
  if (studentDiscount.test(q) || (tripEstimate(q) && segmentTime.test(q) && !/地铁|高铁(?!站)|火车|动车|步行|走路|骑车|打车/.test(q)))
    return true
  if (/^(?:学校|校门|[东西南北]门)几[时点]到$/.test(q) || (firstOrLastBus.test(q) && /整条线|线路/.test(q) && !/[去往]|[站场]方向/.test(q)))
    return true
  if (remainingStops(q) || checksStopCount(q) || shopEntrance.test(q))
    return true
  if (/^下(?:车|的时候|车时|车的时候).{0,6}站名/.test(q) || compareTrip.test(q))
    return true
  if ((fareWords.test(q) && shortFare.test(q)) || (/^(?:[那要能隔]|这[趟班]车|公交车?|车费|可以|多久|几分钟)/.test(q) && headway.test(q)))
    return true
  if (/^(?:那[么我]?|还|要|可以|能不能|下车(?:以后|之后|了|后)?)*(?:用?(?:微信|支付宝|现金|扫?乘车码|扫码|刷卡|投币)+|坐多久|走(?:路|几分钟|多远)?|几站下车|回来从哪站上车?|下车的?那?站全名|换?另[一条]+路(?:公交|车)?|从宿舍.*到上车点)(?:支付|乘车|[去是啊了呢吗么呀]|什么)*$/u.test(q))
    return true
  if (payFollowup.test(q) || departureEstimate(q) || walkingDistance.test(q) || asksCatchAtGate(q) || changedDestination.test(q) || rejectedDestination.test(q))
    return true
  if (/^(?:那么?|这[趟辆班]车?)?(?:几[时点]|什么时候)?到(?:学校|学校门口|校门|[东南西北]门|这里|这站|本站)(?:[站是呀呢]|大概|几[时点]|什么时候|才到|来着)*$/.test(q))
    return true
  if (((sameDirection.test(q) || /反过来去/.test(q)) && firstOrLastBus.test(q)) || (catchPromise.test(q) && /点|出站|检票口/.test(q)))
    return true
  if (/^(?:那我?|[带拖提]着?个?大?)*行李箱?[还会得需用要另再]*(?:收费|加钱|另算钱|算钱|收钱)[不吗嘛么啊呢]*$/.test(q))
    return true
  if (stopAnnouncement.test(q) || /^(?:[那我他她要得坐搭数过第有]|上去|上了?车后?|一共|从学校出发是?)*(?:几个?|多少)站(?:[就得要才能该了后到下呢啊]|下车|下来|来着)*$/u.test(q))
    return true
  const topic = boardingSide.test(q) || walkToStop.test(q) || rideDirection.test(q) || back.test(q) || reverseRide.test(q) || asksBoardingPlace(q) || firstOrLastBus.test(q) || alternate.test(q)
  if (!topic)
    return false
  const withoutTripWords = q.replace(/^(?:所以|于是|这么说|接着)[，,]?/, '')
    .replace(reverseRide, '')
    .replace(/过[一二两三四五六七八九十几\d]+天|下次|后天|校门口|多少站/gu, '')
    .replace(priorVehicleReference, '')
    .replace(vehicleReference, '')
    .replace(priorStopReference, '')
    .replace(/用(?=过马路)/gu, '')
    .replace(/如果|看到了|底下|牌子|应该|可以|站在|走到|以后|之后|来着|出门|校门|返回学校|回学校|学校|[一二三四五六七八九十\d]+号门|[东南西北]门|这个|那个|站牌|路牌|让字牌|马路|对面|旁边|附近|这边|那边|等车?|候车|上车|下车|手边|还是|回校|返校|返程|回程|怎么|哪(?:[里儿个边站]|一[边站])|几站|方向|什么|车头|几个站|明早|明天|早上|头一班|头班|第一[班趟]|首班|始班|末班|最后一[班趟辆]|最[早晚]几[时点]还?[有发]车|几点|地方|站点|另外|另一个|另一|反|回来/gu, '')
  return /^[那我也是要得就能还在从出了上下坐搭过去往朝向左右转边走到该的车呢呀吗啊吧么不对才写数，,]*$/u.test(withoutTripWords)
}

export function numberedLines(value: string) {
  const numbers = value.matchAll(/(?<![a-z\d])([a-z]?\d{1,5}[a-z]?)(?:路(?!线)|号线|线(?!路)|公交车?|巴士)|(?:公交车?|巴士)([a-z]?\d{1,5}[a-z]?)(?![a-z\d])/gi)
  return [...new Set(Array.from(numbers, match => (match[1] || match[2])!.toLowerCase()))]
}

function lineNumber(value: string) {
  return numberedLines(value)[0]
    || /(?:^|[，,搭坐乘等班趟上了买赶]|图[中里]|显示|[搭坐]上|[这那]辆|公交车?|[找查]不?到|(?:返校|回校|回学校)的?|[去到往][^，,。？！?]{2,18}的)([a-z]?\d{1,5}[a-z]?)(?=$|[，,。？！?去往从在到回能吗该用离啊呀呢]|了[，,还去到]|还[剩差]|先往哪|靠哪|真的?在|啥时候|前往|开往|哪[里儿个]|还有|要[在到]|就在|数到|看哪|[跟和与].{0,7}换乘|要?隔|多久|大概|平均|就要|的话|是?直接到|直达|[头首末尾始]班|最[早晚].{0,8}[发有上搭乘坐]车|已经|现在|预[计估]|的?旧?截图|要不要|可以|车费|票价|单程票|一趟|早高峰|晚高峰|给(?:大学生|学生)|是不是|的?(?:学生|会停|会开|能到|可到|是按|[有往过停]|发车|直接|方向|上车|下车|站牌|候车|地方)|怎么|几点|几时|什么时候)/i.exec(value)?.[1]
    || (departureEstimate(value) ? /\p{Script=Han}(\d{2,4})(?=$|[，,。？！?]|的?(?:截图|旧图|预计|发车))/u.exec(value)?.[1] : undefined)
}

const estimateLimit = '仅凭截图或预估时间不能确认固定班次，请查运营方当天的预报。'
const departurePlace = /(?:[从由在]|经停)[^，,。？！?]{1,14}(?:发车|出发|始发|停靠)|(?:发车|始发|停靠)[^，,。？！?]{0,6}(?:在哪|哪里|哪儿|哪个站)/

export function matchesTransitLine(row: CampusMaterial | undefined, line: string) {
  if (row?.kind !== 'service' || row.content.category !== 'transport')
    return false
  return [row.content.name, ...(row.content.aliases ?? [])].some(name => lineNumber(normalizeSearchText(name.normalize('NFKC'))) === line)
}

// Stop before the clause asking where to board. Keep the complete place name so
// an unknown station with a familiar suffix cannot be silently substituted.
function destination(value: string) {
  const travel = /(?:前往|开往|去(?!程)(?:的是)?|回(?=[^，,。？！?]{1,12}站)|要到|从学校(?:[东西南北]门)?到)([^，,。？！?]+)/u.exec(value)
    ?? /(?:^|我想|我要|坐车|乘车|搭车|公交车?)到([^，,。？！?]+)/u.exec(value)
  if (!travel)
    return ''
  const clause = travel[1]!
  const atPriorStop = clause.replace(priorStopReference, '')
  if (atPriorStop !== clause && (!atPriorStop || tripFollowup(atPriorStop)))
    return ''
  // “去等这趟车” asks for the boarding point without introducing another place.
  const action = clause.replace(vehicleReference, '')
  if (/^[这那]个方向/.test(action) || /^(?:等(?:公交车?|巴士|车)?|[候乘搭坐上]车)[呀啊呢吧吗么]*$/.test(action))
    return ''
  const boardingNoun = /走到哪|[搭坐乘]公交|的?(?:公交车?|巴士|接驳车|校车|[乘上]车点|候车(?:点|地点|位置)|等车点|站牌)|的车|的话/
  const boardingRoute = /(?:的|[搭坐乘]坐?)[a-z]?\d{1,5}[a-z]?(?:路|号线|线)?(?=$|[去往从在用要得看]|哪[里儿个]|靠哪|先往哪|怎么走)|的?[a-z]?\d{1,5}[a-z]?(?:路(?!线)|号线)/i
  const direction = /(?:[这那][一条]?个?)?方向(?=$|[在到从我要该得坐搭]|的?(?:[候乘上等]车|公交|巴士|站牌))/
  const stopQuestion = /的?(?:[是要该得]|应该|需要|我[站要该]?)?(?:[去到在从上]?(?:哪(?:[里儿边侧站块个]|一[个边侧站])|什么(?:地方|位置))|[去到在从上]哪(?=$|[等上]|乘车|候车))/
  const tripQuestion = /我?就?在(?:这|那)[儿里边]|能在|还得|还要|要不要|车牌|(?:应该|需要|[是要该得])?(?:乘坐|[坐搭乘])(?:到|过)?(?:哪|几|多少|[一二两三四五六七八九十\d]+个?站)|[是要得](?:[一二两三四五六七八九十几\d]{1,3}个?|多少)站|能否|可以|是不是|[在从由][^，,。？！?]{1,14}(?:发车|出发|始发|停靠)|又?怎么|如何|(?:要|得|车费|票价)?(?:多少钱|几块钱?)/
  const end = Math.min(...[boardingNoun, boardingRoute, direction, stopQuestion, tripQuestion].map(term => term.exec(clause)?.index ?? clause.length))
  const name = clause.slice(0, end).replace(/买[^，,。？?]+$|那边$/u, '').replace(/^赶(?:高铁|动车)$/, '高铁站')
  // 校门的哪一侧候车 is about reaching a stop, not taking a bus to the school gate.
  if ((campusOrigin.test(name) || campusGate.test(name)) && /^的?哪一?[边侧][^，,。？！?]{0,6}(?:[候上]车|等车)/.test(clause.slice(end)))
    return ''
  return name.length > 1 ? name : ''
}

function boardingOrigin(question: string) {
  const from = /[从由](?!哪|什么)([^，,。？！?]{2,16}?)(?:发车|始发|出发|出来|走(?=[，,。去])|[往向][左右]|去往|前往|返校|上(?=车|[a-z]?\d)|(?:直接)?[来去回到坐搭乘]|的?(?:在?哪(?=[个儿里口等]|上车|候车)|在?什么(?:出口|站台|地方|位置)))/u.exec(question)?.[1]
  const at = /在(?!哪|什么)([^，,。？！?]{2,16}?)(?:的?(?:在?哪[里儿个边口站]|什么(?:地方|位置))[^，,。？！?]{0,6})?(?:能|可以?|应该?|要)?(?:上车|候车|等车)(?=$|[，,。？！?呀啊呢吗吧么]|对吗|好吗|可以吗)/u.exec(question)?.[1]
  const start = /[在从由]([^，,。？！?]{1,15})[，,](?=[^，,。？！?]{0,8}(?:去[^，,。？！?]+站|哪[儿里]?[上搭坐等乘][a-z]?\d))/.exec(question)?.[1]
    ?? /^我?(?:人|朋友|同学|室友)?(?:还|现在?)?在([^，,。？！?]{2,15}?)(?:直接|想|要)?去/.exec(question)?.[1]
    ?? /^(校外[^，,。？！?]{1,16}?)(?=[等搭坐乘上][a-z]?\d)/i.exec(question)?.[1]
    ?? /出了?(?:学校)?([东西南北]门)(?!车站)/.exec(question)?.[1]
  // Strip an optional school label and the bus being waited for only from a complete gate name.
  const resolvedStart = start?.replace(/^(?:学校|校园)?([一二三四五六七八九十\d]+号门)[外口]?(?:[等坐搭乘][a-z]?\d{1,5}[a-z]?路?)?$/i, '$1')
  const leaving = back.test(question) && /(?:从|在)([^，,。？！?]{2,16}?)(?:逛完|购物后?)?(?:出来|离开)[，,要去再回返]/.exec(question)
  if (leaving)
    return leaving[1]
  const stationExit = /(?:^我?[在到]?|[在到])([^，,。？！?]{1,15}?站)刚?出站/.exec(question)?.[1]
  if (stationExit && back.test(question))
    return stationExit
  if (at && /^(?:[站路]牌)?那[里儿边]$/.test(at)) {
    const lead = question.slice(0, question.lastIndexOf('在'))
    const gate = gateName.exec(lead)?.[0]
    if (gate && boardingSide.test(lead) && !/[在从由]|到.+站(?!牌)|号门.*号门/.test(lead.replace(`在${gate}`, '')))
      return gate
  }
  return from?.replace(/上车$|(?:拎|提)(?:着|了)?[^，,]{0,6}(?:袋|包|东西)[^，,]*$/u, '') ?? at ?? resolvedStart ?? (campusDestination.test(question)
    ? /[从在到出]了?([^，,。？！?]{1,15}?站)(?:出来|[了后]|下车|刚?出站|门外)?(?:[，,要坐想回去来向]|怎么)/.exec(question)?.[1]
    ?? /^([^，,。？！?]{1,15}?站)(?:出来|出站|下车|[去到来向往]|可以坐)/.exec(question)?.[1]
    : undefined)
}

function destinationName(value: string) {
  const title = normalizeSearchText(value.normalize('NFKC')).replace(/·[^·]{2,18}下车$/, '')
  if (formerLocation.test(value))
    return
  return (/^(?:去|前往|开往)(.+)$/.exec(title)?.[1] ?? /^(.+)方向$/.exec(title)?.[1])?.replace(/方向$/, '')
}

function publishedDestinations(row: Service) {
  return (row.content.sections ?? []).flatMap(section => destinationName(section.title) ?? [])
}

// Preserve the branch name when students omit the shop type or brackets.
function branchName(label: string) {
  return label.replace(/(?:超市|商场|购物中心)?\(([^()]+店)\)$/, '$1')
}

// The name of a branch may be left off, but a supplied branch must match.
function shopHeadings(row: Service, place: string) {
  if (place === '商场')
    return publishedDestinations(row).filter(label => /商场|超市|购物中心/.test(label))
  return publishedDestinations(row).filter((label) => {
    const brand = label.replace(/\([^()]+店\)$/, '')
    return label !== place && (branchName(label) === place || brand === place || brand.replace(/(?:超市|商场|购物中心)$/, '') === place)
  })
}

function matchesPlace(row: Service, place: string): boolean {
  return [row.content.name, ...(row.content.aliases ?? []), ...publishedDestinations(row)]
    .some((name) => {
      const term = normalizeSearchText(name.normalize('NFKC'))
      return term === place || branchName(term) === place
    }) || (place !== '商场' && shopHeadings(row, place).length > 0)
}

// Only a quoted alighting stop links its names to an outbound direction.
// Mentions in walking instructions or a return trip are not boarding evidence.
function alightsAt(text: string, place: string) {
  const stop = /在["“]([^"”()，。\n]{2,20})(?:\(([^()]{2,20})\))?站["”]下车/.exec(normalizeSearchText(text.normalize('NFKC')))
  return stop && (stop[1] === place || stop[2] === place || `${stop[1]}站` === place)
}

function alightingHeadings(row: Service, place: string) {
  return (row.content.sections ?? []).flatMap(({ title, text }) => {
    if (!/^(?:去|前往|开往)/.test(title) || formerLocation.test(title + text) || back.test(title))
      return []
    if (!alightsAt(text, place))
      return []
    return [normalizeSearchText(title.normalize('NFKC')).replace(/^(?:去|前往|开往)/, '')]
  })
}

function matchingRailHeadings(route: Service, place: string) {
  return publishedDestinations(route).filter((label) => {
    const rail = /^(.{2,})高铁站$/.exec(label)
    return rail && (place === '高铁站' || place === `${rail[1]}站`)
  })
}

function asksCatchAtGate(q: string) {
  return /^(?:所以|[那我在一二两三四五六七八九十\d点分半:]|学校|校门|[东西南北]门|晚上|早上)+(?:一定|[还就]|刚好|正好|肯定|能不能|能)*(?:上车|赶上|坐上|有车(?:坐|接我|来)?)[吧吗啊呢？?。]*$/.test(q)
}

function busDisplay(question: string) {
  const label = /(?:亮的是|显示的是|车头显示|车头?写(?:的是|着)?|屏幕上写着|开往)[“「"]?([^”」"，,。？?]{2,16})/.exec(question)?.[1]
  return label?.split(/方向|的车|的?[这那][辆趟]/)[0]
}

function isArrivalLookup(section: { title: string }) {
  return /^(?:怎样查车|查车方式|实时到站查询)$/.test(section.title)
}

export function busArrivalText(route: Service, catching = false, stops = false) {
  const lookup = route.content.sections?.find(isArrivalLookup)
  const caution = catching ? '线路发车时间不等于本站到站时间，无法保证你能上车。' : ''
  const missing = stops ? '无法确认剩余站数。已上车可对照车内报站。' : '无法确认还要等几分钟。'
  return `${caution}当前资料没有实时车辆位置，${missing}${lookup?.text || '请查看运营方实时到站信息或现场站牌。'}`
}

// A fare or a route name does not establish additional conditions of carriage.
function rideCondition(q: string) {
  if (movedStop.test(q))
    return '临时改站安排'
  if (/半价|打折|折扣|优惠|几折|学生票|免费/.test(q))
    return /换乘|转乘/.test(q) ? '换乘优惠' : '优惠政策'
  if (/按站|计费|统一价|全程统一|分段/.test(q))
    return '计费方式'
  if (/[买购订]票|提前购/.test(q))
    return '购票要求'
  if (/行李|能带|可携带/.test(q))
    return '行李规定'
  if (/临停|临时停|门口停|随叫随停/.test(q))
    return '临时停车规定'
  if (/停运|停开|照常运营|节假日.*发车/.test(q))
    return '停运或班次调整'
}

function fareText(route: Service, discount = false) {
  const price = (route.content.sections ?? []).flatMap(({ title, text }) => {
    if (formerLocation.test(title))
      return []
    const policy = /^(?:优惠政策|学生票优惠|乘车优惠|学生票|票价优惠)$/.test(title)
    const fares = /票价|车费|乘车费用/.test(title)
    // Keep connected conditions together, even after a full stop.
    return text.split('\n').filter((part) => {
      if (policy || ((discountTerms.test(part) || /学生票|学生卡/.test(part)) && (fares || /车票|票价|学生票|乘车|车费/.test(part))))
        return true
      return !discount && ((fares && /仅限|仅适用|另计|另收|加收|分段|除外/.test(part))
        || (/票价|车费|乘车费用/.test(title + part) && /元|块钱|不收费/.test(part)))
    })
  })
  return price.join('\n') || (discount ? '' : '这份线路资料没有写明票价，请向运营方核对。')
}

function smallNumber(word: string) {
  return word === '两' ? 2 : /^\d/.test(word) ? Number(word) : '零一二三四五六七八九十'.indexOf(word)
}

function tripPrice(route: Service, question: string) {
  const quote = fareText(route)
  const group = /(?<![百十几\d.])([1-9]\d?|[一二两三四五六七八九十])[个名]?(?:人|大学生|学生|同学)/.exec(question.replace(/俩(?=个?人)/, '两'))
  if (!group || (/^[一1]人$/.test(group[0]) && !/够/.test(question)))
    return quote
  // Only multiply a single, unconditional per-ride price. Preserve the reference
  // and its limitations for a group, return ticket or concession.
  const price = /^(?:照片显示|示例)?(?:参考)?(?:票价|单程|每人)?[：:\s]*(\d+(?:\.\d{1,2})?)\s*元(?:[，,](?:以当前实际执行为准|仅支持现金))?。?$/.exec(quote)
  if (!price || /往返|来回|回程|返程|换乘|转车|多趟|[两二三四五六七八九十\d]趟|小孩|儿童|老人|加上|另外|人.*人/.test(question))
    return [quote, '不能按一个价格确定总额，请向运营方核对。'].join('\n')
  const count = smallNumber(group[1]!)
  const total = Math.round(Number(price[1]) * 100) * count / 100
  const budget = /(?<![百十几\d.])(\d{1,4}(?:\.\d{1,2})?|[一二两三四五六七八九十])(?:块钱?|元)[钱还能]?够/.exec(question)
  const cash = budget && smallNumber(budget[1]!)
  const fit = cash !== null ? `，${cash} 元${cash < total ? '不够' : '够'}` : ''
  return `按每人单程 ${price[1]} 元估算，${count} 人约 ${total} 元${fit}。以实际票价为准。`
}

// Use paired first/last departures in a single reference. A screenshot reminder,
// weekday exception or stop prediction cannot supply the other half of a pair.
function lineHours(route: Service) {
  const rows = (route.content.sections ?? []).filter(s => !formerLocation.test(s.title) && /时段|时刻|班次|站牌参考/.test(s.title)).flatMap(s => s.text.split('\n').filter(line => /开往/.test(line)).map(line => `${s.title} ${line}`))
  if (rows.length !== 1 || /工作日|周[一二三四五六日天末]|节假|假期|临时|截图|预计|调整|跨日|次日|停运|仅限/.test(rows[0]!))
    return []
  return [...rows[0]!.matchAll(/开往([^，,。；;]{2,18})[，,](?:始班|首班)([01]?\d:[0-5]\d|2[0-3]:[0-5]\d)[、，,]末班([01]?\d:[0-5]\d|2[0-3]:[0-5]\d)/gu)]
    .map(m => ({ name: m[1]!, first: m[2]!, last: m[3]! }))
}

// Preserve the entire destination from the departure question. A prefix or
// station suffix shared with a published terminus does not identify that line.
function scheduleTarget(q: string) {
  if (scheduleComparison.test(q))
    return ''
  return /(?:去往|[去往])([^，,。？！?]{2,20}?)(?=[，,。？！?]|[这那]头|的?(?:方向|线路|最[早晚后]|[首头尾末]班|收车))/.exec(q)?.[1]?.replace(/[这那]边$/, '')
    ?? /到([^，,。？！?]{2,20}?)(?=那头|这头|方向|的?线路)/.exec(q)?.[1]
    ?? ''
}

// Match a destination to a headsign through the current journey instructions.
// A return trip must have its own direction explicitly documented at its origin.
function tripDirections(route: Service, trip: TripContext) {
  const place = trip.destination
  if (!place)
    return []
  const rail = matchingRailHeadings(route, place)
  const sections = (route.content.sections ?? []).filter(s => !formerLocation.test(s.title))
  if (trip.returning) {
    const origins = [place, ...rail]
    return sections.filter(s => back.test(s.title))
      .flatMap(s => s.text.split(/[。\n]/u))
      .filter(s => origins.some(origin => s.includes(`从${origin}出发`)))
  }
  const shops = shopHeadings(route, place)
  const targets = [...alightingHeadings(route, place), ...rail, ...shops]
  if (targets.length > 1)
    return []
  const ranked = rankSections(`去${targets[0] ?? place}`, sections.filter(s => !back.test(s.title)))
  const direction = boardingDirections('候车点', ranked)?.direction
  return direction ? [direction.text] : []
}

function departureComparison(route: Service, q: string, trip?: TripContext) {
  const hours = lineHours(route)
  if (hours.length !== 2 || hours[0]!.name === hours[1]!.name)
    return
  const minutes = (time: string) => Number.parseInt(time) * 60 + Number(time.slice(-2))
  if (hours.some(row => minutes(row.last) < minutes(row.first)))
    return
  const describe = (row: typeof hours[number]) => `往${row.name}，首班${row.first}、末班${row.last}。`
  const note = '这是站牌线路时段，不能当作本站到站时间。'
  if (/收车|末班|尾班/.test(q) && scheduleComparison.test(q)) {
    const [a, b] = hours
    const delta = minutes(a!.last) - minutes(b!.last)
    const later = delta ? `往${(delta > 0 ? a : b)!.name}方向收车晚${Math.abs(delta)}分钟。` : '两个方向的末班时间相同。'
    return `${later}\n${hours.map(describe).join('\n')}\n${note}`
  }
  const toward = trip?.returning
    ? []
    : hours.filter(row => trip?.destination
        ? row.name === trip.destination
        : q.includes(row.name) || (row.name.endsWith('高铁站') && /[去往到]高铁站/.test(q)))
  if (!toward.length && trip?.destination) {
    const guidance = tripDirections(route, trip)
    if (guidance.length === 1) {
      const signs = Array.from(guidance[0]!.matchAll(/(?:选择往?|开往|往)[“"]?([^，,。；;“”"\n]{2,32}?)方向/gu), hit => hit[1]!.split(/[（(]/)[0])
      toward.push(...hours.filter(row => signs.includes(row.name)))
    }
    if (!toward.length && trip.returning)
      return '这份资料没有确认从该地点返校的乘车方向，无法确定该查哪一班。请向运营方核对。'
  }
  if (toward.length !== 1)
    return hours.map(describe).join('\n') + note
  const selected = trip?.reverseSchedule ? hours.find(row => row !== toward[0])! : toward[0]!
  const same = /最早|首班|头班/.test(q) && /变化|一样|相同/.test(q) && hours[0]!.first === hours[1]!.first
  return (same ? '两个方向的首班时间相同。' : '') + describe(selected) + note
}

export function busScheduleAnswer(route: Service, question: string, trip?: TripContext) {
  const sections = (route.content.sections ?? []).filter(s => !formerLocation.test(s.title))
  const timetables = sections.filter(s => /时刻|时段|班次|首末班|站牌参考/.test(s.title))
  if (!timetables.length) {
    const fallback = sections.find(s => /首班|始班|末班|班次|到站时刻/.test(s.text))
    if (fallback)
      timetables.push(fallback)
  }
  const timetable = timetables.map(s => s.text).join('\n')
  const stopQuery = question.replace(/[看查]到(?=站牌|的)/g, '').replace(/到(?=[^，,。？！?]{2,18}(?:那头|这头|方向|的?线路))/g, '往')
  if (/到|候车|等车|上车|等的地方|本站|校门|[东西南北]门站?的?[首末头]班/.test(stopQuery)) {
    const gate = gateName.exec(stopQuery)?.[0]
    // Require a stop time even when the operator never explicitly says it is
    // missing. A departure time and a warning elsewhere in the same paragraph
    // do not together establish an arrival.
    const atStop = /到站|抵达|到达|停靠|本站|\p{Script=Han}{1,12}站\s*的?(?:[首头末]班|首末班|时刻表)/u
    const stationTimes = timetables.filter(s => s.text.split(/[。；;，,\n]/u).some((clause) => {
      if (!/\d{1,2}[:：]\d{2}/.test(clause) || /截图|预计|无法|不能|并非|并不|未提供/.test(clause))
        return false
      const scope = `${s.title} ${clause}`.replace(/(?:始发|起点|终点)站/g, '')
      return (!gate || scope.includes(gate)) && atStop.test(scope) && (!/发车|始发|开往/.test(clause) || /抵达|到达|到站/.test(clause))
    }))
    if (stationTimes.length)
      return stationTimes.map(s => `【${s.title}】${s.text}`).join('\n')
    const lookup = sections.find(isArrivalLookup)?.text
      || timetable.split(/[。\n]/u).find(line => /(?:请|可)(?:查|看|咨询|核对)/.test(line) && !/\d{1,2}[:：]\d{2}/.test(line))
    return `线路的始发和末班时刻不能用来确定这趟车几点到你的候车点。原资料未单独提供本站的到站时间。${lookup || '出发前请核对运营方的站点预报。'}`
  }
  const times = firstOrLastBus.test(question) && departureComparison(route, question, trip)
  return times || timetable || '这份资料没有提供可核对的班次或到站时刻，请查看运营方最新站牌。'
}

const warning = /(?:站牌|路牌).*(?:不同|不要|并非|不是)/

// Keep exceptions alongside their instructions. A simple stop description can
// show the actual boarding landmark first and leave the walk from campus to its detail page.
function studentExcerpt(question: string, boarding: string, direction?: string) {
  const lines = boarding.split('\n').map(s => s.trim()).filter(Boolean)
  const stops = lines.filter(s => /停靠|等车|候车|上车|乘车/.test(s) && !warning.test(s) && !/方向都在|上车前辨认/.test(s))
  const conditional = /仅|除外|临时|暂停|停用|取消|改为|改至|若|周[一二三四五六日天]|工作日|节假日/
  const stop = stops.length === 1 && !/宿舍|驿站/.test(question) && !lines.some(s => conditional.test(s)) ? stops[0]! : boarding
  const excerpts = [stop]
  if (direction && direction !== stop) {
    const parts = direction.split('\n').filter(Boolean)
    const ride = parts.filter(s => /乘|搭|方向|下车/.test(s) && !/估算|预计步行/.test(s))
    excerpts.push(ride.length && !parts.some(s => conditional.test(s)) ? ride.join('\n') : direction)
  }
  if (stop !== boarding && boardingSide.test(question)) {
    const distinction = lines.find(s => warning.test(s))
    if (distinction)
      excerpts.push(distinction)
    const same = lines.find(s => /方向都在/.test(s))
    if (same && /过马路|对面/.test(question))
      excerpts.push(same)
  }
  return excerpts.join('\n')
}

// The same destination can be served from more than one school. Resolve the
// school before replacing its name with the generic term for a campus.
function schoolRoutes(q: string, published: readonly CampusMaterial[]) {
  const services = published.filter((row): row is Service => row.kind === 'service' && row.content.category === 'transport')
  const school = services.flatMap(row => (row.content.aliases ?? []).flatMap((alias) => {
    const full = /^(.{2,12}(?:大学|学院))(?:[东西南北]门|校门)$/.exec(alias)?.[1]
    if (!full)
      return []
    return [full, full.slice(0, -2)].flatMap((name) => {
      const index = q.indexOf(name)
      if (index < 0 || (name !== full && !/[从在回去到往由来向]$/.test(q.slice(0, index))))
        return []
      const rest = q.slice(index + name.length)
      return /^(?:$|[，,。！？?去到坐搭乘要该能吗呀呢]|[东西南北]门|校门|门口|宿舍|怎么|如何|的公交)/.test(rest) ? [{ name, row }] : []
    })
  }))
  const name = school.sort((a, b) => b.name.length - a.name.length)[0]?.name
  if (!name)
    return { q, services }
  const matched = new Set(school.filter(hit => hit.name === name).map(hit => hit.row))
  return { q: q.replace(name, '学校'), services: [...matched] }
}

export function boardingAnswer(question: string, published: readonly CampusMaterial[], reference: Reference, now: Date, previous?: CampusMaterial, previousQuestion = '', previousTrip?: TripContext): CampusAnswer | undefined {
  const { q: normalized, services } = schoolRoutes(normalizeSearchText(question.normalize('NFKC')), published)
  let q = normalized.replace(rejectedDestination, '')
    .replace(/到了?学校(?=[，,].{0,12}(?:去|到[^，,。？！?]{1,12}站))/, '在学校')
  if (previousTrip && firstOrLastBus.test(q)) {
    q = q.replace(/^换成(?!去)/, '改去')
      .replace(/([末首]班[^。]*?)[，,](?:别|不是|不要)[^，,。]{0,12}到站(?:时间|时刻)?[。？！?]*$/, '$1')
  }
  const change = changedDestination.test(q) || rejectedDestination.test(normalized)
  q = q.replace(/^.*?不是问?到站[，,]?是?/, '').replace(/^.*?不去了[，,]?/, '')
  const lastRoute = previous?.kind === 'service' && previous.content.category === 'transport' ? previous : undefined
  const lastTrip = previousTrip?.materialId === lastRoute?.id ? previousTrip : undefined
  const shopName = lastTrip?.destination
  const entrance = shopEntrance.exec(q)?.[1]
  if (entrance || /^(?:顺便[，,]?)?(?:[那这]家)?(?:超市|商场).{0,14}(?:结账|收银)/.test(q)) {
    const names = lastRoute && shopName && !lastTrip.returning ? shopHeadings(lastRoute, shopName) : []
    if (lastRoute && shopName && !lastTrip.returning && shopHeadings(lastRoute, '商场').includes(shopName))
      names.push(shopName)
    if (entrance && (names.length !== 1 || (entrance !== '店' && !names[0]!.includes(entrance))))
      return { text: '你指的是哪家店？请告诉我门店全名和下车站。', sources: [] }
    if (!entrance && names.length === 1)
      return { text: `去${names[0]}的公交资料无法确认门店的收银时间，请向门店核对。`, sources: [] }
  }
  const display = busDisplay(q)
  const remaining = remainingStops(q)
  if (remaining && !lastRoute && !/公交|查车/.test(q) && !lineNumber(q))
    return { text: '未确认线路和当前位置，无法判断剩余站数。请核对实时线路图。', sources: [] }
  const tracking = remaining || (/查车(?:软件|应用|app)|公交(?:软件|app)/i.test(q) && /几站|到站|查车/.test(q))
  const lookupName = mapStop.test(q)
  const uncertainOrigin = nearestStop.test(q) || (unknownLocation.test(q) && (boardingSide.test(q) || (!!lastRoute && /不在学校|不在校内/.test(q))))
  const needsOrigin = '我还不知道你在哪个位置。请告诉我旁边的店名、路名、校门或公交站名，也可以先在手机地图查看当前位置附近的公交站。'
  if (nearestStop.test(q) && !lastRoute)
    return { text: needsOrigin, sources: [] }
  const shop = /^从(超市|商场|购物中心)(?:回来|返校|回校)/.exec(q)?.[1]
  const previousStop = shop
    ? lastTrip?.destination?.includes(shop)
    : lastTrip?.destination?.endsWith('站') && !lastTrip.returning && !lastTrip.unknownOrigin && !lineNumber(q)
      && /^[^站从在]{0,16}从车?站(?:里面?|内)?(?:一起|一块儿?)?(?:回学?校|返校)/.test(q)
  const followup = !!lastRoute && !change && (previousStop || tripFollowup(q) || lookupName || uncertainOrigin || !!display || /^(?:如果|[那我想要换坐搭])*另(?:一条|一|条)路/.test(q))
  // Remove the direction adverb before extracting an origin such as “从学校反着坐”.
  const rideQuery = followup && lastTrip?.destination ? q.replace(reverseRide, '坐') : q
  if (followup && /另(?:一条|一|条)路/.test(q) && !lineNumber(q))
    return { text: '你还想查哪条线路？请告诉我线路号或目的地。', sources: [] }
  const walkFrom = /(?:从|^我?人?[还现]?在)(?:我的?)?(宿舍|(?:快递)?驿站)(?=[去到走往，,]|出[发来]|如何|怎么|先往)/.exec(q)?.[1]
  const sharedStop = /同一个?(?:地点|站|位置|地方)|(?:一起|一块儿?)(?:候车|上车|等车?)/.test(q)
  const toTrain = sharedStop && /(?:我想?|我要|我得)去?赶(?:动车|高铁)/.test(q)
  const pair = sharedStop && !toTrain && /去(?:商场|超市)(?=[和的我他她，,。?!]|$)/.test(q) && /去高铁站?(?=[和的我他她，,。?!]|$)/.test(q)
  const campusStop = /学校|校门|号门/.test(q) && ((/公交/.test(q) && (lookupName || /标志|哪只手/.test(q))) || (walkFrom && /号门[等坐搭]/.test(q)))
  const shopping = /去逛超市/.test(q) && !/不去|改去|换成去/.test(q) && (!!lastRoute || /公交|车头|坐\d+/.test(q))
  const stationCount = /按站数|只问站数|只说几站/.test(q)
  const afterTransfer = /(?:到|抵达)([^，,。？！?]{1,12}站)[，,](?:到站|下车|出来)/.exec(q)?.[1]
  const trainTransfer = /^我?坐?(?:动车|高铁)(?:下来|刚下车)/.test(q) && /返校|回校|回学校|回宿舍/.test(q)
  const origin = sharedStop || previousStop || (lastTrip && /从那[边里儿]再?回来/.test(q)) ? undefined : walkFrom || afterTransfer || (trainTransfer ? '高铁站' : boardingOrigin(rideQuery))
  const fromCampus = !origin || !!walkFrom || campusOrigin.test(origin) || campusGate.test(origin)
  const explicitLines = numberedLines(q)
  const line = explicitLines[0] || lineNumber(q) || /(?:号门|[东西南北]门).{0,3}(?:有|等)([a-z]?\d{1,5}[a-z]?)(?=$|[吗呢呀？?。])/.exec(q)?.[1]
  if ((line || lastRoute) && offCampusLocation.test(q)
    && /在这[里儿边]|当前位置/.test(q) && /(?:[想能该]|可以|怎么)等|等车|候车|上车|坐车/.test(q)) {
    return { text: '当前公开资料没有能确认你所在位置的候车点。请核对附近的公交站名，或查运营方的实时站点。', sources: [] }
  }
  const otherMode = /打车|网约车|出租车|校巴|校内接驳车|共享单车|地铁(?!站)/.exec(q)?.[0]
  if (otherMode && /公交|站|校门|学校|校内|号门/.test(q) && !published.some(item => item.kind === 'service' && item.content.name.includes(otherMode))) {
    const detail = /骑/.test(q) ? '骑行范围和通行规定' : '路线和费用'
    return { text: `现有公交资料不能用来确认${otherMode}的${detail}，请核对相应的出行服务。`, sources: [] }
  }
  if (!line && /高铁票|赶高铁/.test(q) && /几点|来得及|赶得上/.test(q))
    return { text: '仅凭站牌时刻不能确定出发时间，请核对实时路程、等车和进站时间。', sources: [] }
  const off = transferQuestion.test(q) && /(?:坐到|刚到|已经?到|下车在)([^，,。？！?]{2,16}?)(?:这个|这)?站?了?[，,]/.exec(q)?.[1]
  const leg = /下车后?[,，]?(?:步行|走路?)?到([^,，。?!]{2,18}?)(?:[,，]|超过|还?[有要]|得走|远不远|多远)(?=.{0,18}(?:米|公里|多远|几分钟))/.exec(q)
    ?? (off ? /去([^，,。？！?]{2,16}?)(?=[，,换转]|还?得|需?要)/.exec(q) : null)
  if (!leg && lastRoute && /下车.{0,6}(?:走到|走去|去)/.test(q))
    return { text: '公交站点资料不能确认下车后这段步行路线，请用地图核对下车站和目的地。', sources: [] }
  const deadline = connectionDeadline.exec(normalized)?.[1]
  const image = departureEstimate(q) && (line || lastRoute || /公交/.test(q))
    && !(firstOrLastBus.test(q) && /(?:不是问|别看|不看).*截图/.test(q))
  const numberedArrival = !remaining && !deadline && !image && !!line && !lookupName && (asksLiveArrival(q) || catchPromise.test(q) || /晚点|离我还有|能坐上|还能搭上|赶得上这班|(?:多久|几分钟)到(?:[东西南北]门|学校|校门)/.test(q))
  const numberedDeparture = explicitLines.length > 0 && departurePlace.test(q)
  const interval = headway.test(q) && (line || followup)
  const paying = payment.test(q) && (line || followup)
  const condition = (line || followup || (back.test(q) && /车站|高铁站/.test(q))) && (stopAnnouncement.test(q) ? '报站方式' : rideCondition(q))
  const connection = !!line && /赶[得不上]|来得及|能赶|赶车/.test(q)
  const screenshot = tripEstimate(q)
  const mappedTo = screenshot && /[去到往]([^，,。？！?]{2,20}?)(?=[，,。？！?写]|方向|显示|要\d+分钟|的地图|的截图)/.exec(q)?.[1]
  const footLeg = followup && walkingDistance.test(q.replace(/[？?！!。]+$/u, ''))
  const duration = !stationCount && !footLeg && (line || followup || /站.{0,8}到学校|从学校.{0,10}站/.test(q)) && /要\d+分钟|坐多久|(?:车程|走路|路上|坐车).{0,4}(?:多久|多长时间)/.test(q)
  const fare = fareWords.test(q) && (line || (lastRoute && shortFare.test(q)))
  const timeQuery = firstOrLastBus.test(q) || /时刻表|发车时间|点.{0,6}(?:还有|每天)|每天都有|到.{0,10}(?:几点|几时|什么时候|时间)|(?:几点|几时|什么时候)到/.test(q)
  const schedule = timeQuery && (line || followup || (change && !!lastRoute) || /方向|公交|站台/.test(q))
  const explicitDestination = destination(fare ? rideQuery.replace(/[搭乘坐]\d+路?到/, '要到') : rideQuery)
  // “坐回去” reverses the last journey. A timetable comparison never changes it.
  const reverse = rideQuery !== q && !line && !schedule && !explicitDestination
  const incoming = !deadline && (trainTransfer || campusDestination.test(q) || (reverse ? !origin && !lastTrip?.returning : back.test(q)))
  const directStop = line && /(?:[坐乘搭]到|直达|直接到)(?!哪|几|多少)([^，,。？！?]{2,16}?)(?:[，,吗么呢?？。]|$)/.exec(q)?.[1]?.replace(/的$/, '')

  const doorway = directStop && !services.some(row => matchesPlace(row, directStop))
    ? /^(.{2,16})门口$/.exec(directStop)?.[1]
    : undefined
  const stop = off || (leg && q.slice(0, leg.index).replace(/^.*[在从,，]/, '').replace(/^(?:[我搭坐]|乘坐|乘|公交车?)*[a-z]?\d{1,5}[a-z]?路?(?:公交车?)?/, ''))
  const walk = footLeg || /下(?:车|了).{0,15}走|步行/.test(q)
  const walkingTo = walk && /(?:到|往)([^，,。？！?]{2,14}?)(?:还?得|还?要|[走步]|多远)/.exec(q)?.[1]
  let toward = toTrain ? '高铁站' : shopping ? '商场' : explicitDestination
  const placeName = (change ? toward.replace(/[吧呀呢了]$/, '') : toward)
    .replace(/(站)[接送](?:人|朋友|同学|室友|家人)$/, '$1')
  if (placeName !== toward && !services.some(row => matchesPlace(row, toward)))
    toward = placeName
  const place = deadline || leg?.[1] || mappedTo || (incoming || pair || campusStop || tracking || (image && line) || schedule || duration || paying || condition || (walkFrom && /去[坐搭乘等]|等车的地方/.test(q)) ? '' : doorway || directStop || walkingTo || toward)
  const stops = /经停|先经过|途经|经不经过/.test(q)
  const correction = lastRoute && place && change
  const countClaim = checksStopCount(q)
  const journey = correction || ((place || line) && (walkFrom || countClaim || compareTrip.test(q) || rideDirection.test(q) || /怎么去|怎么[坐搭乘](?:公交|车)|坐几站|坐哪路|(?:[东西南北]门|号门).{0,4}[上有等]|车牌|站牌全名|哪块牌|牌子等|牌(?:底下|旁|下)|(?:地方|位置|原地|那[里儿边])等|宿舍|左手|右手|起点|始发|换乘/.test(q) || (boardingSide.test(q) && /等|排队|上车/.test(q)) || display || uncertainOrigin || directStop || sharedStop || stops))
  const returnJourney = incoming && (!!line || !!origin || rideDirection.test(q) || /怎么[坐搭走]|在哪.*下|上车|下车|哪路|站台|车站|几号出口|高铁站/.test(q))
  const walking = walkToStop.test(q)
  const tripDetail = campusStop || pair || deadline || image || leg || tracking || screenshot || condition || (walk && (line || followup)) || numberedArrival || fare || schedule || interval || paying || connection || duration || lookupName
  const asksRoute = numberedDeparture || walking || asksBoardingPlace(q) || followup || journey || returnJourney || (origin && (line || /上车|候车|等车|哪[里儿]?上|搭上去|走到哪.*[搭坐乘]/.test(q))) || /[坐搭]车出门/.test(q)
  if (!tripDetail && (!asksRoute || (!stationCount && /多久|几分钟|车费|票价|收费/.test(q))))
    return
  if (explicitLines.length > 1)
    return { text: '你想先核对哪条线路？请告诉我准备乘坐的线路号。', sources: [] }
  const scoped = /校区/u.test(q)
  const scopedServices = scoped ? services.filter(row => q.includes(row.applicableTo.replace(/^学校/, ''))) : services
  const exactPlaceKnown = place && place !== '高铁站' && scopedServices.some(row => matchesPlace(row, place))
  let candidates = scopedServices.filter(row => (!line || matchesTransitLine(row, line))
    && (!place || matchesPlace(row, place) || (!exactPlaceKnown && (matchingRailHeadings(row, place).length > 0 || alightingHeadings(row, place).length > 0))))
  if (numberedArrival) {
    const sources = candidates.flatMap(item => reference(item) ?? []).slice(0, 4)
    if (!sources.length)
      return { text: '当前资料没有收录这条线路的到站查询说明，请核对线路号或查看运营方的到站预报。', sources }
    if (sources.length > 1)
      return { text: '有多份这条线路的乘车资料，请选一份或补充校区。', sources }
    const route = candidates.find(row => row.id === sources[0]!.sourceId)!
    return { text: busArrivalText(route, /坐上|上车|赶上|赶得上|搭上|首班|末班|肯定有车|保证有车/.test(q)), sources, tripContext: lastTrip?.materialId === route.id ? lastTrip : undefined }
  }
  if (!line && !place) {
    const named = candidates.filter(row => (tracking && lineHours(row).some(hour => q.includes(hour.name))) || [row.content.name, ...(row.content.aliases ?? [])].some((name) => {
      const term = normalizeSearchText(name)
      return term.length > 1 && !/^(?:校园)?(?:公交车?|巴士|接驳车|校车|班车)$/.test(term) && q.includes(term)
    }))
    // A subjectless turn can inherit only a still-published record. A new question
    // without a destination or route needs a clarification even in a tiny directory.
    const continuesTrip = /^(?:请问|那么?|我们?|应该|到底|可以|[要是从在到上该呀啊呢吗吧？?。！!]|哪个站|哪一站|哪[儿里边]?|等车?|公交车?|候车|乘车|上车)+$/u.test(q)
    const incomingRoutes = incoming && origin && !fromCampus ? candidates.filter(row => matchesPlace(row, origin) || matchingRailHeadings(row, origin).length === 1) : []
    const schoolQuery = campusStop && !named.length
    if (!schoolQuery && (!image || (lastRoute && !/公交/.test(q))))
      candidates = incomingRoutes.length ? incomingRoutes : named.length ? named : candidates.filter(row => row.id === lastRoute?.id && (continuesTrip || followup || image))
    if (!candidates.length)
      return { text: '你要去哪儿，或打算坐哪条线路？我可以按目的地或线路帮你找候车点。', sources: [] }
  }
  const notices = fromCampus
    ? published.filter((row) => {
        if (row.kind !== 'affair' || row.content.verificationStatus !== 'verified' || !['open', 'long-term'].includes(affairTimeStatus(row.content, now)))
          return false
        const subject = normalizeSearchText([row.content.title, ...(row.content.aliases ?? [])].join(' ').normalize('NFKC'))
        if (!/候车|乘车点|上车点|上车地点|改站|改停/.test([subject, row.content.originalText, row.content.summary].join(' ')))
          return false
        if (place && !candidates.length && destination(normalizeSearchText(row.content.title)) !== place
          && !(row.content.aliases ?? []).some(alias => normalizeSearchText(alias) === place)) {
          return false
        }
        const trackedPlace = place || (followup && lastTrip?.destination)
        const trackedLine = line || (followup && lastRoute && lineNumber(normalizeSearchText(lastRoute.content.name)))
        const titleLines = numberedLines(subject)
        if (trackedLine) {
          if (titleLines.length)
            return titleLines.includes(trackedLine)
          const detailLines = numberedLines(normalizeSearchText([row.content.originalText, row.content.summary].join(' ').normalize('NFKC')))
          if (detailLines.length)
            return detailLines.length === 1 && detailLines[0] === trackedLine
        }
        return Boolean((trackedPlace && subject.includes(trackedPlace) && (!line || candidates.length === 1)) || (trackedLine && lineNumber(subject) === trackedLine))
      })
    : []
  const sources = [...notices, ...candidates].flatMap(item => reference(item) ?? []).slice(0, 4)
  if (notices.length)
    return { text: '有现行通知涉及这趟车的候车安排，请打开通知核对适用日期和上车点。', sources }
  if (candidates.length > 1)
    return { text: '有多条已发布的乘车资料符合，请补充线路或校区，或选择下方对应的原资料。', sources }
  const route = candidates[0]
  if (!route || !sources.length) {
    if (image)
      return { text: estimateLimit, sources: [] }
    if (screenshot)
      return { text: '现有线路资料不能确认这段车程，请先核对出发地和目的地。', sources: [] }
    if (leg)
      return { text: '还不能确认这段步行距离，请核对线路、下车站和目的地。', sources: [] }
    if (/车头|方向/.test(q))
      return { text: '还不能确认乘车方向，请补充目的地的完整站名和线路号。', sources: [] }
    if (directStop)
      return { text: `目前没有资料能确认这条线路是否直达${directStop}。请查看运营方的全线站点，核对是否需要换乘。`, sources: [] }
    const detail = schedule ? '班次' : /换乘/.test(q) ? '换乘路线' : '候车点'
    const check = place ? '请核对线路和完整站名。' : '请核对线路或补充目的地。'
    return { text: `当前公开资料没有能确认这条线路和目的地的记录，无法确定${detail}。${check}`, sources: [] }
  }
  if (route.content.dataStatus === 'pending')
    return { text: '这条线路的资料还待核实，请查看原资料并向运营方确认候车点。', sources }
  const knownOrigin = origin && (matchesPlace(route, origin) || matchingRailHeadings(route, origin).length === 1)
  // A return trip may have no outbound destination. Do not parse “去学校” a second time.
  const priorPlace = lastTrip ? lastTrip.destination : destination(previousQuestion)
  const continuing = !line && followup && lastRoute?.id === route.id
  const schedulePlace = schedule && !incoming && firstOrLastBus.test(q) ? scheduleTarget(q) : ''
  const subject = place || schedulePlace || (knownOrigin && !fromCampus ? origin : '') || (continuing ? priorPlace : '')
  const alighting = subject ? alightingHeadings(route, subject) : []
  if (!tracking && !place && subject && !matchesPlace(route, subject) && !matchingRailHeadings(route, subject).length && !alighting.length
    && !lineHours(route).some(row => row.name === subject)) {
    return { text: '这条线路的现行资料没有确认该目的地，请核对完整站名和线路方向。', sources }
  }
  const outbound = (route.content.sections ?? []).filter(section => !back.test(section.title) && !formerLocation.test(section.title))
  if (leg) {
    const sections = outbound.filter(({ title, text }) => {
      const name = destinationName(title)
      return name && (name === leg[1] || branchName(name) === leg[1] || (off && name.startsWith(`${leg[1]}超市`)))
        && !formerLocation.test(text) && (!stop || alightsAt(text, stop))
    })
    if (sections.length !== 1)
      return { text: off ? '不能确认是否要换乘，请核对下车站和目的地。' : '不能确认这段步行距离，请核对下车站和目的地。', sources }
    if (off) {
      const next = /下车[，,。]再?步行到([^，,。]+)。/.exec(sections[0]!.text)?.[1]
      const direct = next && normalizeSearchText(next.normalize('NFKC')) === destinationName(sections[0]!.title)
      return { text: direct ? `已经到下车站了，无需换车，步行到${next}。` : '资料不能确认下车后的换乘安排。', sources }
    }
    if (!/步行|步程/.test(sections[0]!.text))
      return { text: '资料没有写明下车后要走多远，请核对地图。', sources }
    return { text: sections[0]!.text, sources, tripContext: { materialId: route.id, destination: leg[1], returning: false } }
  }
  const tripReply = (text: string, context: TripContext): CampusAnswer => ({ text, sources, tripContext: context })
  const previousContext = lastTrip?.materialId === route.id ? lastTrip : { materialId: route.id, returning: incoming }
  const returning = incoming || (!place && !schedulePlace && ((!!knownOrigin && !fromCampus) || (!reverse && continuing && !!lastTrip?.returning)))
  if (image) {
    const note = outbound.flatMap(s => s.text.split('\n')).find(line => /(?:截图|举例).*发车.*(?:不作为|不是|仅供)/.test(line))
    return tripReply(note || estimateLimit, previousContext)
  }
  if (deadline) {
    const tripContext = { materialId: route.id, destination: deadline, returning: false }
    const hours = departureComparison(route, q, tripContext) || ''
    return tripReply(`无法保证准时到达，请按当天到站预报预留等车时间。${hours}`, tripContext)
  }
  if (tracking) {
    const requested = lineHours(route).filter(hour => q.includes(hour.name))
    const direction = requested.length === 1 ? `查车时选择往${requested[0]!.name}方向。` : ''
    return tripReply(busArrivalText(route, false, remaining) + direction, previousContext)
  }
  if (screenshot) {
    const targets = subject ? [subject, ...matchingRailHeadings(route, subject), ...shopHeadings(route, subject)] : []
    const destinations = outbound.filter(s => targets.includes(destinationName(s.title) || ''))
    const estimates = outbound.filter(s => !destinationName(s.title) || destinations.includes(s))
      .flatMap(s => s.text.split('\n'))
      .flatMap(line => /(?:地图截图|截图|示意|示例|举例)[^，,。；;]{0,24}全程(?:大?约|要)?\d+分钟/.exec(line)?.[0] ?? [])
    const knownGate = !origin || !campusGate.test(origin) || outbound.some(s => /候车点|上车点/.test(s.title) && s.text.includes(origin))
    if (fromCampus && knownGate && !returning && destinations.length === 1 && estimates.length === 1) {
      const text = `${destinations[0]!.text}\n${estimates[0]}仅供参考，不能确定上车后的实际车程。`
      return { text, sources, tripContext: { materialId: route.id, destination: subject || undefined, returning: false } }
    }
    return tripReply('地图上的全程时间不能确定这段实际车程，请按上车站和目的地核对。', previousContext)
  }
  if (followup && (asksCatchAtGate(q) || catchPromise.test(q)))
    return tripReply(busArrivalText(route, true), previousContext)
  if (condition) {
    const detail = condition === '优惠政策' ? fareText(route, true) : outbound.find(s => s.title.includes(condition))?.text
    if (condition === '优惠政策' && q.includes('学生卡') && !detail?.split('\n').some(row => row.includes('学生卡') && discountTerms.test(row)))
      return tripReply('这份线路资料无法确认学生卡折扣，请向运营方核对。', previousContext)
    const price = condition === '计费方式' && /[一二两三四五六七八九十\d][元块]/.test(q) ? fareText(route) : ''
    const rule = detail || `这份线路资料没有写明${condition}，请向运营方确认。`
    return tripReply([rule, price].filter(Boolean).join('\n'), previousContext)
  }
  if (paying && !(fare && /够/.test(q))) {
    const methods = outbound.find(s => /支付方式|乘车支付|付款方式/.test(s.title)
      || (/票价|车费/.test(s.title) && /支付(?!宝)|付款|[刷扫]码|刷卡|投币|现金|乘车码/.test(s.text)))
    if (q.includes('学生卡') && !methods?.text.includes('学生卡')) {
      const policy = fareText(route, true)
      return tripReply(policy.includes('学生卡') ? policy : '这份线路资料无法确认能否刷学生卡，请向运营方核对。', previousContext)
    }
    return tripReply(methods?.text || '当前线路资料没有写明支付方式，请向运营方或司机核对。', previousContext)
  }
  if (duration)
    return tripReply('这份线路资料不能确定这段路的实际时长，请按出发点、目的地和出行时间核对地图。', previousContext)
  const catchReturn = connection && incoming && knownOrigin
  if (interval || (connection && !catchReturn)) {
    const stated = outbound.find(s => /发车间隔|班次间隔/.test(s.title))
    const reason = interval ? '这份资料没有单独给出本站的发车间隔。' : '仅凭线路时刻无法判断能否赶上换乘，请预留等车和换乘时间。'
    const lookup = outbound.find(isArrivalLookup)
    return tripReply((interval && stated?.text) || reason + (lookup?.text || '请核对运营方的实时到站信息。'), previousContext)
  }
  if (fare)
    return tripReply(tripPrice(route, q), previousContext)
  const tripContext: TripContext = { materialId: route.id, destination: subject || undefined, returning }
  // Remember which side of the timetable was requested without turning a
  // timetable comparison into an unverified return itinerary.
  if (continuing && !reverse && !place && !incoming && !schedulePlace && !!lastTrip?.reverseSchedule !== !!(schedule && alternate.test(q)))
    tripContext.reverseSchedule = true
  if ((!lookupName && uncertainOrigin) || (followup && lastTrip?.unknownOrigin && boardingSide.test(q) && !/号门|校门|[东西南北]门/.test(q)))
    return { text: needsOrigin, sources, tripContext: { ...tripContext, unknownOrigin: true } }
  if (lookupName && !returning) {
    const lookup = route.content.sections?.find(isArrivalLookup)
    const board = boardingDirections('候车点', rankSections('候车点', outbound))?.boarding
    const note = board?.text.split('\n').find(s => /站牌.*(?:不同|不要|并非|不是)/.test(s))
    const name = lookup?.text || '原资料没有写明地图采用的站点全名，请核对现场站牌。'
    return tripReply([name, note].filter(Boolean).join('\n'), tripContext)
  }
  if (schedule || firstOrLastBus.test(q) || (numberedDeparture && /几点|什么时候|几时|何时/.test(q))) {
    return tripReply(busScheduleAnswer(route, q, tripContext), tripContext)
  }
  if (alternate.test(q))
    return tripReply('你是想从目的地返校，还是从学校出发去另一个地方？请告诉我出发地和目的地。', tripContext)
  const missingOrigin = { text: '这份线路资料没有确认从你说的出发地可以在哪里上车，请核对原资料或补充站点。', sources }
  if (origin && !fromCampus && (!knownOrigin || !returning))
    return missingOrigin
  const asksCount = /几个?站|多少站/.test(q) || countClaim
  const statedCount = /[一二两三四五六七八九十\d]+个?站/
  if (returning) {
    // A return instruction can identify the alighting stop without identifying a platform at the origin.
    const guidance = (route.content.sections ?? []).filter(s => back.test(s.title) && !formerLocation.test(s.title))
    const needsStop = /上车.*对面|对面.*上车/.test(q) || (!/下车/.test(q) && (asksBoardingPlace(q) || /哪站上|出口|哪个门|几号门|站台|候车|上车点|往左|往右|往哪[儿里边]?走/.test(q)))
    const start = (knownOrigin && origin) || subject
    const stations = start ? [start, ...matchingRailHeadings(route, start)] : []
    const evidence = guidance.length === 1 ? guidance[0]!.text : ''
    // A shared return stop is not evidence that all origins use the same direction.
    const remarks = evidence.split(/(?<=[。\n])/).filter((sentence) => {
      const from = /从([^，。]{1,16}?)出发/.exec(sentence)?.[1]
      return !from || !stations.length || stations.includes(from)
    }).join('')
    if (catchReturn) {
      const times = outbound.flatMap(s => s.text.split('\n')).find(s => /线路时段/.test(s) && /末班[^，,。；;\d]*\d{1,2}[:：]\d{2}/.test(s))
      return tripReply(['仅凭线路发车时间无法判断能否赶上返程，请核对上车站和方向的实时预报。', remarks, times].filter(Boolean).join('\n'), tripContext)
    }
    const missingDirection = remarks !== evidence && !/方向/.test(remarks) ? '原资料没有写明从该地点返校的乘车方向，请向司机核实。' : ''
    const hasStop = /(?:在|到)[^。，\n]{1,24}(?:站台|[口处旁边]|附近|候车区)(?:等车|上车|候车|乘车)/.test(remarks)
    const missing = needsStop && !hasStop ? '这份资料没有写明返程具体从哪个出口或站台上车，请向车站现场核对。' : ''
    const missingStops = asksCount && !statedCount.test(remarks) ? '原资料没有写明返程站数，请核对实时线路图。' : ''
    const gate = /([一二三四五六七八九十\d]+号门|[东西南北]门)下/.exec(q)?.[1]
    const outboundOnly = gate && !remarks.includes(gate) && outbound.some(s => /候车点|上车点/.test(s.title) && s.text.includes(gate))
      ? `原文提到${gate}时说的是出发候车，未确认能在那里下车。`
      : ''
    return tripReply([missing, missingDirection, missingStops, remarks, outboundOnly].filter(Boolean).join('\n') || '这份资料没有写明返校的路线，请向车站核对。', tripContext)
  }
  const railHeadings = subject ? matchingRailHeadings(route, subject) : []
  const shops = subject ? shopHeadings(route, subject) : []
  if (shops.length > 1)
    return { text: '资料中有多家门店，请补充店名和分店。', sources }
  if (alighting.length > 1)
    return { text: '有多个方向的下车站符合这个名称，请补充目的地或车头方向。', sources }
  const directionSubject = alighting[0] ?? (railHeadings.length === 1 ? railHeadings[0] : shops.length === 1 ? shops[0] : subject)
  const ranked = rankSections(directionSubject ? `去${directionSubject}` : '', outbound)
  const boarding = boardingDirections('候车点', ranked)
  if (asksCount && directionSubject && (!boarding?.direction || destinationName(boarding.direction.title) !== directionSubject))
    return tripReply('资料没有写明到这个目的地的站数，请核对线路图。', tripContext)
  if (!boarding)
    return tripReply('这条资料没有写明可唯一确认的上车地点，请打开原资料并向运营方核对。', tripContext)
  if (origin && !campusOrigin.test(origin) && !boarding.boarding.text.split('\n').some(s => s.includes(origin) && !warning.test(s)))
    return missingOrigin
  if (sharedStop) {
    const sameLocation = boarding.boarding.text.split('\n').find(s => /方向都在|同一.*候车/.test(s))
    if (pair && sameLocation) {
      const signs = ['商场', '高铁站'].map(destination => tripDirections(route, { ...tripContext, destination })[0]?.match(/选择“([^”]+方向)”/)?.[1])
      if (signs[0] && signs[1] && signs[0] !== signs[1])
        return tripReply(`${sameLocation}\n去商场乘${signs[0]}的车，去高铁站乘${signs[1]}的车。`, tripContext)
    }
    const direction = toTrain && railHeadings.length === 1 ? boarding.direction?.text : undefined
    const location = sameLocation && direction ? sameLocation : boarding.boarding.text
    return tripReply([sameLocation ? location : '原文没有确认两个方向是否在同一地点候车。', direction].filter(Boolean).join('\n'), tripContext)
  }
  const specificGate = /([一二三四五六七八九十\d]+号门|[东西南北]门(?!车站|站))/.exec(display ? q.replace(display, '') : q)?.[1]
  if (specificGate && !boarding.boarding.text.includes(specificGate))
    return tripReply('这份资料没有确认从你提到的校门出发该怎么走，请打开原文核对候车点。', tripContext)
  if (stops) {
    const via = /(?:经停|先经过|途经|经不经过)([^，,。？！?]+?)(?:[吗呢么，,。？！?]|$)/.exec(q)?.[1]
    const alternatives = via ? matchingRailHeadings(route, via) : []
    const other = alternatives.length === 1 ? boardingDirections('候车点', rankSections(`去${alternatives[0]}`, outbound))?.direction : undefined
    const sections = other === boarding.direction ? [other] : [boarding.direction, other]
    const directions = sections.map((section) => {
      const line = section?.text.split('\n').find(line => /选择.*方向/.test(line))
      return line && section ? `${section.title} · ${line}` : undefined
    })
    return tripReply([...directions, '原资料没有列出完整经停顺序，请核对线路图。'].filter(Boolean).join('\n'), tripContext)
  }
  // The destination in the heading may be a walk away from the named stop.
  const ride = alighting.length ? boarding.direction?.text.replace(/(下车)[，,。](?:再|然后)?(?:步行|走到|走路)[\s\S]*$/, '$1。') : boarding.direction?.text
  if (doorway || entrance) {
    const missing = '资料没有确认公交是否停在门口。'
    const next = ride && /下车.*(?:步行|走到|走路)/.test(ride) ? ride : '请在出发前核对下车站和步行路线。'
    return tripReply(`${missing}\n${next}`, tripContext)
  }
  if (walk) {
    return tripReply(ride && /步行/.test(ride) ? ride : '这份资料没有写明下车后的步行距离和时间，请核对地图。', tripContext)
  }
  if (display && subject && ride) {
    const alternatives = outbound.filter(s => s !== boarding.direction && /^(?:去|前往|开往)|方向/.test(s.title))
    const directionLabels = /选择[“"]([^”"]+?)方向/.exec(ride)?.[1]?.split(/[（()）]/)
    if (directionLabels?.includes(display) && !alternatives.some(s => s.text.includes(display)))
      return tripReply(`按原资料，车头方向相符。${ride}`, tripContext)
    if (!ride.includes(display) && alternatives.some(s => s.text.includes(display)))
      return tripReply(`这辆先别上。“${display}”是另一方向。${ride}`, tripContext)
  }
  if (compareTrip.test(q) && lastTrip?.returning && lastTrip.materialId === route.id && ride) {
    const prior = tripDirections(route, lastTrip)
    const signs = lineHours(route)
    const current = signs.find(row => ride.includes(row.name))
    const before = signs.find(row => prior.length === 1 && prior[0]!.includes(`往${row.name}方向`))
    if (current && before && current !== before)
      return tripReply(`与刚才来校的方向不同。${ride}`, tripContext)
  }
  if (!walking && (asksCount || ((line || followup) && rideDirection.test(q)))) {
    if (!ride)
      return tripReply('你准备去哪个目的地？我可以据此核对乘车方向和下车站。', tripContext)
    if (asksCount && !statedCount.test(ride))
      return tripReply('资料没有写明站数，请核对线路图。', tripContext)
    if (followup)
      return tripReply(ride, tripContext)
  }
  const cross = /对面|过马路/.test(q) && !/对面|过马路/.test(boarding.boarding.text)
    ? '原文没有说明是否需要过马路，请按下列实地标志辨认候车点。\n'
    : ''
  const excerpt = studentExcerpt(q, boarding.boarding.text, followup ? undefined : ride)
  const start = ((numberedDeparture && /发车|始发/.test(q)) || /起点|始发站/.test(q)) ? '\n这是原资料登记的候车点。是否为线路始发站，请向运营方核实。' : ''
  return tripReply(cross + excerpt + start, tripContext)
}
