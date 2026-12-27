const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createApi } = require('../lib/api')
const { createShopActions, readShopConfig } = require('../lib/shops')
const { memoryDb } = require('../test-support/memory-db')

const stores = [
  { id: 'shop_campus_demo', name: '测试门店甲一店', scope: 'campus', campus: '合成校区', category: '测试餐饮', materialRefs: [{ kind: 'service', materialId: 'demo_service' }, { kind: 'nearby', materialId: 'demo_alias' }] },
  { id: 'shop_branch_demo', name: '测试门店甲二店', scope: 'nearby', campus: '合成校区', category: '测试餐饮' },
  { id: 'shop_nearby_demo', name: '测试门店乙', scope: 'nearby', campus: '合成校区', category: '测试文具' },
]
const storeId = stores[0].id

async function fixture(config = { preview: true }) {
  const db = memoryDb()
  let sequence = 0
  let time = 1_801_000_000_000
  const actors = {}
  for (const name of ['a', 'b', 'c', 'admin']) {
    const actor = { _id: `fake_account_${name}`, publicUserId: `fake_public_${name}`, openid: `fake_openid_${name}`, displayName: `合成${name}`, role: name === 'admin' ? 'admin' : 'user' }
    await db.set('users', actor._id, actor)
    actors[name] = actor
  }
  const service = createShopActions(db, { now: () => ++time, moderation: { check: async () => 'pass' }, shops: { seedStores: stores, ...config } })
  const call = (op, input, who) => service.dispatch({ op, requestId: `request_${++sequence}`, ...input }, actors[who])
  const submit = (who, score = 4, input = {}) => call('submit', { storeId, score, content: '合成体验', expectedRevision: 0, ...input }, who)
  const detail = who => call('getStore', { storeId }, who)
  return { db, actors, service, call, submit, detail }
}

test('guest directory maps two material IDs to the same store without making non-shop material rateable', async () => {
  const { db, service, call, detail, submit } = await fixture({ preview: true })
  assert.deepEqual(await call('findStore', { kind: 'service', materialId: 'demo_service' }), { storeId })
  assert.deepEqual(await call('findStore', { kind: 'nearby', materialId: 'demo_alias' }), { storeId })
  assert.deepEqual(await call('findStore', { kind: 'service', materialId: 'demo_nonshop' }), {})
  assert.deepEqual(await service.postReference(db, storeId), { id: storeId, name: stores[0].name })
  assert.equal((await call('listStores', { scope: 'nearby' })).items.length, 2)
  assert.equal((await detail()).canWrite, false)
  await assert.rejects(submit(undefined), { code: 'ACCOUNT_REQUIRED' })
  await assert.rejects(submit('a', 4, { storeId: 'demo_nonshop' }), { code: 'NOT_FOUND' })
})

test('guest store references batch returns only the current public branch names', async () => {
  const { db, call } = await fixture()
  const materialId = 'sample_shop_reference'
  const saveMaterial = (state, name) => db.set('materials', materialId, {
    kind: 'service',
    state,
    content: { name, category: 'dining', location: '合成位置' },
  })
  await saveMaterial('published', '合成原名')
  const { id } = await call('saveStore', {
    scope: 'campus',
    campus: '合成校区',
    category: '测试餐饮',
    verifiedShop: true,
    materialRefs: [{ kind: 'service', materialId }],
    state: 'published',
    expectedRevision: 0,
  }, 'admin')
  const seeded = { id: storeId, name: stores[0].name }
  const references = () => call('listStoreReferences', { storeIds: [id, storeId, id, 'unknown_shop'] })
  assert.deepEqual((await references()).items, [seeded, { id, name: '合成原名' }])
  await saveMaterial('withdrawn', '合成不可公开名称')
  assert.deepEqual((await references()).items, [seeded])
  await saveMaterial('published', '合成现名')
  assert.deepEqual((await references()).items, [seeded, { id, name: '合成现名' }])
  await assert.rejects(call('listStoreReferences', { storeIds: [42] }), { code: 'INVALID_INPUT' })
  await assert.rejects(call('listStoreReferences', { storeIds: Array.from({ length: 51 }).fill(id) }), { code: 'INVALID_INPUT' })
})

