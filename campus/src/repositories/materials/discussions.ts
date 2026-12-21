import { CommunityApiError } from '../community/contract'
import { apiError, cloudTransport, communityBackend, communityQaMode } from '../community/runtime'
import { isPlacePhotoCount, isPlacePhotoThumbnail, materialPlacePhotoLimit } from './place-photo-format.mjs'

export const materialDiscussionsAvailable = communityBackend === 'cloud'
  && import.meta.env?.VITE_MATERIAL_DISCUSSIONS_ENABLED === '1'
export const materialDiscussionReviewsAvailable = materialDiscussionsAvailable && communityQaMode
  && import.meta.env?.VITE_MATERIAL_DISCUSSION_REVIEWS_ENABLED === '1'

export interface MaterialDiscussionItem {
  id: string
  authorUserId: string
  authorName: string
  content: string
  createdAt: number
  rating?: number
  photoCount?: number
}

interface ReviewDetails { rating?: number, photos?: string[] }
interface ReviewUpload {
  digests: string[]
  isCurrent: () => boolean
  progress: (complete: number, total: number) => void
}
const autoPhotoLimit = 2

function validRating(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw apiError('INVALID_RESPONSE')
  return value as Record<string, unknown>
}

async function request(action: 'listMaterialDiscussions' | 'stageMaterialDiscussionPhoto' | 'createMaterialDiscussion' | 'removeMaterialDiscussion' | 'getMaterialDiscussionPhotos', input: object) {
  if (!materialDiscussionsAvailable)
    throw apiError('FORBIDDEN')
  const response = record(await cloudTransport(action, input))
  if (response.ok === false) {
    const bad = record(response.error)
    const error = apiError(String(bad.code))
    if ((action === 'createMaterialDiscussion' || action === 'stageMaterialDiscussionPhoto') && typeof bad.message === 'string' && bad.message.length <= 160)
      error.message = bad.message
    throw error
  }
  if (response.ok !== true)
    throw apiError('INVALID_RESPONSE')
  return record(response.data)
}

function isNetworkError(error: unknown): error is CommunityApiError {
  return error instanceof CommunityApiError && error.code === 'NETWORK_ERROR'
}

// Both writes replay the same clientRequestId. A lost final receipt must not restart photo staging.
async function writeReview(action: 'stageMaterialDiscussionPhoto' | 'createMaterialDiscussion', input: object, isCurrent?: () => boolean, photoNumber?: number) {
  try {
    return await request(action, input)
  }
  catch (error) {
    if (!isNetworkError(error) || (isCurrent && !isCurrent()))
      throw error
    await new Promise(resolve => setTimeout(resolve, 350))
    if (isCurrent && !isCurrent())
      throw error
    try {
      return await request(action, input)
    }
    catch (retryError) {
      if (isNetworkError(retryError)) {
        retryError.message = photoNumber
          ? `第 ${photoNumber} 张照片未上传，点「发布评价」可继续。`
          : '网络异常，未能确认评价是否发布。保留原内容，点「发布评价」重试。'
      }
      throw retryError
    }
  }
}

async function stagePhotos(materialId: string, clientRequestId: string, photos: string[], upload?: ReviewUpload) {
  const digests = upload?.digests ?? []
  upload?.progress(digests.length, photos.length)
  for (let index = digests.length; index < photos.length; index++) {
    if (upload && !upload.isCurrent())
      throw apiError('CONFLICT')
    const { digest } = await writeReview('stageMaterialDiscussionPhoto', { materialId, clientRequestId, index, photo: photos[index] }, upload?.isCurrent, index + 1)
    if (typeof digest !== 'string' || !/^[a-f\d]{64}$/u.test(digest))
      throw apiError('INVALID_RESPONSE')
    if (upload && !upload.isCurrent())
      throw apiError('CONFLICT')
    digests.push(digest)
    upload?.progress(digests.length, photos.length)
  }
  return [...digests]
}

async function discussionPhotos(materialId: string, discussionId: string, preview = false): Promise<string[]> {
  if (!materialDiscussionReviewsAvailable)
    throw apiError('FORBIDDEN')
  const { photos } = await request('getMaterialDiscussionPhotos', { materialId, discussionId, ...(preview && { preview: true }) })
  const limit = preview ? autoPhotoLimit : materialPlacePhotoLimit
  if (!Array.isArray(photos) || photos.length > limit || !photos.every(isPlacePhotoThumbnail))
    throw apiError('INVALID_RESPONSE')
  return photos
}

function item(value: unknown): MaterialDiscussionItem {
  const row = record(value)
  const { id, authorUserId, authorName, content, createdAt, rating, photoCount } = row
  if (typeof id !== 'string' || typeof authorUserId !== 'string' || typeof authorName !== 'string'
    || typeof content !== 'string' || typeof createdAt !== 'number' || !Number.isSafeInteger(createdAt) || createdAt < 0) {
    throw apiError('INVALID_RESPONSE')
  }
  if ((rating !== undefined && !validRating(rating)) || (photoCount !== undefined && !isPlacePhotoCount(photoCount)))
    throw apiError('INVALID_RESPONSE')
  return { id, authorUserId, authorName, content, createdAt, ...(rating !== undefined && { rating }), ...(photoCount !== undefined && { photoCount }) }
}

export const materialDiscussions = {
  async list(materialId: string, cursor?: string) {
    const result = await request('listMaterialDiscussions', { materialId, cursor })
    if (!Array.isArray(result.items) || typeof result.hasMore !== 'boolean'
      || (result.hasMore && (typeof result.cursor !== 'string' || !result.cursor))) {
      throw apiError('INVALID_RESPONSE')
    }
    return { items: result.items.map(item), cursor: result.hasMore ? String(result.cursor) : undefined }
  },
  async create(materialId: string, content: string, clientRequestId: string, review: ReviewDetails = {}, upload?: ReviewUpload) {
    const { rating, photos } = review
    if ((rating !== undefined || photos?.length) && !materialDiscussionReviewsAvailable)
      throw apiError('FORBIDDEN')
    if ((rating !== undefined && !validRating(rating)) || (photos && (photos.length > materialPlacePhotoLimit || !photos.every(isPlacePhotoThumbnail))))
      throw apiError('INVALID_INPUT')
    const stagedPhotoDigests = photos?.length ? await stagePhotos(materialId, clientRequestId, photos, upload) : undefined
    if (upload && !upload.isCurrent())
      throw apiError('CONFLICT')
    const input = {
      materialId,
      content,
      clientRequestId,
      ...(rating !== undefined && { rating }),
      ...(stagedPhotoDigests && { stagedPhotoDigests }),
    }
    const result = upload
      ? await writeReview('createMaterialDiscussion', input, upload.isCurrent)
      : await request('createMaterialDiscussion', input)
    if (typeof result.id !== 'string' || !result.id)
      throw apiError('INVALID_RESPONSE')
  },
  readPhotos: discussionPhotos,
  readPhotoPreview(materialId: string, discussionId: string) {
    return discussionPhotos(materialId, discussionId, true)
  },
  async remove(materialId: string, discussionId: string) {
    const result = await request('removeMaterialDiscussion', { materialId, discussionId })
    if (result.removed !== true)
      throw apiError('INVALID_RESPONSE')
  },
}
