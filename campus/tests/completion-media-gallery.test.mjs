/* eslint-disable test/no-import-node-test -- The repository runs this suite with node --test. */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { effectScope, reactive } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import './helpers/app-loader.mjs'

const { createCloudMediaPorts } = await import('../src/services/media/cloud.ts')
const { invalidateDisplayCapabilities } = await import('../src/services/media/display-capability-cache.ts')
const { beginPostNavigation, findNavigationRead, holdNavigationCover, parkNavigationRead, setMediaNavigationForeground, setMediaNavigationTarget } = await import('../src/services/media/navigation-reads.ts')
const { createMediaViewer } = await import('../src/services/media/view.ts')

// Real SFC handlers, reactivity, viewer and Cloud chunk transport. Platform
// lifecycle, network responses and app-owned files are synthetic in memory.
const componentUrl = new URL('../src/components/media/PostMediaGallery.vue', import.meta.url)
const { descriptor } = parse(readFileSync(componentUrl, 'utf8'), { filename: fileURLToPath(componentUrl) })
const script = compileScript(descriptor, { id: 'completion-media-gallery' })
const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
const dataModule = source => `data:text/javascript,${encodeURIComponent(source)}`
const vueModule = dataModule(`export * from ${JSON.stringify(import.meta.resolve('vue'))}; export const onUnmounted = callback => globalThis.__galleryHooks.push(callback); export const onBeforeUnmount = callback => globalThis.__galleryHooks.push(callback)`)
const galleryModules = {
  'vue': vueModule,
  '@/services/media/view': new URL('../src/services/media/view.ts', import.meta.url).href,
  './PostMediaViewerFrame.vue': dataModule('export default {}'),
  './detail-preview': new URL('./detail-preview.ts', componentUrl).href,
  './gallery-gestures': new URL('./gallery-gestures.ts', componentUrl).href,
  './thumbnail-grid': new URL('./thumbnail-grid.ts', componentUrl).href,
}
const source = outputText.replace(/from (['"])([^'"]+)\1/g, (_, _quote, specifier) => `from ${JSON.stringify(galleryModules[specifier] ?? import.meta.resolve(specifier))}`)
const { default: Gallery } = await import(dataModule(source))
const displayUrl = new URL('../src/components/CommunityMediaDisplay.vue', import.meta.url)
const displayScript = compileScript(parse(readFileSync(displayUrl, 'utf8'), { filename: fileURLToPath(displayUrl) }).descriptor, { id: 'completion-media-display' })
const { outputText: displayOutput } = ts.transpileModule(displayScript.content, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
const displaySource = displayOutput.replace(/from (['"])([^'"]+)\1/g, (_, _quote, specifier) => {
  let target
  if (specifier === '@dcloudio/uni-app')
    target = dataModule(['onHide', 'onShow'].map(name => `export const ${name} = callback => globalThis.__galleryDisplayHooks.${name} = callback`).join(';'))
  else if (specifier === '../repositories/community/runtime')
    target = dataModule('export const cloudTransport = (...args) => globalThis.__galleryDisplayTransport(...args)')
  else if (specifier === '../stores/community')
    target = dataModule('export const useCommunityStore = () => globalThis.__galleryDisplayStore')
  else if (specifier.endsWith('.vue'))
    target = dataModule('export default {}')
  else if (specifier === 'vue')
    target = vueModule
  else
    target = new URL(`${specifier}.ts`, displayUrl).href
  return `from ${JSON.stringify(target)}`
})
const { default: Display } = await import(dataModule(displaySource))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function gate() {
  let entered
  let release
  const ready = new Promise(resolve => entered = resolve)
  const waiting = new Promise(resolve => release = resolve)
  return { ready, release, async hold(value) {
    entered()
    await waiting
    return value
  } }
}

async function until(condition) {
  for (let attempt = 0; attempt < 30 && !condition(); attempt++) await tick()
  assert.equal(condition(), true, 'the bounded in-memory operation must settle')
}

function fixture({ privateThumbnails = false, inline = false, observeRows = true, directRead = false, verifyReceipt = false, verifyThumb = false, thumbnailBytes = 32, preloadFirstPreview = false, originalIds = [], ids = ['one', 'two', 'three'], beforeResolve, beforeChunk, emit = () => {} } = {}) {
  const bytes = Uint8Array.from({ length: 262145 }, (_, index) => index % 251)
  const images = new Map(ids.map((id, index) => {
    const image = bytes.slice()
    image[0] = index
    return [id, image]
  }))
  const files = new Map()
  const grants = new Map()
  const requests = []
  const removed = []
  const album = []
  const actionSheets = []
  let sequence = 0
  let hold
  let albumHold
  let nextError
  let albumDenied = false
  let thumbnailMode = privateThumbnails ? 'private-derived' : 'original-fallback'
  const intersections = new Map()
  const formerUni = globalThis.uni
  globalThis.uni = {
    ...(observeRows && {
      createIntersectionObserver: () => ({
        relativeToViewport() { return this },
        observe(selector, callback) { intersections.set(selector, callback) },
        disconnect() {},
      }),
    }),
    showActionSheet(options) { actionSheets.push(options) },
  }
  const capabilities = { ok: true, data: { access: true, directRead, verifyMediaFile: verifyReceipt, verifyMediaThumbnail: verifyThumb, chunkBytes: 262144, maxBytes: bytes.length, thumbnailMode } }
  const ports = createCloudMediaPorts(async (action, input) => {
    const directFirst = action === 'readMediaFirstChunk'
    const grant = directFirst ? input : grants.get(input.locator)
    requests.push({ action, input, assetId: grant?.assetId })
    if (action === 'getMediaCapabilities')
      return { ok: true, data: { access: true, chunkBytes: 262144, maxBytes: bytes.length, thumbnailMode } }
    if (action === 'resolveMediaAccess') {
      beforeResolve?.()
      const locator = `synthetic-gallery-${++sequence}`
      grants.set(locator, input)
      return { ok: true, data: { locator } }
    }
    if (action === 'verifyMediaFile') {
      assert.equal(input.receipt, 'v'.repeat(43))
      assert.equal(input.variant, verifyThumb ? 'thumb' : 'preview')
      if (hold) {
        const pending = hold
        hold = undefined
        await pending.hold()
      }
      if (nextError) {
        const code = nextError
        nextError = undefined
        return { ok: false, error: { code } }
      }
      return { ok: true, data: { verified: true } }
    }
    assert.ok(directFirst || action === 'readMediaChunk')
    const index = directFirst ? 0 : input.index
    if (beforeChunk)
      await beforeChunk(grant, index)
    if (hold) {
      const pending = hold
      hold = undefined
      await pending.hold()
    }
    if (nextError) {
      const code = nextError
      nextError = undefined
      return { ok: false, error: { code } }
    }
    const source = images.get(grant.assetId)
    const image = grant.variant === 'thumb' ? source.slice(0, thumbnailBytes) : grant.variant === 'preview' && originalIds.includes(grant.assetId) ? source.slice(0, 64) : source
    const offset = index * 262144
    const part = image.slice(offset, offset + 262144)
    const receipt = verifyReceipt && (grant.variant === 'preview' || (verifyThumb && grant.variant === 'thumb')) ? 'v'.repeat(43) : undefined
    return { ok: true, data: { index, offset, bytes: image.length, mime: 'image/png', base64: Buffer.from(part).toString('base64'), sha256: hash(part), imageSha256: hash(image), done: offset + part.length === image.length, variant: grant.variant, derived: grant.variant === 'thumb', receipt } }
  }, {
    read: async () => assert.fail('gallery must not read selected source files'),
    writeVerified: async (bytes) => {
      const path = `synthetic-gallery-file-${++sequence}`
      files.set(path, bytes.slice())
      return path
    },
    remove: (path) => {
      removed.push(path)
      files.delete(path)
    },
    saveToAlbum: async (path) => {
      if (albumHold) {
        const pending = albumHold
        albumHold = undefined
        await pending.hold()
      }
      if (albumDenied)
        throw Object.assign(new Error('synthetic album denial'), { code: 'MEDIA_ALBUM_DENIED' })
      assert.equal(files.has(path), true)
      album.push(path)
    },
  }, directRead ? capabilities : undefined)
  const viewer = createMediaViewer(ports.read)
  const props = reactive({ postId: 'synthetic-post', items: ids.map(id => ({ id, width: 10, height: 10, mime: 'image/png', ...(originalIds.includes(id) ? { originalAvailable: true } : {}) })), scopeKey: 'synthetic-scope-one', viewer, active: true, inViewport: true, suspended: false, privateThumbnails, inline, preloadFirstPreview })
  globalThis.__galleryHooks = []
  const scope = effectScope()
  const view = scope.run(() => Gallery.setup(props, { expose: () => {}, emit }))
  const hooks = [...globalThis.__galleryHooks]
  const intersect = (selector, ratio) => intersections.get(selector)?.({ intersectionRatio: ratio })
  const enterRow = (row, ratio = 1) => {
    const selector = `.post-media-row-${row}`
    assert.ok(intersections.has(selector), `row ${row} must have its own observer`)
    intersect(selector, ratio)
  }
  const enterViewport = (ratio) => {
    for (const selector of intersections.keys())
      intersect(selector, ratio)
  }
  return { props, view, files, requests, removed, album, actionSheets, readPort: ports.read, failNext: (code = 'NETWORK_ERROR') => nextError = code, denyAlbum: value => albumDenied = value, holdNext: value => hold = value, holdAlbum: value => albumHold = value, enterViewport, enterRow, disableThumbnails: () => thumbnailMode = 'original-fallback', stop() {
    hooks.forEach(callback => callback())
    scope.stop()
    globalThis.uni = formerUni
  } }
}

const mediaScopes = new WeakMap()
let mediaScopeSequence = 0
async function displayFixture(transport, { inline = true, scopeKey = 'scope' } = {}) {
  const backendEnvironment = mediaScopes.get(transport) ?? `synthetic-media-${++mediaScopeSequence}`
  mediaScopes.set(transport, backendEnvironment)
  const formerUni = globalThis.uni
  const formerWx = globalThis.wx
  const observations = []
  globalThis.uni = { createIntersectionObserver: () => ({
    relativeToViewport() { return this },
    observe(selector, callback) { observations.push({ selector, callback }) },
    disconnect() {},
  }) }
  globalThis.wx = {}
  globalThis.__galleryHooks = []
  globalThis.__galleryDisplayHooks = {}
  globalThis.__galleryDisplayTransport = transport
  const store = reactive({ backendMode: 'cloud', backendEnvironment, currentUser: { id: 'synthetic-owner' }, accountState: 'active', accountRevision: 1, ownDataBusy: false })
  globalThis.__galleryDisplayStore = store
  const props = reactive({ postId: 'synthetic-post', items: [{ id: 'one' }], scopeKey, active: true, inline })
  const scope = effectScope()
  const view = scope.run(() => Display.setup(props, { expose: () => {} }))
  const hooks = { ...globalThis.__galleryDisplayHooks }
  const unmount = [...globalThis.__galleryHooks]
  await tick()
  return { view, observations, hooks, props, store, stop() {
    unmount.forEach(callback => callback())
    scope.stop()
    globalThis.uni = formerUni
    globalThis.wx = formerWx
  } }
}

test('closing a detail without onHide preserves its verified files for the wall', async (t) => {
  const capability = { ok: true, data: { access: true, thumbnailMode: 'private-derived' } }
  const key = 'synthetic-detail-unload'
  const f = await displayFixture(async () => capability, { inline: false, scopeKey: key })
  let retained = 0
  let released = 0
  const read = { retainNavigationFiles: () => {
    retained++
    return () => released++
  } }
  t.after(() => {
    setMediaNavigationForeground(false)
    setMediaNavigationForeground(true)
  })
  await until(() => !!f.view.viewer.value)
  f.view.activeCloudRead.port = read
  f.stop()
  assert.equal(retained, 1)
  assert.equal(findNavigationRead(key, JSON.stringify(capability)), read)
  setMediaNavigationForeground(false)
  assert.equal(released, 1)
})

test('a parked private gallery can return without a serial capability lookup', async (t) => {
  const key = 'synthetic-return-with-recent-receipts'
  const read = { retainNavigationFiles: () => () => {} }
  parkNavigationRead(key, 'previous-private-capability', read)
  let metadataCalls = 0
  const f = await displayFixture(async () => {
    metadataCalls++
    return { ok: false }
  }, { inline: false, scopeKey: key })
  t.after(() => {
    f.stop()
    setMediaNavigationForeground(false)
    setMediaNavigationForeground(true)
  })
  await until(() => !!f.view.viewer.value)
  assert.equal(metadataCalls, 0)
  assert.equal(f.view.activeCloudRead.port, read)
})

test('only the selected wall card can hold its native cover and app background invalidates it', (t) => {
  const cleared = []
  t.after(() => {
    setMediaNavigationForeground(false)
    setMediaNavigationForeground(true)
  })
  setMediaNavigationTarget('selected')
  assert.equal(holdNavigationCover('other', () => assert.fail('unselected card held')), undefined)
  const cover = holdNavigationCover('selected', () => cleared.push('selected'))
  assert.ok(cover?.valid())
  assert.equal(holdNavigationCover('selected', () => assert.fail('duplicate hold')), undefined)
  setMediaNavigationForeground(false)
  assert.deepEqual(cleared, ['selected'])
  assert.equal(cover.valid(), false)
  cover.release()
  assert.deepEqual(cleared, ['selected'])
})

test('wall cards cannot start two navigations while a photo mask is pending', () => {
  const first = beginPostNavigation()
  assert.ok(first)
  assert.equal(beginPostNavigation(), undefined)
  first()
  const next = beginPostNavigation()
  assert.ok(next)
  first()
  assert.equal(beginPostNavigation(), undefined, 'a delayed completion cannot unlock the next navigation')
  next()
})

for (const returningFromBackground of [false, true]) {
  test(`wall navigation ${returningFromBackground ? 'drops its old viewer after app background' : 'keeps the same viewer through detail and return'}`, async (t) => {
    const key = 'synthetic-native-cover'
    const f = await displayFixture(async () => ({ ok: true, data: { access: true, thumbnailMode: 'private-derived' } }), { scopeKey: key })
    t.after(() => {
      f.stop()
      setMediaNavigationForeground(false)
      setMediaNavigationForeground(true)
    })
    f.observations[0].callback({ intersectionRatio: 1 })
    await until(() => !!f.view.viewer.value)
    f.view.viewer.value.canRecheckGrid = true
    f.view.gallery.value = { canHoldCover: () => true, maskCommitted: async () => true }
    const original = f.view.viewer.value
    setMediaNavigationTarget(key)
    await f.view.suspendForDetail()
    assert.equal(f.view.suspended.value, true)
    f.hooks.onHide()
    assert.equal(f.view.viewer.value, original)
    if (returningFromBackground) {
      setMediaNavigationForeground(false)
      assert.equal(f.view.viewer.value, undefined)
      setMediaNavigationForeground(true)
    }
    f.hooks.onShow()
    assert.equal(f.view.suspended.value, false)
    assert.equal(f.view.viewer.value, returningFromBackground ? undefined : original)
  })
}

function decodeFirstRow(gallery) {
  for (const [id, ticket] of Object.entries(gallery.view.thumbTickets.value)) {
    gallery.view.thumbDecoded(id, true, { currentTarget: { dataset: { ticket } } })
  }
}

test('return checks the already decoded file while hidden and reveals the same image ticket without reading bytes', async (t) => {
  const f = fixture({ inline: true, privateThumbnails: true, directRead: true, verifyReceipt: true, verifyThumb: true })
  const checked = gate()
  t.after(() => {
    checked.release()
    f.stop()
  })
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  decodeFirstRow(f)
  assert.equal(f.view.canHoldCover(), true, 'native load is tracked with diagnostics disabled')
  const ticket = f.view.thumbTickets.value.one
  const path = f.view.thumbs.value.one
  await assert.rejects(f.props.viewer.recheckGrid({ postId: f.props.postId, assetId: 'one', variant: 'thumb' }, f.view.thumbs.value.two), { code: 'MEDIA_UNAVAILABLE' })
  assert.equal(f.requests.filter(row => row.action === 'verifyMediaFile').length, 0)
  f.props.suspended = true
  assert.equal(f.view.unverifiedThumbs.has('one'), true)
  assert.equal(f.view.thumbTickets.value.one, ticket)
  f.holdNext(checked)
  f.props.suspended = false
  await checked.ready
  assert.equal(f.view.unverifiedThumbs.has('one'), true)
  f.view.open(0)
  assert.equal(f.view.opened.value, false)
  assert.equal(f.view.thumbs.value.one, path)
  checked.release()
  await until(() => f.view.unverifiedThumbs.size === 0)
  assert.equal(f.view.thumbs.value.one, path)
  assert.equal(f.view.thumbTickets.value.one, ticket, 'the native node can reveal its previous decode')
  assert.equal(f.requests.filter(row => row.action === 'readMediaFirstChunk').length, 3)
  assert.equal(f.requests.filter(row => row.action === 'verifyMediaFile').length, 3)
})

test('a retained image denied on return is removed from the grid without replacement bytes', async (t) => {
  const f = fixture({ inline: true, privateThumbnails: true, directRead: true, verifyReceipt: true, verifyThumb: true })
  t.after(() => f.stop())
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  decodeFirstRow(f)
  const path = f.view.thumbs.value.one
  f.props.suspended = true
  f.failNext('FORBIDDEN')
  f.props.suspended = false
  await until(() => f.view.failed.value['access:one'] === true)
  assert.equal(f.view.thumbs.value.one, undefined)
  assert.equal(f.files.has(path), false)
  assert.equal(f.requests.filter(row => row.action === 'readMediaFirstChunk').length, 3)
})

for (const outcome of ['authorized', 'denied']) {
  test(`neighboring card releases its in-flight file lease after a ${outcome} read outlives the navigation lease`, async (t) => {
    const f = fixture({ inline: true, privateThumbnails: true, directRead: true, verifyReceipt: true, verifyThumb: true })
    const checked = gate()
    const returned = createMediaViewer(f.readPort)
    let expire
    t.after(() => {
      checked.release()
      expire?.()
      returned.reset()
      f.stop()
    })
    await until(() => Object.keys(f.view.thumbs.value).length === 3)
    const path = f.view.thumbs.value.one
    expire = f.readPort.retainNavigationFiles()
    assert.ok(expire)
    f.props.active = false
    f.holdNext(checked)
    const read = returned.load({ postId: f.props.postId, assetId: 'one', variant: 'thumb' })
    void read.catch(() => {})
    await checked.ready
    expire()
    expire = undefined
    assert.equal(f.files.has(path), true, 'a started read owns a file lease during the permission check')
    if (outcome === 'denied') {
      f.failNext('FORBIDDEN')
      checked.release()
      await assert.rejects(read, { code: 'FORBIDDEN' })
      assert.equal(f.files.has(path), false, 'a denial invalidates the file even when a reader still owns it')
    }
    else {
      checked.release()
      assert.equal(await read, path)
      assert.equal(f.files.has(path), true)
    }
    assert.equal(f.requests.filter(row => row.action === 'readMediaFirstChunk').length, 3)
    returned.reset()
    assert.equal(f.files.has(path), false)
  })
}

test('generic cloud media denial shares one post read and only verified unavailability clears the gallery', async (t) => {
  const capability = { ok: true, data: { access: true, thumbnailMode: 'private-derived' } }
  const readable = gate()
  const calls = []
  const f = await displayFixture(async (action, input) => {
    if (action === 'getMediaCapabilities')
      return capability
    assert.equal(action, 'getPost')
    calls.push(input)
    if (calls.length === 1)
      return readable.hold({ ok: true, data: { id: input.postId } })
    if (calls.length === 2)
      throw Object.assign(new Error('synthetic network failure'), { code: 'NETWORK_ERROR' })
    return { ok: false, error: { code: 'POST_HIDDEN' } }
  })
  t.after(() => f.stop())
  f.observations[0].callback({ intersectionRatio: 1 })
  await until(() => !!f.view.viewer.value)
  const original = f.view.viewer.value
  const pending = f.view.checkPostAccess()
  await readable.ready
  await f.view.checkPostAccess()
  assert.deepEqual(calls, [{ postId: f.props.postId }])
  readable.release()
  await pending
  assert.equal(f.view.viewer.value, original)
  await f.view.checkPostAccess()
  assert.equal(f.view.viewer.value, original, 'a network error does not confirm loss of post access')
  await f.view.checkPostAccess()
  assert.equal(f.view.viewer.value, undefined)
  assert.equal(f.view.unavailable.value, 'post')
  f.observations[0].callback({ intersectionRatio: 0 })
  f.observations[0].callback({ intersectionRatio: 1 })
  await tick()
  assert.equal(f.view.viewer.value, undefined, 'a confirmed hidden post cannot remount when scrolled back')
})

test('old post access denial cannot clear a replacement gallery after post or account changes', async (t) => {
  const capability = { ok: true, data: { access: true, thumbnailMode: 'private-derived' } }
  const oldResults = [gate(), gate()]
  const queries = []
  const f = await displayFixture(async (action, input) => {
    if (action === 'getMediaCapabilities')
      return capability
    assert.equal(action, 'getPost')
    queries.push(input.postId)
    return oldResults[queries.length - 1].hold({ ok: false, error: { code: 'FORBIDDEN' } })
  })
  t.after(() => f.stop())
  async function activateCurrent() {
    await tick()
    f.observations.at(-1).callback({ intersectionRatio: 1 })
    await until(() => !!f.view.viewer.value)
    return f.view.viewer.value
  }
  await activateCurrent()
  const oldPost = f.view.checkPostAccess()
  await oldResults[0].ready
  f.props.postId = 'replacement'
  const replacement = await activateCurrent()
  oldResults[0].release()
  await oldPost
  assert.equal(f.view.viewer.value, replacement)

  const oldAccount = f.view.checkPostAccess()
  await oldResults[1].ready
  f.store.accountRevision += 2
  const returned = await activateCurrent()
  oldResults[1].release()
  await oldAccount
  assert.equal(f.view.viewer.value, returned)
  assert.deepEqual(queries, ['synthetic-post', 'replacement'])
})

test('inline media checks capability only while visible and rejects a late reply after viewport exit or account change', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 })
  const capability = { ok: true, data: { access: true, thumbnailMode: 'private-derived' } }
  const delayed = gate()
  let calls = 0
  const f = await displayFixture(async (action) => {
    assert.equal(action, 'getMediaCapabilities')
    calls++
    if (calls === 1)
      return delayed.hold(capability)
    if (calls === 2)
      return { ok: true, data: { access: true, thumbnailMode: 'original-fallback' } }
    return capability
  })
  assert.equal(f.observations[0].selector, '.inline-media-slot')
  assert.equal(calls, 0)
  const viewport = f.observations[0].callback
  viewport({ intersectionRatio: 0 })
  assert.equal(calls, 0)
  viewport({ intersectionRatio: 1 })
  await delayed.ready
  viewport({ intersectionRatio: 0 })
  delayed.release()
  await tick()
  assert.equal(f.view.viewer.value, undefined)
  t.mock.timers.tick(15_001)
  viewport({ intersectionRatio: 1 })
  await tick()
  assert.equal(f.view.viewer.value, undefined, 'fallback mode cannot mount the inline viewer')
  viewport({ intersectionRatio: 0 })
  viewport({ intersectionRatio: 1 })
  await until(() => !!f.view.viewer.value)
  f.store.accountRevision++
  assert.equal(f.view.viewer.value, undefined)
  viewport({ intersectionRatio: 1 })
  await tick()
  assert.equal(calls, 3, 'the stale observer cannot charge another request')
  const fresh = f.observations.at(-1).callback
  fresh({ intersectionRatio: 1 })
  await until(() => !!f.view.viewer.value)
  f.hooks.onHide()
  assert.equal(f.view.viewer.value, undefined)
  f.stop()
})

test('three visible media cards share a pending capability check and keep independent viewers', async (t) => {
  const delayed = gate()
  let calls = 0
  const transport = async (action) => {
    assert.equal(action, 'getMediaCapabilities')
    calls++
    return delayed.hold({ ok: true, data: { access: true, thumbnailMode: 'private-derived' } })
  }
  const cards = []
  t.after(() => cards.reverse().forEach(card => card.stop()))
  for (let index = 0; index < 3; index++)
    cards.push(await displayFixture(transport))
  for (const card of cards)
    card.observations[0].callback({ intersectionRatio: 1 })
  await delayed.ready
  assert.equal(calls, 1)
  delayed.release()
  await until(() => cards.every(card => card.view.viewer.value))
  assert.equal(new Set(cards.map(card => card.view.viewer.value)).size, 3)
  const viewport = cards[0].observations[0].callback
  viewport({ intersectionRatio: 0 })
  viewport({ intersectionRatio: 1 })
  await until(() => !!cards[0].view.viewer.value)
  assert.equal(calls, 1, 'briefly revisiting a card reuses only the verified display capability')
})

test('scrolling away from three loaded photo grids releases the oldest and keeps the two recent grids', async (t) => {
  const cards = []
  t.after(() => cards.reverse().forEach(card => card.stop()))
  for (let i = 0; i < 3; i++) {
    const card = await displayFixture(async () => ({ ok: true, data: { access: true, thumbnailMode: 'private-derived' } }))
    cards.push(card)
    card.observations[0].callback({ intersectionRatio: 1 })
    await until(() => !!card.view.viewer.value)
    card.view.coverReady.value = true
    card.observations[0].callback({ intersectionRatio: 0 })
  }
  assert.equal(cards[0].view.viewer.value, undefined)
  assert.ok(cards[1].view.viewer.value)
  assert.ok(cards[2].view.viewer.value)
})

test('an active feed card scrolled back 23 times reads its thumbnails once and discards the denied image', async (t) => {
  let calls = 0
  const card = await displayFixture(async () => {
    calls++
    return { ok: true, data: { access: true, thumbnailMode: 'private-derived' } }
  })
  const viewport = card.observations[0].callback
  viewport({ intersectionRatio: 1 })
  await until(() => !!card.view.viewer.value)
  // Bind the same child props/event as the display template. This viewer uses
  // the actual chunk transport with a synthetic filesystem.
  const gallery = fixture({ privateThumbnails: true, inline: true, emit(event, ready) {
    assert.equal(event, 'coverReady')
    card.view.coverReady.value = ready
  } })
  t.after(() => {
    gallery.stop()
    card.stop()
  })
  card.view.viewer.value = gallery.props.viewer
  const scroll = (ratio) => {
    viewport({ intersectionRatio: ratio })
    gallery.props.inViewport = card.view.cardInView.value
  }
  await until(() => card.view.coverReady.value === true)
  const path = gallery.view.thumbs.value.one
  gallery.view.open(0)
  await until(() => !!gallery.view.previews.value.one)
  for (let visit = 0; visit < 23; visit++) {
    scroll(0)
    assert.equal(gallery.view.opened.value, false)
    assert.deepEqual(gallery.view.previews.value, {})
    scroll(1)
  }
  assert.equal(calls, 1)
  assert.equal(gallery.files.has(path), true)
  assert.deepEqual(gallery.requests.filter(row => row.action === 'resolveMediaAccess' && row.input.variant === 'thumb').map(row => row.input.assetId), ['one', 'two', 'three'])
  gallery.failNext('FORBIDDEN')
  gallery.view.open(0)
  await until(() => gallery.view.failed.value['access:one'] === true)
  assert.equal(card.view.coverReady.value, false)
  assert.equal(gallery.files.has(path), false)
  scroll(0)
  assert.equal(card.view.viewer.value, undefined)
  scroll(1)
  await until(() => !!card.view.viewer.value)
  assert.equal(calls, 1, 'capability reuse cannot restore a denied thumbnail')
})

for (const transition of ['account change', 'background and return']) {
  test(`media display rechecks capability after ${transition} while a previous response is outstanding`, async (t) => {
    const delayed = gate()
    let calls = 0
    const f = await displayFixture(async () => {
      calls++
      return calls === 1
        ? delayed.hold({ ok: true, data: { access: true, thumbnailMode: 'private-derived' } })
        : { ok: true, data: { access: false } }
    })
    t.after(f.stop)
    f.observations[0].callback({ intersectionRatio: 1 })
    await delayed.ready
    if (transition === 'account change') {
      f.store.accountRevision++
    }
    else {
      f.hooks.onHide()
      invalidateDisplayCapabilities()
      f.hooks.onShow()
    }
    await tick()
    f.observations.at(-1).callback({ intersectionRatio: 1 })
    await tick()
    assert.equal(calls, 2)
    delayed.release()
    await tick()
    assert.equal(f.view.viewer.value, undefined)
  })
}

test('feed reads grid thumbnails, opens the tapped photo, and saves only on explicit request', async () => {
  const f = fixture({ inline: true, privateThumbnails: true })
  await until(() => !!f.view.thumbs.value.one)
  const grants = () => f.requests.filter(row => row.action === 'resolveMediaAccess').map(row => [row.input.assetId, row.input.variant])
  const gridGrants = [['one', 'thumb'], ['two', 'thumb'], ['three', 'thumb']]
  assert.deepEqual(grants(), gridGrants)
  f.view.open(1)
  await until(() => !!f.view.previews.value.two)
  assert.equal(f.view.current.value, 1)
  assert.deepEqual(grants(), [...gridGrants, ['two', 'preview']])
  f.view.step(1)
  await until(() => !!f.view.previews.value.three)
  assert.equal(f.view.previews.value.two, undefined)
  assert.deepEqual(grants().at(-1), ['three', 'preview'])
  assert.deepEqual(f.album, [])
  await f.view.save('three')
  f.view.close()
  await f.view.save('one')
  assert.equal(f.view.opened.value, false)
  assert.equal(f.files.size, 3)
  assert.deepEqual(f.view.previews.value, {})
  assert.equal(f.album.length, 1)
  f.props.active = false
  assert.equal(f.files.size, 0)
  f.stop()
  const fallback = fixture({ inline: true })
  await tick()
  fallback.view.open(0)
  await fallback.view.save('one')
  assert.deepEqual(fallback.requests, [])
  fallback.stop()
})

test('feed and shared detail lay out 1–9 photos in selection order and open the last tile directly', async () => {
  for (const inline of [true, false]) {
    for (let count = 1; count <= 9; count++) {
      const ids = Array.from({ length: count }, (_, i) => `photo-${i + 1}`)
      const f = fixture({ inline, ids, privateThumbnails: true, originalIds: [ids.at(-1)] })
      try {
        await tick()
        f.enterViewport(1)
        await until(() => Object.keys(f.view.thumbs.value).length === count)
        const columns = f.view.layout.value.columns
        const rows = Array.from({ length: Math.ceil(count / columns) }, (_, row) => ids.slice(row * columns, (row + 1) * columns).length)
        assert.deepEqual(rows, [[1], [2], [3], [2, 2], [3, 2], [3, 3], [3, 3, 1], [3, 3, 2], [3, 3, 3]][count - 1])
        const initial = f.requests.filter(row => row.action === 'resolveMediaAccess')
        assert.deepEqual(initial.map(row => row.input.assetId), ids)
        assert.ok(initial.every(row => row.input.variant === (count === 1 ? 'preview' : 'thumb')))
        f.view.open(count - 1)
        const selected = ids.at(-1)
        await until(() => !!f.view.previews.value[selected])
        assert.equal(f.view.current.value + 1, count)
        assert.equal(f.view.offersOriginal(selected), true)
        assert.ok(f.requests.filter(row => row.action === 'resolveMediaAccess').every(row => row.input.variant !== 'original'))
        f.view.toggleZoom()
        assert.equal(f.view.zoomed.value, true)
      }
      finally {
        f.stop()
      }
    }
  }
})

test('single portrait, landscape, square and long photos reserve the right space before image data arrives', () => {
  const f = fixture({ privateThumbnails: true, ids: ['one'] })
  try {
    const photo = f.props.items[0]
    for (const [width, height, occupied, padding, longPhoto] of [[1600, 900, '100%', '56.25%', false], [900, 900, '80%', '100%', false], [720, 1280, '68%', '145%', false], [400, 2200, '68%', '145%', true]]) {
      Object.assign(photo, { width, height })
      assert.equal(f.view.layout.value.grid.width, occupied)
      assert.equal(f.view.layout.value.cell.paddingTop, padding)
      assert.equal(f.view.layout.value.longPhoto, longPhoto)
    }
  }
  finally {
    f.stop()
  }
})

test('nine-photo original reports chunk progress and saving acknowledges the album write', async (t) => {
  const ids = Array.from({ length: 9 }, (_, i) => `photo-${i + 1}`)
  const pending = gate()
  const f = fixture({ inline: true, privateThumbnails: true, ids, originalIds: [ids[8]], beforeChunk(grant, index) {
    if (grant.variant === 'original' && index === 1)
      return pending.hold()
  } })
  t.after(f.stop)
  await tick()
  f.enterViewport(1)
  await until(() => Object.keys(f.view.thumbs.value).length === 9)
  const id = ids[8]
  f.view.open(8)
  await until(() => !!f.view.previews.value[id])
  const original = f.view.load(id, 'original')
  await pending.ready
  assert.ok(f.view.originalProgress.value > 0 && f.view.originalProgress.value < 100)
  pending.release()
  await original
  f.view.originalDecoded(id, true, { currentTarget: { dataset: { ticket: f.view.original.value.ticket } } })
  const album = gate()
  f.holdAlbum(album)
  const saving = f.view.save(id)
  await album.ready
  assert.equal(f.view.savingProgress.value, 100)
  assert.equal(f.view.savingId.value, id)
  album.release()
  await saving
  assert.deepEqual(f.album, [f.view.original.value.path])
})

test('after a post-wide withdrawal all nine grid files and the full-screen overlay are released', async (t) => {
  const ids = Array.from({ length: 9 }, (_, i) => `photo-${i + 1}`)
  const f = fixture({ inline: true, privateThumbnails: true, ids })
  t.after(f.stop)
  await tick()
  f.enterViewport(1)
  await until(() => Object.keys(f.view.thumbs.value).length === 9)
  f.failNext('POST_HIDDEN')
  f.view.open(8)
  await until(() => f.view.opened.value === false)
  assert.equal(f.files.size, 0)
  assert.deepEqual(f.view.thumbs.value, {})
  assert.ok(ids.every(id => f.view.isFailed('thumb', id)))
})

test('real gallery starts with unloaded placeholders and only the selected slide requests preview bytes', async () => {
  const f = fixture()
  await tick()
  assert.deepEqual(f.requests, [])
  assert.equal(f.view.pending.size, 0)
  assert.deepEqual(f.view.thumbs.value, {})
  f.view.open(1)
  await until(() => !!f.view.previews.value.two)
  assert.deepEqual(f.requests.filter(row => row.action === 'readMediaChunk').map(row => row.assetId), ['two', 'two'])
  assert.ok(f.requests.filter(row => row.action === 'resolveMediaAccess').every(row => row.input.variant === 'preview'))
  assert.equal(f.view.thumbs.value.two, f.view.previews.value.two)
  assert.equal(f.files.size, 1)
  f.stop()
  assert.equal(f.files.size, 0)
  assert.equal(f.removed.length, 1)
})

test('the full-screen button reads only an opted-in original and the album saves the version already displayed', async (t) => {
  const f = fixture({ privateThumbnails: true, originalIds: ['one'] })
  t.after(f.stop)
  const grants = () => f.requests.filter(row => row.action === 'resolveMediaAccess').map(row => [row.input.assetId, row.input.variant])
  const button = descriptor.template.content.match(/<button\s+v-if="items\[current\] && offersOriginal\(items\[current\]\.id\)"[^>]+>/)?.[0]
  assert.match(button ?? '', /@tap="load\(items\[current\]\.id, 'original'\)"/)
  assert.match(descriptor.template.content, /@load="originalDecoded\(item\.id, true, \$event\)" @error="originalDecoded\(item\.id, false, \$event\)"/)
  assert.equal(f.view.offersOriginal('one'), false)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const preview = f.view.previews.value.one
  assert.equal(f.files.get(preview).length, 64)
  assert.equal(f.view.offersOriginal('one'), true)
  await f.view.save('one')
  assert.deepEqual(f.album, [preview])
  assert.deepEqual(grants(), [['one', 'thumb'], ['two', 'thumb'], ['three', 'thumb'], ['one', 'preview'], ['one', 'preview']])

  const pending = gate()
  f.holdNext(pending)
  const loading = f.view.load('one', 'original')
  await pending.ready
  await f.view.load('one', 'original')
  assert.equal(f.view.original.value, undefined)
  assert.equal(f.view.previews.value.one, preview)
  pending.release()
  await loading
  const original = f.view.original.value.path
  assert.equal(f.files.get(original).length, 262145)
  assert.equal(grants().filter(([, variant]) => variant === 'original').length, 1)
  const event = { currentTarget: { dataset: { ticket: f.view.original.value.ticket } } }
  assert.equal(f.view.original.value.ready, false)
  assert.equal(f.view.previews.value.one, preview)
  await f.view.save('one')
  assert.deepEqual(f.album, [preview, preview])
  f.view.originalDecoded('one', true, event)
  assert.equal(f.view.original.value.ready, true)
  await f.view.save('one')
  assert.deepEqual(f.album, [preview, preview, original])
  f.view.step(1)
  await until(() => !!f.view.previews.value.two)
  assert.equal(f.view.offersOriginal('two'), false)
  await f.view.load('two', 'original')
  assert.equal(grants().some(([id, variant]) => id === 'two' && variant === 'original'), false)
  assert.equal(f.view.original.value, undefined)
  assert.equal(f.files.has(original), false)
  f.view.step(-1)
  await until(() => !!f.view.previews.value.one)
  assert.deepEqual(grants().at(-1), ['one', 'preview'])
  f.view.close()
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  assert.deepEqual(grants().at(-1), ['one', 'preview'])
})

test('an inline original keeps the preview on transfer or decode failure and discards a late result after switching or withdrawal', async (t) => {
  const f = fixture({ privateThumbnails: true, inline: true, originalIds: ['one'] })
  t.after(f.stop)
  await until(() => !!f.view.thumbs.value.one)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const preview = f.view.previews.value.one
  assert.equal(f.view.offersOriginal('one'), true)
  f.failNext()
  await f.view.load('one', 'original')
  assert.equal(f.view.failed.value['original:one'], true)
  assert.equal(f.view.original.value, undefined)
  assert.equal(f.view.previews.value.one, preview)
  await f.view.load('one', 'original')
  const original = f.view.original.value.path
  const previousDecode = { currentTarget: { dataset: { ticket: f.view.original.value.ticket } } }
  f.view.originalDecoded('one', false, previousDecode)
  assert.equal(f.files.has(original), false)
  assert.equal(f.view.previews.value.one, preview)
  assert.equal(f.files.has(preview), true)

  const pending = gate()
  f.holdNext(pending)
  const outstanding = f.view.load('one', 'original')
  await pending.ready
  f.view.step(1)
  pending.release()
  await outstanding
  await until(() => !!f.view.previews.value.two)
  assert.equal(f.view.original.value, undefined)
  f.view.step(-1)
  await until(() => !!f.view.previews.value.one)
  await f.view.load('one', 'original')
  const withdrawn = f.view.original.value.path
  f.view.originalDecoded('one', true, previousDecode)
  assert.equal(f.view.original.value.ready, false)
  f.view.originalDecoded('one', false, previousDecode)
  assert.equal(f.view.original.value.path, withdrawn)
  delete f.props.items[0].originalAvailable
  assert.equal(f.files.has(withdrawn), false)
  assert.equal(f.view.original.value, undefined)
  assert.equal(f.view.offersOriginal('one'), false)
})

test('a broken copy leaves the other version available on demand, but losing post access blocks both', async (t) => {
  const f = fixture({ privateThumbnails: true, originalIds: ['one'] })
  t.after(f.stop)
  const variants = () => f.requests.filter(row => row.action === 'resolveMediaAccess' && row.input.assetId === 'one').map(row => row.input.variant)
  await until(() => !!f.view.thumbs.value.one)
  f.failNext('INVALID_INPUT')
  f.view.open(0)
  await until(() => f.view.failed.value['preview:one'] === true)
  assert.deepEqual(variants(), ['thumb', 'preview'])
  assert.equal(f.view.canLoadOriginal('one'), true)
  assert.equal(f.view.canSave('one'), false)
  await f.view.load('one', 'original')
  f.view.originalDecoded('one', true, { currentTarget: { dataset: { ticket: String(f.view.original.value.ticket) } } })
  assert.equal(f.view.canSave('one'), true)
  await f.view.save('one')
  assert.deepEqual(variants(), ['thumb', 'preview', 'original', 'original'])

  f.view.close()
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const preview = f.view.previews.value.one
  f.failNext('INVALID_INPUT')
  await f.view.load('one', 'original')
  assert.equal(f.view.previews.value.one, preview)
  assert.equal(f.view.canSave('one'), true)
  assert.equal(f.view.canLoadOriginal('one'), true)
  f.failNext('FORBIDDEN')
  await f.view.load('one', 'original')
  assert.equal(f.view.previews.value.one, undefined)
  assert.equal(f.view.canLoadOriginal('one'), false)
  assert.equal(f.view.canSave('one'), false)
})

test('gallery preview and positive save reuse a verified preview, close keeps the grid lease and hide releases it', async () => {
  const f = fixture()
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const path = f.view.thumbs.value.one
  f.view.close()
  assert.deepEqual(f.view.previews.value, {})
  assert.equal(f.files.has(path), true)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  await f.view.save('one')
  assert.deepEqual(f.album, [path])
  assert.equal(f.view.notice.value, '图片已保存到相册。')
  assert.deepEqual(f.requests.filter(row => row.action === 'readMediaChunk').map(row => row.input.index), [0, 1, 0, 0])
  f.props.active = false
  assert.equal(f.files.size, 0)
  assert.deepEqual(f.removed, [path])
  f.stop()
  assert.deepEqual(f.removed, [path])
})

test('rapid slide changes cancel the prior read before another chunk, and close does not leave a loading placeholder', async () => {
  const f = fixture()
  const pending = gate()
  f.holdNext(pending)
  f.view.open(0)
  await pending.ready
  f.view.open(1)
  pending.release()
  await until(() => !!f.view.previews.value.two)
  assert.deepEqual(f.requests.filter(row => row.action === 'readMediaChunk' && row.assetId === 'one').map(row => row.input.index), [0])
  assert.equal(f.view.thumbs.value.one, undefined)
  assert.equal(f.view.failed.value['preview:one'], false)
  const closing = gate()
  f.holdNext(closing)
  f.view.open(2)
  await closing.ready
  f.view.close()
  closing.release()
  await tick()
  assert.equal(f.view.opened.value, false)
  assert.equal(f.view.pending.size, 0)
  assert.equal(f.view.thumbs.value.three, undefined)
  assert.equal(f.requests.filter(row => row.action === 'readMediaChunk' && row.assetId === 'three').length, 1)
  f.stop()
  assert.equal(f.files.size, 0)
})

test('scope changes discard late preview bytes and explicit retry can recover without automatic repeated transfers', async () => {
  const f = fixture()
  const pending = gate()
  f.holdNext(pending)
  f.view.open(0)
  await pending.ready
  f.props.scopeKey = 'synthetic-scope-two'
  pending.release()
  await tick()
  assert.deepEqual(f.view.thumbs.value, {})
  assert.equal(f.files.size, 0)
  f.failNext()
  f.view.open(1)
  await until(() => f.view.failed.value['preview:two'] === true)
  assert.equal(f.requests.filter(row => row.action === 'readMediaChunk' && row.assetId === 'two').length, 1)
  f.view.open(1)
  await until(() => !!f.view.previews.value.two)
  assert.equal(f.requests.filter(row => row.action === 'readMediaChunk' && row.assetId === 'two').length, 3)
  f.stop()
})

test('detail loads its first thumbnail row immediately and keeps the tapped cover visible until WeChat decodes the verified preview', async () => {
  const f = fixture({ privateThumbnails: true })
  await tick()
  f.enterViewport(0)
  assert.deepEqual(f.requests.filter(row => row.action === 'resolveMediaAccess').map(row => [row.input.assetId, row.input.variant]), [['one', 'thumb'], ['two', 'thumb'], ['three', 'thumb']])
  f.enterViewport(0.5)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  assert.deepEqual(f.requests.filter(row => row.action === 'resolveMediaAccess').map(row => row.input.variant), ['thumb', 'thumb', 'thumb'])
  const thumbnail = f.view.thumbs.value.one
  assert.equal(f.files.get(thumbnail).length, 32)
  const pending = gate()
  f.holdNext(pending)
  f.view.open(0)
  await pending.ready
  assert.equal(f.view.loadingThumbnail('one'), thumbnail)
  assert.equal(f.view.loadingThumbnail('two'), undefined)
  const frame = f.view.zoomRevision.value
  const requestsBeforeZoom = f.requests.length
  f.view.toggleZoom()
  assert.equal(f.view.initialScale.value, 2)
  assert.equal(f.view.zoomRevision.value, frame)
  assert.equal(f.requests.length, requestsBeforeZoom)
  assert.equal(f.view.pending.has('preview:one'), true)
  assert.equal(f.view.canSave('one'), false)
  f.view.offerSave('one')
  await f.view.save('one')
  assert.deepEqual(f.actionSheets, [])
  assert.deepEqual(f.album, [])
  assert.equal(f.requests.filter(row => row.action === 'resolveMediaAccess' && row.input.variant === 'preview').length, 1)
  pending.release()
  await until(() => !!f.view.previews.value.one)
  const preview = f.view.previews.value.one
  assert.equal(f.files.get(preview).length, 262145)
  assert.equal(f.view.loadingThumbnail('one'), thumbnail)
  const ticket = f.view.previewFrame.value.ticket
  f.view.previewDecoded('one', true, { currentTarget: { dataset: { ticket: ticket - 1 } } })
  assert.equal(f.view.loadingThumbnail('one'), thumbnail)
  f.view.previewDecoded('one', true, { currentTarget: { dataset: { ticket } } })
  assert.equal(f.view.loadingThumbnail('one'), undefined)
  assert.equal(f.view.zoomRevision.value, frame)
  assert.equal(f.view.zoomed.value, true)
  assert.equal(f.view.canSave('one'), true)
  f.view.offerSave('one')
  assert.equal(f.actionSheets.length, 1)
  assert.deepEqual(f.actionSheets[0].itemList, ['保存图片'])
  assert.deepEqual(f.album, [])
  f.actionSheets[0].success({ tapIndex: 0 })
  await until(() => f.album.length === 1)
  assert.deepEqual(f.album, [preview])
  f.view.close()
  assert.equal(f.files.has(preview), false)
  assert.equal(f.files.has(thumbnail), true)
  f.props.active = false
  assert.equal(f.files.size, 0)
  f.stop()
})

test('three cold detail thumbnails take one simulated network interval and each publishes independently', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 })
  const delays = { one: 900, two: 600, three: 300 }
  const started = []
  const f = fixture({ privateThumbnails: true, beforeChunk({ assetId }) {
    started.push([assetId, Date.now()])
    return new Promise(resolve => setTimeout(resolve, delays[assetId]))
  } })
  t.after(f.stop)
  await tick()
  assert.deepEqual(started, [['one', 10000], ['two', 10000], ['three', 10000]])
  for (const id of ['three', 'two', 'one']) {
    assert.equal(f.view.thumbs.value[id], undefined)
    t.mock.timers.tick(300)
    await tick()
    assert.ok(f.view.thumbs.value[id])
  }
  assert.equal(f.files.size, 3)
})

