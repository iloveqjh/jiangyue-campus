import type { CommunityPost } from '../../types/community'

export interface FavoriteResolution {
  items: CommunityPost[]
  unavailableCount: number
}
export async function resolveFavoritePosts(ids: string[], getPost: (id: string) => Promise<CommunityPost | undefined>): Promise<FavoriteResolution> {
  const uniqueIds = [...new Set(ids)]
  async function getVisiblePost(id: string) {
    try {
      return await getPost(id)
    }
    catch (error) {
      if (error && typeof error === 'object' && 'code' in error && ['NOT_FOUND', 'POST_DELETED', 'POST_HIDDEN', 'FORBIDDEN'].includes(String(error.code)))
        return undefined
      throw error
    }
  }
  const resolved: (CommunityPost | undefined)[] = []
  for (let start = 0; start < uniqueIds.length; start += 4)
    resolved.push(...await Promise.all(uniqueIds.slice(start, start + 4).map(getVisiblePost)))
  return {
    items: resolved.filter((post): post is CommunityPost => post !== undefined),
    unavailableCount: resolved.filter(post => post === undefined).length,
  }
}
