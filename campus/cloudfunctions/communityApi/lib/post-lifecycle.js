const { admin, findUserAccount, freshUser, writeRecipientAccount, writeUser } = require('./auth')
const { feedPostDto } = require('./dto')
const { activePin, archived, FEED_STATE_ID, feedScopeId, historical, pinState, timestamp } = require('./feed')
const { assertPublishable, postText } = require('./moderation')
const { rateLimit } = require('./rate-limit')
const { assertTaskPostMutable } = require('./tasks')
const { ApiError, fail, hash, id, oneOf, record, requestId, revision } = require('./validation')

const moderationVersion = post => post.moderationRevision ?? 0
const lifecycleVersion = post => post.lifecycleRevision ?? 0
const privileged = action => action === 'pin' || action === 'unpin'
const recycle = action => action === 'trash' || action === 'restore'

function access(actor, post, action) {
  if (privileged(action))
    admin(actor)
  if (!post || post.visibility === 'deleted' || post.contentDeletion || post.contentErased)
    fail('NOT_FOUND', '帖子不存在或不可见。')
  if (!privileged(action) && post.authorUserId !== actor.publicUserId)
    fail('NOT_FOUND', '帖子不存在或不可见。')
}

function restoreVersion(post) {
  return hash(postText(post), post.createdAt, post.authorUserId, post.editRevision, moderationVersion(post), lifecycleVersion(post), post.trash, post.mediaRevision, post.mediaAssetIds, post.recoverableMediaAssetIds)
}

function check(post, intent, now) {
  if (lifecycleVersion(post) !== intent.expectedRevision)
    fail('CONFLICT', '帖子状态已变化，请刷新后重试。')
  if (intent.action === 'restore') {
    if (!['hidden', 'trashed'].includes(post.visibility) || !post.trash || post.trash.until <= now || post.trash.moderationRevision !== moderationVersion(post))
      fail('CONFLICT', '当前帖子无法从回收恢复。')
    return
  }
  if (post.visibility !== 'active' || post.trash)
    fail('NOT_FOUND', '帖子不存在或不可见。')
  if (intent.action === 'pin' && (historical(post, now) || (intent.pinUntil !== undefined && intent.pinUntil <= now)))
    fail('CONFLICT', '历史内容不能置顶，置顶时间也必须晚于当前时间。')
  if (intent.action === 'archive' && (archived(post) || post.category === 'task'))
    fail('CONFLICT', '这条内容当前不能归档。')
  if (intent.action === 'unarchive' && !archived(post))
    fail('CONFLICT', '这条内容当前未归档。')
}

function result(post, now) {
  return { revision: lifecycleVersion(post), ...(post.visibility === 'active' && { post: feedPostDto(post, now) }) }
}

async function bumpFeedRevision(tx, post) {
  // Eight bounded buckets: all/category, all/course, all/author. A change
  // invalidates only queries whose membership can actually have changed.
  for (const category of [undefined, post.category]) {
    for (const context of post.context ? [undefined, post.context] : [undefined]) {
      for (const authorUserId of [undefined, post.authorUserId]) {
        const key = feedScopeId({ category, 'context.type': context?.type, 'context.id': context?.id, authorUserId })
        const state = await tx.get('posts', key)
        await tx.set('posts', key, { _id: key, feedRevision: (state?.feedRevision ?? 0) + 1 })
      }
    }
  }
}

