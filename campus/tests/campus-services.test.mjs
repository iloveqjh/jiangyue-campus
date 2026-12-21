import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import process from 'node:process'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { CAMPUS_SERVICE_MATERIALS, CAMPUS_SERVICE_INPUTS } = await import('../src/data/campus-services.ts')
const { createLocalMaterialsRepository } = await import('../src/repositories/materials/local.ts')
const { createCloudMaterialsRepository } = await import('../src/repositories/materials/cloud.ts')
const { createMaterialsState } = await import('../src/stores/materials.ts')
const { createCampusSearch, searchCampus, searchResultDestination } = await import('../src/utils/search.ts')
const { commonServiceDate, serviceDateLabel } = await import('../src/utils/service-content.ts')
const { SERVICE_IMAGES } = await import('../src/utils/service-images.ts')
const { openingStatus } = await import('../src/utils/services.ts')

test('校园查询按本次目录匹配名称和别名，不误选同名项，不沿用已撤回资料', async () => {
  const { createExactMaterialLookup } = await import('../src/pages/assistant/unified-query.ts')
  const row = CAMPUS_SERVICE_MATERIALS[0]
  const entry = id => ({ ...row, id, content: { ...row.content, name: '一号食堂', aliases: ['Ａ 饭堂', 'A食堂', ''] } })
  const lookup = createExactMaterialLookup([entry('a'), entry('b'), { ...entry('hidden'), state: 'withdrawn' }])
  assert.deepEqual([...lookup('Ａ 食堂？')], ['a', 'b'])
  assert.deepEqual([...lookup('一号饭堂')], ['a', 'b'])
  assert.equal(lookup('？').size, 0)
  assert.deepEqual([...createExactMaterialLookup([entry('b')])('a食堂')], ['b'])
})

test('author-collected service snapshots retain source precision without invented days, locations or verified dates', async () => {
  const repo = createLocalMaterialsRepository([], CAMPUS_SERVICE_MATERIALS)
  const state = createMaterialsState(repo)
  await state.refresh()
  assert.equal(state.services.value.length, 7)
  assert.equal(new Set(state.items.value.map(item => item.id)).size, 7)
  for (const item of state.items.value) {
    assert.equal(item.kind, 'service')
    assert.equal(item.content.dataStatus, 'collected')
    assert.equal(item.content.verifiedAt, undefined)
    assert.equal(item.content.collectedAt, '2026-10-09')
    assert.equal(item.content.location, undefined)
    assert.equal(item.content.openingHours, undefined)
    assert.match(serviceDateLabel(item.content), /资料整理.*实际采集日期未注明/)
    const detail = await repo.get(item.id)
    assert.equal(detail.material.id, item.id)
    detail.material.content.name = 'untrusted external change'
    assert.notEqual((await repo.get(item.id)).material.content.name, 'untrusted external change')
  }
  const content = key => CAMPUS_SERVICE_INPUTS.find(row => row.initialKey === key).input.content
  assert.equal(content('jd-express').openingText, '上午 09:30–13:00\n下午 15:00–19:30')
  assert.equal(content('jd-express').phone, undefined)
  assert.match(content('jd-shop').openingText, /约22:00–22:30/)
  assert.match(content('campus-canteen').openingText, /约06:30–07:00.*约08:00–08:30/)
  assert.match(content('campus-canteen').notes, /可能仍有餐食.*菜品选择会减少/)
  await assert.rejects(repo.submitFeedback(state.items.value[0].id, 'not delivered', 'local-test'), /没有共享资料或维护收件箱/)
  await assert.rejects(repo.save(CAMPUS_SERVICE_INPUTS[0].input, 'local-test'), /本地模式/)
})

test('share a directory date only for identical collection dates, never across verification states', () => {
  const original = CAMPUS_SERVICE_MATERIALS[0].content
  assert.match(commonServiceDate(CAMPUS_SERVICE_MATERIALS.map(row => row.content)), /2026-10-09.*实际采集日期未注明/)
  for (const change of [{ dataStatus: 'demo' }, { collectedAt: '2026-10-08' }, { verifiedAt: '2026-10-09' }])
    assert.equal(commonServiceDate([original, { ...original, ...change }]), '')
  assert.equal(commonServiceDate([]), '')
})

