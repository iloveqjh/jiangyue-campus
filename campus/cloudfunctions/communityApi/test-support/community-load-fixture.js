const assert = require('node:assert/strict')
const { join } = require('node:path')
const { loadDb } = require('./community-load-db')

const environment = 'local-load'
const now = 1_800_000_000_000
const policy = {
  version: environment,
  maxImages: 9,
  maxBytes: 1024000,
  dailyBytes: 40960000,
  dailyUploads: 100,
  dailyRequests: 10000,
  requestsPerMinute: 1000,
  mimes: ['image/jpeg'],
  maxEdge: 2048,
  maxPixels: 4000000,
  timeZone: 'Asia/Shanghai',
  sessionMs: 100,
  finishLeaseMs: 20,
  reviewMs: 50,
  unattachedMs: 100,
  sourceRetentionMs: 25,
  restoreMs: 200,
  deleteLeaseMs: 10,
  deleteRetryMs: 15,
  deleteAttempts: 2,
  batchSize: 12,
}
const avatar = `data:image/jpeg;base64,/9j/${'AQAB'.repeat(300)}` // String payload only. No image codec or network.
const photo = { width: 960, height: 720, mime: 'image/jpeg' }
const series = (n, fn) => Array.from({ length: n }, (_, i) => fn(i))

