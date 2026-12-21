import type { MediaReadPort, PostMediaItem } from './view'

const lifetimeMs = 15_000
const maxGalleries = 3
interface ParkedRead {
  port: MediaReadPort
  policy: string
  expiresAt: number
  timer: ReturnType<typeof setTimeout>
  release: () => void
}

let foreground = true
let targetScope: string | undefined
let heldCover: { scope: string, invalidate: () => void } | undefined
let finishPostNavigation: (() => void) | undefined
const parked = new Map<string, ParkedRead>()

export function setMediaNavigationTarget(scope?: string) {
  targetScope = scope
}

export function beginPostNavigation() {
  if (finishPostNavigation)
    return
  function finish() {
    if (finishPostNavigation === finish)
      finishPostNavigation = undefined
  }
  finishPostNavigation = finish
  return finish
}

export function discardNavigationRead(scope: string) {
  const entry = parked.get(scope)
  if (entry) {
    parked.delete(scope)
    clearTimeout(entry.timer)
    entry.release()
  }
}

export function setMediaNavigationForeground(value: boolean) {
  foreground = value
  if (!value) {
    targetScope = undefined
    heldCover?.invalidate()
    for (const scope of parked.keys()) discardNavigationRead(scope)
  }
}

export function holdNavigationCover(scope: string, onExpire: () => void) {
  if (!foreground || scope !== targetScope || heldCover)
    return
  const expiresAt = Date.now() + lifetimeMs
  const entry = { scope, invalidate }
  const timer = setTimeout(invalidate, lifetimeMs)
  heldCover = entry

  function release() {
    if (heldCover === entry) {
      heldCover = undefined
      clearTimeout(timer)
    }
  }

  function invalidate() {
    if (heldCover !== entry)
      return
    release()
    onExpire()
  }

  return { valid: () => heldCover === entry && Date.now() < expiresAt, release }
}

export function parkNavigationRead(scope: string, policy: string, port: MediaReadPort, items?: readonly PostMediaItem[]) {
  if (!foreground)
    return
  const selected = scope === targetScope
  const release = port.retainNavigationFiles?.(selected && heldCover?.scope !== scope, selected ? items : undefined)
  if (!release)
    return
  discardNavigationRead(scope)
  if (parked.size >= maxGalleries)
    discardNavigationRead(parked.keys().next().value!)
  const expiresAt = Date.now() + lifetimeMs
  const timer = setTimeout(discardNavigationRead, lifetimeMs, scope)
  parked.set(scope, { port, policy, expiresAt, timer, release })
}

export function findNavigationRead(scope: string, policy?: string) {
  const entry = parked.get(scope)
  if (entry && ((policy !== undefined && entry.policy !== policy) || entry.expiresAt <= Date.now())) {
    discardNavigationRead(scope)
    return
  }
  return entry?.port
}

export function findRecentNavigationRead(scope: string) {
  const port = findNavigationRead(scope)
  const entry = parked.get(scope)
  if (port && entry)
    return { scope, policy: entry.policy, port }
}
