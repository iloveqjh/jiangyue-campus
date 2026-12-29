import type { CampusService, ServiceWeekday } from '../../types/services'

// Only a complete, supported schedule can be used for arithmetic. Everything
// else (exceptions, overnight ranges, free prose) stays in the original text.
interface Slot {
  label: string
  start: number
  end: number
  approximate?: boolean
  latestStart?: number
  earliestEnd?: number
}

function minutes(clock: string) {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))
}

function time(value: number) {
  return [Math.floor(value / 60), value % 60].map(n => String(n).padStart(2, '0')).join(':')
}

function duration(value: number) {
  return (value >= 60 ? `${Math.floor(value / 60)}小时` : '') + (value % 60 || !value ? `${value % 60}分钟` : '')
}

const stamp = '((?:[01]\\d|2[0-3]):[0-5]\\d)'
const range = `${stamp}[–-]${stamp}`
const plain = new RegExp(`^(开放时间|营业时间|每天|每日|上午|下午|早班|晚班|[早午晚]餐|工作日|节假日)?(约)?${range}$`)
const mealWindow = new RegExp(`^([早午晚]餐)约${range}开始,主要供应至约${range}$`)
const variableClose = new RegExp(`^约${stamp}开始营业\\n晚上约${range}关门$`)

function scheduleText(text: string) {
  return text.normalize('NFKC').trim().replace(/[ \t\r]/g, '')
}

function parseLine(line: string): Slot | undefined {
  const single = plain.exec(line)
  if (single)
    return { label: single[1] || '', approximate: !!single[2], start: minutes(single[3]!), end: minutes(single[4]!) }
  const meal = mealWindow.exec(line)
  if (meal)
    return { label: meal[1]!, approximate: true, start: minutes(meal[2]!), latestStart: minutes(meal[3]!), earliestEnd: minutes(meal[4]!), end: minutes(meal[5]!) }
}

function scheduleSlots(service: CampusService, q: string): (Slot | undefined)[] | undefined {
  const { openingText, openingHours, notes } = service
  if (notes && /暂停|调整|停[止休办业]|除外|例外|临时|闭馆|不开放|不营业|歇业|休息|另行|工作日|周[一二三四五六日末]|假期|节假日|\d[:：点时]/.test(notes))
    return
  if (openingHours?.length) {
    if (openingText)
      return
    const weekdays = [...q.matchAll(/(?:周|星期|礼拜)([一二三四五六日天])/g)]
    if (weekdays.length > 1)
      return
    const weekday = weekdays[0]?.[1]
    if (!weekday && (openingHours.length !== 1 || new Set(openingHours[0]!.weekdays).size !== 7))
      return
    const day = weekday && ('一二三四五六日'.indexOf(weekday.replace('天', '日')) + 1) as ServiceWeekday
    return openingHours.filter(rule => !day || rule.weekdays.includes(day))
      .flatMap(rule => rule.periods.map(slot => parseLine(`${slot.start}–${slot.end}`)))
  }
  if (!openingText)
    return
  const text = scheduleText(openingText)
  const shop = variableClose.exec(text)
  if (shop)
    return [{ label: '', approximate: true, start: minutes(shop[1]!), earliestEnd: minutes(shop[2]!), end: minutes(shop[3]!) }]
  return text.split('\n').map(parseLine)
}

function numeral(value: string) {
  if (/^\d+$/.test(value))
    return Number(value)
  const digits = value.replace(/[零〇一二两三四五六七八九]/g, n => String('零一二三四五六七八九'.indexOf(n.replace('两', '二').replace('〇', '零'))))
  const tens = /^(\d?)十(\d?)$/.exec(digits)
  return tens ? Number(tens[1] || 1) * 10 + Number(tens[2]) : Number(digits)
}

const clockPattern = /(?<![\d:])(\d{1,2}):(\d{2})(?!\d)|([\d零〇一二两三四五六七八九十]+)点(?:过?(一刻|三刻|半|[\d零〇一二两三四五六七八九十]+分?))?/g