test('services and route words search the same stable details without converting them into nearby venues', () => {
  // Exercise contact search in memory only. The bundled dataset has no phone number.
  const materials = CAMPUS_SERVICE_MATERIALS.map(row => row.id === 'material_initial_jd-express' ? { ...row, content: { ...row.content, phone: '00000000000' } } : row)
  for (const [query, key] of [['咖啡', 'campus-coffee'], ['益禾堂', 'yihetang'], ['图书馆', 'campus-library'], ['00000000000', 'jd-express'], ['小卖部', 'jd-shop'], ['早餐', 'campus-canteen'], ['昌大昌', 'campus-bus-907'], ['望江府', 'campus-bus-907'], ['让', 'campus-bus-907'], ['21:30', 'yihetang']]) {
    const matches = searchCampus(materials, query).filter(item => item.type === 'campus-service')
    const result = matches.find(item => item.sourceId === `material_initial_${key}`)
    assert.ok(result, query)
    assert.equal(result.badge, '作者整理')
    assert.deepEqual(searchResultDestination(result), { url: `/pages/services/detail?id=material_initial_${key}` })
    assert.ok(result.metadata.every(text => !text.includes('undefined')))
  }
  assert.equal(searchCampus(CAMPUS_SERVICE_MATERIALS, '公交').filter(item => item.type === 'nearby-place').length, 0)
})

test('campus questions find the published venue and its recorded hours or route', () => {
  for (const [q, key] of [['请问，图书馆几点关门呀？', 'campus-library'], ['快递几点关门', 'jd-express'], ['907 怎么坐', 'campus-bus-907'], ['怎么去恩平站', 'campus-bus-907']]) {
    const matches = searchCampus(CAMPUS_SERVICE_MATERIALS, q)
    assert.deepEqual(matches.map(item => item.sourceId), [`material_initial_${key}`])
  }
  for (const q of ['几点关门', '火星店几点关门', '图书馆在哪里', '图书馆和快递几点关门']) {
    assert.deepEqual(searchCampus(CAMPUS_SERVICE_MATERIALS, q), [])
  }
  const library = CAMPUS_SERVICE_MATERIALS.find(item => item.content.name === '学校图书馆')
  const exact = { ...library, id: 'exact', content: { ...library.content, name: '图书馆几点关门' } }
  assert.deepEqual(searchCampus([library, exact], '图书馆几点关门').map(item => item.sourceId), ['exact'])
  assert.deepEqual(searchCampus([{ ...library, state: 'withdrawn' }], '图书馆几点关门'), [])
})

test('questions about an affair only match when the requested information is present', () => {
  const affair = {
    id: 'sample',
    kind: 'affair',
    state: 'published',
    applicableTo: '测试校区',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    content: {
      id: 'sample',
      title: '练习活动',
      category: 'other',
      summary: '测试安排',
      verificationStatus: 'verified',
      source: '合成样例',
      verifiedAt: '2026-11-25',
      materials: ['样例表格'],
      process: ['填写样例表格'],
      deadline: '2026-12-01',
    },
  }
  for (const [input, field] of [['练习活动需要什么材料', 'materials'], ['练习活动什么时候截止', 'deadline'], ['练习活动怎么办理', 'process']]) {
    assert.deepEqual(searchCampus([affair], input).map(item => item.sourceId), ['sample'])
    assert.deepEqual(searchCampus([{ ...affair, content: { ...affair.content, [field]: undefined } }], input), [])
  }
})

test('an expired notice keeps its stable link and term while search marks the old invitation as closed', () => {
  const expired = {
    id: 'synthetic-retake',
    kind: 'affair',
    state: 'published',
    applicableTo: '合成校区',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    content: {
      id: 'synthetic-retake',
      title: '合成重修通知',
      category: 'procedure',
      summary: '现已开放报名，请于本周提交。',
      verificationStatus: 'verified',
      academicYear: '2025–2026 学年',
      term: '第二学期',
      startAt: '2026-05-01',
      deadline: '2026-05-08',
    },
  }
  const search = createCampusSearch([expired])
  const [old] = search('重修', new Date('2026-12-01T12:00:00+08:00'))
  assert.match(old.snippet, /已截止/)
  assert.doesNotMatch(old.snippet, /开放报名/)
  assert.match(old.metadata.join(' '), /已截止.*2025–2026 学年.*第二学期/)
  assert.deepEqual(searchResultDestination(old), { url: '/pages/student-affairs/detail?id=synthetic-retake' })
  const [during] = search('重修', new Date('2026-05-05T12:00:00+08:00'))
  assert.equal(during.snippet, expired.content.summary)
})

