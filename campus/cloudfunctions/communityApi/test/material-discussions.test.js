const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const test = require('node:test')
const jpeg = require('jpeg-js')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { materialDiscussionCollection } = require('../lib/material-discussions')
const { materialPlacePhotoCollection } = require('../lib/material-place-photos')
const { hash } = require('../lib/validation')
const { memoryDb } = require('../test-support/memory-db')

const photo = color => `data:image/jpeg;base64,${jpeg.encode({ data: Buffer.alloc(16 * 16 * 4, color), width: 16, height: 16 }, 75).data.toString('base64')}`
const ninePhotos = Array.from({ length: 9 }, (_, index) => photo(12 + index * 25))
const photoKey = discussionId => `discussion_${discussionId}`

async function fixture(options = {}) {
  const db = memoryDb()
  let now = Date.parse('2026-12-09T10:00:00+08:00')
  const [first, second, staff] = await Promise.all(['first', 'second', 'staff'].map(name => activateUser(db, name, now)))
  await db.set('users', staff._id, { ...staff, role: 'admin' })
  for (const [id, kind] of [['activity', 'affair'], ['service', 'service'], ['place', 'nearby']])
    await db.set('materials', id, { kind, state: 'published', content: { title: id }, createdAt: now })
  const api = createApi(db, { now: () => now, materialDiscussionsEnabled: true, moderation: { check: async () => 'pass' }, ...options })
  return {
    db,
    first,
    second,
    call: (action, input, user = first.openid) => api({ action, input }, user),
    advance(ms = 1) { now += ms },
  }
}

test('guest reads one published material discussion in newest order; active authors are the only rows exposed', async () => {
  const f = await fixture()
  const input = { materialId: 'activity', content: '到报告厅后有引导牌。', clientRequestId: 'discussion-first' }
  assert.equal((await f.call('createMaterialDiscussion', input, 'visitor')).error.code, 'ACCOUNT_REQUIRED')
  const first = await f.call('createMaterialDiscussion', input)
  assert.equal(first.ok, true)
  assert.deepEqual(await f.call('createMaterialDiscussion', input), first)
  assert.equal((await f.call('createMaterialDiscussion', { ...input, content: '更改' })).error.code, 'CONFLICT')
  f.advance()
  const recent = await f.call('createMaterialDiscussion', { ...input, content: '最新公开提醒。', clientRequestId: 'discussion-second' }, 'second')
  assert.equal(recent.ok, true)
  await f.call('createMaterialDiscussion', { ...input, materialId: 'service', clientRequestId: 'discussion-service' })

  assert.equal((await f.call('listMaterialDiscussions', input, '')).error.code, 'UNAUTHORIZED')
  const page = (await f.call('listMaterialDiscussions', { materialId: 'activity', limit: 1 }, 'visitor')).data
  assert.equal(page.hasMore, true)
  assert.deepEqual(page.items.map(row => row.id), [recent.data.id])
  assert.equal(page.items[0].authorUserId, f.second.publicUserId)
  assert.doesNotMatch(JSON.stringify(page), /authorAccountKey|openid|className/)
  const tail = (await f.call('listMaterialDiscussions', { materialId: 'activity', cursor: page.cursor }, 'visitor')).data
  assert.deepEqual(tail.items.map(row => row.id), [first.data.id])
  assert.equal((await f.call('listMaterialDiscussions', { materialId: 'place' }, 'visitor')).data.items.length, 0)
  await f.call('startOwnDataDeletion', { confirm: true }, 'second')
  const after = await f.call('listMaterialDiscussions', { materialId: 'activity' })
  assert.deepEqual(after.data.items.map(row => row.id), [first.data.id])
  let status
  for (let step = 0; step < 45; step++) {
    status = await f.call('processOwnDataDeletion', {}, 'second')
    if (status.data.status === 'absent')
      break
  }
  assert.equal(status.data.status, 'absent')
  assert.equal(await f.db.get(materialDiscussionCollection, recent.data.id), undefined)
  assert.deepEqual(await f.db.scan('comments'), [])
})