function arrival(question: string, meal?: string) {
  // 周二十点 means Tuesday at ten. Do not consume the weekday as a tens digit.
  const text = question.replace(/(?:周|星期|礼拜)[一二三四五六日天]/g, ',')
  // A quoted opening or closing time isn't a second arrival. Leave ranges and alternatives intact.
  const quoted = /^[^,#]*#就?(?:营业|开门|关门|收)[^,#]*,(?!还是|或)[^,#]*#(?:才?[到散去]|过去|还有?开|能[进吃去]|来得及|赶得上|下课)[^#]*$/.test(text.replace(clockPattern, '#'))
  const q = quoted ? text.slice(text.indexOf(',') + 1) : text
  const clocks = [...q.matchAll(clockPattern)]
  const clock = clocks[0]
  if (!clock || (clocks.length > 1 && !(clocks.length === 2 && /从[^，,。]{1,16}到.{1,30}等/.test(q))))
    return
  const prefix = q.slice(0, clock.index)
  if (/(?:不是|不到|差|提前|不想|不在)[^,。]{0,4}$/.test(prefix) || (clock[0] === '一点' && /[早晚慢快长短多小少远近]$/.test(prefix)))
    return
  const part = clock[4] || ''
  const minute = clock[2] ? Number(clock[2]) : part === '半' ? 30 : part === '一刻' ? 15 : part === '三刻' ? 45 : numeral(part.replace('分', ''))
  const raw = clock[1] || clock[3]!
  let hour = numeral(raw)
  if (!(hour >= 0 && hour < 24 && minute >= 0 && minute < 60))
    return
  const when = prefix.match(/凌晨|早[上晨]?|上午|中午|下午|傍晚|晚上?|夜里/g)?.at(-1) ?? meal
  if (hour === 12 && when && /晚|夜/.test(when))
    return
  const ambiguous = !when && !clock[1] && hour > 0 && hour < 12 && !raw.startsWith('0')
  if (hour < 12 && (when ? /晚|夜|下午/.test(when) || (/中午|午餐/.test(when) && hour < 6) : ambiguous && hour < 6))
    hour += 12
  if (hour === 12 && when === '凌晨')
    hour = 0
  return { at: hour * 60 + minute, ambiguous }
}

export function followupClock(q: string) {
  const clock = !/[周假后等]|星期|礼拜|小时|分钟/.test(q) && arrival(scheduleText(q))
  return clock && !clock.ambiguous ? time(clock.at) : ''
}

function serviceMeal(q: string) {
  const meals = [...q.matchAll(/([早午晚])[餐饭]|(早上|中午|晚上)[这那一]?[顿餐]/g)]
  if (meals.length === 1)
    return `${meals[0]![1] || meals[0]![2]!.replace('中', '')[0]}餐`
  if (!meals.length && /[饭餐]/.test(q))
    return /中午/.test(q) ? '午餐' : /晚上/.test(q) ? '晚餐' : /早上/.test(q) ? '早餐' : undefined
}

// Do not inherit a provider when the student names another one before or after the clock.
function afterClock(q: string) {
  return /^(?:请问,?)?(?:那我?|我)?(?:[今明][天早晚])?(?:凌晨|早上|上午|中午|下午|晚上)?#(?:左右)?(.+)$/.exec(q.replace(clockPattern, '#'))?.[1]
}

export function campusPickupTime(q: string) {
  return /^[去到在]?(?:学校|校内|校园)[取拿领](?:件|快递|包裹),?(?:会不会|会|是不是|还)?(?:正好|刚好)?(?:扑空|开门|营业|来得及|(?:到开门还?)?[得要]?等(?:多久|多少分钟|几分钟))?[吗呢?。!]*$/.test(afterClock(q) ?? '')
    || /^(?:[^校站店馆楼区,]{0,15}顺[路便带])?去?[取拿领](?:件|个?(?:包裹|快递)),?(?:[今明][早晚天])?(?:早上|上午|下午|晚上)?#(?:还|能|还能)?(?:赶得上|来得及|能取|能拿|开着)[吗呢?。!]*$/.test(q.replace(clockPattern, '#'))
}

export function pickupPeriod(q: string, subject: string, choice = '') {
  const part = /早上|上午|下午|晚上|[今明][早晚]/g
  const latest = part.test(choice) ? choice : subject
  const parts = latest.match(part)
  return parts?.length === 1 && !/不是|不问/.test(latest) && arrival(q)?.ambiguous && !/[今明][天早晚]/.test(q) ? parts[0]! : ''
}

// A short arrival question may reuse the meal, never a time or a conclusion.
export function mealFollowup(q: string, prior = '') {
  const plain = q.replace(/^(?:[记说]错了[,，]?|改问)是?/, '')
  if (!/^(?:[冲赶]?过去|去|到那[儿里]?|下课)?[,，]?(?:[就还在]|一定|肯定){0,4}(?:能吃上饭?|吃得上饭?|有饭|供餐|开饭|来得及|买[不得]到吃的)(?:的点)?[了吗么呀啊呢?。!]*$/.test(afterClock(plain) ?? ''))
    return
  return /[早晚]|[上中下]午/.test(plain) ? plain : (serviceMeal(prior) ?? '') + plain
}

function requestedDays(q: string) {
  const holiday = /节假日|法定假/.test(q)
  const usual = !/假|调休/.test(q) && /(?:普通|平常|正常|平时)(?:上课)?的?(?:周|星期|礼拜)[一二三四五]/.test(q)
  const workday = usual || /工作日|上课(?:日|那天)/.test(q) || (holiday && /平时|平日|平常/.test(q))
  return { holiday, workday }
}

// Keep the full original when the student asks about several periods or
// when any line could contain an exception to the selected meal or shift.
export function listedServiceHours(schedule: string | undefined, q: string) {
  const lines = schedule?.split('\n')
  if (!lines || lines.length < 2 || !lines.every(line => parseLine(scheduleText(line))))
    return schedule
  const meal = serviceMeal(q)
  if (meal && lines.every(line => /^[早午晚]餐/.test(line)))
    return lines.find(line => line.startsWith(meal)) || schedule
  const { holiday, workday } = requestedDays(q)
  if (holiday !== workday && lines.length === 2 && lines.some(line => line.startsWith('工作日')) && lines.some(line => line.startsWith('节假日')))
    return lines.find(line => line.startsWith(holiday ? '节假日' : '工作日'))
  const shifts = q.match(/[早晚]班/g)
  if (shifts?.length === 1 && lines.length === 2 && lines[0]!.startsWith('上午') && lines[1]!.startsWith('下午'))
    return lines[shifts[0] === '早班' ? 0 : 1]
  return schedule
}

function compareDays(q: string, slots: Slot[]) {
  const pair = /(节假日|工作日)又?比(上课日|工作日|节假日).{0,10}(?:开|营业)/.exec(q)
  if (!pair || slots.length !== 2)
    return
  const left = slots.find(slot => slot.label === pair[1])
  const right = slots.find(slot => slot.label === pair[2]!.replace('上课日', '工作日'))
  if (!left || !right || left === right || left.approximate || right.approximate)
    return
  const delta = left.start - right.start
  const difference = delta ? (delta > 0 ? ' 晚' : ' 早') + duration(Math.abs(delta)) : ' 时间相同'
  return `${left.label} ${time(left.start)} 开始，比${right.label} ${time(right.start)}${difference}。`
}

function validSlots(service: CampusService, q: string) {
  const parsed = scheduleSlots(service, q)
  if (!parsed?.length || parsed.some(s => !s || s.start > (s.latestStart ?? s.start)
    || (s.latestStart ?? s.start) >= (s.earliestEnd ?? s.end) || (s.earliestEnd ?? s.end) > s.end)) {
    return
  }
  return parsed.filter((s): s is Slot => !!s)
}

function orderedSlots(slots: Slot[]) {
  slots.sort((a, b) => a.start - b.start)
  return slots.length > 0 && !slots.some((s, i) => i && slots[i - 1]!.end > s.start)
}

export function openingDifference(place: CampusService, other: CampusService) {
  function opening(s: CampusService) {
    const slots = validSlots(s, '')
    if (s.dataStatus === 'pending' || s.dataStatus === 'demo' || !slots || slots.some(slot => /餐|节假日|工作日/.test(slot.label)))
      return
    return orderedSlots(slots) ? slots[0] : undefined
  }
  const a = opening(place)
  const b = opening(other)
  if (!a || !b)
    return
  const delta = a.start - b.start
  const label = (s: CampusService, slot: Slot) => s.name + (slot.approximate ? '约' : '') + time(slot.start)
  const estimate = a.approximate || b.approximate ? '约' : ''
  const difference = delta ? (delta < 0 ? '前者早开' : '前者晚开') + estimate + duration(Math.abs(delta)) : '登记时间相同'
  return `按登记时段，${label(place, a)}，${label(other, b)}，${difference}。`
}

export function explainServiceHours(service: CampusService, q: string) {
  const slots = validSlots(service, q)
  if (!slots)
    return
  const meal = serviceMeal(q)
  let condition = ''
  if (slots.some(slot => /节假日|工作日/.test(slot.label))) {
    const comparison = compareDays(q, slots)
    if (comparison)
      return comparison
    const { holiday, workday } = requestedDays(q)
    const days = [workday && '工作日', holiday && '节假日'].filter(Boolean)
    const comparisons = days.map((day) => {
      const result = explainSlots(slots.filter(slot => slot.label === day), q, meal)
      return result && `按${day}登记时段，${result}`
    })
    return comparisons.every(Boolean) ? comparisons.join('\n') : undefined
  }
  else if (/节假日|法定假/.test(q)) {
    condition = '未单列假日安排，若按常规时段，'
  }
  else if (/假期|放假|周末|双休日/.test(q)) {
    return
  }
  const result = explainSlots(slots, q, meal)
  return result && condition + result
}

function explainSlots(slots: Slot[], q: string, meal?: string) {
  if (slots.some(slot => /[早午晚]餐/.test(slot.label))) {
    if (!meal)
      return
    slots = slots.filter(slot => slot.label === meal)
  }
  if (!orderedSlots(slots))
    return
  const exact = slots.every(s => !s.approximate)
  if (exact && slots.length === 2 && /(?:中间|两班|间隔|歇|休息).{0,4}(?:多久|多长时间|多少分钟|几个小时)/.test(q)) {
    const start = slots[0]!.end
    const end = slots[1]!.start
    return `登记时段之间从 ${time(start)} 到 ${time(end)}，相隔${duration(end - start)}。`
  }
  if (exact && /(?:开[放馆门]|营业)(?:[了有共]|一共)?(?:多久|多长时间|(?:多少个?|几个)(?:小时|钟头))/.test(q))
    return `按登记时段合计${duration(slots.reduce((sum, s) => sum + s.end - s.start, 0))}，特殊日期请另行核实。`
  const arrivalTime = arrival(q, meal)
  if (!arrivalTime)
    return
  const { at, ambiguous } = arrivalTime
  function status(value: number) {
    const intro = `${ambiguous ? '若指 ' : ''}${time(value)}，`
    const current = slots.find(s => s.start <= value && value < s.end)
    if (current) {
      if (value < (current.latestStart ?? current.start) || value >= (current.earliestEnd ?? current.end))
        return `${intro}处在时间浮动范围内，无法确定。`
      return intro + (exact ? '在登记时段内。' : '在通常时段内。')
    }
    const next = slots.find(s => value < s.start)
    if (!next)
      return intro + (exact ? '登记时段已结束。' : '已过通常时段。')
    if (!exact)
      return `${intro}比通常开始时间早。`
    return `${intro}还没到${next === slots[0] ? '登记' : '下一段'}时间，距 ${time(next.start)} 还有${duration(next.start - value)}。`
  }
  return status(at) + (ambiguous && at < 720 ? status(at + 720) : '')
}
