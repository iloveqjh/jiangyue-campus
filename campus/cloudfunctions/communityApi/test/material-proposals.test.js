const assert = require('node:assert/strict')
const test = require('node:test')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { memoryDb } = require('../test-support/memory-db')

async function fixture(enabled = true) {
  const db = memoryDb()
  let time = Date.parse('2026-12-06T15:58:00Z')
  let verdict = 'pass'
  const actors = {}
  for (const name of ['author', 'other', 'admin'])
    actors[name] = await activateUser(db, name, time)
  await db.set('users', actors.admin._id, { ...actors.admin, role: 'admin' })
  const api = createApi(db, { now: () => time++, materialProposalsEnabled: enabled, moderation: { check: async ({ content }) => typeof verdict === 'function' ? verdict(content) : verdict } })
  const call = (actor, action, input = {}) => api({ action, input }, actor)
  return {
    db,
    actors,
    call,
    tick(ms) {
      time += ms
    },
    setModeration(result) {
      verdict = result
    },
  }
}

const input = {
  kind: 'affair',
  title: '开源校园黑客松通知',
  sourceUrl: 'https://campus.example.org/announcement',
  note: '仅供维护者核对的说明',
  clientRequestId: 'recommendation',
}

function ok(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}

function rejected(result, code) {
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.error.code, code, JSON.stringify(result))
}

function reference(item) {
  return { proposalId: item.id, expectedProposalRevision: item.revision }
}

function affair(item) {
  return {
    ...reference(item),
    kind: 'affair',
    applicableTo: '校内开发者',
    materialSchema: 2,
    affairEdition: 1,
    content: { title: '核验后的开源黑客松', category: 'competition', summary: '公开活动安排', source: '主办方官网', sourceUrl: input.sourceUrl, verifiedAt: '2026-12-06' },
    clientRequestId: 'collection-affair',
  }
}

function location(item, kind = item.kind) {
  return {
    ...reference(item),
    kind,
    materialSchema: 2,
    content: {
      name: kind === 'service' ? 'A区自习室' : '校门外书店',
      category: kind === 'service' ? 'study' : 'errands',
      summary: '可公开的实地核验简介',
      source: input.sourceUrl,
      verifiedAt: '2026-12-06',
      location: '合成地图位置',
      ...(kind === 'nearby' && { locationVerified: true, evidence: 'public-source', sourceUrl: input.sourceUrl }),
    },
    clientRequestId: `collection-${kind}`,
  }
}

function course(item) {
  return {
    ...reference(item),
    groupId: 'proposal-programming',
    group: { canonicalName: '编程实践专核示例' },
    resource: { title: '核验后的学习资源', type: 'notes', source: '课程官方网页', sourceUrl: input.sourceUrl, searchKeyword: '课程官方示例关键字', verifiedAt: '2026-12-06' },
    expectedCatalogRevision: 1,
    clientRequestId: 'collection-course',
  }
}

test('material proposals are opt-in, use an active account, and leave public data untouched', async () => {
  const off = await fixture(false)
  rejected(await off.call('author', 'submitMaterialProposal', input), 'FORBIDDEN')
  rejected(await off.call('admin', 'listMaterialProposals', { scope: 'pending' }), 'FORBIDDEN')

  const { call, db } = await fixture()
  rejected(await call('visitor', 'submitMaterialProposal', input), 'ACCOUNT_REQUIRED')
  for (const sourceUrl of ['http://campus.example.org/', 'https://user:password@campus.example.org/', 'https://127.0.0.1/', 'https://example.org/?AccessToken=dummy', 'https://campus.internal/', 'https://example.org/#token=dummy']) {
    rejected(await call('author', 'submitMaterialProposal', { ...input, sourceUrl }), 'INVALID_INPUT')
  }
  assert.equal(db.collections.get('materialProposals')?.size || 0, 0)
  const first = ok(await call('author', 'submitMaterialProposal', { ...input, status: 'published', materialId: 'spoofed', reviewerUserId: 'test' }))
  assert.equal(first.status, 'pending')
  assert.equal(first.materialId, undefined)
  assert.equal(first.reviewerUserId, undefined)
  assert.equal(first.submitterUserId, undefined)
  assert.deepEqual(ok(await call('author', 'submitMaterialProposal', input)), first)
  rejected(await call('author', 'submitMaterialProposal', { ...input, note: 'different payload' }), 'CONFLICT')
  assert.deepEqual(ok(await call('other', 'listMaterialProposals', { scope: 'mine' })).items, [])
  rejected(await call('other', 'listMaterialProposals', { scope: 'pending' }), 'FORBIDDEN')
  assert.deepEqual(ok(await call('admin', 'listMaterialProposals', { scope: 'pending' })).items, [first])
  assert.deepEqual(ok(await call('visitor', 'listMaterials', { kind: 'affair' })).items, [])
})

