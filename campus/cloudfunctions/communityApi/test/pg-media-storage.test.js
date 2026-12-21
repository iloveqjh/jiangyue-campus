const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { sha256 } = require('../lib/media/image-codec')
const { createPgStorage } = require('../lib/media/pg-storage')

const environment = 'registered-dinosaur-d4bqbe0d3b99'
const bucket = 'jy-pg-media-trial'
const base = `https://${environment}.api.tcloudbasegateway.com`
const fileIDPrefix = `cloud://${environment}.${bucket}/`
const original = Buffer.from('isolated synthetic bytes')
const digest = sha256(original)
const key = `media/${environment}/asset/original/${digest}`
const upload = { key, digest, bytes: original, operationId: 'operation-a', mime: 'image/png', until: 999 }
const target = version => ({ key, version, digest, bytes: original.length })

function fixture() {
  const objects = new Map()
  const calls = []
  const flags = {}
  async function fetchImpl(address, options) {
    const url = new URL(address)
    assert.equal(url.origin, base)
    assert.equal(options.headers.authorization, 'Bearer local-fixture')
    assert.equal(options.redirect, 'error')
    const path = url.pathname.slice('/v1/storages'.length)
    calls.push([options.method, path])
    if (path === `/bucket/${bucket}`)
      return Response.json({ id: bucket, public: flags.public === true })
    if (path === `/object/list/${bucket}`) {
      const query = JSON.parse(options.body)
      const matching = [...objects.values()].filter(o => o.name.startsWith(query.prefix))
      const start = Number(query.cursor || 0)
      const finish = start + query.limit
      return Response.json({
        folders: [],
        objects: matching.slice(start, finish),
        hasNext: finish < matching.length,
        nextCursor: finish < matching.length ? String(finish) : undefined,
      })
    }
    const offset = path.indexOf(`/${bucket}/`) + bucket.length + 2
    const name = path.slice(offset)
    const row = objects.get(name)
    if (path.startsWith(`/object/${bucket}/`)) {
      if (options.method === 'DELETE') {
        objects.delete(name)
        return Response.json({})
      }
      assert.equal(options.method, 'POST')
      assert.equal(options.headers['x-upsert'], undefined)
      assert.equal(row, undefined)
      const id = randomUUID()
      const metadata = JSON.parse(Buffer.from(options.headers['x-metadata'], 'base64').toString())
      objects.set(name, { id, name, bucket_id: bucket, size: options.body.length, body: Buffer.from(options.body), metadata })
      if (flags.dropAck)
        throw new Error('dropped acknowledgement')
      return Response.json({ Id: id, Key: `${bucket}/${name}` })
    }
    if (!row)
      return Response.json({ code: 'STORAGE_OBJECT_NOT_FOUND' }, { status: 404 })
    if (path.startsWith('/object/info/authenticated/'))
      return Response.json(row)
    if (path.startsWith('/object/sign/'))
      return Response.json({ signedURL: flags.signedURL || `/v1/storages/object/sign/${bucket}/${name}?token=synthetic` })
    assert.ok(path.startsWith('/object/authenticated/'))
    const match = /^bytes=(\d+)-(\d+)$/.exec(options.headers.range || '')
    const body = match ? row.body.subarray(Number(match[1]), Number(match[2]) + 1) : row.body
    return new Response(body, {
      status: match ? 206 : 200,
      headers: { 'content-length': String(body.length), ...(match && { 'content-range': `bytes ${match[1]}-${match[2]}/${row.size}` }) },
    })
  }
  const settings = { environment, bucket, fileIDPrefix, verified: true, getAccessToken: async () => 'local-fixture', fetchImpl, clock: () => 50 }
  return { storage: createPgStorage(settings), settings, objects, flags, calls }
}

test('only an explicitly verified private trial bucket can receive bytes', async () => {
  const f = fixture()
  for (const extra of [{ environment: 'production' }, { verified: false }, { bucket: 'different' }, { getAccessToken: undefined }, { fileIDPrefix: 'cloud://other/' }]) {
    const wrong = createPgStorage({ ...f.settings, ...extra })
    assert.equal(wrong.configured, false)
    await assert.rejects(wrong.put(upload), { code: 'MEDIA_DISABLED' })
  }
  assert.equal(f.calls.length, 0)
  f.flags.public = true
  await assert.rejects(f.storage.put(upload), { code: 'MEDIA_VERSIONING_REQUIRED' })
  f.flags.public = false
  await assert.rejects(f.storage.put({ ...upload, bytes: Buffer.from('different') }), { code: 'MEDIA_STORAGE_RETRY' })
  await assert.rejects(f.storage.put({ ...upload, key: '../invalid' }), { code: 'MEDIA_INVALID_OBJECT_KEY' })
  assert.equal(f.objects.size, 0)
})

