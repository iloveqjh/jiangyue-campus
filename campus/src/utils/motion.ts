import { computed, ref } from 'vue'

const preference = 'nanyue:reduce-motion'
const manual = ref(false)
export const systemQuiet = ref(false)
export const reducedMotion = computed(() => manual.value || systemQuiet.value)

// Native tab pages have distinct custom-tab-bar instances. Only share preferences
// and the resulting dot, never account data or any of the inbox contents.
export function updateDock(patch: { dot?: boolean, quiet?: boolean, suspend?: boolean }) {
  // #ifdef MP-WEIXIN
  if (typeof getApp === 'function' && typeof getCurrentPages === 'function') {
    const app = getApp() as { jyDock?: typeof patch } | undefined
    if (app) {
      Object.assign(app.jyDock ??= {}, patch)
      const pages = getCurrentPages()
      const current = pages[pages.length - 1] as { getTabBar?: () => { updateDock?: () => void } }
      current?.getTabBar?.()?.updateDock?.()
      return true
    }
  }
  // #endif
  return false
}

// #ifdef H5
let media: MediaQueryList | undefined
// #endif
export function syncMotion() {
  try {
    manual.value = uni.getStorageSync(preference) === true
  }
  catch { /* keep the current preference while storage is unavailable */ }
  // #ifdef H5
  if (!media && typeof window !== 'undefined' && window.matchMedia) {
    media = window.matchMedia('(prefers-reduced-motion: reduce)')
    systemQuiet.value = media.matches
    media.addEventListener?.('change', e => systemQuiet.value = e.matches)
  }
  // #endif
  updateDock({ quiet: reducedMotion.value, suspend: false })
}

export function toggleMotion() {
  if (systemQuiet.value)
    return
  const next = !manual.value
  try {
    uni.setStorageSync(preference, next)
    manual.value = next
  }
  catch {
    uni.showToast({ title: '设置未保存，请重试', icon: 'none' })
    return
  }
  updateDock({ quiet: next })
}
