import type { CommunityPost } from '../../types/community'
import { shopFeatureAvailable, shopRepository } from '../shops'

export type PostStoreLink = NonNullable<CommunityPost['linkedStore']>

export async function readPostStoreLinks(posts: ReadonlyArray<Pick<CommunityPost, 'storeId'>>) {
  const storeIds = [...new Set(posts.flatMap(post => post.storeId ? [post.storeId] : []))]
  const links = new Map<string, PostStoreLink>()
  if (!storeIds.length || !shopFeatureAvailable())
    return links
  for (let start = 0; start < storeIds.length; start += 50) {
    const page = await shopRepository.listStoreReferences(storeIds.slice(start, start + 50)).catch(() => undefined)
    for (const link of Array.isArray(page?.items) ? page.items : []) {
      if (typeof link?.id === 'string' && typeof link.name === 'string' && link.name.trim())
        links.set(link.id, { id: link.id, name: link.name })
    }
  }
  return links
}

export function withPostStoreLink(post: CommunityPost, link?: PostStoreLink) {
  if (link) {
    if (post.linkedStore?.id === link.id && post.linkedStore.name === link.name)
      return post
    return { ...post, linkedStore: link }
  }
  if (!post.linkedStore)
    return post
  const projected = { ...post }
  delete projected.linkedStore
  return projected
}