test('leaving a detail with three thumbnail reads outstanding discards every late result', async (t) => {
  const stalled = gate()
  const f = fixture({ privateThumbnails: true, beforeChunk: () => stalled.hold() })
  t.after(f.stop)
  await until(() => f.requests.filter(row => row.action === 'readMediaChunk').length === 3)
  f.props.active = false
  stalled.release()
  await tick()
  assert.deepEqual(f.view.thumbs.value, {})
  assert.equal(f.files.size, 0)
  assert.equal(f.view.pending.size, 0)
})

test('two independent thumbnails can be zoomed while a third source times out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 })
  const f = fixture({ privateThumbnails: true, async beforeChunk({ assetId, variant }) {
    if (variant !== 'thumb')
      return
    await new Promise(resolve => setTimeout(resolve, { one: 300, two: 600, three: 6000 }[assetId]))
    if (assetId === 'three')
      throw Object.assign(new Error('synthetic slow source'), { code: 'MEDIA_READ_TIMEOUT' })
  } })
  t.after(f.stop)
  await tick()
  assert.deepEqual(f.requests.filter(row => row.action === 'readMediaChunk').map(row => row.assetId), ['one', 'two', 'three'])
  for (const [index, id] of ['one', 'two'].entries()) {
    t.mock.timers.tick(300)
    await tick()
    assert.equal(f.files.get(f.view.thumbs.value[id])[0], index)
    f.view.open(index)
    assert.equal(f.view.canZoom.value, true)
    const reads = f.requests.length
    f.view.toggleZoom()
    assert.equal(f.view.zoomed.value, true)
    assert.equal(f.requests.length, reads)
    f.view.close()
  }
  assert.ok(f.view.pending.has('thumb:three'))
  t.mock.timers.tick(5400)
  await tick()
  assert.equal(f.view.isFailed('thumb', 'three'), true)
  assert.deepEqual(Object.keys(f.view.thumbs.value).sort(), ['one', 'two'])
  assert.equal(f.requests.filter(row => row.action === 'readMediaChunk' && row.assetId === 'three').length, 1)
})

