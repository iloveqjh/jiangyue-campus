const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { memoryDb } = require('../test-support/memory-db')

function success(response) {
  assert.equal(response.ok, true)
  return response.data
}

async function fixture() {
  const db = memoryDb()
  let enter
  let finish
  const waiting = new Promise((resolve) => {
    enter = resolve
  })
  const answer = new Promise((resolve) => {
    finish = resolve
  })
  let hold = false
  let moderationCalls = 0
  const api = createApi(db, { moderation: {
    async check(input) {
      moderationCalls++
      if (!hold)
        return 'pass'
      hold = false
      enter(input)
      return answer
    },
  } })
  const call = (openid, action, input = {}) => api({ action, input }, openid)
  const users = {}
  for (const openid of ['author', 'reader', 'admin-a', 'admin-b']) {
    users[openid] = success(await call(openid, 'activateMyCommunityAccount', { confirm: true }))
    if (openid.startsWith('admin-')) {
      const row = [...db.collections.get('users').values()].find(user => user.openid === openid)
      await db.set('users', row._id, { ...row, role: 'admin' })
    }
  }
  const post = success(await call('author', 'createPost', { category: 'dynamic', content: '合成帖子', clientRequestId: 'post' }))
  const comment = success(await call('reader', 'createComment', { postId: post.id, content: '合成评论', clientRequestId: 'comment' }))
  const privateComment = success(await call('reader', 'createPrivateComment', { postId: post.id, content: '合成私密回复', audience: 'private', clientRequestId: 'private' }))
  async function report(targetType, targetId) {
    assert.deepEqual(success(await call('reader', 'reportContent', { targetType, targetId, reason: 'spam' })), { created: true, status: 'open' })
    return success(await call('admin-a', 'listReports')).items.find(row => row.targetId === targetId).id
  }
  function holdNextCheck() {
    hold = true
  }
  return { db, call, users, post, comment, privateComment, report, waiting, finish, hold: holdNextCheck, calls: () => moderationCalls }
}

for (const [mode, subject] of [['direct', 'post'], ['direct', 'comment'], ['report', 'privateComment']]) {
  test(`P1-1 a newer ${mode} hide fences a pending restore of an already hidden ${subject}`, async () => {
    const f = await fixture()
    const targetType = subject === 'post' ? 'post' : 'comment'
    const targetId = f[subject].id
    const collection = targetType === 'post' ? 'posts' : subject === 'privateComment' ? 'private_comments' : 'comments'
    const reportId = mode === 'report' ? await f.report(targetType, targetId) : undefined
    const target = { targetType, targetId }
    success(await f.call('admin-a', 'moderateContent', { ...target, visibility: 'hidden' }))
    const hidden = await f.db.get(collection, targetId)
    const postBefore = await f.db.get('posts', f.post.id)

    f.hold()
    const restoring = f.call('admin-a', 'moderateContent', { ...target, visibility: 'active' })
    const checked = await f.waiting
    assert.equal(checked.content, hidden.content)
    assert.equal(checked.openid, subject === 'post' ? 'author' : 'reader')
    if (reportId) {
      const result = success(await f.call('admin-b', 'resolveReport', { reportId, action: 'hide' }))
      assert.equal(result.resolution, 'already_hidden')
      assert.equal(result.target.visibility, 'hidden')
    }
    else {
      success(await f.call('admin-b', 'moderateContent', { ...target, visibility: 'hidden' }))
    }
    const reaffirmed = await f.db.get(collection, targetId)
    assert.equal(reaffirmed.visibility, 'hidden')
    assert.equal(reaffirmed.moderationRevision, hidden.moderationRevision + 1)
    assert.equal(reaffirmed.moderatorUserId, f.users['admin-b'].publicUserId)
    assert.equal((await f.db.get('posts', f.post.id)).commentCount, postBefore.commentCount)
    f.finish('pass')
    assert.equal((await restoring).error.code, 'CONFLICT')
    assert.deepEqual(await f.db.get(collection, targetId), reaffirmed)
    if (subject === 'privateComment') {
      assert.equal(reaffirmed.audience, 'private')
      assert.equal(reaffirmed.privateRecipientUserId, hidden.privateRecipientUserId)
      assert.equal(reaffirmed.privateRecipientAccountKey, hidden.privateRecipientAccountKey)
      assert.equal(reaffirmed.authorUserId, hidden.authorUserId)
      assert.equal((await f.call('admin-b', 'getComment', { includePrivate: true, commentId: targetId })).error.code, 'NOT_FOUND')
      assert.equal(success(await f.call('author', 'getComment', { includePrivate: true, commentId: targetId })).unavailable, true)
    }
  })
}

