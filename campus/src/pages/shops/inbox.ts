import type { ShopReport, ShopReview } from '../../repositories/shops'
import { computed, ref, shallowRef } from 'vue'
import { uniqueById } from '../../utils/pagination'

interface Page<T> { items: T[], cursor?: string, hasMore: boolean }
type Read<T> = (cursor?: string) => Promise<Page<T>>

function next(page: Page<unknown> | undefined, seen: Set<string>) {
  if (!page?.hasMore)
    return
  if (!page.cursor || seen.has(page.cursor))
    throw new Error('列表有更新，请重新读取。')
  return page.cursor
}

// The two lists have independent cursors. Publish either both results or
// neither, so a failed second request cannot advance the first list twice.
export function useShopInbox(readReviews: Read<ShopReview> | undefined, readReports: Read<ShopReport>) {
  const reviews = shallowRef<ShopReview[]>([])
  const reports = shallowRef<ShopReport[]>([])
  const loading = ref(false)
  const ready = ref(false)
  const moreError = ref('')
  // A draft may stay mounted during a recheck, but must never be visible until it succeeds.
  const keepDraft = ref(false)
  const error = ref('')
  const reviewCursor = ref<string>()
  const reportCursor = ref<string>()
  const hasMore = computed(() => !!(reviewCursor.value || reportCursor.value))
  const reviewSeen = new Set<string>()
  const reportSeen = new Set<string>()
  let revision = 0

  function clear(forget = false) {
    revision++
    if (forget)
      keepDraft.value = false
    ready.value = false
    moreError.value = ''
    loading.value = false
    error.value = ''
    reviews.value = []
    reports.value = []
    reviewCursor.value = reportCursor.value = undefined
    reviewSeen.clear()
    reportSeen.clear()
  }

  async function load(more: boolean) {
    if (more && (loading.value || !hasMore.value))
      return
    if (!more)
      clear()
    const token = ++revision
    loading.value = true
    moreError.value = ''
    try {
      const [a, b] = await Promise.all([
        more && !reviewCursor.value ? undefined : readReviews?.(reviewCursor.value),
        more && !reportCursor.value ? undefined : readReports(reportCursor.value),
      ])
      if (revision !== token)
        return
      const nextReview = next(a, reviewSeen)
      const nextReport = next(b, reportSeen)
      if (a)
        reviews.value = uniqueById(reviews.value, a.items)
      if (b)
        reports.value = uniqueById(reports.value, b.items)
      reviewCursor.value = nextReview
      reportCursor.value = nextReport
      if (nextReview)
        reviewSeen.add(nextReview)
      if (nextReport)
        reportSeen.add(nextReport)
      ready.value = true
      keepDraft.value = true
    }
    catch (cause) {
      if (revision === token) {
        const network = (cause as { code?: string })?.code === 'NETWORK_ERROR'
        if (more && network) {
          moreError.value = '更多记录读取失败，请重试。'
          return
        }
        clear(!network)
        error.value = cause instanceof Error ? cause.message : '列表读取失败，请重试。'
      }
    }
    finally {
      if (revision === token)
        loading.value = false
    }
  }

  return { reviews, reports, loading, error, ready, keepDraft, moreError, hasMore, clear, reload: () => load(false), loadMore: () => load(true) }
}
