import type { MediaAbortSignal } from './cancellation'
import type { MediaUploadPort } from './upload'
import type { MediaAccessRequest, MediaReadPort, PostMediaItem } from './view'
import { createMediaAbortController } from './cancellation'
import { sha256Bytes } from './sha256'
import { dailyMediaLimits, waitForMediaRetry } from './upload'
import { mediaAccessErrors, postMediaLayout } from './view'

export { sha256Bytes } from './sha256'

export interface LocalMediaFiles {
  read: (path: string, offset: number, length: number, signal: MediaAbortSignal) => Promise<Uint8Array>
  writeVerified: (bytes: Uint8Array, mime: string, signal: MediaAbortSignal) => Promise<string>
  remove: (path: string) => void | Promise<void>
  saveToAlbum: (path: string, signal: MediaAbortSignal) => Promise<void>
}

type Transport = (action: string, input: Record<string, unknown>) => Promise<unknown>
function fail(code = 'MEDIA_INVALID_RESPONSE'): never {
  throw Object.assign(new Error(code), { code })
}
function record(value: unknown): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail()
  return value as Record<string, any>
}
function encode(bytes: Uint8Array) {
  if (typeof uni !== 'undefined' && typeof uni.arrayBufferToBase64 === 'function')
    return uni.arrayBufferToBase64(new Uint8Array(bytes).buffer)
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
}
function decode(value: string) {
  if (typeof uni !== 'undefined' && typeof uni.base64ToArrayBuffer === 'function')
    return new Uint8Array(uni.base64ToArrayBuffer(value))
  return Uint8Array.from(atob(value), character => character.charCodeAt(0))
}

const chunkBytes = 262144
const maxSingleOriginalBytes = 700000
const smallUploadChunkBytes = 92160
const maxTransferBytes = 80 * chunkBytes
const localLocatorPrefix = 'local-media:'
const uploadTargetPattern = /^([a-f\d]{32})\.([a-f\d]{32})$/
const mediaQuotaReasons = new Set([...dailyMediaLimits, 'MEDIA_MINUTE_REQUEST_LIMIT'])

function boundedPolicy(policy: Record<string, any>) {
  return policy.chunkBytes === chunkBytes && Number.isSafeInteger(policy.maxBytes)
    && policy.maxBytes > 0 && policy.maxBytes <= maxTransferBytes
}

function isUploadChunkSize(value: unknown): value is number {
  return value === chunkBytes || value === smallUploadChunkBytes
}

function serverLocator(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !value.startsWith(localLocatorPrefix)
}

// A wx.cloud request may never deliver a callback. Only race network reads:
// their late envelopes are inert, unlike a file write or an album operation.
export async function withMediaReadTimeout<T>(request: () => Promise<T>, signal?: MediaAbortSignal) {
  signal?.throwIfAborted()
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancel: (() => void) | undefined
  try {
    const stop = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('图片读取超时'), { code: 'MEDIA_READ_TIMEOUT' })), 15000)
      cancel = () => {
        try {
          signal?.throwIfAborted()
        }
        catch (error) { reject(error) }
      }
      signal?.addEventListener('abort', cancel, { once: true })
    })
    return await Promise.race([request(), stop])
  }
  finally {
    clearTimeout(timer)
    if (cancel)
      signal?.removeEventListener('abort', cancel)
  }
}

