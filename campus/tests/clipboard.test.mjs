/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { copyText, createCopyAction } = await import('../src/utils/clipboard.ts')
const { createMaterialCopy } = await import('../src/utils/material-copy.ts')
const { postCopyText } = await import('../src/utils/post-copy.ts')

test('clipboard preserves whitespace, newlines, emoji, digits and exact URLs', async () => {
  const text = '  合成正文 🧭\r\n +86 012345\nhttps://example.test/a%20b?x=1&y=2  '
  assert.deepEqual(await copyText(text, { write: value => assert.equal(value, text) }), { ok: true })
  assert.deepEqual(await copyText(' \n\t', { write: () => assert.fail() }), { ok: false, reason: 'empty' })
  assert.deepEqual(await copyText(text, { write: null }), { ok: false, reason: 'unavailable' })
  assert.deepEqual(await copyText(text, { write: () => {
    throw new Error('synthetic sync failure')
  } }), { ok: false, reason: 'failed' })
  assert.deepEqual(await copyText(text, { write: () => Promise.reject(new Error('synthetic denial')) }), { ok: false, reason: 'failed' })
})

test('post copy includes the full rendered body and type-specific fields', () => {
  const content = `${'合成正文\n'.repeat(100)}最后一行 🧭`
  const post = { id: 'internal-id', type: 'task', content, reward: ' 10 元 ', location: '合成地点', deadline: '  ', eventTime: 'other-field' }
  assert.equal(postCopyText(post), `${content}\n酬谢： 10 元 \n地点：合成地点`)
  assert.equal(postCopyText({ ...post, type: 'activity' }), `${content}\n地点：合成地点\n时间：other-field`)
})

test('rapid repeats during and after a platform callback write once and show one feedback', async (context) => {
  const writes = []
  const toasts = []
  let complete
  globalThis.uni = {
    setClipboardData: (options) => {
      writes.push(options.data)
      assert.equal(options.showToast, false)
      complete = options.success
    },
    showToast: ({ title }) => toasts.push(title),
  }
  context.after(() => {
    delete globalThis.uni
  })
  const copy = createCopyAction()
  const first = copy('合成内容')
  await copy('合成内容')
  complete()
  await first
  await copy('合成内容')
  assert.deepEqual(writes, ['合成内容'])
  assert.deepEqual(toasts, ['已复制'])
})

test('material copy denies withdrawal or a response from a hidden detail', async (context) => {
  let release
  let revision = 0
  let visible = true
  let material = { location: '合成地点' }
  const writes = []
  const toasts = []
  globalThis.uni = {
    setClipboardData: ({ data, success }) => {
      writes.push(data)
      success()
    },
    showToast: ({ title }) => toasts.push(title),
  }
  context.after(() => {
    delete globalThis.uni
  })
  function newCopy(refresh) {
    return createMaterialCopy(() => material, refresh, () => revision, () => visible)
  }
  await newCopy(async () => {
    revision++
    material = undefined
  })(item => item.location)
  assert.deepEqual(toasts, ['内容已变更或暂时无法确认'])
  material = { location: '合成地点' }
  const pending = newCopy(async () => {
    revision++
    await new Promise(resolve => release = resolve)
  })(item => item.location)
  await Promise.resolve()
  visible = false
  revision++
  release()
  await pending
  assert.deepEqual(writes, [])
  assert.equal(toasts.length, 1)
})

test('browser write starts on the gesture and never resolves a stale clipboard item', async (context) => {
  const writes = []
  let started = 0
  globalThis.ClipboardItem = class {
    constructor(formats) {
      this.text = formats['text/plain']
    }
  }
  globalThis.window = { navigator: { clipboard: {
    async write([item]) {
      started++
      writes.push(await (await item.text).text())
    },
  } } }
  globalThis.uni = { showToast() {} }
  context.after(() => {
    delete globalThis.ClipboardItem
    delete globalThis.window
    delete globalThis.uni
  })
  const copy = createCopyAction()
  let visible = true
  let release
  const pending = copy(() => new Promise(resolve => release = resolve), () => visible)
  assert.equal(started, 1)
  await Promise.resolve()
  visible = false
  release('合成私密文字')
  await pending
  assert.deepEqual(writes, [])
  await copy(async () => ' 合成文字\n🧭 ')
  assert.equal(started, 2)
  assert.deepEqual(writes, [' 合成文字\n🧭 '])
})
