import type { CampusMaterial } from '../../types/materials'
import type { SearchResult } from '../../types/search'
import type { CampusAnswer } from './answers'
import { asksBoardingPlace, boardingDirections, rankSections } from '../../../cloudfunctions/communityApi/lib/campus-sections.mjs'
import { normalizeSearchText } from '../../utils/campus-query'
import { affairTimeStatus } from '../../utils/student-affairs'
import { asksLiveArrival } from './evidence'

type Service = Extract<CampusMaterial, { kind: 'service' }>
type Reference = (item: CampusMaterial) => SearchResult | undefined
export interface TripContext { materialId: string, destination?: string, returning: boolean, unknownOrigin?: true }

const back = /返[校程]|回(?:学校|校区|校|程)|[坐搭乘]回[来去]|回来(?:[呢从要坐哪]|怎么)/
const boardingSide = /往[左右]|向[左右]|左[边侧手]|右[边侧手]|站牌|路牌|牌子|让字牌|(?:路|街)对面|过马路/
const rideDirection = /哪(?:个|一)?方向|什么方向|哪边的车|车头.*(?:什么|啥|哪边)|[坐搭乘数](?:过|到)?(?:几个?|多少)站|几站下|哪站下|哪一站下|在哪[里儿]?下/
const firstOrLastBus = /头一?班|第一班|首班|始班|末班|最后一班|最[早晚].{0,4}(?:发车|几[时点])/
const fareWords = /车费|票价|车票|多少钱|几块钱?|几元/
const headway = /班次间隔|发车间隔|(?:多久|多长时间|几分钟).{0,6}一[班趟辆]/
const payment = /支付|付款|付车费|微信|刷卡|扫码|投币|现金|乘车码/
const shortFare = /^(?:那么?|这[趟班]车)?(?:车票|车费|票价)?(?:[得是要收花钱呢呀啊吗？?。！!]|大概|多少|几块|几元)+$/
const campusDestination = /[去回到往](?:学校|校区|校园)(?=$|[，,。？?呀啊呢吗能咋要坐搭乘往哪该我]|怎么|在哪|方向|可以|[东西南北]门|宿舍|的?[a-z]?\d)/
const alternate = /另一个?方向|反方向/
const nearestStop = /最近的?(?:公交|巴士|乘车)?站|附近(?:有|的)?(?:哪个|哪一)?(?:公交站|站台)/
const mapStop = /(?:地图|导航|掌上公交).*(?:站名|[搜查填输])|(?:站牌|下车的?那?站).*全名|(?:站名|站点名称|公交站全名).*(?:怎么[写填搜]|叫什么|写什么|填什么)/
const unknownLocation = /我(?:现在)?站的(?:这个)?位置|我(?:现在|眼前|面前)的位置|从我这[里儿]|从眼前|从当前位置|不在学校|校外|不在校内/
const formerLocation = /旧址|停用|已撤|已失效|过期|历史(?:资料|安排|路线|站位|站点|站台|候车|版本)|[（(【]历史[）)】]/
const vehicleReference = /[这那]一?[辆班趟台](?:公交车?|巴士|车)?/gu
const priorVehicleReference = /(?:刚[才刚]?|之前)(?:说[过到]?|提[过到])的?(?=[这那]一?[辆班趟])/gu
const offCampusLocation = /(?:我(?:已经|现在|目前)?|人)(?:在校外|不在学校|不在校内)[^，,。？！?]*[，,]/
const priorStopReference = /(?:刚[才刚]|之前)(?:说[过到]?|提[过到])?的?(?:[这那][个块])?(?:站牌|路牌|站台|[候上]车点)/gu
const walkToStop = /[往朝向]哪(?:一?边|个方向)[^，,。？！?]{0,8}(?:等|候车|上车)/
const campusOrigin = /^(?:学校|本校|校园|校内|(?:学校|校园)?(?:校门|大门)(?:口|外)?)$/
const campusGate = /^(?:(?:学校|校园)?[东西南北]门|[一二三四五六七八九十\d]+号门)$/

