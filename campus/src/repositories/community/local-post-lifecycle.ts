import type { CommunityPost, CommunitySnapshot, CommunityUser } from '../../types/community'
import type { PostLifecycleInput, TrashedPostSummary } from './contract'
import type { TextModerationAdapter } from './moderation'
import { CommunityApiError } from './contract'
import { activeLocalPin, historicalPost } from './local-feed'
import { assertPublishable, postText } from './moderation'

interface LocalLifecycleContext {
  read: () => { snapshot: CommunitySnapshot, user: CommunityUser, generation: number }
  save: (snapshot: CommunitySnapshot) => void
  project: (id: string) => Promise<CommunityPost>
  moderation: TextModerationAdapter
  clock: () => number
  options: { lifecycle?: boolean, trashRetentionMs?: number }
}

export function postRevision(post: CommunityPost) {
  const value = post.editRevision ?? 0
  if (!Number.isSafeInteger(value) || value < 0 || value >= Number.MAX_SAFE_INTEGER)
    throw new CommunityApiError('INVALID_RESPONSE', '本机编辑版本异常，已暂停写入以保护内容。')
  return value
}

export function nextFeedRevisions(snapshot: CommunitySnapshot, post: CommunityPost) {
  const revisions = { ...snapshot.feedRevisions }
  for (const type of [undefined, post.type]) {
    for (const context of post.context ? [undefined, post.context] : [undefined]) {
      for (const author of [undefined, post.authorId]) {
        const scope = JSON.stringify([type, context?.type, context?.id, author])
        revisions[scope] = (revisions[scope] ?? 0) + 1
      }
    }
  }
  return revisions
}

