const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const test = require('node:test')
const { setImmediate: nextTurn } = require('node:timers/promises')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { createProductFeedbackActions } = require('../lib/product-feedback')
const { fail } = require('../lib/validation')
const { memoryDb } = require('../test-support/memory-db')

const code = expected => error => error.code === expected
const sample = {
  category: 'bug',
  content: '隔离样本：打开某个按钮时没有反应。',
  contact: 'student-fixture@example.invalid',
  sourcePage: '/pages/profile/index',
  appVersion: '2.0.0',
  clientRequestId: 'submit',
}

async function setup(options = {}) {
  const db = memoryDb()
  let now = 1_800_000_000_000
  const account = async (name, role = 'user') => {
    const user = await activateUser(db, `fake-${name}`, ++now)
    user.role = role
    await db.set('users', user._id, user)
    return user
  }
  const a = await account('student-a')
  const b = await account('student-b')
  const first = await account('first-admin', 'admin')
  const second = await account('second-admin', 'admin')
  const actions = createProductFeedbackActions(db, {
    now: () => ++now,
    moderation: { check: async () => 'pass' },
    ...options,
  })
  return { db, actions, a, b, first, second }
}

function target(feedback, clientRequestId) {
  return { feedbackId: feedback.id, expectedRevision: feedback.revision, clientRequestId }
}

async function eraseAccount(db, user) {
  const api = createApi(db)
  async function call(action, input) {
    const answer = await api({ action, input }, user.openid)
    assert.ok(answer.ok)
    return answer.data
  }
  let result = await call('startOwnDataDeletion', { confirm: true })
  for (let page = 0; page < 100 && result.status === 'deleting'; page++)
    result = await call('processOwnDataDeletion')
  assert.equal(await db.get('users', user._id), undefined)
}

test('feedback API keeps supplements, queue summaries and assignment choices scoped to the signed-in actor', async () => {
  const { db, a, b, first, second } = await setup()
  const api = createApi(db, { moderation: { check: async () => 'pass' } })
  const call = (actor, action, input = {}) => api({ action, input }, actor.openid)
  const ticket = (await call(a, 'submitProductFeedback', sample)).data
  const extra = { ...target(ticket, 'append-detail'), content: '补充复现条件' }
  assert.equal((await call(b, 'appendProductFeedback', extra)).error.code, 'FORBIDDEN')
  const added = await call(a, 'appendProductFeedback', extra)
  assert.equal(added.data.revision, ticket.revision + 1)
  assert.deepEqual(await call(a, 'appendProductFeedback', extra), added)
  assert.deepEqual((await call(b, 'listMyProductFeedback', { ownerUserId: a.publicUserId })).data.items, [])
  assert.deepEqual((await call(a, 'listMyProductFeedback')).data.items.map(row => row.id), [ticket.id])
  for (const action of ['listProductFeedbackQueue', 'listProductFeedbackMaintainers'])
    assert.equal((await call(a, action)).error.code, 'FORBIDDEN')
  const queue = (await call(first, 'listProductFeedbackQueue', { status: 'pending' })).data
  assert.deepEqual(queue.items.map(row => row.id), [ticket.id])
  assert.equal(queue.items[0].contactMasked, '***')
  for (const value of [sample.contact, sample.content, extra.content])
    assert.ok(!JSON.stringify(queue).includes(value))
  const admins = (await call(first, 'listProductFeedbackMaintainers')).data
  assert.deepEqual(admins.items.map(row => row.id).sort(), [first.publicUserId, second.publicUserId].sort())
})

test('sixteen simultaneous copies of one feedback request use one moderation check and quota slot', async () => {
  let checks = 0
  const { actions, a, db } = await setup({
    moderation: {
      async check() {
        checks++
        return 'pass'
      },
    },
  })
  const replies = await Promise.allSettled(Array.from({ length: 16 }, () => actions.submitProductFeedback(sample, a)))
  assert.equal(replies.filter(reply => reply.status === 'fulfilled').length, 16)
  assert.equal(new Set(replies.map(reply => reply.value.id)).size, 1)
  assert.equal(checks, 1)
  assert.equal((await db.get('users', a._id)).limits['moderation-feedback'].count, 1)
  const [wrong, committed] = await Promise.allSettled([
    actions.submitProductFeedback({ ...sample, content: '同标识不同内容' }, a),
    actions.submitProductFeedback(sample, a),
  ])
  assert.equal(wrong.reason.code, 'CONFLICT')
  assert.equal(committed.value.id, replies[0].value.id)
  const newTicket = await actions.submitProductFeedback({ ...sample, clientRequestId: 'new-ticket' }, a)
  assert.notEqual(newTicket.id, replies[0].value.id)
  assert.equal(checks, 2)
})

