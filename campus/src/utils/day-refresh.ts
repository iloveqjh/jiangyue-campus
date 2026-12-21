import { onScopeDispose, watch } from 'vue'
import { nextShanghaiMidnight } from './spark-days'

// 校园日期按北京时间切换，本机课表的校历跟随设备时区。
// 页面可见时只等下一次零点，恢复或切换课表来源时重新对时。
export function useDayRefresh(refresh: () => void, useLocalDate?: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined
  function stop() {
    clearTimeout(timer)
    timer = undefined
  }
  function start() {
    stop()
    const now = Date.now()
    const midnight = useLocalDate?.() ? new Date(now).setHours(24, 0, 0, 0) : nextShanghaiMidnight(now)
    timer = setTimeout(rollover, midnight - now)
  }
  function rollover() {
    start()
    refresh()
  }
  if (useLocalDate) {
    watch(useLocalDate, () => {
      if (timer !== undefined)
        rollover()
    })
  }
  onScopeDispose(stop)
  return { start, stop }
}
