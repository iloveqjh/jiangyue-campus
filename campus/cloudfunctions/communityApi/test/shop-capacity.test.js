const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createApi } = require('../lib/api')
const { userKey } = require('../lib/auth')
const { readShopConfig } = require('../lib/shops')
const { memoryDb } = require('../test-support/memory-db')

const students = Array.from({ length: 34 }, (_, index) => `capacity_student_${index + 1}`)
const administrator = 'capacity_administrator'
const guest = 'capacity_guest'
const publicationTime = 1_801_200_000_000

function writerConfig(members) {
  return readShopConfig({
    SHOPS_ENABLED: '1',
    SHOPS_WRITE_ENABLED: '1',
    SHOPS_WRITER_ACCOUNT_KEYS: members.map(userKey).join(','),
  })
}

function successful(result) {
  assert.equal(result.ok, true, result.error?.message)
  return result.data
}

function ratingFor(scores) {
  const count = scores.size
  return { count, ...(count >= 3 && { average: Number(([...scores.values()].reduce((sum, score) => sum + score, 0) / count).toFixed(1)) }) }
}

async function fixture() {
  const db = memoryDb()
  const moderation = new Map()
  let now = publicationTime
  let lastRequest = 0
  let api

  function connect(members) {
    api = createApi(db, {
      now: () => now,
      moderation: { check: async ({ content }) => moderation.get(content) ?? 'pass' },
      shops: writerConfig(members),
    })
  }

  function actions(action, input, actor = guest) {
    return api({ action, input }, actor)
  }

  function call(op, input, actor) {
    return actions('shops', { op, requestId: `capacity_request_${++lastRequest}`, ...input }, actor)
  }

  function submit(storeId, actor, score, extra = {}) {
    return call('submit', { storeId, score, expectedRevision: 0, content: '合成门店体验', ...extra }, actor)
  }

  async function newBranch(location) {
    const materialId = `capacity_material_${location}`
    await db.set('materials', materialId, { kind: 'service', state: 'published', content: { name: '合成同名门店', category: 'dining', location } })
    return successful(await call('saveStore', {
      scope: 'campus',
      campus: '合成校区',
      category: '餐饮',
      materialRefs: [{ kind: 'service', materialId }],
      state: 'published',
      expectedRevision: 0,
      verifiedShop: true,
    }, administrator)).id
  }

  connect(students.slice(0, 30))
  for (const actor of [administrator, ...students])
    successful(await actions('activateMyCommunityAccount', { confirm: true }, actor))
  const admin = await db.get('users', userKey(administrator))
  await db.set('users', admin._id, { ...admin, role: 'admin' })
  const east = await newBranch('east')
  const west = await newBranch('west')

  async function detail(storeId, input = {}, actor = guest) {
    return successful(await call('getStore', { storeId, ...input }, actor))
  }

  return { db, moderation, connect, actions, call, detail, submit, east, west, advanceTime: (by = 1) => now += by }
}

async function fillEast(f) {
  const scores = new Map()
  const registered = new Map()
  for (const [index, actor] of students.slice(0, 30).entries()) {
    const score = index % 5 + 1
    const row = successful(await f.submit(f.east, actor, score))
    assert.equal(row.status, 'public')
    scores.set(row.id, score)
    registered.set(actor, row)
  }
  return { scores, registered }
}

async function fetchEveryPage(f, storeId, expected, limit) {
  const rows = []
  let cursor
  do {
    const result = await f.detail(storeId, { limit, cursor })
    assert.deepEqual(result.rating, ratingFor(expected), '每一页都返回整店汇总')
    assert.ok(result.reviews.length <= limit)
    rows.push(...result.reviews)
    assert.ok(rows.length <= expected.size, '分页不能重复评价')
    const next = result.reviewPage.cursor
    if (result.reviewPage.hasMore)
      assert.ok(result.reviews.length && typeof next === 'string' && next !== cursor)
    cursor = result.reviewPage.hasMore ? next : undefined
  } while (cursor)
  assert.equal(new Set(rows.map(row => row.id)).size, expected.size)
  assert.deepEqual(new Map(rows.map(row => [row.id, row.score])), expected)
  return rows
}

