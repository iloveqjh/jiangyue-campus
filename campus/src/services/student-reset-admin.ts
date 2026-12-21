import type { CloudTransport } from '../repositories/community/runtime'
import { apiError, cloudTransport, communityBackend } from '../repositories/community/runtime'

export const studentAccountAdminEnabled = communityBackend === 'cloud' && import.meta.env?.VITE_CAMPUS_STUDENT_ADMIN_ENABLED === 'true'

export const resetReasons = [
  ['forgot_password', '忘记密码'],
  ['credential_expired', '凭证已过期'],
  ['credential_not_received', '未收到凭证'],
  ['suspected_compromise', '疑似账号被冒用'],
] as const

export const revokeReasons = [
  ['authorization_withdrawn', '撤回账号资格'],
  ['left_school', '已离校'],
  ['suspected_compromise', '疑似账号被冒用'],
] as const

export type ResetReason = typeof resetReasons[number][0]
export type RevokeReason = typeof revokeReasons[number][0]
type TargetState = 'ready' | 'not_activated' | 'unbound' | 'ineligible'
export interface StudentAccountTarget {
  maskedStudentNumber: string
  state: TargetState
  canReset: boolean
  canRebind: boolean
  canRevoke: boolean
}
export interface StudentResetReceipt {
  expiresAt: number
  resetCredential?: string
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeAdminStudentNumber(value: string) {
  return value.trim().toUpperCase()
}

export function createStudentAccountAdmin(transport: CloudTransport = cloudTransport) {
  async function call(action: string, input: unknown) {
    const response = await transport(action, input)
    if (!record(response) || typeof response.ok !== 'boolean')
      throw apiError('INVALID_RESPONSE')
    if (!response.ok) {
      if (!record(response.error) || typeof response.error.code !== 'string')
        throw apiError('INVALID_RESPONSE')
      throw apiError(response.error.code)
    }
    if (!record(response.data))
      throw apiError('INVALID_RESPONSE')
    return response.data
  }

  return {
    async canManage() {
      const result = await call('getStudentAccountAdminAccess', {})
      if (typeof result.canManage !== 'boolean')
        throw apiError('INVALID_RESPONSE')
      return result.canManage
    },
    async find(studentNumber: string): Promise<StudentAccountTarget> {
      const result = await call('getStudentAccountResetTarget', { studentNumber })
      const { state, maskedStudentNumber, canReset, canRebind, canRevoke } = result
      if ((state !== 'ready' && state !== 'not_activated' && state !== 'unbound' && state !== 'ineligible')
        || typeof maskedStudentNumber !== 'string' || !/^[A-Z0-9]*\*{4}[A-Z0-9]*$/i.test(maskedStudentNumber)
        || typeof canReset !== 'boolean' || (canRebind !== undefined && typeof canRebind !== 'boolean') || (canRevoke !== undefined && typeof canRevoke !== 'boolean')) {
        throw apiError('INVALID_RESPONSE')
      }
      return { state, maskedStudentNumber, canReset, canRebind: canRebind === true, canRevoke: canRevoke === true }
    },
    async issue(studentNumber: string, reason: ResetReason, requestId: string, allowRebind: boolean): Promise<StudentResetReceipt> {
      const result = await call('issueStudentAccountResetCredential', { studentNumber, reason, requestId, ...(allowRebind ? { allowRebind: true } : {}) })
      const { issuedAt, expiresAt, alreadyIssued, resetCredential } = result
      if (typeof issuedAt !== 'number' || !Number.isSafeInteger(issuedAt)
        || typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= issuedAt
        || (alreadyIssued !== true && alreadyIssued !== false)
        || (alreadyIssued ? resetCredential !== undefined : typeof resetCredential !== 'string' || !/^[\w-]{24}$/.test(resetCredential))) {
        throw apiError('INVALID_RESPONSE')
      }
      return { expiresAt, resetCredential: typeof resetCredential === 'string' ? resetCredential : undefined }
    },
    async revoke(studentNumber: string, reason: RevokeReason, requestId: string) {
      const result = await call('revokeStudentAccountAccess', { studentNumber, reason, requestId })
      if (result.revoked !== true)
        throw apiError('INVALID_RESPONSE')
    },
  }
}