test('same-store retries and concurrent devices preserve one voter, with a three-author threshold and branch independence', async () => {
  const { call, detail, submit } = await fixture()
  const [first, retry] = await Promise.all([submit('a', 5, { requestId: 'same_request' }), submit('a', 5, { requestId: 'same_request' })])
  assert.equal(first.id, retry.id)
  await assert.rejects(submit('a', 1, { requestId: 'same_request' }), { code: 'CONFLICT' })
  await assert.rejects(submit('a', 5), { code: 'CONFLICT' })
  await submit('b', 4)
  assert.deepEqual((await detail()).rating, { count: 2 })
  const third = await submit('c', 3)
  assert.deepEqual((await detail()).rating, { count: 3, average: 4 })
  const edited = await submit('a', 2, { expectedRevision: first.revision })
  assert.equal(edited.id, first.id)
  assert.equal(edited.publishedAt, first.publishedAt)
  assert.deepEqual((await detail()).rating, { count: 3, average: 3 })
  assert.equal((await detail('a')).myReview.id, first.id)
  await submit('a', 1, { storeId: stores[1].id })
  assert.deepEqual((await call('getStore', { storeId: stores[1].id })).rating, { count: 1 })
  await assert.rejects(call('withdraw', { reviewId: third.id, expectedRevision: third.revision }, 'a'), { code: 'FORBIDDEN' })
  await call('withdraw', { reviewId: third.id, expectedRevision: third.revision }, 'c')
  assert.deepEqual((await detail()).rating, { count: 2 })
})

test('pending, rejected and stale text approvals keep the last public revision until an approved edit or withdrawal', async () => {
  let textReturned
  let waitForCheck
  let nextVerdict = 'pass'
  const { call, detail, submit } = await fixture({ preview: true, verifyText: async () => {
    if (waitForCheck) {
      const started = waitForCheck
      waitForCheck = undefined
      return new Promise((resolve) => {
        textReturned = resolve
        started()
      })
    }
    return nextVerdict
  } })
  const first = await submit('a', 4)
  let started
  const checked = new Promise((resolve) => {
    started = resolve
  })
  waitForCheck = started
  const submitting = submit('a', 1, { expectedRevision: first.revision })
  await checked
  const pending = (await detail('a')).myReview
  assert.equal(pending.status, 'pending')
  assert.equal((await detail()).reviews[0].score, 4)
  textReturned('risky')
  const rejected = await submitting
  assert.equal(rejected.status, 'rejected')
  assert.equal((await detail()).reviews[0].score, 4)
  nextVerdict = 'error'
  const retry = { expectedRevision: rejected.revision, requestId: 'retry_text' }
  const failed = await submit('a', 2, retry)
  assert.equal(failed.status, 'pending')
  assert.match(failed.reason, /重试/)
  nextVerdict = 'pass'
  const approved = await submit('a', 2, retry)
  assert.equal(approved.revision, failed.revision)
  assert.equal((await detail()).reviews[0].score, 2)
  nextVerdict = 'pending'
  const held = await submit('a', 3, { expectedRevision: approved.revision })
  await call('withdraw', { reviewId: held.id, expectedRevision: held.revision }, 'a')
  await assert.rejects(call('reviewDecision', { reviewId: held.id, revision: held.revision, decision: 'approve' }, 'admin'), { code: 'CONFLICT' })
  assert.deepEqual((await detail()).rating, { count: 0 })
})

test('registered preview images are public only after every current verdict passes', async () => {
  const { call, detail, submit } = await fixture({ preview: true, photoTokens: ['synthetic_red', 'synthetic_green'] })
  await assert.rejects(submit('a', 4, { photos: ['foreign'] }), { code: 'INVALID_INPUT' })
  await assert.rejects(submit('a', 4, { photos: ['https://example.invalid/foreign'] }), { code: 'INVALID_INPUT' })
  const pending = await submit('a', 4, { photos: ['synthetic_red', 'synthetic_green'] })
  const present = { reviewId: pending.id, revision: pending.revision, decision: 'approve' }
  assert.equal(pending.status, 'pending')
  assert.equal((await call('listPending', {}, 'admin')).items[0].photoCount, 2)
  await assert.rejects(call('reviewDecision', { ...present, photoId: 'synthetic_red' }, 'b'), { code: 'FORBIDDEN' })
  await call('reviewDecision', { ...present, photoId: 'synthetic_red' }, 'admin')
  assert.deepEqual((await detail()).reviews, [])
  await call('reviewDecision', { ...present, photoId: 'synthetic_green' }, 'admin')
  assert.deepEqual((await detail()).reviews[0].photos, ['synthetic_red', 'synthetic_green'])
  const edit = await submit('a', 5, { expectedRevision: pending.revision, photos: ['synthetic_green'] })
  await call('reviewDecision', { reviewId: edit.id, revision: edit.revision, decision: 'reject', photoId: 'synthetic_green' }, 'admin')
  assert.equal((await detail('a')).myReview.status, 'rejected')
  assert.equal((await detail()).reviews[0].score, 4)
})

