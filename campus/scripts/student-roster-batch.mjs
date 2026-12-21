import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizedStudentNumber } from '../cloudfunctions/communityApi/lib/campus-account.js'
import { accounts, createStudentProvisioning, identifier, isEligible, issuedInitialPasswordProof, keysFor, links, nameValue } from '../cloudfunctions/communityApi/lib/student-records.js'

const oneDay = 86400000
const maxRows = 30000
const maxRosterBytes = 16 * 1024 * 1024
const maxIssuance = 16
const rosterCollection = 'pilot_roster'
const deliveryCollection = 'pilot_initial_deliveries'

export function rejectPilot(code, row) {
  throw Object.assign(new Error(code), { code, row })
}

function hasFields(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field))
}

function parseTimestamp(value) {
  const time = Date.parse(value)
  if (typeof value !== 'string' || !Number.isSafeInteger(time) || new Date(time).toISOString() !== value)
    rejectPilot('INVALID_INPUT')
  return time
}

function rosterRows(value, termId) {
  if (!hasFields(value, ['schemaVersion', 'termId', 'students']) || value.schemaVersion !== 1 || value.termId !== termId
    || !Array.isArray(value.students) || !value.students.length || value.students.length > maxRows) {
    rejectPilot('INVALID_INPUT')
  }
  const numbers = new Set()
  const refs = new Set()
  return value.students.map((row, index) => {
    let normalized
    try {
      if (!hasFields(row, ['studentRef', 'studentNumber', 'name', 'qualification', 'status', 'eligibleFrom', 'eligibleUntil'])
        || !['pilot', 'enrolled'].includes(row.qualification) || !['active', 'inactive'].includes(row.status)) {
        rejectPilot('INVALID_INPUT')
      }
      const eligibleFrom = parseTimestamp(row.eligibleFrom)
      const eligibleUntil = parseTimestamp(row.eligibleUntil)
      if (eligibleFrom < 0 || eligibleFrom >= eligibleUntil)
        rejectPilot('INVALID_INPUT')
      normalized = {
        studentRef: identifier(row.studentRef),
        studentNumber: normalizedStudentNumber(row.studentNumber),
        name: nameValue(row.name),
        qualification: row.qualification,
        disabled: row.status === 'inactive',
        eligibleFrom,
        eligibleUntil,
        termId,
      }
    }
    catch {
      rejectPilot('INVALID_INPUT', index + 1)
    }
    if (numbers.has(normalized.studentNumber) || refs.has(normalized.studentRef))
      rejectPilot('ROSTER_DUPLICATE', index + 1)
    numbers.add(normalized.studentNumber)
    refs.add(normalized.studentRef)
    return normalized
  })
}

export function rosterAccount(tx, key, studentRef) {
  const refKey = key('ref', studentRef)
  const link = tx.get(links, refKey)
  const account = link && tx.get(accounts, link.accountId)
  return account?.refKey === refKey ? account : undefined
}