test('rotating two valid lists of 30 keeps prior public scores and stable cursor order across 34 authors', async () => {
  const f = await fixture()
  const { scores, registered } = await fillEast(f)
  const startingPoint = await f.detail(f.east, { limit: 7 })
  assert.deepEqual(startingPoint.rating, { count: 30, average: 3 })
  assert.equal(startingPoint.reviews.length, 7)
  assert.equal((await f.submit(f.east, students[30], 5)).error.code, 'FORBIDDEN')
  assert.equal(writerConfig(students.slice(0, 31)).writerAccountKeys.length, 0)
  f.connect(students.slice(4))
  assert.equal((await f.detail(f.east, { limit: 7 }, students[0])).canWrite, false)
  assert.equal((await f.detail(f.east, { limit: 7 }, students[0])).myReview.id, registered.get(students[0]).id)

  for (const [index, actor] of students.slice(30).entries()) {
    const row = successful(await f.submit(f.east, actor, 5))
    assert.equal(row.status, 'public')
    scores.set(row.id, 5)
    assert.deepEqual((await f.detail(f.east, { limit: 7 })).rating, ratingFor(scores), `轮换后可读 ${31 + index} 人`)
  }

  const rows = await fetchEveryPage(f, f.east, scores, 7)
  assert.ok(rows.every(row => row.publishedAt === publicationTime))
  assert.deepEqual(rows.map(row => row.id), [...scores.keys()].sort().reverse())
  const anotherRead = await fetchEveryPage(f, f.east, scores, 11)
  assert.deepEqual(anotherRead.map(row => row.id), rows.map(row => row.id))
  const defaultPage = await f.detail(f.east)
  assert.equal(defaultPage.reviews.length, 30)
  assert.equal(defaultPage.reviewPage.hasMore, true)
  const selected = rows.at(-1)
  const focused = await f.detail(f.east, { limit: 2, reviewId: selected.id })
  assert.ok(!focused.reviews.some(row => row.id === selected.id))
  assert.equal(focused.focusedReview.id, selected.id)
  assert.ok(rows.every(row => Number.isSafeInteger(row.publicRevision) && row.publicRevision > 0))
  assert.equal(focused.focusedReview.publicRevision, selected.publicRevision)
  for (const field of ['openid', 'authorAccountKey', 'authorUserId', 'latestRevision', 'hiddenRevision', 'threadEpoch']) {
    assert.ok(rows.every(row => !Object.hasOwn(row, field)), `公共评价省去 ${field}`)
    assert.ok(!Object.hasOwn(focused.focusedReview, field))
  }
})

test('lifecycle changes recalculate only the relevant branch across 30 and 31 public scores', async () => {
  const f = await fixture()
  const { scores, registered } = await fillEast(f)
  const westReviews = [successful(await f.submit(f.west, students[0], 5)), successful(await f.submit(f.west, students[29], 1))]
  assert.deepEqual((await f.detail(f.west)).rating, { count: 2 })
  assert.equal((await f.detail(f.east, { reviewId: westReviews[0].id })).focusedReview, undefined)

  f.connect(students.slice(1, 31))
  f.advanceTime()
  const extra = successful(await f.submit(f.east, students[30], 5))
  scores.set(extra.id, 5)
  const original = registered.get(students[29])
  const edited = successful(await f.submit(f.east, students[29], 1, { expectedRevision: original.revision }))
  assert.equal(edited.id, original.id)
  assert.equal(edited.publishedAt, original.publishedAt)
  scores.set(edited.id, 1)
  assert.deepEqual((await f.detail(f.east, { limit: 3 })).rating, ratingFor(scores))

  successful(await f.call('hideStoreReview', { reviewId: extra.id, expectedRevision: extra.revision, reason: '合成处置' }, administrator))
  scores.delete(extra.id)
  const hidden = await f.detail(f.east, { reviewId: extra.id, limit: 3 })
  assert.deepEqual(hidden.rating, ratingFor(scores))
  assert.equal(hidden.focusedReview, undefined)
  const appeal = successful(await f.call('appeal', { reviewId: extra.id, reason: '合成申诉' }, students[30]))
  successful(await f.call('resolveReport', { reportId: appeal.id, decision: 'restore' }, administrator))
  scores.set(extra.id, 5)
  const restored = await f.detail(f.east, { reviewId: extra.id, limit: 3 }, students[30])
  const restoredReview = restored.reviews.find(row => row.id === extra.id) ?? restored.focusedReview
  assert.equal(restoredReview.id, extra.id)
  assert.deepEqual(restored.rating, ratingFor(scores))

  const withdrawn = successful(await f.call('withdraw', { reviewId: extra.id, expectedRevision: restored.myReview.revision }, students[30]))
  scores.delete(extra.id)
  assert.deepEqual((await f.detail(f.east, { limit: 3 })).rating, ratingFor(scores))
  successful(await f.submit(f.east, students[30], 5, { expectedRevision: withdrawn.revision }))
  scores.set(extra.id, 5)
  assert.equal((await f.detail(f.east, { limit: 3 })).rating.count, 31)

  successful(await f.actions('startOwnDataDeletion', { confirm: true }, students[30]))
  scores.delete(extra.id)
  const deleting = await f.detail(f.east, { reviewId: extra.id, limit: 3 })
  assert.equal(deleting.focusedReview, undefined)
  assert.deepEqual(deleting.rating, ratingFor(scores))
  assert.equal((await f.call('getStore', { storeId: f.east }, students[30])).error.code, 'ACCOUNT_DELETING')
  assert.deepEqual((await f.detail(f.west)).rating, { count: 2 })
})

