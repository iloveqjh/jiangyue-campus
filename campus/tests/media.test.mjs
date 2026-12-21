import assert from 'node:assert/strict'
/* eslint-disable-next-line test/no-import-node-test -- The repository runs this suite with node --test. */
import { test } from 'node:test'
import './helpers/app-loader.mjs'

const { createWeChatMediaFiles } = await import('../src/services/media-files.ts')
const { createMediaAbortController } = await import('../src/services/media/cancellation.ts')
const { createMediaUploadQueue } = await import('../src/services/media/upload.ts')
const { createMediaViewer } = await import('../src/services/media/view.ts')

test('legacy mini-program cancellation notifies each remaining listener once', () => {
  const nativeController = globalThis.AbortController
  globalThis.AbortController = class { signal = {} }
  try {
    const controller = createMediaAbortController()
    const { signal } = controller
    const removed = () => assert.fail('removed abort listener must not run')
    let calls = 0
    const listener = () => {
      assert.equal(signal.aborted, true)
      calls++
    }
    signal.throwIfAborted()
    signal.addEventListener('abort', listener, { once: true })
    signal.addEventListener('abort', removed, { once: true })
    signal.removeEventListener('abort', removed)
    controller.abort()
    controller.abort()
    assert.equal(calls, 1)
    assert.throws(() => signal.throwIfAborted(), { name: 'AbortError' })
  }
  finally {
    globalThis.AbortController = nativeController
  }
})

const file = { path: 'fixture-original', bytes: 1024, mime: 'image/png' }
const policy = { maxImages: 3, maxBytes: 10 * 1024 * 1024, mimes: ['image/jpeg', 'image/png'] }
const grant = { assetId: 'asset', sessionId: 'session', uploadTarget: 'target', state: 'reserved' }
const fail = code => Object.assign(new Error(code), { code })

function assertRetryDelays(delays) {
  assert.equal(delays.length, 2)
  assert.ok(delays[0] >= 400 && delays[0] < 600)
  assert.ok(delays[1] >= 800 && delays[1] < 1000)
}

test('missing native album callback settles as unknown and a late callback cannot change the result', async (context) => {
  const originalWx = globalThis.wx
  const album = []
  context.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.wx = {
    env: { USER_DATA_PATH: 'synthetic-user-files' },
    getFileSystemManager: () => ({ writeFile: ({ success }) => success() }),
    saveImageToPhotosAlbum: request => album.push(request),
  }
  try {
    const files = createWeChatMediaFiles()
    const { signal } = createMediaAbortController()
    const path = await files.writeVerified(new Uint8Array(16), 'image/png', signal)
    const first = files.saveToAlbum(path, signal)
    const unknown = assert.rejects(first, { code: 'MEDIA_ALBUM_UNKNOWN' })
    context.mock.timers.tick(30_000)
    await unknown
    let retryFinished = false
    const retry = files.saveToAlbum(path, signal).then(() => {
      retryFinished = true
    })
    album[0].success()
    await Promise.resolve()
    assert.equal(retryFinished, false)
    album[1].success()
    await retry
    assert.equal(album.length, 2)
  }
  finally {
    globalThis.wx = originalWx
  }
})

