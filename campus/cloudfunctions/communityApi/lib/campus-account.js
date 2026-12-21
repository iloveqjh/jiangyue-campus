const { Buffer } = require('node:buffer')
const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto')
const { promisify } = require('node:util')
const { userKey } = require('./auth')
const { fail, hash, record } = require('./validation')

const derive = promisify(scrypt)
const collection = 'campus_accounts'
const sessionLifetime = 7 * 24 * 60 * 60 * 1000
const attemptWindow = 10 * 60 * 1000
const maxAttempts = 8
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }

function inputFields(input, fields) {
  const value = record(input)
  if (Object.keys(value).some(key => !fields.includes(key)))
    fail('INVALID_INPUT', '账号请求包含不支持的字段。')
  return value
}

function normalizedStudentNumber(studentNumber) {
  if (typeof studentNumber !== 'string' || studentNumber.length > 128 || !/^[a-z0-9]{4,32}$/i.test(studentNumber.trim()))
    fail('INVALID_INPUT', '学号需为 4～32 位字母或数字。')
  return studentNumber.trim().toUpperCase()
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 144 || /\p{Cc}/u.test(password))
    fail('INVALID_INPUT', '江粤校园密码需为 8～72 个字符，不能包含控制字符。')
  const length = [...password].length
  if (length < 8 || length > 72)
    fail('INVALID_INPUT', '江粤校园密码需为 8～72 个字符。')
  return password
}

function maskStudentNumber(number) {
  const visible = number.length >= 8 ? 2 : 1
  return `${number.slice(0, visible)}****${number.slice(-visible)}`
}

function credentials(input, reset) {
  const passwordField = reset ? 'newPassword' : 'password'
  const value = inputFields(input, ['studentNumber', passwordField])
  const number = normalizedStudentNumber(value.studentNumber)
  const password = validatePassword(value[passwordField])
  return {
    number,
    // Both login fields must match. Neither the raw login name nor password is stored.
    secret: JSON.stringify([number, password]),
    maskedStudentNumber: maskStudentNumber(number),
  }
}

function sessionToken(input) {
  const { token } = inputFields(input, ['token'])
  return typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) ? token : null
}

function invalidLogin(reset) {
  fail('INVALID_CREDENTIALS', reset ? '请使用原注册微信并核对完整学号。' : '学号或江粤校园密码不正确。')
}

function alreadyRegistered() {
  fail('CAMPUS_ACCOUNT_EXISTS', '当前微信已注册江粤校园账号，请登录。')
}

function createCampusAccountActions(db, now) {
  // Scope the account to trusted WeChat identity. A self-entered number never
  // reserves a school identity, even when another WeChat user uses the same number.
  async function reserveAttempt(key, registration) {
    return db.transaction(async (tx) => {
      const row = await tx.get(collection, key)
      if (registration && row?.passwordHash)
        alreadyRegistered()
      const time = now()
      const previous = row?.attempts
      const attempts = previous && time < previous.until ? previous : { until: time + attemptWindow, count: 0 }
      if (attempts.count >= maxAttempts)
        fail('RATE_LIMITED', '账号操作较频繁，请稍后再试。')
      // Commit the reservation before the expensive KDF. Failed credentials and
      // concurrent requests must consume attempts even when authentication fails.
      await tx.set(collection, key, { ...row, attempts: { ...attempts, count: attempts.count + 1 } })
      return row
    })
  }

  async function authenticate(input, openid, operation) {
    const registration = operation === 'register'
    const reset = operation === 'reset'
    const key = userKey(openid)
    const { number, secret, maskedStudentNumber } = credentials(input, reset)
    const existing = await reserveAttempt(key, registration)
    if (!registration && !existing?.passwordHash)
      invalidLogin(reset)
    let numberProof = existing?.numberProof
    if (registration || reset) {
      // A separate, per-account salted proof lets the owner recover on the same
      // WeChat account without storing the full number or accepting its mask.
      const salt = registration ? randomBytes(16).toString('hex') : numberProof.salt
      const proof = await derive(number, Buffer.from(salt, 'hex'), 32, scryptOptions)
      if (registration)
        numberProof = { salt, hash: proof.toString('hex') }
      else if (!timingSafeEqual(proof, Buffer.from(numberProof.hash, 'hex')))
        invalidLogin(true)
    }
    const changesPassword = registration || reset
    const salt = changesPassword ? randomBytes(16).toString('hex') : existing.salt
    const derived = await derive(secret, Buffer.from(salt, 'hex'), 32, scryptOptions)
    if (!changesPassword && !timingSafeEqual(derived, Buffer.from(existing.passwordHash, 'hex')))
      invalidLogin(false)
    const token = randomBytes(32).toString('hex')
    const tokenHash = hash(token)
    return db.transaction(async (tx) => {
      const current = await tx.get(collection, key)
      if (registration && current?.passwordHash)
        alreadyRegistered()
      if (!registration && (!current?.passwordHash || current.passwordHash !== existing.passwordHash || current.salt !== existing.salt))
        invalidLogin(reset)
      const expiresAt = now() + sessionLifetime
      const account = changesPassword ? { ...current, salt, passwordHash: derived.toString('hex'), numberProof, maskedStudentNumber } : current
      await tx.set(collection, key, { ...account, session: { tokenHash, expiresAt } })
      return { token, expiresAt, maskedStudentNumber: account.maskedStudentNumber }
    })
  }

  return {
    registerCampusAccount: (input, openid) => authenticate(input, openid, 'register'),
    loginCampusAccount: (input, openid) => authenticate(input, openid, 'login'),
    resetCampusPassword: (input, openid) => authenticate(input, openid, 'reset'),
    async getCampusAccountSession(input, openid) {
      const key = userKey(openid)
      const token = sessionToken(input)
      const account = token && await db.get(collection, key)
      if (!account?.session || account.session.expiresAt <= now() || account.session.tokenHash !== hash(token))
        return { authenticated: false }
      return { authenticated: true, expiresAt: account.session.expiresAt, maskedStudentNumber: account.maskedStudentNumber }
    },
    async logoutCampusAccount(input, openid) {
      const key = userKey(openid)
      const token = sessionToken(input)
      if (token) {
        await db.transaction(async (tx) => {
          const current = await tx.get(collection, key)
          if (current?.session?.tokenHash === hash(token))
            await tx.set(collection, key, { ...current, session: null })
        })
      }
      return { loggedOut: true }
    },
  }
}

module.exports = { createCampusAccountActions, derive, inputFields, maskStudentNumber, normalizedStudentNumber, scryptOptions, validatePassword }
