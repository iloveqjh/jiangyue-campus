const { randomBytes, randomUUID } = require('node:crypto')
const process = require('node:process')
const { userKey } = require('./auth')
const { inputFields, normalizedStudentNumber, validatePassword } = require('./campus-account')
const { accounts, createStudentProvisioning, identifier, isEligible, keysFor, links, nameValue, normalizeBirthDate, normalizeCandidateNumber, onlineActivationScheme, passwordMatches, passwordProof, timetables } = require('./student-records')
const { fail, hash } = require('./validation')

const lifetime = 7 * 24 * 60 * 60 * 1000
const interval = 10 * 60 * 1000
const audits = 'student_reset_audits'

function requireSession() {
  fail('BINDING_REQUIRED', '请先登录已启用的学生账号。')
}

function quota(previous, limit, time) {
  const active = previous && previous.until > time ? previous : { until: time + interval, count: 0 }
  if (active.count >= limit)
    fail('RATE_LIMITED', '尝试次数较多，请稍后再试。')
  return { until: active.until, count: active.count + 1 }
}

function sessionMatches(row, actor, token) {
  return typeof token === 'string' && /^[0-9a-f]{64}$/.test(token)
    && row?.boundActor === actor && row.session?.tokenHash === hash(token)
}

function isCurrentSession(row, actor, token, time) {
  return sessionMatches(row, actor, token) && row.session.expiresAt > time
}

