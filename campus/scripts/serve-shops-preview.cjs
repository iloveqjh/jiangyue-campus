const { Buffer } = require('node:buffer')
const { randomUUID } = require('node:crypto')
const { readFile, stat } = require('node:fs/promises')
const { createServer } = require('node:http')
const path = require('node:path')
const process = require('node:process')
const { createApi } = require('../cloudfunctions/communityApi/lib/api')
const { userKey } = require('../cloudfunctions/communityApi/lib/auth')
const { memoryDb } = require('../cloudfunctions/communityApi/test-support/memory-db')
const seedStores = require('../src/data/shop-preview-stores.json')
const { createPhotoLibrary, maxFile } = require('./shop-preview-photo-library.cjs')

const photos = {
  shop_demo_blue: 'iVBORw0KGgoAAAANSUhEUgAAAEgAAAAwCAIAAAA9/qu8AAAAiElEQVR42u3ZQQ3AMAxDUYMak1EZqWIZhYHZddJ6TNLU+lIIvFNiR8d5WY6AAQMGDBgwYMCsYON+/rM3bEqq4WkVKZun5aokmzqoMmxqogq3qY8q1gasRBVoA1alirIBAwYMGDD2GDCO4D1htnnMOUE7dx7OLZVzr2jeBPOUAAYMGDBgwIB9YS8NRyi2q//4FgAAAABJRU5ErkJggg==',
  shop_demo_amber: 'iVBORw0KGgoAAAANSUhEUgAAAEgAAAAwCAIAAAA9/qu8AAAAh0lEQVR42u3ZsQ3AQAhDUQ+UtTJQypsuc6RLGylXAsdZX2KBV4GNrvOwHAEDBgwYMGDAgFnBnnv8Z2/YlFTD0ypSNk/LVUk2dVBl2NREFW5TH1WsDViJKtAGrEoVZQMGDBgwYOwxYBzBe8Js85hzgnbuPJxbKude0bwJ5ikBDBgwYMCAAfvCXiN9Ki7zz2zJAAAAAElFTkSuQmCC',
  shop_demo_rose: 'iVBORw0KGgoAAAANSUhEUgAAAEgAAAAwCAIAAAA9/qu8AAAAiElEQVR42u3ZQQ3AMAxDUSMbh3EalUIYrHHYddJ6TNLU+lIIvFNiR9dxWo6AAQMGDBgwYMCsYM+4/7M3bEqq4WkVKZun5aokmzqoMmxqogq3qY8q1gasRBVoA1alirIBAwYMGDD2GDCO4D1htnnMOUE7dx7OLZVzr2jeBPOUAAYMGDBgwIB9YS99byR0o0sNbwAAAABJRU5ErkJggg==',
}
const names = { a: '合成同学甲', b: '合成同学乙', c: '合成同学丙', admin: '合成负责人' }
const guest = 'shop-preview-guest'
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.ico': 'image/x-icon',
}

async function body(request, limit = 32768) {
  let size = 0
  const parts = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit)
      throw new Error('Request exceeds preview limit')
    parts.push(chunk)
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'))
}

