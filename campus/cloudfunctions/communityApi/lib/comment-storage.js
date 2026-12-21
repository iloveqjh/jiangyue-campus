const { fail, pageInput } = require('./validation')

const newestCursorPrefix = 'newest.'
const privateCommentPrefix = 'private_comment_'

function commentCollection(id) {
  return typeof id === 'string' && id.startsWith(privateCommentPrefix) ? 'private_comments' : 'comments'
}

function missingCollection(error) {
  return error?.errCode === -502005 || error?.code === 'DATABASE_COLLECTION_NOT_EXIST'
}

async function privateRead(read) {
  try {
    return await read()
  }
  catch (error) {
    // The optional table can be absent before E is provisioned. Permission and
    // transport failures never stand in for an empty private collection.
    if (!missingCollection(error))
      throw error
    return undefined
  }
}

async function getComment(reader, id) {
  const collection = commentCollection(id)
  return collection === 'private_comments' ? privateRead(() => reader.get(collection, id)) : reader.get(collection, id)
}

async function getComments(reader, ids, fields) {
  const unique = [...new Set(ids.filter(value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value)))]
  const publicIds = unique.filter(id => commentCollection(id) === 'comments')
  const privateIds = unique.filter(id => commentCollection(id) === 'private_comments')
  const [publicRows, privateRows] = await Promise.all([
    reader.getMany('comments', publicIds, fields),
    privateIds.length ? privateRead(() => reader.getMany('private_comments', privateIds, fields)) : [],
  ])
  return [...publicRows, ...(privateRows || [])]
}

function commentPageInput(input) {
  // Untagged cursors were issued by the oldest-first API. Finish that walk
  // in its original direction; new first pages start at the newest comment.
  const tagged = typeof input.cursor === 'string' && input.cursor.startsWith(newestCursorPrefix)
  const cursor = tagged ? input.cursor.slice(newestCursorPrefix.length) : input.cursor
  if (tagged && !cursor)
    fail('INVALID_INPUT', '分页参数无效。')
  return { ...pageInput({ ...input, cursor }), ascending: Boolean(cursor) && !tagged }
}

function finishCommentPage(result, ascending) {
  if (result.cursor && !ascending)
    result.cursor = newestCursorPrefix + result.cursor
  return result
}

async function listCommentBatch(db, postId, userId, options, includePrivate) {
  // Filter legacy mixed storage inside the query. A scan cursor must never
  // expose an unrelated private row's ID/time, even on a bounded empty page.
  const queries = [db.commentRows(postId, userId, { ...options, includePrivate })]
  if (includePrivate) {
    for (const field of ['authorUserId', 'privateRecipientUserId'])
      queries.push(privateRead(() => db.list('private_comments', { postId, [field]: userId }, options)))
  }
  const batches = await Promise.all(queries)
  return [...new Map(batches.filter(Boolean).flat().map(row => [row._id, row])).values()]
    .sort((left, right) => {
      const byTimeThenId = left.createdAt - right.createdAt || (left._id < right._id ? -1 : Number(left._id > right._id))
      return options.ascending ? byTimeThenId : -byTimeThenId
    })
    .slice(0, options.limit)
}

module.exports = { commentCollection, commentPageInput, finishCommentPage, getComment, getComments, listCommentBatch, privateCommentPrefix }