test('recover an ambiguous create without overwriting, read the same version, and reject byte tampering', async () => {
  const f = fixture()
  f.flags.dropAck = true
  await assert.rejects(f.storage.put(upload), { code: 'MEDIA_STORAGE_RETRY' })
  f.flags.dropAck = false
  const version = await f.storage.reconcile(key, upload.operationId, digest, original.length)
  assert.equal(await f.storage.put(upload), version)
  assert.equal(f.calls.filter(([method, path]) => method === 'POST' && path.startsWith(`/object/${bucket}/`)).length, 1)
  await assert.rejects(f.storage.put({ ...upload, operationId: 'second-operation' }), { code: 'MEDIA_OBJECT_CHANGED' })
  assert.deepEqual(await f.storage.versions(key), [{ Key: key, VersionId: version }])
  await assert.rejects(f.storage.stat({ ...target(version), digest: undefined }), { code: 'MEDIA_OBJECT_CHANGED' })
  assert.deepEqual(await f.storage.read(target(version)), original)
  const params = { ...target(version), offset: 1, length: 4, chunkDigest: sha256(original.subarray(1, 5)) }
  assert.deepEqual(await f.storage.readRange(params), original.subarray(1, 5))
  await assert.rejects(f.storage.readRange({ ...params, offset: original.length }), { code: 'MEDIA_OBJECT_CHANGED' })
  const [row] = f.objects.values()
  row.body[1] ^= 1
  await assert.rejects(f.storage.read(target(version)), { code: 'MEDIA_OBJECT_CHANGED' })
  await assert.rejects(f.storage.readRange(params), { code: 'MEDIA_OBJECT_CHANGED' })
  await assert.rejects(f.storage.reviewUrl({ key, version, ttlSeconds: 600 }), { code: 'MEDIA_OBJECT_CHANGED' })
  row.id = randomUUID()
  await assert.rejects(f.storage.stat(target(version)), { code: 'MEDIA_OBJECT_CHANGED' })
  await assert.rejects(f.storage.remove({ ...target(version), until: upload.until }), { code: 'MEDIA_OBJECT_CHANGED' })
  assert.equal(f.objects.size, 1)
})

test('sign the exact private object and never reuse a deleted physical URL', async () => {
  const f = fixture()
  const version = await f.storage.put(upload)
  const first = await f.storage.reviewUrl({ key, version, ttlSeconds: 600 })
  assert.equal(first.maxAge, 600)
  const url = new URL(first.url)
  assert.ok(f.storage.matchesReviewUrl(url, { key, version }))
  for (const invalid of [first.url.replace(base, 'https://invalid.example'), first.url.replace('/sign/', '/public/'), `${first.url}&foo=1`, `${first.url}#frag`]) {
    f.flags.signedURL = invalid
    await assert.rejects(f.storage.reviewUrl({ key, version, ttlSeconds: 600 }), { code: 'MEDIA_REVIEW_UNAVAILABLE' })
  }
  const secondKey = key.replace('/asset/', '/another/')
  await f.storage.put({ ...upload, key: secondKey })
  const page = await f.storage.listInventory({ limit: 1 })
  assert.deepEqual(page.entries, [{ key, version }])
  const next = await f.storage.listInventory({ limit: 1, after: page.nextCursor })
  assert.equal(next.entries[0].key, secondKey)
  assert.equal(next.nextCursor, undefined)
  await f.storage.remove({ ...target(version), until: upload.until })
  assert.equal(await f.storage.read(target(version)), null)
  const recreated = await f.storage.put(upload)
  assert.notEqual(recreated, version)
  assert.equal(f.storage.matchesReviewUrl(url, { key, version: recreated }), false)
  await assert.rejects(f.storage.reviewUrl({ key, version, ttlSeconds: 600 }), { code: 'MEDIA_OBJECT_CHANGED' })
})

test('concurrent physical writes with an ambiguous result cannot select an arbitrary revision', async () => {
  const f = fixture()
  const [a, b] = await Promise.all([f.storage.put(upload), f.storage.put(upload)])
  assert.notEqual(a, b)
  await assert.rejects(f.storage.versions(key), { code: 'MEDIA_OBJECT_CHANGED' })
  await assert.rejects(f.storage.reconcile(key, upload.operationId, digest, original.length), { code: 'MEDIA_OBJECT_CHANGED' })
})
