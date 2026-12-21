const { digest, mediaError, objectMatches, opaqueId } = require('../lib/media/common')

function page(values, after, limit) {
  const matching = [...values].sort().filter(value => !after || value > after)
  const ids = matching.slice(0, limit)
  return { ids, nextCursor: matching.length > limit ? ids.at(-1) : undefined }
}

function createMemoryMediaPorts(clock) {
  let data = { assets: new Map(), posts: new Map(), users: new Map(), budgets: new Map(), reservations: new Map(), traces: new Map() }
  let queue = Promise.resolve()
  const store = {
    transact(callback) {
      const result = queue.then(async () => {
        const draft = structuredClone(data)
        const tx = {
          getAsset: id => structuredClone(draft.assets.get(id)),
          putAsset: asset => draft.assets.set(asset.id, structuredClone(asset)),
          getPost: id => structuredClone(draft.posts.get(id)),
          putPost: post => draft.posts.set(post.id, structuredClone(post)),
          setAccount: actor => draft.users.set(actor.userId, actor.generation),
          isActive: actor => draft.users.get(actor.userId) === actor.generation,
          canReadPost: (actor, post) => post.visibility === 'public' || post.authorUserId === actor.userId || post.audience?.includes(actor.userId),
          hasLiveReference: asset => [...draft.posts.values()].some(post => post.mediaAssetIds?.includes(asset.id)),
          getBudget: id => structuredClone(draft.budgets.get(id)),
          putBudget: (id, budget) => draft.budgets.set(id, structuredClone(budget)),
          getReservation: id => draft.reservations.get(id),
          putReservation: (id, request) => draft.reservations.set(id, request),
          getReviewTrace: id => draft.traces.get(id),
          putReviewTrace: (id, assetId) => draft.traces.set(id, assetId),
        }
        const value = await callback(tx)
        data = draft
        return value
      })
      queue = result.catch(() => {})
      return result
    },
    scanAssets: ({ environment, after, limit }) => page(
      [...data.assets.values()].filter(asset => asset.environment === environment).map(asset => asset.id),
      after,
      limit,
    ),
    snapshot: () => structuredClone(data),
  }
  const files = new Map()
  const grants = new Map()
  function fixture(key, { bytes, mime, width = 10, height = 10, corrupt = false }, clean = false) {
    const version = opaqueId()
    return { key, version, etag: version, digest: digest([key, version]), bytes, mime, width, height, corrupt, clean }
  }
  const objects = {
    issueUpload(grant) {
      const locator = `fixture-${grant.sessionId}`
      grants.set(locator, grant)
      return locator
    },
    uploadFixture(locator, actor, image) {
      const grant = grants.get(locator)
      if (!grant || grant.owner.userId !== actor.userId || grant.owner.generation !== actor.generation
        || clock() >= grant.expiresAt || files.has(grant.key) || grant.bytes !== image.bytes || grant.mime !== image.mime) {
        mediaError('MEDIA_FIXTURE_UPLOAD_DENIED')
      }
      files.set(grant.key, fixture(grant.key, image))
    },
    prepareOriginal({ keys, expected, limits, until }) {
      const source = files.get(keys.source)
      if (!source)
        return { kind: 'missing' }
      if (clock() >= until || source.corrupt || source.bytes !== expected.bytes || source.mime !== expected.mime
        || source.width > limits.maxEdge || source.height > limits.maxEdge || source.width * source.height > limits.maxPixels) {
        return { kind: 'invalid' }
      }
      if (!files.has(keys.original))
        files.set(keys.original, fixture(keys.original, source, true))
      return { kind: 'verified', source: structuredClone(source), original: structuredClone(files.get(keys.original)) }
    },
    head: key => structuredClone(files.get(key) ?? null),
    deleteVersion(row, { until }) {
      if (clock() >= until || !objectMatches(row, files.get(row.key)))
        mediaError('MEDIA_FIXTURE_DELETE_DENIED')
      files.delete(row.key)
    },
    listInventory({ prefix, after, limit }) {
      const result = page([...files.keys()].filter(key => key.startsWith(prefix)), after, limit)
      return { entries: result.ids.map(key => ({ key })), nextCursor: result.nextCursor }
    },
    overwriteFixture: (key, image) => files.set(key, fixture(key, image)),
  }
  const tasks = new Map()
  const authenticated = new WeakSet()
  const review = {
    submit(task) {
      if (!tasks.has(task.idempotencyKey))
        tasks.set(task.idempotencyKey, { ...task, traceId: opaqueId() })
      return tasks.get(task.idempotencyKey).traceId
    },
    callback(assetId, changes = {}) {
      const task = [...tasks.values()].find(task => task.assetId === assetId)
      const { environment, attempt, version, traceId } = task
      const event = Object.freeze({ environment, assetId, attempt, version, traceId, occurredAt: clock(), succeeded: true, verdict: 'pass', ...changes })
      authenticated.add(event)
      return event
    },
    verifyCallback: event => authenticated.has(event) ? event : null,
  }
  const locators = new Map()
  const access = {
    issue({ actor, ...request }) {
      const locator = opaqueId()
      locators.set(locator, { actor, request })
      return { locator }
    },
    async deliver(actor, locator, authorize) {
      const grant = locators.get(locator)
      if (!grant || grant.actor.userId !== actor?.userId || grant.actor.generation !== actor?.generation)
        mediaError('MEDIA_UNAVAILABLE')
      const { original, variant } = await authorize(actor, grant.request)
      // This fixture models the delivery port's byte/version check, separately
      // from pure business authorization, as runtime.readOriginal does in prod.
      if (!objectMatches(original, await objects.head(original.key)))
        mediaError('MEDIA_UNAVAILABLE')
      return { variant, cacheControl: 'no-store' }
    },
  }
  return { store, objects, review, access }
}

module.exports = { createMemoryMediaPorts }
