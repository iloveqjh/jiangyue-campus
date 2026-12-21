const capabilityLifetimeMs = 15_000
let cached: { scope: string, response: Promise<unknown>, until: number } | undefined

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
  if (cached?.scope === scope && cached.until > Date.now())
    return cached.response
  const entry = { scope, response: request(), until: Infinity }
  function clearEntry() {
    if (cached === entry)
      cached = undefined
  }
  entry.response = entry.response.then((envelope) => {
    if (reusable(envelope))
      entry.until = Date.now() + capabilityLifetimeMs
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