test('pending photo edits stay separate from the public review and require the current admin queue revision', async () => {
  const { call, detail, submit } = await fixture({ preview: true, photoTokens: ['published_photo', 'pending_photo'] })
  const first = await submit('a', 4, { photos: ['published_photo'] })
  await call('reviewDecision', { reviewId: first.id, revision: first.revision, decision: 'approve' }, 'admin')
  const edit = await submit('a', 2, { expectedRevision: first.revision, photos: ['pending_photo'], content: '待审改写' })
  const target = { reviewId: edit.id, revision: edit.revision }

  for (const actor of [undefined, 'a', 'b', 'admin']) {
    const result = await detail(actor)
    assert.deepEqual(result.reviews[0].photos, ['published_photo'])
    assert.equal(result.reviews[0].content, '合成体验')
    assert.deepEqual(result.myReview?.photos, actor === 'a' ? ['pending_photo'] : undefined)
  }
  await assert.rejects(call('getPendingPhotos', target), { code: 'ACCOUNT_REQUIRED' })
  await assert.rejects(call('getPendingPhotos', target, 'a'), { code: 'FORBIDDEN' })
  await assert.rejects(call('listPending', {}, 'b'), { code: 'FORBIDDEN' })
  await assert.rejects(call('getPendingPhotos', { ...target, revision: first.revision }, 'admin'), { code: 'NOT_FOUND' })
  assert.deepEqual(await call('getPendingPhotos', target, 'admin'), { photos: ['pending_photo'] })
  await call('reviewDecision', { ...target, decision: 'reject' }, 'admin')
  await assert.rejects(call('getPendingPhotos', target, 'admin'), { code: 'NOT_FOUND' })
  assert.deepEqual((await detail()).reviews[0].photos, ['published_photo'])
})

test('a wall share removed during the page read is absent from the rechecked review card', async (t) => {
  const { db, call, submit, detail } = await fixture()
  const review = await submit('a')
  await call('share', { reviewId: review.id }, 'a')
  const getMany = db.getMany
  let removed = false
  t.mock.method(db, 'getMany', async (name, ids, fields) => {
    if (name === 'shop_reviews' && !removed) {
      removed = true
      await call('unshare', { reviewId: review.id }, 'a')
    }
    return getMany(name, ids, fields)
  })
  const page = await detail()
  assert.equal(removed, true)
  assert.equal(page.reviews[0].shared, false)
})

test('opening an old review never reads the new publication’s discussion', async () => {
  const { call, submit } = await fixture()
  const first = await submit('a')
  const reviewId = first.id
  const gone = await call('withdraw', { reviewId, expectedRevision: first.revision }, 'a')
  const next = await submit('a', 3, { expectedRevision: gone.revision })
  const current = { reviewId, expectedPublicRevision: next.publicRevision }
  await call('reply', { ...current, content: '这条只属于新稿' }, 'c')
  await assert.rejects(call('listReplies', { reviewId, expectedPublicRevision: first.publicRevision }), { code: 'CONFLICT' })
  assert.equal((await call('listReplies', current)).items[0].content, '这条只属于新稿')
})

