import type { CampusMaterial } from '../../types/materials'
import { normalizeSearchText } from '../../utils/campus-query'
import { materialTitle } from '../../utils/nearby'

export function directoryQuery(input: string) {
  return input.normalize('NFKC').trim().replace(/[?!。！…]+$/u, '').trim()
}

// Build once per published snapshot, not once for every character typed.
export function createExactMaterialLookup(items: readonly CampusMaterial[]) {
  const ids = new Map<string, Set<string>>()
  for (const item of items) {
    if (item.state !== 'published')
      continue
    for (const name of [materialTitle(item), ...(item.content.aliases ?? [])]) {
      const key = normalizeSearchText(directoryQuery(name))
      if (!key)
        continue
      const matches = ids.get(key) ?? new Set<string>()
      matches.add(item.id)
      ids.set(key, matches)
    }
  }
  return (input: string): ReadonlySet<string> => ids.get(normalizeSearchText(directoryQuery(input))) ?? new Set<string>()
}