test('tapping detail during the first thumbnail transfer finishes it once before the selected preview', async (t) => {
  const f = fixture({ privateThumbnails: true })
  t.after(f.stop)
  const pending = gate()
  f.holdNext(pending)
  await pending.ready
  f.enterViewport(1)
  f.view.open(0)
  f.view.open(0)
  const grants = () => f.requests.filter(row => row.action === 'resolveMediaAccess').map(row => [row.input.assetId, row.input.variant])
  const firstRow = [['one', 'thumb'], ['two', 'thumb'], ['three', 'thumb']]
  assert.deepEqual(grants(), firstRow)
  pending.release()
  await until(() => !!f.view.previews.value.one)
  assert.deepEqual(grants(), [...firstRow, ['one', 'preview']])
  const stale = f.view.previewFrame.value.ticket
  f.view.step(1)
  await until(() => !!f.view.previews.value.two)
  assert.deepEqual(grants(), [...firstRow, ['one', 'preview'], ['two', 'preview']])
  f.view.previewDecoded('one', true, { currentTarget: { dataset: { ticket: stale } } })
  assert.equal(f.view.previewFrame.value.ready, false)
  f.view.previewDecoded('two', false, { currentTarget: { dataset: { ticket: f.view.previewFrame.value.ticket } } })
  assert.equal(f.view.isFailed('preview', 'two'), true)
  assert.equal(f.view.loadingThumbnail('two'), f.view.thumbs.value.two)
})

