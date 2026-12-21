const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { clean, hash } = require('../lib/validation')
const { memoryDb } = require('../test-support/memory-db')

function data(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}
function denied(result, code = 'NOT_FOUND') {
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.error.code, code)
  assert.equal('data' in result, false)
}
async function fixture() {
  const db = memoryDb()
  let now = 1_800_000_000_000
  const options = { now: () => ++now, moderation: { check: async () => 'pass' } }
  const api = createApi(db, options)
  const call = (action, input = {}, openid = 'owner') => api({ action, input }, openid)
  for (const who of ['owner', 'sender', 'recipient', 'moderator', 'unrelated'])
    data(await call('activateMyCommunityAccount', { confirm: true }, who))
  const owner = data(await call('bootstrapCurrentUser'))
  const sender = data(await call('bootstrapCurrentUser', {}, 'sender'))
  const recipient = data(await call('bootstrapCurrentUser', {}, 'recipient'))
  const moderator = data(await call('bootstrapCurrentUser', {}, 'moderator'))
  const moderatorRow = [...db.collections.get('users').values()].find(row => row.publicUserId === moderator.publicUserId)
  await db.set('users', moderatorRow._id, { ...moderatorRow, role: 'admin' })
  const post = data(await call('createPost', { category: 'dynamic', content: '校园讨论', clientRequestId: 'post' }))
  const root = data(await call('createComment', { postId: post.id, content: '公开的回应', clientRequestId: 'root' }, 'recipient'))
  const privateInput = { postId: post.id, content: '微信 wx_only_for_you，手机号 13800000000', replyToCommentId: root.id, audience: 'private', clientRequestId: 'private' }
  return { db, api, call, owner, sender, recipient, moderator, post, root, privateInput, options }
}

test('small comment pages read each permitted source together, refill after filtering, and retain same-time boundaries', async () => {
  const f = await fixture()
  const base = await f.db.get('comments', f.root.id)
  for (let i = 0; i < 4; i++)
    await f.db.set('comments', `unavailable_${i}`, { ...base, createdAt: base.createdAt + 1, authorUserId: 'departed-account' })
  for (let i = 0; i < 5; i++)
    await f.db.set('comments', `ordinary_${i}`, { ...base })

  const limits = []
  let active = 0
  let peak = 0
  async function observe(limit, read) {
    limits.push(limit)
    active++
    peak = Math.max(peak, active)
    try {
      await new Promise(resolve => setImmediate(resolve))
      return await read()
    }
    finally { active-- }
  }
  const queryComments = f.db.commentRows
  const list = f.db.list
  f.db.commentRows = (postId, userId, options) => observe(options.limit, () => queryComments(postId, userId, options))
  f.db.list = (table, filter, options) => table === 'private_comments'
    ? observe(options.limit, () => list(table, filter, options))
    : list(table, filter, options)
  const page = cursor => f.call('listComments', { postId: f.post.id, includePrivate: true, limit: 2, cursor }, 'sender')
  let result = data(await page())
  assert.deepEqual(limits, [3, 3, 3, 50, 50, 50])
  assert.equal(peak, 3)
  const ids = result.items.map(row => row.id)
  while (result.hasMore) {
    result = data(await page(result.cursor))
    ids.push(...result.items.map(row => row.id))
  }
  assert.deepEqual(ids, [f.root.id, ...Array.from({ length: 5 }, (_, i) => `ordinary_${i}`)].sort().reverse())
})

test('untagged comment cursors finish the original ascending walk even when IDs tie; reopening starts newest first', async () => {
  const f = await fixture()
  const base = await f.db.get('comments', f.root.id)
  const time = base.createdAt + 1
  for (const id of ['comment_A', 'comment_B', 'comment_a', 'comment_z'])
    await f.db.set('comments', id, { ...base, createdAt: time })
  const list = cursor => f.call('listComments', { postId: f.post.id, limit: 1, cursor })
  const legacy = Buffer.from(JSON.stringify({ time, id: 'comment_A' })).toString('base64url')
  let page = data(await list(legacy))
  const seen = page.items.map(item => item.id)
  while (page.hasMore) {
    assert.ok(!page.cursor.startsWith('newest.'))
    page = data(await list(page.cursor))
    seen.push(...page.items.map(item => item.id))
  }
  assert.deepEqual(seen, ['comment_B', 'comment_a', 'comment_z'])
  const fresh = data(await list())
  assert.equal(fresh.items[0].id, 'comment_z')
  await f.db.set('comments', 'comment_new', { ...base, createdAt: time + 1 })
  const next = data(await list(fresh.cursor))
  assert.equal(next.items[0].id, 'comment_a')
  assert.equal(data(await list()).items[0].id, 'comment_new')
  denied(await list('newest.'), 'INVALID_INPUT')
})

