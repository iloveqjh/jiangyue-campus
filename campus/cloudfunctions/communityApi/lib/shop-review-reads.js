const { Buffer } = require('node:buffer')
const { createHash } = require('node:crypto')
const { admin, freshUser } = require('./auth')
const { clean, fail, hash, id, page, pageInput, revision, text } = require('./validation')

const reviews = 'shop_reviews'
const locators = 'shop_review_ids'
const versions = 'shop_review_versions'
const legacyReviewPageSize = 30
const reviewScanBatchSize = 24
const reviewScanFields = {
  _id: true,
  id: true,
  createdAt: true,
  firstPublishedAt: true,
  revision: true,
  public: true,
  publicRevision: true,
  authorAccountKey: true,
  authorUserId: true,
}
const scoreFields = { _id: true, status: true, score: true }
const cardFields = { ...scoreFields, content: true, photos: true }
const slotId = (storeId, author) => `slot_${hash(storeId, author)}`
const versionId = (reviewId, number) => `${reviewId}_${number}`

function byPublication(a, b) {
  return b.firstPublishedAt - a.firstPublishedAt || (a.id < b.id ? 1 : -Number(a.id > b.id))
}

function reviewPageInput(input, storeId) {
  const { limit } = pageInput({ limit: input.limit ?? legacyReviewPageSize })
  const focusId = input.reviewId === undefined ? undefined : id(input.reviewId)
  if (input.cursor === undefined)
    return { limit, focusId }
  const token = text(input.cursor, 512)
  let parts
  try {
    const decoded = Buffer.from(token, 'base64url')
    if (decoded.toString('base64url') === token)
      parts = JSON.parse(decoded.toString('utf8'))
  }
  catch { /* malformed cursor */ }
  if (!Array.isArray(parts) || parts.length !== 5 || parts[0] !== 1 || parts[1] !== storeId
    || !Number.isSafeInteger(parts[2]) || parts[2] < 0
    || typeof parts[4] !== 'string' || !/^[a-f0-9]{64}$/.test(parts[4])) {
    fail('INVALID_INPUT', '点评分页链接无效，请返回门店重试。')
  }
  return { limit, focusId, after: { firstPublishedAt: parts[2], id: id(parts[3]), snapshot: parts[4] } }
}

function isActiveAuthor(row, account) {
  return !!account && account.publicUserId === row.authorUserId && !account.deletion
}

function publicationKey({ row, version }) {
  return JSON.stringify([row.id, row.firstPublishedAt, row.publicRevision, version.score])
}

function reviewReadKey(item) {
  return JSON.stringify([publicationKey(item), item.row.revision])
}

function reviewDto(review, version, { mine = false, moderate = false, visible = true, storeName } = {}) {
  return clean({
    id: review.id,
    storeId: review.storeId,
    storeName,
    score: version?.score,
    content: version?.content ?? '',
    authorName: review.authorName,
    publishedAt: visible ? review.firstPublishedAt : undefined,
    // Moderation uses the current row. Students reading a public card
    // should not see the revision of an unpublished edit.
    revision: mine || moderate ? review.revision : review.publicRevision,
    publicRevision: visible ? review.publicRevision : undefined,
    status: mine ? review.status : 'public',
    mine,
    shared: visible && review.shared === true,
    visible,
    photos: visible || (mine && ['pending', 'rejected'].includes(review.status)) ? version?.photos : undefined,
    photoCount: mine ? version?.photos?.length : undefined,
    moderationStatus: mine ? version?.textStatus : undefined,
    reason: mine ? review.hiddenReason || (version?.textStatus === 'error' ? '文字审核暂不可用，可按原内容重试。' : undefined) : undefined,
  })
}

