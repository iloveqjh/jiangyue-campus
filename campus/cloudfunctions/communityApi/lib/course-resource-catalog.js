const { Buffer } = require('node:buffer')
const { URL } = require('node:url')
const { admin, freshUser, writeUser } = require('./auth')
const baseline = require('./course-resource-catalog-baseline.json')
const { collectProposal, proposalPublicationIntent } = require('./material-proposals')
const { assertPublishableText } = require('./moderation')
const { rateLimit } = require('./rate-limit')
const { clean, fail, hash, id, oneOf, record, requestId, text } = require('./validation')

const catalogKey = 'course_resource_catalog_snapshot_v1'
const initial = {
  schemaVersion: 1,
  catalogRevision: 1,
  publishedAt: 0,
  groups: baseline,
  tombstones: { groups: [], resources: [] },
}
const resourceTypes = ['video-course', 'textbook', 'notes', 'exercise', 'tool', 'other']
const maxCatalogBytes = 512 * 1024
const normalizeName = name => name.trim().replace(/\s+/g, ' ').toLowerCase()

function verifiedDate(value, time) {
  const result = text(value, 10)
  const parsed = Date.parse(`${result}T00:00:00Z`)
  const today = new Date(time + 8 * 3600000).toISOString().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result) || !Number.isFinite(parsed)
    || new Date(parsed).toISOString().slice(0, 10) !== result || result > today) {
    fail('INVALID_INPUT', '请填写实际核验日期。')
  }
  return result
}

function publicUrl(value) {
  const input = text(value, 500, true)
  if (!input)
    return undefined
  try {
    const url = new URL(input)
    const controls = Array.from(input).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    if (!/^https:\/\//i.test(input) || /[\s\\]/.test(input) || url.protocol !== 'https:' || url.username || url.password
      || controls || [...url.searchParams.keys()].some(key => /^(?:access.?token|refresh.?token|token|password|app.?secret|api.?key|secret|signature)$/i.test(key))) {
      throw new Error('Nonpublic URL')
    }
    return input
  }
  catch {
    fail('INVALID_INPUT', '来源和资源地址须使用可公开的 HTTPS 链接。')
  }
}

function expectedRevision(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value >= Number.MAX_SAFE_INTEGER)
    fail('INVALID_INPUT', '目录版本无效，请重新读取。')
  return value
}

function normalizeGroup(value) {
  if (value === undefined)
    return undefined
  const group = record(value)
  const aliases = group.aliases ?? []
  if (!Array.isArray(aliases) || aliases.length > 25)
    fail('INVALID_INPUT', '课程别名最多填写 25 项。')
  return {
    canonicalName: text(group.canonicalName, 100),
    aliases: aliases.map(alias => text(alias, 100)),
    description: text(group.description, 600, true) || undefined,
  }
}

function normalizeResource(input, time) {
  const resource = record(input)
  const url = publicUrl(resource.url)
  const searchKeyword = text(resource.searchKeyword, 200, true) || undefined
  if (!url && !searchKeyword)
    fail('INVALID_INPUT', '请填写资源链接或可用的备用搜索词。')
  if (resource.order !== undefined && (!Number.isSafeInteger(resource.order) || resource.order < 0 || resource.order > 1_000_000))
    fail('INVALID_INPUT', '资源显示次序无效。')
  return {
    title: text(resource.title, 100),
    type: oneOf(resource.type, resourceTypes),
    status: 'verified',
    publisher: text(resource.publisher, 100, true) || undefined,
    platform: text(resource.platform, 80, true) || undefined,
    description: text(resource.description, 600, true) || undefined,
    source: text(resource.source, 300),
    sourceUrl: publicUrl(resource.sourceUrl),
    url,
    searchKeyword,
    appliesTo: text(resource.appliesTo, 300, true) || undefined,
    verifiedAt: verifiedDate(resource.verifiedAt, time),
    order: resource.order,
  }
}

