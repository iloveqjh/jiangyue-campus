import type { Ref } from 'vue'
import type { ShopDraft } from './shop-drafts'
import { computed, ref, watch } from 'vue'

// Viewing the full photo requires a fresh read under the same admin and proposal.
export function useReviewPhotos(
  reviewingMaterial: Ref<ShopDraft['proposal']>,
  currentAdmin: () => () => boolean,
  enabled: boolean,
  readPhotos: (selector: { proposalId: string }) => Promise<string[]>,
) {
  const reviewPhotoCount = computed(() => enabled ? reviewingMaterial.value?.placePhotoCount ?? 0 : 0)
  const reviewPhotos = ref<string[]>([])
  const reviewPhotoLoading = ref(false)
  const reviewPhotoError = ref('')
  const publishPlacePhotos = ref<boolean>()
  let photoReadVersion = 0

  function clearReviewPhotos() {
    photoReadVersion++
    reviewPhotos.value = []
    reviewPhotoLoading.value = false
    reviewPhotoError.value = ''
    publishPlacePhotos.value = undefined
  }

  async function loadReviewPhotos() {
    const proposal = reviewingMaterial.value
    const stillMine = currentAdmin()
    if (!proposal || !reviewPhotoCount.value || !stillMine() || reviewPhotoLoading.value)
      return
    const sequence = ++photoReadVersion
    const current = () => photoReadVersion === sequence && stillMine() && reviewingMaterial.value?.id === proposal.id
    reviewPhotoLoading.value = true
    reviewPhotoError.value = ''
    reviewPhotos.value = []
    publishPlacePhotos.value = undefined
    try {
      const photos = await readPhotos({ proposalId: proposal.id })
      if (current()) {
        if (photos.length !== reviewPhotoCount.value)
          throw new Error('投稿照片已变更，请重新打开待审稿。')
        reviewPhotos.value = photos
      }
    }
    catch (cause) {
      if (current())
        reviewPhotoError.value = cause instanceof Error ? cause.message : '照片暂未读取，请重试。'
    }
    finally {
      if (current())
        reviewPhotoLoading.value = false
    }
  }

  async function recheckReviewPhotos() {
    const proposal = reviewingMaterial.value
    const sequence = photoReadVersion
    const valid = currentAdmin()
    if (!proposal || !reviewPhotoCount.value || !valid())
      return []
    try {
      const photos = await readPhotos({ proposalId: proposal.id })
      if (sequence !== photoReadVersion || !valid() || reviewingMaterial.value?.id !== proposal.id)
        return []
      if (photos.length !== reviewPhotoCount.value)
        throw new Error('投稿照片已变更，请重新打开待审稿。')
      return photos
    }
    catch (cause) {
      if (sequence === photoReadVersion && valid()) {
        clearReviewPhotos()
        reviewPhotoError.value = cause instanceof Error ? cause.message : '照片暂未读取，请重试。'
      }
      return []
    }
  }

  watch(() => [reviewingMaterial.value?.id, reviewingMaterial.value?.revision, reviewPhotoCount.value] as const, () => {
    clearReviewPhotos()
    void loadReviewPhotos()
  }, { flush: 'sync' })

  return {
    reviewPhotoCount,
    reviewPhotos,
    reviewPhotoLoading,
    reviewPhotoError,
    publishPlacePhotos,
    clearReviewPhotos,
    loadReviewPhotos,
    recheckReviewPhotos,
  }
}