test('place proposals without a website need a lead, while the other proposal types still require a public URL', async () => {
  const { call, db } = await fixture()
  for (const kind of ['service', 'nearby']) {
    const candidate = { ...input, kind, clientRequestId: `no-website-${kind}`, sourceUrl: undefined }
    rejected(await call('author', 'submitMaterialProposal', { ...candidate, note: '  ' }), 'INVALID_INPUT')
    for (const sourceUrl of ['http://campus.example.org', 'https://campus.example.org/?token=private', 42])
      rejected(await call('author', 'submitMaterialProposal', { ...candidate, sourceUrl }), 'INVALID_INPUT')
    const item = ok(await call('author', 'submitMaterialProposal', candidate))
    assert.deepEqual([item.sourceUrl, item.note, item.status], ['', input.note, 'pending'])
    assert.deepEqual(ok(await call('author', 'submitMaterialProposal', { ...candidate, sourceUrl: '  ' })), item)
    assert.deepEqual(ok(await call('visitor', 'listMaterials', { kind })).items, [])

    const row = await db.get('materialProposals', item.id)
    delete row.sourceUrl
    await db.set('materialProposals', item.id, row)
    const previous = ok(await call('admin', 'listMaterialProposals', { scope: 'pending' })).items.find(proposal => proposal.id === item.id)
    assert.equal(previous.sourceUrl, '')

    const publish = location(item)
    rejected(await call('admin', 'saveMaterial', { ...publish, content: { ...publish.content, source: '' } }), 'INVALID_INPUT')
    const reviewed = ok(await call('admin', 'saveMaterial', {
      ...publish,
      content: {
        ...publish.content,
        source: '维护者现场核验',
        ...(kind === 'nearby' && { sourceUrl: undefined, evidence: 'maintainer-visit' }),
      },
    }))
    assert.equal(reviewed.content.source, '维护者现场核验')
    assert.ok(!JSON.stringify(reviewed).includes(input.note))
    assert.deepEqual(ok(await call('admin', 'getMaterialProposalReviewBadge')), { hasPending: false })
  }
  for (const kind of ['affair', 'course-resource'])
    rejected(await call('author', 'submitMaterialProposal', { ...input, kind, sourceUrl: '' }), 'INVALID_INPUT')
})

