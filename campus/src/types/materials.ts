import type { NearbyPlace } from './nearby'
import type { CampusService } from './services'
import type { StudentAffair } from './student-affairs'

export type MaterialKind = 'service' | 'affair' | 'nearby'
interface MaterialMetadata {
  id: string
  state: 'published' | 'withdrawn'
  applicableTo: string
  effectiveFrom?: string
  effectiveThrough?: string
  placePhotoCount?: number
  revision: number
  createdAt: number
  updatedAt: number
}
export type CampusMaterial = MaterialMetadata & ({ kind: 'service', content: CampusService } | { kind: 'affair', content: StudentAffair } | { kind: 'nearby', content: NearbyPlace })
export type MaterialDetail = { state: 'published', material: CampusMaterial } | { state: 'withdrawn' | 'not-found' | 'not-yet-effective' | 'expired' }
// The wire DTO keeps empty strings for older readers. Maintenance forms can
// omit optional descriptions when creating a store.
type OptionalFields<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>
export interface MaterialInput {
  kind: MaterialKind
  applicableTo?: string
  effectiveFrom?: string
  effectiveThrough?: string
  content: OptionalFields<CampusService, 'summary'> | OptionalFields<NearbyPlace, 'summary' | 'suitableFor' | 'reason' | 'departurePoint'> | StudentAffair
  materialId?: string
  expectedRevision?: number
  initialKey?: string
  proposalId?: string
  expectedProposalRevision?: number
  publishPlacePhotos?: boolean
}
export interface MaterialFeedback {
  id: string
  materialId: string
  materialTitle: string
  content: string
  status: 'open' | 'resolved'
  result?: string
  revision: number
  createdAt: number
  resolvedAt?: number
}
export interface MaterialPage<T> { items: T[], hasMore: boolean, cursor?: string, catalogVersion?: string }
