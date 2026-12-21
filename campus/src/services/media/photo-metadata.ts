import { sha256Bytes } from './sha256'

const cameraDisplayP3 = 'e468e89239fc0493d5e8fb9b014e91b210c6caa73c81edf04c3d21a734f377cc'
const referenceDisplayP3 = '20789fdbea9835251a4f0796c8bf45cbd964896044886540da21ffc7457af0ab'
const referenceProfileId = [0xEC, 0xFD, 0xA3, 0x8E, 0x38, 0x85, 0x47, 0xC3, 0x6D, 0xB4, 0xBD, 0x4F, 0x7A, 0xDA, 0x18, 0x2F]
const photoFooterPrefixes = [
  [0xC2, 0x8B, 0xFC, 0x05, 0, 0, 0, 0],
  [0x55, 0xFB, 0xF4, 0x09, 0, 0, 0, 0],
]

function knownColorProfile(data: Uint8Array, start: number, end: number) {
  const size = end - start - 14
  if ((size !== 536 && size !== 548) || data[start + 12] !== 1 || data[start + 13] !== 1
    || String.fromCharCode(...data.subarray(start, start + 12)) !== 'ICC_PROFILE\0') {
    return false
  }
  const profile = data.slice(start + 14, end)
  if (size === 548)
    return sha256Bytes(profile) === cameraDisplayP3
  profile.set(referenceProfileId, 84)
  return sha256Bytes(profile) === referenceDisplayP3
}

function hasExifRotation(data: Uint8Array, start: number, end: number) {
  if (end - start < 14 || String.fromCharCode(...data.subarray(start, start + 6)) !== 'Exif\0\0')
    return false
  const tiff = new DataView(data.buffer, data.byteOffset + start + 6, end - start - 6)
  const ordering = tiff.getUint16(0)
  const little = ordering === 0x4949
  if ((!little && ordering !== 0x4D4D) || tiff.getUint16(2, little) !== 42)
    return false
  const directory = tiff.getUint32(4, little)
  if (directory < 8 || directory + 2 > tiff.byteLength)
    return false
  const entries = tiff.getUint16(directory, little)
  if (directory + 2 + entries * 12 > tiff.byteLength)
    return false
  for (let index = 0; index < entries; index++) {
    const entry = directory + 2 + index * 12
    if (tiff.getUint16(entry, little) === 0x0112) {
      const orientation = tiff.getUint16(entry + 8, little)
      return tiff.getUint16(entry + 2, little) === 3 && tiff.getUint32(entry + 4, little) === 1
        && orientation >= 2 && orientation <= 8
    }
  }
  return false
}

// Keep only verified color profiles. An upright JPEG can lose private camera
// metadata without changing its orientation. Unknown profiles need a redraw.
export function cleanPhotoContainer(data: Uint8Array, mime: string, mode: 'strict' | 'upright-jpeg' | 'rendered' = 'strict'): Uint8Array | undefined {
  const ranges: [number, number][] = []
  function finish() {
    if (!ranges.length)
      return data
    const out = new Uint8Array(data.length - ranges.reduce((total, [start, end]) => total + end - start, 0))
    let from = 0
    let written = 0
    for (const [start, end] of ranges) {
      out.set(data.subarray(from, start), written)
      written += start - from
      from = end
    }
    out.set(data.subarray(from), written)
    return out
  }
  if (mime === 'image/png') {
    const fixedLength: Record<string, number> = { IHDR: 13, sRGB: 1, gAMA: 4, cHRM: 32, pHYs: 9 }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    for (let pos = 8; pos + 12 <= data.length;) {
      const length = view.getUint32(pos)
      const type = String.fromCharCode(...data.subarray(pos + 4, pos + 8))
      const start = pos
      pos += 12 + length
      if (pos > data.length)
        return
      if (type === 'IEND')
        return length === 0 && pos === data.length ? finish() : undefined
      if (type !== 'IDAT' && !(type === 'PLTE' && length <= 768) && !(type === 'tRNS' && length <= 256) && fixedLength[type] !== length) {
        if (mode !== 'rendered' || !/^[a-z][A-Za-z]{3}$/.test(type))
          return
        ranges.push([start, pos])
      }
    }
    return
  }
  let pos = 2
  let scan = false
  let sawScan = false
  let sawProfile = false
  while (pos < data.length) {
    // Inside the compressed scan FF00 is data, and FFD0–FFD7 are restart markers.
    if (scan) {
      pos = data.indexOf(0xFF, pos)
      if (pos < 0)
        return
    }
    const start = pos
    if (data[pos++] !== 0xFF)
      return
    while (data[pos] === 0xFF) pos++
    const marker = data[pos++]!
    if (scan && (marker === 0 || (marker >= 0xD0 && marker <= 0xD7)))
      continue
    if (marker === 0xD9) {
      if (!sawScan)
        return
      if (pos !== data.length) {
        // Some imported photos include a 24-byte export footer after EOI.
        // Strip only the verified footer forms from the clean copy.
        if (mode === 'strict' || data.length - pos !== 24
          || !photoFooterPrefixes.some(prefix => prefix.every((byte, index) => data[pos + index] === byte))) {
          return
        }
        ranges.push([pos, data.length])
      }
      return finish()
    }
    const size = (data[pos]! << 8) | data[pos + 1]!
    if (size < 2 || pos + size > data.length)
      return
    if ((marker >= 0xE0 && marker <= 0xEF) || marker === 0xFE) {
      // JFIF with no thumbnail. Other APP0 payloads can embed another image.
      const basicJFIF = marker === 0xE0 && size === 16 && String.fromCharCode(...data.subarray(pos + 2, pos + 7)) === 'JFIF\0' && !data[pos + 14] && !data[pos + 15]
      const keepProfile = marker === 0xE2 && !sawScan && !sawProfile && knownColorProfile(data, pos + 2, pos + size)
      if (keepProfile) {
        sawProfile = true
      }
      else if (!basicJFIF) {
        if (mode !== 'rendered' && (mode !== 'upright-jpeg' || marker === 0xE2
          || (marker === 0xE1 && hasExifRotation(data, pos + 2, pos + size)))) {
          return
        }
        ranges.push([start, pos + size])
      }
    }
    else if (![0xC0, 0xC1, 0xC2, 0xC4, 0xDA, 0xDB, 0xDD].includes(marker)) {
      return
    }
    scan = marker === 0xDA
    sawScan ||= scan
    pos += size
  }
}
