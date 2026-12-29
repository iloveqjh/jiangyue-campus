const { Buffer } = require('node:buffer')
const { accountVisibility, active, admin, currentUser, findUserAccount, freshUser, owner, readableAccount, userKey, writeRecipientAccount, writeUser } = require('./auth')
const { createCampusAccountActions } = require('./campus-account')
const { commentCollection, commentPageInput, finishCommentPage, getComment, getComments, listCommentBatch, privateCommentPrefix } = require('./comment-storage')
const { commentDto, currentUserDto, needsProfileSetup, notificationDto, postDto, publicUser, reportDto } = require('./dto')
const { archived, createFeedActions, feedSettings, historical, postFilter } = require('./feed')
const { createMaterialDiscussionActions } = require('./material-discussions')
const { createMaterialProposalActions } = require('./material-proposals')
const { createMaterialsActions } = require('./materials')
const { createMediaPostHooks, mediaIntent } = require('./media-posts')
const { assertPublishable, postText } = require('./moderation')
const { bumpFeedRevision, createPostLifecycle } = require('./post-lifecycle')
const { createPrivacyActions, erasedComment, erasedPost, finishContentDeletion } = require('./privacy')
const { createProductFeedbackActions } = require('./product-feedback')
const { productFeedbackMedia } = require('./product-feedback-media')
const { avatarSource, profileAvatar } = require('./profile-avatar')
const { defaultNickname, isSystemNickname, usesDefaultNickname } = require('./profile-name')
const { rateLimit } = require('./rate-limit')
const { createRecycleActions } = require('./recycle')
const { createShopActions, withPostStore } = require('./shops')
const { createStudentActions } = require('./student-account')
const { createStudentResetAdminActions } = require('./student-reset-admin')
const { assertTaskPostMutable, createTaskActions } = require('./tasks')
const { ApiError, clean, fail, hash, id, oneOf, page, pageInput, postInput, profileInput, progress, record, requestId, revision, text } = require('./validation')

const visible = row => row && row.visibility === 'active' && !row.trash
const publicComment = row => row && (row.audience === undefined || row.audience === 'public')
const canReadComment = (row, user) => publicComment(row) || (row?.audience === 'private' && [row.authorUserId, row.privateRecipientUserId].includes(user.publicUserId))
const anonymousActor = { publicUserId: 'user_deleted', displayName: '已删除用户' }
const digest = value => hash(clean(value))
const publicationKey = (user, kind, rid) => `req_${hash(user.publicUserId, kind, rid)}`
const nowMs = () => Date.now()
const reportTextErrors = ['CONTENT_REJECTED', 'MODERATION_UNAVAILABLE', 'RATE_LIMITED']

async function readableComment(row, user, readable) {
  if (!canReadComment(row, user))
    return false
  const erased = row.visibility === 'deleted'
  return ((erased && row.authorUserId === 'user_deleted') || await readable(row.authorUserId))
    && (publicComment(row) || (erased && row.privateRecipientUserId === 'user_deleted') || await readable(row.privateRecipientUserId))
}

function restorationVersion(row) {
  return digest([
    row.visibility,
    row.moderationRevision,
    row.moderatedAt,
    row.createdAt,
    row.editRevision,
    row.mediaRevision,
    row.mediaAssetIds,
    row.recoverableMediaAssetIds,
    row.content,
    row.location,
    row.eventTime,
    row.reward,
    row.deadline,
    row.context,
    row.authorUserId,
    row.postId,
    row.audience,
    row.privateRecipientUserId,
    row.privateRecipientAccountKey,
    row.rootCommentId,
    row.parentCommentId,
    row.replyToCommentId,
    row.replyToUserId,
  ])
}

