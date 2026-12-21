/* eslint-disable test/no-import-node-test -- Local ZIP byte fixtures only; no extraction, network or cloud calls. */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'
import { inspectCloudFunctionZip, verifyCloudFunctionZip } from '../scripts/cloud-function-zip.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const roots = [{ name: 'index.js', data: 'exports.main = async () => ({ ok: true })' }, { name: 'node_modules/wx-server-sdk/package.json', data: '{"main":"index.js"}' }]

function crc32(bytes) {
  let crc = 0xFFFFFFFF
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++)
      crc = crc >>> 1 ^ (crc & 1 ? 0xEDB88320 : 0)
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}

// Small, real classic ZIP records; callers can independently vary either raw
// name/header to reproduce malformed archives that Windows extraction conceals.
function zip(entries = roots, { comment = Buffer.alloc(0), preamble = Buffer.alloc(0) } = {}) {
  const local = [preamble]
  const central = []
  let offset = preamble.length
  for (const entry of entries) {
    const name = Buffer.from(entry.name)
    const localName = Buffer.from(entry.localName ?? entry.name)
    const data = Buffer.from(entry.data ?? '')
    const method = entry.method ?? 0
    const flags = entry.flags ?? (entry.descriptor ? 8 : 0)
    const compressed = method === 8 ? deflateRawSync(data) : data
    const version = entry.version ?? (method === 8 || flags & 8 ? 20 : 10)
    const extra = entry.extra ?? Buffer.alloc(0)
    const checksum = crc32(data)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034B50)
    header.writeUInt16LE(version, 4)
    header.writeUInt16LE(flags, 6)
    header.writeUInt16LE(method, 8)
    if (!(flags & 8)) {
      header.writeUInt32LE(checksum, 14)
      header.writeUInt32LE(compressed.length, 18)
      header.writeUInt32LE(data.length, 22)
    }
    header.writeUInt16LE(localName.length, 26)
    header.writeUInt16LE(extra.length, 28)
    const descriptor = Buffer.alloc(flags & 8 ? entry.descriptor === 'unsigned' ? 12 : 16 : 0)
    if (descriptor.length) {
      const start = descriptor.length === 16 ? 4 : 0
      if (start)
        descriptor.writeUInt32LE(0x08074B50)
      descriptor.writeUInt32LE(checksum, start)
      descriptor.writeUInt32LE(compressed.length, start + 4)
      descriptor.writeUInt32LE(data.length, start + 8)
    }
    local.push(header, localName, extra, compressed, descriptor)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014B50)
    record.writeUInt16LE(0x0314, 4)
    record.writeUInt16LE(version, 6)
    record.writeUInt16LE(flags, 8)
    record.writeUInt16LE(method, 10)
    record.writeUInt32LE(checksum, 16)
    record.writeUInt32LE(compressed.length, 20)
    record.writeUInt32LE(data.length, 24)
    record.writeUInt16LE(name.length, 28)
    record.writeUInt16LE(extra.length, 30)
    record.writeUInt32LE(entry.attributes ?? ((entry.name.endsWith('/') ? 0o040755 : 0o100644) << 16) >>> 0, 38)
    record.writeUInt32LE(offset, 42)
    central.push(record, name, extra)
    offset += header.length + localName.length + extra.length + compressed.length + descriptor.length
  }
  const records = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054B50)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(records.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(comment.length, 20)
  return Buffer.concat([...local, records, end, comment])
}

function refused(bytes, code) {
  const result = inspectCloudFunctionZip(bytes)
  assert.equal(result.ok, false)
  if (code)
    assert.deepEqual(result.errors, [code])
}

test('classic SDK-style deployment paths support store/deflate, directories and both descriptor forms', () => {
  for (const descriptor of [undefined, 'signed', 'unsigned']) {
    const entries = roots.map(entry => ({ ...entry, method: descriptor ? 8 : 0, descriptor }))
    entries.push({ name: 'lib/' }, { name: 'lib/api.js', data: 'synthetic' })
    const result = inspectCloudFunctionZip(zip(entries, { comment: Buffer.from('synthetic only') }))
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.entryCount, 4)
    assert.equal(result.fileCount, 3)
    assert.equal(result.scope, 'structure-and-paths-only')
    assert.equal(result.crcVerified, false)
    assert.equal(result.contentVerified, false)
    assert.equal(result.dependencyCompletenessVerified, false)
  }
  assert.equal(inspectCloudFunctionZip(zip([...roots, { name: 'lib/测试.js', flags: 0x0800 }])).ok, true)
})

test('raw Windows backslashes are rejected before any extractor can normalize them', () => {
  refused(zip([roots[0], { ...roots[1], name: 'node_modules\\wx-server-sdk\\package.json' }]), 'ZIP_UNSAFE_PATH')
  refused(zip([...roots, { name: 'lib\\api.js' }]), 'ZIP_UNSAFE_PATH')
})

test('top-level review wrappers and directory substitutes are not deployable root packages', () => {
  refused(zip(roots.map(entry => ({ ...entry, name: `communityApi/${entry.name}` }))), 'ZIP_REQUIRED_ROOT_ENTRIES_MISSING')
  refused(zip([{ name: 'index.js/' }, roots[1]]), 'ZIP_REQUIRED_ROOT_ENTRIES_MISSING')
})

test('absolute, traversal, control and ambiguous portable paths are refused', () => {
  for (const name of ['/absolute', '//host/share', 'C:/drive', '../escape', 'lib/../escape', './file', 'lib//file', 'lib/./file', 'nul\0name', 'lib/name.', 'lib/name ', 'lib:stream'])
    refused(zip([...roots, { name }]), 'ZIP_UNSAFE_PATH')
})

