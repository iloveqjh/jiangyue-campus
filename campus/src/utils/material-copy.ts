import { createCopyAction } from './clipboard'

export function createMaterialCopy<T>(
  current: () => T | undefined,
  refresh: () => Promise<void>,
  revision: () => number,
  visible: () => boolean,
) {
  const copy = createCopyAction()
  return (read: (material: T) => string | undefined) => {
    const displayed = current()
    if (!displayed || !read(displayed)?.trim())
      return
    let token = revision()
    return copy(async () => {
      const request = refresh()
      token = revision()
      await request
      const confirmed = current()
      return confirmed && read(confirmed)
    }, () => visible() && token === revision())
  }
}
