const { freshUser, owner, writeUser } = require('./auth')
const { materialPlacePhotoCollection, preparePlacePhotos } = require('./material-place-photos')
const { publicMaterialAt } = require('./materials')
const { assertPublishableText } = require('./moderation')
const { rateLimit } = require('./rate-limit')
const { fail, hash, id, page, pageInput, record, requestId, text } = require('./validation')

const materialDiscussionCollection = 'materialDiscussions'
const supportedKinds = new Set(['affair', 'service', 'nearby'])
const requestKind = 'material-discussion-create'
const photoDraftKind = 'material-discussion-photo-draft'
const maxReviewPhotos = 9
const retiredPhotoDraftLimit = 8
const photoDraftLifetimeMs = 30 * 60 * 1000
const discussionPhotoKey = discussionId => `discussion_${discussionId}`
const discussionRequestKey = (user, clientId) => `req_${hash(user.publicUserId, requestKind, requestId(clientId))}`
const photoDraftKey = user => `req_${hash(user.publicUserId, photoDraftKind)}`

function isActiveAuthor(author, discussion) {
  return author && !author.deletion && author.publicUserId === discussion.authorUserId
}

async function eraseMaterialDiscussionPhotos(tx, discussion) {
  if (discussion.photoCount)
    await tx.remove(materialPlacePhotoCollection, discussionPhotoKey(discussion._id))
}