// Elliptical replies can reuse one published journey. An explicit origin, unrelated
// place or a new route still has to match the current directory on its own.
export function tripFollowup(question: string) {
  const q = normalizeSearchText(question.normalize('NFKC')).replace(/[？?！!。]+$/u, '')
  if ((fareWords.test(q) && shortFare.test(q)) || (/^(?:[那要能隔]|这[趟班]车|公交车?|车费|可以|多久|几分钟)/.test(q) && headway.test(q)))
    return true
  if (/^(?:那[么我]?|还|要|可以|能不能|下车(?:以后|之后|了|后)?)*(?:用?(?:微信|支付宝|现金|扫?乘车码|扫码|刷卡|投币)+|坐多久|走(?:路|几分钟|多远)?|几站下车|回来从哪站上车?|下车的?那?站全名|换?另[一条]+路(?:公交|车)?|从宿舍.*到上车点)(?:支付|乘车|[去是啊了呢吗么呀]|什么)*$/u.test(q))
    return true
  if (/^(?:下了?车|下车后|然后|[那还要得再]|大概|步行|走路|走)+(?:多远|多久|几分钟|多长时间)[呢啊吗呀]*$/.test(q) || asksCatchAtGate(q))
    return true
  const topic = boardingSide.test(q) || walkToStop.test(q) || rideDirection.test(q) || back.test(q) || asksBoardingPlace(q) || firstOrLastBus.test(q) || alternate.test(q)
  if (!topic)
    return false
  const withoutTripWords = q.replace(/^(?:所以|于是|这么说|接着)[，,]?/, '')
    .replace(priorVehicleReference, '')
    .replace(vehicleReference, '')
    .replace(priorStopReference, '')
    .replace(/用(?=过马路)/gu, '')
    .replace(/如果|看到了|底下|牌子|应该|可以|站在|走到|以后|之后|出门|校门|返回学校|回学校|学校|[一二三四五六七八九十\d]+号门|[东南西北]门|这个|那个|站牌|路牌|让字牌|马路|对面|旁边|附近|这边|那边|等车?|候车|上车|下车|手边|还是|回校|返校|返程|回程|怎么|哪(?:[里儿个边站]|一[边站])|几站|方向|什么|车头|几个站|明早|明天|早上|头一班|头班|第一班|首班|始班|末班|最后一班|几点|地方|站点|另外|另一个|另一|反|回来/gu, '')
  return /^[那我也是要得就能还在从出了上下坐搭过去往朝向左右转边走到该的车呢呀吗啊吧么不对才写数，,]*$/u.test(withoutTripWords)
}

export function numberedLines(value: string) {
  const numbers = value.matchAll(/(?<![a-z\d])([a-z]?\d{1,5}[a-z]?)(?:路(?!线)|号线|线(?!路)|公交车?|巴士)|(?:公交车?|巴士)([a-z]?\d{1,5}[a-z]?)(?![a-z\d])/gi)
  return [...new Set(Array.from(numbers, match => (match[1] || match[2])!.toLowerCase()))]
}

function lineNumber(value: string) {
  return numberedLines(value)[0]
    || /(?:^|[，,搭坐乘等班趟上了]|[搭坐]上|公交车?|[找查]不?到|(?:前往|开往|[去到])[^，,。？！?]{2,18}的)([a-z]?\d{1,5}[a-z]?)(?=$|[，,。？！?去往从在到回能吗该用]|前往|开往|哪[里儿个]|还有|要到|要?隔|多久|首班|末班|已经|现在|要不要|可以|车费|票价|一趟|的?(?:学生|会停|会开|能到|可到|是按|[有往过停]|发车|直接|方向|上车|下车|站牌|候车)|怎么|几点|几时|什么时候)/i.exec(value)?.[1]
}

const departurePlace = /(?:[从由在]|经停)[^，,。？！?]{1,14}(?:发车|出发|始发|停靠)|(?:发车|始发|停靠)[^，,。？！?]{0,6}(?:在哪|哪里|哪儿|哪个站)/

export function matchesTransitLine(row: CampusMaterial | undefined, line: string) {
  if (row?.kind !== 'service' || row.content.category !== 'transport')
    return false
  return [row.content.name, ...(row.content.aliases ?? [])].some(name => lineNumber(normalizeSearchText(name.normalize('NFKC'))) === line)
}

