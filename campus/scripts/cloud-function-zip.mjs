import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'

const requiredFiles = ['index.js', 'node_modules/wx-server-sdk/package.json']
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const scope = {
  scope: 'structure-and-paths-only',
  crcVerified: false,
  contentVerified: false,
  dependencyCompletenessVerified: false,
}

function reject(code) {
  throw new Error(code)
}

function need(condition, code = 'ZIP_TRUNCATED_OR_INVALID_STRUCTURE') {
  if (!condition)
    reject(code)
}

function extraFields(bytes) {
  for (let offset = 0; offset < bytes.length;) {
    need(offset + 4 <= bytes.length)
    const id = bytes.readUInt16LE(offset)
    const length = bytes.readUInt16LE(offset + 2)
    need(offset + 4 + length <= bytes.length)
    // Only path-neutral timestamp/UID fields are supported. This also refuses
    // ZIP64, alternate Unicode paths, Unix links and encryption metadata.
    need([0x5455, 0x7875, 0x000A].includes(id), 'ZIP_UNSUPPORTED_EXTRA_FIELD')
    offset += 4 + length
  }
}

function entryPath(bytes, flags) {
  let name
  if (flags & 0x0800) {
    try {
      name = utf8.decode(bytes)
    }
    catch {
      reject('ZIP_UNSUPPORTED_FILENAME_ENCODING')
    }
  }
  else {
    need(bytes.every(byte => byte < 0x80), 'ZIP_UNSUPPORTED_FILENAME_ENCODING')
    name = bytes.toString('ascii')
  }
  need(name.length > 0 && !name.includes('\\') && !name.startsWith('/'), 'ZIP_UNSAFE_PATH')
  need(![...name].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127), 'ZIP_UNSAFE_PATH')
  const directory = name.endsWith('/')
  const canonical = directory ? name.slice(0, -1) : name
  const parts = canonical.split('/')
  need(parts.every(part => part && part !== '.' && part !== '..' && !part.includes(':') && !/[. ]$/.test(part)), 'ZIP_UNSAFE_PATH')
  return { name: canonical, directory }
}