function createApi(db, options = {}) {
  const clock = options.now || nowMs
  const moderation = options.moderation
  const shops = createShopActions(db, options)
  // Pausing shop access leaves previously stored reviews eligible for erasure.
  const privacy = createPrivacyActions(db, { now: clock, media: options.media, subscriptions: options.subscriptions, shopPrivacy: shops, profileSetupRequired: options.profileSetupRequired })
  const campusAccounts = createCampusAccountActions(db, clock)
  const students = {
    ...createStudentActions(db, options.studentAccounts, clock),
    ...createStudentResetAdminActions(db, options.studentAccounts, options.studentResetAdminUserKeys, clock),
  }
  const mediaPosts = createMediaPostHooks(options.media)
  const avatars = profileAvatar(options.media, clock)
  const subscriptions = options.subscriptions
  const settings = feedSettings(options)
  const enforceProfileSetup = options.profileSetupRequired === true
  const myProfile = user => currentUserDto(user, enforceProfileSetup)
  function assertProfileReady(user) {
    if (enforceProfileSetup && needsProfileSetup(user))
      fail('PROFILE_SETUP_REQUIRED', '请先完善头像和昵称，再发布。')
  }
  async function publicationAuthor(tx, user, publicWrite = true) {
    // The preceding in-transaction rate limit writes to the same user document.
    const latest = await freshUser(tx, user)
    if (publicWrite)
      assertProfileReady(latest)
    return latest
  }
  function assertNotArchived(post) {
    if (archived(post))
      fail('CONFLICT', '归档帖子目前仅可查看。')
  }
  async function postVisibility(postId) {
    const key = id(postId)
    const [post] = await db.getMany('posts', [key], { _id: true, visibility: true, trash: true, authorUserId: true })
    if (post && post._id !== key)
      throw new Error('Invalid database document identity')
    return post
  }
  async function postById(postId, allowOwner, user) {
    const post = await postVisibility(postId)
    if (!post || (!visible(post) && !(allowOwner && (post.authorUserId === user.publicUserId || user.role === 'admin'))))
      fail('NOT_FOUND', '帖子不存在或不可见。')
    if (!await readableAccount(db, post.authorUserId))
      fail('NOT_FOUND', '帖子不存在或不可见。')
    return post
  }
  async function commentById(commentId, user) {
    const comment = await getComment(db, id(commentId))
    if (!await readableComment(comment, user, accountVisibility(db)))
      fail('NOT_FOUND', '评论不存在或不可见。')
    return comment
  }
  async function replyContext(reader, post, user, replyToCommentId, requestedAudience) {
    let parent
    let replyTo
    if (replyToCommentId) {
      replyTo = await getComment(reader, replyToCommentId)
      if (!visible(replyTo) || replyTo.postId !== post._id || !canReadComment(replyTo, user))
        fail('NOT_FOUND', '回复目标不存在或不可见。')
      parent = replyTo.rootCommentId ? await getComment(reader, replyTo.rootCommentId) : replyTo
      if (!parent || parent.postId !== post._id || !canReadComment(parent, user))
        fail('NOT_FOUND', '评论串不存在或不可见。')
    }
    const privateTarget = replyTo?.audience === 'private' ? replyTo : parent?.audience === 'private' ? parent : undefined
    if (privateTarget && requestedAudience === 'public')
      fail('CONFLICT', '私密回复只能由原来的双方继续私密回复。')
    const audience = privateTarget ? 'private' : requestedAudience || 'public'
    const recipient = privateTarget
      ? privateTarget.authorUserId === user.publicUserId ? privateTarget.privateRecipientUserId : privateTarget.authorUserId
      : replyTo?.authorUserId || post.authorUserId
    if (audience === 'private' && (!recipient || recipient === user.publicUserId))
      fail('INVALID_INPUT', '请选择另一位同学作为私密回复对象。')
    return { parent, replyTo, audience, recipient }
  }
  async function sharedPost(postId, reader = db, author) {
    const post = await reader.get('posts', id(postId))
    if (!post)
      fail('NOT_FOUND', '帖子不存在。')
    if (post.visibility === 'deleted')
      fail('POST_DELETED', '这条帖子已被作者删除。')
    if (post.visibility === 'hidden' || post.visibility === 'trashed' || post.trash)
      fail('POST_HIDDEN', '这条帖子已被隐藏。')
    if (!visible(post))
      fail('FORBIDDEN', '无权查看这条帖子。')
    if (reader === db && !await (author ? author(post.authorUserId) : readableAccount(db, post.authorUserId)))
      fail('NOT_FOUND', '帖子不存在或不可见。')
    return post
  }
  async function currentPostDto(postId) {
    const authors = accountVisibility(db)
    const post = await sharedPost(postId, db, authors)
    if (!post.storeId && !post.linkedStore)
      return postDto(post, await authors.account(post.authorUserId))
    const references = await shops.postReferences([post])
    // Preserve the public post and author checks after reading the optional shop link.
    const current = accountVisibility(db)
    const confirmed = await sharedPost(postId, db, current)
    return postDto(withPostStore(confirmed, references), await current.account(confirmed.authorUserId))
  }
  function editAudit(post, user, now, kind) {
    // These records remain in the restricted posts collection and never enter DTOs.
    return [...(Array.isArray(post.editHistory) ? post.editHistory : []), clean({ kind, editorUserId: user.publicUserId, at: now, previous: { content: post.content, location: post.location, eventTime: post.eventTime, reward: post.reward, deadline: post.deadline, lostFoundMode: post.lostFoundMode, progressStatus: post.progressStatus } })].slice(-20)
  }
  function notificationIds(value, optional = false) {
    if (optional && value === undefined)
      return undefined
    if (!Array.isArray(value) || value.length > 50)
      fail('INVALID_INPUT', '通知标识列表无效。')
    return [...new Set(value.map(id))]
  }
  function publicationResult(prior, kind, expected) {
    if (prior.abandoned)
      fail('CONFLICT', '草稿已更新，请从当前草稿重新发布。')
    if (prior.revoked)
      fail(kind === 'post' ? 'POST_DELETED' : 'NOT_FOUND', '原内容已删除，请勿重放旧请求。')
    if (prior.digest !== expected)
      fail('CONFLICT', '请求标识已用于不同内容。')
    return prior.result
  }
  const publishing = new Map()
  async function idempotent(tx, user, kind, key, expected, create) {
    const prior = await tx.get('requests', key)
    if (prior)
      return publicationResult(prior, kind, expected)
    const result = await create()
    await tx.set('requests', key, { _id: key, ownerUserId: user.publicUserId, kind, digest: expected, result, createdAt: clock() })
    return result
  }
  async function publish(user, kind, rid, input, request, create, preflight) {
    const key = publicationKey(user, kind, rid)
    const expected = digest(input)
    const prior = await db.get('requests', key)
    if (prior)
      return publicationResult(prior, kind, expected)
    if (preflight)
      await preflight()
    // Only identical in-flight writes share work on this instance. Never cache
    // a decision or a DTO. Each caller still checks visibility after commit.
    const attempt = hash(user._id, key, expected)
    if (publishing.has(attempt))
      return publishing.get(attempt)
    const pending = commitPublication(user, kind, key, expected, request, create)
    publishing.set(attempt, pending)
    try {
      return await pending
    }
    finally {
      publishing.delete(attempt)
    }
  }
  async function commitPublication(user, kind, key, expected, request, create) {
    // Count every remote check attempt, including rejected/failed submissions.
    // This transaction commits before the network call and cannot be rolled back
    // by a later moderation rejection. Successful retries return above it.
    await db.transaction(tx => rateLimit(tx, user, `moderation-${kind}`, clock()))
    // No content/count/notification/request writes until an explicit pass.
    // Keep network calls outside CloudBase transactions (which can be retried).
    await assertPublishable(moderation, { ...request, openid: user.openid })
    return db.transaction(tx => idempotent(tx, user, kind, key, expected, () => create(tx, key)))
  }
  function moderatedRow(target, visibility, user) {
    return { ...target, visibility, moderatedAt: clock(), moderatorUserId: user.publicUserId, moderationRevision: (target.moderationRevision ?? 0) + 1 }
  }
  async function hideContent(tx, collection, target, user) {
    // A new hide decision fences pending restores even if already hidden.
    let hidden = moderatedRow(target, collection === 'posts' && target.trash ? 'trashed' : 'hidden', user)
    if (collection === 'posts') {
      delete hidden.pin
      if (settings.write || target.lifecycleRevision !== undefined)
        hidden.lifecycleRevision = (target.lifecycleRevision ?? 0) + 1
      if (settings.read)
        await bumpFeedRevision(tx, target)
      hidden = await mediaPosts.transition(tx, target, hidden, 'hide', clock())
    }
    await tx.set(collection, target._id, hidden)
    if (visible(target) && collection === 'comments' && publicComment(target)) {
      const post = await tx.get('posts', target.postId)
      if (post)
        await tx.set('posts', post._id, { ...post, commentCount: Math.max(0, post.commentCount - 1), updatedAt: clock() })
    }
    return hidden
  }
  async function moderationTransaction(callback) {
    try {
      return await db.transaction(callback)
    }
    catch (error) {
      if (error?.code === 'DATABASE_TRANSACTION_CONFLICT')
        fail('CONFLICT', '处置发生并发冲突，请刷新后重试。')
      throw error
    }
  }
  async function optionalReportText(user, kind, content) {
    if (!content)
      return undefined
    try {
      const runTransaction = kind === 'moderation-resolution' ? moderationTransaction : callback => db.transaction(callback)
      await runTransaction(async (tx) => {
        if (kind === 'moderation-resolution')
          admin(await freshUser(tx, user))
        await rateLimit(tx, user, kind, clock())
      })
      await assertPublishable(moderation, { kind: 'comment', content, openid: user.openid })
    }
    catch (error) {
      if (error instanceof ApiError && reportTextErrors.includes(error.code))
        return error.code
      throw error
    }
  }
  const actions = {
    async bootstrapCurrentUser(_, user) { return myProfile(user) },
    async updateMyCommunityProfile(input, user) {
      const profile = profileInput(input)
      const avatarId = input.avatarAssetId === null || input.avatarAssetId === undefined ? input.avatarAssetId : id(input.avatarAssetId)
      const completing = input.completeProfileSetup === true
      if (input.completeProfileSetup !== undefined && !completing)
        fail('INVALID_INPUT', '资料确认参数无效。')
      if (completing && (!avatarId || profile.displayName === '微信用户' || isSystemNickname(user.publicUserId, profile.displayName)))
        fail('INVALID_INPUT', '请先填写昵称并选择头像。')
      await db.transaction(tx => rateLimit(tx, user, 'moderation-profile', clock()))
      await assertPublishable(moderation, { kind: 'profile', content: [profile.displayName, profile.major, profile.className].filter(Boolean).join('\n'), openid: user.openid })
      const prepared = await avatars.prepare(avatarId, user)
      return db.transaction(async (tx) => {
        const latest = await writeUser(tx, user)
        if (completing && latest.profileSetupComplete !== true && (!prepared || avatarId === latest.avatarAssetId))
          fail('INVALID_INPUT', '请重新选择头像后确认资料。')
        const fallback = profile.displayName === defaultNickname || (usesDefaultNickname(latest) && isSystemNickname(latest.publicUserId, profile.displayName))
        const avatar = await avatars.commit(tx, avatarId, prepared, latest)
        const updated = clean({ ...latest, ...profile, usesDefaultNickname: fallback, ...avatar, ...(completing && { profileSetupComplete: true }), updatedAt: clock() })
        if (completing && !avatarSource(updated.avatar))
          fail('INVALID_INPUT', '请重新选择头像后确认资料。')
        await tx.set('users', user._id, updated)
        return myProfile(updated)
      })
    },
    async listPosts(input, user) {
      const q = record(input)
      const paging = pageInput(q)
      const filter = postFilter(q, user)
      const readable = accountVisibility(db)
      const rows = []
      let cursor = paging.cursor
      const batchLimit = paging.limit + 1
      let result
      for (let batch = 0; batch < 4; batch++) {
        // The final read supplies current content and media after visibility checks.
        const scanned = await db.list('posts', filter, {
          cursor,
          limit: batchLimit,
          fields: { _id: true, createdAt: true, visibility: true, trash: true, authorUserId: true, storeId: true },
        })
        await readable.preload(scanned.filter(visible).map(row => row.authorUserId))
        const allowed = await Promise.all(scanned.map(row => visible(row) && readable(row.authorUserId)))
        rows.push(...scanned.filter((_, index) => allowed[index]))
        if (rows.length > paging.limit || scanned.length < batchLimit) {
          result = page(rows, paging.limit, row => row)
          break
        }
        const last = scanned.at(-1)
        cursor = { time: last.createdAt, id: last._id }
      }
      // Legacy clients already treat this as a continuation boundary. Advance
      // past the scanned rows even when an entire page was withdrawn.
      result ??= { items: rows, hasMore: true, cursor: Buffer.from(JSON.stringify(cursor)).toString('base64url') }
      const storeReferences = await shops.postReferences(result.items)
      // Recheck the response after scanning. Keep the consumed boundaries so
      // revocation during the scan cannot skip the next eligible post.
      const current = new Map((await db.getMany('posts', result.items.map(row => row._id), { editHistory: false, mediaAssetIds: false, authorAccountKey: false })).map(row => [row._id, row]))
      const confirmAuthor = accountVisibility(db, true)
      await confirmAuthor.preload([...current.values()].filter(visible).map(row => row.authorUserId))
      const items = await Promise.all(result.items.map(async (row) => {
        const post = current.get(row._id)
        const author = visible(post) && await confirmAuthor.account(post.authorUserId)
        return author ? postDto(withPostStore(post, storeReferences), author) : undefined
      }))
      return { ...result, items: items.filter(Boolean) }
    },
    async getPost(input) { return currentPostDto(record(input).postId) },
    async createPost(input, user) {
      const raw = record(input)
      const rid = requestId(raw.clientRequestId)
      const ids = mediaIntent(raw)
      const fields = { ...postInput(raw), ...(ids !== undefined && { mediaAssetIds: ids }), ...(raw.storeId !== undefined && { storeId: id(raw.storeId) }) }
      if (fields.storeId && fields.category !== 'dynamic')
        fail('INVALID_INPUT', '请选择动态类型发布探店帖。')
      const result = await publish(user, 'post', rid, fields, { kind: 'post', content: postText(fields) }, async (tx, key) => {
        const now = clock()
        await rateLimit(tx, user, 'post', now)
        const author = await publicationAuthor(tx, user)
        const postId = `post_${hash(key).slice(0, 32)}`
        const media = await mediaPosts.attach(tx, author, undefined, postId, ids, now)
        const linkedStore = fields.storeId ? await shops.postReference(tx, fields.storeId) : undefined
        const post = { _id: postId, ...fields, ...media, ...(linkedStore && { linkedStore }), authorUserId: author.publicUserId, authorAccountKey: author._id, author: publicUser(author), visibility: 'active', progressStatus: defaultProgress(fields.category), commentCount: 0, createdAt: now, updatedAt: now }
        await tx.set('posts', postId, post)
        return postId
      }, () => assertProfileReady(user))
      return currentPostDto(result)
    },
    async closePostDraftRequest(input, user) {
      const rid = requestId(record(input).clientRequestId)
      const key = publicationKey(user, 'post', rid)
      return db.transaction(async (tx) => {
        const prior = await tx.get('requests', key)
        if (prior) {
          await freshUser(tx, user)
          if (prior.ownerUserId !== user.publicUserId || prior.kind !== 'post')
            fail('CONFLICT', '无法核对这条发布请求。')
          return prior.abandoned || prior.revoked ? { status: 'closed' } : { status: 'published', postId: id(prior.result) }
        }
        const now = clock()
        await rateLimit(tx, user, 'post-draft-close', now)
        // Competes for the same receipt as createPost. Whichever commits first
        // determines whether the old draft can publish or can be replaced.
        await tx.set('requests', key, { _id: key, ownerUserId: user.publicUserId, kind: 'post', abandoned: true, createdAt: now })
        return { status: 'closed' }
      })
    },
    async updatePost(input, user) {
      const raw = record(input)
      const fields = postInput(raw)
      const ids = mediaIntent(raw)
      const expectedRevision = revision(raw.expectedRevision)
      function editable(post, actor) {
        if (!visible(post))
          fail('NOT_FOUND', '帖子不存在或不可见。')
        owner(actor, post)
        assertNotArchived(post)
        if (fields.category !== post.category)
          fail('CONFLICT', '发布后不能更改内容类型。')
        // Older editors can send just their first three photos. Require the full
        // list they opened before allowing a multi-photo post to lose any refs.
        const previousIds = post.mediaAssetIds ?? []
        if (ids !== undefined && previousIds.length > 3 && JSON.stringify(ids) !== JSON.stringify(previousIds)
          && JSON.stringify(raw.expectedMediaAssetIds) !== JSON.stringify(previousIds)) {
          fail('CONFLICT', '请重新打开帖子，核对全部图片后再修改。')
        }
        if (JSON.stringify(fields.context) !== JSON.stringify(post.context))
          fail('CONFLICT', '发布后不能更改课程关联。')
        if (revision(post.editRevision ?? 0) !== expectedRevision)
          fail('CONFLICT', '这条内容已被更新。你的输入已保留，请读取当前内容并核对后再保存。')
        return post
      }
      const postId = id(raw.postId)
      const initialPost = editable(await db.get('posts', postId), await freshUser(db, user))
      await assertTaskPostMutable(db, initialPost)
      await db.transaction(tx => rateLimit(tx, user, 'moderation-edit', clock()))
      await assertPublishable(moderation, { kind: 'post', content: postText(fields), openid: user.openid })
      const saved = await db.transaction(async (tx) => {
        // Recheck visibility/permissions and concurrent edits after the remote check.
        const post = editable(await tx.get('posts', postId), await writeUser(tx, user))
        await assertTaskPostMutable(tx, post, 'edit')
        const now = clock()
        const media = await mediaPosts.attach(tx, user, post, postId, ids, now)
        const updated = { ...post, ...fields, ...media, updatedAt: now, editedAt: now, editRevision: (post.editRevision || 0) + 1, editHistory: editAudit(post, user, now, 'edit') }
        await tx.set('posts', post._id, updated)
        return postDto(updated)
      })
      return withPostStore(saved, await shops.postReferences([saved]))
    },
    async continueContentDeletion(input, user) {
      const raw = record(input)
      const kind = oneOf(raw.kind, ['post', 'comment'])
      const targetId = id(raw.id)
      // A device can have saved the marker before the initial request ever arrived.
      const started = await db.transaction(async (tx) => {
        const actor = await writeUser(tx, user)
        const target = kind === 'post' ? await tx.get('posts', targetId) : await getComment(tx, targetId)
        if (!target)
          return false
        owner(actor, target)
        return target.visibility === 'deleted' && !!(target.contentDeletion || target.contentErased)
      })
      if (started)
        await finishContentDeletion(db, user, kind, targetId, clock)
      return started
    },
    async deletePostIfCurrent(input, user) {
      return actions.deletePost(input, user, true)
    },
    async deletePost(input, user, guarded = false) {
      const raw = record(input)
      const postId = id(raw.postId)
      await db.transaction(async (tx) => {
        const post = await tx.get('posts', postId)
        if (!post)
          fail('NOT_FOUND', '帖子不存在或不可见。')
        owner(await writeUser(tx, user), post)
        if (post.trash && post.authorUserId !== user.publicUserId)
          fail('FORBIDDEN', '只有作者可以永久删除回收内容。')
        // The first committed erasure already discarded both revisions. Retries
        // must resume the original cursor, including a lost success response.
        if (post.visibility === 'deleted' && (post.contentErased || post.contentDeletion))
          return
        if (!['active', 'hidden', 'trashed', 'deleted'].includes(post.visibility))
          fail('NOT_FOUND', '帖子不存在或不可见。')
        const lifecycle = post.lifecycleRevision ?? 0
        if (guarded || raw.expected !== undefined) {
          const expected = record(raw.expected)
          const source = oneOf(expected.source, ['trash', 'detail'])
          const inScope = source === 'trash'
            ? post.trash && ['hidden', 'trashed'].includes(post.visibility)
            : visible(post) && revision(expected.editRevision) === (post.editRevision ?? 0) && expected.status === (post.progressStatus ?? null)
          if (revision(expected.lifecycleRevision) !== lifecycle || !inScope)
            fail('CONFLICT', '帖子已变化，请重新核对后再删除。')
        }
        else if (visible(post) && lifecycle !== 0) {
          // Legacy clients cannot prove that an active post was not restored.
          fail('CONFLICT', '请在新版中重新核对帖子后再删除。')
        }
        await assertTaskPostMutable(tx, post, 'delete')
        const now = clock()
        await mediaPosts.erase(tx, post, now)
        await tx.set('posts', post._id, { ...erasedPost(post, now), contentDeletion: post.contentDeletion || { stage: 0 } })
      })
      await finishContentDeletion(db, user, 'post', postId, clock)
      return null
    },
    async setPostStatus(input, user) {
      const raw = record(input)
      const postId = id(raw.postId)
      return db.transaction(async (tx) => {
        const post = await tx.get('posts', postId)
        if (!visible(post))
          fail('NOT_FOUND', '帖子不存在或不可见。')
        owner(await writeUser(tx, user), post)
        if (post.category === 'task')
          fail('CONFLICT', '请从任务详情操作接单、取消或完成任务。')
        const progressStatus = oneOf(raw.status, progress[post.category] || [])
        assertNotArchived(post)
        if (post.progressStatus === progressStatus)
          return postDto(post)
        if (post.category === 'lost-found' && ['returned', 'closed'].includes(post.progressStatus) && progressStatus !== 'processing')
          fail('CONFLICT', '失物状态已变化，请刷新后重试。')
        const now = clock()
        const updated = { ...post, progressStatus, updatedAt: now, editHistory: editAudit(post, user, now, 'status') }
        if (historical(updated, now))
          delete updated.pin
        if (settings.read && historical(updated, now) !== historical(post, now))
          await bumpFeedRevision(tx, post)
        await tx.set('posts', post._id, updated)
        return postDto(updated)
      })
    },
    async listComments(input, user) {
      const raw = record(input)
      const includePrivate = raw.includePrivate === true
      const post = await postById(raw.postId, false, user)
      active({ status: post.visibility })
      const paging = commentPageInput(raw)
      const rows = []
      let scanCursor = paging.cursor
      const readable = accountVisibility(db, true)
      let size = Math.min(50, paging.limit + 1)
      let result
      // Keep the existing database adapter and historical audience-less rows.
      // Bound each request's work; an empty readable page can still continue.
      for (let batch = 0; batch < 10; batch++) {
        const scanned = await listCommentBatch(db, post._id, user.publicUserId, { cursor: scanCursor, limit: size, ascending: paging.ascending }, includePrivate)
        const participants = scanned
          .filter(row => (includePrivate || publicComment(row)) && canReadComment(row, user))
          .flatMap(row => publicComment(row) ? [row.authorUserId] : [row.authorUserId, row.privateRecipientUserId])
        await readable.preload(participants.filter(id => id !== 'user_deleted'))
        const allowed = await Promise.all(scanned.map(row => (includePrivate || publicComment(row)) && readableComment(row, user, readable)))
        rows.push(...scanned.filter((_, index) => allowed[index]))
        if (rows.length > paging.limit || scanned.length < size) {
          result = page(rows, paging.limit, row => row)
          break
        }
        // One missing author usually leaves only the lookahead to fetch.
        // Keep wide scans for an empty first batch or repeated filtering.
        size = batch === 0 && rows.length ? paging.limit + 1 - rows.length : 50
        const last = scanned.at(-1)
        scanCursor = { time: last.createdAt, id: last._id }
      }
      result ??= { items: rows, hasMore: true, cursor: Buffer.from(JSON.stringify(scanCursor)).toString('base64url') }
      const items = await Promise.all(result.items.map(async row => commentDto(row, row.visibility === 'active' && await readable.account(row.authorUserId))))
      // A post may have been hidden or trashed while its participants were loading.
      const current = await postVisibility(post._id)
      if (!visible(current) || current.authorUserId !== post.authorUserId)
        fail('NOT_FOUND', '帖子不存在或不可见。')
      return finishCommentPage({ ...result, items }, paging.ascending)
    },
    async getComment(input, user) {
      const raw = record(input)
      const comment = await commentById(raw.commentId, user)
      if (raw.includePrivate !== true && !publicComment(comment))
        fail('NOT_FOUND', '评论不存在或不可见。')
      await sharedPost(comment.postId)
      const author = comment.visibility === 'active' && await findUserAccount(db, comment.authorUserId)
      return commentDto(comment, author)
    },
    async createPrivateComment(input, user) {
      return actions.createComment(input, user, true)
    },
    async createComment(input, user, privateAction = false) {
      const raw = record(input)
      const rid = requestId(raw.clientRequestId)
      const postId = id(raw.postId)
      const body = text(raw.content, 500)
      const replyToCommentId = raw.replyToCommentId ? id(raw.replyToCommentId) : undefined
      const requestedAudience = privateAction ? 'private' : 'public'
      if (raw.audience !== undefined && raw.audience !== requestedAudience)
        fail('INVALID_INPUT', '回复的可见范围与发送方式不一致。')
      const initialPost = await sharedPost(postId)
      assertNotArchived(initialPost)
      const initial = await replyContext(db, initialPost, user, replyToCommentId, requestedAudience)
      const recipientAccount = await findUserAccount(db, initial.recipient)
      let deferWechat = false
      if (initial.audience === 'public' && initial.recipient !== user.publicUserId) {
        try {
          deferWechat = subscriptions?.isCommentEnabled?.() === true
        }
        catch {
          console.warn('communityApi comment subscription unavailable')
        }
      }
      // Preserve the digest of historical public requests, including retries.
      const intent = { postId, content: body, replyToCommentId, ...(initial.audience === 'private' ? { audience: 'private' } : {}) }
      const commentId = await publish(user, 'comment', rid, intent, { kind: replyToCommentId ? 'reply' : 'comment', content: body }, async (tx, key) => {
        const now = clock()
        await rateLimit(tx, user, 'comment', now)
        const post = await tx.get('posts', postId)
        if (!visible(post))
          fail('NOT_FOUND', '帖子不存在或不可见。')
        assertNotArchived(post)
        const { parent, replyTo, audience, recipient } = await replyContext(tx, post, user, replyToCommentId, requestedAudience)
        if (audience !== initial.audience || recipient !== initial.recipient)
          fail('CONFLICT', '回复对象已变化，请重新确认。')
        await writeRecipientAccount(tx, recipientAccount)
        // Fence source documents against account/content deletion in flight.
        if (replyTo)
          await tx.set(commentCollection(replyTo._id), replyTo._id, replyTo)
        const prefix = audience === 'private' ? privateCommentPrefix : 'comment_'
        const cid = `${prefix}${hash(key).slice(0, 32)}`
        const author = publicUser(await publicationAuthor(tx, user, audience === 'public'))
        const comment = { _id: cid, postId: post._id, authorUserId: user.publicUserId, author, content: body, visibility: 'active', audience, privateRecipientUserId: audience === 'private' ? recipient : undefined, privateRecipientAccountKey: audience === 'private' ? recipientAccount._id : undefined, rootCommentId: parent?._id, parentCommentId: parent?._id, replyToCommentId: replyTo?._id, replyToUserId: replyTo?.authorUserId, createdAt: now, updatedAt: now }
        await tx.set(commentCollection(cid), cid, comment)
        await tx.set('posts', post._id, { ...post, commentCount: post.commentCount + (audience === 'public' ? 1 : 0), updatedAt: now })
        if (recipient !== user.publicUserId) {
          const nid = `notice_${hash(cid, recipient).slice(0, 32)}`
          const notice = { _id: nid, recipientUserId: recipient, actor: author, type: replyTo ? 'comment_reply' : 'post_comment', postId: post._id, commentId: cid, ...(audience === 'private' ? { privateComment: true } : { preview: body.slice(0, 80) }), postPreview: post.content.slice(0, 80), targetUnavailable: false, readAt: null, deleted: false, createdAt: now }
          if (deferWechat && audience === 'public')
            notice.subscriptionComment = { pending: true, recipientAccountKey: recipientAccount._id, actorAccountKey: user._id }
          await tx.set('notifications', nid, notice)
        }
        return cid
      }, initial.audience === 'public' ? () => assertProfileReady(user) : undefined)
      const comment = await getComment(db, commentId)
      // Request records are identifiers, never authority to re-expose removed content.
      if (!comment || comment.visibility !== 'active' || !canReadComment(comment, user))
        fail('NOT_FOUND', '评论已不存在或不可见。')
      await sharedPost(comment.postId)
      if (!await readableComment(comment, user, accountVisibility(db)))
        fail('NOT_FOUND', '评论已不存在或不可见。')
      return commentDto(comment)
    },
    async deleteComment(input, user) {
      const commentId = id(record(input).commentId)
      await db.transaction(async (tx) => {
        const comment = await getComment(tx, commentId)
        if (!comment)
          fail('NOT_FOUND', '评论不存在。')
        owner(await writeUser(tx, user), comment)
        if (comment.visibility === 'deleted' && comment.contentErased)
          return
        const post = await tx.get('posts', comment.postId)
        await tx.set(commentCollection(comment._id), comment._id, { ...erasedComment(comment, clock()), contentDeletion: comment.contentDeletion || { stage: 0 } })
        if (post && comment.visibility === 'active' && publicComment(comment))
          await tx.set('posts', post._id, { ...post, commentCount: Math.max(0, post.commentCount - 1), updatedAt: clock() })
      })
      await finishContentDeletion(db, user, 'comment', commentId, clock)
      return null
    },
    async listNotifications(input, user) {
      const readBefore = clock()
      const paging = pageInput(record(input))
      const filter = db.notificationFilter(user.publicUserId, input.includeFeedback === true)
      const rows = await db.list('notifications', filter, { ...paging, limit: paging.limit + 1 })
      const visibleRows = rows.slice(0, paging.limit)
      const [posts, comments, unreadCount] = await Promise.all([
        db.getMany('posts', [...new Set(visibleRows.map(row => row.postId).filter(Boolean))], {
          _id: true,
          visibility: true,
          trash: true,
          authorUserId: true,
          content: true,
        }),
        getComments(db, visibleRows.map(row => row.commentId).filter(Boolean), {
          _id: true,
          postId: true,
          visibility: true,
          authorUserId: true,
          privateRecipientUserId: true,
          audience: true,
          content: true,
        }),
        db.count('notifications', { ...filter, readAt: null }),
      ])
      const postsById = new Map(posts.map(post => [post._id, post]))
      const commentsById = new Map(comments.map(comment => [comment._id, comment]))
      const readable = accountVisibility(db)
      await readable.preload([
        ...visibleRows.map(row => row.actor?.publicUserId),
        ...posts.filter(visible).map(post => post.authorUserId),
        ...comments.filter(row => canReadComment(row, user)).flatMap(row => [row.authorUserId, row.privateRecipientUserId]),
      ])
      const result = page(rows, paging.limit, async (row) => {
        if (row.type === 'system' && row.feedbackId)
          return notificationDto(row)
        const post = postsById.get(row.postId)
        const comment = commentsById.get(row.commentId)
        const actor = await readable(row.actor.publicUserId) ? row.actor : anonymousActor
        return notificationDto({ ...row, actor }, {
          post: visible(post) && await readable(post.authorUserId) ? post : undefined,
          comment,
          canReadComment: await readableComment(comment, user, readable),
        })
      })
      const items = await Promise.all(result.items)
      return { ...result, items, unreadCount, readBefore }
    },
    async markNotificationsRead(input, user) {
      const ids = notificationIds(record(input).ids, true)
      const now = clock()
      if (input.readBefore !== undefined) {
        if (!ids || !Number.isSafeInteger(input.readBefore) || input.readBefore < 1)
          fail('INVALID_INPUT', '消息读取时间无效。')
        await db.markAllRead(user.publicUserId, now, Math.min(input.readBefore - 1, now), input.includeFeedback === true)
        if (ids.length)
          await db.updateNotifications(user.publicUserId, ids, { readAt: now })
      }
      else if (ids === undefined) {
        await db.markAllRead(user.publicUserId, now, now, input.includeFeedback === true)
      }
      else {
        await db.updateNotifications(user.publicUserId, ids, { readAt: now })
      }
      return null
    },
    async deleteNotifications(input, user) {
      const ids = notificationIds(record(input).ids)
      for (let offset = 0; offset < ids.length; offset += 30) {
        await db.transaction(async (tx) => {
          await writeUser(tx, user)
          for (const nid of ids.slice(offset, offset + 30)) {
            const notification = await tx.get('notifications', nid)
            if (notification?.recipientUserId === user.publicUserId)
              await tx.remove('notifications', nid)
          }
        })
      }
      return null
    },
    async reportContent(input, user) {
      const raw = record(input)
      const targetType = oneOf(raw.targetType, ['post', 'comment'])
      const targetId = id(raw.targetId)
      const reason = oneOf(raw.reason, ['spam', 'abuse', 'privacy', 'other'])
      const detail = text(raw.detail, 300, true)
      const now = clock()
      const target = targetType === 'post' ? await postById(targetId, false, user) : await commentById(targetId, user)
      if (targetType === 'comment')
        await postById(target.postId, false, user)
      if (target.visibility !== 'active')
        fail('NOT_FOUND', '内容不存在或不可见。')
      const key = `report_${hash(user.publicUserId, targetType, targetId)}`
      const existingResult = row => ({
        created: false,
        status: row.status,
        ...(detail && row.detail !== detail ? { textIssue: 'ALREADY_HANDLED' } : {}),
      })
      const prior = await db.get('reports', key)
      if (prior)
        return existingResult(prior)
      const textIssue = await optionalReportText(user, 'moderation-feedback', detail)
      return db.transaction(async (tx) => {
        await writeUser(tx, user)
        const existing = await tx.get('reports', key)
        if (existing)
          return existingResult(existing)
        const currentTarget = await tx.get(targetType === 'post' ? 'posts' : commentCollection(targetId), targetId)
        if (!visible(currentTarget))
          fail('NOT_FOUND', '内容不存在或不可见。')
        await tx.set(targetType === 'post' ? 'posts' : commentCollection(targetId), targetId, currentTarget)
        if (targetType === 'comment' && (!canReadComment(currentTarget, user) || !visible(await tx.get('posts', currentTarget.postId))))
          fail('NOT_FOUND', '帖子不存在或不可见。')
        await rateLimit(tx, user, 'report', now)
        await tx.set('reports', key, { _id: key, reporterUserId: user.publicUserId, targetType, targetId, targetPreview: currentTarget.audience === 'private' ? '' : currentTarget.content.slice(0, 160), targetPostId: currentTarget.postId, reason, detail: textIssue ? '' : detail, status: 'open', createdAt: now })
        return { created: true, status: 'open', ...(textIssue ? { textIssue } : {}) }
      })
    },
    async listReports(input, user) {
      admin(await freshUser(db, user))
      const raw = record(input)
      const paging = pageInput(raw)
      const status = oneOf(raw.status ?? 'open', ['open', 'resolved'])
      const rows = await db.list('reports', { status }, { ...paging, limit: paging.limit + 1 })
      const visibleRows = rows.slice(0, paging.limit)
      const comments = await getComments(db, visibleRows.filter(row => row.targetType === 'comment').map(row => row.targetId))
      const postIds = new Set([...visibleRows.filter(row => row.targetType === 'post').map(row => row.targetId), ...comments.map(row => row.postId)])
      const posts = await db.getMany('posts', [...postIds])
      admin(await freshUser(db, user))
      const postsById = new Map(posts.map(row => [row._id, row]))
      const commentsById = new Map(comments.map(row => [row._id, row]))
      return page(rows, paging.limit, (row) => {
        const comment = row.targetType === 'comment' ? commentsById.get(row.targetId) : undefined
        return row.targetType === 'post' ? reportDto(row, postsById.get(row.targetId)) : reportDto(row, comment, !!postsById.get(comment?.postId)?.trash)
      })
    },
    async resolveReport(input, user) {
      admin(await freshUser(db, user))
      const raw = record(input)
      const reportId = id(raw.reportId)
      const action = oneOf(raw.action, ['dismiss', 'hide'])
      const adminNote = text(raw.adminNote, 300, true)
      const prior = await db.get('reports', reportId)
      if (!prior)
        fail('NOT_FOUND', '举报不存在。')
      const textIssue = prior.status === 'resolved' ? undefined : await optionalReportText(user, 'moderation-resolution', adminNote)
      return moderationTransaction(async (tx) => {
        admin(await writeUser(tx, user))
        const report = await tx.get('reports', reportId)
        if (!report)
          fail('NOT_FOUND', '举报不存在。')
        const collection = report.targetType === 'post' ? 'posts' : commentCollection(report.targetId)
        let target = await tx.get(collection, report.targetId)
        const parentTrashed = report.targetType === 'comment' && target && !!(await tx.get('posts', target.postId))?.trash
        if (report.status === 'resolved') {
          const sameDecision = action === 'dismiss'
            ? report.resolution === 'dismissed'
            : ['content_hidden', 'already_hidden', 'content_unavailable'].includes(report.resolution)
          if (!sameDecision || (action === 'hide' && target && !['hidden', 'trashed', 'deleted'].includes(target.visibility)))
            fail('CONFLICT', '举报已处置或内容状态已变化，本次操作未执行。')
          const saved = reportDto(report, target, parentTrashed)
          return { ...saved, ...(adminNote && report.adminNote !== adminNote ? { textIssue: 'ALREADY_HANDLED' } : {}) }
        }
        if (prior.status === 'resolved')
          fail('CONFLICT', '举报状态已变化，请重新加载。')
        let resolution = 'dismissed'
        if (action === 'hide') {
          if (!target || target.visibility === 'deleted') {
            resolution = 'content_unavailable'
          }
          else {
            if (!['active', 'hidden', 'trashed'].includes(target.visibility))
              fail('CONFLICT', '当前状态下无法隐藏被举报内容。')
            resolution = ['hidden', 'trashed'].includes(target.visibility) ? 'already_hidden' : 'content_hidden'
            target = await hideContent(tx, collection, target, user)
          }
        }
        const resolvedAt = clock()
        const resolved = { ...report, status: 'resolved', resolution, adminNote: textIssue ? '' : adminNote, resolverUserId: user.publicUserId, resolvedAt }
        // Resolve exactly the selected report together with the target mutation.
        // Other reports remain in the paginated queue; no unbounded query/write
        // loop, no success DTO manufactured for an unsaved old report.
        await tx.set('reports', report._id, resolved)
        const saved = reportDto(resolved, target, parentTrashed)
        return { ...saved, ...(textIssue ? { textIssue } : {}) }
      })
    },
    async moderateContent(input, user) {
      admin(await freshUser(db, user))
      const raw = record(input)
      const targetType = oneOf(raw.targetType, ['post', 'comment'])
      const targetId = id(raw.targetId)
      const visibility = oneOf(raw.visibility, ['active', 'hidden'])
      const collection = targetType === 'post' ? 'posts' : commentCollection(targetId)
      let approvedVersion
      let verifiedOriginals
      let author
      let recipient
      if (visibility === 'active') {
        const target = await db.get(collection, targetId)
        if (!target)
          fail('NOT_FOUND', '内容不存在。')
        if (targetType === 'post' && target.trash)
          fail('CONFLICT', '这条帖子处于作者回收状态。')
        if (target.visibility === 'hidden') {
          if (typeof target.authorUserId !== 'string' || !target.authorUserId)
            fail('CONFLICT', '内容的原作者无效，无法恢复。')
          if (targetType === 'comment') {
            await sharedPost(target.postId)
            if (target.audience !== 'private' && !publicComment(target))
              fail('CONFLICT', '评论的可见范围无效，无法恢复。')
            if (target.audience === 'private') {
              if (typeof target.privateRecipientUserId !== 'string' || !target.privateRecipientUserId || target.privateRecipientUserId === target.authorUserId)
                fail('CONFLICT', '私密评论的接收人无效，无法恢复。')
              recipient = await findUserAccount(db, target.privateRecipientUserId)
              if (target.privateRecipientAccountKey && recipient._id !== target.privateRecipientAccountKey)
                fail('CONFLICT', '私密评论的接收人已变化，无法恢复。')
            }
          }
          author = await findUserAccount(db, target.authorUserId)
          await db.transaction(async (tx) => {
            admin(await freshUser(tx, user))
            await rateLimit(tx, user, 'moderation-restore', clock())
          })
          await assertPublishable(moderation, {
            kind: targetType === 'post' ? 'post' : target.replyToCommentId ? 'reply' : 'comment',
            content: targetType === 'post' ? postText(target) : target.content,
            openid: author.openid,
          })
          if (targetType === 'post')
            verifiedOriginals = await mediaPosts.verifyRestore(target)
          approvedVersion = restorationVersion(target)
        }
      }
      await moderationTransaction(async (tx) => {
        admin(await writeUser(tx, user))
        const target = await tx.get(collection, targetId)
        if (!target)
          fail('NOT_FOUND', '内容不存在。')
        if (!['active', 'hidden', 'trashed'].includes(target.visibility))
          fail('CONFLICT', '当前状态下不能恢复或隐藏内容。')
        if (visibility === 'hidden') {
          await hideContent(tx, collection, target, user)
          return
        }
        if (targetType === 'post' && target.trash)
          fail('CONFLICT', '这条帖子处于作者回收状态。')
        if (!approvedVersion && visible(target))
          return
        if (!approvedVersion || approvedVersion !== restorationVersion(target))
          fail('CONFLICT', '内容、处置状态或可见范围已变化，请重新发起审核。')
        await writeUser(tx, author)
        if (recipient)
          await writeRecipientAccount(tx, recipient)
        const post = targetType === 'comment' ? await sharedPost(target.postId, tx) : undefined
        const restored = targetType === 'post'
          ? await mediaPosts.transition(tx, target, moderatedRow(target, 'active', user), 'restore', clock(), verifiedOriginals)
          : moderatedRow(target, 'active', user)
        await tx.set(collection, target._id, restored)
        if (targetType === 'post' && settings.read)
          await bumpFeedRevision(tx, target)
        if (post) {
          // Also fence a private restore against concurrent hiding/deletion of its post.
          await tx.set('posts', post._id, publicComment(target)
            ? { ...post, commentCount: Math.max(0, post.commentCount + 1), updatedAt: clock() }
            : post)
        }
      })
      return null
    },
  }
  Object.assign(actions, createMaterialsActions(db, options))
  Object.assign(actions, createMaterialDiscussionActions(db, {
    now: clock,
    materialDiscussionsEnabled: options.materialDiscussionsEnabled,
    materialDiscussionReviewsEnabled: options.materialDiscussionReviewsEnabled,
    moderation,
    moderationBudgetMs: options.moderationBudgetMs,
    shopForMaterial: options.shops?.enabled === true || options.shops?.preview === true
      ? async (kind, materialId) => (await shops.dispatch({ op: 'findStore', kind, materialId })).storeId
      : undefined,
  }))
  Object.assign(actions, createMaterialProposalActions(db, options))
  Object.assign(actions, require('./course-resource-catalog').createCourseResourceCatalogActions(db, options))
  let draftCampusMaterial
  actions.draftCampusMaterial = (input, user) => {
    draftCampusMaterial ??= require('./material-draft-ai').createMaterialDraftAI(db, { complete: options.materialDraftCompletion, clock })
    return draftCampusMaterial(input, user)
  }
  let draftMaterialProposal
  actions.draftMaterialProposal = (input, user) => {
    draftMaterialProposal ??= require('./material-proposal-ai').createMaterialProposalAI(db, {
      proposalsEnabled: options.materialProposalsEnabled,
      enabled: options.materialProposalAIEnabled,
      complete: options.materialProposalDraftCompletion,
      clock,
    })
    return draftMaterialProposal(input, user)
  }
  Object.assign(actions, createProductFeedbackActions(db, {
    now: clock,
    moderation,
    moderationBudgetMs: options.moderationBudgetMs,
    productFeedbackMedia: options.productFeedbackMedia ?? productFeedbackMedia(options.media, clock),
  }))
  let answerCampusQuestion
  actions.answerCampusQuestion = (input, actorKey) => {
    answerCampusQuestion ??= require('./campus-assistant').createCampusAssistant(db, { select: options.assistantSelector, approved: options.assistantApprovedSources, clock })
    return answerCampusQuestion(input, actorKey)
  }
  let askCampusAgent
  actions.askCampusAgent = (input, actorKey) => {
    askCampusAgent ??= require('./campus-agent').createCampusAgent(db, { complete: options.assistantAgentCompletion, approved: options.assistantApprovedSources, clock })
    return askCampusAgent(input, actorKey)
  }
  let planCampusTask
  actions.planCampusTask = (input, actorKey) => {
    planCampusTask ??= require('./campus-task').createCampusTask(db, { complete: options.assistantAgentCompletion, clock })
    return planCampusTask(input, actorKey)
  }
  let prioritizeCampusNotice
  actions.prioritizeCampusNotice = (input, actorKey) => {
    prioritizeCampusNotice ??= require('./campus-notice-priority').createCampusNoticePriority(db, {
      complete: options.campusNoticeModelEnabled === true ? options.assistantAgentCompletion : undefined,
      clock,
    })
    return prioritizeCampusNotice(input, actorKey)
  }
  Object.assign(actions, createTaskActions(db, options))
  const changePostLifecycle = createPostLifecycle(db, settings, clock, moderation, mediaPosts)
  Object.assign(actions, createFeedActions(db, settings, clock, shops.postReferences), createRecycleActions(db, settings, clock), {
    async changePostLifecycle(input, user) {
      const result = await changePostLifecycle(input, user)
      if (result.post)
        result.post = withPostStore(result.post, await shops.postReferences([result.post]))
      return result
    },
  })
  if (options.media?.actions)
    Object.assign(actions, options.media.actions)
  if (subscriptions?.actions)
    Object.assign(actions, subscriptions.actions)
  return async (event, openid, appId) => {
    let accountLookupAction
    try {
      const envelope = record(event)
      const action = text(envelope.action, 80)
      if (Object.hasOwn(students, action))
        return { ok: true, data: await students[action](envelope.input || {}, openid, appId) }
      if (Object.hasOwn(campusAccounts, action))
        return { ok: true, data: await campusAccounts[action](envelope.input || {}, openid) }
      if (Object.hasOwn(privacy, action))
        return { ok: true, data: await privacy[action](envelope.input || {}, openid) }
      if (action === 'shops') {
        const user = await db.get('users', userKey(openid))
        return { ok: true, data: await shops.dispatch(envelope.input || {}, user) }
      }
      const handler = actions[action]
      if (!Object.hasOwn(actions, action))
        fail('INVALID_INPUT', '不支持的操作。')
      if (action === 'getMaterialPlacePhotos') {
        userKey(openid)
        return { ok: true, data: await handler(envelope.input || {}, openid) }
      }
      if (['listMaterials', 'getMaterial', 'listMaterialDiscussions', 'getMaterialDiscussionPhotos', 'getCourseResourceCatalog', 'answerCampusQuestion', 'askCampusAgent', 'planCampusTask', 'prioritizeCampusNotice'].includes(action)) {
        // Public campus facts do not enroll a community account. The trusted
        // platform context is still required; maintenance/private inboxes are not public.
        const actorKey = userKey(openid)
        return { ok: true, data: await handler(envelope.input || {}, actorKey) }
      }
      accountLookupAction = action
      const user = await currentUser(db, openid, clock())
      accountLookupAction = undefined
      return { ok: true, data: await handler(envelope.input || {}, user) }
    }
    catch (error) {
      if (error instanceof ApiError)
        return { ok: false, error: { code: error.code, message: error.message } }
      // Do not log the exception object: SDK/database errors may contain request data or identity metadata.
      if (accountLookupAction)
        console.error('communityApi account lookup failed', accountLookupAction)
      else
        console.error('communityApi internal error')
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: '服务暂不可用。' } }
    }
  }
}
function defaultProgress(category) {
  return ({ 'help': 'pending', 'lost-found': 'processing', 'task': 'open', 'activity': 'upcoming' })[category]
}
module.exports = { createApi }