test('service hours follow the campus weekday and clock across local midnight', (context) => {
  const previous = process.env.TZ
  context.after(() => {
    if (previous === undefined)
      delete process.env.TZ
    else
      process.env.TZ = previous
  })
  const hours = [{ weekdays: [1], periods: [{ start: '00:30', end: '10:00' }] }]
  for (const zone of ['Asia/Shanghai', 'UTC', 'America/Los_Angeles']) {
    process.env.TZ = zone
    assert.equal(openingStatus(hours, new Date('2026-11-22T15:59:00Z')).state, 'closed-today')
    assert.equal(openingStatus(hours, new Date('2026-11-22T16:00:00Z')).nextOpening, '今天 00:30')
    const scheduled = openingStatus(hours, new Date('2026-11-22T16:30:00Z'))
    assert.equal(scheduled.state, 'open')
    assert.equal(scheduled.label, '按排班应开放')
    assert.equal(openingStatus(hours, new Date('2026-11-23T02:00:00Z')).state, 'ended')
  }
})

test('editing the single service time field updates search previews without retaining a second copy of old times', () => {
  const sample = CAMPUS_SERVICE_MATERIALS[0]
  const edited = { ...sample, revision: 2, content: { ...sample.content, openingText: '营业时间 08:00–18:00' } }
  const [result] = searchCampus([edited], '咖啡')
  assert.equal(result.snippet, edited.content.openingText)
  assert.equal(searchCampus([edited], '07:30').length, 0)
  assert.equal(searchCampus([edited], '18:00')[0].sourceId, sample.id)
})

test('transit sections preserve actual boarding landmark, two directions and relative stop counts with packaged illustrations', () => {
  const bus = CAMPUS_SERVICE_MATERIALS.find(item => item.content.category === 'transport').content
  assert.match(bus.sections[0].text, /右手边[^\n\r\u2028\u2029\u8BA9]*\u8BA9.*附近/)
  assert.match(bus.sections[0].text, /两个方向都在这里候车/)
  assert.match(bus.sections[0].text, /站牌位置与实际候车点不同/)
  assert.match(bus.sections[1].text, /西门车站（西门教师村）方向.*\n坐4站.*望江府（幸福百货）站/)
  assert.match(bus.sections[2].text, /恩平高铁站方向.*坐1站/)
  assert.match(bus.sections[4].text, /不能直接当.*首末班到站时间/)
  for (const key of bus.sections.flatMap(section => section.images || [])) {
    const asset = SERVICE_IMAGES[key]
    assert.ok(asset?.caption)
    assert.ok(existsSync(new URL(`../src${asset.url}`, import.meta.url)))
    assert.ok(!asset.url.includes('C:') && !asset.url.includes('D:'))
  }
})

test('empty or failed Cloud reads never return author snapshots or resurrect a withdrawn initial ID', async () => {
  const id = CAMPUS_SERVICE_MATERIALS[0].id
  const empty = createCloudMaterialsRepository(async action => ({ ok: true, data: action === 'getMaterial' ? { state: 'withdrawn' } : { items: [], hasMore: false } }))
  assert.deepEqual(await empty.listPublished(), { items: [], hasMore: false, cursor: undefined })
  assert.deepEqual(await empty.get(id), { state: 'withdrawn' })
  const failure = createCloudMaterialsRepository(async () => {
    throw new Error('cloud read failure')
  })
  await assert.rejects(failure.get(id), /cloud read failure/)
})

