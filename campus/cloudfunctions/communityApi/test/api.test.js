const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')

const { memoryDb } = require('../test-support/memory-db')

function call(api, openid, action, input = {}) {
  return api({ action, input }, openid)
}
function ok(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}
function errorCode(result) {
  assert.equal(result.ok, false, JSON.stringify(result))
  return result.error.code
}
function assertNoInternalIdentity(value) {
  const serialized = JSON.stringify(value)
  for (const field of ['openid', '_openid', '_id', 'role'])
    assert.equal(serialized.includes(`"${field}"`), false, `public payload leaked ${field}`)
}
async function fixture() {
  let now = 1_800_000_000_000
  const db = memoryDb()
  const api = createApi(db, { now: () => ++now, moderation: { check: async () => 'pass' } })
  const a = ok(await call(api, 'openid-A', 'activateMyCommunityAccount', { confirm: true }))
  const b = ok(await call(api, 'openid-B', 'activateMyCommunityAccount', { confirm: true }))
  const c = ok(await call(api, 'openid-C', 'activateMyCommunityAccount', { confirm: true }))
  const post = ok(await call(api, 'openid-A', 'createPost', { category: 'help', content: '需要帮助', clientRequestId: 'post-main', authorUserId: 'fake-author' }))
  return { api, db, a, b, c, post }
}
function makeAdmin(db, publicUserId) {
  const users = db.collections.get('users')
  const row = [...users.values()].find(user => user.publicUserId === publicUserId)
  users.set(row._id, { ...row, role: 'admin' })
}

test('a page of my private replies batches the other parties and excludes revoked recipients', async () => {
  const { api, db, a, post } = await fixture()
  for (let i = 0; i < 20; i++) {
    const peer = `peer-${i}`
    await db.set('users', peer, { publicUserId: peer, ...(i === 19 && { deletion: { requestedAt: 1 } }) })
    await db.set('private_comments', `private_comment_${i}`, {
      postId: post.id,
      visibility: 'active',
      audience: 'private',
      author: a,
      authorUserId: a.publicUserId,
      privateRecipientUserId: peer,
      content: '合成回复',
      createdAt: 100 + i,
    })
  }
  const { list } = db
  let singles = 0
  db.list = (name, filter, options) => {
    if (name === 'users' && filter.publicUserId?.startsWith('peer-'))
      singles++
    return list(name, filter, options)
  }
  const input = { postId: post.id, includePrivate: true, limit: 20 }
  const page = ok(await call(api, 'openid-A', 'listComments', input))
  assert.deepEqual(page.items.map(row => row.recipientUserId), Array.from({ length: 19 }, (_, i) => `peer-${18 - i}`))
  assert.equal(singles, 0)
  assert.deepEqual(ok(await call(api, 'openid-B', 'listComments', input)).items, [])
})

test('a nearly full comment page only refills the gap and keeps the first unseen reply', async () => {
  const { api, db, b, post } = await fixture()
  const ids = []
  for (let i = 0; i < 80; i++) {
    const id = `comment_${String(i).padStart(2, '0')}`
    ids.unshift(id)
    await db.set('comments', id, {
      postId: post.id,
      visibility: 'active',
      author: b,
      authorUserId: i === 79 ? 'departed' : b.publicUserId,
      content: '合成跟帖',
      createdAt: 100,
    })
  }
  ids.shift()
  const { commentRows } = db
  const reads = []
  db.commentRows = async (...args) => {
    const batch = await commentRows(...args)
    reads.push(batch.length)
    return batch
  }
  const input = { postId: post.id, includePrivate: true }
  const first = ok(await call(api, 'openid-A', 'listComments', input))
  assert.deepEqual(reads, [21, 1])
  assert.deepEqual(first.items.map(row => row.id), ids.slice(0, 20))
  const next = ok(await call(api, 'openid-A', 'listComments', { ...input, cursor: first.cursor }))
  assert.deepEqual(next.items.map(row => row.id), ids.slice(20, 40))
})

test('a post hidden during comment author lookup closes the pending private page', async () => {
  const { api, db, post } = await fixture()
  const input = { postId: post.id, includePrivate: true }
  ok(await call(api, 'openid-B', 'createPrivateComment', { postId: post.id, content: '合成私密跟帖', clientRequestId: 'in-flight' }))
  const { accountsByPublicIds } = db
  db.accountsByPublicIds = async (...args) => {
    const rows = await accountsByPublicIds(...args)
    const current = await db.get('posts', post.id)
    await db.set('posts', post.id, { ...current, visibility: 'hidden' })
    return rows
  }
  const response = await call(api, 'openid-A', 'listComments', input)
  assert.equal(errorCode(response), 'NOT_FOUND')
  assert.equal('data' in response, false)
})

