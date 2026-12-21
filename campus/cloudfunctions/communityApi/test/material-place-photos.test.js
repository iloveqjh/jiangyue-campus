const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const test = require('node:test')
const jpeg = require('jpeg-js')
const { createApi } = require('../lib/api')
const { activateUser } = require('../lib/auth')
const { memoryDb } = require('../test-support/memory-db')

const collection = 'materialPlacePhotos'
const jpegPrefix = 'data:image/jpeg;base64,'
const uri = bytes => jpegPrefix + bytes.toString('base64')
const solid = (color, width = 12) => jpeg.encode({ data: Buffer.alloc(4 * width * 12, color), width, height: 12 }, 75).data
const photos = [uri(solid(65)), uri(solid(145)), uri(solid(225))]
const ninePhotos = Array.from({ length: 9 }, (_, index) => uri(solid(16 + index * 26)))
const placeInput = {
  kind: 'nearby',
  title: '春和简餐',
  placeDetails: { location: '南门示例街', description: '同学常去的简餐店' },
  clientRequestId: 'place-photo-submission',
}

async function fixture(enabled = true) {
  const db = memoryDb()
  let time = Date.parse('2026-12-09T08:00:00Z')
  const owner = await activateUser(db, 'writer', time)
  const admin = await activateUser(db, 'admin', time)
  await activateUser(db, 'other', time)
  await db.set('users', admin._id, { ...admin, role: 'admin' })
  const moderation = { check: async () => 'pass' }
  const api = createApi(db, { now: () => time++, moderation, materialProposalsEnabled: true, materialPlacePhotosEnabled: enabled })
  return {
    db,
    owner,
    admin,
    timezoneNow(hours) { time += hours * 3600000 },
    call(actor, action, input = {}) { return api({ action, input }, actor) },
  }
}

function ok(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}

function failed(result, code) {
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.error.code, code, JSON.stringify(result))
}

function publishInput(proposal, publishPlacePhotos) {
  return {
    proposalId: proposal.id,
    expectedProposalRevision: proposal.revision,
    publishPlacePhotos,
    kind: proposal.kind,
    materialSchema: 2,
    clientRequestId: 'place-photo-publication',
    content: {
      name: '管理员核实的店',
      category: proposal.kind === 'service' ? 'study' : 'food',
      source: '线下核实',
      summary: '可以发布的公开介绍',
      location: '南门示例街',
      verifiedAt: '2026-12-09',
      ...(proposal.kind === 'nearby' && { locationVerified: true, evidence: 'maintainer-visit' }),
    },
  }
}

test('disabled photo operations leave text-only proposals usable; image shape and size are bounded', async () => {
  const disabled = await fixture(false)
  failed(await disabled.call('writer', 'submitMaterialProposal', { ...placeInput, placePhotos: photos }), 'FORBIDDEN')
  const legacy = ok(await disabled.call('writer', 'submitMaterialProposal', placeInput))
  assert.equal(legacy.placePhotoCount, undefined)
  failed(await disabled.call('writer', 'getMaterialPlacePhotos', { proposalId: legacy.id }), 'FORBIDDEN')
  assert.equal(disabled.db.collections.has(collection), false)

  const { db, call } = await fixture()
  for (const placePhotos of [photos[0], [null], [uri(Buffer.alloc(72 * 1024 + 1))], [uri(solid(10, 1201))], [uri(Buffer.alloc(100))], [`data:image/png;base64,${photos[0].slice(jpegPrefix.length)}`], [`${photos[0]} `]]) {
    failed(await call('writer', 'submitMaterialProposal', { ...placeInput, placePhotos }), 'INVALID_INPUT')
  }
  const ten = await call('writer', 'submitMaterialProposal', { ...placeInput, placePhotos: [...ninePhotos, photos[0]] })
  failed(ten, 'INVALID_INPUT')
  assert.match(ten.error.message, /最多 9 张/)
  const invalidNinth = await call('writer', 'submitMaterialProposal', { ...placeInput, placePhotos: [...ninePhotos.slice(0, 8), uri(Buffer.alloc(100))] })
  failed(invalidNinth, 'INVALID_INPUT')
  assert.match(invalidNinth.error.message, /第 9 张照片/)
  failed(await call('writer', 'submitMaterialProposal', { ...placeInput, kind: 'affair', placeDetails: undefined, sourceUrl: 'https://example.org/activity', placePhotos: photos }), 'INVALID_INPUT')
  assert.equal(db.collections.has(collection), false)
})

