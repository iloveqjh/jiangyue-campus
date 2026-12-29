import type { CommentAudience, CommunityComment, CommunityPost, CommunityProfile, CommunityReport, CommunitySnapshot, CommunityUser, PostInput, PostStatus, TaskDetail } from '../../types/community'
import type { CommunityRepository, OwnDataDeletionStatus, PostDeleteDecision, ReportInput } from './contract'
import type { TextModerationAdapter } from './moderation'
import { COMMUNITY_USERS, seedCommunity } from '../../data/community'
import { sameCampusContext } from '../../utils/campus-context'
import { commentsForPost, compareCommentsNewest, defaultStatus, erasedPublicationFingerprint, normalizePostInput, OPEN_POST_TYPES, parseCommunitySnapshot, sortPosts, statusActions, validProfileAvatar } from '../../utils/community'
import { eraseLocalProductFeedback } from '../product-feedback-local'
import { shopRepository } from '../shops'
// #ifdef H5
import { browserPhotoItem, canUseBrowserPhotos, cleanBrowserPhotos } from './browser-media'
// #endif
import { CommunityApiError } from './contract'
import { createLocalFeed, historicalPost } from './local-feed'
import { cleanLocalPhotos, COMMUNITY_STORAGE_KEY, LOCAL_ACCOUNT_STATE_KEY, localPhotoItem, localPhotoPolicy, releaseLocalPhotos } from './local-media'
import { createLocalModerationMock } from './local-moderation'
import { createLocalNotifications } from './local-notifications'
import { createLocalPostLifecycle, nextFeedRevisions, postRevision } from './local-post-lifecycle'
import { createLocalTasks } from './local-tasks'
import { assertPublishable, postText } from './moderation'
import { clearOwnCommunityCaches } from './own-data'
import { apiError } from './runtime'
import { readPostStoreLinks, withPostStoreLink } from './shop-references'

export { COMMUNITY_STORAGE_KEY, LOCAL_ACCOUNT_STATE_KEY } from './local-media'
const commentCursorPrefix = 'comments:v2:'
const defaultNickname = '资料待完善'

// These copies have already been validated or serialized. Never edit the live
// receipts before storage succeeds, or a failed delete could break retries.
function scrubDeletedRequests(snapshot: CommunitySnapshot): boolean {
  const { publicationRequests, taskRequests, removedPosts, trashedPosts } = snapshot
  if (!publicationRequests && !taskRequests)
    return false
  const gone = (id: string) => !!removedPosts?.[id] && !trashedPosts?.[id]
  const unavailable = new Set<string>()
  function collect(comments: CommunityComment[]) {
    for (const comment of comments) {
      if (comment.unavailable)
        unavailable.add(comment.id)
    }
  }
  collect(snapshot.comments)
  for (const entry of Object.values(trashedPosts ?? {}))
    collect(entry.comments)
  let changed = false
  for (const [key, receipt] of Object.entries(publicationRequests ?? {})) {
    if (receipt.erased)
      continue
    const deleted = key.startsWith('post:')
      ? gone(receipt.id)
      : unavailable.has(receipt.id) || (removedPosts && gone(JSON.parse(receipt.fingerprint).postId))
    if (deleted) {
      receipt.fingerprint = erasedPublicationFingerprint(key)
      receipt.erased = true
      changed = true
    }
  }
  for (const [key, receipt] of Object.entries(taskRequests ?? {})) {
    if (receipt.fingerprint !== 'deleted' && gone(receipt.postId)) {
      taskRequests![key] = { postId: receipt.postId, fingerprint: 'deleted' }
      changed = true
    }
  }
  return changed
}

function readCommentCursor(cursor: string, postId: string, userId: string): Pick<CommunityComment, 'createdAt' | 'id'> {
  if (cursor.startsWith(commentCursorPrefix)) {
    try {
      const [post, user, createdAt, id] = JSON.parse(cursor.slice(commentCursorPrefix.length))
      if (post === postId && user === userId && typeof createdAt === 'string' && Number.isFinite(Date.parse(createdAt)) && typeof id === 'string' && id)
        return { createdAt, id }
    }
    catch { /* Refresh handles an unreadable cursor. */ }
  }
  throw new CommunityApiError('CONFLICT', '回复列表已更新，请重新加载。')
}

function emptyCommunity(): CommunitySnapshot {
  return { version: 1, currentUserId: 'me', posts: [], comments: [] }
}

function newId(prefix: string, existing: { id: string }[]): string {
  let id = ''
  do {
    id = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  } while (existing.some(item => item.id === id))
  return id
}

