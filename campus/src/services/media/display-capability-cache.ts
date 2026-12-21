const capabilityLifetimeMs = 15_000
interface CapabilityEntry { scope: string, response: Promise<unknown>, receivedAt?: number }
let cached: CapabilityEntry | undefined

export interface MediaDisplayScope {
  backendEnvironment: string
  currentUser?: { id: string }
  accountRevision: number
}

export function invalidateDisplayCapabilities() {
  cached = undefined
}

export function readScopedDisplayCapabilities(
  context: MediaDisplayScope,
  request: () => Promise<unknown>,
  reusable: (envelope: unknown) => boolean,
) {
  const scope = JSON.stringify([context.backendEnvironment, context.currentUser?.id, context.accountRevision])
  if (cached?.scope === scope) {
    const age = cached.receivedAt === undefined ? 0 : Date.now() - cached.receivedAt
    if (age >= 0 && age < capabilityLifetimeMs)
      return cached.response
  }
  const entry: CapabilityEntry = { scope, response: request() }
  function clearEntry() {
    if (cached === entry)
      cached = undefined
  }
  entry.response = entry.response.then((envelope) => {
    if (reusable(envelope))
      entry.receivedAt = Date.now()
    else
      clearEntry()
    return envelope
  }, (error) => {
    clearEntry()
    throw error
  })
  cached = entry
  return entry.response
}
