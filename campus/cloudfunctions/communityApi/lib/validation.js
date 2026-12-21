const { Buffer } = require('node:buffer')
const { createHash } = require('node:crypto')

class ApiError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
function fail(code, message) {
  throw new ApiError(code, message)
}
function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail('INVALID_INPUT', '参数必须是对象。')
  return value
}
function text(value, max, optional = false) {
  if (optional && (value === undefined || value === null))
    return ''
  if (typeof value !== 'string' || value.trim().length > max || (!optional && !value.trim()))
    fail('INVALID_INPUT', '文本长度不正确。')
  return value.trim()
}
function oneOf(value, choices) {
  if (!choices.includes(value))
    fail('INVALID_INPUT', '不支持的选项。')
  return value
}
function id(value) {
  const result = text(value, 100)
  if (!/^[\w-]+$/.test(result))
    fail('INVALID_INPUT', '标识不正确。')
  return result
}
const progress = { 'dynamic': [], 'help': ['pending', 'resolved', 'closed'], 'lost-found': ['processing', 'returned', 'closed'], 'task': ['open', 'confirming', 'in_progress', 'awaiting_completion', 'completed', 'cancelled'], 'activity': ['upcoming', 'ended', 'cancelled'] }
function context(value) {
  if (value === undefined || value === null)
    return undefined
  const c = record(value)
  oneOf(c.type, ['course'])
  const title = text(c.title, 80)
  const contextId = text(c.id, 180)
  if (contextId !== `course:${title.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase()}`)
    fail('INVALID_INPUT', '课程关联标识不一致。')
  return { type: 'course', id: contextId, title }
}
function postInput(input) {
  const p = record(input)
  const category = oneOf(p.category, Object.keys(progress))
  const result = { category, content: text(p.content, 1000), context: context(p.context) }
  if (category === 'lost-found')
    Object.assign(result, { lostFoundMode: oneOf(p.lostFoundMode ?? 'lost', ['lost', 'found']), location: text(p.location, 60, true), eventTime: text(p.eventTime, 60, true) })
  if (category === 'activity')
    Object.assign(result, { location: text(p.location, 60, true), eventTime: text(p.eventTime, 60, true) })
  if (category === 'task')
    Object.assign(result, { reward: text(p.reward, 40, true), deadline: text(p.deadline, 60, true), location: text(p.location, 60, true) })
  return clean(result)
}
function profileInput(input) {
  const p = record(input)
  const displayName = text(p.displayName, 20)
  // Free-form major/class stay user supplied, never treated as student verification.
  return { displayName, major: text(p.major, 40, true), className: text(p.className, 40, true) }
}
function clean(value) {
  return JSON.parse(JSON.stringify(value))
}
function hash(...values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}
function requestId(value) {
  return id(value)
}
function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value >= Number.MAX_SAFE_INTEGER)
    fail('INVALID_INPUT', '编辑版本无效，请重新读取帖子。')
  return value
}
function cursor(value) {
  if (!value)
    return undefined
  try {
    const result = JSON.parse(Buffer.from(text(value, 1000), 'base64url').toString('utf8'))
    if (!Number.isSafeInteger(result.time) || result.time < 0)
      throw new Error('time')
    return { time: result.time, id: id(result.id) }
  }
  catch { fail('INVALID_INPUT', '分页参数无效。') }
}
function pageInput(input) {
  const limit = input.limit ?? 20
  if (!Number.isInteger(limit) || limit < 1 || limit > 50)
    fail('INVALID_INPUT', '分页大小无效。')
  return { limit, cursor: cursor(input.cursor) }
}
function page(rows, limit, mapper) {
  const items = rows.slice(0, limit)
  const last = items.at(-1)
  return { items: items.map(mapper), hasMore: rows.length > limit, ...(rows.length > limit && last ? { cursor: Buffer.from(JSON.stringify({ time: last.createdAt, id: last._id })).toString('base64url') } : {}) }
}
module.exports = { ApiError, fail, record, text, oneOf, id, progress, context, postInput, profileInput, clean, hash, requestId, revision, pageInput, page }