export function createRosterManager({ db, config, directory, readJson, termId }) {
  const key = keysFor(config)
  const locate = (tx, ref) => {
    const account = rosterAccount(tx, key, ref)
    return account && (account.rosterFingerprint || tx.get(rosterCollection, key('ref', ref))) ? account : undefined
  }

  async function importRoster(filename, apply) {
    const { data } = await readJson(filename, maxRosterBytes)
    const rows = rosterRows(data, termId)
    return db.transaction(async (tx) => {
      const provision = createStudentProvisioning({ transaction: callback => callback(tx) }, config)
      let created = 0
      for (const [index, row] of rows.entries()) {
        const refKey = key('ref', row.studentRef)
        const verified = tx.get(rosterCollection, refKey)
        const registered = rosterAccount(tx, key, row.studentRef)
        const accountId = key('number', row.studentNumber)
        const fingerprint = key('pilot-roster-row', row)
        if (verified || registered || tx.get(accounts, accountId)) {
          if (verified?.fingerprint !== fingerprint || registered?._id !== accountId || registered.termId !== termId)
            rejectPilot('ROSTER_CONFLICT', index + 1)
          continue
        }
        if (apply) {
          try {
            await provision.provisionStudent({ ...row, deferInitial: true })
          }
          catch (error) {
            if (error?.code === 'ROSTER_CONFLICT')
              rejectPilot('ROSTER_CONFLICT', index + 1)
            throw error
          }
          tx.set(rosterCollection, refKey, { fingerprint })
        }
        created++
      }
      return { total: rows.length, created, existing: rows.length - created }
    })
  }

  function issuable(tx, ref, time) {
    const account = locate(tx, ref)
    if (!isEligible(account, time) || account.termId !== termId)
      rejectPilot('ACCESS_DENIED')
    if (account.rosterFingerprint || account.password || account.initial?.expiresAt > time)
      rejectPilot('INITIAL_ALREADY_ISSUED')
    return account
  }

  async function readOptional(filename) {
    try {
      return await readJson(filename)
    }
    catch (error) {
      if (error?.code !== 'ENOENT')
        throw error
    }
  }

  async function stageDelivery(data, filename, staged) {
    const bytes = JSON.stringify(data)
    const temporary = join(directory, `initial-writing-${randomUUID()}.tmp`)
    const file = await open(temporary, 'wx', 0o600)
    try {
      try {
        await file.writeFile(bytes, 'utf8')
        await file.sync()
      }
      finally {
        await file.close()
      }
      // Cooperating processes serialize the short, atomic file promotion.
      return await db.transaction(async () => {
        const existing = await readOptional(filename) ?? await readOptional(staged)
        if (existing)
          return existing
        await rename(temporary, join(directory, staged))
        return { data, bodyHash: createHash('sha256').update(bytes).digest('hex') }
      })
    }
    finally {
      await rm(temporary, { force: true })
    }
  }

  async function issue(deliveryId, refs) {
    identifier(deliveryId)
    if (!refs.length || refs.length > maxIssuance || new Set(refs.map(identifier)).size !== refs.length)
      rejectPilot('INVALID_INPUT')
    const filename = `initial-${deliveryId}.json`
    const staged = `pending-initial-${deliveryId}.json`
    const deliveryKey = key('initial-delivery', deliveryId)
    const summary = { count: refs.length, file: filename }
    const finalized = await readOptional(filename)
    let packet = finalized ?? await readOptional(staged)
    if (!packet) {
      const eligibility = await db.transaction((tx) => {
        if (tx.get(deliveryCollection, deliveryKey))
          rejectPilot('DELIVERY_FILE_MISSING')
        const time = Date.now()
        const roster = refs.map(ref => issuable(tx, ref, time))
        return {
          until: Math.min(time + oneDay, ...roster.map(account => account.eligibleUntil)),
          grants: roster.map(account => account.grantId),
        }
      })
      const expiresAt = new Date(eligibility.until).toISOString()
      const credentials = refs.map(studentRef => ({ studentRef, initialPassword: randomBytes(18).toString('base64url') }))
      const seal = key('initial-plan', deliveryId, eligibility.grants, expiresAt, credentials)
      packet = await stageDelivery({ expiresAt, credentials, seal }, filename, staged)
    }
    const { data, bodyHash } = packet
    if (!hasFields(data, ['expiresAt', 'credentials', 'seal']) || !Array.isArray(data.credentials) || data.credentials.length !== refs.length
      || !data.credentials.every((row, index) => hasFields(row, ['studentRef', 'initialPassword']) && row.studentRef === refs[index]
        && typeof row.initialPassword === 'string' && /^[\w-]{24}$/.test(row.initialPassword))) {
      rejectPilot('DELIVERY_CONFLICT')
    }
    const saved = await db.transaction(tx => tx.get(deliveryCollection, deliveryKey))
    if (saved && saved.bodyHash !== bodyHash)
      rejectPilot('DELIVERY_CONFLICT')
    if (!saved) {
      if (finalized)
        rejectPilot('DELIVERY_CONFLICT')
      const expiresAt = parseTimestamp(data.expiresAt)
      await db.transaction((tx) => {
        const prior = tx.get(deliveryCollection, deliveryKey)
        if (prior) {
          if (prior.bodyHash !== bodyHash)
            rejectPilot('DELIVERY_CONFLICT')
          return
        }
        const time = Date.now()
        if (expiresAt <= time || expiresAt > time + oneDay)
          rejectPilot('DELIVERY_EXPIRED')
        const roster = refs.map(ref => issuable(tx, ref, time))
        const grants = roster.map(account => account.grantId)
        if (data.seal !== key('initial-plan', deliveryId, grants, data.expiresAt, data.credentials))
          rejectPilot('DELIVERY_CONFLICT')
        if (roster.some(account => expiresAt > account.eligibleUntil))
          rejectPilot('ACCESS_DENIED')
        for (const [index, account] of roster.entries()) {
          const proof = issuedInitialPasswordProof(data.credentials[index].initialPassword, key, account._id)
          tx.set(accounts, account._id, {
            ...account,
            initial: { ...proof, expiresAt, deliveryKey },
            version: randomUUID(),
          })
        }
        tx.set(deliveryCollection, deliveryKey, { bodyHash, grants, expiresAt })
      })
    }
    return db.transaction(async (tx) => {
      const delivery = tx.get(deliveryCollection, deliveryKey)
      const finalFile = await readOptional(filename)
      if (delivery?.bodyHash !== bodyHash || (finalFile && finalFile.bodyHash !== bodyHash))
        rejectPilot('DELIVERY_CONFLICT')
      const time = Date.now()
      const active = delivery.expiresAt > time && refs.every((ref, index) => {
        const account = locate(tx, ref)
        return isEligible(account, time) && account.termId === termId && !account.password
          && account.grantId === delivery.grants[index] && account.initial?.deliveryKey === deliveryKey
          && account.initial.expiresAt === delivery.expiresAt
      })
      if (finalFile)
        return active ? summary : { ...summary, status: 'historical' }
      if (!active)
        rejectPilot('DELIVERY_INACTIVE')
      await rename(join(directory, staged), join(directory, filename))
      return summary
    })
  }

  return { importRoster, issue, locate }
}