test('service and nearby submissions preserve their separate details only in owner and reviewer receipts', async () => {
  const cases = {
    service: { location: '东门图书馆一楼', hours: '工作日 08:30 至 20:00', usage: '学生证取号后等候', description: '自助扫描台可把纸质资料转为 PDF。' },
    nearby: { location: '北门公交站向西的小街', highlights: '推荐清汤面和手作豆花', budget: '人均 18 至 25 元', description: '中午出餐快，晚间可能需要排队。' },
  }
  for (const [kind, placeDetails] of Object.entries(cases)) {
    const { call, db } = await fixture()
    const candidate = { ...input, kind, sourceUrl: '', placeDetails }
    const submitted = ok(await call('author', 'submitMaterialProposal', { ...candidate, note: '' }))
    assert.deepEqual(submitted.placeDetails, placeDetails)
    assert.equal(submitted.status, 'pending')
    const reordered = Object.fromEntries(Object.entries(placeDetails).reverse().map(([key, value]) => [key, ` ${value} `]))
    assert.deepEqual(ok(await call('author', 'submitMaterialProposal', { ...candidate, note: '', placeDetails: reordered })), submitted)
    rejected(await call('author', 'submitMaterialProposal', { ...candidate, note: '', placeDetails: { ...placeDetails, location: '更正后的地点' } }), 'CONFLICT')

    const withPrivateNote = ok(await call('author', 'submitMaterialProposal', { ...candidate, clientRequestId: 'place-with-note' }))
    assert.deepEqual(ok(await call('author', 'listMaterialProposals', { scope: 'mine' })).items[0], withPrivateNote)
    assert.deepEqual(ok(await call('admin', 'listMaterialProposals', { scope: 'pending' })).items[0], withPrivateNote)
    assert.deepEqual(ok(await call('other', 'listMaterialProposals', { scope: 'mine' })).items, [])
    rejected(await call('other', 'listMaterialProposals', { scope: 'pending' }), 'FORBIDDEN')
    assert.deepEqual(ok(await call('visitor', 'listMaterials', { kind })).items, [])

    const created = ok(await call('admin', 'saveMaterial', location(withPrivateNote)))
    const publicRecord = ok(await call('visitor', 'getMaterial', { materialId: created.id, materialSchema: 2 }))
    const publicText = JSON.stringify(publicRecord)
    for (const privateValue of [input.note, ...Object.values(placeDetails)])
      assert.ok(!publicText.includes(privateValue))
    const receipt = ok(await call('author', 'listMaterialProposals', { scope: 'mine' })).items[0]
    assert.equal(receipt.status, 'published')
    assert.equal(receipt.materialId, created.id)
    assert.deepEqual(receipt.placeDetails, placeDetails)
    const storedReceipt = [...db.collections.get('requests').values()].find(row => row.proposalId === withPrivateNote.id)
    assert.ok(storedReceipt)
    assert.equal(Object.hasOwn(storedReceipt, 'placeDetails'), false)
  }
})

test('place details reject category and length mismatches before moderation or persistence', async () => {
  const { call, db, setModeration } = await fixture()
  const service = { ...input, kind: 'service', sourceUrl: '', note: '' }
  let moderated = 0
  setModeration(() => {
    moderated++
    return 'pass'
  })
  for (const [kind, details] of [
    ['service', { location: '一楼', highlights: '周边推荐字段' }],
    ['service', { description: '字'.repeat(1201) }],
    ['service', { location: '甲'.repeat(161) }],
    ['service', { location: { text: '传对象无效' } }],
    ['service', ['一楼']],
    ['service', { hours: '只有开放时间' }],
    ['nearby', { description: '周边介绍', usage: '校内办理字段' }],
    ['nearby', { location: '一楼', budget: '字'.repeat(121) }],
    ['affair', { location: '一楼' }],
  ])
    rejected(await call('author', 'submitMaterialProposal', { ...service, kind, sourceUrl: kind === 'affair' ? input.sourceUrl : '', placeDetails: details }), 'INVALID_INPUT')
  assert.equal(moderated, 0)
  assert.equal(db.collections.get('materialProposals')?.size || 0, 0)
  const legacy = ok(await call('author', 'submitMaterialProposal', { ...service, note: input.note }))
  assert.deepEqual(ok(await call('author', 'submitMaterialProposal', { ...service, note: input.note, placeDetails: { location: '  ' } })), legacy)
  assert.equal(Object.hasOwn(legacy, 'placeDetails'), false)

  setModeration(content => content.includes('仅地点内容测试') ? 'risky' : 'pass')
  rejected(await call('author', 'submitMaterialProposal', {
    ...service,
    clientRequestId: 'place-moderation-fixture',
    placeDetails: { description: '仅地点内容测试' },
  }), 'CONTENT_REJECTED')
  assert.equal(db.collections.get('materialProposals').size, 1)
  const accepted = ok(await call('author', 'submitMaterialProposal', {
    ...service,
    clientRequestId: 'place-valid-description',
    placeDetails: { description: '字'.repeat(1200) },
  }))
  assert.equal(accepted.placeDetails.description.length, 1200)
})

