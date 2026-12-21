import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createProductFeedbackRepository, createCloudProductFeedback, createProductFeedbackMediaPorts } = await import('../src/pages/feedback/repository.ts')
const { eraseLocalProductFeedback } = await import('../src/repositories/product-feedback-local.ts')
const { createLocalNotifications, MESSAGES_STORAGE_KEY } = await import('../src/repositories/community/local-notifications.ts')
const { createMediaAbortController } = await import('../src/services/media/cancellation.ts')
const { getProductFeedbackDemoActor, setProductFeedbackDemoActor } = await import('../src/repositories/product-feedback-session.ts')

const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZhcAAAAASUVORK5CYII='
const submission = { category: 'bug', content: '合成故障甲', contact: '仅甲的联系方式', sourcePage: 'pages/profile', appVersion: '2.0.0', mediaAssetIds: [], clientRequestId: 'submit-1' }
function storage(t) {
  const data = new Map()
  const prior = globalThis.uni
  t.after(() => {
    globalThis.uni = prior
  })
  globalThis.uni = {
    getStorageSync: key => structuredClone(data.get(key)),
    setStorageSync: (key, value) => data.set(key, structuredClone(value)),
    removeStorageSync: key => data.delete(key),
    getStorageInfoSync: () => ({ keys: [...data.keys()] }),
  }
  return data
}

test('local drafts, student tickets, admin queue and attachment reads are scoped to the current identity', async (t) => {
  storage(t)
  let user = { id: 'me', role: 'user' }
  const repo = createProductFeedbackRepository(() => user)
  const notices = createLocalNotifications(() => user.id)
  const picture = repo.saveLocalImage(pixel)
  assert.equal(repo.readLocalImage(picture), pixel)
  const input = { ...submission, mediaAssetIds: [picture] }
  repo.saveDraft(input)
  user = { id: 'u1', role: 'user' }
  assert.equal(repo.readDraft(), undefined)
  assert.throws(() => repo.readLocalImage(picture))
  await assert.rejects(repo.submit(input), { code: 'FORBIDDEN' })
  const ticketB = await repo.submit({ ...submission, contact: '乙的方式', content: '乙的建议' })
  user = { id: 'me', role: 'user' }
  assert.deepEqual(repo.readDraft(), input)
  const ticket = await repo.submit(input)
  assert.equal((await repo.submit(input)).id, ticket.id)
  await assert.rejects(repo.submit({ ...input, content: '变更' }), { code: 'CONFLICT' })
  assert.deepEqual((await repo.listMine()).items.map(x => x.id), [ticket.id])
  assert.throws(() => repo.discardLocalImage(picture))
  await assert.rejects(repo.get(ticketB.id), { code: 'FORBIDDEN' })

  user = { id: 'u2', role: 'admin' }
  const queued = (await repo.listQueue()).items.find(x => x.id === ticket.id)
  assert.equal(queued.contactMasked, '***')
  assert.equal('content' in queued || 'contact' in queued || 'mediaAssetIds' in queued, false)
  await assert.rejects(repo.get(ticket.id), { code: 'FORBIDDEN' })
  assert.throws(() => repo.readLocalImage(picture, ticket.id))
  const assigned = await repo.assign({ feedbackId: ticket.id, expectedRevision: 1, clientRequestId: 'assign' })
  assert.equal(assigned.status, 'processing')
  assert.equal((await repo.get(ticket.id)).contact, submission.contact)
  assert.equal(repo.readLocalImage(picture, ticket.id), pixel)
  user = { id: 'u3', role: 'admin' }
  await assert.rejects(repo.assign({ feedbackId: ticket.id, expectedRevision: 2, clientRequestId: 'steal' }), { code: 'FORBIDDEN' })
  user = { id: 'u2', role: 'admin' }

  const reply = { feedbackId: ticket.id, status: 'replied', content: '甲的私密答复', expectedRevision: 2, clientRequestId: 'reply' }
  const write = uni.setStorageSync
  // A notification storage failure after the feedback commit must be recoverable.
  uni.setStorageSync = (key, value) => {
    if (key === MESSAGES_STORAGE_KEY)
      throw new Error('合成写入失败')
    write(key, value)
  }
  await assert.rejects(repo.update(reply))
  uni.setStorageSync = write
  const handled = await repo.update(reply)
  assert.equal(handled.entries.length, 1)
  assert.equal((await repo.update(reply)).revision, handled.revision)
  user = { id: 'u1', role: 'user' }
  assert.equal(notices.list().items.length, 0)
  assert.throws(() => repo.readLocalImage(picture, ticketB.id))
  user = { id: 'me', role: 'user' }
  const delivered = notices.list().items
  assert.deepEqual(delivered.map(x => x.feedbackId), [ticket.id])
  assert.equal(JSON.stringify(delivered).includes('甲的私密答复'), false)
  assert.equal((await repo.get(ticket.id)).entries[0].content, reply.content)
  const append = { feedbackId: ticket.id, content: '追加', expectedRevision: handled.revision, clientRequestId: 'append' }
  await assert.rejects(repo.append({ ...append, mediaAssetIds: [picture] }), { code: 'FORBIDDEN' })
  const extras = [repo.saveLocalImage(pixel), repo.saveLocalImage(pixel)]
  const continued = await repo.append({ ...append, mediaAssetIds: extras })
  assert.equal(continued.status, 'processing')
  await assert.rejects(repo.append({ ...append, expectedRevision: continued.revision, clientRequestId: 'four', mediaAssetIds: [repo.saveLocalImage(pixel)] }), { code: 'INVALID_INPUT' })
  user = { id: 'u2', role: 'admin' }
  const closed = await repo.update({ feedbackId: ticket.id, status: 'closed', expectedRevision: continued.revision, clientRequestId: 'close' })
  user = { id: 'me', role: 'user' }
  await assert.rejects(repo.append({ ...append, expectedRevision: closed.revision, clientRequestId: 'late' }), { code: 'CONFLICT' })
  eraseLocalProductFeedback('me')
  assert.equal(repo.readDraft(), undefined)
  assert.throws(() => repo.readLocalImage(picture))
  await assert.rejects(repo.get(ticket.id), { code: 'NOT_FOUND' })
  user = { id: 'u1', role: 'user' }
  assert.equal((await repo.get(ticketB.id)).content, '乙的建议')
})

