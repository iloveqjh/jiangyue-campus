/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick } from 'vue'
import { byClass, compileComponent, dataModule, element, renderer } from './helpers/media-component-renderer.mjs'
import './helpers/app-loader.mjs'

const { buildings, defaultRoomQuery, sampleDate, sampleRoomResults, roomQueryIssue } = await import('../src/pages/rooms/room-data.ts')
const { readActivityChoice } = await import('../src/utils/activity-choice.ts')
const { default: Page } = await import(compileComponent('../src/pages/rooms/index.vue', {
  '../../components/CampusState.vue': compileComponent('../src/components/CampusState.vue'),
}))
const day = '2026-12-03'
const unverifiedDay = '2026-12-04'
const schoolRooms = {
  schemaVersion: 1,
  termId: 'synthetic',
  campus: '合成校区',
  source: '合成课表',
  verifiedAt: '2026-12-02T00:00:00+08:00',
  validUntil: '2026-12-04T15:00:01+08:00',
  dateFrom: sampleDate,
  dateThrough: unverifiedDay,
  coveredDates: [sampleDate, day],
  rooms: [
    { id: 's-study', name: '合成自习室', building: '合成楼', coverage: 'partial', completeDates: [day], selfStudy: true, busy: [], open: [
      { date: sampleDate, start: '08:00', end: '21:00' },
      { date: day, start: '08:00', end: '21:00' },
    ] },
    { id: 's-room', name: '合成教室', building: '合成楼', coverage: 'partial', completeDates: [day], selfStudy: false, busy: [
      { date: sampleDate, start: '08:00', end: '21:00', kind: 'closure' },
      { date: day, start: '14:00', end: '15:00', kind: 'temporary' },
    ], open: [{ date: day, start: '08:00', end: '21:00' }] },
    { id: 's-unverified', name: '合成待核室', building: '合成楼', coverage: 'partial', completeDates: [], selfStudy: true, busy: [], open: [] },
  ],
  groups: [],
}
const adapter = new URL('../src/utils/availability-public.ts', import.meta.url).href
const { default: SchoolPage } = await import(compileComponent('../src/pages/rooms/index.vue', {
  '../../components/CampusState.vue': compileComponent('../src/components/CampusState.vue'),
  '../../utils/availability-public': dataModule(`import {approvedSnapshot as parse} from ${JSON.stringify(adapter)}
    export {officialRoomRows} from ${JSON.stringify(adapter)}
    export const approvedSnapshot = () => parse(${JSON.stringify(schoolRooms)})`),
}))
const base = { date: sampleDate, start: '14:00', end: '15:00' }
const room = (id, start, end) => sampleRoomResults({ date: sampleDate, start, end }).find(item => item.id === id)

test('默认一小时查询使用北京时间，午夜前滚到次日早晨', () => {
  const at = instant => defaultRoomQuery(Date.parse(instant))
  assert.deepEqual(at('2026-12-02T22:44:59+08:00'), { date: sampleDate, start: '22:45', end: '23:45' })
  assert.deepEqual(at('2026-12-02T23:59:59+08:00'), { date: day, start: '08:00', end: '09:00' })
  assert.deepEqual(at('2026-12-03T00:00:00+08:00'), { date: day, start: '08:00', end: '09:00' })
  assert.deepEqual(at('2026-12-03T13:15:01+08:00'), { date: day, start: '13:30', end: '14:30' })
})

test('five occupation sources block even a minute of overlap; exact endpoints remain free', () => {
  for (const [id, start, end, source] of [
    ['sample-a101', '08:15', '08:31', '课程'],
    ['sample-a102', '09:59', '10:01', '临时调动'],
    ['sample-a101', '12:59', '15:00', '固定调动'],
    ['sample-a102', '12:00', '14:01', '考试'],
    ['sample-a101', '16:59', '18:00', '借用'],
  ]) {
    const result = room(id, start, end)
    assert.equal(result.status, 'occupied')
    assert.ok(result.detail.includes(source))
  }
  const clear = room('sample-a101', '13:00', '16:00')
  assert.equal(clear.status, 'available')
  assert.equal(clear.detail, '连续时段 13:00–16:00')
  assert.match(room('sample-a101', '08:00', '17:30').detail, /课程.*固定调动.*借用/)
})