// Reads used by mutations take their caller's transaction as reader. Page
// queries use db and recheck the store and review revisions before returning.
function createShopReviewReads(db, { openedStore, requireStore, storeReviewRevision, canWrite, imagesEnabled, preview }) {
  async function findReview(reader, reviewId) {
    const lookup = await reader.get(locators, reviewId)
    const review = lookup && await reader.get(reviews, lookup.slotId)
    return review?.id === reviewId ? review : undefined
  }

  async function needReview(reader, reviewId) {
    const review = await findReview(reader, reviewId)
    if (!review)
      fail('NOT_FOUND', '该评价已不可查看。')
    return review
  }

  async function activeAuthor(reader, row) {
    if (!row?.authorAccountKey)
      return undefined
    const account = await reader.get('users', row.authorAccountKey)
    return isActiveAuthor(row, account) ? account : undefined
  }

  async function visibleReview(reader, review) {
    if (!review?.publicRevision || !await activeAuthor(reader, review))
      return undefined
    const version = await reader.get(versions, versionId(review.id, review.publicRevision))
    return version?.status === 'approved' ? version : undefined
  }

  async function publicReviewBatch(rows, versionFields) {
    const candidates = rows.filter(row => row.public === true && row.publicRevision && row.authorAccountKey
      && Number.isSafeInteger(row.firstPublishedAt) && row.firstPublishedAt >= 0)
    if (!candidates.length)
      return []
    const accountKeys = [...new Set(candidates.map(row => row.authorAccountKey))]
    const versionKeys = candidates.map(row => versionId(row.id, row.publicRevision))
    const [accounts, approvedVersions] = await Promise.all([
      db.getMany('users', accountKeys, { _id: true, publicUserId: true, deletion: true }),
      db.getMany(versions, versionKeys, versionFields),
    ])
    const accountByKey = new Map(accounts.map(account => [account._id, account]))
    const versionByKey = new Map(approvedVersions.map(version => [version._id, version]))
    return candidates.flatMap((row, index) => {
      const version = versionByKey.get(versionKeys[index])
      return isActiveAuthor(row, accountByKey.get(row.authorAccountKey)) && version?.status === 'approved'
        && Number.isInteger(version.score) && version.score >= 1 && version.score <= 5
        ? [{ row, version }]
        : []
    })
  }

  async function readVerifiedCards(storeId, items) {
    // Only the final recheck needs bodies and photos. Return its current
    // share state, since unsharing does not change the published revision.
    const cards = []
    for (let start = 0; start < items.length; start += reviewScanBatchSize) {
      const batch = items.slice(start, start + reviewScanBatchSize)
      const latest = await db.getMany(reviews, batch.map(({ row }) => row._id))
      const current = await publicReviewBatch(latest, cardFields)
      const byKey = new Map(current.map(item => [item.row._id, item]))
      for (const item of batch) {
        const card = byKey.get(item.row._id)
        if (!card || card.row.storeId !== storeId || publicationKey(card) !== publicationKey(item))
          fail('CONFLICT', '公开评价有更新，请重新加载。')
        cards.push(card)
      }
    }
    return cards
  }

  async function* publicReviewBatches(storeId) {
    const filter = { storeId, public: true }
    let cursor
    // The indexed physical cursor is independent of public ordering: a pending
    // submission or a withdrawn review can get a later first publication.
    while (true) {
      const rows = await db.list(reviews, filter, { limit: reviewScanBatchSize, cursor, fields: reviewScanFields })
      yield await publicReviewBatch(rows, scoreFields)
      if (rows.length < reviewScanBatchSize)
        return
      const last = rows.at(-1)
      if (!Number.isSafeInteger(last.createdAt) || !last._id
        || (cursor && (last.createdAt > cursor.time || (last.createdAt === cursor.time && last._id >= cursor.id)))) {
        throw new Error('Shop review scan cursor did not advance')
      }
      cursor = { time: last.createdAt, id: last._id }
    }
  }

  async function verifyStoreReviewRead(storeId, expected) {
    const digest = createHash('sha256')
    for await (const batch of publicReviewBatches(storeId)) {
      for (const item of batch)
        digest.update(reviewReadKey(item))
    }
    if (digest.digest('hex') !== expected)
      fail('CONFLICT', '公开评价有更新，请重新加载。')
  }

  async function readStoreReviewPage(storeId, { limit, focusId, after }) {
    const digest = createHash('sha256')
    const verification = createHash('sha256')
    const selected = []
    let count = 0
    let sum = 0
    let focused
    for await (const batch of publicReviewBatches(storeId)) {
      for (const item of batch) {
        const { row, version } = item
        count++
        sum += version.score
        digest.update(publicationKey(item))
        verification.update(reviewReadKey(item))
        if (row.id === focusId)
          focused = item
        if (!after || byPublication(row, after) > 0)
          selected.push(item)
      }
      selected.sort((a, b) => byPublication(a.row, b.row))
      if (selected.length > limit + 1)
        selected.length = limit + 1
    }
    const snapshot = digest.digest('hex')
    if (after && snapshot !== after.snapshot)
      fail('CONFLICT', '公开评价有更新，请重新加载。')
    // Off-page reviews contribute to the rating too. Verify the whole scan
    // before returning it, including hide/restore changes to the same version.
    await verifyStoreReviewRead(storeId, verification.digest('hex'))
    const hasMore = selected.length > limit
    const visible = selected.slice(0, limit)
    if (focused && visible.some(item => item.row.id === focused.row.id))
      focused = undefined
    const cards = await readVerifiedCards(storeId, focused ? [...visible, focused] : visible)
    const boundary = visible.at(-1)?.row
    return {
      visible: cards.slice(0, visible.length),
      focused: cards[visible.length],
      rating: { count, ...(count >= 3 && { average: Math.round(sum / count * 10) / 10 }) },
      reviewPage: {
        hasMore,
        ...(hasMore && { cursor: Buffer.from(JSON.stringify([1, storeId, boundary.firstPublishedAt, boundary.id, snapshot])).toString('base64url') }),
      },
    }
  }

  async function publicTarget(reader, reviewId) {
    const review = await needReview(reader, reviewId)
    const store = await requireStore(reader, review.storeId)
    const version = await visibleReview(reader, review)
    if (!version)
      fail('NOT_FOUND', '该评价已不可查看。')
    return { review, store, version }
  }

  async function ownDto(review, storeName) {
    const version = review.latestRevision ? await db.get(versions, versionId(review.id, review.latestRevision)) : undefined
    const store = await openedStore(db, review.storeId)
    return reviewDto(review, version, { mine: true, visible: !!(store && review.publicRevision), storeName: store?.dto.name ?? storeName ?? review.storeName })
  }

  async function getStore(input, user) {
    const storeId = id(input.storeId)
    const paging = reviewPageInput(input, storeId)
    const before = await requireStore(db, storeId)
    const beforeReviewRevision = await storeReviewRevision(db, before.row)
    const { visible, focused, rating, reviewPage } = await readStoreReviewPage(storeId, paging)
    const store = await requireStore(db, storeId)
    // A review absent from two scans has no row revision to compare. Fence both
    // scans with the transactionally updated store counter. Keep the projection
    // recheck for accounts already marked for deletion but still being erased.
    if (before.row.revision !== store.row.revision || beforeReviewRevision !== await storeReviewRevision(db, store.row))
      fail('CONFLICT', '公开评价有更新，请重新加载。')
    const myReview = user ? await db.get(reviews, slotId(storeId, user.publicUserId)) : undefined
    // Own controls may use the current review's revision and private latest
    // version. The public list and deep link always use the approved version.
    function publicDto({ row, version }) {
      return { ...reviewDto(row, version, { moderate: user?.role === 'admin', storeName: store.dto.name }), mine: row.id === myReview?.id }
    }
    return {
      store: store.dto,
      reviews: visible.map(publicDto),
      rating,
      reviewPage,
      ...(focused && { focusedReview: publicDto(focused) }),
      canWrite: store.row.state === 'published' && canWrite(user),
      canModerate: user?.role === 'admin',
      imagesEnabled,
      ...(myReview && { myReview: await ownDto(myReview, store.dto.name) }),
    }
  }

  async function listMine(input, user) {
    const paging = pageInput(input)
    const result = page(await db.list(reviews, { authorUserId: user.publicUserId }, { ...paging, limit: paging.limit + 1 }), paging.limit, row => ownDto(row))
    return { ...result, items: await Promise.all(result.items) }
  }

  async function listPending(input, user) {
    admin(await freshUser(db, user))
    const paging = pageInput(input)
    const rows = await db.list(reviews, { status: 'pending' }, { ...paging, limit: paging.limit + 1 })
    const result = page(rows, paging.limit, async row => await activeAuthor(db, row) ? ownDto(row) : undefined)
    return { ...result, items: (await Promise.all(result.items)).filter(Boolean) }
  }

  async function getPendingPhotos(input, user) {
    if (!preview)
      fail('FORBIDDEN', '本机审核入口只在体验中提供。')
    admin(await freshUser(db, user))
    const row = await needReview(db, id(input.reviewId))
    if (row.status !== 'pending' || row.revision !== revision(input.revision) || !await activeAuthor(db, row))
      fail('NOT_FOUND', '这版评价已经离开审核队列。')
    const version = await db.get(versions, versionId(row.id, row.latestRevision))
    return { photos: version?.photos || [] }
  }

  return { findReview, needReview, activeAuthor, visibleReview, publicTarget, ownDto, getStore, listMine, listPending, getPendingPhotos }
}

module.exports = { createShopReviewReads, reviews, locators, versions, slotId, versionId }
