const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { admin, findUserAccount, freshUser, writeRecipientAccount, writeUser } = require('./auth')
const { publicUser } = require('./dto')
const { assertPublishableText } = require('./moderation')
const { rateLimit } = require('./rate-limit')
const { clean, fail, hash, id, oneOf, page, pageInput, record, requestId, text } = require('./validation')

const collection = 'productFeedback'
const statuses = ['pending', 'processing', 'replied', 'closed']
// Leave the claim recoverable after a crash, beyond the 30-second cloud invocation timeout.
const moderationLeaseMs = 60_000
const moderationReceiptPollMs = [50, 100, 200, 400, 800, 1000, 1000, 1500, 1500]

function moderationBusy() {
  fail('MODERATION_UNAVAILABLE', '反馈正在处理或审核暂不可用，请稍后重试。')
}

function images(raw) {
  const ids = raw === undefined ? [] : raw
  if (!Array.isArray(ids) || ids.length > 3 || new Set(ids).size !== ids.length
    || !ids.every(key => typeof key === 'string' && /^[\w-]{1,128}$/.test(key))) {
    fail('INVALID_INPUT', '一条反馈最多附三张不同的截图。')
  }
  return ids
}

function reference(raw) {
  if (!Number.isSafeInteger(raw.expectedRevision) || raw.expectedRevision < 1)
    fail('INVALID_INPUT', '请重新读取反馈版本。')
  return { feedbackId: id(raw.feedbackId), expectedRevision: raw.expectedRevision }
}

function summary(row, actor) {
  return clean({
    id: row._id,
    category: row.category,
    status: row.status,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    assigneeUserId: row.assigneeUserId,
    assignedToMe: actor.role === 'admin' && row.assigneeUserId === actor.publicUserId,
    contactMasked: row.contact ? '***' : '',
  })
}

function detail(row, actor) {
  const { content, contact, sourcePage, appVersion, mediaAssetIds } = row
  const entries = row.entries.map(({ author, content, status, createdAt, mediaAssetIds }) => ({ author, content, status, createdAt, mediaAssetIds }))
  return { ...summary(row, actor), content, contact, sourcePage, appVersion, mediaAssetIds, entries }
}

