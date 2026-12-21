/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { createApi } = await import('../cloudfunctions/communityApi/lib/api.js')
const { memoryDb } = await import('../cloudfunctions/communityApi/test-support/memory-db.js')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { createCloudMaterialsRepository } = await import('../src/repositories/materials/cloud.ts')
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { createWorkshopRepository, setWorkshopActor } = await import('../src/repositories/materials/workshop.ts')
const { default: FeedbackPage } = await import('../src/pages/materials/feedback.vue')
const { default: ManagePage } = await import('../src/pages/materials/manage.vue')
const { default: SearchPage } = await import('../src/pages/search/index.vue')
const { default: AffairPage } = await import('../src/pages/student-affairs/detail.vue')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')

function fixture(context) {
  const storage = new Map()
  const routes = []
  globalThis.uni = {
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    navigateTo: ({ url }) => routes.push(new URL(url, 'https://synthetic.invalid')),
    showModal: ({ success }) => success({ confirm: true }),
  }
  function page(component, query = {}) {
    const hooks = globalThis.__campusTestHooks = {}
    const scope = effectScope()
    const view = scope.run(() => component.setup({}, { expose() {} }))
    context.after(() => {
      hooks.onUnload?.()
      scope.stop()
    })
    hooks.onLoad?.(query)
    return { view, hooks }
  }
  function lastRoute(path) {
    assert.equal(routes.at(-1)?.pathname, path)
    return Object.fromEntries(routes.at(-1).searchParams)
  }
  return { page, lastRoute }
}

function session(materials, community) {
  setActivePinia(createPinia())
  globalThis.__campusTestMaterialsRepository = materials
  globalThis.__campusTestCommunityRepository = community
  return materials
}

test('student affairs source and old links retain the previous search and distinguish a missing PDF', async (context) => {
  const { page, lastRoute } = fixture(context)
  const originalPages = globalThis.getCurrentPages
  context.after(() => {
    globalThis.getCurrentPages = originalPages
  })
  const back = context.mock.fn()
  const scroll = context.mock.fn()
  const preview = context.mock.fn(async () => {})
  globalThis.getCurrentPages = () => [{ route: 'pages/assistant/query' }, { route: 'pages/student-affairs/detail' }]
  uni.navigateBack = back
  uni.pageScrollTo = scroll
  uni.redirectTo = uni.navigateTo
  uni.openDocument = preview
  let statusCode = 410
  uni.downloadFile = async () => ({ statusCode, ...(statusCode === 200 && { tempFilePath: '/synthetic.pdf' }) })
  const affair = { kind: 'affair', id: 'synthetic-notice', revision: 1, content: { title: '合成通知', sourceUrl: 'https://synthetic.invalid/notice.pdf' } }
  let result = { state: 'published', material: affair }
  session({ mode: 'local', get: async () => result }, createLocalCommunityRepository())
  const detail = page(AffairPage, { id: affair.id })
  detail.hooks.onShow()
  await tick()

  detail.view.showSource()
  assert.deepEqual(scroll.mock.calls[0].arguments, [{ selector: '#affair-source', duration: 200 }])
  assert.equal(detail.view.fromSearch.value, true)
  await detail.view.previewOriginal()
  assert.match(detail.view.documentMessage.value, /来源链接已失效/)
  assert.equal(preview.mock.callCount(), 0)
  statusCode = 503
  await detail.view.previewOriginal()
  assert.match(detail.view.documentMessage.value, /暂时无法预览/)
  statusCode = 200
  await detail.view.previewOriginal()
  assert.equal(detail.view.documentMessage.value, '')
  assert.equal(preview.mock.callCount(), 1)

  for (const [state, notice] of [['expired', /过有效期/], ['withdrawn', /已撤下/], ['not-yet-effective', /尚未生效/]]) {
    result = { state }
    await detail.view.refresh()
    assert.match(detail.view.readNotice.value.title, notice)
    assert.equal(detail.view.affair.value, undefined)
    detail.view.openDirectory()
  }
  assert.equal(back.mock.callCount(), 3)
  globalThis.getCurrentPages = () => [{ route: 'pages/student-affairs/detail' }]
  detail.hooks.onShow()
  await tick()
  detail.view.openDirectory()
  assert.deepEqual(lastRoute('/pages/student-affairs/index'), {})
})

