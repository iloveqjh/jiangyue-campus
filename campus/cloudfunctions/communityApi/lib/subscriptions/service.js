const { randomUUID } = require('node:crypto')
const { hash } = require('../validation')
const { emptyRegistry, validId, validScope } = require('./registry')

const intents = 'subscription_intents'
const outbox = 'subscription_outbox'
const hour = 60 * 60 * 1000
const intentTtl = 24 * hour
const challengeTtl = 5 * 60 * 1000
const outcomes = new Set(['accept', 'reject', 'ban', 'disabled', 'error'])

function validAccount(account) {
  const { recipientUserId, accountGeneration } = account ?? {}
  return validId(recipientUserId) && (validId(accountGeneration) || (Number.isSafeInteger(accountGeneration) && accountGeneration >= 0))
}

function scopeOf({ eventKind, postId }) {
  return { eventKind, postId }
}

function intentSlot(account, scope) {
  return hash('subscription-scope', account.recipientUserId, account.accountGeneration, scope.eventKind, scope.postId)
}

function validInput(input, keys) {
  return validScope(input) && Object.keys(input).length === keys.length && keys.every(key => Object.hasOwn(input, key))
}

function canSupersedeTask(previous, event, intent, binding, now) {
  return previous?.status === 'queued' && previous.attempts === 0 && previous.attemptId == null
    && previous.firstClaimedAt === undefined && (previous.preflightFailures ?? 0) === 0 && previous.reason == null
    && previous._id === intent.outboxId && previous.intentSlot === intent._id && previous.templateBinding === binding
    && ['eventKind', 'postId', 'recipientUserId', 'accountGeneration', 'taskRole'].every(key => previous[key] === event[key])
    && Number.isSafeInteger(previous.taskRevision) && previous.taskRevision >= 0 && event.taskRevision > previous.taskRevision
    && Number.isSafeInteger(previous.occurredAt) && previous.occurredAt > intent.acceptedAt && event.occurredAt >= previous.occurredAt
    && Number.isSafeInteger(previous.expiresAt) && previous.expiresAt > now && Number.isSafeInteger(previous.nextAttemptAt)
}

async function releaseIntent(tx, row, now) {
  const intent = await tx.get(intents, row.intentSlot)
  if (intent?.status === 'reserved' && intent.outboxId === row._id)
    await tx.set(intents, intent._id, { ...intent, status: 'closed', outboxId: null, updatedAt: now })
}