test('identical in-flight publication shares one review, releases failures and rechecks visibility', async () => {
  const { db } = await fixture()
  let checks = 0
  let verdict = 'error'
  const api = createApi(db, { moderation: { check: async () => {
    checks++
    return verdict
  } } })
  const input = { category: 'dynamic', content: '今日活动', clientRequestId: 'same-intent' }
  const post = () => call(api, 'openid-B', 'createPost', input)
  const run = () => Promise.all(Array.from({ length: 16 }, post))
  assert.ok((await run()).every(row => errorCode(row) === 'MODERATION_UNAVAILABLE'))
  assert.equal(checks, 1)
  verdict = 'pass'
  const ids = (await run()).map(row => ok(row).id)
  assert.equal(new Set(ids).size, 1)
  assert.equal(checks, 2)
  const stored = await db.get('posts', ids[0])
  await db.set('posts', ids[0], { ...stored, visibility: 'hidden' })
  assert.equal(errorCode(await post()), 'POST_HIDDEN')
  assert.equal(checks, 2)
})

test('closing a draft is scoped to its author and preserves a successful receipt', async () => {
  const { api, db, post } = await fixture()
  const input = { clientRequestId: 'post-main' }
  const close = openid => call(api, openid, 'closePostDraftRequest', input)
  assert.equal(errorCode(await close(undefined)), 'UNAUTHORIZED')
  assert.deepEqual(ok(await close('openid-A')), { status: 'published', postId: post.id })
  assert.deepEqual(ok(await close('openid-B')), { status: 'closed' })
  assert.deepEqual(ok(await close('openid-B')), { status: 'closed' })
  const replay = { ...input, category: 'help', content: post.content }
  assert.equal(ok(await call(api, 'openid-A', 'createPost', replay)).id, post.id)
  assert.equal(errorCode(await call(api, 'openid-B', 'createPost', replay)), 'CONFLICT')
  assert.equal(await db.count('posts', {}), 1)

  assert.equal(ok(await call(api, 'openid-A', 'deletePost', { postId: post.id })), null)
  assert.deepEqual(ok(await close('openid-A')), { status: 'closed' })
  assert.equal(errorCode(await call(api, 'openid-A', 'createPost', replay)), 'POST_DELETED')
})

test('closing a draft fences a late publish and a new text-only request still needs review', async () => {
  const db = memoryDb()
  let entered
  let finish
  const started = new Promise(resolve => entered = resolve)
  const held = new Promise(resolve => finish = resolve)
  const checked = []
  const api = createApi(db, { moderation: { check: async ({ content }) => {
    checked.push(content)
    if (checked.length === 1) {
      entered()
      return held
    }
    return content === 'Rejected replacement' ? 'risky' : 'pass'
  } } })
  const run = (action, input) => call(api, 'draft-owner', action, input)
  ok(await run('activateMyCommunityAccount', { confirm: true }))
  const old = { clientRequestId: 'old-draft', category: 'dynamic', content: 'Keep my original text' }
  const pending = run('createPost', { ...old, mediaAssetIds: ['old-image'] })
  await Promise.race([started, pending.then(() => assert.fail('original request did not reach text review'))])
  try {
    assert.deepEqual(ok(await run('closePostDraftRequest', { clientRequestId: old.clientRequestId })), { status: 'closed' })
  }
  finally {
    finish('pass')
  }
  assert.equal(errorCode(await pending), 'CONFLICT')
  assert.equal(await db.count('posts', {}), 0)
  assert.equal(errorCode(await run('createPost', { ...old, clientRequestId: 'blocked-text', content: 'Rejected replacement' })), 'CONTENT_REJECTED')
  const replacement = ok(await run('createPost', { ...old, clientRequestId: 'new-text' }))
  assert.equal(replacement.content, old.content)
  assert.equal(replacement.media, undefined)
  assert.deepEqual(checked, [old.content, 'Rejected replacement', old.content])
  assert.equal(await db.count('posts', {}), 1)
})

test('active notification preserves previews and navigable post data', async () => {
  const { api, a, post } = await fixture()
  const comment = ok(await call(api, 'openid-B', 'createComment', { postId: post.id, content: '真实评论预览', clientRequestId: 'comment-notice' }))
  const page = ok(await call(api, 'openid-A', 'listNotifications'))
  assert.equal(page.items.length, 1)
  assert.deepEqual(page.items[0], {
    id: page.items[0].id,
    recipientUserId: a.publicUserId,
    type: 'post_comment',
    actor: page.items[0].actor,
    postId: post.id,
    commentId: comment.id,
    preview: '真实评论预览',
    postPreview: '需要帮助',
    targetUnavailable: false,
    createdAt: page.items[0].createdAt,
  })
  assert.equal('openid' in page.items[0].actor, false)
})