test('two feedback instances share one moderation check and receipt across sixteen identical requests', async () => {
  const { db, a, b } = await setup()
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const checks = [0, 0]
  const instances = checks.map((_, index) => createProductFeedbackActions(db, {
    moderation: {
      async check() {
        checks[index]++
        started.resolve()
        await release.promise
        return 'pass'
      },
    },
  }))
  const responses = Promise.all(instances.flatMap(actions =>
    Array.from({ length: 8 }, () => actions.submitProductFeedback(sample, a))))
  await started.promise
  try {
    // A separate service observes the reserved digest while the provider is blocked.
    await assert.rejects(instances[1].submitProductFeedback({ ...sample, content: '同标识不同内容' }, a), code('CONFLICT'))
    const [claim] = await db.list('requests', { ownerUserId: a.publicUserId })
    assert.ok(claim.moderationClaim)
    assert.equal(claim.feedbackId, undefined)
    await eraseAccount(db, b)
    assert.deepEqual(await db.get('requests', claim._id), claim)
  }
  finally {
    release.resolve()
  }
  const saved = await responses
  assert.equal(saved.length, 16)
  assert.equal(new Set(saved.map(item => item.id)).size, 1)
  assert.equal(checks.reduce((total, count) => total + count, 0), 1)
  assert.equal((await db.get('users', a._id)).limits['moderation-feedback'].count, 1)
  assert.equal(await db.count('productFeedback', {}), 1)
})

test('a failed cross-instance moderation attempt releases the original request key for retry', async () => {
  const { db, a } = await setup()
  const now = () => 1_830_000_000_000
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  let checks = 0
  const moderation = {
    async check() {
      checks++
      if (checks === 1) {
        started.resolve()
        await release.promise
        return 'error'
      }
      return 'pass'
    },
  }
  const first = createProductFeedbackActions(db, { now, moderation })
  const second = createProductFeedbackActions(db, { now, moderation })
  const firstResult = assert.rejects(first.submitProductFeedback(sample, a), code('MODERATION_UNAVAILABLE'))
  await started.promise
  const secondResult = assert.rejects(second.submitProductFeedback(sample, a), code('MODERATION_UNAVAILABLE'))
  await nextTurn()
  release.resolve()
  await Promise.all([firstResult, secondResult])
  assert.equal(checks, 1)
  assert.equal((await db.get('users', a._id)).limits['moderation-feedback'].count, 1)
  assert.equal(await db.count('requests', {}), 0)
  assert.equal(await db.count('productFeedback', {}), 0)
  const saved = await second.submitProductFeedback(sample, a)
  assert.equal((await first.submitProductFeedback(sample, a)).id, saved.id)
  assert.equal(checks, 2)
  assert.equal((await db.get('users', a._id)).limits['moderation-feedback'].count, 2)
})

test('a replacement can take an expired review claim without the previous instance writing or removing it', async () => {
  const { db, a } = await setup()
  const started = Promise.withResolvers()
  const replacementStarted = Promise.withResolvers()
  const release = Promise.withResolvers()
  const replacementRelease = Promise.withResolvers()
  let time = 1_830_000_000_000
  const now = () => time
  const first = createProductFeedbackActions(db, {
    now,
    moderation: {
      async check() {
        started.resolve()
        await release.promise
        return 'pass'
      },
    },
  })
  const second = createProductFeedbackActions(db, {
    now,
    moderation: {
      async check() {
        replacementStarted.resolve()
        await replacementRelease.promise
        return 'pass'
      },
    },
  })
  const expired = assert.rejects(first.submitProductFeedback(sample, a), code('MODERATION_UNAVAILABLE'))
  await started.promise
  time += 65_000
  const latest = second.submitProductFeedback(sample, a)
  await replacementStarted.promise
  try {
    release.resolve()
    await expired
    assert.equal(await db.count('productFeedback', {}), 0)
    assert.equal(await db.count('requests', {}), 1)
  }
  finally {
    replacementRelease.resolve()
  }
  const saved = await latest
  assert.equal((await first.submitProductFeedback(sample, a)).id, saved.id)
  assert.equal(await db.count('productFeedback', {}), 1)
})

