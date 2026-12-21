import type { MaterialProposalKind } from '../../repositories/materials/proposal-entry'

export interface PlaceProposalDetails {
  location?: string
  hours?: string
  usage?: string
  highlights?: string
  budget?: string
  description?: string
}

export type PlaceProposalKind = 'service' | 'nearby'
type DetailKey = keyof PlaceProposalDetails
type PlaceProposalFields = Record<DetailKey, string>

export function isPlaceKind(kind: MaterialProposalKind): kind is PlaceProposalKind
export function fieldsForPlaceProposal(kind: PlaceProposalKind): { key: DetailKey, label: string, limit: number, long: boolean, placeholder: string }[]
export function emptyPlaceProposalFields(): PlaceProposalFields
export function readPlaceProposalDetails(kind: MaterialProposalKind, input: unknown): PlaceProposalDetails | undefined
export function extractPlaceProposalDraft(kind: PlaceProposalKind, notice: string): { title: string, sourceUrl: string, sourceOptions: string[], placeDetails?: PlaceProposalDetails }