test('stale replies and reports cannot follow an edited or republished review', async () => {
  const { call, submit } = await fixture()
  const first = await submit('a', 5, { content: '装订实验报告' })
  const reviewId = first.id
  const reply = { reviewId, expectedPublicRevision: first.revision, content: '可以装订两本吗？' }
  const report = { reviewId, expectedPublicRevision: first.revision, reason: '原文有误' }
  const edited = await submit('a', 3, { expectedRevision: first.revision, content: '冲印照片' })
  await assert.rejects(call('reply', reply, 'b'), { code: 'CONFLICT' })
  await assert.rejects(call('report', report, 'b'), { code: 'CONFLICT' })
  const withdrawn = await call('withdraw', { reviewId, expectedRevision: edited.revision }, 'a')
  await assert.rejects(call('reply', reply, 'b'), { code: 'NOT_FOUND' })
  const next = await submit('a', 3, { expectedRevision: withdrawn.revision, content: '买了文具' })
  assert.equal(next.id, reviewId)
  await assert.rejects(call('reply', { ...reply, expectedPublicRevision: edited.revision }, 'b'), { code: 'CONFLICT' })
  await assert.rejects(call('report', { ...report, expectedPublicRevision: edited.revision }, 'b'), { code: 'CONFLICT' })
  assert.deepEqual((await call('listReplies', { reviewId })).items, [])
  assert.deepEqual((await call('listMyReports', {}, 'b')).items, [])
  assert.deepEqual((await call('listNotifications', {}, 'a')).items.filter(item => item.type === 'store_review_reply'), [])
  const current = { reviewId, expectedPublicRevision: next.revision, content: '有铅笔吗？', requestId: 'shop_current_question' }
  const question = await call('reply', current, 'b')
  assert.equal((await call('reply', current, 'b')).id, question.id)
  await call('reply', { reviewId, expectedPublicRevision: next.revision, content: '有', parentId: question.id }, 'a')
  assert.equal((await call('listReplies', { reviewId })).items.length, 2)
})

test('a review replaced while the reply is being checked receives no stale comment or notification', async () => {
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const { call, submit } = await fixture({ preview: true, verifyText: async ({ kind }) => {
    if (kind === 'comment') {
      started.resolve()
      await resume.promise
    }
    return 'pass'
  } })
  const first = await submit('a')
  const reviewId = first.id
  const sending = call('reply', { reviewId, expectedPublicRevision: first.publicRevision, content: '旧点评上的问题' }, 'b')
  await started.promise
  await submit('a', 4, { expectedRevision: first.revision, content: '换了评价内容' })
  resume.resolve()
  await assert.rejects(sending, { code: 'CONFLICT' })
  assert.deepEqual((await call('listReplies', { reviewId })).items, [])
  assert.deepEqual((await call('listNotifications', {}, 'a')).items.filter(item => item.type === 'store_review_reply'), [])
})

test('the public revision follows approval, even when the edit revision stays the same', async () => {
  const { call, submit, detail } = await fixture({ preview: true, photoTokens: ['synthetic_green'] })
  const first = await submit('a', 5)
  const reviewId = first.id
  const pending = await submit('a', 4, { expectedRevision: first.revision, photos: ['synthetic_green'] })
  const before = (await detail('b')).reviews[0]
  assert.equal(before.revision, first.revision)
  assert.equal((await detail('admin')).reviews[0].revision, pending.revision)
  assert.equal((await detail('a')).myReview.revision, pending.revision)
  assert.equal(before.publicRevision, first.revision)
  const input = { reviewId, content: '针对以前的文字', expectedPublicRevision: before.publicRevision }
  await call('reply', input, 'b')
  await call('reviewDecision', { reviewId, revision: pending.revision, decision: 'approve', photoId: 'synthetic_green' }, 'admin')
  const after = (await detail('b')).reviews[0]
  assert.equal(after.revision, pending.revision)
  assert.equal(after.publicRevision, pending.revision)
  await assert.rejects(call('reply', input, 'b'), { code: 'CONFLICT' })
  await assert.rejects(call('reply', { reviewId, content: '没有核对版本' }, 'c'), { code: 'INVALID_INPUT' })
  assert.equal((await call('listReplies', { reviewId })).items.length, 1)
})