test('media upload preflights, reports progress and resumes with the same reservation under weak network', async () => {
  let id = 0
  let uploadCalls = 0
  let finishCalls = 0
  const requests = []
  const delays = []
  const queue = createMediaUploadQueue({
    reserve: async (input) => {
      requests.push(input)
      return grant
    },
    upload: async (_, path, progress) => {
      assert.equal(path, file.path)
      uploadCalls++
      progress(25)
      if (uploadCalls === 1)
        throw fail('NETWORK_ERROR')
      progress(100)
    },
    finish: async () => {
      if (uploadCalls === 1)
        throw fail('MEDIA_UPLOAD_MISSING')
      if (++finishCalls === 1)
        throw fail('NETWORK_ERROR')
      return { state: 'pending_review' }
    },
    status: async () => ({ state: 'ready' }),
    cancel: async () => {},
  }, policy, () => String(++id), async ms => delays.push(ms))
  const { added, rejected } = queue.add([file, { ...file, path: 'bad', mime: 'image/gif' }, { ...file, path: 'big', bytes: policy.maxBytes + 1 }])
  const updates = []
  const unsubscribe = queue.subscribe(() => updates.push(queue.snapshot()[0]?.progress))
  assert.deepEqual(rejected, ['bad', 'big'])
  await queue.run(added[0])
  assert.equal(uploadCalls, 2)
  assert.equal(finishCalls, 2)
  assertRetryDelays(delays)
  assert.deepEqual(requests, [{ requestId: '1', bytes: file.bytes, mime: file.mime }])
  assert.ok(updates.includes(25))
  assert.equal(queue.snapshot()[0].state, 'pending_review')
  assert.throws(() => queue.submission(), /MEDIA_NOT_READY/)
  assert.deepEqual(queue.submission(true), [])
  await queue.run(added[0])
  assert.deepEqual(queue.submission(), ['asset'])
  unsubscribe()
})

test('owner review outcomes survive finish and status refresh without publishing or further submissions', async () => {
  for (const [reviewOutcome, code] of [['review', 'MEDIA_REVIEW_NEEDED'], ['risky', 'MEDIA_REVIEW_BLOCKED'], ['failed', 'MEDIA_REVIEW_FAILED'], ['timeout', 'MEDIA_REVIEW_TIMED_OUT'], [undefined, 'MEDIA_REVIEW_UNAVAILABLE']]) {
    for (const delayed of [false, true]) {
      let finishes = 0
      let polls = 0
      const result = { state: 'quarantined', reviewOutcome }
      const queue = createMediaUploadQueue({
        reserve: async () => grant,
        upload: async () => {},
        cancel: async () => {},
        async finish() {
          finishes++
          return delayed ? { state: 'pending_review' } : result
        },
        async status() {
          polls++
          return result
        },
      }, policy, () => 'synthetic-review')
      const { added: [id] } = queue.add([file])
      await queue.run(id)
      await queue.run(id)
      assert.equal(queue.snapshot()[0].error, code)
      assert.equal(queue.snapshot()[0].retryable, false)
      assert.throws(() => queue.submission(), /MEDIA_NOT_READY/)
      assert.equal(finishes, 1)
      assert.equal(polls, delayed ? 1 : 0)
    }
  }
})

for (const resolution of ['ready', 'quarantined']) {
  test(`uncertain media review polls status only until it is ${resolution}`, async () => {
    const calls = []
    const delays = []
    const responses = ['NETWORK_ERROR', 'NETWORK_ERROR', 'NETWORK_ERROR', 'pending_review', resolution]
    const queue = createMediaUploadQueue({
      reserve: async () => {
        calls.push('reserve')
        return grant
      },
      upload: async () => { calls.push('upload') },
      finish: async () => {
        calls.push('finish')
        throw fail('MEDIA_REVIEW_UNCERTAIN')
      },
      status: async (assetId) => {
        assert.equal(assetId, grant.assetId)
        calls.push('status')
        const state = responses.shift()
        if (state === 'NETWORK_ERROR')
          throw fail(state)
        return { state }
      },
      cancel: async () => {},
    }, policy, () => 'uncertain-request', async ms => delays.push(ms))
    const { added: [id] } = queue.add([file])
    await queue.run(id)
    assert.deepEqual(calls, ['reserve', 'upload', 'finish'])
    assert.equal(queue.snapshot()[0].state, 'pending_review')
    assert.equal(queue.snapshot()[0].error, 'MEDIA_REVIEW_UNCERTAIN')
    assert.equal(queue.snapshot()[0].progress, 100)
    assert.throws(() => queue.submission(), /MEDIA_NOT_READY/)
    await queue.run(id)
    assert.equal(queue.snapshot()[0].state, 'pending_review')
    assertRetryDelays(delays)
    await queue.run(id)
    assert.equal(queue.snapshot()[0].state, 'pending_review')
    assert.throws(() => queue.submission(), /MEDIA_NOT_READY/)
    await queue.run(id)
    await queue.run(id)
    assert.deepEqual(calls, ['reserve', 'upload', 'finish', ...Array.from({ length: 5 }).fill('status')])
    if (resolution === 'ready') {
      assert.deepEqual(queue.submission(), [grant.assetId])
    }
    else {
      // The server exposes an expired pending review as quarantined.
      assert.equal(queue.snapshot()[0].state, 'failed')
      assert.throws(() => queue.submission(), /MEDIA_NOT_READY/)
    }
  })
}