test('the selected clear preview opens while its direct thumbnail is still stalled', async (t) => {
  const thumbnail = gate()
  let attempts = 0
  const f = fixture({ privateThumbnails: true, directRead: true, originalIds: ['one'], beforeChunk(grant) {
    if (grant.assetId === 'one' && grant.variant === 'thumb' && ++attempts === 1)
      return thumbnail.hold()
  } })
  t.after(f.stop)
  t.after(thumbnail.release)
  await thumbnail.ready
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const path = f.view.previews.value.one
  f.view.previewDecoded('one', true, { currentTarget: { dataset: { ticket: f.view.previewFrame.value.ticket } } })
  assert.equal(f.view.previewFrame.value.ready, true)
  assert.equal(f.files.get(path).length, 64)
  assert.equal(f.view.thumbs.value.one, undefined)
  assert.deepEqual(f.requests.filter(row => row.assetId === 'one').map(row => row.input.variant), ['thumb', 'preview'])
  f.view.close()
  thumbnail.release()
  await until(() => !!f.view.thumbs.value.one)
  assert.equal(attempts, 2)
  assert.equal(f.files.has(path), false)
})

test('a single-photo clear cover in flight is handed to the viewer without a second download', async (t) => {
  const pending = gate()
  let reads = 0
  const f = fixture({ privateThumbnails: true, directRead: true, originalIds: ['one'], ids: ['one'], beforeChunk() {
    if (++reads === 1)
      return pending.hold()
  } })
  t.after(f.stop)
  t.after(pending.release)
  await pending.ready
  f.view.open(0)
  pending.release()
  await until(() => !!f.view.previews.value.one)
  const path = f.view.previews.value.one
  assert.equal(path, f.view.thumbs.value.one)
  assert.equal(reads, 1)
  f.view.close()
  assert.equal(f.files.has(path), true)
  assert.equal(f.view.thumbs.value.one, path)
})