test('wall references never duplicate the review, and replies plus notifications stay on its current thread', async () => {
  const { call, detail, submit } = await fixture()
  const first = await submit('a', 4)
  const share = await call('share', { reviewId: first.id, requestId: 'first_share' }, 'a')
  await call('share', { reviewId: first.id }, 'a')
  assert.deepEqual((await call('listWallShares')).items.map(item => item.id), [share.id])
  const reply = await call('reply', { reviewId: first.id, expectedPublicRevision: first.publicRevision, content: '合成留言' }, 'b')
  const response = await call('reply', { reviewId: first.id, expectedPublicRevision: first.publicRevision, parentId: reply.id, content: '合成楼中回复' }, 'a')
  assert.deepEqual((await call('listReplies', { reviewId: first.id })).items.map(item => item.id), [response.id, reply.id])
  const notice = (await call('listNotifications', {}, 'b')).items[0]
  assert.equal(notice.replyId, response.id)
  assert.equal(notice.route, `/pages/shops/detail?id=${storeId}&reviewId=${first.id}&replyId=${response.id}`)
  await assert.rejects(call('markNotificationRead', { id: notice.id }, 'c'), { code: 'NOT_FOUND' })
  await call('markNotificationRead', { id: notice.id }, 'b')
  assert.equal((await call('listNotifications', {}, 'b')).unreadCount, 0)
  await call('markAllNotificationsRead', {}, 'a')
  assert.equal((await call('listNotifications', {}, 'a')).unreadCount, 0)
  await call('unshare', { reviewId: first.id, expectedRevision: first.revision }, 'a')
  assert.equal((await call('share', { reviewId: first.id, requestId: 'first_share' }, 'a')).shared, false)
  assert.deepEqual((await call('listWallShares')).items, [])
  assert.equal((await call('listReplies', { reviewId: first.id })).items.length, 2)
  assert.equal((await detail()).rating.count, 1)
  const withdrawn = await call('withdraw', { reviewId: first.id, expectedRevision: first.revision }, 'a')
  assert.equal((await call('listNotifications', {}, 'b')).items[0].targetUnavailable, true)
  await assert.rejects(call('listReplies', { reviewId: first.id }), { code: 'NOT_FOUND' })
  await submit('a', 4, { expectedRevision: withdrawn.revision })
  assert.deepEqual((await call('listReplies', { reviewId: first.id })).items, [])
  assert.equal((await call('listNotifications', {}, 'b')).items[0].targetUnavailable, true)
})

test('reports target the observed version, hide references, and restore only the still-eligible appealed revision', async () => {
  const { call, detail, submit } = await fixture()
  const first = await submit('a', 4)
  await call('share', { reviewId: first.id }, 'a')
  const old = await call('report', { reviewId: first.id, expectedPublicRevision: first.publicRevision, reason: '合成举报' }, 'b')
  const second = await submit('a', 2, { expectedRevision: first.revision })
  await assert.rejects(call('resolveReport', { reportId: old.id, decision: 'hide' }, 'admin'), { code: 'CONFLICT' })
  const current = await call('report', { reviewId: first.id, expectedPublicRevision: second.publicRevision, reason: '合成举报' }, 'b')
  await assert.rejects(call('listReports', {}, 'c'), { code: 'FORBIDDEN' })
  const queue = (await call('listReports', {}, 'admin')).items
  assert.equal(queue.length, 2)
  assert.equal(queue[0].targetPreview, '合成体验')
  assert.equal(queue[1].currentRevision, queue[0].revision)
  assert.equal((await call('listMyReports', {}, 'b')).items[0].targetPreview, undefined)
  await call('resolveReport', { reportId: current.id, decision: 'hide' }, 'admin')
  assert.deepEqual((await detail()).rating, { count: 0 })
  assert.deepEqual((await call('listWallShares')).items, [])
  const appeal = await call('appeal', { reviewId: first.id, reason: '合成申诉' }, 'a')
  await call('resolveReport', { reportId: appeal.id, decision: 'restore' }, 'admin')
  assert.equal((await detail()).reviews[0].score, 2)
  assert.deepEqual((await call('listWallShares')).items, [])
  assert.equal((await call('listNotifications', {}, 'a')).items.length, 2)
  const emergency = { reviewId: first.id, expectedRevision: (await detail('a')).myReview.revision, reason: '合成紧急处置' }
  await assert.rejects(call('hideStoreReview', emergency, 'c'), { code: 'FORBIDDEN' })
  await call('hideStoreReview', emergency, 'admin')
  assert.deepEqual((await detail()).rating, { count: 0 })
})

