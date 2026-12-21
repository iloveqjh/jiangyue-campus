export const placePhotoPreviewLimit = 3
export const materialPlacePhotoLimit = 9
export const placePhotoThumbnailBytes = 72 * 1024
const thumbnailPrefix = 'data:image/jpeg;base64,'

export function isPlacePhotoThumbnail(value) {
  if (typeof value !== 'string' || !value.startsWith(thumbnailPrefix))
    return false
  const encoded = value.slice(thumbnailPrefix.length)
  if (encoded.length > Math.ceil(placePhotoThumbnailBytes / 3) * 4 || encoded.length % 4 !== 0)
    return false
  const size = encoded.length / 4 * 3 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0)
  return size <= placePhotoThumbnailBytes && /^\/9j\/[a-z\d+/]+={0,2}$/iu.test(encoded)
}

export function isPlacePhotoCount(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= materialPlacePhotoLimit
}
