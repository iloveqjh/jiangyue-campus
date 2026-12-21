export type ServiceCategory = 'dining' | 'express' | 'medical' | 'study' | 'living' | 'contact' | 'transport'
export type ServiceDataStatus = 'pending' | 'demo' | 'collected' | 'verified'
export type ServiceWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7
export type ServiceImageKey = 'gate3' | 'yield-sign' | 'bus-board'

export interface ServiceSection {
  title: string
  text: string
  images?: ServiceImageKey[]
}

export interface OpeningPeriod {
  start: string // HH:mm，校区北京时间
  end: string
}

export interface OpeningRule {
  weekdays: ServiceWeekday[] // 周一为 1，周日为 7
  periods: OpeningPeriod[]
}

export interface CampusService {
  id: string
  name: string
  category: ServiceCategory
  categoryLabel?: string
  summary: string
  dataStatus: ServiceDataStatus
  location?: string
  phone?: string
  notes?: string
  openingHours?: OpeningRule[]
  openingText?: string // 口述或大致时段；不推断星期，不与精确规则并存
  aliases?: string[]
  sections?: ServiceSection[]
  source?: string
  verifiedAt?: string // YYYY-MM-DD
  collectedAt?: string // YYYY-MM-DD，资料收到／整理日期，不等于实地核验日期
}