test('posts, comments, and notifications paginate across the 20/21 boundary', async () => {
  const { api, post } = await fixture()
  const authors = ['openid-B', 'openid-C', 'openid-D', 'openid-E']
  for (const author of authors)
    ok(await call(api, author, 'activateMyCommunityAccount', { confirm: true }))
  for (let index = 0; index < 21; index++) {
    const author = authors[index % authors.length]
    await call(api, author, 'createPost', { category: 'dynamic', content: `分页帖子 ${index}`, clientRequestId: `page-post-${index}` })
    await call(api, author, 'createComment', { postId: post.id, content: `分页评论 ${index}`, clientRequestId: `page-comment-${index}` })
  }

  const firstPosts = ok(await call(api, 'openid-A', 'listPosts'))
  const secondPosts = ok(await call(api, 'openid-A', 'listPosts', { cursor: firstPosts.cursor }))
  assert.equal(firstPosts.items.length, 20)
  assert.equal(firstPosts.hasMore, true)
  assert.equal(secondPosts.hasMore, false)
  assert.equal(new Set([...firstPosts.items, ...secondPosts.items].map(item => item.id)).size, 22)

  const firstComments = ok(await call(api, 'openid-A', 'listComments', { postId: post.id }))
  const secondComments = ok(await call(api, 'openid-A', 'listComments', { postId: post.id, cursor: firstComments.cursor }))
  assert.equal(firstComments.items.length, 20)
  assert.equal(secondComments.items.length, 1)
  assert.equal(new Set([...firstComments.items, ...secondComments.items].map(item => item.id)).size, 21)

  const firstNotices = ok(await call(api, 'openid-A', 'listNotifications'))
  const secondNotices = ok(await call(api, 'openid-A', 'listNotifications', { cursor: firstNotices.cursor }))
  assert.equal(firstNotices.items.length, 20)
  assert.equal(secondNotices.items.length, 1)
  assert.equal(new Set([...firstNotices.items, ...secondNotices.items].map(item => item.id)).size, 21)
})

test('a mixed notification page batches account visibility and hides a disabled author', async () => {
  const { api, db, a, post } = await fixture()
  const ids = [a.publicUserId]
  for (let i = 0; i < 12; i++) {
    const from = `openid-notice-${i}`
    ids.push(ok(await call(api, from, 'activateMyCommunityAccount', { confirm: true })).publicUserId)
    ok(await call(api, from, 'createComment', { postId: post.id, content: `评论 ${i}`, clientRequestId: `comment-notice-${i}` }))
  }
  const users = db.collections.get('users')
  const disabled = [...users.values()].find(row => row.publicUserId === ids.at(-1))
  users.set(disabled._id, { ...disabled, deletion: { startedAt: 1 } })
  const list = db.list
  const lookup = db.accountsByPublicIds
  const groups = []
  let individual = 0
  db.list = (name, filter, ...args) => {
    if (name === 'users' && filter.publicUserId)
      individual++
    return list(name, filter, ...args)
  }
  db.accountsByPublicIds = (keys, ...args) => {
    groups.push(keys)
    return lookup(keys, ...args)
  }
  const { items, unreadCount } = ok(await call(api, 'openid-A', 'listNotifications'))
  assert.equal(unreadCount, 12)
  assert.equal(items[0].actor.publicUserId, 'user_deleted')
  assert.equal(items[0].preview, '原评论已不可见')
  assert.equal(items[1].preview, '评论 10')
  assertNoInternalIdentity(items)
  assert.equal(individual, 0)
  assert.equal(groups.length, 1)
  assert.deepEqual(new Set(groups[0]), new Set(ids))
})

