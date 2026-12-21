const { Buffer } = require('node:buffer')
const { memoryDb } = require('./memory-db')

// Deliberately scoped to the load scenarios. Each stage owns one database.
// Index values are immutable for this workload, even on a document update.
function loadDb() {
  const { collections, notificationFilter } = memoryDb()
  const calls = {}
  const rowsRead = {}
  const bytesRead = {}
  let queue = Promise.resolve()
  let maxTransactionOps = 0
  const indexes = {
    users: 'publicUserId',
    comments: 'postId',
    private_comments: 'postId',
    notifications: 'recipientUserId',
  }
  const keys = new Map()
  const table = (name) => {
    if (!collections.has(name))
      collections.set(name, new Map())
    return collections.get(name)
  }
  function put(name, row) {
    const rows = table(name)
    const field = indexes[name]
    if (field) {
      const key = `${name}/${row[field]}`
      if (!keys.has(key))
        keys.set(key, new Set())
      if (rows.has(row._id) && rows.get(row._id)[field] !== row[field])
        throw new Error('Unexpected index change')
      keys.get(key).add(row._id)
    }
    rows.set(row._id, row)
  }
  function matches(name, filter) {
    const field = indexes[name]
    const rows = table(name)
    const source = field && filter[field] !== undefined
      ? Array.from(keys.get(`${name}/${filter[field]}`) ?? [], id => rows.get(id))
      : [...rows.values()]
    const fields = Object.entries(filter)
    return source.filter(row => fields.every(([key, expected]) => Array.isArray(expected) ? expected.includes(row[key]) : row[key] === expected))
  }
  function select(name, filter, { limit = 20, cursor, ascending = false, since = 0, until = Infinity } = {}, allow = () => true) {
    const direction = ascending ? 1 : -1
    const compare = (row, time, id) => (row.createdAt - time || (row._id < id ? -1 : Number(row._id > id))) * direction
    return matches(name, filter)
      .filter(row => row.createdAt >= since && row.createdAt <= until && (!cursor || compare(row, cursor.time, cursor.id) > 0) && allow(row))
      .sort((a, b) => compare(a, b.createdAt, b._id))
      .slice(0, limit)
  }
  function count(key) {
    calls[key] = (calls[key] ?? 0) + 1
  }
  function project(row, fields) {
    if (!row || !fields)
      return row
    const include = Object.values(fields).includes(true)
    const selected = {}
    for (const key of Object.keys(row)) {
      if (fields[key] ?? (key === '_id' || !include))
        selected[key] = row[key]
    }
    return selected
  }
  function read(key, result, fields) {
    if (fields)
      result = Array.isArray(result) ? result.map(row => project(row, fields)) : project(result, fields)
    count(key)
    rowsRead[key] = (rowsRead[key] ?? 0) + (Array.isArray(result) ? result.length : Number(result !== undefined))
    if (result === undefined)
      return
    const json = JSON.stringify(result)
    bytesRead[key] = (bytesRead[key] ?? 0) + Buffer.byteLength(json)
    return JSON.parse(json)
  }

  // Serialize only transactions, just like memoryDb. Buffer touched documents
  // until success so that concurrent readers cannot see uncommitted writes.
  function transaction(callback) {
    count('transaction')
    const result = queue.then(async () => {
      const draft = new Map()
      let ops = 0
      function step() {
        if (++ops > 100)
          throw new Error('Transaction operation limit exceeded')
        maxTransactionOps = Math.max(maxTransactionOps, ops)
      }
      const value = await callback({
        async get(name, id) {
          step()
          return read(`tx.get.${name}`, draft.get(`${name}/${id}`)?.row ?? table(name).get(id))
        },
        async set(name, id, data) {
          step()
          count(`tx.set.${name}`)
          const row = structuredClone({ ...data, _id: id })
          draft.set(`${name}/${id}`, { name, row })
        },
      })
      for (const { name, row } of draft.values()) put(name, row)
      return value
    })
    queue = result.catch(() => {})
    return result
  }

  const db = {
    notificationFilter,
    transaction,
    async get(name, id) {
      return read(`get.${name}`, table(name).get(id))
    },
    async getMany(name, ids, fields) {
      if (!ids.length)
        return []
      return read(`getMany.${name}`, [...new Set(ids)].map(id => table(name).get(id)).filter(Boolean), fields)
    },
    async accountsByPublicIds(ids, limit, profiles = false) {
      const accounts = ids.flatMap(publicUserId => matches('users', { publicUserId })).slice(0, limit)
      return read(profiles ? 'profiles' : 'accounts', accounts.map(({ _id, publicUserId, deletion, displayName, usesDefaultNickname, major, className, avatar }) =>
        ({ _id, publicUserId, deletion, ...(profiles && { displayName, usesDefaultNickname, major, className, avatar }) })))
    },
    async count(name, filter) {
      count(`count.${name}`)
      return matches(name, filter).length
    },
    async list(name, filter, options) {
      return read(`list.${name}`, select(name, filter, options), options?.fields)
    },
    async feedPosts(filter, options) {
      return read('feedPosts', select('posts', filter, options), options.fields)
    },
    async commentRows(postId, userId, options) {
      return read('commentRows', select('comments', { postId }, options, row => !row.audience || row.audience === 'public'
        || (options.includePrivate && [row.authorUserId, row.privateRecipientUserId].includes(userId))))
    },
  }
  return { db, put, table, metrics: () => ({ calls, rowsRead, bytesRead, maxTransactionOps }) }
}

module.exports = { loadDb }