test('cross-instance appends are idempotent and a completed reply is not replayed to a reassigned maintainer', async () => {
  const { db, actions, a, first, second } = await setup()
  const submitted = await actions.submitProductFeedback(sample, a)
  const assigned = await actions.assignProductFeedback(target(submitted, 'assign-for-cross-instance'), first)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const readReceipt = Promise.withResolvers()
  const resumeReceipt = Promise.withResolvers()
  let appends = 0
  let replies = 0
  const moderation = {
    async check({ content }) {
      if (content === '追加条件') {
        appends++
      }
      else {
        replies++
        started.resolve()
        await release.promise
      }
      return 'pass'
    },
  }
  const primary = createProductFeedbackActions(db, { moderation })
  const peer = createProductFeedbackActions({
    ...db,
    async get(collection, key) {
      const stored = await db.get(collection, key)
      if (collection === 'requests' && stored?.kind === 'product-feedback-update' && !stored.moderationClaim) {
        readReceipt.resolve()
        await resumeReceipt.promise
      }
      return stored
    },
  }, { moderation })
  const append = { ...target(assigned, 'cross-instance-append'), content: '追加条件' }
  const [added, duplicate] = await Promise.all([primary.appendProductFeedback(append, a), peer.appendProductFeedback(append, a)])
  assert.deepEqual(added, duplicate)
  assert.equal(added.entries.length, 1)
  assert.equal(appends, 1)
  const reply = { ...target(added, 'cross-instance-reply'), status: 'replied', content: '私密回复' }
  const committed = primary.updateProductFeedback(reply, first)
  await started.promise
  const replayed = assert.rejects(peer.updateProductFeedback(reply, first), code('FORBIDDEN'))
  await nextTurn()
  release.resolve()
  try {
    const result = await committed
    await readReceipt.promise
    await actions.assignProductFeedback({ ...target(result, 'transfer-before-replay'), assigneeUserId: second.publicUserId }, first)
  }
  finally {
    resumeReceipt.resolve()
  }
  await replayed
  assert.equal(replies, 1)
  assert.equal(await db.count('notifications', { recipientUserId: a.publicUserId, feedbackId: added.id }), 1)
})

test('student data erasure removes a maintainer review claim linked to the student’s ticket', async () => {
  const { db, actions, a, first } = await setup()
  const submitted = await actions.submitProductFeedback(sample, a)
  const assigned = await actions.assignProductFeedback(target(submitted, 'assign-for-erasure'), first)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const blocked = createProductFeedbackActions(db, {
    moderation: {
      async check() {
        started.resolve()
        await release.promise
        return 'pass'
      },
    },
  })
  const input = { ...target(assigned, 'reply-during-erasure'), status: 'replied', content: '私密回复' }
  const check = assert.rejects(blocked.updateProductFeedback(input, first), code('NOT_FOUND'))
  await started.promise
  try {
    const [claim] = await db.list('requests', { kind: 'product-feedback-update' })
    assert.ok(claim.moderationClaim)
    assert.equal(claim.feedbackId, submitted.id)
    await eraseAccount(db, a)
    // The scrub has already removed the claim even though the worker is still paused.
    assert.equal(await db.get('requests', claim._id), undefined)
  }
  finally {
    release.resolve()
  }
  await check
  assert.equal(await db.count('notifications', { recipientUserId: a.publicUserId }), 0)
})

test('in-flight feedback rejects changed input and releases a failed check for a subsequent retry', async () => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  let checks = 0
  const { actions, a, db } = await setup({
    moderation: {
      async check({ content }) {
        checks++
        if (checks === 1 && content === sample.content) {
          started.resolve()
          await release.promise
          return 'error'
        }
        return 'pass'
      },
    },
  })
  const waiting = Promise.allSettled([actions.submitProductFeedback(sample, a), actions.submitProductFeedback(sample, a)])
  await started.promise
  try {
    await assert.rejects(actions.submitProductFeedback({ ...sample, content: '不同的合成请求' }, a), code('CONFLICT'))
  }
  finally { release.resolve() }
  const results = await waiting
  assert.deepEqual(results.map(result => result.reason?.code ?? result.status), ['MODERATION_UNAVAILABLE', 'MODERATION_UNAVAILABLE'])
  assert.equal(await db.count('productFeedback', {}), 0)
  assert.equal(await db.count('requests', {}), 0)
  assert.equal(checks, 1)
  const saved = await actions.submitProductFeedback(sample, a)
  assert.equal((await actions.submitProductFeedback(sample, a)).id, saved.id)
  assert.equal(checks, 2)
  assert.equal(await db.count('productFeedback', {}), 1)
})