function inspect(bytes) {
  need(Buffer.isBuffer(bytes) && bytes.length >= 22)
  let end = -1
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 22 - 0xFFFF); offset--) {
    if (bytes.readUInt32LE(offset) === 0x06054B50 && offset + 22 + bytes.readUInt16LE(offset + 20) === bytes.length) {
      end = offset
      break
    }
  }
  need(end >= 0)
  const count = bytes.readUInt16LE(end + 10)
  const size = bytes.readUInt32LE(end + 12)
  const start = bytes.readUInt32LE(end + 16)
  need(count !== 0xFFFF && size !== 0xFFFFFFFF && start !== 0xFFFFFFFF, 'ZIP_UNSUPPORTED_ZIP64')
  need(bytes.readUInt16LE(end + 4) === 0 && bytes.readUInt16LE(end + 6) === 0 && bytes.readUInt16LE(end + 8) === count, 'ZIP_UNSUPPORTED_MULTIDISK')
  need(start + size === end)
  const entries = []
  const names = new Map()
  let cursor = start
  for (let index = 0; index < count; index++) {
    need(cursor + 46 <= end && bytes.readUInt32LE(cursor) === 0x02014B50)
    const version = bytes.readUInt16LE(cursor + 6)
    const flags = bytes.readUInt16LE(cursor + 8)
    const method = bytes.readUInt16LE(cursor + 10)
    const crc = bytes.readUInt32LE(cursor + 16)
    const compressed = bytes.readUInt32LE(cursor + 20)
    const uncompressed = bytes.readUInt32LE(cursor + 24)
    const nameLength = bytes.readUInt16LE(cursor + 28)
    const extraLength = bytes.readUInt16LE(cursor + 30)
    const commentLength = bytes.readUInt16LE(cursor + 32)
    const attributes = bytes.readUInt32LE(cursor + 38)
    const local = bytes.readUInt32LE(cursor + 42)
    const next = cursor + 46 + nameLength + extraLength + commentLength
    need(next <= end)
    need([10, 20].includes(version) && [0, 8].includes(method), 'ZIP_UNSUPPORTED_FORMAT')
    need((flags & ~(method === 8 ? 0x080E : 0x0808)) === 0, 'ZIP_UNSUPPORTED_FLAGS')
    need(bytes.readUInt16LE(cursor + 34) === 0, 'ZIP_UNSUPPORTED_MULTIDISK')
    need(compressed !== 0xFFFFFFFF && uncompressed !== 0xFFFFFFFF && local !== 0xFFFFFFFF, 'ZIP_UNSUPPORTED_ZIP64')
    const fileType = attributes >>> 16 & 0xF000
    need(fileType !== 0xA000, 'ZIP_SYMBOLIC_LINK_REFUSED')
    need([0, 0x4000, 0x8000].includes(fileType), 'ZIP_UNSUPPORTED_FILE_TYPE')
    const rawName = bytes.subarray(cursor + 46, cursor + 46 + nameLength)
    const entry = { ...entryPath(rawName, flags), rawName, local, version, flags, method, crc, compressed, uncompressed }
    need(!((attributes & 0x10) || (attributes >>> 16 & 0xF000) === 0x4000) || entry.directory, 'ZIP_DIRECTORY_ATTRIBUTE_MISMATCH')
    need(!entry.directory || (compressed === 0 && uncompressed === 0), 'ZIP_DIRECTORY_HAS_PAYLOAD')
    need(!names.has(entry.name), 'ZIP_DUPLICATE_PATH')
    names.set(entry.name, entry)
    extraFields(bytes.subarray(cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength))
    entries.push(entry)
    cursor = next
  }
  need(cursor === end)
  for (const entry of entries) {
    const parts = entry.name.split('/')
    for (let length = 1; length < parts.length; length++)
      need(!names.has(parts.slice(0, length).join('/')) || names.get(parts.slice(0, length).join('/')).directory, 'ZIP_FILE_DIRECTORY_COLLISION')
  }
  entries.sort((left, right) => left.local - right.local)
  let expected = 0
  for (const [index, entry] of entries.entries()) {
    const offset = entry.local
    const next = entries[index + 1]?.local ?? start
    need(offset === expected && offset + 30 <= start && bytes.readUInt32LE(offset) === 0x04034B50)
    need(bytes.readUInt16LE(offset + 4) === entry.version && bytes.readUInt16LE(offset + 6) === entry.flags && bytes.readUInt16LE(offset + 8) === entry.method, 'ZIP_LOCAL_CENTRAL_HEADER_MISMATCH')
    const nameLength = bytes.readUInt16LE(offset + 26)
    const extraLength = bytes.readUInt16LE(offset + 28)
    const payload = offset + 30 + nameLength + extraLength
    const payloadEnd = payload + entry.compressed
    need(payloadEnd <= next && next <= start)
    need(bytes.subarray(offset + 30, offset + 30 + nameLength).equals(entry.rawName), 'ZIP_LOCAL_CENTRAL_NAME_MISMATCH')
    extraFields(bytes.subarray(offset + 30 + nameLength, payload))
    const metadata = [entry.crc, entry.compressed, entry.uncompressed]
    for (const [field, value] of metadata.entries()) {
      const localValue = bytes.readUInt32LE(offset + 14 + field * 4)
      need(localValue === value || ((entry.flags & 8) && localValue === 0), 'ZIP_LOCAL_CENTRAL_SIZE_OR_CRC_MISMATCH')
    }
    need(entry.method !== 0 || entry.compressed === entry.uncompressed)
    if (entry.flags & 8) {
      const length = next - payloadEnd
      need(length === 12 || (length === 16 && bytes.readUInt32LE(payloadEnd) === 0x08074B50), 'ZIP_INVALID_DATA_DESCRIPTOR')
      const descriptor = payloadEnd + (length === 16 ? 4 : 0)
      need(metadata.every((value, field) => bytes.readUInt32LE(descriptor + field * 4) === value), 'ZIP_INVALID_DATA_DESCRIPTOR')
    }
    else {
      need(payloadEnd === next)
    }
    expected = next
  }
  need(expected === start)
  need(requiredFiles.every(name => names.has(name) && !names.get(name).directory), 'ZIP_REQUIRED_ROOT_ENTRIES_MISSING')
  return { entryCount: entries.length, fileCount: entries.filter(entry => !entry.directory).length }
}

// This deliberately does not inflate data or verify payload CRCs, file contents,
// dependency versions/completeness, source hashes or cloud runtime behaviour.
export function inspectCloudFunctionZip(bytes) {
  try {
    return { ok: true, errors: [], ...inspect(bytes), ...scope }
  }
  catch (error) {
    return { ok: false, errors: [error.message.startsWith('ZIP_') ? error.message : 'ZIP_TRUNCATED_OR_INVALID_STRUCTURE'], ...scope }
  }
}

export function verifyCloudFunctionZip(file) {
  try {
    return inspectCloudFunctionZip(readFileSync(file))
  }
  catch {
    return { ok: false, errors: ['ZIP_READ_FAILED'], ...scope }
  }
}
