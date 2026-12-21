import { apiError, cloudTransport } from '../community/runtime'
import { isPlacePhotoThumbnail, materialPlacePhotoLimit } from './place-photo-format.mjs'
import { materialProposalTrial } from './proposal-entry'

export const materialPlacePhotosEnabled = materialProposalTrial
  && import.meta.env?.VITE_MATERIAL_PLACE_PHOTOS_ENABLED === '1'

type PlacePhotoSelector = { proposalId: string, materialId?: never } | { materialId: string, proposalId?: never }

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw apiError('INVALID_RESPONSE')
  return value as Record<string, unknown>
}

export async function readMaterialPlacePhotos(selector: PlacePhotoSelector): Promise<string[]> {
  if (!materialPlacePhotosEnabled)
    throw apiError('FORBIDDEN')
  const response = record(await cloudTransport('getMaterialPlacePhotos', selector))
  if (response.ok === false)
    throw apiError(String(record(response.error).code))
  if (response.ok !== true)
    throw apiError('INVALID_RESPONSE')
  const photos = record(response.data).photos
  if (!Array.isArray(photos) || photos.length > materialPlacePhotoLimit || !photos.every(isPlacePhotoThumbnail))
    throw apiError('INVALID_RESPONSE')
  return photos
}
