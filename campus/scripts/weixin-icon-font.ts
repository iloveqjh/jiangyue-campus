import { Buffer } from 'node:buffer'
import { deflateSync } from 'node:zlib'

// Wrap the bundled Wot TTF in WOFF 1.0 without dropping any glyphs.
// The directory stays sorted by tag, while table data keeps its input order.
// https://www.w3.org/TR/WOFF/#TableDirectory
export function packIconFont(font: Buffer) {
  const count = font.readUInt16BE(4)
  const header = Buffer.alloc(44 + count * 20)
  header.write('wOFF')
  font.copy(header, 4, 0, 4)
  header.writeUInt16BE(count, 12)
  header.writeUInt16BE(1, 20)
  const tables = Array.from({ length: count }, (_, index) => {
    const record = 12 + index * 16
    const offset = font.readUInt32BE(record + 8)
    const length = font.readUInt32BE(record + 12)
    return { record, offset, length, entry: 44 + index * 20 }
  })
  const blocks: Buffer[] = [header]
  let position = header.length
  let rawSize = 12 + count * 16
  for (const { record, offset, length, entry } of tables.sort((a, b) => a.offset - b.offset)) {
    const raw = font.subarray(offset, offset + length)
    const zipped = deflateSync(raw, { level: 9 })
    const data = zipped.length < length ? zipped : raw
    const padding = Buffer.alloc((4 - data.length % 4) % 4)
    font.copy(header, entry, record, record + 4)
    header.writeUInt32BE(position, entry + 4)
    header.writeUInt32BE(data.length, entry + 8)
    header.writeUInt32BE(length, entry + 12)
    font.copy(header, entry + 16, record + 4, record + 8)
    blocks.push(data, padding)
    position += data.length + padding.length
    rawSize += Math.ceil(length / 4) * 4
  }
  header.writeUInt32BE(position, 8)
  header.writeUInt32BE(rawSize, 16)
  return Buffer.concat(blocks)
}