test('owner and reviewer transitions enforce revisions, role boundaries and retries', async () => {
  const { call } = await fixture()
  const first = ok(await call('author', 'submitMaterialProposal', input))
  const second = ok(await call('author', 'submitMaterialProposal', { ...input, title: '另一条投稿', clientRequestId: 'second' }))
  const firstPage = ok(await call('author', 'listMaterialProposals', { scope: 'mine', limit: 1 }))
  assert.deepEqual(firstPage.items, [second])
  assert.ok(firstPage.hasMore && firstPage.cursor)
  assert.deepEqual(ok(await call('author', 'listMaterialProposals', { scope: 'mine', cursor: firstPage.cursor })).items, [first])

  const withFirst = { proposalId: first.id, expectedRevision: first.revision, clientRequestId: 'withdraw-first' }
  rejected(await call('other', 'withdrawMaterialProposal', withFirst), 'NOT_FOUND')
  rejected(await call('admin', 'withdrawMaterialProposal', withFirst), 'NOT_FOUND')
  const withdrawn = ok(await call('author', 'withdrawMaterialProposal', withFirst))
  assert.equal(withdrawn.status, 'withdrawn')
  assert.deepEqual(ok(await call('author', 'withdrawMaterialProposal', withFirst)), withdrawn)
  rejected(await call('admin', 'saveMaterial', affair(first)), 'CONFLICT')

  const withSecond = { proposalId: second.id, expectedRevision: second.revision, clientRequestId: 'return-second', reason: '请补充主办方的公开通知' }
  rejected(await call('author', 'returnMaterialProposal', withSecond), 'FORBIDDEN')
  rejected(await call('admin', 'returnMaterialProposal', { ...withSecond, reason: '  ' }), 'INVALID_INPUT')
  const returned = ok(await call('admin', 'returnMaterialProposal', withSecond))
  assert.equal(returned.status, 'returned')
  assert.equal(returned.reason, withSecond.reason)
  assert.deepEqual(ok(await call('admin', 'returnMaterialProposal', withSecond)), returned)
  assert.deepEqual(ok(await call('author', 'listMaterialProposals', { scope: 'mine' })).items, [returned, withdrawn])
  assert.deepEqual(ok(await call('admin', 'listMaterialProposals', { scope: 'pending' })).items, [])
})

test('publishing a verified affair atomically gives its submitter the normal public route', async () => {
  const { call, db, setModeration } = await fixture()
  const item = ok(await call('author', 'submitMaterialProposal', input))
  const publish = affair(item)
  rejected(await call('admin', 'saveCourseResource', course(item)), 'CONFLICT')
  rejected(await call('author', 'saveMaterial', publish), 'FORBIDDEN')
  rejected(await call('admin', 'saveDatedMaterial', { ...publish, effectiveFrom: '2026-12-07' }), 'INVALID_INPUT')
  setModeration('risky')
  rejected(await call('admin', 'saveMaterial', publish), 'CONTENT_REJECTED')
  assert.deepEqual(ok(await call('author', 'listMaterialProposals', { scope: 'mine' })).items, [item])
  assert.deepEqual(ok(await call('visitor', 'listMaterials', {})).items, [])
  setModeration('pass')
  const created = ok(await call('admin', 'saveMaterial', publish))
  const receipt = ok(await call('author', 'listMaterialProposals', { scope: 'mine' })).items[0]
  assert.equal(receipt.status, 'published')
  assert.equal(receipt.revision, 2)
  assert.equal(receipt.materialId, created.id)
  assert.equal(receipt.reviewerUserId, undefined)
  const publicView = ok(await call('visitor', 'getMaterial', { materialId: receipt.materialId, materialSchema: 2 })).material
  assert.equal(publicView.content.title, publish.content.title)
  assert.ok(!JSON.stringify(publicView).includes(input.note))
  assert.deepEqual(ok(await call('admin', 'saveMaterial', publish)), created)
  rejected(await call('admin', 'saveMaterial', { ...publish, clientRequestId: 'another' }), 'CONFLICT')
  assert.equal(db.collections.get('materials').size, 1)
  assert.equal(db.collections.get('materialAudit').size, 1)
})

