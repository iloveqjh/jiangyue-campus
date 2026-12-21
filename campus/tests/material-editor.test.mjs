/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, ref } from 'vue'
import './helpers/app-loader.mjs'

const { useMaterialEditor } = await import('../src/pages/materials/material-editor.ts')
const { useEditorDrafts } = await import('../src/pages/materials/editor-drafts.ts')
const { useReviewPhotos } = await import('../src/pages/materials/review-photos.ts')

test('a stale editor may replay only the exact previously submitted version', (t) => {
  const busy = ref(false)
  const editor = useMaterialEditor(busy)
  const records = new Map()
  const previous = globalThis.uni
  t.after(() => {
    globalThis.uni = previous
  })
  globalThis.uni = {
    getStorageInfoSync: () => ({ keys: [...records.keys()] }),
    getStorageSync: key => records.get(key),
    setStorageSync: (key, value) => records.set(key, structuredClone(value)),
  }
  const drafts = useEditorDrafts(editor, {
    busy,
    canManage: ref(true),
    actionMessage: ref(''),
    entries: ref([{ id: 'service', revision: 3 }]),
    draftStorageKey: kind => kind,
    currentAdmin: () => () => true,
  })
  const request = {
    kind: 'service',
    applicableTo: '',
    content: {
      id: 'service',
      summary: '',
      source: '公告',
      verifiedAt: '',
      notes: '',
      location: '',
      name: '测试地点',
      category: 'living',
      dataStatus: 'collected',
      collectedAt: '2026-12-10',
      phone: '',
    },
    materialId: 'service',
    expectedRevision: 2,
  }
  const draft = {
    kind: 'service',
    category: 'living',
    id: 'draft',
    materialId: 'service',
    expectedRevision: 2,
    form: { title: '测试地点', source: '公告', collectedAt: '2026-12-10' },
    sections: [],
    publishRequest: { id: 'retry', input: JSON.stringify(request) },
  }
  drafts.restoreDraft(draft)
  const publish = () => drafts.preparePublication(editor.publicationInput(editor.publicationDates(), { draft: drafts.currentDraft.value }))
  assert.equal(publish().id, 'retry')
  editor.form.notes = '修改后'
  assert.throws(publish, /原条目已更新/)
  assert.equal(records.get('service').drafts[0].localRevision, 1)
})

test('place proposal prefill keeps long text, a text-only decision and a valid coordinate pair', () => {
  const editor = useMaterialEditor(ref(false))
  const description = '长'.repeat(601)
  const proposal = { kind: 'nearby', id: 'place', revision: 3, title: '测试地点', sourceUrl: 'https://example.invalid', placeDetails: { description, budget: '免费' } }
  editor.kind.value = proposal.kind
  editor.resetFields()
  editor.prefillProposal(proposal)
  Object.assign(editor.form, { verifiedAt: '2026-12-10', latitude: '21.6', reviewPilot: 'local-demo' })
  const input = () => editor.publicationInput(editor.publicationDates(), { proposal, hasPhotos: true, publishPhotos: false, workshop: false })
  assert.throws(input, /导航坐标/)
  editor.form.longitude = '110.1'
  const result = input()
  assert.equal(result.content.reviewPilot, undefined)
  assert.equal(result.content.sections[0].text, description)
  assert.equal(result.content.summary, '')
  assert.deepEqual(result.content.coordinates, { latitude: 21.6, longitude: 110.1, system: 'gcj02' })
  assert.equal(result.publishPlacePhotos, false)
  assert.equal(result.expectedProposalRevision, 3)
  assert.equal(editor.group.value.route, true)
})

test('new proposal revisions discard late photos and revoked previews drop the publish choice', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  let allowed = true
  const proposal = ref()
  const queue = []
  const photos = scope.run(() => useReviewPhotos(proposal, () => () => allowed, true, () => {
    const gate = Promise.withResolvers()
    queue.push(gate)
    return gate.promise
  }))
  proposal.value = { id: 'p', revision: 1, placePhotoCount: 1 }
  proposal.value = { id: 'p', revision: 2, placePhotoCount: 1 }
  queue[1].resolve(['new'])
  await queue[1].promise
  photos.publishPlacePhotos.value = true
  queue[0].resolve(['old'])
  await queue[0].promise
  assert.deepEqual(photos.reviewPhotos.value, ['new'])
  assert.equal(photos.publishPlacePhotos.value, true)
  const check = photos.recheckReviewPhotos()
  queue[2].resolve([])
  assert.deepEqual(await check, [])
  assert.deepEqual(photos.reviewPhotos.value, [])
  assert.match(photos.reviewPhotoError.value, /已变更/)
  assert.equal(photos.publishPlacePhotos.value, undefined)
  const pending = photos.loadReviewPhotos()
  allowed = false
  queue[3].resolve(['denied'])
  await pending
  assert.deepEqual(photos.reviewPhotos.value, [])
  assert.deepEqual(await photos.recheckReviewPhotos(), [])
  assert.equal(queue.length, 4)
})