test('resolution notices retain their text and original thread through hide, restore and withdrawal', async () => {
  const { call, submit } = await fixture()
  const first = await submit('a')
  const filing = await call('report', { reviewId: first.id, expectedPublicRevision: first.publicRevision, reason: '合成举报' }, 'b')
  await call('resolveReport', { reportId: filing.id, decision: 'hide' }, 'admin')
  const route = `/pages/shops/detail?id=${storeId}&reviewId=${first.id}`
  const body = '你的点评举报已处理。'
  const getNotice = async () => (await call('listNotifications', {}, 'b')).items[0]
  const hidden = await getNotice()
  assert.equal(hidden.text, body)
  assert.equal(hidden.targetUnavailable, true)
  assert.equal(hidden.route, undefined)

  const appeal = await call('appeal', { reviewId: first.id, reason: '合成申诉' }, 'a')
  await call('resolveReport', { reportId: appeal.id, decision: 'restore' }, 'admin')
  const restored = await getNotice()
  assert.equal(restored.id, hidden.id)
  assert.equal(restored.targetUnavailable, false)
  assert.equal(restored.route, route)
  const restoredReview = (await call('getStore', { storeId }, 'a')).myReview
  const edit = await submit('a', 2, { expectedRevision: restoredReview.revision })
  assert.equal((await getNotice()).route, route)

  await call('markNotificationRead', { id: hidden.id }, 'b')
  const withdrawn = await call('withdraw', { reviewId: first.id, expectedRevision: edit.revision }, 'a')
  assert.equal((await getNotice()).targetUnavailable, true)
  const republished = await submit('a', 5, { expectedRevision: withdrawn.revision })
  assert.equal(republished.id, first.id)
  const oldNotice = await getNotice()
  assert.equal(oldNotice.id, hidden.id)
  assert.equal(oldNotice.text, body)
  assert.equal(oldNotice.targetUnavailable, true, 'the old resolution must not open the republished review')
  assert.equal(oldNotice.route, undefined)
  assert.ok(oldNotice.readAt)
  assert.equal((await call('listNotifications', {}, 'b')).unreadCount, 0)

  const nextFiling = await call('report', { reviewId: first.id, expectedPublicRevision: republished.publicRevision, reason: '新公开线程的合成举报' }, 'b')
  await call('resolveReport', { reportId: nextFiling.id, decision: 'dismiss' }, 'admin')
  assert.equal((await getNotice()).route, route)
})

test('legacy resolution without an epoch opens only when its case proves the current public thread', async () => {
  const { db, call, submit } = await fixture()
  const first = await submit('a')
  const filing = await call('report', { reviewId: first.id, expectedPublicRevision: first.publicRevision, reason: '合成旧记录举报' }, 'b')
  await call('resolveReport', { reportId: filing.id, decision: 'dismiss' }, 'admin')
  const [notice] = await db.scan('shop_notifications')
  const { threadEpoch: originalEpoch, ...legacy } = notice
  assert.equal(originalEpoch, first.revision)
  // Historical rows can lack the epoch; the recorded target revision is still stable.
  await db.set('shop_notifications', legacy._id, legacy)
  const read = async () => (await call('listNotifications', {}, 'b')).items[0]
  const original = await read()
  assert.equal(original.targetUnavailable, false)
  assert.ok(original.route)

  const { caseId: originalCase, ...unproven } = legacy
  assert.equal(originalCase, filing.id)
  await db.set('shop_notifications', legacy._id, unproven)
  const noCase = await read()
  assert.equal(noCase.text, original.text)
  assert.equal(noCase.targetUnavailable, true, 'a timestamp alone cannot prove the old target thread')
  assert.equal(noCase.route, undefined)
  await db.set('shop_notifications', legacy._id, legacy)

  const withdrawn = await call('withdraw', { reviewId: first.id, expectedRevision: first.revision }, 'a')
  const republished = await submit('a', 5, { expectedRevision: withdrawn.revision })
  assert.equal(republished.id, first.id)
  const stale = await read()
  assert.equal(stale.text, original.text)
  assert.equal(stale.targetUnavailable, true)
  assert.equal(stale.route, undefined)
})

test('account deletion immediately drops score and later clears linked data and other recipients’ derived copies', async () => {
  const { db, actors, service, call, detail, submit } = await fixture()
  const first = await submit('a', 4)
  await call('share', { reviewId: first.id }, 'a')
  const reply = await call('reply', { reviewId: first.id, expectedPublicRevision: first.publicRevision, content: '合成留言' }, 'b')
  await call('reply', { reviewId: first.id, expectedPublicRevision: first.publicRevision, parentId: reply.id, content: '合成回应' }, 'c')
  await db.set('users', actors.a._id, { ...actors.a, deletion: { stage: 0 } })
  assert.deepEqual((await detail()).rating, { count: 0 })
  assert.deepEqual((await call('listWallShares')).items, [])
  assert.equal((await call('listNotifications', {}, 'b')).items[0].targetUnavailable, true)
  for (const collection of service.privacyStages) {
    const rows = await db.scan(collection)
    for (const row of rows)
      await db.transaction(tx => service.eraseRow(tx, collection, row, actors.a))
  }
  assert.equal((await call('listNotifications', {}, 'b')).items.length, 0)
  assert.equal((await db.scan('shop_review_replies')).length, 0)
})