for (const kind of ['service', 'nearby']) {
  test(`${kind} proposals are private until a verified new entry of the same kind is published`, async () => {
    const { call, db, setModeration } = await fixture()
    const item = ok(await call('author', 'submitMaterialProposal', { ...input, kind }))
    const publish = location(item)
    const badge = async () => ok(await call('admin', 'getMaterialProposalReviewBadge'))
    assert.deepEqual(await badge(), { hasPending: true })
    assert.deepEqual(ok(await call('visitor', 'listMaterials', { kind })).items, [])
    assert.deepEqual(ok(await call('other', 'listMaterialProposals', { scope: 'mine' })).items, [])

    rejected(await call('author', 'saveMaterial', publish), 'FORBIDDEN')
    rejected(await call('admin', 'saveMaterial', { ...publish, materialId: 'existing-entry', expectedRevision: 1 }), 'INVALID_INPUT')
    rejected(await call('admin', 'saveMaterial', location(item, kind === 'service' ? 'nearby' : 'service')), 'CONFLICT')
    rejected(await call('admin', 'saveDatedMaterial', { ...publish, effectiveFrom: '2026-12-07' }), 'INVALID_INPUT')
    if (kind === 'service') {
      rejected(await call('admin', 'saveMaterial', { ...publish, initialKey: 'reserved' }), 'INVALID_INPUT')
      rejected(await call('admin', 'saveMaterial', { ...publish, content: { ...publish.content, dataStatus: 'collected', collectedAt: '2026-12-06' } }), 'INVALID_INPUT')
    }
    setModeration('risky')
    rejected(await call('admin', 'saveMaterial', publish), 'CONTENT_REJECTED')
    assert.deepEqual(await badge(), { hasPending: true })
    assert.deepEqual(ok(await call('author', 'listMaterialProposals', { scope: 'mine' })).items, [item])
    assert.equal(db.collections.get('materials')?.size || 0, 0)

    setModeration('pass')
    const created = ok(await call('admin', 'saveMaterial', publish))
    const receipt = ok(await call('author', 'listMaterialProposals', { scope: 'mine' })).items[0]
    assert.deepEqual([receipt.kind, receipt.status, receipt.materialId, receipt.revision], [kind, 'published', created.id, 2])
    const listed = ok(await call('visitor', 'listMaterials', { kind, materialSchema: 2 }))
    assert.deepEqual(listed.items, [created])
    assert.ok(!JSON.stringify(listed).includes(input.note))
    assert.deepEqual(await badge(), { hasPending: false })
    assert.deepEqual(ok(await call('admin', 'saveMaterial', publish)), created)
    assert.equal(db.collections.get('materialAudit').size, 1)
  })
}

