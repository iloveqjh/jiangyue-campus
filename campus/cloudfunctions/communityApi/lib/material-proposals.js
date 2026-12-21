const { isIP } = require('node:net')
const { URL, URLSearchParams } = require('node:url')
const { admin, freshUser, writeRecipientAccount, writeUser } = require('./auth')
const { deleteDraftPlacePhotos, preparePlacePhotos, publishDraftPlacePhotos, readDraftPlacePhotos, storeDraftPlacePhotos } = require('./material-place-photos')
const { assertPublishableText } = require('./moderation')
const { rateLimit } = require('./rate-limit')
const { clean, fail, hash, id, oneOf, page, pageInput, record, requestId, revision, text } = require('./validation')

const collection = 'materialProposals'
const materialProposalKinds = ['affair', 'course-resource', 'service', 'nearby']
const placeFieldLimits = {
  service: { location: 160, hours: 160, usage: 500, description: 1200 },
  nearby: { location: 160, highlights: 500, budget: 120, description: 1200 },
}
const credentialKey = /^(?:access.?token|refresh.?token|auth|authorization|token|password|app.?secret|api.?key|credential|secret|signature)$/i

function enabled(value) {
  if (value !== true)
    fail('FORBIDDEN', '学生推荐资料暂未开放。')
}

function isProposalSourceUrl(input) {
  if (typeof input !== 'string' || input.length > 500)
    return false
  try {
    const url = new URL(input)
    const hostname = url.hostname.replace(/\.$/, '')
    const params = [...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()]
    return /^https:\/\//i.test(input) && !/[\s\\]/u.test(input) && !url.username && !url.password
      && hostname.includes('.') && !isIP(hostname) && !/\.(?:local|localhost|internal)$/i.test(hostname)
      && !params.some(key => credentialKey.test(key))
  }
  catch {
    return false
  }
}

function sourceUrl(value, optional) {
  const input = text(value, 500, optional)
  if (input && !isProposalSourceUrl(input))
    fail('INVALID_INPUT', '请填写无需登录、不含密码或访问令牌的公开 HTTPS 链接。')
  return input
}

function normalizePlaceDetails(value, limits) {
  if (value === undefined)
    return undefined
  const input = record(value)
  if (!limits || Object.keys(input).some(key => !Object.hasOwn(limits, key)))
    fail('INVALID_INPUT', '投稿内容与资料类别不一致。')
  const entries = Object.entries(limits)
    .map(([key, limit]) => [key, text(input[key], limit, true)])
    .filter(([, value]) => value)
  return entries.length ? Object.fromEntries(entries) : undefined
}

function dto(row) {
  const { _id: id, kind, title, note, placeDetails, status, revision, createdAt, updatedAt, reason, materialId, groupId, resourceId, placePhotoCount } = row
  return clean({ id, kind, title, sourceUrl: typeof row.sourceUrl === 'string' ? row.sourceUrl : '', note, placeDetails, status, revision, createdAt, updatedAt, reason, materialId, groupId, resourceId, placePhotoCount })
}

function version(value) {
  const expectedRevision = revision(value)
  if (expectedRevision < 1)
    fail('INVALID_INPUT', '推荐资料版本无效，请刷新后再试。')
  return expectedRevision
}

async function pendingProposal(tx, intent, ownerId) {
  const proposal = await tx.get(collection, intent.proposalId)
  if (!proposal || (ownerId && proposal.submitterUserId !== ownerId))
    fail('NOT_FOUND', '这条推荐资料不存在或不可见。')
  if (proposal.status !== 'pending' || proposal.revision !== intent.expectedRevision)
    fail('CONFLICT', '这条推荐资料状态已变化，请刷新后再试。')
  return proposal
}

async function activeSubmitter(reader, proposal) {
  const user = await reader.get('users', proposal.submitterAccountKey)
  return user?.publicUserId === proposal.submitterUserId && !user.deletion ? user : undefined
}

async function readMaterialProposalPlacePhotos(db, proposalId, user) {
  async function pendingPhotoProposal() {
    const [current, proposal] = await Promise.all([freshUser(db, user), db.get(collection, proposalId)])
    if (!proposal || proposal.status !== 'pending'
      || (proposal.submitterUserId !== current.publicUserId && current.role !== 'admin')
      || !await activeSubmitter(db, proposal)) {
      fail('NOT_FOUND', '这条推荐资料不存在或不可见。')
    }
    return proposal
  }
  const proposal = await pendingPhotoProposal()
  const row = await readDraftPlacePhotos(db, proposal)
  const latest = await pendingPhotoProposal()
  if (latest.revision !== proposal.revision)
    fail('NOT_FOUND', '这条推荐资料不存在或不可见。')
  return { photos: row?.photos ?? [] }
}

