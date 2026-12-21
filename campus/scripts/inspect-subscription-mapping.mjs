import { Buffer } from 'node:buffer'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { strictJson } = require('../cloudfunctions/communityApi/lib/platform/wechat-push')
const { buildMessage, createRegistry } = require('../cloudfunctions/communityApi/lib/subscriptions/registry')
const { TASK_STATUSES } = require('../cloudfunctions/communityApi/lib/tasks')

const inputLimit = 131_072
const rowKeys = ['enabled', 'env', 'appid', 'eventKind', 'taskRole', 'templateId', 'version', 'mode', 'pathPolicy', 'fieldSchema']
const sampleTaskReference = '0123456789abcdef0123456789abcdef'

function invalid() {
  throw new Error('SUBSCRIPTION_MAPPING_INPUT_INVALID')
}

function record(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)))
    invalid()
}

function boundedText(value, limit) {
  return typeof value === 'string' && value.length > 0 && value.length <= limit
}

function templateSnapshot(metadata) {
  record(metadata, ['ok', 'code', 'scenario', 'transport', 'databaseAccess', 'subscriptionSent', 'releaseApproved', 'eligibility', 'providerCode', 'items'])
  if (metadata.ok !== true || metadata.code !== 'METADATA_READ' || metadata.scenario !== 'selectedTemplates' || metadata.transport !== 'https'
    || metadata.providerCode !== 0 || metadata.databaseAccess !== false || metadata.subscriptionSent !== false || metadata.releaseApproved !== false
    || metadata.eligibility !== 'not-assessed') {
    return null
  }
  if (!Array.isArray(metadata.items) || metadata.items.length > 30 || Buffer.byteLength(JSON.stringify(metadata.items)) > 32_768)
    invalid()
  const byId = new Map()
  for (const row of metadata.items) {
    record(row, ['templateId', 'title', 'content', 'type', 'keywordEnums'])
    if (!boundedText(row.templateId, 256) || !/^[\w-]+$/.test(row.templateId) || byId.has(row.templateId)
      || !boundedText(row.title, 128) || !boundedText(row.content, 4096) || !Number.isSafeInteger(row.type)
      || !Array.isArray(row.keywordEnums) || row.keywordEnums.length > 20) {
      invalid()
    }
    const fields = new Set()
    for (const match of row.content.matchAll(/\{\{([^{}]*)\}\}/g)) {
      const key = /^([a-z][a-z_]*\d+)\.DATA$/.exec(match[1])?.[1]
      if (!key)
        invalid()
      fields.add(key)
    }
    if (/\{\{|\}\}/.test(row.content.replace(/\{\{[^{}]*\}\}/g, '')))
      invalid()
    const enums = new Map()
    for (const entry of row.keywordEnums) {
      record(entry, ['keywordCode', 'enumValueList'])
      const key = typeof entry.keywordCode === 'string' ? /^([a-z][a-z_]*\d+)\.DATA$/.exec(entry.keywordCode)?.[1] : undefined
      if (!key || !fields.has(key) || enums.has(key) || !Array.isArray(entry.enumValueList)
        || entry.enumValueList.length > 30 || entry.enumValueList.some(value => !boundedText(value, 100))) {
        invalid()
      }
      enums.set(key, new Set(entry.enumValueList))
    }
    byId.set(row.templateId, { type: row.type, fields, enums })
  }
  return byId
}

