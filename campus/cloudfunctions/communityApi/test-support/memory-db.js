function project(rows, fields) {
  if (!fields)
    return structuredClone(rows)
  const inclusive = Object.values(fields).some(Boolean)
  return structuredClone(rows.map(row => Object.fromEntries(
    Object.entries(row).filter(([key]) => fields[key] ?? (key === '_id' || !inclusive)),
  )))
}

function memoryDb() {
  const collections = new Map()
  let queue = Promise.resolve()
  function table(name) {
    if (!collections.has(name))
      collections.set(name, new Map())
    return collections.get(name)
  }
  const db = {
    notificationFilter(userId, includeFeedback) {
      return { recipientUserId: userId, deleted: false, ...(!includeFeedback && { type: ['post_comment', 'comment_reply', 'task_update'] }) }
    },
    async get(name, id) { return structuredClone(table(name).get(id)) },
    async getMany(name, ids, fields) { return project([...table(name).values()].filter(row => ids.includes(row._id)), fields) },
    async accountsByPublicIds(ids, limit) {
      return structuredClone([...table('users').values()].filter(row => ids.includes(row.publicUserId)).slice(0, limit))
    },
    async set(name, id, value) { table(name).set(id, structuredClone({ ...value, _id: id })) },
    async remove(name, id) { table(name).delete(id) },
    async scan(name, { after, limit = 12, filter = {} } = {}) {
      return structuredClone([...table(name).values()]
        .filter(row => (!after || row._id > after) && Object.keys(filter).every(key => key.split('.').reduce((value, part) => value?.[part], row) === filter[key]))
        .sort((a, b) => a._id < b._id ? -1 : a._id > b._id ? 1 : 0).slice(0, limit))
    },
    transaction(callback) {
      const operation = queue.then(async () => {
        const snapshot = structuredClone(collections)
        let operations = 0
        function operation(method, ...args) {
          if (++operations > 100)
            throw new Error('Transaction operation limit exceeded')
          return db[method](...args)
        }
        try {
          // Deliberately do not provide queries in transactions: a permissive
          // memory adapter must not conceal unsupported CloudBase usage.
          return await callback({ get: (...args) => operation('get', ...args), set: (...args) => operation('set', ...args), remove: (...args) => operation('remove', ...args) })
        }
        catch (error) {
          collections.clear()
          for (const [name, rows] of snapshot) collections.set(name, rows)
          throw error
        }
      })
      queue = operation.catch(() => {})
      return operation
    },
    async list(name, filter, { limit = 20, cursor, ascending = false, fields } = {}) {
      const matches = (row, key) => {
        const value = key.split('.').reduce((entry, part) => entry?.[part], row)
        return name === 'notifications' && key === 'type' && Array.isArray(filter[key]) ? filter[key].includes(value) : value === filter[key]
      }
      let rows = [...table(name).values()].filter(row => Object.keys(filter).every(key => matches(row, key)))
      rows.sort((a, b) => (a.createdAt - b.createdAt || (a._id < b._id ? -1 : Number(a._id > b._id))) * (ascending ? 1 : -1))
      if (cursor) {
        rows = rows.filter((row) => {
          const after = row.createdAt > cursor.time || (row.createdAt === cursor.time && row._id > cursor.id)
          const before = row.createdAt < cursor.time || (row.createdAt === cursor.time && row._id < cursor.id)
          return ascending ? after : before
        })
      }
      return project(rows.slice(0, limit), fields)
    },
    async count(name, filter) { return (await db.list(name, filter, { limit: Infinity })).length },
    async commentRows(postId, userId, { cursor, limit = 50, ascending = false, includePrivate = false } = {}) {
      const rows = await db.list('comments', { postId }, { limit: Infinity, ascending, cursor })
      return rows.filter(row => row.audience === undefined || row.audience === 'public'
        || (includePrivate && row.audience === 'private' && [row.authorUserId, row.privateRecipientUserId].includes(userId))).slice(0, limit)
    },
    async feedPosts(filter, { until, since = 0, cursor, newer, limit, fields }) {
      const compare = (a, b) => a.createdAt - b.time || (a._id < b.id ? -1 : a._id > b.id ? 1 : 0)
      const matching = await db.list('posts', filter, { limit: Infinity, fields })
      return matching.filter(row => typeof row.createdAt === 'number' && row.createdAt >= since && row.createdAt <= until
        && (!cursor || compare(row, cursor) < 0) && (!newer || compare(row, newer) > 0))
        .sort((a, b) => -compare(a, { time: b.createdAt, id: b._id }))
        .slice(0, limit)
    },
    async markAllRead(userId, now, through = now, includeFeedback = false) {
      for (const [key, row] of table('notifications')) {
        if (row.recipientUserId === userId && !row.deleted && row.readAt === null && row.createdAt <= through && (includeFeedback || row.type !== 'system'))
          table('notifications').set(key, { ...row, readAt: now })
      }
    },
    async updateNotifications(userId, ids, changes) {
      for (const [key, row] of table('notifications')) {
        if (ids.includes(key) && row.recipientUserId === userId && !row.deleted && (changes.readAt === undefined || row.readAt === null))
          table('notifications').set(key, { ...row, ...changes })
      }
    },
    collections,
  }
  return db
}

module.exports = { memoryDb }
