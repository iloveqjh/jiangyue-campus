const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { userKey } = require('../lib/auth')
const { memoryDb } = require('../test-support/memory-db')

function fixture(options = {}) {
  const db = memoryDb()
  let time = 1_800_000_000_000
  const api = createApi(db, { now: () => ++time, moderation: { check: async () => 'pass' }, ...options })
  const raw = (who, action, input = {}) => api({ action, input }, who)
  const call = async (who, action, input = {}) => {
    const result = await raw(who, action, input)
    assert.equal(result.ok, true, JSON.stringify(result))
    return result.data
  }
  const enroll = who => call(who, 'activateMyCommunityAccount', { confirm: true })
  async function finish(who) {
    let state = await call(who, 'startOwnDataDeletion', { confirm: true })
    for (let tries = 0; state.hasMore && tries < 200; tries++)
      state = await call(who, 'processOwnDataDeletion')
    assert.equal(state.status, 'absent')
    return state
  }
  return { db, api, raw, call, enroll, finish }
}

test('privacy actions trust context, require explicit enrollment and never rebuild absent accounts', async () => {
  const f = fixture()
  assert.deepEqual(await f.call('A', 'getOwnDataDeletionStatus'), { status: 'absent', hasMore: false })
  assert.equal((await f.raw('A', 'bootstrapCurrentUser')).error.code, 'ACCOUNT_REQUIRED')
  assert.equal((await f.raw('A', 'activateMyCommunityAccount')).error.code, 'INVALID_INPUT')
  assert.equal(f.db.collections.get('users').size, 0)
  assert.equal((await f.raw(undefined, 'getOwnDataDeletionStatus')).error.code, 'UNAUTHORIZED')
  const a = await f.enroll('A')
  const b = await f.enroll('B')
  assert.notEqual(a.publicUserId, b.publicUserId)
  assert.equal((await f.raw('B', 'startOwnDataDeletion', { confirm: false })).error.code, 'INVALID_INPUT')
  await f.call('B', 'startOwnDataDeletion', { confirm: true, openid: 'A', userId: a.publicUserId })
  assert.equal((await f.call('A', 'getOwnDataDeletionStatus')).status, 'active')
  assert.equal((await f.raw('B', 'activateMyCommunityAccount', { confirm: true })).error.code, 'ACCOUNT_DELETING')
  await f.finish('B')
  for (const action of ['getOwnDataDeletionStatus', 'processOwnDataDeletion', 'startOwnDataDeletion'])
    assert.equal((await f.call('B', action, { confirm: true })).status, 'absent')
  assert.equal((await f.raw('B', 'bootstrapCurrentUser')).error.code, 'ACCOUNT_REQUIRED')
  assert.equal(await f.db.get('users', userKey('B')), undefined)
  const renewed = await f.enroll('B')
  assert.notEqual(renewed.publicUserId, b.publicUserId)
})

test('community startup, feed and inbox reads do not depend on account write transactions', async () => {
  const f = fixture()
  const user = await f.enroll('A')
  f.db.transaction = async () => {
    throw Object.assign(new Error('synthetic storage conflict'), { code: 'DATABASE_TRANSACTION_CONFLICT' })
  }
  assert.equal((await f.call('A', 'bootstrapCurrentUser')).publicUserId, user.publicUserId)
  assert.deepEqual((await f.call('A', 'listPosts')).items, [])
  assert.deepEqual((await f.call('A', 'listNotifications')).items, [])
  assert.equal((await f.raw('B', 'bootstrapCurrentUser')).error.code, 'ACCOUNT_REQUIRED')
  assert.equal(await f.db.get('users', userKey('B')), undefined)
})