async function reviewableProposals(db, rows) {
  const keys = [...new Set(rows.map(row => row.submitterAccountKey).filter(key => typeof key === 'string' && key))]
  if (!keys.length)
    return []
  const submitters = new Map((await db.getMany('users', keys)).map(user => [user._id, user]))
  return rows.filter((row) => {
    const submitter = submitters.get(row.submitterAccountKey)
    return submitter && submitter.publicUserId === row.submitterUserId && !submitter.deletion
  })
}

async function hasPendingProposal(db) {
  const limit = 20
  let cursor
  while (true) {
    const rows = await db.list(collection, { status: 'pending' }, { limit, cursor })
    if ((await reviewableProposals(db, rows)).length)
      return true
    if (rows.length < limit)
      return false
    const last = rows.at(-1)
    cursor = { time: last.createdAt, id: last._id }
  }
}

function proposalPublicationIntent(input, isEnabled, eligible, photosEnabled) {
  const publishPlacePhotos = input.publishPlacePhotos
  if (publishPlacePhotos !== undefined && (typeof publishPlacePhotos !== 'boolean' || input.proposalId === undefined))
    fail('INVALID_INPUT', '请先核对原稿，再选择是否发布附图。')
  if (publishPlacePhotos === true && photosEnabled !== true)
    fail('FORBIDDEN', '地点照片暂未开放。')
  if (input.proposalId === undefined && input.expectedProposalRevision === undefined)
    return undefined
  enabled(isEnabled)
  if (!eligible)
    fail('INVALID_INPUT', '推荐资料需要作为对应类型的新资料发布。')
  return clean({ proposalId: id(input.proposalId), expectedRevision: version(input.expectedProposalRevision), publishPlacePhotos })
}

async function collectProposal(tx, intent, target, reviewer, at) {
  const proposal = await pendingProposal(tx, intent)
  const submitter = await activeSubmitter(tx, proposal)
  if (!submitter || proposal.kind !== target.kind)
    fail('CONFLICT', '推荐资料类型或投稿账号已变化，请重新核对。')
  await writeRecipientAccount(tx, submitter)
  const { kind, materialRevision, ...link } = target
  if (proposal.placePhotoCount) {
    if (intent.publishPlacePhotos === undefined)
      fail('INVALID_INPUT', '请先核对照片，并选择是否一并发布。')
    if (intent.publishPlacePhotos)
      await publishDraftPlacePhotos(tx, proposal, target)
    await deleteDraftPlacePhotos(tx, proposal)
  }
  const placePhotoCount = intent.publishPlacePhotos ? proposal.placePhotoCount : undefined
  await tx.set(collection, proposal._id, clean({ ...proposal, ...link, placePhotoCount, status: 'published', revision: proposal.revision + 1, reviewerUserId: reviewer.publicUserId, updatedAt: at }))
  return placePhotoCount
}

