const { freshUser } = require('./auth')
const { tokenCodec } = require('./feed')
const { fail, pageInput, record } = require('./validation')

const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15
function recoverable(row) {
  return row && ['hidden', 'trashed'].includes(row.visibility)
    && row.trash && timestamp(row.trash.at) && timestamp(row.trash.until)
    && row.trash.until > row.trash.at && !row.contentDeletion && !row.contentErased
}

function summary(row, now) {
  const moderated = row.trash.moderationRevision !== (row.moderationRevision ?? 0)
  const expired = row.trash.until <= now
  return {
    id: row._id,
    type: row.category,
    content: row.content,
    createdAt: new Date(row.createdAt).toISOString(),
    trashedAt: new Date(row.trash.at).toISOString(),
    restoreUntil: new Date(row.trash.until).toISOString(),
    lifecycleRevision: row.lifecycleRevision ?? 0,
    canRestore: !moderated && !expired,
    ...(moderated || expired ? { blockedReason: moderated ? 'moderated' : 'expired' } : {}),
  }
}

// Point reads and the indexed query stay outside transactions. Restoring and
// deleting still use the existing mutation authority, never this projection.
function createRecycleActions(db, settings, clock, makeCodec = tokenCodec) {
  return {
    async listMyTrashedPosts(input, user) {
      if (!settings.write || !settings.retentionMs || !settings.key || typeof makeCodec !== 'function')
        fail('FORBIDDEN', '回收站暂未开放。')
      const raw = record(input)
      const { limit } = pageInput({ limit: raw.limit })
      const codec = makeCodec(settings.key)
      const actor = await freshUser(db, user)
      const scope = codec.fingerprint(['recycle', actor._id, actor.publicUserId, limit])
      const now = clock()
      const prior = raw.cursor === undefined ? undefined : codec.open(raw.cursor, scope, 'recycle', now)
      const observedAt = prior?.observedAt ?? now
      const rows = await db.recyclePosts(actor.publicUserId, { until: observedAt, cursor: prior?.cursor, limit: limit + 1 })
      const selected = rows.slice(0, limit)
      const current = new Map((await db.getMany('posts', selected.map(row => row._id))).map(row => [row._id, row]))
      await freshUser(db, actor)
      const confirmedAt = clock()
      const items = selected.map((row) => {
        const post = current.get(row._id)
        if (!recoverable(post) || post.authorUserId !== actor.publicUserId || post.trash.at !== row.trash?.at
          || !timestamp(post.createdAt) || typeof post.content !== 'string' || post.content.length > 1000
          || !['dynamic', 'help', 'lost-found', 'task', 'activity'].includes(post.category)
          || !Number.isSafeInteger(post.lifecycleRevision ?? 0) || (post.lifecycleRevision ?? 0) < 0) {
          fail('CONFLICT', '回收内容已变化，请刷新后重试。')
        }
        return summary(post, confirmedAt)
      })
      const hasMore = rows.length > limit
      const last = selected.at(-1)
      return {
        items,
        hasMore,
        ...(hasMore && last && { cursor: codec.seal({ observedAt, cursor: { time: last.trash.at, id: last._id } }, scope, 'recycle') }),
      }
    },
  }
}

module.exports = { createRecycleActions }
