import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
// eslint-disable-next-line test/no-import-node-test -- test:app runs these fixtures with Node.
import test from 'node:test'
import { inflateSync } from 'node:zlib'
import { packIconFont } from '../scripts/weixin-icon-font.ts'

test('微信内嵌的 Wot 字体保留原字体全部表、内容、校验值及对齐', () => {
  const source = readFileSync(new URL('../node_modules/@wot-ui/ui/components/wd-icon/iconfont.ttf', import.meta.url))
  const packed = packIconFont(source)
  assert.equal(packed.toString('ascii', 0, 4), 'wOFF')
  assert.equal(packed.readUInt32BE(4), source.readUInt32BE(0))
  assert.equal(packed.readUInt32BE(8), packed.length)
  assert.equal(packed.readUInt16BE(12), source.readUInt16BE(4))
  assert.equal(packed.readUInt32BE(16), source.length)
  assert.ok(packed.length < source.length)
  for (let i = 0; i < source.readUInt16BE(4); i++) {
    const entry = 44 + i * 20
    const record = 12 + i * 16
    const start = packed.readUInt32BE(entry + 4)
    const size = packed.readUInt32BE(entry + 8)
    const length = source.readUInt32BE(record + 12)
    const offset = source.readUInt32BE(record + 8)
    assert.equal(start % 4, 0)
    assert.equal(packed.readUInt32BE(entry), source.readUInt32BE(record))
    assert.equal(packed.readUInt32BE(entry + 16), source.readUInt32BE(record + 4))
    assert.equal(packed.readUInt32BE(entry + 12), length)
    const data = packed.subarray(start, start + size)
    assert.deepEqual(size < length ? inflateSync(data) : data, source.subarray(offset, offset + length))
  }
})