test('media upload removal aborts, drops late results and cancels a reservation that completes after removal', async () => {
  let resolve
  let signal
  let uploads = 0
  const canceled = []
  const queue = createMediaUploadQueue({
    reserve: (_, active) => {
      signal = active
      return new Promise((done) => {
        resolve = done
      })
    },
    upload: async () => { uploads++ },
    finish: async () => ({ state: 'ready' }),
    status: async () => ({ state: 'ready' }),
    cancel: async id => canceled.push(id),
  }, policy, () => 'request')
  const { added: [id] } = queue.add([file])
  const run = queue.run(id)
  await queue.remove(id)
  assert.equal(signal.aborted, true)
  resolve(grant)
  await run
  assert.deepEqual(queue.snapshot(), [])
  assert.deepEqual(canceled, ['asset'])
  assert.equal(uploads, 0)
})

const flushMediaJobs = () => new Promise(resolve => setImmediate(resolve))

test('three images transfer and enter review independently while submission keeps selection order', async () => {
  const ids = ['1', '2', '3']
  const transfers = new Map(ids.map(id => [id, Promise.withResolvers()]))
  const reviews = new Map(ids.map(id => [id, Promise.withResolvers()]))
  const transferred = []
  const reviewing = []
  let sequence = 0
  const queue = createMediaUploadQueue({
    reserve: async ({ requestId }) => ({ ...grant, assetId: requestId, uploadTarget: requestId }),
    upload: async (target, _path, progress) => {
      transferred.push(target)
      progress(27)
      await transfers.get(target).promise
      progress(100)
    },
    finish: async ({ assetId }) => {
      assert.equal(queue.snapshot().find(row => row.id === assetId)?.phase, 'checking')
      reviewing.push(assetId)
      return reviews.get(assetId).promise
    },
    status: async () => ({ state: 'ready' }),
    cancel: async () => assert.fail('no upload was cancelled'),
  }, policy, () => String(++sequence))
  const { added } = queue.add([245995, 342456, 97007].map(bytes => ({ path: `copy-${bytes}`, bytes, mime: 'image/jpeg' })))
  const jobs = added.map(id => queue.run(id))
  await flushMediaJobs()
  assert.deepEqual(transferred, ids)
  assert.deepEqual(queue.snapshot().map(row => [row.state, row.phase, row.progress]), [
    ['uploading', 'transferring', 27],
    ['uploading', 'transferring', 27],
    ['uploading', 'transferring', 27],
  ])
  await queue.run('3')
  for (const id of ids) {
    transfers.get(id).resolve()
    await flushMediaJobs()
  }
  assert.deepEqual(reviewing, ids)
  assert.throws(() => queue.submission(), /MEDIA_NOT_READY/)
  reviews.get('3').resolve({ state: 'ready' })
  await jobs[2]
  assert.deepEqual(queue.snapshot().map(row => row.state), ['uploading', 'uploading', 'ready'])
  assert.throws(() => queue.submission(), /MEDIA_NOT_READY/)
  for (const id of ['1', '2'])
    reviews.get(id).resolve({ state: 'ready' })
  await Promise.all(jobs)
  assert.deepEqual(transferred, ids)
  assert.deepEqual(queue.submission(), ids)
})

