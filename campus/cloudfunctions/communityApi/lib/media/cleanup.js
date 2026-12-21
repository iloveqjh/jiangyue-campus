const { assertPolicy, mediaError, objectMatches, opaqueId, settleQuota, validActor, validId } = require('./common')

const roles = ['source', 'original']

function createMediaCleanup({ environment, policy, capabilities = {}, store, objects, verifyTrigger, stopRequested, clock = Date.now }) {
  async function requireTrigger(trigger) {
    if (!validId(environment) || await verifyTrigger?.(trigger) !== true)
      mediaError('MEDIA_INTERNAL_ONLY')
    assertPolicy(policy)
  }

  async function assess(tx, asset, now, { write = false, erasureOnly = false } = {}) {
    if (!validId(asset?.id) || asset.environment !== environment || !['community_post', 'product_feedback', 'community_avatar'].includes(asset.scope)
      || !['reserved', 'uploading', 'uploaded', 'pending_review', 'ready', 'attached', 'quarantined', 'delete_pending', 'deleting'].includes(asset.state)) {
      return { reason: 'inactive' }
    }
    if (erasureOnly && asset.erasure !== true)
      return { reason: 'outside_scope' }
    if (asset.hold || (!asset.erasure && asset.suspension === 'hidden'))
      return { reason: 'hold' }
    if (asset.uploadUntil > now || asset.finish?.until > now || asset.lease?.until > now)
      return { reason: 'lease' }
    if (asset.erasure && capabilities.erasureCleanup !== true)
      return { reason: 'erasure_gate' }
    if (erasureOnly && (!['delete_pending', 'deleting'].includes(asset.state) || !Number.isSafeInteger(asset.expiresAt) || asset.expiresAt > now
      || !validActor(asset.owner) || !validId(asset.owner.accountKey) || asset.owner.generation !== asset.owner.userId
      || await tx.isActive(asset.owner) !== false)) {
      return { reason: 'erasure_unverified' }
    }
    const full = asset.state === 'deleting' || (asset.state !== 'attached' && asset.expiresAt <= now)
    if (full && await tx.hasLiveReference(asset, { write }) !== false)
      return { reason: 'reference' }
    const remaining = (full ? roles : ['source']).filter(role => asset.cleanup?.[role]?.done !== true)
    if (!full && (!asset.original || !(asset.sourceCleanupAt <= now)))
      return { reason: 'retained' }
    if (!remaining.length)
      return { reason: 'retained' }
    // One role per asset per pass. A failed source does not mask a removable original.
    const reconcileOnly = remaining.includes(asset.lease?.role)
    const role = reconcileOnly
      ? asset.lease.role
      : remaining.find((name) => {
          const entry = asset.cleanup?.[name]
          return !entry?.blocked && !(entry?.retryAt > now) && !(entry?.attempts >= policy.deleteAttempts)
        })
    if (!role)
      return { reason: 'retry_or_review' }
    if (asset.keys?.[role] !== `media/${environment}/${asset.id}/${role}`)
      return { reason: 'invalid_key' }
    return { role, full, reconcileOnly, reason: full ? (asset.erasure ? 'erasure' : 'expired') : 'source' }
  }

  async function claim(id, erasureOnly) {
    const token = opaqueId()
    return store.transact(async (tx) => {
      const asset = await tx.getAsset(id)
      const now = clock()
      const plan = await assess(tx, asset, now, { write: true, erasureOnly })
      if (!plan.role)
        return plan
      if (plan.full)
        asset.state = 'deleting'
      const previous = asset.cleanup?.[plan.role]
      asset.cleanup = { ...asset.cleanup, [plan.role]: { attempts: (previous?.attempts ?? 0) + Number(!plan.reconcileOnly) } }
      asset.lease = { token, role: plan.role, until: now + policy.deleteLeaseMs }
      await tx.putAsset(asset)
      return { ...plan, asset }
    })
  }

  async function removeObject(asset, role, reconcileOnly) {
    const key = asset.keys[role]
    try {
      const current = await objects.head(key)
      if (current === null)
        return 'done'
      if (!current || current.key !== key || !current.etag || !current.version || !current.digest
        || (asset[role] && !objectMatches(asset[role], current))) {
        return 'blocked'
      }
      if (reconcileOnly || clock() >= asset.lease.until || await stopRequested?.() !== false)
        return 'retry'
      try {
        // Conditional delete of the exact version, with a deadline enforced by
        // the storage port. Never send a prefix or an unqualified object key.
        await objects.deleteVersion(current, { until: asset.lease.until })
      }
      catch {
        // A timeout may have deleted the object. Always reconcile below.
      }
      const after = await objects.head(key)
      if (after === null)
        return 'done'
      return objectMatches(current, after) ? 'retry' : 'blocked'
    }
    catch {
      return 'retry'
    }
  }

  async function recordResult(claimed, role, result) {
    return store.transact(async (tx) => {
      const asset = await tx.getAsset(claimed.id)
      if (asset?.lease?.token !== claimed.lease.token)
        return 'lease_lost'
      const entry = asset.cleanup[role]
      if (result === 'done') {
        entry.done = true
        delete asset[role]
        if (role === 'original')
          delete asset.thumbnail
      }
      else if (result === 'blocked') {
        entry.blocked = true
      }
      else {
        entry.retryAt = clock() + policy.deleteRetryMs
      }
      delete asset.lease
      if (asset.state === 'deleting' && roles.every(name => asset.cleanup[name]?.done)) {
        await settleQuota(tx, asset)
        asset.state = 'deleted'
        asset.deletedAt = clock()
        delete asset.attachment
        delete asset.lastPostId
        delete asset.review
        delete asset.finish
        delete asset.sessionId
        asset.refCount = 0
      }
      await tx.putAsset(asset)
      return result
    })
  }

  async function run({ trigger, dryRun = true, erasureOnly = false, after, limit = policy.batchSize } = {}) {
    await requireTrigger(trigger)
    if (typeof erasureOnly !== 'boolean' || !Number.isSafeInteger(limit) || limit < 1 || limit > policy.batchSize)
      mediaError('MEDIA_INVALID_INPUT')
    if (dryRun !== true && (dryRun !== false || capabilities.cleanup !== true
      || (erasureOnly && capabilities.erasureCleanup !== true) || await stopRequested?.() !== false)) {
      mediaError('MEDIA_CLEANUP_DISABLED')
    }
    const page = await store.scanAssets({ environment, after, limit })
    const counts = {}
    const outcomes = {}
    let stopped = false
    for (const id of page.ids) {
      if (!dryRun && await stopRequested?.() !== false) {
        stopped = true
        break
      }
      try {
        const plan = dryRun
          ? await store.transact(async tx => assess(tx, await tx.getAsset(id), clock(), { erasureOnly }))
          : await claim(id, erasureOnly)
        counts[plan.reason] = (counts[plan.reason] ?? 0) + 1
        if (!dryRun && plan.asset) {
          const outcome = await recordResult(plan.asset, plan.role, await removeObject(plan.asset, plan.role, plan.reconcileOnly))
          outcomes[outcome] = (outcomes[outcome] ?? 0) + 1
        }
      }
      catch {
        // Never delete on an uncertain reference read. Continue healthy assets;
        // the failed item remains available for the next complete inventory pass.
        counts.error = (counts.error ?? 0) + 1
      }
      after = id
    }
    return { policyVersion: policy.version, dryRun, counts, outcomes, stopped, nextCursor: stopped ? after : page.nextCursor }
  }

  // Read-only, bounded comparison in both directions. Discrepancies require
  // investigation and never trigger object adoption or deletion.
  async function auditInventory({ trigger, assetCursor, objectCursor, limit = policy.batchSize } = {}) {
    await requireTrigger(trigger)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > policy.batchSize)
      mediaError('MEDIA_INVALID_INPUT')
    const prefix = `media/${environment}/`
    const [assets, inventory] = await Promise.all([
      store.scanAssets({ environment, after: assetCursor, limit }),
      objects.listInventory({ prefix, after: objectCursor, limit }),
    ])
    const counts = { unregistered: 0, unconfirmed: 0, missing: 0, changed: 0, foreign: 0 }
    for (const entry of inventory.entries) {
      const [id, role, extra] = entry.key.startsWith(prefix) ? entry.key.slice(prefix.length).split('/') : []
      if (!validId(id) || !roles.includes(role) || extra !== undefined) {
        counts.foreign++
        continue
      }
      const asset = await store.transact(tx => tx.getAsset(id))
      if (asset?.environment !== environment || asset.keys?.[role] !== entry.key || asset.cleanup?.[role]?.done
        || (entry.physicalKey && asset.storage?.original?.path !== entry.physicalKey)) {
        counts.unregistered++
      }
      else if (!asset[role]) {
        counts.unconfirmed++
      }
    }
    for (const id of assets.ids) {
      const asset = await store.transact(tx => tx.getAsset(id))
      if (asset?.environment !== environment)
        continue
      for (const role of roles) {
        if (!asset[role] || asset[role].key !== `${prefix}${id}/${role}`)
          continue
        const current = await objects.head(asset[role].key, { audit: true })
        if (current === null)
          counts.missing++
        else if (!objectMatches(asset[role], current))
          counts.changed++
      }
    }
    return { policyVersion: policy.version, counts, assetCursor: assets.nextCursor, objectCursor: inventory.nextCursor }
  }

  return { run, auditInventory }
}

module.exports = { createMediaCleanup }
