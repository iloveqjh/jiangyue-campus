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

const back = /返[校程]|回(?:学校|校区|校|程)|[坐搭乘]回[来去]/
const boardingSide = /往[左右]|向[左右]|左[边侧手]|右[边侧手]|站牌|路牌|牌子|让字牌|(?:路|街)对面|过马路/
const rideDirection = /哪(?:个|一)?方向|什么方向|哪边的车|车头.*(?:什么|啥)|坐几站|哪站下|哪一站下|在哪[里儿]?下/
const firstOrLastBus = /头一?班|第一班|首班|始班|末班|最后一班/
const alternate = /另一个?方向|反方向/
const nearestStop = /最近的?(?:公交|巴士|乘车)?站|附近(?:有|的)?(?:哪个|哪一)?(?:公交站|站台)/
const mapStop = /(?:地图|导航|掌上公交).*(?:站名|[搜查填输])|(?:站名|站点名称|公交站全名).*(?:怎么[写填搜]|叫什么|写什么|填什么)/
const unknownLocation = /我(?:现在)?站的(?:这个)?位置|我(?:现在|眼前|面前)的位置|从我这[里儿]|从眼前|从当前位置|不在学校|校外|不在校内/
const formerLocation = /旧址|停用|已撤|已失效|过期|历史(?:资料|安排|路线|站位|站点|站台|候车|版本)|[（(【]历史[）)】]/
const vehicleReference = /[这那]一?[辆班趟](?:公交车?|巴士|车)?/gu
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
  const topic = boardingSide.test(q) || walkToStop.test(q) || rideDirection.test(q) || back.test(q) || asksBoardingPlace(q) || firstOrLastBus.test(q) || alternate.test(q)
  if (!topic)
    return false
  const withoutTripWords = q.replace(/^(?:所以|于是|这么说|接着)[，,]?/, '')
    .replace(priorVehicleReference, '')
    .replace(vehicleReference, '')
    .replace(priorStopReference, '')
    .replace(/用(?=过马路)/gu, '')
    .replace(/应该|可以|站在|走到|以后|之后|出门|校门|回学校|学校|[一二三四五六七八九十\d]+号门|[东南西北]门|这个|那个|站牌|路牌|让字牌|马路|对面|旁边|附近|这边|那边|等车?|候车|上车|下车|手边|还是|回校|返校|返程|回程|怎么|哪(?:[里儿个边站]|一[边站])|几站|方向|什么|车头|明早|明天|早上|头一班|头班|第一班|首班|始班|末班|最后一班|几点|地方|站点|另外|另一个|另一|反/gu, '')
  return /^[那我也是要得就能还在从出了上下坐搭过去往朝向左右转边走到该的车呢呀吗啊吧么不对才写，,]*$/u.test(withoutTripWords)
}

export function numberedLines(value: string) {
  const numbers = value.matchAll(/(?<![a-z\d])([a-z]?\d{1,5}[a-z]?)(?:路(?!线)|号线|线(?!路)|公交车?|巴士)|(?:公交车?|巴士)([a-z]?\d{1,5}[a-z]?)(?![a-z\d])/gi)
  return [...new Set(Array.from(numbers, match => (match[1] || match[2])!.toLowerCase()))]
}

function lineNumber(value: string) {
  return numberedLines(value)[0]
    || /(?:^|[，,搭坐乘等]|公交车?|[找查]不?到|(?:前往|开往|[去到])[^，,。？！?]{2,18}的)([a-z]?\d{1,5}[a-z]?)(?=$|[，,。？！?去往从在]|前往|开往|哪[里儿个]|还有|要到|的?(?:站牌|候车|上车))/i.exec(value)?.[1]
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
  const boardingRoute = /(?:的|[搭坐乘]坐?)[a-z]?\d{1,5}[a-z]?(?:路|号线|线)?(?=$|[去往从在]|哪[里儿个])|的?[a-z]?\d{1,5}[a-z]?(?:路(?!线)|号线)/i
  const direction = /(?:[这那][一条]?个?)?方向(?=$|[在到从我要该得]|的?(?:[候乘上等]车|公交|巴士|站牌))/
  const stopQuestion = /的?(?:[是要该得]|应该|需要|我[站要该]?)?(?:[去到在从上]?(?:哪(?:[里儿边侧站块个]|一[个边侧站])|什么(?:地方|位置))|[去到在从上]哪(?=$|等|[乘上]车|候车))/
  const tripQuestion = /[在从由][^，,。？！?]{1,14}(?:发车|出发|始发|停靠)|又?怎么|如何|坐几站/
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
  return from ?? at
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

function matchesPlace(row: Service, place: string): boolean {
  return [row.content.name, ...(row.content.aliases ?? []), ...publishedDestinations(row)]
    .some(name => normalizeSearchText(name.normalize('NFKC')) === place)
}

function matchingRailHeadings(route: Service, place: string) {
  return publishedDestinations(route).filter((label) => {
    const rail = /^(.{2,})高铁站$/.exec(label)
    return rail && (place === '高铁站' || place === `${rail[1]}站`)
  })
}

function busDisplay(question: string) {
  const label = /(?:亮的是|显示的是|车头显示|车头写的是|车头写着|屏幕上写着|开往)[“「"]?([^”」"，,。？?]{2,16})/.exec(question)?.[1]
  return label?.split(/方向|的车|这[辆趟]|那[辆趟]/)[0]
}

