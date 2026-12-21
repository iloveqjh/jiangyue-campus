import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// eslint-disable-next-line test/no-import-node-test
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import preview from '../scripts/serve-shops-preview.cjs'

const storeId = 'shop_campus_demo'
const otherStoreId = 'shop_nearby_demo'
const photoToken = 'shop_demo_blue'

function successful(result) {
  assert.equal(result.ok, true, result.error?.message)
  return result.data
}

test('public photo uses the focused review outside the first page and rechecks its current approval', { timeout: 15000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'jiangyue-shop-photo-'))
  const index = join(root, 'index.html')
  t.after(async () => {
    await unlink(index)
    await rmdir(root)
  })
  await writeFile(index, '<!doctype html><meta charset="utf-8">')

  let pending
  let latest
  const { server, url: origin } = await preview.startPreview(root, 0, async ({ api }) => {
    async function operate(openid, input) {
      return successful(await api({ action: 'shops', input }, openid))
    }

    const original = await operate('shop-preview-a', {
      op: 'submit',
      storeId,
      expectedRevision: 0,
      requestId: 'oldest_photo_text',
      score: 3,
      content: '最早发布的合成文字点评',
    })
    assert.equal(original.status, 'public')
    // Keep the target outside the initial page even if newer approvals tie.
    while (Date.now() <= original.publishedAt)
      await delay(1)
    for (let number = 1; number <= 31; number++) {
      const openid = `shop_photo_fixture_${number}`
      successful(await api({ action: 'activateMyCommunityAccount', input: { confirm: true } }, openid))
      latest = await operate(openid, {
        op: 'submit',
        storeId,
        expectedRevision: 0,
        requestId: `newer_photo_text_${number}`,
        score: 5,
        content: `新发布的合成文字点评 ${number}`,
      })
      assert.equal(latest.status, 'public')
      assert.ok(latest.publishedAt > original.publishedAt)
    }
    pending = await operate('shop-preview-a', {
      op: 'submit',
      storeId,
      expectedRevision: original.revision,
      requestId: 'oldest_photo_pending',
      score: 3,
      content: '最早点评补一张合成图',
      photos: [photoToken],
    })
    assert.equal(pending.status, 'pending')
    assert.equal(pending.id, original.id)
  })
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
  }))

  async function operation(actor, input) {
    const response = await fetch(`${origin}/__shops/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Origin': origin },
      body: JSON.stringify({ action: 'shops', actor, input }),
    })
    assert.equal(response.status, 200)
    return successful(await response.json())
  }

  function photo(targetStore = storeId, targetReview = pending.id, token = photoToken) {
    const query = new URLSearchParams({ storeId: targetStore, reviewId: targetReview })
    return fetch(`${origin}/__shops/photo/${encodeURIComponent(token)}?${query}`)
  }

  async function unavailable(response) {
    assert.equal(response.status, 404)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.doesNotMatch(response.headers.get('content-type') ?? '', /^image\//)
    await response.text()
  }

  const firstPage = await operation('guest', { op: 'getStore', storeId })
  assert.equal(firstPage.rating.count, 32)
  assert.equal(firstPage.reviews.length, 30)
  assert.ok(!firstPage.reviews.some(review => review.id === pending.id))
  await unavailable(await photo())

  const approved = await operation('admin', {
    op: 'reviewDecision',
    reviewId: pending.id,
    revision: pending.revision,
    decision: 'approve',
    photoId: photoToken,
    requestId: 'oldest_photo_approved',
  })
  assert.equal(approved.status, 'public')
  const focused = await operation('guest', { op: 'getStore', storeId, reviewId: approved.id })
  assert.ok(!focused.reviews.some(review => review.id === approved.id))
  assert.deepEqual(focused.focusedReview.photos, [photoToken])
  const image = await photo()
  assert.equal(image.status, 200)
  assert.equal(image.headers.get('content-type'), 'image/png')
  assert.equal(image.headers.get('cache-control'), 'no-store')
  assert.deepEqual(Buffer.from(await image.arrayBuffer()).subarray(0, 8), Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))

  await unavailable(await photo(otherStoreId))
  await unavailable(await photo(storeId, latest.id))
  await unavailable(await photo(storeId, 'review_unknown'))
  await unavailable(await photo(storeId, approved.id, 'shop_demo_amber'))
  await unavailable(await photo(storeId, approved.id, 'photo_unknown'))

  await operation('admin', {
    op: 'hideStoreReview',
    reviewId: approved.id,
    expectedRevision: approved.revision,
    reason: '合成暂时隐藏',
    requestId: 'oldest_photo_hidden',
  })
  await unavailable(await photo())
  const appeal = await operation('a', {
    op: 'appeal',
    reviewId: approved.id,
    reason: '合成申诉图片恢复',
    requestId: 'oldest_photo_appeal',
  })
  await operation('admin', {
    op: 'resolveReport',
    reportId: appeal.id,
    decision: 'restore',
    requestId: 'oldest_photo_restored',
  })
  const restoredImage = await photo()
  assert.equal(restoredImage.status, 200)
  await restoredImage.arrayBuffer()
  const restored = await operation('a', { op: 'getStore', storeId })

  const withdrawn = await operation('a', {
    op: 'withdraw',
    reviewId: approved.id,
    expectedRevision: restored.myReview.revision,
    requestId: 'oldest_photo_withdrawn',
  })
  assert.equal(withdrawn.status, 'withdrawn')
  await unavailable(await photo())
})