test('notification availability follows current post and comment state', async () => {
  const { api, db, a, post } = await fixture()
  makeAdmin(db, a.publicUserId)
  const comment = ok(await call(api, 'openid-B', 'createComment', { postId: post.id, content: '会被隐藏', clientRequestId: 'comment-hide' }))
  ok(await call(api, 'openid-A', 'moderateContent', { targetType: 'comment', targetId: comment.id, visibility: 'hidden' }))
  let notice = ok(await call(api, 'openid-A', 'listNotifications')).items[0]
  assert.equal(notice.targetUnavailable, false)
  assert.equal(notice.preview, '原评论已不可见')
  assert.equal(notice.postPreview, '需要帮助')
  ok(await call(api, 'openid-A', 'moderateContent', { targetType: 'comment', targetId: comment.id, visibility: 'active' }))
  ok(await call(api, 'openid-B', 'deleteComment', { commentId: comment.id }))
  notice = ok(await call(api, 'openid-A', 'listNotifications')).items[0]
  assert.equal(notice.targetUnavailable, false)
  assert.equal(notice.preview, '原评论已不可见')
  ok(await call(api, 'openid-A', 'moderateContent', { targetType: 'post', targetId: post.id, visibility: 'hidden' }))
  notice = ok(await call(api, 'openid-A', 'listNotifications')).items[0]
  assert.equal(notice.targetUnavailable, true)
  assert.equal(notice.postPreview, '原内容已不可见')
  assert.equal(errorCode(await call(api, 'openid-A', 'getPost', { postId: post.id })), 'POST_HIDDEN')
  ok(await call(api, 'openid-A', 'moderateContent', { targetType: 'post', targetId: post.id, visibility: 'active' }))
  ok(await call(api, 'openid-A', 'deletePost', { postId: post.id }))
  notice = ok(await call(api, 'openid-A', 'listNotifications')).items[0]
  assert.equal(notice.targetUnavailable, true)
  assert.equal(errorCode(await call(api, 'openid-A', 'moderateContent', { targetType: 'post', targetId: post.id, visibility: 'active' })), 'CONFLICT')
})

test('mismatched notification comment is redacted without disabling its active post', async () => {
  const { api, db, post } = await fixture()
  ok(await call(api, 'openid-B', 'createComment', { postId: post.id, content: '正常预览', clientRequestId: 'notice-correct' }))
  const otherPost = ok(await call(api, 'openid-C', 'createPost', { category: 'dynamic', content: '其他帖子', clientRequestId: 'notice-other-post' }))
  const unrelated = ok(await call(api, 'openid-B', 'createComment', { postId: otherPost.id, content: '绝不能泄露的预览', clientRequestId: 'notice-unrelated-comment' }))
  const notices = db.collections.get('notifications')
  const notice = [...notices.values()].find(row => row.postId === post.id)
  notices.set(notice._id, { ...notice, commentId: unrelated.id })
  const item = ok(await call(api, 'openid-A', 'listNotifications')).items[0]
  assert.equal(item.postId, post.id)
  assert.equal(item.targetUnavailable, false)
  assert.equal(item.preview, '原评论已不可见')
  assert.notEqual(item.preview, '绝不能泄露的预览')
})

test('idempotent posts, comments and replies do not duplicate counts or notifications', async () => {
  const { api, db, post } = await fixture()
  const input = { postId: post.id, content: '唯一评论', clientRequestId: 'stable-comment' }
  const first = ok(await call(api, 'openid-B', 'createComment', input))
  assert.equal(ok(await call(api, 'openid-B', 'createComment', input)).id, first.id)
  assert.equal(ok(await call(api, 'openid-A', 'getPost', { postId: post.id })).commentCount, 1)
  assert.equal(db.collections.get('notifications').size, 1)
  const replyInput = { postId: post.id, content: '唯一回复', replyToCommentId: first.id, clientRequestId: 'stable-reply' }
  const reply = ok(await call(api, 'openid-A', 'createComment', replyInput))
  assert.equal(ok(await call(api, 'openid-A', 'createComment', replyInput)).id, reply.id)
  assert.equal(ok(await call(api, 'openid-A', 'getPost', { postId: post.id })).commentCount, 2)
  assert.equal(db.collections.get('notifications').size, 2)
  assert.equal(errorCode(await call(api, 'openid-B', 'createComment', { ...input, content: '不同内容' })), 'CONFLICT')
})

test('exact reply target determines relationship and recipient', async () => {
  const { api, b, c, post } = await fixture()
  const root = ok(await call(api, 'openid-B', 'createComment', { postId: post.id, content: '根', clientRequestId: 'root' }))
  const earlier = ok(await call(api, 'openid-C', 'createComment', { postId: post.id, content: '同作者回复一', replyToCommentId: root.id, clientRequestId: 'c-reply-1' }))
  const later = ok(await call(api, 'openid-C', 'createComment', { postId: post.id, content: '同作者回复二', replyToCommentId: root.id, clientRequestId: 'c-reply-2' }))
  ok(await call(api, 'openid-C', 'deleteComment', { commentId: earlier.id }))
  const exact = ok(await call(api, 'openid-B', 'createComment', { postId: post.id, content: '精确回复第二条', replyToCommentId: later.id, clientRequestId: 'exact-later' }))
  assert.equal(exact.replyToCommentId, later.id)
  assert.equal(exact.replyToUserId, c.publicUserId)
  const notice = ok(await call(api, 'openid-C', 'listNotifications')).items.find(item => item.commentId === exact.id)
  assert.equal(notice.recipientUserId, c.publicUserId)
  ok(await call(api, 'openid-B', 'deleteComment', { commentId: root.id }))
  assert.equal(errorCode(await call(api, 'openid-A', 'createComment', { postId: post.id, content: '不可回复墓碑', replyToCommentId: root.id, clientRequestId: 'reply-deleted' })), 'NOT_FOUND')
  const otherPost = ok(await call(api, 'openid-A', 'createPost', { category: 'dynamic', content: '另一帖', clientRequestId: 'other-post' }))
  assert.equal(errorCode(await call(api, 'openid-A', 'createComment', { postId: otherPost.id, content: '跨帖回复', replyToCommentId: later.id, clientRequestId: 'cross-post' })), 'NOT_FOUND')
  assert.equal(b.publicUserId, root.author.publicUserId)
})

