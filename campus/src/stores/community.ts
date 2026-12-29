import type { FeedQuery, PostDeleteDecision, PostLifecycleInput, PostQuery, ReportInput } from '../repositories/community/contract'
import type { CampusContext, CommunityComment, CommunityPost, CommunityReport, CommunityUser, PostInput, PostStatus, PostType } from '../types/community'
import type { QueryPageState } from '../utils/pagination'
import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import { COMMUNITY_USERS } from '../data/community'
import { getCommunityRepository } from '../repositories/community'
import { clientRequestId } from '../repositories/community/contract'
import { resolveFavoritePosts } from '../repositories/community/favorites'
import { historicalPost } from '../repositories/community/local-feed'
import { apiError } from '../repositories/community/runtime'
import { normalizeCampusContext } from '../utils/campus-context'
import { confirmedRead, ReadSupersededError } from '../utils/confirmed-read'
import { createQueryPageState, isPageRequestCurrent, postQueryKey, uniqueById } from '../utils/pagination'
import { createCommunityAccount } from './community-account'
import { createCommunityComments } from './community-comments'

export const COMMUNITY_STORAGE_KEY = 'nanyue:community:v1'
export const useCommunityStore = defineStore('community', () => {
  const repository = getCommunityRepository()
  const posts = ref<CommunityPost[]>([])
  const interactionIssue = ref('')
  const interactionRecoveryPending = ref(false)
  const postQueries = reactive<Record<string, QueryPageState<CommunityPost>>>({})
  const publicCacheRevision = ref(0)
  const feedPostEvent = ref<{ id: string, post?: CommunityPost, refresh?: boolean }>()
  const feedV2Enabled = !!repository.feedV2Enabled && !!repository.listFeedV2 && !!repository.probeFeedV2
  const postLifecycleEnabled = feedV2Enabled && !!repository.postLifecycleEnabled && !!repository.changePostLifecycle
  const postTrashEnabled = postLifecycleEnabled && !!repository.postTrashEnabled
  const pendingPublishContext = ref<CampusContext>()
  const pendingPublishChannel = ref<PostType | 'all'>()
  const pendingCampusChannel = ref<PostType>()
  const publishedPostId = ref('')
  const reports = ref<CommunityReport[]>([])
  const reportsCursor = ref<string>()
  const reportsHasMore = ref(false)
  const favorites = reactive({ items: [] as CommunityPost[], loading: false, loadingMore: false, hasMore: false, error: '', loadMoreError: '', unavailableCount: 0 })
  let reportsRevision = 0
  let reportsLoadingMore = false
  let favoritesRevision = 0
  let favoriteIdsRemaining: string[] = []
  let favoriteReadCount = 0
  const postVersions = new Map<string, number>()
  const loading = computed(() => Object.values(postQueries).some(state => state.loading || state.loadingMore))

  const session = createCommunityAccount(repository, { resetAccountCaches, syncInteractionState, forgetPost, beginPublicRefresh })
  const { account, message, mutate } = session
  const { accountRevision, accountState, currentUser, handleAccountError, initialize, loaded, ownDataBusy } = account
  const commentCache = createCommunityComments(repository, session, {
    postVersions,
    postVersion,
    forgetPost,
    invalidatePostReads,
    beginPublicRefresh,
    loadPost,
  })
  const { comments, commentCountIssues } = commentCache.replies

  function resetAccountCaches() {
    beginPublicRefresh()
    for (const key of Object.keys(postQueries)) {
      postQueries[key]!.revision++
      delete postQueries[key]
    }
    reports.value = []
    reportsRevision++
    reportsCursor.value = undefined
    reportsHasMore.value = false
    favoritesRevision++
    favorites.loading = false
    favorites.loadingMore = false
    favorites.loadMoreError = ''
    favoriteReadCount = 0
    favorites.error = ''
    favorites.unavailableCount = 0
    pendingPublishContext.value = undefined
    pendingPublishChannel.value = undefined
    pendingCampusChannel.value = undefined
    publishedPostId.value = ''
    interactionIssue.value = ''
    commentCache.clearPending()
  }

  function postVersion(id: string) {
    if (!postVersions.has(id))
      postVersions.set(id, 0)
    return postVersions.get(id)!
  }
  function getPostQuery(query: PostQuery = {}) {
    const key = postQueryKey(query)
    if (!postQueries[key])
      postQueries[key] = createQueryPageState<CommunityPost>()
    return postQueries[key]!
  }
  function cachePosts(items: CommunityPost[]) {
    posts.value = uniqueById(posts.value, items)
    for (const post of items) {
      if (Number.isSafeInteger(post.commentCount) && post.commentCount! >= 0)
        delete commentCountIssues[post.id]
    }
  }
  function forgetPost(id: string) {
    postVersions.set(id, (postVersions.get(id) ?? 0) + 1)
    posts.value = posts.value.filter(post => post.id !== id)
    commentCache.forgetPostComments(id)
    favorites.items = favorites.items.filter(post => post.id !== id)
    Object.values(postQueries).forEach((state) => {
      state.revision++
      state.loading = false
      state.loadingMore = false
      state.items = state.items.filter(post => post.id !== id)
    })
    feedPostEvent.value = { id, refresh: true }
  }
  function beginPublicRefresh() {
    // Invalidate old evidence at request start, never on another query's return.
    // Concurrent first-page reads keep their identity and re-confirm if needed.
    postVersions.forEach((version, id) => postVersions.set(id, version + 1))
    posts.value = []
    commentCache.clearPages()
    favorites.items = []
    setRemainingFavorites([])
    Object.values(postQueries).forEach((state) => {
      state.items = []
      state.nextCursor = undefined
      if (!state.loading) {
        state.revision++
        state.hasMore = false
        state.loadingMore = false
      }
    })
    publicCacheRevision.value++
  }
  function setPublishedPost(post: CommunityPost) {
    publishedPostId.value = post.id
    remember(post)
    const state = getPostQuery()
    state.items = uniqueById([post], state.items)
  }
  function consumePublishedPost() {
    const id = publishedPostId.value
    publishedPostId.value = ''
    return id
  }
  function remember(post: CommunityPost) {
    const existing = getPost(post.id)
    if (existing && ((post.editRevision ?? 0) < (existing.editRevision ?? 0) || Date.parse(post.updatedAt || post.createdAt) < Date.parse(existing.updatedAt || existing.createdAt)))
      return existing
    cachePosts([post])
    Object.values(postQueries).forEach((state) => {
      const index = state.items.findIndex(item => item.id === post.id)
      if (index >= 0)
        state.items[index] = post
    })
    const favoriteIndex = favorites.items.findIndex(item => item.id === post.id)
    if (favoriteIndex >= 0)
      favorites.items[favoriteIndex] = post
    feedPostEvent.value = { id: post.id, post }
    return post
  }
  function syncInteractionState() {
    const previousIssue = interactionIssue.value
    interactionIssue.value = repository.localInteractions?.issue() ?? ''
    if (interactionIssue.value) {
      favorites.items = []
      setRemainingFavorites([])
      favorites.unavailableCount = 0
      favorites.error = interactionIssue.value
    }
    else if (favorites.error === previousIssue) {
      favorites.error = ''
    }
    if (repository.localInteractions) {
      for (const post of [...posts.value])
        remember(repository.localInteractions.apply(post))
    }
  }
  async function retryInteractions() {
    if (interactionRecoveryPending.value)
      return
    interactionRecoveryPending.value = true
    try {
      await initialize()
      repository.localInteractions?.retry()
      syncInteractionState()
      if (interactionIssue.value)
        throw new Error(interactionIssue.value)
      await loadFavorites()
    }
    finally {
      interactionRecoveryPending.value = false
    }
  }
  async function resetInteractions() {
    if (interactionRecoveryPending.value || !repository.localInteractions)
      return
    interactionRecoveryPending.value = true
    try {
      await initialize()
      const backupKey = repository.localInteractions.backup()
      const result = await uni.showModal({
        title: '重置本机点赞和收藏？',
        content: '已保存并校验原始标记备份。确认后将清空本机点赞和收藏，公共社区内容不受影响。备份会保留在本机，请勿清理应用数据。',
        confirmText: '确认重置',
      })
      if (!result.confirm)
        return
      try {
        repository.localInteractions.reset(backupKey)
      }
      finally {
        syncInteractionState()
      }
      await loadFavorites()
    }
    finally {
      interactionRecoveryPending.value = false
    }
  }

  async function fetchFeed(query: FeedQuery) {
    await initialize()
    if (!repository.listFeedV2)
      throw apiError('FORBIDDEN')
    return repository.listFeedV2(query)
  }
  async function fetchHomeRecentPosts(limit: number, now = Date.now(), isCurrent = () => true) {
    const revision = accountRevision.value
    try {
      await initialize()
      const identity = currentUser.value.id
      function assertReadCurrent() {
        if (!isCurrent() || revision !== accountRevision.value || identity !== currentUser.value.id || accountState.value !== 'active' || ownDataBusy.value)
          throw new ReadSupersededError()
      }
      assertReadCurrent()
      const page = await repository.listPosts({ limit })
      assertReadCurrent()
      const recent = page.items.slice(0, limit).filter(post => !historicalPost(post, now))
      // Preserve the former 20-post search window when recent rows have expired.
      const remaining = 20 - limit
      if (recent.length >= limit || !page.hasMore || !page.cursor || remaining <= 0)
        return recent
      const more = await repository.listPosts({ cursor: page.cursor, limit: remaining })
      assertReadCurrent()
      return uniqueById(recent, more.items.slice(0, remaining).filter(post => !historicalPost(post, now))).slice(0, limit)
    }
    catch (error) {
      if (revision === accountRevision.value && isCurrent())
        handleAccountError(error)
      throw error
    }
  }
  async function probeFeed(input: { query: FeedQuery, headToken: string }) {
    await initialize()
    if (!repository.probeFeedV2)
      throw apiError('FORBIDDEN')
    return repository.probeFeedV2(input)
  }
  async function changePostLifecycle(input: PostLifecycleInput) {
    if (!repository.changePostLifecycle)
      throw apiError('FORBIDDEN')
    try {
      const result = await mutate(() => repository.changePostLifecycle!(input))
      if (result.post) {
        acceptPostMutation(result.post)
        feedPostEvent.value = { id: input.postId, post: result.post, refresh: true }
      }
      else {
        forgetPost(input.postId)
      }
      return result
    }
    catch (error) {
      handleAccountError(error)
      throw error
    }
  }
  async function loadMyTrashedPosts(input: { cursor?: string, limit?: number } = {}) {
    if (!postTrashEnabled || !repository.listMyTrashedPosts)
      throw apiError('FORBIDDEN')
    await initialize()
    const revision = accountRevision.value
    const identity = currentUser.value.id
    try {
      const page = await repository.listMyTrashedPosts(input)
      if (revision !== accountRevision.value || identity !== currentUser.value.id || accountState.value !== 'active' || ownDataBusy.value)
        throw new ReadSupersededError()
      return page
    }
    catch (error) {
      if (revision === accountRevision.value && identity === currentUser.value.id)
        handleAccountError(error)
      throw error
    }
  }
  async function load(query: PostQuery = {}, stillSelected = () => true) {
    // Public query caches never receive recovery summaries.
    const state = getPostQuery(query)
    const revision = ++state.revision
    state.loading = true
    state.loadingMore = false
    state.error = ''
    state.loadMoreError = ''
    state.nextCursor = undefined
    beginPublicRefresh()
    try {
      await initialize()
      // Other open views still re-confirm after a public refresh. A superseded
      // wall tab must not start a second read when its previous response lands.
      const current = () => isPageRequestCurrent(state, revision) && stillSelected()
      await confirmedRead(() => publicCacheRevision.value, async () => current() ? repository.listPosts({ ...query, cursor: undefined }) : undefined, (result) => {
        if (!result || !current())
          return
        state.items = uniqueById([], result.items)
        state.nextCursor = result.cursor
        state.hasMore = result.hasMore
        cachePosts(result.items)
      })
    }
    catch (error) {
      if (isPageRequestCurrent(state, revision))
        state.error = message(error)
      throw error
    }
    finally {
      if (isPageRequestCurrent(state, revision))
        state.loading = false
    }
  }
  async function loadMore(query: PostQuery = {}) {
    const state = getPostQuery(query)
    if (!state.hasMore || state.loading || state.loadingMore)
      return
    const revision = state.revision
    const cursor = state.nextCursor
    state.loadingMore = true
    state.loadMoreError = ''
    try {
      const result = await repository.listPosts({ ...query, cursor })
      if (isPageRequestCurrent(state, revision, cursor)) {
        state.items = uniqueById(state.items, result.items)
        state.nextCursor = result.cursor
        state.hasMore = result.hasMore
        cachePosts(result.items)
      }
    }
    catch (error) {
      if (isPageRequestCurrent(state, revision))
        state.loadMoreError = message(error)
      throw error
    }
    finally {
      if (isPageRequestCurrent(state, revision))
        state.loadingMore = false
    }
  }
  async function loadContext(context: CampusContext) {
    await load({ context: normalizeCampusContext(context) })
  }
  async function loadPost(id: string) {
    const account = accountRevision.value
    await initialize()
    if (account !== accountRevision.value)
      throw new ReadSupersededError()
    postVersions.set(id, postVersion(id) + 1)
    return confirmedRead(() => account === accountRevision.value ? postVersion(id) : -1, () => {
      if (account !== accountRevision.value)
        throw new ReadSupersededError()
      return repository.getPost(id)
    }, (post) => {
      if (post) {
        remember(post)
        delete commentCountIssues[id]
      }
      else {
        forgetPost(id)
      }
    }, (error) => {
      if (error && typeof error === 'object' && 'code' in error && ['NOT_FOUND', 'FORBIDDEN', 'POST_DELETED', 'POST_HIDDEN'].includes(String(error.code)))
        forgetPost(id)
    })
  }

  function setRemainingFavorites(ids: string[]) {
    favoriteIdsRemaining = ids
    favorites.hasMore = ids.length > 0
  }
  async function readFavoritePage(more: boolean, size: number) {
    if (more && (!favorites.hasMore || favorites.loading || favorites.loadingMore))
      return favorites.items
    const revision = ++favoritesRevision
    favorites.loading = !more
    favorites.loadingMore = more
    if (!more)
      favorites.error = ''
    favorites.loadMoreError = ''
    try {
      await initialize()
      if (revision !== favoritesRevision)
        return favorites.items
      if (interactionIssue.value) {
        repository.localInteractions?.retry()
        syncInteractionState()
      }
      const ids = more ? favoriteIdsRemaining : [...new Set(repository.favoriteIds())]
      const page = ids.slice(0, size)
      const versions = new Map(page.map(id => [id, postVersion(id)]))
      const result = await resolveFavoritePosts(page, id => revision === favoritesRevision ? repository.getPost(id) : Promise.resolve(undefined))
      if (revision === favoritesRevision && (!more || ids === favoriteIdsRemaining)) {
        const visible = result.items.filter(post => versions.get(post.id) === (postVersions.get(post.id) ?? 0)).map(remember)
        favorites.items = more ? uniqueById(favorites.items, visible) : visible
        favorites.unavailableCount = (more ? favorites.unavailableCount : 0) + result.unavailableCount
        favoriteReadCount = (more ? favoriteReadCount : 0) + page.length
        setRemainingFavorites(ids.slice(page.length))
      }
      return favorites.items
    }
    catch (error) {
      if (revision === favoritesRevision) {
        if (more)
          favorites.loadMoreError = message(error)
        else
          favorites.error = message(error)
      }
      throw error
    }
    finally {
      if (revision === favoritesRevision) {
        favorites.loading = false
        favorites.loadingMore = false
      }
    }
  }
  function loadFavorites(keepPageCount = false) {
    return readFavoritePage(false, keepPageCount ? Math.max(favoriteReadCount, 12) : 12)
  }
  function loadMoreFavorites() {
    return readFavoritePage(true, 12)
  }

  function getPost(id: string) {
    return posts.value.find(post => post.id === id)
  }
  function getPosts(query: PostQuery = {}) {
    return getPostQuery(query).items
  }
  function getPostsByContext(context: CampusContext) {
    const value = normalizeCampusContext(context)
    return value ? getPosts({ context: value }) : []
  }
  // Older replies may only have an author ID. Share the lookup between
  // cards instead of scanning the entire wall for each visible byline.
  function authors(rows: (CommunityPost | CommunityComment)[]) {
    const byId = new Map<string, CommunityUser | undefined>()
    for (const row of rows) {
      if (!byId.has(row.authorId))
        byId.set(row.authorId, row.author)
    }
    return byId
  }
  const postAuthors = computed(() => authors(posts.value))
  const commentAuthors = computed(() => authors(comments.value))
  function getUser(id: string) {
    return (id === currentUser.value.id ? currentUser.value : undefined) || postAuthors.value.get(id) || commentAuthors.value.get(id) || COMMUNITY_USERS.find(user => user.id === id) || { id, nickname: '同学', profileSource: 'self_reported' as const }
  }

  async function createPost(input: PostInput, requestId = clientRequestId()) {
    return mutate(() => repository.createPost(input, requestId), acceptPostMutation)
  }
  async function closePostDraftRequest(requestId: string) {
    if (!repository.closePostDraftRequest)
      throw apiError('FORBIDDEN')
    return mutate(() => repository.closePostDraftRequest!(requestId))
  }
  async function updatePost(id: string, input: PostInput, expectedRevision: number, expectedMediaAssetIds?: string[]) {
    return mutate(() => repository.updatePost(id, input, expectedRevision, expectedMediaAssetIds), acceptPostMutation)
  }
  async function deletePost(id: string, expected: PostDeleteDecision) {
    const account = accountRevision.value
    try {
      await mutate(() => repository.deletePost(id, expected), () => forgetPost(id))
    }
    catch (error) {
      if (account === accountRevision.value && error && typeof error === 'object' && 'code' in error && error.code === 'DELETION_IN_PROGRESS')
        forgetPost(id)
      throw error
    }
  }
  async function setPostStatus(id: string, status: PostStatus) {
    acceptPostMutation(await mutate(() => repository.setPostStatus(id, status)))
  }
  function invalidatePostReads(id: string) {
    postVersions.set(id, postVersion(id) + 1)
    Object.values(postQueries).forEach((state) => {
      state.revision++
      state.loading = false
      state.loadingMore = false
    })
  }
  function acceptPostMutation(post: CommunityPost) {
    invalidatePostReads(post.id)
    return remember(post)
  }
  async function toggleInteraction(id: string, field: 'likedBy' | 'favoritedBy') {
    const revision = accountRevision.value
    const result = await repository.toggleInteraction(id, field)
    if (revision !== accountRevision.value)
      throw new ReadSupersededError()
    const post = acceptPostMutation(result)
    if (field === 'favoritedBy') {
      ++favoritesRevision
      favorites.loading = false
      favorites.loadingMore = false
      setRemainingFavorites(favoriteIdsRemaining.filter(key => key !== id))
      favorites.items = post.favoritedBy.includes(currentUser.value.id) ? uniqueById(favorites.items, [post]) : favorites.items.filter(item => item.id !== id)
    }
    return post
  }

  async function report(input: ReportInput) {
    return repository.report(input)
  }
  async function loadReports(status: 'open' | 'resolved' = 'open') {
    const revision = ++reportsRevision
    reportsLoadingMore = false
    await initialize()
    const result = await repository.listReports(undefined, status)
    if (revision === reportsRevision) {
      reports.value = result.items
      reportsCursor.value = result.cursor
      reportsHasMore.value = result.hasMore
    }
    return result
  }
  async function loadMoreReports() {
    if (!reportsHasMore.value || reportsLoadingMore)
      return
    const revision = reportsRevision
    const cursor = reportsCursor.value
    reportsLoadingMore = true
    try {
      const result = await repository.listReports(cursor, 'open')
      if (revision === reportsRevision && cursor === reportsCursor.value) {
        reports.value = uniqueById(reports.value, result.items)
        reportsCursor.value = result.cursor
        reportsHasMore.value = result.hasMore
      }
    }
    finally {
      if (revision === reportsRevision)
        reportsLoadingMore = false
    }
  }
  async function resolveReport(reportId: string, action: 'dismiss' | 'hide', adminNote?: string) {
    const resolved = await mutate(() => repository.resolveReport(reportId, action, adminNote))
    ++reportsRevision
    reportsLoadingMore = false
    reports.value = reports.value.filter(item => item.id !== resolved.id)
    // Local offsets shift when open rows are resolved. Restart at the head and
    // merge by ID, including when a concurrently loaded page was invalidated.
    if (repository.mode === 'local' && reportsHasMore.value)
      reportsCursor.value = undefined
    reports.value.forEach((item) => {
      if (item.targetType === resolved.targetType && item.targetId === resolved.targetId)
        item.target = resolved.target
    })
    const hidden = resolved.resolution === 'content_hidden' || resolved.resolution === 'already_hidden' || resolved.resolution === 'content_unavailable'
    if (hidden && resolved.target.visibility !== 'active') {
      if (resolved.targetType === 'post') {
        forgetPost(resolved.targetId)
      }
      else {
        const comment = comments.value.find(item => item.id === resolved.targetId)
        if (comment)
          forgetPost(comment.postId)
      }
    }
    return resolved
  }
  function openChannelPublisher(channel: PostType | 'all') {
    pendingPublishContext.value = undefined
    pendingPublishChannel.value = channel
    uni.switchTab({
      url: '/pages/publish',
      fail: () => {
        pendingPublishChannel.value = undefined
        uni.showToast({ title: '暂时无法打开发帖页', icon: 'none' })
      },
    })
  }
  function openCampusChannel(channel: PostType) {
    pendingCampusChannel.value = channel
    uni.switchTab({
      url: '/pages/campus',
      fail: () => {
        pendingCampusChannel.value = undefined
        uni.showToast({ title: '暂时无法打开校园频道', icon: 'none' })
      },
    })
  }
  function setPendingPublishContext(context: CampusContext) {
    const value = normalizeCampusContext(context)
    if (!value)
      throw new Error('课程关联信息无效。')
    pendingPublishContext.value = value
  }
  function consumePendingPublishContext() {
    const value = pendingPublishContext.value
    pendingPublishContext.value = undefined
    return value
  }
  function clearPendingPublishContext() {
    pendingPublishContext.value = undefined
  }
  async function retryLoad() {
    repository.retry?.()
    loaded.value = false
    await load()
  }
  async function resetLocalData() {
    const local = repository as unknown as {
      reset?: () => void
    }
    local.reset?.()
    loaded.value = false
    posts.value = []
    favorites.items = []
    favorites.unavailableCount = 0
    setRemainingFavorites([])
    Object.keys(postQueries).forEach(key => delete postQueries[key])
    await load()
  }

  return {
    ...account,
    ...commentCache.replies,
    backendMode: repository.mode,
    backendEnvironment: repository.environment ?? '',
    feedV2Enabled,
    postLifecycleEnabled,
    postTrashEnabled,
    feedPostEvent,
    fetchFeed,
    fetchHomeRecentPosts,
    probeFeed,
    cacheFeedPosts: cachePosts,
    changePostLifecycle,
    loadMyTrashedPosts,
    publicCacheRevision,
    forgetPost,
    setPublishedPost,
    consumePublishedPost,
    posts,
    favorites,
    loading,
    interactionIssue,
    interactionRecoveryPending,
    retryInteractions,
    resetInteractions,
    getPostQuery,
    getPosts,
    load,
    loadMore,
    loadContext,
    loadPost,
    loadFavorites,
    loadMoreFavorites,
    retryLoad,
    resetLocalData,
    getPost,
    getPostsByContext,
    getUser,
    createPost,
    closePostDraftRequest,
    updatePost,
    deletePost,
    setPostStatus,
    toggleInteraction,
    reports,
    reportsHasMore,
    loadReports,
    loadMoreReports,
    resolveReport,
    report,
    pendingPublishContext,
    pendingPublishChannel,
    pendingCampusChannel,
    openChannelPublisher,
    openCampusChannel,
    setPendingPublishContext,
    consumePendingPublishContext,
    clearPendingPublishContext,
  }
})