test('replacing an aborted upload waits for its active slot and removing a waiting image avoids a reservation', async () => {
  const reservations = new Map()
  const cancelled = []
  const released = []
  let sequence = 0
  const queue = createMediaUploadQueue({
    reserve: ({ requestId }, signal) => {
      const gate = Promise.withResolvers()
      reservations.set(requestId, { ...gate, signal })
      return gate.promise
    },
    upload: async () => {},
    finish: async () => ({ state: 'ready' }),
    status: async () => ({ state: 'ready' }),
    cancel: async id => cancelled.push(id),
    releaseLocal: path => released.push(path),
  }, policy, () => String(++sequence))
  const { added } = queue.add(['one', 'two', 'three'].map(path => ({ ...file, path })))
  const jobs = added.map(id => queue.run(id))
  await flushMediaJobs()
  assert.deepEqual([...reservations.keys()], added)
  await queue.remove('1')
  assert.equal(reservations.get('1').signal.aborted, true)
  const { added: [waiting] } = queue.add([{ ...file, path: 'waiting' }])
  const waitingJob = queue.run(waiting)
  await flushMediaJobs()
  assert.equal(reservations.has(waiting), false)
  await queue.remove(waiting)
  await waitingJob
  assert.deepEqual(released, ['waiting'])

  const { added: [replacement] } = queue.add([{ ...file, path: 'replacement' }])
  const replacementJob = queue.run(replacement)
  const resolveReservation = id => reservations.get(id).resolve({ ...grant, assetId: id, uploadTarget: id })
  resolveReservation('1')
  await jobs[0]
  await flushMediaJobs()
  assert.deepEqual(cancelled, ['1'])
  assert.deepEqual(released, ['waiting', 'one'])
  assert.equal(reservations.has(replacement), true)
  for (const id of ['2', '3', replacement])
    resolveReservation(id)
  await Promise.all([...jobs, replacementJob])
  assert.deepEqual(queue.submission(), ['2', '3', replacement])
})

test('one quarantined image leaves its concurrently approved siblings ready to publish after removal', async () => {
  const reviews = new Map()
  let sequence = 0
  const queue = createMediaUploadQueue({
    reserve: async ({ requestId }) => ({ ...grant, assetId: requestId, uploadTarget: requestId }),
    upload: async () => {},
    finish: ({ assetId }) => {
      const gate = Promise.withResolvers()
      reviews.set(assetId, gate)
      return gate.promise
    },
    status: async () => ({ state: 'ready' }),
    cancel: async () => {},
  }, policy, () => String(++sequence))
  const { added } = queue.add(['one', 'two', 'three'].map(path => ({ ...file, path })))
  const jobs = added.map(id => queue.run(id))
  await flushMediaJobs()
  assert.equal(reviews.size, 3)
  reviews.get('2').resolve({ state: 'quarantined' })
  for (const id of ['1', '3'])
    reviews.get(id).resolve({ state: 'ready' })
  await Promise.all(jobs)
  assert.deepEqual(queue.snapshot().map(row => row.state), ['ready', 'failed', 'ready'])
  assert.throws(() => queue.submission(), /MEDIA_NOT_READY/)
  await queue.remove('2')
  assert.deepEqual(queue.submission(), ['1', '3'])
})

test('a retryable reservation conflict backs off only the affected image and keeps its request id', async () => {
  const retry = Promise.withResolvers()
  const reservations = []
  const delays = []
  let sequence = 0
  const queue = createMediaUploadQueue({
    reserve: async ({ requestId }) => {
      reservations.push(requestId)
      if (reservations.length === 1)
        throw fail('MEDIA_RETRY')
      return { ...grant, assetId: requestId, uploadTarget: requestId }
    },
    upload: async () => {},
    finish: async () => ({ state: 'ready' }),
    status: async () => ({ state: 'ready' }),
    cancel: async () => {},
  }, policy, () => String(++sequence), (ms) => {
    delays.push(ms)
    return retry.promise
  })
  const { added } = queue.add(['one', 'two', 'three'].map(path => ({ ...file, path })))
  const jobs = added.map(id => queue.run(id))
  await Promise.all(jobs.slice(1))
  assert.deepEqual(queue.snapshot().map(row => row.state), ['uploading', 'ready', 'ready'])
  assert.equal(queue.snapshot()[0].phase, 'retrying')
  assert.equal(delays.length, 1)
  assert.ok(delays[0] >= 400 && delays[0] < 600)
  retry.resolve()
  await jobs[0]
  assert.deepEqual(reservations, ['1', '2', '3', '1'])
  assert.deepEqual(queue.submission(), added)
})

