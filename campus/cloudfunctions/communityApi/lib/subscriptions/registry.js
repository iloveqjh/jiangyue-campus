const { hash } = require('../validation')

const kinds = new Set(['post_comment', 'task_update'])
const taskRoles = new Set(['owner', 'participant'])
const safeId = /^[\w-]{1,100}$/
const templateIdPattern = /^[\w-]{1,128}$/
const postDetail = 'pages/community/post-detail'
const emptyRegistry = Object.freeze({ templateFor: () => null, hasTemplateFor: () => false })

function validId(value) {
  return typeof value === 'string' && safeId.test(value)
}

function validScope(scope) {
  return kinds.has(scope?.eventKind) && validId(scope.postId)
}

function approvedField(field, eventKind) {
  const { key: name, source, maxLength, values } = field ?? {}
  if (typeof name !== 'string' || !Number.isInteger(maxLength) || maxLength < 1)
    throw new Error('Invalid subscription field definition')

  if (source === 'occurredAt' && /^time\d+$/.test(name) && maxLength === 16)
    return Object.freeze({ key: name, source, maxLength })
  if (source === 'commentLabel' && eventKind === 'post_comment' && /^thing\d+$/.test(name) && maxLength >= 5 && maxLength <= 20)
    return Object.freeze({ key: name, source, maxLength })
  if (source === 'taskReference' && eventKind === 'task_update' && /^character_string\d+$/.test(name) && maxLength === 32)
    return Object.freeze({ key: name, source, maxLength })
  if (source === 'taskStatus' && eventKind === 'task_update' && /^phrase\d+$/.test(name) && maxLength <= 5 && values && typeof values === 'object' && !Array.isArray(values)) {
    const entries = Object.entries(values).sort(([a], [b]) => a.localeCompare(b))
    if (entries.length && entries.every(([status, label]) => validId(status) && typeof label === 'string' && /^\p{Script=Han}+$/u.test(label) && [...label].length <= maxLength))
      return Object.freeze({ key: name, source, maxLength, values: Object.freeze(Object.fromEntries(entries)) })
  }
  throw new Error('Unsupported subscription field definition')
}

function createRegistry({ enabled = false, env, appid, templates = [] } = {}) {
  if (enabled !== true || !validId(env) || !validId(appid))
    return emptyRegistry

  const byKind = new Map()
  for (const row of templates) {
    if (row.enabled !== true || row.env !== env || row.appid !== appid)
      continue
    const { eventKind, taskRole, templateId, mode, version, fieldSchema, pathPolicy } = row
    const byRole = byKind.get(eventKind) ?? new Map()
    if (!kinds.has(eventKind) || (taskRole !== undefined && (eventKind !== 'task_update' || !taskRoles.has(taskRole)))
      || byRole.has(taskRole) || (byRole.size > 0 && (taskRole === undefined || byRole.has(undefined)))
      || [...byRole.values()].some(template => template.templateId === templateId)
      || typeof templateId !== 'string' || !templateIdPattern.test(templateId)
      || mode !== 'once' || !validId(version) || pathPolicy !== 'postDetail' || !Array.isArray(fieldSchema) || fieldSchema.length < 1 || fieldSchema.length > 5) {
      throw new Error('Invalid subscription template registry')
    }

    const fields = fieldSchema.map(field => approvedField(field, eventKind)).sort((a, b) => a.key.localeCompare(b.key))
    const sources = new Set(fields.map(field => field.source))
    if (new Set(fields.map(field => field.key)).size !== fields.length || (eventKind === 'task_update' && !sources.has('taskStatus'))
      || (taskRole !== undefined && (fields.length !== 2 || !sources.has('taskReference')))) {
      throw new Error('Invalid subscription template fields')
    }
    // Keep persisted bindings valid for existing generic templates.
    const binding = hash(env, appid, eventKind, templateId, version, mode, fields, pathPolicy, ...(taskRole === undefined ? [] : [taskRole]))
    byRole.set(taskRole, Object.freeze({ env, appid, templateId, version, binding, fields: Object.freeze(fields), ...(taskRole && { taskRole }) }))
    byKind.set(eventKind, byRole)
  }

  return Object.freeze({
    hasTemplateFor: kind => byKind.has(kind),
    templateFor(kind, taskRole) {
      if (taskRole !== undefined && (kind !== 'task_update' || !taskRoles.has(taskRole)))
        return null
      const byRole = byKind.get(kind)
      return byRole?.get(taskRole) ?? byRole?.get(undefined) ?? null
    },
  })
}

function formatEventTime(ms) {
  // The campus is in China. Derive the same wall time regardless of worker TZ.
  const wallTime = new Date(ms + 8 * 60 * 60 * 1000).toISOString()
  return wallTime.slice(0, 16).replace('T', ' ')
}

function buildMessage(template, event, recipient) {
  if (!validScope(event) || typeof recipient?.openId !== 'string' || !/^[\w-]{1,128}$/.test(recipient.openId)
    || (template.taskRole !== undefined && (template.taskRole !== event.taskRole || template.taskRole !== recipient.taskRole))) {
    return null
  }

  const data = {}
  for (const field of template.fields) {
    let value
    if (field.source === 'occurredAt') {
      value = formatEventTime(event.occurredAt)
    }
    else if (field.source === 'commentLabel') {
      value = '有新的评论'
    }
    else if (field.source === 'taskReference') {
      value = /^post_([a-f\d]{32})$/.exec(event.postId)?.[1]
        ?? hash('subscription-task-reference', template.env, template.appid, event.postId).slice(0, 32)
    }
    else if (field.source === 'taskStatus' && typeof recipient.taskStatus === 'string' && Object.hasOwn(field.values, recipient.taskStatus)) {
      value = field.values[recipient.taskStatus]
    }
    if (!value || [...value].length > field.maxLength)
      return null
    data[field.key] = { value }
  }

  return { touser: recipient.openId, templateId: template.templateId, page: `${postDetail}?id=${encodeURIComponent(event.postId)}`, data }
}

module.exports = { buildMessage, createRegistry, emptyRegistry, validId, validScope }
