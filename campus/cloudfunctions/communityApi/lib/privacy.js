const { activateUser, userKey, writeUser } = require('./auth')
const { commentCollection, getComment } = require('./comment-storage')
const { currentUserDto } = require('./dto')
const { eraseMaterialDiscussionPhotos, materialDiscussionCollection } = require('./material-discussions')
const { eraseProposalPlacePhotos } = require('./material-place-photos')
const { materialProposalCollection } = require('./material-proposals')
const { createMediaPostHooks } = require('./media-posts')
const { markAccountMediaErasure } = require('./media/attachments')
const { clean, fail, record } = require('./validation')

const anonymous = { publicUserId: 'user_deleted', displayName: '已删除用户', major: '', className: '', profileSource: 'self_reported' }
// Append stages to preserve cursors of deletion jobs started by earlier versions.
const stages = ['posts', 'comments', 'notifications', 'reports', 'materialFeedback', 'requests', 'materialAudit', 'materials', 'task_contacts', 'task_applications', 'task_states']
const batchSize = 12

function erasedPost(row, now, eraseOwner = false) {
  return clean({ _id: row._id, category: row.category, visibility: 'deleted', content: '', authorUserId: eraseOwner ? 'user_deleted' : row.authorUserId, author: anonymous, commentCount: row.commentCount || 0, createdAt: row.createdAt, updatedAt: now, deletedAt: row.deletedAt || now, contentDeletion: row.contentDeletion })
}
function erasedComment(row, now, eraseOwner = false) {
  return clean({ _id: row._id, postId: row.postId, visibility: 'deleted', content: '', authorUserId: eraseOwner ? 'user_deleted' : row.authorUserId, author: anonymous, audience: row.audience, privateRecipientUserId: row.privateRecipientUserId, rootCommentId: row.rootCommentId, parentCommentId: row.parentCommentId, replyToCommentId: row.replyToCommentId, createdAt: row.createdAt, updatedAt: now, deletedAt: row.deletedAt || now, contentDeletion: row.contentDeletion })
}
function status(user, workflow = stages) {
  if (!user)
    return { status: 'absent', hasMore: false }
  if (!user.deletion)
    return { status: 'active', hasMore: false }
  return { status: 'deleting', stage: workflow[user.deletion.stage] || 'finalize', processed: user.deletion.processed, hasMore: true }
}
function confirmation(input) {
  if (record(input).confirm !== true)
    fail('INVALID_INPUT', '请明确确认此操作。')
}
function without(value, keys) {
  const result = { ...value }
  for (const key of keys)
    delete result[key]
  return result
}