test('discussion author lookup excludes the continuation row and private profile data', async () => {
  const f = await fixture()
  const input = { materialId: 'service', content: '示例', clientRequestId: 'first' }
  assert.equal((await f.call('createMaterialDiscussion', input)).ok, true)
  f.advance()
  assert.equal((await f.call('createMaterialDiscussion', input, 'second')).ok, true)
  const { getMany } = f.db
  const profiles = []
  f.db.getMany = async (...args) => {
    const rows = await getMany(...args)
    if (args[0] === 'users')
      profiles.push(...rows)
    return rows
  }
  const response = await f.call('listMaterialDiscussions', { materialId: 'service', limit: 1 }, 'visitor')
  assert.equal(response.data.items[0].authorName, f.second.displayName)
  assert.deepEqual(profiles, [{ _id: f.second._id, publicUserId: f.second.publicUserId, displayName: f.second.displayName }])
})

test('a discussion removed during author lookup stays absent and its cursor still reaches the next row', async () => {
  const f = await fixture()
  const materialId = 'service'
  const input = { materialId, content: '待删除的合成评价', clientRequestId: 'removed' }
  const first = await f.call('createMaterialDiscussion', { ...input, content: '保留的合成评价' }, 'second')
  f.advance()
  const recent = await f.call('createMaterialDiscussion', input)
  const { getMany } = f.db
  f.db.getMany = async (...args) => {
    const rows = await getMany(...args)
    if (args[0] === 'users') {
      f.db.getMany = getMany
      assert.equal((await f.call('removeMaterialDiscussion', { materialId, discussionId: recent.data.id })).ok, true)
    }
    return rows
  }
  const result = await f.call('listMaterialDiscussions', { materialId, limit: 1 }, 'visitor')
  assert.deepEqual(result.data.items, [])
  assert.ok(result.data.hasMore && result.data.cursor)
  const tail = await f.call('listMaterialDiscussions', { materialId, cursor: result.data.cursor }, 'visitor')
  assert.deepEqual(tail.data.items.map(row => row.id), [first.data.id])
})

test('failed discussion confirmation is not an empty success and the original page can be retried', async (t) => {
  const f = await fixture()
  const input = { materialId: 'service' }
  const added = await f.call('createMaterialDiscussion', { ...input, content: '合成评价', clientRequestId: 'retry' })
  const { getMany } = f.db
  f.db.getMany = async (...args) => {
    if (args[0] === materialDiscussionCollection)
      throw new Error('synthetic confirmation failure')
    return getMany(...args)
  }
  t.mock.method(console, 'error', () => {})
  const failed = await f.call('listMaterialDiscussions', input, 'visitor')
  assert.equal(failed.error.code, 'INTERNAL_ERROR')
  assert.equal('data' in failed, false)
  f.db.getMany = getMany
  const retry = await f.call('listMaterialDiscussions', input, 'visitor')
  assert.deepEqual(retry.data.items.map(row => row.id), [added.data.id])
})

test('closed gates, withdrawn or expired materials and text moderation fail without public writes', async () => {
  const closed = await fixture({ materialDiscussionsEnabled: false })
  assert.equal((await closed.call('listMaterialDiscussions', { materialId: 'activity' })).error.code, 'FORBIDDEN')
  const f = await fixture({ moderation: { check: async () => 'risky' } })
  await f.db.set('materials', 'closed', { kind: 'affair', state: 'withdrawn' })
  await f.db.set('materials', 'expired', { kind: 'service', state: 'published', effectiveThrough: '2026-12-08' })
  await f.db.set('materials', 'future', { kind: 'nearby', state: 'published', effectiveFrom: '2026-12-10' })
  for (const materialId of ['closed', 'expired', 'future']) {
    assert.equal((await f.call('listMaterialDiscussions', { materialId })).error.code, 'NOT_FOUND')
    assert.equal((await f.call('createMaterialDiscussion', { materialId, content: '测试文字', clientRequestId: 'closed' })).error.code, 'NOT_FOUND')
  }
  const result = await f.call('createMaterialDiscussion', { materialId: 'place', content: '待审核测试文字', clientRequestId: 'risky' })
  assert.equal(result.error.code, 'CONTENT_REJECTED')
  assert.deepEqual(await f.db.scan(materialDiscussionCollection), [])
  assert.deepEqual(await f.db.scan('requests'), [])
})

