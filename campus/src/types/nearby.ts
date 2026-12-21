export type NearbyCategory = 'food' | 'weekend' | 'errands'
export type NearbyEvidence = 'public-source' | 'maintainer-visit' | 'student-experience'

export interface NearbyPlace {
  reviewPilot?: 'local-demo'
  id: string
  name: string
  category: NearbyCategory
  categoryLabel?: string
  summary: string
  aliases?: string[]
  suitableFor: string
  reason: string
  departurePoint: string
  location?: string
  locationVerified: boolean
  coordinates?: { latitude: number, longitude: number, system: 'gcj02' }
  outbound?: string
  returnTrip?: string
  travelTime?: string
  budget?: string
  limitations?: string
  notes?: string
  sections?: { title: string, text: string }[]
  evidence: NearbyEvidence
  source: string
  sourceUrl?: string
  verifiedAt: string
}
