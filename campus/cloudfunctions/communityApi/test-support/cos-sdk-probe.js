const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { createHash } = require('node:crypto')
const http = require('node:http')
const https = require('node:https')
const Module = require('node:module')
const process = require('node:process')
const { Writable } = require('node:stream')

// Run only in an isolated child. The real SDK signs and serializes requests;
// its provider transport is synthetic and every ordinary network path refuses.
let external = 0
function refuse() {
  external++
  throw new Error('External requests forbidden in COS SDK probe')
}
http.request = http.get = https.request = https.get = globalThis.fetch = refuse
const calls = []
const bytes = Buffer.from('synthetic-COS-contract')
const digest = createHash('sha256').update(bytes).digest('hex')
const key = `media/isolated/asset/original/${digest}`
let object
const load = Module._load
Module._load = function (name, ...args) {
  if (name !== 'cos-request')
    return load.call(this, name, ...args)
  return (input) => {
    calls.push(input)
    assert.equal(new URL(input.url).hostname, 'synthetic-123.cos.ap-shanghai.myqcloud.com')
    assert.ok(input.headers.Authorization)
    const parts = []
    const sender = new Writable({ write(chunk, _encoding, callback) {
      parts.push(chunk)
      callback()
    } })
    sender.abort = () => {}
    const response = () => {
      const headers = {}
      let body = Buffer.alloc(0)
      let statusCode = 200
      if (input.url.includes('?versioning')) {
        body = Buffer.from('<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>')
      }
      else if (input.url.includes('?versions')) {
        assert.equal(input.qs.prefix, key)
        body = Buffer.from(`<ListVersionsResult><IsTruncated>false</IsTruncated>${object ? `<Version><Key>${key}</Key><VersionId>physical-v1</VersionId><Size>${object.bytes.length}</Size></Version>` : ''}</ListVersionsResult>`)
      }
      else if (input.method === 'PUT') {
        object = { bytes: Buffer.concat(parts), headers: { 'content-length': String(Buffer.concat(parts).length), 'x-cos-meta-sha256': input.headers['x-cos-meta-sha256'], 'x-cos-meta-operation-id': input.headers['x-cos-meta-operation-id'] } }
        sender.emit('error', Object.assign(new Error('synthetic ACK lost'), { code: 'ETIMEDOUT' }))
        return
      }
      else if (input.method === 'DELETE') {
        assert.equal(input.qs.versionId, 'physical-v1')
        object = undefined
        statusCode = 204
      }
      else if (input.method === 'HEAD') {
        assert.equal(input.qs.versionId, 'physical-v1')
        if (object) {
          Object.assign(headers, object.headers)
        }
        else {
          statusCode = 404
          // A real HTTP HEAD has no response body, including errors. The SDK
          // therefore reports the bare status code rather than an XML Code.
          body = Buffer.alloc(0)
        }
      }
      else {
        throw new Error('Unexpected SDK request')
      }
      sender.emit('response', { statusCode, headers })
      sender.emit('data', body)
      sender.emit('end')
    }
    if (input.method === 'PUT')
      sender.once('finish', response)
    else queueMicrotask(response)
    return sender
  }
}
const { createCosStorage } = require('../lib/media/cos-storage')

async function main() {
  const storage = createCosStorage({ environment: 'isolated', bucket: 'synthetic-123', region: 'ap-shanghai', fileIDPrefix: 'cloud://isolated.synthetic-123/', verified: true, credentials: () => ({ TmpSecretId: 'synthetic-id', TmpSecretKey: 'synthetic-key', SecurityToken: 'synthetic-token' }) })
  await assert.rejects(storage.put({ key, bytes, digest, operationId: 'operation', mime: 'image/png', until: Date.now() + 10000 }), { code: 'MEDIA_STORAGE_RETRY' })
  assert.equal(calls.filter(row => row.method === 'PUT').length, 1, 'real SDK must not replay an ambiguous stream PUT')
  assert.equal(await storage.reconcile(key, 'operation', digest, bytes.length), 'physical-v1')
  const signed = await storage.reviewUrl({ key, version: 'physical-v1', ttlSeconds: 600 })
  assert.equal(new URL(signed.url).searchParams.get('versionId'), 'physical-v1')
  assert.ok(signed.maxAge > 0 && signed.maxAge <= 600)
  await storage.remove({ key, version: 'physical-v1', digest, bytes: bytes.length, until: Date.now() + 10000 })
  assert.equal(calls.filter(row => row.method === 'DELETE').length, 1)
  assert.equal(object, undefined)
  assert.equal(external, 0)
}
main().then(() => process.stdout.write('COS_SDK_PROBE_VERIFIED\n')).catch((error) => {
  // Provider calls contain only synthetic identities; still print no requests.
  console.error(error.message)
  process.exitCode = 1
})
