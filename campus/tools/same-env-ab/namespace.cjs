const optionalTables = Object.freeze([
  'private_comments',
  'productFeedback',
  'materialProposals',
  'materialDiscussions',
  'shop_reviews',
  'shop_review_ids',
  'shop_review_versions',
  'shop_wall_shares',
  'shop_review_replies',
  'shop_review_reports',
  'shop_notifications',
  'shop_requests',
])
const tables = Object.freeze(['users', 'posts', 'comments', 'notifications', 'reports', 'requests', 'task_states', 'task_applications', 'task_contacts', 'materials', 'materialAudit', 'materialFeedback', ...optionalTables])

function isolate(rawDb, prefix, guard) {
  if (!/^qa_ab_[a-f\d]{12,24}_$/.test(prefix))
    throw new Error('QA_CONFIG_INVALID')
  function table(name) {
    if (!tables.includes(name))
      throw new Error('QA_TABLE_FORBIDDEN')
    return `${prefix}${name}`
  }
  function wrap(value) {
    const result = {}
    for (const method of ['doc', 'where', 'orderBy', 'field', 'limit']) {
      if (typeof value[method] === 'function') {
        result[method] = (...args) => {
          guard()
          return wrap(value[method](...args))
        }
      }
    }
    for (const method of ['get', 'count', 'set', 'remove', 'update']) {
      if (typeof value[method] === 'function') {
        result[method] = async (...args) => {
          guard(true)
          if (method === 'set') {
            if (!args[0]?.data || typeof args[0].data !== 'object' || Array.isArray(args[0].data))
              throw new Error('QA_WRITE_INVALID')
            args[0] = { ...args[0], data: { ...args[0].data, _qaRun: prefix } }
          }
          return value[method](...args)
        }
      }
    }
    return Object.freeze(result)
  }
  const forSource = source => Object.freeze({ collection(name) {
    guard()
    return wrap(source.collection(table(name)))
  } })
  return Object.freeze({
    command: rawDb.command,
    ...forSource(rawDb),
    runTransaction(callback) {
      guard(true)
      return rawDb.runTransaction(tx => callback(forSource(tx)))
    },
  })
}

module.exports = { isolate, tables, optionalTables }