test('known conflicts, uncovered rooms and opening gaps give distinct outcomes', () => {
  const rows = sampleRoomResults(base)
  assert.deepEqual(rows.map(row => row.status), ['available', 'occupied', 'unknown', 'closed'])
  assert.equal(room('sample-b201', '09:00', '10:00').status, 'occupied')
  assert.equal(room('sample-b202', '11:00', '16:00').status, 'closed')
  assert.equal(room('sample-b202', '08:00', '12:00').detail, '连续时段 08:00–12:00')
  assert.equal(room('sample-b202', '15:00', '18:00').detail, '连续时段 15:00–18:00')
  assert.deepEqual(sampleRoomResults(base, buildings[2]).map(row => row.id), ['sample-b201', 'sample-b202'])
  assert.deepEqual(sampleRoomResults(base, '无此楼栋'), [])
})

test('outside the single covered date or with a malformed range no room is offered', () => {
  const uncovered = sampleRoomResults({ ...base, date: '2026-12-03' })
  assert.equal(uncovered.length, 4)
  assert.ok(uncovered.every(row => row.status === 'unknown'))
  for (const change of [{ date: '2026-02-30' }, { end: '14:00' }, { start: '16:00' }, { start: '99:00' }]) {
    assert.ok(roomQueryIssue({ ...base, ...change }))
    assert.deepEqual(sampleRoomResults({ ...base, ...change }), [])
  }
})

async function page(t, query, component = Page) {
  const host = element('root')
  const app = renderer.createApp(component)
  app.component('picker', { setup: (_, { slots }) => () => h('picker', null, slots.default?.()) })
  app.mount(host)
  const instance = app._instance
  const fire = (name, data) => instance[name].forEach(hook => hook(data))
  t.after(() => {
    fire('onUnload')
    app.unmount()
  })
  fire('onLoad', query)
  await nextTick()
  return { host, state: instance.setupState, fire }
}

test('official entrance and draft deep links await explicit sample selection', async (t) => {
  const { host, state } = await page(t, { ...base, draft: 'wall-local' })
  assert.equal(state.rows.length, 0)
  assert.ok(byClass(host, 'campus-state'))
  byClass(host, 'ny-button-secondary').props.onClick()
  await nextTick()
  assert.equal(state.rows.length, 4)
  assert.ok(byClass(host, 'room-row'))
  byClass(host, 'sample-bar').children.find(node => node.tag === 'button').props.onClick()
  await nextTick()
  assert.equal(state.rows.length, 0)
})

test('an activity keeps its original interval when the empty school query switches to a sample', async (t) => {
  for (const date of [sampleDate, '2026-12-03']) {
    const original = { date, start: '13:00', end: '14:00' }
    const { state } = await page(t, { ...original, from: 'availability', draft: 'unchanged-slot' })
    state.showSample()
    assert.deepEqual(state.query, original)
    assert.equal(state.locked, true)
    assert.equal(state.rows.some(row => row.status === 'available'), date === sampleDate)
    state.sample = false
    state.showSample()
    assert.deepEqual(state.query, original)
  }
  const { state } = await page(t, {})
  state.showSample()
  assert.deepEqual(state.query, base)
  assert.equal(state.locked, false)
})