function workshopSession(actor) {
  setWorkshopActor(actor)
  return session(createWorkshopRepository(createLocalMaterialsRepository()), createLocalCommunityRepository())
}

function delayNextResponse(context, repository, method) {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const original = repository[method]
  context.mock.method(repository, method, async (...args) => {
    const result = await original(...args)
    entered.resolve(result)
    await release.promise
    return result
  }, { times: 1 })
  return { entered: entered.promise, release: release.resolve }
}

async function cloudSessions() {
  const db = memoryDb()
  const api = createApi(db, { moderation: { check: async () => 'pass' } })
  const transport = actor => (action, input = {}) => api({ action, input }, `synthetic-${actor}`)
  for (const actor of ['maintainer', 'student-a', 'student-b']) {
    const result = await transport(actor)('activateMyCommunityAccount', { confirm: true })
    assert.equal(result.ok, true)
    if (actor === 'maintainer') {
      const [admin] = db.collections.get('users').values()
      await db.set('users', admin._id, { ...admin, role: 'admin' })
    }
  }
  return (actor) => {
    const call = transport(actor)
    return session(createCloudMaterialsRepository(call), createCloudCommunityRepository(call, 'synthetic-environment'))
  }
}

async function checkFeedbackFlow(context, mode) {
  const { page, lastRoute } = fixture(context)
  const cloud = mode === 'cloud'
  const signIn = cloud ? await cloudSessions() : workshopSession
  const repository = signIn('maintainer')
  const input = {
    kind: 'service',
    applicableTo: '隔离样本',
    content: { name: '合成办事窗口', category: 'living', summary: '原始地点', source: '合成来源', verifiedAt: '2026-11-28', dataStatus: 'verified' },
  }
  const first = await repository.save(input, 'synthetic-window-a')
  const second = await repository.save(input, 'synthetic-window-b')

  async function studentFeedback(actor, query) {
    if (cloud)
      signIn(actor)
    const form = page(FeedbackPage, query)
    if (cloud) {
      form.hooks.onShow()
      await tick()
    }
    else {
      await form.view.switchWorkshopActor(actor)
    }
    return form
  }
  async function report(materialId, actor, content) {
    const form = await studentFeedback(actor, { id: materialId })
    assert.deepEqual(form.view.visibleFeedback.value, [])
    form.view.content.value = content
    await form.view.submit()
    const [row] = form.view.visibleFeedback.value
    assert.equal(row.content, content)
    form.hooks.onHide()
    return row
  }
  const a = await report(first.id, 'student-a', '甲反馈窗口迁移')
  const b = await report(second.id, 'student-b', '乙反馈窗口停办')
  assert.equal(a.materialTitle, b.materialTitle)

  if (cloud) {
    const denied = page(FeedbackPage, { manage: '1' })
    await denied.view.refresh()
    assert.equal(denied.view.canManage.value, false)
    assert.deepEqual(denied.view.visibleFeedback.value, [])
    signIn('maintainer')
  }
  const dashboard = page(ManagePage)
  assert.equal(dashboard.view.canManage.value, false)
  if (cloud) {
    assert.equal(dashboard.view.community.loaded, false)
    dashboard.hooks.onShow()
    await tick()
    assert.equal(dashboard.view.community.currentUser.role, 'admin', dashboard.view.error.value)
  }
  else {
    await dashboard.view.enterWorkshopMaintenance()
  }
  assert.ok(dashboard.view.entries.value.some(row => row.id === first.id), dashboard.view.error.value)
  dashboard.view.openFeedback()
  if (cloud)
    signIn('maintainer') // Also exercise a direct inbox link with a fresh store.
  const inbox = page(FeedbackPage, lastRoute('/pages/materials/feedback'))
  inbox.hooks.onShow()
  await tick()
  assert.deepEqual(new Set(inbox.view.visibleFeedback.value.map(row => row.id)), new Set([a.id, b.id]))

  async function editorFor(id) {
    const report = inbox.view.visibleFeedback.value.find(row => row.id === id)
    inbox.view.openMaintenance(report.materialId)
    inbox.hooks.onHide()
    const editor = page(ManagePage, lastRoute('/pages/materials/manage'))
    editor.hooks.onShow()
    await tick()
    assert.equal(editor.view.selected.value?.id, report.materialId, editor.view.error.value)
    return editor
  }
  const editFirst = await editorFor(a.id)
  editFirst.view.form.summary = '调整至合成乙栋'
  await editFirst.view.save()
  assert.equal((await repository.get(first.id)).material.content.summary, '调整至合成乙栋')
  assert.equal((await repository.get(second.id)).material.content.summary, '原始地点')
  editFirst.hooks.onHide()
  inbox.hooks.onShow()
  await tick()
  const editSecond = await editorFor(b.id)
  editSecond.view.withdraw(editSecond.view.selected.value)
  await tick()
  assert.deepEqual(await repository.get(second.id), { state: 'withdrawn' })
  assert.equal((await repository.get(first.id)).state, 'published')
  editSecond.hooks.onHide()
  inbox.hooks.onShow()
  await tick()

  const replyA = '已更正窗口地点'
  const replyB = '已撤下停办窗口'
  for (const [id, result] of [[a.id, replyA], [b.id, replyB]]) {
    const item = inbox.view.visibleFeedback.value.find(row => row.id === id)
    inbox.view.results[id] = result
    await inbox.view.resolve(item)
    assert.equal(inbox.view.visibleFeedback.value.find(row => row.id === id)?.status, 'resolved')
  }
  for (const [actor, id, result] of [['student-a', a.id, replyA], ['student-b', b.id, replyB]]) {
    const mine = await studentFeedback(actor)
    assert.deepEqual(mine.view.visibleFeedback.value.map(row => [row.id, row.result]), [[id, result]])
  }
  const withdrawnForm = page(FeedbackPage, { id: second.id })
  await withdrawnForm.view.refresh()
  assert.equal(withdrawnForm.view.material.value, undefined)
  assert.match(withdrawnForm.view.targetMessage.value, /已撤下/)
  assert.deepEqual(withdrawnForm.view.visibleFeedback.value.map(row => row.result), [replyB])
}

