import type { CommunityRepository } from '../repositories/community/contract'
import type { CommentAudience, CommunityComment, CommunityPost } from '../types/community'
import type { QueryPageState } from '../utils/pagination'
import type { createCommunityAccount } from './community-account'
import { computed, reactive, ref, watch } from 'vue'
import { tombstoneCachedComment } from '../repositories/community/comment-state'
import { clientRequestId } from '../repositories/community/contract'
import { PendingRequest } from '../repositories/community/pending-request'
import { confirmedRead, ReadSupersededError } from '../utils/confirmed-read'
import { createQueryPageState, isPageRequestCurrent, uniqueById } from '../utils/pagination'

interface CommentPostAccess {
  postVersions: Map<string, number>
  postVersion: (id: string) => number
  forgetPost: (id: string) => void
  invalidatePostReads: (id: string) => void
  beginPublicRefresh: () => void
  loadPost: (id: string) => Promise<CommunityPost | undefined>
}

// Query revisions cancel pages and parent lookups. The privacy epoch also
// invalidates private bodies from exact reads and sends after a page is hidden.
export function createCommunityComments(
  repository: CommunityRepository,
  session: ReturnType<typeof createCommunityAccount>,
  posts: CommentPostAccess,
) {
  const { account: { currentUser, accountRevision }, message, mutate } = session
  const { postVersions, postVersion, forgetPost, invalidatePostReads, beginPublicRefresh, loadPost } = posts
  const comments = ref<CommunityComment[]>([])
  const commentQueries = reactive<Record<string, QueryPageState<CommunityComment>>>({})
  const pendingCommentRequest = new PendingRequest(clientRequestId)
  const commentCountIssues = reactive<Record<string, string>>({})
  let privateCacheEpoch = 0

  function getCommentQuery(postId: string) {
    if (!commentQueries[postId])
      commentQueries[postId] = createQueryPageState<CommunityComment>()
    return commentQueries[postId]!
  }
  function getComments(postId: string) {
    return getCommentQuery(postId).items
  }
  const publicCounts = computed(() => {
    const counts = new Map<string, number>()
    for (const comment of comments.value) {
      if (!comment.unavailable && comment.audience !== 'private')
        counts.set(comment.postId, (counts.get(comment.postId) ?? 0) + 1)
    }
    return counts
  })
  function cachedCommentCount(postId: string) {
    return publicCounts.value.get(postId) ?? 0
  }

  function invalidatePage(state: QueryPageState<CommunityComment>) {
    state.revision++
    state.loading = false
    state.loadingMore = false
  }
  function forgetPostComments(id: string) {
    comments.value = comments.value.filter(comment => comment.postId !== id)
    if (commentQueries[id])
      commentQueries[id].revision++
    delete commentQueries[id]
    delete commentCountIssues[id]
  }
  function clearPages() {
    privateCacheEpoch++
    comments.value = []
    Object.keys(commentQueries).forEach((key) => {
      commentQueries[key].revision++
      delete commentQueries[key]
    })
  }
  function clearPending() {
    pendingCommentRequest.abandon()
    for (const key of Object.keys(commentCountIssues))
      delete commentCountIssues[key]
  }

  function cacheComments(items: CommunityComment[]) {
    comments.value = uniqueById(comments.value, items)
  }
  function clearPrivateComments(postId?: string) {
    privateCacheEpoch++
    const keep = (comment: CommunityComment) => comment.audience !== 'private' || (postId !== undefined && comment.postId !== postId)
    comments.value = comments.value.filter(keep)
    for (const [id, state] of Object.entries(commentQueries)) {
      if (postId !== undefined && id !== postId)
        continue
      state.items = state.items.filter(keep)
      invalidatePage(state)
    }
  }
  watch(() => [currentUser.value.id, accountRevision.value], () => clearPrivateComments(), { flush: 'sync' })
  function forgetComment(id: string) {
    comments.value = comments.value.filter(comment => comment.id !== id)
    for (const state of Object.values(commentQueries))
      state.items = state.items.filter(comment => comment.id !== id)
  }

  async function loadComment(id: string, expectedPostId: string) {
    // A private body needs fresh permission. Keep public metadata available to
    // concurrent mutations so deleting it does not wait on this exact read.
    if (comments.value.find(comment => comment.id === id)?.audience === 'private')
      forgetComment(id)
    const epoch = privateCacheEpoch
    const account = accountRevision.value
    // A post refresh can retry. An account switch must stop before either
    // callback can change the next account's comments, even on a denied read.
    function readVersion() {
      if (account !== accountRevision.value)
        throw new ReadSupersededError()
      return postVersion(expectedPostId)
    }
    postVersions.set(expectedPostId, postVersion(expectedPostId) + 1)
    const { comment } = await confirmedRead(readVersion, async () => {
      const comment = await repository.getComment(id)
      const root = account === accountRevision.value && comment?.postId === expectedPostId && comment.parentCommentId
        ? await repository.getComment(comment.parentCommentId)
        : undefined
      return { comment, root }
    }, ({ comment, root }) => {
      if (!comment || comment.postId !== expectedPostId) {
        forgetComment(id)
        return
      }
      if (comment.audience === 'private' && epoch !== privateCacheEpoch)
        return
      const state = getCommentQuery(expectedPostId)
      state.items = uniqueById(state.items, [comment])
      cacheComments([comment])
      if (root?.postId === expectedPostId && (root.audience !== 'private' || epoch === privateCacheEpoch)) {
        state.items = uniqueById(state.items, [root])
        cacheComments([root])
      }
    }, (error) => {
      forgetComment(id)
      clearPrivateComments(expectedPostId)
      if (error && typeof error === 'object' && 'code' in error && ['POST_DELETED', 'POST_HIDDEN', 'FORBIDDEN'].includes(String(error.code)))
        forgetPost(expectedPostId)
    })
    return comment?.postId === expectedPostId && (comment.audience !== 'private' || epoch === privateCacheEpoch) ? comment : undefined
  }

  async function readCommentParents(postId: string, items: CommunityComment[], current: () => boolean, loadedItems: CommunityComment[] = [], onParent?: (parent: CommunityComment) => void) {
    const loadedIds = new Set([...loadedItems, ...items].map(item => item.id))
    const parentIds = new Set(items.flatMap((item) => {
      const parent = item.parentCommentId
      return parent && item.audience !== 'private' && !loadedIds.has(parent) ? [parent] : []
    }))
    // A newest-first page can contain replies to a much earlier top-level comment.
    // Resolve its context without expanding the page cursor or pulling in private bodies.
    // Leave bandwidth for the post and visible photos. A hidden page or a
    // replacement query invalidates both queued requests and late responses.
    const pending = parentIds.values()
    const parents: CommunityComment[] = []
    async function readNext() {
      while (current()) {
        const next = pending.next()
        if (next.done)
          return
        const parent = await repository.getComment(next.value).catch(() => undefined)
        if (!current() || parent?.id !== next.value || parent.postId !== postId || parent.audience === 'private' || parent.parentCommentId)
          continue
        parents.push(parent)
        onParent?.(parent)
      }
    }
    await Promise.all(Array.from({ length: Math.min(parentIds.size, 4) }, readNext))
    return parents
  }
  async function loadComments(postId: string) {
    clearPrivateComments(postId)
    const state = getCommentQuery(postId)
    const revision = ++state.revision
    state.loading = true
    state.loadingMore = false
    state.error = ''
    state.loadMoreError = ''
    state.nextCursor = undefined
    try {
      const result = await repository.listComments(postId)
      if (!isPageRequestCurrent(state, revision))
        return []
      // Publish the authorized first page while resolving older thread context.
      state.items = uniqueById([], result.items)
      state.nextCursor = result.cursor
      state.hasMore = result.hasMore
      comments.value = uniqueById(comments.value.filter(comment => comment.postId !== postId), result.items)
      await readCommentParents(postId, result.items, () => isPageRequestCurrent(state, revision), [], (parent) => {
        state.items = uniqueById(state.items, [parent])
        cacheComments([parent])
      })
      return isPageRequestCurrent(state, revision) ? result.items : []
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
  async function loadMoreComments(postId: string) {
    const state = getCommentQuery(postId)
    if (!state.hasMore || state.loading || state.loadingMore)
      return
    const revision = state.revision
    const cursor = state.nextCursor
    if (!cursor) {
      await loadComments(postId)
      return
    }
    state.loadingMore = true
    state.loadMoreError = ''
    try {
      const result = await repository.listComments(postId, cursor)
      if (!isPageRequestCurrent(state, revision, cursor))
        return
      const parents = await readCommentParents(postId, result.items, () => isPageRequestCurrent(state, revision, cursor), state.items)
      if (isPageRequestCurrent(state, revision, cursor)) {
        const items = [...result.items, ...parents]
        state.items = uniqueById(state.items, items)
        state.nextCursor = result.cursor
        state.hasMore = result.hasMore
        cacheComments(items)
      }
    }
    catch (error) {
      if (isPageRequestCurrent(state, revision)) {
        state.loadMoreError = message(error)
        if (error && typeof error === 'object' && 'code' in error) {
          if (error.code === 'CONFLICT')
            state.nextCursor = undefined
          if (['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'POST_DELETED', 'POST_HIDDEN'].includes(String(error.code)))
            clearPrivateComments(postId)
        }
      }
      throw error
    }
    finally {
      if (isPageRequestCurrent(state, revision))
        state.loadingMore = false
    }
  }

  async function refreshCount(postId: string, action: '发布' | '删除') {
    // Retried writes may already be included in the server's count, even
    // for comments outside the cached pages. Never adjust totals locally.
    const account = accountRevision.value
    commentCountIssues[postId] = '正在同步回复总数'
    try {
      await loadPost(postId)
    }
    catch {
      if (account === accountRevision.value && commentCountIssues[postId])
        commentCountIssues[postId] = `回复已${action}，总数待同步；请重新加载。`
    }
  }
  async function addComment(postId: string, content: string, replyToCommentId?: string, retainedRequestId?: string, audience: CommentAudience = 'public') {
    const epoch = privateCacheEpoch
    const normalizedContent = content.trim()
    const key = JSON.stringify({ postId, content: normalizedContent, replyToCommentId, audience })
    const requestId = retainedRequestId || pendingCommentRequest.requestId(key)
    const comment = await mutate(() => repository.createComment({ postId, content: normalizedContent, replyToCommentId, audience }, requestId))
    pendingCommentRequest.succeeded(key, requestId)
    invalidatePostReads(postId)
    const state = getCommentQuery(postId)
    invalidatePage(state)
    if (comment.audience !== 'private' || epoch === privateCacheEpoch) {
      state.items = uniqueById(state.items, [comment])
      cacheComments([comment])
    }
    await refreshCount(postId, '发布')
    return comment
  }
  function abandonPendingComment() {
    pendingCommentRequest.abandon()
  }
  async function deleteComment(id: string) {
    const account = accountRevision.value
    const target = comments.value.find(row => row.id === id) ?? await repository.getComment(id)
    if (account !== accountRevision.value)
      throw new ReadSupersededError()
    const parentId = target?.postId
    try {
      await repository.deleteComment(id)
    }
    catch (error) {
      if (account === accountRevision.value && error && typeof error === 'object' && 'code' in error && error.code === 'DELETION_IN_PROGRESS')
        beginPublicRefresh()
      throw error
    }
    if (account !== accountRevision.value)
      return
    // A pending exact read or comment page may still contain the removed body.
    // When the parent was not cached, conservatively invalidate known reads.
    const affectedIds = parentId ? [parentId] : [...new Set([...postVersions.keys(), ...Object.keys(commentQueries)])]
    for (const postId of affectedIds) {
      invalidatePostReads(postId)
      const state = commentQueries[postId]
      if (state)
        invalidatePage(state)
    }
    const index = comments.value.findIndex(row => row.id === id)
    if (target) {
      // Cache removal is independent of counts: retries and uncached/off-page
      // comments must never subtract from a possibly already updated total.
      const result = tombstoneCachedComment(undefined, target)
      if (index >= 0)
        comments.value[index] = result.comment
      const state = commentQueries[target.postId]
      const stateIndex = state?.items.findIndex(row => row.id === id) ?? -1
      if (state && stateIndex >= 0)
        state.items[stateIndex] = result.comment
    }
    for (const postId of affectedIds) {
      if (account !== accountRevision.value)
        return
      await refreshCount(postId, '删除')
    }
  }

  return {
    replies: {
      comments,
      commentCountIssues,
      getCommentQuery,
      getComments,
      cachedCommentCount,
      loadComment,
      loadComments,
      loadMoreComments,
      clearPrivateComments,
      addComment,
      abandonPendingComment,
      deleteComment,
    },
    clearPages,
    clearPending,
    forgetPostComments,
  }
}