function scenario(lib, size) {
  const { createApi } = require(join(lib, 'api.js'))
  const { userKey } = require(join(lib, 'auth.js'))
  const { actorFromUser, createMediaStore } = require(join(lib, 'media/store.js'))
  const { db, put, table, metrics } = loadDb()
  const media = { environment, store: createMediaStore({ db, environment }), actorFromUser, policy, capabilities: { upload: true } }
  const api = createApi(db, {
    media,
    now: () => now,
    profileSetupRequired: true,
    feedEnabled: true,
    feedKey: 'synthetic-local-only-feed-load-fixture',
    lifecycleEnabled: true,
    moderation: { check: async () => 'pass' },
  })
  const users = series(size, (i) => {
    const openid = `local-student-${i}`
    const row = {
      _id: userKey(openid),
      openid,
      publicUserId: `user_${i.toString(16).padStart(32, '0')}`,
      displayName: `合成同学${i}`,
      avatar,
      usesDefaultNickname: false,
      profileSetupComplete: true,
      major: '合成专业',
      className: '合成班',
      role: 'user',
      profileSource: 'self_reported',
      createdAt: now - 10000,
      updatedAt: now - 10000,
    }
    put('users', row)
    return row
  })
  const author = ({ publicUserId, displayName }) => ({ publicUserId, displayName })
  const posts = series(40, (i) => {
    const user = users[i]
    const images = series(i % 2 ? 0 : 9, j => ({ id: `photo_${i}_${j}`, ...photo }))
    const row = {
      _id: `post_${i}`,
      authorUserId: user.publicUserId,
      author: author(user),
      content: `合成校园图文 ${i}`,
      category: 'dynamic',
      visibility: 'active',
      commentCount: 24,
      createdAt: now - 1000 - i,
      updatedAt: now - 1000 - i,
      authorAccountKey: user._id,
      editHistory: series(i % 5, j => ({ kind: 'edit', editorUserId: user.publicUserId, at: now - 900 + j, previous: { content: '合成旧稿，仅用于记录编辑历史。'.repeat(12) } })),
      editRevision: i % 5,
      ...(images.length && { media: images, mediaRevision: 1, mediaAssetIds: images.map(image => image.id) }),
    }
    put('posts', row)
    for (let j = 0; j < row.commentCount; j++) {
      const actor = users[j + 1]
      put('comments', {
        _id: `reply_${i}_${j}`,
        author: author(actor),
        authorUserId: actor.publicUserId,
        postId: row._id,
        content: `合成评论 ${j}`,
        createdAt: now - 80 - j,
        visibility: 'active',
        audience: 'public',
      })
    }
    put('private_comments', {
      _id: `private_comment_${i}`,
      postId: row._id,
      authorUserId: users[1].publicUserId,
      author: author(users[1]),
      privateRecipientUserId: users[0].publicUserId,
      audience: 'private',
      content: '私密回复',
      createdAt: now - 1,
      visibility: 'active',
    })
    return row
  })
  function task(user, i) {
    const slot = i % 20
    const post = posts[(Math.floor(i / 20) * 7 + slot) % posts.length]
    const postId = post._id
    if (slot < 5)
      return ['listPosts', { category: 'dynamic' }]
    if (slot < 7)
      return ['listFeedV2', { category: 'dynamic' }]
    if (slot < 11)
      return ['getPost', { postId }]
    if (slot < 15)
      return ['listComments', { postId, includePrivate: true }]
    if (slot < 18) {
      for (let j = 0; j < 21; j++) {
        const target = posts[j]
        const comment = table('comments').get(`reply_${j}_${slot - 15}`)
        put('notifications', {
          _id: `message_${i}_${j}`,
          recipientUserId: user.publicUserId,
          actor: comment.author,
          type: 'comment_reply',
          postId: target._id,
          commentId: comment._id,
          createdAt: now - 30 - j,
          readAt: j < 10 ? null : now - 1,
          deleted: false,
        })
      }
      return ['listNotifications', { includeFeedback: true }]
    }
    const clientRequestId = `local-request-${i}`
    if (slot === 18)
      return ['createComment', { postId: 'post_0', replyToCommentId: 'reply_0_0', clientRequestId, content: `合成跟帖 ${i}` }]
    const mediaAssetIds = series(9, (j) => {
      const id = `asset_${i}_${j}`
      put('media_assets', {
        _id: id,
        id,
        environment,
        scope: 'community_post',
        owner: actorFromUser(user),
        state: 'ready',
        original: { key: `fixture/${id}`, ...photo, bytes: 120000 },
        policyVersion: policy.version,
        expiresAt: now + 10000,
        quotaSettled: true,
        refCount: 0,
      })
      return id
    })
    return ['createPost', { clientRequestId, content: `合成九图 ${i}`, mediaAssetIds, category: 'help' }]
  }

  const tasks = users.map((user, i) => {
    const [action, input] = task(user, i)
    return { user, event: { action, input } }
  })
  function verifyPost(item) {
    const row = table('posts').get(item.id)
    return row && item.content === row.content && item.author.publicUserId === row.authorUserId && item.author.avatar === avatar
      && (item.media?.length ?? 0) === (row.mediaAssetIds?.length ?? 0) && (!item.media || item.media.every((image, i) => image.id === row.mediaAssetIds[i]))
  }
  function validate({ user, event: { action, input } }, data) {
    if (action.startsWith('list')) {
      const items = data.items
      assert.ok(items.length === 20 && data.hasMore && data.cursor && new Set(items.map(item => item.id)).size === 20, 'pagination')
      if (action === 'listComments')
        assert.ok(items.every(item => item.postId === input.postId && item.audience === 'public' && item.author.avatar === avatar), 'comment audience')
      else if (action === 'listNotifications')
        assert.ok(data.unreadCount === 10 && items.every(item => item.recipientUserId === user.publicUserId && !item.targetUnavailable && !item.commentUnavailable && item.preview === table('comments').get(item.commentId).content), 'inbox isolation')
      else
        assert.ok(items.every((item, i) => item.id === posts[i]._id && verifyPost(item)) && (action !== 'listFeedV2' || data.headToken), 'post list')
    }
    else if (action === 'getPost') {
      assert.ok(data.id === input.postId && verifyPost(data), 'post detail')
    }
    else {
      assert.ok(data.author.publicUserId === user.publicUserId && data.content === input.content, 'publication owner')
      if (action === 'createComment')
        assert.ok(data.replyToCommentId === input.replyToCommentId && data.postId === input.postId && data.replyToUserId === users[1].publicUserId, 'reply target')
      else
        assert.ok(verifyPost(data) && data.media.length === 9 && data.media.every((image, i) => image.id === input.mediaAssetIds[i] && table('media_assets').get(image.id).attachment.postId === data.id), 'nine images')
    }
  }
  function reconcile() {
    const writes = size / 20
    assert.equal(table('users').size, size)
    assert.equal(table('posts').size, 40 + writes)
    assert.equal(table('comments').size, 40 * 24 + writes)
    assert.equal(table('posts').get('post_0').commentCount, 24 + writes)
    assert.equal(table('notifications').size, writes * 3 * 21 + writes)
    assert.equal(table('requests').size, writes * 2)
    assert.equal([...table('media_assets').values()].filter(row => row.state === 'attached' && row.refCount === 1).length, writes * 9)
  }
  return { api, tasks, validate, reconcile, metrics }
}

module.exports = { scenario }
