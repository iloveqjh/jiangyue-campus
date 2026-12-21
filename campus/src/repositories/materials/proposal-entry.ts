export const materialProposalKinds = {
  'affair': '校园办事或比赛',
  'course-resource': '学习资源',
  'service': '校园服务',
  'nearby': '江粤周边',
} as const

export type MaterialProposalKind = keyof typeof materialProposalKinds

export function isMaterialProposalKind(value: unknown): value is MaterialProposalKind {
  return typeof value === 'string' && Object.hasOwn(materialProposalKinds, value)
}

export function isPlaceProposal(kind: MaterialProposalKind): boolean {
  return kind === 'service' || kind === 'nearby'
}

const env = import.meta.env ?? {}
const backend = env.VITE_COMMUNITY_BACKEND || 'local'
export const materialProposalWorkshop = backend === 'local' && env.VITE_MATERIALS_WORKSHOP === '1'
export const materialProposalsEnabled = materialProposalWorkshop || (backend === 'cloud' && env.VITE_MATERIAL_PROPOSALS_ENABLED === '1')
export const materialProposalTrial = materialProposalsEnabled && backend === 'cloud'
  && env.VITE_COMMUNITY_QA_MODE === '1' && env.VITE_MATERIAL_PROPOSAL_TRIAL === '1'

export const materialProposalPage = '/pages/materials/propose'
export function materialProposalEntry(kind: MaterialProposalKind) {
  return `${materialProposalPage}?kind=${kind}`
}
