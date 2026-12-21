import type { CommunityRepository } from './contract'
import { createCloudCommunityRepository } from './cloud'
import { createLocalCommunityRepository } from './local'
import { createLocalModerationMock } from './local-moderation'
import { apiError, cloudTransport, communityEnvId } from './runtime'

// Vite folds this literal env access before the mini-program splits modules.
const backend = import.meta.env?.VITE_COMMUNITY_BACKEND || 'local'

export function createCommunityRepository(): CommunityRepository {
  if (backend === 'local') {
    return createLocalCommunityRepository(createLocalModerationMock(import.meta.env.VITE_COMMUNITY_MODERATION_MOCK || 'pass'), {
      lifecycle: import.meta.env.VITE_COMMUNITY_POST_LIFECYCLE_UI === '1',
      profileSetupRequired: true,
      trashRetentionMs: Number(import.meta.env.VITE_COMMUNITY_POST_TRASH_RETENTION_MS),
    })
  }
  if (backend === 'cloud')
    return createCloudCommunityRepository(cloudTransport, communityEnvId)
  throw apiError('CLOUD_NOT_CONFIGURED')
}

let singleton: CommunityRepository | undefined
export function getCommunityRepository(): CommunityRepository {
  return singleton ??= createCommunityRepository()
}