test('two students submit privately and only the assigned active maintainer sees the original, contact and follow-up', async () => {
  const { db, actions, a, b, first, second } = await setup()
  const [mine, retry] = await Promise.all([
    actions.submitProductFeedback(sample, a),
    actions.submitProductFeedback(sample, a),
  ])
  assert.deepEqual(retry, mine)
  const theirs = await actions.submitProductFeedback({ ...sample, content: '另一个合成问题', contact: '' }, b)
  assert.notEqual(mine.id, theirs.id)
  assert.equal(mine.status, 'pending')
  assert.equal(mine.contact, sample.contact)
  const get = actor => actions.getProductFeedback({ feedbackId: mine.id }, actor)
  await assert.rejects(get(b), code('FORBIDDEN'))
  await assert.rejects(get(first), code('FORBIDDEN'))
  await assert.rejects(actions.listProductFeedbackQueue({}, b), code('FORBIDDEN'))
  const owned = await actions.listMyProductFeedback({ ownerUserId: a.publicUserId }, b)
  assert.deepEqual(owned.items.map(row => row.id), [theirs.id])
  const queue = (await actions.listProductFeedbackQueue({ status: 'pending' }, first)).items
  assert.equal(queue.length, 2)
  const item = queue.find(row => row.id === mine.id)
  assert.equal(item.contactMasked, '***')
  assert.deepEqual(Object.keys(item).sort(), ['assignedToMe', 'category', 'contactMasked', 'createdAt', 'id', 'revision', 'status', 'updatedAt'])
  await assert.rejects(actions.assignProductFeedback({ ...target(mine, 'to-student'), assigneeUserId: b.publicUserId }, first), code('FORBIDDEN'))
  const claimed = await actions.assignProductFeedback(target(mine, 'claim'), first)
  assert.equal(claimed.status, 'processing')
  assert.equal(claimed.assignedToMe, true)
  assert.equal((await get(first)).content, sample.content)
  await assert.rejects(actions.assignProductFeedback(target(claimed, 'take-other-case'), second), code('FORBIDDEN'))
  await assert.rejects(get(second), code('FORBIDDEN'))
  const transferred = await actions.assignProductFeedback({ ...target(claimed, 'transfer'), assigneeUserId: second.publicUserId }, first)
  assert.equal(transferred.assignedToMe, false)
  await assert.rejects(get(first), code('FORBIDDEN'))
  assert.equal((await get(second)).contact, sample.contact)

  const args = { ...target(transferred, 'reply'), status: 'replied', content: '已在合成环境更正。' }
  await assert.rejects(actions.updateProductFeedback(args, first), code('FORBIDDEN'))
  const replied = await actions.updateProductFeedback(args, second)
  assert.deepEqual(await actions.updateProductFeedback(args, second), replied)
  assert.equal((await get(a)).entries[0].content, args.content)
  assert.equal((await get(a)).entries[0].authorUserId, undefined)
  assert.equal((await actions.getProductFeedback({ feedbackId: theirs.id }, b)).entries.length, 0)
  const notices = await db.list('notifications', { recipientUserId: a.publicUserId }, {})
  assert.equal(notices.length, 1)
  assert.equal(notices[0].type, 'system')
  assert.equal(notices[0].feedbackId, mine.id)
  assert.equal(notices[0].readAt, null)
  assert.equal(notices[0].deleted, false)
  assert.equal(notices[0].preview, '你的意见反馈有新回复。')
  assert.ok(![sample.content, sample.contact, args.content].some(secret => JSON.stringify(notices).includes(secret)))
  const supplement = { ...target(replied, 'supplement'), content: '补充一条合成复现条件。' }
  await assert.rejects(actions.appendProductFeedback(supplement, b), code('FORBIDDEN'))
  const added = await actions.appendProductFeedback(supplement, a)
  assert.equal(added.status, 'processing')
  assert.equal((await get(second)).entries.at(-1).author, 'student')
  const closed = await actions.updateProductFeedback({ ...target(added, 'close'), status: 'closed' }, second)
  assert.equal(closed.status, 'closed')
  await assert.rejects(actions.appendProductFeedback({ ...target(closed, 'after-close'), content: '不可追加' }, a), code('CONFLICT'))
  await db.set('users', second._id, { ...second, role: 'user' })
  await assert.rejects(get(second), code('FORBIDDEN'))
  await assert.rejects(actions.updateProductFeedback(args, second), code('FORBIDDEN'))
  assert.ok(!(await db.list('requests', {}, { limit: 50 })).some(row => JSON.stringify(row).includes(sample.contact)))
})