test('a rejected stale intent and a recoverable text failure preserve the whole-store aggregate until retry commits', async () => {
  const f = await fixture()
  const { scores, registered } = await fillEast(f)
  const actor = students[14]
  const original = registered.get(actor)
  const content = '合成审核失败重试'
  const update = { requestId: 'capacity_same_request', expectedRevision: original.revision, content }
  const firstPage = await f.detail(f.east, { limit: 4 })
  const nextPage = { limit: 4, cursor: firstPage.reviewPage.cursor }
  f.moderation.set(content, 'error')
  const pending = successful(await f.submit(f.east, actor, 1, update))
  assert.equal(pending.status, 'pending')
  assert.match(pending.reason, /重试/)
  assert.deepEqual((await f.detail(f.east, { limit: 2 })).rating, ratingFor(scores))
  assert.deepEqual((await f.detail(f.east, nextPage)).rating, ratingFor(scores), '尚未公开的改评不应使游标失效')
  assert.equal((await f.submit(f.east, actor, 2, update)).error.code, 'CONFLICT')
  assert.equal((await f.submit(f.east, actor, 1, { ...update, requestId: 'capacity_stale_request' })).error.code, 'CONFLICT')
  f.moderation.set(content, 'pass')
  const retried = successful(await f.submit(f.east, actor, 1, update))
  assert.equal(retried.status, 'public')
  assert.equal(retried.id, original.id)
  assert.equal(retried.revision, pending.revision)
  scores.set(original.id, 1)
  const page = await f.detail(f.east, { limit: 2, reviewId: original.id })
  const visible = page.reviews.find(row => row.id === original.id) ?? page.focusedReview
  assert.equal(visible.content, content)
  assert.deepEqual(page.rating, ratingFor(scores))
  assert.equal((await f.call('getStore', { storeId: f.east, ...nextPage })).error.code, 'CONFLICT')
})

test('a failed later storage batch returns no partial rating and the same cursor can be retried', async (t) => {
  const f = await fixture()
  const { scores } = await fillEast(f)
  const first = await f.detail(f.east, { limit: 6 })
  const next = { limit: 6, cursor: first.reviewPage.cursor }
  const intact = await f.detail(f.east, next)
  const list = f.db.list
  let interrupted = false
  t.mock.method(f.db, 'list', async (collection, filter, paging) => {
    if (!interrupted && collection === 'shop_reviews' && filter.storeId === f.east && paging?.cursor) {
      interrupted = true
      throw new Error('合成第二批数据库暂时不可用')
    }
    return list(collection, filter, paging)
  })
  const log = t.mock.method(console, 'error', () => {})
  const failed = await f.call('getStore', { storeId: f.east, ...next })
  assert.equal(interrupted, true)
  assert.equal(failed.ok, false)
  assert.equal(failed.error.code, 'INTERNAL_ERROR')
  assert.equal(Object.hasOwn(failed, 'data'), false)
  assert.ok(!log.mock.calls.flatMap(call => call.arguments).join(' ').includes('合成第二批数据库暂时不可用'))
  const retried = await f.detail(f.east, next)
  assert.deepEqual(retried.reviews, intact.reviews)
  assert.deepEqual(retried.rating, ratingFor(scores))
  assert.equal((await f.call('getStore', { storeId: f.east, cursor: 'bad_cursor' })).error.code, 'INVALID_INPUT')
  assert.equal((await f.call('getStore', { storeId: f.west, ...next })).error.code, 'INVALID_INPUT')
})