// Stop before the clause asking where to board. Keep the complete place name so
// an unknown station with a familiar suffix cannot be silently substituted.
function destination(value: string) {
  const travel = /(?:前往|开往|去|要到|从学校到)([^，,。？！?]+)/u.exec(value)
    ?? /(?:^|我想|我要|坐车|乘车|搭车)到([^，,。？！?]+)/u.exec(value)
  if (!travel)
    return ''
  const clause = travel[1]!
  const atPriorStop = clause.replace(priorStopReference, '')
  if (atPriorStop !== clause && (!atPriorStop || tripFollowup(atPriorStop)))
    return ''
  // “去等这趟车” asks for the boarding point without introducing another place.
  const action = clause.replace(vehicleReference, '')
  if (/^(?:等(?:公交车?|巴士|车)?|[候乘搭坐上]车)[呀啊呢吧吗么]*$/.test(action))
    return ''
  const boardingNoun = /的?(?:公交车?|巴士|接驳车|校车|[乘上]车点|候车(?:点|地点|位置)|等车点|站牌)|的车|的话/
  const boardingRoute = /(?:的|[搭坐乘]坐?)[a-z]?\d{1,5}[a-z]?(?:路|号线|线)?(?=$|[去往从在用要得]|哪[里儿个])|的?[a-z]?\d{1,5}[a-z]?(?:路(?!线)|号线)/i
  const direction = /(?:[这那][一条]?个?)?方向(?=$|[在到从我要该得]|的?(?:[候乘上等]车|公交|巴士|站牌))/
  const stopQuestion = /的?(?:[是要该得]|应该|需要|我[站要该]?)?(?:[去到在从上]?(?:哪(?:[里儿边侧站块个]|一[个边侧站])|什么(?:地方|位置))|[去到在从上]哪(?=$|等|[乘上]车|候车))/
  const tripQuestion = /还得|还要|要不要|车牌|(?:应该|需要|[要该得])?(?:乘坐|[坐搭乘])(?:到|过)?(?:哪|几|多少)|能否|可以|是不是|[在从由][^，,。？！?]{1,14}(?:发车|出发|始发|停靠)|又?怎么|如何|(?:要|得|车费|票价)?(?:多少钱|几块钱?)/
  const end = Math.min(...[boardingNoun, boardingRoute, direction, stopQuestion, tripQuestion].map(term => term.exec(clause)?.index ?? clause.length))
  const name = clause.slice(0, end)
  // 校门的哪一侧候车 is about reaching a stop, not taking a bus to the school gate.
  if ((campusOrigin.test(name) || campusGate.test(name)) && /^的?哪一?[边侧][^，,。？！?]{0,6}(?:[候上]车|等车)/.test(clause.slice(end)))
    return ''
  return name.length > 1 ? name : ''
}

function boardingOrigin(question: string) {
  const from = /[从由](?!哪|什么)([^，,。？！?]{2,16}?)(?:发车|始发|出发|去往|前往|返校|[去回到坐搭乘]|的?(?:在?哪(?=[个儿里口等]|上车|候车)|在?什么(?:出口|站台|地方|位置)))/u.exec(question)?.[1]
  const at = /在(?!哪|什么)([^，,。？！?]{2,16}?)(?:的?(?:在?哪[里儿个边口站]|什么(?:地方|位置))[^，,。？！?]{0,6})?(?:能|可以?|应该?|要)?(?:上车|候车|等车)(?=$|[，,。？！?呀啊呢吗吧么]|对吗|好吗|可以吗)/u.exec(question)?.[1]
  return from ?? at ?? (campusDestination.test(question)
    ? /[在到出]([^，,。？！?]{1,15}?站)(?:出来|了|下车|出站|门外)?(?:[，,要坐想回去]|怎么)/.exec(question)?.[1]
    ?? /^([^，,。？！?]{1,15}站)(?:出来|出站|下车)/.exec(question)?.[1]
    : undefined)
}

function publishedDestinations(row: Service) {
  return (row.content.sections ?? []).flatMap((section) => {
    const title = normalizeSearchText(section.title.normalize('NFKC'))
    if (formerLocation.test(title))
      return []
    const label = /^(?:去|前往|开往)(.+)$/.exec(title)?.[1] ?? /^(.+)方向$/.exec(title)?.[1]
    return label ? [label.replace(/方向$/, '')] : []
  })
}

// Preserve the branch name when students omit the shop type or brackets.
function branchName(label: string) {
  return label.replace(/(?:超市|商场|购物中心)?\(([^()]+店)\)$/, '$1')
}

function matchesPlace(row: Service, place: string): boolean {
  return [row.content.name, ...(row.content.aliases ?? []), ...publishedDestinations(row)]
    .some((name) => {
      const term = normalizeSearchText(name.normalize('NFKC'))
      return term === place || branchName(term) === place
    })
}

function matchingRailHeadings(route: Service, place: string) {
  return publishedDestinations(route).filter((label) => {
    const rail = /^(.{2,})高铁站$/.exec(label)
    return rail && (place === '高铁站' || place === `${rail[1]}站`)
  })
}

function asksCatchAtGate(q: string) {
  return /^(?:所以|[那我在一二两三四五六七八九十\d点分半]|学校|校门|[东西南北]门|晚上|早上)+(?:一定|[还就]|肯定|能不能|能)*(?:上车|赶上|坐上)[吧吗啊呢？?。]*$/.test(q)
}