for (const [loser, decision] of [['hide', 'pass'], ['hide', 'error'], ['dismiss', 'pass']]) {
  test(`P1-2 a late ${loser} with note decision ${decision} conflicts with the other admin's disposition`, async () => {
    const f = await fixture()
    const reportId = await f.report('comment', f.comment.id)
    const winner = loser === 'hide' ? 'dismiss' : 'hide'
    f.hold()
    const pending = f.call('admin-a', 'resolveReport', { reportId, action: loser, adminNote: '并发处置备注' })
    assert.equal((await f.waiting).openid, 'admin-a')
    const accepted = success(await f.call('admin-b', 'resolveReport', { reportId, action: winner }))
    assert.equal(accepted.resolution, winner === 'hide' ? 'content_hidden' : 'dismissed')
    const saved = await f.db.get('reports', reportId)
    f.finish(decision)
    assert.equal((await pending).error.code, 'CONFLICT')
    assert.deepEqual(await f.db.get('reports', reportId), saved)
    assert.equal(saved.resolverUserId, f.users['admin-b'].publicUserId)
    assert.equal(saved.adminNote, '')
    assert.equal((await f.db.get('comments', f.comment.id)).visibility, winner === 'hide' ? 'hidden' : 'active')
    assert.equal((await f.db.get('posts', f.post.id)).commentCount, winner === 'hide' ? 0 : 1)
  })
}

test('P1-2 same hide replays the audit record without overwriting it or fencing a later approved restore', async () => {
  const f = await fixture()
  const reportId = await f.report('comment', f.comment.id)
  const hide = { reportId, action: 'hide' }
  f.hold()
  const pending = f.call('admin-a', 'resolveReport', { ...hide, adminNote: '迟到的备注' })
  await f.waiting
  const saved = success(await f.call('admin-b', 'resolveReport', hide))
  const hidden = await f.db.get('comments', f.comment.id)
  f.finish('pass')
  assert.deepEqual(success(await pending), { ...saved, textIssue: 'ALREADY_HANDLED' })
  assert.deepEqual(await f.db.get('comments', f.comment.id), hidden)
  assert.equal((await f.db.get('posts', f.post.id)).commentCount, 0)

  const calls = f.calls()
  assert.deepEqual(success(await f.call('admin-a', 'resolveReport', hide)), saved)
  assert.equal(f.calls(), calls)
  success(await f.call('admin-b', 'moderateContent', { targetType: 'comment', targetId: f.comment.id, visibility: 'active' }))
  assert.equal((await f.call('admin-a', 'resolveReport', hide)).error.code, 'CONFLICT')
  assert.equal((await f.db.get('comments', f.comment.id)).visibility, 'active')
  assert.equal((await f.db.get('reports', reportId)).resolverUserId, f.users['admin-b'].publicUserId)
  assert.equal((await f.db.get('posts', f.post.id)).commentCount, 1)
})

