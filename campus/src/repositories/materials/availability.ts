import type { CampusMaterial, MaterialDetail } from '../../types/materials'

export function campusMaterialDay(now = Date.now()): string {
  return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

export function isMaterialDay(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}

export function materialAvailability(material: Pick<CampusMaterial, 'state' | 'effectiveFrom' | 'effectiveThrough'>, today = campusMaterialDay()): Exclude<MaterialDetail['state'], 'not-found'> {
  if (material.state === 'withdrawn')
    return 'withdrawn'
  if (material.effectiveFrom && material.effectiveFrom > today)
    return 'not-yet-effective'
  if (material.effectiveThrough && material.effectiveThrough < today)
    return 'expired'
  return 'published'
}

export function materialEffectiveDates(effectiveFrom?: string, effectiveThrough?: string) {
  if ((effectiveFrom && !isMaterialDay(effectiveFrom)) || (effectiveThrough && !isMaterialDay(effectiveThrough)))
    throw new Error('资料生效日期请填写有效的 YYYY-MM-DD。')
  if (effectiveFrom && effectiveThrough && effectiveFrom > effectiveThrough)
    throw new Error('资料失效日期不能早于生效日期。')
  return { effectiveFrom: effectiveFrom || undefined, effectiveThrough: effectiveThrough || undefined }
}
