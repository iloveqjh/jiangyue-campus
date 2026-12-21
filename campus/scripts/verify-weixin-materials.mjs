import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createRequire } from 'node:module'

const backend = createRequire(new URL('../cloudfunctions/communityApi/package.json', import.meta.url))

// Keep JSON serialization on both sides. No actual WeChat identity, storage or moderation service is used.
export async function verifyMaterialJourney(transport, environment) {
  const { createApi } = backend('./lib/api')
  const { activateUser } = backend('./lib/auth')
  const { memoryDb } = backend('./test-support/memory-db')
  const jpeg = backend('jpeg-js')
  const db = memoryDb()
  let time = Date.parse('2026-12-20T12:00:00+08:00')
  const api = createApi(db, {
    now: () => time++,
    moderation: { check: async () => 'pass' },
    materialProposalsEnabled: true,
    materialPlacePhotosEnabled: true,
    materialDiscussionsEnabled: true,
    materialDiscussionReviewsEnabled: true,
  })
  const photos = Array.from({ length: 9 }, (_, i) => {
    const pixels = { data: Buffer.alloc(4 * 20 * 20, 17 + i * 24), width: 20, height: 20 }
    return `data:image/jpeg;base64,${jpeg.encode(pixels, 80).data.toString('base64')}`
  })
  let calls = 0
  let initializations = 0
  async function actor(name) {
    if (name !== 'visitor') {
      const user = await activateUser(db, name, time++)
      if (name === 'reviewer')
        await db.set('users', user._id, { ...user, role: 'admin' })
    }
    const send = transport({
      init(options) {
        assert.equal(options.env, environment)
        initializations++
      },
      async callFunction(options) {
        assert.equal(options.name, 'communityApi')
        const result = await api(JSON.parse(JSON.stringify(options.data)), name)
        return { result: JSON.parse(JSON.stringify(result)) }
      },
    })
    return async (action, input = {}, expected = 'OK') => {
      const reply = await send(action, input)
      calls++
      assert.equal(reply.ok ? 'OK' : reply.error.code, expected, `${name} / ${action}`)
      return reply.data
    }
  }
  const owner = await actor('owner')
  const staff = await actor('reviewer')
  const other = await actor('other')
  const guest = await actor('visitor')
  const badge = async () => (await staff('getMaterialProposalReviewBadge')).hasPending

  for (const kind of ['service', 'nearby']) {
    time += 1800000
    const submission = {
      kind,
      title: kind === 'service' ? '演示工具角' : '演示简餐店',
      clientRequestId: `submit-${kind}`,
      placeDetails: { location: '示例楼', description: '合成地点说明' },
      placePhotos: photos,
    }
    assert.equal(await badge(), false)
    const draft = await owner('submitMaterialProposal', submission)
    assert.equal(draft.placePhotoCount, 9)
    assert.equal((await owner('submitMaterialProposal', submission)).id, draft.id)
    assert.equal(await badge(), true)
    assert.equal((await other('listMaterialProposals', { scope: 'mine' })).items.length, 0)
    assert.equal((await staff('listMaterialProposals', { scope: 'pending' })).items.length, 1)
    const pending = { proposalId: draft.id }
    for (const user of [owner, staff])
      assert.deepEqual((await user('getMaterialPlacePhotos', pending)).photos, photos)
    await other('getMaterialPlacePhotos', pending, 'NOT_FOUND')
    await guest('getMaterialPlacePhotos', pending, 'ACCOUNT_REQUIRED')

    const review = {
      ...pending,
      expectedProposalRevision: draft.revision,
      kind,
      materialSchema: 2,
      clientRequestId: `publish-${kind}`,
      content: {
        name: submission.title,
        category: kind === 'service' ? 'study' : 'food',
        source: '合成记录',
        summary: '合成公开说明',
        location: submission.placeDetails.location,
        verifiedAt: '2026-12-20',
        ...(kind === 'nearby' && { locationVerified: true, evidence: 'maintainer-visit' }),
      },
    }
    await staff('saveMaterial', review, 'INVALID_INPUT')
    const approval = { ...review, publishPlacePhotos: true }
    await other('saveMaterial', approval, 'FORBIDDEN')
    const row = await staff('saveMaterial', approval)
    assert.equal(row.placePhotoCount, 9)
    assert.equal((await staff('saveMaterial', approval)).id, row.id)
    assert.equal(await badge(), false)
    const material = { materialId: row.id }
    for (const user of [other, guest])
      assert.deepEqual((await user('getMaterialPlacePhotos', material)).photos, photos)
    assert.equal((await other('getMaterial', material)).material.revision, row.revision)

    const rating = { ...material, clientRequestId: `comment-${kind}`, content: '合成评价', rating: 5, photos: photos.toReversed() }
    const comment = await other('createMaterialDiscussion', rating)
    assert.equal((await other('createMaterialDiscussion', rating)).id, comment.id)
    const item = { ...material, discussionId: comment.id }
    assert.deepEqual((await guest('getMaterialDiscussionPhotos', { ...item, preview: true })).photos, rating.photos.slice(0, 2))
    assert.deepEqual((await owner('getMaterialDiscussionPhotos', item)).photos, rating.photos)
    await owner('removeMaterialDiscussion', item, 'FORBIDDEN')
    assert.equal((await other('removeMaterialDiscussion', item)).removed, true)
    await guest('getMaterialDiscussionPhotos', item, 'NOT_FOUND')
    await staff('withdrawMaterial', { ...material, expectedRevision: row.revision, clientRequestId: `hide-${kind}` })
    await other('getMaterialPlacePhotos', material, 'NOT_FOUND')

    for (const op of ['return', 'withdraw']) {
      time += 1800000
      const next = { ...submission, title: `${op}-${submission.title}`, clientRequestId: `${op}-draft-${kind}` }
      // One writer, five new submissions. Replayed requests must not consume the daily allowance.
      if (kind === 'nearby' && op === 'withdraw') {
        await owner('submitMaterialProposal', next, 'RATE_LIMITED')
        assert.equal(await badge(), false)
        time += 86400000
      }
      const proposal = await owner('submitMaterialProposal', next)
      const command = { proposalId: proposal.id, expectedRevision: proposal.revision, clientRequestId: `${op}-hide-${kind}` }
      if (op === 'return')
        await staff('returnMaterialProposal', { ...command, reason: '请核实演示位置' })
      else
        await owner('withdrawMaterialProposal', command)
      for (const user of [owner, other, staff])
        await user('getMaterialPlacePhotos', { proposalId: proposal.id }, 'NOT_FOUND')
      assert.equal(await badge(), false)
    }
  }
  assert.equal(initializations, 4)
  return calls
}