test('photo bytes are private before approval, sanitized, ordered and covered by idempotency', async () => {
  const { db, call } = await fixture()
  const original = Buffer.from(photos[0].slice(jpegPrefix.length), 'base64')
  const metadata = Buffer.from([0xFF, 0xFE, 0, 8, ...Buffer.from('secret')])
  const tagged = uri(Buffer.concat([original.subarray(0, 2), metadata, original.subarray(2)]))
  const item = ok(await call('writer', 'submitMaterialProposal', { ...placeInput, placePhotos: [tagged, ...photos.slice(1)] }))
  assert.equal(item.placePhotoCount, 3)
  const selector = { proposalId: item.id }
  assert.deepEqual(ok(await call('writer', 'getMaterialPlacePhotos', selector)), { photos })
  assert.deepEqual(ok(await call('admin', 'getMaterialPlacePhotos', selector)), { photos })
  failed(await call('other', 'getMaterialPlacePhotos', selector), 'NOT_FOUND')
  failed(await call('guest', 'getMaterialPlacePhotos', selector), 'ACCOUNT_REQUIRED')
  failed(await call('', 'getMaterialPlacePhotos', selector), 'UNAUTHORIZED')
  failed(await call('admin', 'getMaterialPlacePhotos', { ...selector, materialId: item.id }), 'INVALID_INPUT')
  failed(await call('admin', 'getMaterialPlacePhotos', {}), 'INVALID_INPUT')
  assert.deepEqual(ok(await call('writer', 'submitMaterialProposal', { ...placeInput, placePhotos: photos })), item)
  failed(await call('writer', 'submitMaterialProposal', { ...placeInput, placePhotos: [...photos].reverse() }), 'CONFLICT')
  assert.equal(db.collections.get(collection).size, 1)

  for (const [actor, scope] of [['writer', 'mine'], ['admin', 'pending']]) {
    const list = ok(await call(actor, 'listMaterialProposals', { scope }))
    assert.equal(list.items[0].placePhotoCount, 3)
    assert.equal(list.items[0].placePhotos, undefined)
  }
  for (const name of ['materialProposals', 'requests'])
    assert.doesNotMatch(JSON.stringify([...db.collections.get(name).values()]), /data:image|placePhotoDigests|secret/)
})

for (const kind of ['nearby', 'service']) {
  test(`${kind} approval gates photos and allows public reads only through the visible material`, async () => {
    const { db, call, timezoneNow } = await fixture()
    const proposal = ok(await call('writer', 'submitMaterialProposal', { ...placeInput, kind, placePhotos: ninePhotos }))
    assert.equal(proposal.placePhotoCount, 9)
    failed(await call('admin', 'saveMaterial', publishInput(proposal)), 'INVALID_INPUT')
    failed(await call('admin', 'saveMaterial', publishInput(proposal, 'true')), 'INVALID_INPUT')
    failed(await call('other', 'saveMaterial', publishInput(proposal, true)), 'FORBIDDEN')
    assert.ok(await db.get(collection, `draft_${proposal.id}`))
    assert.equal(db.collections.get('materials')?.size || 0, 0)

    const input = publishInput(proposal, true)
    const material = ok(await call('admin', 'saveMaterial', input))
    assert.equal(material.placePhotoCount, 9)
    assert.equal(await db.get(collection, `draft_${proposal.id}`), undefined)
    const publicKey = `published_${material.id}`
    const row = await db.get(collection, publicKey)
    assert.equal(row.materialRevision, material.revision)
    assert.equal(row.proposalId, proposal.id)
    const selector = { materialId: material.id }
    assert.deepEqual(ok(await call('admin', 'saveMaterial', input)), material)
    failed(await call('admin', 'saveMaterial', { ...input, publishPlacePhotos: false }), 'CONFLICT')
    failed(await call('writer', 'getMaterialPlacePhotos', { proposalId: proposal.id }), 'NOT_FOUND')
    assert.deepEqual(ok(await call('visitor', 'getMaterialPlacePhotos', selector)), { photos: ninePhotos })
    const listed = ok(await call('visitor', 'listMaterials', { kind }))
    assert.equal(listed.items[0].placePhotoCount, 9)
    assert.doesNotMatch(JSON.stringify(listed), /data:image|placePhotoRevision/)

    const update = {
      kind,
      content: { ...input.content, summary: '同一条资料新增的公开内容' },
      materialSchema: 2,
      materialId: material.id,
      expectedRevision: material.revision,
      clientRequestId: 'edit-photo-publication',
      effectiveFrom: '2026-12-10',
    }
    const edited = ok(await call('admin', 'saveDatedMaterial', update))
    assert.equal(ok(await call('visitor', 'getMaterial', selector)).material.revision, material.revision)
    assert.deepEqual(ok(await call('visitor', 'getMaterialPlacePhotos', selector)), { photos: ninePhotos })
    timezoneNow(24)
    assert.equal(ok(await call('visitor', 'getMaterial', selector)).material.revision, edited.revision)
    assert.deepEqual(ok(await call('visitor', 'getMaterialPlacePhotos', selector)), { photos: ninePhotos })
    const unpublished = ok(await call('admin', 'withdrawMaterial', { ...selector, expectedRevision: edited.revision, clientRequestId: 'withdraw-photo-material' }))
    assert.equal(unpublished.placePhotoCount, undefined)
    failed(await call('visitor', 'getMaterialPlacePhotos', selector), 'NOT_FOUND')
    assert.equal(await db.get(collection, publicKey), undefined)
  })
}