export function createCloudMediaPorts(transport: Transport, files: LocalMediaFiles, capabilityEnvelope?: unknown): { upload: MediaUploadPort, read: MediaReadPort } {
  // #ifdef MP-WEIXIN
  // The repository is selected at build time. Local builds still use the
  // timeout helper above, but never upload or read through the cloud adapter.
  if (import.meta.env?.VITE_COMMUNITY_BACKEND === 'local')
    return fail('MEDIA_DISABLED')
  // #endif
  interface Entry { path: string, bytes: number, mime: string, hash: string, firstChunkHash: string, receipt?: string, request?: MediaAccessRequest, references: number }
  interface NavigationProof { response: Promise<Record<string, any>>, abort: () => void, expiresAt: number }
  interface Hint { key: string, input: MediaAccessRequest, signal: MediaAbortSignal, cancel: () => void, invalidated?: boolean }
  const cached = new Map<string, Entry>()
  const owned = new Map<string, Entry>()
  const navigationProofs = new Map<Entry, NavigationProof>()
  const hints = new Map<string, Hint>()
  const activeReads = new Set<Hint>()
  const freshUploads = new Map<string, { bytes: number, requestId: string, chunkBytes: number }>()
  const reserveAttempts = new Map<string, symbol>()
  let uploadWrites = Promise.resolve()
  let pendingFiles = 0
  let localSequence = 0
  const hint = capabilityEnvelope as { ok?: unknown, data?: Record<string, unknown> } | undefined
  const useSmallUploadChunks = hint?.ok === true && hint.data?.upload === true && hint.data.uploadChunkBytes === smallUploadChunkBytes
  const readPolicy = hint?.ok === true && hint.data && boundedPolicy(hint.data)
    ? { ...hint.data, maxBytes: Number(hint.data.maxBytes), chunkBytes, access: hint.data.access, directRead: hint.data.directRead === true }
    : undefined
  const directRead = readPolicy?.access === true && readPolicy.directRead
  const verifyThumbnails = directRead && hint?.data?.verifyMediaThumbnail === true
  function cacheKey(input: MediaAccessRequest, variant = input.variant) {
    return JSON.stringify([input.postId, input.assetId, variant])
  }
  async function call(action: string, input: Record<string, unknown>, signal?: MediaAbortSignal) {
    signal?.throwIfAborted()
    const envelope = record(await transport(action, input))
    signal?.throwIfAborted()
    if (envelope.ok !== true) {
      const { code, message } = envelope.error ?? {}
      if (code === 'MEDIA_QUOTA_EXCEEDED' && mediaQuotaReasons.has(message))
        fail(message)
      fail(typeof code === 'string' ? code : 'MEDIA_UNAVAILABLE')
    }
    return record(envelope.data)
  }
  const readCall = (action: string, input: Record<string, unknown>, signal: MediaAbortSignal) => withMediaReadTimeout(() => call(action, input, signal), signal)
  // Each turn sends one request. Photos interleave their chunks, while
  // finalization and its longer moderation request run outside this queue.
  function stageUpload(action: string, input: Record<string, unknown>, signal?: MediaAbortSignal) {
    const request = uploadWrites.then(() => {
      signal?.throwIfAborted()
      // Preserve a late reservation so the upload queue can cancel it.
      return call(action, input, action === 'reserveMediaUpload' ? undefined : signal)
    })
    uploadWrites = request.then(() => {}, () => {})
    return request
  }
  async function uploadChunk(input: Record<string, unknown>, signal: MediaAbortSignal) {
    for (let attempt = 0; ; attempt++) {
      try {
        await stageUpload('uploadMediaChunk', input, signal)
        return
      }
      catch (error) {
        if ((error as { code?: string } | null)?.code !== 'MEDIA_RETRY' || attempt >= 2)
          throw error
        // Replay the same immutable chunk on an explicit contention response.
        // Ambiguous network results still reconcile using the upload manifest.
        await waitForMediaRetry(250 * 2 ** attempt + Math.floor(Math.random() * 200), signal)
      }
    }
  }
  const removeFile = (path: string) => {
    try {
      void Promise.resolve(files.remove(path)).catch(() => {})
    }
    catch {}
  }
  function forget(locator: string) {
    const hint = hints.get(locator)
    if (hint) {
      hints.delete(locator)
      hint.signal.removeEventListener('abort', hint.cancel)
    }
  }
  function forgetKey(key: string) {
    for (const [locator, hint] of hints) {
      if (hint.key === key)
        forget(locator)
    }
  }
  function discard(entry: Entry) {
    const proof = navigationProofs.get(entry)
    navigationProofs.delete(entry)
    proof?.abort()
    owned.delete(entry.path)
    for (const [key, candidate] of cached) {
      if (candidate === entry) {
        cached.delete(key)
        forgetKey(key)
      }
    }
    removeFile(entry.path)
  }
  function invalidate(input: MediaAccessRequest | undefined, error: unknown) {
    const code = (error as { code?: string } | null)?.code ?? ''
    // A lost response grants no new read or save. Keep the existing display
    // lease until release or denial, including on the legacy resolve step.
    if (!input || code === 'NETWORK_ERROR' || code === 'MEDIA_READ_TIMEOUT')
      return
    const denied = mediaAccessErrors.has(code)
    const variants = denied ? ['thumb', 'preview', 'original'] as const : [input.variant]
    for (const variant of variants) {
      const key = cacheKey(input, variant)
      const entry = cached.get(key)
      if (entry)
        discard(entry)
      forgetKey(key)
      if (denied) {
        for (const read of activeReads) {
          if (read.key === key)
            read.invalidated = true
        }
      }
    }
  }
  function checkRead(hint?: Hint) {
    if (hint?.invalidated)
      fail('MEDIA_UNAVAILABLE')
  }
  function release(path: string) {
    const entry = owned.get(path)
    if (entry && --entry.references === 0)
      discard(entry)
  }
  function retainNavigationFiles(verifyEarly = false, selected?: readonly PostMediaItem[]) {
    if (!directRead || hint?.data?.verifyMediaFile !== true)
      return
    const available = [...owned.values()].filter(entry => entry.receipt && entry.request && entry.request.variant !== 'original')
    let ready = available.slice(0, 3)
    let firstRow: Set<string> | undefined
    if (verifyThumbnails && selected && selected.length > 3) {
      // Keep only the tapped grid's existing small files, in display order.
      // Three full thumbnail chunks remain the ceiling even for nine photos.
      const order = [...new Set(selected.slice(0, 9).map(item => item.id))]
      firstRow = new Set(order.slice(0, postMediaLayout(selected).columns))
      let remaining = 3 * chunkBytes
      ready = []
      for (const id of order) {
        const entry = available.find(item => item.request?.variant === 'thumb' && item.request.assetId === id)
        if (entry && entry.bytes <= remaining) {
          ready.push(entry)
          remaining -= entry.bytes
        }
      }
    }
    if (!ready.length)
      return
    const started = new Map<Entry, NavigationProof>()
    for (const entry of ready) {
      entry.references++
      if (verifyEarly && entry.request && (!firstRow || firstRow.has(entry.request.assetId))) {
        navigationProofs.get(entry)?.abort()
        const controller = createMediaAbortController()
        const response = verifyCachedFile(entry.request, entry, controller.signal)
        const proof = { response, abort: () => controller.abort(), expiresAt: Date.now() + 2500 }
        void response.catch(() => {})
        started.set(entry, proof)
        navigationProofs.set(entry, proof)
      }
    }
    return () => {
      for (const [entry, proof] of started) {
        if (navigationProofs.get(entry) === proof) {
          navigationProofs.delete(entry)
          proof.abort()
        }
      }
      for (const entry of ready) release(entry.path)
    }
  }
  function verifyCachedFile(input: MediaAccessRequest, entry: Entry, signal: MediaAbortSignal) {
    return readCall('verifyMediaFile', { ...input, imageSha256: entry.hash, receipt: entry.receipt }, signal)
  }
  async function recheckDisplayed(input: MediaAccessRequest, path: string, signal: MediaAbortSignal) {
    const key = cacheKey(input)
    const entry = cached.get(key)
    if (input.variant === 'original' || !entry?.receipt || entry.path !== path || owned.get(path) !== entry)
      fail('MEDIA_UNAVAILABLE')
    try {
      const proof = await verifyCachedFile(input, entry, signal)
      signal.throwIfAborted()
      if (proof.verified !== true || cached.get(key) !== entry || owned.get(path) !== entry)
        fail('MEDIA_UNAVAILABLE')
    }
    catch (error) {
      if (!signal.aborted && cached.get(key) === entry && mediaAccessErrors.has((error as { code?: string })?.code ?? ''))
        invalidate(input, error)
      throw error
    }
  }
  async function verifyNavigationFile(input: MediaAccessRequest, entry: Entry, signal: MediaAbortSignal) {
    const prepared = navigationProofs.get(entry)
    if (!prepared)
      return verifyCachedFile(input, entry, signal)
    navigationProofs.delete(entry)
    if (Date.now() >= prepared.expiresAt) {
      prepared.abort()
      return verifyCachedFile(input, entry, signal)
    }
    try {
      return await withMediaReadTimeout(() => prepared.response, signal)
    }
    finally {
      prepared.abort()
    }
  }
  function matchesFile(entry: Entry, bytes: number, hash: string, mime: string, firstChunkHash: string) {
    return entry.bytes === bytes && entry.hash === hash && entry.mime === mime && entry.firstChunkHash === firstChunkHash
  }
  const upload: MediaUploadPort = {
    async reserve(input, signal) {
      signal.throwIfAborted()
      const attempt = Symbol('media reserve attempt')
      reserveAttempts.set(input.requestId, attempt)
      for (const [target, hint] of freshUploads) {
        if (hint.requestId === input.requestId)
          freshUploads.delete(target)
      }
      try {
        const reservation = await stageUpload('reserveMediaUpload', useSmallUploadChunks ? { ...input, chunkBytes: smallUploadChunkBytes } : input, signal)
        const target = reservation.uploadTarget
        const match = typeof target === 'string' ? uploadTargetPattern.exec(target) : null
        if (match) {
          freshUploads.delete(target)
          if (!signal.aborted && reserveAttempts.get(input.requestId) === attempt && reservation.created === true
            && reservation.state === 'reserved' && isUploadChunkSize(reservation.chunkBytes)
            && match[1] === reservation.assetId && match[2] === reservation.sessionId
            && Number.isSafeInteger(input.bytes) && input.bytes > 0 && input.bytes <= maxTransferBytes) {
            while (freshUploads.size >= 64) freshUploads.delete(freshUploads.keys().next().value!)
            freshUploads.set(target, { bytes: input.bytes, requestId: input.requestId, chunkBytes: reservation.chunkBytes })
          }
        }
        return reservation as any
      }
      finally {
        if (reserveAttempts.get(input.requestId) === attempt)
          reserveAttempts.delete(input.requestId)
      }
    },
    async upload(target, path, progress, signal) {
      const match = uploadTargetPattern.exec(target)
      if (!match)
        fail()
      const input = { assetId: match[1], sessionId: match[2] }
      // Consume before I/O. An interrupted or ambiguous attempt must inspect
      // the same session rather than assume its server-side manifest is empty.
      const fresh = freshUploads.get(target)
      freshUploads.delete(target)
      const state = fresh
        ? { bytes: fresh.bytes, chunkBytes: fresh.chunkBytes, chunks: [] }
        : await stageUpload('inspectMediaUpload', input, signal)
      const uploadChunkBytes = state.chunkBytes
      if (!isUploadChunkSize(uploadChunkBytes) || !Number.isSafeInteger(state.bytes)
        || state.bytes < 1 || state.bytes > 80 * uploadChunkBytes || !Array.isArray(state.chunks)) {
        fail('MEDIA_DISABLED')
      }
      const known = new Map(state.chunks.map((item: any) => [item.index, item]))
      for (let index = 0, offset = 0; offset < state.bytes; index++, offset += uploadChunkBytes) {
        const length = Math.min(uploadChunkBytes, state.bytes - offset)
        const bytes = await files.read(path, offset, length, signal)
        signal.throwIfAborted()
        if (bytes.length !== length)
          fail()
        const hash = sha256Bytes(bytes)
        const prior: any = known.get(index)
        if (prior && (prior.sha256 !== hash || prior.bytes !== bytes.length))
          fail('MEDIA_REQUEST_CONFLICT')
        if (!prior)
          await uploadChunk({ ...input, index, base64: encode(bytes), sha256: hash }, signal)
        progress(Math.floor(Math.min(state.bytes, offset + bytes.length) / state.bytes * 100))
      }
    },
    finish: async (input, signal) => await call('finishMediaUpload', input, signal) as any,
    status: async (assetId, signal) => await readCall('getMediaStatus', { assetId }, signal) as any,
    cancel(assetId) {
      for (const target of freshUploads.keys()) {
        if (target.startsWith(`${assetId}.`))
          freshUploads.delete(target)
      }
      return call('cancelMediaUpload', { assetId })
    },
    releaseLocal: removeFile,
  }
  const read: MediaReadPort = {
    independentThumbnails: directRead && hint?.data?.thumbnailMode === 'private-derived',
    revalidatePreviewFile: directRead && hint?.data?.verifyMediaFile === true,
    recheckDisplayed: verifyThumbnails && hint?.data?.verifyMediaFile === true ? recheckDisplayed : undefined,
    retainForSave(path) {
      const entry = owned.get(path)
      if (!entry)
        return
      entry.references++
      return () => release(path)
    },
    retainNavigationFiles,
    async resolve(input, signal) {
      const key = cacheKey(input)
      try {
        signal.throwIfAborted()
        const locator = directRead ? `${localLocatorPrefix}${++localSequence}` : (await readCall('resolveMediaAccess', { ...input }, signal)).locator
        if (!directRead && !serverLocator(locator))
          fail()
        forget(locator)
        while (hints.size >= 64) forget(hints.keys().next().value!)
        const cancel = () => forget(locator)
        hints.set(locator, { key, input: { ...input }, signal, cancel })
        signal.addEventListener('abort', cancel, { once: true })
        return { locator }
      }
      catch (error) {
        // Explicit cancellation relinquishes only this caller's work, never
        // another viewer's file lease. A denied/unknown authorization invalidates
        // the shared cache; no cached bytes become an authorization decision.
        if (!signal.aborted)
          invalidate(input, error)
        throw error
      }
    },
    async download(locator, signal, onProgress, grid) {
      signal.throwIfAborted()
      const hint = hints.get(locator)
      const directInput = directRead ? hint?.input : undefined
      if (locator.startsWith(localLocatorPrefix) && (!directInput || hint?.signal !== signal))
        fail('MEDIA_UNAVAILABLE')
      forget(locator)
      if (hint)
        activeReads.add(hint)
      let path
      let all: Uint8Array | undefined
      let hash
      let mime
      let firstChunkHash = ''
      let reserved = false
      let continuation = locator
      try {
        const policy: Record<string, any> = readPolicy ?? await readCall('getMediaCapabilities', {}, signal)
        checkRead(hint)
        const thumbnail = hint?.input.variant === 'thumb'
        const privateThumbnails = policy.thumbnailMode === 'private-derived'
        if (policy.access !== true || !boundedPolicy(policy) || (thumbnail && !privateThumbnails))
          fail('MEDIA_DISABLED')
        const entry = hint && cached.get(hint.key)
        const acceptsReceipt = policy.verifyMediaFile === true && (!thumbnail || verifyThumbnails)
        if (hint && directInput && entry?.receipt && acceptsReceipt) {
          // A wall cell may start a read just before the parked gallery expires.
          // Only grid reads gain a temporary lease. Saving still requires the
          // existing file lease to survive the server check.
          const holdGridFile = grid && directInput.variant !== 'original'
          if (holdGridFile)
            entry.references++
          let verified = false
          try {
            const proof = await verifyNavigationFile(directInput, entry, signal)
            checkRead(hint)
            signal.throwIfAborted()
            if (proof.verified !== true)
              fail()
            if (cached.get(hint.key) !== entry || owned.get(entry.path) !== entry)
              fail('MEDIA_UNAVAILABLE')
            if (!holdGridFile)
              entry.references++
            verified = true
            return entry.path
          }
          finally {
            if (holdGridFile && !verified)
              release(entry.path)
          }
        }
        const singleLimit = Number.isSafeInteger(policy.singleOriginalMaxBytes) && policy.singleOriginalMaxBytes > chunkBytes
          ? Math.min(policy.singleOriginalMaxBytes, maxSingleOriginalBytes, policy.maxBytes)
          : 0
        const fullOriginal = directInput?.variant === 'original' && !entry && singleLimit > chunkBytes
        let retriedContinuation = false
        for (let index = 0; ; index++) {
          let part: Record<string, any>
          try {
            part = directInput && index === 0
              ? await readCall('readMediaFirstChunk', { ...directInput, ...(fullOriginal && { fullOriginal: true }) }, signal)
              : await readCall('readMediaChunk', { locator: continuation, index }, signal)
          }
          catch (error) {
            const code = (error as { code?: string } | null)?.code
            if (!index || retriedContinuation || (code !== 'NETWORK_ERROR' && code !== 'MEDIA_RETRY'))
              throw error
            // Preserve verified bytes after one interrupted continuation. The
            // retried range gets a fresh authorization under the same locator.
            checkRead(hint)
            signal.throwIfAborted()
            retriedContinuation = true
            part = await readCall('readMediaChunk', { locator: continuation, index }, signal)
          }
          checkRead(hint)
          const partLimit = fullOriginal && index === 0 && part.done === true ? singleLimit : chunkBytes
          if (!Number.isSafeInteger(part.bytes) || part.bytes < 1 || part.bytes > policy.maxBytes || part.index !== index || part.offset !== index * policy.chunkBytes || typeof part.base64 !== 'string' || part.base64.length > 4 * Math.ceil(partLimit / 3)
            || !['image/jpeg', 'image/png'].includes(part.mime) || typeof part.imageSha256 !== 'string' || !/^[a-f\d]{64}$/.test(part.imageSha256)
            || typeof part.done !== 'boolean' || (hint && part.variant !== hint.input.variant)) {
            fail()
          }
          if (thumbnail && (part.derived !== true || index !== 0 || part.bytes > policy.chunkBytes || !part.done))
            fail()
          const bytes = decode(part.base64)
          if (encode(bytes) !== part.base64 || sha256Bytes(bytes) !== part.sha256 || bytes.length !== Math.min(partLimit, part.bytes - part.offset)
            || part.done !== (part.offset + bytes.length === part.bytes) || (index === 0 && part.done && part.sha256 !== part.imageSha256)) {
            fail()
          }
          if (directInput && index === 0 && !part.done) {
            if (!serverLocator(part.locator))
              fail()
            continuation = part.locator
          }
          if (!all) {
            // A cache hit still performs a freshly authorized first chunk,
            // including the server's read-after-I/O authorization fence. Check
            // its immutable content identity before reusing a local original.
            firstChunkHash = bytes.length > chunkBytes ? sha256Bytes(bytes.subarray(0, chunkBytes)) : part.sha256
            const previous = hint && cached.get(hint.key)
            if (previous) {
              if (!matchesFile(previous, part.bytes, part.imageSha256, part.mime, firstChunkHash))
                fail()
              previous.references++
              return previous.path
            }
            // Legacy servers can return the same full file for both variants.
            // This original's fresh authorized response identifies the exact
            // bytes. Never reuse another variant's receipt or a thumbnail.
            if (hint && directInput?.variant === 'original' && policy.verifyMediaFile !== true) {
              const preview = cached.get(cacheKey(directInput, 'preview'))
              if (preview && matchesFile(preview, part.bytes, part.imageSha256, part.mime, firstChunkHash)) {
                preview.references++
                cached.set(hint.key, preview)
                return preview.path
              }
            }
            // Allow ten grid thumbnails plus the original preview and album transfer.
            const fileLimit = privateThumbnails ? 12 : 10
            if (owned.size + pendingFiles >= fileLimit)
              fail('MEDIA_BUSY')
            pendingFiles++
            reserved = true
            all = part.done ? bytes : new Uint8Array(part.bytes)
            hash = part.imageSha256
            mime = part.mime
          }
          if (part.bytes !== all.length || part.imageSha256 !== hash || part.mime !== mime)
            fail()
          if (all !== bytes)
            all.set(bytes, part.offset)
          if (!part.done)
            onProgress?.(Math.floor((part.offset + bytes.length) / part.bytes * 100))
          if (part.done === true) {
            if (index > 0 && sha256Bytes(all) !== hash)
              fail()
            path = await files.writeVerified(all, mime, signal)
            signal.throwIfAborted()
            checkRead(hint)
            const previous = hint && cached.get(hint.key)
            if (previous) {
              if (!matchesFile(previous, all.length, hash, mime, firstChunkHash))
                fail()
              previous.references++
              removeFile(path)
              path = undefined
              return previous.path
            }
            const receipt = acceptsReceipt && directInput && typeof part.receipt === 'string' && /^[\w-]{43}$/.test(part.receipt) ? part.receipt : undefined
            const entry: Entry = { path, bytes: all.length, hash, mime, firstChunkHash, receipt, request: directInput, references: 1 }
            owned.set(path, entry)
            if (hint)
              cached.set(hint.key, entry)
            path = undefined
            return entry.path
          }
          if (part.offset + bytes.length >= all.length)
            fail()
        }
      }
      catch (error) {
        if (path)
          removeFile(path)
        if (!signal.aborted && !hint?.invalidated)
          invalidate(hint?.input, error)
        throw error
      }
      finally {
        if (hint)
          activeReads.delete(hint)
        if (reserved)
          pendingFiles--
      }
    },
    release,
    saveToAlbum: (path, signal) => files.saveToAlbum(path, signal),
  }
  return { upload, read }
}