function createPostLifecycle(db, settings, clock, moderation, mediaPosts) {
  return async (input, user) => {
    if (!settings.write)
      fail('FORBIDDEN', '新版帖子操作暂未开放。')
    const raw = record(input)
    const action = oneOf(raw.action, ['pin', 'unpin', 'archive', 'unarchive', 'trash', 'restore'])
    if (recycle(action) && !settings.retentionMs)
      fail('FORBIDDEN', '回收和恢复暂未开放。')
    const postId = id(raw.postId)
    let pinUntil
    if (raw.pinUntil !== undefined) {
      pinUntil = typeof raw.pinUntil === 'string' ? Date.parse(raw.pinUntil) : NaN
      if (action !== 'pin' || !timestamp(pinUntil) || new Date(pinUntil).toISOString() !== raw.pinUntil)
        fail('INVALID_INPUT', '置顶时间无效。')
    }
    const intent = { postId, action, expectedRevision: revision(raw.expectedRevision), pinUntil }
    const key = `req_${hash(user.publicUserId, 'post-lifecycle', requestId(raw.clientRequestId))}`
    const digest = hash(intent)
    let approved
    let verifiedOriginals
    const initial = await db.get('posts', postId)
    access(await freshUser(db, user), initial, action)
    const pinAuthor = privileged(action) && initial.visibility === 'active' ? await findUserAccount(db, initial.authorUserId) : undefined
    const prior = await db.get('requests', key)
    if (!prior) {
      check(initial, intent, clock())
      if (action === 'restore') {
        await assertTaskPostMutable(db, initial, 'delete')
        await db.transaction(tx => rateLimit(tx, user, 'moderation-restore', clock()))
        await assertPublishable(moderation, { kind: 'post', content: postText(initial), openid: user.openid })
        verifiedOriginals = await mediaPosts?.verifyRestore(initial)
        approved = restoreVersion(initial)
      }
    }
    return db.transaction(async (tx) => {
      const actor = await writeUser(tx, user)
      const post = await tx.get('posts', postId)
      const now = clock()
      access(actor, post, action)
      if (privileged(action) && post.visibility === 'active') {
        if (!pinAuthor || pinAuthor.publicUserId !== post.authorUserId)
          fail('CONFLICT', '帖子作者或状态已变化，请刷新后重试。')
        await writeRecipientAccount(tx, pinAuthor)
      }
      const existing = await tx.get('requests', key)
      if (existing) {
        if (existing.revoked || existing.digest !== digest)
          fail('CONFLICT', '请求标识已使用，请刷新后重试。')
        // An old receipt confirms the request without exposing a newly hidden post.
        return result(post, now)
      }
      check(post, intent, now)
      await rateLimit(tx, user, 'post-lifecycle', now)
      let updated = { ...post, lifecycleRevision: lifecycleVersion(post) + 1, updatedAt: now }
      if (privileged(action)) {
        const state = await tx.get('posts', FEED_STATE_ID)
        const otherIds = pinState(state).filter(value => value !== postId)
        if (action === 'pin') {
          const activeIds = []
          for (const value of otherIds) {
            if (activePin(await tx.get('posts', value), now))
              activeIds.push(value)
          }
          if (activeIds.length >= settings.pinLimit)
            fail('CONFLICT', '置顶名额已满，请先取消一条置顶。')
          await tx.set('posts', FEED_STATE_ID, { ...state, _id: FEED_STATE_ID, pinIds: [...activeIds, postId] })
          updated.pin = { at: now, until: pinUntil, actorRole: 'admin' }
        }
        else {
          await tx.set('posts', FEED_STATE_ID, { ...state, _id: FEED_STATE_ID, pinIds: otherIds })
          delete updated.pin
        }
      }
      else {
        await bumpFeedRevision(tx, post)
        if (action === 'archive') {
          updated.archivedAt = now
          delete updated.pin
        }
        else if (action === 'unarchive') {
          delete updated.archivedAt
        }
        else {
          await assertTaskPostMutable(tx, post, 'delete')
          if (action === 'trash') {
            const until = now + settings.retentionMs
            if (!timestamp(until))
              fail('FORBIDDEN', '回收窗口暂未配置。')
            // Old handlers reject this state rather than treating author trash
            // as an administrator hide that they are allowed to restore.
            updated.visibility = 'trashed'
            updated.trash = { at: now, until, moderationRevision: moderationVersion(post) }
          }
          else {
            if (approved !== restoreVersion(post))
              fail('CONFLICT', '帖子正文或处置状态已变化，请重新发起审核。')
            updated.visibility = 'active'
            updated.editRevision = (post.editRevision ?? 0) + 1
            delete updated.trash
          }
          delete updated.pin
        }
      }
      if (recycle(action) && mediaPosts)
        updated = await mediaPosts.transition(tx, post, updated, action === 'trash' ? 'delete' : 'restore', now, verifiedOriginals)
      await tx.set('posts', postId, updated)
      await tx.set('requests', key, { _id: key, ownerUserId: actor.publicUserId, kind: 'post-lifecycle', digest, result: postId, createdAt: now })
      return result(updated, now)
    }).catch((error) => {
      if (!(error instanceof ApiError) && error?.code === 'DATABASE_TRANSACTION_CONFLICT')
        fail('CONFLICT', '帖子状态发生并发冲突，请刷新后重试。')
      throw error
    })
  }
}

module.exports = { bumpFeedRevision, createPostLifecycle }