function busDisplay(question: string) {
  const label = /(?:亮的是|显示的是|车头显示|车头?写(?:的是|着)?|屏幕上写着|开往)[“「"]?([^”」"，,。？?]{2,16})/.exec(question)?.[1]
  return label?.split(/方向|的车|这[辆趟]|那[辆趟]/)[0]
}

export function busArrivalText(route: Service) {
  const lookup = route.content.sections?.find(s => /^(?:怎样查车|查车方式|实时到站查询)$/.test(s.title))
  return `当前资料没有实时车辆位置，无法确认还要等几分钟。${lookup?.text || '请查看运营方实时到站信息或现场站牌。'}`
}

// A fare or a route name does not establish additional conditions of carriage.
function rideCondition(q: string) {
  if (/半价|打折|优惠|几折|学生票|免费/.test(q))
    return '优惠政策'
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

function fareText(route: Service) {
  const sections = route.content.sections ?? []
  const price = sections.flatMap(({ title, text }) => {
    if (formerLocation.test(title))
      return []
    const excerpts = /^(?:车费|票价|乘车费用)$/.test(title) ? [text] : text.split(/\n|(?<=。)/).filter(part => /票价|车费|乘车费用/.test(part))
    return excerpts.filter(part => /元|块钱|免费|免票|不收费/.test(part))
  })
  return price.join('\n') || '这份线路资料没有写明票价，请向运营方核对。'
}

export function busScheduleAnswer(route: Service, question: string) {
  const sections = route.content.sections ?? []
  const timetables = sections.filter(s => /时刻|时段|班次|首末班|站牌参考/.test(s.title))
  if (!timetables.length) {
    const fallback = sections.find(s => /首班|始班|末班|班次|到站时刻/.test(s.text))
    if (fallback)
      timetables.push(fallback)
  }
  const timetable = timetables.map(s => s.text).join('\n')
  if (/到|候车|等车|等的地方|本站|校门/.test(question)) {
    // Require a stop time even when the operator never explicitly says it is
    // missing. A departure time and a warning elsewhere in the same paragraph
    // do not together establish an arrival.
    const atStop = /到站|抵达|到达|停靠|本站|\p{Script=Han}{1,12}站\s*的?(?:[首头末]班|首末班|时刻表)/u
    const stationTimes = timetables.filter(s => s.text.split(/[。；;，,\n]/u).some((clause) => {
      if (!/\d{1,2}[:：]\d{2}/.test(clause) || /截图|预计|无法|不能|并非|并不|未提供/.test(clause))
        return false
      const scope = `${s.title} ${clause}`.replace(/(?:始发|起点|终点)站/g, '')
      return atStop.test(scope) && (!/发车|始发|开往/.test(clause) || /抵达|到达|到站/.test(clause))
    }))
    if (stationTimes.length)
      return stationTimes.map(s => `【${s.title}】${s.text}`).join('\n')
    const lookup = sections.find(s => /^(?:怎样查车|查车方式|实时到站查询)$/.test(s.title))?.text
      || timetable.split(/[。\n]/u).find(line => /(?:请|可)(?:查|看|咨询|核对)/.test(line) && !/\d{1,2}[:：]\d{2}/.test(line))
    return `线路的始发和末班时刻不能用来确定这趟车几点到你的候车点。原资料未单独提供本站的到站时间。${lookup || '出发前请核对运营方的站点预报。'}`
  }
  return timetable || '这份资料没有提供可核对的班次或到站时刻，请查看运营方最新站牌。'
}

// Keep exceptions alongside their instructions. A simple stop description can
// show the actual boarding landmark first and leave the walk from campus to its detail page.
function studentExcerpt(question: string, boarding: string, direction?: string) {
  const lines = boarding.split('\n').map(s => s.trim()).filter(Boolean)
  const warning = /(?:站牌|路牌).*(?:不同|不要|并非|不是)/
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
  }
  return excerpts.join('\n')
}