test('private cloud adapters whitelist queue fields and reserve media with the feedback scope', async () => {
  const fake = { id: 'pf_mock', status: 'pending', category: 'other', updatedAt: 2, createdAt: 1, revision: 1, contactMasked: '***', assignedToMe: false, contact: '私密合成字段' }
  const calls = []
  const transport = async (action, input) => {
    calls.push([action, input])
    return { ok: true, data: { items: [fake], hasMore: false } }
  }
  const repo = createCloudProductFeedback(transport)
  assert.equal('contact' in (await repo.listQueue('pending')).items[0], false)
  await repo.listMine()
  assert.deepEqual(calls.map(c => c[0]), ['listProductFeedbackQueue', 'listMyProductFeedback'])
  const { upload } = createProductFeedbackMediaPorts({}, undefined, transport)
  await upload.reserve({ requestId: 'img-1', bytes: 42, mime: 'image/png' }, createMediaAbortController().signal)
  assert.equal(calls.at(-1)[1].scope, 'product_feedback')
})

test('an ordinary local build cannot switch to a demo maintainer, and reopened accounts cannot inherit old drafts or files', async (t) => {
  const data = storage(t)
  const repo = createProductFeedbackRepository(() => ({ id: 'me', role: 'user' }))
  setProductFeedbackDemoActor('maintainer')
  assert.equal(getProductFeedbackDemoActor(), 'student-a')
  assert.equal(repo.actor().isMaintainer, false)
  const picture = repo.saveLocalImage(pixel)
  repo.saveDraft({ ...submission, expectedRevision: 2, mediaAssetIds: [picture] }, 'pf_prior')
  repo.clearDraft('pf_prior', 'outdated-request')
  assert.equal(repo.readDraft('pf_prior').expectedRevision, 2)
  data.set('nanyue:community:local-account:v1', { status: 'deleting', generation: 1 })
  assert.throws(() => repo.readDraft('pf_prior'), { code: 'ACCOUNT_REQUIRED' })
  data.set('nanyue:community:local-account:v1', { status: 'active', generation: 2 })
  assert.equal(repo.readDraft('pf_prior'), undefined)
  assert.throws(() => repo.readLocalImage(picture), { code: 'FORBIDDEN' })
  await assert.rejects(repo.listQueue(), { code: 'FORBIDDEN' })
  eraseLocalProductFeedback('me')
  assert.throws(() => repo.readLocalImage(picture), { code: 'NOT_FOUND' })
})