test('Cloud decodes collected service sections without a fabricated verification date and rejects malformed content', async () => {
  const sample = CAMPUS_SERVICE_MATERIALS.find(item => item.content.category === 'transport')
  const decode = value => createCloudMaterialsRepository(async () => ({ ok: true, data: { state: 'published', material: value } })).get(sample.id)
  assert.deepEqual(await decode(sample), { state: 'published', material: sample })
  for (const invalid of [
    { category: 'unknown' },
    { aliases: [] },
    { aliases: [' '] },
    { sections: [] },
    { sections: [{ title: ' ', text: 'text' }] },
    { sections: [{ title: 'title', text: 'text', images: [] }] },
    { sections: [{ title: 'title', text: 'text', images: ['unknown'] }] },
    { collectedAt: '2026-02-30' },
    { collectedAt: undefined },
    { dataStatus: 'verified', verifiedAt: undefined },
    { openingText: '约07:00开始', openingHours: [] },
  ]) {
    await assert.rejects(decode({ ...sample, content: { ...sample.content, ...invalid } }), error => error.code === 'INVALID_RESPONSE')
  }
})

test('certified service detail restores the current summary without losing its directory position', async () => {
  const repo = createLocalMaterialsRepository([], CAMPUS_SERVICE_MATERIALS)
  const state = createMaterialsState(repo)
  await state.refresh()
  const before = state.items.value.map(item => item.id)
  await state.detail(before[0])
  assert.deepEqual(state.items.value.map(item => item.id), before)
  assert.equal(state.services.value.length, 7)
})

test('a withdrawn directory supersedes pending detail and cannot be restored by its old published response', async () => {
  let release
  let gets = 0
  const sample = CAMPUS_SERVICE_MATERIALS[0]
  const state = createMaterialsState({
    mode: 'cloud',
    listPublished: async () => ({ items: [], hasMore: false }),
    get: async () => {
      gets += 1
      if (gets === 1)
        return new Promise(resolve => release = resolve)
      return { state: 'withdrawn' }
    },
  })
  const pending = state.detail(sample.id)
  await state.refresh()
  release({ state: 'published', material: sample })
  assert.deepEqual(await pending, { state: 'withdrawn' })
  assert.equal(gets, 2)
  assert.equal(state.items.value.length, 0)
})

test('a directory read started earlier cannot replace a later certified edit with its older revision', async () => {
  let release
  const sample = CAMPUS_SERVICE_MATERIALS[0]
  const latest = { ...sample, revision: 2, content: { ...sample.content, openingText: '临时开放安排以现场为准' } }
  const state = createMaterialsState({
    mode: 'cloud',
    listPublished: () => new Promise(resolve => release = resolve),
    get: async () => ({ state: 'published', material: latest }),
  })
  const pending = state.refresh()
  await state.detail(sample.id)
  release({ items: [sample], hasMore: false })
  await pending
  assert.equal(state.items.value[0].revision, 2)
  assert.equal(state.services.value[0].openingText, latest.content.openingText)
})

test('a newer same-ID detail read forces an earlier response to reconfirm rather than publish an older edit', async () => {
  let release
  let gets = 0
  const sample = CAMPUS_SERVICE_MATERIALS[0]
  const latest = { ...sample, revision: 3 }
  const published = []
  const state = createMaterialsState({
    mode: 'cloud',
    get: async () => {
      gets += 1
      if (gets === 1)
        return new Promise(resolve => release = resolve)
      return { state: 'published', material: latest }
    },
  })
  const older = state.detail(sample.id, result => published.push(result.material.revision))
  await state.detail(sample.id, result => published.push(result.material.revision))
  release({ state: 'published', material: { ...sample, revision: 2 } })
  await older
  assert.deepEqual(published, [3, 3])
  assert.equal(state.items.value[0].revision, 3)
})

test('accepting a re-confirmed newer detail also invalidates the other read from the same generation', async () => {
  const replies = []
  const sample = CAMPUS_SERVICE_MATERIALS[0]
  const published = []
  const state = createMaterialsState({
    mode: 'cloud',
    get: () => new Promise(resolve => replies.push(resolve)),
  })
  const a = state.detail(sample.id, result => published.push(result.material.revision))
  const b = state.detail(sample.id, result => published.push(result.material.revision))
  replies[0]({ state: 'published', material: { ...sample, revision: 1 } })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(replies.length, 3)
  replies[2]({ state: 'published', material: { ...sample, revision: 3 } })
  await a
  replies[1]({ state: 'published', material: { ...sample, revision: 2 } })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(replies.length, 4)
  replies[3]({ state: 'published', material: { ...sample, revision: 3 } })
  await b
  assert.deepEqual(published, [3, 3])
  assert.equal(state.items.value[0].revision, 3)
})
