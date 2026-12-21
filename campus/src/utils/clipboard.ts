export type ClipboardResult = { ok: true } | { ok: false, reason: 'empty' | 'unavailable' | 'failed' }

type ClipboardWriter = (value: string) => void | Promise<void>
interface ClipboardOptions {
  write?: ClipboardWriter | null
}
// Replaced by the uni-app compiler for each target.
// eslint-disable-next-line node/prefer-global/process
const weixinClipboard = process.env.UNI_PLATFORM === 'mp-weixin'

function nativeWriter(): ClipboardWriter | undefined {
  // #ifdef H5
  if (typeof window !== 'undefined') {
    const clipboard = window.navigator.clipboard
    return clipboard?.writeText ? value => clipboard.writeText(value) : undefined
  }
  // #endif
  if (typeof uni !== 'undefined' && typeof uni.setClipboardData === 'function') {
    return value => new Promise((resolve, reject) => {
      uni.setClipboardData({ data: value, showToast: weixinClipboard, success: () => resolve(), fail: reject })
    })
  }
}

export async function copyText(value: string | undefined, options: ClipboardOptions = {}): Promise<ClipboardResult> {
  if (!value?.trim())
    return { ok: false, reason: 'empty' }
  try {
    const write = options.write === undefined ? nativeWriter() : options.write
    if (!write)
      return { ok: false, reason: 'unavailable' }
    await write(value)
    return { ok: true }
  }
  catch {
    return { ok: false, reason: 'failed' }
  }
}

function startBrowserCopy(confirmed: Promise<string | undefined>, isCurrent: () => boolean): Promise<ClipboardResult> | undefined {
  // #ifdef H5
  if (typeof window !== 'undefined' && typeof ClipboardItem === 'function') {
    const clipboard = window.navigator.clipboard
    if (clipboard?.write) {
      // Start within the tap. The browser receives text only if the read and
      // the current view still authorize it when the item data is resolved.
      const data = confirmed.then((value) => {
        if (!value?.trim() || !isCurrent())
          throw new Error('Clipboard content unavailable')
        return new Blob([value], { type: 'text/plain' })
      })
      // A browser may reject the write without consuming the item.
      void data.catch(() => undefined)
      try {
        return clipboard.write([new ClipboardItem({ 'text/plain': data })])
          .then(() => ({ ok: true }), () => ({ ok: false, reason: 'failed' }))
      }
      catch {
        return Promise.resolve({ ok: false, reason: 'failed' })
      }
    }
  }
  // #endif
}

const feedback = {
  empty: '没有可复制的文字',
  unavailable: '当前无法使用剪贴板',
  failed: '复制失败，请重试',
}

// One action per view suppresses repeated taps during a read or feedback.
export function createCopyAction() {
  let pending = false
  let lastFeedback = -Infinity
  return async (source: string | undefined | (() => Promise<string | undefined>), isCurrent = () => true) => {
    if (pending || Date.now() - lastFeedback < 500 || !isCurrent())
      return
    pending = true
    try {
      let value: string | undefined
      let browserCopy: Promise<ClipboardResult> | undefined
      if (typeof source === 'function') {
        const confirmed = Promise.resolve().then(() => isCurrent() ? source() : undefined).catch(() => undefined)
        browserCopy = startBrowserCopy(confirmed, isCurrent)
        value = await confirmed
        if (!isCurrent())
          return
        if (value === undefined) {
          lastFeedback = Date.now()
          uni.showToast({ title: '内容已变更或暂时无法确认', icon: 'none' })
          return
        }
      }
      else {
        value = source
      }
      const result = await (browserCopy && value?.trim() ? browserCopy : copyText(value))
      if (!isCurrent())
        return
      lastFeedback = Date.now()
      // WeChat provides its own success feedback, regardless of showToast.
      if (!result.ok || !weixinClipboard)
        uni.showToast({ title: result.ok ? '已复制' : feedback[result.reason], icon: 'none' })
    }
    finally {
      pending = false
    }
  }
}
