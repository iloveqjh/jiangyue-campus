import { onScopeDispose } from 'vue'
import { nextShanghaiMidnight } from '../../utils/spark-days'

// 周边资料按校园日期生效与到期，前台只需在北京时间换日时重读。
export function useNearbyDayRefresh(refresh: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  function stop() {
    clearTimeout(timer)
    timer = undefined
  }
  function start() {
    stop()
    const now = Date.now()
    timer = setTimeout(() => {
      start()
      refresh()
    }, nextShanghaiMidnight(now) - now)
  }
  onScopeDispose(stop)
  return { start, stop }
}