test('account lookup failures identify the trusted action in logs without exposing user or provider data', async (t) => {
  const f = fixture()
  const log = t.mock.method(console, 'error', () => {})
  const get = f.db.get
  f.db.get = async (collection, key) => {
    if (collection === 'users' && key === userKey('A'))
      throw new Error('synthetic private database detail')
    return get(collection, key)
  }
  for (const action of ['bootstrapCurrentUser', 'listPosts', 'listNotifications']) {
    assert.deepEqual(await f.raw('A', action), {
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: '服务暂不可用。' },
    })
  }
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [
    ['communityApi account lookup failed', 'bootstrapCurrentUser'],
    ['communityApi account lookup failed', 'listPosts'],
    ['communityApi account lookup failed', 'listNotifications'],
  ])
  assert.equal((await f.raw('B', 'bootstrapCurrentUser')).error.code, 'ACCOUNT_REQUIRED')
  assert.equal(log.mock.callCount(), 3)
})

test('full deletion erases identity, history and copies while preserving other authors and campus materials', async () => {
  const f = fixture()
  const a = await f.enroll('A')
  const b = await f.enroll('B')
  await f.call('A', 'updateMyCommunityProfile', { displayName: 'Synthetic Name', major: 'Synthetic Major', className: 'Synthetic Class' })
  const own = await f.call('A', 'createPost', { category: 'help', content: 'Synthetic private original', clientRequestId: 'own' })
  await f.call('A', 'updatePost', { postId: own.id, category: 'help', content: 'Synthetic private updated', expectedRevision: 0 })
  const other = await f.call('B', 'createPost', { category: 'dynamic', content: 'Other independent post', clientRequestId: 'other' })
  const ownComment = await f.call('A', 'createComment', { postId: other.id, content: 'Synthetic own comment', clientRequestId: 'own-comment' })
  const otherComment = await f.call('B', 'createComment', { postId: own.id, content: 'Other independent comment', clientRequestId: 'other-comment' })
  await f.call('B', 'createComment', { postId: other.id, content: 'Other independent reply', replyToCommentId: ownComment.id, clientRequestId: 'reply' })
  await f.call('A', 'reportContent', { targetType: 'post', targetId: other.id, reason: 'other', detail: 'Synthetic own report' })
  await f.call('B', 'reportContent', { targetType: 'post', targetId: own.id, reason: 'other', detail: 'Other independent report' })
  await f.db.set('materialFeedback', 'feedback_synthetic', { submitterUserId: a.publicUserId, content: 'Synthetic feedback', materialId: 'material_shared' })
  await f.db.set('requests', 'req_without_created_at', { ownerUserId: a.publicUserId, kind: 'legacy', result: { content: 'Synthetic request copy' } })
  await f.db.set('requests', 'req_other_feedback_copy', { ownerUserId: b.publicUserId, kind: 'resolve-material-feedback', result: { id: 'feedback_synthetic', content: 'Synthetic feedback', result: 'Other result' } })
  await f.db.set('materialAudit', 'audit_synthetic', { materialId: 'material_shared', actorUserId: a.publicUserId, action: 'update' })
  await f.db.set('materials', 'material_shared', { content: { name: 'Shared campus information' }, createdBy: a.publicUserId })
  await f.finish('A')

  assert.equal(await f.db.get('users', userKey('A')), undefined)
  assert.equal((await f.db.get('users', userKey('B'))).publicUserId, b.publicUserId)
  assert.equal((await f.db.get('posts', other.id)).content, 'Other independent post')
  assert.equal((await f.db.get('comments', otherComment.id)).content, 'Other independent comment')
  assert.equal((await f.db.get('materials', 'material_shared')).content.name, 'Shared campus information')
  assert.equal((await f.db.get('posts', own.id)).content, '')
  assert.equal((await f.db.get('posts', own.id)).editHistory, undefined)
  assert.equal((await f.db.get('comments', ownComment.id)).author.displayName, '已删除用户')
  const snapshot = JSON.stringify([...f.db.collections].map(([name, rows]) => [name, [...rows.values()]]))
  for (const deleted of [a.publicUserId, 'Synthetic private', 'Synthetic own', 'Synthetic feedback', 'Synthetic Name', 'Synthetic Major', 'Synthetic Class'])
    assert.equal(snapshot.includes(deleted), false, `Residual data: ${deleted}`)
  assert.equal(snapshot.includes('Other independent report'), true)
})

