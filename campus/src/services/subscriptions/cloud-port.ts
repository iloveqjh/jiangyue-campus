import type { CloudTransport } from '../../repositories/community/runtime'
import type { ConsentOutcome, SubscriptionConsentPort, SubscriptionScope } from './consent'
import { apiError, cloudTransport } from '../../repositories/community/runtime'

const outcomes = new Set(['accept', 'reject', 'ban', 'disabled', 'error'])
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const validId = (value: unknown, max = 100): value is string => typeof value === 'string' && value.length <= max && /^[\w-]+$/.test(value)

export interface CloudSubscriptionConsentPort extends SubscriptionConsentPort {
  getStatus: (scope: SubscriptionScope) => Promise<{ status: 'available', canRevoke: boolean } | { status: 'unavailable' }>
}

export function createCloudSubscriptionPort(transport: CloudTransport = cloudTransport): CloudSubscriptionConsentPort {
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
  function scope(input: SubscriptionScope) {
    if (!['post_comment', 'task_update'].includes(input.eventKind) || !validId(input.postId))
      throw apiError('INVALID_INPUT')
    return { eventKind: input.eventKind, postId: input.postId }
  }
  return {
    async getStatus(input) {
      const result = await call('getSubscriptionStatus', scope(input))
      if (result.status === 'unavailable')
        return { status: 'unavailable' }
      if (result.status !== 'available' || typeof result.canRevoke !== 'boolean')
        throw apiError('INVALID_RESPONSE')
      return { status: 'available', canRevoke: result.canRevoke }
    },
    async prepare(input) {
      const target = scope(input)
      const result = await call('prepareSubscription', target)
      if (result.status === 'unavailable')
        return { status: 'unavailable' }
      const challenge = result.challenge
      if (result.status !== 'available' || !record(challenge) || challenge.eventKind !== target.eventKind || challenge.postId !== target.postId
        || !validId(challenge.templateId, 128) || !validId(challenge.nonce) || !Number.isSafeInteger(challenge.expiresAt)) {
        throw apiError('INVALID_RESPONSE')
      }
      return { status: 'available', challenge: { ...target, templateId: challenge.templateId, nonce: challenge.nonce, expiresAt: challenge.expiresAt as number } }
    },
    async record(input) {
      const target = scope(input)
      if (!validId(input.nonce) || !outcomes.has(input.outcome))
        throw apiError('INVALID_INPUT')
      const result = await call('recordSubscription', { ...target, nonce: input.nonce, outcome: input.outcome })
      if (result.status === 'unavailable')
        return { status: 'unavailable' }
      if (result.status !== 'recorded' || result.outcome !== input.outcome)
        throw apiError('INVALID_RESPONSE')
      return { status: 'recorded', outcome: result.outcome as ConsentOutcome }
    },
    async revoke(input) {
      const result = await call('revokeSubscription', scope(input))
      if (result.status === 'unavailable')
        return { status: 'unavailable' }
      if (result.status !== 'revoked')
        throw apiError('INVALID_RESPONSE')
      return { status: 'revoked' }
    },
  }
}
