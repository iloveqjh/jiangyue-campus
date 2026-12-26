/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { daysOf, freeSlots, groupSlots, prefillMarks, publicGroupSlots, rangeIssue, templateGroups, templateSlots, tiles, windows } = await import('../src/pages/availability/slots.ts')
const { collectReply, inviteCode, newPoll, nextBallot, parseInvite, pollResults, replyCode } = await import('../src/pages/availability/poll.ts')
const { approvedSnapshot, officialRoomRows } = await import('../src/utils/availability-public.ts')
const { readActivityChoice, saveActivityChoice, takeActivityChoice } = await import('../src/utils/activity-choice.ts')
const range = { date: '2026-12-02', through: '2026-12-02', start: '13:00', end: '15:00', duration: 60 }
const raw = {
  schemaVersion: 1,
  termId: 'sample',
  campus: '试验校区',
  source: '合成测试',
  verifiedAt: '2026-12-01T00:00:00Z',
  validUntil: '2026-12-05T00:00:00Z',
  dateFrom: range.date,
  dateThrough: range.through,
  rooms: [{ id: 'r', name: '样本室', building: '样本楼', coverage: 'complete', completeDates: [range.date], busy: [{ date: range.date, start: '15:00', end: '16:00', kind: 'booking' }], open: [{ date: range.date, start: '13:00', end: '14:00' }, { date: range.date, start: '14:00', end: '15:00' }], selfStudy: true }],
  groups: [{ id: 'g', grade: '试验级', major: '专业甲', name: '教学组乙', coverage: 'complete', busy: [{ date: range.date, start: '13:00', end: '13:40', kind: 'temporary' }] }],
}
const now = Date.parse('2026-12-02T00:00:00Z')

