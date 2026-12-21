import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import './app-loader.mjs'

export async function localPhotoFixture(t) {
  const [{ localPhotoSession }, { createLocalCommunityRepository }] = await Promise.all([
    import('../../src/repositories/community/local-media.ts'),
    import('../../src/repositories/community/local.ts'),
  ])
  const root = fs.mkdtempSync(join(tmpdir(), 'jy-wall-photo-test-'))
  const records = new Map()
  const originals = { wx: globalThis.wx, uni: globalThis.uni }
  t.after(() => {
    Object.assign(globalThis, originals)
    fs.rmSync(root, { recursive: true, force: true })
  })
  const fileSystem = {
    accessSync: fs.accessSync,
    copyFileSync: fs.copyFileSync,
    mkdirSync: path => fs.mkdirSync(path, { recursive: true }),
    readFileSync: (path, _encoding, offset, length) => Uint8Array.from(fs.readFileSync(path).subarray(offset, offset + length)).buffer,
    readdirSync: fs.readdirSync,
    statSync: path => fs.statSync(path),
    unlinkSync: fs.unlinkSync,
  }
  globalThis.uni = {
    getStorageSync: key => structuredClone(records.get(key) ?? ''),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
    removeStorageSync: key => records.delete(key),
    getStorageInfoSync: () => ({ keys: [...records.keys()] }),
  }
  globalThis.wx = { env: { USER_DATA_PATH: root }, getFileSystemManager: () => fileSystem }
  const temp = join(root, 'synthetic-compressed-copy.jpg')
  const jpeg = Uint8Array.from([255, 216, 255, 0, 1, 2, 3, 4])
  fs.writeFileSync(temp, jpeg)
  const input = { path: temp, mime: 'image/jpeg', bytes: jpeg.length, compressedCopy: true }
  const session = localPhotoSession('me')
  const save = () => session.save(input, 160, 120)
  const body = { type: 'dynamic', content: '合成本机图片测试' }
  const repo = createLocalCommunityRepository(undefined, { lifecycle: true, trashRetentionMs: 60000 })
  return { root, records, fileSystem, temp, input, save, session, repo, body }
}
