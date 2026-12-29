import type { CommunityPost, CommunityUser, PostInput } from '../../types/community'
import type { CommunityRepository, FeedQuery, OwnDataDeletionStatus, PendingContentDeletion, PostDeleteDecision, TrashedPostSummary } from './contract'
import type { CloudTransport } from './runtime'
import { clientRequestId, CommunityApiError } from './contract'
import { commentDto, count, notificationDto, object, pageDto, postDto, reportDto, reportTextIssueDto, taskDto, userDto } from './dto'
import { clearOwnCommunityCaches, ownDataStatusDto, pendingDeletionKey } from './own-data'
import { apiError } from './runtime'

export const COMMUNITY_ACTIONS = {
  bootstrap: 'bootstrapCurrentUser',
  profile: 'updateMyCommunityProfile',
  list: 'listPosts',
  feed: 'listFeedV2',
  probeFeed: 'probeFeedV2',
  lifecycle: 'changePostLifecycle',
  recycle: 'listMyTrashedPosts',
  detail: 'getPost',
  create: 'createPost',
  closePostDraftRequest: 'closePostDraftRequest',
  edit: 'updatePost',
  delete: 'deletePost',
  deleteCurrent: 'deletePostIfCurrent',
  cleanup: 'continueContentDeletion',
  status: 'setPostStatus',
  comments: 'listComments',
  commentDetail: 'getComment',
  comment: 'createComment',
  privateComment: 'createPrivateComment',
  deleteComment: 'deleteComment',
  task: 'getTask',
  mutateTask: 'mutateTask',
  myTasks: 'listMyTasks',
  notifications: 'listNotifications',
  read: 'markNotificationsRead',
  removeNotifications: 'deleteNotifications',
  report: 'reportContent',
  reports: 'listReports',
  resolveReport: 'resolveReport',
  moderate: 'moderateContent',
  ownDataStatus: 'getOwnDataDeletionStatus',
  ownDataStart: 'startOwnDataDeletion',
  ownDataProcess: 'processOwnDataDeletion',
  activate: 'activateMyCommunityAccount',
} as const

const identityBoundActions = new Set<string>([COMMUNITY_ACTIONS.profile, COMMUNITY_ACTIONS.feed, COMMUNITY_ACTIONS.probeFeed, COMMUNITY_ACTIONS.lifecycle, COMMUNITY_ACTIONS.recycle, COMMUNITY_ACTIONS.delete, COMMUNITY_ACTIONS.deleteCurrent, COMMUNITY_ACTIONS.deleteComment, COMMUNITY_ACTIONS.cleanup])

function postInput(input: PostInput) {
  const mediaAssetIds = (input as PostInput & { mediaAssetIds?: string[] }).mediaAssetIds
  if (mediaAssetIds !== undefined && (!Array.isArray(mediaAssetIds) || !mediaAssetIds.every(id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id) && !id.startsWith('lp_'))))
    throw new CommunityApiError('INVALID_INPUT', '请在当前共享社区重新选择图片。')
  return { category: input.type, content: input.content, context: input.context, lostFoundMode: input.lostFoundMode, location: input.location, eventTime: input.eventTime, reward: input.reward, deadline: input.deadline, ...(mediaAssetIds !== undefined && { mediaAssetIds }), ...(input.storeId !== undefined && { storeId: input.storeId }) }
}

function trashedPostDto(raw: unknown): TrashedPostSummary {
  const value = object(raw)
  const times = ['createdAt', 'trashedAt', 'restoreUntil'] as const
  if (typeof value.id !== 'string' || !/^[\w-]{1,100}$/.test(value.id)
    || !['dynamic', 'help', 'lost-found', 'task', 'activity'].includes(value.type as string)
    || typeof value.content !== 'string' || value.content.length > 1000
    || times.some(key => typeof value[key] !== 'string' || !Number.isFinite(Date.parse(value[key] as string)))
    || Date.parse(value.restoreUntil as string) <= Date.parse(value.trashedAt as string)
    || !Number.isSafeInteger(value.lifecycleRevision) || (value.lifecycleRevision as number) < 0
    || typeof value.canRestore !== 'boolean'
    || (value.canRestore ? value.blockedReason !== undefined : !['expired', 'moderated'].includes(value.blockedReason as string))) {
    throw apiError('INVALID_RESPONSE')
  }
  return { id: value.id, type: value.type as TrashedPostSummary['type'], content: value.content, createdAt: value.createdAt as string, trashedAt: value.trashedAt as string, restoreUntil: value.restoreUntil as string, lifecycleRevision: value.lifecycleRevision as number, canRestore: value.canRestore, ...(value.blockedReason !== undefined ? { blockedReason: value.blockedReason as 'expired' | 'moderated' } : {}) }
}

