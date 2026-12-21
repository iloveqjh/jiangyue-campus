import type { CampusNoticeFact } from '../../../cloudfunctions/communityApi/lib/campus-notice.mjs'
import { maxCloudNoticeIndices } from '../../../cloudfunctions/communityApi/lib/campus-notice-wire.mjs'
import { cloudTransport } from '../../repositories/community/runtime'

export async function prioritizeNotice(facts: readonly CampusNoticeFact[]): Promise<number[]> {
  const response = await cloudTransport('prioritizeCampusNotice', {
    confirmed: true,
    facts: facts.map(({ category, attribution, text }) => ({ category, attribution, text })),
  }) as { ok?: boolean, data?: { indices?: unknown } } | undefined
  const indices = response?.data?.indices
  if (response?.ok !== true || !Array.isArray(indices) || indices.length > maxCloudNoticeIndices
    || new Set(indices).size !== indices.length || indices.some(index => !Number.isInteger(index) || index < 0 || index >= facts.length)) {
    return []
  }
  return indices
}
