export type CourseResourceType = 'video-course' | 'textbook' | 'notes' | 'exercise' | 'tool' | 'other'
export type CourseResourceStatus = 'demo' | 'pending' | 'verified'

export interface CourseResource {
  id: string
  title: string
  type: CourseResourceType
  status: CourseResourceStatus
  platform?: string
  description?: string
  url?: string
  searchKeyword?: string
  source?: string
  sourceUrl?: string
  publisher?: string
  appliesTo?: string
  reviewer?: string
  archived?: boolean
  verifiedAt?: string
  order?: number
}

export interface CourseResourceGroup {
  id: string
  canonicalName: string
  aliases: string[]
  description?: string
  resources: CourseResource[]
}

export interface CourseResourceSnapshot {
  schemaVersion: 1
  catalogRevision: number
  publishedAt: number
  groups: CourseResourceGroup[]
  tombstones: {
    groups: Array<Pick<CourseResourceGroup, 'id' | 'canonicalName' | 'aliases'>>
    resources: Array<{ groupId: string, resourceId: string }>
  }
}