test('comment count follows active content and deleted moderation is terminal', async () => {
  const { api, db, a, post } = await fixture()
  makeAdmin(db, a.publicUserId)
  const root = ok(await call(api, 'openid-B', 'createComment', { postId: post.id, content: '根', clientRequestId: 'count-root' }))
  const reply1 = ok(await call(api, 'openid-C', 'createComment', { postId: post.id, content: '回复一', replyToCommentId: root.id, clientRequestId: 'count-reply-1' }))
  ok(await call(api, 'openid-A', 'createComment', { postId: post.id, content: '回复二', replyToCommentId: root.id, clientRequestId: 'count-reply-2' }))
  assert.equal(ok(await call(api, 'openid-A', 'getPost', { postId: post.id })).commentCount, 3)
  ok(await call(api, 'openid-A', 'moderateContent', { targetType: 'comment', targetId: reply1.id, visibility: 'hidden' }))
  assert.equal(ok(await call(api, 'openid-A', 'getPost', { postId: post.id })).commentCount, 2)
  ok(await call(api, 'openid-A', 'moderateContent', { targetType: 'comment', targetId: reply1.id, visibility: 'hidden' }))
  assert.equal(ok(await call(api, 'openid-A', 'getPost', { postId: post.id })).commentCount, 2)
  ok(await call(api, 'openid-A', 'moderateContent', { targetType: 'comment', targetId: reply1.id, visibility: 'active' }))
  assert.equal(ok(await call(api, 'openid-A', 'getPost', { postId: post.id })).commentCount, 3)
  ok(await call(api, 'openid-B', 'deleteComment', { commentId: root.id }))
  assert.equal(ok(await call(api, 'openid-A', 'getPost', { postId: post.id })).commentCount, 2)
  assert.equal(errorCode(await call(api, 'openid-A', 'moderateContent', { targetType: 'comment', targetId: root.id, visibility: 'active' })), 'CONFLICT')
  const comments = ok(await call(api, 'openid-A', 'listComments', { postId: post.id })).items
  assert.equal(comments.filter(item => !item.unavailable).length, 2)
})

test('authorization, profile whitelist and notification batch validation remain enforced', async () => {
  const { api, db, a, b, post } = await fixture()
  assert.equal(errorCode(await call(api, 'openid-B', 'updatePost', { postId: post.id, category: 'help', content: '攻击', expectedRevision: post.editRevision })), 'FORBIDDEN')
  assert.equal(errorCode(await call(api, 'openid-B', 'deletePost', { postId: post.id })), 'FORBIDDEN')
  const comment = ok(await call(api, 'openid-A', 'createComment', { postId: post.id, content: '自己的评论', clientRequestId: 'owned-comment', recipientUserId: b.publicUserId }))
  assert.equal(ok(await call(api, 'openid-A', 'listNotifications')).items.length, 0)
  assert.equal(errorCode(await call(api, 'openid-B', 'deleteComment', { commentId: comment.id })), 'FORBIDDEN')
  assert.equal(errorCode(await call(api, 'openid-B', 'moderateContent', { targetType: 'post', targetId: post.id, visibility: 'hidden' })), 'FORBIDDEN')
  const profile = ok(await call(api, 'openid-B', 'updateMyCommunityProfile', { displayName: '新名字', role: 'admin', openid: 'fake', publicUserId: 'fake' }))
  assert.equal(profile.role, 'user')
  assert.equal(profile.publicUserId, b.publicUserId)
  assert.equal('openid' in profile, false)
  const rawUser = [...db.collections.get('users').values()].find(user => user.publicUserId === b.publicUserId)
  assert.equal(rawUser.openid, 'openid-B')
  for (const malformed of ['notice', [1], [''], Array.from({ length: 51 }, (_, index) => `n-${index}`)])
    assert.equal(errorCode(await call(api, 'openid-A', 'deleteNotifications', { ids: malformed })), 'INVALID_INPUT')
  assert.equal(errorCode(await call(api, 'openid-A', 'markNotificationsRead', { ids: 'notice' })), 'INVALID_INPUT')
  ok(await call(api, 'openid-B', 'createComment', { postId: post.id, content: '产生通知', clientRequestId: 'notice-for-owner', recipientUserId: b.publicUserId }))
  const notice = ok(await call(api, 'openid-A', 'listNotifications')).items[0]
  ok(await call(api, 'openid-B', 'markNotificationsRead', { ids: [notice.id] }))
  assert.equal(db.collections.get('notifications').get(notice.id).readAt, null)
  assert.equal(a.publicUserId, post.author.publicUserId)
})