test('returning to a clear photo rechecks its receipt without transferring the image body again', async (t) => {
  const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, originalIds: ['one', 'two'] })
  t.after(f.stop)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  async function decoded(id) {
    await until(() => !!f.view.previews.value[id])
    f.view.previewDecoded(id, true, { currentTarget: { dataset: { ticket: f.view.previewFrame.value.ticket } } })
    return f.view.previews.value[id]
  }
  f.view.open(0)
  const first = await decoded('one')
  f.view.open(1)
  await decoded('two')
  f.view.open(0)
  assert.equal(f.view.previews.value.one, undefined)
  assert.equal(await decoded('one'), first)
  assert.deepEqual(f.requests.filter(row => row.input.variant === 'preview').map(row => [row.action, row.input.assetId]), [
    ['readMediaFirstChunk', 'one'],
    ['readMediaFirstChunk', 'two'],
    ['verifyMediaFile', 'one'],
  ])
  assert.equal(f.files.size, 4)
  f.view.close()
  f.failNext('FORBIDDEN')
  f.view.open(0)
  await until(() => f.view.isFailed('preview', 'one'))
  assert.equal(f.view.previews.value.one, undefined)
  assert.equal(f.files.has(first), false)
})

test('fallback previews remain owned by the detail grid while paging through three verified photos', async (t) => {
  const ids = ['one', 'two', 'three']
  const f = fixture({ ids, directRead: true, verifyReceipt: true, originalIds: ids })
  t.after(f.stop)
  for (const [index, id] of ids.entries()) {
    f.view.open(index)
    await until(() => !!f.view.previews.value[id])
    f.view.previewDecoded(id, true, { currentTarget: { dataset: { ticket: f.view.previewFrame.value.ticket } } })
  }
  f.view.close()
  const paths = Object.values(f.view.thumbs.value)
  assert.equal(paths.length, 3)
  assert.deepEqual([...f.files.keys()], paths)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  assert.equal(f.view.previews.value.one, paths[0])
  assert.equal(f.requests.at(-1).action, 'verifyMediaFile')
  f.props.active = false
  assert.equal(f.files.size, 0)
  assert.deepEqual(f.removed, paths)
})

test('an offline save keeps the visible photo but requires a fresh receipt before retrying', async (t) => {
  const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, originalIds: ['one'] })
  t.after(f.stop)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const path = f.view.previews.value.one
  f.failNext('NETWORK_ERROR')
  await f.view.save('one')
  assert.deepEqual(f.album, [])
  assert.match(f.view.notice.value, /保存失败/)
  assert.equal(f.files.has(path), true)
  await f.view.save('one')
  assert.deepEqual(f.album, [path])
  assert.deepEqual(f.requests.slice(-2).map(row => row.action), ['verifyMediaFile', 'verifyMediaFile'])
  f.failNext('MEDIA_UNAVAILABLE')
  await f.view.save('one')
  assert.deepEqual(f.album, [path])
  assert.equal(f.files.has(path), false)
  assert.equal(f.view.canSave('one'), false)
})

test('a lost legacy access response keeps the already displayed file without granting a save', async (t) => {
  let offline = false
  const f = fixture({ beforeResolve() {
    if (offline)
      throw Object.assign(new Error('offline'), { code: 'NETWORK_ERROR' })
  } })
  t.after(f.stop)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const path = f.view.previews.value.one
  offline = true
  await f.view.save('one')
  assert.deepEqual(f.album, [])
  assert.equal(f.files.has(path), true)
  offline = false
  await f.view.save('one')
  assert.deepEqual(f.album, [path])
})

test('paging during a save recheck does not revoke the previous photo or display its success on the next slide', async (t) => {
  const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, originalIds: ['one', 'two'] })
  t.after(f.stop)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const preview = f.view.previews.value.one
  const thumb = f.view.thumbs.value.one
  const pending = gate()
  t.after(pending.release)
  f.holdNext(pending)
  const saving = f.view.save('one')
  await pending.ready
  f.view.step(1)
  pending.release()
  await saving
  await until(() => !!f.view.previews.value.two)
  assert.deepEqual(f.album, [preview])
  assert.equal(f.view.thumbs.value.one, thumb)
  assert.equal(f.files.has(preview), false)
  assert.equal(f.view.notice.value, '')
  f.props.active = false
  assert.equal(f.files.size, 0)
})

for (const transition of ['denied', 'account-switch', 'page-hide']) {
  test(`a pending album recheck releases the held file without saving after ${transition}`, async (t) => {
    const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, originalIds: ['one', 'two'] })
    t.after(f.stop)
    await until(() => Object.keys(f.view.thumbs.value).length === 3)
    f.view.open(0)
    await until(() => !!f.view.previews.value.one)
    const preview = f.view.previews.value.one
    const thumb = f.view.thumbs.value.one
    const pending = gate()
    t.after(pending.release)
    f.holdNext(pending)
    const saving = f.view.save('one')
    await pending.ready
    if (transition === 'denied') {
      f.view.step(1)
      f.failNext('MEDIA_UNAVAILABLE')
    }
    else if (transition === 'account-switch') {
      f.props.scopeKey = 'another-student'
    }
    else {
      f.props.active = false
    }
    pending.release()
    await saving
    await tick()
    assert.deepEqual(f.album, [])
    assert.equal(f.files.has(preview), false)
    assert.equal(f.files.has(thumb), false)
    assert.equal(f.view.notice.value, '')
    if (transition === 'denied')
      assert.ok(f.view.previews.value.two)
    f.props.active = false
    assert.equal(f.files.size, 0)
  })
}