async function eraseRow(tx, collection, row, user, now) {
  const uid = user.publicUserId
  if (collection === 'posts') {
    if (row.authorUserId === uid || row.author?.publicUserId === uid) {
      await tx.set(collection, row._id, without(erasedPost(row, now, true), ['contentDeletion']))
    }
    else {
      let updated = row
      if (row.editHistory?.some(entry => entry.editorUserId === uid))
        updated = { ...updated, editHistory: row.editHistory.map(entry => entry.editorUserId === uid ? without(entry, ['editorUserId']) : entry) }
      if (row.moderatorUserId === uid)
        updated = without(updated, ['moderatorUserId'])
      if (updated !== row)
        await tx.set(collection, row._id, updated)
    }
  }
  else if (collection === 'comments' || collection === 'private_comments') {
    if (row.authorUserId === uid || row.author?.publicUserId === uid || row.privateRecipientUserId === uid) {
      const post = await tx.get('posts', row.postId)
      if (row.visibility === 'active' && row.audience !== 'private' && post)
        await tx.set('posts', post._id, { ...post, commentCount: Math.max(0, post.commentCount - 1), updatedAt: now })
      const erased = erasedComment(row, now, row.authorUserId === uid || row.author?.publicUserId === uid)
      if (erased.privateRecipientUserId === uid)
        erased.privateRecipientUserId = 'user_deleted'
      await tx.set(collection, row._id, without(erased, ['contentDeletion']))
    }
    else {
      const keys = ['replyToUserId', 'moderatorUserId'].filter(key => row[key] === uid)
      if (keys.length)
        await tx.set(collection, row._id, without(row, keys))
    }
  }
  else if (collection === 'notifications') {
    if (row.recipientUserId === uid || row.actor?.publicUserId === uid) {
      await tx.remove(collection, row._id)
    }
    else {
      const post = row.postId ? await tx.get('posts', row.postId) : undefined
      const comment = row.commentId ? await getComment(tx, row.commentId) : undefined
      if (post?.visibility === 'deleted' || comment?.visibility === 'deleted') {
        await tx.set(collection, row._id, { ...row, postPreview: post?.visibility === 'deleted' ? '' : row.postPreview, preview: comment?.visibility === 'deleted' ? '' : row.preview, actor: comment?.visibility === 'deleted' ? anonymous : row.actor })
      }
    }
  }
  else if (collection === 'reports') {
    if (row.reporterUserId === uid) {
      await tx.remove(collection, row._id)
    }
    else {
      const target = await tx.get(row.targetType === 'post' ? 'posts' : commentCollection(row.targetId), row.targetId)
      let updated = row
      if (target?.visibility === 'deleted' || (target?.audience === 'private' && [target.authorUserId, target.privateRecipientUserId].includes(uid)))
        updated = { ...updated, targetPreview: '' }
      if (row.resolverUserId === uid)
        updated = without({ ...updated, adminNote: '' }, ['resolverUserId'])
      if (updated !== row)
        await tx.set(collection, row._id, updated)
    }
  }
  else if (collection === 'materialFeedback') {
    if (row.submitterUserId === uid)
      await tx.remove(collection, row._id)
    else if (row.resolverUserId === uid)
      await tx.set(collection, row._id, without({ ...row, result: '处理记录已删除' }, ['resolverUserId']))
  }
  else if (collection === materialDiscussionCollection && row.authorUserId === uid) {
    await eraseMaterialDiscussionPhotos(tx, row)
    await tx.remove(collection, row._id)
  }
  else if (collection === materialProposalCollection) {
    if (row.submitterUserId === uid) {
      await eraseProposalPlacePhotos(tx, row)
      await tx.remove(collection, row._id)
    }
    else if (row.reviewerUserId === uid) {
      await tx.set(collection, row._id, without({ ...row, ...(row.reason && { reason: '处理说明已删除' }) }, ['reviewerUserId']))
    }
  }
  else if (collection === 'productFeedback') {
    if (row.ownerUserId === uid) {
      await tx.remove(collection, row._id)
    }
    else {
      let updated = row
      if (row.assigneeUserId === uid)
        updated = without({ ...updated, status: updated.status === 'processing' ? 'pending' : updated.status }, ['assigneeUserId', 'assigneeAccountKey'])
      if (row.entries?.some(item => item.authorUserId === uid)) {
        updated = {
          ...updated,
          entries: row.entries.map(item => item.authorUserId === uid ? without({ ...item, content: '该处理记录已删除' }, ['authorUserId']) : item),
        }
      }
      if (updated !== row)
        await tx.set(collection, row._id, { ...updated, revision: row.revision + 1, updatedAt: now })
    }
  }
  else if (collection === 'requests') {
    if (row.ownerUserId === uid) {
      await tx.remove(collection, row._id)
    }
    else if (row.kind?.startsWith('product-feedback-') && row.feedbackId) {
      const feedback = await tx.get('productFeedback', row.feedbackId)
      if (!feedback || feedback.ownerUserId === uid)
        await tx.remove(collection, row._id)
    }
    else if (row.kind?.startsWith('material-proposal-') && row.proposalId) {
      const proposal = await tx.get(materialProposalCollection, row.proposalId)
      if (!proposal || proposal.submitterUserId === uid)
        await tx.remove(collection, row._id)
    }
    else if (['material-feedback', 'resolve-material-feedback'].includes(row.kind) && row.result?.id) {
      const feedback = await tx.get('materialFeedback', row.result.id)
      // A removed feedback record must not survive in another actor's cached result.
      if (!feedback)
        await tx.remove(collection, row._id)
      else if (row.result.result !== feedback.result || row.result.content !== feedback.content)
        await tx.set(collection, row._id, { ...row, result: { ...row.result, content: feedback.content, result: feedback.result } })
    }
  }
  else if (collection === 'materialAudit' && row.actorUserId === uid) {
    await tx.set(collection, row._id, without(row, ['actorUserId']))
  }
  else if (collection === 'materials') {
    // Current materials have no personal author fields. Cover legacy metadata
    // without deleting the shared campus information maintained for everyone.
    const keys = ['createdBy', 'updatedBy', 'authorUserId', 'actorUserId'].filter(key => row[key] === uid)
    if (keys.length)
      await tx.set(collection, row._id, without(row, keys))
  }
  else if (collection === 'task_contacts') {
    const post = await tx.get('posts', row.postId)
    const application = row.selectedApplicationId ? await tx.get('task_applications', row.selectedApplicationId) : undefined
    if (row.ownerUserId === uid || post?.visibility === 'deleted' || application?.applicantUserId === uid)
      await tx.remove(collection, row._id)
  }
  else if (collection === 'task_applications') {
    const post = await tx.get('posts', row.postId)
    if (row.applicantUserId === uid || post?.visibility === 'deleted') {
      const state = await tx.get('task_states', row.postId)
      if (state && post?.visibility !== 'deleted') {
        const selected = state.selectedApplicationId === row._id
        const updated = { ...state, applicationIds: state.applicationIds.filter(key => key !== row._id), revision: state.revision + 1, updatedAt: now }
        if (selected) {
          updated.status = ['completed', 'cancelled'].includes(state.status) ? state.status : 'open'
          updated.round++
          delete updated.selectedApplicationId
          delete updated.applicantAccountKey
          if (post)
            await tx.set('posts', post._id, { ...post, progressStatus: updated.status, updatedAt: now })
        }
        await tx.set('task_states', state._id, updated)
      }
      await tx.remove(collection, row._id)
    }
  }
  else if (collection === 'task_states') {
    const post = await tx.get('posts', row.postId)
    if (!post || post.visibility === 'deleted')
      await tx.remove(collection, row._id)
  }
}

