const { randomUUID } = require('node:crypto')
const process = require('node:process')
const { userKey } = require('./auth')
const { inputFields, normalizedStudentNumber } = require('./campus-account')
const { accounts, createStudentProvisioning, isEligible, keysFor } = require('./student-records')
const { fail, oneOf, requestId } = require('./validation')

const audits = 'student_reset_audits'
const reasons = ['forgot_password', 'credential_expired', 'credential_not_received', 'suspected_compromise']
const revokeReasons = ['left_school', 'authorization_withdrawn', 'suspected_compromise']

function configuredKeys(input) {
  const fromEnv = process.env.CAMPUS_STUDENT_RESET_ADMIN_USER_KEYS ?? ''
  const values = input ?? fromEnv.split(',').map(value => value.trim()).filter(Boolean)
  return new Set(Array.isArray(values) && values.every(value => typeof value === 'string' && /^u_[0-9a-f]{64}$/.test(value)) ? values : [])
}

function resetState(row, now) {
  if (!isEligible(row, now))
    return 'ineligible'
  if (!row.password)
    return 'not_activated'
  return row.boundActor && row.bindingId ? 'ready' : 'unbound'
}

function createStudentResetAdminActions(db, schoolConfig, adminKeys, clock) {
  const allowedKeys = configuredKeys(adminKeys)
  const config = schoolConfig ?? {
    schoolId: process.env.CAMPUS_STUDENT_SCHOOL_ID,
    appId: process.env.CAMPUS_STUDENT_APP_ID,
    lookupKey: process.env.CAMPUS_STUDENT_LOOKUP_KEY,
  }

  function operatorKey(openid, appId) {
    if (!allowedKeys.size || !config.appId || config.appId !== appId)
      return null
    const operator = userKey(openid)
    return allowedKeys.has(operator) ? operator : null
  }

  function requireOperator(openid, appId) {
    const operator = operatorKey(openid, appId)
    if (!operator)
      fail('FORBIDDEN', '当前微信无学生账号管理权限。')
    return operator
  }

  return {
    getStudentAccountAdminAccess(raw, openid, appId) {
      inputFields(raw, [])
      const canManage = !!operatorKey(openid, appId)
      if (canManage)
        keysFor(config)
      return { canManage }
    },
    async getStudentAccountResetTarget(raw, openid, appId) {
      requireOperator(openid, appId)
      const { studentNumber } = inputFields(raw, ['studentNumber'])
      const key = keysFor(config)
      const account = await db.get(accounts, key('number', normalizedStudentNumber(studentNumber)))
      if (!account)
        fail('NOT_FOUND', '学生账号尚未登记。')
      const state = resetState(account, clock())
      return {
        maskedStudentNumber: account.maskedStudentNumber,
        state,
        canReset: state === 'ready',
        canRebind: state === 'ready' || state === 'unbound',
        canRevoke: account.disabled !== true,
      }
    },
    async issueStudentAccountResetCredential(raw, openid, appId) {
      const operator = requireOperator(openid, appId)
      const input = inputFields(raw, ['studentNumber', 'reason', 'requestId', 'allowRebind'])
      const studentNumber = normalizedStudentNumber(input.studentNumber)
      const reason = oneOf(input.reason, reasons)
      const { allowRebind = false } = input
      if (typeof allowRebind !== 'boolean')
        fail('INVALID_INPUT', '换绑授权无效。')
      const key = keysFor(config)
      const accountId = key('number', studentNumber)
      const reference = key('reset-request', appId, operator, requestId(input.requestId))

      function replay(prior) {
        if (prior.accountId !== accountId || prior.reason !== reason || (prior.allowRebind ?? false) !== allowRebind)
          fail('CONFLICT', '请求标识已用于不同的重置操作。')
        return { ...prior.receipt, alreadyIssued: true }
      }

      const previous = await db.get(audits, reference)
      if (previous)
        return replay(previous)

      // Provisioning prepares the credential proof before entering this adapter.
      // Both writes below use the same transaction and commit before returning the secret.
      const school = createStudentProvisioning({
        transaction: issue => db.transaction(async (tx) => {
          const prior = await tx.get(audits, reference)
          if (prior)
            return replay(prior)
          const issued = await issue(tx)
          const receipt = { receiptId: reference, issuedAt: clock(), expiresAt: issued.expiresAt }
          await tx.set(audits, reference, { operator, accountId, reason, ...(allowRebind && { allowRebind }), receipt })
          return { ...receipt, resetCredential: issued.credential, alreadyIssued: false }
        }),
      }, { ...config, now: clock })
      return school.issueCredential({ studentNumber, allowRebind, requireResetCredential: reason === 'suspected_compromise' })
    },
    async revokeStudentAccountAccess(raw, openid, appId) {
      const operator = requireOperator(openid, appId)
      const input = inputFields(raw, ['studentNumber', 'reason', 'requestId'])
      const reason = oneOf(input.reason, revokeReasons)
      const key = keysFor(config)
      const accountId = key('number', normalizedStudentNumber(input.studentNumber))
      const reference = key('revoke-request', appId, operator, requestId(input.requestId))

      return db.transaction(async (tx) => {
        const prior = await tx.get(audits, reference)
        if (prior) {
          if (prior.accountId !== accountId || prior.reason !== reason)
            fail('CONFLICT', '请求标识已用于不同的撤权操作。')
          return { revoked: true, alreadyRevoked: true }
        }
        const account = await tx.get(accounts, accountId)
        if (!account)
          fail('NOT_FOUND', '学生账号尚未登记。')
        if (account.disabled)
          return { revoked: true, alreadyRevoked: true }

        const occurredAt = clock()
        await tx.set(accounts, accountId, {
          ...account,
          disabled: true,
          eligibleUntil: occurredAt,
          grantId: randomUUID(),
          version: randomUUID(),
          initial: null,
          reset: null,
          session: null,
        })
        await tx.set(audits, reference, { event: 'student_access_revoked', operator, accountId, reason, occurredAt })
        return { revoked: true, alreadyRevoked: false }
      })
    },
  }
}

module.exports = { createStudentResetAdminActions }
