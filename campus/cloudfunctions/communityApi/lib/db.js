const { clean, fail } = require('./validation')

// Only this adapter knows the wx-server-sdk query/transaction API.
function createDatabase(db, { pgDocument = false } = {}) {
  function transactionError(error) {
    // wx-server-sdk 4.0.2 drops the provider's conflict code on document reads
    // and writes, while CloudBase runTransaction retries only that exact code.
    // Restore it only for this SDK envelope and a specific provider marker.
    // Generic system/network failures and business CONFLICT must still abort.
    const message = typeof error?.errMsg === 'string' ? error.errMsg : ''
    if (error?.errCode === -501001 && /^document\.(?:get|set|remove):fail /.test(message)
      && (/\bDATABASE_TRANSACTION_CONFLICT\b/.test(message) || /\. database transaction conflict$/.test(message))) {
      const conflict = new Error('Database transaction conflict')
      conflict.code = 'DATABASE_TRANSACTION_CONFLICT'
      return conflict
    }
    return error
  }
  function rows(result) {
    if (!result || !Array.isArray(result.data))
      throw new Error('Invalid database query response')
    return result.data
  }
  async function count(collection, filter) {
    const result = await db.collection(collection).where(filter).count()
    if (!result || !Number.isSafeInteger(result.total) || result.total < 0)
      throw new Error('Invalid database count response')
    return result.total
  }
  function documents(source) {
    return {
      async get(collection, id) {
        try {
          const result = await source.collection(collection).doc(id).get()
          if (!result || !Object.hasOwn(result, 'data'))
            throw new Error('Invalid database document response')
          if (Array.isArray(result.data) && result.data.length > 1)
            throw new Error('Invalid database document response')
          const row = Array.isArray(result.data) ? result.data[0] : result.data
          if (row === null || (Array.isArray(result.data) && !result.data.length))
            return undefined
          if (!row || row._id !== id)
            throw new Error('Invalid database document identity')
          return row
        }
        catch (error) {
          // Locked wx-server-sdk emits exactly this message for an empty doc.get.
          // -1 also covers network/configuration failures and must never create users.
          const message = typeof error === 'string' ? error : error?.message
          const missing = `document with _id ${id} does not exist`
          if (message === missing || message === `document.get:fail ${missing}`)
            return undefined
          // The PG Document adapter uses a distinct, verified missing-record envelope.
          if (pgDocument && error?.errCode === -501001
            && error.errMsg === 'document.get:fail -501001 resource system error. Document not found') {
            return undefined
          }
          throw error
        }
      },
      async set(collection, id, value) {
        const { _id, ...data } = clean(value)
        await source.collection(collection).doc(id).set({ data })
      },
      async remove(collection, id) {
        await source.collection(collection).doc(id).remove()
      },
      async list(collection, filter, { limit = 20, cursor, ascending = false, fields } = {}) {
        const direction = ascending ? 'asc' : 'desc'
        const query = source.collection(collection).where(where(filter, cursor, ascending))
        const result = await (fields ? query.field(fields) : query).orderBy('createdAt', direction).orderBy('_id', direction).limit(limit).get()
        return rows(result)
      },
    }
  }
  function where(filter, cursor, ascending) {
    if (!cursor)
      return filter
    const compare = ascending ? db.command.gt : db.command.lt
    return db.command.and([filter, db.command.or([
      { createdAt: compare(cursor.time) },
      { createdAt: cursor.time, _id: compare(cursor.id) },
    ])])
  }
  function notificationFilter(userId, includeFeedback = false) {
    return { recipientUserId: userId, deleted: false, ...(!includeFeedback && { type: db.command.in(['post_comment', 'comment_reply', 'task_update']) }) }
  }
  return {
    ...documents(db),
    async commentRows(postId, userId, { cursor, limit = 50, ascending = false, includePrivate = false } = {}) {
      const cmd = db.command
      const audiences = [{ audience: cmd.exists(false) }, { audience: 'public' }]
      if (includePrivate) {
        audiences.push({ audience: 'private', authorUserId: userId }, { audience: 'private', privateRecipientUserId: userId })
      }
      const filter = cmd.and([{ postId }, cmd.or(audiences)])
      const direction = ascending ? 'asc' : 'desc'
      return rows(await db.collection('comments').where(where(filter, cursor, ascending)).orderBy('createdAt', direction).orderBy('_id', direction).limit(limit).get())
    },
    async feedPosts(filter, { until, since = 0, cursor, newer, limit, fields }) {
      const cmd = db.command
      const bounded = cmd.and([where(filter, cursor, false), where({ createdAt: cmd.gte(since).and(cmd.lte(until)) }, newer, true)])
      const query = db.collection('posts').where(bounded)
      return rows(await (fields ? query.field(fields) : query).orderBy('createdAt', 'desc').orderBy('_id', 'desc').limit(limit).get())
    },
    transaction: callback => db.runTransaction(async (tx) => {
      // CloudBase only documents doc reads/writes inside transactions.
      const { get, set, remove } = documents(tx)
      try {
        return await callback({ get, set, remove })
      }
      catch (error) {
        throw transactionError(error)
      }
    }),
    async scan(collection, { after, limit = 12, filter = {} } = {}) {
      const condition = after ? db.command.and([filter, { _id: db.command.gt(after) }]) : filter
      return rows(await db.collection(collection).where(condition).orderBy('_id', 'asc').limit(limit).get())
    },
    async getMany(collection, ids, fields) {
      if (!ids.length)
        return []
      const query = db.collection(collection).where({ _id: db.command.in(ids) })
      const result = await (fields ? query.field(fields) : query).limit(ids.length).get()
      return rows(result)
    },
    async accountsByPublicIds(ids, limit, includeProfiles = false) {
      const query = db.collection('users').where({ publicUserId: db.command.in(ids) })
      const projection = { publicUserId: true, deletion: true }
      if (includeProfiles)
        Object.assign(projection, { displayName: true, usesDefaultNickname: true, major: true, className: true, avatar: true })
      const result = await query.field(projection).limit(limit).get()
      return rows(result)
    },
    count,
    notificationFilter,
    async recyclePosts(authorUserId, { until, cursor, limit }) {
      const cmd = db.command
      const conditions = [{ authorUserId, 'visibility': cmd.in(['trashed', 'hidden']), 'trash.at': cmd.gte(0).and(cmd.lte(until)) }]
      if (cursor)
        conditions.push(cmd.or([{ 'trash.at': cmd.lt(cursor.time) }, { 'trash.at': cursor.time, '_id': cmd.lt(cursor.id) }]))
      return rows(await db.collection('posts').where(cmd.and(conditions)).orderBy('trash.at', 'desc').orderBy('_id', 'desc').limit(limit).get())
    },
    async markAllRead(userId, now, through = now, includeFeedback = false) {
      // One server update, no unbounded client loop; new notifications after now remain unread.
      const filter = { ...notificationFilter(userId, includeFeedback), readAt: null, createdAt: db.command.lte(through) }
      await db.collection('notifications').where(filter).update({ data: { readAt: now } })
      if (await count('notifications', filter))
        fail('INTERNAL_ERROR', '部分消息尚未标为已读，请刷新后重试。')
    },
    async updateNotifications(userId, ids, changes) {
      if (!ids.length)
        return
      const filter = { recipientUserId: userId, deleted: false, _id: db.command.in(ids) }
      if (changes.readAt !== undefined)
        filter.readAt = null
      await db.collection('notifications').where(filter).update({ data: changes })
      if (await count('notifications', filter))
        fail('INTERNAL_ERROR', '部分消息尚未处理，请刷新后重试。')
    },
  }
}
module.exports = { createDatabase }
