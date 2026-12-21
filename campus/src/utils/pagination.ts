export interface QueryPageState<T> {
  items: T[]
  nextCursor?: string
  hasMore: boolean
  loading: boolean
  loadingMore: boolean
  error: string
  loadMoreError: string
  revision: number
}

export function createQueryPageState<T>(): QueryPageState<T> {
  return { items: [], hasMore: true, loading: false, loadingMore: false, error: '', loadMoreError: '', revision: 0 }
}

export function postQueryKey(query: { mine?: boolean, context?: { type: string, id: string }, type?: string, storeId?: string } = {}): string {
  if (query.storeId)
    return JSON.stringify(['store', query.storeId, !!query.mine, query.context?.type, query.context?.id, query.type])
  if (query.mine)
    return 'mine'
  if (query.context)
    return `context:${query.context.type}:${query.context.id}`
  if (query.type)
    return `category:${query.type}`
  return 'default'
}

export function isPageRequestCurrent<T>(state: QueryPageState<T>, revision: number, cursor?: string): boolean {
  return revision === state.revision && (cursor === undefined || cursor === state.nextCursor)
}

export function uniqueById<T extends { id: string }>(current: T[], incoming: T[]): T[] {
  const items = [...current]
  const indexes = new Map(items.map((item, index) => [item.id, index]))
  for (const item of incoming) {
    const index = indexes.get(item.id)
    if (index === undefined) {
      indexes.set(item.id, items.length)
      items.push(item)
    }
    else {
      items[index] = item
    }
  }
  return items
}
