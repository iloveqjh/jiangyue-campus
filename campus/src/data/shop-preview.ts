import type { CampusMaterial } from '../types/materials'
import stores from './shop-preview-stores.json' with { type: 'json' }

export const unboundShopMaterial = {
  id: 'material_initial_shop_preview_print',
  name: '合成纸舟打印点',
  location: '合成活动楼一层',
  category: 'living',
  dataStatus: 'demo',
  summary: '未绑定的合成店铺资料，可由负责人关联。',
  verifiedAt: '2026-12-02',
} as const

const shared = { state: 'published', applicableTo: '合成校区', revision: 1, createdAt: 0, updatedAt: 0 } as const
export const shopPreviewMaterials: CampusMaterial[] = stores.flatMap((store): CampusMaterial[] =>
  store.materialRefs.map((ref): CampusMaterial => {
    const common = { ...shared, id: ref.materialId }
    const content = { id: ref.materialId, name: store.name, location: store.location, verifiedAt: store.verifiedAt, summary: '本机点评的合成资料。' }
    return ref.kind === 'service'
      ? { ...common, kind: 'service', content: { ...content, category: 'dining', dataStatus: 'demo', openingText: store.hours } }
      : { ...common, kind: 'nearby', content: { ...content, category: 'food', source: '合成资料', suitableFor: '', reason: '', departurePoint: '', locationVerified: false, evidence: 'maintainer-visit' } }
  }))
shopPreviewMaterials.push({ ...shared, id: unboundShopMaterial.id, kind: 'service', content: unboundShopMaterial }, {
  ...shared,
  id: 'material_initial_shop_preview_study',
  kind: 'service',
  content: {
    id: 'material_initial_shop_preview_study',
    name: '合成安静自习区',
    category: 'study',
    dataStatus: 'demo',
    summary: '普通校园服务，可查看资料与纠错。',
  },
})
