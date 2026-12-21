const { Buffer } = require('node:buffer')
const { createHmac, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto')
const { derive, inputFields, maskStudentNumber, normalizedStudentNumber, scryptOptions, validatePassword } = require('./campus-account')
const { fail, hash } = require('./validation')

const accounts = 'student_accounts'
const links = 'student_links'
const timetables = 'student_timetables'
const credentialLifetime = 7 * 24 * 60 * 60 * 1000
const issuedPasswordScheme = 'issued-hmac-sha256-v1'
const onlineActivationScheme = 'online-birth-date-v1'
const candidateRecoveryScheme = 'online-candidate-number-v1'
const campusDateFormat = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })

function identifier(value) {
  if (typeof value !== 'string' || !/^[\w-]{1,80}$/.test(value))
    fail('INVALID_INPUT', '学校、学期或学生代号无效。')
  return value
}

function nameValue(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 128 || /\p{Cc}/u.test(value))
    fail('INVALID_INPUT', '请填写校方登记的姓名。')
  return value.trim().normalize('NFC')
}

function normalizeBirthDate(value, asOf) {
  if (typeof value === 'string' && /^\d{8}$/.test(value) && value.slice(0, 4) !== '0000') {
    const date = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
    const time = Date.parse(`${date}T00:00:00Z`)
    if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date) {
      if (asOf !== undefined) {
        const { year, month, day } = Object.fromEntries(campusDateFormat.formatToParts(asOf).map(part => [part.type, part.value]))
        if (value > `${year.padStart(4, '0')}${month}${day}`)
          fail('INVALID_INPUT', '出生日期不能晚于今天。')
      }
      return value
    }
  }
  fail('INVALID_INPUT', '出生日期请用 8 位年月日填写。')
}

function normalizeCandidateNumber(value) {
  if (typeof value !== 'string' || !/^\d{6,32}$/.test(value.trim()))
    fail('INVALID_INPUT', '请填写完整的高考考生号。')
  return value.trim()
}

function keysFor(config) {
  if (!config || typeof config.lookupKey !== 'string' || config.lookupKey.length < 32 || !config.schoolId)
    fail('STUDENT_SERVICE_UNAVAILABLE', '学生账号服务尚未配置。')
  const scope = identifier(config.schoolId)
  // Scope and different record purposes are part of the keyed digest. Looking
  // at a database key does not expose a low-entropy student number or name.
  return (purpose, ...values) => createHmac('sha256', config.lookupKey).update(JSON.stringify([scope, purpose, ...values])).digest('hex')
}

async function passwordProof(value) {
  const salt = randomBytes(16)
  const bytes = await derive(validatePassword(value), salt, 32, scryptOptions)
  return { salt: salt.toString('hex'), digest: bytes.toString('hex') }
}

// Only the server's 18-byte random initial passwords use this proof.
function issuedInitialPasswordProof(value, key, accountId) {
  const salt = randomBytes(16).toString('hex')
  return { scheme: issuedPasswordScheme, salt, digest: key(issuedPasswordScheme, accountId, salt, value) }
}

function onlineProof(scheme, value, key, accountId) {
  const salt = randomBytes(16).toString('hex')
  return { scheme, salt, digest: key(scheme, accountId, salt, value) }
}

async function passwordMatches(value, proof, key, accountId) {
  if (!proof || typeof proof.salt !== 'string' || !/^[a-f0-9]{32}$/i.test(proof.salt)
    || typeof proof.digest !== 'string' || !/^[a-f0-9]{64}$/i.test(proof.digest)) {
    return false
  }
  const expected = Buffer.from(proof.digest, 'hex')
  if ([issuedPasswordScheme, onlineActivationScheme, candidateRecoveryScheme].includes(proof.scheme)) {
    const actual = Buffer.from(key(proof.scheme, accountId, proof.salt, value), 'hex')
    return timingSafeEqual(actual, expected)
  }
  if (proof.scheme !== undefined)
    return false
  const bytes = await derive(validatePassword(value), Buffer.from(proof.salt, 'hex'), 32, scryptOptions)
  return timingSafeEqual(bytes, expected)
}

function futureTime(value, now) {
  if (!Number.isSafeInteger(value) || value <= now)
    fail('INVALID_INPUT', '有效期必须晚于当前时间。')
  return value
}

