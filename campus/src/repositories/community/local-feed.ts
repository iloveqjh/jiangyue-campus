import type { CommunityPost } from '../../types/community'
import type { FeedQuery } from './contract'
import { CommunityApiError } from './contract'

const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const key = (post: CommunityPost) => ({ time: Date.parse(post.createdAt), id: post.id })
type Key = ReturnType<typeof key>
const compare = (a: Key, b: Key) => a.time - b.time || compareId(a.id, b.id)
const sessionMs = 15 * 60 * 1000

export function historicalPost(post: CommunityPost, now: number) {
  return !!post.feedMeta?.archivedAt || (post.type === 'activity' && (post.status === 'ended'
    || Date.parse(post.feedMeta?.expiresAt ?? '') <= now))
}

export function activeLocalPin(post: CommunityPost, now: number) {
  return !!post.feedMeta?.pinnedAt && !historicalPost(post, now)
    && (!post.feedMeta.pinUntil || Date.parse(post.feedMeta.pinUntil) > now)
}

interface Session {
  observedAt: number
  scope: string
  version: string
  pinsVersion: string
  kind: 'page' | 'head'
  boundary?: Key
  ties?: string[]
  tieFloor?: string
}

export function createLocalFeed(clock: () => number, load: (query: FeedQuery) => { posts: CommunityPost[], user: string, generation: number, revision: number }) {
  const sessions = new Map<string, Session>()
  let sequence = 0
  function store(session: Session) {
    if (sessions.size >= 128)
      sessions.delete(sessions.keys().next().value!)
    const token = `local.2.${(++sequence).toString(36)}.${Math.random().toString(36).slice(2)}`
    sessions.set(token, session)
    return token
  }
  function restart(): never {
    throw new CommunityApiError('CONFLICT', '信息流已变化，请刷新后继续。')
  }
  function read(query: FeedQuery, token?: string, kind: Session['kind'] = 'page') {
    const now = clock()
    const { user, generation, revision, posts } = load(query)
    const { type, context, mine, storeId, view = 'latest', limit = 20 } = query
    if (!Number.isInteger(limit) || limit < 1 || limit > 50 || !['latest', 'history'].includes(view))
      throw new CommunityApiError('INVALID_INPUT', '分页参数无效。')
    const scope = JSON.stringify([user, generation, type, context?.type, context?.id, !!mine, view, limit, storeId])
    const session = token === undefined ? undefined : sessions.get(token)
    if (token !== undefined && (!session || session.kind !== kind || session.scope !== scope || now < session.observedAt || now - session.observedAt >= sessionMs))
      restart()
    const observedAt = session?.observedAt ?? now
    const matched = posts.filter(post => (!type || post.type === type) && (!mine || post.authorId === user)
      && (!storeId || post.storeId === storeId)
      && (!context || (post.context?.type === context.type && post.context?.id === context.id)))
    const pinned = view === 'latest'
      ? matched.filter(post => activeLocalPin(post, now))
          .sort((a, b) => Date.parse(b.feedMeta!.pinnedAt!) - Date.parse(a.feedMeta!.pinnedAt!) || compareId(b.id, a.id))
      : []
    const pinsVersion = JSON.stringify(pinned.map(post => [post.id, post.lifecycleRevision]))
    const version = JSON.stringify([revision, pinsVersion])
    const pinIds = new Set(pinned.map(post => post.id))
    const regular = matched.filter(post => !pinIds.has(post.id) && historicalPost(post, now) === (view === 'history'))
    return { now, scope, version, pinsVersion, observedAt, session, limit, pinned, regular }
  }
  return {
    list(query: FeedQuery) {
      const { scope, version, pinsVersion, observedAt, session, limit, pinned, regular } = read(query, query.cursor)
      if (session && session.version !== version)
        restart()
      const page = regular.filter((post) => {
        const next = key(post)
        return next.time <= observedAt && (!session?.boundary || compare(next, session.boundary) < 0)
      }).sort((a, b) => compare(key(b), key(a))).slice(0, limit + 1)
      const hasMore = page.length > limit
      const items = page.slice(0, limit).map(post => ({ ...post, pinned: undefined }))
      const head = items[0] && key(items[0])
      const last = items.at(-1)
      return {
        items,
        hasMore,
        ...(hasMore && { cursor: store({ kind: 'page', scope, version, pinsVersion, observedAt, boundary: key(last!) }) }),
        ...(!session && {
          pinned: pinned.map(post => ({ ...post, pinned: true })),
          headToken: store({ kind: 'head', scope, version, pinsVersion, observedAt, boundary: head, ties: head && items.filter(post => Date.parse(post.createdAt) === head.time).map(post => post.id), tieFloor: head && hasMore && Date.parse(last!.createdAt) === head.time ? last!.id : undefined }),
        }),
      }
    },
    probe(query: FeedQuery, token: string) {
      if (typeof token !== 'string')
        restart()
      const { now, version, pinsVersion, session, regular } = read(query, token, 'head')
      const { boundary, ties, tieFloor } = session!
      const hasNew = pinsVersion !== session!.pinsVersion || regular.some((post) => {
        const next = key(post)
        if (next.time > now)
          return false
        if (!boundary || next.time !== boundary.time || now - boundary.time > 60000)
          return !boundary || compare(next, boundary) > 0
        return (!tieFloor || next.id >= tieFloor) && !ties?.includes(next.id)
      })
      if (!hasNew && version !== session!.version)
        restart()
      return { hasNew }
    },
  }
}