function createStudentActions(db, configured, now) {
  const config = configured || { schoolId: process.env.CAMPUS_STUDENT_SCHOOL_ID, appId: process.env.CAMPUS_STUDENT_APP_ID, lookupKey: process.env.CAMPUS_STUDENT_LOOKUP_KEY }

  function context(openid, appId) {
    const key = keysFor(config)
    if (typeof config.appId !== 'string' || !config.appId)
      fail('STUDENT_SERVICE_UNAVAILABLE', '学校微信入口尚未配置。')
    if (appId !== config.appId)
      fail('UNAUTHORIZED', '请使用学校配置的微信小程序入口。')
    return { key, actor: key('wx', appId, userKey(openid)) }
  }

  async function reserve(actor, accountId) {
    return db.transaction(async (tx) => {
      const current = await tx.get(accounts, accountId)
      const limits = await tx.get('student_limits', actor)
      const time = now()
      const attempts = quota(limits, 10, time)
      const targetAttempts = current && quota(current.attempts, 15, time)
      await tx.set('student_limits', actor, attempts)
      if (current)
        await tx.set(accounts, accountId, { ...current, attempts: targetAttempts })
      return current
    })
  }

  async function authenticated(tx, actor, token, reportExpiredEligibility = false) {
    const binding = await tx.get(links, actor)
    const row = binding && await tx.get(accounts, binding.accountId)
    if (!row || row.bindingId !== binding.bindingId || !sessionMatches(row, actor, token))
      return null
    if (reportExpiredEligibility && !isEligible(row, now()))
      fail('ACCESS_DENIED', '当前学期资格已到期或停用。')
    return row.session.expiresAt > now() ? row : null
  }

  function newSession(row, token, bindingId) {
    const expiresAt = Math.min(now() + lifetime, row.eligibleUntil)
    return {
      session: { tokenHash: hash(token), expiresAt },
      result: { token, expiresAt, maskedStudentNumber: row.maskedStudentNumber, bindingId },
    }
  }

  // Crypto runs outside the retried transaction. Every credential mutation
  // advances version; re-read credentials, grant and binding before issuing a session.
  async function signIn(raw, openid, appId, mode) {
    const { key, actor } = context(openid, appId)
    const fields = {
      activate: ['name', 'studentNumber', 'initialPassword', 'newPassword'],
      login: ['studentNumber', 'password', 'name'],
      change: ['sessionToken', 'currentPassword', 'newPassword'],
      reset: ['studentNumber', 'resetCredential', 'newPassword'],
      candidate: ['method', 'name', 'studentNumber', 'candidateNumber', 'newPassword'],
    }
    const input = inputFields(raw, fields[mode])
    const denied = () => fail('INVALID_CREDENTIALS', mode === 'login' && input.name === undefined
      ? '学号、密码或当前微信不匹配，请核对后重试。'
      : '姓名、学号、凭证或当前微信不匹配，请核对后重试。')
    const change = mode === 'change'
    let accountId
    let number
    if (change) {
      const active = await db.transaction(tx => authenticated(tx, actor, input.sessionToken))
      if (!active)
        requireSession()
      accountId = active._id
    }
    else {
      number = normalizedStudentNumber(input.studentNumber)
      accountId = key('number', number)
    }
    const secretField = { activate: 'initialPassword', login: 'password', change: 'currentPassword', reset: 'resetCredential' }[mode]
    const secret = mode === 'candidate' ? normalizeCandidateNumber(input.candidateNumber) : validatePassword(input[secretField])
    const nameKey = (mode === 'activate' || mode === 'candidate' || (mode === 'login' && input.name !== undefined))
      ? key('name', number, nameValue(input.name))
      : null
    if (mode !== 'login' && validatePassword(input.newPassword) === secret)
      fail('INVALID_INPUT', '请使用与当前密码或本次凭证不同的新密码。')
    const row = await reserve(actor, accountId)
    if (!isEligible(row, now()))
      denied()
    const firstLogin = mode === 'login' && !row.password
    const usesInitial = mode === 'activate' || firstLogin
    let proof
    if (usesInitial) {
      if (row.password || !row.initial || row.initial.expiresAt <= now())
        denied()
      if (!nameKey || row.nameKey !== nameKey || (firstLogin && (row.boundActor || row.reset || row.initial.scheme === onlineActivationScheme)))
        denied()
      if (row.initial.scheme === onlineActivationScheme)
        normalizeBirthDate(secret)
      proof = row.initial
    }
    else if (mode === 'reset') {
      if (!row.password || !row.reset || row.reset.expiresAt <= now() || (!row.reset.allowRebind && row.boundActor !== actor))
        denied()
      proof = row.reset
    }
    else if (mode === 'candidate') {
      const lockedForAdmin = row.reset && (row.reset.expiresAt > now() || row.reset.allowRebind || row.reset.requireResetCredential)
      if (!row.password || !row.candidateRecovery || row.boundActor !== actor || lockedForAdmin || row.nameKey !== nameKey)
        denied()
      proof = row.candidateRecovery
    }
    else {
      if (row.boundActor !== actor || row.reset)
        denied()
      proof = row.password
    }
    if (!await passwordMatches(secret, proof, key, accountId))
      denied()
    if ((mode === 'reset' || mode === 'candidate') && await passwordMatches(input.newPassword, row.password, key, accountId))
      fail('INVALID_INPUT', '新密码须与之前的登录密码不同。')
    let newProof = null
    if (firstLogin) {
      // The verified initial password becomes the current password. The
      // redemption deadline is only for claiming the old initial credential.
      const { scheme, salt, digest } = proof
      newProof = { salt, digest, ...(scheme === undefined ? {} : { scheme }) }
    }
    else if (mode !== 'login') {
      newProof = await passwordProof(input.newPassword)
    }
    const token = randomBytes(32).toString('hex')
    return db.transaction(async (tx) => {
      const current = await tx.get(accounts, accountId)
      const existing = await tx.get(links, actor)
      if (!isEligible(current, now()) || current.version !== row.version)
        denied()
      if ((usesInitial || mode === 'reset') && proof.expiresAt <= now())
        denied()
      if (change && !isCurrentSession(current, actor, input.sessionToken, now()))
        requireSession()
      if (existing && existing.accountId !== accountId)
        fail('BINDING_CONFLICT', '当前微信已绑定其他学生账号，请联系校方核对。')
      if (mode === 'candidate' && (!existing || existing.bindingId !== current.bindingId))
        denied()
      const bindingId = current.boundActor === actor ? current.bindingId : randomUUID()
      if (current.boundActor && current.boundActor !== actor) {
        if (mode !== 'reset' || !current.reset?.allowRebind)
          denied()
        const old = await tx.get(links, current.boundActor)
        if (old?.accountId !== accountId || old.bindingId !== current.bindingId)
          fail('BINDING_CONFLICT', '原绑定状态已变化，请联系校方核对。')
        await tx.remove(links, current.boundActor)
      }
      const { session, result } = newSession(current, token, bindingId)
      const updated = { ...current, boundActor: actor, bindingId, session }
      if (newProof)
        Object.assign(updated, { password: newProof, initial: null, reset: null, version: randomUUID() })
      await tx.set(accounts, accountId, updated)
      await tx.set(links, actor, { accountId, bindingId })
      return result
    })
  }

  return {
    activateStudentAccount: (input, openid, appId) => signIn(input, openid, appId, 'activate'),
    loginStudentAccount: (input, openid, appId) => signIn(input, openid, appId, 'login'),
    changeStudentPassword: (input, openid, appId) => signIn(input, openid, appId, 'change'),
    resetStudentPassword: (input, openid, appId) => signIn(input, openid, appId, input?.method === 'candidateNumber' ? 'candidate' : 'reset'),
    async restoreStudentWechatSession(raw, openid, appId) {
      inputFields(raw, [])
      const { actor } = context(openid, appId)
      const token = randomBytes(32).toString('hex')
      return db.transaction(async (tx) => {
        const binding = await tx.get(links, actor)
        const row = binding && await tx.get(accounts, binding.accountId)
        if (!isEligible(row, now()) || !row.password || row.reset || row.boundActor !== actor || row.bindingId !== binding.bindingId)
          requireSession()
        const { session, result } = newSession(row, token, binding.bindingId)
        await tx.set(accounts, row._id, { ...row, session })
        return result
      })
    },
    async getStudentAccountSession(raw, openid, appId) {
      const { sessionToken } = inputFields(raw, ['sessionToken'])
      const { actor } = context(openid, appId)
      return db.transaction(async (tx) => {
        const row = await authenticated(tx, actor, sessionToken)
        return isEligible(row, now())
          ? { authenticated: true, expiresAt: row.session.expiresAt, maskedStudentNumber: row.maskedStudentNumber, bindingId: row.bindingId }
          : { authenticated: false }
      })
    },
    async getMyBinding(raw, openid, appId) {
      const { sessionToken } = inputFields(raw, ['sessionToken'])
      const { actor } = context(openid, appId)
      return db.transaction(async (tx) => {
        const row = await authenticated(tx, actor, sessionToken)
        return isEligible(row, now()) ? { state: 'bound', bindingId: row.bindingId } : { state: 'unbound' }
      })
    },
    async getMyTimetable(raw, openid, appId) {
      const { sessionToken, termId } = inputFields(raw, ['sessionToken', 'termId'])
      identifier(termId)
      const { actor } = context(openid, appId)
      const readTransaction = db.readTransaction ?? db.transaction
      return readTransaction.call(db, async (tx) => {
        const row = await authenticated(tx, actor, sessionToken, true)
        if (!row)
          requireSession()
        if (!isEligible(row, now()) || row.termId !== termId)
          fail('ACCESS_DENIED', '当前学期未获授权。')
        const snapshot = await tx.get(timetables, row._id)
        return snapshot?.grantId === row.grantId ? snapshot.publication : { state: 'pending' }
      })
    },
    async logoutStudentAccount(raw, openid, appId) {
      const { sessionToken } = inputFields(raw, ['sessionToken'])
      const { actor } = context(openid, appId)
      return db.transaction(async (tx) => {
        const row = await authenticated(tx, actor, sessionToken)
        if (row)
          await tx.set(accounts, row._id, { ...row, session: null })
        return { loggedOut: true }
      })
    },
    async unbindMe(raw, openid, appId) {
      const { sessionToken, bindingId } = inputFields(raw, ['sessionToken', 'bindingId'])
      const { actor, key } = context(openid, appId)
      return db.transaction(async (tx) => {
        const row = await authenticated(tx, actor, sessionToken)
        if (!row)
          requireSession()
        if (row.bindingId !== bindingId)
          fail('BINDING_CHANGED', '绑定已变化，请刷新。')
        await tx.remove(links, actor)
        await tx.set(accounts, row._id, { ...row, bindingId: null, boundActor: null, session: null, reset: null, version: randomUUID() })
        await tx.set(audits, key('unbind-audit', row._id, bindingId), {
          event: 'student_unbound',
          accountId: row._id,
          bindingId,
          occurredAt: now(),
        })
        return { state: 'unbound' }
      })
    },
  }
}

module.exports = { createStudentActions, createStudentProvisioning }
