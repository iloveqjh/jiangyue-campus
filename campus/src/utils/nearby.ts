import type { CampusMaterial } from '../types/materials'
import type { NearbyEvidence, NearbyPlace } from '../types/nearby'

export const NEARBY_CATEGORIES = [
  { value: 'food', label: '吃点什么' },
  { value: 'weekend', label: '周末去哪' },
  { value: 'errands', label: '出校办事' },
] as const
export const NEARBY_EVIDENCE: Record<NearbyEvidence, string> = {
  'public-source': '公开资料整理',
  'maintainer-visit': '维护者实地核对',
  'student-experience': '同学当时的体验',
}

export function isNearbyDemo(place: Pick<NearbyPlace, 'id'>): boolean {
  return place.id.startsWith('preview_') || place.id.startsWith('demo_material_')
}

export function nearbyEvidenceLabel(place: Pick<NearbyPlace, 'id' | 'evidence'>): string {
  return isNearbyDemo(place) ? '本机演示资料' : NEARBY_EVIDENCE[place.evidence]
}

export function materialTitle(material: CampusMaterial): string {
  return material.kind === 'affair' ? material.content.title : material.content.name
}

export function nearbyRouteSummary(place: NearbyPlace): string {
  return [place.departurePoint && `从${place.departurePoint}出发`, place.outbound, place.travelTime].filter(Boolean).join(' · ')
}
