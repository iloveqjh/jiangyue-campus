const dwellMs = 200
const retainedRows = 3
let flight: Promise<void> | undefined

export function createDiscussionPhotoPreviews(
  read: (id: string) => Promise<string[]>,
  update: (rows: Map<string, string[]>) => void,
  canRead: (id: string) => boolean,
) {
  const visible = new Map<string, { since: number }>()
  const attempted = new Set<string>()
  const photos = new Map<string, string[]>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let waiting = false
  let stopped = false
  let session = 0

  function schedule() {
    clearTimeout(timer)
    if (stopped)
      return
    const replaceable = [...photos.keys()].find(id => !visible.has(id))
    if (photos.size >= retainedRows && !replaceable)
      return
    const next = [...visible].find(([id]) => !attempted.has(id) && canRead(id))
    if (!next)
      return
    if (flight) {
      if (!waiting) {
        waiting = true
        void flight.then(() => {
          waiting = false
          schedule()
        })
      }
      return
    }
    const [id, slot] = next
    timer = setTimeout(() => {
      if (flight || visible.get(id) !== slot || !canRead(id)) {
        schedule()
        return
      }
      flight = load(id, slot, session).finally(() => {
        flight = undefined
        schedule()
      })
    }, Math.max(0, slot.since + dwellMs - Date.now()))
  }

  async function load(id: string, slot: { since: number }, scope: number) {
    try {
      const urls = await read(id)
      if (visible.get(id) !== slot || !canRead(id))
        return
      if (!urls.length) {
        attempted.add(id)
        return
      }
      if (photos.size >= retainedRows) {
        const oldest = [...photos.keys()].find(item => !visible.has(item))
        if (!oldest)
          return
        photos.delete(oldest)
        attempted.delete(oldest)
      }
      attempted.add(id)
      photos.set(id, urls.slice(0, 2))
      update(new Map(photos))
    }
    catch (error) {
      // A transport deadline does not guarantee that the server stopped work.
      if (visible.get(id) === slot)
        attempted.add(id)
      if (scope === session && error && typeof error === 'object' && 'code' in error && error.code === 'NETWORK_ERROR')
        stopped = true
    }
  }

  function disconnect() {
    clearTimeout(timer)
    visible.clear()
  }

  return {
    schedule,
    disconnect,
    intersect(id: string, inView: boolean) {
      if (inView === visible.has(id))
        return
      if (inView)
        visible.set(id, { since: Date.now() })
      else
        visible.delete(id)
      schedule()
    },
    forget(id: string) {
      visible.delete(id)
      attempted.add(id)
      if (photos.delete(id))
        update(new Map(photos))
      schedule()
    },
    reset() {
      session++
      disconnect()
      attempted.clear()
      stopped = false
      if (photos.size) {
        photos.clear()
        update(new Map())
      }
    },
  }
}