test('explicit text-only approval, return, withdrawal and erasure release photo records', async () => {
  const { db, call } = await fixture()
  const submit = async suffix => ok(await call('writer', 'submitMaterialProposal', { ...placeInput, clientRequestId: `place-photo-${suffix}`, placePhotos: photos }))
  const textOnly = await submit('text-only')
  const published = ok(await call('admin', 'saveMaterial', publishInput(textOnly, false)))
  assert.equal(published.placePhotoCount, undefined)
  assert.deepEqual(ok(await call('visitor', 'getMaterialPlacePhotos', { materialId: published.id })), { photos: [] })

  const returned = await submit('return')
  const withdrawn = await submit('withdraw')
  const transition = proposal => ({ proposalId: proposal.id, expectedRevision: proposal.revision, clientRequestId: proposal.id })
  assert.equal(ok(await call('admin', 'returnMaterialProposal', { ...transition(returned), reason: '位置需要重新核实' })).placePhotoCount, undefined)
  assert.equal(ok(await call('writer', 'withdrawMaterialProposal', transition(withdrawn))).placePhotoCount, undefined)
  for (const proposal of [textOnly, returned, withdrawn]) {
    assert.equal(await db.get(collection, `draft_${proposal.id}`), undefined)
    failed(await call('admin', 'getMaterialPlacePhotos', { proposalId: proposal.id }), 'NOT_FOUND')
  }

  const awaitingErasure = await submit('private-erasure')
  const erasure = await submit('public-erasure')
  const publicInput = { ...publishInput(erasure, true), clientRequestId: 'publish-photo-erasure' }
  const material = ok(await call('admin', 'saveMaterial', publicInput))
  let state = ok(await call('writer', 'startOwnDataDeletion', { confirm: true }))
  failed(await call('admin', 'getMaterialPlacePhotos', { proposalId: awaitingErasure.id }), 'NOT_FOUND')
  assert.deepEqual(ok(await call('visitor', 'getMaterialPlacePhotos', { materialId: material.id })), { photos: [] })
  for (let attempt = 0; attempt < 40 && state.hasMore; attempt++)
    state = ok(await call('writer', 'processOwnDataDeletion'))
  assert.equal(state.status, 'absent')
  assert.equal(db.collections.get(collection).size, 0)
  assert.equal(ok(await call('visitor', 'getMaterial', { materialId: material.id })).material.placePhotoCount, undefined)
})

test('a failed publication rolls back both photo keys; a withdrawal racing a read returns no bytes', async () => {
  const { db, call } = await fixture()
  const proposal = ok(await call('writer', 'submitMaterialProposal', { ...placeInput, placePhotos: photos }))
  const input = publishInput(proposal, true)
  const write = db.set.bind(db)
  db.set = async (table, ...rest) => {
    if (table === 'materialAudit')
      throw new Error('simulated write failure')
    return write(table, ...rest)
  }
  failed(await call('admin', 'saveMaterial', input), 'INTERNAL_ERROR')
  assert.ok(await db.get(collection, `draft_${proposal.id}`))
  assert.equal(db.collections.get(collection).size, 1)
  db.set = write
  const material = ok(await call('admin', 'saveMaterial', input))
  const selector = { materialId: material.id }
  const read = db.get.bind(db)
  db.get = async (table, key) => {
    const result = await read(table, key)
    if (table === collection && key === `published_${material.id}`) {
      db.get = read
      ok(await call('admin', 'withdrawMaterial', { ...selector, expectedRevision: material.revision, clientRequestId: 'race-photo-withdrawal' }))
    }
    return result
  }
  failed(await call('visitor', 'getMaterialPlacePhotos', selector), 'NOT_FOUND')
  assert.equal(db.collections.get(collection).size, 0)
})