function createProductFeedbackActions(db, options = {}) {
  const clock = options.now || Date.now
  const pendingWrites = new Map()

  async function authorizedRow(reader, key, actor, action, fenceOwner = false) {
    if (action === 'assign' || action === 'update')
      admin(actor)
    const row = await reader.get(collection, key)
    if (!row)
      fail('NOT_FOUND', '反馈不存在或已删除。')
    const owner = row.ownerUserId === actor.publicUserId
    const assigned = actor.role === 'admin' && row.assigneeUserId === actor.publicUserId
    if ((action === 'append' && !owner) || (action === 'update' && !assigned) || (action === 'get' && !owner && !assigned))
      fail('FORBIDDEN', '无权读取或处理此反馈。')
    if (!owner) {
      const account = { _id: row.ownerAccountKey, publicUserId: row.ownerUserId }
      if (fenceOwner) {
        await writeRecipientAccount(reader, account)
      }
      else {
        const stored = await reader.get('users', account._id)
        if (!stored || stored.deletion || stored.publicUserId !== account.publicUserId)
          fail('NOT_FOUND', '反馈不存在或已删除。')
      }
    }
    return row
  }

  async function currentResult(feedbackId, user, action) {
    return db.transaction(async (tx) => {
      const actor = await freshUser(tx, user)
      const row = await authorizedRow(tx, feedbackId, actor, action === 'assign' ? 'assign' : 'get')
      return action === 'assign' ? summary(row, actor) : detail(row, actor)
    })
  }

  async function bind(tx, actor, row, assets) {
    if (!assets.length)
      return
    if (typeof options.productFeedbackMedia?.attach !== 'function')
      fail('MEDIA_DISABLED', '私密截图服务暂未接通，请稍后重试。')
    await options.productFeedbackMedia.attach(tx, actor, row._id, assets)
  }

  async function mutate(action, raw, user, fields, change) {
    const kind = `product-feedback-${action}`
    const key = `req_${hash(user.publicUserId, kind, requestId(raw.clientRequestId))}`
    const feedbackId = fields.feedbackId || `pf_${hash(key).slice(0, 36)}`
    const digest = hash(fields)
    function replay(prior) {
      if (prior && prior.digest !== digest)
        fail('CONFLICT', '请求标识已用于不同内容。')
      return !!prior && !prior.moderationClaim
    }
    const caller = await freshUser(db, user)
    if (action !== 'submit')
      await authorizedRow(db, feedbackId, caller, action)

    async function claimModeration() {
      const token = randomUUID()
      return db.transaction(async (tx) => {
        const prior = await tx.get('requests', key)
        if (replay(prior))
          return undefined
        const now = clock()
        if (prior?.moderationClaim?.until > now)
          return { token: prior.moderationClaim.token, acquired: false }
        const actor = await freshUser(tx, user)
        if (action !== 'submit') {
          const row = await authorizedRow(tx, feedbackId, actor, action, true)
          if (row.revision !== fields.expectedRevision || row.status === 'closed')
            fail('CONFLICT', '反馈已更新或已办结，请重新读取。')
        }
        // Record the claim and debit one slot together before contacting the provider.
        await rateLimit(tx, actor, action === 'update' ? 'moderation-resolution' : 'moderation-feedback', now)
        await tx.set('requests', key, {
          _id: key,
          ownerUserId: actor.publicUserId,
          kind,
          digest,
          // Privacy cleanup treats feedbackId as a link to an existing ticket.
          ...(action !== 'submit' && { feedbackId }),
          createdAt: now,
          moderationClaim: { token, until: clock() + moderationLeaseMs },
        })
        return { token, acquired: true }
      })
    }

    async function waitForModeration(token) {
      for (const interval of moderationReceiptPollMs) {
        await delay(interval)
        const prior = await db.get('requests', key)
        if (replay(prior))
          return
        if (prior?.moderationClaim?.token !== token || prior.moderationClaim.until <= clock())
          break
      }
      moderationBusy()
    }

    async function persist(token) {
      // Public identity lookup requires a query. Recheck and fence that same account in the write transaction.
      const assignee = action === 'assign' && fields.assigneeUserId !== user.publicUserId
        ? await findUserAccount(db, fields.assigneeUserId)
        : undefined
      await db.transaction(async (tx) => {
        const actor = await writeUser(tx, user)
        const row = action === 'submit' ? { _id: feedbackId } : await authorizedRow(tx, feedbackId, actor, action, true)
        const prior = await tx.get('requests', key)
        if (replay(prior))
          return
        if (token && (prior?.moderationClaim?.token !== token || prior.moderationClaim.until <= clock()))
          moderationBusy()
        if (action !== 'submit' && (row.revision !== fields.expectedRevision || row.status === 'closed'))
          fail('CONFLICT', '反馈已更新或已办结，请重新读取。')
        const now = clock()
        await change(tx, actor, row, now, assignee)
        row.updatedAt = now
        row.revision = (row.revision || 0) + 1
        await tx.set(collection, feedbackId, row)
        await tx.set('requests', key, { _id: key, ownerUserId: actor.publicUserId, kind, digest, feedbackId, createdAt: now })
        if (action === 'update') {
          const noticeId = `pf_notice_${hash(key).slice(0, 36)}`
          const preview = fields.content ? '你的意见反馈有新回复。' : '你的意见反馈有状态更新。'
          await tx.set('notifications', noticeId, {
            _id: noticeId,
            recipientUserId: row.ownerUserId,
            actor: publicUser(actor),
            type: 'system',
            feedbackId,
            preview,
            readAt: null,
            deleted: false,
            createdAt: now,
          })
        }
      })
    }

    async function commit(receipt) {
      if (replay(await receipt))
        return
      if (!fields.content)
        return persist()
      const claim = await claimModeration()
      if (!claim)
        return
      if (!claim.acquired)
        return waitForModeration(claim.token)
      try {
        await assertPublishableText(options.moderation, { kind: 'comment', content: fields.content, openid: user.openid }, { budgetMs: options.moderationBudgetMs })
        await persist(claim.token)
      }
      catch (error) {
        // A failed or ambiguous commit must not remove a completed receipt or a successor's claim.
        try {
          await db.transaction(async (tx) => {
            const prior = await tx.get('requests', key)
            if (prior?.moderationClaim?.token === claim.token)
              await tx.remove('requests', key)
          })
        }
        catch { /* The lease still bounds recovery if the database is unavailable. */ }
        throw error
      }
    }
    // Coalesce only the write. Every caller gets a freshly authorized projection.
    const pending = pendingWrites.get(key)
    if (pending) {
      // A committed receipt takes precedence even if a mismatched retry arrived first.
      if (!replay(await pending.receipt)) {
        replay(pending)
        await pending.completion
      }
    }
    else {
      const receipt = db.get('requests', key)
      const completion = commit(receipt)
      pendingWrites.set(key, { digest, receipt, completion })
      try {
        await completion
      }
      finally {
        pendingWrites.delete(key)
      }
    }
    return currentResult(feedbackId, user, action)
  }

  async function list(input, user, managed) {
    const raw = record(input)
    const paging = pageInput(raw)
    const actor = await freshUser(db, user)
    if (managed)
      admin(actor)
    const filter = managed ? {} : { ownerUserId: actor.publicUserId }
    if (managed && raw.status !== undefined)
      filter.status = oneOf(raw.status, statuses)
    const rows = await db.list(collection, filter, { ...paging, limit: paging.limit + 1 })
    const current = await freshUser(db, user)
    if (managed)
      admin(current)
    return page(rows, paging.limit, row => summary(row, current))
  }

  return {
    async submitProductFeedback(input, user) {
      const raw = record(input)
      const sourcePage = text(raw.sourcePage, 140)
      const appVersion = text(raw.appVersion, 60)
      if (!/^\/?pages\/[\w-]+(?:\/[\w-]+)*$/.test(sourcePage) || !/^[\w.+:-]+$/.test(appVersion))
        fail('INVALID_INPUT', '仅可附上页面路径和版本号。')
      const fields = {
        category: oneOf(raw.category, ['suggestion', 'bug', 'other']),
        content: text(raw.content, 500),
        contact: text(raw.contact, 120, true),
        sourcePage,
        appVersion,
        mediaAssetIds: images(raw.mediaAssetIds),
      }
      return mutate('submit', raw, user, fields, async (tx, actor, row, now) => {
        Object.assign(row, fields, { ownerUserId: actor.publicUserId, ownerAccountKey: actor._id, status: 'pending', entries: [], createdAt: now })
        await bind(tx, actor, row, fields.mediaAssetIds)
      })
    },
    listMyProductFeedback: (input, user) => list(input, user, false),
    listProductFeedbackQueue: (input, user) => list(input, user, true),
    async listProductFeedbackMaintainers(input, user) {
      admin(await freshUser(db, user))
      const paging = pageInput(record(input))
      if (paging.cursor) {
        // A deleting account is hidden from the choices but can still be the page boundary.
        const [previous] = await db.list('users', { publicUserId: paging.cursor.id }, { limit: 1 })
        if (!previous)
          fail('CONFLICT', '维护人员名单已变动，请重新读取。')
        paging.cursor = { id: previous._id, time: previous.createdAt }
      }
      const rows = await db.list('users', { role: 'admin' }, { ...paging, limit: paging.limit + 1 })
      admin(await freshUser(db, user))
      // page() derives the exposed cursor from _id. Keep internal account keys private.
      const result = page(rows.map(row => ({ ...row, _id: row.publicUserId })), paging.limit, row => row)
      result.items = result.items.filter(row => !row.deletion).map(row => ({ id: row.publicUserId, name: row.displayName }))
      return result
    },
    getProductFeedback: (input, user) => currentResult(id(record(input).feedbackId), user, 'get'),
    async assignProductFeedback(input, user) {
      const raw = record(input)
      const fields = { ...reference(raw), assigneeUserId: raw.assigneeUserId === undefined ? user.publicUserId : id(raw.assigneeUserId) }
      return mutate('assign', raw, user, fields, async (tx, actor, row, now, assignee) => {
        if (row.assigneeUserId && row.assigneeUserId !== actor.publicUserId) {
          const previous = await tx.get('users', row.assigneeAccountKey)
          if (previous?.publicUserId === row.assigneeUserId) {
            if (previous.role === 'admin' && !previous.deletion)
              fail('FORBIDDEN', '仅当前负责人可以转派这条反馈。')
            // Fence role reinstatement against reassignment of an orphaned ticket.
            await tx.set('users', previous._id, previous)
          }
        }
        const assigned = assignee ? await writeRecipientAccount(tx, assignee) : actor
        admin(assigned)
        if (row.assigneeUserId === assigned.publicUserId)
          fail('CONFLICT', '这条反馈已经分配给该维护者。')
        row.assigneeUserId = assigned.publicUserId
        row.assigneeAccountKey = assigned._id
        if (row.status === 'pending')
          row.status = 'processing'
      })
    },
    async updateProductFeedback(input, user) {
      const raw = record(input)
      const status = oneOf(raw.status, ['processing', 'replied', 'closed'])
      const fields = { ...reference(raw), status, content: text(raw.content, 500, status !== 'replied') }
      return mutate('update', raw, user, fields, async (_tx, actor, row, now) => {
        if (!fields.content && row.status === status)
          fail('INVALID_INPUT', '请填写回复或选择新的状态。')
        row.status = status
        row.entries.push({ author: 'maintainer', authorUserId: actor.publicUserId, content: fields.content, status, createdAt: now, mediaAssetIds: [] })
      })
    },
    async appendProductFeedback(input, user) {
      const raw = record(input)
      const fields = { ...reference(raw), content: text(raw.content, 500), mediaAssetIds: images(raw.mediaAssetIds) }
      return mutate('append', raw, user, fields, async (tx, actor, row, now) => {
        images([...row.mediaAssetIds, ...row.entries.flatMap(entry => entry.mediaAssetIds), ...fields.mediaAssetIds])
        await bind(tx, actor, row, fields.mediaAssetIds)
        if (row.status === 'replied')
          row.status = 'processing'
        row.entries.push({ author: 'student', authorUserId: actor.publicUserId, content: fields.content, status: row.status, createdAt: now, mediaAssetIds: fields.mediaAssetIds })
      })
    },
  }
}

module.exports = { createProductFeedbackActions }