test('order uses the first public time instead of submission time and moves a republished review to the front', async () => {
  const f = await fixture()
  const [authorA, authorB, authorC] = students
  const content = '合成最初提交候审'
  const input = { content, requestId: 'capacity_publish_retry' }
  f.moderation.set(content, 'error')
  const waiting = successful(await f.submit(f.east, authorA, 1, input))
  assert.equal(waiting.status, 'pending')
  assert.equal(waiting.publishedAt, undefined)
  f.advanceTime()
  const second = successful(await f.submit(f.east, authorB, 3))
  f.advanceTime()
  const third = successful(await f.submit(f.east, authorC, 5))

  f.advanceTime()
  f.moderation.set(content, 'pass')
  const first = successful(await f.submit(f.east, authorA, 1, input))
  assert.equal(first.id, waiting.id)
  assert.ok(first.publishedAt > third.publishedAt && third.publishedAt > second.publishedAt)
  assert.deepEqual((await f.detail(f.east)).reviews.map(row => row.id), [first.id, third.id, second.id])

  const before = await f.detail(f.east, { limit: 1 })
  const withdrawn = successful(await f.call('withdraw', { reviewId: second.id, expectedRevision: second.revision }, authorB))
  assert.deepEqual((await f.detail(f.east)).rating, { count: 2 })
  f.advanceTime()
  const republished = successful(await f.submit(f.east, authorB, 4, { expectedRevision: withdrawn.revision }))
  assert.equal(republished.id, second.id)
  assert.ok(republished.publishedAt > first.publishedAt)
  const after = await f.detail(f.east)
  assert.deepEqual(after.reviews.map(row => row.id), [republished.id, first.id, third.id])
  assert.deepEqual(after.rating, { count: 3, average: 3.3 })
  assert.equal((await f.call('getStore', { storeId: f.east, cursor: before.reviewPage.cursor })).error.code, 'CONFLICT')
})

test('deleting the author of an off-page focused review during a later scan prevents the stale card from escaping', async (t) => {
  const f = await fixture()
  const { scores } = await fillEast(f)
  const first = await f.detail(f.east, { limit: 1 })
  const physicalFirst = await f.db.list('shop_reviews', { storeId: f.east, public: true }, { limit: 24 })
  const focus = physicalFirst.find(row => row.id !== first.reviews[0].id)
  const author = await f.db.get('users', focus.authorAccountKey)
  const focusInput = { limit: 1, reviewId: focus.id }
  assert.equal((await f.detail(f.east, focusInput)).focusedReview.id, focus.id)

  const list = f.db.list
  let deletionStarted = false
  t.mock.method(f.db, 'list', async (collection, filter, paging) => {
    if (!deletionStarted && collection === 'shop_reviews' && filter.storeId === f.east && paging?.cursor) {
      deletionStarted = true
      successful(await f.actions('startOwnDataDeletion', { confirm: true }, author.openid))
    }
    return list(collection, filter, paging)
  })

  const inFlight = await f.call('getStore', { storeId: f.east, ...focusInput })
  assert.equal(deletionStarted, true)
  assert.equal(inFlight.error?.code, 'CONFLICT')
  assert.equal(Object.hasOwn(inFlight, 'data'), false)

  scores.delete(focus.id)
  const reopened = await f.detail(f.east, focusInput)
  assert.equal(reopened.focusedReview, undefined)
  assert.ok(reopened.reviews.every(row => row.id !== focus.id))
  assert.deepEqual(reopened.rating, ratingFor(scores))
})