test('linked shops keep their existing review entry and only owners or administrators can remove ordinary comments', async () => {
  const f = await fixture({ shops: { preview: true, seedStores: [{ id: 'shop-demo', materialRefs: [{ kind: 'nearby', materialId: 'place' }] }] } })
  assert.equal((await f.call('listMaterialDiscussions', { materialId: 'place' })).error.code, 'CONFLICT')
  const input = { materialId: 'service', content: '在教学楼西侧。', clientRequestId: 'comment-service' }
  assert.equal((await f.call('createMaterialDiscussion', { ...input, materialId: 'place' })).error.code, 'CONFLICT')
  const saved = await f.call('createMaterialDiscussion', input)
  assert.equal(saved.ok, true)
  const removal = { materialId: 'service', discussionId: saved.data.id }
  assert.equal((await f.call('removeMaterialDiscussion', removal, 'second')).error.code, 'FORBIDDEN')
  assert.equal((await f.call('removeMaterialDiscussion', { ...removal, materialId: 'activity' }, 'staff')).error.code, 'NOT_FOUND')
  assert.equal((await f.call('removeMaterialDiscussion', removal, 'staff')).data.removed, true)
  assert.equal((await f.call('removeMaterialDiscussion', removal, 'staff')).data.removed, true)

  const own = await f.call('createMaterialDiscussion', { ...input, clientRequestId: 'owner-after-withdraw' })
  assert.equal(own.ok, true)
  await f.db.set('materials', 'service', { kind: 'service', state: 'withdrawn' })
  const withdrawn = { ...removal, discussionId: own.data.id }
  assert.equal((await f.call('removeMaterialDiscussion', withdrawn, 'staff')).error.code, 'NOT_FOUND')
  assert.equal((await f.call('removeMaterialDiscussion', withdrawn)).data.removed, true)
})

test('place reviews are opt-in, accept a text or star evaluation, and retain the old text digest', async () => {
  const closed = await fixture()
  const input = { materialId: 'service', clientRequestId: 'old-review-text', content: '楼下就能办理。' }
  const old = await closed.call('createMaterialDiscussion', input)
  assert.equal(old.ok, true)
  const receiptKey = `req_${hash(closed.first.publicUserId, 'material-discussion-create', input.clientRequestId)}`
  assert.equal((await closed.db.get('requests', receiptKey)).digest, hash(input.materialId, input.content))
  assert.deepEqual(await closed.call('createMaterialDiscussion', { ...input, photos: [] }), old)
  assert.equal((await closed.call('createMaterialDiscussion', { ...input, rating: 4 })).error.code, 'FORBIDDEN')
  assert.equal((await closed.call('getMaterialDiscussionPhotos', { materialId: 'service', discussionId: old.data.id })).error.code, 'FORBIDDEN')

  const f = await fixture({ materialDiscussionReviewsEnabled: true, moderation: { check: async () => 'risky' } })
  for (const rating of [0, 6, 2.5, '5', null]) {
    assert.equal((await f.call('createMaterialDiscussion', { ...input, rating })).error.code, 'INVALID_INPUT')
  }
  assert.equal((await f.call('createMaterialDiscussion', { ...input, materialId: 'activity', rating: 4 })).error.code, 'INVALID_INPUT')
  assert.equal((await f.call('createMaterialDiscussion', { ...input, materialId: 'activity', photos: [ninePhotos[0]] })).error.code, 'INVALID_INPUT')
  assert.equal((await f.call('createMaterialDiscussion', { ...input, content: '', photos: [ninePhotos[0]] })).error.code, 'INVALID_INPUT')
  assert.equal((await f.call('createMaterialDiscussion', { ...input, photos: [...ninePhotos, ninePhotos[0]] })).error.code, 'INVALID_INPUT')
  assert.equal((await f.call('createMaterialDiscussion', { ...input, rating: 4, photos: [ninePhotos[0]] })).error.code, 'CONTENT_REJECTED')
  assert.deepEqual(await f.db.scan(materialPlacePhotoCollection), [])
  const stars = await f.call('createMaterialDiscussion', { ...input, content: undefined, rating: 4 })
  assert.equal(stars.ok, true, JSON.stringify(stars))
  const listed = await f.call('listMaterialDiscussions', { materialId: 'service' }, 'visitor')
  assert.equal(listed.data.items[0].rating, 4)
  assert.equal(listed.data.items[0].content, '')
  assert.equal(listed.data.items[0].photoCount, undefined)
  assert.deepEqual((await f.call('getMaterialDiscussionPhotos', { materialId: 'service', discussionId: stars.data.id }, 'visitor')).data, { photos: [] })
  assert.deepEqual((await f.call('getMaterialDiscussionPhotos', { materialId: 'service', discussionId: stars.data.id, preview: true }, 'visitor')).data, { photos: [] })
})