export function boardingAnswer(question: string, published: readonly CampusMaterial[], reference: Reference, now: Date, previous?: CampusMaterial, previousQuestion = '', previousTrip?: TripContext): CampusAnswer | undefined {
  let q = normalizeSearchText(question.normalize('NFKC'))
  // Only names documented by a campus gate can stand in for the destination “学校”.
  if (/学院|大学/.test(q)) {
    for (const row of published) {
      if (row.kind !== 'service' || row.content.category !== 'transport')
        continue
      for (const alias of row.content.aliases ?? []) {
        const name = /^(.{2,12}(?:大学|学院))(?:[东西南北]门|校门)$/.exec(alias)?.[1]
        if (name && q.includes(name))
          q = q.replace(name, '学校')
      }
    }
  }
  q = q.replace(/^.*?不是问?到站[，,]?是?/, '').replace(/^.*?不去了[，,]?/, '')
  const lastRoute = previous?.kind === 'service' && previous.content.category === 'transport' ? previous : undefined
  const lastTrip = previousTrip?.materialId === lastRoute?.id ? previousTrip : undefined
  const display = busDisplay(q)
  const lookupName = mapStop.test(q)
  const uncertainOrigin = nearestStop.test(q) || (unknownLocation.test(q) && (boardingSide.test(q) || (!!lastRoute && /不在学校|不在校内/.test(q))))
  const needsOrigin = '我还不知道你在哪个位置。请告诉我旁边的店名、路名、校门或公交站名，也可以先在手机地图查看当前位置附近的公交站。'
  if (nearestStop.test(q) && !lastRoute)
    return { text: needsOrigin, sources: [] }
  const followup = !!lastRoute && (tripFollowup(q) || lookupName || uncertainOrigin || !!display || /^(?:如果|[那我想要换坐搭])*另(?:一条|一|条)路/.test(q))
  if (followup && /另(?:一条|一|条)路/.test(q) && !lineNumber(q))
    return { text: '你还想查哪条线路？请告诉我线路号或目的地。', sources: [] }
  const walkFrom = /从(?:我的?)?(宿舍|(?:快递)?驿站)(?=[去到走往]|如何|怎么)/.exec(q)?.[1]
  const sharedStop = /同一个?(?:地点|站|位置|地方)|一起(?:候车|上车|等车)/.test(q)
  const afterTransfer = /(?:到|抵达)([^，,。？！?]{1,12}站)[，,](?:到站|下车|出来)/.exec(q)?.[1]
  const origin = sharedStop ? undefined : walkFrom || afterTransfer || boardingOrigin(q)
  const fromCampus = !origin || !!walkFrom || campusOrigin.test(origin) || campusGate.test(origin)
  const explicitLines = numberedLines(q)
  const line = explicitLines[0] || lineNumber(q) || /(?:号门|[东西南北]门).{0,3}(?:有|等)([a-z]?\d{1,5}[a-z]?)(?=$|[吗呢呀？?。])/.exec(q)?.[1]
  if ((line || lastRoute) && offCampusLocation.test(q)
    && /在这[里儿边]|当前位置/.test(q) && /(?:[想能该]|可以|怎么)等|等车|候车|上车|坐车/.test(q)) {
    return { text: '当前公开资料没有能确认你所在位置的候车点。请核对附近的公交站名，或查运营方的实时站点。', sources: [] }
  }
  const otherMode = /打车|网约车|出租车|校巴|共享单车/.exec(q)?.[0]
  if (otherMode && /公交|站|校门|学校|校内|号门/.test(q) && !published.some(item => item.kind === 'service' && item.content.name.includes(otherMode)))
    return { text: `现有公交资料不能用来确认${otherMode}的路线和费用，请核对相应的出行服务。`, sources: [] }
  if (!line && /高铁票|赶高铁/.test(q) && /几点|来得及|赶得上/.test(q))
    return { text: '仅凭站牌时刻不能确定出发时间，请核对实时路程、等车和进站时间。', sources: [] }
  if (lastRoute && /下车.{0,6}(?:走到|走去|去)/.test(q))
    return { text: '公交站点资料不能确认下车后这段步行路线，请用地图核对下车站和目的地。', sources: [] }
  const numberedArrival = !!line && (asksLiveArrival(q) || /晚点|离我还有|能坐上|还能搭上|赶得上这班/.test(q))
  const numberedDeparture = explicitLines.length > 0 && departurePlace.test(q)
  const interval = headway.test(q) && (line || followup)
  const paying = payment.test(q) && (line || followup)
  const condition = (line || followup || (back.test(q) && /车站|高铁站/.test(q))) && rideCondition(q)
  const connection = !!line && /赶[得不上]|来得及|能赶|赶车/.test(q)
  const duration = (line || followup || /站.{0,8}到学校|从学校.{0,10}站/.test(q)) && /要\d+分钟|坐多久|(?:车程|走路|路上|坐车).{0,4}(?:多久|多长时间)/.test(q)
  const fare = fareWords.test(q) && (line || (lastRoute && shortFare.test(q)))
  const timeQuery = firstOrLastBus.test(q) || /时刻表|发车时间|点.{0,6}(?:还有|每天)|每天都有|到.{0,10}(?:几点|几时|什么时候|时间)|(?:几点|几时|什么时候)到/.test(q)
  const schedule = timeQuery && (line || followup || /方向|公交|站台/.test(q))
  const incoming = campusDestination.test(q) || back.test(q)
  const directStop = line && /(?:[坐乘搭]到|直达)(?!哪|几|多少)([^，,。？！?]{2,16}?)(?:[吗么呢?？。]|$)/.exec(q)?.[1]
  const walk = /下(?:车|了).{0,15}走|步行/.test(q)
  const walkingTo = walk && /(?:到|往)([^，,。？！?]{2,14}?)(?:还?得|还?要|[走步]|多远)/.exec(q)?.[1]
  const place = incoming || schedule || duration || paying || condition || (walkFrom && /到上车点|去[坐搭乘等]/.test(q)) ? '' : directStop || walkingTo || destination(q)
  const stops = /经停|先经过|途经|经不经过/.test(q)
  const correction = lastRoute && place && /^(?:那我?|我)?(?:改去|换成去)/.test(q)
  const journey = correction || ((place || line) && (walkFrom || rideDirection.test(q) || /怎么去|怎么[坐搭乘](?:公交|车)|坐几站|坐哪路|(?:[东西南北]门|号门).{0,4}[上有等]|车牌|站牌全名|哪块牌|牌子等|宿舍|左手|右手|起点|始发|换乘/.test(q) || display || uncertainOrigin || directStop || sharedStop || stops))
  const returnJourney = incoming && (!!line || !!origin || rideDirection.test(q) || /怎么[坐搭走]|在哪.*下|上车|下车|哪路|站台|车站|几号出口|高铁站/.test(q))
  const walking = walkToStop.test(q)
  const tripDetail = condition || (walk && (line || followup)) || numberedArrival || fare || schedule || interval || paying || connection || duration || lookupName
  const asksRoute = numberedDeparture || walking || asksBoardingPlace(q) || followup || journey || returnJourney || (origin && /上车|候车|等车/.test(q)) || /[坐搭]车出门/.test(q)
  if (!tripDetail && (!asksRoute || /多久|几分钟|车费|票价|收费/.test(q)))
    return
  if (explicitLines.length > 1)
    return { text: '你想先核对哪条线路？请告诉我准备乘坐的线路号。', sources: [] }
  const services = published.filter((row): row is Service => row.kind === 'service' && row.content.category === 'transport')
  const scoped = /校区/u.test(q)
  const scopedServices = scoped ? services.filter(row => q.includes(row.applicableTo.replace(/^学校/, ''))) : services
  const exactPlaceKnown = place && place !== '高铁站' && scopedServices.some(row => matchesPlace(row, place))
  let candidates = scopedServices.filter(row => (!line || matchesTransitLine(row, line))
    && (!place || matchesPlace(row, place) || (!exactPlaceKnown && matchingRailHeadings(row, place).length > 0)))
  if (numberedArrival) {
    const sources = candidates.flatMap(item => reference(item) ?? []).slice(0, 4)
    if (!sources.length)
      return { text: '当前资料没有收录这条线路的到站查询说明，请核对线路号或查看运营方的到站预报。', sources }
    if (sources.length > 1)
      return { text: '有多份这条线路的乘车资料，请选一份或补充校区。', sources }
    const route = candidates.find(row => row.id === sources[0]!.sourceId)!
    return { text: busArrivalText(route), sources, tripContext: lastTrip?.materialId === route.id ? lastTrip : undefined }
  }
  if (!line && !place) {
    const named = candidates.filter(row => [row.content.name, ...(row.content.aliases ?? [])].some((name) => {
      const term = normalizeSearchText(name)
      return term.length > 1 && !/^(?:校园)?(?:公交车?|巴士|接驳车|校车|班车)$/.test(term) && q.includes(term)
    }))
    // A subjectless turn can inherit only a still-published record. A new question
    // without a destination or route needs a clarification even in a tiny directory.
    const continuesTrip = /^(?:请问|那么?|我们?|应该|到底|可以|[要是从在到上该呀啊呢吗吧？?。！!]|哪个站|哪一站|哪[儿里边]?|等车?|公交车?|候车|乘车|上车)+$/u.test(q)
    candidates = named.length ? named : candidates.filter(row => row.id === lastRoute?.id && (continuesTrip || followup))
    if (!candidates.length)
      return { text: '你要去哪儿，或打算坐哪条线路？我可以按目的地或线路帮你找候车点。', sources: [] }
  }
  const notices = fromCampus
    ? published.filter((row) => {
        if (row.kind !== 'affair' || row.content.verificationStatus !== 'verified' || !['open', 'long-term'].includes(affairTimeStatus(row.content, now)))
          return false
        const subject = normalizeSearchText([row.content.title, ...(row.content.aliases ?? [])].join(' ').normalize('NFKC'))
        if (!/候车|乘车点|上车点|上车地点/.test([subject, row.content.originalText, row.content.summary].join(' ')))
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
  if (!route || !sources.length)
    return { text: '当前公开资料没有能确认这条线路和目的地的候车点，请核对线路或补充目的地。', sources: [] }
  if (route.content.dataStatus === 'pending')
    return { text: '这条线路的资料还待核实，请查看原资料并向运营方确认候车点。', sources }
  const knownOrigin = origin && (matchesPlace(route, origin) || matchingRailHeadings(route, origin).length === 1)
  // A return trip may have no outbound destination. Do not parse “去学校” a second time.
  const priorPlace = lastTrip ? lastTrip.destination : destination(previousQuestion)
  const continuing = !line && followup && lastRoute?.id === route.id
  const subject = place || (knownOrigin && !fromCampus ? origin : '') || (continuing ? priorPlace : '')
  if (!place && subject && !matchesPlace(route, subject) && !matchingRailHeadings(route, subject).length)
    return { text: '这条线路的现行资料没有确认之前提到的目的地，请再告诉我你要去哪一站。', sources }
  const outbound = (route.content.sections ?? []).filter(section => !back.test(section.title) && !formerLocation.test(section.title))
  const previousContext = lastTrip?.materialId === route.id ? lastTrip : { materialId: route.id, returning: incoming }
  if (followup && asksCatchAtGate(q))
    return { text: busArrivalText(route), sources, tripContext: previousContext }
  if (condition) {
    const detail = outbound.find(s => s.title.includes(condition))
    return { text: detail?.text || `这份线路资料没有写明${condition}，请向运营方确认。`, sources, tripContext: previousContext }
  }
  if (paying) {
    const methods = outbound.find(s => /支付方式|乘车支付|付款方式/.test(s.title) || (/票价|车费/.test(s.title) && payment.test(s.text)))
    return { text: methods?.text || '当前线路资料没有写明支付方式，请向运营方或司机核对。', sources, tripContext: previousContext }
  }
  if (duration)
    return { text: '这份线路资料不能确定这段路的实际时长，请按出发点、目的地和出行时间核对地图。', sources, tripContext: previousContext }
  if (interval || connection) {
    const stated = outbound.find(s => /发车间隔|班次间隔/.test(s.title))
    const reason = interval ? '这份资料没有单独给出本站的发车间隔。' : '仅凭线路时刻无法判断能否赶上换乘，请预留等车和换乘时间。'
    const lookup = outbound.find(s => /^(?:怎样查车|查车方式|实时到站查询)$/.test(s.title))
    return { text: (interval && stated?.text) || reason + (lookup?.text || '请核对运营方的实时到站信息。'), sources, tripContext: previousContext }
  }
  if (fare)
    return { text: fareText(route), sources, tripContext: previousContext }
  const returning = incoming || (!!knownOrigin && !fromCampus && !place) || (!place && continuing && !!lastTrip?.returning)
  const tripContext: TripContext = { materialId: route.id, destination: subject || undefined, returning }
  if ((!lookupName && uncertainOrigin) || (followup && lastTrip?.unknownOrigin && boardingSide.test(q) && !/号门|校门|[东西南北]门/.test(q)))
    return { text: needsOrigin, sources, tripContext: { ...tripContext, unknownOrigin: true } }
  if (lookupName && !returning) {
    const lookup = route.content.sections?.find(s => /^(?:怎样查车|查车方式|实时到站查询)$/.test(s.title))
    return { text: lookup?.text || '原资料没有写明地图采用的站点全名，请核对现场站牌。', sources, tripContext }
  }
  if (schedule || firstOrLastBus.test(q) || (numberedDeparture && /几点|什么时候|几时|何时/.test(q))) {
    return { text: busScheduleAnswer(route, q), sources, tripContext }
  }
  if (alternate.test(q))
    return { text: '你是想从目的地返校，还是从学校出发去另一个地方？请告诉我出发地和目的地。', sources, tripContext }
  if (origin && !fromCampus && !knownOrigin)
    return { text: '这份线路资料没有确认从你说的出发地可以在哪里上车，请核对原资料或补充站点。', sources }
  if (returning) {
    // A return instruction can identify the alighting stop without identifying a platform at the origin.
    const guidance = (route.content.sections ?? []).filter(s => back.test(s.title) && !formerLocation.test(s.title))
    const needsStop = !/下车/.test(q) && (asksBoardingPlace(q) || /哪站上|出口|站台|候车|上车点|往左|往右/.test(q))
    const start = (knownOrigin && origin) || subject
    const stations = start ? [start, ...matchingRailHeadings(route, start)] : []
    const evidence = guidance.length === 1 ? guidance[0]!.text : ''
    // A shared return stop is not evidence that all origins use the same direction.
    const remarks = evidence.split(/(?<=[。\n])/).filter((sentence) => {
      const from = /从([^，。]{1,16}?)出发/.exec(sentence)?.[1]
      return !from || !stations.length || stations.includes(from)
    }).join('')
    const missingDirection = remarks !== evidence && !/方向/.test(remarks) ? '原资料没有写明从该地点返校的乘车方向，请向司机核实。' : ''
    const hasStop = /(?:在|到)[^。，\n]{1,24}(?:站台|[口处旁边]|附近|候车区)(?:等车|上车|候车|乘车)/.test(remarks)
    const missing = needsStop && !hasStop ? '这份资料没有写明返程具体从哪个出口或站台上车，请向车站现场核对。' : ''
    const missingStops = /几个?站|多少站/.test(q) && !/[一二三四五六七八九十\d]+站/.test(remarks) ? '原资料没有写明返程站数，请核对实时线路图。' : ''
    return { text: [missing, missingDirection, missingStops, remarks].filter(Boolean).join('\n') || '这份资料没有写明返校的路线，请向车站核对。', sources, tripContext }
  }
  const railHeadings = subject ? matchingRailHeadings(route, subject) : []
  const shops = subject === '商场' ? publishedDestinations(route).filter(label => /商场|超市|购物中心/.test(label)) : []
  const directionSubject = railHeadings.length === 1 ? railHeadings[0] : shops.length === 1 ? shops[0] : subject
  const ranked = rankSections(directionSubject ? `去${directionSubject}` : '', outbound)
  const boarding = boardingDirections('候车点', ranked)
  if (!boarding)
    return { text: '这条资料没有写明可唯一确认的上车地点，请打开原资料并向运营方核对。', sources, tripContext }
  if (origin && !campusOrigin.test(origin) && !boarding.boarding.text.includes(origin))
    return { text: '这份线路资料没有确认从你说的出发地可以在哪里上车，请核对原资料或补充站点。', sources }
  if (sharedStop)
    return { text: boarding.boarding.text, sources, tripContext }
  const specificGate = /([一二三四五六七八九十\d]+号门|[东西南北]门(?!车站|站))/.exec(q)?.[1]
  if (specificGate && !boarding.boarding.text.includes(specificGate))
    return { text: '这份资料没有确认从你提到的校门出发该怎么走，请打开原文核对候车点。', sources, tripContext }
  if (stops)
    return { text: '原资料没有列出完整经停顺序，请核对线路图。', sources, tripContext }
  if (walk) {
    const detail = boarding.direction?.text
    return { text: detail && /步行/.test(detail) ? detail : '这份资料没有写明下车后的步行距离和时间，请核对地图。', sources, tripContext }
  }
  if (display && subject && boarding.direction) {
    const alternatives = outbound.filter(s => s !== boarding.direction && /^(?:去|前往|开往)|方向/.test(s.title))
    if (!boarding.direction.text.includes(display) && alternatives.some(s => s.text.includes(display)))
      return { text: `这辆先别上。“${display}”是另一方向。${boarding.direction.text}`, sources, tripContext }
  }
  if (!walking && rideDirection.test(q) && !boarding.direction && (line || followup))
    return { text: '你准备去哪个目的地？我可以据此核对乘车方向和下车站。', sources, tripContext }
  if (!walking && followup && rideDirection.test(q) && boarding.direction)
    return { text: boarding.direction.text, sources, tripContext }
  const cross = /对面|过马路/.test(q) && !/对面|过马路/.test(boarding.boarding.text)
    ? '原文没有说明是否需要过马路，请按下列实地标志辨认候车点。\n'
    : ''
  const excerpt = studentExcerpt(q, boarding.boarding.text, followup ? undefined : boarding.direction?.text)
  const start = ((numberedDeparture && /发车|始发/.test(q)) || /起点|始发站/.test(q)) ? '\n这是原资料登记的候车点。是否为线路始发站，请向运营方核实。' : ''
  return { text: cross + excerpt + start, sources, tripContext }
}