export function createLocalCommunityRepository(moderation: TextModerationAdapter = createLocalModerationMock(), options: { demo?: boolean, admin?: boolean, lifecycle?: boolean, profileSetupRequired?: boolean, trashRetentionMs?: number, now?: () => number } = {}) {
  const data = { value: emptyCommunity() }
  const loaded = { value: false }
  const storageIssue = { value: '' }
  const clock = options.now ?? Date.now
  function assertLocalMedia(input: PostInput) {
    const ids = input.mediaAssetIds
    if (ids !== undefined && !Array.isArray(ids))
      throw new CommunityApiError('INVALID_INPUT', '图片引用格式不正确。')
    if (ids && (ids.length > localPhotoPolicy.maxImages || !ids.every(id => typeof id === 'string' && id.startsWith('lp_'))))
      throw new CommunityApiError('FORBIDDEN', '请选择当前本机账号的图片。')
  }
  const currentUser = { get value(): CommunityUser {
    const profile = data.value.currentUserProfile
    const localUser = { id: data.value.currentUserId, nickname: '本机同学', profileSource: 'self_reported' as const, usesDefaultNickname: profile ? undefined : true as const }
    const user = { ...(options.demo ? COMMUNITY_USERS.find(user => user.id === data.value.currentUserId) ?? localUser : localUser), ...profile, role: options.admin ? 'admin' as const : 'user' as const }
    if (!options.profileSetupRequired)
      return user
    return {
      ...user,
      ...(user.usesDefaultNickname && { nickname: defaultNickname }),
      ...((!user.profileSetupComplete || user.usesDefaultNickname || !user.avatar) && { profileSetupRequired: true }),
    }
  } }
  function assertProfileReady() {
    if (currentUser.value.profileSetupRequired)
      throw new CommunityApiError('PROFILE_SETUP_REQUIRED', '请先完善头像和昵称，再发布。')
  }
  let cleanupUserId = ''
  interface LocalAccountState { status: OwnDataDeletionStatus['status'], generation?: number, owner?: string, postIds?: string[], commentIds?: string[] }
  function accountState(): LocalAccountState {
    let raw: unknown
    try {
      raw = uni.getStorageSync(LOCAL_ACCOUNT_STATE_KEY)
    }
    catch {
      throw new Error('本机社区状态读取异常，请重试；原内容未覆盖。')
    }
    if (raw === '' || raw === null || raw === undefined)
      return { status: 'active' }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new Error('本机社区状态读取异常，请重试；原内容未覆盖。')
    const state = raw as LocalAccountState
    if (!['active', 'deleting', 'absent'].includes(state.status) || (state.generation !== undefined && (!Number.isSafeInteger(state.generation) || state.generation < 0)) || (state.status === 'deleting' && (typeof state.owner !== 'string' || !state.owner || !Array.isArray(state.postIds) || !state.postIds.every(id => typeof id === 'string') || !Array.isArray(state.commentIds) || !state.commentIds.every(id => typeof id === 'string'))))
      throw new Error('本机社区状态读取异常，请重试；原内容未覆盖。')
    return state
  }
  function writeAccountState(state: LocalAccountState) {
    uni.setStorageSync(LOCAL_ACCOUNT_STATE_KEY, state)
    if (JSON.stringify(uni.getStorageSync(LOCAL_ACCOUNT_STATE_KEY)) !== JSON.stringify(state))
      throw new Error('本机社区状态保存失败，请重试。')
  }
  function assertAccountActive() {
    const state = accountState()
    if (state.status !== 'active')
      throw apiError(state.status === 'deleting' ? 'ACCOUNT_DELETING' : 'ACCOUNT_REQUIRED')
    return state.generation ?? 0
  }
  function nextAccountGeneration(state: LocalAccountState) {
    const generation = state.generation ?? 0
    if (generation >= Number.MAX_SAFE_INTEGER)
      throw new Error('本机社区状态版本异常，请保留已有数据并重试。')
    return generation + 1
  }
  function load() {
    if (loaded.value)
      return
    storageIssue.value = ''
    try {
      const raw: unknown = uni.getStorageSync(COMMUNITY_STORAGE_KEY)
      if (raw === '' || raw === null || raw === undefined) {
        data.value = options.demo ? seedCommunity() : emptyCommunity()
      }
      else {
        const parsed = parseCommunitySnapshot(raw)
        if (parsed) {
          data.value = parsed
          const erased = scrubDeletedRequests(parsed)
          if (erased || (parsed.version === 1 && (parsed.trashedPosts || parsed.lifecycleRequests || parsed.feedRevisions)))
            persist(parsed, erased)
        }
        else {
          storageIssue.value = '本地数据读取异常。为保护已有校园内容，已暂停写入。'
        }
      }
    }
    catch {
      storageIssue.value = '本地数据读取异常。为保护已有校园内容，已暂停写入。'
    }
    loaded.value = true
  }

  function persist(next: CommunitySnapshot, migratingErasure = false) {
    // Version 2 is a downgrade fence: the real v1 reader pauses writes for an
    // unknown schema instead of silently dropping recoverable content.
    next = { ...next, version: next.version === 2 || next.trashedPosts || next.lifecycleRequests || next.feedRevisions ? 2 : 1 }
    try {
      next = JSON.parse(JSON.stringify(next))
      const erased = scrubDeletedRequests(next)
      uni.setStorageSync(COMMUNITY_STORAGE_KEY, next)
      if (erased || migratingErasure) {
        const saved = parseCommunitySnapshot(uni.getStorageSync(COMMUNITY_STORAGE_KEY))
        if (!saved
          || Object.entries(next.publicationRequests ?? {}).some(([key, entry]) => entry.erased && !saved.publicationRequests?.[key]?.erased)
          || Object.entries(next.taskRequests ?? {}).some(([key, entry]) => entry.fingerprint === 'deleted' && saved.taskRequests?.[key]?.fingerprint !== 'deleted')) {
          throw new Error('删除记录未写入。')
        }
      }
    }
    catch {
      throw new Error('保存失败，请检查设备存储空间后重试。')
    }
    data.value = next
  }

  function save(next: CommunitySnapshot) {
    load()
    if (storageIssue.value)
      throw new Error('本地内容异常，已暂停写入。请先在校园页处理存储问题。')
    persist(next)
  }

  function releasePostPhotos(owner: string, ids: string[]) {
    // #ifdef H5
    if (canUseBrowserPhotos()) {
      void cleanBrowserPhotos(owner, false, ids).catch(() => {})
      return
    }
    // #endif
    releaseLocalPhotos(owner)
  }
  function resetLocalData() {
    const oldPosts = [...data.value.posts, ...Object.values(data.value.trashedPosts ?? {}).map(entry => entry.post)]
    persist(options.demo ? seedCommunity() : emptyCommunity())
    for (const post of oldPosts) {
      if (post.media?.length)
        releasePostPhotos(post.authorId, post.media.map(item => item.id))
    }
    storageIssue.value = ''
    loaded.value = true
  }

  function retryLoad() {
    loaded.value = false
    load()
  }

  function getPost(id: string) {
    return data.value.posts.find(post => post.id === id)
  }
  function sharedPost(id: string) {
    const removed = data.value.removedPosts?.[id]
    if (removed)
      throw new CommunityApiError(removed === 'deleted' ? 'POST_DELETED' : 'POST_HIDDEN', removed === 'deleted' ? '这条帖子已被作者删除。' : '这条帖子已被隐藏。')
    const post = getPost(id)
    return post ? { ...post, commentCount: activeCommentCount(id), editRevision: postRevision(post) } : undefined
  }
  async function projectStoreLinks(posts: CommunityPost[]) {
    const links = await readPostStoreLinks(posts)
    // The persisted shop name can belong to a retired version of the listing.
    return posts.map(post => post.storeId ? withPostStoreLink(post, links.get(post.storeId)) : post)
  }
  async function projectPost(post: CommunityPost) {
    return (await projectStoreLinks([post]))[0]!
  }
  function reloadSharedData() {
    assertAccountActive()
    retryLoad()
    if (storageIssue.value)
      throw new Error(storageIssue.value)
  }
  const feed = createLocalFeed(clock, (query) => {
    reloadSharedData()
    const scope = JSON.stringify([query.type, query.context?.type, query.context?.id, query.mine ? currentUser.value.id : undefined])
    return { posts: data.value.posts, user: currentUser.value.id, generation: assertAccountActive(), revision: data.value.feedRevisions?.[scope] ?? 0 }
  })
  const lifecycle = createLocalPostLifecycle({
    read: () => {
      reloadSharedData()
      return { snapshot: data.value, user: currentUser.value, generation: assertAccountActive() }
    },
    save,
    project: id => projectPost(sharedPost(id)!),
    clock,
    moderation,
    options,
  })
  function assertNotArchived(post: CommunityPost) {
    if (post.feedMeta?.archivedAt)
      throw new CommunityApiError('CONFLICT', '归档帖子目前仅可查看。')
  }
  function postChanges(post: CommunityPost, kind: 'edit' | 'status', changedAt: string) {
    const records = data.value.postChanges ?? []
    const previous = records.filter(change => change.postId === post.id).slice(-19)
    return [...records.filter(change => change.postId !== post.id), ...previous, { postId: post.id, authorId: currentUser.value.id, changedAt, kind, previous: normalizePostInput(post), status: post.status }].slice(-200)
  }

  function updateCurrentUser(profile: CommunityProfile) {
    reloadSharedData()
    const nickname = profile.nickname.trim()
    const major = profile.major?.trim() || undefined
    const className = profile.className?.trim() || undefined
    if (!nickname || nickname.length > 20)
      throw new Error('昵称需为 1～20 个字符。')
    if ((major?.length ?? 0) > 40 || (className?.length ?? 0) > 40)
      throw new Error('专业和班级不能超过 40 个字符。')
    const previous = currentUser.value
    const avatar = profile.avatar === undefined ? previous.avatar : profile.avatar
    if (avatar != null && !validProfileAvatar(avatar))
      throw new Error('头像格式不正确，请重新选择。')
    const fallback = nickname === defaultNickname || (previous.usesDefaultNickname && (previous.nickname === nickname || data.value.currentUserProfile?.nickname === nickname))
    const completing = profile.completeProfileSetup === true
    if (completing && (fallback || nickname === '微信用户' || !avatar || (!previous.profileSetupComplete && !profile.avatar)))
      throw new CommunityApiError('INVALID_INPUT', '请先填写昵称并选择头像。')
    const completed = previous.profileSetupComplete || completing
    save({ ...data.value, currentUserProfile: { nickname, major, className, ...(avatar && { avatar }), ...(fallback && { usesDefaultNickname: true }), ...(completed && { profileSetupComplete: true }) } })
  }

  function getComments(postId: string) {
    return commentsForPost(data.value.comments.filter(canReadComment), postId)
  }

  function canReadComment(comment: CommunityComment) {
    return comment.audience !== 'private' || comment.authorId === currentUser.value.id || comment.recipientUserId === currentUser.value.id
  }

  function countPageReplies(page: CommunityPost[]) {
    if (!page.length)
      return []
    const counts = new Map(page.map(post => [post.id, 0]))
    for (const comment of data.value.comments) {
      const count = counts.get(comment.postId)
      if (count !== undefined && !comment.unavailable && comment.audience !== 'private')
        counts.set(comment.postId, count + 1)
    }
    return page.map(post => ({ ...post, commentCount: counts.get(post.id)!, editRevision: postRevision(post) }))
  }

  function activeCommentCount(postId: string) {
    return data.value.comments.filter(comment => comment.postId === postId && !comment.unavailable && comment.audience !== 'private').length
  }

  function eraseOwnedSnapshot(owner: string, postIds: string[] = [], commentIds: string[] = []) {
    const trashed = Object.values(data.value.trashedPosts ?? {})
    const ownedPosts = new Set([...postIds, ...[...data.value.posts, ...trashed.map(entry => entry.post)].filter(post => post.authorId === owner).map(post => post.id)])
    const ownedComments = new Set([...commentIds, ...data.value.comments.filter(comment => comment.authorId === owner || ownedPosts.has(comment.postId) || (comment.audience === 'private' && comment.recipientUserId === owner)).map(comment => comment.id)])
    const tasks: Record<string, TaskDetail> = {}
    for (const [postId, original] of Object.entries(data.value.tasks ?? {})) {
      if (ownedPosts.has(postId))
        continue
      const detail = JSON.parse(JSON.stringify(original)) as TaskDetail
      const selectionRemoved = detail.applications.some(a => a.id === detail.selectedApplicationId && a.applicant.id === owner)
      detail.applications = detail.applications.filter(a => a.applicant.id !== owner)
      detail.contacts = detail.contacts.filter(contact => contact.ownerUserId !== owner)
      if (selectionRemoved) {
        detail.selectedApplicationId = undefined
        detail.contacts = []
        if (['confirming', 'in_progress', 'awaiting_completion'].includes(detail.status))
          detail.status = 'open'
      }
      if (JSON.stringify(detail) !== JSON.stringify(original))
        detail.revision++
      tasks[postId] = detail
    }
    const comments = data.value.comments.filter(comment => !ownedComments.has(comment.id)).map(comment => ({ ...comment, parentCommentId: ownedComments.has(comment.parentCommentId ?? '') ? undefined : comment.parentCommentId, replyToCommentId: ownedComments.has(comment.replyToCommentId ?? '') ? undefined : comment.replyToCommentId, replyToUserId: comment.replyToUserId === owner ? undefined : comment.replyToUserId }))
    const snapshot: CommunitySnapshot = {
      ...data.value,
      currentUserId: 'me',
      currentUserProfile: undefined,
      posts: data.value.posts.filter(post => !ownedPosts.has(post.id)).map(post => ({ ...post, status: tasks[post.id]?.status ?? post.status, likedBy: post.likedBy.filter(id => id !== owner), favoritedBy: post.favoritedBy.filter(id => id !== owner), commentCount: comments.filter(comment => comment.postId === post.id && !comment.unavailable && comment.audience !== 'private').length })),
      trashedPosts: Object.fromEntries(trashed.filter(entry => !ownedPosts.has(entry.post.id)).map(entry => [entry.post.id, entry])),
      lifecycleRequests: undefined,
      comments,
      tasks,
      taskRequests: Object.fromEntries(Object.entries(data.value.taskRequests ?? {}).filter(([key, request]) => !key.startsWith(`task:${owner}:`) && !ownedPosts.has(request.postId))),
      postChanges: data.value.postChanges?.filter(change => change.authorId !== owner && !ownedPosts.has(change.postId)),
      publicationRequests: Object.fromEntries(Object.entries(data.value.publicationRequests ?? {}).filter(([key]) => !key.startsWith(`post:${owner}:`) && !key.startsWith(`comment:${owner}:`))),
    }
    return { snapshot, ownedPosts, ownedComments }
  }

  interface Publication { key: string, fingerprint: string, userId: string, generation: number }
  function existingPublication(publication: Publication): string | undefined {
    if (currentUser.value.id !== publication.userId || assertAccountActive() !== publication.generation)
      throw new CommunityApiError('CONFLICT', '当前身份已变化，请重新确认发布内容。')
    const existing = data.value.publicationRequests?.[publication.key]
    // Return the old id only. The caller then checks its current visibility.
    if (existing?.erased)
      return existing.id
    if (existing && existing.fingerprint !== publication.fingerprint)
      throw new CommunityApiError('CONFLICT', '请求标识已用于不同内容。')
    return existing?.id
  }
  function publicationRequests(publication: Publication, id: string) {
    return { ...data.value.publicationRequests, [publication.key]: { id, fingerprint: publication.fingerprint } }
  }
  function publication(kind: 'post' | 'comment', requestId: string, fingerprint: string): Publication {
    if (!/^[\w-]{1,128}$/.test(requestId))
      throw new CommunityApiError('INVALID_INPUT', '请求标识无效。')
    reloadSharedData()
    const userId = currentUser.value.id
    return { key: `${kind}:${userId}:${requestId}`, fingerprint, userId, generation: assertAccountActive() }
  }

  async function createPost(fields: PostInput, publication: Publication): Promise<string> {
    reloadSharedData()
    assertProfileReady()
    const input = normalizePostInput(fields)
    if (!OPEN_POST_TYPES.includes(input.type))
      throw new CommunityApiError('INVALID_INPUT', '不支持的内容类型。')
    await assertPublishable(moderation, { kind: 'post', content: postText(input) })
    const linkedStore = input.storeId ? (await shopRepository.getStore({ storeId: input.storeId })).store : undefined
    if (input.storeId && linkedStore?.id !== input.storeId)
      throw new CommunityApiError('NOT_FOUND', '门店已不可关联。')
    let browserMedia: CommunityPost['media']
    // #ifdef H5
    if (input.mediaAssetIds && canUseBrowserPhotos())
      browserMedia = await Promise.all(input.mediaAssetIds.map(id => browserPhotoItem(id, publication.userId, publication.generation)))
    // #endif
    reloadSharedData()
    const existing = existingPublication(publication)
    if (existing)
      return existing
    assertProfileReady()
    const { mediaAssetIds, ...text } = input
    const media = browserMedia ?? mediaAssetIds?.map(id => localPhotoItem(id, publication.userId, publication.generation))
    const post: CommunityPost = {
      ...text,
      ...(media?.length && { media }),
      id: newId('post', [...data.value.posts, ...Object.keys(data.value.removedPosts ?? {}).map(id => ({ id }))]),
      authorId: currentUser.value.id,
      createdAt: new Date(clock()).toISOString(),
      editRevision: 0,
      status: defaultStatus(input.type),
      likedBy: [],
      favoritedBy: [],
    }
    save({ ...data.value, posts: [post, ...data.value.posts], publicationRequests: publicationRequests(publication, post.id) })
    return post.id
  }

  async function updatePost(id: string, fields: PostInput, expectedRevision: number, expectedMediaAssetIds?: string[]) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER)
      throw new CommunityApiError('INVALID_INPUT', '编辑版本无效，请重新读取帖子。')
    // Each repository instance can hold an old form. Compare with persistence,
    // never replace the form's expected version with the latest one silently.
    reloadSharedData()
    let old = sharedPost(id)
    if (!old || old.authorId !== currentUser.value.id)
      throw new Error('只能编辑自己的帖子。')
    assertNotArchived(old)
    assertTaskEditable(old)
    const input = normalizePostInput(fields)
    const previous = normalizePostInput(old)
    if (input.type !== old.type)
      throw new CommunityApiError('CONFLICT', '发布后不能更改内容类型。')
    if (input.storeId !== undefined && input.storeId !== old.storeId)
      throw new CommunityApiError('CONFLICT', '发布后不能更改门店关联。')
    if (postRevision(old) !== expectedRevision)
      throw new CommunityApiError('CONFLICT', '这条内容已被更新。你的输入已保留，请读取当前内容并核对后再保存。')
    if (!sameCampusContext(previous.context, input.context))
      throw new Error('发布后不能更改课程关联。')
    const previousIds = old.media?.map(item => item.id) ?? []
    const mediaChanged = input.mediaAssetIds !== undefined && JSON.stringify(input.mediaAssetIds) !== JSON.stringify(previousIds)
    if (mediaChanged && previousIds.length > 3 && JSON.stringify(expectedMediaAssetIds) !== JSON.stringify(previousIds))
      throw new CommunityApiError('CONFLICT', '请重新打开帖子，核对全部图片后再修改。')
    const generation = assertAccountActive()
    const changed = previous.type !== input.type || previous.content !== input.content || previous.lostFoundMode !== input.lostFoundMode
      || previous.location !== input.location || previous.eventTime !== input.eventTime
      || previous.reward !== input.reward || previous.deadline !== input.deadline
    if (!changed && !mediaChanged)
      return
    await assertPublishable(moderation, { kind: 'post', content: postText(input) })
    const editorId = old.authorId
    let browserMedia: CommunityPost['media']
    // #ifdef H5
    if (mediaChanged && canUseBrowserPhotos())
      browserMedia = await Promise.all(input.mediaAssetIds!.map(id => browserPhotoItem(id, editorId, generation)))
    // #endif
    reloadSharedData()
    old = sharedPost(id)
    if (!old || old.authorId !== currentUser.value.id || generation !== assertAccountActive())
      throw new Error('只能编辑自己的帖子。')
    assertNotArchived(old)
    assertTaskEditable(old)
    if (postRevision(old) !== expectedRevision)
      throw new CommunityApiError('CONFLICT', '这条内容已被更新。你的输入已保留，请读取当前内容并核对后再保存。')
    const editedAt = new Date().toISOString()
    const updated: CommunityPost = {
      ...old,
      ...(mediaChanged && { media: browserMedia ?? input.mediaAssetIds!.map(assetId => localPhotoItem(assetId, editorId, generation)) }),
      type: input.type,
      content: input.content,
      lostFoundMode: input.lostFoundMode,
      location: input.location,
      eventTime: input.eventTime,
      reward: input.reward,
      deadline: input.deadline,
      context: previous.context,
      status: old.status,
      updatedAt: editedAt,
      editedAt,
      editRevision: expectedRevision + 1,
    }
    save({ ...data.value, posts: data.value.posts.map(post => post.id === id ? updated : post), postChanges: postChanges(old, 'edit', editedAt) })
    if (mediaChanged)
      releasePostPhotos(old.authorId, previousIds.filter(id => !input.mediaAssetIds!.includes(id)))
  }

  function assertTaskEditable(post: CommunityPost) {
    if (post.type === 'task' && (post.status ?? 'open') !== 'open')
      throw new CommunityApiError('CONFLICT', '任务已经进入协作流程，不能直接修改约定。请先结束或取消任务。')
  }

  function deletePost(id: string, expected: PostDeleteDecision) {
    reloadSharedData()
    const trashedPosts = { ...data.value.trashedPosts }
    const active = getPost(id)
    const post = active ?? trashedPosts[id]?.post
    if (!post)
      throw apiError('NOT_FOUND')
    if (post.authorId !== currentUser.value.id)
      throw new Error('只能删除自己的帖子。')
    const lifecycle = post.lifecycleRevision ?? 0
    if (expected === undefined) {
      if (active && lifecycle !== 0)
        throw apiError('CONFLICT')
    }
    else {
      const inScope = expected.source === 'trash'
        ? !active
        : expected.source === 'detail' && active && !trashedPosts[id] && !data.value.removedPosts?.[id]
          && expected.editRevision === postRevision(post) && expected.status === (post.status ?? null)
      if (expected.lifecycleRevision !== lifecycle || !inScope)
        throw apiError('CONFLICT')
    }
    if (post.type === 'task' && ['confirming', 'in_progress', 'awaiting_completion'].includes(post.status ?? 'open'))
      throw new CommunityApiError('CONFLICT', '请先取消任务，再删除帖子。')
    delete trashedPosts[id]
    save({ ...data.value, trashedPosts, posts: data.value.posts.filter(item => item.id !== id), comments: data.value.comments.filter(item => item.postId !== id), tasks: Object.fromEntries(Object.entries(data.value.tasks ?? {}).filter(([postId]) => postId !== id)), lifecycleRequests: Object.fromEntries(Object.entries(data.value.lifecycleRequests ?? {}).filter(([, request]) => request.postId !== id)), postChanges: data.value.postChanges?.filter(change => change.postId !== id), removedPosts: { ...data.value.removedPosts, [id]: 'deleted' } })
    if (post.media?.length)
      releasePostPhotos(post.authorId, post.media.map(item => item.id))
  }

  function setPostStatus(id: string, status: PostStatus) {
    reloadSharedData()
    const post = getPost(id)
    if (!post || post.authorId !== currentUser.value.id)
      throw new Error('只能更新自己帖子的状态。')
    assertNotArchived(post)
    if (!statusActions(post).some(action => action.status === status))
      throw new Error('当前状态不能执行此操作。')
    const now = clock()
    const updatedAt = new Date(now).toISOString()
    const updated = { ...post, status, updatedAt }
    save({ ...data.value, ...(historicalPost(post, now) !== historicalPost(updated, now) && { feedRevisions: nextFeedRevisions(data.value, post) }), posts: data.value.posts.map(item => item.id === id ? updated : item), postChanges: postChanges(post, 'status', updatedAt) })
  }

  function toggleInteraction(id: string, field: 'likedBy' | 'favoritedBy') {
    reloadSharedData()
    if (!getPost(id))
      throw new Error('帖子已不存在。')
    const userId = currentUser.value.id
    save({ ...data.value, posts: data.value.posts.map((post) => {
      if (post.id !== id)
        return post
      const ids = post[field].includes(userId) ? post[field].filter(item => item !== userId) : [...post[field], userId]
      return { ...post, [field]: ids }
    }) })
  }

  const notices = createLocalNotifications(() => currentUser.value.id, { demo: options.demo })
  async function addComment(postId: string, content: string, replyToCommentId: string | undefined, publication: Publication, audience: CommentAudience): Promise<string> {
    reloadSharedData()
    const existing = existingPublication(publication)
    if (existing)
      return existing
    if (audience === 'public')
      assertProfileReady()
    const post = getPost(postId)
    if (!post)
      throw new Error('帖子已不存在。')
    assertNotArchived(post)
    const body = content.trim()
    if (!body || body.length > 500)
      throw new Error('评论需为 1～500 字。')
    await assertPublishable(moderation, { kind: replyToCommentId ? 'reply' : 'comment', content: body })
    // Local data can change while an asynchronous adapter is checking it.
    reloadSharedData()
    const committed = existingPublication(publication)
    if (committed)
      return committed
    if (audience === 'public')
      assertProfileReady()
    const currentPost = getPost(postId)
    if (!currentPost)
      throw new Error('帖子已不存在。')
    assertNotArchived(currentPost)
    const replyTo = replyToCommentId ? data.value.comments.find(item => item.id === replyToCommentId && item.postId === postId && !item.unavailable && canReadComment(item)) : undefined
    if (replyToCommentId && !replyTo)
      throw new Error('回复对象不存在。')
    if (!['public', 'private'].includes(audience))
      throw new CommunityApiError('INVALID_INPUT', '评论可见范围无效。')
    if (replyTo?.audience === 'private' && audience !== 'private')
      throw new CommunityApiError('INVALID_INPUT', '私密回复需保持仅双方可见。')
    const recipientUserId = audience === 'private' ? (replyTo ? replyTo.authorId === currentUser.value.id && replyTo.audience === 'private' ? replyTo.recipientUserId : replyTo.authorId : getPost(postId)!.authorId) : undefined
    if (audience === 'private' && (!recipientUserId || recipientUserId === currentUser.value.id))
      throw new CommunityApiError('INVALID_INPUT', '请选择另一位同学作为私密回复对象。')
    const parentCommentId = replyTo ? replyTo.parentCommentId ?? replyTo.id : undefined
    const comment: CommunityComment = {
      id: newId('comment', data.value.comments),
      postId,
      authorId: currentUser.value.id,
      content: body,
      audience,
      ...(recipientUserId ? { recipientUserId } : {}),
      createdAt: new Date().toISOString(),
      ...(parentCommentId ? { parentCommentId, replyToCommentId: replyTo!.id, replyToUserId: replyTo!.authorId } : {}),
    }
    save({ ...data.value, comments: [...data.value.comments, comment], posts: data.value.posts.map(post => post.id === postId ? { ...post, commentCount: activeCommentCount(postId) + (audience === 'private' ? 0 : 1) } : post), publicationRequests: publicationRequests(publication, comment.id) })
    const recipient = recipientUserId ?? replyTo?.authorId ?? getPost(postId)!.authorId
    if (recipient !== currentUser.value.id) {
      try {
        notices.add({ id: `comment:${comment.id}`, recipientUserId: recipient, actorUserId: comment.authorId, type: replyTo ? 'reply' : 'comment', postId, commentId: comment.id, privateComment: audience === 'private', createdAt: comment.createdAt })
      }
      catch { /* Publication succeeded; notification persistence may be retried separately. */ }
    }
    return comment.id
  }

  const tasks = createLocalTasks({ read: () => {
    reloadSharedData()
    return data.value
  }, save, user: () => currentUser.value, generation: assertAccountActive, post: sharedPost, moderate: async content => assertPublishable(moderation, { kind: 'comment', content }), notify: notices.add })
  const pendingPublications = new Map<string, { operation: Promise<string>, fingerprint: string }>()
  async function publishOnce(publication: Publication, create: () => Promise<string>): Promise<string> {
    const { key, fingerprint, generation } = publication
    const pendingKey = `${generation}:${key}`
    reloadSharedData()
    const existing = existingPublication(publication)
    if (existing) {
      return existing
    }
    const pending = pendingPublications.get(pendingKey)
    if (pending) {
      if (pending.fingerprint !== fingerprint)
        throw new CommunityApiError('CONFLICT', '请求标识已用于不同内容。')
      return pending.operation
    }
    const operation = create()
    pendingPublications.set(pendingKey, { operation, fingerprint })
    try {
      return await operation
    }
    finally { pendingPublications.delete(pendingKey) }
  }
  const reports: CommunityReport[] = []
  const reportAuthors = new Map<string, string>()

  function reportTarget(input: ReportInput) {
    const target = input.targetType === 'post' ? getPost(input.targetId) : data.value.comments.find(item => item.id === input.targetId && !item.unavailable)
    if (!target || ('postId' in target && (!getPost(target.postId) || !canReadComment(target))))
      throw new Error('内容不存在或不可见。')
    return target
  }

  function reportProjection(report: CommunityReport): CommunityReport {
    const postId = report.targetType === 'post' ? report.targetId : report.target.postId
    const removed = postId && data.value.removedPosts?.[postId]
    const lostComment = report.targetType === 'comment'
      && !data.value.comments.some(item => item.id === report.targetId && item.postId === postId && !item.unavailable && canReadComment(item))
    if (!removed && !lostComment)
      return report
    const visibility = removed || (report.target.visibility === 'hidden' ? 'hidden' : 'unavailable')
    return { ...report, target: { visibility, preview: '原内容已不可见', postId: report.target.postId } }
  }

  async function optionalReportText(content: string) {
    const generation = assertAccountActive()
    let issue: 'CONTENT_REJECTED' | 'MODERATION_UNAVAILABLE' | undefined
    try {
      await assertPublishable(moderation, { kind: 'comment', content })
    }
    catch (error) {
      if (!(error instanceof CommunityApiError) || (error.code !== 'CONTENT_REJECTED' && error.code !== 'MODERATION_UNAVAILABLE'))
        throw error
      issue = error.code
    }
    reloadSharedData()
    if (generation !== assertAccountActive())
      throw new CommunityApiError('CONFLICT', '本机社区账号已变化，请重新提交。')
    return issue
  }
  const repository: CommunityRepository = {
    mode: 'local',
    feedV2Enabled: import.meta.env?.VITE_COMMUNITY_FEED_V2 === '1',
    postLifecycleEnabled: options.lifecycle,
    postTrashEnabled: options.lifecycle && Number.isSafeInteger(options.trashRetentionMs) && (options.trashRetentionMs ?? 0) > 0,
    pendingContentDeletions: () => [],
    async initialize() {
      assertAccountActive()
      if (storageIssue.value)
        retryLoad()
      else
        load()
      if (storageIssue.value)
        throw new Error(storageIssue.value)
      return currentUser.value
    },
    async activateAccount() {
      const state = accountState()
      if (state.status === 'deleting')
        throw apiError('ACCOUNT_DELETING')
      retryLoad()
      if (storageIssue.value)
        throw new Error(storageIssue.value)
      if (state.status === 'absent')
        persist({ ...data.value, currentUserId: 'me', currentUserProfile: undefined })
      writeAccountState({ status: 'active', generation: state.status === 'absent' ? nextAccountGeneration(state) : state.generation ?? 0 })
      return currentUser.value
    },
    async getOwnDataDeletionStatus() {
      const state = accountState()
      return { status: state.status, hasMore: state.status === 'deleting' }
    },
    async startOwnDataDeletion() {
      const state = accountState()
      if (state.status !== 'active')
        return { status: state.status, hasMore: state.status === 'deleting' }
      reloadSharedData()
      cleanupUserId = data.value.currentUserId
      writeAccountState({ status: 'deleting', generation: nextAccountGeneration(state), owner: cleanupUserId, postIds: data.value.posts.filter(post => post.authorId === cleanupUserId).map(post => post.id), commentIds: data.value.comments.filter(comment => comment.authorId === cleanupUserId).map(comment => comment.id) })
      return { status: 'deleting', hasMore: true }
    },
    async processOwnDataDeletion() {
      const state = accountState()
      if (state.status !== 'deleting')
        return { status: state.status, hasMore: false }
      const owner = state.owner!
      cleanupUserId = owner
      retryLoad()
      if (storageIssue.value)
        throw new Error(storageIssue.value)
      const { snapshot, ownedPosts, ownedComments } = eraseOwnedSnapshot(owner, state.postIds, state.commentIds)
      // Keep unrelated people's records. Repair reply edges that pointed to a
      // removed comment; never retain its author's name or content as a stub.
      persist(snapshot)
      // #ifdef H5
      if (canUseBrowserPhotos())
        await cleanBrowserPhotos(owner, true, [], state.generation)
      // #endif
      cleanLocalPhotos(owner, true)
      eraseLocalProductFeedback(owner)
      notices.eraseOwn(owner, ownedPosts, ownedComments)
      clearOwnCommunityCaches('local', '', owner)
      for (let index = reports.length - 1; index >= 0; index--) {
        const report = reports[index]!
        if (reportAuthors.get(report.id) === owner || ownedPosts.has(report.targetId) || ownedComments.has(report.targetId)) {
          reports.splice(index, 1)
          reportAuthors.delete(report.id)
        }
      }
      writeAccountState({ status: 'absent', generation: state.generation ?? 0, owner })
      return { status: 'absent', hasMore: false }
    },
    clearOwnLocalCaches() {
      const state = accountState()
      const owner = cleanupUserId || state.owner || (state.status === 'absent' ? 'me' : '')
      if (owner) {
        retryLoad()
        if (storageIssue.value)
          throw new Error(storageIssue.value)
        persist(eraseOwnedSnapshot(owner, state.postIds, state.commentIds).snapshot)
        // #ifdef H5
        if (canUseBrowserPhotos())
          void cleanBrowserPhotos(owner, true, [], state.generation).catch(() => {})
        // #endif
        cleanLocalPhotos(owner, true)
        eraseLocalProductFeedback(owner)
        clearOwnCommunityCaches('local', '', owner)
      }
    },
    async updateProfile(profile) {
      updateCurrentUser(profile)
      return currentUser.value
    },
    async listPosts(query = {}) {
      reloadSharedData()
      // Preserve whole-snapshot revision validation, but only project the
      // requested page and count all its visible replies in one pass.
      for (const post of data.value.posts)
        postRevision(post)
      let items = data.value.posts
      if (query.context)
        items = items.filter(post => post.context?.type === query.context?.type && post.context?.id === query.context?.id)
      if (query.type)
        items = items.filter(post => post.type === query.type)
      if (query.storeId)
        items = items.filter(post => post.storeId === query.storeId)
      if (query.mine)
        items = items.filter(post => post.authorId === currentUser.value.id)
      const offset = Number(query.cursor ?? 0)
      const limit = query.limit ?? 20
      const page = sortPosts(items).slice(offset, offset + limit)
      const hasMore = offset + limit < items.length
      const rows = countPageReplies(page)
      return { items: await projectStoreLinks(rows), hasMore, ...(hasMore ? { cursor: String(offset + limit) } : {}) }
    },
    async listFeedV2(query) {
      const page = feed.list(query)
      const posts = await projectStoreLinks(countPageReplies([...page.items, ...(page.pinned ?? [])]))
      const pageEnd = page.items.length
      return { ...page, items: posts.slice(0, pageEnd), ...(page.pinned && { pinned: posts.slice(pageEnd) }) }
    },
    listMyTrashedPosts: lifecycle.listMyTrashedPosts,
    async probeFeedV2({ query, headToken }) { return feed.probe(query, headToken) },
    changePostLifecycle: lifecycle.changePostLifecycle,
    async getPost(id) {
      reloadSharedData()
      const post = sharedPost(id)
      return post ? projectPost(post) : undefined
    },
    async listComments(postId, cursor) {
      reloadSharedData()
      if (!sharedPost(postId))
        throw new CommunityApiError('NOT_FOUND', '帖子不存在。')
      const items = getComments(postId)
      const userId = currentUser.value.id
      const boundary = cursor === undefined ? undefined : readCommentCursor(cursor, postId, userId)
      const remaining = boundary ? items.filter(item => compareCommentsNewest(item, boundary) > 0) : items
      const limit = 20
      const page = remaining.slice(0, limit)
      const hasMore = remaining.length > limit
      const last = page.at(-1)
      return {
        items: page,
        hasMore,
        ...(hasMore && last ? { cursor: commentCursorPrefix + JSON.stringify([postId, userId, last.createdAt, last.id]) } : {}),
      }
    },
    async getComment(id) {
      reloadSharedData()
      const comment = data.value.comments.find(item => item.id === id)
      if (!comment || !canReadComment(comment))
        return undefined
      if (!sharedPost(comment.postId))
        return undefined
      return comment
    },
    async createPost(input, requestId) {
      assertLocalMedia(input)
      const normalized = normalizePostInput(input)
      const request = publication('post', requestId, JSON.stringify(normalized))
      const id = await publishOnce(request, () => createPost(normalized, request))
      reloadSharedData()
      const post = sharedPost(id)
      if (!post)
        throw new CommunityApiError('NOT_FOUND', '帖子不存在。')
      return projectPost(post)
    },
    async updatePost(id, input, expectedRevision, expectedMediaAssetIds) {
      assertLocalMedia(input)
      await updatePost(id, input, expectedRevision, expectedMediaAssetIds)
      return projectPost(sharedPost(id)!)
    },
    async deletePost(id, expected) { deletePost(id, expected) },
    async setPostStatus(id, status) {
      setPostStatus(id, status)
      return projectPost(getPost(id)!)
    },
    async createComment(input, requestId) {
      const intent = { postId: input.postId, content: input.content.trim(), replyToCommentId: input.replyToCommentId, audience: input.audience ?? 'public' }
      const request = publication('comment', requestId, JSON.stringify(intent))
      const id = await publishOnce(request, () => addComment(intent.postId, intent.content, intent.replyToCommentId, request, intent.audience))
      reloadSharedData()
      const comment = data.value.comments.find(item => item.id === id && !item.unavailable)
      if (!comment || !canReadComment(comment))
        throw new CommunityApiError('NOT_FOUND', '评论已不存在或不可见。')
      sharedPost(comment.postId)
      return comment
    },
    async deleteComment(id) {
      reloadSharedData()
      const item = data.value.comments.find(row => row.id === id)
      if (!item || item.authorId !== currentUser.value.id)
        throw new Error('只能删除自己的评论。')
      if (item.unavailable)
        return
      save({
        ...data.value,
        comments: data.value.comments.map(row => row.id === id ? { ...row, content: '该评论已删除', unavailable: true } : row),
        posts: data.value.posts.map(post => post.id === item.postId ? { ...post, commentCount: Math.max(0, activeCommentCount(item.postId) - (item.audience === 'private' ? 0 : 1)) } : post),
      })
    },
    async getTask(postId) { return tasks.get(postId) },
    async mutateTask(input, requestId) { return tasks.mutate(input, requestId) },
    async listMyTasks(role, cursor) { return tasks.list(role, cursor) },
    async toggleInteraction(id, field) {
      toggleInteraction(id, field)
      return projectPost(getPost(id)!)
    },
    favoriteIds() {
      reloadSharedData()
      return data.value.posts.filter(post => post.favoritedBy.includes(currentUser.value.id)).map(post => post.id)
    },
    async listNotifications(cursor) {
      reloadSharedData()
      const page = notices.list(cursor)
      return { ...page, items: page.items.map((notice) => {
        if (!notice.postId)
          return notice
        const post = getPost(notice.postId)
        if (notice.type === 'task')
          return { ...notice, content: '任务状态有更新，请查看详情', postPreview: post ? post.content.slice(0, 80) : '原内容已不可见', targetUnavailable: !post }
        const comment = data.value.comments.find(item => item.id === notice.commentId && item.postId === notice.postId && !item.unavailable && canReadComment(item))
        const privateComment = notice.privateComment === true || comment?.audience === 'private'
        return {
          ...notice,
          privateComment,
          commentUnavailable: !!notice.commentId && (!post || !comment),
          content: privateComment ? '你收到一条仅双方可见的回复' : post && comment ? comment.content.slice(0, 80) : '原评论已不可见',
          postPreview: post ? post.content.slice(0, 80) : '原内容已不可见',
          targetUnavailable: !post,
        }
      }) }
    },
    async markNotificationsRead(ids, readBefore) { notices.markRead(ids, readBefore) },
    async deleteNotifications(ids) { notices.remove(ids) },
    async report(input) {
      reloadSharedData()
      reportTarget(input)
      const detail = input.detail?.trim() || ''
      const findReport = () => reports.find(item => item.targetType === input.targetType && item.targetId === input.targetId)
      const duplicate = (row: CommunityReport) => ({
        created: false,
        status: row.status,
        ...(detail && row.detail !== detail ? { textIssue: 'ALREADY_HANDLED' as const } : {}),
      })
      const existing = findReport()
      if (existing)
        return duplicate(existing)
      const textIssue = detail ? await optionalReportText(detail) : undefined
      const target = reportTarget(input)
      const concurrent = findReport()
      if (concurrent)
        return duplicate(concurrent)
      reports.unshift({ id: newId('report', reports), ...input, detail: textIssue ? '' : detail, status: 'open', createdAt: new Date().toISOString(), target: { visibility: 'active', preview: target.content.slice(0, 160), postId: 'postId' in target ? target.postId : undefined } })
      reportAuthors.set(reports[0]!.id, currentUser.value.id)
      return { created: true, status: 'open', ...(textIssue ? { textIssue } : {}) }
    },
    async listReports(cursor, status = 'open') {
      reloadSharedData()
      if (currentUser.value.role !== 'admin')
        throw new Error('需要管理员权限。')
      const offset = Number(cursor ?? 0)
      const items = reports.filter(item => item.status === status)
      const page = items.slice(offset, offset + 20)
      const hasMore = offset + 20 < items.length
      return { items: page.map(reportProjection), hasMore, ...(hasMore ? { cursor: String(offset + 20) } : {}) }
    },
    async resolveReport(reportId, action, adminNote) {
      reloadSharedData()
      if (currentUser.value.role !== 'admin')
        throw new Error('需要管理员权限。')
      const report = reports.find(item => item.id === reportId)
      if (!report)
        throw new Error('举报不存在。')
      const note = adminNote?.trim() || ''
      const duplicate = () => {
        if ((report.resolution === 'dismissed') !== (action === 'dismiss'))
          throw new CommunityApiError('CONFLICT', '举报已有其他处置结果，本次操作未执行。')
        return { ...reportProjection(report), ...(note && report.adminNote !== note ? { textIssue: 'ALREADY_HANDLED' as const } : {}) }
      }
      if (report.status === 'resolved')
        return duplicate()
      const textIssue = note ? await optionalReportText(note) : undefined
      if (currentUser.value.role !== 'admin' || !reports.includes(report))
        throw new CommunityApiError('CONFLICT', '举报状态已变化，请重新加载。')
      if (reports.find(item => item.id === reportId)?.status === 'resolved')
        return duplicate()
      let resolution: CommunityReport['resolution'] = 'dismissed'
      if (action === 'hide') {
        resolution = 'content_hidden'
        if (report.targetType === 'post') {
          const post = getPost(report.targetId)
          const trash = data.value.trashedPosts?.[report.targetId]
          if (trash) {
            save({ ...data.value, trashedPosts: { ...data.value.trashedPosts, [report.targetId]: { ...trash, blocked: true } } })
            report.target = { visibility: 'hidden', preview: '原内容已不可见' }
          }
          else if (!post) {
            resolution = 'content_unavailable'
          }
          else {
            save({ ...data.value, feedRevisions: nextFeedRevisions(data.value, post), posts: data.value.posts.filter(item => item.id !== report.targetId), comments: data.value.comments.filter(item => item.postId !== report.targetId), tasks: Object.fromEntries(Object.entries(data.value.tasks ?? {}).filter(([postId]) => postId !== report.targetId)), removedPosts: { ...data.value.removedPosts, [report.targetId]: 'hidden' } })
          }
        }
        else {
          const comment = data.value.comments.find(item => item.id === report.targetId)
          const entry = Object.entries(data.value.trashedPosts ?? {}).find(([, trash]) => trash.comments.some(item => item.id === report.targetId && !item.unavailable))
          if (!comment && entry) {
            const [postId, trash] = entry
            save({ ...data.value, trashedPosts: { ...data.value.trashedPosts, [postId]: { ...trash, comments: trash.comments.map(item => item.id === report.targetId ? { ...item, unavailable: true, content: '该评论已不可见' } : item) } } })
          }
          else if (!comment || comment.unavailable) {
            resolution = 'content_unavailable'
          }
          else {
            save({ ...data.value, comments: data.value.comments.map(item => item.id === comment.id ? { ...item, unavailable: true, content: '该评论已不可见' } : item), posts: data.value.posts.map(post => post.id === comment.postId ? { ...post, commentCount: Math.max(0, activeCommentCount(post.id) - (comment.audience === 'private' ? 0 : 1)) } : post) })
          }
        }
      }
      const resolvedAt = new Date().toISOString()
      Object.assign(report, { status: 'resolved', resolution, resolvedAt, adminNote: textIssue ? '' : note })
      if (action === 'hide')
        report.target = { ...report.target, visibility: resolution === 'content_hidden' ? 'hidden' : 'unavailable', preview: '原内容已不可见' }
      return { ...reportProjection(report), ...(textIssue ? { textIssue } : {}) }
    },
  }
  return Object.assign(repository, {
    snapshot: () => data.value,
    retry: retryLoad,
    reset: resetLocalData,
    retryMessages: notices.retry,
    resetMessages: notices.reset,
  })
}
