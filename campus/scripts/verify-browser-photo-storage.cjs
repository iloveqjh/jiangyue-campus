const assert = require('node:assert/strict')
const http = require('node:http')
const path = require('node:path')
const process = require('node:process')
const { build } = require('esbuild')

async function verify() {
  const { chromium } = require(path.resolve(process.argv[2]))
  const fixture = await build({
    stdin: {
      contents: [
        'export * from "./src/repositories/community/browser-media.ts"',
        'export { browserPhotoSession } from "./src/repositories/community/browser-media-editor.ts"',
        'export { createLocalCommunityRepository, COMMUNITY_STORAGE_KEY } from "./src/repositories/community/local.ts"',
        'export { postDraftKey } from "./src/repositories/community/post-draft.ts"',
      ].join('\n'),
      resolveDir: path.resolve(__dirname, '..'),
    },
    define: { 'import.meta.env': '{}', 'process.env': '{"NODE_ENV":"test"}' },
    format: 'iife',
    globalName: 'fixture',
    bundle: true,
    write: false,
  })
  const server = http.createServer((request, response) => {
    if (request.url === '/fixture.js')
      response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(fixture.outputFiles[0].contents)
    else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<script src="/fixture.js"></script>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  let browser
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.JY_CHROMIUM })
    const page = await browser.newPage()
    page.on('pageerror', error => console.error(error.message))
    await page.addInitScript(() => {
      window.uni = {
        getStorageSync: key => JSON.parse(localStorage.getItem(key) ?? '""'),
        setStorageSync: (key, value) => localStorage.setItem(key, JSON.stringify(value)),
        removeStorageSync: key => localStorage.removeItem(key),
        getStorageInfoSync: () => ({ keys: Object.keys(localStorage) }),
      }
    })
    await page.goto(`http://127.0.0.1:${server.address().port}`)
    const selection = await page.evaluate(async () => {
      const f = window.fixture
      const session = f.browserPhotoSession('me')
      const canvas = document.createElement('canvas')
      canvas.width = 8
      canvas.height = 8
      const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      const input = [
        new File([png], 'normal.png', { type: 'image/png' }),
        new File([png, new Uint8Array(5_000_001)], 'large.png', { type: 'image/png' }),
        new File(['invalid'], 'broken.png', { type: 'image/png' }),
      ]
      const nativeClick = HTMLInputElement.prototype.click
      HTMLInputElement.prototype.click = function () {
        const transfer = new DataTransfer()
        input.forEach(file => transfer.items.add(file))
        this.files = transfer.files
        this.dispatchEvent(new Event('change'))
      }
      const signal = new AbortController().signal
      try {
        const batch = await session.pick(9, true, signal)
        const retry = await session.pick(8, false, signal, batch.rejected.map(item => item.photo))
        const original = await session.save(batch.files[0])
        const compressed = await session.save(retry.files[0])
        await f.cleanBrowserPhotos('me', false, [original.id, compressed.id])
        return { first: batch.files.map(item => !!item.originalAvailable), reasons: batch.rejected.map(item => item.reason), retry: retry.files.map(item => [!!item.originalAvailable, item.selectionOrder]), remaining: retry.rejected.length }
      }
      finally {
        HTMLInputElement.prototype.click = nativeClick
        session.dispose()
      }
    })
    assert.deepEqual(selection, { first: [true], reasons: ['size', 'format'], retry: [[false, 2]], remaining: 1 })
    const { id, other, key } = await page.evaluate(async () => {
      const f = window.fixture
      const canvas = document.createElement('canvas')
      canvas.width = 8
      canvas.height = 6
      canvas.getContext('2d').fillRect(0, 0, 4, 3)
      const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      const preview = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'))
      const { id } = await f.persistBrowserPhoto('me', 0, image, 8, 6, preview)
      const key = f.postDraftKey('local', '', 'me', 'dynamic')
      uni.setStorageSync(key, { input: { type: 'dynamic', mediaAssetIds: [id] } })
      await f.cleanBrowserPhotos('me', false, [id])
      // The current local product has one account. Seed a foreign record only
      // inside this disposable database to exercise the owner boundary.
      const other = 'lp_u1_0_web_fixture'
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('jiangyue-community-photos-v1')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const database = request.result
          const tx = database.transaction('photos', 'readwrite')
          tx.objectStore('photos').add({ id: other, image, owner: 'u1', generation: 0, createdAt: Date.now(), width: 8, height: 6, mime: image.type })
          tx.oncomplete = () => {
            database.close()
            resolve()
          }
          tx.onabort = () => reject(tx.error)
        }
      })
      return { id, other, key }
    })
    await page.reload()
    const results = await page.evaluate(async ({ id, other, key }) => {
      const f = window.fixture
      const result = {}
      const repo = f.createLocalCommunityRepository()
      const draft = uni.getStorageSync(key).input
      result.restored = (await f.browserDraftPreview(draft.mediaAssetIds[0], 'me', 0)).blob.type
      const postInput = { ...draft, content: '合成配图' }
      const post = await repo.createPost(postInput, 'web-fixture')
      result.idempotent = post.id === (await repo.createPost(postInput, 'web-fixture')).id
      uni.removeStorageSync(key)
      await f.cleanBrowserPhotos('me', false, [id])
      const port = f.browserPhotoReadPort('me')
      async function read(variant) {
        const signal = new AbortController().signal
        const { locator } = await port.resolve({ postId: post.id, assetId: id, variant }, signal)
        return port.download(locator, signal)
      }
      const thumb = await read('thumb')
      result.thumbnail = (await (await fetch(thumb)).blob()).type
      port.release(thumb)
      const original = await read('original')
      result.original = (await (await fetch(original)).blob()).type
      port.release(original)
      try {
        await fetch(original)
        result.revoked = false
      }
      catch { result.revoked = true }
      result.noTransientUrl = !JSON.stringify(localStorage).includes('blob:')
      try {
        await repo.createPost({ ...postInput, mediaAssetIds: [other] }, 'other-owner')
        result.isolated = false
      }
      catch (error) { result.isolated = error.code === 'FORBIDDEN' }
      await repo.startOwnDataDeletion()
      await repo.processOwnDataDeletion()
      try {
        await read('original')
        result.withdrawn = false
      }
      catch { result.withdrawn = true }
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open('jiangyue-community-photos-v1')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      result.remaining = await new Promise((resolve, reject) => {
        const request = database.transaction('photos').objectStore('photos').getAllKeys()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      database.close()
      return result
    }, { id, other, key })
    assert.deepEqual(results, { restored: 'image/jpeg', idempotent: true, thumbnail: 'image/jpeg', original: 'image/png', revoked: true, noTransientUrl: true, isolated: true, withdrawn: true, remaining: [other] })
    console.log('通过：IndexedDB 草稿刷新、发布重试、预览和原图、URL 回收、跨账号禁止引用、账号删除仅清本人。')
  }
  finally {
    await browser?.close()
    await new Promise(resolve => server.close(resolve))
  }
}
verify().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
