import { formatCommunityTime } from './community'

export function formatShopTime(value: number | string) {
  const date = new Date(value)
  return Number.isFinite(date.valueOf()) ? formatCommunityTime(date.toISOString()) : ''
}