test('duplicate paths, file-directory collisions and symbolic link attributes are refused', () => {
  refused(zip([...roots, roots[0]]), 'ZIP_DUPLICATE_PATH')
  refused(zip([...roots, { name: 'lib' }, { name: 'lib/' }]), 'ZIP_DUPLICATE_PATH')
  refused(zip([...roots, { name: 'lib' }, { name: 'lib/api.js' }]), 'ZIP_FILE_DIRECTORY_COLLISION')
  refused(zip([...roots, { name: 'link', attributes: (0o120777 << 16) >>> 0 }]), 'ZIP_SYMBOLIC_LINK_REFUSED')
  refused(zip([...roots, { name: 'device', attributes: (0o020666 << 16) >>> 0 }]), 'ZIP_UNSUPPORTED_FILE_TYPE')
  refused(zip([...roots, { name: 'file', attributes: (0o040755 << 16) >>> 0 }]), 'ZIP_DIRECTORY_ATTRIBUTE_MISMATCH')
})

test('central and local raw names, methods, offsets and size metadata must agree', () => {
  refused(zip([roots[0], { ...roots[1], localName: 'node_modules\\wx-server-sdk\\package.json' }]), 'ZIP_LOCAL_CENTRAL_NAME_MISMATCH')
  const header = zip()
  header.writeUInt16LE(8, 8)
  refused(header, 'ZIP_LOCAL_CENTRAL_HEADER_MISMATCH')
  const size = zip()
  size.writeUInt32LE(1, 18)
  refused(size, 'ZIP_LOCAL_CENTRAL_SIZE_OR_CRC_MISMATCH')
  const offset = zip()
  const central = offset.readUInt32LE(offset.length - 6)
  offset.writeUInt32LE(1, central + 42)
  refused(offset)
  refused(zip(roots, { preamble: Buffer.from('unsupported SFX') }))
})

test('truncation, trailing data, unsupported ZIP formats, flags and extra aliases fail closed', () => {
  const bytes = zip()
  for (const length of [0, 10, 30, bytes.length - 1, bytes.length - 22])
    refused(bytes.subarray(0, length))
  refused(Buffer.concat([bytes, Buffer.from('extra')]))
  refused(zip([...roots, { name: 'other', method: 99 }]), 'ZIP_UNSUPPORTED_FORMAT')
  refused(zip([...roots, { name: 'other', flags: 1 }]), 'ZIP_UNSUPPORTED_FLAGS')
  refused(zip([...roots, { name: 'other', version: 45 }]), 'ZIP_UNSUPPORTED_FORMAT')
  const zip64 = zip()
  zip64.writeUInt32LE(0xFFFFFFFF, zip64.length - 10)
  refused(zip64, 'ZIP_UNSUPPORTED_ZIP64')
  const multidisk = zip()
  multidisk.writeUInt16LE(1, multidisk.length - 18)
  refused(multidisk, 'ZIP_UNSUPPORTED_MULTIDISK')
  refused(zip([...roots, { name: 'other', extra: Buffer.from([0x75, 0x70, 0, 0]) }]), 'ZIP_UNSUPPORTED_EXTRA_FIELD')
  refused(zip([...roots, { name: 'other', extra: Buffer.from([0x55, 0x54, 4, 0]) }]))
  refused(zip([...roots, { name: '测试.js' }]), 'ZIP_UNSUPPORTED_FILENAME_ENCODING')
})

test('descriptors must exist and match central size/CRC metadata', () => {
  const bytes = zip(roots.map(entry => ({ ...entry, method: 8, descriptor: 'signed' })))
  const central = bytes.readUInt32LE(bytes.length - 6)
  bytes.writeUInt32LE(1, central - 4)
  refused(bytes, 'ZIP_INVALID_DATA_DESCRIPTOR')
})

test('path success deliberately makes no CRC, decompression or dependency completeness claim', () => {
  const bytes = zip()
  bytes[30 + Buffer.byteLength(roots[0].name)] ^= 0xFF
  const result = inspectCloudFunctionZip(bytes)
  assert.equal(result.ok, true)
  assert.equal(result.crcVerified, false)
  // The synthetic package has no SDK implementation; this is a path gate only.
  assert.equal(result.dependencyCompletenessVerified, false)
})

test('verify-zip CLI is read-only, returns failure for bad raw paths and handles missing files', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'nanyue-zip-readonly-'))
  t.after(() => {
    const resolved = realpathSync(base)
    assert.equal(path.dirname(resolved), realpathSync(tmpdir()))
    assert.ok(path.basename(resolved).startsWith('nanyue-zip-readonly-'))
    rmSync(resolved, { recursive: true, force: true })
  })
  const file = path.join(base, 'synthetic.zip')
  for (const [bytes, status] of [[zip(), 0], [zip([roots[0], { ...roots[1], name: 'node_modules\\wx-server-sdk\\package.json' }]), 1]]) {
    writeFileSync(file, bytes)
    const run = spawnSync(process.execPath, ['scripts/cloud-function-package.mjs', 'verify-zip', file], { cwd: root, encoding: 'utf8' })
    assert.equal(run.status, status, run.stderr)
    assert.equal(JSON.parse(run.stdout).ok, status === 0)
    assert.deepEqual(readFileSync(file), bytes)
  }
  assert.deepEqual(verifyCloudFunctionZip(path.join(base, 'missing.zip')).errors, ['ZIP_READ_FAILED'])
})