function createMaterialProposalActions(db, options = {}) {
  const now = options.now || Date.now

  async function mutate(user, action, input, intent, operation, moderation) {
    const writer = await freshUser(db, user)
    if (action === 'return')
      admin(writer)
    const kind = `material-proposal-${action}`
    const key = `req_${hash(user.publicUserId, kind, requestId(input.clientRequestId))}`
    const digest = hash(intent)

    function replay(receipt) {
      if (receipt.digest !== digest)
        fail('CONFLICT', '此请求已用于另一项内容。')
      return receipt.proposalId
    }

    const stored = await db.get('requests', key)
    if (stored)
      return replay(stored)
    if (moderation) {
      await db.transaction(async (tx) => {
        if (action === 'return')
          admin(await freshUser(tx, user))
        await rateLimit(tx, user, `moderation-${kind}`, now())
      })
      await assertPublishableText(options.moderation, { kind: 'comment', content: moderation, openid: user.openid }, { budgetMs: options.moderationBudgetMs })
    }
    return db.transaction(async (tx) => {
      const latest = await writeUser(tx, user)
      if (action === 'return')
        admin(latest)
      const existing = await tx.get('requests', key)
      if (existing)
        return replay(existing)
      const proposal = await operation(tx, latest, key)
      await tx.set(collection, proposal._id, proposal)
      // A second actor's receipt contains no copy of the private title, note or reply.
      await tx.set('requests', key, { _id: key, ownerUserId: user.publicUserId, kind, digest, proposalId: proposal._id, createdAt: now() })
      return proposal._id
    })
  }

  async function readMine(proposalId, user, reviewer = false) {
    const row = await db.get(collection, proposalId)
    const latest = await freshUser(db, user)
    if (reviewer)
      admin(latest)
    if (!row || (!reviewer && row.submitterUserId !== user.publicUserId) || (reviewer && !await activeSubmitter(db, row)))
      fail('NOT_FOUND', '这条推荐资料不存在或不可见。')
    return dto(row)
  }

  return {
    async submitMaterialProposal(input, user) {
      enabled(options.materialProposalsEnabled)
      const raw = record(input)
      const kind = oneOf(raw.kind, materialProposalKinds)
      const limits = placeFieldLimits[kind]
      const link = sourceUrl(raw.sourceUrl, !!limits)
      const note = text(raw.note, 500, true)
      const placeDetails = normalizePlaceDetails(raw.placeDetails, limits)
      if (!link && !note && !placeDetails?.location && !placeDetails?.description)
        fail('INVALID_INPUT', '没有公开来源链接时，请补充地点、介绍或其他可核对的线索。')
      const fields = { kind, title: text(raw.title, 100), sourceUrl: link, note, ...(placeDetails && { placeDetails }) }
      const photos = preparePlacePhotos(raw.placePhotos, options.materialPlacePhotosEnabled, !!limits)
      const intent = { ...fields, ...(photos.length && { placePhotoDigests: photos.map(photo => photo.digest) }) }
      const submittedText = [fields.title, link, note, ...Object.values(placeDetails || {})].join('\n')
      const proposalId = await mutate(user, 'submit', raw, intent, async (tx, latest, key) => {
        const createdAt = now()
        const day = new Date(createdAt + 8 * 3600000).toISOString().slice(0, 10)
        const count = latest.materialProposalLimit?.day === day ? latest.materialProposalLimit.count + 1 : 1
        if (count > 5)
          fail('RATE_LIMITED', '今天的资料推荐次数已用完，请明天再试。')
        await tx.set('users', latest._id, { ...latest, materialProposalLimit: { day, count } })
        const proposal = { _id: `proposal_${hash(key).slice(0, 32)}`, ...fields, ...(photos.length && { placePhotoCount: photos.length }), submitterUserId: latest.publicUserId, submitterAccountKey: latest._id, status: 'pending', revision: 1, createdAt, updatedAt: createdAt }
        if (photos.length)
          await storeDraftPlacePhotos(tx, proposal, photos)
        return proposal
      }, submittedText)
      return readMine(proposalId, user)
    },
    async listMaterialProposals(input, user) {
      enabled(options.materialProposalsEnabled)
      const raw = record(input)
      const review = oneOf(raw.scope, ['mine', 'pending']) === 'pending'
      const current = await freshUser(db, user)
      if (review)
        admin(current)
      const paging = pageInput(raw)
      const rows = await db.list(collection, review ? { status: 'pending' } : { submitterUserId: user.publicUserId }, { ...paging, limit: paging.limit + 1 })
      const result = page(rows, paging.limit, row => row)
      if (review)
        result.items = await reviewableProposals(db, result.items)
      const latest = await freshUser(db, user)
      if (review)
        admin(latest)
      return { ...result, items: result.items.map(dto) }
    },
    async getMaterialProposalReviewBadge(input, user) {
      enabled(options.materialProposalsEnabled)
      record(input)
      admin(await freshUser(db, user))
      const hasPending = await hasPendingProposal(db)
      admin(await freshUser(db, user))
      return { hasPending }
    },
    async withdrawMaterialProposal(input, user) {
      enabled(options.materialProposalsEnabled)
      const raw = record(input)
      const intent = { proposalId: id(raw.proposalId), expectedRevision: version(raw.expectedRevision) }
      const proposalId = await mutate(user, 'withdraw', raw, intent, async (tx) => {
        const proposal = await pendingProposal(tx, intent, user.publicUserId)
        await deleteDraftPlacePhotos(tx, proposal)
        return clean({ ...proposal, placePhotoCount: undefined, status: 'withdrawn', revision: proposal.revision + 1, updatedAt: now() })
      })
      return readMine(proposalId, user)
    },
    async returnMaterialProposal(input, user) {
      enabled(options.materialProposalsEnabled)
      const raw = record(input)
      const intent = { proposalId: id(raw.proposalId), expectedRevision: version(raw.expectedRevision), reason: text(raw.reason, 300) }
      const proposalId = await mutate(user, 'return', raw, intent, async (tx) => {
        const proposal = await pendingProposal(tx, intent)
        const submitter = await activeSubmitter(tx, proposal)
        if (!submitter)
          fail('NOT_FOUND', '这条推荐资料不存在或不可见。')
        await writeRecipientAccount(tx, submitter)
        await deleteDraftPlacePhotos(tx, proposal)
        return clean({ ...proposal, placePhotoCount: undefined, status: 'returned', reason: intent.reason, reviewerUserId: user.publicUserId, revision: proposal.revision + 1, updatedAt: now() })
      }, intent.reason)
      return readMine(proposalId, user, true)
    },
  }
}

module.exports = { collectProposal, createMaterialProposalActions, isProposalSourceUrl, materialProposalCollection: collection, materialProposalKinds, proposalPublicationIntent, readMaterialProposalPlacePhotos }
