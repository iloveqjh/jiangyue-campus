const { randomUUID } = require('node:crypto')
const { admin, freshUser, writeUser } = require('./auth')
const { publicMaterialAt } = require('./materials')
const { assertPublishable } = require('./moderation')
const { rateLimit } = require('./rate-limit')
const { createShopReviewReads, locators, reviews, slotId, versionId, versions } = require('./shop-review-reads')
const { clean, fail, hash, id, oneOf, page, pageInput, record, requestId, revision, text } = require('./validation')

const directory = 'shop_storefronts'
const mappings = 'shop_material_refs'
const shares = 'shop_wall_shares'
const replies = 'shop_review_replies'
const reports = 'shop_review_reports'
const notifications = 'shop_notifications'
const receipts = 'shop_requests'
const privacyStages = [reviews, locators, versions, shares, replies, reports, notifications, receipts]
const publicOperations = new Set(['listStores', 'listStoreReferences', 'findStore', 'getStore', 'listWallShares', 'listReplies'])
const maxWriters = 30
const shopStates = ['draft', 'published', 'paused', 'withdrawn']
const materialKinds = ['service', 'nearby']
const shopMaterialCategories = { service: ['dining', 'living', 'express'], nearby: ['food', 'errands'] }
const listableShop = row => row && ['published', 'paused'].includes(row.state)
const newId = prefix => `${prefix}_${randomUUID().replace(/-/g, '')}`
const materialKey = ({ kind, materialId }) => `ref_${hash(kind, materialId)}`
const sharedId = reviewId => `share_${reviewId}`
const shopRoute = (storeId, reviewId, replyId) => `/pages/shops/detail?id=${storeId}&reviewId=${reviewId}${replyId ? `&replyId=${replyId}` : ''}`

function authenticate(user) {
  if (!user)
    fail('ACCOUNT_REQUIRED', '请先确认开通校园社区。')
  return user
}

function expectRevision(actual, expected) {
  if (actual !== revision(expected))
    fail('CONFLICT', '评价或门店已有变更，请刷新后重试。')
}

function readReview(input) {
  if (!Number.isInteger(input.score) || input.score < 1 || input.score > 5)
    fail('INVALID_INPUT', '请选择 1 至 5 分。')
  return { score: input.score, content: text(input.content, 1000) }
}

function readShopConfig(env) {
  const accountKeys = [...new Set((env.SHOPS_WRITER_ACCOUNT_KEYS ?? '').split(',').map(key => key.trim()).filter(Boolean))]
  const writerAccountKeys = accountKeys.length <= maxWriters && accountKeys.every(key => /^u_[a-f0-9]{64}$/.test(key)) ? accountKeys : []
  return { enabled: env.SHOPS_ENABLED === '1', writeEnabled: env.SHOPS_WRITE_ENABLED === '1', shareEnabled: env.SHOPS_SHARE_ENABLED === '1', writerAccountKeys }
}

function materialRef(input) {
  const raw = record(input)
  return { kind: oneOf(raw.kind, materialKinds), materialId: id(raw.materialId) }
}

function serviceHours(content) {
  if (content.openingText)
    return content.openingText
  return content.openingHours?.map((rule) => {
    const weekdays = rule.weekdays.length === 7 ? '每天' : `周${rule.weekdays.map(day => '一二三四五六日'[day - 1]).join('、')}`
    return `${weekdays} ${rule.periods.map(period => `${period.start}–${period.end}`).join('、')}`
  }).join('；')
}

function storeDto(store, material) {
  const content = material?.content
  return clean({
    id: store._id,
    name: content?.name ?? store.name,
    scope: store.scope,
    campus: store.campus,
    category: store.category,
    district: store.district,
    location: content?.location || store.location,
    hours: content ? serviceHours(content) || store.hours : store.hours,
    verifiedAt: content?.verifiedAt ?? store.verifiedAt,
    materialRefs: store.materialRefs,
    primaryMaterial: store.primaryMaterial,
    state: store.state,
    revision: store.revision,
  })
}

function publicShopMaterial(row, ref, at) {
  const view = publicMaterialAt(row, at)
  if (view.state === 'published' && view.material.kind === ref.kind
    && shopMaterialCategories[ref.kind]?.includes(view.material.content?.category)) {
    return view.material
  }
}

function withPostStore(post, references) {
  const linkedStore = references.get(post.storeId)
  if (!linkedStore && !post.linkedStore)
    return post
  const projected = { ...post }
  if (linkedStore)
    projected.linkedStore = linkedStore
  else
    delete projected.linkedStore
  return projected
}

