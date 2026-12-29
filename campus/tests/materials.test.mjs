import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const {
  createCloudMaterialsRepository,
} = await import('../src/repositories/materials/cloud.ts')
const {
  parseOpeningRules,
} = await import('../src/pages/materials/form.ts')
const {
  allMaterialPages,
} = await import('../src/repositories/materials/load-all.ts')
const {
  createLocalMaterialsRepository,
} = await import('../src/repositories/materials/local.ts')
const {
  searchCampus,
  searchResultDestination,
} = await import('../src/utils/search.ts')
const { createMaterialsState } = await import('../src/stores/materials.ts')

function material(id, state = 'published') {
  return {
    id,
    kind: 'service',
    state,
    applicableTo: '测试对象',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    content: {
      id,
      name: `测试服务 ${id}`,
      category: 'study',
      summary: '隔离测试资料',
      source: '测试来源',
      verifiedAt: '2026-10-01',
      dataStatus: 'verified',
    },
  }
}

test('查询资料的核验状态与日期一致，不能用已有核对日期覆盖演示或待核实', () => {
  const base = material('sample')
  for (const [status, badge] of [['demo', '本机演示资料'], ['pending', '待核实'], ['verified', '平台维护资料']]) {
    const rows = [
      { ...base, content: { ...base.content, dataStatus: status } },
      { ...base, id: 'notice', kind: 'affair', content: { id: 'notice', title: '测试报名', category: 'competition', summary: '报名须知', verificationStatus: status, verifiedAt: base.content.verifiedAt, deadline: '2030-06-01' } },
    ]
    const results = searchCampus(rows, '测试')
    assert.deepEqual(results.map(item => item.badge), [badge, badge])
    for (const { metadata } of results)
      assert.equal(metadata.some(text => text.includes(base.content.verifiedAt)), status === 'verified')
    assert.ok(results.find(row => row.sourceId === 'notice').metadata[0].includes('截止'))
  }
})

test('local duplicate fixture IDs use the first base record for both directory and old detail link', async () => {
  const id = 'material_initial_shared-seed'
  const base = material(id)
  const duplicate = { ...base, content: { ...base.content, name: 'Duplicate synthetic row' } }
  const repository = createLocalMaterialsRepository([], [base, duplicate])
  assert.deepEqual((await repository.listPublished()).items, [base])
  assert.deepEqual(await repository.get(id), { state: 'published', material: base })
})

test('complete material pagination and replacement are independent of loaded community posts', async () => {
  const calls = []
  const repo = createCloudMaterialsRepository(async (action, input) => {
    calls.push([action, input.cursor])
    return {
      ok: true,
      data: !input.cursor
        ? {
            items: Array.from({
              length: 50,
            }, (_, i) => material(`m_${i}`)),
            hasMore: true,
            cursor: 'second',
          }
        : {
            items: [material('last')],
            hasMore: false,
          },
    }
  })
  const all = await allMaterialPages(cursor => repo.listPublished(cursor))
  assert.equal(all.length, 51)
  assert.equal(searchCampus(all, 'last')[0].sourceId, 'last')
  assert.deepEqual(calls, [['listMaterials', undefined], ['listMaterials', 'second']])
  assert.equal(searchCampus([], '校园演示资料').length, 0)
  assert.equal(searchCampus([material('gone', 'withdrawn')], '').length, 0)
  assert.deepEqual(searchResultDestination(searchCampus([material('valid')], '')[0]), {
    url: '/pages/services/detail?id=valid',
  })
})