test('a hide and restore between scan batches cannot return a mixed whole-store rating', async (t) => {
  const f = await fixture()
  const published = []
  for (const [index, actor] of students.entries()) {
    if (index === 30)
      f.connect(students.slice(4))
    f.advanceTime()
    const score = index === 0 ? 1 : index === 26 ? 5 : 3
    published.push(successful(await f.submit(f.east, actor, score)))
  }
  assert.deepEqual((await f.detail(f.east)).rating, { count: 34, average: 3 })

  const oldest = published[0]
  const firstBatch = published[26]
  successful(await f.call('hideStoreReview', { reviewId: oldest.id, expectedRevision: oldest.revision, reason: '合成预置隐藏' }, administrator))
  const appeal = successful(await f.call('appeal', { reviewId: oldest.id, reason: '合成预置申诉' }, students[0]))
  const before = await f.detail(f.east, { limit: 5 })
  assert.deepEqual(before.rating, { count: 33, average: 3.1 })
  assert.ok(before.reviewPage.cursor)
  assert.ok(!before.reviews.some(row => row.id === firstBatch.id || row.id === oldest.id))
  const firstPhysical = await f.db.list('shop_reviews', { storeId: f.east, public: true }, { limit: 24 })
  assert.ok(firstPhysical.some(row => row.id === firstBatch.id))

  const list = f.db.list
  let between
  let injected = false
  t.mock.method(f.db, 'list', async (collection, filter, paging) => {
    if (!injected && collection === 'shop_reviews' && filter.storeId === f.east && paging?.cursor) {
      injected = true
      successful(await f.call('hideStoreReview', { reviewId: firstBatch.id, expectedRevision: firstBatch.revision, reason: '合成跨批隐藏' }, administrator))
      between = await f.detail(f.east, { limit: 5 })
      successful(await f.call('resolveReport', { reportId: appeal.id, decision: 'restore' }, administrator))
    }
    return list(collection, filter, paging)
  })

  const overlapping = await f.call('getStore', { storeId: f.east, limit: 5 })
  assert.equal(injected, true)
  assert.deepEqual(between.rating, { count: 32, average: 3 })
  assert.equal(overlapping.error?.code, 'CONFLICT', `跨批读取返回 ${JSON.stringify(overlapping.data?.rating ?? overlapping.error)}`)
  assert.equal(Object.hasOwn(overlapping, 'data'), false)

  const reopened = await f.detail(f.east, { limit: 5, reviewId: oldest.id })
  assert.deepEqual(reopened.rating, { count: 33, average: 2.9 })
  assert.deepEqual(reopened.reviews.map(row => row.id), before.reviews.map(row => row.id))
  assert.equal(reopened.focusedReview.id, oldest.id)
  assert.equal((await f.detail(f.east, { reviewId: firstBatch.id })).focusedReview, undefined)
  assert.equal((await f.call('getStore', { storeId: f.east, limit: 5, cursor: before.reviewPage.cursor })).error.code, 'CONFLICT')

  const continuation = { limit: 5, cursor: reopened.reviewPage.cursor }
  const nextBefore = await f.detail(f.east, continuation)
  const moderator = await f.detail(f.east, { limit: 5, reviewId: oldest.id }, administrator)
  assert.equal(moderator.focusedReview.publicRevision, reopened.focusedReview.publicRevision)
  assert.ok(moderator.focusedReview.revision > reopened.focusedReview.revision)
  successful(await f.call('hideStoreReview', { reviewId: oldest.id, expectedRevision: moderator.focusedReview.revision, reason: '合成再次隐藏同一公开版本' }, administrator))
  const sameVersion = successful(await f.call('appeal', { reviewId: oldest.id, reason: '合成再次申诉' }, students[0]))
  successful(await f.call('resolveReport', { reportId: sameVersion.id, decision: 'restore' }, administrator))
  const nextAfter = await f.detail(f.east, continuation)
  assert.deepEqual(nextAfter.rating, nextBefore.rating)
  assert.deepEqual(nextAfter.reviews.map(row => row.id), nextBefore.reviews.map(row => row.id))
})

async function fillTimedEast(f, oldestScore = 5) {
  const published = []
  for (const [index, author] of students.entries()) {
    if (index === 30)
      f.connect([students[0], ...students.slice(5)])
    f.advanceTime()
    const score = index === 0 ? oldestScore : index === 26 ? 5 : 3
    published.push(successful(await f.submit(f.east, author, score)))
  }
  return published
}

