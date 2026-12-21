const { Buffer } = require('node:buffer')
const { URL } = require('node:url')
const {
  admin,
  currentUser,
  freshUser,
  writeUser,
} = require('./auth')
const { deletePublishedPlacePhotos, readPublishedPlacePhotos, requirePlacePhotos } = require('./material-place-photos')
const { collectProposal, isProposalSourceUrl, materialProposalCollection, proposalPublicationIntent, readMaterialProposalPlacePhotos } = require('./material-proposals')
const {
  assertPublishableText,
} = require('./moderation')
const { rateLimit } = require('./rate-limit')
const {
  clean,
  fail,
  hash,
  id,
  oneOf,
  page,
  pageInput,
  record,
  requestId,
  text,
} = require('./validation')

const kinds = ['service', 'affair', 'nearby']
const serviceImageKeys = ['gate3', 'yield-sign', 'bus-board']
const materialCatalogKey = 'material_directory_generation_v1'
function date(value, optional = false, withTime = false) {
  const result = text(value, 40, optional)
  if (!result)
    return undefined
  const pattern = withTime ? /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2}))?$/ : /^\d{4}-\d{2}-\d{2}$/
  const day = result.slice(0, 10)
  const validDay = Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day
  if (!pattern.test(result) || !Number.isFinite(Date.parse(result)) || !validDay)
    fail('INVALID_INPUT', '请填写有效日期。')
  return result
}
function affairTimestamp(value, endOfDay = false) {
  return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+08:00` : value)
}
function campusDay(time) {
  return new Date(time + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}
function versionOnDay(row, day) {
  if (!row || row.state !== 'published')
    return undefined
  const selected = row.effectiveFrom && row.effectiveFrom > day ? row.previousPublic : row
  if (!selected || selected.state !== 'published' || selected._id !== row._id || selected.kind !== row.kind)
    return undefined
  const version = { ...selected }
  delete version.previousPublic
  return version
}
function publicMaterialAt(row, time) {
  if (!row || !['published', 'withdrawn'].includes(row.state))
    return { state: 'not-found' }
  if (row.state === 'withdrawn')
    return { state: 'withdrawn' }
  const day = campusDay(time)
  const material = versionOnDay(row, day)
  if (!material || (material.effectiveFrom && material.effectiveFrom > day))
    return { state: 'not-yet-effective' }
  if (material.effectiveThrough && material.effectiveThrough < day)
    return { state: 'expired' }
  return { state: 'published', material }
}
function lines(value) {
  if (value === undefined)
    return undefined
  if (!Array.isArray(value) || value.length > 25)
    fail('INVALID_INPUT', '清单格式无效。')
  return value.map(item => text(item, 300))
}
function hours(value) {
  if (value === undefined)
    return undefined
  if (!Array.isArray(value) || value.length > 14)
    fail('INVALID_INPUT', '开放时间格式无效。')
  return value.map((entry) => {
    const rule = record(entry)
    if (!Array.isArray(rule.weekdays) || !rule.weekdays.length || rule.weekdays.length > 7 || !rule.weekdays.every(day => Number.isInteger(day) && day >= 1 && day <= 7) || new Set(rule.weekdays).size !== rule.weekdays.length)
      fail('INVALID_INPUT', '开放星期无效。')
    if (!Array.isArray(rule.periods) || !rule.periods.length || rule.periods.length > 8)
      fail('INVALID_INPUT', '开放时段无效。')
    return {
      weekdays: rule.weekdays,
      periods: rule.periods.map((value) => {
        const p = record(value)
        if (![p.start, p.end].every(time => typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) || p.start >= p.end)
          fail('INVALID_INPUT', '时段需同日且结束晚于开始。')
        return {
          start: p.start,
          end: p.end,
        }
      }),
    }
  })
}
function serviceAliases(value) {
  if (value === undefined)
    return undefined
  if (!Array.isArray(value) || !value.length || value.length > 25)
    fail('INVALID_INPUT', '搜索别名格式无效。')
  return value.map(alias => text(alias, 100))
}
function materialSections(value, allowImages) {
  if (value === undefined)
    return undefined
  if (!Array.isArray(value) || !value.length || value.length > 8)
    fail('INVALID_INPUT', '说明段落格式无效。')
  return value.map((value) => {
    const section = record(value)
    let images
    if (section.images !== undefined) {
      if (!allowImages)
        fail('INVALID_INPUT', '周边自定义段落仅支持标题和文字。')
      if (!Array.isArray(section.images) || !section.images.length || section.images.length > 3 || new Set(section.images).size !== section.images.length)
        fail('INVALID_INPUT', '说明图片格式无效。')
      images = section.images.map(key => oneOf(key, serviceImageKeys))
    }
    return clean({ title: text(section.title, 100), text: text(section.text, 2000), images })
  })
}
function materialInput(input, verifyOnPublish = false) {
  const raw = record(input)
  const kind = oneOf(raw.kind, kinds)
  const c = record(raw.content)
  const applicableTo = text(raw.applicableTo, 300, kind !== 'affair')
  const shared = {
    summary: text(c.summary, 600, kind !== 'affair'),
    source: text(c.source, 500),
    verifiedAt: date(c.verifiedAt, kind === 'service' || verifyOnPublish),
    notes: text(c.notes, 2000, true),
  }
  let content
  if (kind === 'service') {
    const collectedAt = date(c.collectedAt, true)
    const dataStatus = c.dataStatus === undefined ? 'verified' : oneOf(c.dataStatus, ['collected', 'verified'])
    if ((dataStatus === 'verified' && !shared.verifiedAt) || (dataStatus === 'collected' && !collectedAt))
      fail('INVALID_INPUT', '已核实资料须填写实际核验日期，采集资料须填写整理日期。')
    const openingText = text(c.openingText, 1000, true) || undefined
    if (openingText && c.openingHours !== undefined)
      fail('INVALID_INPUT', '文字时段与精确开放规则不能同时使用。')
    content = {
      ...shared,
      name: text(c.name, 100),
      category: oneOf(c.category, ['dining', 'express', 'medical', 'study', 'living', 'contact', 'transport']),
      dataStatus,
      location: text(c.location, 300, true),
      phone: text(c.phone, 40, true),
      openingHours: hours(c.openingHours),
      openingText,
      collectedAt,
      aliases: serviceAliases(c.aliases),
      sections: materialSections(c.sections, true),
      categoryLabel: text(c.categoryLabel, 32, true) || undefined,
    }
  }
  else if (kind === 'nearby') {
    const location = text(c.location, 300, true)
    if (typeof c.locationVerified !== 'boolean' || (c.locationVerified && !location))
      fail('INVALID_INPUT', '已确认的位置需要填写地址。')
    const sourceUrl = text(c.sourceUrl, 500, true)
    if (sourceUrl && !/^https:\/\//i.test(sourceUrl))
      fail('INVALID_INPUT', '来源链接需使用 HTTPS。')
    let coordinates
    if (c.coordinates !== undefined) {
      const point = record(c.coordinates)
      if (!c.locationVerified || point.system !== 'gcj02' || typeof point.latitude !== 'number' || typeof point.longitude !== 'number' || !Number.isFinite(point.latitude) || !Number.isFinite(point.longitude) || point.latitude < -90 || point.latitude > 90 || point.longitude < -180 || point.longitude > 180)
        fail('INVALID_INPUT', '导航只支持已核对位置的有效 GCJ-02 坐标。')
      coordinates = { latitude: point.latitude, longitude: point.longitude, system: 'gcj02' }
    }
    content = {
      ...shared,
      name: text(c.name, 100),
      category: oneOf(c.category, ['food', 'weekend', 'errands']),
      aliases: lines(c.aliases),
      suitableFor: text(c.suitableFor, 500, true),
      reason: text(c.reason, 1000, true),
      departurePoint: text(c.departurePoint, 300, true),
      location,
      locationVerified: c.locationVerified,
      coordinates,
      outbound: text(c.outbound, 1000, true),
      returnTrip: text(c.returnTrip, 1000, true),
      travelTime: text(c.travelTime, 300, true),
      budget: text(c.budget, 500, true),
      limitations: text(c.limitations, 1000, true),
      evidence: oneOf(c.evidence, ['public-source', 'maintainer-visit', 'student-experience']),
      sourceUrl,
      categoryLabel: text(c.categoryLabel, 32, true) || undefined,
      sections: materialSections(c.sections, false),
    }
  }
  else {
    const startAt = date(c.startAt, true, true)
    const deadline = date(c.deadline, true, true)
    if (startAt && deadline && affairTimestamp(startAt) > affairTimestamp(deadline, true))
      fail('INVALID_INPUT', '截止日期不能早于开始日期。')
    const status = c.status === undefined ? undefined : oneOf(c.status, ['long-term'])
    if (status && (startAt || deadline))
      fail('INVALID_INPUT', '长期办理不能同时填写起止日期。')
    const sourceUrl = text(c.sourceUrl, 500, true)
    if (sourceUrl && !/^https:\/\//i.test(sourceUrl))
      fail('INVALID_INPUT', '来源链接需使用 HTTPS。')
    content = {
      ...shared,
      title: text(c.title, 100),
      publisher: text(c.publisher, 100, true) || undefined,
      originalText: text(c.originalText, 4000, true) || undefined,
      aliases: serviceAliases(c.aliases),
      category: oneOf(c.category, ['scholarship', 'grant', 'competition', 'exam', 'evaluation', 'procedure', 'other']),
      applicableTo,
      verificationStatus: 'verified',
      requirements: lines(c.requirements),
      materials: lines(c.materials),
      process: lines(c.process),
      benefit: text(c.benefit, 500, true),
      amount: text(c.amount, 100, true),
      contact: text(c.contact, 300, true),
      location: text(c.location, 300, true),
      periodText: text(c.periodText, 300, true),
      academicYear: text(c.academicYear, 40, true),
      term: text(c.term, 40, true),
      versionLabel: text(c.versionLabel, 80, true),
      sourceUrl,
      startAt,
      deadline,
      status,
    }
  }
  return clean({
    kind,
    applicableTo,
    content,
  })
}
function revision(value) {
  if (!Number.isSafeInteger(value) || value < 1)
    fail('INVALID_INPUT', '版本标识无效，请重新读取。')
  return value
}
function materialRequestKey(user, kind, rid) {
  return `req_${hash(user.publicUserId, kind, rid)}`
}
function createdMaterialId(requestKey) {
  return `material_${hash(requestKey).slice(0, 32)}`
}
// Released clients require nonempty strings to decode a whole page of results.
// These descriptions travel only to those clients and are never new business data.
const legacyHints = {
  service: { summary: '简介未提供' },
  nearby: { suitableFor: '适用场景未提供', reason: '推荐理由未提供', departurePoint: '出发点未提供' },
}
function materialDto(row, schema) {
  const content = { ...row.content, id: row._id }
  if (schema !== 2 && legacyHints[row.kind]) {
    for (const [key, hint] of Object.entries(legacyHints[row.kind])) {
      if (!content[key])
        content[key] = hint
    }
  }
  return clean({
    id: row._id,
    kind: row.kind,
    state: row.state,
    applicableTo: row.applicableTo,
    effectiveFrom: row.effectiveFrom,
    effectiveThrough: row.effectiveThrough,
    content,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    placePhotoCount: row.placePhotoCount,
  })
}
function feedbackDto(row) {
  return clean({
    id: row._id,
    materialId: row.materialId,
    materialTitle: row.materialTitle,
    content: row.content,
    status: row.status,
    result: row.result,
    revision: row.revision,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
  })
}

function createMaterialsActions(db, options = {}) {
  const now = options.now || Date.now
  async function catalogGeneration(reader) {
    const row = await reader.get('requests', materialCatalogKey)
    if (!row)
      return 0
    if (!Number.isSafeInteger(row.generation) || row.generation < 0)
      throw new Error('Invalid material catalog generation')
    return row.generation
  }
  async function catalogVersion() {
    const generation = await catalogGeneration(db)
    return `${campusDay(now())}:${generation}`
  }
  async function original(tx, materialId) {
    const row = await tx.get('materials', id(materialId))
    if (!row)
      fail('NOT_FOUND', '资料不存在。')
    return row
  }
  function matching(row, expectedRevision) {
    if (row.revision !== revision(expectedRevision))
      fail('CONFLICT', '资料已被其他维护者修改，请重新读取。')
  }
  async function retry(user, kind, rid, intent) {
    const key = materialRequestKey(user, kind, rid)
    const prior = await db.get('requests', key)
    if (prior && prior.digest !== hash(intent))
      fail('CONFLICT', '请求标识已用于不同内容。')
    return {
      key,
      prior,
    }
  }
  async function mutation(user, kind, rid, intent, operation, moderationText) {
    if (kind !== 'material-feedback')
      admin(await freshUser(db, user))
    const {
      key,
      prior,
    } = await retry(user, kind, rid, intent)
    if (prior)
      return prior.result
    if (moderationText) {
      const limit = kind === 'save-material' ? 'material' : kind === 'material-feedback' ? 'feedback' : 'resolution'
      await db.transaction(tx => rateLimit(tx, user, `moderation-${limit}`, now()))
      await assertPublishableText(options.moderation, {
        kind: kind === 'material-feedback' ? 'comment' : 'post',
        content: moderationText,
        openid: user.openid,
      }, { budgetMs: options.moderationBudgetMs })
    }
    return db.transaction(async (tx) => {
      const latestUser = await writeUser(tx, user)
      if (kind !== 'material-feedback')
        admin(latestUser)
      const prior = await tx.get('requests', key)
      if (prior) {
        if (prior.digest !== hash(intent))
          fail('CONFLICT', '请求标识已用于不同内容。')
        return prior.result
      }
      const result = await operation(tx, key)
      await tx.set('requests', key, {
        _id: key,
        ownerUserId: user.publicUserId,
        kind,
        digest: hash(intent),
        result,
        createdAt: now(),
      })
      return result
    })
  }
  async function storeMaterial(tx, key, user, material, action) {
    const generation = await catalogGeneration(tx) + 1
    if (!Number.isSafeInteger(generation))
      throw new Error('Invalid material catalog generation')
    await tx.set('materials', material._id, material)
    await tx.set('materialAudit', `audit_${hash(key)}`, {
      _id: `audit_${hash(key)}`,
      materialId: material._id,
      revision: material.revision,
      action,
      actorUserId: user.publicUserId,
      createdAt: now(),
    })
    await tx.set('requests', materialCatalogKey, { _id: materialCatalogKey, kind: 'material-directory-generation', generation })
  }
  const actions = {
    async listMaterials(input) {
      const q = record(input)
      const paging = pageInput(q)
      const position = paging.cursor ? JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) : undefined
      const expected = position?.catalogVersion
      if (expected !== undefined && (typeof expected !== 'string' || !/^\d{4}-\d{2}-\d{2}:\d{1,16}$/.test(expected)))
        fail('INVALID_INPUT', '资料目录分页参数无效。')
      const filter = {
        state: 'published',
      }
      if (q.kind !== undefined)
        filter.kind = oneOf(q.kind, kinds)
      // A continuation already carries its last certified version. Only an
      // initial or legacy cursor needs a second document read before the query.
      const version = expected ?? await catalogVersion()
      const at = now()
      const rows = await db.list('materials', filter, {
        ...paging,
        limit: paging.limit + 1,
      })
      if (await catalogVersion() !== version)
        fail('CONFLICT', '资料目录读取期间已变化，请从第一页重新读取。')
      const result = page(rows, paging.limit, row => publicMaterialAt(row, at))
      // Advance using stored rows even when this page consists entirely of inactive versions.
      result.items = result.items.filter(view => view.state === 'published').map(view => materialDto(view.material, q.materialSchema))
      if (result.cursor) {
        // The legacy decoder reads these same top-level time and id keys.
        const anchor = JSON.parse(Buffer.from(result.cursor, 'base64url').toString('utf8'))
        result.cursor = Buffer.from(JSON.stringify({ ...anchor, catalogVersion: version })).toString('base64url')
      }
      return { ...result, catalogVersion: version }
    },
    async getMaterial(input) {
      const q = record(input)
      const row = await db.get('materials', id(q.materialId))
      const view = publicMaterialAt(row, now())
      if (view.state === 'published')
        return { state: 'published', material: materialDto(view.material, q.materialSchema) }
      if (q.materialAvailability !== 1) {
        // Older callers use one unavailable state for an existing hidden row.
        if (view.state === 'expired' || (row && view.state === 'not-found'))
          return { state: 'withdrawn' }
        if (view.state === 'not-yet-effective')
          return { state: 'not-found' }
      }
      return view
    },
    async getMaterialPlacePhotos(input, openid) {
      requirePlacePhotos(options.materialPlacePhotosEnabled)
      const q = record(input)
      if ((q.proposalId === undefined) === (q.materialId === undefined))
        fail('INVALID_INPUT', '请选择一条推荐资料或已发布资料。')
      if (q.proposalId !== undefined)
        return readMaterialProposalPlacePhotos(db, id(q.proposalId), await currentUser(db, openid))

      const materialId = id(q.materialId)
      async function visiblePlace() {
        const view = publicMaterialAt(await db.get('materials', materialId), now())
        if (view.state !== 'published' || !['service', 'nearby'].includes(view.material.kind))
          fail('NOT_FOUND', '这条地点资料当前不可见。')
        return view.material
      }
      const material = await visiblePlace()
      const row = await readPublishedPlacePhotos(db, material)
      const latest = await visiblePlace()
      if (latest.revision !== material.revision)
        fail('NOT_FOUND', '这条地点资料已变化，请重新打开。')
      return { photos: row?.photos ?? [] }
    },
    async listManagedMaterials(input, user) {
      admin(await freshUser(db, user))
      const paging = pageInput(record(input))
      const rows = await db.list('materials', {}, {
        ...paging,
        limit: paging.limit + 1,
      })
      admin(await freshUser(db, user))
      return page(rows, paging.limit, row => materialDto(row, input.materialSchema))
    },
    async getManagedMaterial(input, user) {
      admin(await freshUser(db, user))
      const q = record(input)
      let materialId = q.materialId
      if (q.clientCreationRequestId !== undefined) {
        if (materialId !== undefined)
          fail('INVALID_INPUT', '请选择条目标识或新建请求标识查询。')
        materialId = createdMaterialId(materialRequestKey(user, 'save-material', requestId(q.clientCreationRequestId)))
      }
      const row = await original(db, materialId)
      admin(await freshUser(db, user))
      return materialDto(row, input.materialSchema)
    },
    async saveMaterial(input, user, dated = false, verifyOnPublish = false) {
      admin(await freshUser(db, user))
      const raw = record(input)
      if (raw.state === 'draft')
        fail('INVALID_INPUT', '草稿请先保存在维护端，确认发布后再提交。')
      if (!dated && (raw.effectiveFrom !== undefined || raw.effectiveThrough !== undefined))
        fail('INVALID_INPUT', '生效日期需通过定期发布操作保存。')
      const fields = materialInput(raw, verifyOnPublish)
      if (dated) {
        fields.effectiveFrom = date(raw.effectiveFrom, true)
        fields.effectiveThrough = date(raw.effectiveThrough, true)
        if (fields.effectiveFrom && fields.effectiveThrough && fields.effectiveFrom > fields.effectiveThrough)
          fail('INVALID_INPUT', '有效期末日不能早于生效日期。')
      }
      const materialId = raw.materialId === undefined ? undefined : id(raw.materialId)
      let initialKey
      if (raw.initialKey !== undefined) {
        if (materialId || fields.kind !== 'service')
          fail('INVALID_INPUT', '首批录入标识只用于新建校园服务。')
        initialKey = text(raw.initialKey, 60)
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(initialKey))
          fail('INVALID_INPUT', '首批录入标识格式无效。')
      }
      const expectedRevision = materialId ? revision(raw.expectedRevision) : undefined
      const proposal = proposalPublicationIntent(raw, options.materialProposalsEnabled, !materialId && !initialKey, options.materialPlacePhotosEnabled)
      if (proposal && fields.kind === 'service' && fields.content.dataStatus !== 'verified')
        fail('INVALID_INPUT', '收录校园服务前需要先核实资料。')
      const rid = requestId(raw.clientRequestId)
      const intent = clean({
        ...fields,
        materialId,
        expectedRevision,
        initialKey,
        dated: dated || undefined,
        proposal,
        verifyOnPublish: verifyOnPublish || undefined,
      })
      const result = await mutation(user, 'save-material', rid, intent, async (tx, key) => {
        const previous = materialId ? await original(tx, materialId) : undefined
        if (previous) {
          matching(previous, expectedRevision)
          if (!dated && (previous.effectiveFrom || previous.effectiveThrough))
            fail('CONFLICT', '这条资料设有生效日期，请使用支持有效期的维护端重新读取。')
          if (previous.kind !== fields.kind)
            fail('CONFLICT', '不能修改资料类型，请保留原分享路径。')
          if (fields.kind === 'affair' && raw.affairEdition !== 1) {
            for (const field of ['publisher', 'originalText', 'aliases']) {
              if (raw.content[field] === undefined)
                fields.content[field] = previous.content[field]
            }
          }
          if (raw.materialSchema !== 2 && legacyHints[fields.kind]) {
            // Preserve fields the old maintenance form cannot submit or remove.
            fields.content.categoryLabel = previous.content.categoryLabel
            if (fields.kind === 'nearby')
              fields.content.sections = previous.content.sections
            for (const [key, hint] of Object.entries(legacyHints[fields.kind])) {
              if (!previous.content[key] && fields.content[key] === hint)
                fields.content[key] = ''
            }
          }
        }
        const newId = initialKey ? `material_initial_${initialKey}` : createdMaterialId(key)
        if (!previous && initialKey && await tx.get('materials', newId))
          fail('CONFLICT', '此首批资料已录入，请读取现有条目后维护，不能再次覆盖。')
        const updatedAt = now()
        const day = campusDay(updatedAt)
        const material = clean({
          _id: previous?._id || newId,
          ...fields,
          ...(verifyOnPublish && { content: { ...fields.content, verifiedAt: day } }),
          state: 'published',
          revision: (previous?.revision || 0) + 1,
          createdAt: previous?.createdAt ?? updatedAt,
          updatedAt,
          previousPublic: fields.effectiveFrom && fields.effectiveFrom > day ? versionOnDay(previous, day) : undefined,
          placePhotoCount: previous?.placePhotoCount,
          placePhotoRevision: previous?.placePhotoRevision,
        })
        if (proposal) {
          if (publicMaterialAt(material, updatedAt).state !== 'published')
            fail('INVALID_INPUT', '推荐资料需要在本次审核后立即公开。')
          const count = await collectProposal(tx, proposal, { kind: fields.kind, materialId: material._id, materialRevision: material.revision }, user, updatedAt)
          if (count) {
            material.placePhotoCount = count
            material.placePhotoRevision = material.revision
          }
        }
        await storeMaterial(tx, key, user, material, previous ? 'update' : 'create')
        return materialDto(material, 2)
      }, JSON.stringify(fields))
      return materialDto(await original(db, result.id), raw.materialSchema)
    },
    async publishAffairProposal(input, user) {
      admin(await freshUser(db, user))
      const raw = record(input)
      const reference = proposalPublicationIntent(raw, options.materialProposalsEnabled, true)
      if (!reference)
        fail('INVALID_INPUT', '请选择待审推荐后再发布。')
      if (raw.confirmedSource !== true)
        fail('INVALID_INPUT', '请先核对公开来源及准备发布的内容。')
      const proposal = await db.get(materialProposalCollection, reference.proposalId)
      if (!proposal)
        fail('NOT_FOUND', '这条推荐资料不存在或不可见。')
      if (proposal.kind !== 'affair')
        fail('CONFLICT', '这条推荐属于学习资源，请打开对应的审核入口。')
      if (!isProposalSourceUrl(proposal.sourceUrl))
        fail('INVALID_INPUT', '来源链接已不可用，请从完整编辑补充公开链接。')
      if (raw.title !== undefined && (typeof raw.title !== 'string' || raw.title.trim().length > 100))
        fail('INVALID_INPUT', '公开标题须在 100 字以内。')
      if (raw.summary !== undefined && (typeof raw.summary !== 'string' || raw.summary.trim().length > 600))
        fail('INVALID_INPUT', '公开摘要须在 600 字以内。')
      const title = raw.title?.trim() || proposal.title
      const category = raw.category ?? (/比赛|竞赛|大赛|黑客松|hackathon/iu.test(title) ? 'competition' : 'other')
      return actions.saveMaterial({
        proposalId: reference.proposalId,
        expectedProposalRevision: reference.expectedRevision,
        clientRequestId: raw.clientRequestId,
        kind: 'affair',
        materialSchema: 2,
        applicableTo: '参见公开来源',
        content: {
          title,
          category,
          summary: raw.summary?.trim() || '请以来源页面公布的信息为准。',
          source: new URL(proposal.sourceUrl).hostname,
          sourceUrl: proposal.sourceUrl,
        },
      }, user, false, true)
    },
    async withdrawMaterial(input, user) {
      admin(await freshUser(db, user))
      const raw = record(input)
      const intent = {
        materialId: id(raw.materialId),
        expectedRevision: revision(raw.expectedRevision),
      }
      const result = await mutation(user, 'withdraw-material', requestId(raw.clientRequestId), intent, async (tx, key) => {
        const previous = await original(tx, intent.materialId)
        matching(previous, intent.expectedRevision)
        const material = {
          ...previous,
          state: 'withdrawn',
          revision: previous.revision + 1,
          updatedAt: now(),
        }
        delete material.previousPublic
        await deletePublishedPlacePhotos(tx, previous)
        delete material.placePhotoCount
        delete material.placePhotoRevision
        await storeMaterial(tx, key, user, material, 'withdraw')
        return materialDto(material, 2)
      })
      return materialDto(await original(db, result.id), raw.materialSchema)
    },
    async submitMaterialFeedback(input, user) {
      const raw = record(input)
      const intent = {
        materialId: id(raw.materialId),
        content: text(raw.content, 800),
      }
      const result = await mutation(user, 'material-feedback', requestId(raw.clientRequestId), intent, async (tx, key) => {
        const view = publicMaterialAt(await original(tx, intent.materialId), now())
        if (view.state !== 'published')
          fail('NOT_FOUND', '这条资料当前未公开，暂不能提交纠错。')
        const material = view.material
        const fresh = await freshUser(tx, user)
        const window = Math.floor(now() / 60000)
        const count = fresh.materialFeedbackLimit?.window === window ? fresh.materialFeedbackLimit.count + 1 : 1
        if (count > 10)
          fail('RATE_LIMITED', '操作较频繁，请稍后再提交。')
        await tx.set('users', user._id, {
          ...fresh,
          materialFeedbackLimit: {
            window,
            count,
          },
        })
        const feedback = {
          _id: `feedback_${hash(key).slice(0, 32)}`,
          ...intent,
          materialTitle: material.content.name || material.content.title,
          submitterUserId: user.publicUserId,
          status: 'open',
          revision: 1,
          createdAt: now(),
        }
        await tx.set('materialFeedback', feedback._id, feedback)
        return feedbackDto(feedback)
      }, intent.content)
      return feedbackDto(await db.get('materialFeedback', result.id))
    },
    async listMyMaterialFeedback(input, user) {
      const paging = pageInput(record(input))
      return page(await db.list('materialFeedback', {
        submitterUserId: user.publicUserId,
      }, {
        ...paging,
        limit: paging.limit + 1,
      }), paging.limit, feedbackDto)
    },
    async listMaterialFeedback(input, user) {
      admin(await freshUser(db, user))
      const q = record(input)
      const paging = pageInput(q)
      const filter = q.status === undefined
        ? {}
        : {
            status: oneOf(q.status, ['open', 'resolved']),
          }
      const rows = await db.list('materialFeedback', filter, {
        ...paging,
        limit: paging.limit + 1,
      })
      admin(await freshUser(db, user))
      return page(rows, paging.limit, feedbackDto)
    },
    async resolveMaterialFeedback(input, user) {
      admin(await freshUser(db, user))
      const raw = record(input)
      const intent = {
        feedbackId: id(raw.feedbackId),
        result: text(raw.result, 800),
        expectedRevision: revision(raw.expectedRevision),
      }
      const result = await mutation(user, 'resolve-material-feedback', requestId(raw.clientRequestId), intent, async (tx) => {
        const previous = await tx.get('materialFeedback', intent.feedbackId)
        if (!previous)
          fail('NOT_FOUND', '反馈不存在。')
        if (previous.revision !== intent.expectedRevision)
          fail('CONFLICT', '反馈已处理，请重新读取。')
        const feedback = {
          ...previous,
          result: intent.result,
          status: 'resolved',
          revision: previous.revision + 1,
          resolvedAt: now(),
          resolverUserId: user.publicUserId,
        }
        await tx.set('materialFeedback', feedback._id, feedback)
        return feedbackDto(feedback)
      }, intent.result)
      return feedbackDto(await db.get('materialFeedback', result.id))
    },

  }
  actions.saveDatedMaterial = (input, user) => actions.saveMaterial(input, user, true)
  return actions
}
module.exports = {
  affairTimestamp,
  createMaterialsActions,
  materialInput,
  publicMaterialAt,
}
