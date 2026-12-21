import type { createMediaViewer } from '../../services/media/view'
import { mediaAccessErrors } from '../../services/media/view'

type Viewer = ReturnType<typeof createMediaViewer>

interface PreparedDetailPreview {
  id: string
  viewer: Viewer
  readyAt: number
  claimed?: boolean
  path?: string
  result: Promise<string | undefined>
}

export function errorCode(error: unknown) {
  return (error as { code?: string } | null)?.code ?? ''
}

// Only the first decoded cover may start a preparation in a gallery session.
// Transferring it to a slide also transfers responsibility for releasing the file.
export function createDetailPreview(onDenied: (id: string, code: string, viewer: Viewer) => void) {
  let firstPreview: PreparedDetailPreview | undefined
  let started = false

  function release() {
    const preview = firstPreview
    firstPreview = undefined
    if (preview?.path)
      preview.viewer.release(preview.path)
  }

  function prepare(id: string, postId: string, viewer: Viewer) {
    if (started)
      return
    started = true
    const prepared: PreparedDetailPreview = {
      id,
      viewer,
      readyAt: 0,
      result: viewer.load({ postId, assetId: id, variant: 'preview' }).then((path) => {
        if (firstPreview !== prepared) {
          viewer.release(path)
          return
        }
        prepared.path = path
        prepared.readyAt = Date.now()
        return path
      }, (error) => {
        // Once tapped this is the foreground request. Its deadline or denial
        // must reach the viewer, not silently start a second transfer.
        if (prepared.claimed)
          throw error
        if (firstPreview === prepared) {
          firstPreview = undefined
          const code = errorCode(error)
          if (mediaAccessErrors.has(code))
            onDenied(id, code, viewer)
        }
        return undefined
      }),
    }
    firstPreview = prepared
  }

  async function take(id: string, viewer: Viewer) {
    const prepared = firstPreview
    if (!prepared || prepared.id !== id || prepared.viewer !== viewer)
      return
    prepared.claimed = true
    const path = await prepared.result
    if (firstPreview !== prepared)
      return
    if (path && Date.now() - prepared.readyAt < 5000) {
      firstPreview = undefined
      return path
    }
    // An older file keeps its lease until the normal load has rechecked the receipt.
  }

  function reset() {
    release()
    started = false
  }

  return {
    prepare,
    take,
    release,
    reset,
    get id() {
      return firstPreview?.id
    },
  }
}
