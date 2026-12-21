const { writeUser } = require('../auth')
const { hasFeedbackAsset } = require('../product-feedback-media')
const { mediaError, validId } = require('./common')

const collections = Object.freeze({ assets: 'media_assets', budgets: 'media_budgets', reservations: 'media_reservations', traces: 'media_review_traces', chunks: 'media_chunks' })

function actorFromUser(user) {
  if (!validId(user?.publicUserId) || !validId(user?._id) || typeof user.openid !== 'string' || user.deletion)
    mediaError('MEDIA_ACCOUNT_UNAVAILABLE')
  return { userId: user.publicUserId, generation: user.publicUserId, accountKey: user._id }
}

function normalizedPost(row) {
  if (!row)
    return undefined
  if (!validId(row._id) || !Number.isSafeInteger(row.mediaRevision ?? 0) || (row.mediaRevision ?? 0) < 0
    || (row.mediaAssetIds !== undefined && (!Array.isArray(row.mediaAssetIds) || !row.mediaAssetIds.every(validId)))) {
    mediaError('MEDIA_POST_CONFLICT')
  }
  return {
    id: row._id,
    authorUserId: row.authorUserId,
    revision: row.mediaRevision ?? 0,
    visibility: row.visibility === 'deleted' ? 'deleted' : row.visibility === 'active' && !row.trash ? 'public' : 'hidden',
    mediaAssetIds: row.mediaAssetIds ?? [],
    recoverableMediaAssetIds: row.recoverableMediaAssetIds ?? [],
  }
}

function createMediaStore({ db, environment }) {
  function forTransaction(tx) {
    // Reuse only this attempt's snapshot. A read does not replace the first
    // writeUser conflict fence, and a new account generation must never match.
    const active = new Map()
    async function account(actor, write) {
      if (!validId(actor?.accountKey) || !validId(actor?.userId) || actor.generation !== actor.userId)
        return false
      const checked = active.get(actor.accountKey)
      if (checked && (!write || checked.write))
        return checked.userId === actor.userId
      const row = await tx.get('users', actor.accountKey)
      if (!row || row._id !== actor.accountKey || row.deletion || row.publicUserId !== actor.userId)
        return false
      if (write)
        await writeUser(tx, row)
      active.set(actor.accountKey, { userId: actor.userId, write })
      return true
    }
    async function getAsset(id) {
      const row = await tx.get(collections.assets, id)
      if (row && (row.id !== id || row.environment !== environment))
        mediaError('MEDIA_UNAVAILABLE')
      return row
    }
    const get = (name, id) => tx.get(collections[name], id)
    const put = (name, id, row) => tx.set(collections[name], id, row)
    return {
      getAsset,
      putAsset: row => put('assets', row.id, row),
      getPost: async id => normalizedPost(await tx.get('posts', id)),
      getProductFeedback: id => tx.get('productFeedback', id),
      async canReadProductFeedback(actor, feedback) {
        if (actor.userId === feedback.ownerUserId)
          return actor.accountKey === feedback.ownerAccountKey
        const reader = actor.userId === feedback.assigneeUserId && actor.accountKey === feedback.assigneeAccountKey && await tx.get('users', actor.accountKey)
        return reader?.publicUserId === actor.userId && reader.role === 'admin' && !reader.deletion
      },
      isActive: (actor, options = {}) => account(actor, options.write === true),
      canReadPost: async (actor, post) => post.visibility === 'public' && await account(actor, false),
      async hasLiveReference(asset, { write = false } = {}) {
        if (asset.scope === 'product_feedback') {
          const id = asset.attachment?.feedbackId
          if (!validId(id) || (asset.erasure && await account(asset.owner, false) === false))
            return false
          const feedback = await tx.get('productFeedback', id)
          if (feedback && write)
            await tx.set('productFeedback', id, feedback)
          return hasFeedbackAsset(feedback, asset.id) === true
        }
        for (const id of new Set([asset.attachment?.postId, asset.lastPostId].filter(validId))) {
          const row = await tx.get('posts', id)
          if (row && write)
            await tx.set('posts', id, row)
          if (row?.mediaAssetIds?.includes(asset.id))
            return true
        }
        return false
      },
      getBudget: id => get('budgets', id),
      putBudget: (id, row) => put('budgets', id, row),
      getReservation: id => get('reservations', id),
      async putReservation(id, row) {
        const asset = await getAsset(row.assetId)
        return put('reservations', id, { ...row, environment, ownerUserId: asset.owner.userId, ownerAccountKey: asset.owner.accountKey })
      },
      getReviewTrace: id => get('traces', id),
      async putReviewTrace(id, assetId) {
        const asset = await getAsset(assetId)
        return put('traces', id, { assetId, environment, ownerUserId: asset.owner.userId, ownerAccountKey: asset.owner.accountKey })
      },
      getChunk: id => get('chunks', id),
      putChunk: (id, row) => put('chunks', id, row),
      removeChunk: id => tx.remove(collections.chunks, id),
    }
  }
  return {
    forTransaction,
    transact: callback => db.transaction(tx => callback(forTransaction(tx))),
    async readChunks(ids) {
      const rows = await db.getMany(collections.chunks, ids)
      const byId = new Map(rows.map(row => [row._id, row]))
      if (rows.length !== byId.size || rows.some(row => !ids.includes(row._id)))
        mediaError('MEDIA_RETRY')
      // A partial batch must not make a completed upload look incomplete.
      for (const id of ids) {
        if (!byId.has(id))
          byId.set(id, await db.get(collections.chunks, id))
      }
      return ids.map(id => byId.get(id))
    },
    scanAssets: async ({ after, limit }) => {
      const rows = await db.scan(collections.assets, { after, limit, filter: { environment } })
      return { ids: rows.map(row => row._id), ...(rows.length === limit && { nextCursor: rows.at(-1)._id }) }
    },
  }
}

module.exports = { actorFromUser, collections, createMediaStore, normalizedPost }