test('a capped newest-first scan preserves its direction across an empty page', async () => {
  const f = await fixture()
  const base = await f.db.get('comments', f.root.id)
  for (let i = 1; i <= 460; i++)
    await f.db.set('comments', `unreadable_${i}`, { ...base, createdAt: base.createdAt + i, authorUserId: 'departed-account' })
  const list = cursor => f.call('listComments', { postId: f.post.id, limit: 1, cursor })
  const first = data(await list())
  assert.deepEqual(first.items, [])
  assert.equal(first.hasMore, true)
  assert.match(first.cursor, /^newest\./)
  const next = data(await list(first.cursor))
  assert.deepEqual(next.items.map(item => item.id), [f.root.id])
  assert.equal(next.hasMore, false)
})

test('notification hydration starts post, public reply and private reply reads in one phase', async () => {
  const f = await fixture()
  data(await f.call('createPrivateComment', f.privateInput, 'sender'))
  data(await f.call('createComment', { postId: f.post.id, replyToCommentId: f.root.id, content: '普通回复', clientRequestId: 'public-reply' }, 'sender'))
  const tables = []
  let active = 0
  let peak = 0
  const getMany = f.db.getMany
  f.db.getMany = async (table, ids) => {
    if (!ids.length)
      return []
    tables.push(table)
    active++
    peak = Math.max(peak, active)
    try {
      await new Promise(resolve => setImmediate(resolve))
      return await getMany(table, ids)
    }
    finally { active-- }
  }
  const result = data(await f.call('listNotifications', {}, 'recipient'))
  assert.equal(result.items.length, 2)
  assert.equal(result.unreadCount, 2)
  assert.deepEqual(tables.sort(), ['comments', 'posts', 'private_comments'])
  assert.equal(peak, 3)
})

test('private replies are readable only by their two participants, including deep links and reports', async () => {
  const f = await fixture()
  const reply = data(await f.call('createPrivateComment', { ...f.privateInput, privateRecipientUserId: f.owner.publicUserId, recipientUserId: f.owner.publicUserId }, 'sender'))
  assert.equal(reply.audience, 'private')
  assert.equal(reply.recipientUserId, f.recipient.publicUserId)
  for (const openid of ['sender', 'recipient']) {
    assert.equal(data(await f.call('getComment', { includePrivate: true, commentId: reply.id }, openid)).content, f.privateInput.content)
    assert.equal(data(await f.call('listComments', { includePrivate: true, postId: f.post.id }, openid)).items.some(row => row.id === reply.id), true)
  }
  for (const openid of ['owner', 'moderator', 'unrelated']) {
    denied(await f.call('getComment', { includePrivate: true, commentId: reply.id }, openid))
    denied(await f.call('reportContent', { targetType: 'comment', targetId: reply.id, reason: 'privacy' }, openid))
    denied(await f.call('createPrivateComment', { postId: f.post.id, content: '猜到标识也不能回复', replyToCommentId: reply.id, audience: 'private', clientRequestId: `guessed-${openid}` }, openid))
    assert.deepEqual(data(await f.call('listComments', { includePrivate: true, postId: f.post.id }, openid)).items.map(row => row.id), [f.root.id])
  }
  const report = data(await f.call('reportContent', { targetType: 'comment', targetId: reply.id, reason: 'privacy' }, 'recipient'))
  assert.equal(report.created, true)
  const queue = data(await f.call('listReports', {}, 'moderator'))
  assert.equal(queue.items[0].target.preview, f.privateInput.content)
  assert.equal((await f.db.get('reports', queue.items[0].id)).targetPreview, '')
  denied(await f.call('getComment', { includePrivate: true, commentId: reply.id }, 'moderator'))
})

