import { defineStore } from 'pinia'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { cloudTransport } from '../repositories/community/runtime'
import { materialProposalsEnabled, materialProposalWorkshop } from '../repositories/materials/proposal-entry'
import { proposalReviewChangedEvent, readWorkshopReviewPending } from '../repositories/materials/proposal-review-state'
import { getWorkshopActor } from '../repositories/materials/workshop-actor'
import { useCommunityStore } from './community'

const reviewPollMs = 30_000

export const useProposalReviewBadge = defineStore('proposal-review-badge', () => {
  const community = useCommunityStore()
  const foreground = ref(false)
  const hasPending = ref(false)
  const authorized = computed(() => {
    if (!materialProposalsEnabled)
      return ''
    if (materialProposalWorkshop)
      return getWorkshopActor() === 'maintainer' ? 'workshop' : ''
    return community.backendMode === 'cloud' && community.accountState === 'active' && community.currentUser.role === 'admin'
      ? `${community.accountRevision}:${community.currentUser.id}`
      : ''
  })
  let revision = 0
  let inFlight: Promise<void> | undefined

  function invalidate() {
    revision++
    inFlight = undefined
  }

  function refresh(force = false): Promise<void> {
    const account = authorized.value
    if (!account)
      return Promise.resolve()
    if (inFlight && !force)
      return inFlight
    const ticket = ++revision
    const current = () => ticket === revision && account === authorized.value
    const request = Promise.resolve().then(async () => {
      if (!current())
        return
      if (materialProposalWorkshop) {
        hasPending.value = readWorkshopReviewPending()
        return
      }
      const result = await cloudTransport('getMaterialProposalReviewBadge', {}) as { ok?: boolean, data?: { hasPending?: unknown }, error?: { code?: string } } | undefined
      if (!current())
        return
      if (result?.ok === true && typeof result.data?.hasPending === 'boolean')
        hasPending.value = result.data.hasPending
      else if (result?.ok === false && ['FORBIDDEN', 'UNAUTHORIZED', 'ACCOUNT_REQUIRED', 'ACCOUNT_DELETING'].includes(result.error?.code || ''))
        hasPending.value = false
    }).catch(() => { /* Keep the last confirmed state across transient failures. */ }).finally(() => {
      if (inFlight === request)
        inFlight = undefined
    })
    inFlight = request
    return request
  }

  function refreshAfterReview() {
    void refresh(true)
  }

  watch(authorized, () => {
    invalidate()
    hasPending.value = false
  }, { flush: 'sync' })
  watch(() => foreground.value && authorized.value, (active, _, onCleanup) => {
    if (!active)
      return
    void refresh()
    if (materialProposalWorkshop)
      return
    const poll = setInterval(() => void refresh(), reviewPollMs)
    onCleanup(() => clearInterval(poll))
  }, { flush: 'sync' })

  if (materialProposalWorkshop)
    uni.$on?.(proposalReviewChangedEvent, refreshAfterReview)
  onScopeDispose(() => {
    invalidate()
    if (materialProposalWorkshop)
      uni.$off?.(proposalReviewChangedEvent, refreshAfterReview)
  })

  function setForeground(active: boolean) {
    foreground.value = active
    if (!active)
      invalidate()
  }

  return { hasPending, refresh, refreshAfterReview, setForeground }
})
