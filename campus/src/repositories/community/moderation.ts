import type { PostInput } from '../../types/community'
import { CommunityApiError } from './contract'

export type ModerationOutcome = 'pass' | 'review' | 'risky' | 'error'
export interface ModerationRequest { kind: 'post' | 'comment' | 'reply', content: string }
export interface TextModerationAdapter { check: (request: ModerationRequest) => Promise<ModerationOutcome> }

export const MODERATION_MESSAGES = {
  CONTENT_REJECTED: '这段内容暂时无法发布，请调整后再试。',
  MODERATION_UNAVAILABLE: '暂时无法检查内容，请稍后重试。',
} as const

export async function assertPublishable(adapter: TextModerationAdapter, request: ModerationRequest): Promise<void> {
  let result: ModerationOutcome
  try {
    result = await adapter.check(request)
  }
  catch { result = 'error' }
  if (result === 'pass')
    return
  const code = result === 'review' || result === 'risky' ? 'CONTENT_REJECTED' : 'MODERATION_UNAVAILABLE'
  throw new CommunityApiError(code, MODERATION_MESSAGES[code])
}

export function postText(input: PostInput): string {
  return [input.content, input.location, input.eventTime, input.reward, input.deadline, input.context?.title].filter(Boolean).join('\n')
}