test('batches survive transaction failure, duplicate device continuation and missing timestamps', async () => {
  const f = fixture()
  const a = await f.enroll('A')
  for (let index = 0; index < 29; index++)
    await f.db.set('requests', `req_${String(index).padStart(3, '0')}`, { ownerUserId: a.publicUserId, result: { content: 'Synthetic data' } })
  await f.call('A', 'startOwnDataDeletion', { confirm: true })
  const originalRemove = f.db.remove
  let shouldFail = true
  f.db.remove = async (...args) => {
    if (args[0] === 'requests' && shouldFail) {
      shouldFail = false
      throw new Error('Synthetic interrupted removal')
    }
    return originalRemove(...args)
  }
  let sawFailure = false
  for (let count = 0; count < 50; count++) {
    const result = await f.raw('A', 'processOwnDataDeletion')
    if (!result.ok) {
      assert.equal(result.error.code, 'INTERNAL_ERROR')
      sawFailure = true
      break
    }
  }
  assert.equal(sawFailure, true)
  assert.equal(f.db.collections.get('requests').size, 29)
  const before = await f.call('A', 'getOwnDataDeletionStatus')
  const pair = await Promise.all([f.call('A', 'processOwnDataDeletion'), f.call('A', 'processOwnDataDeletion')])
  assert.ok(pair.every(state => state.processed === before.processed + 12))
  await f.finish('A')
  assert.equal(f.db.collections.get('requests').size, 0)
})

test('in-flight moderated writes cannot recreate data after deletion starts', async () => {
  let unblock
  let entered
  const barrier = new Promise((resolve) => {
    entered = resolve
  })
  const moderation = { check: async () => {
    entered()
    await new Promise((resolve) => {
      unblock = resolve
    })
    return 'pass'
  } }
  const f = fixture({ moderation })
  await f.enroll('A')
  const pending = f.raw('A', 'createPost', { category: 'dynamic', content: 'Synthetic race', clientRequestId: 'race' })
  await barrier
  await f.call('A', 'startOwnDataDeletion', { confirm: true })
  unblock()
  assert.equal((await pending).error.code, 'ACCOUNT_DELETING')
  for (const [action, input] of [['updateMyCommunityProfile', { displayName: 'Synthetic' }], ['listPosts', {}], ['deleteNotifications', { ids: [] }]])
    assert.equal((await f.raw('A', action, input)).error.code, 'ACCOUNT_DELETING')
  await f.finish('A')
  assert.equal(f.db.collections.get('posts')?.size || 0, 0)
})

test('single content deletion erases copies and keeps foreign independent content and authorization', async () => {
  const f = fixture()
  await f.enroll('A')
  await f.enroll('B')
  const own = await f.call('A', 'createPost', { category: 'dynamic', content: 'Synthetic original', clientRequestId: 'single' })
  await f.call('A', 'updatePost', { postId: own.id, category: 'dynamic', content: 'Synthetic edited', expectedRevision: 0 })
  const comment = await f.call('B', 'createComment', { postId: own.id, content: 'Other independent comment', clientRequestId: 'c-single' })
  await f.call('B', 'reportContent', { targetType: 'post', targetId: own.id, reason: 'other', detail: 'Other independent report' })
  assert.equal((await f.raw('B', 'deletePost', { postId: own.id })).error.code, 'FORBIDDEN')
  await f.call('A', 'deletePost', { postId: own.id })
  await f.call('A', 'deletePost', { postId: own.id })
  assert.equal((await f.db.get('posts', own.id)).editHistory, undefined)
  assert.equal((await f.db.get('posts', own.id)).author.displayName, '已删除用户')
  assert.equal((await f.db.get('comments', comment.id)).content, 'Other independent comment')
  for (const row of f.db.collections.get('notifications').values())
    assert.equal(row.postPreview, '')
  for (const row of f.db.collections.get('reports').values()) {
    assert.equal(row.targetPreview, '')
    assert.equal(row.detail, 'Other independent report')
  }
  assert.equal((await f.raw('A', 'createPost', { category: 'dynamic', content: 'Synthetic original', clientRequestId: 'single' })).error.code, 'POST_DELETED')
})

