const { findUserAccount } = require('../auth')
const { ApiError, hash } = require('../validation')
const { validId } = require('./registry')

const commentNoticeTypes = new Set(['post_comment', 'comment_reply'])
const cursorKind = 'subscription-comment-backlog'

function pendingPublicComment(notice) {
  return notice?.subscriptionComment?.pending === true && commentNoticeTypes.has(notice.type)
    && !notice.privateComment && !notice.deleted && !notice.targetUnavailable
}

function createCommentBacklog({ db, environment, appId, enqueueNotification }) {
  const cursorId = `internal_${hash(cursorKind, environment, appId)}`

  async function legacyAuthorKey(notice) {
    if (!pendingPublicComment(notice) || !validId(notice.postId))
      return
    const post = await db.get('posts', notice.postId)
    if (!validId(post?.authorUserId) || validId(post.authorAccountKey))
      return
    try {
      return (await findUserAccount(db, post.authorUserId))._id
    }
    catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'NOT_FOUND')
        throw error
    }
  }

  async function promote(candidate) {
    const postAuthorAccountKey = await legacyAuthorKey(candidate)
    await db.transaction(async (tx) => {
      const notice = await tx.get('notifications', candidate._id)
      if (notice?.subscriptionComment?.pending !== true)
        return
      const { recipientAccountKey, actorAccountKey } = notice.subscriptionComment
      const queued = pendingPublicComment(notice) && await enqueueNotification(tx, notice, {
        recipientAccountKey,
        actorAccountKey,
        postAuthorAccountKey,
      })
      // The sender needs the account bindings only when an outbox row exists.
      const stored = queued ? await tx.get('notifications', notice._id) : notice
      const { subscriptionComment: _pending, ...settled } = stored
      await tx.set('notifications', notice._id, settled)
    })
  }

  return async function processCommentBacklog({ limit = 3 } = {}) {
    const batch = Number.isInteger(limit) ? Math.min(5, Math.max(1, limit)) : 3
    const cursor = await db.get('requests', cursorId)
    const after = cursor?.kind === cursorKind && validId(cursor.after) ? cursor.after : undefined
    const rows = await db.scan('notifications', { filter: { 'subscriptionComment.pending': true }, after, limit: batch })
    if (!Array.isArray(rows) || rows.length > batch || rows.some(row => !validId(row?._id)))
      throw new Error('Invalid subscription comment backlog page')

    let errors = 0
    for (const row of rows) {
      try {
        await promote(row)
      }
      catch {
        // Keep the source for another sweep and continue past this row.
        errors++
      }
    }

    const next = rows.length === batch ? rows.at(-1)._id : undefined
    if (next !== after) {
      try {
        await db.transaction(async (tx) => {
          const latest = await tx.get('requests', cursorId)
          if (latest?.after !== cursor?.after)
            return
          if (next)
            await tx.set('requests', cursorId, { kind: cursorKind, after: next })
          else
            await tx.remove('requests', cursorId)
        })
      }
      catch { errors++ }
    }
    return errors
  }
}

module.exports = { createCommentBacklog }