test('private sends cannot fall through the public write or storage paths', async () => {
  const f = await fixture()
  denied(await f.call('createComment', f.privateInput, 'sender'), 'INVALID_INPUT')
  denied(await f.call('createPrivateComment', { ...f.privateInput, audience: 'public' }, 'sender'), 'INVALID_INPUT')
  const reply = data(await f.call('createPrivateComment', f.privateInput, 'sender'))
  assert.equal(await f.db.get('comments', reply.id), undefined)
  assert.equal((await f.db.get('private_comments', reply.id)).content, f.privateInput.content)
  // A client without private-reply UI must only get public comments, even as a participant.
  denied(await f.call('getComment', { commentId: reply.id }, 'recipient'))
  assert.deepEqual(data(await f.call('listComments', { postId: f.post.id }, 'recipient')).items.map(row => row.id), [f.root.id])
  const later = data(await f.call('createComment', { postId: f.post.id, content: '之后的公开评论', clientRequestId: 'later' }))
  const first = data(await f.call('listComments', { includePrivate: true, postId: f.post.id, limit: 1 }, 'recipient'))
  const second = data(await f.call('listComments', { includePrivate: true, postId: f.post.id, limit: 1, cursor: first.cursor }, 'recipient'))
  const third = data(await f.call('listComments', { includePrivate: true, postId: f.post.id, limit: 1, cursor: second.cursor }, 'recipient'))
  assert.deepEqual([first.items[0].id, second.items[0].id, third.items[0].id], [later.id, reply.id, f.root.id])
  assert.equal(third.hasMore, false)
  assert.deepEqual(data(await f.call('listComments', { includePrivate: true, postId: f.post.id }, 'unrelated')).items.map(row => row.id), [later.id, f.root.id])
})

test('top-level private replies derive the post author and private notification previews never contain content', async () => {
  const f = await fixture()
  const content = '只发给楼主的微信号 private_wx'
  const reply = data(await f.call('createPrivateComment', { postId: f.post.id, content, audience: 'private', privateRecipientUserId: f.recipient.publicUserId, clientRequestId: 'top-private' }, 'sender'))
  assert.equal(reply.recipientUserId, f.owner.publicUserId)
  denied(await f.call('getComment', { includePrivate: true, commentId: reply.id }, 'recipient'))
  const notice = data(await f.call('listNotifications')).items.find(row => row.commentId === reply.id)
  assert.equal(notice.privateComment, true)
  assert.equal(notice.preview, '收到一条仅你们双方可见的回复')
  assert.equal(JSON.stringify(notice).includes('private_wx'), false)
  const stored = await f.db.get('notifications', notice.id)
  assert.equal('preview' in stored, false)
  assert.equal(JSON.stringify(stored).includes(content), false)
  assert.equal(data(await f.call('getPost', { postId: f.post.id })).commentCount, 1)
  denied(await f.call('createPrivateComment', { postId: f.post.id, content: '给自己的私密评论', audience: 'private', clientRequestId: 'self-private' }), 'INVALID_INPUT')
})

test('continuations retain the same pair and inherit privacy even when replying to your own private reply', async () => {
  const f = await fixture()
  const first = data(await f.call('createPrivateComment', f.privateInput, 'sender'))
  const second = data(await f.call('createPrivateComment', { postId: f.post.id, content: '已收到', replyToCommentId: first.id, clientRequestId: 'private-next' }, 'recipient'))
  assert.equal(second.audience, 'private')
  assert.equal(second.recipientUserId, f.sender.publicUserId)
  const selfContinuation = data(await f.call('createPrivateComment', { postId: f.post.id, content: '我再补充一下', replyToCommentId: first.id, audience: 'private', privateRecipientUserId: f.owner.publicUserId, clientRequestId: 'private-self-next' }, 'sender'))
  assert.equal(selfContinuation.recipientUserId, f.recipient.publicUserId)
  denied(await f.call('createComment', { postId: f.post.id, content: '试图转公开', replyToCommentId: second.id, audience: 'public', clientRequestId: 'no-public' }, 'sender'), 'CONFLICT')
  assert.equal(data(await f.call('getPost', { postId: f.post.id })).commentCount, 1)
  const notices = data(await f.call('listNotifications', {}, 'recipient')).items
  assert.equal(notices.filter(row => row.privateComment).length, 2)
  assert.equal(notices.every(row => !JSON.stringify(row).includes('wx_only_for_you')), true)
})

