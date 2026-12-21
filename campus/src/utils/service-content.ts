import type { CampusService } from '../types/services'

export const SERVICE_NOTICE = '营业与开放安排可能临时调整，发现变动可反馈给维护者。'
export const TRANSPORT_NOTICE = '线路和停靠安排可能调整，出发前请核对最新站牌或运营通知。'

export function serviceDateLabel(service: CampusService): string {
  if (service.verifiedAt)
    return `信息核对 ${service.verifiedAt}`
  if (service.collectedAt)
    return `资料整理 ${service.collectedAt} · 实际采集日期未注明`
  return '来源日期未注明'
}

export function commonServiceDate(services: readonly CampusService[]): string {
  const first = services[0]
  if (!first?.collectedAt || !services.every(service => service.dataStatus === 'collected'
    && !service.verifiedAt && service.collectedAt === first.collectedAt)) {
    return ''
  }
  return `作者整理于 ${first.collectedAt}，实际采集日期未注明。`
}

export function serviceSummary(service: CampusService): string {
  return service.openingText || service.summary
}