test('P1-2 a winning hide commits during a note outage and exact retries keep the original disposition', async () => {
  const f = await fixture()
  const reportId = await f.report('comment', f.comment.id)
  const input = { reportId, action: 'hide', adminNote: '未通过服务审核的备注' }
  f.hold()
  const pending = f.call('admin-a', 'resolveReport', input)
  await f.waiting
  f.finish('error')
  const resolved = success(await pending)
  assert.equal(resolved.textIssue, 'MODERATION_UNAVAILABLE')
  assert.equal(resolved.resolution, 'content_hidden')
  assert.equal(resolved.target.visibility, 'hidden')
  assert.equal((await f.db.get('reports', reportId)).adminNote, '')
  assert.equal((await f.db.get('posts', f.post.id)).commentCount, 0)
  assert.equal(success(await f.call('admin-a', 'resolveReport', input)).textIssue, 'ALREADY_HANDLED')
  assert.equal((await f.call('admin-b', 'resolveReport', { reportId, action: 'dismiss' })).error.code, 'CONFLICT')
})

test('P1-2 known exhausted storage conflicts return a safe business conflict', async () => {
  const f = await fixture()
  const reportId = await f.report('post', f.post.id)
  f.db.transaction = async () => {
    throw Object.assign(new Error('合成的底层错误细节'), { code: 'DATABASE_TRANSACTION_CONFLICT' })
  }
  const actions = [
    ['resolveReport', { reportId, action: 'hide' }],
    ['moderateContent', { targetType: 'post', targetId: f.post.id, visibility: 'hidden' }],
  ]
  for (const [action, input] of actions) {
    assert.deepEqual(await f.call('admin-b', action, input), {
      ok: false,
      error: { code: 'CONFLICT', message: '处置发生并发冲突，请刷新后重试。' },
    })
  }
})

async function assertHiddenReport(f, reportId, note, notifications) {
  const report = await f.db.get('reports', reportId)
  assert.equal(report.status, 'resolved')
  assert.equal(report.resolution, 'content_hidden')
  assert.equal(report.adminNote, note)
  assert.equal(report.resolverUserId, f.users['admin-a'].publicUserId)
  const comment = await f.db.get('comments', f.comment.id)
  assert.equal(comment.visibility, 'hidden')
  assert.equal(comment.moderationRevision, 1)
  assert.equal((await f.db.get('posts', f.post.id)).commentCount, 0)
  assert.deepEqual(f.db.collections.get('notifications'), notifications)
}

for (const [label, adminNote, outcome] of [['no note', '', 'pass'], ['approved note', '合成备注', 'pass'], ['note outage', '合成备注', 'error']]) {
  test(`P2 report disposal with ${label} commits exactly one hide`, async () => {
    const f = await fixture()
    const reportId = await f.report('comment', f.comment.id)
    const calls = f.calls()
    const notifications = structuredClone(f.db.collections.get('notifications'))
    if (outcome === 'error')
      f.hold()
    const pending = f.call('admin-a', 'resolveReport', { reportId, action: 'hide', adminNote })
    if (outcome === 'error') {
      await f.waiting
      f.finish('error')
    }
    const result = success(await pending)
    assert.equal(result.target.visibility, 'hidden')
    assert.equal(result.textIssue, outcome === 'error' ? 'MODERATION_UNAVAILABLE' : undefined)
    assert.equal(f.calls() - calls, adminNote ? 1 : 0)
    await assertHiddenReport(f, reportId, outcome === 'error' ? '' : adminNote, notifications)
  })
}