// File input is a declaration, never proof of origin, freshness, target identity
// or legitimate business meaning. Only structural compatibility is checked.
export function inspectSubscriptionMapping(input) {
  record(input, ['schemaVersion', 'environment', 'appId', 'metadata', 'mappings'])
  if (input.schemaVersion !== 1 || typeof input.environment !== 'string' || !/^[\w-]{6,100}$/.test(input.environment)
    || typeof input.appId !== 'string' || !/^wx[\da-f]{16}$/i.test(input.appId)
    || !Array.isArray(input.mappings) || input.mappings.length > 3) {
    invalid()
  }
  const issues = []
  const add = (code, mappingIndex) => issues.push({ code, ...(mappingIndex !== undefined && { mappingIndex }) })
  const snapshot = input.metadata == null ? null : templateSnapshot(input.metadata)
  if (!snapshot)
    add('SELECTED_TEMPLATES_NOT_VERIFIED')
  if (!input.mappings.length)
    add('NO_MAPPING_DRAFTS')
  const drafts = []
  const summaries = []
  for (const [mappingIndex, row] of input.mappings.entries()) {
    record(row, rowKeys)
    if ((row.enabled !== undefined && typeof row.enabled !== 'boolean') || !Array.isArray(row.fieldSchema) || row.fieldSchema.length > 5)
      invalid()
    for (const field of row.fieldSchema) {
      record(field, ['key', 'source', 'maxLength', 'values'])
      if (field.values !== undefined && (!field.values || typeof field.values !== 'object' || Array.isArray(field.values)))
        invalid()
    }
    if (row.env !== input.environment || row.appid !== input.appId)
      add('MAPPING_TARGET_MISMATCH', mappingIndex)
    for (const [priorIndex, prior] of drafts.entries()) {
      if (typeof row.templateId === 'string' && row.templateId === prior.templateId) {
        add('DUPLICATE_TEMPLATE_MAPPING', priorIndex)
        add('DUPLICATE_TEMPLATE_MAPPING', mappingIndex)
      }
      if (row.eventKind === prior.eventKind) {
        const conflict = row.taskRole === prior.taskRole
          ? 'DUPLICATE_EVENT_MAPPING'
          : row.eventKind === 'task_update' && (row.taskRole === undefined || prior.taskRole === undefined) ? 'CONFLICTING_TASK_ROLE_MAPPING' : undefined
        if (conflict) {
          add(conflict, priorIndex)
          add(conflict, mappingIndex)
        }
      }
    }
    drafts.push(row)
    let template
    try {
      // Normalize a draft in memory solely to exercise the actual runtime
      // validator. Do not write a config or emit any activation setting.
      template = createRegistry({ enabled: true, env: input.environment, appid: input.appId, templates: [{ ...row, enabled: true }] }).templateFor(row.eventKind, row.taskRole)
      if (!template)
        throw new Error('INVALID')
    }
    catch { add('RUNTIME_REGISTRY_REJECTED', mappingIndex) }
    const selected = snapshot?.get(row.templateId)
    if (snapshot && !selected)
      add('TEMPLATE_NOT_IN_SELECTED_SNAPSHOT', mappingIndex)
    if (selected && selected.type !== 2)
      add('ONLY_ONCE_TEMPLATE_TYPE_SUPPORTED', mappingIndex)
    if (selected && (!selected.fields.size || selected.fields.size > 5
      || selected.fields.size !== row.fieldSchema.length || row.fieldSchema.some(field => !selected.fields.has(field.key)))) {
      add('TEMPLATE_FIELD_SET_MISMATCH', mappingIndex)
    }
    for (const field of row.fieldSchema) {
      if (row.eventKind === 'task_update' && field.source === 'taskStatus' && field.values) {
        if (TASK_STATUSES.some(status => !Object.hasOwn(field.values, status)))
          add('TASK_STATUS_COVERAGE_INCOMPLETE', mappingIndex)
        if (Object.keys(field.values).some(status => !TASK_STATUSES.includes(status)))
          add('UNKNOWN_TASK_STATUS', mappingIndex)
      }
      else if (field.source !== 'taskStatus' && field.values !== undefined) {
        add('UNUSED_FIELD_VALUES', mappingIndex)
      }
      if (field.source === 'occurredAt' && selected?.enums.has(field.key))
        add('DYNAMIC_TIME_ENUM_UNSUPPORTED', mappingIndex)
      if (field.source === 'taskReference' && selected?.enums.has(field.key))
        add('DYNAMIC_TASK_REFERENCE_ENUM_UNSUPPORTED', mappingIndex)
    }
    let projectionChecks = 0
    if (template) {
      const statusCases = row.eventKind === 'task_update' ? TASK_STATUSES : [undefined]
      const referenceField = template.fields.find(field => field.source === 'taskReference')
      const postCases = referenceField ? [`post_${sampleTaskReference}`, 'synthetic-post'] : ['synthetic-post']
      for (const postId of postCases) {
        for (const taskStatus of statusCases) {
          const event = { eventKind: row.eventKind, postId, occurredAt: 1_800_000_000_000, taskRole: template.taskRole }
          const recipient = { openId: 'synthetic-recipient', taskStatus, taskRole: template.taskRole }
          const message = buildMessage(template, event, recipient)
          projectionChecks++
          if (!message) {
            add('RUNTIME_MESSAGE_PROJECTION_FAILED', mappingIndex)
            continue
          }
          if (referenceField) {
            const reference = message.data[referenceField.key]?.value
            const valid = postId === 'synthetic-post' ? /^[a-f0-9]{32}$/.test(reference || '') : reference === sampleTaskReference
            if (!valid)
              add('TASK_REFERENCE_PROJECTION_INVALID', mappingIndex)
          }
          for (const [key, value] of Object.entries(message.data)) {
            if (selected?.enums.has(key) && !selected.enums.get(key).has(value.value))
              add('PROJECTED_VALUE_OUTSIDE_REPORTED_ENUM', mappingIndex)
          }
        }
      }
    }
    summaries.push({
      mappingIndex,
      eventKind: ['post_comment', 'task_update'].includes(row.eventKind) ? row.eventKind : 'unsupported',
      ...(['owner', 'participant'].includes(row.taskRole) && { taskRole: row.taskRole }),
      fieldCount: row.fieldSchema.length,
      projectionChecks,
    })
  }
  const uniqueIssues = [...new Map(issues.map(issue => [JSON.stringify(issue), issue])).values()]
  const schemaCompatible = !!snapshot && input.mappings.length > 0 && !uniqueIssues.length
  return {
    reportKind: 'offline-subscription-mapping-review',
    status: schemaCompatible ? 'schema-compatible-needs-semantic-review' : !snapshot ? 'not-verified' : 'blocked',
    schemaCompatible,
    issues: uniqueIssues,
    mappings: summaries.map(summary => ({ ...summary, compatibleWithRuntimeAndSnapshot: !!snapshot && !uniqueIssues.some(issue => issue.mappingIndex === summary.mappingIndex) })),
    metadataSource: 'local-file-input',
    metadataAuthenticity: 'not-verified',
    metadataFreshness: 'not-verified',
    metadataTargetBinding: 'not-verified',
    businessMeaning: 'requires-manual-review',
    platformEligibility: 'not-verified',
    userAuthorizationQuota: 'not-verified',
    approval: 'not-approved',
    cloudCalls: 0,
    configurationWrites: 0,
    subscriptionSends: 0,
    notice: 'A compatible local snapshot and draft do not establish real WeChat metadata, current platform eligibility, lawful business mapping, available user quota or deployment approval. Keep actual platform and semantic evidence separate; no activation settings are generated.',
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [file, ...extra] = process.argv.slice(2)
    if (!file || file.startsWith('-') || extra.length)
      invalid()
    const handle = openSync(file, 'r')
    let bytes
    try {
      const info = fstatSync(handle)
      if (!info.isFile() || info.size <= 0 || info.size > inputLimit)
        invalid()
      const buffer = Buffer.alloc(inputLimit + 1)
      let size = 0
      while (size <= inputLimit) {
        const count = readSync(handle, buffer, size, buffer.length - size, null)
        if (!count)
          break
        size += count
      }
      if (size > inputLimit)
        invalid()
      bytes = buffer.subarray(0, size)
    }
    finally { closeSync(handle) }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const result = inspectSubscriptionMapping(strictJson(text, inputLimit))
    console.log(JSON.stringify(result, null, 2))
    if (!result.schemaCompatible)
      process.exitCode = 1
  }
  catch {
    console.error('SUBSCRIPTION_MAPPING_INPUT_INVALID: provide one bounded local metadata/draft JSON. No path, input, template text, identity or credential values were printed.')
    process.exitCode = 1
  }
}
