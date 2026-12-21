const { normalizedStudentNumber } = require('./campus-account')
const { accounts, createStudentProvisioning, identifier, keysFor, links, nameValue, normalizeBirthDate, normalizeCandidateNumber } = require('./student-records')

const maxOnlineRosterBytes = 16 * 1024 * 1024
const maxRows = 30000
const preflightWindow = 8
const rowFields = ['studentRef', 'studentNumber', 'name', 'status', 'eligibleFrom', 'eligibleUntil', 'birthDate', 'candidateNumber']

function rejectRoster(code, row, committedRows) {
  const error = Object.assign(new Error(code), { code, row })
  if (committedRows !== undefined)
    error.committedRows = committedRows
  throw error
}

function hasFields(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field))
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-/.test(value))
    rejectRoster('INVALID_INPUT')
  const time = Date.parse(value)
  if (!Number.isSafeInteger(time) || time < 0 || new Date(time).toISOString() !== value)
    rejectRoster('INVALID_INPUT')
  return time
}

function onlineRosterRows(value, termId, asOf) {
  if (!hasFields(value, ['schemaVersion', 'termId', 'students']) || value.schemaVersion !== 1 || value.termId !== termId
    || !Array.isArray(value.students) || !value.students.length || value.students.length > maxRows) {
    rejectRoster('INVALID_INPUT')
  }
  const numbers = new Set()
  const refs = new Set()
  const candidates = new Set()
  return value.students.map((row, index) => {
    let normalized
    try {
      if (!hasFields(row, rowFields) || !['active', 'inactive'].includes(row.status))
        rejectRoster('INVALID_INPUT')
      const eligibleFrom = timestamp(row.eligibleFrom)
      const eligibleUntil = timestamp(row.eligibleUntil)
      if (eligibleFrom >= eligibleUntil)
        rejectRoster('INVALID_INPUT')
      normalized = {
        studentRef: identifier(row.studentRef),
        studentNumber: normalizedStudentNumber(row.studentNumber),
        name: nameValue(row.name),
        termId,
        eligibleFrom,
        eligibleUntil,
        disabled: row.status === 'inactive',
        qualification: 'enrolled',
        onlineVerification: {
          birthDate: normalizeBirthDate(row.birthDate, asOf),
          candidateNumber: row.candidateNumber === null ? null : normalizeCandidateNumber(row.candidateNumber),
        },
      }
    }
    catch {
      rejectRoster('INVALID_INPUT', index + 1)
    }
    const { studentNumber, studentRef, onlineVerification: { candidateNumber } } = normalized
    if (numbers.has(studentNumber) || refs.has(studentRef) || (candidateNumber !== null && candidates.has(candidateNumber)))
      rejectRoster('ROSTER_DUPLICATE', index + 1)
    numbers.add(studentNumber)
    refs.add(studentRef)
    if (candidateNumber !== null)
      candidates.add(candidateNumber)
    return normalized
  })
}

// Trusted import facade. This module is deliberately absent from student-facing actions.
function createStudentRosterImport({ db, config, termId }) {
  identifier(termId)
  const key = keysFor(config)
  const school = createStudentProvisioning(db, config)
  const now = config.now || Date.now

  async function existing(row, index, rowFingerprint) {
    const accountId = key('number', row.studentNumber)
    const refKey = key('ref', row.studentRef)
    let records
    try {
      records = await Promise.all([db.get(accounts, accountId), db.get(links, refKey)])
    }
    catch {
      rejectRoster('ROSTER_PREFLIGHT_INTERRUPTED', index + 1)
    }
    const [account, link] = records
    if (!account && !link)
      return false
    if (account?.refKey !== refKey || account.rosterFingerprint !== rowFingerprint || link?.accountId !== accountId)
      rejectRoster('ROSTER_CONFLICT', index + 1)
    return true
  }

  return async function importRoster(value, { apply = false } = {}) {
    if (typeof apply !== 'boolean')
      rejectRoster('INVALID_INPUT')
    const rows = onlineRosterRows(value, termId, now())
    const fingerprints = rows.map(row => key('online-roster-v1', row))
    let existingCount = 0
    for (let start = 0; start < rows.length; start += preflightWindow) {
      const results = await Promise.allSettled(rows.slice(start, start + preflightWindow).map((row, offset) => {
        const index = start + offset
        return existing(row, index, fingerprints[index])
      }))
      for (const result of results) {
        if (result.status === 'rejected')
          throw result.reason
        existingCount += Number(result.value)
      }
    }

    let created = rows.length - existingCount
    if (apply) {
      created = 0
      for (const [index, row] of rows.entries()) {
        try {
          // Provisioning rechecks the keys and fingerprint in the write transaction.
          // Repeating the same file safely resumes after an interrupted batch.
          const result = await school.provisionStudent({ ...row, rosterFingerprint: fingerprints[index] })
          created += Number(result.created)
        }
        catch (error) {
          rejectRoster(error?.code === 'ROSTER_CONFLICT' ? 'ROSTER_CONFLICT' : 'ROSTER_IMPORT_INTERRUPTED', index + 1, created)
        }
      }
    }

    const inactive = rows.filter(row => row.disabled).length
    return {
      total: rows.length,
      created,
      existing: rows.length - created,
      active: rows.length - inactive,
      inactive,
      withoutCandidateNumber: rows.filter(row => row.onlineVerification.candidateNumber === null).length,
    }
  }
}

module.exports = { createStudentRosterImport, maxOnlineRosterBytes }