test('directory entries share overlapping reads and revalidate a completed cloud directory', async () => {
  for (const mode of ['cloud', 'local']) {
    const calls = []
    const state = createMaterialsState({
      mode,
      async listPublished(cursor) {
        calls.push(cursor)
        return cursor ? { items: [material('b')], hasMore: false } : { items: [material('a')], hasMore: true, cursor: 'second' }
      },
    })
    await Promise.all(Array.from({ length: 4 }, () => state.enterDirectory()))
    assert.deepEqual(calls, [undefined, 'second'])
    await state.enterDirectory()
    assert.equal(calls.length, mode === 'local' ? 2 : 4)
    const before = calls.length
    state.invalidate()
    await state.enterDirectory()
    assert.equal(calls.length, before + 2)
    assert.deepEqual(state.items.value.map(item => item.id), ['a', 'b'])
  }
})

test('a public directory spanning Beijing midnight discards both old-day pages and restarts at the first cursor', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date('2032-04-04T23:59:59.999+08:00') })
  const calls = []
  const state = createMaterialsState({
    mode: 'cloud',
    async listPublished(cursor) {
      calls.push(cursor)
      if (calls.length === 1)
        return { items: [material('expiring')], cursor: 'old-page-2', hasMore: true }
      if (cursor === 'old-page-2') {
        context.mock.timers.setTime(Date.parse('2032-04-05T00:00:00.000+08:00'))
        return { items: [material('new-second-page')], hasMore: false }
      }
      if (!cursor)
        return { items: [material('new-first-page')], cursor: 'new-page-2', hasMore: true }
      return { items: [material('new-second-page')], hasMore: false }
    },
  })
  await state.enterDirectory()
  assert.deepEqual(calls, [undefined, 'old-page-2', undefined, 'new-page-2'])
  assert.deepEqual(state.items.value.map(row => row.id), ['new-first-page', 'new-second-page'])
  assert.equal(state.loaded.value, true)
})

test('a second campus date change ends directory retries with a refresh message', async (context) => {
  const initial = Date.parse('2032-04-04T23:00:00+08:00')
  context.mock.timers.enable({ apis: ['Date'], now: initial })
  let calls = 0
  const state = createMaterialsState({
    mode: 'cloud',
    async listPublished() {
      context.mock.timers.setTime(initial + ++calls * 86_400_000)
      return { items: [material('mixed')], hasMore: false }
    },
  })
  await assert.rejects(state.refresh(), /校园日期发生变化/)
  assert.equal(calls, 2)
  assert.equal(state.loaded.value, false)
  assert.equal(state.loading.value, false)
  assert.deepEqual(state.items.value, [])
  assert.match(state.error.value, /重新读取/)
})

test('a superseded directory response after midnight never restarts that reader', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date('2032-04-04T23:59:59.999+08:00') })
  const calls = []
  let resolveFirst
  const first = new Promise((resolve) => {
    resolveFirst = resolve
  })
  const state = createMaterialsState({
    mode: 'cloud',
    async listPublished(cursor) {
      calls.push(cursor)
      return calls.length === 1 ? first : { items: [material('latest')], hasMore: false }
    },
  })
  const superseded = state.refresh()
  context.mock.timers.setTime(Date.parse('2032-04-05T00:00:00.000+08:00'))
  await state.refresh()
  resolveFirst({ items: [material('old')], cursor: 'old-page-2', hasMore: true })
  await superseded
  assert.deepEqual(calls, [undefined, undefined])
  assert.deepEqual(state.items.value.map(row => row.id), ['latest'])
})

test('legacy material pages still load, but a mid-read change of protocol discards both halves', async () => {
  const activeVersion = '2032-04-04:2'
  for (const [firstVersion, secondVersion] of [[undefined, undefined], [undefined, activeVersion], [activeVersion, undefined]]) {
    const calls = []
    const repo = createCloudMaterialsRepository(async (action, { cursor }) => {
      assert.equal(action, 'listMaterials')
      calls.push(cursor)
      if (calls.length === 1)
        return { ok: true, data: { items: [material('initial')], cursor: 'mixed-second', hasMore: true, catalogVersion: firstVersion } }
      if (cursor === 'mixed-second')
        return { ok: true, data: { items: [material('initial-second')], hasMore: false, catalogVersion: secondVersion } }
      return { ok: true, data: { items: [material('coherent')], hasMore: false, catalogVersion: activeVersion } }
    })
    const state = createMaterialsState(repo)
    await state.enterDirectory()
    const mixed = firstVersion !== secondVersion
    assert.deepEqual(calls, mixed ? [undefined, 'mixed-second', undefined] : [undefined, 'mixed-second'])
    assert.deepEqual(state.items.value.map(row => row.id), mixed ? ['coherent'] : ['initial', 'initial-second'])
  }
})

