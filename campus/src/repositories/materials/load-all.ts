import type { MaterialPage } from '../../types/materials'
import { campusMaterialDay } from './availability'

// Search loads the complete published material collection, independently of feed pagination.
export async function allMaterialPages<T extends { id: string }>(load: (cursor?: string) => Promise<MaterialPage<T>>, isCurrent?: () => boolean): Promise<T[]> {
  const items = new Map<string, T>()
  const seen = new Set<string>()
  let cursor: string | undefined
  if (isCurrent && !isCurrent())
    return []
  for (;;) {
    const result = await load(cursor)
    // A superseded reader must not use a stale page or start a new request.
    if (isCurrent && !isCurrent())
      return []
    result.items.forEach(item => items.set(item.id, item))
    if (!result.hasMore)
      return [...items.values()]
    if (!result.cursor || seen.has(result.cursor))
      throw new Error('资料分页返回异常，请重试。')
    cursor = result.cursor
    seen.add(cursor)
  }
}

export const materialDateChangedNotice = '读取期间校园日期发生变化，请重新读取资料。'
const materialCatalogChangedNotice = '读取期间校园资料有更新，请重新读取资料。'

// Only public materials are selected by campus day. Other paginated inboxes
// and management lists keep their existing cursor semantics.
export async function currentMaterialPages<T extends { id: string }>(load: (cursor?: string) => Promise<MaterialPage<T>>, isCurrent = () => true): Promise<{ items: T[], day: string }> {
  let notice = materialDateChangedNotice
  for (let attempt = 0; attempt < 2; attempt++) {
    const day = campusMaterialDay()
    let catalogVersion: string | undefined
    let catalogChanged = false
    try {
      const items = await allMaterialPages(async (cursor) => {
        const result = await load(cursor)
        catalogChanged = cursor !== undefined && catalogVersion !== result.catalogVersion
        catalogVersion = result.catalogVersion
        return result
      }, () => isCurrent() && !catalogChanged && campusMaterialDay() === day)
      if (!isCurrent() || (!catalogChanged && campusMaterialDay() === day))
        return { items, day }
    }
    catch (cause) {
      if (!isCurrent())
        return { items: [], day }
      if ((cause as { code?: string } | null)?.code !== 'CONFLICT')
        throw cause
    }
    notice = campusMaterialDay() === day ? materialCatalogChangedNotice : materialDateChangedNotice
  }
  throw new Error(notice)
}