test('wall and detail reuse the same three verified thumbnails without a second transfer', async (t) => {
  const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, verifyThumb: true })
  const scope = 'synthetic-environment-account-post-revision'
  const proof = gate()
  t.after(() => {
    proof.release()
    setMediaNavigationForeground(false)
    setMediaNavigationForeground(true)
    f.stop()
  })
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  const originalPaths = { ...f.view.thumbs.value }
  parkNavigationRead(scope, 'same-policy', f.readPort)
  f.props.viewer.reset()
  assert.equal(f.files.size, 3)
  assert.equal(findNavigationRead('other-account', 'same-policy'), undefined)
  const detailRead = findNavigationRead(scope, 'same-policy')
  assert.equal(detailRead, f.readPort)
  const detail = createMediaViewer(detailRead)
  t.after(detail.reset)
  f.holdNext(proof)
  let presented = false
  const first = detail.load({ postId: 'synthetic-post', assetId: 'one', variant: 'thumb' }).then((path) => {
    presented = true
    return path
  })
  await proof.ready
  assert.equal(presented, false)
  proof.release()
  assert.equal(await first, originalPaths.one)
  assert.equal(await detail.load({ postId: 'synthetic-post', assetId: 'two', variant: 'thumb' }), originalPaths.two)
  f.failNext('FORBIDDEN')
  await assert.rejects(detail.load({ postId: 'synthetic-post', assetId: 'three', variant: 'thumb' }), { code: 'FORBIDDEN' })
  assert.equal(f.files.has(originalPaths.three), false)
  assert.equal(f.requests.filter(row => row.action === 'readMediaFirstChunk').length, 3)
  assert.equal(f.requests.filter(row => row.action === 'verifyMediaFile').length, 3)
  detail.reset()
  setMediaNavigationForeground(false)
  assert.equal(findNavigationRead(scope, 'same-policy'), undefined)
  assert.equal(f.files.size, 0)
})

test('nine photos in slow-first order keep one body each through wall, detail and return, proving only the first row eagerly', async (t) => {
  const ids = Array.from({ length: 9 }, (_, index) => `asset-${index}`)
  const delayed = gate()
  const thumbnailBytes = 40 * 1024
  const f = fixture({
    inline: true,
    privateThumbnails: true,
    directRead: true,
    verifyReceipt: true,
    verifyThumb: true,
    ids,
    thumbnailBytes,
    beforeChunk: grant => grant.assetId === ids[0] ? delayed.hold() : undefined,
  })
  const key = 'selected-nine-photos'
  const detail = createMediaViewer(f.readPort)
  t.after(() => {
    delayed.release()
    detail.reset()
    setMediaNavigationForeground(false)
    setMediaNavigationForeground(true)
    f.stop()
  })
  await delayed.ready
  f.enterViewport(1)
  await until(() => f.files.size === 8)
  delayed.release()
  await until(() => Object.keys(f.view.thumbs.value).length === 9)
  decodeFirstRow(f)
  const original = { ...f.view.thumbs.value }
  setMediaNavigationTarget(key)
  parkNavigationRead(key, 'same-policy', f.readPort, f.props.items)
  const mask = holdNavigationCover(key, () => {})
  f.props.suspended = true
  const eager = f.requests.filter(row => row.action === 'verifyMediaFile').map(row => row.input.assetId)
  assert.equal(findNavigationRead('other-account'), undefined)
  assert.equal(findNavigationRead(key), f.readPort)
  const paths = await Promise.all(ids.map(assetId => detail.load({ postId: f.props.postId, assetId, variant: 'thumb' })))
  parkNavigationRead(key, 'same-policy', f.readPort, f.props.items)
  detail.reset()
  mask.release()
  f.props.suspended = false
  await tick()
  f.enterViewport(1)
  await until(() => Object.keys(f.view.thumbs.value).length === 9 && f.view.unverifiedThumbs.size === 0)
  const bodies = f.requests.filter(row => row.action === 'readMediaFirstChunk').length
  const proofs = f.requests.filter(row => row.action === 'verifyMediaFile').length
  t.diagnostic(JSON.stringify({ bodies, bytes: thumbnailBytes * bodies, proofs, eager, temporaryFiles: f.removed.length + f.files.size }))
  assert.deepEqual(eager, ids.slice(0, 3))
  assert.equal(bodies, 9)
  assert.equal(proofs, 18)
  assert.deepEqual(paths, ids.map(id => original[id]))
  assert.deepEqual(f.view.thumbs.value, original)
  assert.equal(f.removed.length, 0)
  setMediaNavigationForeground(false)
  f.props.viewer.reset()
  assert.equal(f.files.size, 0)
})

test('large thumbnails stay within three chunks and a duplicate tile cannot pin or verify a file twice', async (t) => {
  const ids = Array.from({ length: 9 }, (_, index) => `large-${index}`)
  const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, verifyThumb: true, ids, thumbnailBytes: 262144 })
  const key = 'selected-oversize-grid'
  t.after(() => {
    setMediaNavigationForeground(false)
    setMediaNavigationForeground(true)
    f.stop()
  })
  await tick()
  f.enterViewport(1)
  await until(() => Object.keys(f.view.thumbs.value).length === ids.length)
  setMediaNavigationTarget(key)
  parkNavigationRead(key, 'same-policy', f.readPort, [f.props.items[0], ...f.props.items])
  f.props.viewer.reset()
  assert.equal(f.files.size, 3)
  const retainedBytes = [...f.files.values()].reduce((total, file) => total + file.length, 0)
  t.diagnostic(JSON.stringify({ retainedBytes, retainedFiles: f.files.size, beforeParking: ids.length }))
  assert.equal(retainedBytes, 3 * 262144)
  assert.deepEqual(f.requests.filter(row => row.action === 'verifyMediaFile').map(row => row.input.assetId), ids.slice(0, 3))
  setMediaNavigationForeground(false)
  assert.equal(f.files.size, 0)
  assert.equal(new Set(f.removed).size, 9)
})

test('a denied ninth thumbnail cannot be revealed by an older, delayed return check', async (t) => {
  const ids = Array.from({ length: 9 }, (_, index) => `denial-${index}`)
  const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, verifyThumb: true, ids })
  const key = 'selected-revoked-grid'
  const delayed = gate()
  const previous = createMediaViewer(f.readPort)
  const current = createMediaViewer(f.readPort)
  t.after(() => {
    delayed.release()
    previous.reset()
    current.reset()
    setMediaNavigationForeground(false)
    setMediaNavigationForeground(true)
    f.stop()
  })
  await tick()
  f.enterViewport(1)
  await until(() => Object.keys(f.view.thumbs.value).length === ids.length)
  const last = f.view.thumbs.value[ids[8]]
  setMediaNavigationTarget(key)
  parkNavigationRead(key, 'same-policy', f.readPort, f.props.items)
  f.props.viewer.reset()
  assert.equal(f.files.has(last), true)
  const input = { postId: f.props.postId, assetId: ids[8], variant: 'thumb' }
  f.holdNext(delayed)
  const old = assert.rejects(previous.load(input), { code: 'MEDIA_UNAVAILABLE' })
  await delayed.ready
  f.failNext('FORBIDDEN')
  await assert.rejects(current.load(input), { code: 'FORBIDDEN' })
  delayed.release()
  await old
  assert.equal(f.files.has(last), false)
  assert.equal(f.requests.filter(row => row.action === 'readMediaFirstChunk').length, 9)
  assert.equal(f.files.size, 8)
})

test('a direct post transition starts one new thumbnail proof before the destination gallery mounts', async (t) => {
  const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, verifyThumb: true, ids: ['one', 'two'] })
  const proof = gate()
  t.after(() => {
    proof.release()
    setMediaNavigationForeground(false)
    setMediaNavigationForeground(true)
    f.stop()
  })
  await until(() => Object.keys(f.view.thumbs.value).length === 2)
  const firstPath = f.view.thumbs.value.one
  const scope = 'same-account-tapped-post'
  setMediaNavigationTarget(scope)
  f.holdNext(proof)
  parkNavigationRead(scope, 'same-policy', f.readPort)
  await proof.ready
  f.props.viewer.reset()
  const detail = createMediaViewer(findNavigationRead(scope, 'same-policy'))
  t.after(detail.reset)
  const opened = detail.load({ postId: 'synthetic-post', assetId: 'one', variant: 'thumb' })
  proof.release()
  assert.equal(await opened, firstPath)
  assert.equal(f.requests.filter(row => row.action === 'verifyMediaFile' && row.input.assetId === 'one').length, 1)
  assert.equal(f.requests.filter(row => row.action === 'readMediaFirstChunk' && row.input.assetId === 'one').length, 1)
})

test('opening the first detail photo joins its one pending clear preview', async (t) => {
  const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, preloadFirstPreview: true, originalIds: ['one'] })
  t.after(f.stop)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  const preview = gate()
  t.after(preview.release)
  f.holdNext(preview)
  f.view.thumbDecoded('one', true, { currentTarget: { dataset: { ticket: f.view.thumbTickets.value.one } } })
  await preview.ready
  assert.deepEqual(f.view.previews.value, {})
  f.view.open(0)
  preview.release()
  await until(() => !!f.view.previews.value.one)
  assert.deepEqual(f.requests.filter(row => row.input.variant === 'preview').map(row => row.input.assetId), ['one'])
})

test('opening during a stalled first clear preview observes one deadline and retries only on request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, preloadFirstPreview: true, originalIds: ['one'] })
  const stalled = gate()
  t.after(f.stop)
  t.after(stalled.release)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  f.holdNext(stalled)
  decodeFirstRow(f)
  await stalled.ready
  f.view.open(0)
  t.mock.timers.tick(15000)
  await tick()
  const reads = () => f.requests.filter(row => row.input.variant === 'preview').length
  t.diagnostic(JSON.stringify({ elapsedSimulatedMs: 15000, clearReads: reads(), retryVisible: f.view.isFailed('preview', 'one') === true }))
  assert.equal(reads(), 1)
  assert.equal(f.view.isFailed('preview', 'one'), true)
  assert.equal(f.view.canSave('one'), false)
  stalled.release()
  await tick()
  assert.equal(f.files.size, 3)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  assert.equal(reads(), 2)
})

test('an old account cannot overwrite the same photo after switching accounts mid-prefetch', async (t) => {
  const prior = gate()
  const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, preloadFirstPreview: true, originalIds: ['one'] })
  t.after(f.stop)
  t.after(prior.release)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  const earlier = [...f.files.keys()]
  f.holdNext(prior)
  decodeFirstRow(f)
  await prior.ready
  f.view.open(0)
  f.props.scopeKey = 'replacement-account-and-revision'
  assert.equal(f.view.opened.value, false)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  assert.ok(earlier.every(path => !f.files.has(path)))
  decodeFirstRow(f)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const replacement = f.view.previews.value.one
  prior.release()
  await tick()
  assert.equal(f.view.previews.value.one, replacement)
  assert.equal(f.files.size, 4)
  assert.equal(f.requests.filter(row => row.input.variant === 'preview').length, 2)
  assert.equal(f.view.isFailed('preview', 'one'), false)
  f.props.active = false
  assert.equal(f.files.size, 0)
})

