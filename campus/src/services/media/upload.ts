import type { MediaAbortController, MediaAbortSignal } from './cancellation'
import { createMediaAbortController } from './cancellation'

export interface PickedMedia {
  path: string
  bytes: number
  mime: string
  selectionOrder?: number
  compressedCopy?: true
  originalAvailable?: true
}

export interface MediaUploadPolicy {
  maxImages: number
  maxBytes: number
  originalMaxBytes?: number
  maxImageEdge?: number
  maxImagePixels?: number
  mimes: readonly string[]
}

export type UploadState = 'queued' | 'uploading' | 'pending_review' | 'ready' | 'failed'
type UploadPhase = 'preparing' | 'transferring' | 'checking' | 'retrying'
type ServerState = 'reserved' | 'uploading' | 'uploaded' | 'pending_review' | 'ready' | 'expired' | 'quarantined' | 'delete_pending' | 'deleting' | 'deleted' | 'attached'

type ReviewOutcome = 'review' | 'risky' | 'failed' | 'timeout'
interface MediaStatus {
  state: ServerState
  expiresAt?: number
  reviewOutcome?: ReviewOutcome
}

export interface MediaReservation extends MediaStatus {
  assetId: string
  sessionId?: string
  uploadTarget?: string
}

export interface MediaUploadPort {
  reserve: (input: { requestId: string, bytes: number, mime: string, originalAvailable?: true }, signal: MediaAbortSignal) => Promise<MediaReservation>
  upload: (target: string, path: string, progress: (percent: number) => void, signal: MediaAbortSignal) => Promise<void>
  finish: (input: { assetId: string, sessionId: string }, signal: MediaAbortSignal) => Promise<MediaStatus>
  status: (assetId: string, signal: MediaAbortSignal) => Promise<MediaStatus>
  cancel: (assetId: string) => Promise<unknown>
  releaseLocal?: (path: string) => void
}

export interface UploadRow {
  id: string
  file: PickedMedia
  state: UploadState
  progress: number
  error?: string
  phase?: UploadPhase
  retryable?: boolean
}

type Entry = UploadRow & { reservation?: MediaReservation, uploaded?: boolean, uploadUncertain?: boolean, readyUntil?: number, active?: MediaAbortController, terminal?: boolean }
const maxParallelUploads = 3

export const dailyMediaLimits = [
  'MEDIA_DAILY_UPLOAD_LIMIT',
  'MEDIA_DAILY_WECHAT_REVIEW_LIMIT',
  'MEDIA_DAILY_UPLOAD_BYTES',
  'MEDIA_DAILY_REQUEST_LIMIT',
  'MEDIA_ENV_DAILY_LIMIT',
  'MEDIA_DAILY_READ_LIMIT',
]

const reviewErrors: Record<ReviewOutcome, string> = {
  review: 'MEDIA_REVIEW_NEEDED',
  risky: 'MEDIA_REVIEW_BLOCKED',
  failed: 'MEDIA_REVIEW_FAILED',
  timeout: 'MEDIA_REVIEW_TIMED_OUT',
}

const terminalUploadErrors = new Set([
  'MEDIA_REVIEW_FAILED',
  'MEDIA_SESSION_EXPIRED',
  'MEDIA_UNAVAILABLE',
  'MEDIA_DISABLED',
  'MEDIA_ACCOUNT_UNAVAILABLE',
  'MEDIA_FILE_UNAVAILABLE',
  'MEDIA_INVALID_IMAGE',
  'MEDIA_IMAGE_TOO_LARGE',
  'MEDIA_UNSUPPORTED_IMAGE',
  'MEDIA_UNSUPPORTED_PROFILE',
  'MEDIA_REQUEST_CONFLICT',
])

function code(error: unknown) {
  const detail = error as { code?: unknown, message?: unknown } | null
  if (typeof detail?.code === 'string')
    return detail.code
  // The WeChat file adapter uses plain Errors for these local read failures.
  if (detail?.message === 'MEDIA_FILE_UNAVAILABLE' || detail?.message === 'MEDIA_INVALID_IMAGE')
    return detail.message
  return 'MEDIA_FAILED'
}