test('quick affair approval uses the existing public source and confirms one publication across Shanghai midnight', async () => {
  const { call, db, tick } = await fixture()
  const title = 'Hackbridge × neXus AI Hackathon 2027'
  const sourceUrl = 'https://nexushk.tech/university'
  const item = ok(await call('author', 'submitMaterialProposal', { ...input, title, sourceUrl }))
  const approval = { ...reference(item), confirmedSource: true, clientRequestId: 'review-verified-source' }
  rejected(await call('author', 'publishAffairProposal', approval), 'FORBIDDEN')
  rejected(await call('admin', 'publishAffairProposal', { ...approval, confirmedSource: false }), 'INVALID_INPUT')
  rejected(await call('admin', 'publishAffairProposal', { ...approval, expectedProposalRevision: 2 }), 'CONFLICT')
  assert.deepEqual(ok(await call('admin', 'getMaterialProposalReviewBadge')), { hasPending: true })
  const publish = ok(await call('admin', 'publishAffairProposal', {
    ...approval,
    sourceUrl: 'https://spoofed.invalid/private',
    verifiedAt: '2035-01-01',
  }))
  assert.equal(publish.content.title, title)
  assert.equal(publish.content.sourceUrl, sourceUrl)
  assert.equal(publish.content.source, 'nexushk.tech')
  assert.equal(publish.content.category, 'competition')
  assert.equal(publish.content.verifiedAt, '2026-12-06')
  assert.equal(publish.content.startAt, undefined)
  assert.equal(publish.content.deadline, undefined)
  assert.ok(!JSON.stringify(publish).includes(input.note))
  const receipt = ok(await call('author', 'listMaterialProposals', { scope: 'mine' })).items[0]
  assert.deepEqual([receipt.status, receipt.materialId, receipt.revision], ['published', publish.id, 2])
  assert.deepEqual(ok(await call('admin', 'getMaterialProposalReviewBadge')), { hasPending: false })
  tick(2 * 60 * 1000)
  assert.deepEqual(ok(await call('admin', 'publishAffairProposal', approval)), publish)
  rejected(await call('admin', 'publishAffairProposal', { ...approval, summary: '再次修改' }), 'CONFLICT')
  const listed = ok(await call('visitor', 'listMaterials', { kind: 'affair', materialSchema: 2 }))
  assert.deepEqual(listed.items, [publish])
  assert.equal(db.collections.get('materials').size, 1)
  assert.equal(db.collections.get('materialAudit').size, 1)
})

test('quick affair approval checks explicit public edits and races against withdrawal without publishing twice', async () => {
  const { call, db, setModeration } = await fixture()
  const courseItem = ok(await call('author', 'submitMaterialProposal', { ...input, kind: 'course-resource', clientRequestId: 'course-review' }))
  const item = ok(await call('author', 'submitMaterialProposal', { ...input, title: '办事通知' }))
  const approval = {
    ...reference(item),
    title: '经核实的公开通知',
    summary: '核对后允许公开的摘要。',
    category: 'procedure',
    confirmedSource: true,
    clientRequestId: 'publish-wins-once',
  }
  rejected(await call('admin', 'publishAffairProposal', { ...approval, ...reference(courseItem) }), 'CONFLICT')
  rejected(await call('admin', 'publishAffairProposal', { ...approval, summary: '字'.repeat(601) }), 'INVALID_INPUT')
  setModeration('risky')
  rejected(await call('admin', 'publishAffairProposal', approval), 'CONTENT_REJECTED')
  setModeration('pass')
  const [first, second] = await Promise.all([
    call('admin', 'publishAffairProposal', approval),
    call('author', 'withdrawMaterialProposal', { proposalId: item.id, expectedRevision: 1, clientRequestId: 'withdraw-once' }),
  ])
  assert.equal(Number(first.ok) + Number(second.ok), 1)
  if (first.ok) {
    assert.equal(first.data.content.title, approval.title)
    assert.equal(first.data.content.summary, approval.summary)
    assert.equal(first.data.content.category, approval.category)
    rejected(second, 'CONFLICT')
  }
  else {
    rejected(first, 'CONFLICT')
  }
  assert.equal(db.collections.get('materials')?.size || 0, first.ok ? 1 : 0)
})

