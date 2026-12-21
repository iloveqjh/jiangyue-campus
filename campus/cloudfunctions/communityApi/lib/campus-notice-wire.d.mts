import type { CampusNoticeFact } from './campus-notice.mjs'

export const maxCloudNoticeFacts: number
export const maxCloudNoticeIndices: number
export function isCloudNoticeFact(value: unknown): value is CampusNoticeFact