export function waitForMediaRetry(ms: number, signal: MediaAbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('cancelled'))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    function abort() {
      clearTimeout(timer)
      reject(new Error('cancelled'))
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

export function createMediaUploadQueue(port: MediaUploadPort, policy: MediaUploadPolicy, requestId: () => string, pause = waitForMediaRetry) {
  // #ifdef MP-WEIXIN
  // Local photos are stored directly. Only the cloud media adapter queues uploads.
  if (import.meta.env?.VITE_COMMUNITY_BACKEND === 'local')
    throw Object.assign(new Error('MEDIA_DISABLED'), { code: 'MEDIA_DISABLED' })
  // #endif
  const entries = new Map<string, Entry>()
  const listeners = new Set<() => void>()
  const waiting = new Map<Entry, { resolve: () => void, reject: (error: unknown) => void }>()
  let running = 0
  const expired = (entry: Entry) => entry.state === 'ready' && entry.readyUntil !== undefined && entry.readyUntil <= Date.now()
  const ordered = () => [...entries.values()].sort((a, b) => (a.file.selectionOrder ?? 0) - (b.file.selectionOrder ?? 0))
  const snapshot = (): UploadRow[] => ordered().map((entry) => {
    const isExpired = expired(entry)
    return {
      id: entry.id,
      file: entry.file,
      state: isExpired ? 'failed' : entry.state,
      progress: entry.progress,
      error: isExpired ? 'MEDIA_SESSION_EXPIRED' : entry.error,
      phase: entry.phase,
      retryable: !isExpired && !entry.terminal && !entry.active && !waiting.has(entry),
    }
  })
  const emit = () => listeners.forEach(listener => listener())

  function setPhase(entry: Entry, phase: UploadPhase) {
    if (entry.phase !== phase) {
      entry.phase = phase
      emit()
    }
  }

  function add(files: readonly PickedMedia[]) {
    const rejected: string[] = []
    const added: string[] = []
    for (const file of files) {
      const maxBytes = file.originalAvailable ? policy.originalMaxBytes ?? 0 : policy.maxBytes
      if (entries.size >= policy.maxImages || !file.path || !Number.isSafeInteger(file.bytes)
        || file.bytes <= 0 || file.bytes > maxBytes || !policy.mimes.includes(file.mime)) {
        rejected.push(file.path)
        continue
      }
      const id = requestId()
      if (entries.has(id)) {
        rejected.push(file.path)
        continue
      }
      entries.set(id, { id, file: { ...file }, state: 'queued', progress: 0 })
      added.push(id)
    }
    emit()
    return { added, rejected }
  }

  async function transfer(entry: Entry, signal: MediaAbortSignal) {
    if (!entry.reservation)
      setPhase(entry, 'preparing')
    const reservation = entry.reservation ?? await port.reserve({
      requestId: entry.id,
      bytes: entry.file.bytes,
      mime: entry.file.mime,
      ...(entry.file.originalAvailable && { originalAvailable: true }),
    }, signal)
    entry.reservation = reservation
    signal.throwIfAborted()
    if (['ready', 'pending_review', 'quarantined'].includes(reservation.state))
      return reservation
    const { assetId, sessionId, uploadTarget } = reservation
    if (!sessionId || !uploadTarget)
      throw Object.assign(new Error('Upload session unavailable'), { code: 'MEDIA_SESSION_EXPIRED' })
    if (entry.uploadUncertain) {
      setPhase(entry, 'checking')
      try {
        const result = await port.finish({ assetId, sessionId }, signal)
        entry.uploaded = true
        entry.uploadUncertain = false
        return result
      }
      catch (error) {
        // Only trusted observation of a missing source permits a second PUT.
        // Lease/network ambiguity keeps reconciliation on the same session.
        if (code(error) !== 'MEDIA_UPLOAD_MISSING')
          throw error
        entry.uploadUncertain = false
      }
    }
    if (!entry.uploaded) {
      setPhase(entry, 'transferring')
      entry.uploadUncertain = true
      await port.upload(uploadTarget, entry.file.path, (percent) => {
        if (!signal.aborted && Number.isFinite(percent)) {
          entry.progress = Math.max(entry.progress, Math.min(100, Math.max(0, Math.floor(percent))))
          emit()
        }
      }, signal)
      entry.uploaded = true
      entry.uploadUncertain = false
    }
    signal.throwIfAborted()
    setPhase(entry, 'checking')
    return port.finish({ assetId, sessionId }, signal)
  }

  async function runEntry(entry: Entry) {
    const controller = createMediaAbortController()
    const { signal } = controller
    const polling = entry.state === 'pending_review'
    entry.active = controller
    entry.state = polling ? 'pending_review' : 'uploading'
    entry.phase = polling ? 'checking' : 'preparing'
    entry.error = undefined
    emit()
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          signal.throwIfAborted()
          const result = polling && entry.reservation
            ? await port.status(entry.reservation.assetId, signal)
            : await transfer(entry, signal)
          signal.throwIfAborted()
          const { state, reviewOutcome } = result
          entry.readyUntil = state === 'ready' ? result.expiresAt : undefined
          if (state === 'ready' || state === 'pending_review') {
            entry.progress = 100
            entry.state = state
          }
          else {
            entry.state = 'failed'
            entry.error = state === 'quarantined' && reviewOutcome && Object.hasOwn(reviewErrors, reviewOutcome)
              ? reviewErrors[reviewOutcome]
              : 'MEDIA_REVIEW_UNAVAILABLE'
            entry.terminal = true
          }
          break
        }
        catch (error) {
          if (signal.aborted || !['NETWORK_ERROR', 'MEDIA_RETRY', 'MEDIA_REVIEW_UNAVAILABLE'].includes(code(error)) || attempt >= 2)
            throw error
          setPhase(entry, 'retrying')
          // Stagger retries when multiple photos contend for the same quota rows.
          await pause(400 * 2 ** attempt + Math.floor(Math.random() * 200), signal)
        }
      }
    }
    catch (error) {
      if (!signal.aborted) {
        entry.error = code(error)
        // An indeterminate provider result is already awaiting review. A
        // refresh may only check its status, never submit the review again.
        const uncertainReview = entry.error === 'MEDIA_REVIEW_UNCERTAIN' && entry.reservation !== undefined
        entry.state = polling || uncertainReview ? 'pending_review' : 'failed'
        if (uncertainReview)
          entry.progress = 100
        // An upload that hit a daily limit can be selected again the next day.
        // Pending reviews still support checking the existing asset.
        entry.terminal = terminalUploadErrors.has(entry.error)
          || (entry.state === 'failed' && dailyMediaLimits.includes(entry.error))
      }
    }
    finally {
      entry.active = undefined
      entry.phase = undefined
      if (signal.aborted) {
        port.releaseLocal?.(entry.file.path)
        if (entry.reservation)
          await port.cancel(entry.reservation.assetId).catch(() => {})
      }
      emit()
    }
  }

  // Each photo keeps its own upload session and review. Count cancelled jobs
  // until they settle so that a replacement cannot exceed the concurrency cap.
  function startNext() {
    while (running < maxParallelUploads) {
      const next = waiting.entries().next().value
      if (!next)
        return
      const [entry, job] = next
      waiting.delete(entry)
      running++
      void runEntry(entry).then(job.resolve, job.reject).finally(() => {
        running--
        startNext()
      })
    }
  }

  async function run(id: string) {
    const entry = entries.get(id)
    if (!entry || entry.active || entry.state === 'ready' || entry.terminal || waiting.has(entry))
      return
    if (entry.state === 'failed') {
      entry.state = 'queued'
      entry.error = undefined
    }
    const job = new Promise<void>((resolve, reject) => waiting.set(entry, { resolve, reject }))
    startNext()
    if (waiting.has(entry))
      emit()
    await job
  }

  async function remove(id: string) {
    const entry = entries.get(id)
    if (!entry)
      return
    entries.delete(id)
    waiting.get(entry)?.resolve()
    waiting.delete(entry)
    entry.active?.abort()
    emit()
    if (!entry.active) {
      port.releaseLocal?.(entry.file.path)
      if (entry.reservation)
        await port.cancel(entry.reservation.assetId).catch(() => {})
    }
  }

  function dispose() {
    for (const job of waiting.values())
      job.resolve()
    waiting.clear()
    for (const entry of entries.values()) {
      if (entry.active)
        entry.active.abort()
      else
        port.releaseLocal?.(entry.file.path)
    }
    entries.clear()
    emit()
  }

  function draftAssetId(id: string) {
    const entry = entries.get(id)
    if (entry && (entry.state === 'pending_review' || (entry.state === 'ready' && !expired(entry))))
      return entry.reservation?.assetId
  }

  function submission(textOnly = false) {
    if (textOnly)
      return []
    const ids = ordered().map(entry => entry.state === 'ready' && !expired(entry) && entry.reservation?.assetId)
    if (!ids.every((id): id is string => typeof id === 'string'))
      throw new Error('MEDIA_NOT_READY')
    return ids
  }

  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return { add, run, remove, dispose, submission, subscribe, snapshot, draftAssetId }
}
