import type { MediaAbortController, MediaAbortSignal } from './cancellation'
import { createMediaAbortController } from './cancellation'

export interface PostMediaItem {
  id: string
  width: number
  height: number
  mime: string
  originalAvailable?: true
}

export function postMediaLayout(items: readonly PostMediaItem[]) {
  const count = items.length
  const columns = count <= 2 ? Math.max(1, count) : count === 4 ? 2 : 3
  const photo = count === 1 ? items[0] : undefined
  const ratio = photo?.width && photo.height ? photo.width / photo.height : 1
  return {
    columns,
    grid: {
      gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
      ...(photo && { width: ratio >= 1.2 ? '100%' : ratio < 0.85 ? '68%' : '80%' }),
    },
    cell: photo ? { paddingTop: `${Math.min(145, Math.max(40, 100 / ratio))}%` } : undefined,
    longPhoto: !!photo && ratio < 0.4,
  }
}

// Preserve recently viewed grids when scrolling back without retaining every post's files.
const offscreenGrids = new Set<() => void>()
export function setGridOffscreen(release: () => void, offscreen: boolean) {
  offscreenGrids.delete(release)
  if (offscreen) {
    offscreenGrids.add(release)
    if (offscreenGrids.size > 2)
      offscreenGrids.values().next().value?.()
  }
}

export type MediaVariant = 'thumb' | 'preview' | 'original'
export const mediaAccessErrors: ReadonlySet<string> = new Set([
  'MEDIA_UNAVAILABLE',
  'MEDIA_OBJECT_CHANGED',
  'MEDIA_ACCOUNT_UNAVAILABLE',
  'MEDIA_POST_CONFLICT',
  'MEDIA_DISABLED',
  'UNAUTHORIZED',
  'ACCOUNT_REQUIRED',
  'ACCOUNT_DELETING',
  'FORBIDDEN',
  'NOT_FOUND',
  'POST_HIDDEN',
  'POST_DELETED',
])
export interface MediaAccessRequest {
  postId: string
  assetId: string
  variant: MediaVariant
}

export interface MediaReadPort {
  independentThumbnails?: boolean
  revalidatePreviewFile?: boolean
  recheckDisplayed?: (input: MediaAccessRequest, path: string, signal: MediaAbortSignal) => Promise<void>
  retainForSave?: (path: string) => (() => void) | undefined
  retainNavigationFiles?: (verifyEarly?: boolean, selected?: readonly PostMediaItem[]) => (() => void) | undefined
  resolve: (input: MediaAccessRequest, signal: MediaAbortSignal) => Promise<{ locator: string }>
  download: (locator: string, signal: MediaAbortSignal, onProgress?: (percent: number) => void, grid?: boolean) => Promise<string>
  release: (path: string) => void
  saveToAlbum: (path: string, signal: MediaAbortSignal) => Promise<void>
}

const gridConcurrency = 3
let activeGridReads = 0
const waitingForGrid = new Set<() => void>()

interface MediaJob {
  assetId: string
  variant: MediaVariant
  grid: boolean
  run: () => void
  cancel: () => void
}

function errorCode(error: unknown) {
  return (error as { code?: string } | null)?.code
}