function editGroup(catalog, groupId, input, previous) {
  if (!input) {
    if (!previous)
      fail('INVALID_INPUT', '请选择已有课程或填写新课程名称。')
    return previous
  }
  const history = previous || catalog.tombstones.groups.find(group => group.id === groupId)
  const aliases = new Map()
  const canonical = normalizeName(input.canonicalName)
  const all = [...(history ? [history.canonicalName, ...history.aliases] : []), ...input.aliases]
  for (const alias of all) {
    const key = normalizeName(alias)
    if (key !== canonical && !aliases.has(key))
      aliases.set(key, alias)
  }
  const names = new Set([canonical, ...aliases.keys()])
  const otherGroups = [...catalog.groups, ...catalog.tombstones.groups].filter(group => group.id !== groupId)
  if (otherGroups.some(group => [group.canonicalName, ...group.aliases].some(name => names.has(normalizeName(name)))))
    fail('CONFLICT', '课程名称或别名已经用于其他课程，请选择原课程。')
  return { id: groupId, canonicalName: input.canonicalName, aliases: [...aliases.values()], description: input.description, resources: previous?.resources ?? [] }
}

function saveEdit(catalog, intent, key) {
  const { groupId, resourceId, resource } = intent
  const previous = catalog.groups.find(group => group.id === groupId)
  const group = editGroup(catalog, groupId, intent.group, previous)
  const existing = resourceId ? group.resources.find(item => item.id === resourceId) : undefined
  if (resourceId && !existing)
    fail('NOT_FOUND', '该课程资源不存在或已撤下。')
  const finalId = resourceId ?? `course_resource_${hash(key).slice(0, 32)}`
  const order = resource.order ?? existing?.order ?? Math.max(0, ...group.resources.map(item => item.order ?? 0)) + 10
  const updated = { ...resource, id: finalId, order }
  const resources = existing ? group.resources.map(item => item.id === finalId ? updated : item) : [...group.resources, updated]
  const revisedGroup = { ...group, resources }
  const groups = previous ? catalog.groups.map(item => item.id === groupId ? revisedGroup : item) : [...catalog.groups, revisedGroup]
  const tombstones = { ...catalog.tombstones, groups: catalog.tombstones.groups.filter(item => item.id !== groupId) }
  return { groups, tombstones, resourceId: finalId, state: 'published' }
}

function withdrawEdit(catalog, intent) {
  const { groupId, resourceId } = intent
  const group = catalog.groups.find(item => item.id === groupId)
  if (!group?.resources.some(item => item.id === resourceId))
    fail('NOT_FOUND', '该课程资源不存在或已撤下。')
  const resources = group.resources.filter(item => item.id !== resourceId)
  const removed = !resources.length
  const groups = removed ? catalog.groups.filter(item => item.id !== groupId) : catalog.groups.map(item => item.id === groupId ? { ...item, resources } : item)
  const tombstones = {
    groups: removed ? [...catalog.tombstones.groups, { id: group.id, canonicalName: group.canonicalName, aliases: group.aliases }] : catalog.tombstones.groups,
    resources: [...catalog.tombstones.resources, { groupId, resourceId }],
  }
  return { groups, tombstones, resourceId, state: 'withdrawn' }
}

