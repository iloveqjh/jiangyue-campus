export interface SubscriptionScope {
  eventKind: 'post_comment' | 'task_update'
  postId: string
}

export type ConsentOutcome = 'accept' | 'reject' | 'ban' | 'disabled' | 'error'
export type ConsentFeedback = ConsentOutcome | 'unavailable' | 'record-failed'

interface Challenge extends SubscriptionScope {
  templateId: string
  nonce: string
  expiresAt: number
}

export interface SubscriptionConsentPort {
  prepare: (scope: SubscriptionScope) => Promise<{ status: 'available', challenge: Challenge } | { status: 'unavailable' }>
  record: (input: SubscriptionScope & { nonce: string, outcome: ConsentOutcome }) => Promise<{ status: 'recorded', outcome: ConsentOutcome } | { status: 'unavailable' }>
  revoke: (scope: SubscriptionScope) => Promise<{ status: 'revoked' } | { status: 'unavailable' }>
}

export type SubscriptionPrompt = (templateId: string) => Promise<ConsentOutcome>

export interface SubscriptionOffer {
  request: () => Promise<ConsentFeedback>
  stop: () => Promise<boolean>
}

export async function prepareSubscriptionOffer(
  scope: SubscriptionScope,
  port: SubscriptionConsentPort | null,
  prompt: SubscriptionPrompt | null,
  isCurrent: () => boolean,
): Promise<SubscriptionOffer | null> {
  if (!port || !prompt || !isCurrent())
    return null
  const target = { eventKind: scope.eventKind, postId: scope.postId }
  try {
    const offer = await port.prepare(target)
    if (offer.status !== 'available' || !isCurrent())
      return null
    const { challenge } = offer
    if (challenge.eventKind !== target.eventKind || challenge.postId !== target.postId
      || !/^[\w-]{1,128}$/.test(challenge.templateId) || !/^[\w-]{1,100}$/.test(challenge.nonce)
      || !Number.isSafeInteger(challenge.expiresAt) || challenge.expiresAt <= Date.now()) {
      return null
    }

    let requested = false
    let stopped = false
    const { templateId, nonce, expiresAt } = challenge
    return {
      async request() {
        if (requested || stopped || !isCurrent() || expiresAt <= Date.now())
          return 'unavailable'
        requested = true
        let outcome: ConsentOutcome
        try {
          // Call synchronously in the click stack before the first await.
          outcome = await prompt(templateId)
        }
        catch {
          outcome = 'error'
        }
        if (stopped || !isCurrent())
          return 'unavailable'
        try {
          const result = await port.record({ ...target, nonce, outcome })
          if (stopped || !isCurrent())
            return 'unavailable'
          return result.status === 'recorded' && result.outcome === outcome ? outcome : 'record-failed'
        }
        catch {
          return 'record-failed'
        }
      },
      async stop() {
        if (!isCurrent())
          return false
        stopped = true
        try {
          return (await port.revoke(target)).status === 'revoked' && isCurrent()
        }
        catch {
          return false
        }
      },
    }
  }
  catch {
    // The originating community action has already succeeded.
    return null
  }
}

export function getWeChatSubscriptionPrompt(backend: 'local' | 'cloud'): SubscriptionPrompt | null {
  if (backend !== 'cloud' || typeof wx === 'undefined' || typeof wx.requestSubscribeMessage !== 'function')
    return null
  return templateId => new Promise((resolve) => {
    wx.requestSubscribeMessage({
      tmplIds: [templateId],
      success(result) {
        const choice = result[templateId]
        resolve(choice === 'accept' || choice === 'reject' || choice === 'ban' ? choice : 'error')
      },
      fail: error => resolve(error.errCode === 20004 ? 'disabled' : 'error'),
    })
  })
}
