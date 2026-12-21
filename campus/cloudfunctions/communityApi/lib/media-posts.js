const { attachMedia, selectPostMedia, transitionPostMedia } = require('./media/attachments')
const { MAX_POST_IMAGES } = require('./media/common')
const { fail } = require('./validation')

function mediaIntent(raw) {
  if (raw.mediaAssetIds === undefined)
    return undefined
  const ids = raw.mediaAssetIds
  if (!Array.isArray(ids) || ids.length > MAX_POST_IMAGES || new Set(ids).size !== ids.length
    || !ids.every(id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id))) {
    fail('INVALID_INPUT', '图片引用格式无效。')
  }
  return [...ids]
}

function createMediaPostHooks(runtime) {
  function postMediaPort(tx) {
    const port = runtime.store.forTransaction(tx)
    // selectPostMedia still checks each attachment, owner and revision, but
    // can use this mutation's own successful writes instead of rereading them.
    const written = new Map()
    return {
      ...port,
      async putAsset(asset) {
        await port.putAsset(asset)
        written.set(asset.id, asset)
      },
      getAsset: id => written.get(id) ?? port.getAsset(id),
    }
  }

  function requireRuntime(post, ids) {
    if (runtime)
      return true
    if (ids?.length || post?.mediaAssetIds?.length || post?.recoverableMediaAssetIds?.length)
      fail('CONFLICT', '图片服务暂不可用，原有图片引用已保留。')
    return false
  }

  async function attach(tx, actor, post, postId, ids, now) {
    // Omitted media is a legacy text-only edit, not an implicit removal.
    // An unchanged set also preserves its independent media revision.
    if (ids === undefined || JSON.stringify(ids) === JSON.stringify(post?.mediaAssetIds ?? []))
      return {}
    requireRuntime(post, ids)
    if (post && post.authorUserId !== actor.publicUserId)
      fail('FORBIDDEN', '只有作者可以更改图片。')
    const port = postMediaPort(tx)
    const expectedRevision = post ? post.mediaRevision ?? 0 : null
    const nextRevision = (expectedRevision ?? 0) + 1
    const refs = await attachMedia(port, {
      actor: runtime.actorFromUser(actor),
      environment: runtime.environment,
      policy: runtime.policy,
      reviewProvider: runtime.reviewProvider,
      enabled: runtime.capabilities?.attach === true || runtime.capabilities?.upload === true,
      postId,
      expectedRevision,
      nextRevision,
      mediaAssetIds: ids,
      now,
    })
    const normalized = { id: postId, authorUserId: actor.publicUserId, visibility: 'public', revision: nextRevision, mediaAssetIds: refs ?? [] }
    const media = await selectPostMedia(port, normalized, runtime.environment)
    return { mediaAssetIds: refs ?? [], mediaRevision: nextRevision, media }
  }

  async function verifyRestore(post) {
    const ids = post.recoverableMediaAssetIds?.length ? post.recoverableMediaAssetIds : post.mediaAssetIds
    if (!ids?.length)
      return undefined
    requireRuntime(post)
    const originals = new Map()
    for (const id of ids) {
      const asset = await runtime.store.transact(tx => tx.getAsset(id))
      if (!asset?.original)
        fail('CONFLICT', '图片原文件不可用，暂不能恢复。')
      originals.set(id, await runtime.objects.head(asset.original.key))
    }
    return originals
  }

  async function transition(tx, post, updated, action, now, verifiedOriginals) {
    if (!post.mediaAssetIds?.length && !post.recoverableMediaAssetIds?.length)
      return updated
    requireRuntime(post)
    const port = postMediaPort(tx)
    const expectedRevision = post.mediaRevision ?? 0
    const nextRevision = expectedRevision + 1
    // A moderator hiding an already recycled post must keep its recovery refs
    // and pending deletion state, while A's moderation revision blocks restore.
    if (action === 'hide' && !post.mediaAssetIds?.length)
      return updated
    const refs = await transitionPostMedia(port, {
      environment: runtime.environment,
      policy: runtime.policy,
      postId: post._id,
      expectedRevision,
      nextRevision,
      action,
      recoverUntil: updated.trash?.until,
      now,
      verifiedOriginals,
    })
    const normalized = { id: post._id, authorUserId: post.authorUserId, visibility: action === 'restore' ? 'public' : 'hidden', revision: nextRevision, ...refs }
    const media = action === 'restore' ? await selectPostMedia(port, normalized, runtime.environment) : []
    return { ...updated, ...refs, mediaRevision: nextRevision, media }
  }

  async function erase(tx, post, now) {
    const ids = new Set([...(post.mediaAssetIds ?? []), ...(post.recoverableMediaAssetIds ?? [])])
    if (!ids.size)
      return
    requireRuntime(post)
    const port = runtime.store.forTransaction(tx)
    for (const id of ids) {
      const asset = await port.getAsset(id)
      if (!asset || asset.environment !== runtime.environment || asset.owner?.userId !== post.authorUserId)
        fail('CONFLICT', '图片关联状态发生变化，请刷新后重试。')
      asset.erasure = true
      asset.state = asset.state === 'deleting' || asset.state === 'deleted' ? asset.state : 'delete_pending'
      asset.expiresAt = now
      asset.refCount = 0
      asset.accessGrants = {}
      asset.lastPostId = post._id
      delete asset.attachment
      await port.putAsset(asset)
    }
  }

  return { attach, erase, transition, verifyRestore }
}

module.exports = { createMediaPostHooks, mediaIntent }