for (const mode of ['workshop', 'cloud']) {
  test(`${mode}: same-name reports open the right editor and return separate private replies`, context => checkFeedbackFlow(context, mode))

  test(`${mode}: student search, original notice and assistant follow the editor's expiry, extension and withdrawal`, async (context) => {
    const now = new Date('2026-11-28T10:00:00+08:00')
    context.mock.timers.enable({ apis: ['Date'], now })
    const { page, lastRoute } = fixture(context)
    const signIn = mode === 'cloud' ? await cloudSessions() : workshopSession
    async function editorFor(id) {
      signIn('maintainer')
      const editor = page(ManagePage, id ? { id } : {})
      await editor.view.refresh()
      assert.equal(editor.view.canManage.value, true, editor.view.error.value)
      if (id)
        assert.equal(editor.view.selected.value?.id, id)
      return editor.view
    }
    const editor = await editorFor()
    editor.startKind('affair')
    Object.assign(editor.form, {
      title: '合成 · 标本摹绘征集',
      aliases: '标本画',
      applicableTo: '仅供合成测试',
      publisher: '合成社团',
      source: '合成征集通知',
      summary: '欢迎报名',
      originalText: '合成通知：11 月 27 日前提交一张线稿。',
      verifiedAt: '2026-11-27',
      deadline: '2026-11-27',
    })
    await editor.save()
    const first = editor.entries.value.find(item => item.content.title?.includes('标本摹绘'))
    assert.equal(first?.revision, 1, editor.actionMessage.value)
    let originalLink
    async function studentReads(row, timing, deadlineLabel) {
      signIn('student-a')
      const search = page(SearchPage, { browse: '1' })
      search.view.query.value = '标本画'
      search.hooks.onShow()
      await tick()
      const matches = search.view.visibleAnswers.value
      const answer = createCampusTurnAnswerer(search.view.materials.items)('标本画什么时候截止？', now)
      if (row) {
        assert.equal(matches.length, 1)
        assert.equal(matches[0].sourceId, first.id)
        assert.match(matches[0].metadata.join(' · '), timing)
        assert.deepEqual(answer.sources.map(source => source.sourceId), [first.id])
        assert.equal(answer.sources[0].metadata[0], matches[0].metadata[0])
        if (mode === 'workshop')
          assert.match(answer.text, /演示资料.*无法据此确认真实/)
        else
          assert.ok(answer.text.includes(deadlineLabel), answer.text)
        search.view.openResult(matches[0])
        const link = lastRoute('/pages/student-affairs/detail')
        originalLink ??= link
        assert.deepEqual(link, originalLink)
      }
      else {
        assert.deepEqual(matches, [])
        assert.deepEqual(answer.sources, [])
      }
      search.hooks.onHide?.()
      const detail = page(AffairPage, originalLink)
      detail.hooks.onShow()
      await tick()
      if (row) {
        assert.equal(detail.view.material.value.revision, row.revision)
        assert.equal(detail.view.affair.value.originalText, row.content.originalText)
        assert.equal(detail.view.affair.value.deadline, row.content.deadline)
        assert.equal(detail.view.headerDescription.value, matches[0].snippet)
        if (row.revision === 1)
          assert.match(detail.view.headerDescription.value, /已截止/)
        else
          assert.equal(detail.view.headerDescription.value, row.content.summary)
      }
      else {
        assert.equal(detail.view.state.value, 'withdrawn')
        assert.equal(detail.view.affair.value, undefined)
      }
      context.diagnostic(JSON.stringify({
        sourceId: first.id,
        revision: detail.view.material.value?.revision,
        search: matches.map(match => match.metadata[0]),
        question: '标本画什么时候截止？',
        answer: answer.text,
        detailState: detail.view.state.value,
        originalText: detail.view.affair.value?.originalText,
      }))
      detail.hooks.onHide()
    }
    await studentReads(first, /已截止.*2026年11月27日/, '2026年11月27日')
    const revising = await editorFor(first.id)
    revising.form.deadline = '2026-12-03'
    revising.form.originalText = '合成延期通知：12 月 3 日前提交一张线稿。'
    await revising.save()
    const updated = revising.entries.value.find(item => item.id === first.id)
    assert.equal(updated?.revision, 2, revising.actionMessage.value)
    await studentReads(updated, /进行中.*2026年12月3日/, '2026年12月3日')
    const retiring = await editorFor(first.id)
    retiring.withdraw(retiring.selected.value)
    await tick()
    assert.equal(retiring.actionMessage.value, '资料已撤下。')
    await studentReads()
  })
}

