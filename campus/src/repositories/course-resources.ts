import type { CourseResourceSnapshot } from '../types/course-resources'
import { shallowReactive } from 'vue'
import { COURSE_RESOURCE_GROUPS, RESOURCE_STATUS_LABELS, RESOURCE_TYPE_LABELS } from '../data/course-resources'
import { apiError, cloudTransport, communityBackend } from './community/runtime'

const empty: CourseResourceSnapshot = { schemaVersion: 1, catalogRevision: 0, publishedAt: 0, groups: [], tombstones: { groups: [], resources: [] } }
const staticDirectory: CourseResourceSnapshot = { ...empty, catalogRevision: 1, groups: COURSE_RESOURCE_GROUPS }
const workshopKey = 'nanyue:course-resources:workshop:v1'
export const useCloudCourseResources = communityBackend === 'cloud'
export const courseResourceWorkshop = communityBackend === 'local' && import.meta.env?.VITE_MATERIALS_WORKSHOP === '1'
export const liveCourseResourceLinks = useCloudCourseResources || courseResourceWorkshop

function record(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return value as Record<string, unknown>
  throw apiError('INVALID_RESPONSE')
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,128}$/.test(value)
}

function name(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 200
}

function groupIdentity(group: Record<string, unknown>) {
  return identifier(group.id) && name(group.canonicalName) && Array.isArray(group.aliases) && group.aliases.every(name)
}

function secureLink(value: unknown) {
  return typeof value === 'string' && /^https:\/\/[a-z\d.-]+(?::\d{1,5})?(?:[/?#]\S*)?$/i.test(value) && !value.includes('\\')
}

export function readCourseResourceSnapshot(value: unknown): CourseResourceSnapshot {
  const row = record(value)
  if (row.schemaVersion !== 1 || typeof row.catalogRevision !== 'number' || !Number.isSafeInteger(row.catalogRevision) || row.catalogRevision < 1 || typeof row.publishedAt !== 'number' || !Number.isFinite(row.publishedAt) || row.publishedAt < 0 || !Array.isArray(row.groups))
    throw apiError('INVALID_RESPONSE')
  const tombstones = record(row.tombstones)
  if (!Array.isArray(tombstones.groups) || !Array.isArray(tombstones.resources))
    throw apiError('INVALID_RESPONSE')
  const groups = new Set<string>()
  const resources = new Set<string>()
  for (const input of row.groups) {
    const group = record(input)
    if (!groupIdentity(group) || groups.has(group.id as string) || !Array.isArray(group.resources) || (group.description !== undefined && typeof group.description !== 'string'))
      throw apiError('INVALID_RESPONSE')
    groups.add(group.id as string)
    for (const item of group.resources) {
      const resource = record(item)
      if (!identifier(resource.id) || resources.has(resource.id) || !name(resource.title) || typeof resource.type !== 'string' || !Object.hasOwn(RESOURCE_TYPE_LABELS, resource.type) || typeof resource.status !== 'string' || !Object.hasOwn(RESOURCE_STATUS_LABELS, resource.status))
        throw apiError('INVALID_RESPONSE')
      if (['publisher', 'platform', 'description', 'searchKeyword', 'source', 'appliesTo', 'reviewer', 'verifiedAt'].some(key => resource[key] !== undefined && typeof resource[key] !== 'string') || (resource.order !== undefined && !Number.isFinite(resource.order)))
        throw apiError('INVALID_RESPONSE')
      if (['url', 'sourceUrl'].some(key => resource[key] !== undefined && !secureLink(resource[key])))
        throw apiError('INVALID_RESPONSE')
      resources.add(resource.id)
    }
  }
  for (const input of tombstones.groups) {
    const group = record(input)
    if (!groupIdentity(group) || groups.has(group.id as string))
      throw apiError('INVALID_RESPONSE')
  }
  for (const input of tombstones.resources) {
    const resource = record(input)
    if (!identifier(resource.groupId) || !identifier(resource.resourceId) || resources.has(resource.resourceId))
      throw apiError('INVALID_RESPONSE')
  }
  return row as unknown as CourseResourceSnapshot
}

async function readCloudCatalog() {
  const response = record(await cloudTransport('getCourseResourceCatalog', { schemaVersion: 1 }))
  if (response.ok === false)
    throw apiError(String(record(response.error).code))
  if (response.ok !== true)
    throw apiError('INVALID_RESPONSE')
  return response.data
}

function readWorkshopCatalog(): unknown {
  return uni.getStorageSync(workshopKey) || staticDirectory
}

export function createCourseResourceCatalog(read?: () => unknown | Promise<unknown>, initial = empty) {
  const state = shallowReactive({ ...initial, status: initial.catalogRevision ? 'ready' as const : 'loading' as const } as CourseResourceSnapshot & { status: 'ready' | 'loading' | 'unavailable' })
  let confirmed = initial
  let highestRequiredRevision = initial.catalogRevision
  let active: { pending: Promise<void>, required: number } | undefined

  function validate(snapshot: CourseResourceSnapshot) {
    if (snapshot.catalogRevision < highestRequiredRevision || (snapshot.catalogRevision === confirmed.catalogRevision && JSON.stringify(snapshot) !== JSON.stringify(confirmed)))
      throw apiError('INVALID_RESPONSE')
  }

  function show(snapshot: CourseResourceSnapshot) {
    confirmed = snapshot
    highestRequiredRevision = snapshot.catalogRevision
    Object.assign(state, snapshot, { status: 'ready' })
  }

  function accept(value: unknown, persist?: (snapshot: CourseResourceSnapshot) => void) {
    const snapshot = readCourseResourceSnapshot(value)
    validate(snapshot)
    persist?.(snapshot)
    active = undefined
    show(snapshot)
  }

  function refresh(minimumRevision = 0): Promise<void> {
    if (!read)
      return Promise.resolve()
    highestRequiredRevision = Math.max(highestRequiredRevision, minimumRevision)
    if (active && active.required >= highestRequiredRevision)
      return active.pending
    if (state.status !== 'ready' || minimumRevision > confirmed.catalogRevision) {
      state.groups = empty.groups
      state.tombstones = empty.tombstones
      state.status = 'loading'
    }
    const attempt = { required: highestRequiredRevision, pending: Promise.resolve().then(read).then((value) => {
      if (active !== attempt)
        return
      const snapshot = readCourseResourceSnapshot(value)
      validate(snapshot)
      show(snapshot)
    }).catch(() => {
      if (active === attempt) {
        state.groups = empty.groups
        state.tombstones = empty.tombstones
        state.status = 'unavailable'
      }
    }).finally(() => {
      if (active === attempt)
        active = undefined
    }) }
    active = attempt
    return attempt.pending
  }

  return Object.assign(state, { refresh, accept })
}

export const courseResourceCatalog = createCourseResourceCatalog(useCloudCourseResources ? readCloudCatalog : courseResourceWorkshop ? readWorkshopCatalog : undefined, liveCourseResourceLinks ? empty : staticDirectory)

export function saveWorkshopCourseResourceSnapshot(snapshot: CourseResourceSnapshot) {
  if (!courseResourceWorkshop)
    throw apiError('FORBIDDEN')
  courseResourceCatalog.accept(snapshot, next => uni.setStorageSync(workshopKey, next))
}