test('post edit preserves course context while allowing ordinary content changes', async () => {
  const { api } = await fixture()
  const context = { type: 'course', id: 'course:高等数学', title: '高等数学' }
  const post = ok(await call(api, 'openid-A', 'createPost', { category: 'dynamic', content: '原正文', context, clientRequestId: 'context-edit' }))
  const edited = ok(await call(api, 'openid-A', 'updatePost', { postId: post.id, category: 'dynamic', content: '新正文', context, expectedRevision: post.editRevision }))
  assert.equal(edited.content, '新正文')
  assert.deepEqual(edited.context, context)
  assert.equal(errorCode(await call(api, 'openid-A', 'updatePost', { postId: post.id, category: 'dynamic', content: '移除关联', expectedRevision: edited.editRevision })), 'CONFLICT')
  assert.equal(errorCode(await call(api, 'openid-A', 'updatePost', { postId: post.id, category: 'dynamic', content: '更换关联', context: { type: 'course', id: 'course:大学英语', title: '大学英语' }, expectedRevision: edited.editRevision })), 'CONFLICT')
})

test('report queue is admin-only, deduplicated, privacy-safe, and resolves with moderation atomically', async () => {
  const { api, db, a, post } = await fixture()
  const first = ok(await call(api, 'openid-B', 'reportContent', { targetType: 'post', targetId: post.id, reason: 'spam', detail: '重复广告' }))
  assert.deepEqual(first, { created: true, status: 'open' })
  assert.deepEqual(ok(await call(api, 'openid-B', 'reportContent', { targetType: 'post', targetId: post.id, reason: 'privacy', detail: '再次提交' })), { created: false, status: 'open', textIssue: 'ALREADY_HANDLED' })
  ok(await call(api, 'openid-C', 'reportContent', { targetType: 'post', targetId: post.id, reason: 'abuse' }))
  assert.equal(db.collections.get('reports').size, 2)
  assert.equal(errorCode(await call(api, 'openid-B', 'listReports')), 'FORBIDDEN')
  const reportId = [...db.collections.get('reports').keys()][0]
  assert.equal(errorCode(await call(api, 'openid-B', 'resolveReport', { reportId, action: 'hide' })), 'FORBIDDEN')

  makeAdmin(db, a.publicUserId)
  const queue = ok(await call(api, 'openid-A', 'listReports'))
  assert.equal(queue.items.length, 2)
  queue.items.forEach(assertNoInternalIdentity)
  assert.equal('reporterUserId' in queue.items[0], false)
  assert.equal(queue.items[0].target.preview, '需要帮助')
  const resolved = ok(await call(api, 'openid-A', 'resolveReport', { reportId, action: 'hide', adminNote: '确认违规' }))
  assert.equal(resolved.resolution, 'content_hidden')
  assert.equal(errorCode(await call(api, 'openid-B', 'getPost', { postId: post.id })), 'POST_HIDDEN')
  assert.equal(ok(await call(api, 'openid-A', 'listReports')).items.length, 1)
  const remaining = ok(await call(api, 'openid-A', 'listReports')).items[0]
  assert.equal(ok(await call(api, 'openid-A', 'resolveReport', { reportId: remaining.id, action: 'hide', adminNote: '确认违规' })).resolution, 'already_hidden')
  assert.equal(ok(await call(api, 'openid-A', 'listReports')).items.length, 0)
  assert.equal(ok(await call(api, 'openid-A', 'listReports', { status: 'resolved' })).items.length, 2)
  for (const row of db.collections.get('reports').values()) {
    assert.equal(row.status, 'resolved')
    assert.equal(row.resolverUserId, a.publicUserId)
    assert.equal(row.adminNote, '确认违规')
  }
})