for (const materialId of ['place', 'service']) {
  test(`${materialId} stores nine ordered comment photos separately and removes them with the comment`, async () => {
    const f = await fixture({ materialDiscussionReviewsEnabled: true })
    const input = { materialId, rating: 5, content: '本次体验不错。', photos: ninePhotos, clientRequestId: 'place-review-nine' }
    const review = await f.call('createMaterialDiscussion', input)
    assert.equal(review.ok, true, JSON.stringify(review))
    const selector = { materialId, discussionId: review.data.id }
    const post = await f.db.get(materialDiscussionCollection, review.data.id)
    assert.deepEqual([post.rating, post.photoCount], [5, 9])
    assert.equal(post.photos, undefined)
    assert.deepEqual(await f.call('createMaterialDiscussion', input), review)
    assert.equal((await f.call('createMaterialDiscussion', { ...input, photos: [...ninePhotos].reverse() })).error.code, 'CONFLICT')
    assert.equal((await f.call('createMaterialDiscussion', { ...input, rating: 4 })).error.code, 'CONFLICT')
    assert.equal((await f.db.scan(materialPlacePhotoCollection)).length, 1)
    const listed = await f.call('listMaterialDiscussions', { materialId }, 'visitor')
    assert.deepEqual([listed.data.items[0].rating, listed.data.items[0].photoCount], [5, 9])
    assert.doesNotMatch(JSON.stringify(listed), /image\/jpeg|authorAccountKey/)
    assert.deepEqual((await f.call('getMaterialDiscussionPhotos', selector, 'visitor')).data, { photos: ninePhotos })
    assert.deepEqual((await f.call('getMaterialDiscussionPhotos', { ...selector, preview: false }, 'visitor')).data, { photos: ninePhotos })
    assert.deepEqual((await f.call('getMaterialDiscussionPhotos', { ...selector, preview: true }, 'visitor')).data, { photos: ninePhotos.slice(0, 2) })
    for (const preview of ['true', 1, null])
      assert.equal((await f.call('getMaterialDiscussionPhotos', { ...selector, preview }, 'visitor')).error.code, 'INVALID_INPUT')
    assert.equal((await f.call('getMaterialDiscussionPhotos', selector, '')).error.code, 'UNAUTHORIZED')
    assert.equal((await f.call('getMaterialDiscussionPhotos', { ...selector, preview: true }, '')).error.code, 'UNAUTHORIZED')
    assert.equal((await f.call('getMaterialDiscussionPhotos', { ...selector, materialId: materialId === 'place' ? 'service' : 'place' }, 'visitor')).error.code, 'NOT_FOUND')
    assert.equal((await f.call('getMaterialDiscussionPhotos', { ...selector, materialId: materialId === 'place' ? 'service' : 'place', preview: true }, 'visitor')).error.code, 'NOT_FOUND')
    assert.equal((await f.call('removeMaterialDiscussion', selector, 'second')).error.code, 'FORBIDDEN')
    assert.ok(await f.db.get(materialPlacePhotoCollection, photoKey(review.data.id)))
    assert.deepEqual((await f.call('removeMaterialDiscussion', selector, 'staff')).data, { removed: true })
    assert.equal((await f.call('getMaterialDiscussionPhotos', selector, 'visitor')).error.code, 'NOT_FOUND')
    assert.equal((await f.call('getMaterialDiscussionPhotos', { ...selector, preview: true }, 'visitor')).error.code, 'NOT_FOUND')
    assert.equal(await f.db.get(materialPlacePhotoCollection, photoKey(review.data.id)), undefined)
  })

  test(`${materialId} stages a complete nine-photo review privately and replays after publication`, async () => {
    const f = await fixture({ materialDiscussionReviewsEnabled: true })
    const request = { materialId, clientRequestId: 'staged-review' }
    const stage = (index, data = ninePhotos[index], user) => f.call('stageMaterialDiscussionPhoto', { ...request, index, photo: data }, user)
    assert.equal((await stage(0, ninePhotos[0], 'visitor')).error.code, 'ACCOUNT_REQUIRED')
    assert.equal((await stage(1)).error.code, 'CONFLICT')
    const receipts = []
    for (let index = 0; index < ninePhotos.length; index++) {
      const receipt = await stage(index)
      assert.equal(receipt.ok, true, JSON.stringify(receipt))
      assert.match(receipt.data.digest, /^[a-f\d]{64}$/)
      assert.deepEqual(await stage(index), receipt)
      receipts.push(receipt)
    }
    assert.equal((await stage(9, ninePhotos[0])).error.code, 'INVALID_INPUT')
    assert.equal((await stage(0, ninePhotos[1])).error.code, 'CONFLICT')
    const input = { ...request, rating: 5, content: '到访评价。', stagedPhotoDigests: receipts.map(receipt => receipt.data.digest) }
    const privateRows = await f.db.scan('requests')
    assert.equal(privateRows.length, 1)
    assert.equal(privateRows[0].ownerUserId, f.first.publicUserId)
    assert.deepEqual(await f.db.scan(materialPlacePhotoCollection), [])
    assert.deepEqual((await f.call('listMaterialDiscussions', { materialId }, 'visitor')).data.items, [])
    assert.equal((await f.call('createMaterialDiscussion', input, 'second')).error.code, 'CONFLICT')
    assert.equal((await f.call('createMaterialDiscussion', { ...input, photos: [] })).error.code, 'INVALID_INPUT')
    assert.equal((await f.call('createMaterialDiscussion', { ...input, stagedPhotoDigests: input.stagedPhotoDigests.slice(0, 8) })).error.code, 'CONFLICT')

    const published = await f.call('createMaterialDiscussion', input)
    assert.equal(published.ok, true, JSON.stringify(published))
    assert.equal(await f.db.get('requests', privateRows[0]._id), undefined)
    assert.deepEqual(await stage(8), receipts[8])
    assert.equal((await stage(8, ninePhotos[0])).error.code, 'CONFLICT')
    assert.deepEqual(await f.call('createMaterialDiscussion', input), published)
    assert.deepEqual(await f.call('createMaterialDiscussion', { ...request, rating: input.rating, content: input.content, photos: ninePhotos }), published)
    assert.equal((await f.call('createMaterialDiscussion', { ...input, stagedPhotoDigests: [...input.stagedPhotoDigests].reverse() })).error.code, 'CONFLICT')
    const selector = { materialId, discussionId: published.data.id }
    assert.deepEqual((await f.call('getMaterialDiscussionPhotos', { ...selector, preview: true }, 'visitor')).data, { photos: ninePhotos.slice(0, 2) })
    assert.deepEqual((await f.call('getMaterialDiscussionPhotos', selector, 'visitor')).data, { photos: ninePhotos })
    assert.equal((await f.db.scan(materialDiscussionCollection)).length, 1)
  })
}

