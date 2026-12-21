const { randomUUID } = require('node:crypto')
const { hash } = require('../validation')
const { buildMessage, emptyRegistry, validId } = require('./registry')
const { hour, intents, outbox, releaseIntent } = require('./service')

const quotas = 'subscription_quotas'
const minute = 60 * 1000
const maxAttempts = 3
const terminalReasons = new Set(['no-quota', 'refused', 'disabled', 'template', 'permission'])

async function checkQuota(tx, template, row, now) {
  const dimensions = [
    ['app', template.appid, 20, minute],
    ['user', row.recipientUserId, 2, hour],
    ['template', template.templateId, 10, minute],
    ['post', row.postId, 3, hour],
  ]
  const writes = []
  let availableAt = now
  for (const [dimension, value, limit, window] of dimensions) {
    const id = hash('subscription-quota', template.appid, dimension, value)
    const prior = await tx.get(quotas, id)
    const recent = (prior?.attemptsAt ?? []).filter(time => time > now - window).sort((a, b) => a - b)
    if (recent.length >= limit)
      availableAt = Math.max(availableAt, recent[recent.length - limit] + window)
    else
      writes.push({ _id: id, ...(dimension === 'user' && { ownerUserId: row.recipientUserId }), attemptsAt: [...recent, now], expiresAt: Math.max(now, ...recent) + window })
  }
  return { availableAt, writes }
}

async function close(tx, row, now, status, reason, responseCode = null) {
  await tx.set(outbox, row._id, {
    ...row,
    status,
    reason,
    responseCode,
    attemptId: null,
    nextAttemptAt: null,
    updatedAt: now,
  })
  await releaseIntent(tx, row, now)
  return status
}

function classify(result) {
  const code = Number.isSafeInteger(result?.code) && Math.abs(result.code) <= 10_000_000 ? result.code : null
  if (result?.kind === 'accepted' && code === 0)
    return { status: 'accepted', reason: 'provider-accepted', code }
  if (result?.kind === 'not-sent' && code !== null && code !== 0) {
    if (result.reason === 'transient')
      return { status: 'retry', reason: 'transient', code }
    if (terminalReasons.has(result.reason))
      return { status: 'failed', reason: result.reason, code }
  }
  return { status: 'uncertain', reason: 'ambiguous', code: null }
}

async function sendWithDeadline(send, message, timeoutMs) {
  const controller = new AbortController()
  let timer
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        resolve({ status: 'uncertain', reason: 'timeout' })
        controller.abort()
      }, timeoutMs)
    })
    return await Promise.race([timeout, Promise.resolve(send(message, controller.signal)).then(classify)])
  }
  catch {
    return { status: 'uncertain', reason: 'transport' }
  }
  finally {
    clearTimeout(timer)
  }
}

