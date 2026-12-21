const constants = [0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5, 0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174, 0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA, 0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967, 0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85, 0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070, 0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3, 0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2]
const rotate = (x: number, n: number) => (x >>> n) | (x << (32 - n))

// Small standard SHA-256 implementation for mini-programs without WebCrypto.
// Cross-checked against Node's SHA-256 in the transport regression suite.
export function sha256Bytes(bytes: Uint8Array) {
  const remainder = bytes.length % 64
  const completeBytes = bytes.length - remainder
  const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // Process complete blocks in place. Only the final one or two blocks need padding.
  const tail = new Uint8Array(remainder < 56 ? 64 : 128)
  tail.set(bytes.subarray(completeBytes))
  tail[remainder] = 128
  const ending = new DataView(tail.buffer)
  ending.setUint32(tail.length - 8, Math.floor(bytes.length / 0x20000000))
  ending.setUint32(tail.length - 4, (bytes.length * 8) >>> 0)
  const hash = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19]
  const words = new Uint32Array(64)
  for (let offset = 0; offset < completeBytes + tail.length; offset += 64) {
    const view = offset < completeBytes ? source : ending
    const start = offset < completeBytes ? offset : offset - completeBytes
    for (let index = 0; index < 16; index++) words[index] = view.getUint32(start + index * 4)
    for (let index = 16; index < 64; index++) {
      const a = words[index - 15]
      const b = words[index - 2]
      words[index] = ((rotate(a, 7) ^ rotate(a, 18) ^ (a >>> 3)) + words[index - 16] + words[index - 7] + (rotate(b, 17) ^ rotate(b, 19) ^ (b >>> 10))) >>> 0
    }
    let a = hash[0]
    let b = hash[1]
    let c = hash[2]
    let d = hash[3]
    let e = hash[4]
    let f = hash[5]
    let g = hash[6]
    let h = hash[7]
    for (let index = 0; index < 64; index++) {
      const first = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + constants[index] + words[index]) >>> 0
      const second = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      h = g
      g = f
      f = e
      e = (d + first) >>> 0
      d = c
      c = b
      b = a
      a = (first + second) >>> 0
    }
    hash[0] = (hash[0] + a) >>> 0
    hash[1] = (hash[1] + b) >>> 0
    hash[2] = (hash[2] + c) >>> 0
    hash[3] = (hash[3] + d) >>> 0
    hash[4] = (hash[4] + e) >>> 0
    hash[5] = (hash[5] + f) >>> 0
    hash[6] = (hash[6] + g) >>> 0
    hash[7] = (hash[7] + h) >>> 0
  }
  return hash.map(value => value.toString(16).padStart(8, '0')).join('')
}