test('从具体资料进入纠错时，慢资料核对不阻塞此前的私密反馈结果', async (context) => {
  const { page } = fixture(context)
  const signIn = await cloudSessions()
  const maintainer = signIn('maintainer')
  const material = await maintainer.save({
    kind: 'service',
    applicableTo: '隔离样本',
    content: { name: '合成资料慢读窗口', category: 'living', source: '合成来源', verifiedAt: '2026-11-28', dataStatus: 'verified' },
  }, 'slow-public-target')
  const student = signIn('student-a')
  const feedback = await student.submitFeedback(material.id, '合成既有核对结果', 'slow-public-existing-feedback')
  const target = delayNextResponse(context, student, 'get')
  const screen = page(FeedbackPage, { id: material.id })
  screen.hooks.onShow()
  await target.entered
  try {
    await tick()
    assert.deepEqual(screen.view.visibleFeedback.value.map(item => item.id), [feedback.id])
    assert.equal(screen.view.material.value, undefined)
    assert.equal(screen.view.loading.value, false)
  }
  finally {
    target.release()
  }
  await tick()
  assert.equal(screen.view.material.value.id, material.id)
  assert.deepEqual(screen.view.visibleFeedback.value.map(item => item.id), [feedback.id])
})

test('switching students clears private drafts and discards the previous student’s late submit and list responses', async (context) => {
  const { page } = fixture(context)
  const repository = workshopSession('student-a')
  const form = page(FeedbackPage, { id: 'demo_material_bookshop' })
  await form.view.refresh()

  const write = delayNextResponse(context, repository, 'submitFeedback')
  form.view.content.value = '甲的未确认提交'
  const submitting = form.view.submit()
  await write.entered
  form.view.content.value = '甲后续草稿'
  const read = delayNextResponse(context, repository, 'listFeedback')
  const loading = form.view.refresh()
  await read.entered

  await form.view.switchWorkshopActor('student-b')
  assert.equal(form.view.content.value, '')
  assert.equal(form.view.busy.value, false)
  assert.deepEqual(form.view.visibleFeedback.value, [])
  form.view.content.value = '乙自己的草稿'
  write.release()
  read.release()
  await Promise.all([submitting, loading])
  assert.equal(form.view.content.value, '乙自己的草稿')
  assert.equal(form.view.message.value, '')
  assert.deepEqual(form.view.visibleFeedback.value, [])
  await form.view.switchWorkshopActor('student-a')
  assert.deepEqual(form.view.visibleFeedback.value.map(row => row.content), ['甲的未确认提交'])
})

