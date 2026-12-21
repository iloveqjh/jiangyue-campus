import type { Ref } from 'vue'
import type { CampusMaterial, MaterialDetail } from '../types/materials'
import { campusMaterialDay } from '../repositories/materials/availability'

type Unavailable = Exclude<MaterialDetail['state'], 'published'>
export type MaterialReadState = MaterialDetail['state'] | 'loading' | 'error' | 'offline'

export const unavailableMaterialTitles: Record<Unavailable, string> = {
  'not-yet-effective': '这条资料尚未生效',
  'expired': '这条资料已过有效期',
  'withdrawn': '这条资料已撤下',
  'not-found': '没有找到这条资料',
}
const descriptions: Record<Unavailable, string> = {
  'not-yet-effective': '生效后可通过原链接查看，当前资料请到目录查询。',
  'expired': '这条资料的有效期已结束，请到目录查找当前安排。',
  'withdrawn': '维护者已撤下这条资料，请到目录查找当前安排。',
  'not-found': '请检查链接，或返回资料目录查找。',
}

export function materialReadNotice(state: MaterialReadState, error: string) {
  if (state === 'published')
    return { title: '', description: '' }
  if (state === 'loading')
    return { title: '正在确认资料最新状态', description: '' }
  if (state === 'offline' || state === 'error')
    return { title: state === 'offline' ? '当前离线，资料状态未确认' : '资料读取失败', description: error || '请检查网络后重试。' }
  return { title: unavailableMaterialTitles[state], description: descriptions[state] }
}

export function materialPeriodLabel(material?: Pick<CampusMaterial, 'effectiveFrom' | 'effectiveThrough'>) {
  const { effectiveFrom, effectiveThrough } = material ?? {}
  if (effectiveFrom && effectiveThrough)
    return `资料有效期 ${effectiveFrom} 至 ${effectiveThrough}`
  if (effectiveFrom)
    return `资料自 ${effectiveFrom} 生效`
  return effectiveThrough ? `资料有效至 ${effectiveThrough}` : ''
}

// The clock requests a fresh reading. The repository decides which records are current.
export function tickMaterialClock<T extends number | Date>(clock: Ref<T>, next: T, refresh: () => void) {
  const changedDay = campusMaterialDay(Number(clock.value)) !== campusMaterialDay(Number(next))
  clock.value = next
  if (changedDay)
    refresh()
}