test('media save merges repeat taps, refreshes an expired locator and remembers album denial per scope', async () => {
  const variants = []
  const released = []
  let downloads = 0
  let albumCalls = 0
  const viewer = createMediaViewer({
    resolve: async (input) => {
      variants.push(input.variant)
      return { locator: 'fixture' }
    },
    download: async () => {
      if (++downloads === 1)
        throw fail('MEDIA_LOCATOR_EXPIRED')
      return `temporary-${downloads}`
    },
    saveToAlbum: async () => {
      if (++albumCalls === 1)
        throw fail('MEDIA_ALBUM_DENIED')
    },
    release: path => released.push(path),
  })
  const first = viewer.save('post', 'asset')
  assert.equal(viewer.save('post', 'asset'), first)
  await assert.rejects(first, { code: 'MEDIA_ALBUM_DENIED' })
  await assert.rejects(viewer.save('post', 'asset'), { code: 'MEDIA_ALBUM_DENIED' })
  assert.equal(albumCalls, 1)
  assert.deepEqual(variants, ['original', 'original'])
  assert.deepEqual(released, ['temporary-2'])
  viewer.reset()
  await viewer.save('post', 'asset')
  assert.equal(albumCalls, 2)
})

test('media scope reset releases visible paths and discards late downloads before saving', async () => {
  const released = []
  let unblock
  let albumCalls = 0
  let loading
  const started = new Promise((resolve) => {
    loading = resolve
  })
  const viewer = createMediaViewer({
    resolve: async ({ variant }) => ({ locator: variant }),
    download: async (locator) => {
      if (locator === 'thumb')
        return 'shown'
      loading()
      return new Promise((resolve) => {
        unblock = resolve
      })
    },
    saveToAlbum: async () => { albumCalls++ },
    release: path => released.push(path),
  })
  assert.equal(await viewer.load({ postId: 'post', assetId: 'asset', variant: 'thumb' }), 'shown')
  const save = viewer.save('post', 'asset')
  await started
  viewer.reset()
  unblock('late')
  await assert.rejects(save, { name: 'AbortError' })
  assert.deepEqual(released, ['shown', 'late'])
  assert.equal(albumCalls, 0)
})

test('media viewer serializes reads, cancels queued loads without I/O and discards the active late result', async () => {
  let entered
  let finish
  const started = new Promise(resolve => entered = resolve)
  const waiting = new Promise(resolve => finish = resolve)
  const requests = []
  const released = []
  const viewer = createMediaViewer({
    resolve: async (input) => {
      requests.push(input.assetId)
      return { locator: input.assetId }
    },
    download: async () => {
      entered()
      await waiting
      return 'late-owned-file'
    },
    release: path => released.push(path),
    saveToAlbum: async () => assert.fail('cancelled loads cannot save'),
  })
  const first = viewer.load({ postId: 'post', assetId: 'first', variant: 'original' })
  const firstResult = assert.rejects(first, { name: 'AbortError' })
  await started
  const second = viewer.load({ postId: 'post', assetId: 'second', variant: 'original' })
  const secondResult = assert.rejects(second, { name: 'AbortError' })
  assert.deepEqual(requests, ['first'])
  viewer.cancelLoads()
  await secondResult
  finish()
  await firstResult
  assert.deepEqual(requests, ['first'])
  assert.deepEqual(released, ['late-owned-file'])
})

