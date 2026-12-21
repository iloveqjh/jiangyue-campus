import type { ModerationOutcome, TextModerationAdapter } from './moderation'

// Scenario control is independent of submitted content. Used only by Local.
export function createLocalModerationMock(initialOutcome: unknown = 'pass'): TextModerationAdapter & { setOutcome: (outcome: ModerationOutcome) => void } {
  let outcome = initialOutcome
  return {
    async check() {
      return ['pass', 'review', 'risky', 'error'].includes(outcome as string) ? outcome as ModerationOutcome : 'error'
    },
    setOutcome(next) { outcome = next },
  }
}