test('whole-store rating reads bodies only for the requested page and a separate deep link', async (t) => {
  const f = await fixture()
  const published = await fillTimedEast(f)
  const reads = t.mock.method(f.db, 'getMany')
  const detail = await f.detail(f.east, { limit: 12, reviewId: published[0].id })
  assert.deepEqual(detail.rating, { count: 34, average: 3.1 })
  assert.deepEqual(detail.reviews.map(row => row.id), published.slice(-12).reverse().map(row => row.id))
  assert.equal(detail.focusedReview.id, published[0].id)
  assert.ok([...detail.reviews, detail.focusedReview].every(row => row.content === '合成门店体验'))
  const rows = async collection => (await Promise.all(reads.mock.calls.filter(call => call.arguments[0] === collection).map(call => call.result))).flat()
  const bodies = (await rows('shop_review_versions')).filter(row => Object.hasOwn(row, 'content'))
  const fullAccounts = (await rows('users')).filter(row => Object.hasOwn(row, 'openid'))
  t.diagnostic(`34 条点评，页面 12 条加定位 1 条：读取正文 ${bodies.length} 条，含 openid 的作者记录 ${fullAccounts.length} 条`)
  assert.equal(bodies.length, 13)
  assert.equal(fullAccounts.length, 0)
})

test('two equally incomplete scans cannot certify a rating that never committed', async (t) => {
  const f = await fixture()
  const published = await fillTimedEast(f)
  const newer = { id: published[26].id, author: students[26] }
  const older = { id: published[0].id, author: students[0] }
  const physical = await f.db.list('shop_reviews', { storeId: f.east, public: true }, { limit: 50 })
  assert.ok(physical.slice(0, 24).some(row => row.id === newer.id))
  assert.ok(physical.slice(24).some(row => row.id === older.id))

  const observed = []
  async function record() {
    const detail = await f.detail(f.east, { limit: 5 })
    assert.ok(detail.reviews.every(row => row.id !== newer.id && row.id !== older.id))
    observed.push(detail.rating)
  }
  async function hide(row) {
    const { myReview } = await f.detail(f.east, { limit: 5 }, row.author)
    assert.equal(myReview.id, row.id)
    successful(await f.call('hideStoreReview', { reviewId: row.id, expectedRevision: myReview.revision, reason: '合成并发隐藏' }, administrator))
    await record()
  }
  async function restore(row) {
    const appeal = successful(await f.call('appeal', { reviewId: row.id, reason: '合成并发恢复' }, row.author))
    successful(await f.call('resolveReport', { reportId: appeal.id, decision: 'restore' }, administrator))
    await record()
  }
  await hide(newer)

  const list = f.db.list
  let scans = 0
  let changing = false
  let tailProcessed = false
  let armed = true
  t.mock.method(f.db, 'list', async (collection, filter, paging) => {
    if (!armed || changing || collection !== 'shop_reviews' || filter?.storeId !== f.east)
      return list(collection, filter, paging)
    changing = true
    try {
      if (!paging?.cursor) {
        scans++
        tailProcessed = false
        if (scans === 2) {
          await restore(older)
          await hide(newer)
        }
      }
      else if (!tailProcessed) {
        tailProcessed = true
        await restore(newer)
        await hide(older)
      }
      return await list(collection, filter, paging)
    }
    finally {
      changing = false
    }
  })

  const overlapping = await f.call('getStore', { storeId: f.east, limit: 5 })
  armed = false
  const counts = scans === 1 ? [33, 34, 33] : [33, 34, 33, 34, 33, 34, 33]
  assert.ok(scans === 1 || scans === 2)
  assert.deepEqual(observed, counts.map(count => ({ count, average: 3.1 })))
  if (overlapping.ok)
    assert.equal(scans, 2, '修前只有两遍都漏读了相同的评价才会返回错误统计')
  t.diagnostic(`扫描 ${scans} 次，已提交人数 ${counts.join('→')}，本次 ${JSON.stringify(overlapping.data?.rating ?? overlapping.error?.code)}`)
  assert.equal(overlapping.error?.code, 'CONFLICT')
  assert.equal(Object.hasOwn(overlapping, 'data'), false)
  const reopened = await f.detail(f.east, { limit: 5, reviewId: newer.id })
  assert.deepEqual(reopened.rating, { count: 33, average: 3.1 })
  assert.equal(reopened.focusedReview.id, newer.id)
  assert.equal((await f.detail(f.east, { limit: 5, reviewId: older.id })).focusedReview, undefined)
})