function createPrivacyActions(db, options = {}) {
  const mediaCollections = options.media ? ['media_assets', 'media_wait', 'media_budgets', 'media_reservations', 'media_review_traces', 'media_chunks', 'media_finalize'] : []
  // Preserve every existing A-D numeric stage, including in-progress media and
  // subscription cursors. E is appended after the entire previous workflow.
  const shopCollections = options.shopPrivacy?.privacyStages ?? []
  const workflow = [...stages, ...mediaCollections, ...(options.subscriptions?.privacyStages ?? []), 'private_comments', 'productFeedback', ...shopCollections, materialProposalCollection, materialDiscussionCollection]
  const project = user => status(user, workflow)
  const mediaPosts = createMediaPostHooks(options.media)
  async function eraseFeature(tx, collection, row, user, now) {
    if (collection === 'media_assets') {
      // Reader grants on other authors' assets also contain the erased subject.
      await options.media.eraseRow?.(tx, collection, row, user, now)
      if (row.owner?.userId === user.publicUserId && row.state !== 'deleted')
        await markAccountMediaErasure(options.media.store.forTransaction(tx), { environment: options.media.environment, assetId: row.id, owner: row.owner, now })
    }
    else if (collection === 'media_wait' || collection === 'media_finalize') {
      if (row.owner?.userId === user.publicUserId) {
        if (row.state !== 'deleted')
          fail('DELETION_IN_PROGRESS', '图片已停止访问，后台原文件清理尚未完成，请稍后继续。')
        if (collection === 'media_finalize')
          await tx.remove('media_assets', row._id)
      }
    }
    else if (collection.startsWith('media_')) {
      const asset = row.assetId ? await tx.get('media_assets', row.assetId) : undefined
      if (row.ownerUserId === user.publicUserId || row.ownerAccountKey === user._id || row.owner?.userId === user.publicUserId || asset?.owner?.userId === user.publicUserId)
        await tx.remove(collection, row._id)
    }
    else if (shopCollections.includes(collection)) {
      await options.shopPrivacy.eraseRow(tx, collection, row, user, now)
    }
    else {
      await options.subscriptions?.eraseRow(tx, collection, row, user, now)
    }
  }
  const now = options.now || Date.now
  return {
    async getOwnDataDeletionStatus(_, openid) {
      return project(await db.get('users', userKey(openid)))
    },
    async activateMyCommunityAccount(input, openid) {
      confirmation(input)
      return currentUserDto(await activateUser(db, openid, now()), options.profileSetupRequired === true)
    },
    async startOwnDataDeletion(input, openid) {
      confirmation(input)
      const key = userKey(openid)
      return db.transaction(async (tx) => {
        const user = await tx.get('users', key)
        if (!user || user.deletion)
          return project(user)
        const updated = { ...user, deletion: { stage: 0, processed: 0 }, updatedAt: now() }
        await tx.set('users', key, updated)
        return project(updated)
      })
    },
    async processOwnDataDeletion(_, openid) {
      const key = userKey(openid)
      const user = await db.get('users', key)
      if (!user || !user.deletion)
        return project(user)
      const phase = user.deletion
      const collection = workflow[phase.stage]
      // A valid post can contain up to ten references. Four posts cost at most
      // 4 * (post read/write + ten asset read/writes) + three account operations
      // = 91, below the SDK transaction limit; configured image limits may vary.
      const limit = collection === 'posts' && options.media ? 4 : batchSize
      const scannedCollection = ['media_wait', 'media_finalize'].includes(collection) ? 'media_assets' : collection
      let rows = []
      if (collection) {
        try {
          rows = await db.scan(scannedCollection, { after: phase.after, limit })
        }
        catch (error) {
          // A disabled feature may never have created these optional tables.
          // Only the SDK's explicit missing-collection result proves emptiness;
          // permission, network and malformed responses must stop deletion.
          const optional = ['private_comments', 'productFeedback', materialProposalCollection, materialDiscussionCollection].includes(collection) || mediaCollections.includes(collection) || shopCollections.includes(collection) || options.subscriptions?.privacyStages?.includes(collection)
          if (!optional || (error?.errCode !== -502005 && error?.code !== 'DATABASE_COLLECTION_NOT_EXIST'))
            throw error
        }
      }
      return db.transaction(async (tx) => {
        const latest = await tx.get('users', key)
        if (!latest || !latest.deletion)
          return project(latest)
        // Two devices may continue the same job. A stale page must not move the cursor.
        if (latest.deletion.stage !== phase.stage || latest.deletion.after !== phase.after)
          return project(latest)
        await tx.set('users', key, latest)
        if (!collection) {
          await tx.remove('users', key)
          return project(undefined)
        }
        for (const candidate of rows) {
          const row = await tx.get(scannedCollection, candidate._id)
          if (row) {
            if (mediaCollections.includes(collection) || shopCollections.includes(collection) || options.subscriptions?.privacyStages?.includes(collection)) {
              await eraseFeature(tx, collection, row, latest, now())
            }
            else {
              if (collection === 'posts' && row.authorUserId === latest.publicUserId)
                await mediaPosts.erase(tx, row, now())
              await eraseRow(tx, collection, row, latest, now())
            }
          }
        }
        const deletion = rows.length < limit
          ? { stage: phase.stage + 1, processed: phase.processed + rows.length }
          : { ...phase, after: rows.at(-1)._id, processed: phase.processed + rows.length }
        const updated = { ...latest, deletion, updatedAt: now() }
        await tx.set('users', key, updated)
        return project(updated)
      })
    },
  }
}

