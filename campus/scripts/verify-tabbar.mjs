import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const readJson = filename => JSON.parse(readFileSync(filename, 'utf8'))

// Check both themes and selected states, including files copied into the native
// package. H5 loading successfully does not establish that a WeChat pack is new.
export function verifyTabbar(source, output) {
  const pages = readJson(path.join(source, 'pages.json'))
  const manifest = readJson(path.join(source, 'manifest.json'))
  const theme = readJson(path.join(source, 'theme.json'))
  const entries = pages.tabBar.list
  assert.equal(entries.length, 5, 'expected five campus navigation entries')
  const assets = new Set()
  for (const platform of ['h5', 'mp-weixin']) {
    assert.equal(manifest[platform].darkmode, true, `${platform} must enable theme variables`)
    assert.equal(manifest[platform].themeLocation, 'theme.json', `${platform} theme location`)
  }
  if (output) {
    const app = readJson(path.join(output, 'app.json'))
    assert.equal(app.darkmode, true, 'WeChat package must enable themes')
    assert.equal(app.themeLocation, 'theme.json', 'WeChat package theme location')
    // uni-app omits H5 layout fields when emitting the native app.json.
    // Compare every other field, including custom, order and both icon bindings.
    const native = { ...pages.tabBar }
    for (const field of ['height', 'iconWidth', 'fontSize', 'spacing'])
      delete native[field]
    assert.deepEqual(app.tabBar, native, 'WeChat navigation differs from source; rebuild this output directory')
    assert.deepEqual(readJson(path.join(output, 'theme.json')), theme, 'WeChat themes differ from source; rebuild this output directory')
  }
  for (const name of ['light', 'dark']) {
    for (const entry of entries) {
      for (const field of ['iconPath', 'selectedIconPath']) {
        const variable = entry[field]
        assert.match(variable ?? '', /^@\w+$/, `${entry.pagePath} ${field}: missing theme binding`)
        const asset = theme[name]?.[variable.slice(1)]
        assert.match(asset ?? '', /^static\/tabbar\/[\w-]+\.png$/, `${name} ${variable}: invalid asset path`)
        const bytes = readFileSync(path.join(source, asset))
        assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${asset}: PNG signature`)
        assert.equal(bytes.subarray(12, 16).toString(), 'IHDR', `${asset}: PNG header`)
        assert.ok(bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0, `${asset}: empty dimensions`)
        assert.equal(bytes.subarray(-8, -4).toString(), 'IEND', `${asset}: incomplete PNG`)
        assets.add(asset)
        if (output)
          assert.deepEqual(readFileSync(path.join(output, asset)), bytes, `${asset}: missing or stale packaged icon`)
      }
    }
  }
  return { entries: entries.length, assets: assets.size }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = process.argv[2] ? path.resolve(process.argv[2]) : undefined
  const result = verifyTabbar(path.join(root, 'src'), output)
  console.log(`PASS: ${result.entries} navigation entries, ${result.assets} theme/state PNG assets${output ? ` (${output})` : ' (source)'}.`)
}
