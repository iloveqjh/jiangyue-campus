import { schoolClock } from '../../utils/academic-timetable'
import { validDay, validTime } from '../../utils/activity-choice'
import { dateKey } from '../../utils/calendar'

type Source = '课程' | '临时调动' | '固定调动' | '考试' | '借用'
interface Interval { start: string, end: string }
interface Occupation extends Interval { source: Source }
interface Room {
  id: string
  name: string
  building: string
  openings: Interval[]
  busy: Occupation[]
  gap?: string
}
export interface RoomQuery extends Interval { date: string }
export interface RoomResult {
  id: string
  name: string
  status: 'available' | 'occupied' | 'unknown' | 'closed'
  detail: string
  selfStudy?: boolean
}

export const sampleDate = '2026-12-02'
export const sampleCheckedAt = '2026-12-02 08:00'
const day = [{ start: '08:00', end: '21:00' }]
// All rooms and reservations belong only to this date in the fictional example.
const rooms: Room[] = [
  {
    id: 'sample-a101',
    name: '示例 A 楼 101',
    building: '示例 A 楼',
    openings: day,
    busy: [
      { start: '08:30', end: '10:00', source: '课程' },
      { start: '12:00', end: '13:00', source: '固定调动' },
      { start: '16:00', end: '17:00', source: '借用' },
    ],
  },
  {
    id: 'sample-a102',
    name: '示例 A 楼 102',
    building: '示例 A 楼',
    openings: day,
    busy: [
      { start: '10:00', end: '11:30', source: '临时调动' },
      { start: '14:00', end: '15:30', source: '考试' },
    ],
  },
  {
    id: 'sample-b201',
    name: '示例 B 楼 201',
    building: '示例 B 楼',
    openings: day,
    busy: [{ start: '09:00', end: '10:00', source: '课程' }],
    gap: '本层借用记录不全',
  },
  {
    id: 'sample-b202',
    name: '示例 B 楼 202',
    building: '示例 B 楼',
    openings: [{ start: '08:00', end: '12:00' }, { start: '15:00', end: '18:00' }],
    busy: [],
  },
]
export const buildings = ['全部楼栋', ...new Set(rooms.map(room => room.building))]

export const roomQueryStep = 15 * 60_000

export function defaultRoomQuery(now: number): RoomQuery {
  const civil = schoolClock(new Date(now))
  const minutes = civil.getHours() * 60 + civil.getMinutes() + Number(now % 60_000 !== 0)
  const rounded = Math.ceil(minutes / 15) * 15
  if (rounded >= 23 * 60)
    civil.setDate(civil.getDate() + 1)
  const start = rounded >= 23 * 60 ? 8 * 60 : Math.max(8 * 60, rounded)
  const time = (value: number) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
  return { date: dateKey(civil), start: time(start), end: time(start + 60) }
}

export function roomQueryIssue(query: RoomQuery) {
  if (!validDay(query.date))
    return '请选择有效日期。'
  if (!validTime(query.start) || !validTime(query.end) || query.start >= query.end)
    return '结束时间须晚于开始时间。'
  return ''
}

function evaluate(room: Room, query: RoomQuery): RoomResult {
  const base = { id: room.id, name: room.name }
  if (query.date !== sampleDate)
    return { ...base, status: 'unknown', detail: '所选日期没有已核对的资料' }
  const conflicts = room.busy.filter(row => row.start < query.end && query.start < row.end)
  if (conflicts.length)
    return { ...base, status: 'occupied', detail: conflicts.map(row => `${row.source} ${row.start}–${row.end}`).join('、') }
  const open = room.openings.find(row => row.start <= query.start && query.end <= row.end)
  if (!open)
    return { ...base, status: 'closed', detail: `开放时间 ${room.openings.map(row => `${row.start}–${row.end}`).join('、')}` }
  if (room.gap)
    return { ...base, status: 'unknown', detail: room.gap }
  let { start, end } = open
  for (const row of room.busy) {
    if (row.end <= query.start && row.end > start)
      start = row.end
    if (row.start >= query.end && row.start < end)
      end = row.start
  }
  return { ...base, status: 'available', detail: `连续时段 ${start}–${end}` }
}

export function sampleRoomResults(query: RoomQuery, building = buildings[0]) {
  if (roomQueryIssue(query))
    return []
  return rooms.filter(room => building === buildings[0] || room.building === building)
    .map(room => evaluate(room, query))
}