test('a replaced or expired private review draft cannot publish or receive late bytes and is deleted with its account', async () => {
  const f = await fixture({ materialDiscussionReviewsEnabled: true })
  const first = { materialId: 'service', clientRequestId: 'staged-review-first' }
  const next = { materialId: 'place', clientRequestId: 'staged-review-next' }
  const stage = (request, index = 0) => f.call('stageMaterialDiscussionPhoto', { ...request, index, photo: ninePhotos[index] })
  const done = await stage(first)
  assert.equal(done.ok, true)
  assert.equal((await stage({ ...first, materialId: next.materialId })).error.code, 'CONFLICT')
  const nextDone = await stage(next)
  assert.equal(nextDone.ok, true)
  assert.equal((await stage(first)).error.code, 'CONFLICT')
  assert.equal((await stage(first, 1)).error.code, 'CONFLICT')
  assert.equal((await f.call('createMaterialDiscussion', { ...first, rating: 4, stagedPhotoDigests: [done.data.digest] })).error.code, 'CONFLICT')
  f.advance(30 * 60 * 1000)
  assert.equal((await f.call('createMaterialDiscussion', { ...next, rating: 4, stagedPhotoDigests: [nextDone.data.digest] })).error.code, 'CONFLICT')
  assert.equal((await stage(next, 1)).error.code, 'CONFLICT')
  assert.deepEqual(await stage(next), nextDone)
  assert.equal((await f.db.scan('requests')).length, 1)
  assert.equal((await f.call('startOwnDataDeletion', { confirm: true })).data.status, 'deleting')
  assert.equal((await stage(next)).error.code, 'ACCOUNT_DELETING')
  let status
  for (let step = 0; step < 45; step++) {
    status = await f.call('processOwnDataDeletion', {})
    if (status.data.status === 'absent')
      break
  }
  assert.equal(status.data.status, 'absent')
  assert.deepEqual(await f.db.scan('requests'), [])
  assert.deepEqual(await f.db.scan(materialDiscussionCollection), [])
  assert.deepEqual(await f.db.scan(materialPlacePhotoCollection), [])
})