test('only a covered room can fill this draft; return skips the comparison page when needed', async (t) => {
  const store = new Map()
  const back = []
  const notices = []
  const previous = globalThis.uni
  t.after(() => {
    globalThis.uni = previous
  })
  globalThis.uni = {
    setStorageSync: (key, value) => store.set(key, value),
    getStorageSync: key => store.get(key),
    showToast: value => notices.push(value.title),
    navigateBack: value => back.push(value.delta),
  }
  for (const [from, delta] of [['direct', 1], ['availability', 2]]) {
    const draft = `draft-${from}`
    const { state } = await page(t, { ...base, draft, sample: '1', from })
    for (const id of ['sample-a102', 'sample-b201', 'sample-b202', 'missing'])
      state.chooseRoom(id)
    assert.equal(readActivityChoice(draft), undefined)
    state.chooseRoom('sample-a101')
    assert.deepEqual(readActivityChoice(draft), { ...base, room: { id: 'sample-a101', name: '示例 A 楼 101' }, sample: true })
    assert.equal(back.at(-1), delta)
  }
  const { state } = await page(t, { ...base, draft: 'write-error', sample: '1' })
  globalThis.uni.setStorageSync = () => {
    throw new Error('storage full')
  }
  state.chooseRoom('sample-a101')
  assert.deepEqual(back, [1, 2])
  assert.deepEqual(notices, ['未能保存地点，请重试'])
})

test('关闭日、实际调课占用、可带回候选和已核自习各自独立', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-12-03T12:00:00+08:00') })
  const { fire, state } = await page(t, base, SchoolPage)
  fire('onShow')
  assert.deepEqual(state.rows.map(r => r.status), ['unknown', 'closed', 'unknown'])
  assert.match(state.rows[0].detail, /当天占用资料尚待核对/)
  assert.match(state.rows[1].detail, /临时关闭/)
  state.changeQuery('date', day)
  assert.deepEqual(state.rows.map(r => r.status), ['available', 'occupied', 'unknown'])
  assert.equal(state.rows[0].selfStudy, true)
  assert.match(state.rows[1].detail, /临时调课/)
  assert.match(state.rows[2].detail, /当天占用资料尚待核对/)
  state.changeQuery('start', '15:00')
  state.changeQuery('end', '16:00')
  assert.equal(state.rows[1].status, 'available')
  assert.equal(state.rows[1].selfStudy, false)
  assert.match(state.rows[1].detail, /自习开放待确认/)
  state.changeQuery('date', unverifiedDay)
  assert.ok(state.rows.every(r => r.status === 'unknown'))
})

test('打开的页面随快照生效与到期显示或取消草稿候选', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse(schoolRooms.verifiedAt) - 1000 })
  const { fire, host, state } = await page(t, { ...base, date: day, draft: 'expiry' }, SchoolPage)
  fire('onShow')
  assert.ok(state.rows.every(r => r.status === 'unknown'))
  state.changeQuery('start', '13:00')
  assert.equal(state.query.start, '14:00')
  t.mock.timers.tick(1000)
  await nextTick()
  assert.equal(state.rows[0].status, 'available')
  const candidate = byClass(byClass(host, 'room-row'), 'text-action')
  assert.ok(candidate)
  t.mock.timers.tick(Date.parse(schoolRooms.validUntil) - Date.now())
  await nextTick()
  assert.ok(state.rows.every(r => r.status === 'unknown' && !r.selfStudy))
  assert.equal(byClass(byClass(host, 'room-row'), 'text-action'), undefined)
})

test('默认范围在前台滚动，后台回到页面重算，退出示例恢复校方条件', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-12-02T22:44:00+08:00') })
  const { fire, state } = await page(t, {}, SchoolPage)
  fire('onShow')
  assert.deepEqual(state.query, { date: sampleDate, start: '22:45', end: '23:45' })
  t.mock.timers.tick(16 * 60_000)
  assert.deepEqual(state.query, { date: day, start: '08:00', end: '09:00' })
  const checkTime = state.checkedAt
  fire('onHide')
  t.mock.timers.tick(12 * 3600000)
  assert.equal(state.checkedAt, checkTime)
  fire('onShow')
  assert.deepEqual(state.query, { date: day, start: '11:00', end: '12:00' })
  state.changeQuery('start', '10:30')
  state.changeBuilding({ detail: { value: 1 } })
  const official = state.query
  state.showSample()
  state.changeQuery('date', sampleDate)
  state.changeBuilding({ detail: { value: 2 } })
  state.exitSample()
  assert.deepEqual(state.query, official)
  assert.equal(state.building, '合成楼')
})