export function createMediaViewer(port: MediaReadPort) {
  const active = new Map<MediaAbortController, 'grid' | 'load' | 'save'>()
  const displayed = new Map<string, number>()
  const queue: MediaJob[] = []
  const running = new Set<MediaJob>()
  const saving = new Map<string, Promise<void>>()
  let albumDenied = false
  let epoch = 0

  async function download(input: MediaAccessRequest, signal: MediaAbortSignal, onProgress?: (percent: number) => void, grid = false) {
    signal.throwIfAborted()
    for (let attempt = 0; ; attempt++) {
      try {
        const grant = await port.resolve(input, signal)
        signal.throwIfAborted()
        const path = await port.download(grant.locator, signal, onProgress, grid)
        if (signal.aborted) {
          port.release(path)
          signal.throwIfAborted()
        }
        return path
      }
      catch (error) {
        if (signal.aborted || errorCode(error) !== 'MEDIA_LOCATOR_EXPIRED' || attempt)
          throw error
      }
    }
  }

  function advance() {
    waitingForGrid.delete(advance)
    // Visible cards share grid slots. An explicit read has its own slot;
    // serialize reads of any one asset because older grants replace each other.
    while (queue.length) {
      const activeJobs = [...running]
      const index = queue.findIndex(job =>
        (job.grid ? activeGridReads < gridConcurrency : activeJobs.every(activeJob => activeJob.grid))
        && !activeJobs.some(activeJob => activeJob.assetId === job.assetId),
      )
      if (index < 0) {
        if (activeGridReads >= gridConcurrency && queue.some(job => job.grid))
          waitingForGrid.add(advance)
        return
      }
      const [job] = queue.splice(index, 1)
      if (job.grid)
        activeGridReads++
      running.add(job)
      job.run()
    }
  }

  function operate<T>(input: MediaAccessRequest, kind: 'grid' | 'load' | 'save', callback: (signal: MediaAbortSignal, releaseReadSlot: () => void) => Promise<T>): Promise<T> {
    const controller = createMediaAbortController()
    active.set(controller, kind)
    return new Promise<T>((resolve, reject) => {
      const job = { assetId: input.assetId, variant: input.variant, grid: kind === 'grid', run, cancel: () => controller.abort() }
      function releaseReadSlot() {
        if (!running.delete(job))
          return
        if (job.grid) {
          activeGridReads--
          // A card with more tiles rejoins at the tail. Once the slot is
          // taken, leave the remaining cards in order for the next turn.
          for (const resume of waitingForGrid) {
            if (activeGridReads >= gridConcurrency)
              break
            resume()
          }
        }
        advance()
      }
      function cancel() {
        const index = queue.indexOf(job)
        if (index >= 0)
          queue.splice(index, 1)
        if (queue.length === 0)
          waitingForGrid.delete(advance)
        active.delete(controller)
        try {
          controller.signal.throwIfAborted()
        }
        catch (error) { reject(error) }
      }
      function run() {
        controller.signal.removeEventListener('abort', cancel)
        void (async () => {
          try {
            controller.signal.throwIfAborted()
            resolve(await callback(controller.signal, releaseReadSlot))
          }
          catch (error) { reject(error) }
          finally {
            active.delete(controller)
            releaseReadSlot()
          }
        })()
      }
      controller.signal.addEventListener('abort', cancel, { once: true })
      queue.push(job)
      advance()
    })
  }

  function load(input: MediaAccessRequest, onProgress?: (percent: number) => void, grid = input.variant === 'thumb') {
    return operate(input, grid ? 'grid' : 'load', async (signal) => {
      const path = await download(input, signal, onProgress, grid)
      if (signal.aborted) {
        port.release(path)
        signal.throwIfAborted()
      }
      displayed.set(path, (displayed.get(path) ?? 0) + 1)
      return path
    })
  }

  function prioritizePreview(assetId: string) {
    const queued = queue.find(job => job.grid && job.assetId === assetId)
    if (queued) {
      queued.cancel()
      return true
    }
    if (port.independentThumbnails) {
      // A direct private thumbnail is a single response with no continuation grant.
      const thumbnail = [...running].find(job => job.grid && job.variant === 'thumb' && job.assetId === assetId)
      if (thumbnail) {
        thumbnail.cancel()
        return true
      }
    }
    return false
  }

  function save(postId: string, assetId: string, variant: 'preview' | 'original' = 'original', onProgress?: (percent: number) => void, displayedPath?: string) {
    if (albumDenied)
      return Promise.reject(Object.assign(new Error('Album permission denied'), { code: 'MEDIA_ALBUM_DENIED' }))
    const key = JSON.stringify([postId, assetId, variant])
    const existing = saving.get(key)
    if (existing)
      return existing
    const requestedEpoch = epoch
    const input = { postId, assetId, variant }
    // A swipe can release the slide during authorization. Keep its file alive,
    // but only the independently authorized download may reach the album.
    const releaseDisplay = displayedPath && displayed.has(displayedPath) ? port.retainForSave?.(displayedPath) : undefined
    const result = operate(input, 'save', async (signal, releaseReadSlot) => {
      const path = await download(input, signal, onProgress)
      try {
        signal.throwIfAborted()
        onProgress?.(100)
        const nativeWrite = port.saveToAlbum(path, signal)
        // The album owns a file lease while WeChat handles its permission dialog.
        // Further reads can start as soon as the authorized file is handed over.
        releaseReadSlot()
        await nativeWrite
      }
      catch (error) {
        if (requestedEpoch === epoch && errorCode(error) === 'MEDIA_ALBUM_DENIED')
          albumDenied = true
        throw error
      }
      finally {
        port.release(path)
      }
    }).finally(() => {
      releaseDisplay?.()
      if (saving.get(key) === result)
        saving.delete(key)
    })
    saving.set(key, result)
    return result
  }

  function release(path: string) {
    const count = displayed.get(path)
    if (!count)
      return
    if (count === 1)
      displayed.delete(path)
    else
      displayed.set(path, count - 1)
    port.release(path)
  }

  function cancelLoads(keepGrid = false) {
    for (const [controller, kind] of active) {
      if (kind === 'load' || (kind === 'grid' && !keepGrid))
        controller.abort()
    }
  }

  function recheckGrid(input: MediaAccessRequest, path: string) {
    const recheck = port.recheckDisplayed
    if (!recheck || !displayed.has(path))
      return Promise.reject(Object.assign(new Error('Image no longer available'), { code: 'MEDIA_UNAVAILABLE' }))
    return operate(input, 'grid', signal => recheck(input, path, signal))
  }

  function cancelPending() {
    for (const controller of active.keys()) controller.abort()
  }

  function reset() {
    epoch++
    cancelPending()
    for (const [path, count] of displayed) {
      for (let index = 0; index < count; index++) release(path)
    }
    saving.clear()
    albumDenied = false
  }

  return { load, save, release, prioritizePreview, cancelLoads, cancelPending, reset, recheckGrid, canRecheckGrid: !!port.recheckDisplayed, revalidatePreviewFile: port.revalidatePreviewFile === true }
}