test('single comment and inbox deletion removes retained author, preview and notification documents', async () => {
  const f = fixture()
  await f.enroll('A')
  await f.enroll('B')
  const post = await f.call('A', 'createPost', { category: 'dynamic', content: 'Shared post', clientRequestId: 'p-inbox' })
  const comment = await f.call('B', 'createComment', { postId: post.id, content: 'Synthetic comment', clientRequestId: 'c-inbox' })
  const inbox = await f.call('A', 'listNotifications')
  assert.equal((await f.raw('A', 'deleteComment', { commentId: comment.id })).error.code, 'FORBIDDEN')
  await f.call('B', 'deleteNotifications', { ids: [inbox.items[0].id] })
  assert.ok(await f.db.get('notifications', inbox.items[0].id))
  await f.call('B', 'deleteComment', { commentId: comment.id })
  const row = await f.db.get('notifications', inbox.items[0].id)
  assert.equal(row.preview, '')
  assert.equal(row.actor.displayName, '已删除用户')
  await f.call('A', 'deleteNotifications', { ids: [row._id] })
  await f.call('A', 'deleteNotifications', { ids: [row._id] })
  assert.equal(await f.db.get('notifications', row._id), undefined)
})

test('large single deletions expose resumable progress, retain ownership and never claim partial cleanup success', async () => {
  const f = fixture()
  const a = await f.enroll('A')
  await f.enroll('B')
  const post = await f.call('A', 'createPost', { category: 'dynamic', content: 'Synthetic bounded deletion', clientRequestId: 'bounded' })
  for (let index = 0; index < 160; index++) {
    await f.db.set('notifications', `notice_${String(index).padStart(3, '0')}`, {
      postId: post.id,
      postPreview: 'Synthetic bounded deletion',
      recipientUserId: a.publicUserId,
      preview: 'Other independent comment',
      actor: { publicUserId: 'user_other' },
    })
  }
  const partial = await f.raw('A', 'deletePost', { postId: post.id })
  assert.equal(partial.error.code, 'DELETION_IN_PROGRESS')
  assert.equal((await f.db.get('posts', post.id)).content, '')
  assert.ok((await f.db.get('posts', post.id)).contentDeletion)
  assert.equal((await f.raw('B', 'deletePost', { postId: post.id })).error.code, 'FORBIDDEN')
  await f.call('A', 'deletePost', { postId: post.id })
  assert.equal((await f.db.get('posts', post.id)).contentDeletion, undefined)
  for (const row of f.db.collections.get('notifications').values()) {
    assert.equal(row.postPreview, '')
    assert.equal(row.preview, 'Other independent comment')
  }
})

test('pending replies cannot reintroduce an erased author or notification after full deletion', async () => {
  const f = fixture()
  await f.enroll('A')
  await f.enroll('B')
  const post = await f.call('B', 'createPost', { category: 'dynamic', content: 'Other post', clientRequestId: 'reply-post' })
  const comment = await f.call('A', 'createComment', { postId: post.id, content: 'Synthetic target', clientRequestId: 'reply-target' })
  let release
  let entered
  const gate = new Promise((resolve) => {
    entered = resolve
  })
  const pendingApi = createApi(f.db, { moderation: { check: async () => {
    entered()
    await new Promise((resolve) => {
      release = resolve
    })
    return 'pass'
  } } })
  const pending = pendingApi({ action: 'createComment', input: { postId: post.id, replyToCommentId: comment.id, content: 'Other pending reply', clientRequestId: 'pending-reply' } }, 'B')
  await gate
  await f.finish('A')
  release()
  assert.equal((await pending).error.code, 'NOT_FOUND')
  assert.equal((await f.call('B', 'listComments', { postId: post.id })).items.some(row => row.content === 'Other pending reply'), false)
})