test('连续活动保留非半点开课边界，跨越午休和冲突的时段不能整段入选', () => {
  assert.deepEqual(freeSlots(range, new Map([[range.date, [{ start: '13:00', end: '13:10' }, { start: '14:10', end: '15:00' }]]])), [{ date: range.date, start: '13:10', end: '14:10' }])
  assert.notEqual(rangeIssue({ ...range, through: '2026-12-10' }), '')
  assert.notEqual(rangeIssue({ ...range, date: '2026-02-30' }), '')
})
test('三类教学组取实际日期与当周，缺资料保留清楚来源', () => {
  const wide = { ...range, end: '17:00' }
  assert.equal(groupSlots(wide, ['art', 'tech']).candidates[0].start, '14:30')
  assert.deepEqual(groupSlots(wide, ['art', 'tech']).commonRanges, [{ date: range.date, start: '14:30', end: '17:00' }])
  assert.deepEqual(groupSlots({ ...wide, start: '12:00' }, ['art', 'tech']).commonRanges, [
    { date: range.date, start: '12:00', end: '13:00' },
    { date: range.date, start: '14:30', end: '17:00' },
  ])
  assert.equal(groupSlots({ ...wide, date: '2026-12-09', through: '2026-12-09' }, ['art', 'tech']).candidates[0].start, '13:00')
  assert.equal(groupSlots(wide, ['older']).candidates.length, 0)
  assert.equal(groupSlots(wide, ['art', 'older']).missing[0].id, 'older')
  assert.deepEqual(groupSlots(wide, ['art', 'older']).candidates, [])
  assert.deepEqual(groupSlots(wide, ['art', 'older']).commonRanges, [])
  assert.deepEqual(groupSlots(wide, ['art', 'unknown']).missing, [{ id: 'unknown', name: '未收录班组' }])
  assert.deepEqual(groupSlots(wide, ['art', 'unknown']).candidates, [])
  assert.equal(templateGroups.filter(g => g.profile.classId === 'law').length, 2)
  const template = templateGroups[0].id
  assert.equal(templateSlots({ ...range, date: '2027-06-01', through: '2027-06-01' }, [template]).candidates.length, 0)
  assert.deepEqual(templateSlots(wide, [template, 'unknown']).missing, [{ id: 'unknown', name: '未收录班组' }])
  assert.deepEqual(templateSlots(wide, [template, 'unknown']).candidates, [])
})
test('真实数据适配拒绝坏时段，按快照时效、整段开放、部分覆盖计算；不读私有源', () => {
  assert.ok(approvedSnapshot(raw))
  assert.equal(approvedSnapshot({ ...raw, validUntil: 'tomorrow' }), undefined)
  const room = (a, b, t = now, snapshot = raw) => officialRoomRows(snapshot, range.date, a, b, t)[0]
  assert.equal(room('13:30', '15:00').selfStudy, true)
  assert.equal(room('14:30', '15:30').state, 'busy')
  assert.equal(room('12:30', '13:30').state, 'closed')
  assert.equal(room('13:00', '14:00', Date.parse(raw.validUntil)).state, 'unknown')
  assert.equal(room('13:00', '14:00', now, { ...raw, rooms: [{ ...raw.rooms[0], coverage: 'partial', completeDates: [] }] }).state, 'unknown')
  assert.equal(publicGroupSlots(raw, range, ['g'], now).candidates[0].start, '13:40')
  assert.deepEqual(publicGroupSlots({ ...raw, groups: [{ ...raw.groups[0], coverage: 'partial' }] }, range, ['g'], now).candidates, [])
  assert.deepEqual(publicGroupSlots(raw, range, ['g'], Date.parse(raw.validUntil)).candidates, [])
  assert.deepEqual(publicGroupSlots(raw, range, ['g', 'unlisted', 'unlisted'], now), { commonRanges: [], candidates: [], missing: [{ id: 'unlisted', name: '未收录班组' }], uncoveredDates: [] })
  assert.deepEqual(publicGroupSlots({ ...raw, groups: [...raw.groups, { ...raw.groups[0], id: 'second', coverage: 'partial' }] }, range, ['g', 'second'], now).candidates, [])
  assert.deepEqual(publicGroupSlots(raw, range, ['g', 'g'], now), publicGroupSlots(raw, range, ['g'], now))
})
test('共同空档保留非半点边界，重叠忙段不会打开假的空档', () => {
  const afternoon = { ...range, end: '17:00' }
  const busy = (start, end) => ({ date: range.date, start, end, kind: 'class' })
  const snapshot = { ...raw, groups: [
    { ...raw.groups[0], busy: [busy('15:45', '16:05'), busy('12:15', '13:10')] },
    { ...raw.groups[0], id: 'second', busy: [busy('15:30', '15:50'), busy('16:05', '16:20')] },
  ] }
  const { commonRanges, candidates } = publicGroupSlots(snapshot, afternoon, ['g', 'second'], now)
  assert.deepEqual(commonRanges, [{ date: range.date, start: '13:10', end: '15:30' }])
  assert.deepEqual(candidates, [
    { date: range.date, start: '13:10', end: '14:10' },
    { date: range.date, start: '13:30', end: '14:30' },
    { date: range.date, start: '14:00', end: '15:00' },
    { date: range.date, start: '14:30', end: '15:30' },
  ])
  assert.deepEqual(publicGroupSlots(snapshot, afternoon, ['g', 'second'], Date.parse(raw.validUntil)).commonRanges, [])
})
test('旧来源仍显示已知借用和关闭，缺单日覆盖时禁止确认开放', () => {
  const { completeDates: _completeDates, ...oldRoom } = raw.rooms[0]
  const closure = { date: range.date, start: '16:00', end: '17:00', kind: 'closure' }
  const legacy = approvedSnapshot({ ...raw, rooms: [{ ...oldRoom, busy: [...oldRoom.busy, closure] }] })
  assert.ok(legacy)
  const room = (start, end) => officialRoomRows(legacy, range.date, start, end, now)[0]
  assert.equal(room('14:00', '15:00').state, 'unknown')
  assert.match(room('14:00', '15:00').reason, /当天占用资料尚待核对/)
  assert.equal(room('14:00', '15:00').selfStudy, false)
  assert.equal(room('15:00', '16:00').state, 'busy')
  assert.equal(room('16:00', '17:00').state, 'closed')
})
test('学生快照拒绝各层多余字段与越界或重复的单日覆盖', () => {
  const baseRoom = raw.rooms[0]
  const baseGroup = raw.groups[0]
  const privateReceipt = { receiptId: 'synthetic-private' }
  const withRoom = room => ({ ...raw, rooms: [room] })
  const withGroup = group => ({ ...raw, groups: [group] })
  for (const extra of [
    { ...raw, ...privateReceipt },
    withRoom({ ...baseRoom, ...privateReceipt }),
    withRoom({ ...baseRoom, open: [{ ...baseRoom.open[0], ...privateReceipt }] }),
    withRoom({ ...baseRoom, busy: [{ ...baseRoom.busy[0], ...privateReceipt }] }),
    withGroup({ ...baseGroup, ...privateReceipt }),
    withGroup({ ...baseGroup, busy: [{ ...baseGroup.busy[0], ...privateReceipt }] }),
  ]) {
    assert.equal(approvedSnapshot(extra), undefined)
  }
  for (const completeDates of [[range.date, range.date], ['2026-02-30'], ['2026-12-03'], null]) {
    assert.equal(approvedSnapshot(withRoom({ ...baseRoom, completeDates })), undefined)
  }
  assert.equal(approvedSnapshot({ ...raw, dateThrough: '2026-12-03', coveredDates: ['2026-12-03'] }), undefined)
  assert.ok(approvedSnapshot(withRoom({ ...baseRoom, completeDates: [] })))
  assert.ok(approvedSnapshot({ ...raw, rooms: [] }))
  assert.equal(approvedSnapshot(null), undefined)
})
test('教室和班组的时段必须在快照覆盖日期内', () => {
  const lastDay = '2026-12-04'
  const sparse = { ...raw, dateThrough: lastDay, coveredDates: [range.date, lastDay] }
  const baseRoom = raw.rooms[0]
  const baseGroup = raw.groups[0]
  assert.ok(approvedSnapshot(sparse))

  for (const date of ['2026-12-03', '2026-12-05']) {
    const opening = { date, start: '13:00', end: '14:00' }
    const closure = { ...opening, kind: 'closure' }
    assert.equal(approvedSnapshot({ ...sparse, rooms: [{ ...baseRoom, open: [opening] }] }), undefined, `room.open ${date}`)
    assert.equal(approvedSnapshot({ ...sparse, rooms: [{ ...baseRoom, busy: [closure] }] }), undefined, `room.busy ${date}`)
    assert.equal(approvedSnapshot({ ...sparse, groups: [{ ...baseGroup, busy: [{ ...opening, kind: 'class' }] }] }), undefined, `group.busy ${date}`)
  }

  const closure = { date: lastDay, start: '13:00', end: '14:00', kind: 'closure' }
  const partiallyConfirmed = approvedSnapshot({ ...sparse, rooms: [{ ...baseRoom, coverage: 'partial', busy: [closure] }] })
  assert.ok(partiallyConfirmed)
  assert.equal(officialRoomRows(partiallyConfirmed, lastDay, '13:00', '14:00', now)[0].state, 'closed')
  assert.equal(officialRoomRows(partiallyConfirmed, lastDay, '14:00', '15:00', now)[0].state, 'unknown')
})
test('快照时点校验真实日历与有时区的标准时间', () => {
  for (const verifiedAt of [
    '2032-02-30T08:00:00+08:00',
    '2026-02-29T08:00Z',
    '0000-12-01T00:00Z',
    '2026-12-01T24:00Z',
    '2026-12-01T12:60Z',
    '2026-12-01T12:00:60Z',
    '2026-12-01T12:00:00.1234567Z',
    '2026-12-01T12:00:00',
    '2026-12-01T12:00:00+24:00',
  ]) {
    assert.equal(approvedSnapshot({ ...raw, verifiedAt, validUntil: '2033-01-01T00:00:00Z' }), undefined, verifiedAt)
  }
  assert.equal(approvedSnapshot({ ...raw, validUntil: '2026-12-32T00:00Z' }), undefined)
  assert.ok(approvedSnapshot({ ...raw, verifiedAt: '2032-02-29T08:00:00.123456+08:00', validUntil: '2032-02-29T01:00-09:30' }))
  assert.ok(approvedSnapshot({ ...raw, verifiedAt: '2026-12-01T00:00:00.000Z', validUntil: '2026-12-05T00:00Z' }))
})
test('学校资料只产生有覆盖日期内的完整活动时段，考试和调课均阻塞重叠区间', () => {
  const future = { date: '2026-12-02', through: '2026-12-05', start: '13:00', end: '16:00', duration: 60 }
  const exam = { kind: 'exam', date: '2026-12-03', start: '13:20', end: '14:10' }
  const closure = { kind: 'fixed', date: '2026-12-03', start: '15:10', end: '16:00' }
  const snap = { ...raw, dateFrom: '2026-12-03', dateThrough: '2026-12-04', coveredDates: ['2026-12-03'], groups: [{ ...raw.groups[0], busy: [exam, closure] }] }
  assert.deepEqual(publicGroupSlots(snap, future, ['g'], now), {
    commonRanges: [{ date: '2026-12-03', start: '14:10', end: '15:10' }],
    candidates: [{ date: '2026-12-03', start: '14:10', end: '15:10' }],
    missing: [],
    uncoveredDates: ['2026-12-02', '2026-12-04', '2026-12-05'],
  })
  assert.deepEqual(publicGroupSlots(snap, future, ['g'], Date.parse(raw.validUntil)).candidates, [])
  assert.equal(daysOf({ ...future, through: '2026-12-08' }).length, 7)
  assert.deepEqual(windows({ ...future, through: '2026-12-09' }), [])
  const everyDay = { ...future, start: '15:00', end: '16:00' }
  assert.equal(windows(everyDay).length, 4)
  assert.ok(windows(everyDay).every(slot => slot.start === '15:00' && slot.end === '16:00'))
})
test('本人预填扣除已发布的课和考试，缺日需要成员手填', () => {
  const lessons = new Map([[range.date, [{ start: '13:03', end: '13:24' }]]])
  const exams = [{ date: range.date, start: '13:40', end: '14:10' }, { date: '2026-12-03', start: '14:30', end: '15:00' }]
  assert.equal(prefillMarks(tiles(range), lessons, exams), '0001')
  assert.throws(() => prefillMarks(tiles({ ...range, through: '2026-12-03' }), lessons, exams), /自行确认/)
})
test('三份独立邀请整段计票，重复、旧答复、撤回、跨投票、过期与截止', () => {
  let p = newPoll(range, 3, now)
  const invitations = p.passes.map((_, i) => parseInvite(inviteCode(p, i), now))
  assert.equal(new Set(invitations.map(i => i.pass)).size, 3)
  const codes = ['1000', '1100', '0100'].map((v, i) => replyCode(invitations[i], 1, v))
  for (const code of codes) p = collectReply(p, code, now)
  assert.equal(collectReply(p, codes[0], now), p)
  assert.equal(pollResults(p).ranked.find(s => s.start === '13:00').count, 1)
  assert.equal(pollResults(p).pending, 0)
  p = collectReply(p, replyCode(invitations[1], 2, 'x'), now)
  assert.equal(pollResults(p).replied, 2)
  assert.equal(pollResults(p).pending, 1)
  assert.throws(() => collectReply(p, codes[1], now), /更新/)
  p = collectReply(p, replyCode(invitations[1], 3, '1111'), now)
  assert.equal(pollResults(p).replied, 3)
  assert.throws(() => collectReply(newPoll(range, 3, now), codes[0], now), /不匹配/)
  assert.throws(() => parseInvite(inviteCode(p, 0), p.expires), /过期/)
  assert.throws(() => collectReply({ ...p, closed: true }, codes[0], now), /截止/)
})
test('按北京时间最后一个完整时段的开始时间截止，旧版邀请码与已保存的投票也适用', () => {
  const query = { ...range, start: '13:10', end: '15:05' }
  const lastStart = Date.parse('2026-12-02T13:40:00+08:00')
  assert.throws(() => newPoll(query, 2, lastStart), /已过/)
  const p = newPoll(query, 2, lastStart - 1)
  assert.equal(p.expires, lastStart)
  const legacy = { ...p, expires: now + 7 * 86400000 }
  const invitation = inviteCode(legacy, 0)
  const invite = parseInvite(invitation, lastStart - 1)
  assert.equal(invite.expires, lastStart)
  assert.throws(() => parseInvite(invitation, lastStart), /过期/)
  const reply = replyCode(invite, 1, '111')
  const received = collectReply(legacy, reply, lastStart - 1)
  assert.throws(() => collectReply(legacy, reply, lastStart), /截止/)
  assert.equal(pollResults(received).ranked.length, 2)
})
test('跨日保留后一天，远期邀请仍最多开放七天', () => {
  const afternoon = Date.parse('2026-12-02T16:40:00+08:00')
  const p = newPoll({ ...range, through: '2026-12-03' }, 2, afternoon)
  assert.equal(p.expires, Date.parse('2026-12-03T14:00:00+08:00'))
  const future = newPoll({ ...range, date: '2026-12-28', through: '2026-12-28' }, 2, afternoon)
  assert.equal(future.expires, afternoon + 7 * 86400000)
})
test('重复生成沿用原答复码，旧窗口不能覆盖改答或撤回', () => {
  const p = newPoll(range, 2, now)
  const invite = parseInvite(inviteCode(p, 0), now)
  const first = nextBallot(undefined, undefined, '1100')
  const code = b => replyCode(invite, b.revision, b.marks)
  assert.equal(code(nextBallot(first, first, '1100')), code(first))
  const second = nextBallot(first, first, '0011')
  assert.equal(second.revision, 2)
  assert.throws(() => nextBallot(second, first, '1100'), /其他窗口/)
  const withdrawn = nextBallot(second, second, 'x')
  assert.throws(() => nextBallot(withdrawn, second, '0011'), /其他窗口/)
  assert.equal(nextBallot(withdrawn, withdrawn, 'x'), withdrawn)
  assert.equal(nextBallot(withdrawn, withdrawn, '0011').revision, 4)
})