test('private create retries are idempotent, audience-bound, and cannot re-expose hidden or deleted content', async () => {
  const f = await fixture()
  const reply = data(await f.call('createPrivateComment', f.privateInput, 'sender'))
  assert.equal(data(await f.call('createPrivateComment', f.privateInput, 'sender')).id, reply.id)
  denied(await f.call('createComment', { ...f.privateInput, audience: 'public' }, 'sender'), 'CONFLICT')
  assert.equal(f.db.collections.get('comments').size, 1)
  assert.equal(f.db.collections.get('private_comments').size, 1)
  assert.equal(f.db.collections.get('notifications').size, 2)
  data(await f.call('moderateContent', { targetType: 'comment', targetId: reply.id, visibility: 'hidden' }, 'moderator'))
  denied(await f.call('createPrivateComment', f.privateInput, 'sender'))
  assert.equal(data(await f.call('getComment', { includePrivate: true, commentId: reply.id }, 'recipient')).unavailable, true)
  denied(await f.call('getComment', { includePrivate: true, commentId: reply.id }))
  data(await f.call('moderateContent', { targetType: 'comment', targetId: reply.id, visibility: 'active' }, 'moderator'))
  assert.equal(data(await f.call('createPrivateComment', f.privateInput, 'sender')).id, reply.id)
  data(await f.call('deleteComment', { commentId: reply.id }, 'sender'))
  denied(await f.call('createPrivateComment', f.privateInput, 'sender'))
  assert.equal(data(await f.call('getComment', { includePrivate: true, commentId: reply.id }, 'recipient')).content, '该评论已不可见')
  denied(await f.call('getComment', { includePrivate: true, commentId: reply.id }, 'moderator'))
})

test('private hide, restore, report resolution and deletion never alter public comment counts', async () => {
  const f = await fixture()
  const reply = data(await f.call('createPrivateComment', f.privateInput, 'sender'))
  const checked = []
  f.options.moderation.check = async (input) => {
    checked.push(input)
    return 'pass'
  }
  const before = await f.db.get('private_comments', reply.id)
  for (const visibility of ['hidden', 'active']) {
    data(await f.call('moderateContent', { targetType: 'comment', targetId: reply.id, visibility }, 'moderator'))
    assert.equal(data(await f.call('getPost', { postId: f.post.id })).commentCount, 1)
    const notice = data(await f.call('listNotifications', {}, 'recipient')).items[0]
    assert.equal(notice.preview, visibility === 'active' ? '收到一条仅你们双方可见的回复' : '原评论已不可见')
  }
  assert.deepEqual(checked, [{ kind: 'reply', openid: 'sender', content: f.privateInput.content }])
  const restored = await f.db.get('private_comments', reply.id)
  for (const field of ['audience', 'authorUserId', 'privateRecipientUserId', 'privateRecipientAccountKey', 'rootCommentId', 'parentCommentId', 'replyToCommentId', 'replyToUserId'])
    assert.equal(restored[field], before[field])
  denied(await f.call('getComment', { includePrivate: true, commentId: reply.id }, 'moderator'))
  assert.equal(data(await f.call('getComment', { includePrivate: true, commentId: reply.id }, 'recipient')).content, f.privateInput.content)
  data(await f.call('reportContent', { targetType: 'comment', targetId: reply.id, reason: 'privacy' }, 'recipient'))
  const report = data(await f.call('listReports', {}, 'moderator')).items[0]
  data(await f.call('resolveReport', { reportId: report.id, action: 'hide' }, 'moderator'))
  assert.equal(data(await f.call('getPost', { postId: f.post.id })).commentCount, 1)
  data(await f.call('moderateContent', { targetType: 'comment', targetId: reply.id, visibility: 'active' }, 'moderator'))
  data(await f.call('deleteComment', { commentId: reply.id }, 'sender'))
  data(await f.call('deleteComment', { commentId: reply.id }, 'sender'))
  assert.equal(data(await f.call('getPost', { postId: f.post.id })).commentCount, 1)
})

