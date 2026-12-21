/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { mountSetup } from './helpers/mount-setup.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { createCloudMaterialsRepository } = await import('../src/repositories/materials/cloud.ts')
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { createWorkshopRepository, setWorkshopActor } = await import('../src/repositories/materials/workshop.ts')
const { readHomePreferences, homeToolView } = await import('../src/stores/home-preferences.ts')
const { default: ManagePage } = await import('../src/pages/materials/manage.vue')
const { default: QueryPage } = await import('../src/pages/assistant/query.vue')
const { default: ServicePage } = await import('../src/pages/services/detail.vue')

async function sessions(mode) {
  if (mode === 'workshop') {
    const repository = createWorkshopRepository(createLocalMaterialsRepository())
    return (actor) => {
      setWorkshopActor(actor)
      return [repository, createLocalCommunityRepository()]
    }
  }
  const db = memoryDb()
  const api = createApi(db, { now: () => Date.now(), moderation: { check: async () => 'pass' } })
  const transport = actor => (action, input = {}) => api({ action, input }, `synthetic-bus-${actor}`)
  for (const actor of ['maintainer', 'student-a'])
    assert.equal((await transport(actor)('activateMyCommunityAccount', { confirm: true })).ok, true)
  const [admin] = db.collections.get('users').values()
  await db.set('users', admin._id, { ...admin, role: 'admin' })
  return (actor) => {
    const call = transport(actor)
    return [createCloudMaterialsRepository(call), createCloudCommunityRepository(call, 'synthetic-bus')]
  }
}