test('report validation rejects missing or unavailable targets and deleted content stays terminal', async () => {
  const { api, db, a, post } = await fixture()
  assert.equal(errorCode(await call(api, 'openid-B', 'reportContent', { targetType: 'post', targetId: 'missing', reason: 'spam' })), 'NOT_FOUND')
  ok(await call(api, 'openid-A', 'deletePost', { postId: post.id }))
  assert.equal(errorCode(await call(api, 'openid-B', 'reportContent', { targetType: 'post', targetId: post.id, reason: 'spam' })), 'NOT_FOUND')

  const other = ok(await call(api, 'openid-B', 'createPost', { category: 'dynamic', content: '待删除目标', clientRequestId: 'reported-delete' }))
  ok(await call(api, 'openid-C', 'reportContent', { targetType: 'post', targetId: other.id, reason: 'other' }))
  ok(await call(api, 'openid-B', 'deletePost', { postId: other.id }))
  makeAdmin(db, a.publicUserId)
  const report = ok(await call(api, 'openid-A', 'listReports')).items[0]
  const result = ok(await call(api, 'openid-A', 'resolveReport', { reportId: report.id, action: 'hide' }))
  assert.equal(result.resolution, 'content_unavailable')
  assert.equal(db.collections.get('posts').get(other.id).visibility, 'deleted')
})

test('public DTOs and persisted user snapshots exclude internal identity and authorization fields', async () => {
  const { api, db, a, b, post } = await fixture()
  makeAdmin(db, a.publicUserId)
  const self = ok(await call(api, 'openid-A', 'bootstrapCurrentUser'))
  assert.equal(self.role, 'admin')
  assert.equal(self.profileSource, 'self_reported')
  assert.equal('openid' in self, false)

  const comment = ok(await call(api, 'openid-B', 'createComment', { postId: post.id, content: '公开评论', clientRequestId: 'privacy-comment' }))
  const notice = ok(await call(api, 'openid-A', 'listNotifications')).items[0]
  const publicPayloads = [post, comment, notice, ok(await call(api, 'openid-A', 'getPost', { postId: post.id }))]
  publicPayloads.forEach(assertNoInternalIdentity)
  assert.equal(post.author.profileSource, 'self_reported')
  assert.equal(comment.author.profileSource, 'self_reported')
  assert.equal(notice.actor.profileSource, 'self_reported')

  const storedPost = db.collections.get('posts').get(post.id)
  const storedComment = db.collections.get('comments').get(comment.id)
  const storedNotice = db.collections.get('notifications').get(notice.id)
  for (const snapshot of [storedPost.author, storedComment.author, storedNotice.actor])
    assertNoInternalIdentity(snapshot)
  assert.equal([...db.collections.get('users').values()].find(user => user.publicUserId === b.publicUserId).openid, 'openid-B')
})

test('frontend pending request keeps ambiguous retries stable and rotates logical operations', async () => {
  const { PendingRequest } = await import('../../../src/repositories/community/pending-request.ts')
  let sequence = 0
  const pending = new PendingRequest(() => `request-${++sequence}`)
  const first = pending.requestId('same post/text/target')
  assert.equal(pending.requestId('same post/text/target'), first)
  assert.notEqual(pending.requestId('changed text'), first)
  const changed = pending.requestId('changed text')
  pending.succeeded('changed text', changed)
  assert.notEqual(pending.requestId('changed text'), changed)
  const reply = pending.requestId('reply target two')
  pending.abandon()
  assert.notEqual(pending.requestId('reply target two'), reply)
  const oldId = pending.requestId('old draft/target')
  const newerId = pending.requestId('new draft/target')
  pending.succeeded('old draft/target', oldId)
  assert.equal(pending.requestId('new draft/target'), newerId)
})

test('frontend completion and deletion cache helpers preserve newer state and active replies', async () => {
  const { sameCommentSubmission, tombstoneCachedComment } = await import('../../../src/repositories/community/comment-state.ts')
  const submitted = { content: '旧草稿', replyToCommentId: 'reply-1', revision: 1 }
  assert.equal(sameCommentSubmission(submitted, submitted), true)
  assert.equal(sameCommentSubmission({ content: '新草稿', replyToCommentId: 'reply-1', revision: 2 }, submitted), false)
  assert.equal(sameCommentSubmission({ content: '旧草稿', replyToCommentId: 'reply-2', revision: 2 }, submitted), false)
  assert.equal(sameCommentSubmission({ ...submitted, revision: 2 }, submitted), false)
  const post = { id: 'post-1', authorId: 'user-1', type: 'dynamic', content: '帖子', createdAt: new Date().toISOString(), likedBy: [], favoritedBy: [], commentCount: 3 }
  const root = { id: 'root', postId: post.id, authorId: 'user-1', content: '根', createdAt: new Date().toISOString() }
  const replies = [
    { id: 'reply-1', postId: post.id, authorId: 'user-2', content: '回复一', createdAt: new Date().toISOString(), parentCommentId: root.id },
    { id: 'reply-2', postId: post.id, authorId: 'user-3', content: '回复二', createdAt: new Date().toISOString(), parentCommentId: root.id },
  ]
  const first = tombstoneCachedComment(post, root)
  assert.equal(first.post.commentCount, 2)
  assert.equal(first.comment.unavailable, true)
  assert.equal(replies.length, 2)
  const repeated = tombstoneCachedComment(first.post, first.comment)
  assert.equal(repeated.changed, false)
  assert.equal(repeated.post.commentCount, 2)
})