test('shared mode is off by default and, when configured, only verifies mapped published material and approved writers', async () => {
  const { db, call } = await fixture({ enabled: true, writerAccountKeys: ['fake_account_a'] })
  await assert.rejects(createShopActions(db).dispatch({ op: 'listStores' }), { code: 'FEATURE_DISABLED' })
  const key = `u_${'a'.repeat(64)}`
  assert.deepEqual(readShopConfig({}), { enabled: false, writeEnabled: false, shareEnabled: false, writerAccountKeys: [] })
  assert.deepEqual(readShopConfig({ SHOPS_ENABLED: '1', SHOPS_WRITE_ENABLED: '1', SHOPS_WRITER_ACCOUNT_KEYS: `${key}, ${key}` }), { enabled: true, writeEnabled: true, shareEnabled: false, writerAccountKeys: [key] })
  assert.deepEqual(readShopConfig({ SHOPS_WRITER_ACCOUNT_KEYS: `${key},invalid` }).writerAccountKeys, [])
  for (const [id, kind, category] of [['sample_inside', 'service', 'dining'], ['sample_alias', 'nearby', 'food'], ['sample_bus', 'service', 'transport']])
    await db.set('materials', id, { kind, state: 'published', content: { name: '合成正式接口资料', category, location: '合成位置', verifiedAt: '2026-12-02' } })
  const materialRefs = [{ kind: 'service', materialId: 'sample_inside' }, { kind: 'nearby', materialId: 'sample_alias' }]
  const store = await call('saveStore', { scope: 'campus', campus: '合成校区', category: '测试餐饮', materialRefs, state: 'published', expectedRevision: 0, verifiedShop: true }, 'admin')
  assert.deepEqual(await call('findStore', materialRefs[1]), { storeId: store.id })
  await assert.rejects(call('saveStore', { scope: 'nearby', campus: '合成校区', category: '测试餐饮', materialRefs, state: 'published', expectedRevision: 0, verifiedShop: true }, 'admin'), { code: 'CONFLICT' })
  await assert.rejects(call('saveStore', { scope: 'campus', campus: '合成校区', category: '测试普通服务', materialRefs: [{ kind: 'service', materialId: 'sample_bus' }], state: 'published', expectedRevision: 0, verifiedShop: true }, 'admin'), { code: 'CONFLICT' })
  const input = { storeId: store.id, score: 4, content: '合成正常评价', expectedRevision: 0 }
  await assert.rejects(call('submit', input, 'b'), { code: 'FORBIDDEN' })
  await assert.rejects(call('submit', { ...input, photos: ['shop_demo_blue'] }, 'a'), { code: 'MEDIA_DISABLED' })
  assert.equal((await call('submit', input, 'a')).status, 'public')
  await call('setStoreReviewAvailability', { storeId: store.id, state: 'paused', expectedRevision: store.revision }, 'admin')
  assert.equal((await call('getStore', { storeId: store.id }, 'a')).canWrite, false)
  assert.equal((await call('getStore', { storeId: store.id })).reviews.length, 1)
  await db.set('materials', 'sample_inside', { kind: 'service', state: 'withdrawn', content: { name: '合成资料' } })
  assert.deepEqual(await call('findStore', materialRefs[1]), {})
  await assert.rejects(call('getStore', { storeId: store.id }), { code: 'NOT_FOUND' })
})