function isEligible(account, time) {
  return account && !account.disabled && (account.eligibleFrom ?? 0) <= time && account.eligibleUntil > time
}

function periodList(values, max) {
  if (!Array.isArray(values) || !values.length || values.length > max || !values.every((n, i) => Number.isInteger(n) && n >= 1 && n <= max && (!i || n > values[i - 1])))
    fail('INVALID_INPUT', '教学周或节次须按序填写实际范围。')
  return values
}

function courseText(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value || value.length > max || /\p{Cc}/u.test(value))
    fail('INVALID_INPUT', '课表文字字段无效。')
  return value
}

function normalizedPublication(value, termId) {
  const p = inputFields(value, ['state', 'termId', 'revision', 'sourceExportedAt', 'verifiedAt', 'publishedAt', 'items'])
  if (p.state !== 'ready' || p.termId !== termId || !Number.isSafeInteger(p.revision) || p.revision < 1 || !Array.isArray(p.items) || p.items.length > 128)
    fail('INVALID_INPUT', '课表学期、发布状态、修订或行数无效。')
  for (const stamp of [p.sourceExportedAt, p.verifiedAt, p.publishedAt]) {
    const canonical = typeof stamp === 'string' && stamp.length === 20 ? `${stamp.slice(0, -1)}.000Z` : stamp
    if (typeof stamp !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(stamp) || !Number.isFinite(Date.parse(stamp))
      || new Date(stamp).toISOString() !== canonical) {
      fail('INVALID_INPUT', '课表来源和发布时间无效。')
    }
  }
  if (Date.parse(p.publishedAt) > Date.parse(p.verifiedAt))
    fail('INVALID_INPUT', '最后核对时间不可早于课表发布时间。')
  const items = p.items.map((raw) => {
    const item = inputFields(raw, ['courseCode', 'courseName', 'credits', 'weekday', 'sections', 'weeks', 'room'])
    if (!Number.isInteger(item.weekday) || item.weekday < 1 || item.weekday > 7)
      fail('INVALID_INPUT', '课表星期无效。')
    const { credits } = item
    if (credits !== undefined && (typeof credits !== 'number' || !Number.isFinite(credits) || credits < 0))
      fail('INVALID_INPUT', '课程学分须为非负数字。')
    return {
      courseCode: courseText(item.courseCode, 64),
      courseName: courseText(item.courseName, 128),
      ...(credits !== undefined && { credits }),
      weekday: item.weekday,
      sections: periodList(item.sections, 12),
      weeks: periodList(item.weeks, 19),
      room: item.room === null ? null : courseText(item.room, 128),
    }
  })
  if (new Set(items.map(({ credits: _credits, ...row }) => JSON.stringify(row))).size !== items.length || Buffer.byteLength(JSON.stringify(items)) > 64 * 1024)
    fail('INVALID_INPUT', '课表含重复行或超出试点容量。')
  return { state: 'ready', termId, revision: p.revision, sourceExportedAt: p.sourceExportedAt, verifiedAt: p.verifiedAt, publishedAt: p.publishedAt, items }
}