test('copying reply and report targets fences their source documents in the transaction write set', async () => {
  const f = fixture()
  await f.enroll('A')
  await f.enroll('B')
  const post = await f.call('B', 'createPost', { category: 'dynamic', content: 'Other post', clientRequestId: 'fence-post' })
  const target = await f.call('A', 'createComment', { postId: post.id, content: 'Synthetic target', clientRequestId: 'fence-comment' })
  const writes = []
  const original = f.db.transaction
  f.db.transaction = operation => original(tx => operation({
    ...tx,
    async set(collection, id, row) {
      writes.push(`${collection}:${id}`)
      return tx.set(collection, id, row)
    },
  }))
  await f.call('B', 'createComment', { postId: post.id, replyToCommentId: target.id, content: 'Other reply', clientRequestId: 'fence-reply' })
  assert.ok(writes.includes(`comments:${target.id}`))
  assert.ok(writes.includes(`posts:${post.id}`))
  writes.length = 0
  await f.call('B', 'reportContent', { targetType: 'comment', targetId: target.id, reason: 'other' })
  assert.ok(writes.includes(`comments:${target.id}`))
})

test('fifty notification removals stay below the transaction operation limit and preserve other inboxes', async () => {
  const f = fixture()
  const a = await f.enroll('A')
  const b = await f.enroll('B')
  const ids = []
  for (let index = 0; index < 50; index++) {
    const id = `notice_${index}`
    ids.push(id)
    await f.db.set('notifications', id, { recipientUserId: index === 49 ? b.publicUserId : a.publicUserId, preview: 'Synthetic notice' })
  }
  await f.call('A', 'deleteNotifications', { ids })
  assert.equal(f.db.collections.get('notifications').size, 1)
  assert.equal((await f.db.get('notifications', 'notice_49')).recipientUserId, b.publicUserId)
})

test('deleting a former maintainer clears resolution copies and editor metadata without erasing other submissions', async () => {
  const f = fixture()
  const a = await f.enroll('A')
  const b = await f.enroll('B')
  await f.db.set('users', userKey('A'), { ...await f.db.get('users', userKey('A')), role: 'admin' })
  const post = await f.call('B', 'createPost', { category: 'dynamic', content: 'Other original post', clientRequestId: 'maintainer-post' })
  await f.call('A', 'updatePost', { postId: post.id, category: 'dynamic', content: 'Other maintained post', expectedRevision: 0 })
  await f.db.set('reports', 'report_resolved', {
    reporterUserId: b.publicUserId,
    targetType: 'post',
    targetId: post.id,
    detail: 'Other report detail',
    resolverUserId: a.publicUserId,
    adminNote: 'Synthetic own admin note',
    status: 'resolved',
  })
  await f.db.set('materialFeedback', 'feedback_other', {
    submitterUserId: b.publicUserId,
    content: 'Other feedback detail',
    result: 'Synthetic own resolution',
    resolverUserId: a.publicUserId,
    status: 'resolved',
  })
  await f.db.set('requests', 'req_other_copy', {
    ownerUserId: b.publicUserId,
    kind: 'material-feedback',
    result: { id: 'feedback_other', content: 'Other feedback detail', result: 'Synthetic own resolution' },
  })
  await f.finish('A')
  assert.equal((await f.db.get('posts', post.id)).content, 'Other maintained post')
  assert.equal((await f.db.get('posts', post.id)).editHistory[0].previous.content, 'Other original post')
  assert.equal((await f.db.get('reports', 'report_resolved')).detail, 'Other report detail')
  assert.equal((await f.db.get('materialFeedback', 'feedback_other')).content, 'Other feedback detail')
  const snapshot = JSON.stringify([...f.db.collections].map(([name, rows]) => [name, [...rows.values()]]))
  assert.equal(snapshot.includes(a.publicUserId), false)
  assert.equal(snapshot.includes('Synthetic own admin note'), false)
  assert.equal(snapshot.includes('Synthetic own resolution'), false)
})

