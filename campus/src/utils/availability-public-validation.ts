import { validDay, validTime } from './activity-choice'

interface TimeRow { date: string, start: string, end: string }
export const occupancyLabels = { class: '课程', temporary: '临时调课', fixed: '固定调课', exam: '考试', booking: '借用', closure: '临时关闭' }
interface Resource { id: string, name: string, coverage: 'complete' | 'partial', busy: (TimeRow & { kind: keyof typeof occupancyLabels })[] }
interface PublicRoom extends Resource { building: string, open: TimeRow[], selfStudy: boolean, completeDates?: string[] }
interface PublicGroup extends Resource { grade: string, major: string }
export interface PublicAvailability {
  schemaVersion: 1
  termId: string
  campus: string
  source: string
  verifiedAt: string
  validUntil: string
  dateFrom: string
  dateThrough: string
  coveredDates?: string[]
  rooms: PublicRoom[]
  groups: PublicGroup[]
}

const snapshotFields = ['schemaVersion', 'termId', 'campus', 'source', 'verifiedAt', 'validUntil', 'dateFrom', 'dateThrough', 'coveredDates', 'rooms', 'groups']
const resourceFields = ['id', 'name', 'coverage', 'busy']
const roomFields = [...resourceFields, 'building', 'open', 'selfStudy', 'completeDates']
const groupFields = [...resourceFields, 'grade', 'major']
const timeFields = ['date', 'start', 'end']
const busyFields = [...timeFields, 'kind']
const timestampPattern = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/

function onlyFields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Reflect.ownKeys(value).every(key => typeof key === 'string' && keys.includes(key))
}

function label(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 240
}

function stamp(value: unknown): value is string {
  return typeof value === 'string' && timestampPattern.test(value) && !value.startsWith('0000-')
    && validDay(value.slice(0, 10)) && Number.isFinite(Date.parse(value))
}

function interval(value: unknown, keys: string[], includesDate: (date: string) => boolean): value is Record<string, unknown> {
  return onlyFields(value, keys) && validDay(value.date) && includesDate(value.date)
    && validTime(value.start) && validTime(value.end) && value.start < value.end
}

function validDates(value: unknown, includesDate: (date: string) => boolean): value is string[] {
  return Array.isArray(value) && value.every(date => validDay(date) && includesDate(date)) && new Set(value).size === value.length
}

function resources(list: unknown, kind: 'room' | 'group', includesDate: (date: string) => boolean) {
  if (!Array.isArray(list))
    return false
  const ids = new Set<string>()
  const fields = kind === 'room' ? roomFields : groupFields
  return list.every((value: unknown) => {
    if (!onlyFields(value, fields) || !label(value.id) || ids.has(value.id) || !label(value.name)
      || (value.coverage !== 'complete' && value.coverage !== 'partial') || !Array.isArray(value.busy)
      || !value.busy.every(row => interval(row, busyFields, includesDate) && typeof row.kind === 'string' && Object.hasOwn(occupancyLabels, row.kind))) {
      return false
    }
    ids.add(value.id)
    if (kind === 'group')
      return label(value.major) && label(value.grade)
    return label(value.building) && typeof value.selfStudy === 'boolean'
      && Array.isArray(value.open) && value.open.every(row => interval(row, timeFields, includesDate))
      && (!Object.hasOwn(value, 'completeDates') || validDates(value.completeDates, includesDate))
  })
}

export function isPublicAvailability(input: unknown): input is PublicAvailability {
  if (!onlyFields(input, snapshotFields) || input.schemaVersion !== 1 || !label(input.termId) || !label(input.campus) || !label(input.source)
    || !stamp(input.verifiedAt) || !stamp(input.validUntil) || Date.parse(input.validUntil) <= Date.parse(input.verifiedAt)
    || !validDay(input.dateFrom) || !validDay(input.dateThrough) || input.dateFrom > input.dateThrough) {
    return false
  }
  const { dateFrom, dateThrough, coveredDates } = input
  const inRange = (date: string) => date >= dateFrom && date <= dateThrough
  if (Object.hasOwn(input, 'coveredDates') && !validDates(coveredDates, inRange))
    return false
  const covered = Array.isArray(coveredDates) ? new Set(coveredDates) : undefined
  const includesDate = (date: string) => inRange(date) && (!covered || covered.has(date))
  return resources(input.rooms, 'room', includesDate) && resources(input.groups, 'group', includesDate)
}