test('120 competing grids share three reads and give every waiting card a first turn', async (t) => {
  const starts = []
  const releases = new Set()
  let active = 0
  let peak = 0
  const cards = Array.from({ length: 120 }, () => createMediaViewer({
    resolve: async ({ postId, assetId }) => {
      starts.push(postId)
      peak = Math.max(peak, ++active)
      return { locator: assetId }
    },
    download: async (locator) => {
      active--
      return locator
    },
    release: path => releases.add(path),
  }))
  await Promise.all(cards.flatMap((card, postId) => [0, 1, 2].map(index =>
    card.load({ postId: String(postId), assetId: `${postId}-${index}`, variant: 'thumb' }),
  )))
  cards.forEach(card => card.reset())
  const lastFirstTurn = starts.indexOf(String(cards.length - 1)) + 1
  t.diagnostic(JSON.stringify({ cards: cards.length, peak, total: starts.length, lastFirstTurn, released: releases.size }))
  assert.equal(peak, 3)
  assert.equal(active, 0)
  assert.equal(starts.length, 360)
  assert.equal(releases.size, 360)
  assert.equal(lastFirstTurn, cards.length + 2)
})

test('media viewer settles every display lease when the port returns one shared path', async () => {
  const released = []
  const viewer = createMediaViewer({ resolve: async () => ({ locator: 'same' }), download: async () => 'shared-path', release: path => released.push(path), saveToAlbum: async () => {} })
  await viewer.load({ postId: 'post', assetId: 'asset', variant: 'original' })
  await viewer.load({ postId: 'post', assetId: 'asset', variant: 'original' })
  viewer.release('shared-path')
  assert.deepEqual(released, ['shared-path'])
  viewer.reset()
  assert.deepEqual(released, ['shared-path', 'shared-path'])
  viewer.reset()
  assert.equal(released.length, 2)
})

test('review C02: a lost upload acknowledgement reconciles without a second write-once upload', async () => {
  let uploads = 0
  let finishes = 0
  const queue = createMediaUploadQueue({
    reserve: async () => grant,
    upload: async () => {
      uploads++
      throw fail('NETWORK_ERROR') // Object stored; only its acknowledgement was lost.
    },
    finish: async () => {
      finishes++
      return { state: 'ready' }
    },
    status: async () => ({ state: 'ready' }),
    cancel: async () => {},
  }, policy, () => 'lost-ack', async () => {})
  queue.add([file])
  await queue.run('lost-ack')
  assert.equal(uploads, 1)
  assert.equal(finishes, 1)
  assert.deepEqual(queue.submission(), ['asset'])
})
test('review C02: an uncertain reconciliation never retries an unconfirmed write-once upload', async () => {
  let uploads = 0
  const queue = createMediaUploadQueue({
    reserve: async () => grant,
    upload: async () => {
      uploads++
      throw fail('NETWORK_ERROR')
    },
    finish: async () => { throw fail('MEDIA_RETRY') },
    status: async () => ({ state: 'reserved' }),
    cancel: async () => {},
  }, policy, () => 'unknown', async () => {})
  queue.add([file])
  await queue.run('unknown')
  assert.equal(uploads, 1)
  assert.equal(queue.snapshot()[0].state, 'failed')
  assert.throws(() => queue.submission(), /MEDIA_NOT_READY/)
})

test('review C01 UI: a ready image expiring in a retained draft is rejected before submission', async (context) => {
  let now = 1000
  context.mock.method(Date, 'now', () => now)
  const queue = createMediaUploadQueue({
    reserve: async () => grant,
    upload: async () => {},
    finish: async () => ({ state: 'ready', expiresAt: 1100 }),
    status: async () => ({ state: 'ready', expiresAt: 1100 }),
    cancel: async () => {},
  }, policy, () => 'expiring')
  queue.add([file])
  await queue.run('expiring')
  assert.deepEqual(queue.submission(), ['asset'])
  now = 1100
  assert.equal(queue.snapshot()[0].state, 'failed')
  assert.equal(queue.snapshot()[0].retryable, false)
  assert.throws(() => queue.submission(), /MEDIA_NOT_READY/)
})
