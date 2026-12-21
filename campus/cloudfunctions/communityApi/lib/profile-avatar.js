const { AVATAR_UPLOAD_MAX_BYTES, AVATAR_UPLOAD_MAX_EDGE, isOwner, objectMatches } = require('./media/common')
const { actorFromUser } = require('./media/store')
const { deriveAvatar } = require('./media/thumbnail')
const { fail } = require('./validation')

const maxAvatarBytes = 6 * 1024
const prefix = 'data:image/jpeg;base64,'

function profileAvatar(runtime, clock) {
  function usable(asset, user) {
    const original = asset?.original
    if (!isOwner(asset, actorFromUser(user)) || asset.environment !== runtime.environment || asset.scope !== 'community_avatar'
      || asset.owner.accountKey !== user._id
      || asset.state !== 'ready' || asset.expiresAt <= clock() || asset.attachment || asset.hold || asset.erasure || asset.suspension
      || asset.policyVersion !== runtime.policy.version || (asset.review?.provider ?? 'wechat') !== runtime.reviewProvider
      || original?.mime !== 'image/jpeg' || original.bytes > AVATAR_UPLOAD_MAX_BYTES
      || original.width > AVATAR_UPLOAD_MAX_EDGE || original.height > AVATAR_UPLOAD_MAX_EDGE) {
      fail('MEDIA_UNAVAILABLE', '头像尚未通过审核或已失效，请重新选择。')
    }
    return asset
  }

  return {
    async prepare(assetId, user) {
      if (assetId === undefined || assetId === null || user.avatarAssetId === assetId)
        return
      if (runtime?.capabilities?.upload !== true || runtime.capabilities.review !== true)
        fail('MEDIA_DISABLED', '头像上传暂未开放。')
      const asset = usable(await runtime.store.transact(tx => tx.getAsset(assetId)), user)
      const source = await runtime.objects.readOriginal(asset, { fresh: true })
      const bytes = deriveAvatar(source, asset.original, runtime.policy, maxAvatarBytes)
      return { original: asset.original, avatar: prefix + bytes.toString('base64') }
    },
    async commit(tx, assetId, prepared, user) {
      if (assetId === undefined || assetId === user.avatarAssetId)
        return {}
      if (assetId === null)
        return { avatarAssetId: undefined, avatar: undefined }
      if (!prepared)
        fail('CONFLICT', '头像已发生变化，请重新选择。')
      const storage = runtime.store.forTransaction(tx)
      const asset = usable(await storage.getAsset(assetId), user)
      if (!objectMatches(asset.original, prepared.original))
        fail('MEDIA_UNAVAILABLE', '头像已发生变化，请重新选择。')
      // The normalized avatar lives only on the user document. The reviewed
      // upload is no longer needed and enters the existing object cleanup.
      await storage.putAsset({ ...asset, state: 'delete_pending', expiresAt: clock() })
      return { avatarAssetId: assetId, avatar: prepared.avatar }
    },
  }
}

function avatarSource(value) {
  if (typeof value === 'string' && value.length > prefix.length && value.length <= prefix.length + maxAvatarBytes * 4 / 3
    && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    return value
  }
}

module.exports = { avatarSource, profileAvatar }
