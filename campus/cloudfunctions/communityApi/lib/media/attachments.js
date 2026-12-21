const { MAX_POST_IMAGES, assertPolicy, isOwner, mediaError, mediaMetadata, objectMatches, positive, requireActor, settleQuota, validId } = require('./common')

function revisionMatches(post, expectedRevision, nextRevision) {
  return (post?.revision ?? null) === expectedRevision && positive(nextRevision) && nextRevision > (expectedRevision ?? 0)
}

function validRefs(ids) {
  return Array.isArray(ids) && ids.every(validId) && new Set(ids).size === ids.length
}

function linkedAsset(asset, post, environment) {
  return !!asset && asset.environment === environment && asset.scope === 'community_post'
    && asset.attachment?.postId === post.id && asset.attachment.postRevision === post.revision
    && asset.owner.userId === post.authorUserId && !!asset.original
}

// Caller writes the returned refs and nextRevision to the post in this same transaction.
async function attachMedia(tx, { actor, environment, policy, reviewProvider, enabled, postId, expectedRevision, nextRevision, mediaAssetIds, now }) {
  const post = await tx.getPost(postId)
  const oldIds = post?.mediaAssetIds ?? []
  if (mediaAssetIds === undefined && !oldIds.length)
    return undefined
  if (!validId(environment) || !validId(postId) || !revisionMatches(post, expectedRevision, nextRevision))
    mediaError('MEDIA_POST_CONFLICT')
  if (post && (post.authorUserId !== actor?.userId || ['hidden', 'deleted'].includes(post.visibility)))
    mediaError('MEDIA_UNAVAILABLE')
  await requireActor(tx, actor, true)
  const ids = mediaAssetIds === undefined ? oldIds : mediaAssetIds
  if (!validRefs(ids) || !validRefs(oldIds))
    mediaError('MEDIA_INVALID_ATTACHMENTS')
  const changed = ids.length !== oldIds.length || ids.some((id, index) => id !== oldIds[index])
  if (changed) {
    if (enabled !== true)
      mediaError('MEDIA_DISABLED')
    assertPolicy(policy)
    if (ids.length > Math.min(MAX_POST_IMAGES, policy.maxImages))
      mediaError('MEDIA_INVALID_ATTACHMENTS')
  }

  for (const id of new Set([...oldIds, ...ids])) {
    const asset = await tx.getAsset(id)
    if (!isOwner(asset, actor) || asset.environment !== environment || asset.scope !== 'community_post'
      || !asset.original || asset.erasure) {
      mediaError('MEDIA_UNAVAILABLE')
    }
    if (oldIds.includes(id)) {
      if (!linkedAsset(asset, post, environment) || asset.state !== 'attached' || asset.suspension)
        mediaError('MEDIA_POST_CONFLICT')
    }
    else if (asset.state !== 'ready' || asset.hold || asset.attachment || asset.expiresAt <= now
      || asset.policyVersion !== policy.version || asset.original.bytes > policy.maxBytes
      || (reviewProvider && (asset.review?.provider ?? 'wechat') !== reviewProvider)) {
      mediaError('MEDIA_UNAVAILABLE')
    }
    if (ids.includes(id)) {
      asset.state = 'attached'
      asset.attachment = { postId, postRevision: nextRevision }
      asset.refCount = 1
    }
    else {
      asset.state = 'delete_pending'
      asset.lastPostId = postId
      delete asset.attachment
      asset.expiresAt = now + policy.unattachedMs
      asset.refCount = 0
    }
    await tx.putAsset(asset)
  }
  return [...ids]
}