test('public materials stay readable before enrollment and after deletion without exposing private or draft data', async () => {
  const f = fixture()
  await f.db.set('materials', 'material_public', { kind: 'service', state: 'published', content: { name: 'Public campus fact' }, revision: 1, createdAt: 1, updatedAt: 1 })
  await f.db.set('materials', 'material_draft', { kind: 'service', state: 'draft', content: { name: 'Unpublished draft' }, revision: 1, createdAt: 2, updatedAt: 2 })
  async function verifyPublicOnly() {
    const list = await f.call('A', 'listMaterials')
    assert.equal(list.items.length, 1)
    assert.equal(list.items[0].content.name, 'Public campus fact')
    assert.equal((await f.call('A', 'getMaterial', { materialId: 'material_public' })).material.content.name, 'Public campus fact')
    const read = (materialId, materialAvailability) => f.call('A', 'getMaterial', { materialId, materialAvailability })
    assert.deepEqual(await read('material_draft'), { state: 'withdrawn' })
    assert.deepEqual(await read('material_missing'), { state: 'not-found' })
    assert.deepEqual(await read('material_draft', 1), await read('material_missing', 1))
    assert.deepEqual(await read('material_draft', 1), { state: 'not-found' })
    for (const action of ['listManagedMaterials', 'getManagedMaterial', 'listMyMaterialFeedback', 'listMaterialFeedback', 'submitMaterialFeedback', 'createPost'])
      assert.equal((await f.raw('A', action)).error.code, 'ACCOUNT_REQUIRED')
    assert.equal(await f.db.get('users', userKey('A')), undefined)
  }
  await verifyPublicOnly()
  await f.enroll('A')
  await f.finish('A')
  await verifyPublicOnly()
  assert.equal((await f.raw(undefined, 'listMaterials')).error.code, 'UNAUTHORIZED')
  assert.equal((await f.raw(undefined, 'getMaterial', { materialId: 'material_public', materialAvailability: 1 })).error.code, 'UNAUTHORIZED')
})

test('real moderation metadata is erased together with reply links while preserving other authors content', async () => {
  const f = fixture()
  const a = await f.enroll('A')
  await f.enroll('B')
  await f.db.set('users', userKey('A'), { ...await f.db.get('users', userKey('A')), role: 'admin' })
  const post = await f.call('B', 'createPost', { category: 'dynamic', content: 'Other independent post', clientRequestId: 'moderated-post' })
  const root = await f.call('A', 'createComment', { postId: post.id, content: 'Synthetic own root', clientRequestId: 'moderated-root' })
  const reply = await f.call('B', 'createComment', { postId: post.id, replyToCommentId: root.id, content: 'Other independent reply', clientRequestId: 'moderated-reply' })
  await f.call('A', 'updatePost', { postId: post.id, category: 'dynamic', content: 'Other maintained post', expectedRevision: 0 })
  await f.call('A', 'moderateContent', { targetType: 'post', targetId: post.id, visibility: 'hidden' })
  await f.call('A', 'moderateContent', { targetType: 'comment', targetId: reply.id, visibility: 'hidden' })
  assert.equal((await f.db.get('posts', post.id)).moderatorUserId, a.publicUserId)
  assert.equal((await f.db.get('comments', reply.id)).moderatorUserId, a.publicUserId)
  assert.equal((await f.db.get('comments', reply.id)).replyToUserId, a.publicUserId)
  await f.finish('A')
  const savedPost = await f.db.get('posts', post.id)
  const savedReply = await f.db.get('comments', reply.id)
  assert.equal(savedPost.content, 'Other maintained post')
  assert.equal(savedPost.visibility, 'hidden')
  assert.equal(savedPost.moderatorUserId, undefined)
  assert.equal(savedPost.editHistory[0].editorUserId, undefined)
  assert.equal(savedReply.content, 'Other independent reply')
  assert.equal(savedReply.visibility, 'hidden')
  assert.equal(savedReply.moderatorUserId, undefined)
  assert.equal(savedReply.replyToUserId, undefined)
  const snapshot = JSON.stringify([...f.db.collections].map(([name, rows]) => [name, [...rows.values()]]))
  assert.equal(snapshot.includes(a.publicUserId), false)
})