test('参与人数只按已收且覆盖全时段的本人答复计算', () => {
  let p = newPoll(range, 3, now)
  const invitations = p.passes.map((_, i) => parseInvite(inviteCode(p, i), now))
  p = collectReply(p, replyCode(invitations[0], 1, '1000'), now)
  p = collectReply(p, replyCode(invitations[1], 1, '0100'), now)
  p = collectReply(p, replyCode(invitations[2], 1, '0000'), now)
  p.ballots.unissued = { revision: 1, marks: '1111' }
  assert.equal(pollResults(p).replied, 3)
  assert.ok(pollResults(p).ranked.every(slot => slot.count === 0))
  p = collectReply(p, replyCode(invitations[1], 2, '1100'), now)
  assert.equal(pollResults(p).ranked[0].count, 1)
})
test('按草稿回填；取走即清；新时间不残留旧房间', () => {
  const data = new Map()
  globalThis.uni = { getStorageSync: k => data.get(k), setStorageSync: (k, v) => data.set(k, v), removeStorageSync: k => data.delete(k) }
  try {
    const picked = { date: range.date, start: '13:00', end: '14:00', sample: true }
    saveActivityChoice('draft.A', { ...picked, room: { id: 'sample', name: '示例室' } })
    assert.equal(readActivityChoice('draft.B'), undefined)
    saveActivityChoice('draft.A', picked)
    assert.deepEqual(takeActivityChoice('draft.A'), picked)
    assert.equal(takeActivityChoice('draft.A'), undefined)
    assert.throws(() => saveActivityChoice('draft.A', { ...picked, end: '12:00' }), /无效/)
  }
  finally { delete globalThis.uni }
})