for (const mode of ['workshop', 'cloud']) {
  test(`${mode}: one bus ID through draft, current, scheduled move, expiry, saved links and withdrawal`, async (context) => {
    context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2032-04-03T11:00:00+08:00') })
    const saved = new Map()
    const navigation = []
    globalThis.uni = {
      getStorageInfoSync: () => ({ keys: [...saved.keys()] }),
      getStorageSync: key => structuredClone(saved.get(key) ?? ''),
      setStorageSync: (key, value) => saved.set(key, structuredClone(value)),
      removeStorageSync: key => saved.delete(key),
      pageScrollTo() {},
      showToast() {},
      showModal: ({ success }) => success({ confirm: true }),
      navigateTo({ url, complete }) {
        navigation.push(url)
        complete?.()
      },
    }
    const selectSession = await sessions(mode)
    function signIn(actor) {
      setActivePinia(createPinia())
      const [materials, community] = selectSession(actor)
      globalThis.__campusTestMaterialsRepository = materials
      globalThis.__campusTestCommunityRepository = community
      return materials
    }
    async function view(component, options = {}) {
      const hooks = globalThis.__campusTestHooks = {}
      const scope = effectScope()
      const page = mountSetup(scope, () => component.setup({}, { expose() {}, emit() {} }))
      context.after(() => {
        hooks.onUnload?.()
        scope.stop()
      })
      hooks.onLoad?.(options)
      hooks.onShow?.()
      await tick()
      return { page, hooks }
    }
    const synthetic = '合成907'
    const original = '从虚构甲站乘车'
    const changed = '从虚构乙站乘车'
    const editorRepository = signIn('maintainer')
    const editor = await view(ManagePage)
    assert.equal(editor.page.canManage.value, true, editor.page.error.value)
    editor.page.category.value = 'transport'
    Object.assign(editor.page.form, {
      title: `${synthetic}接驳线`,
      aliases: synthetic,
      summary: original,
      source: '虚构公交最初公告',
      verifiedAt: '2032-04-03',
      dataStatus: 'verified',
      effectiveThrough: '2032-04-03',
    })
    await editor.page.save()
    assert.match(editor.page.actionMessage.value, /已生效/)
    const [bus] = (await editorRepository.listPublished(undefined, 'service')).items
    assert.ok(bus)
    const legacy = readHomePreferences({ tools: [{ kind: 'service', id: bus.id, title: '旧收藏公交' }] })
    const bookmark = homeToolView(legacy.tools[0]).url
    assert.equal(bookmark, `/pages/services/detail?id=${bus.id}`)

    async function checkPublic(expected, expectedRevision, origin) {
      const reader = signIn('student-a')
      const query = await view(QueryPage)
      query.page.input.value = synthetic
      const matches = query.page.materialMatches.value
      const routeCount = navigation.length
      assert.equal(matches.length, expected === 'published' ? 1 : 0)
      let source = bookmark
      if (matches.length) {
        assert.equal(matches[0].sourceId, bus.id)
        assert.equal(matches[0].snippet, origin)
        await query.page.submitQuery()
        assert.equal(navigation.length, routeCount + 1)
        source = navigation.at(-1)
        assert.equal(source, bookmark)
      }
      query.hooks.onHide()
      for (const link of new Set([bookmark, source])) {
        const landed = await view(ServicePage, Object.fromEntries(new URL(link, 'https://synthetic.invalid').searchParams))
        assert.equal(landed.page.state.value, expected)
        assert.equal(landed.page.material.value?.revision, expectedRevision)
        assert.equal(landed.page.service.value?.summary, origin)
        if (expected !== 'published')
          assert.deepEqual(await reader.get(bus.id), { state: expected })
        landed.hooks.onHide()
      }
      return reader
    }

    const reader = await checkPublic('published', 1, original)
    const report = await reader.submitFeedback(bus.id, '合成纠错，请按改站公告修订', 'bus-correction-1')
    signIn('maintainer')
    const produceDraft = await view(ManagePage, { id: bus.id })
    Object.assign(produceDraft.page.form, { summary: changed, source: '虚构公交改站公告', effectiveFrom: '2032-04-05', effectiveThrough: '2032-04-05' })
    produceDraft.page.keepDraft()
    const [draft] = produceDraft.page.drafts.value
    assert.equal(draft.materialId, bus.id)
    assert.equal(draft.expectedRevision, 1)
    assert.match(produceDraft.page.actionMessage.value, /本机草稿/)
    await checkPublic('published', 1, original)

    const maintainer = signIn('maintainer')
    const restore = await view(ManagePage, { id: bus.id })
    restore.page.showDraft(restore.page.drafts.value.find(item => item.id === draft.id))
    assert.equal(restore.page.form.effectiveFrom, '2032-04-05')
    await restore.page.save()
    assert.match(restore.page.actionMessage.value, /2032-04-05 生效/)
    const planned = (await maintainer.listManaged()).items.find(item => item.id === bus.id)
    assert.equal(planned.revision, 2)
    assert.equal(planned.content.summary, changed)
    await maintainer.resolveFeedback(report.id, '改站已排期，原链接将在生效日更新', report.revision, 'bus-correction-resolution')
    const before = await checkPublic('published', 1, original)
    assert.equal((await before.listFeedback(false)).items[0].result, '改站已排期，原链接将在生效日更新')

    context.mock.timers.setTime(Date.parse('2032-04-04T00:00:00+08:00'))
    await checkPublic('expired')
    context.mock.timers.setTime(Date.parse('2032-04-05T00:00:00+08:00'))
    await checkPublic('published', 2, changed)
    context.mock.timers.setTime(Date.parse('2032-04-05T23:59:59.999+08:00'))
    await checkPublic('published', 2, changed)
    context.mock.timers.setTime(Date.parse('2032-04-06T00:00:00+08:00'))
    await checkPublic('expired')

    const withdrawing = signIn('maintainer')
    const pending = await withdrawing.save({ kind: 'service', materialId: bus.id, expectedRevision: 2, content: planned.content, effectiveFrom: '2032-04-07' }, 'bus-pending-after-expiry')
    const withdraw = await view(ManagePage, { id: bus.id })
    withdraw.page.withdraw(withdraw.page.selected.value)
    await tick()
    assert.equal((await withdrawing.listManaged()).items.find(item => item.id === bus.id).revision, pending.revision + 1)
    context.mock.timers.setTime(Date.parse('2032-04-07T11:00:00+08:00'))
    await checkPublic('withdrawn')
  })
}

test('a deployed cloud without dated saves rejects scheduling without issuing a legacy immediate publish', async () => {
  const calls = []
  const repository = createCloudMaterialsRepository(async (action) => {
    calls.push(action)
    return { ok: false, error: { code: 'INVALID_INPUT' } }
  })
  const input = { kind: 'service', content: { name: '合成公交', category: 'transport' } }
  await assert.rejects(repository.save({ ...input, effectiveFrom: '2032-04-05' }, 'date-new-cloud-only'), { code: 'INVALID_INPUT' })
  await assert.rejects(repository.save({ ...input, effectiveFrom: '', effectiveThrough: '' }, 'date-clear-new-cloud-only'), { code: 'INVALID_INPUT' })
  assert.deepEqual(calls, ['saveDatedMaterial', 'saveDatedMaterial'])
})