function createMaterialDiscussionActions(db, options = {}) {
  const now = options.now || Date.now

  function requireEnabled() {
    if (options.materialDiscussionsEnabled !== true)
      fail('FORBIDDEN', '资料评论暂未开放。')
  }

  async function requireMaterial(reader, materialId) {
    const row = await reader.get('materials', materialId)
    const current = publicMaterialAt(row, now())
    if (current.state !== 'published' || !supportedKinds.has(current.material.kind))
      fail('NOT_FOUND', '该资料暂不可评论。')
    return row
  }

  async function requireDiscussion(materialId) {
    const row = await requireMaterial(db, materialId)
    if (row.kind !== 'affair' && await options.shopForMaterial?.(row.kind, materialId))
      fail('CONFLICT', '这处地点的讨论已收录到对应门店点评。')
    return row
  }

  function reviewsEnabled(material) {
    return options.materialDiscussionReviewsEnabled === true && material.kind !== 'affair'
  }

  function requireReviews(material) {
    if (!reviewsEnabled(material))
      fail(material.kind === 'affair' ? 'INVALID_INPUT' : 'FORBIDDEN', '该资料暂只支持文字评论。')
  }

  function photoDraftMatches(row, user, materialId, requestKey, time) {
    return row?.kind === photoDraftKind && row.ownerUserId === user.publicUserId
      && row.materialId === materialId && row.requestKey === requestKey && row.expiresAt > time && Array.isArray(row.photos)
  }

  function stagedDigests(value) {
    if (!Array.isArray(value) || value.length === 0 || value.length > maxReviewPhotos
      || !Array.from(value).every(digest => typeof digest === 'string' && /^[a-f\d]{64}$/.test(digest))) {
      fail('INVALID_INPUT', '评价照片校验信息不正确。')
    }
    return value
  }

  async function requireReadableDiscussion(materialId, discussionId) {
    const material = await requireDiscussion(materialId)
    if (!reviewsEnabled(material))
      fail('FORBIDDEN', '该资料暂不可查看评论照片。')
    const row = await db.get(materialDiscussionCollection, discussionId)
    if (row?.materialId !== materialId || !isActiveAuthor(await db.get('users', row.authorAccountKey), row))
      fail('NOT_FOUND', '评论不存在或已移除。')
    return row
  }

  function replay(prior, digest) {
    if (prior.kind !== requestKind || prior.digest !== digest)
      fail('CONFLICT', '这次提交已用于其他内容，请重新提交。')
    return { id: prior.discussionId }
  }

  return {
    async listMaterialDiscussions(input) {
      requireEnabled()
      const fields = record(input)
      const materialId = id(fields.materialId)
      const paging = pageInput({ ...fields, limit: fields.limit ?? 15 })
      await requireDiscussion(materialId)
      const rows = await db.list(materialDiscussionCollection, { materialId }, {
        ...paging,
        limit: paging.limit + 1,
        fields: { _id: true, createdAt: true, authorAccountKey: true, authorUserId: true },
      })
      const list = page(rows, paging.limit, row => row)
      const authorKeys = [...new Set(list.items.map(row => row.authorAccountKey))]
      const authors = await db.getMany('users', authorKeys, { _id: true, publicUserId: true, displayName: true, deletion: true })
      const accounts = new Map(authors.map(account => [account._id, account]))
      const eligible = list.items.filter(row => isActiveAuthor(accounts.get(row.authorAccountKey), row))
      // Read content after author lookup. A concurrent removal leaves a gap,
      // but the cursor remains tied to the original ordered page.
      const current = await db.getMany(materialDiscussionCollection, eligible.map(row => row._id))
      const byId = new Map(current.map(row => [row._id, row]))
      const reviews = reviewsEnabled(await requireDiscussion(materialId))
      const items = eligible.map((original) => {
        const row = byId.get(original._id)
        if (row?.materialId !== materialId || row.authorAccountKey !== original.authorAccountKey
          || row.authorUserId !== original.authorUserId || row.createdAt !== original.createdAt || (!reviews && !row.content)) {
          return undefined
        }
        const author = accounts.get(row.authorAccountKey)
        return {
          id: row._id,
          authorUserId: row.authorUserId,
          authorName: author.displayName || '江粤同学',
          content: row.content,
          createdAt: row.createdAt,
          ...(reviews && row.rating !== undefined && { rating: row.rating }),
          ...(reviews && row.photoCount && { photoCount: row.photoCount }),
        }
      })
      return { ...list, items: items.filter(Boolean) }
    },

    async getMaterialDiscussionPhotos(input) {
      requireEnabled()
      const fields = record(input)
      const { preview } = fields
      if (preview !== undefined && typeof preview !== 'boolean')
        fail('INVALID_INPUT', '评论照片预览参数无效。')
      const materialId = id(fields.materialId)
      const discussionId = id(fields.discussionId)
      const row = await requireReadableDiscussion(materialId, discussionId)
      if (!row.photoCount)
        return { photos: [] }
      const stored = await db.get(materialPlacePhotoCollection, discussionPhotoKey(discussionId))
      const latest = await requireReadableDiscussion(materialId, discussionId)
      if (stored?.materialId !== materialId || stored.discussionId !== discussionId
        || stored.authorAccountKey !== row.authorAccountKey || stored.authorUserId !== row.authorUserId
        || latest.authorAccountKey !== row.authorAccountKey || latest.authorUserId !== row.authorUserId
        || latest.createdAt !== row.createdAt || latest.photoCount !== row.photoCount
        || !Array.isArray(stored.photos) || stored.photos.length !== row.photoCount) {
        fail('NOT_FOUND', '评论照片不存在或已移除。')
      }
      return { photos: preview ? stored.photos.slice(0, 2) : stored.photos }
    },

    async stageMaterialDiscussionPhoto(input, user) {
      requireEnabled()
      const fields = record(input)
      const materialId = id(fields.materialId)
      const requestKey = discussionRequestKey(user, fields.clientRequestId)
      const { index } = fields
      if (!Number.isInteger(index) || index < 0 || index >= maxReviewPhotos)
        fail('INVALID_INPUT', '评价照片顺序不正确。')
      requireReviews(await requireDiscussion(materialId))
      const [photo] = preparePlacePhotos([fields.photo], true, true)
      return db.transaction(async (tx) => {
        const author = await writeUser(tx, user)
        requireReviews(await requireMaterial(tx, materialId))
        const submitted = await tx.get('requests', requestKey)
        if (submitted) {
          if (submitted.kind !== requestKind || submitted.materialId !== materialId || submitted.stagedPhotoDigests?.[index] !== photo.digest)
            fail('CONFLICT', '这次提交已用于其他内容，请重新提交。')
          return { digest: photo.digest }
        }

        const key = photoDraftKey(author)
        const existing = await tx.get('requests', key)
        const time = now()
        const active = existing?.kind === photoDraftKind && existing.ownerUserId === author.publicUserId && existing.expiresAt > time
        if (active && ((existing.requestKey === requestKey && existing.materialId !== materialId) || existing.retiredRequestKeys?.includes(requestKey)))
          fail('CONFLICT', '评价照片已变化或上传未完成，请重试。')
        const draft = photoDraftMatches(existing, author, materialId, requestKey, time)
          ? existing
          : {
              _id: key,
              kind: photoDraftKind,
              ownerUserId: author.publicUserId,
              materialId,
              requestKey,
              expiresAt: time + photoDraftLifetimeMs,
              photos: [],
              ...(active && { retiredRequestKeys: [existing.requestKey, ...(existing.retiredRequestKeys ?? [])].slice(0, retiredPhotoDraftLimit) }),
            }
        if (index > draft.photos.length || (index < draft.photos.length && draft.photos[index].digest !== photo.digest))
          fail('CONFLICT', '评价照片已变化或上传未完成，请重试。')
        if (index === draft.photos.length)
          await tx.set('requests', key, { ...draft, photos: [...draft.photos, photo] })
        return { digest: photo.digest }
      })
    },

    async createMaterialDiscussion(input, user) {
      requireEnabled()
      const fields = record(input)
      const materialId = id(fields.materialId)
      const key = discussionRequestKey(user, fields.clientRequestId)
      const material = await requireDiscussion(materialId)
      const reviews = reviewsEnabled(material)
      const { rating } = fields
      const usesDraft = fields.stagedPhotoDigests !== undefined
      const hasPhotos = usesDraft || (fields.photos !== undefined && (!Array.isArray(fields.photos) || fields.photos.length > 0))
      if (rating !== undefined || hasPhotos)
        requireReviews(material)
      if (rating !== undefined && (!Number.isInteger(rating) || rating < 1 || rating > 5))
        fail('INVALID_INPUT', '请选择 1 至 5 星。')
      const content = text(fields.content, 500, reviews)
      if (!content && rating === undefined)
        fail('INVALID_INPUT', '请填写评价内容或选择星级。')
      if (usesDraft && fields.photos !== undefined)
        fail('INVALID_INPUT', '请使用一种方式提交评价照片。')
      const inlinePhotos = preparePlacePhotos(fields.photos, reviews, reviews)
      const photoDigests = usesDraft ? stagedDigests(fields.stagedPhotoDigests) : inlinePhotos.map(photo => photo.digest)
      const digest = rating === undefined && !photoDigests.length
        ? hash(materialId, content)
        : hash(materialId, content, rating, photoDigests)
      const prior = await db.get('requests', key)
      if (prior)
        return replay(prior, digest)
      await db.transaction(tx => rateLimit(tx, user, 'moderation-comment', now()))
      if (content)
        await assertPublishableText(options.moderation, { kind: 'comment', content, openid: user.openid }, { budgetMs: options.moderationBudgetMs })
      await requireDiscussion(materialId)
      return db.transaction(async (tx) => {
        const author = await writeUser(tx, user)
        const material = await requireMaterial(tx, materialId)
        const prior = await tx.get('requests', key)
        if (prior)
          return replay(prior, digest)
        let photos = inlinePhotos
        if (usesDraft) {
          requireReviews(material)
          const draftKey = photoDraftKey(author)
          const draft = await tx.get('requests', draftKey)
          if (!photoDraftMatches(draft, author, materialId, key, now()) || draft.photos.length !== photoDigests.length
            || !draft.photos.every((photo, index) => photo.digest === photoDigests[index])) {
            fail('CONFLICT', '评价照片已变化或上传未完成，请重试。')
          }
          photos = draft.photos
          await tx.remove('requests', draftKey)
        }
        // Fence simultaneous withdrawal while leaving the directory version unchanged.
        await tx.set('materials', material._id, material)
        const discussionId = `material_discussion_${hash(key).slice(0, 32)}`
        const createdAt = now()
        const owner = { authorUserId: author.publicUserId, authorAccountKey: author._id }
        if (photos.length) {
          const key = discussionPhotoKey(discussionId)
          await tx.set(materialPlacePhotoCollection, key, {
            _id: key,
            discussionId,
            materialId,
            ...owner,
            photos: photos.map(photo => photo.data),
          })
        }
        await tx.set(materialDiscussionCollection, discussionId, {
          _id: discussionId,
          materialId,
          content,
          ...owner,
          createdAt,
          ...(rating !== undefined && { rating }),
          ...(photos.length && { photoCount: photos.length }),
        })
        await tx.set('requests', key, {
          _id: key,
          kind: requestKind,
          ownerUserId: author.publicUserId,
          discussionId,
          digest,
          createdAt,
          ...(usesDraft && { materialId, stagedPhotoDigests: photoDigests }),
        })
        return { id: discussionId }
      })
    },

    async removeMaterialDiscussion(input, user) {
      requireEnabled()
      const fields = record(input)
      const materialId = id(fields.materialId)
      const discussionId = id(fields.discussionId)
      return db.transaction(async (tx) => {
        const actor = await freshUser(tx, user)
        const row = await tx.get(materialDiscussionCollection, discussionId)
        if (!row)
          return { removed: true }
        if (row.materialId !== materialId)
          fail('NOT_FOUND', '评论不存在或已移除。')
        owner(actor, row)
        if (row.authorUserId !== actor.publicUserId)
          await requireMaterial(tx, materialId)
        await tx.set('users', actor._id, actor)
        await eraseMaterialDiscussionPhotos(tx, row)
        await tx.remove(materialDiscussionCollection, discussionId)
        return { removed: true }
      })
    },
  }
}

module.exports = { createMaterialDiscussionActions, eraseMaterialDiscussionPhotos, materialDiscussionCollection }