test('denial from a prefetched clear preview removes the earlier thumb', async (t) => {
  const f = fixture({ privateThumbnails: true, directRead: true, verifyReceipt: true, preloadFirstPreview: true, originalIds: ['one'] })
  t.after(f.stop)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  const thumb = f.view.thumbs.value.one
  f.failNext('FORBIDDEN')
  f.view.thumbDecoded('one', true, { currentTarget: { dataset: { ticket: f.view.thumbTickets.value.one } } })
  await until(() => !f.view.thumbs.value.one)
  assert.equal(f.files.has(thumb), false)
  assert.deepEqual(f.view.previews.value, {})
})

test('an explicit fourth preview has its own slot while all three first-row downloads are stalled', async (t) => {
  const stalled = gate()
  const f = fixture({ privateThumbnails: true, ids: ['one', 'two', 'three', 'four', 'five'], beforeChunk(grant) {
    if (grant.variant === 'thumb' && ['one', 'two', 'three'].includes(grant.assetId))
      return stalled.hold()
  } })
  t.after(f.stop)
  const grants = () => f.requests.filter(row => row.action === 'resolveMediaAccess').map(row => [row.input.assetId, row.input.variant])
  await until(() => f.requests.filter(row => row.action === 'readMediaChunk').length === 3)
  const firstRow = [['one', 'thumb'], ['two', 'thumb'], ['three', 'thumb']]
  assert.deepEqual(grants(), firstRow)
  assert.equal(f.files.size, 0)
  f.enterViewport(1)
  f.view.open(3)
  f.view.open(3)
  await until(() => !!f.view.previews.value.four)
  assert.deepEqual(grants(), [...firstRow, ['four', 'preview']])
  assert.equal(f.view.thumbs.value.one, undefined)
  f.view.close()
  stalled.release()
  await until(() => Object.keys(f.view.thumbs.value).length === 5)
  assert.deepEqual(grants(), [...firstRow, ['four', 'preview'], ['four', 'thumb'], ['five', 'thumb']])
})

test('denying an in-flight thumbnail also stops the preview opened from that tile', async (t) => {
  const f = fixture({ privateThumbnails: true })
  t.after(f.stop)
  const pending = gate()
  f.holdNext(pending)
  await pending.ready
  f.view.open(0)
  f.failNext('FORBIDDEN')
  pending.release()
  await until(() => f.view.isFailed('preview', 'one'))
  assert.deepEqual(f.requests.filter(row => row.action === 'resolveMediaAccess' && row.input.assetId === 'one').map(row => row.input.variant), ['thumb'])
  assert.equal(f.view.canSave('one'), false)
  assert.deepEqual(Object.keys(f.view.thumbs.value).sort(), ['three', 'two'])
  assert.equal(f.files.size, 2)
})

test('a shared full-size file decodes once even if the original is requested before the native load event', async (t) => {
  const f = fixture({ privateThumbnails: true, inline: true, originalIds: ['one'] })
  t.after(f.stop)
  const sameFile = 'synthetic-local-preview'
  f.props.viewer = createMediaViewer({
    resolve: async () => ({ locator: sameFile }),
    download: async locator => locator,
    release() {},
    saveToAlbum() {},
  })
  await until(() => f.view.thumbs.value.one === sameFile)
  f.view.open(0)
  await until(() => f.view.previews.value.one === sameFile)
  assert.equal(f.view.loadingThumbnail('one'), undefined)
  await f.view.load('one', 'original')
  assert.equal(f.view.original.value.ready, false)
  f.view.previewDecoded('one', true, { currentTarget: { dataset: { ticket: f.view.previewFrame.value.ticket } } })
  assert.equal(f.view.loadingThumbnail('one'), undefined)
  assert.equal(f.view.original.value.ready, true)
  assert.match(descriptor.template.content, /v-if="original && original.id === item.id && original.path !== previews\[item.id\]"/)
  f.view.close()
  f.view.open(0)
  await until(() => f.view.previews.value.one === sameFile)
  f.view.previewDecoded('one', true, { currentTarget: { dataset: { ticket: f.view.previewFrame.value.ticket } } })
  await f.view.load('one', 'original')
  assert.equal(f.view.original.value.ready, true)
})

function swipe(view, dx, dy = 0) {
  view.startSwipe({ touches: [{ clientX: 200, clientY: 200 }] })
  view.endSwipe({ touches: [], changedTouches: [{ clientX: 200 + dx, clientY: 200 + dy }] })
}

test('native pinch and pan keep the slide and verified image, with an accessible zoom reset on every slide', async (t) => {
  const template = descriptor.template.content
  assert.match(template, /<movable-area\s[^>]*scale-area[^>]*@touchstart="startSwipe"[^>]*@touchend="endSwipe"[^>]*>\s*<movable-view\s[^>]*direction="all" scale :scale-min="1" :scale-max="4"[^>]*@scale="onScale"/)
  assert.doesNotMatch(template, /<swiper/)
  assert.match(template, /:aria-label="zoomed \? '还原图片大小' : '放大图片'" @tap="toggleZoom"/)
  const f = fixture({ privateThumbnails: true, originalIds: ['one'] })
  t.after(f.stop)
  const view = f.view
  view.open(0)
  await until(() => !!view.previews.value.one)
  view.previewDecoded('one', true, { currentTarget: { dataset: { ticket: view.previewFrame.value.ticket } } })
  const pinch = (scale, frame = view.zoomRevision.value) => view.onScale({ detail: { scale }, currentTarget: { dataset: { frame } } })
  const requestsBeforeZoom = f.requests.length
  const first = { clientX: 170, clientY: 100 }
  const second = { clientX: 240, clientY: 110 }
  view.startSwipe({ touches: [first] })
  view.startSwipe({ touches: [first, second] })
  view.endSwipe({ touches: [first], changedTouches: [second] })
  view.endSwipe({ touches: [], changedTouches: [{ clientX: 100, clientY: 100 }] })
  pinch(2.5)
  swipe(view, -100)
  assert.equal(view.zoomed.value, true)
  assert.equal(view.current.value, 0)
  view.toggleZoom()
  assert.equal(view.initialScale.value, 1)
  view.toggleZoom()
  assert.equal(view.initialScale.value, 2)
  assert.equal(f.requests.length, requestsBeforeZoom)
  await view.load('one', 'original')
  const original = view.original.value
  view.originalDecoded('one', true, { currentTarget: { dataset: { ticket: original.ticket } } })
  assert.equal(view.zoomed.value, true)
  view.offerSave('one')
  f.actionSheets[0].success({ tapIndex: 0 })
  await until(() => f.album.length === 1)
  assert.deepEqual(f.album, [original.path])
  const oldFrame = view.zoomRevision.value
  view.step(1)
  pinch(3.4, oldFrame)
  assert.equal(view.initialScale.value, 1)
  assert.equal(view.zoomed.value, false)
  assert.equal(view.current.value, 1)
  pinch(3)
  view.close()
  assert.equal(view.zoomed.value, false)
  assert.equal(view.activeFrames.value.length, 0)
})

test('an original read timeout preserves the preview and allows a fresh original request, and saving can be retried', async (t) => {
  const f = fixture({ privateThumbnails: true, originalIds: ['one'] })
  t.after(f.stop)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const preview = f.view.previews.value.one
  f.failNext('MEDIA_READ_TIMEOUT')
  await f.view.load('one', 'original')
  assert.equal(f.view.notice.value, '图片读取超时，请重试。')
  assert.equal(f.view.canLoadOriginal('one'), true)
  assert.equal(f.view.previews.value.one, preview)
  await f.view.load('one', 'original')
  assert.equal(f.view.notice.value, '')
  assert.ok(f.view.original.value)
  const normalSave = f.props.viewer.save
  f.props.viewer.save = async () => {
    throw Object.assign(new Error('timeout'), { code: 'MEDIA_READ_TIMEOUT' })
  }
  await f.view.save('one')
  assert.equal(f.view.notice.value, '图片读取超时，请重试。')
  assert.equal(f.view.canSave('one'), true)
  f.props.viewer.save = normalSave
  await f.view.save('one')
  assert.deepEqual(f.album, [preview])
})

test('gallery controls do not wrap and only a horizontal single-finger swipe selects another image', async () => {
  const f = fixture()
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  f.view.step(-1)
  swipe(f.view, -12)
  swipe(f.view, -54, 110)
  assert.equal(f.view.current.value, 0)
  f.view.step(1)
  assert.equal(f.view.current.value, 1)
  swipe(f.view, -90)
  swipe(f.view, -90)
  f.view.step(1)
  assert.equal(f.view.current.value, 2)
  await until(() => !!f.view.previews.value.three)
  assert.deepEqual(Object.keys(f.view.previews.value), ['three'])
  f.view.close()
  f.view.close()
  f.view.step(-1)
  swipe(f.view, 90)
  assert.equal(f.view.opened.value, false)
  assert.equal(f.view.current.value, 2)
  assert.equal(f.view.pending.size, 0)
  f.stop()
})

test('an action sheet from a previous slide cannot save, and a current native save callback runs once', async () => {
  const f = fixture()
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  f.view.offerSave('one')
  assert.equal(f.actionSheets.length, 1)
  const stale = f.actionSheets[0]
  swipe(f.view, -80)
  stale.success({ tapIndex: 0 })
  await until(() => !!f.view.previews.value.two)
  assert.deepEqual(f.album, [])
  f.view.offerSave('two')
  assert.equal(f.actionSheets.length, 2)
  const current = f.actionSheets[1]
  assert.deepEqual(current.itemList, ['保存图片'])
  current.success({ tapIndex: 0 })
  current.success({ tapIndex: 0 })
  await until(() => /已保存/.test(f.view.notice.value))
  assert.deepEqual(f.album, [f.view.previews.value.two])
  f.stop()
})

test('an album callback already handed to WeChat cannot change a closed and reopened preview notice', async () => {
  const f = fixture()
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const pending = gate()
  f.holdAlbum(pending)
  const saving = f.view.save('one')
  await pending.ready
  f.view.close()
  f.view.open(0)
  pending.release()
  await saving
  await until(() => !!f.view.previews.value.one)
  assert.equal(f.album.length, 1)
  assert.equal(f.view.notice.value, '')
  f.stop()
})

test('a pending WeChat album callback permits an authorized original and another slide before it settles', async (t) => {
  const f = fixture({ privateThumbnails: true, originalIds: ['one'] })
  t.after(f.stop)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const preview = f.view.previews.value.one
  const nativeAlbum = gate()
  f.holdAlbum(nativeAlbum)
  const saving = f.view.save('one')
  await nativeAlbum.ready
  try {
    const originalRead = f.view.load('one', 'original')
    await until(() => !!f.view.original.value)
    await originalRead
    f.view.step(1)
    await until(() => !!f.view.previews.value.two)
    assert.deepEqual(f.album, [])
    assert.equal(f.view.savingId.value, 'one')
    assert.deepEqual(f.requests.filter(row => row.action === 'resolveMediaAccess' && row.input.variant !== 'thumb').map(row => [row.input.assetId, row.input.variant]), [['one', 'preview'], ['one', 'preview'], ['one', 'original'], ['two', 'preview']])
  }
  finally {
    nativeAlbum.release()
    await saving
  }
  assert.deepEqual(f.album, [preview])
  assert.equal(f.view.notice.value, '')
})

test('a denied preview evicts its previously authorized thumbnail and permits only a fresh explicit retry', async () => {
  const f = fixture({ privateThumbnails: true })
  await tick()
  f.enterViewport(1)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  const thumbnail = f.view.thumbs.value.one
  const pending = gate()
  f.holdNext(pending)
  f.view.open(0)
  await pending.ready
  assert.equal(f.view.loadingThumbnail('one'), thumbnail)
  f.failNext('MEDIA_UNAVAILABLE')
  pending.release()
  await until(() => f.view.failed.value['preview:one'] === true)
  assert.equal(f.view.loadingThumbnail('one'), undefined)
  assert.equal(f.view.thumbs.value.one, undefined)
  assert.equal(f.files.has(thumbnail), false)
  assert.equal(f.view.canSave('one'), false)
  f.view.close()
  await tick()
  assert.equal(f.requests.filter(row => row.action === 'resolveMediaAccess' && row.input.assetId === 'one').length, 2)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  assert.equal(f.view.canSave('one'), true)
  f.stop()
})