test('private attachments bind inside the ticket transaction with a cumulative three-image limit', async () => {
  const { actions, db, a, b, first } = await setup({
    productFeedbackMedia: {
      async attach(tx, actor, feedbackId, ids) {
        for (const id of ids) {
          const asset = await tx.get('syntheticAssets', id)
          if (!asset || asset.owner !== actor.publicUserId || asset.feedbackId)
            fail('MEDIA_UNAVAILABLE', '合成附件不可用')
          await tx.set('syntheticAssets', id, { ...asset, feedbackId })
        }
      },
    },
  })
  for (const id of ['a1', 'a2', 'a3', 'a4', 'b1'])
    await db.set('syntheticAssets', id, { owner: id === 'b1' ? b.publicUserId : a.publicUserId })
  await assert.rejects(actions.submitProductFeedback({ ...sample, mediaAssetIds: ['a1', 'b1'] }, a), code('MEDIA_UNAVAILABLE'))
  assert.equal((await db.get('syntheticAssets', 'a1')).feedbackId, undefined)
  assert.equal((await actions.listMyProductFeedback({}, a)).items.length, 0)
  const initial = await actions.submitProductFeedback({ ...sample, mediaAssetIds: ['a1'] }, a)
  const fields = { ...target(initial, 'add'), content: '补充截图' }
  await assert.rejects(actions.appendProductFeedback({ ...fields, mediaAssetIds: ['a1'] }, a), code('INVALID_INPUT'))
  await assert.rejects(actions.appendProductFeedback({ ...fields, mediaAssetIds: ['a2', 'a3', 'a4'] }, a), code('INVALID_INPUT'))
  const appended = await actions.appendProductFeedback({ ...fields, mediaAssetIds: ['a2', 'a3'] }, a)
  assert.deepEqual(appended.mediaAssetIds, ['a1'])
  assert.deepEqual(appended.entries[0].mediaAssetIds, ['a2', 'a3'])
  assert.equal((await db.get('syntheticAssets', 'a3')).feedbackId, initial.id)
  assert.equal((await actions.listProductFeedbackQueue({}, first)).items[0].mediaAssetIds, undefined)
  await assert.rejects(actions.submitProductFeedback({ ...sample, mediaAssetIds: ['https://example.invalid/file'] }, b), code('INVALID_INPUT'))
})