// Keep opaque cursors local to this repository instance. Only the snapshot
// and its lifecycle receipts survive a restart.
export function createLocalPostLifecycle(context: LocalLifecycleContext) {
  const { clock, moderation, options, project, save } = context
  const recycleSessions = new Map<string, { observedAt: number, generation: number, owner: string, limit: number, boundary: { time: number, id: string } }>()
  let recycleSequence = 0

  async function changePostLifecycle(input: PostLifecycleInput) {
    const { postId, action, expectedRevision, pinUntil, clientRequestId } = input
    const privileged = action === 'pin' || action === 'unpin'
    const recycle = action === 'trash' || action === 'restore'
    const retention = options.trashRetentionMs
    if (!options.lifecycle || (recycle && (!Number.isSafeInteger(retention) || retention! <= 0)))
      throw new CommunityApiError('FORBIDDEN', '新版帖子操作暂未开放。')
    if (!/^[\w-]{1,100}$/.test(clientRequestId) || !/^[\w-]{1,100}$/.test(postId)
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER
      || !['pin', 'unpin', 'archive', 'unarchive', 'trash', 'restore'].includes(action)) {
      throw new CommunityApiError('INVALID_INPUT', '帖子操作参数无效。')
    }
    const expiry = pinUntil === undefined ? undefined : Date.parse(pinUntil)
    if (expiry !== undefined && (action !== 'pin' || !Number.isFinite(expiry) || new Date(expiry).toISOString() !== pinUntil))
      throw new CommunityApiError('INVALID_INPUT', '置顶时间无效。')
    let source = context.read()
    const { generation, user } = source
    const requestKey = `lifecycle:${user.id}:${clientRequestId}`
    const intent = JSON.stringify([postId, action, expectedRevision, pinUntil])
    function read(snapshot: CommunitySnapshot) {
      const trash = snapshot.trashedPosts?.[postId]
      const active = snapshot.posts.find(item => item.id === postId)
      const post = active ?? trash?.post
      if (privileged && user.role !== 'admin')
        throw new CommunityApiError('FORBIDDEN', '需要管理员权限。')
      if (!post || (!privileged && post.authorId !== user.id))
        throw new CommunityApiError('NOT_FOUND', '帖子不存在或不可见。')
      const prior = snapshot.lifecycleRequests?.[requestKey]
      const now = clock()
      if (prior) {
        if (prior.intent !== intent)
          throw new CommunityApiError('CONFLICT', '请求标识已使用。')
        return { post, active, trash, now, replay: true }
      }
      if ((post.lifecycleRevision ?? 0) !== expectedRevision
        || (action === 'restore' ? (!trash || trash.blocked || trash.until <= now || active) : !active)
        || (action === 'pin' && (historicalPost(post, now) || (expiry !== undefined && expiry <= now)))
        || (action === 'archive' && (post.feedMeta?.archivedAt || post.type === 'task'))
        || (action === 'unarchive' && !post.feedMeta?.archivedAt)
        || (recycle && post.type === 'task' && ['confirming', 'in_progress', 'awaiting_completion'].includes(post.status ?? 'open'))) {
        throw new CommunityApiError('CONFLICT', '帖子状态已变化或当前无法操作。')
      }
      return { post, active, trash, now, replay: false }
    }
    let current = read(source.snapshot)
    if (action === 'restore' && !current.replay) {
      const reviewed = JSON.stringify(current.trash)
      await assertPublishable(moderation, { kind: 'post', content: postText(current.post) })
      // Moderation can outlive a deletion, account switch or another review.
      source = context.read()
      if (generation !== source.generation || user.id !== source.user.id)
        throw new CommunityApiError('CONFLICT', '本机账号已变化。')
      current = read(source.snapshot)
      if (!current.replay && reviewed !== JSON.stringify(current.trash))
        throw new CommunityApiError('CONFLICT', '帖子正文或处置状态已变化，请重新审核。')
    }
    const { snapshot } = source
    const { post, active, trash, now, replay } = current
    if (replay)
      return { revision: post.lifecycleRevision ?? 0, ...(active && { post: await project(postId) }) }
    const feedMeta = { ...post.feedMeta }
    const updated = { ...post, lifecycleRevision: expectedRevision + 1, updatedAt: new Date(now).toISOString(), pinned: undefined, feedMeta }
    if (action === 'pin') {
      if (snapshot.posts.filter(item => item.id !== postId && activeLocalPin(item, now)).length >= 3)
        throw new CommunityApiError('CONFLICT', '置顶名额已满。')
      feedMeta.pinnedAt = updated.updatedAt
      feedMeta.pinUntil = pinUntil
    }
    else if (action !== 'unarchive') {
      delete feedMeta.pinnedAt
      delete feedMeta.pinUntil
    }
    if (action === 'archive')
      feedMeta.archivedAt = updated.updatedAt
    if (action === 'unarchive')
      delete feedMeta.archivedAt
    const next: CommunitySnapshot = {
      ...snapshot,
      posts: snapshot.posts.map(item => item.id === postId ? updated : item),
      lifecycleRequests: { ...snapshot.lifecycleRequests, [requestKey]: { postId, intent } },
      feedRevisions: privileged ? snapshot.feedRevisions : nextFeedRevisions(snapshot, post),
    }
    if (recycle) {
      next.removedPosts = { ...next.removedPosts }
      next.trashedPosts = { ...next.trashedPosts }
      next.tasks = { ...next.tasks }
      if (action === 'trash') {
        const until = now + retention!
        if (!Number.isSafeInteger(until))
          throw new CommunityApiError('FORBIDDEN', '回收窗口暂未配置。')
        next.trashedPosts[postId] = { post: updated, comments: next.comments.filter(comment => comment.postId === postId), task: next.tasks[postId], until }
        next.removedPosts[postId] = 'hidden'
        next.posts = next.posts.filter(item => item.id !== postId)
        next.comments = next.comments.filter(comment => comment.postId !== postId)
        delete next.tasks[postId]
      }
      else {
        delete next.removedPosts[postId]
        delete next.trashedPosts[postId]
        next.posts.push({ ...updated, editRevision: postRevision(post) + 1 })
        next.comments = [...next.comments, ...trash!.comments]
        if (trash!.task)
          next.tasks[postId] = trash!.task
      }
    }
    save(next)
    return { revision: updated.lifecycleRevision, ...(action !== 'trash' && { post: await project(postId) }) }
  }

  async function listMyTrashedPosts(input: { limit?: number, cursor?: string } = {}) {
    if (!options.lifecycle || !Number.isSafeInteger(options.trashRetentionMs) || (options.trashRetentionMs ?? 0) <= 0)
      throw new CommunityApiError('FORBIDDEN', '回收站暂未开放。')
    const { snapshot, generation, user } = context.read()
    const owner = user.id
    const limit = input.limit ?? 20
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new CommunityApiError('INVALID_INPUT', '分页大小无效。')
    const now = clock()
    const prior = input.cursor === undefined ? undefined : recycleSessions.get(input.cursor)
    if (input.cursor !== undefined && (!prior || prior.owner !== owner || prior.generation !== generation || prior.limit !== limit || now < prior.observedAt || now - prior.observedAt >= 15 * 60 * 1000))
      throw new CommunityApiError('CONFLICT', '回收列表已变化，请刷新后重试。')
    const observedAt = prior?.observedAt ?? now
    const key = (entry: NonNullable<CommunitySnapshot['trashedPosts']>[string]) => Date.parse(entry.post.updatedAt ?? entry.post.createdAt)
    const rows = Object.values(snapshot.trashedPosts ?? {})
      .filter(entry => entry.post.authorId === owner && key(entry) <= observedAt
        && (!prior || key(entry) < prior.boundary.time || (key(entry) === prior.boundary.time && entry.post.id < prior.boundary.id)))
      .sort((a, b) => key(b) - key(a) || (a.post.id < b.post.id ? 1 : a.post.id > b.post.id ? -1 : 0))
    const hasMore = rows.length > limit
    const selected = rows.slice(0, limit)
    const items: TrashedPostSummary[] = selected.map((entry) => {
      const expired = entry.until <= now
      return { id: entry.post.id, type: entry.post.type, content: entry.post.content, createdAt: entry.post.createdAt, trashedAt: new Date(key(entry)).toISOString(), restoreUntil: new Date(entry.until).toISOString(), lifecycleRevision: entry.post.lifecycleRevision ?? 0, canRestore: !entry.blocked && !expired, ...(entry.blocked || expired ? { blockedReason: entry.blocked ? 'moderated' as const : 'expired' as const } : {}) }
    })
    let cursor: string | undefined
    if (hasMore) {
      const last = selected.at(-1)!
      if (recycleSessions.size >= 128)
        recycleSessions.delete(recycleSessions.keys().next().value!)
      cursor = `local.recycle.${(++recycleSequence).toString(36)}.${Math.random().toString(36).slice(2)}.${now.toString(36)}`
      recycleSessions.set(cursor, { observedAt, generation, owner, limit, boundary: { time: key(last), id: last.post.id } })
    }
    return { items, hasMore, ...(cursor && { cursor }) }
  }

  return { changePostLifecycle, listMyTrashedPosts }
}
