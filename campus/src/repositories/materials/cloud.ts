import type { CampusMaterial, MaterialDetail, MaterialFeedback, MaterialPage } from '../../types/materials'
import type { CloudTransport } from '../community/runtime'
import type { MaterialsRepository } from './contract'
import { apiError } from '../community/runtime'
import { isMaterialDay } from './availability'
import { isPlacePhotoCount } from './place-photo-format.mjs'

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw apiError('INVALID_RESPONSE')
  return value as Record<string, unknown>
}
function validText(value: unknown, max: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= max
}
function validDay(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}
function serviceContent(c: Record<string, unknown>) {
  if (!validText(c.name, 100) || !validText(c.source, 500) || !['dining', 'express', 'medical', 'study', 'living', 'contact', 'transport'].includes(c.category as string) || !['collected', 'verified'].includes(c.dataStatus as string))
    throw apiError('INVALID_RESPONSE')
  if ((c.verifiedAt !== undefined && !validDay(c.verifiedAt)) || (c.collectedAt !== undefined && !validDay(c.collectedAt)) || (c.dataStatus === 'verified' && c.verifiedAt === undefined) || (c.dataStatus === 'collected' && c.collectedAt === undefined))
    throw apiError('INVALID_RESPONSE')
  for (const [field, max] of [['location', 300], ['phone', 40], ['notes', 2000]] as const) {
    if (c[field] !== undefined && (typeof c[field] !== 'string' || c[field].length > max))
      throw apiError('INVALID_RESPONSE')
  }
  if (c.openingText !== undefined && (!validText(c.openingText, 1000) || c.openingHours !== undefined))
    throw apiError('INVALID_RESPONSE')
  if (c.openingHours !== undefined) {
    if (!Array.isArray(c.openingHours) || c.openingHours.length > 14)
      throw apiError('INVALID_RESPONSE')
    for (const value of c.openingHours) {
      const rule = object(value)
      if (!Array.isArray(rule.weekdays) || !rule.weekdays.length || rule.weekdays.length > 7 || !rule.weekdays.every(day => Number.isInteger(day) && day >= 1 && day <= 7) || new Set(rule.weekdays).size !== rule.weekdays.length || !Array.isArray(rule.periods) || !rule.periods.length || rule.periods.length > 8)
        throw apiError('INVALID_RESPONSE')
      for (const value of rule.periods) {
        const period = object(value)
        if (![period.start, period.end].every(time => typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) || (period.start as string) >= (period.end as string))
          throw apiError('INVALID_RESPONSE')
      }
    }
  }
  if (c.aliases !== undefined && (!Array.isArray(c.aliases) || !c.aliases.length || c.aliases.length > 25 || !c.aliases.every(alias => validText(alias, 100))))
    throw apiError('INVALID_RESPONSE')
}
function validateSections(value: unknown, allowImages: boolean) {
  if (value === undefined)
    return
  if (!Array.isArray(value) || !value.length || value.length > 8)
    throw apiError('INVALID_RESPONSE')
  for (const element of value) {
    const section = object(element)
    if (!validText(section.title, 100) || !validText(section.text, 2000))
      throw apiError('INVALID_RESPONSE')
    if (section.images !== undefined && (!allowImages || !Array.isArray(section.images) || !section.images.length || section.images.length > 3 || new Set(section.images).size !== section.images.length || !section.images.every(key => ['gate3', 'yield-sign', 'bus-board'].includes(key as string))))
      throw apiError('INVALID_RESPONSE')
  }
}
function material(value: unknown): CampusMaterial {
  const m = object(value)
  const c = object(m.content)
  if (typeof m.id !== 'string' || !['service', 'affair', 'nearby'].includes(m.kind as string) || !['published', 'withdrawn'].includes(m.state as string) || typeof m.applicableTo !== 'string' || !Number.isSafeInteger(m.revision) || typeof m.createdAt !== 'number' || typeof m.updatedAt !== 'number' || c.id !== m.id || typeof c.summary !== 'string' || typeof c.source !== 'string' || (m.kind !== 'service' && typeof c.verifiedAt !== 'string'))
    throw apiError('INVALID_RESPONSE')
  if (m.placePhotoCount !== undefined && (m.kind === 'affair' || !isPlacePhotoCount(m.placePhotoCount)))
    throw apiError('INVALID_RESPONSE')
  if ((m.effectiveFrom !== undefined && !isMaterialDay(m.effectiveFrom)) || (m.effectiveThrough !== undefined && !isMaterialDay(m.effectiveThrough)) || (isMaterialDay(m.effectiveFrom) && isMaterialDay(m.effectiveThrough) && m.effectiveFrom > m.effectiveThrough))
    throw apiError('INVALID_RESPONSE')
  if (m.kind === 'service' || m.kind === 'nearby') {
    if (c.summary.length > 600 || (c.categoryLabel !== undefined && !validText(c.categoryLabel, 32)))
      throw apiError('INVALID_RESPONSE')
    validateSections(c.sections, m.kind === 'service')
  }
  if (m.kind === 'affair' && ((c.originalText !== undefined && !validText(c.originalText, 4000)) || (c.publisher !== undefined && !validText(c.publisher, 100)) || (c.aliases !== undefined && (!Array.isArray(c.aliases) || c.aliases.length > 25 || !c.aliases.every(alias => validText(alias, 100))))))
    throw apiError('INVALID_RESPONSE')
  if (m.kind === 'service')
    serviceContent(c)
  if (m.kind === 'affair' && (typeof c.title !== 'string' || c.verificationStatus !== 'verified'))
    throw apiError('INVALID_RESPONSE')
  if (m.kind === 'nearby') {
    if (!validText(c.name, 100) || !validText(c.source, 500) || !validDay(c.verifiedAt) || !['suitableFor', 'reason', 'departurePoint'].every(field => typeof c[field] === 'string') || !['food', 'weekend', 'errands'].includes(c.category as string) || !['public-source', 'maintainer-visit', 'student-experience'].includes(c.evidence as string) || typeof c.locationVerified !== 'boolean' || (c.locationVerified && (typeof c.location !== 'string' || !c.location)) || (c.aliases !== undefined && (!Array.isArray(c.aliases) || !c.aliases.every(alias => typeof alias === 'string'))))
      throw apiError('INVALID_RESPONSE')
    if (!['location', 'outbound', 'returnTrip', 'travelTime', 'budget', 'limitations', 'notes', 'sourceUrl'].every(field => c[field] === undefined || typeof c[field] === 'string') || (c.sourceUrl && !/^https:\/\//i.test(c.sourceUrl as string)))
      throw apiError('INVALID_RESPONSE')
    if (c.coordinates !== undefined) {
      const point = object(c.coordinates)
      if (!c.locationVerified || point.system !== 'gcj02' || typeof point.latitude !== 'number' || typeof point.longitude !== 'number' || !Number.isFinite(point.latitude) || !Number.isFinite(point.longitude) || point.latitude < -90 || point.latitude > 90 || point.longitude < -180 || point.longitude > 180)
        throw apiError('INVALID_RESPONSE')
    }
  }
  return m as unknown as CampusMaterial
}
function feedback(value: unknown): MaterialFeedback {
  const f = object(value)
  if (!['id', 'materialId', 'materialTitle', 'content'].every(field => typeof f[field] === 'string') || !['open', 'resolved'].includes(f.status as string) || !Number.isSafeInteger(f.revision) || typeof f.createdAt !== 'number' || (f.status === 'resolved' && (typeof f.result !== 'string' || typeof f.resolvedAt !== 'number')))
    throw apiError('INVALID_RESPONSE')
  return f as unknown as MaterialFeedback
}
function page<T>(value: unknown, decode: (item: unknown) => T): MaterialPage<T> {
  const p = object(value)
  if (!Array.isArray(p.items) || typeof p.hasMore !== 'boolean' || (p.hasMore && (typeof p.cursor !== 'string' || !p.cursor)))
    throw apiError('INVALID_RESPONSE')
  return { items: p.items.map(decode), hasMore: p.hasMore, cursor: typeof p.cursor === 'string' ? p.cursor : undefined }
}
export function createCloudMaterialsRepository(transport: CloudTransport): MaterialsRepository {
  async function call(action: string, input: unknown = {}) {
    const response = object(await transport(action, input))
    if (response.ok === false)
      throw apiError(String(object(response.error).code))
    if (response.ok !== true || !Object.hasOwn(response, 'data'))
      throw apiError('INVALID_RESPONSE')
    return response.data
  }
  return {
    mode: 'cloud',
    async listPublished(cursor, kind) {
      const response = object(await call('listMaterials', { materialSchema: 2, cursor, limit: 50, ...(kind && { kind }) }))
      const catalogVersion = response.catalogVersion
      if (catalogVersion !== undefined && (typeof catalogVersion !== 'string' || !/^\d{4}-\d{2}-\d{2}:\d{1,16}$/.test(catalogVersion)))
        throw apiError('INVALID_RESPONSE')
      return { ...page(response, material), ...(catalogVersion !== undefined && { catalogVersion }) }
    },
    async get(materialId): Promise<MaterialDetail> {
      const response = object(await call('getMaterial', { materialSchema: 2, materialAvailability: 1, materialId }))
      if (response.state === 'withdrawn' || response.state === 'not-found' || response.state === 'expired' || response.state === 'not-yet-effective')
        return { state: response.state }
      if (response.state !== 'published')
        throw apiError('INVALID_RESPONSE')
      const result = material(response.material)
      if (result.id !== materialId || result.state !== 'published')
        throw apiError('INVALID_RESPONSE')
      return { state: 'published', material: result }
    },
    async listManaged(cursor) { return page(await call('listManagedMaterials', { materialSchema: 2, cursor, limit: 50 }), material) },
    async getCreatedByRequestId(clientCreationRequestId) { return material(await call('getManagedMaterial', { materialSchema: 2, clientCreationRequestId })) },
    async save(input, clientRequestId) {
      const action = input.effectiveFrom === undefined && input.effectiveThrough === undefined ? 'saveMaterial' : 'saveDatedMaterial'
      return material(await call(action, { ...input, materialSchema: 2, ...(input.kind === 'affair' && { affairEdition: 1 }), clientRequestId }))
    },
    async withdraw(materialId, expectedRevision, clientRequestId) { return material(await call('withdrawMaterial', { materialSchema: 2, materialId, expectedRevision, clientRequestId })) },
    async submitFeedback(materialId, content, clientRequestId) { return feedback(await call('submitMaterialFeedback', { materialId, content, clientRequestId })) },
    async listFeedback(managed, cursor) { return page(await call(managed ? 'listMaterialFeedback' : 'listMyMaterialFeedback', { cursor, limit: 50 }), feedback) },
    async resolveFeedback(feedbackId, result, expectedRevision, clientRequestId) { return feedback(await call('resolveMaterialFeedback', { feedbackId, result, expectedRevision, clientRequestId })) },
  }
}