test('unrelated legacy private rows are query-filtered and never become a public pagination cursor', async () => {
  const f = await fixture()
  const template = await f.db.get('comments', f.root.id)
  for (let index = 0; index < 501; index++) {
    await f.db.set('comments', `hidden_${index}`, { ...template, audience: 'private', authorUserId: f.sender.publicUserId, privateRecipientUserId: f.recipient.publicUserId, createdAt: template.createdAt + index + 1, content: '不能发给其他同学' })
  }
  await f.db.set('comments', 'last_public', { ...template, content: '最后的公开评论', createdAt: template.createdAt + 502 })
  const originalList = f.db.list
  let reads = 0
  f.db.list = async (...args) => {
    if (args[0] === 'comments')
      reads++
    return originalList(...args)
  }
  const first = data(await f.call('listComments', { includePrivate: true, postId: f.post.id, limit: 1 }))
  assert.deepEqual(first.items.map(row => row.id), ['last_public'])
  assert.equal(first.hasMore, true)
  assert.equal(reads, 1)
  assert.match(first.cursor, /^newest\./)
  assert.deepEqual(JSON.parse(Buffer.from(first.cursor.slice('newest.'.length), 'base64url').toString()), { time: template.createdAt + 502, id: 'last_public' })
  const second = data(await f.call('listComments', { includePrivate: true, postId: f.post.id, limit: 1, cursor: first.cursor }))
  assert.deepEqual(second.items.map(row => row.id), [f.root.id])
  assert.equal(second.hasMore, false)
  const cursorAfterRoot = Buffer.from(JSON.stringify({ time: template.createdAt, id: template._id })).toString('base64url')
  const visible = data(await f.call('listComments', { includePrivate: true, postId: f.post.id, cursor: cursorAfterRoot }))
  assert.deepEqual(visible.items.map(row => row.id), ['last_public'])
  assert.equal(visible.hasMore, false)
})

test('legacy public rows and historical idempotency digests remain readable and retry-compatible', async () => {
  const f = await fixture()
  const stored = await f.db.get('comments', f.root.id)
  delete stored.audience
  await f.db.set('comments', stored._id, stored)
  const key = `req_${hash(f.recipient.publicUserId, 'comment', 'root')}`
  const request = await f.db.get('requests', key)
  assert.equal(request.digest, hash(clean({ postId: f.post.id, content: stored.content })))
  for (const audience of [undefined, 'public']) {
    const retried = data(await f.call('createComment', { postId: f.post.id, content: stored.content, audience, clientRequestId: 'root' }, 'recipient'))
    assert.equal(retried.id, f.root.id)
    assert.equal(retried.audience, 'public')
    assert.equal('recipientUserId' in retried, false)
  }
  assert.equal(data(await f.call('getComment', { includePrivate: true, commentId: f.root.id }, 'unrelated')).content, stored.content)
  assert.equal(data(await f.call('getPost', { postId: f.post.id })).commentCount, 1)
})

test('target visibility and pair permissions are rechecked after moderation and notification hydration', async () => {
  const f = await fixture()
  const api = createApi(f.db, { ...f.options, moderation: { check: async () => {
    const root = await f.db.get('comments', f.root.id)
    await f.db.set('comments', root._id, { ...root, visibility: 'hidden' })
    return 'pass'
  } } })
  denied(await api({ action: 'createPrivateComment', input: f.privateInput }, 'sender'))
  assert.equal(f.db.collections.get('comments').size, 1)
  const root = await f.db.get('comments', f.root.id)
  await f.db.set('comments', root._id, { ...root, visibility: 'active' })
  const reply = data(await f.call('createPrivateComment', f.privateInput, 'sender'))
  const notification = [...f.db.collections.get('notifications').values()].find(row => row.commentId === reply.id)
  await f.db.set('notifications', notification._id, { ...notification, recipientUserId: f.owner.publicUserId })
  const wrongRecipientNotice = data(await f.call('listNotifications')).items.find(row => row.id === notification._id)
  assert.equal(wrongRecipientNotice.preview, '原评论已不可见')
  assert.equal(JSON.stringify(wrongRecipientNotice).includes('wx_only_for_you'), false)
})
