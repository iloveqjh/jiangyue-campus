export class ReadSupersededError extends Error {
  readonly code = 'REQUEST_SUPERSEDED'
  constructor() {
    super('内容状态正在更新，本次读取尚未确认，请重试。')
    this.name = 'ReadSupersededError'
  }
}

// A cache invalidation is not an authoritative missing-object response.
// Re-read after it; publish or invalidate in synchronous callbacks so another
// microtask cannot change the generation between certification and cache writes.
export async function confirmedRead<T>(
  version: () => number,
  read: () => Promise<T>,
  accept?: (value: T) => void,
  reject?: (error: unknown) => void,
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const startedAt = version()
    let value: T
    try {
      value = await read()
    }
    catch (error) {
      if (startedAt !== version())
        continue
      reject?.(error)
      throw error
    }
    if (startedAt !== version())
      continue
    accept?.(value)
    return value
  }
  throw new ReadSupersededError()
}