async function startPreview(root, port = 0, setup) {
  root = path.resolve(root)
  const index = path.join(root, 'index.html')
  if (!(await stat(index)).isFile())
    throw new Error('请提供独立 H5 构建目录。')
  const db = memoryDb()
  for (const [actor, displayName] of Object.entries(names)) {
    const openid = `shop-preview-${actor}`
    await db.set('users', userKey(openid), { openid, displayName, publicUserId: `shop_preview_user_${actor}`, role: actor === 'admin' ? 'admin' : 'user' })
  }
  await db.set('materials', 'material_initial_shop_preview_print', { kind: 'service', state: 'published', content: {
    name: '合成纸舟打印点',
    location: '合成活动楼一层',
    category: 'living',
    verifiedAt: '2026-12-02',
  }, createdAt: 0 })
  const library = createPhotoLibrary()
  const privateReads = new Map()
  const photoFile = token => Object.hasOwn(photos, token) ? { bytes: Buffer.from(photos[token], 'base64'), type: mime['.png'] } : library.get(token)
  const api = createApi(db, { shops: { preview: true, seedStores, photoTokens: Object.keys(photos), isPreviewPhoto: library.belongs } })
  await setup?.({ api, db })
  async function privatePhotoToken(read) {
    if (read.own) {
      const res = await api({ action: 'shops', input: { op: 'getStore', storeId: read.storeId } }, read.user)
      const mine = res.data?.myReview
      return mine && mine.id === read.reviewId && mine.revision === read.revision && ['public', 'pending', 'rejected'].includes(mine.status) && mine.photos?.[read.index]
    }
    const res = await api({ action: 'shops', input: { op: 'getPendingPhotos', reviewId: read.reviewId, revision: read.revision } }, read.user)
    return res.data?.photos?.[read.index]
  }
  const server = createServer(async (request, response) => {
    const host = `127.0.0.1:${server.address().port}`
    function send(status, content, contentType = 'text/plain; charset=utf-8') {
      response.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      response.end(content)
    }
    if (request.headers.host !== host)
      return send(403, '本地体验服务仅允许回环访问。')

    try {
      const url = new URL(request.url, `http://${host}`)
      if (request.method === 'POST' && ['/__shops/api', '/__shops/upload-photo', '/__shops/pending-photo'].includes(url.pathname)) {
        const localMini = request.headers['x-jy-shops-preview'] === 'mini-devtools'
        if ((!localMini && request.headers.origin !== `http://${host}`) || !request.headers['content-type']?.startsWith('application/json'))
          return send(403, '本地体验服务只接受同源 JSON 请求。')
        const uploading = url.pathname === '/__shops/upload-photo'
        const input = await body(request, uploading ? Math.ceil(maxFile / 3) * 4 + 2048 : undefined)
        if (input.action !== 'shops' || (!Object.hasOwn(names, input.actor) && input.actor !== 'guest'))
          return send(400, '无效的合成体验请求。')
        const user = `shop-preview-${input.actor}`
        if (uploading) {
          const result = await api({ action: 'shops', input: { op: 'getStore', storeId: input.storeId } }, user)
          if (!result.data?.canWrite || !Object.hasOwn(names, input.actor))
            return send(403, '请先选择可写评的账号和门店。')
          try {
            return send(200, JSON.stringify({ token: library.put(input.base64, `shop_preview_user_${input.actor}`, result.data.store.id) }), mime['.json'])
          }
          catch {
            return send(400, JSON.stringify({ message: '照片无法加入，请检查图片格式、大小或本机体验空间。' }), mime['.json'])
          }
        }
        if (url.pathname === '/__shops/pending-photo') {
          const read = { user, own: input.own === true, storeId: input.storeId, reviewId: input.reviewId, revision: input.revision, index: input.index }
          const token = Number.isInteger(input.index) && await privatePhotoToken(read)
          const photo = token && photoFile(token)
          if (!photo)
            return send(404, '图片不可查看。')
          const now = Date.now()
          for (const [key, read] of privateReads) {
            if (read.expires <= now || privateReads.size >= 64)
              privateReads.delete(key)
          }
          const key = randomUUID()
          privateReads.set(key, { ...read, token, expires: now + 90_000 })
          return send(200, JSON.stringify({ src: `/__shops/pending-photo/${key}` }), mime['.json'])
        }
        const result = await api({ action: 'shops', input: input.input }, user)
        return send(200, JSON.stringify(result), mime['.json'])
      }
      if (request.method !== 'GET')
        return send(405, '不支持的操作。')
      if (url.pathname.startsWith('/__shops/pending-photo/')) {
        const read = privateReads.get(url.pathname.split('/').at(-1))
        if (!read || read.expires <= Date.now())
          return send(404, '图片不可查看。')
        const photo = (await privatePhotoToken(read)) === read.token && photoFile(read.token)
        return photo ? send(200, photo.bytes, photo.type) : send(404, '图片不可查看。')
      }
      if (url.pathname.startsWith('/__shops/photo/')) {
        const token = url.pathname.split('/').at(-1)
        const photo = photoFile(token)
        if (!photo)
          return send(404, '图片不可查看。')
        const reviewId = url.searchParams.get('reviewId')
        const storeId = url.searchParams.get('storeId')
        const result = await api({ action: 'shops', input: { op: 'getStore', storeId, reviewId, limit: 1 } }, guest)
        const focused = result.data?.focusedReview
        const review = focused?.id === reviewId ? focused : result.data?.reviews?.find(item => item.id === reviewId)
        if (!review || review.storeId !== storeId || !review.photos?.includes(token))
          return send(404, '图片不可查看。')
        return send(200, photo.bytes, photo.type)
      }
      const pathname = decodeURIComponent(url.pathname)
      const file = path.resolve(root, `.${pathname}`)
      if (file !== root && !file.startsWith(root + path.sep))
        return send(403, '无权读取此文件。')
      const extension = path.extname(file)
      const content = await readFile(extension ? file : index)
      return send(200, content, mime[extension || '.html'] ?? 'application/octet-stream')
    }
    catch {
      return send(404, '本地体验资源不可访问。')
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return { server, url: `http://127.0.0.1:${server.address().port}` }
}

module.exports = { startPreview }
if (require.main === module) {
  startPreview(process.argv[2], Number(process.argv[3] || 41792)).then(({ url }) => console.log(`合成点评 H5 ${url}`)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
