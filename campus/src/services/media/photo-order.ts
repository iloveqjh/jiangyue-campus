export function retainedPhotoKey(id: string) {
  return `saved:${id}`
}

export function queuedPhotoKey(id: string) {
  return `upload:${id}`
}

export function mergePhotoOrder(order: readonly string[], keys: readonly string[]) {
  const available = new Set(keys)
  return [...order.filter(key => available.delete(key)), ...available]
}

export function movePhotoTo<T>(rows: readonly T[], source: T, target: T): T[] | undefined {
  const from = rows.indexOf(source)
  const to = rows.indexOf(target)
  if (from < 0 || to < 0 || from === to)
    return
  const next = [...rows]
  next.splice(from, 1)
  next.splice(to, 0, source)
  return next
}
