export const proposalWorkshopStorageKey = 'nanyue:material-proposals:workshop:v1'
export const proposalReviewChangedEvent = 'nanyue:proposal-review-changed'

export function notifyProposalReviewChanged() {
  uni.$emit?.(proposalReviewChangedEvent)
}

export function readWorkshopReviewPending() {
  const saved = uni.getStorageSync(proposalWorkshopStorageKey) as { rows?: Array<{ status?: string }> } | '' | undefined
  if (!saved)
    return false
  if (!Array.isArray(saved.rows))
    throw new Error('本机推荐记录暂时无法读取。')
  return saved.rows.some(row => row?.status === 'pending')
}
