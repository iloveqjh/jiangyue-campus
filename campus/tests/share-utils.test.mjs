import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { SHARE_TITLE_LIMIT, shareQuery, shareTitleFrom } = await import('../src/utils/share.ts')

test('share titles collapse line breaks so chat cards stay one line', () => {
  assert.equal(shareTitleFrom('  三教 302 的空调坏了\n今晚有人一起报修吗 ', '江粤校园 · 同学分享'), '三教 302 的空调坏了 今晚有人一起报修吗')
})

test('share titles fall back when the page has no confirmed content yet', () => {
  assert.equal(shareTitleFrom(undefined, '江粤校园 · 同学分享'), '江粤校园 · 同学分享')
  assert.equal(shareTitleFrom('   ', '校园服务'), '校园服务')
})

test('share titles keep the limit and never exceed it', () => {
  const long = '一'.repeat(80)
  const title = shareTitleFrom(long, '江粤校园')
  assert.equal(title.length, SHARE_TITLE_LIMIT + 1)
  assert.ok(title.endsWith('…'))
  assert.equal(shareTitleFrom('一'.repeat(SHARE_TITLE_LIMIT), '江粤校园').length, SHARE_TITLE_LIMIT)
})

test('timeline query keeps the id and encodes it exactly once', () => {
  assert.equal(shareQuery({ id: 'post-1' }), 'id=post-1')
  assert.equal(shareQuery({ id: 'a b&c' }), 'id=a%20b%26c')
})

test('timeline query drops empty ids instead of sharing an unusable link', () => {
  assert.equal(shareQuery({ id: '' }), '')
  assert.equal(shareQuery({ id: undefined }), '')
})