// Single-content deletion keeps only the ownership key needed for authorization
// and a resumable cleanup cursor. Success is returned only once copies are gone.
async function finishContentDeletion(db, user, kind, targetId, now = Date.now) {
  const collection = kind === 'post' ? 'posts' : commentCollection(targetId)
  const isTask = kind === 'post' && (await db.get('posts', targetId))?.category === 'task'
  const steps = [
    { collection: 'notifications', filter: kind === 'post' ? { postId: targetId } : { commentId: targetId } },
    { collection: 'reports', filter: { targetType: kind, targetId } },
    { collection: 'requests', filter: { result: targetId } },
    ...(kind === 'comment' ? [{ collection: 'comments', filter: { replyToCommentId: targetId } }] : []),
  ]
  if (isTask) {
    steps.push(
      { collection: 'task_contacts', filter: { postId: targetId } },
      { collection: 'task_applications', filter: { postId: targetId } },
      { collection: 'task_states', filter: { postId: targetId } },
      { collection: 'requests', filter: { postId: targetId } },
    )
  }
  if (kind === 'post') {
    steps.push(
      { collection: 'comments', filter: { postId: targetId, audience: 'private' }, privateOnly: true, filteredScan: true },
      { collection: 'reports', filter: { targetPostId: targetId }, privateOnly: true },
    )
  }
  // Append only: older content-deletion jobs retain their persisted positions.
  if (kind === 'comment')
    steps.push({ collection: 'private_comments', filter: { replyToCommentId: targetId }, filteredScan: true })
  else
    steps.push({ collection: 'private_comments', filter: { postId: targetId }, privateOnly: true, filteredScan: true })
  for (let batch = 0; batch < 12; batch++) {
    const target = await db.get(collection, targetId)
    if (!target?.contentDeletion) {
      await db.transaction(tx => writeUser(tx, user))
      return
    }
    const phase = target.contentDeletion
    const step = steps[phase.stage]
    // Legacy scans use _id; the private-comment scan has a documented index.
    let rows = []
    if (step) {
      try {
        rows = await db.scan(step.collection, { after: phase.after, limit: batchSize, ...(step.filteredScan ? { filter: step.filter } : {}) })
      }
      catch (error) {
        if (step.collection !== 'private_comments' || (error?.errCode !== -502005 && error?.code !== 'DATABASE_COLLECTION_NOT_EXIST'))
          throw error
      }
    }
    await db.transaction(async (tx) => {
      await writeUser(tx, user)
      const latest = await tx.get(collection, targetId)
      if (!latest?.contentDeletion || latest.contentDeletion.stage !== phase.stage || latest.contentDeletion.after !== phase.after)
        return
      for (const candidate of rows) {
        const row = await tx.get(step.collection, candidate._id)
        if (!row)
          continue
        if (!Object.keys(step.filter).every(key => row[key] === step.filter[key]))
          continue
        if (step.privateOnly) {
          const comment = step.collection === 'reports' ? await getComment(tx, row.targetId) : row
          if (comment?.audience !== 'private')
            continue
        }
        if (step.collection === 'notifications')
          await tx.set(step.collection, row._id, kind === 'post' ? { ...row, postPreview: '' } : { ...row, preview: '', actor: anonymous })
        else if (step.collection === 'reports')
          await tx.set(step.collection, row._id, { ...row, targetPreview: '' })
        else if (step.collection === 'requests' && row.kind === 'task')
          await tx.remove(step.collection, row._id)
        else if (step.collection === 'requests')
          await tx.set(step.collection, row._id, clean({ _id: row._id, ownerUserId: row.ownerUserId, kind: row.kind, revoked: true, createdAt: row.createdAt }))
        else if (step.collection.startsWith('task_'))
          await tx.remove(step.collection, row._id)
        else if (step.privateOnly)
          await tx.set(step.collection, row._id, erasedComment(row, now()))
        else
          await tx.set(step.collection, row._id, without(row, ['replyToUserId']))
      }
      const contentDeletion = !step ? undefined : rows.length < batchSize ? { stage: phase.stage + 1 } : { ...phase, after: rows.at(-1)._id }
      await tx.set(collection, targetId, clean({ ...latest, contentDeletion, contentErased: !contentDeletion, updatedAt: now() }))
    })
  }
  if ((await db.get(collection, targetId))?.contentDeletion)
    fail('DELETION_IN_PROGRESS', '正文已删除，相关副本仍在清理，请再次删除以继续。')
}

module.exports = { createPrivacyActions, erasedPost, erasedComment, finishContentDeletion }
