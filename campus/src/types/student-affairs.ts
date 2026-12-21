export type StudentAffairCategory = 'scholarship' | 'grant' | 'competition' | 'exam' | 'evaluation' | 'procedure' | 'other'
export type StudentAffairTimeStatus = 'upcoming' | 'open' | 'ended' | 'long-term' | 'unknown'
export type StudentAffairVerificationStatus = 'demo' | 'pending' | 'verified'

export interface StudentAffair {
  id: string
  title: string
  category: StudentAffairCategory
  summary: string
  aliases?: string[]
  publisher?: string
  originalText?: string
  // 仅在确实长期有效、且没有起止时间时显式填写；其他状态由日期计算。
  status?: 'long-term'
  applicableTo?: string
  requirements?: string[]
  materials?: string[]
  benefit?: string
  amount?: string
  // YYYY-MM-DD 按北京时间自然日计算；也可填带时区的 ISO 字符串。
  startAt?: string
  deadline?: string
  periodText?: string
  process?: string[]
  contact?: string
  location?: string
  source?: string
  sourceUrl?: string
  verifiedAt?: string
  verificationStatus: StudentAffairVerificationStatus
  notes?: string
  academicYear?: string
  term?: string
  versionLabel?: string
}
