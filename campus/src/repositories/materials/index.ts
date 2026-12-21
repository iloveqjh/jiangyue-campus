import { CAMPUS_SERVICE_MATERIALS } from '../../data/campus-services'
import { NEARBY_PREVIEW_MATERIALS } from '../../data/nearby-preview'
import { shopPreviewMaterials } from '../../data/shop-preview'
import { apiError, cloudTransport } from '../community/runtime'
import { shopPreviewEnabled } from '../shops'
import { createCloudMaterialsRepository } from './cloud'
import { createLocalMaterialsRepository } from './local'
import { createWorkshopRepository } from './workshop'

const backend = import.meta.env?.VITE_COMMUNITY_BACKEND || 'local'
export const materialsPreviewEnabled = !!import.meta.env?.DEV && import.meta.env?.VITE_MATERIALS_PREVIEW === 'isolated-nearby' && backend === 'local'
function createMaterialsRepository() {
  if (backend === 'local') {
    const shopFixtures = shopPreviewEnabled ? shopPreviewMaterials : []
    const nearbyFixtures = materialsPreviewEnabled ? NEARBY_PREVIEW_MATERIALS : []
    const local = createLocalMaterialsRepository([...shopFixtures, ...nearbyFixtures], [...CAMPUS_SERVICE_MATERIALS, ...shopFixtures])
    return import.meta.env?.VITE_MATERIALS_WORKSHOP === '1' ? createWorkshopRepository(local) : local
  }
  if (backend === 'cloud')
    return createCloudMaterialsRepository(cloudTransport)
  return createCloudMaterialsRepository(() => Promise.reject(apiError('CLOUD_NOT_CONFIGURED')))
}

export const materialsRepository = createMaterialsRepository()
