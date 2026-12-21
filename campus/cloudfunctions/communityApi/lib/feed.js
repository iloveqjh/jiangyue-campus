const { Buffer } = require('node:buffer')
const { createCipheriv, createDecipheriv, createHmac, randomBytes } = require('node:crypto')
const process = require('node:process')
const { accountVisibility, freshUser } = require('./auth')
const { feedPostDto } = require('./dto')
const { withPostStore } = require('./shops')
const { ApiError, context, fail, hash, id, oneOf, pageInput, progress, record, text } = require('./validation')

const FEED_STATE_ID = '_community_feed_v2'
const BATCH_SIZE = 24
const MAX_BATCHES = 4
const feedFields = { editHistory: false, mediaAssetIds: false, authorAccountKey: false }
// The final visibility check supplies the media for both pinned and ordinary posts.
const scanFields = { ...feedFields, media: false, linkedStore: false }
const SESSION_MS = 15 * 60 * 1000
const recentMs = 60 * 1000

function feedScopeId(filter) {
  return `_feed_scope_${hash(filter.category, filter['context.type'], filter['context.id'], filter.authorUserId)}`
}

function feedSettings(options) {
  const env = process.env
  const key = options.feedKey ?? env.COMMUNITY_FEED_V2_KEY
  const retentionMs = options.trashRetentionMs ?? Number(env.COMMUNITY_POST_TRASH_RETENTION_MS)
  const pinLimit = options.pinLimit ?? Number(env.COMMUNITY_FEED_PIN_LIMIT)
  return {
    key: typeof key === 'string' && Buffer.byteLength(key) >= 32 ? key : undefined,
    read: options.feedEnabled ?? env.COMMUNITY_FEED_V2_ENABLED === '1',
    write: options.lifecycleEnabled ?? env.COMMUNITY_POST_LIFECYCLE_ENABLED === '1',
    retentionMs: Number.isSafeInteger(retentionMs) && retentionMs > 0 ? retentionMs : undefined,
    pinLimit: Number.isInteger(pinLimit) && pinLimit >= 1 && pinLimit <= 10 ? pinLimit : 3,
  }
}

function postFilter(q, user) {
  const filter = { visibility: 'active' }
  if (q.category !== undefined)
    filter.category = oneOf(q.category, ['dynamic', 'help', 'lost-found', 'task', 'activity'])
  if (q.contextType !== undefined || q.contextId !== undefined) {
    if (q.contextType !== 'course')
      fail('INVALID_INPUT', '课程关联类型无效。')
    filter['context.type'] = 'course'
    filter['context.id'] = text(q.contextId, 180)
  }
  if (q.storeId !== undefined)
    filter.storeId = id(q.storeId)
  if (q.mine === true)
    filter.authorUserId = user.publicUserId
  return filter
}

const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15
const postKey = row => ({ time: row.createdAt, id: row._id })
const archived = row => timestamp(row.archivedAt)
function pinState(state) {
  const ids = state?.pinIds ?? []
  if (!Array.isArray(ids) || ids.length > 10 || !ids.every(value => typeof value === 'string'))
    throw new Error('Invalid pin registry')
  return ids
}
function historical(row, now) {
  return archived(row) || (row.category === 'activity'
    && (row.progressStatus === 'ended' || (timestamp(row.expiresAt) && row.expiresAt <= now)))
}
function activePin(row, now) {
  return row?.visibility === 'active' && !historical(row, now) && timestamp(row.pin?.at)
    && (row.pin.until === undefined || (timestamp(row.pin.until) && row.pin.until > now))
}
function comparePins(a, b) {
  return b.pin.at - a.pin.at || (a._id < b._id ? 1 : a._id > b._id ? -1 : 0)
}
function validPost(row) {
  const valid = !row.trash && timestamp(row.createdAt) && timestamp(row.updatedAt) && (row.editedAt === undefined || timestamp(row.editedAt))
    && typeof row.content === 'string' && !!row.content
    && typeof row.authorUserId === 'string' && row.author?.publicUserId === row.authorUserId
    && typeof row.author.displayName === 'string' && !!row.author.displayName && /^[\w-]{1,100}$/.test(row._id)
    && [row.commentCount, row.editRevision ?? 0, row.lifecycleRevision ?? 0].every(value => Number.isSafeInteger(value) && value >= 0)
    && [row.author.major, row.author.className, row.location, row.eventTime, row.reward, row.deadline].every(value => value == null || typeof value === 'string')
    && Object.hasOwn(progress, row.category) && (row.category === 'dynamic' ? row.progressStatus === undefined : progress[row.category].includes(row.progressStatus))
  if (!valid)
    return false
  try {
    context(row.context)
    return true
  }
  catch (error) {
    if (error instanceof ApiError)
      return false
    throw error
  }
}
function matches(row, filter) {
  return Object.entries(filter).every(([key, value]) => key.split('.').reduce((item, part) => item?.[part], row) === value)
}
function restart() {
  fail('CONFLICT', '信息流已变化，请刷新后继续。')
}

