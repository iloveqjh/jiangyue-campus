import type { FeedQuery } from '../repositories/community/contract'
import type { useCommunityStore } from '../stores/community'
import type { CommunityPost } from '../types/community'
import { reactive, watch } from 'vue'
import { historicalPost } from '../repositories/community/local-feed'
import { createQueryPageState, uniqueById } from './pagination'

const PROBE_INTERVAL = 60000

export function useCommunityFeedPage(store: ReturnType<typeof useCommunityStore>, getQuery: () => FeedQuery, { cachePosts = true } = {}) {
  const state = reactive({
    ...createQueryPageState<CommunityPost>(),
    pinned: [] as CommunityPost[],
    headToken: '',
    hasNew: false,
    restart: false,
  })
  let lastProbe = -Infinity
  let inFlightProbe: { revision: number, request: Promise<void> } | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let disposed = false

  function reset() {
    lastProbe = -Infinity
    inFlightProbe = undefined
    Object.assign(state, createQueryPageState<CommunityPost>(), {
      revision: state.revision + 1,
      pinned: [],
      headToken: '',
      hasNew: false,
      restart: false,
    })
  }
  function onError(error: unknown, revision: number) {
    if (disposed || revision !== state.revision)
      return
    store.handleAccountError(error)
    const restart = error && typeof error === 'object' && 'code' in error && error.code === 'CONFLICT'
    state.restart ||= !!restart
    if (restart) {
      state.items = []
      state.pinned = []
    }
    return error instanceof Error ? error.message : '暂时无法加载，请稍后重试。'
  }
  async function refresh() {
    if (disposed)
      return
    const revision = ++state.revision
    state.loading = true
    state.loadingMore = false
    state.error = ''
    try {
      const result = await store.fetchFeed(getQuery())
      if (disposed || revision !== state.revision)
        return
      state.items = uniqueById([], result.items)
      state.pinned = uniqueById([], result.pinned ?? [])
      state.headToken = result.headToken ?? ''
      state.nextCursor = result.cursor
      state.hasMore = result.hasMore
      state.hasNew = false
      state.restart = false
      state.loadMoreError = ''
      if (cachePosts)
        store.cacheFeedPosts([...state.items, ...state.pinned])
    }
    catch (error) {
      const message = onError(error, revision)
      if (message)
        state.error = message
    }
    finally {
      if (revision === state.revision)
        state.loading = false
    }
  }
  async function loadMore() {
    if (disposed || state.loading || state.loadingMore || state.restart || !state.nextCursor)
      return
    const revision = state.revision
    const cursor = state.nextCursor
    state.loadingMore = true
    state.loadMoreError = ''
    try {
      const result = await store.fetchFeed({ ...getQuery(), cursor })
      if (disposed || revision !== state.revision || cursor !== state.nextCursor)
        return
      const pinnedIds = new Set(state.pinned.map(post => post.id))
      state.items = uniqueById(state.items, result.items.filter(post => !pinnedIds.has(post.id)))
      state.nextCursor = result.cursor
      state.hasMore = result.hasMore
      if (cachePosts)
        store.cacheFeedPosts(result.items)
    }
    catch (error) {
      const message = onError(error, revision)
      if (message)
        state.loadMoreError = message
    }
    finally {
      if (revision === state.revision)
        state.loadingMore = false
    }
  }
  function probe() {
    if (disposed || state.loading || state.restart || !state.headToken)
      return
    const revision = state.revision
    if (inFlightProbe?.revision === revision)
      return inFlightProbe.request
    const now = Date.now()
    if (now - lastProbe < PROBE_INTERVAL)
      return
    lastProbe = now
    const request = store.probeFeed({ query: getQuery(), headToken: state.headToken })
      .then((result) => {
        if (inFlightProbe?.request === request && revision === state.revision)
          state.hasNew = result.hasNew
      })
      .catch((error) => {
        if (inFlightProbe?.request === request)
          onError(error, revision)
      })
      .finally(() => {
        if (inFlightProbe?.request === request)
          inFlightProbe = undefined
      })
    inFlightProbe = { revision, request }
    return request
  }
  function hide() {
    clearInterval(timer)
    timer = undefined
    lastProbe = -Infinity
    inFlightProbe = undefined
  }
  function show(force = false) {
    if (!store.feedV2Enabled || disposed)
      return
    if (!timer)
      timer = setInterval(() => void probe(), PROBE_INTERVAL)
    if (!force && state.loading)
      return
    return force || !state.headToken ? refresh() : probe()
  }
  const stop = watch(() => {
    const q = getQuery()
    return JSON.stringify([q.type, q.context?.type, q.context?.id, q.mine, q.view, q.limit, store.accountRevision])
  }, reset, { flush: 'sync' })
  const stopIdentity = watch(() => store.currentUser?.id, () => {
    if (store.loaded)
      reset()
  }, { flush: 'sync' })
  const stopEvents = watch(() => store.feedPostEvent, (event) => {
    if (!store.feedV2Enabled || !event)
      return
    const { id, post } = event
    const visible = post && historicalPost(post, Date.now()) === (getQuery().view === 'history')
    function updateDisplayed(items: CommunityPost[]) {
      const index = items.findIndex(item => item.id === id)
      if (index < 0)
        return false
      if (post && visible)
        items[index] = { ...post, pinned: items[index]!.pinned }
      else
        items.splice(index, 1)
      return true
    }
    const inList = updateDisplayed(state.items)
    const inPinned = updateDisplayed(state.pinned)
    if (event.refresh && (post || inList || inPinned)) {
      state.revision++
      state.loading = false
      state.loadingMore = false
      state.restart = true
    }
  }, { flush: 'sync' })
  function dispose() {
    disposed = true
    hide()
    reset()
    stop()
    stopIdentity()
    stopEvents()
  }
  return { state, show, hide, dispose, refresh, loadMore }
}
