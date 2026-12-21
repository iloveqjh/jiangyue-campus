export function createMaterialPlacePhotoRead(
  read: (selector: { materialId: string }) => Promise<string[]>,
  update: (photos: string[]) => void,
) {
  let revision = 0

  function clear() {
    revision++
    update([])
  }

  async function readCurrent(materialId: string, isCurrent: () => boolean, preview = false) {
    const token = ++revision
    if (!isCurrent()) {
      if (preview)
        update([])
      return []
    }
    let photos: string[] = []
    try {
      photos = await read({ materialId })
    }
    catch (cause) {
      if (token !== revision || !isCurrent())
        return []
      const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
      if (code === 'FORBIDDEN' || code === 'NOT_FOUND' || code === 'UNAUTHORIZED') {
        update([])
        return []
      }
      if (preview)
        throw new Error('照片暂时无法打开，请重试')
    }
    if (token !== revision || !isCurrent())
      return []
    if (!preview || !photos.length)
      update(photos)
    return photos
  }

  return { clear, readCurrent }
}