test('preview directory combines fixed and editable DB stores while maintenance returns all DB states to staff only', async () => {
  const { db, call } = await fixture()
  const states = ['draft', 'published', 'paused', 'withdrawn']
  const created = {}
  for (const state of states) {
    const materialId = `sample_${state}`
    const name = `合成维护门店 ${state}`
    await db.set('materials', materialId, { kind: 'service', state: 'published', content: { name, category: 'dining' } })
    created[state] = await call('saveStore', { scope: 'campus', campus: '合成校区', category: '测试餐饮', materialRefs: [{ kind: 'service', materialId }], state, expectedRevision: 0, verifiedShop: true }, 'admin')
  }
  await assert.rejects(call('listManagedStores', {}, 'a'), { code: 'FORBIDDEN' })
  const staff = (await call('listManagedStores', {}, 'admin')).items
  assert.equal(staff.length, 4)
  for (const state of states) {
    const row = staff.find(row => row.state === state)
    assert.equal(row.id, created[state].id)
    assert.deepEqual(row.primaryMaterial, { kind: 'service', materialId: `sample_${state}` })
    assert.equal(row.revision, 1)
    assert.equal(row.public, ['published', 'paused'].includes(state))
  }
  const all = (await call('listStores')).items.map(item => item.id)
  assert.equal(all.length, stores.length + 2)
  assert.ok(all.includes(created.published.id) && all.includes(created.paused.id) && all.includes(storeId))
  const firstPage = await call('listStores', { limit: 3 })
  assert.equal(firstPage.hasMore, true)
  const nextPage = await call('listStores', { limit: 3, cursor: firstPage.cursor })
  assert.deepEqual([...firstPage.items, ...nextPage.items].map(item => item.id), all)
  assert.deepEqual(await call('findStore', { kind: 'service', materialId: 'sample_published' }), { storeId: created.published.id })
  assert.deepEqual(await call('findStore', { kind: 'service', materialId: 'demo_service' }), { storeId })
  assert.deepEqual(await call('findStore', { kind: 'service', materialId: 'sample_draft' }), {})
  await assert.rejects(call('setStoreReviewAvailability', { storeId, expectedRevision: 1, state: 'paused' }, 'admin'), { code: 'CONFLICT' })
  await call('setStoreReviewAvailability', { storeId: created.published.id, expectedRevision: 1, state: 'withdrawn' }, 'admin')
  assert.deepEqual(await call('findStore', { kind: 'service', materialId: 'sample_published' }), {})
  assert.equal((await call('listManagedStores', { state: 'withdrawn' }, 'admin')).items.length, 2)
})

test('community API dispatch resolves trusted actor, normal post stays independent and privacy processing removes shop rows', async () => {
  const db = memoryDb()
  const api = createApi(db, { moderation: { check: async () => 'pass' }, shops: { preview: true, seedStores: stores } })
  const call = (action, input, actor = 'owner') => api({ action, input }, `synthetic_${actor}`)
  async function data(...args) {
    const result = await call(...args)
    assert.equal(result.ok, true, result.error?.message)
    return result.data
  }
  assert.equal((await data('shops', { op: 'getStore', storeId }, 'guest')).canWrite, false)
  assert.equal((await call('shops', { op: 'submit', storeId, score: 3, content: '合成体验', openid: 'synthetic_owner', expectedRevision: 0, requestId: 'guest_fake' }, 'guest')).error.code, 'ACCOUNT_REQUIRED')
  await data('activateMyCommunityAccount', { confirm: true })
  const scored = await data('shops', { op: 'submit', storeId, score: 3, content: '合成体验', expectedRevision: 0, requestId: 'scored' })
  assert.deepEqual((await data('shops', { op: 'listMine' })).items.map(item => item.id), [scored.id])
  await data('activateMyCommunityAccount', { confirm: true }, 'other')
  assert.deepEqual((await data('shops', { op: 'listMine' }, 'other')).items, [])
  assert.equal((await call('shops', { op: 'listMine' }, 'guest')).error.code, 'ACCOUNT_REQUIRED')
  const post = await data('createPost', { category: 'dynamic', storeId, content: '合成普通探店帖', clientRequestId: 'ordinary' })
  assert.deepEqual(post.linkedStore, { id: storeId, name: stores[0].name })
  assert.equal((await data('getPost', { postId: post.id })).linkedStore.id, storeId)
  assert.equal((await data('shops', { op: 'getStore', storeId }, 'guest')).rating.count, 1)
  assert.match(scored.id, /^review_/)
  await data('startOwnDataDeletion', { confirm: true })
  assert.equal((await data('shops', { op: 'getStore', storeId }, 'guest')).rating.count, 0)
  const closed = createApi(db, { shops: { enabled: false } })
  assert.equal((await closed({ action: 'shops', input: { op: 'getStore', storeId } }, 'synthetic_guest')).error.code, 'FEATURE_DISABLED')
  for (let operation = 0; operation < 55; operation++) {
    const { ok, data: result } = await closed({ action: 'processOwnDataDeletion', input: {} }, 'synthetic_owner')
    assert.equal(ok, true)
    if (result.state === 'absent' || result.status === 'absent')
      break
  }
  assert.equal((await db.scan('shop_reviews')).length, 0)
  assert.equal((await db.scan('shop_review_versions')).length, 0)
  assert.equal((await db.scan('shop_review_ids')).length, 0)
})