function tokenCodec(key) {
  const secret = createHmac('sha256', key).update('community-feed-v2:encryption').digest()
  const fingerprint = value => createHmac('sha256', key).update(JSON.stringify(value)).digest('base64url')
  return {
    fingerprint,
    seal(value, scope, kind) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', secret, iv)
      cipher.setAAD(Buffer.from(`2:${kind}:${scope}`))
      const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
      return `2.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')}`
    },
    open(token, scope, kind, now) {
      if (typeof token !== 'string' || token.length > 8192 || !/^2\.[\w-]+$/.test(token))
        restart()
      try {
        const data = Buffer.from(token.slice(2), 'base64url')
        if (data.toString('base64url') !== token.slice(2))
          restart()
        const cipher = createDecipheriv('aes-256-gcm', secret, data.subarray(0, 12))
        cipher.setAAD(Buffer.from(`2:${kind}:${scope}`))
        cipher.setAuthTag(data.subarray(12, 28))
        const value = JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString())
        if (now < value.observedAt || now - value.observedAt >= SESSION_MS)
          restart()
        return value
      }
      catch { restart() }
    },
  }
}

function createFeedActions(db, settings, clock, postReferences) {
  const codec = settings.key && tokenCodec(settings.key)

  function query(input, user) {
    if (!settings.read || !codec)
      fail('FORBIDDEN', '新版信息流暂未开放。')
    const q = record(input)
    const filter = postFilter(q, user)
    const view = oneOf(q.view ?? 'latest', ['latest', 'history'])
    const { limit } = pageInput({ limit: q.limit })
    const scope = codec.fingerprint([filter, view, limit, user._id, user.publicUserId])
    let readable = accountVisibility(db)
    return {
      filter,
      view,
      limit,
      scope,
      author: row => readable(row.authorUserId),
      profile: row => readable.account(row.authorUserId),
      preloadAuthors: rows => readable.preload(rows.map(row => row.authorUserId)),
      resetAuthors(includeProfiles) { readable = accountVisibility(db, includeProfiles) },
    }
  }

  async function snapshot(q, now) {
    const scope = feedScopeId(q.filter)
    const latest = q.view === 'latest'
    // Read both revisions in one query, independently before and after the scan.
    const metadata = await db.getMany('posts', latest ? [FEED_STATE_ID, scope] : [scope])
    const scoped = metadata.find(row => row._id === scope)
    const ids = latest ? pinState(metadata.find(row => row._id === FEED_STATE_ID)) : []
    const rows = ids.length ? await db.getMany('posts', ids, scanFields) : []
    const candidates = rows.filter(row => matches(row, q.filter) && validPost(row) && activePin(row, now))
    await q.preloadAuthors(candidates)
    const pinned = (await Promise.all(candidates
      .map(async row => await q.author(row) ? row : undefined))).filter(Boolean).sort(comparePins)
    const pinsVersion = codec.fingerprint(pinned.map(row => [row._id, row.pin.at, row.pin.until, row.lifecycleRevision]))
    const contentVersion = codec.fingerprint(['scoped-v1', scoped?.feedRevision ?? 0])
    const version = codec.fingerprint([contentVersion, pinsVersion])
    return { pinned, pinsVersion, contentVersion, version }
  }

  async function scan(q, now, pinned, bounds, wanted, accept = () => true, probe = false) {
    const items = []
    const pins = new Set(pinned.map(row => row._id))
    let cursor = bounds.cursor
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const limit = batch ? BATCH_SIZE : Math.min(BATCH_SIZE, wanted - items.length + (probe ? 0 : 1))
      const rows = await db.feedPosts(q.filter, { ...bounds, cursor, limit, fields: scanFields })
      const valid = rows.filter(validPost)
      if (valid.length !== rows.length)
        console.warn('communityApi feed invalid rows', rows.length - valid.length)
      const candidates = valid.filter(row => !pins.has(row._id) && accept(row)
        && historical(row, now) === (q.view === 'history'))
      await q.preloadAuthors(candidates)
      const qualified = new Set((await Promise.all(candidates.map(async row => await q.author(row) ? row._id : undefined))).filter(Boolean))
      for (const row of rows) {
        if (qualified.has(row._id)) {
          if (items.length === wanted)
            return { items, cursor, hasMore: true }
          items.push(row)
          if (probe)
            return { items, hasMore: false }
        }
        // Encrypted continuation includes skipped boundaries, never a plaintext hidden key.
        cursor = postKey(row)
      }
      if (rows.length < limit)
        return { items, cursor, hasMore: false }
    }
    return { items, cursor, hasMore: true }
  }

  return {
    async listFeedV2(input, user) {
      const q = query(input, user)
      const now = clock()
      const prior = input.cursor === undefined ? undefined : codec.open(input.cursor, q.scope, 'page', now)
      const observedAt = prior?.observedAt ?? now
      const before = await snapshot(q, now)
      if (prior && prior.version !== before.version)
        restart()
      const result = await scan(q, now, before.pinned, { cursor: prior?.cursor, until: observedAt }, q.limit)
      const storeReferences = await postReferences([...result.items, ...before.pinned])
      await freshUser(db, user)
      q.resetAuthors(true)
      const confirmedAt = clock()
      const current = await snapshot(q, confirmedAt)
      if (current.version !== before.version)
        restart()
      const ids = result.items.map(row => row._id)
      const allIds = [...ids, ...current.pinned.map(row => row._id)]
      const confirmed = new Map((await db.getMany('posts', allIds, feedFields)).map(row => [row._id, row]))
      await q.preloadAuthors([...confirmed.values()])
      const pins = await Promise.all(current.pinned.map(async (priorPin) => {
        const row = confirmed.get(priorPin._id)
        if (!row || !matches(row, q.filter) || !validPost(row) || !activePin(row, clock())
          || row.lifecycleRevision !== priorPin.lifecycleRevision || !await q.author(row)) {
          restart()
        }
        return feedPostDto(withPostStore(row, storeReferences), confirmedAt, true, await q.profile(row))
      }))
      const items = await Promise.all(ids.map(async (id) => {
        const row = confirmed.get(id)
        if (!row || !matches(row, q.filter) || !validPost(row) || historical(row, confirmedAt) !== (q.view === 'history') || !await q.author(row))
          restart()
        return feedPostDto(withPostStore(row, storeReferences), confirmedAt, false, await q.profile(row))
      }))
      const session = { observedAt, version: before.version, contentVersion: before.contentVersion, pinsVersion: before.pinsVersion }
      const first = result.items[0]
      const head = first && postKey(first)
      const ties = first ? result.items.filter(row => row.createdAt === head.time).map(row => row._id) : []
      return {
        items,
        hasMore: result.hasMore,
        ...(result.hasMore && { cursor: codec.seal({ ...session, cursor: result.cursor }, q.scope, 'page') }),
        ...(!prior && {
          pinned: pins,
          headToken: codec.seal({
            ...session,
            head,
            ties,
            tieFloor: head && result.hasMore && result.cursor?.time === head.time ? result.cursor.id : undefined,
            scannedTo: head ? undefined : result.cursor,
          }, q.scope, 'head'),
        }),
      }
    },
    async probeFeedV2(input, user) {
      const raw = record(input)
      const q = query(raw.query, user)
      const now = clock()
      const prior = codec.open(raw.headToken, q.scope, 'head', now)
      const before = await snapshot(q, now)
      if (before.contentVersion !== prior.contentVersion)
        restart()
      if (before.pinsVersion !== prior.pinsVersion) {
        await freshUser(db, user)
        return { hasNew: true }
      }
      const overlap = prior.head && now - prior.head.time <= recentMs
      const lower = prior.head ?? prior.scannedTo
      const result = await scan(q, now, before.pinned, { until: now, since: lower?.time, newer: overlap ? undefined : lower }, 1, (row) => {
        if (!lower || row.createdAt > lower.time)
          return true
        if (!overlap)
          return row._id > lower.id
        return (!prior.tieFloor || row._id >= prior.tieFloor) && !prior.ties.includes(row._id)
      }, true)
      await freshUser(db, user)
      q.resetAuthors()
      const after = await snapshot(q, clock())
      if (result.items.length || after.pinsVersion !== prior.pinsVersion)
        return { hasNew: true }
      if (result.hasMore || after.version !== prior.version)
        restart()
      return { hasNew: false }
    },
  }
}

module.exports = { FEED_STATE_ID, activePin, archived, createFeedActions, feedScopeId, feedSettings, historical, pinState, postFilter, timestamp, tokenCodec }