test('a late album denial from a former account cannot cancel or complete the new account save', async (t) => {
  const f = fixture({ privateThumbnails: true })
  t.after(f.stop)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  const firstAlbum = gate()
  f.holdAlbum(firstAlbum)
  const firstSave = f.view.save('one')
  await firstAlbum.ready
  const secondAlbum = gate()
  try {
    f.props.scopeKey = 'synthetic-scope-two'
    await until(() => Object.keys(f.view.thumbs.value).length === 3)
    f.view.open(1)
    await until(() => !!f.view.previews.value.two)
    const secondPath = f.view.previews.value.two
    f.holdAlbum(secondAlbum)
    const secondSave = f.view.save('two')
    await secondAlbum.ready
    f.denyAlbum(true)
    firstAlbum.release()
    await firstSave
    assert.equal(f.view.savingId.value, 'two')
    assert.equal(f.view.notice.value, '')
    assert.deepEqual(f.album, [])
    f.denyAlbum(false)
    secondAlbum.release()
    await secondSave
    assert.deepEqual(f.album, [secondPath])
    assert.match(f.view.notice.value, /已保存/)
  }
  finally {
    firstAlbum.release()
    secondAlbum.release()
    await firstSave
  }
})

test('changing media revision while a preview loads releases the visible fallback and drops the late preview', async () => {
  const f = fixture({ privateThumbnails: true })
  await tick()
  f.enterViewport(1)
  await until(() => Object.keys(f.view.thumbs.value).length === 3)
  const thumbnail = f.view.thumbs.value.one
  const pending = gate()
  f.holdNext(pending)
  f.view.open(0)
  await pending.ready
  assert.equal(f.view.loadingThumbnail('one'), thumbnail)
  f.props.scopeKey = 'synthetic-post-new-media-revision'
  assert.equal(f.view.loadingThumbnail('one'), undefined)
  assert.equal(f.files.size, 0)
  pending.release()
  await tick()
  assert.equal(f.view.opened.value, false)
  assert.deepEqual(f.view.previews.value, {})
  assert.equal(f.files.has(thumbnail), false)
  await until(() => !!f.view.thumbs.value.one)
  assert.notEqual(f.view.thumbs.value.one, thumbnail)
  assert.equal(f.files.size, 3)
  f.stop()
})

test('thumb requests stop before content reads when the backend reverts to original fallback', async () => {
  const f = fixture({ privateThumbnails: true })
  f.disableThumbnails()
  await tick()
  f.enterViewport(1)
  await until(() => f.view.failed.value['thumb:three'] === true)
  assert.equal(f.requests.some(row => row.action === 'readMediaChunk'), false)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  assert.equal(f.files.get(f.view.previews.value.one).length, 262145)
  f.stop()
})

test('album denial keeps the visible grid file, suppresses repeated permission calls and resets with the scope', async () => {
  const f = fixture()
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  f.denyAlbum(true)
  await f.view.save('one')
  assert.match(f.view.notice.value, /相册权限/)
  const before = f.requests.length
  await f.view.save('one')
  assert.equal(f.requests.length, before)
  assert.equal(f.files.size, 1)
  f.props.scopeKey = 'synthetic-scope-with-album-permission'
  f.denyAlbum(false)
  f.view.open(0)
  await until(() => !!f.view.previews.value.one)
  await f.view.save('one')
  assert.equal(f.album.length, 1)
  f.stop()
  assert.equal(f.files.size, 0)
})

for (const inline of [true, false]) {
  test(`nine-image ${inline ? 'wall card' : 'detail'} reads only visible rows`, async (t) => {
    const ids = Array.from({ length: 9 }, (_, index) => `row-image-${index + 1}`)
    const f = fixture({ privateThumbnails: true, inline, ids })
    t.after(f.stop)
    const thumbnails = () => f.requests.filter(row => row.action === 'resolveMediaAccess' && row.input.variant === 'thumb').map(row => row.input.assetId)
    await until(() => ids.slice(0, 3).every(id => f.view.thumbs.value[id]))
    await tick()
    assert.deepEqual(thumbnails(), ids.slice(0, 3), 'the next two rows do not read before their observations')
    f.enterRow(1, 0)
    await tick()
    assert.deepEqual(thumbnails(), ids.slice(0, 3))
    f.enterRow(1, 0.2)
    await until(() => ids.slice(3, 6).every(id => f.view.thumbs.value[id]))
    assert.deepEqual(thumbnails(), ids.slice(0, 6))
    f.enterRow(2)
    await until(() => ids.every(id => f.view.thumbs.value[id]))
    assert.deepEqual(thumbnails(), ids)
  })
}

test('exhausted image-read quota is shown without labeling it as a network retry', async (t) => {
  const f = fixture()
  t.after(() => f.stop())
  f.failNext('MEDIA_DAILY_READ_LIMIT')
  f.view.open(0)
  await until(() => f.view.isFailed('preview', 'one'))
  assert.equal(f.view.notice.value, '今天的图片读取用量已达上限。')
  assert.equal(f.view.readLimited.has('preview:one'), true)
})

test('multiple gallery cards share three grid reads and a tapped photo skips queued grid work', async (t) => {
  const held = gate()
  const gates = {
    beforeChunk: async (grant) => {
      if (grant.variant === 'thumb')
        await held.hold()
    },
    inline: true,
    privateThumbnails: true,
  }
  const cards = [
    fixture({ ...gates, ids: ['a1', 'a2', 'a3'] }),
    fixture({ ...gates, ids: ['b1', 'b2', 'b3'] }),
    fixture({ ...gates, ids: ['c1', 'c2', 'c3'] }),
  ]
  t.after(() => {
    cards.reverse().forEach(card => card.stop())
    held.release()
  })
  const requests = variant => cards.flatMap(card => card.requests
    .filter(row => row.action === 'resolveMediaAccess' && row.input.variant === variant)
    .map(row => row.input.assetId))
  await held.ready
  assert.deepEqual(requests('thumb'), ['a1', 'a2', 'a3'])

  cards[2].view.open(1)
  await until(() => !!cards[2].view.previews.value.c2)
  assert.deepEqual(requests('preview'), ['c2'])
  assert.deepEqual(requests('thumb'), ['a1', 'a2', 'a3'])

  cards[1].props.inViewport = false
  cards[2].view.close()
  held.release()
  await until(() => cards[2].view.thumbs.value.c3 !== undefined)
  assert.deepEqual(requests('thumb').sort(), ['a1', 'a2', 'a3', 'c1', 'c2', 'c3'])
})

test('opening an unseen last row directly starts the selected preview before any row thumbnail', async (t) => {
  const ids = Array.from({ length: 9 }, (_, index) => `direct-image-${index + 1}`)
  const f = fixture({ privateThumbnails: true, inline: true, ids })
  t.after(f.stop)
  await until(() => ids.slice(0, 3).every(id => f.view.thumbs.value[id]))
  const grants = () => f.requests.filter(row => row.action === 'resolveMediaAccess').map(row => [row.input.assetId, row.input.variant])
  f.view.open(8)
  await until(() => !!f.view.previews.value[ids[8]])
  assert.deepEqual(grants(), [...ids.slice(0, 3).map(id => [id, 'thumb']), [ids[8], 'preview']])
  f.view.close()
  await tick()
  assert.equal(grants().length, 4)
  f.enterRow(2)
  await until(() => ids.slice(6).every(id => f.view.thumbs.value[id]))
  assert.deepEqual(grants().slice(4), ids.slice(6).map(id => [id, 'thumb']))
  assert.equal(f.view.thumbs.value[ids[3]], undefined)
})

test('an older runtime without a row observer still loads all selectable photos', async (t) => {
  const ids = Array.from({ length: 9 }, (_, index) => `fallback-row-image-${index + 1}`)
  const f = fixture({ privateThumbnails: true, inline: true, observeRows: false, ids })
  t.after(f.stop)
  await until(() => ids.every(id => f.view.thumbs.value[id]))
  assert.deepEqual(f.requests.filter(row => row.action === 'resolveMediaAccess').map(row => row.input.assetId), ids)
})

test('a same-account page transition keeps the capability only for its remaining lifetime', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 })
  const capability = { ok: true, data: { access: true, thumbnailMode: 'private-derived' } }
  const calls = []
  const f = await displayFixture(async (action) => {
    assert.equal(action, 'getMediaCapabilities')
    calls.push(Date.now())
    return capability
  })
  t.after(f.stop)
  async function showPost(id) {
    f.props.postId = id
    await tick()
    f.observations.at(-1).callback({ intersectionRatio: 1 })
    await until(() => !!f.view.viewer.value)
  }
  await showPost('ttl-one')
  t.mock.timers.tick(14_999)
  await showPost('ttl-two')
  assert.deepEqual(calls, [1800000000000])
  t.mock.timers.tick(2)
  await showPost('ttl-three')
  assert.deepEqual(calls, [1800000000000, 1800000015001])
  f.hooks.onHide()
  assert.equal(f.view.viewer.value, undefined)
  f.hooks.onShow()
  await tick()
  f.observations.at(-1).callback({ intersectionRatio: 1 })
  await until(() => !!f.view.viewer.value)
  assert.equal(calls.length, 2, 'page navigation needs a new gallery, not a duplicate capability request')
  t.mock.timers.tick(15_000)
  await showPost('ttl-four')
  assert.equal(calls.length, 3, 'returning does not extend the capability expiration')
})

test('an account or environment change rechecks access, and denial is never cached', async (t) => {
  let calls = 0
  const f = await displayFixture(async (action) => {
    assert.equal(action, 'getMediaCapabilities')
    calls++
    return { ok: true, data: { access: calls === 1 || calls === 4, thumbnailMode: 'private-derived' } }
  })
  t.after(f.stop)
  async function enterCurrent() {
    await tick()
    f.observations.at(-1).callback({ intersectionRatio: 1 })
    await tick()
  }
  await enterCurrent()
  await until(() => !!f.view.viewer.value)
  f.store.currentUser = { id: 'synthetic-other-owner' }
  await enterCurrent()
  assert.equal(f.view.viewer.value, undefined)
  assert.equal(f.view.unavailable.value, 'media')
  f.props.postId = 'same-scope-second-post'
  await enterCurrent()
  assert.equal(calls, 3, 'the earlier denial did not supply a cached policy')
  assert.equal(f.view.viewer.value, undefined)
  f.store.backendEnvironment = 'synthetic-other-env'
  await enterCurrent()
  await until(() => !!f.view.viewer.value)
  assert.equal(calls, 4)
})

test('resetting a first preview releases only the previous viewer’s late file', async () => {
  const { createDetailPreview } = await import('../src/components/media/detail-preview.ts')
  const preview = createDetailPreview(() => assert.fail('no access errors expected'))
  const previous = Promise.withResolvers()
  const released = []
  const first = { load: () => previous.promise, release: path => released.push(path) }
  const next = { load: async () => 'new', release: () => assert.fail('the slide owns this file') }
  preview.prepare('same', 'old-post', first)
  const oldSlide = preview.take('same', first)
  preview.reset()
  preview.prepare('same', 'new-post', next)
  previous.resolve('old')
  assert.equal(await oldSlide, undefined)
  assert.deepEqual(released, ['old'])
  assert.equal(await preview.take('same', first), undefined)
  assert.equal(await preview.take('same', next), 'new')
  preview.reset()
})
