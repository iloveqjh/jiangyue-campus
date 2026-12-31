<script setup lang="ts">
import { onHide, onShow } from '@dcloudio/uni-app'
import { ref, watch } from 'vue'
// #ifdef H5
import { useRouter } from 'vue-router'
// #endif
import { invalidateDisplayCapabilities } from './services/media/display-capability-cache'
import { setMediaNavigationForeground } from './services/media/navigation-reads'
import { useCampusAccount } from './stores/campus-account'
import { useMessagesStore } from './stores/messages'
import { useProposalReviewBadge } from './stores/proposal-review-badge'
// #ifdef H5
import { installWebDock } from './utils/dock-h5'
// #endif
import { syncMotion, updateDock } from './utils/motion'

// #ifdef H5
if (typeof document !== 'undefined')
  installWebDock(useRouter())
// #endif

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
  syncMotion()
  foreground.value = true
  setMediaNavigationForeground(true)
  useProposalReviewBadge().setForeground(true)
  void useMessagesStore().refreshOnForeground()
})
onHide(() => {
  updateDock({ suspend: true })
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
  --ny-motion-fast: 100ms;
  --ny-motion-slide: 165ms;
  --ny-motion-ease: cubic-bezier(.22, .75, .25, 1);
  --ny-motion-out: cubic-bezier(0, 0, .3, 1);
  --ny-dock: 0px;
  /* #ifdef MP-WEIXIN */
  --ny-dock: 72px;
  /* #endif */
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
.jy-dock { --jy-ring: #eae3fb; --jy-echo: #edb6d8; --jy-edge: #e8e3ed; --jy-ink: #675d71; --jy-pick: #54398c; touch-action: none; user-select: none; -webkit-touch-callout: none; }
.jy-dock::before, .jy-dock::after { content: ""; position: absolute; left: 0; top: 7px; width: 20%; height: 56px; border: 4px solid transparent; border-block-width: 0; box-sizing: border-box; pointer-events: none; border-radius: 22px; background: var(--jy-ring) padding-box; transform: translate3d(var(--jy-left, 0%), 0, 0); transition: transform var(--jy-duration, 0ms) cubic-bezier(.22,.75,.25,1); }
.jy-dock::before { background-color: var(--jy-echo); transition-timing-function: cubic-bezier(.29,.69,.28,1); }
.jy-dock.jy-drag::before { transition-duration: 46ms; }
.jy-dock .uni-tabbar-border { background-color: var(--jy-edge) !important; }
.jy-dock .uni-tabbar__item { position: relative; z-index: 1; cursor: pointer; border-radius: 20px; }
.jy-dock .uni-tabbar__item:focus-visible { outline: 2px solid var(--jy-pick); outline-offset: -4px; }
.jy-dock .uni-tabbar__icon { margin: 0; transition: transform 110ms ease-out; pointer-events: none; }
.jy-dock .uni-tabbar__icon img { pointer-events: none; -webkit-user-drag: none; }
.jy-dock .uni-tabbar__label { font-weight: 550; line-height: 16px; color: var(--jy-ink) !important; }
.jy-dock [aria-current="page"] .uni-tabbar__label, .jy-dock .jy-near .uni-tabbar__label { color: var(--jy-pick) !important; font-weight: 700; }
.jy-dock .jy-down .uni-tabbar__icon { transform: scale(.94); }
.jy-dock .jy-near .uni-tabbar__icon { transform: translateY(-2px) scale(1.08); }
.jy-dock .uni-tabbar__reddot { background: #bf2d78; border: 1px solid #fff; }
/* Keep the press on the wrapper. Only the image lands, so both transforms can be interrupted independently. */
.jy-land[data-slot="0"] .uni-tabbar__icon img { animation: jy-roof 235ms ease-out; }
.jy-land[data-slot="1"] .uni-tabbar__icon img { animation: jy-say 245ms ease-out; }
.jy-land[data-slot="2"] .uni-tabbar__icon img { animation: jy-plus 245ms ease-out; }
.jy-land[data-slot="3"] .uni-tabbar__icon img { animation: jy-moon 265ms ease-out; }
.jy-land[data-slot="4"] .uni-tabbar__icon img { animation: jy-head 220ms ease-out; }
@keyframes jy-roof { 12% { transform: translateY(1px); } 48% { transform: translateY(-2.7px); } 82% { transform: translateY(.6px); } }
@keyframes jy-say { 34% { transform: rotate(-9deg) translateY(-2px); } 68% { transform: rotate(3deg); } }
@keyframes jy-plus { 40% { transform: rotate(20deg) scale(1.08); } 80% { transform: rotate(-3deg); } }
@keyframes jy-moon { 35% { transform: translateY(-2px) rotate(-13deg); } 75% { transform: rotate(4deg); } }
@keyframes jy-head { 48% { transform: translateY(-2px) scale(1.09); } }
.jy-dock.jy-quiet::before, .jy-dock.jy-quiet::after { transition: none; }
.jy-dock .jy-down .uni-tabbar__icon img, .jy-quiet .uni-tabbar__item .uni-tabbar__icon img { animation: none; }
.jy-quiet .uni-tabbar__item .uni-tabbar__icon { transform: none; transition: none; }
.jy-quiet .jy-down, .jy-quiet .jy-near { background: var(--jy-ring); }
@media (prefers-color-scheme: dark) {
  .jy-dock { --jy-ring: #493764; --jy-echo: #974975; --jy-edge: #41374b; --jy-ink: #c6bbd0; --jy-pick: #e1d4f4; }
}
/* #endif */
input, textarea { caret-color: var(--ny-purple); }
button[disabled] { opacity: .64; }
.ny-button, .ny-button-secondary { display: flex; align-items: center; justify-content: center; gap: 12rpx; min-height: 46px; margin: 0; padding: 11px 16px; border-radius: var(--ny-radius-md); background: var(--ny-purple); color: #fff; font-size: 15px; font-weight: 600; line-height: 1.5; }
.ny-button-secondary { background: var(--ny-surface-tint); color: var(--ny-purple); }
.ny-button-accent, .ny-button-accent[disabled] { background: var(--ny-magenta); color: #fff; }
.ny-link { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; background: transparent; color: var(--ny-purple); font-size: 14px; line-height: 1.4; }
.ny-field { box-sizing: border-box; width: 100%; min-height: 46px; padding: 10px 12px; border: 1px solid var(--ny-line); border-radius: var(--ny-radius-md); background: var(--ny-surface); color: var(--ny-ink); font-size: 15px; }
.ny-section-caption { display: block; color: var(--ny-ink-secondary); font-size: 22rpx; letter-spacing: 2rpx; }
.ny-pressed, button.button-hover { opacity: .78; }
.ny-button, .ny-button-secondary, .ny-link, .ny-field { transition: background-color var(--ny-motion-fast), border-color var(--ny-motion-fast), opacity var(--ny-motion-fast); }
.ny-field:focus { border-color: var(--ny-purple); }
@keyframes ny-enter { from { opacity: .65; transform: translateY(5px); } to { opacity: 1; transform: translateY(0); } }
.ny-enter { animation: ny-enter var(--ny-motion-slide) var(--ny-motion-out); }
@keyframes ny-wait { from { opacity: 0; } to { opacity: 1; } }
.ny-await { animation: ny-wait 1ms linear 155ms backwards; }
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