test('staged review checks current place and flags and preserves its photos on final write rollback', async () => {
  const f = await fixture({ materialDiscussionReviewsEnabled: true })
  const request = { materialId: 'service', clientRequestId: 'staged-review-rollback' }
  const payload = { ...request, index: 0, photo: ninePhotos[0] }
  const attempt = await f.call('stageMaterialDiscussionPhoto', payload)
  assert.equal(attempt.ok, true)
  const input = { ...request, rating: 4, stagedPhotoDigests: [attempt.data.digest] }
  const closed = await fixture()
  assert.equal((await closed.call('stageMaterialDiscussionPhoto', payload)).error.code, 'FORBIDDEN')
  assert.equal((await f.call('stageMaterialDiscussionPhoto', { ...payload, materialId: 'activity' })).error.code, 'INVALID_INPUT')
  const write = f.db.set.bind(f.db)
  f.db.set = async (collection, ...args) => {
    if (collection === materialDiscussionCollection)
      throw new Error('simulated staged publication failure')
    return write(collection, ...args)
  }
  assert.equal((await f.call('createMaterialDiscussion', input)).error.code, 'INTERNAL_ERROR')
  assert.deepEqual(await f.db.scan(materialPlacePhotoCollection), [])
  assert.equal((await f.db.scan('requests')).length, 1)
  f.db.set = write
  const place = await f.db.get('materials', request.materialId)
  await f.db.set('materials', request.materialId, { ...place, state: 'withdrawn' })
  assert.equal((await f.call('stageMaterialDiscussionPhoto', payload)).error.code, 'NOT_FOUND')
  assert.equal((await f.call('createMaterialDiscussion', input)).error.code, 'NOT_FOUND')
  await f.db.set('materials', request.materialId, place)
  assert.equal((await f.call('createMaterialDiscussion', input)).ok, true)
  const [receipt] = await f.db.scan('requests')
  assert.equal(receipt.kind, 'material-discussion-create')
})