test('course publish and author withdrawal cannot both win and the public link is canonical', async () => {
  const { call, db } = await fixture()
  const item = ok(await call('author', 'submitMaterialProposal', { ...input, kind: 'course-resource' }))
  const publish = course(item)
  const mutation = { proposalId: item.id, expectedRevision: item.revision, clientRequestId: 'withdraw-course' }
  const [approval, withdrawal] = await Promise.all([call('admin', 'saveCourseResource', publish), call('author', 'withdrawMaterialProposal', mutation)])
  assert.equal(Number(approval.ok) + Number(withdrawal.ok), 1)
  const state = ok(await call('author', 'listMaterialProposals', { scope: 'mine' })).items[0]
  const catalog = ok(await call('visitor', 'getCourseResourceCatalog', { schemaVersion: 1 }))
  if (approval.ok) {
    assert.equal(state.status, 'published')
    assert.equal(state.groupId, approval.data.groupId)
    assert.equal(state.resourceId, approval.data.resourceId)
    assert.ok(catalog.groups.find(group => group.id === state.groupId).resources.some(item => item.id === state.resourceId))
    rejected(withdrawal, 'CONFLICT')
  }
  else {
    assert.equal(state.status, 'withdrawn')
    assert.equal(state.resourceId, undefined)
    assert.equal(catalog.groups.find(group => group.id === publish.groupId), undefined)
    rejected(approval, 'CONFLICT')
  }

  const next = ok(await call('author', 'submitMaterialProposal', { ...input, kind: 'course-resource', clientRequestId: 'ready-next' }))
  const fields = { ...course(next), groupId: 'example-clean-link', group: { canonicalName: '另一个编程实践示例' }, clientRequestId: 'verified-final', expectedCatalogRevision: catalog.catalogRevision }
  const result = ok(await call('admin', 'saveCourseResource', fields))
  const match = ok(await call('author', 'listMaterialProposals', { scope: 'mine' })).items.find(item => item.id === next.id)
  assert.deepEqual([match.status, match.groupId, match.resourceId], ['published', result.groupId, result.resourceId])
  assert.deepEqual(ok(await call('admin', 'saveCourseResource', fields)), result)
  assert.equal(db.collections.get('materialAudit').size, approval.ok ? 2 : 1)
})

test('reviews drop a deleting author immediately and cleanup erases drafts and private receipts', async () => {
  const { call, db } = await fixture()
  const item = ok(await call('author', 'submitMaterialProposal', input))
  const second = ok(await call('author', 'submitMaterialProposal', { ...input, clientRequestId: 'second' }))
  ok(await call('admin', 'returnMaterialProposal', { proposalId: second.id, expectedRevision: 1, clientRequestId: 'returned-privacy', reason: '请另附证明' }))
  const paused = createApi(db)
  let deletion = ok(await paused({ action: 'startOwnDataDeletion', input: { confirm: true } }, 'author'))
  assert.deepEqual(ok(await call('admin', 'listMaterialProposals', { scope: 'pending' })).items, [])
  rejected(await call('admin', 'saveMaterial', affair(item)), 'CONFLICT')
  rejected(await call('author', 'listMaterialProposals', { scope: 'mine' }), 'ACCOUNT_DELETING')
  for (let i = 0; i < 60 && deletion.hasMore; i++)
    deletion = ok(await paused({ action: 'processOwnDataDeletion' }, 'author'))
  assert.equal(deletion.status, 'absent')
  assert.equal(db.collections.get('materialProposals').size, 0)
  assert.ok(![...db.collections.get('requests').values()].some(row => row.proposalId === second.id))
})

test('the review badge is a private read and clears after the final proposal is handled', async () => {
  const off = await fixture(false)
  rejected(await off.call('admin', 'getMaterialProposalReviewBadge'), 'FORBIDDEN')
  const { call, db } = await fixture()
  const badge = () => call('admin', 'getMaterialProposalReviewBadge')
  rejected(await call('visitor', 'getMaterialProposalReviewBadge'), 'ACCOUNT_REQUIRED')
  rejected(await call('author', 'getMaterialProposalReviewBadge'), 'FORBIDDEN')
  assert.deepEqual(ok(await badge()), { hasPending: false })

  const first = ok(await call('author', 'submitMaterialProposal', input))
  const second = ok(await call('other', 'submitMaterialProposal', input))
  const beforeBadge = structuredClone(db.collections)
  assert.deepEqual(ok(await badge()), { hasPending: true })
  assert.deepEqual(db.collections, beforeBadge)
  rejected(await call('other', 'getMaterialProposalReviewBadge', { role: 'admin' }), 'FORBIDDEN')

  ok(await call('admin', 'returnMaterialProposal', { proposalId: second.id, expectedRevision: second.revision, clientRequestId: 'return-badge', reason: '请补充公开来源' }))
  assert.deepEqual(ok(await badge()), { hasPending: true })
  ok(await call('admin', 'saveMaterial', affair(first)))
  assert.deepEqual(ok(await badge()), { hasPending: false })
})