function feedInput(query: FeedQuery) {
  return { cursor: query.cursor, limit: query.limit, view: query.view, contextType: query.context?.type, contextId: query.context?.id, category: query.type, mine: query.mine, ...(query.storeId !== undefined && { storeId: query.storeId }) }
}

export function createCloudCommunityRepository(transport: CloudTransport, env: string): CommunityRepository {
  let user: CommunityUser | undefined
  let accountState: OwnDataDeletionStatus['status'] | undefined
  let sessionRevision = 0
  let identityRevision = 0
  const deletionOwnerKey = `nanyue:community:deletion-owner:v1:${env}`
  const cachedPosts = new Map<string, CommunityPost>()
  let markers: { likedBy: string[], favoritedBy: string[] } = { likedBy: [], favoritedBy: [] }
  let markerIssue = ''
  let markersLoaded = false
  let markerRevision = 0
  let pendingBackup: { key: string, sourceKey: string, rawJson: string } | undefined
  const markerKey = () => `nanyue:community:cloud-marks:v1:${env}:${user!.id}`
  function readMarkers() {
    markerRevision++
    markersLoaded = false
    try {
      const raw: unknown = uni.getStorageSync(markerKey())
      if (raw === '' || raw === null || raw === undefined) {
        markers = { likedBy: [], favoritedBy: [] }
      }
      else {
        if (typeof raw !== 'object' || Array.isArray(raw))
          throw new Error('Invalid markers')
        const value = raw as Record<string, unknown>
        for (const field of ['likedBy', 'favoritedBy'] as const) {
          if (!Array.isArray(value[field]) || !(value[field] as unknown[]).every(id => typeof id === 'string' && id.length > 0))
            throw new Error('Invalid markers')
        }
        markers = { likedBy: [...value.likedBy as string[]], favoritedBy: [...value.favoritedBy as string[]] }
      }
      markersLoaded = true
      markerIssue = ''
    }
    catch {
      markerIssue = '本机点赞和收藏读取异常，状态暂无法确认，已暂停写入。请重试读取；仍异常时可备份后重置。'
    }
  }
  function assertMarkersLoaded() {
    if (!markersLoaded)
      throw new Error(markerIssue || '请先读取本机点赞和收藏。')
  }
  function setUser(next: CommunityUser) {
    const changed = user?.id !== next.id
    user = next
    if (changed) {
      identityRevision++
      cachedPosts.clear()
      markerRevision++
      markersLoaded = false
      pendingBackup = undefined
    }
    return changed
  }
  function backupMarkers() {
    pendingBackup = undefined
    if (!user || !markerIssue)
      throw new Error('请先重新读取本机标记。')
    try {
      const sourceKey = markerKey()
      const raw: unknown = uni.getStorageSync(sourceKey)
      const rawJson = JSON.stringify(raw)
      if (rawJson === undefined)
        throw new Error('Invalid backup')
      const key = `${sourceKey}:backup:${Date.now()}:${Math.random().toString(36).slice(2)}`
      // Preserve the original value, including malformed primitives/fields.
      uni.setStorageSync(key, { sourceKey, raw, createdAt: new Date().toISOString() })
      const saved = object(uni.getStorageSync(key))
      if (saved.sourceKey !== sourceKey || !Object.hasOwn(saved, 'raw') || JSON.stringify(saved.raw) !== rawJson)
        throw new Error('Invalid backup')
      pendingBackup = { key, sourceKey, rawJson }
      return key
    }
    catch {
      throw new Error('本机标记备份失败，原数据未清理。请检查存储后重试。')
    }
  }
  function resetMarkers(backupKey: string) {
    markerRevision++
    const backup = pendingBackup
    pendingBackup = undefined
    if (!backup || backup.key !== backupKey || backup.sourceKey !== markerKey())
      throw new Error('请先完成备份，再确认重置。')
    const saved = object(uni.getStorageSync(backup.key))
    if (saved.sourceKey !== backup.sourceKey || JSON.stringify(saved.raw) !== backup.rawJson || JSON.stringify(uni.getStorageSync(backup.sourceKey)) !== backup.rawJson)
      throw new Error('本机标记或备份已变化，请重新读取并备份。原数据未清理。')
    const next = { likedBy: [], favoritedBy: [] }
    try {
      uni.setStorageSync(backup.sourceKey, next)
    }
    catch {
      throw new Error('本机标记重置失败，备份已保留。')
    }
    readMarkers()
    assertMarkersLoaded()
  }
  async function call(action: string, input: unknown = {}, accountControl = false) {
    if (!accountControl && accountState && accountState !== 'active')
      throw apiError(accountState === 'deleting' ? 'ACCOUNT_DELETING' : 'ACCOUNT_REQUIRED')
    const revision = sessionRevision
    const identity = identityRevision
    const response = object(await transport(action, input))
    if (!accountControl && revision !== sessionRevision)
      throw apiError(accountState === 'deleting' ? 'ACCOUNT_DELETING' : 'ACCOUNT_REQUIRED')
    if (identity !== identityRevision && identityBoundActions.has(action))
      throw apiError('CONFLICT')
    if (response.ok === false) {
      const error = object(response.error)
      if (error.code === 'ACCOUNT_REQUIRED' || error.code === 'ACCOUNT_DELETING') {
        accountState = error.code === 'ACCOUNT_REQUIRED' ? 'absent' : 'deleting'
        sessionRevision++
        cachedPosts.clear()
      }
      throw apiError(typeof error.code === 'string' ? error.code : 'INTERNAL_ERROR')
    }
    if (response.ok !== true || !Object.hasOwn(response, 'data'))
      throw apiError('INVALID_RESPONSE')
    return response.data
  }
  function acceptDeletionStatus(value: unknown) {
    const status = ownDataStatusDto(value)
    if (accountState !== status.status)
      sessionRevision++
    accountState = status.status
    return status
  }
  const deletionKey = (legacy = false) => pendingDeletionKey(env, user!.id, legacy ? 1 : 2)
  function markersForDeletion(key: string): PendingContentDeletion[] {
    const raw: unknown = uni.getStorageSync(key)
    if (raw === '' || raw === null || raw === undefined)
      return []
    if (!Array.isArray(raw) || !raw.every(item => item && ['post', 'comment'].includes(item.kind) && typeof item.id === 'string' && item.id
      && (item.attempt === undefined || typeof item.attempt === 'string'))) {
      throw new Error('本机内容删除进度读取异常，请重试；原记录未覆盖。')
    }
    return raw
  }
  function saveDeletionMarkers(key: string, next: PendingContentDeletion[]) {
    uni.setStorageSync(key, next)
    if (JSON.stringify(uni.getStorageSync(key)) !== JSON.stringify(next))
      throw new Error('本机删除进度保存失败，请重试。')
  }
  function settleMarker(key: string, entry: PendingContentDeletion, keep = false) {
    const pending = markersForDeletion(key)
    const current = pending.find(row => row.kind === entry.kind && row.id === entry.id)
    if (current && current.attempt !== entry.attempt)
      return
    // A cleanup probe may have seen the target before the first write. Renew
    // the attempt even when its earlier negative reply has not yet arrived.
    const next = pending.filter(row => row.kind !== entry.kind || row.id !== entry.id)
    if (keep)
      next.push({ ...entry, attempt: clientRequestId() })
    if (current || keep)
      saveDeletionMarkers(key, next)
  }
  async function deleteContent(kind: 'post' | 'comment', id: string, expected?: PostDeleteDecision) {
    if (!user)
      throw apiError('ACCOUNT_REQUIRED')
    // v1 clients replay a bare delete. Never expose a new intent in that ledger.
    const key = deletionKey()
    const identity = identityRevision
    const session = sessionRevision
    const entry = { kind, id, attempt: clientRequestId() }
    const pending = markersForDeletion(key)
    const other = pending.filter(item => item.kind !== kind || item.id !== id)
    try {
      saveDeletionMarkers(key, [...other, entry])
    }
    catch { throw new Error('未能保存删除进度，尚未发送删除请求。请检查本机存储后重试。') }
    try {
      if (kind === 'comment')
        await call(COMMUNITY_ACTIONS.deleteComment, { commentId: id })
      else if (expected === undefined)
        await call(COMMUNITY_ACTIONS.delete, { postId: id })
      else
        await call(COMMUNITY_ACTIONS.deleteCurrent, { postId: id, expected })
    }
    catch (error) {
      if (identity === identityRevision && session === sessionRevision) {
        const rejected = error instanceof CommunityApiError && ['CONFLICT', 'NOT_FOUND', 'FORBIDDEN', 'INVALID_INPUT'].includes(error.code)
        settleMarker(key, entry, !rejected || other.length !== pending.length)
      }
      throw error
    }
    if (identity !== identityRevision)
      throw apiError('CONFLICT')
    settleMarker(key, entry)
    if (kind === 'post')
      cachedPosts.delete(id)
  }
  function remember(post: CommunityPost) {
    const result = { ...post, likedBy: markersLoaded && markers.likedBy.includes(post.id) && user ? [user.id] : [], favoritedBy: markersLoaded && markers.favoritedBy.includes(post.id) && user ? [user.id] : [] }
    cachedPosts.set(result.id, result)
    return result
  }
  return {
    mode: 'cloud',
    environment: env,
    feedV2Enabled: import.meta.env?.VITE_COMMUNITY_FEED_V2 === '1',
    postLifecycleEnabled: import.meta.env?.VITE_COMMUNITY_POST_LIFECYCLE_UI === '1',
    postTrashEnabled: import.meta.env?.VITE_COMMUNITY_POST_TRASH_UI === '1',
    localInteractions: { issue: () => markerIssue, retry: readMarkers, apply: remember, backup: backupMarkers, reset: resetMarkers },
    pendingContentDeletions: () => user
      ? [...markersForDeletion(deletionKey(true)).map(row => ({ ...row, legacy: true })), ...markersForDeletion(deletionKey())]
      : [],
    async continueContentDeletion(entry) {
      if (!user)
        throw apiError('ACCOUNT_REQUIRED')
      const key = deletionKey(entry.legacy)
      const identity = identityRevision
      const { kind, id } = entry
      const completed = await call(COMMUNITY_ACTIONS.cleanup, { kind, id }).catch((error: unknown) => {
        if (error instanceof CommunityApiError && error.code === 'FORBIDDEN')
          return false
        throw error
      })
      if (identity !== identityRevision)
        throw apiError('CONFLICT')
      if (typeof completed !== 'boolean')
        throw apiError('INVALID_RESPONSE')
      settleMarker(key, entry)
      if (completed && kind === 'post')
        cachedPosts.delete(id)
      return completed
    },
    async initialize() {
      setUser(userDto(await call(COMMUNITY_ACTIONS.bootstrap), true))
      readMarkers()
      return user!
    },
    async activateAccount() {
      const next = userDto(await call(COMMUNITY_ACTIONS.activate, { confirm: true }, true), true)
      sessionRevision++
      accountState = 'active'
      setUser(next)
      readMarkers()
      return next
    },
    async getOwnDataDeletionStatus() {
      return acceptDeletionStatus(await call(COMMUNITY_ACTIONS.ownDataStatus, {}, true))
    },
    async startOwnDataDeletion() {
      // Retain only the public cache owner until local cleanup is confirmed, so
      // a restart after the final server batch can still find this user's keys.
      if (user) {
        try {
          uni.setStorageSync(deletionOwnerKey, user.id)
          if (uni.getStorageSync(deletionOwnerKey) !== user.id)
            throw new Error('Owner not saved')
        }
        catch { throw new Error('未能保存本机清理范围，尚未开始删除。请检查设备存储后重试。') }
      }
      accountState = 'deleting'
      sessionRevision++
      return acceptDeletionStatus(await call(COMMUNITY_ACTIONS.ownDataStart, { confirm: true }, true))
    },
    async processOwnDataDeletion() {
      return acceptDeletionStatus(await call(COMMUNITY_ACTIONS.ownDataProcess, {}, true))
    },
    clearOwnLocalCaches() {
      const saved: unknown = uni.getStorageSync(deletionOwnerKey)
      const owner = user?.id || (typeof saved === 'string' ? saved : undefined)
      if (owner)
        clearOwnCommunityCaches('cloud', env, owner)
      if (!saved || saved === owner) {
        uni.removeStorageSync(deletionOwnerKey)
        if (uni.getStorageSync(deletionOwnerKey))
          throw new Error('本机清理进度尚未移除，请重试。')
      }
      sessionRevision++
      markerRevision++
      user = undefined
      cachedPosts.clear()
      markers = { likedBy: [], favoritedBy: [] }
      markersLoaded = false
      markerIssue = ''
      pendingBackup = undefined
    },
    async updateProfile(profile) {
      const next = userDto(await call(COMMUNITY_ACTIONS.profile, { displayName: profile.nickname, major: profile.major, className: profile.className, ...(profile.avatarAssetId !== undefined && { avatarAssetId: profile.avatarAssetId }), ...(profile.completeProfileSetup && { completeProfileSetup: true }) }), true)
      if (setUser(next))
        readMarkers()
      return user!
    },
    async listPosts(query = {}) {
      const data = await call(COMMUNITY_ACTIONS.list, feedInput(query))
      const page = pageDto(data, postDto)
      return { ...page, items: page.items.map(remember) }
    },
    async listFeedV2(query) {
      const data = object(await call(COMMUNITY_ACTIONS.feed, feedInput(query)))
      const page = pageDto(data, postDto)
      if ((page.hasMore && (!page.cursor || page.cursor === query.cursor))
        || (query.cursor
          ? data.pinned !== undefined || data.headToken !== undefined
          : !Array.isArray(data.pinned) || data.pinned.length > 10 || typeof data.headToken !== 'string' || !data.headToken)) {
        throw apiError('INVALID_RESPONSE')
      }
      const pinned = Array.isArray(data.pinned) ? data.pinned.map(postDto) : undefined
      return { ...page, items: page.items.map(remember), ...(pinned && { pinned: pinned.map(remember), headToken: data.headToken as string }) }
    },
    async probeFeedV2({ query, headToken }) {
      const data = object(await call(COMMUNITY_ACTIONS.probeFeed, { query: feedInput(query), headToken }))
      if (typeof data.hasNew !== 'boolean')
        throw apiError('INVALID_RESPONSE')
      return { hasNew: data.hasNew }
    },
    async changePostLifecycle(input) {
      const data = object(await call(COMMUNITY_ACTIONS.lifecycle, input))
      const revision = count(data.revision)
      const post = data.post === undefined ? undefined : postDto(data.post)
      if (post && (post.id !== input.postId || post.lifecycleRevision !== revision))
        throw apiError('INVALID_RESPONSE')
      if (!post)
        cachedPosts.delete(input.postId)
      return { revision, post: post && remember(post) }
    },
    async listMyTrashedPosts(input = {}) {
      const result = pageDto(await call(COMMUNITY_ACTIONS.recycle, input), trashedPostDto)
      if (result.hasMore && (!result.cursor || result.cursor === input.cursor))
        throw apiError('INVALID_RESPONSE')
      return result
    },
    async getPost(id) {
      try {
        return remember(postDto(await call(COMMUNITY_ACTIONS.detail, { postId: id })))
      }
      catch (error) {
        if (error instanceof CommunityApiError && ['NOT_FOUND', 'POST_DELETED', 'POST_HIDDEN', 'FORBIDDEN'].includes(error.code)) {
          cachedPosts.delete(id)
          if (error.code === 'NOT_FOUND')
            return undefined
        }
        throw error
      }
    },
    async listComments(postId, cursor) { return pageDto(await call(COMMUNITY_ACTIONS.comments, { postId, cursor, includePrivate: true }), commentDto) },
    async getComment(commentId) {
      try {
        return commentDto(await call(COMMUNITY_ACTIONS.commentDetail, { commentId, includePrivate: true }))
      }
      catch (error) {
        if (error instanceof CommunityApiError && error.code === 'NOT_FOUND')
          return undefined
        throw error
      }
    },
    async createPost(input, clientRequestId) { return remember(postDto(await call(COMMUNITY_ACTIONS.create, { ...postInput(input), clientRequestId }))) },
    async closePostDraftRequest(clientRequestId) {
      const result = object(await call(COMMUNITY_ACTIONS.closePostDraftRequest, { clientRequestId }))
      if (result.status === 'closed')
        return { status: 'closed' }
      if (result.status === 'published' && typeof result.postId === 'string' && /^post_[\w-]{1,100}$/.test(result.postId))
        return { status: 'published', postId: result.postId }
      throw apiError('INVALID_RESPONSE')
    },
    async updatePost(postId, input, expectedRevision, expectedMediaAssetIds) {
      return remember(postDto(await call(COMMUNITY_ACTIONS.edit, {
        ...postInput(input),
        postId,
        expectedRevision,
        ...(input.mediaAssetIds !== undefined && expectedMediaAssetIds && { expectedMediaAssetIds }),
      })))
    },
    async deletePost(postId, expected) {
      await deleteContent('post', postId, expected)
    },
    async setPostStatus(postId, status) { return remember(postDto(await call(COMMUNITY_ACTIONS.status, { postId, status }))) },
    async createComment(input, clientRequestId) {
      const action = input.audience === 'private' ? COMMUNITY_ACTIONS.privateComment : COMMUNITY_ACTIONS.comment
      return commentDto(await call(action, { ...input, clientRequestId }))
    },
    async deleteComment(commentId) { await deleteContent('comment', commentId) },
    async getTask(postId) { return taskDto(await call(COMMUNITY_ACTIONS.task, { postId })) },
    async mutateTask(input, clientRequestId) { return taskDto(await call(COMMUNITY_ACTIONS.mutateTask, { ...input, clientRequestId })) },
    async listMyTasks(role, cursor) {
      const page = pageDto(await call(COMMUNITY_ACTIONS.myTasks, { role, cursor }), postDto)
      return { ...page, items: page.items.map(remember) }
    },
    async toggleInteraction(id, field) {
      assertMarkersLoaded()
      if (!user || !cachedPosts.has(id))
        throw apiError('NOT_FOUND')
      const revision = markerRevision
      const sourceKey = markerKey()
      // Markers are local, but visibility must be confirmed before returning a post.
      let post: CommunityPost
      try {
        post = postDto(await call(COMMUNITY_ACTIONS.detail, { postId: id }))
      }
      catch (error) {
        cachedPosts.delete(id)
        throw error
      }
      // A recovery or identity change invalidates work begun before its await.
      assertMarkersLoaded()
      if (revision !== markerRevision || sourceKey !== markerKey())
        throw new Error('本机标记或身份已变化，本次操作未保存。请确认当前状态后重试。')
      const ids = markers[field].includes(id) ? markers[field].filter(value => value !== id) : [...markers[field], id]
      const next = { ...markers, [field]: ids }
      try {
        uni.setStorageSync(sourceKey, next)
      }
      catch { throw new Error('本机收藏保存失败，请检查存储空间。') }
      markers = next
      return remember(post)
    },
    favoriteIds: () => {
      assertMarkersLoaded()
      return [...markers.favoritedBy]
    },
    async listNotifications(cursor) {
      const data = await call(COMMUNITY_ACTIONS.notifications, { cursor, includeFeedback: true })
      const payload = object(data)
      return { ...pageDto(data, notificationDto), unreadCount: count(payload.unreadCount), ...(payload.readBefore !== undefined && { readBefore: count(payload.readBefore) }) }
    },
    async markNotificationsRead(ids, readBefore) { await call(COMMUNITY_ACTIONS.read, { ids, includeFeedback: true, ...(readBefore !== undefined && { readBefore }) }) },
    async deleteNotifications(ids) { await call(COMMUNITY_ACTIONS.removeNotifications, { ids }) },
    async report(input) {
      const result = object(await call(COMMUNITY_ACTIONS.report, input))
      if (typeof result.created !== 'boolean' || !['open', 'resolved'].includes(result.status as string))
        throw apiError('INVALID_RESPONSE')
      const textIssue = reportTextIssueDto(result.textIssue)
      return { created: result.created, status: result.status as 'open' | 'resolved', ...(textIssue ? { textIssue } : {}) }
    },
    async listReports(cursor, status = 'open') { return pageDto(await call(COMMUNITY_ACTIONS.reports, { cursor, status }), reportDto) },
    async resolveReport(reportId, action, adminNote) {
      const data = object(await call(COMMUNITY_ACTIONS.resolveReport, { reportId, action, adminNote }))
      const textIssue = reportTextIssueDto(data.textIssue)
      return { ...reportDto(data), ...(textIssue ? { textIssue } : {}) }
    },
  }
}