// Internal school-side adapter. These operations are never registered as
// client actions. The caller must already be trusted to manage the trial.
function createStudentProvisioning(db, config) {
  const key = keysFor(config)
  const now = config.now || Date.now
  async function byRef(tx, studentRef) {
    const index = await tx.get(links, key('ref', identifier(studentRef)))
    const row = index && await tx.get(accounts, index.accountId)
    if (!row || row.refKey !== key('ref', studentRef))
      fail('NOT_FOUND', '校方学生代号尚未登记。')
    return row
  }
  return {
    async provisionStudent(raw) {
      const opts = inputFields(raw, ['studentRef', 'studentNumber', 'name', 'termId', 'eligibleUntil', 'initialPassword', 'initialExpiresAt', 'eligibleFrom', 'disabled', 'qualification', 'deferInitial', 'onlineVerification', 'rosterFingerprint'])
      const number = normalizedStudentNumber(opts.studentNumber)
      const id = key('number', number)
      const refKey = key('ref', identifier(opts.studentRef))
      const nameKey = key('name', number, nameValue(opts.name))
      const termId = identifier(opts.termId)
      const { eligibleFrom = 0, eligibleUntil, disabled = false, deferInitial = false, qualification } = opts
      if (!Number.isSafeInteger(eligibleFrom) || eligibleFrom < 0 || !Number.isSafeInteger(eligibleUntil) || eligibleUntil <= eligibleFrom
        || typeof disabled !== 'boolean' || typeof deferInitial !== 'boolean'
        || (qualification !== undefined && !['pilot', 'enrolled'].includes(qualification))
        || (deferInitial && (opts.initialPassword !== undefined || opts.initialExpiresAt !== undefined))) {
        fail('INVALID_INPUT', '校方名单资格、有效期或凭证状态无效。')
      }
      const online = opts.onlineVerification === undefined ? null : inputFields(opts.onlineVerification, ['birthDate', 'candidateNumber'])
      const { rosterFingerprint } = opts
      if (online && (deferInitial || opts.initialPassword !== undefined || opts.initialExpiresAt !== undefined))
        fail('INVALID_INPUT', '线上启用应使用登记的出生日期。')
      if (rosterFingerprint !== undefined && (!online || !/^[0-9a-f]{64}$/.test(rosterFingerprint)))
        fail('INVALID_INPUT', '线上名单指纹无效。')
      let initial = null
      let candidateRecovery = null
      let secret
      if (online) {
        initial = { ...onlineProof(onlineActivationScheme, normalizeBirthDate(online.birthDate, now()), key, id), expiresAt: eligibleUntil }
        if (online.candidateNumber !== null)
          candidateRecovery = onlineProof(candidateRecoveryScheme, normalizeCandidateNumber(online.candidateNumber), key, id)
      }
      else if (!deferInitial) {
        const expiresAt = futureTime(opts.initialExpiresAt ?? Math.min(eligibleUntil, now() + credentialLifetime), now())
        futureTime(eligibleUntil, now())
        if (opts.initialPassword === undefined || opts.initialPassword === null) {
          secret = randomBytes(18).toString('base64url')
          initial = { ...issuedInitialPasswordProof(secret, key, id), expiresAt }
        }
        else {
          secret = opts.initialPassword
          initial = { ...await passwordProof(secret), expiresAt }
        }
      }
      const grantId = randomUUID()
      return db.transaction(async (tx) => {
        const current = await tx.get(accounts, id)
        const mapping = await tx.get(links, refKey)
        if (current || mapping) {
          if (!current || mapping?.accountId !== id || current.refKey !== refKey || current.nameKey !== nameKey
            || (rosterFingerprint !== undefined && current.rosterFingerprint !== rosterFingerprint)) {
            fail('ROSTER_CONFLICT', '学号、姓名或学生代号与现有登记不一致，请校内核对。')
          }
          // A roster re-import cannot replace secrets, re-enable a student,
          // change terms, or silently extend an existing grant.
          return { created: false, grantId: current.grantId }
        }
        await tx.set(links, refKey, { accountId: id })
        await tx.set(accounts, id, { nameKey, refKey, termId, eligibleFrom, eligibleUntil, ...(qualification && { qualification }), grantId, disabled, maskedStudentNumber: maskStudentNumber(number), initial, ...(candidateRecovery && { candidateRecovery }), ...(rosterFingerprint && { rosterFingerprint }), version: randomUUID() })
        return { created: true, grantId, ...(secret && { initialPassword: secret }) }
      })
    },
    async setEligibility({ studentRef, termId, eligibleUntil, disabled = false }) {
      if (typeof disabled !== 'boolean')
        fail('INVALID_INPUT', '停用状态无效。')
      const term = identifier(termId)
      if (!disabled)
        futureTime(eligibleUntil, now())
      return db.transaction(async (tx) => {
        const row = await byRef(tx, studentRef)
        const continuing = !disabled && isEligible(row, now()) && row.termId === term
        const grantId = continuing ? row.grantId : randomUUID()
        await tx.set(accounts, row._id, {
          ...row,
          disabled,
          termId: term,
          eligibleUntil: disabled ? now() : eligibleUntil,
          grantId,
          version: randomUUID(),
          session: null,
          reset: null,
          initial: continuing ? row.initial ?? null : null,
        })
        return { grantId }
      })
    },
    async issueCredential({ studentRef, studentNumber, allowRebind = false, requireResetCredential = false, expiresAt, credential }) {
      if (typeof allowRebind !== 'boolean' || typeof requireResetCredential !== 'boolean')
        fail('INVALID_INPUT', '换绑授权无效。')
      const byNumber = studentNumber !== undefined
      if (byNumber && (studentRef !== undefined || expiresAt !== undefined || credential !== undefined))
        fail('INVALID_INPUT', '按学号签发须使用系统生成的重置凭证。')
      const accountId = byNumber ? key('number', normalizedStudentNumber(studentNumber)) : null
      const secret = credential ?? randomBytes(18).toString('base64url')
      const proof = await passwordProof(secret)
      const deadline = futureTime(expiresAt ?? now() + 15 * 60 * 1000, now())
      return db.transaction(async (tx) => {
        const row = byNumber ? await tx.get(accounts, accountId) : await byRef(tx, studentRef)
        if (!row)
          fail('NOT_FOUND', '学生账号尚未登记。')
        if (!isEligible(row, now()))
          fail('ACCESS_DENIED', '当前资格已停用或到期。')
        if (byNumber) {
          if (!row.password || (!allowRebind && (!row.boundActor || !row.bindingId)))
            fail('BINDING_REQUIRED', '学生账号须已启用。原微信不可用时请选择允许换绑。')
          if (row.boundActor) {
            const binding = await tx.get(links, row.boundActor)
            if (binding?.accountId !== accountId || binding.bindingId !== row.bindingId)
              fail('BINDING_CONFLICT', '学生账号的微信绑定状态已变化。')
          }
        }
        const kind = row.password ? 'reset' : 'initial'
        if (kind === 'reset' && !row.boundActor && !allowRebind)
          fail('BINDING_REQUIRED', '已解绑学生需校方核准重新绑定。')
        const effectiveDeadline = byNumber ? futureTime(Math.min(deadline, row.eligibleUntil), now()) : deadline
        await tx.set(accounts, row._id, { ...row, [kind]: { ...proof, expiresAt: effectiveDeadline, allowRebind, ...(requireResetCredential && { requireResetCredential }) }, session: null, version: randomUUID() })
        return { kind, credential: secret, expiresAt: effectiveDeadline }
      })
    },
    async publishTimetable({ studentRef, termId, grantId, publication, confirmReduction = false }) {
      const data = normalizedPublication(publication, identifier(termId))
      const contentHash = hash(data.items.map(item => JSON.stringify(item)).sort())
      return db.transaction(async (tx) => {
        const row = await byRef(tx, studentRef)
        if (!isEligible(row, now()) || row.termId !== termId || row.grantId !== grantId)
          fail('ACCESS_DENIED', '发布范围已变更。')
        const doc = await tx.get(timetables, row._id)
        const previous = doc?.grantId === grantId ? doc.publication : null
        if (previous) {
          const publishedAt = Date.parse(data.publishedAt)
          const previousPublishedAt = Date.parse(previous.publishedAt)
          const sameRevision = previous.revision === data.revision
          if (previous.revision > data.revision || previousPublishedAt > publishedAt
            || Date.parse(previous.sourceExportedAt) > Date.parse(data.sourceExportedAt) || Date.parse(previous.verifiedAt) > Date.parse(data.verifiedAt)
            || (sameRevision && (doc.contentHash !== contentHash || publishedAt !== previousPublishedAt))) {
            fail('STALE_PUBLICATION', '修订、内容或发布时间与已有版本冲突，请核对来源。')
          }
        }
        if (previous?.revision !== data.revision && (!data.items.length || (previous && data.items.length < previous.items.length)) && confirmReduction !== true)
          fail('REVIEW_REQUIRED', '空课表或减少课程需校方确认。')
        // Include the grant in the conflict set, including reauthorizations that
        // race this write, on CloudBase's snapshot-isolated transactions.
        await tx.set(accounts, row._id, row)
        await tx.set(timetables, row._id, { grantId, publication: data, contentHash })
        return { revision: data.revision }
      })
    },
  }
}

module.exports = { accounts, candidateRecoveryScheme, createStudentProvisioning, identifier, isEligible, issuedInitialPasswordProof, keysFor, links, nameValue, normalizeBirthDate, normalizeCandidateNumber, onlineActivationScheme, passwordMatches, passwordProof, timetables }
