const { isOwner, mediaError, requireActor } = require('./media/common')

function hasFeedbackAsset(feedback, assetId) {
  return feedback?.mediaAssetIds?.includes(assetId) || feedback?.entries?.some(entry => entry.mediaAssetIds?.includes(assetId))
}

function productFeedbackMedia(runtime, now = Date.now) {
  return {
    async attach(tx, user, feedbackId, ids) {
      if (!ids.length)
        return
      if (runtime?.capabilities?.upload !== true || runtime.capabilities?.access !== true)
        mediaError('MEDIA_DISABLED')
      const { actorFromUser } = require('./media/store')
      const actor = actorFromUser(user)
      const port = runtime.store.forTransaction(tx)
      await requireActor(port, actor, true)
      for (const id of ids) {
        const asset = await port.getAsset(id)
        if (!isOwner(asset, actor) || asset.environment !== runtime.environment || asset.scope !== 'product_feedback'
          || asset.state !== 'ready' || asset.attachment || asset.hold || asset.suspension || asset.erasure
          || asset.expiresAt <= now() || asset.policyVersion !== runtime.policy.version || !asset.original
          || asset.original.bytes > runtime.policy.maxBytes || (asset.review?.provider ?? 'wechat') !== runtime.reviewProvider) {
          mediaError('MEDIA_UNAVAILABLE')
        }
        await port.putAsset({ ...asset, state: 'attached', attachment: { feedbackId }, refCount: 1 })
      }
    },
  }
}

module.exports = { hasFeedbackAsset, productFeedbackMedia }