function createCourseResourceCatalogActions(db, options = {}) {
  const now = options.now || Date.now

  async function readCatalog(reader) {
    const stored = await reader.get('requests', catalogKey)
    if (!stored)
      return initial
    const catalog = stored.catalog
    if (catalog?.schemaVersion !== 1 || !Number.isSafeInteger(catalog.catalogRevision) || catalog.catalogRevision < 2
      || !Number.isSafeInteger(catalog.publishedAt) || catalog.publishedAt < 1 || !Array.isArray(catalog.groups)
      || !Array.isArray(catalog.tombstones?.groups) || !Array.isArray(catalog.tombstones.resources)) {
      fail('INTERNAL_ERROR', '学习资源目录暂时无法读取。')
    }
    return catalog
  }

  function replay(prior, digest) {
    if (prior.digest !== digest)
      fail('CONFLICT', '请求标识已用于不同内容。')
    return prior.result
  }

  function checkRevision(catalog, expected) {
    if (catalog.catalogRevision !== expected)
      fail('CONFLICT', '学习资源目录已更新，请重开目录后核对。')
  }

  async function mutate(input, user, intent, action, edit, moderationText) {
    admin(await freshUser(db, user))
    const actionKey = `course-resource:${action}`
    const key = `req_${hash(user.publicUserId, actionKey, requestId(input.clientRequestId))}`
    const digest = hash(intent)
    const prior = await db.get('requests', key)
    if (prior)
      return replay(prior, digest)
    checkRevision(await readCatalog(db), intent.expectedCatalogRevision)
    if (moderationText) {
      await db.transaction(async (tx) => {
        admin(await freshUser(tx, user))
        await rateLimit(tx, user, 'moderation-material', now())
      })
      await assertPublishableText(options.moderation, {
        kind: 'post',
        content: moderationText,
        openid: user.openid,
      }, { budgetMs: options.moderationBudgetMs })
    }
    return db.transaction(async (tx) => {
      admin(await writeUser(tx, user))
      const prior = await tx.get('requests', key)
      if (prior)
        return replay(prior, digest)
      const catalog = await readCatalog(tx)
      checkRevision(catalog, intent.expectedCatalogRevision)
      const { groups, tombstones, resourceId, state } = edit(catalog, intent, key)
      const publishedAt = now()
      const catalogRevision = catalog.catalogRevision + 1
      const updated = clean({ schemaVersion: 1, catalogRevision, publishedAt, groups, tombstones })
      if (Buffer.byteLength(JSON.stringify(updated), 'utf8') > maxCatalogBytes)
        fail('INVALID_INPUT', '在线资源目录容量已满，请缩短资料后重试。')
      const result = { groupId: intent.groupId, resourceId, catalogRevision, state }
      if (intent.proposal)
        await collectProposal(tx, intent.proposal, { kind: 'course-resource', groupId: intent.groupId, resourceId }, user, publishedAt)
      await tx.set('requests', catalogKey, { _id: catalogKey, kind: 'course-resource-catalog', catalog: updated })
      const auditId = `audit_${hash(key)}`
      await tx.set('materialAudit', auditId, { _id: auditId, materialId: resourceId, groupId: intent.groupId, revision: catalogRevision, action: actionKey, actorUserId: user.publicUserId, createdAt: publishedAt })
      await tx.set('requests', key, { _id: key, ownerUserId: user.publicUserId, kind: actionKey, digest, result, createdAt: publishedAt })
      return result
    })
  }

  return {
    async getCourseResourceCatalog(input) {
      oneOf(record(input).schemaVersion, [1])
      const catalog = await readCatalog(db)
      return clean(catalog)
    },
    async saveCourseResource(input, user) {
      const q = record(input)
      const intent = {
        groupId: id(q.groupId),
        resourceId: q.resourceId === undefined ? undefined : id(q.resourceId),
        group: normalizeGroup(q.group),
        resource: normalizeResource(q.resource, now()),
        expectedCatalogRevision: expectedRevision(q.expectedCatalogRevision),
        ...(q.proposalId !== undefined || q.expectedProposalRevision !== undefined
          ? { proposal: proposalPublicationIntent(q, options.materialProposalsEnabled, q.resourceId === undefined) }
          : {}),
      }
      const { group, resource } = intent
      const publicText = [group?.canonicalName, ...(group?.aliases || []), group?.description, resource.title, resource.publisher, resource.platform, resource.description, resource.source, resource.sourceUrl, resource.url, resource.searchKeyword, resource.appliesTo].filter(Boolean).join('\n')
      return mutate(q, user, intent, 'save', saveEdit, publicText)
    },
    async withdrawCourseResource(input, user) {
      const q = record(input)
      const intent = {
        groupId: id(q.groupId),
        resourceId: id(q.resourceId),
        expectedCatalogRevision: expectedRevision(q.expectedCatalogRevision),
      }
      return mutate(q, user, intent, 'withdraw', withdrawEdit)
    },
  }
}

module.exports = { createCourseResourceCatalogActions }