test('request conflict, moderation, account deletion and racing administrators leave no partial records', async () => {
  let decision = 'risky'
  const { db, actions, a, first, second } = await setup({ moderation: { check: async () => decision } })
  await assert.rejects(actions.submitProductFeedback(sample, a), code('CONTENT_REJECTED'))
  assert.equal((await db.list('productFeedback', {}, {})).length, 0)
  decision = 'pass'
  await assert.rejects(actions.submitProductFeedback({ ...sample, mediaAssetIds: ['unbound'] }, a), code('MEDIA_DISABLED'))
  await assert.rejects(actions.submitProductFeedback({ ...sample, sourcePage: '/pages/profile/index?private=secret' }, a), code('INVALID_INPUT'))
  const feedback = await actions.submitProductFeedback(sample, a)
  await assert.rejects(actions.submitProductFeedback({ ...sample, appVersion: 'other' }, a), code('CONFLICT'))
  const results = await Promise.allSettled([first, second].map(manager => actions.assignProductFeedback(target(feedback, 'claim'), manager)))
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'CONFLICT')
  const manager = results[0].status === 'fulfilled' ? first : second
  const assigned = await actions.getProductFeedback({ feedbackId: feedback.id }, manager)
  decision = 'risky'
  const args = { ...target(assigned, 'reply'), status: 'replied', content: '待审核回复' }
  await assert.rejects(actions.updateProductFeedback(args, manager), code('CONTENT_REJECTED'))
  assert.equal((await db.list('notifications', {}, {})).length, 0)
  decision = 'pass'
  const set = db.set
  db.set = async (collection, id, value) => {
    await set(collection, id, value)
    if (collection === 'notifications')
      throw new Error('synthetic inbox write failure')
  }
  await assert.rejects(actions.updateProductFeedback(args, manager), /synthetic inbox write failure/)
  db.set = set
  assert.deepEqual(await actions.getProductFeedback({ feedbackId: feedback.id }, a), { ...assigned, assignedToMe: false })
  assert.equal((await db.list('notifications', {}, {})).length, 0)
  await db.set('users', a._id, { ...a, deletion: { status: 'pending' } })
  await assert.rejects(actions.getProductFeedback({ feedbackId: feedback.id }, manager), code('NOT_FOUND'))
  await assert.rejects(actions.updateProductFeedback(args, manager), code('NOT_FOUND'))
})

test('maintainer listing is admin-only, uses public identities for assignment and cursor pagination', async () => {
  const { actions, db, a, first, second } = await setup()
  await assert.rejects(actions.listProductFeedbackMaintainers({}, a), code('FORBIDDEN'))
  const page = await actions.listProductFeedbackMaintainers({ limit: 1 }, first)
  assert.deepEqual(page.items, [{ id: second.publicUserId, name: second.displayName }])
  assert.equal(JSON.parse(Buffer.from(page.cursor, 'base64url')).id, second.publicUserId)
  assert.deepEqual((await actions.listProductFeedbackMaintainers({ limit: 1, cursor: page.cursor }, first)).items, [{ id: first.publicUserId, name: first.displayName }])
  await db.set('users', second._id, { ...second, deletion: { stage: 0 } })
  const removing = await actions.listProductFeedbackMaintainers({ limit: 1 }, first)
  assert.deepEqual(removing.items, [])
  assert.deepEqual((await actions.listProductFeedbackMaintainers({ limit: 1, cursor: removing.cursor }, first)).items, [{ id: first.publicUserId, name: first.displayName }])
  await db.set('users', second._id, second)
  const submitted = await actions.submitProductFeedback(sample, a)
  const assigned = await actions.assignProductFeedback(target(submitted, 'assign'), first)
  await db.set('users', first._id, { ...first, role: 'user' })
  const recovered = await actions.assignProductFeedback(target(assigned, 'recover'), second)
  assert.equal(recovered.assigneeUserId, second.publicUserId)
  await assert.rejects(actions.getProductFeedback({ feedbackId: submitted.id }, first), code('FORBIDDEN'))
})

test('account erasure removes a maintainer’s private attribution, releases the assignment and erases student-owned feedback', async () => {
  const { db, actions, a, b, first, second } = await setup()
  const kept = await actions.submitProductFeedback(sample, b)
  const original = await actions.submitProductFeedback(sample, a)
  const assigned = await actions.assignProductFeedback(target(original, 'assign'), first)
  const replied = await actions.updateProductFeedback({ ...target(assigned, 'reply'), status: 'replied', content: '维护者私密合成说明' }, first)
  await eraseAccount(db, first)
  const available = await actions.getProductFeedback({ feedbackId: original.id }, a)
  assert.equal(available.assigneeUserId, undefined)
  assert.notEqual(available.entries[0].content, replied.entries[0].content)
  assert.ok(!JSON.stringify(await db.get('productFeedback', original.id)).includes(first.publicUserId))
  const reassigned = await actions.assignProductFeedback(target(available, 'reassign'), second)
  assert.equal(reassigned.assigneeUserId, second.publicUserId)
  await eraseAccount(db, a)
  assert.equal(await db.get('productFeedback', original.id), undefined)
  await assert.rejects(actions.getProductFeedback({ feedbackId: original.id }, second), code('NOT_FOUND'))
  assert.deepEqual(await actions.getProductFeedback({ feedbackId: kept.id }, b), kept)
})