export function busArrivalText(route: Service) {
  const lookup = route.content.sections?.find(s => /^(?:怎样查车|查车方式|实时到站查询)$/.test(s.title))
  return `当前资料没有实时车辆位置，无法确认还要等几分钟。${lookup?.text || '请查看运营方实时到站信息或现场站牌。'}`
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
  const stop = stops.length === 1 && !lines.some(s => conditional.test(s)) ? stops[0]! : boarding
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
  const q = normalizeSearchText(question.normalize('NFKC'))
  const lastRoute = previous?.kind === 'service' && previous.content.category === 'transport' ? previous : undefined
  const lastTrip = previousTrip?.materialId === lastRoute?.id ? previousTrip : undefined
  const display = busDisplay(q)
  const lookupName = mapStop.test(q)
  const uncertainOrigin = nearestStop.test(q) || (unknownLocation.test(q) && boardingSide.test(q))
  const needsOrigin = '我还不知道你在哪个位置。请告诉我旁边的店名、路名、校门或公交站名，也可以先在手机地图查看当前位置附近的公交站。'
  if (nearestStop.test(q) && !lastRoute)
    return { text: needsOrigin, sources: [] }
  const followup = !!lastRoute && (tripFollowup(q) || lookupName || uncertainOrigin)
  const origin = boardingOrigin(q)
  const fromCampus = !origin || campusOrigin.test(origin) || campusGate.test(origin)
  const explicitLines = numberedLines(q)
  const line = explicitLines[0] || lineNumber(q)
  if ((line || lastRoute) && offCampusLocation.test(q)
    && /在这[里儿边]|当前位置/.test(q) && /(?:[想能该]|可以|怎么)等|等车|候车|上车|坐车/.test(q)) {
    return { text: '当前公开资料没有能确认你所在位置的候车点。请核对附近的公交站名，或查运营方的实时站点。', sources: [] }
  }
  const numberedArrival = !!line && asksLiveArrival(q)
  const numberedDeparture = explicitLines.length > 0 && departurePlace.test(q)
  const place = destination(q)
  const journey = (place || line) && (/怎么坐(?:公交|车)|坐几站|坐哪路|哪块牌|牌子等/.test(q) || display || uncertainOrigin)
  const returnJourney = back.test(q) && /怎么坐|怎么走|在哪.*下|上车/.test(q)
  const walking = walkToStop.test(q)
  if (!numberedArrival && (!(numberedDeparture || walking || asksBoardingPlace(q) || followup || journey || returnJourney || (origin && /上车|候车|等车/.test(q))) || /多久|几分钟|车费|票价|收费/.test(q)))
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
  const subject = place || (lastRoute?.id === route.id ? lastTrip?.destination || destination(previousQuestion) : '')
  if (!place && subject && !matchesPlace(route, subject) && !matchingRailHeadings(route, subject).length)
    return { text: '这条线路的现行资料没有确认之前提到的目的地，请再告诉我你要去哪一站。', sources }
  const outbound = (route.content.sections ?? []).filter(section => !back.test(section.title) && !formerLocation.test(section.title))
  const returning = back.test(q) || (!!knownOrigin && !fromCampus && !place) || (!place && lastRoute?.id === route.id && !!lastTrip?.returning)
  const tripContext: TripContext = { materialId: route.id, destination: subject || undefined, returning }
  if (uncertainOrigin || (followup && lastTrip?.unknownOrigin && boardingSide.test(q) && !/号门|校门|[东西南北]门/.test(q)))
    return { text: needsOrigin, sources, tripContext: { ...tripContext, unknownOrigin: true } }
  if (lookupName && !returning) {
    const lookup = route.content.sections?.find(s => /^(?:怎样查车|查车方式|实时到站查询)$/.test(s.title))
    return { text: lookup?.text || '原资料没有写明地图采用的站点全名，请核对现场站牌。', sources, tripContext }
  }
  if (firstOrLastBus.test(q) || (numberedDeparture && /几点|什么时候|几时|何时/.test(q))) {
    return { text: busScheduleAnswer(route, q), sources, tripContext }
  }
  if (alternate.test(q))
    return { text: '你是想从目的地返校，还是从学校出发去另一个地方？请告诉我出发地和目的地。', sources, tripContext }
  if (origin && !fromCampus && !knownOrigin)
    return { text: '这份线路资料没有确认从你说的出发地可以在哪里上车，请核对原资料或补充站点。', sources }
  if (returning) {
    // A return instruction can identify the alighting stop without identifying a platform at the origin.
    const guidance = (route.content.sections ?? []).filter(s => back.test(s.title) && !formerLocation.test(s.title))
    const needsStop = lookupName || asksBoardingPlace(q) || /出口|站台|候车|上车点|往左|往右/.test(q)
    const evidence = guidance.length === 1 ? guidance[0]!.text : ''
    const hasStop = /(?:在|到)[^。，\n]{1,24}(?:站台|[口处旁边]|附近|候车区)(?:等车|上车|候车|乘车)/.test(evidence)
    const missing = needsStop && !hasStop ? '这份资料没有写明返程具体从哪个出口或站台上车，请向车站现场核对。' : ''
    return { text: [missing, evidence].filter(Boolean).join('\n') || '这份资料没有写明返校的路线，请向车站核对。', sources, tripContext }
  }
  const railHeadings = subject ? matchingRailHeadings(route, subject) : []
  const directionSubject = railHeadings.length === 1 ? railHeadings[0] : subject
  const ranked = rankSections(directionSubject ? `去${directionSubject}` : '', outbound)
  const boarding = boardingDirections('候车点', ranked)
  if (!boarding)
    return { text: '这条资料没有写明可唯一确认的上车地点，请打开原资料并向运营方核对。', sources, tripContext }
  if (origin && !campusOrigin.test(origin) && !boarding.boarding.text.includes(origin))
    return { text: '这份线路资料没有确认从你说的出发地可以在哪里上车，请核对原资料或补充站点。', sources }
  const specificGate = /([一二三四五六七八九十\d]+号门)/.exec(q)?.[1]
  if (specificGate && !boarding.boarding.text.includes(specificGate))
    return { text: '这份资料没有确认从你提到的校门出发该怎么走，请打开原文核对候车点。', sources, tripContext }
  if (display && subject && boarding.direction) {
    const alternatives = outbound.filter(s => s !== boarding.direction && /^(?:去|前往|开往)|方向/.test(s.title))
    if (!boarding.direction.text.includes(display) && alternatives.some(s => s.text.includes(display)))
      return { text: `这辆先别上。“${display}”是另一方向。${boarding.direction.text}`, sources, tripContext }
  }
  if (!walking && rideDirection.test(q) && !boarding.direction && followup)
    return { text: '你准备去哪个目的地？我可以据此核对乘车方向和下车站。', sources, tripContext }
  if (!walking && followup && rideDirection.test(q) && boarding.direction)
    return { text: boarding.direction.text, sources, tripContext }
  const cross = /对面|过马路/.test(q) && !/对面|过马路/.test(boarding.boarding.text)
    ? '原文没有说明是否需要过马路，请按下列实地标志辨认候车点。\n'
    : ''
  const excerpt = studentExcerpt(q, boarding.boarding.text, followup ? undefined : boarding.direction?.text)
  const start = numberedDeparture && /发车|始发/.test(q) ? '\n这是原资料登记的候车点。是否为线路始发站，请向运营方核实。' : ''
  return { text: cross + excerpt + start, sources, tripContext }
}