test('comment pages batch distinct authors while preserving private replies, tombstones and cursor order', async () => {
  const { api, db, b, c, post } = await fixture()
  const getAuthors = db.accountsByPublicIds
  const listRows = db.list
  const batches = []
  const individual = []
  db.accountsByPublicIds = async (ids, limit) => {
    batches.push([...ids])
    return getAuthors(ids, limit)
  }
  db.list = async (collection, query, options) => {
    if (collection === 'users' && query.publicUserId)
      individual.push(query.publicUserId)
    return listRows(collection, query, options)
  }

  const entries = []
  for (let index = 0; index < 21; index++) {
    const author = ok(await call(api, `batch-author-${index}`, 'activateMyCommunityAccount', { confirm: true }))
    const id = `batched-reply-${index}`
    entries.unshift(id)
    await db.set('comments', id, {
      postId: post.id,
      author,
      authorUserId: author.publicUserId,
      visibility: 'active',
      content: '合成校园评论',
      createdAt: index + 100,
    })
  }
  const includePrivate = true
  const privateBase = {
    postId: post.id,
    audience: 'private',
    author: b,
    authorUserId: b.publicUserId,
    visibility: 'active',
    content: '合成私密回复',
  }
  await db.set('private_comments', 'outside-private', { ...privateBase, privateRecipientUserId: c.publicUserId, createdAt: 1000 })
  await db.set('comments', 'removed-author', {
    postId: post.id,
    author: { publicUserId: 'user_deleted', displayName: '已删除用户' },
    authorUserId: 'user_deleted',
    visibility: 'deleted',
    content: '不可读取',
    createdAt: 200,
  })
  entries.unshift('removed-author')
  const first = ok(await call(api, 'openid-A', 'listComments', { postId: post.id, includePrivate }))
  assert.deepEqual(first.items.map(row => row.id), entries.slice(0, 20))
  assert.equal(first.items[0].unavailable, true)
  assert.match(first.cursor, /^newest\./)
  assert.equal(batches.length, 1)
  assert.equal(batches[0].length, 20)
  assert.ok(!batches[0].includes(b.publicUserId) && !batches[0].includes('user_deleted'))
  assert.equal(individual.length, 1, 'only the post author is looked up individually')
  assertNoInternalIdentity(first)

  const next = ok(await call(api, 'openid-A', 'listComments', { postId: post.id, includePrivate, cursor: first.cursor }))
  assert.deepEqual(next.items.map(row => row.id), entries.slice(20))
  assert.equal(next.hasMore, false)
  const participant = ok(await call(api, 'openid-C', 'listComments', { postId: post.id, includePrivate }))
  assert.equal(participant.items[0].id, 'outside-private')
  assert.equal(participant.items[0].audience, 'private')
})

test('comment author batch failure keeps the response closed and does not bypass a hidden post', async (t) => {
  const { api, db, b, post } = await fixture()
  await db.set('comments', 'batch-delayed-author', {
    postId: post.id,
    author: b,
    authorUserId: b.publicUserId,
    visibility: 'active',
    content: '合成校园回复',
    createdAt: 100,
  })
  const readAccounts = db.accountsByPublicIds
  const reached = Promise.withResolvers()
  const delayed = Promise.withResolvers()
  db.accountsByPublicIds = async () => {
    reached.resolve()
    await delayed.promise
    throw new Error('synthetic account batch failure')
  }
  const report = t.mock.method(console, 'error', () => {})
  const request = call(api, 'openid-A', 'listComments', { postId: post.id })
  await Promise.race([reached.promise, request.then(() => assert.fail('author batch did not run'))])
  delayed.resolve()
  assert.equal(errorCode(await request), 'INTERNAL_ERROR')
  assert.deepEqual(report.mock.calls[0].arguments, ['communityApi internal error'])

  db.accountsByPublicIds = readAccounts
  assert.equal(ok(await call(api, 'openid-A', 'listComments', { postId: post.id })).items[0].id, 'batch-delayed-author')
  const current = await db.get('posts', post.id)
  await db.set('posts', post.id, { ...current, visibility: 'hidden' })
  db.accountsByPublicIds = () => assert.fail('an unreadable post reached comment author batching')
  assert.equal(errorCode(await call(api, 'openid-A', 'listComments', { postId: post.id })), 'NOT_FOUND')
})