test('review queue batches unique submitters, preserves page order and rechecks reviewer access', async () => {
  const { call, db, actors } = await fixture()
  const first = ok(await call('author', 'submitMaterialProposal', input))
  ok(await call('other', 'submitMaterialProposal', input))
  const last = ok(await call('author', 'submitMaterialProposal', { ...input, clientRequestId: 'second-recommendation' }))
  await db.set('users', actors.other._id, { ...actors.other, publicUserId: 'reopened-with-new-id' })
  const lookups = []
  const getMany = db.getMany
  db.getMany = async (name, ids) => {
    lookups.push([name, ids])
    return getMany(name, ids)
  }
  const pending = () => call('admin', 'listMaterialProposals', { scope: 'pending' })
  assert.deepEqual(ok(await pending()).items, [last, first])
  assert.deepEqual(lookups, [['users', [actors.author._id, actors.other._id]]])
  db.getMany = async (...args) => {
    const users = await getMany(...args)
    await db.set('users', actors.admin._id, { ...actors.admin, role: 'user' })
    return users
  }
  rejected(await pending(), 'FORBIDDEN')
})

test('the review badge skips stale authors across batches and rechecks the reviewer after the reads', async () => {
  const { call, db, actors } = await fixture()
  ok(await call('author', 'submitMaterialProposal', input))
  const row = [...db.collections.get('materialProposals').values()][0]
  await db.set('users', actors.other._id, { ...actors.other, deletion: { step: 'requested' } })
  for (let index = 0; index < 22; index++) {
    const absent = index !== 0
    await db.set('materialProposals', `stale-${index}`, {
      ...row,
      submitterAccountKey: absent ? `missing-${index}` : actors.other._id,
      submitterUserId: absent ? `retired-${index}` : actors.other.publicUserId,
      createdAt: row.createdAt + index + 1,
    })
  }
  assert.deepEqual(ok(await call('admin', 'getMaterialProposalReviewBadge')), { hasPending: true })
  await db.set('users', actors.author._id, { ...actors.author, publicUserId: 'reopened-with-new-id' })
  assert.deepEqual(ok(await call('admin', 'getMaterialProposalReviewBadge')), { hasPending: false })

  const getMany = db.getMany
  db.getMany = async (...args) => {
    const users = await getMany(...args)
    await db.set('users', actors.admin._id, { ...actors.admin, role: 'user' })
    return users
  }
  rejected(await call('admin', 'getMaterialProposalReviewBadge'), 'FORBIDDEN')
})

test('existing accounts can finish deletion when the never-enabled collection was not provisioned', async () => {
  const { call, db } = await fixture(false)
  const scan = db.scan
  let scanned = false
  db.scan = (name, options) => {
    if (name === 'materialProposals') {
      scanned = true
      throw Object.assign(new Error('Collection not provisioned'), { code: 'DATABASE_COLLECTION_NOT_EXIST' })
    }
    return scan(name, options)
  }
  let deletion = ok(await call('author', 'startOwnDataDeletion', { confirm: true }))
  for (let i = 0; i < 60 && deletion.hasMore; i++)
    deletion = ok(await call('author', 'processOwnDataDeletion'))
  assert.equal(deletion.status, 'absent')
  assert.equal(scanned, true)
})

test('daily submit cap uses the Beijing date and an idempotent replay does not consume it', async () => {
  const { call, tick } = await fixture()
  const submissions = []
  for (let i = 0; i < 5; i++)
    submissions.push(ok(await call('author', 'submitMaterialProposal', { ...input, clientRequestId: `submit-${i}` })))
  assert.deepEqual(ok(await call('author', 'submitMaterialProposal', { ...input, clientRequestId: 'submit-0' })), submissions[0])
  rejected(await call('author', 'submitMaterialProposal', { ...input, clientRequestId: 'sixth' }), 'RATE_LIMITED')
  tick(2 * 60 * 1000)
  assert.equal(ok(await call('author', 'submitMaterialProposal', { ...input, clientRequestId: 'sixth' })).status, 'pending')
})
