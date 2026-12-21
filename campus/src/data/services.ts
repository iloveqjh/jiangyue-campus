import type { CampusService, ServiceCategory, ServiceDataStatus } from '../types/services'

export const SERVICE_CATEGORIES: { value: ServiceCategory, label: string }[] = [
  { value: 'dining', label: '餐饮' },
  { value: 'express', label: '快递' },
  { value: 'medical', label: '医疗' },
  { value: 'study', label: '学习' },
  { value: 'living', label: '生活' },
  { value: 'transport', label: '校园出行' },
  { value: 'contact', label: '校园联系' },
]

export const SERVICE_DATA_STATUS_LABELS: Record<ServiceDataStatus, string> = {
  pending: '待核实',
  demo: '演示',
  verified: '已核实',
  collected: '作者整理',
}

// 仅为待采集的信息目录，不代表已确认这些具体设施或其开放情况。
export const CAMPUS_SERVICES: CampusService[] = [
  { id: 'dining-info', name: '校园餐饮信息', category: 'dining', summary: '具体餐饮设施、位置与开放时间待核实。', dataStatus: 'pending' },
  { id: 'express-info', name: '校园快递信息', category: 'express', summary: '具体快递服务地点与取件时间待核实。', dataStatus: 'pending' },
  { id: 'medical-info', name: '校园医疗信息', category: 'medical', summary: '医疗服务地点、联系方式与服务时间待核实。', dataStatus: 'pending' },
  { id: 'study-info', name: '校园学习空间', category: 'study', summary: '自习空间及开放安排待核实。', dataStatus: 'pending' },
  { id: 'living-info', name: '校园生活设施', category: 'living', summary: '生活设施的具体项目与位置待核实。', dataStatus: 'pending' },
]