test('a repeatedly changing cloud catalog stops after one restart and publishes neither attempt', async () => {
  const calls = []
  const repo = createCloudMaterialsRepository(async (_action, { cursor }) => {
    calls.push(cursor)
    return cursor
      ? { ok: false, error: { code: 'CONFLICT' } }
      : { ok: true, data: { items: [material('unconfirmed')], hasMore: true, cursor: 'new-version', catalogVersion: '2032-04-04:1' } }
  })
  const state = createMaterialsState(repo)
  await assert.rejects(state.refresh(), /校园资料有更新/)
  assert.deepEqual(calls, [undefined, 'new-version', undefined, 'new-version'])
  assert.deepEqual(state.items.value, [])
  assert.equal(state.loaded.value, false)
  assert.equal(state.loading.value, false)
})

test('a superseded catalog conflict cannot restart or replace a newer read', async () => {
  let finishOldRead
  const old = new Promise((resolve) => {
    finishOldRead = resolve
  })
  const calls = []
  const repo = createCloudMaterialsRepository(async (_action, { cursor }) => {
    calls.push(cursor)
    if (calls.length === 1)
      return old
    return { ok: true, data: { items: [material('newer')], hasMore: false, catalogVersion: '2032-04-04:2' } }
  })
  const state = createMaterialsState(repo)
  const first = state.refresh()
  await state.refresh()
  finishOldRead({ ok: false, error: { code: 'CONFLICT' } })
  await first
  assert.deepEqual(calls, [undefined, undefined])
  assert.deepEqual(state.items.value.map(row => row.id), ['newer'])
})

test('pagination discards its in-flight page on cancellation, including the final page', async () => {
  for (const hasMore of [true, false]) {
    let reads = 0
    let active = true
    let finish
    const load = () => {
      reads++
      return new Promise(resolve => finish = resolve)
    }
    const pending = allMaterialPages(load, () => active)
    active = false
    finish({ items: [material('obsolete')], hasMore, cursor: 'next' })
    assert.deepEqual(await pending, [])
    assert.deepEqual(await allMaterialPages(load, () => active), [])
    assert.equal(reads, 1)
  }
})

test('page loops, malformed results and network failures fail explicitly instead of returning partial facts', async () => {
  await assert.rejects(allMaterialPages(async () => ({
    items: [material('partial')],
    hasMore: true,
    cursor: 'loop',
  })), /分页返回异常/)
  const bad = createCloudMaterialsRepository(async () => ({
    ok: true,
    data: {
      items: [material('bad')],
      hasMore: true,
    },
  }))
  await assert.rejects(bad.listPublished(), error => error.code === 'INVALID_RESPONSE')
  const offline = createCloudMaterialsRepository(async () => {
    throw new Error('offline-test')
  })
  await assert.rejects(offline.listPublished(), /offline-test/)
  const withdrawn = createCloudMaterialsRepository(async () => ({
    ok: true,
    data: {
      state: 'withdrawn',
    },
  }))
  assert.deepEqual(await withdrawn.get('old-share'), {
    state: 'withdrawn',
  })
})

test('Local mode never seeds fabricated facts or claims to deliver private feedback', async () => {
  const local = createLocalMaterialsRepository()
  assert.deepEqual(await local.listPublished(), {
    items: [],
    hasMore: false,
  })
  assert.deepEqual(await local.get('library'), {
    state: 'not-found',
  })
  await assert.rejects(local.submitFeedback('library', '测试反馈', 'id'), /没有共享资料或维护收件箱/)
  await assert.rejects(local.save({}, 'id'), /本地模式/)
})