test('starting and completing deletion for an unreturned author clears their whole-store contribution', async (t) => {
  const f = await fixture()
  const published = await fillTimedEast(f, 3)
  const removed = published[26]
  const author = students[26]
  const before = await f.detail(f.east, { limit: 5 })
  assert.deepEqual(before.rating, { count: 34, average: 3.1 })
  assert.ok(before.reviews.every(row => row.id !== removed.id))
  const firstPhysical = await f.db.list('shop_reviews', { storeId: f.east, public: true }, { limit: 24 })
  const removedStorage = firstPhysical.find(row => row.id === removed.id)
  assert.ok(removedStorage)

  const list = f.db.list
  let started = false
  t.mock.method(f.db, 'list', async (collection, filter, paging) => {
    if (!started && collection === 'shop_reviews' && filter?.storeId === f.east && paging?.cursor) {
      started = true
      successful(await f.actions('startOwnDataDeletion', { confirm: true }, author))
    }
    return list(collection, filter, paging)
  })

  const overlapping = await f.call('getStore', { storeId: f.east, limit: 5 })
  assert.equal(started, true)
  assert.equal(overlapping.error?.code, 'CONFLICT')
  assert.equal(Object.hasOwn(overlapping, 'data'), false)
  const afterStart = await f.detail(f.east, { limit: 5, reviewId: removed.id })
  assert.deepEqual(afterStart.rating, { count: 33, average: 3 })
  assert.deepEqual(afterStart.reviews.map(row => row.id), before.reviews.map(row => row.id))
  assert.equal(afterStart.focusedReview, undefined)

  let erased = false
  for (let operation = 0; operation < 55; operation++) {
    const progress = successful(await f.actions('processOwnDataDeletion', {}, author))
    if (progress.status === 'absent') {
      erased = true
      break
    }
  }
  assert.equal(erased, true)
  assert.equal(await f.db.get('users', userKey(author)), undefined)
  assert.equal(await f.db.get('shop_reviews', removedStorage._id), undefined)
  assert.deepEqual((await f.detail(f.east, { limit: 5 })).rating, afterStart.rating)
})

test('a legacy store reads without a review counter and conflicts on availability changes during a scan', async (t) => {
  const f = await fixture()
  await fillTimedEast(f)
  const legacy = await f.db.get('shop_storefronts', f.east)
  delete legacy.publicReviewRevision
  await f.db.set('shop_storefronts', f.east, legacy)
  const before = await f.detail(f.east, { limit: 5 }, students[26])
  assert.deepEqual(before.rating, { count: 34, average: 3.1 })
  assert.equal(before.canWrite, true)

  const list = f.db.list
  let nextChange
  let changes = 0
  t.mock.method(f.db, 'list', async (collection, filter, paging) => {
    if (nextChange && collection === 'shop_reviews' && filter?.storeId === f.east && paging?.cursor) {
      const update = nextChange
      nextChange = undefined
      changes++
      successful(await f.call('setStoreReviewAvailability', { storeId: f.east, ...update }, administrator))
    }
    return list(collection, filter, paging)
  })

  nextChange = { state: 'paused', expectedRevision: before.store.revision }
  const pausing = await f.call('getStore', { storeId: f.east, limit: 5 })
  assert.equal(pausing.error?.code, 'CONFLICT')
  assert.equal(Object.hasOwn(pausing, 'data'), false)
  const paused = await f.detail(f.east, { limit: 5 }, students[26])
  assert.equal(paused.store.state, 'paused')
  assert.equal(paused.canWrite, false)
  assert.deepEqual(paused.rating, before.rating)

  nextChange = { state: 'published', expectedRevision: paused.store.revision }
  const publishing = await f.call('getStore', { storeId: f.east, limit: 5 })
  assert.equal(publishing.error?.code, 'CONFLICT')
  assert.equal(Object.hasOwn(publishing, 'data'), false)
  const open = await f.detail(f.east, { limit: 5 }, students[26])
  assert.equal(open.store.state, 'published')
  assert.equal(open.canWrite, true)
  assert.deepEqual(open.rating, before.rating)
  assert.equal(changes, 2)
})