test('photo read rechecks author status after byte lookup and account deletion removes the photo row', async () => {
  const f = await fixture({ materialDiscussionReviewsEnabled: true })
  const added = await f.call('createMaterialDiscussion', { materialId: 'place', rating: 4, photos: [ninePhotos[0]], clientRequestId: 'place-photo-deletion' })
  assert.equal(added.ok, true, JSON.stringify(added))
  const selector = { materialId: 'place', discussionId: added.data.id }
  assert.deepEqual((await f.call('getMaterialDiscussionPhotos', { ...selector, preview: true }, 'visitor')).data, { photos: [ninePhotos[0]] })
  const read = f.db.get.bind(f.db)
  f.db.get = async (collection, key) => {
    const row = await read(collection, key)
    if (collection === materialPlacePhotoCollection && key === photoKey(added.data.id)) {
      f.db.get = read
      await f.call('startOwnDataDeletion', { confirm: true })
    }
    return row
  }
  assert.equal((await f.call('getMaterialDiscussionPhotos', { ...selector, preview: true }, 'visitor')).error.code, 'NOT_FOUND')
  assert.ok(await f.db.get(materialPlacePhotoCollection, photoKey(added.data.id)))
  let result
  for (let i = 0; i < 45; i++) {
    result = await f.call('processOwnDataDeletion', {})
    if (result.data.status === 'absent')
      break
  }
  assert.equal(result.data.status, 'absent')
  assert.equal(await f.db.get(materialDiscussionCollection, added.data.id), undefined)
  assert.equal(await f.db.get(materialPlacePhotoCollection, photoKey(added.data.id)), undefined)
})

test('linked or hidden materials never return photo bytes and a failed comment write leaves no photo row', async () => {
  const f = await fixture({
    materialDiscussionReviewsEnabled: true,
    shops: { preview: true, seedStores: [{ id: 'shop-demo', materialRefs: [{ kind: 'nearby', materialId: 'place' }] }] },
  })
  const input = { materialId: 'service', rating: 3, photos: [ninePhotos[0]], clientRequestId: 'place-photo-rollback' }
  assert.equal((await f.call('createMaterialDiscussion', { ...input, materialId: 'place' })).error.code, 'CONFLICT')
  const write = f.db.set.bind(f.db)
  f.db.set = async (collection, ...args) => {
    if (collection === materialDiscussionCollection)
      throw new Error('simulated discussion write failure')
    return write(collection, ...args)
  }
  assert.equal((await f.call('createMaterialDiscussion', input)).error.code, 'INTERNAL_ERROR')
  assert.deepEqual(await f.db.scan(materialPlacePhotoCollection), [])
  f.db.set = write
  const added = await f.call('createMaterialDiscussion', input)
  assert.equal(added.ok, true, JSON.stringify(added))
  const selector = { materialId: 'service', discussionId: added.data.id }
  assert.equal((await f.call('getMaterialDiscussionPhotos', { ...selector, materialId: 'place' }, 'visitor')).error.code, 'CONFLICT')
  assert.equal((await f.call('getMaterialDiscussionPhotos', { ...selector, materialId: 'place', preview: true }, 'visitor')).error.code, 'CONFLICT')
  await f.db.set('materials', 'service', { kind: 'service', state: 'withdrawn' })
  assert.equal((await f.call('getMaterialDiscussionPhotos', selector, 'visitor')).error.code, 'NOT_FOUND')
  assert.equal((await f.call('getMaterialDiscussionPhotos', { ...selector, preview: true }, 'visitor')).error.code, 'NOT_FOUND')
  assert.deepEqual((await f.call('removeMaterialDiscussion', selector)).data, { removed: true })
  assert.deepEqual(await f.db.scan(materialPlacePhotoCollection), [])
})