for (const [label, adminNote, failedAt] of [
  ['first and only transaction without a note', '', 1],
  ['preflight transaction with a note', '合成备注', 1],
  ['final transaction with a note', '合成备注', 2],
]) {
  test(`P2 a conflict in the ${label} aborts and retries apply the hide only once`, async (t) => {
    const f = await fixture()
    const reportId = await f.report('comment', f.comment.id)
    const before = structuredClone(f.db.collections)
    const calls = f.calls()
    const log = t.mock.method(console, 'error', () => {})
    const transaction = f.db.transaction
    let transactions = 0
    f.db.transaction = callback => transaction(async (tx) => {
      const number = ++transactions
      const result = await callback(tx)
      if (number === failedAt)
        throw Object.assign(new Error('合成的底层错误细节'), { code: 'DATABASE_TRANSACTION_CONFLICT' })
      return result
    })

    const input = { reportId, action: 'hide', adminNote }
    assert.deepEqual(await f.call('admin-a', 'resolveReport', input), {
      ok: false,
      error: { code: 'CONFLICT', message: '处置发生并发冲突，请刷新后重试。' },
    })
    assert.equal(log.mock.callCount(), 0)
    assert.equal(transactions, failedAt)
    assert.equal(f.calls() - calls, failedAt - 1)
    const actual = structuredClone(f.db.collections)
    if (failedAt === 2) {
      // Preflight already committed its attempt. The final transaction rolls back its own writes.
      const users = actual.get('users')
      const admin = [...users.values()].find(row => row.openid === 'admin-a')
      const saved = before.get('users').get(admin._id)
      const limit = admin.limits['moderation-resolution']
      assert.equal(limit.count, 1)
      assert.ok(Number.isInteger(limit.window))
      before.get('users').set(admin._id, { ...saved, limits: { ...saved.limits, 'moderation-resolution': limit } })
    }
    assert.deepEqual(actual, before, 'the failed transaction must not alter reports, visibility, counts or notifications')
    assert.equal((await f.db.get('reports', reportId)).status, 'open')
    assert.equal((await f.db.get('comments', f.comment.id)).visibility, 'active')
    assert.equal((await f.db.get('posts', f.post.id)).commentCount, 1)

    const saved = success(await f.call('admin-a', 'resolveReport', input))
    await assertHiddenReport(f, reportId, adminNote, before.get('notifications'))
    const committed = structuredClone(f.db.collections)
    const callsAfterCommit = f.calls()
    assert.deepEqual(success(await f.call('admin-a', 'resolveReport', input)), saved)
    assert.equal(f.calls(), callsAfterCommit)
    assert.deepEqual(f.db.collections, committed, 'replay preserves the original audit, count and notifications')
  })
}

for (const code of ['ECONNRESET', 'UNEXPECTED_STORAGE_FAILURE']) {
  test(`P2 preflight ${code} remains a sanitized internal failure and aborts disposal`, async (t) => {
    const f = await fixture()
    const reportId = await f.report('comment', f.comment.id)
    const before = structuredClone(f.db.collections)
    const calls = f.calls()
    const log = t.mock.method(console, 'error', () => {})
    const transaction = f.db.transaction
    let transactions = 0
    f.db.transaction = callback => transaction(async (tx) => {
      transactions++
      await callback(tx)
      throw Object.assign(new Error('合成的底层错误细节'), { code })
    })
    const result = await f.call('admin-a', 'resolveReport', { reportId, action: 'hide', adminNote: '合成备注' })
    assert.deepEqual(result, { ok: false, error: { code: 'INTERNAL_ERROR', message: '服务暂不可用。' } })
    assert.deepEqual(log.mock.calls.map(call => call.arguments), [['communityApi internal error']])
    assert.equal(transactions, 1)
    assert.equal(f.calls(), calls)
    assert.deepEqual(f.db.collections, before)
  })
}

test('P2 a role revoked before note preflight returns FORBIDDEN and leaves the report open', async () => {
  const f = await fixture()
  const reportId = await f.report('comment', f.comment.id)
  const admin = [...f.db.collections.get('users').values()].find(row => row.openid === 'admin-a')
  const before = structuredClone(f.db.collections)
  const revoked = { ...admin, role: 'user' }
  before.get('users').set(admin._id, revoked)
  const transaction = f.db.transaction
  const calls = f.calls()
  let transactions = 0
  f.db.transaction = async (callback) => {
    transactions++
    await f.db.set('users', admin._id, revoked)
    return transaction(callback)
  }
  const result = await f.call('admin-a', 'resolveReport', { reportId, action: 'hide', adminNote: '合成备注' })
  assert.equal(result.error.code, 'FORBIDDEN')
  assert.equal(transactions, 1)
  assert.equal(f.calls(), calls)
  assert.deepEqual(f.db.collections, before)
})