for (const mode of ['workshop', 'cloud']) {
  for (const actor of ['student-a', 'maintainer']) {
    test(`${mode}: ${actor} returns during a write and keeps the full inbox when an older read arrives last`, async (context) => {
      const { page } = fixture(context)
      const signIn = mode === 'cloud' ? await cloudSessions() : workshopSession
      const material = await signIn('maintainer').save({
        kind: 'service',
        applicableTo: '合成样本',
        content: { name: '合成窗口', category: 'living', summary: '合成地点', source: '合成来源', verifiedAt: '2026-12-04', dataStatus: 'verified' },
      }, 'synthetic-window')
      const student = signIn('student-a')
      const first = await student.submitFeedback(material.id, '甲的第一条纠错', 'submit-first')
      const manages = actor === 'maintainer'
      if (manages)
        await student.submitFeedback(material.id, '甲的第二条纠错', 'submit-second')
      const repository = signIn(actor)
      const { view, hooks } = page(FeedbackPage, manages ? { manage: '1' } : { id: material.id })
      hooks.onShow()
      await tick()
      assert.equal(view.visibleFeedback.value.length, manages ? 2 : 1)

      const permitWrite = Promise.withResolvers()
      const method = manages ? 'resolveFeedback' : 'submitFeedback'
      const original = repository[method]
      context.mock.method(repository, method, async (...args) => {
        await permitWrite.promise
        return original(...args)
      }, { times: 1 })
      const reply = '合成回复：地点已核对'
      if (manages)
        view.results[first.id] = reply
      else
        view.content.value = '甲的第二条纠错'
      const saving = manages ? view.resolve(first) : view.submit()
      hooks.onHide()
      const older = delayNextResponse(context, repository, 'listFeedback')
      hooks.onShow()
      const { items } = await older.entered
      assert.equal(items.length, manages ? 2 : 1)
      assert.equal(items.find(row => row.id === first.id).status, 'open')
      permitWrite.resolve()
      await tick()
      older.release()
      await saving
      await tick()

      const stored = (await repository.listFeedback(manages)).items
      assert.equal(stored.length, 2)
      if (manages)
        assert.equal(stored.find(row => row.id === first.id).result, reply)
      assert.equal(view.loading.value, false)
      assert.equal(view.error.value, '')
      assert.match(view.message.value, manages ? /回复已保存/ : /已.*提交/)
      assert.deepEqual(new Map(view.visibleFeedback.value.map(row => [row.id, row])), new Map(stored.map(row => [row.id, row])))
    })
  }
}
