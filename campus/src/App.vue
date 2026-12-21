<script setup lang="ts">
import { onHide, onShow } from '@dcloudio/uni-app'
import { ref, watch } from 'vue'
import { invalidateDisplayCapabilities } from './services/media/display-capability-cache'
import { setMediaNavigationForeground } from './services/media/navigation-reads'
import { useCampusAccount } from './stores/campus-account'
import { useMessagesStore } from './stores/messages'
import { useProposalReviewBadge } from './stores/proposal-review-badge'

const account = useCampusAccount()
const foreground = ref(false)
const studentSessionRecheckInterval = 30000

// Even a student whose timetable has not been published can have a live session.
// Check that session without fetching the timetable again.
watch(() => foreground.value && account.schoolSession && !!account.identity && !account.checking && !account.submitting, (enabled, _, onCleanup) => {
  if (!enabled)
    return
  let active = true
  let timer = setTimeout(recheck, studentSessionRecheckInterval)
  onCleanup(() => {
    active = false
    clearTimeout(timer)
  })

  async function recheck() {
    await account.recheckStudentSession(() => active)
    if (active)
      timer = setTimeout(recheck, studentSessionRecheckInterval)
  }
}, { flush: 'sync' })

// Refresh on every app foreground, including first entry through a shared detail.
onShow(() => {
  foreground.value = true
  setMediaNavigationForeground(true)
  useProposalReviewBadge().setForeground(true)
  void useMessagesStore().refreshOnForeground()
})
onHide(() => {
  foreground.value = false
  setMediaNavigationForeground(false)
  useProposalReviewBadge().setForeground(false)
  invalidateDisplayCapabilities()
})
</script>

<style>
page {
  --ny-ink: #241a30;
  --ny-ink-secondary: #635c6e;
  --ny-ink-tertiary: #71687d;
  --ny-paper: #f8f7fa;
  --ny-surface: #fff;
  --ny-surface-tint: #f1edf7;
  --ny-line: #e8e3ed;
  --ny-brand-purple: #54398c;
  --ny-brand-pink: #ca5599;
  --ny-purple: #54398c;
  --ny-purple-deep: #402b6b;
  --ny-magenta: #a83878;
  --ny-magenta-tint: #faedf5;
  --ny-on-brand: #fff;
  --ny-on-brand-muted: #eee4f7;
  --ny-danger: #ac3550;
  --ny-warning: #886126;
  --ny-success: #347469;
  --ny-radius-sm: 8rpx;
  --ny-radius-md: 11px;
  --ny-radius-lg: 16px;
  --ny-page-gutter: 16px;
  --wot-primary-6: var(--ny-purple);
  --wot-primary-7: var(--ny-purple-deep);
  --wot-primary-1: var(--ny-surface-tint);
  --wot-button-primary-bg: var(--ny-purple);
  --wot-button-primary-color: var(--ny-purple);
  --wot-popup-bg: var(--ny-surface);
  background: var(--ny-paper);
  color: var(--ny-ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 28rpx;
  font-variant-numeric: tabular-nums;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}
button { box-sizing: border-box; border-radius: var(--ny-radius-md); font-weight: 600; }
button::after { border: 0; }
/* #ifdef H5 */
uni-button::after { border: 0; }
uni-page-body { min-height: calc(100vh - var(--window-top, 0px) - var(--window-bottom, 0px)); }
uni-button:focus-visible, [role="button"]:focus-visible { outline: 2px solid var(--ny-purple); outline-offset: -2px; }
uni-input:focus-within.ny-field, uni-textarea:focus-within.ny-field { border-color: var(--ny-purple); }
/* #endif */
input, textarea { caret-color: var(--ny-purple); }
button[disabled] { opacity: .64; }
.ny-button, .ny-button-secondary { display: flex; align-items: center; justify-content: center; gap: 12rpx; min-height: 46px; margin: 0; padding: 11px 16px; border-radius: var(--ny-radius-md); background: var(--ny-purple); color: #fff; font-size: 15px; font-weight: 600; line-height: 1.5; }
.ny-button-secondary { background: var(--ny-surface-tint); color: var(--ny-purple); }
.ny-button-accent, .ny-button-accent[disabled] { background: var(--ny-magenta); color: #fff; }
.ny-link { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; background: transparent; color: var(--ny-purple); font-size: 14px; line-height: 1.4; }
.ny-field { box-sizing: border-box; width: 100%; min-height: 46px; padding: 10px 12px; border: 1px solid var(--ny-line); border-radius: var(--ny-radius-md); background: var(--ny-surface); color: var(--ny-ink); font-size: 15px; }
.ny-section-caption { display: block; color: var(--ny-ink-secondary); font-size: 22rpx; letter-spacing: 2rpx; }
.ny-pressed { opacity: .65; }
@media (prefers-color-scheme: dark) {
  page {
    --ny-ink: #f4eef8;
    --ny-ink-secondary: #c6bbd0;
    --ny-ink-tertiary: #a497b0;
    --ny-paper: #17131d;
    --ny-surface: #211b29;
    --ny-surface-tint: #332a41;
    --ny-line: #41374b;
    --ny-purple: #c5b1ef;
    --ny-purple-deep: #e1d4f4;
    --ny-magenta: #efa4d0;
    --ny-magenta-tint: #3b2738;
    --ny-danger: #ff9ab0;
    --ny-warning: #e1bd81;
    --ny-success: #8dcdbb;
    --wot-button-main-color: #241332;
  }
  .ny-button, .ny-button-accent { color: #241332; }
}
button.ny-button[disabled], button.ny-button-accent[disabled], button.ny-button-secondary[disabled] { opacity: 1; color: var(--ny-ink-secondary); background: var(--ny-surface-tint); }
</style>