test('opening hours reject reversed or ambiguous periods and preserve explicitly supplied weekly rules', () => {
  assert.equal(parseOpeningRules(''), undefined)
  assert.deepEqual(parseOpeningRules('1,2 08:00-12:00,14:00-18:00'), [{
    weekdays: [1, 2],
    periods: [{
      start: '08:00',
      end: '12:00',
    }, {
      start: '14:00',
      end: '18:00',
    }],
  }])
  assert.throws(() => parseOpeningRules('1 18:00-08:00'), /结束晚于开始/)
  assert.throws(() => parseOpeningRules('1,1 08:00-12:00'), /星期不能重复/)
})

test('out-of-order list refreshes and old detail responses cannot restore withdrawn directory summaries', async () => {
  const listResolvers = []
  const detailResolvers = []
  const repository = {
    ...createLocalMaterialsRepository(),
    mode: 'cloud',
    listPublished: () => new Promise(resolve => listResolvers.push(resolve)),
    get: () => new Promise(resolve => detailResolvers.push(resolve)),
  }
  const state = createMaterialsState(repository)
  state.items.value = [material('old')]
  const oldRefresh = state.refresh()
  assert.deepEqual(state.items.value, [], 'starting refresh invalidates previously cached facts')
  const newRefresh = state.refresh()
  listResolvers[1]({ items: [], hasMore: false })
  await newRefresh
  listResolvers[0]({ items: [material('old')], hasMore: false })
  await oldRefresh
  assert.deepEqual(state.items.value, [], 'an older refresh cannot replace a newer complete response')

  const refreshBeforeWithdrawal = state.refresh()
  const oldDetail = state.detail('old')
  const latestDetail = state.detail('old')
  detailResolvers[1]({ state: 'withdrawn' })
  await latestDetail
  detailResolvers[0]({ state: 'published', material: material('old') })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(detailResolvers.length, 3, 'the obsolete published detail must be confirmed again')
  detailResolvers[2]({ state: 'withdrawn' })
  assert.deepEqual(await oldDetail, { state: 'withdrawn' })
  listResolvers[2]({ items: [material('old')], hasMore: false })
  await refreshBeforeWithdrawal
  assert.deepEqual(state.items.value, [], 'old published get/list responses do not refill public cache after a confirmed withdrawal')
  assert.equal(state.loading.value, false)
})

test('failed material refresh discards the previous facts and records an explicit unconfirmed status', async () => {
  const state = createMaterialsState({
    ...createLocalMaterialsRepository(),
    async listPublished() {
      throw new Error('network-test-failure')
    },
  })
  state.items.value = [material('old')]
  await assert.rejects(state.refresh(), /network-test-failure/)
  assert.deepEqual(state.items.value, [])
  assert.equal(state.loaded.value, false)
  assert.equal(state.error.value, 'network-test-failure')
})

test('confirmed withdrawal publishes synchronously and does not invalidate a newer directory between promise continuations', async () => {
  let resolveDetail
  let resolveList
  const state = createMaterialsState({
    ...createLocalMaterialsRepository(),
    mode: 'cloud',
    get: () => new Promise((resolve) => {
      resolveDetail = resolve
    }),
    listPublished: () => new Promise((resolve) => {
      resolveList = resolve
    }),
  })
  const accepted = []
  const detail = state.detail('withdrawn', result => accepted.push(result.state))
  resolveDetail({ state: 'withdrawn' })
  let newerRefresh
  queueMicrotask(() => {
    newerRefresh = state.refresh()
  })
  await detail
  resolveList({ items: [material('current')], hasMore: false })
  await newerRefresh
  assert.deepEqual(accepted, ['withdrawn'])
  assert.equal(state.items.value[0]?.id, 'current')
  assert.equal(state.loaded.value, true)
})