function createSubscriptionService({ db, getRegistry = () => emptyRegistry, canSubscribe = () => false, canRevoke = () => true, clock = Date.now }) {
  async function templateForActor(tx, actor, scope) {
    const permission = await canSubscribe(tx, actor, scope)
    if (permission !== true && typeof permission !== 'string')
      return null
    return getRegistry().templateFor(scope.eventKind, permission === true ? undefined : permission)
  }

  async function prepare(actor, input) {
    const unavailable = { status: 'unavailable' }
    if (!validAccount(actor) || !validInput(input, ['eventKind', 'postId']) || !getRegistry().hasTemplateFor(input.eventKind))
      return unavailable
    const scope = scopeOf(input)
    const slot = intentSlot(actor, scope)
    const nonce = randomUUID()
    return db.transaction(async (tx) => {
      const template = await templateForActor(tx, actor, scope)
      if (!template)
        return unavailable
      const prior = await tx.get(intents, slot)
      const now = clock()
      if (prior?.status === 'challenge' && prior.templateBinding === template.binding && prior.expiresAt > now && validId(prior.nonce))
        return { status: 'available', challenge: { ...scope, templateId: template.templateId, nonce: prior.nonce, expiresAt: prior.expiresAt } }
      if (prior && (['suppressed', 'revoked', 'reserved'].includes(prior.status)
        || (prior.status === 'cooldown' && prior.expiresAt > now)
        || (prior.templateBinding === template.binding && prior.expiresAt > now && ['challenge', 'ready'].includes(prior.status)))) {
        return unavailable
      }
      const expiresAt = now + challengeTtl
      await tx.set(intents, slot, {
        _id: slot,
        intentId: hash('subscription-intent', slot, template.binding, nonce),
        nonce,
        recipientUserId: actor.recipientUserId,
        accountGeneration: actor.accountGeneration,
        ...scope,
        templateBinding: template.binding,
        status: 'challenge',
        expiresAt,
        updatedAt: now,
      })
      return { status: 'available', challenge: { ...scope, templateId: template.templateId, nonce, expiresAt } }
    })
  }

  async function record(actor, input) {
    const unavailable = { status: 'unavailable' }
    if (!validAccount(actor) || !validInput(input, ['eventKind', 'postId', 'nonce', 'outcome'])
      || !validId(input.nonce) || !outcomes.has(input.outcome) || !getRegistry().hasTemplateFor(input.eventKind)) {
      return unavailable
    }
    const scope = scopeOf(input)
    const slot = intentSlot(actor, scope)
    return db.transaction(async (tx) => {
      const template = await templateForActor(tx, actor, scope)
      if (!template)
        return unavailable
      const prior = await tx.get(intents, slot)
      const intentId = hash('subscription-intent', slot, template.binding, input.nonce)
      if (!prior || prior.status === 'revoked' || prior.intentId !== intentId || prior.templateBinding !== template.binding)
        return unavailable
      if (prior.outcome === input.outcome)
        return { status: 'recorded', outcome: prior.outcome }
      const now = clock()
      if (prior.status !== 'challenge' || prior.expiresAt <= now)
        return unavailable

      const accepted = input.outcome === 'accept'
      await tx.set(intents, slot, {
        ...prior,
        nonce: null,
        outcome: input.outcome,
        status: accepted ? 'ready' : input.outcome === 'error' ? 'cooldown' : 'suppressed',
        acceptedAt: accepted ? now : null,
        expiresAt: accepted ? now + intentTtl : input.outcome === 'error' ? now + 60_000 : now,
        updatedAt: now,
      })
      return { status: 'recorded', outcome: input.outcome }
    })
  }

  async function revoke(actor, input) {
    if (!validAccount(actor) || !validInput(input, ['eventKind', 'postId']))
      return { status: 'unavailable' }
    const scope = scopeOf(input)
    const slot = intentSlot(actor, scope)
    return db.transaction(async (tx) => {
      if (await canRevoke(tx, actor) !== true)
        return { status: 'unavailable' }
      const prior = await tx.get(intents, slot)
      if (prior && prior.status !== 'revoked') {
        const now = clock()
        const row = prior.outboxId && await tx.get(outbox, prior.outboxId)
        if (row?.status === 'queued')
          await tx.set(outbox, row._id, { ...row, status: 'cancelled', reason: 'revoked', nextAttemptAt: null, updatedAt: now })
        await tx.set(intents, slot, {
          _id: slot,
          ...scope,
          recipientUserId: actor.recipientUserId,
          accountGeneration: actor.accountGeneration,
          status: 'revoked',
          updatedAt: now,
        })
      }
      return { status: 'revoked' }
    })
  }

  async function getStatus(actor, input) {
    if (!validAccount(actor) || !validInput(input, ['eventKind', 'postId']))
      return { status: 'unavailable' }
    return db.transaction(async (tx) => {
      if (await canRevoke(tx, actor) !== true)
        return { status: 'unavailable' }
      const prior = await tx.get(intents, intentSlot(actor, input))
      return { status: 'available', canRevoke: !!prior && ['ready', 'reserved'].includes(prior.status) }
    })
  }

  // Internal only. Called with the existing business/notification transaction.
  async function enqueue(tx, input) {
    if (!input || !validAccount(input) || !validScope(input) || !validId(input.eventId))
      return false
    const template = getRegistry().templateFor(input.eventKind, input.taskRole)
    const now = clock()
    if (!template || !Number.isSafeInteger(input.occurredAt) || input.occurredAt <= now - intentTtl || input.occurredAt > now)
      return false
    const { eventId, eventKind, recipientUserId, postId, accountGeneration, occurredAt } = input
    const id = hash('subscription-outbox', eventId, recipientUserId, template.binding)
    const slot = intentSlot(input, input)
    const intent = await tx.get(intents, slot)
    if (!intent || intent.templateBinding !== template.binding || intent.expiresAt <= now
      || occurredAt <= intent.acceptedAt || await tx.get(outbox, id)) {
      return false
    }
    const { taskRevision } = input
    if (template.taskRole && (!Number.isSafeInteger(taskRevision) || taskRevision < 0))
      return false
    let previous
    if (intent.status === 'reserved' && template.taskRole && validId(intent.outboxId)) {
      previous = await tx.get(outbox, intent.outboxId)
      if (!canSupersedeTask(previous, input, intent, template.binding, now))
        return false
    }
    else if (intent.status !== 'ready') {
      return false
    }
    const nextAttemptAt = Math.max(now, previous?.nextAttemptAt ?? now)
    const expiresAt = Math.min(occurredAt + intentTtl, intent.expiresAt, previous?.expiresAt ?? intent.expiresAt)
    if (nextAttemptAt >= expiresAt)
      return false
    if (previous) {
      // Retain the old event ID as a tombstone. The same intent now reserves
      // only the newer event, even if the old business operation is retried.
      await tx.set(outbox, previous._id, { ...previous, status: 'cancelled', reason: 'superseded', nextAttemptAt: null, updatedAt: now })
    }
    await tx.set(outbox, id, {
      _id: id,
      eventId,
      eventKind,
      recipientUserId,
      postId,
      accountGeneration,
      occurredAt,
      intentSlot: slot,
      templateBinding: template.binding,
      ...(template.taskRole && { taskRole: template.taskRole, taskRevision }),
      status: 'queued',
      attempts: 0,
      nextAttemptAt,
      expiresAt,
      updatedAt: now,
    })
    await tx.set(intents, slot, { ...intent, status: 'reserved', outboxId: id, updatedAt: now })
    return true
  }

  return { prepare, record, revoke, getStatus, enqueue }
}

module.exports = { createSubscriptionService, hour, intents, outbox, releaseIntent }