// Authorized moderation/deletion code owns the post transition and writes the returned
// live/recoverable refs atomically. Recovery refs are never part of the readable post.
async function transitionPostMedia(tx, { environment, policy, postId, expectedRevision, nextRevision, action, recoverUntil, now, verifiedOriginals }) {
  const post = await tx.getPost(postId)
  if (!post || !revisionMatches(post, expectedRevision, nextRevision))
    mediaError('MEDIA_POST_CONFLICT')
  if (!['hide', 'delete', 'restore'].includes(action))
    mediaError('MEDIA_POST_CONFLICT')
  if ((action === 'restore' && !['hidden', 'deleted'].includes(post.visibility))
    || (action !== 'restore' && post.visibility === 'deleted')) {
    mediaError('MEDIA_POST_CONFLICT')
  }
  const restoringDeletion = action === 'restore' && (post.visibility === 'deleted' || post.recoverableMediaAssetIds?.length > 0)
  const ids = (restoringDeletion ? post.recoverableMediaAssetIds : post.mediaAssetIds) ?? []
  if (!validRefs(ids))
    mediaError('MEDIA_POST_CONFLICT')
  if (action === 'delete' && ids.length)
    assertPolicy(policy)
  for (const id of ids) {
    const asset = await tx.getAsset(id)
    if (!linkedAsset(asset, post, environment) || asset.erasure)
      mediaError('MEDIA_POST_CONFLICT')
    if (await tx.isActive(asset.owner, { write: true }) !== true)
      mediaError('MEDIA_ACCOUNT_UNAVAILABLE')
    if (restoringDeletion) {
      if (asset.state !== 'delete_pending' || asset.suspension !== 'deleted' || asset.expiresAt <= now || !asset.original)
        mediaError('MEDIA_RESTORE_UNAVAILABLE')
    }
    else if (asset.state !== 'attached') {
      mediaError('MEDIA_POST_CONFLICT')
    }
    if (action === 'restore' && !objectMatches(asset.original, verifiedOriginals?.get(id)))
      mediaError('MEDIA_RESTORE_UNAVAILABLE')
    asset.attachment.postRevision = nextRevision
    if (action === 'delete') {
      asset.state = 'delete_pending'
      asset.suspension = 'deleted'
      asset.expiresAt = recoverUntil ?? now + policy.restoreMs
      asset.refCount = 0
    }
    else if (action === 'hide') {
      asset.suspension = 'hidden'
    }
    else {
      asset.state = 'attached'
      delete asset.suspension
      asset.refCount = 1
    }
    await tx.putAsset(asset)
  }
  return action === 'delete'
    ? { mediaAssetIds: [], recoverableMediaAssetIds: [...ids] }
    : { mediaAssetIds: [...ids], recoverableMediaAssetIds: [] }
}

// Internal deletion-stage hook. The account deletion workflow first freezes the
// generation, and removes live post refs before the worker can claim objects.
async function markAccountMediaErasure(tx, { environment, assetId, owner, now }) {
  const asset = await tx.getAsset(assetId)
  if (!isOwner(asset, owner) || asset.environment !== environment || asset.state === 'deleted')
    return false
  if (await tx.isActive(owner, { write: false }) !== false)
    mediaError('MEDIA_ACCOUNT_ACTIVE')
  asset.erasure = true
  if (asset.state !== 'deleting')
    asset.state = 'delete_pending'
  asset.expiresAt = now
  await settleQuota(tx, asset)
  await tx.putAsset(asset)
  return true
}

async function selectPostMedia(tx, post, environment) {
  const result = []
  if (!validRefs(post.mediaAssetIds ?? []) || ['hidden', 'deleted'].includes(post.visibility))
    return result
  for (const id of post.mediaAssetIds ?? []) {
    const asset = await tx.getAsset(id)
    if (linkedAsset(asset, post, environment) && asset.state === 'attached' && !asset.hold && !asset.suspension && !asset.erasure
      && await tx.isActive(asset.owner, { write: false }) === true) {
      result.push(mediaMetadata(asset))
    }
  }
  return result
}

// Caller must authorize and audit the administrative action in this transaction.
async function setMediaHold(tx, { environment, assetId, reason, now }) {
  const asset = await tx.getAsset(assetId)
  if (asset?.environment !== environment || ['deleting', 'deleted'].includes(asset.state) || asset.lease?.until > now)
    mediaError('MEDIA_UNAVAILABLE')
  if (reason === null) {
    delete asset.hold
  }
  else {
    if (!validId(reason))
      mediaError('MEDIA_INVALID_HOLD')
    asset.hold = { reason, since: now }
  }
  await tx.putAsset(asset)
}

module.exports = { attachMedia, markAccountMediaErasure, selectPostMedia, setMediaHold, transitionPostMedia }