function createSubscriptionWorker({
  db,
  listDue,
  resolveRecipient,
  send,
  getRegistry = () => emptyRegistry,
  isDispatchEnabled = () => false,
  clock = Date.now,
  sendTimeoutMs = 5_000,
  leaseMs = 30_000,
}) {
  if (!Number.isSafeInteger(sendTimeoutMs) || sendTimeoutMs < 1 || !Number.isSafeInteger(leaseMs) || leaseMs <= sendTimeoutMs)
    throw new Error('Invalid subscription worker deadlines')
  const enabled = () => isDispatchEnabled() === true && ['post_comment', 'task_update'].some(kind => getRegistry().hasTemplateFor(kind))

  async function reap(id) {
    return db.transaction(async (tx) => {
      const row = await tx.get(outbox, id)
      const now = clock()
      if (row?.status === 'dispatching' && row.nextAttemptAt <= now)
        return close(tx, row, now, 'uncertain', 'lease-expired')
      return null
    })
  }

  async function claim(id) {
    const attemptId = randomUUID()
    return db.transaction(async (tx) => {
      if (!enabled())
        return null
      const row = await tx.get(outbox, id)
      if (row?.status !== 'queued' || row.nextAttemptAt > clock())
        return null
      const template = getRegistry().templateFor(row.eventKind, row.taskRole)
      const intent = await tx.get(intents, row.intentSlot)
      const now = clock()
      if (!template || template.binding !== row.templateBinding || template.taskRole !== row.taskRole)
        return close(tx, row, now, 'cancelled', 'template-changed')
      if (row.expiresAt <= now)
        return close(tx, row, now, 'cancelled', 'expired')
      if (intent?.status !== 'reserved' || intent.outboxId !== id || intent.templateBinding !== row.templateBinding)
        return close(tx, row, now, 'cancelled', 'revoked')

      // Reads and conflict fences use this transaction. The port must use the
      // same account/content/participation authority as the interactive path.
      const { eventId, eventKind, recipientUserId, postId, accountGeneration, occurredAt } = row
      const event = { eventId, eventKind, recipientUserId, postId, accountGeneration, occurredAt, taskRole: row.taskRole }
      const recipient = await resolveRecipient(tx, event)
      if (!recipient || (row.taskRole !== undefined && recipient.taskRole !== row.taskRole)
        || (row.taskRevision !== undefined && recipient.taskRevision !== row.taskRevision)) {
        return close(tx, row, clock(), 'cancelled', 'ineligible')
      }
      const message = buildMessage(template, event, recipient)
      if (!message)
        return close(tx, row, clock(), 'failed', 'template')

      const claimedAt = clock()
      if (row.expiresAt <= claimedAt)
        return close(tx, row, claimedAt, 'cancelled', 'expired')
      const quota = await checkQuota(tx, template, row, claimedAt)
      if (quota.availableAt > claimedAt) {
        if (quota.availableAt >= row.expiresAt)
          return close(tx, row, claimedAt, 'cancelled', 'expired')
        await tx.set(outbox, id, { ...row, nextAttemptAt: quota.availableAt, updatedAt: claimedAt })
        return 'deferred'
      }
      for (const counter of quota.writes)
        await tx.set(quotas, counter._id, counter)

      const leaseUntil = claimedAt + leaseMs
      await tx.set(outbox, id, {
        ...row,
        status: 'dispatching',
        attemptId,
        attempts: row.attempts + 1,
        ...(row.taskRole && { firstClaimedAt: row.firstClaimedAt ?? claimedAt }),
        nextAttemptAt: leaseUntil,
        updatedAt: claimedAt,
      })
      return { attemptId, leaseUntil, message, eventKind, taskRole: row.taskRole, templateBinding: template.binding, expiresAt: row.expiresAt }
    })
  }

  async function finish(id, attemptId, result) {
    return db.transaction(async (tx) => {
      const row = await tx.get(outbox, id)
      if (row?.status !== 'dispatching' || row.attemptId !== attemptId)
        return null
      const now = clock()
      if (row.nextAttemptAt <= now)
        return close(tx, row, now, 'uncertain', 'lease-expired')
      if (result.status !== 'retry' && result.status !== 'paused')
        return close(tx, row, now, result.status, result.reason, result.code)

      const intent = await tx.get(intents, row.intentSlot)
      if (intent?.status !== 'reserved' || intent.outboxId !== id || intent.templateBinding !== row.templateBinding)
        return close(tx, row, now, 'cancelled', 'revoked', result.code)
      if (result.status === 'paused') {
        await tx.set(outbox, id, { ...row, status: 'queued', attemptId: null, attempts: row.attempts - 1, nextAttemptAt: now, updatedAt: now })
        return 'deferred'
      }
      const nextAttemptAt = now + minute * 2 ** (row.attempts - 1)
      if (row.attempts >= maxAttempts || nextAttemptAt >= row.expiresAt)
        return close(tx, row, now, 'failed', 'retry-exhausted', result.code)
      await tx.set(outbox, id, {
        ...row,
        status: 'queued',
        reason: result.reason,
        responseCode: result.code,
        attemptId: null,
        nextAttemptAt,
        updatedAt: now,
      })
      return 'deferred'
    })
  }

  async function drain({ limit = 3 } = {}) {
    const counts = {}
    const count = (status) => {
      if (status)
        counts[status] = (counts[status] ?? 0) + 1
    }
    async function isolateFailure(id) {
      count('error')
      try {
        await db.transaction(async (tx) => {
          const row = await tx.get(outbox, id)
          // A commit/response may be ambiguous. Never put dispatching back in
          // queued here: lease recovery must classify it as uncertain.
          if (row?.status !== 'queued')
            return
          const now = clock()
          const failures = (row.preflightFailures ?? 0) + 1
          if (failures >= maxAttempts || now + minute >= row.expiresAt) {
            await close(tx, row, now, 'failed', 'preflight-unavailable')
            return
          }
          await tx.set(outbox, id, { ...row, preflightFailures: failures, reason: 'preflight-unavailable', nextAttemptAt: now + minute * 2 ** (failures - 1), updatedAt: now })
        })
      }
      catch {
        // Storage outage: leave authority unchanged and continue the bounded
        // batch. Counts are safe for monitoring, provider payloads are omitted.
      }
    }
    if (!enabled())
      return counts
    const batch = Number.isInteger(limit) ? Math.min(5, Math.max(1, limit)) : 3
    const expired = await listDue('dispatching', clock(), batch)
    for (const id of expired.slice(0, batch)) {
      if (validId(id)) {
        try {
          count(await reap(id))
        }
        catch { await isolateFailure(id) }
      }
    }
    if (!enabled())
      return counts
    const ready = await listDue('queued', clock(), batch)
    for (const id of ready.slice(0, batch)) {
      if (!enabled())
        break
      if (!validId(id))
        continue
      try {
        const claimed = await claim(id)
        if (!claimed || typeof claimed === 'string') {
          count(claimed)
          continue
        }

        const now = clock()
        let result
        if (now >= claimed.leaseUntil)
          result = { status: 'uncertain', reason: 'lease-expired' }
        else if (now >= claimed.expiresAt)
          result = { status: 'cancelled', reason: 'expired' }
        else if (!enabled() || getRegistry().templateFor(claimed.eventKind, claimed.taskRole)?.binding !== claimed.templateBinding)
          result = { status: 'paused' }
        else
          result = await sendWithDeadline(send, claimed.message, Math.min(sendTimeoutMs, claimed.leaseUntil - now))
        count(await finish(id, claimed.attemptId, result))
      }
      catch { await isolateFailure(id) }
    }
    return counts
  }

  return { drain }
}

// Keep existing point reads and conflict handling. Only this queue query
// needs an SDK adapter specific to the new index.
function createDueQuery(rawDb) {
  return async (status, now, limit) => {
    const result = await rawDb.collection(outbox)
      .where({ status, nextAttemptAt: rawDb.command.lte(now) })
      .orderBy('nextAttemptAt', 'asc')
      .orderBy('_id', 'asc')
      .limit(limit)
      .get()
    if (!Array.isArray(result?.data) || result.data.some(row => !validId(row?._id)))
      throw new Error('Invalid subscription outbox query response')
    return result.data.map(row => row._id)
  }
}

module.exports = { createDueQuery, createSubscriptionWorker }
