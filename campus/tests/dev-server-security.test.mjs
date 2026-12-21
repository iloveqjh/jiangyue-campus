import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// This repository uses Node's built-in runner; no additional test dependency.
// eslint-disable-next-line test/no-import-node-test
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { localDevServerSecurity } from '../scripts/dev-server-security.mjs'

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => body += chunk)
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

test('actual dev HTTP service rejects remote origins and editor requests without breaking local source/maps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'campus-dev-security-'))
  const fixtureMarker = 'campus-dev-server-source-fixture-marker'
  let server
  try {
    await writeFile(join(root, 'index.html'), '<!doctype html><title>Isolated security check</title>')
    await writeFile(join(root, 'fixture.js'), `export const value = '${fixtureMarker}'`)
    await writeFile(join(root, 'fixture.js.map'), JSON.stringify({ version: 3, sources: ['fixture.js'], names: [], mappings: '' }))
    server = await createServer({
      configFile: false,
      root,
      logLevel: 'silent',
      plugins: [localDevServerSecurity()],
      server: { port: 0 },
    })
    await server.listen()
    const { port } = server.httpServer.address()
    const origin = `http://127.0.0.1:${port}`
    assert.equal((await get(port, '/', { Origin: origin })).status, 200)
    assert.equal((await get(port, '/fixture.js')).status, 200)
    assert.equal((await get(port, '/fixture.js.map')).status, 200)
    const fsPath = `/@fs${pathToFileURL(join(root, 'fixture.js')).pathname}`
    const fsResponse = await get(port, fsPath)
    assert.equal(fsResponse.status, 200)
    assert.ok(fsResponse.body.includes(fixtureMarker))
    const hostileOrigin = await get(port, '/fixture.js', { Origin: 'https://untrusted.invalid' })
    assert.equal(hostileOrigin.status, 403)
    assert.equal(hostileOrigin.headers['access-control-allow-origin'], undefined)
    assert.equal((await get(port, '/', { Host: `untrusted.invalid:${port}` })).status, 403)
    assert.equal((await get(port, '/__open-in-editor?file=fixture.js')).status, 404)
  }
  finally {
    await server?.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('dev configuration refuses LAN exposure and re-enabled CORS', async () => {
  for (const server of [{ host: '0.0.0.0' }, { host: true }, { host: '192.168.1.2' }, { cors: true }]) {
    await assert.rejects(createServer({
      configFile: false,
      logLevel: 'silent',
      plugins: [localDevServerSecurity()],
      server,
    }), /仅允许|跨源 CORS/)
  }
})
