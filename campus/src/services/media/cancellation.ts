type AbortListener = () => void

export interface MediaAbortSignal {
  readonly aborted: boolean
  throwIfAborted: () => void
  addEventListener: (type: 'abort', listener: AbortListener, options: { once: true }) => void
  removeEventListener: (type: 'abort', listener: AbortListener) => void
}

export interface MediaAbortController {
  readonly signal: MediaAbortSignal
  abort: () => void
}

export function createMediaAbortController(): MediaAbortController {
  if (typeof AbortController === 'function') {
    const controller = new AbortController()
    if (typeof controller.signal.throwIfAborted === 'function')
      return controller
  }

  // The mini-program JS engine may lack the browser cancellation API.
  // Media operations only use synchronous checks and one-shot listeners.
  let aborted = false
  const listeners = new Set<AbortListener>()
  return {
    signal: {
      get aborted() { return aborted },
      throwIfAborted() {
        if (aborted)
          throw Object.assign(new Error('Media operation cancelled'), { name: 'AbortError' })
      },
      addEventListener(_type, listener) {
        if (!aborted)
          listeners.add(listener)
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener)
      },
    },
    abort() {
      if (aborted)
        return
      aborted = true
      for (const listener of listeners) {
        listeners.delete(listener)
        listener()
      }
    },
  }
}
