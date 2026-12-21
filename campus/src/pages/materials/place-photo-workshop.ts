import { materialProposalWorkshop } from '../../repositories/materials/proposal-entry'
import { getWorkshopActor } from '../../repositories/materials/workshop-actor'
import { createPlacePhotoWorkshopStore } from './place-photo-preview'
import { readWorkshopPlacePhotoOwner } from './proposals'

const storageKey = 'campus.material-proposals.workshop-photos.v1'

export const placePhotoWorkshop = createPlacePhotoWorkshopStore({
  enabled: materialProposalWorkshop,
  actor: getWorkshopActor,
  owner: readWorkshopPlacePhotoOwner,
  read: () => uni.getStorageSync(storageKey),
  write: rows => rows.length ? uni.setStorageSync(storageKey, rows) : uni.removeStorageSync(storageKey),
})
