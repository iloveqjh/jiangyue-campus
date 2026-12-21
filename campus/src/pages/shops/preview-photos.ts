import { getShopPreviewActor, shopPreviewEnabled, shopPreviewOrigin } from '../../repositories/shops'

interface SelectedPhoto { path: string, size: number }
const maxBytes = 2 * 1024 * 1024

export function choosePhotos(count: number): Promise<SelectedPhoto[]> {
  return new Promise((resolve, reject) => uni.chooseImage({
    count,
    sourceType: ['album', 'camera'],
    sizeType: ['compressed', 'original'],
    success(result) {
      const paths = typeof result.tempFilePaths === 'string' ? [result.tempFilePaths] : result.tempFilePaths
      const files = Array.isArray(result.tempFiles) ? result.tempFiles : [result.tempFiles]
      resolve(paths.slice(0, count).map((path, i) => ({ path, size: Number(files[i]?.size || 0) })))
    },
    fail: cause => /cancel/i.test(cause.errMsg) ? resolve([]) : reject(new Error('暂时无法选图，请重试。')),
  }))
}

async function imageBytes(photo: SelectedPhoto): Promise<string> {
  // #ifdef H5
  const img = new Image()
  img.src = photo.path
  await img.decode()
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height))
  canvas.width = Math.max(1, Math.round(img.width * scale))
  canvas.height = Math.max(1, Math.round(img.height * scale))
  const context = canvas.getContext('2d')
  if (!context)
    throw new Error('浏览器无法处理这张图片。')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1]
  // #endif
  // #ifdef MP-WEIXIN
  let path = photo.path
  if (photo.size > maxBytes) {
    const source = await new Promise<WechatMiniprogram.GetImageInfoSuccessCallbackResult>((resolve, reject) => wx.getImageInfo({ src: path, success: resolve, fail: reject }))
    const scaled = Math.min(1, 1600 / Math.max(source.width, source.height))
    path = await new Promise<string>((resolve, reject) => wx.compressImage({ src: photo.path, quality: 80, compressedWidth: Math.max(1, Math.round(source.width * scaled)), success: result => resolve(result.tempFilePath), fail: reject }))
  }
  return new Promise<string>((resolve, reject) => wx.getFileSystemManager().readFile({ filePath: path, encoding: 'base64', success: result => resolve(String(result.data)), fail: reject }))
  // #endif
}

function localPhotoRequest<T>(route: string, data: object, actor: string): Promise<T> {
  if (!shopPreviewEnabled)
    return Promise.reject(new Error('本机图评体验未开启。'))
  return new Promise((resolve, reject) => uni.request({
    url: `${shopPreviewOrigin}/__shops/${route}`,
    method: 'POST',
    header: { 'Content-Type': 'application/json', ...(shopPreviewOrigin && { 'X-JY-Shops-Preview': 'mini-devtools' }) },
    data: { action: 'shops', actor, ...data },
    success: ({ statusCode, data }) => statusCode === 200 ? resolve(data as T) : reject(new Error((data as { message?: string })?.message || '照片已失效或无法读取。')),
    fail: () => reject(new Error('无法连接本机图片体验服务。')),
  }))
}

export async function registerPhoto(storeId: string, photo: SelectedPhoto, actor: string) {
  const base64 = await imageBytes(photo)
  if (!base64 || base64.length > Math.ceil(maxBytes / 3) * 4)
    throw new Error('照片处理后仍超过 2 MB，请选择较小的图片。')
  return (await localPhotoRequest<{ token: string }>('upload-photo', { storeId, base64 }, actor)).token
}

export async function readPendingPhoto(reviewId: string, revision: number, index: number, ownStoreId?: string) {
  const { src } = await localPhotoRequest<{ src: string }>('pending-photo', { reviewId, revision, index, ...(ownStoreId && { own: true, storeId: ownStoreId }) }, getShopPreviewActor())
  return `${shopPreviewOrigin}${src}`
}