function createShopActions(db, options = {}) {
  const config = options.shops ?? {}
  const clock = options.now ?? Date.now
  const preview = config.preview === true
  const enabled = preview || config.enabled === true
  const writers = new Set(config.writerAccountKeys ?? [])
  const photoTokens = new Set(preview ? config.photoTokens ?? [] : [])
  const seed = new Map(preview ? (config.seedStores ?? []).map((store, index, all) => [store.id, { ...store, _id: store.id, state: 'published', revision: 1, createdAt: all.length - index, materialRefs: store.materialRefs ?? [] }]) : [])
  const seedRefs = new Map([...seed.values()].flatMap(store => store.materialRefs.map(ref => [materialKey(ref), store._id])))
  const canWrite = user => !!user && !user.deletion && config.writeEnabled !== false && (preview || (writers.size <= maxWriters && writers.has(user._id)))

  async function writer(tx, user) {
    const current = await writeUser(tx, authenticate(user))
    if (!canWrite(current))
      fail('FORBIDDEN', '点评暂未向你的账号开放。')
    return current
  }

  async function moderator(tx, user) {
    const current = await writeUser(tx, authenticate(user))
    admin(current)
    return current
  }

  async function material(reader, ref, at) {
    return publicShopMaterial(await reader.get('materials', ref.materialId), ref, at)
  }

  async function openedStore(reader, storeId, at = clock()) {
    const store = seed.get(storeId) ?? await reader.get(directory, storeId)
    if (!listableShop(store))
      return undefined
    if (seed.has(storeId))
      return { row: store, dto: storeDto(store) }
    const primary = store.primaryMaterial && await material(reader, store.primaryMaterial, at)
    if (!primary)
      return undefined
    return { row: store, dto: storeDto(store, primary) }
  }

  async function requireStore(reader, storeId, forWriting = false) {
    const store = await openedStore(reader, storeId)
    if (!store)
      fail('NOT_FOUND', '门店资料已撤下或暂不可查看。')
    if (forWriting && store.row.state !== 'published')
      fail('CONFLICT', '这家门店暂停收取新点评。')
    return store
  }

  async function storeReviewRevision(reader, store) {
    const row = seed.has(store._id)
      ? await reader.get(mappings, `review_revision_${store._id}`)
      : store
    return row?.publicReviewRevision ?? 0
  }

  async function advanceStoreReviewRevision(tx, storeId, knownStore) {
    // Preview seed stores are compiled fixtures, so keep their counter with the
    // existing private mappings, outside the material-binding key space.
    const isSeeded = seed.has(storeId)
    const collection = isSeeded ? mappings : directory
    const key = isSeeded ? `review_revision_${storeId}` : storeId
    const row = (!isSeeded && knownStore) || await tx.get(collection, key)
    if (!row && !isSeeded)
      return
    await tx.set(collection, key, { ...row, publicReviewRevision: (row?.publicReviewRevision ?? 0) + 1 })
  }

  async function postReference(reader, storeId) {
    if (!enabled)
      fail('FEATURE_DISABLED', '探店点评暂未开放。')
    const { dto } = await requireStore(reader, id(storeId))
    return { id: dto.id, name: dto.name }
  }

  async function projectStores(ids, project, observedAt) {
    async function readBatch(collection, keys) {
      const rows = []
      for (let index = 0; index < keys.length; index += 24)
        rows.push(...await db.getMany(collection, keys.slice(index, index + 24)))
      return rows
    }
    const stores = (await readBatch(directory, ids.filter(key => !seed.has(key)))).filter(listableShop)
    const materialIds = [...new Set(stores.map(store => store.primaryMaterial?.materialId).filter(Boolean))]
    const materials = new Map((await readBatch('materials', materialIds)).map(row => [row._id, row]))
    const at = observedAt ?? clock()
    const result = new Map()
    for (const key of ids) {
      const seeded = seed.get(key)
      if (seeded)
        result.set(key, project(seeded))
    }
    for (const store of stores) {
      const ref = store.primaryMaterial
      const primary = ref && publicShopMaterial(materials.get(ref.materialId), ref, at)
      if (primary)
        result.set(store._id, project(store, primary))
    }
    return result
  }

  async function postReferences(posts) {
    if (!enabled)
      return new Map()
    const ids = [...new Set(posts.map(post => post.storeId).filter(Boolean))]
    try {
      return await projectStores(ids, (store, primary) => ({ id: store._id, name: primary?.content.name ?? store.name }))
    }
    catch {
      // A directory read failure must not block the post or reintroduce a stale link.
      console.error('communityApi shop link projection failed')
      return new Map()
    }
  }

  const reviewReads = createShopReviewReads(db, {
    openedStore,
    requireStore,
    storeReviewRevision,
    canWrite,
    imagesEnabled: photoTokens.size > 0,
    preview,
  })
  const { findReview, needReview, activeAuthor, visibleReview, publicTarget, ownDto } = reviewReads

  function ownReview(review, user) {
    if (review.authorUserId !== user.publicUserId)
      fail('FORBIDDEN', '只能操作自己的评价。')
  }

  function receiptInput(user, op, clientId, intent) {
    return { id: `req_${hash(user.publicUserId, requestId(clientId))}`, digest: hash(op, intent) }
  }

  async function readReceipt(reader, request) {
    const receipt = await reader.get(receipts, request.id)
    if (receipt && receipt.digest !== request.digest)
      fail('CONFLICT', '同一请求不能重复提交不同内容。')
    return receipt
  }

  async function saveReceipt(tx, request, user, result) {
    await tx.set(receipts, request.id, { ...request, authorUserId: user.publicUserId, result, createdAt: clock() })
    return result
  }

  async function mutation(user, input, intent, authorize, perform) {
    const request = receiptInput(authenticate(user), input.op, input.requestId, intent)
    return db.transaction(async (tx) => {
      const current = await authorize(tx, user)
      const prior = await readReceipt(tx, request)
      if (prior)
        return prior.result
      return saveReceipt(tx, request, current, await perform(tx, current))
    })
  }

  async function verifyText(user, content, kind) {
    if (!content)
      return 'pass'
    if (preview && !config.verifyText)
      return 'pass'
    try {
      if (preview) {
        const result = await config.verifyText({ kind, content, openid: user.openid, userId: user.publicUserId })
        if (result === 'pass' || result === 'approved')
          return 'pass'
        if (result === 'pending')
          return 'pending'
        return ['review', 'risky', 'rejected'].includes(result) ? 'rejected' : 'error'
      }
      await assertPublishable(options.moderation, { kind, content, openid: user.openid })
      return 'pass'
    }
    catch (error) {
      return error.code === 'CONTENT_REJECTED' ? 'rejected' : 'error'
    }
  }

  async function moderatedText(user, content) {
    await db.transaction(tx => rateLimit(tx, user, 'moderation-comment', clock()))
    const decision = await verifyText(user, content, 'comment')
    if (decision !== 'pass')
      fail(decision === 'rejected' ? 'CONTENT_REJECTED' : 'MODERATION_UNAVAILABLE', '这段内容暂时无法提交，请修改或稍后重试。')
  }

  function formatPhotos(raw, actor, storeId) {
    if (raw === undefined || (Array.isArray(raw) && raw.length === 0))
      return []
    if (!Array.isArray(raw) || raw.length > 3)
      fail('INVALID_INPUT', '最多提交三张已登记图片。')
    if (!photoTokens.size)
      fail('MEDIA_DISABLED', '图评暂未开放，可以提交文字点评。')
    const ids = raw.map(id)
    if (new Set(ids).size !== ids.length || ids.some(photo => !photoTokens.has(photo) && !(preview && config.isPreviewPhoto?.(photo, actor.publicUserId, storeId))))
      fail('INVALID_INPUT', '图片未登记或已失效。')
    return ids
  }

  async function settleVersion(tx, review, version) {
    const verdicts = [version.textStatus, ...Object.values(version.photoStatus)]
    if (verdicts.includes('rejected')) {
      review.status = 'rejected'
      version.status = 'rejected'
    }
    else if (verdicts.every(verdict => verdict === 'pass')) {
      const author = await activeAuthor(tx, review)
      if (!author)
        return false
      const store = await openedStore(tx, review.storeId)
      if (!store || store.row.state !== 'published')
        return false
      await tx.set('users', author._id, author)
      await advanceStoreReviewRevision(tx, review.storeId, store.row)
      version.status = 'approved'
      review.status = 'public'
      review.publicRevision = version.number
      review.firstPublishedAt ??= clock()
      review.threadEpoch ??= version.number
      review.public = true
    }
    review.updatedAt = clock()
    await tx.set(versions, version._id, version)
    await tx.set(reviews, review._id, review)
    return true
  }

  async function submit(input, user) {
    const actor = authenticate(user)
    const storeId = id(input.storeId)
    const intent = { ...readReview(input), storeId, expectedRevision: revision(input.expectedRevision), photos: formatPhotos(input.photos, actor, storeId) }
    const { score, content, expectedRevision, photos } = intent
    const request = receiptInput(actor, input.op, input.requestId, intent)
    const key = slotId(storeId, actor.publicUserId)
    const candidateId = newId('review')
    const attempt = newId('check')
    const acquired = await db.transaction(async (tx) => {
      const current = await writer(tx, actor)
      const prior = await readReceipt(tx, request)
      const review = await tx.get(reviews, key)
      if (prior) {
        const version = review?.status === 'pending' && review.revision === prior.result.number && await tx.get(versions, versionId(review.id, review.revision))
        if (!version || (version.textStatus !== 'error' && (version.textStatus !== 'checking' || version.checkUntil > clock())))
          return { check: false }
        await requireStore(tx, storeId, true)
        await rateLimit(tx, current, 'moderation-edit', clock())
        await tx.set(versions, version._id, { ...version, textStatus: 'checking', checkAttempt: attempt, checkUntil: clock() + 60_000 })
        return { check: true, number: version.number }
      }
      const store = await requireStore(tx, storeId, true)
      expectRevision(review?.revision ?? 0, expectedRevision)
      if (review?.status === 'hidden')
        fail('CONFLICT', '该评价已被隐藏，可以提交申诉。')
      const now = clock()
      await rateLimit(tx, current, 'moderation-edit', now)
      const row = review ?? { _id: key, id: candidateId, storeId, authorUserId: current.publicUserId, authorAccountKey: current._id, createdAt: now, updatedAt: now, public: false, shared: false }
      const number = expectedRevision + 1
      if (!review)
        await tx.set(locators, row.id, { slotId: key, authorUserId: current.publicUserId })
      const version = { _id: versionId(row.id, number), reviewId: row.id, authorUserId: current.publicUserId, number, score, content, photos, photoStatus: Object.fromEntries(photos.map(photo => [photo, 'pending'])), textStatus: 'checking', checkAttempt: attempt, checkUntil: now + 60_000, status: 'pending', createdAt: now }
      await tx.set(versions, version._id, version)
      await tx.set(reviews, key, { ...row, status: 'pending', revision: number, latestRevision: number, authorName: current.displayName, storeName: store.dto.name, updatedAt: now })
      await saveReceipt(tx, request, current, { id: row.id, number })
      return { check: true, number }
    })
    if (acquired.check) {
      const decision = await verifyText(actor, content, 'post')
      await db.transaction(async (tx) => {
        const review = await tx.get(reviews, key)
        if (!review || review.status !== 'pending' || review.revision !== acquired.number || !await activeAuthor(tx, review))
          return
        const version = await tx.get(versions, versionId(review.id, acquired.number))
        if (version?.textStatus !== 'checking' || version.checkAttempt !== attempt)
          return
        await settleVersion(tx, review, { ...version, textStatus: decision })
      })
    }
    await freshUser(db, actor)
    const result = await db.get(reviews, key)
    if (!result)
      fail('NOT_FOUND', '该评价已不可查看。')
    return ownDto(result)
  }

  async function stopPublication(tx, review, status, reason) {
    const share = review.shared && await tx.get(shares, sharedId(review.id))
    if (share)
      await tx.set(shares, share._id, { ...share, active: false })
    const previousRevision = review.publicRevision ?? review.hiddenRevision
    const updated = clean({ ...review, status, revision: review.revision + 1, updatedAt: clock(), public: false, shared: false, publicRevision: undefined, hiddenRevision: status === 'hidden' ? previousRevision : undefined, hiddenReason: reason, firstPublishedAt: status === 'withdrawn' ? undefined : review.firstPublishedAt, threadEpoch: status === 'withdrawn' ? undefined : review.threadEpoch })
    if (review.public === true)
      await advanceStoreReviewRevision(tx, review.storeId)
    await tx.set(reviews, review._id, updated)
    return updated
  }

  async function changeShare(input, user) {
    const reviewId = id(input.reviewId)
    const active = input.op === 'share'
    const expectedRevision = input.expectedRevision === undefined ? undefined : revision(input.expectedRevision)
    const result = await mutation(user, input, { reviewId, expectedRevision }, active ? writer : writeUser, async (tx, current) => {
      const review = await needReview(tx, reviewId)
      ownReview(review, current)
      if (expectedRevision !== undefined)
        expectRevision(review.revision, expectedRevision)
      if (active) {
        if (config.shareEnabled === false)
          fail('FORBIDDEN', '校园墙分享暂未开放。')
        await publicTarget(tx, reviewId)
      }
      const shareId = sharedId(reviewId)
      const row = await tx.get(shares, shareId)
      if (row?.active !== active) {
        if (active)
          await tx.set(shares, shareId, { _id: shareId, reviewId, storeId: review.storeId, authorUserId: current.publicUserId, active, createdAt: clock() })
        else if (row)
          await tx.set(shares, shareId, { ...row, active })
        await tx.set(reviews, review._id, { ...review, shared: active })
      }
      return { id: shareId, reviewId }
    })
    const row = await db.get(shares, result.id)
    return { ...result, shared: row?.active === true }
  }

  async function addNotice(tx, recipient, actor, type, review, data = {}) {
    if (!recipient || recipient.publicUserId === actor?.publicUserId)
      return
    const key = `shop_notice_${hash(type, recipient.publicUserId, review.id, data.replyId ?? data.caseId)}`
    // Put the recipient in the write set so account deletion cannot race delivery.
    await tx.set('users', recipient._id, recipient)
    await tx.set(notifications, key, { _id: key, recipientUserId: recipient.publicUserId, actorUserId: actor?.publicUserId, actorName: actor?.displayName, storeId: review.storeId, reviewId: review.id, threadEpoch: review.threadEpoch, type, ...data, readAt: null, createdAt: clock(), deleted: false })
  }

  async function matchesReply(reader, row, review) {
    return row?.reviewId === review.id && row.threadEpoch === review.threadEpoch && row.status === 'public' && !!await activeAuthor(reader, row)
  }

  function replyDto(row) {
    return clean({ id: row._id, reviewId: row.reviewId, parentId: row.parentId, authorName: row.authorName, content: row.content, createdAt: row.createdAt })
  }

  async function report(input, user) {
    const reviewId = id(input.reviewId)
    const replyId = input.replyId ? id(input.replyId) : undefined
    const reason = text(input.reason, 300)
    const type = input.op
    const actor = authenticate(user)
    const intent = { reviewId, replyId, reason }
    if (type === 'report')
      intent.expectedPublicRevision = revision(input.expectedPublicRevision)
    const request = receiptInput(actor, type, input.requestId, intent)
    const prior = await readReceipt(db, request)
    if (!prior)
      await moderatedText(await freshUser(db, actor), reason)
    return mutation(user, input, intent, writeUser, async (tx, current) => {
      await rateLimit(tx, current, 'report', clock())
      const review = await needReview(tx, reviewId)
      const reply = replyId ? await tx.get(replies, replyId) : undefined
      if (type === 'appeal') {
        ownReview(review, current)
        if (replyId || review.status !== 'hidden' || !review.hiddenRevision)
          fail('CONFLICT', '当前评价没有可申诉的隐藏处理。')
      }
      else {
        await publicTarget(tx, reviewId)
        expectRevision(review.publicRevision, intent.expectedPublicRevision)
        const author = await activeAuthor(tx, review)
        await tx.set('users', author._id, author)
        if (replyId && !await matchesReply(tx, reply, review))
          fail('NOT_FOUND', '该回复已不可查看。')
      }
      const targetRevision = type === 'appeal' ? review.hiddenRevision : review.publicRevision
      const key = `case_${hash(type, current.publicUserId, reviewId, replyId, targetRevision, type === 'appeal' ? review.revision : undefined)}`
      const existing = await tx.get(reports, key)
      if (existing)
        return { id: key, status: existing.status }
      await tx.set(reports, key, { _id: key, type, reviewId, replyId, revision: targetRevision, lifecycleRevision: review.revision, storeId: review.storeId, storeName: review.storeName, reason, reporterUserId: current.publicUserId, reporterAccountKey: current._id, targetAuthorUserId: reply?.authorUserId ?? review.authorUserId, status: 'open', createdAt: clock() })
      return { id: key, status: 'open' }
    })
  }

  function reportDto(row) {
    return clean({ id: row._id, reviewId: row.reviewId, replyId: row.replyId, storeId: row.storeId, storeName: row.storeName, reason: row.reason, status: row.status, type: row.type, revision: row.revision, decision: row.decision, note: row.note, createdAt: row.createdAt, resolvedAt: row.resolvedAt })
  }

  async function staffReportDto(row) {
    const target = await findReview(db, row.reviewId)
    const reply = row.replyId ? await db.get(replies, row.replyId) : undefined
    const evidence = row.replyId ? reply : await db.get(versions, versionId(row.reviewId, row.revision))
    const readable = target && await activeAuthor(db, target) && (!row.replyId || await activeAuthor(db, reply))
    return clean({ ...reportDto(row), targetPreview: readable ? evidence?.content.slice(0, 160) : undefined, currentRevision: target?.publicRevision })
  }

  async function maintainStore(input, user) {
    const actor = authenticate(user)
    const state = oneOf(input.state, shopStates)
    const storeId = input.storeId ? id(input.storeId) : undefined
    const expectedRevision = revision(input.expectedRevision)
    if (input.op === 'setStoreReviewAvailability' && !storeId)
      fail('INVALID_INPUT', '请选择要维护的门店。')
    const changes = input.op === 'saveStore' && (() => {
      if (input.verifiedShop !== true || !Array.isArray(input.materialRefs) || !input.materialRefs.length || input.materialRefs.length > 8)
        fail('INVALID_INPUT', '请核对实体门店并关联已发布的店铺资料。')
      const refs = input.materialRefs.map(materialRef)
      if (new Set(refs.map(materialKey)).size !== refs.length)
        fail('INVALID_INPUT', '不能重复绑定同一条资料。')
      const primaryMaterial = materialRef(input.primaryMaterial ?? refs[0])
      if (!refs.some(ref => materialKey(ref) === materialKey(primaryMaterial)))
        fail('INVALID_INPUT', '主资料须属于关联资料。')
      return { materialRefs: refs, primaryMaterial, scope: oneOf(input.scope, ['campus', 'nearby']), campus: text(input.campus, 60), category: text(input.category, 40), district: text(input.district, 80, true), hours: text(input.hours, 1000, true) }
    })()
    const candidate = newId('shop')
    const result = await mutation(actor, input, { storeId, state, expectedRevision, changes }, moderator, async (tx) => {
      if (storeId && seed.has(storeId))
        fail('CONFLICT', '本机样板门店由预览配置提供。')
      const prior = storeId ? await tx.get(directory, storeId) : undefined
      if (storeId && !prior)
        fail('NOT_FOUND', '未找到要维护的门店。')
      expectRevision(prior?.revision ?? 0, expectedRevision)
      const key = storeId ?? candidate
      const row = { ...prior, ...(changes || {}), _id: key, state, revision: expectedRevision + 1, createdAt: prior?.createdAt ?? clock(), updatedAt: clock() }
      if (changes || ['published', 'paused'].includes(state)) {
        for (const ref of row.materialRefs) {
          const fact = await material(tx, ref, row.updatedAt)
          if (!fact)
            fail('CONFLICT', '关联资料已撤下或类型不正确。')
          const keyRef = materialKey(ref)
          if (seedRefs.has(keyRef))
            fail('CONFLICT', '这条资料已关联预览样板门店。')
          const binding = await tx.get(mappings, keyRef)
          if (binding && binding.storeId !== key)
            fail('CONFLICT', '这条资料已关联其他门店。')
          if (keyRef === materialKey(row.primaryMaterial))
            row.name = fact.content.name
          await tx.set(mappings, keyRef, { ...ref, storeId: key })
        }
      }
      for (const ref of prior?.materialRefs ?? []) {
        const keyRef = materialKey(ref)
        if (!row.materialRefs.some(next => materialKey(next) === keyRef) && (await tx.get(mappings, keyRef))?.storeId === key)
          await tx.remove(mappings, keyRef)
      }
      await tx.set(directory, key, row)
      return { id: key, revision: row.revision }
    })
    return result
  }

  const handlers = {
    async listStores(input) {
      const scope = oneOf(input.scope ?? 'all', ['all', 'campus', 'nearby'])
      const paging = pageInput(input)
      const filter = scope === 'all' ? {} : { scope }
      if (input.campus)
        filter.campus = text(input.campus, 60)
      if (input.category)
        filter.category = text(input.category, 40)
      if (input.district)
        filter.district = text(input.district, 80)
      const at = clock()
      const visibleStates = ['published', 'paused']
      const scan = { ...paging, limit: paging.limit + 1, fields: { _id: true, createdAt: true } }
      const segments = await Promise.all(visibleStates.map(state => db.list(directory, { ...filter, state }, scan)))
      const rows = segments.flat()
      if (preview) {
        const { cursor } = paging
        const matches = [...seed.values()].filter(store => Object.entries(filter).every(([key, value]) => store[key] === value) && (!cursor || store.createdAt < cursor.time || (store.createdAt === cursor.time && store._id < cursor.id)))
        rows.push(...matches)
      }
      rows.sort((a, b) => b.createdAt - a.createdAt || (a._id < b._id ? 1 : -Number(a._id > b._id)))
      // Keep the physical cursor even when a store or its primary material
      // disappears between the directory scan and the visibility recheck.
      const result = page(rows, paging.limit, row => row._id)
      const stores = await projectStores(result.items, storeDto, at)
      return { ...result, items: result.items.map(key => stores.get(key)).filter(Boolean) }
    },
    async listStoreReferences(input) {
      if (!Array.isArray(input.storeIds) || input.storeIds.length > 50)
        fail('INVALID_INPUT', '门店标识最多 50 条。')
      const links = await postReferences(input.storeIds.map(storeId => ({ storeId: id(storeId) })))
      return { items: [...links.values()] }
    },
    async findStore(input) {
      const ref = materialRef(input)
      const keyRef = materialKey(ref)
      const seedId = seedRefs.get(keyRef)
      if (seedId)
        return { storeId: seedId }
      const at = clock()
      const binding = await db.get(mappings, keyRef)
      return binding && await material(db, ref, at) && await openedStore(db, binding.storeId, at) ? { storeId: binding.storeId } : {}
    },
    async listManagedStores(input, user) {
      admin(await freshUser(db, user))
      const paging = pageInput(input)
      const at = clock()
      const filter = input.state ? { state: oneOf(input.state, shopStates) } : {}
      const rows = await db.list(directory, filter, { ...paging, limit: paging.limit + 1 })
      const result = page(rows, paging.limit, async (row) => {
        const primary = row.primaryMaterial && await material(db, row.primaryMaterial, at)
        return { ...storeDto(row, primary), primaryMaterial: row.primaryMaterial, public: ['published', 'paused'].includes(row.state) && !!primary }
      })
      return { ...result, items: await Promise.all(result.items) }
    },
    getStore: reviewReads.getStore,
    listMine: reviewReads.listMine,
    submit,
    async withdraw(input, user) {
      const reviewId = id(input.reviewId)
      const expected = revision(input.expectedRevision)
      await mutation(user, input, { reviewId, expected }, writeUser, async (tx, current) => {
        const review = await needReview(tx, reviewId)
        ownReview(review, current)
        expectRevision(review.revision, expected)
        if (review.status !== 'withdrawn')
          await stopPublication(tx, review, 'withdrawn')
        return { id: reviewId }
      })
      return ownDto(await needReview(db, reviewId))
    },
    async hideStoreReview(input, user) {
      const reviewId = id(input.reviewId)
      const expected = revision(input.expectedRevision)
      const reason = text(input.reason, 300)
      return mutation(user, input, { reviewId, expected, reason }, moderator, async (tx, current) => {
        const review = await needReview(tx, reviewId)
        expectRevision(review.revision, expected)
        if (!await visibleReview(tx, review))
          fail('NOT_FOUND', '该评价已不可查看。')
        const key = `case_${hash('staff_hide', reviewId, expected)}`
        await tx.set(reports, key, { _id: key, type: 'report', reviewId, revision: review.publicRevision, lifecycleRevision: expected, storeId: review.storeId, storeName: review.storeName, reason, targetAuthorUserId: review.authorUserId, status: 'resolved', decision: 'hide', resolverUserId: current.publicUserId, createdAt: clock(), resolvedAt: clock() })
        await stopPublication(tx, review, 'hidden', '评价经审核暂不可查看。')
        const affected = await activeAuthor(tx, review)
        await addNotice(tx, affected, undefined, 'store_review_resolution', review, { caseId: key, text: '你的点评已被隐藏，可从我的评价查看处理结果。' })
        return { id: key }
      })
    },
    share: changeShare,
    unshare: changeShare,
    async listWallShares(input) {
      const paging = pageInput(input)
      const rows = await db.list(shares, { active: true }, { ...paging, limit: paging.limit + 1 })
      const result = page(rows, paging.limit, async (share) => {
        const review = await findReview(db, share.reviewId)
        const store = review && await openedStore(db, review.storeId)
        const version = store && review.shared && await visibleReview(db, review)
        if (!version)
          return undefined
        return { id: share._id, storeId: store.dto.id, storeName: store.dto.name, reviewId: review.id, score: version.score, content: version.content, authorName: review.authorName, sharedAt: share.createdAt }
      })
      return { ...result, items: (await Promise.all(result.items)).filter(Boolean) }
    },
    async listReplies(input) {
      const { review } = await publicTarget(db, id(input.reviewId))
      if (input.expectedPublicRevision !== undefined)
        expectRevision(review.publicRevision, input.expectedPublicRevision)
      const focusId = input.replyId === undefined ? undefined : id(input.replyId)
      const paging = pageInput(input)
      const rows = await db.list(replies, { reviewId: review.id, threadEpoch: review.threadEpoch, status: 'public' }, { ...paging, limit: paging.limit + 1 })
      const result = page(rows, paging.limit, async row => await matchesReply(db, row, review) ? replyDto(row) : undefined)
      const items = (await Promise.all(result.items)).filter(Boolean)
      if (!focusId)
        return { ...result, items }
      const target = await db.get(replies, focusId)
      const { review: current } = await publicTarget(db, review.id)
      if (current.threadEpoch !== review.threadEpoch)
        fail('CONFLICT', '点评讨论有更新，请重新加载。')
      const focusedReply = await matchesReply(db, target, current) ? replyDto(target) : null
      return { ...result, items, focusedReply }
    },
    async reply(input, user) {
      const reviewId = id(input.reviewId)
      const content = text(input.content, 500)
      const parentId = input.parentId ? id(input.parentId) : undefined
      // The same review ID can be edited or reused after withdrawal.
      const intent = { reviewId, content, parentId, expectedPublicRevision: revision(input.expectedPublicRevision) }
      const request = receiptInput(user, input.op, input.requestId, intent)
      if (!await readReceipt(db, request)) {
        if (!canWrite(await freshUser(db, user)))
          fail('FORBIDDEN', '点评回复暂未向你的账号开放。')
        const { review } = await publicTarget(db, reviewId)
        expectRevision(review.publicRevision, intent.expectedPublicRevision)
        await moderatedText(user, content)
      }
      const result = await mutation(user, input, intent, writer, async (tx, current) => {
        const { review } = await publicTarget(tx, reviewId)
        expectRevision(review.publicRevision, intent.expectedPublicRevision)
        const parent = parentId && await tx.get(replies, parentId)
        if (parentId && !await matchesReply(tx, parent, review))
          fail('NOT_FOUND', '要回复的内容已不可查看。')
        const reviewAuthor = await activeAuthor(tx, review)
        await tx.set('users', reviewAuthor._id, reviewAuthor)
        await tx.set(reviews, review._id, review)
        await rateLimit(tx, current, 'comment', clock())
        const key = `reply_${hash(request.id)}`
        const row = { _id: key, reviewId, threadEpoch: review.threadEpoch, parentId, content, status: 'public', authorName: current.displayName, authorUserId: current.publicUserId, authorAccountKey: current._id, createdAt: clock() }
        await tx.set(replies, key, row)
        const recipient = await activeAuthor(tx, parent || review)
        await addNotice(tx, recipient, current, 'store_review_reply', review, { replyId: key, text: '有同学回复了点评讨论。' })
        return { id: key }
      })
      const { review } = await publicTarget(db, reviewId)
      const row = await db.get(replies, result.id)
      if (!await matchesReply(db, row, review))
        fail('NOT_FOUND', '该回复已不可查看。')
      return replyDto(row)
    },
    report,
    appeal: report,
    async listReports(input, user) {
      admin(await freshUser(db, user))
      const paging = pageInput(input)
      const filter = input.status ? { status: oneOf(input.status, ['open', 'resolved']) } : {}
      const result = page(await db.list(reports, filter, { ...paging, limit: paging.limit + 1 }), paging.limit, staffReportDto)
      return { ...result, items: await Promise.all(result.items) }
    },
    async listMyReports(input, user) {
      const paging = pageInput(input)
      return page(await db.list(reports, { reporterUserId: user.publicUserId }, { ...paging, limit: paging.limit + 1 }), paging.limit, reportDto)
    },
    async resolveReport(input, user) {
      const reportId = id(input.reportId)
      const decision = oneOf(input.decision, ['dismiss', 'hide', 'restore'])
      const note = text(input.note, 300, true)
      const intent = { reportId, decision, note }
      const request = receiptInput(user, input.op, input.requestId, intent)
      admin(await freshUser(db, user))
      if (!await readReceipt(db, request) && note)
        await moderatedText(user, note)
      await mutation(user, input, intent, moderator, async (tx, current) => {
        const item = await tx.get(reports, reportId)
        if (!item)
          fail('NOT_FOUND', '没有找到这条处理记录。')
        if (item.status === 'resolved')
          fail('CONFLICT', '这条记录已处理，请刷新。')
        const review = await needReview(tx, item.reviewId)
        if (decision === 'restore') {
          if (item.type !== 'appeal' || review.status !== 'hidden' || review.revision !== item.lifecycleRevision || review.hiddenRevision !== item.revision || !await activeAuthor(tx, review))
            fail('CONFLICT', '评价已变更或撤回，不能恢复此版本。')
          const store = await requireStore(tx, review.storeId)
          const version = await tx.get(versions, versionId(review.id, item.revision))
          if (version?.status !== 'approved')
            fail('CONFLICT', '该评价版本需要重新审核。')
          const author = await activeAuthor(tx, review)
          await tx.set('users', author._id, author)
          await advanceStoreReviewRevision(tx, review.storeId, store.row)
          await tx.set(reviews, review._id, clean({ ...review, status: 'public', public: true, revision: review.revision + 1, publicRevision: version.number, latestRevision: version.number, hiddenRevision: undefined, hiddenReason: undefined, updatedAt: clock() }))
        }
        else if (decision === 'hide') {
          if (item.type !== 'report' || review.publicRevision !== item.revision || !await visibleReview(tx, review))
            fail('CONFLICT', '被举报的公开评价已变更，请先重新核对。')
          if (item.replyId) {
            const row = await tx.get(replies, item.replyId)
            if (!await matchesReply(tx, row, review))
              fail('CONFLICT', '该回复已处理或已不可查看。')
            await tx.set(replies, row._id, { ...row, status: 'hidden' })
          }
          else {
            await stopPublication(tx, review, 'hidden', '评价经审核暂不可查看。')
          }
        }
        const reporter = await tx.get('users', item.reporterAccountKey)
        if (reporter?.publicUserId === item.reporterUserId && !reporter.deletion && reporter.publicUserId !== current.publicUserId)
          await addNotice(tx, reporter, undefined, 'store_review_resolution', review, { caseId: reportId, text: item.type === 'appeal' ? '你的点评申诉已处理。' : '你的点评举报已处理。' })
        if (decision === 'hide') {
          const row = item.replyId ? await tx.get(replies, item.replyId) : review
          const affected = await activeAuthor(tx, row)
          if (affected?.publicUserId !== item.reporterUserId)
            await addNotice(tx, affected, undefined, 'store_review_resolution', review, { caseId: reportId, text: item.replyId ? '你的点评回复已被隐藏。' : '你的点评已被隐藏，可从我的评价查看处理结果。' })
        }
        await tx.set(reports, reportId, { ...item, status: 'resolved', decision, note, resolverUserId: current.publicUserId, resolvedAt: clock() })
        return { id: reportId }
      })
      return reportDto(await db.get(reports, reportId))
    },
    listPending: reviewReads.listPending,
    getPendingPhotos: reviewReads.getPendingPhotos,
    async reviewDecision(input, user) {
      if (!preview)
        fail('FORBIDDEN', '本机合成审核入口在共享环境关闭。')
      const reviewId = id(input.reviewId)
      const number = revision(input.revision)
      const decision = oneOf(input.decision, ['approve', 'reject'])
      const photoId = input.photoId ? id(input.photoId) : undefined
      await mutation(user, input, { reviewId, number, decision, photoId }, moderator, async (tx) => {
        const review = await needReview(tx, reviewId)
        if (review.revision !== number || review.status !== 'pending' || !await activeAuthor(tx, review))
          fail('CONFLICT', '这个评价版本已失效。')
        const version = await tx.get(versions, versionId(reviewId, number))
        if (!version || version.status !== 'pending')
          fail('CONFLICT', '这个评价版本已失效。')
        const result = decision === 'approve' ? 'pass' : 'rejected'
        if (photoId) {
          if (version.photoStatus[photoId] !== 'pending')
            fail('CONFLICT', '图片不在当前待审版本中。')
          version.photoStatus[photoId] = result
        }
        else {
          if (version.textStatus !== 'pending' && !version.photos.some(photo => version.photoStatus[photo] === 'pending'))
            fail('CONFLICT', '当前没有可结算的待审项目。')
          if (version.textStatus === 'pending')
            version.textStatus = result
          for (const photo of version.photos) {
            if (version.photoStatus[photo] === 'pending')
              version.photoStatus[photo] = result
          }
        }
        await settleVersion(tx, review, version)
        return { id: reviewId }
      })
      return ownDto(await needReview(db, reviewId))
    },
    async listNotifications(input, user) {
      const paging = pageInput(input)
      const filter = { recipientUserId: user.publicUserId, deleted: false }
      const rows = await db.list(notifications, filter, { ...paging, limit: paging.limit + 1 })
      const result = page(rows, paging.limit, async (row) => {
        const review = await findReview(db, row.reviewId)
        const store = review && await openedStore(db, row.storeId)
        const reply = row.replyId && review && await db.get(replies, row.replyId)
        let visible = store && await visibleReview(db, review) && (!row.replyId || await matchesReply(db, reply, review))
        if (visible && row.type === 'store_review_resolution') {
          if (row.threadEpoch !== undefined && row.threadEpoch !== null) {
            visible = row.threadEpoch === review.threadEpoch
          }
          else {
            // The recorded target revision is stronger evidence than when the notice was sent.
            const filed = row.caseId && await db.get(reports, row.caseId)
            visible = filed?.status === 'resolved' && filed.reviewId === review.id && filed.storeId === row.storeId
              && Number.isSafeInteger(review.threadEpoch) && Number.isSafeInteger(filed.revision)
              && filed.revision >= review.threadEpoch && filed.revision <= review.publicRevision
          }
        }
        return clean({ id: row._id, storeId: row.storeId, reviewId: row.reviewId, replyId: row.replyId, actorName: visible ? row.actorName : undefined, createdAt: row.createdAt, readAt: row.readAt, type: row.type, text: row.type === 'store_review_reply' && !visible ? '原点评或回复已不可查看。' : row.text, targetUnavailable: !visible, route: visible ? shopRoute(row.storeId, row.reviewId, row.replyId) : undefined })
      })
      return { ...result, items: await Promise.all(result.items), unreadCount: await db.count(notifications, { ...filter, readAt: null }) }
    },
    async markNotificationRead(input, user) {
      const key = id(input.id)
      return db.transaction(async (tx) => {
        const current = await writeUser(tx, user)
        const row = await tx.get(notifications, key)
        if (!row || row.recipientUserId !== current.publicUserId || row.deleted)
          fail('NOT_FOUND', '找不到这条消息。')
        if (row.readAt === null)
          await tx.set(notifications, key, { ...row, readAt: clock() })
        return { id: key }
      })
    },
    async markAllNotificationsRead(input, user) {
      const through = clock()
      const filter = { recipientUserId: user.publicUserId, readAt: null, deleted: false }
      let cursor
      let updated = 0
      for (let pageNumber = 0; pageNumber < 20; pageNumber++) {
        const rows = await db.list(notifications, filter, { cursor, limit: 25 })
        if (!rows.length)
          break
        updated += await db.transaction(async (tx) => {
          const current = await writeUser(tx, user)
          const eligible = await Promise.all(rows.map(row => tx.get(notifications, row._id)))
          const unread = eligible.filter(row => row?.recipientUserId === current.publicUserId && row.readAt === null && !row.deleted && row.createdAt <= through)
          for (const row of unread)
            await tx.set(notifications, row._id, { ...row, readAt: through })
          return unread.length
        })
        const last = rows.at(-1)
        cursor = { time: last.createdAt, id: last._id }
      }
      return { updated }
    },
    saveStore: maintainStore,
    setStoreReviewAvailability: maintainStore,
  }

  async function dispatch(payload, user = null) {
    const input = record(payload)
    const op = text(input.op, 60)
    if (!Object.hasOwn(handlers, op))
      fail('INVALID_INPUT', '不支持的点评操作。')
    if (!enabled)
      fail('FEATURE_DISABLED', '探店点评暂未开放。')
    const current = user ? await freshUser(db, user) : null
    if (!publicOperations.has(op))
      authenticate(current)
    return handlers[op](input, current)
  }

  async function eraseRow(tx, collection, row, user) {
    const actor = user.publicUserId
    if ([reviews, locators, versions, shares, replies, receipts].includes(collection) && row.authorUserId === actor) {
      if (collection === reviews && row.public === true)
        await advanceStoreReviewRevision(tx, row.storeId)
      await tx.remove(collection, row._id)
      return
    }
    if (collection === notifications && [row.recipientUserId, row.actorUserId].includes(actor)) {
      await tx.remove(collection, row._id)
      return
    }
    if (collection === reports && [row.reporterUserId, row.targetAuthorUserId].includes(actor)) {
      await tx.remove(collection, row._id)
      return
    }
    if ([replies, notifications, reports].includes(collection) && row.reviewId && !await tx.get(locators, row.reviewId)) {
      await tx.remove(collection, row._id)
      return
    }
    if (collection === reports && row.resolverUserId === actor) {
      const { resolverUserId, note, ...remaining } = row
      await tx.set(collection, row._id, remaining)
    }
  }

  return { dispatch, postReference, postReferences, privacyStages, eraseRow }
}

module.exports = { createShopActions, readShopConfig, withPostStore }
