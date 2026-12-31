/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { computed, effectScope, nextTick, ref } from 'vue'
import { mountSetup } from './helpers/mount-setup.mjs'
import './helpers/app-loader.mjs'

register('./helpers/store-integration-loader.mjs', import.meta.url)
const { agendaKey, calendarOptions, calendarReceiptState, changePersonal, readBook, receiptKey, receiptStamp, savePersonal, writePhoneCalendar } = await import('../src/pages/agenda/local.ts')
const { useAgendaSchedule } = await import('../src/pages/agenda/useAgendaSchedule.ts')
const { agendaStorageKey, confirmedAgendaStorageKey, readUpcomingPersonal } = await import('../src/services/agenda/local-book.ts')
const { activityRow, agendaOwner, eventSchedule, followedRows } = await import('../src/services/agenda/sources.ts')
const { useAcademicSession } = await import('../src/stores/academic-preview-session.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { default: Agenda } = await import('../src/pages/agenda/index.vue')
const { default: Calendar } = await import('../src/pages/calendar/index.vue')
const { default: Timetable } = await import('../src/pages/timetable/index.vue')
const { default: Availability } = await import('../src/pages/availability/index.vue')
const { default: VotePanel } = await import('../src/pages/availability/VotePanel.vue')
const { tiles } = await import('../src/pages/availability/slots.ts')
const { collectReply, inviteCode, newPoll, parseInvite, pollResults, replyCode } = await import('../src/pages/availability/poll.ts')
const future = '2097-04-13'
const sample = { title: '归还图书', date: future, time: '14:20', place: '图书馆' }
const post = { id: 'abc', type: 'activity', content: '读书会', location: 'A座', status: 'upcoming', eventTime: `${future} 14:00–15:00` }
function fixture(t) {
  const db = new Map()
  const nav = []
  setActivePinia(createPinia())
  globalThis.uni = { getStorageSync: key => structuredClone(db.get(key) ?? ''), setStorageSync: (key, value) => db.set(key, structuredClone(value)), navigateTo: ({ url }) => nav.push(url), showModal: async () => ({ confirm: true }) }
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  globalThis.__campusTestMaterialsRepository = { mode: 'local', listPublished: async () => ({ items: [] }) }
  function page(component) {
    const hooks = {}
    globalThis.__campusTestHooks = hooks
    const scope = effectScope()
    const view = mountSetup(scope, () => component.setup({}, { expose() {} }))
    t.after(() => {
      hooks.onUnload?.()
      scope.stop()
    })
    return { view, hooks }
  }
  return { db, nav, page }
}

test('事项完成写入失败保持未完成，重试成功可立即恢复', async (t) => {
  const { hooks, view } = fixture(t).page(Agenda)
  hooks.onLoad({ date: future })
  hooks.onShow()
  await view.refresh()
  view.startEdit()
  view.form.value = { ...sample }
  view.save()
  const item = () => view.book.value.items[0]
  const done = () => view.daysRows.value.find(row => row.id === item().id).done
  const fail = t.mock.method(globalThis.uni, 'setStorageSync', () => {
    throw new Error('quota')
  })
  view.mark(item())
  assert.ok(!done())
  assert.doesNotMatch(view.note.value, /已完成/)
  fail.mock.restore()
  view.mark(item())
  assert.equal(done(), true)
  view.mark(item())
  assert.equal(done(), false)
})

test('personal items persist, reject stale edits and isolate accounts', (t) => {
  const { db } = fixture(t)
  const a = agendaKey('qa', agendaOwner('cloud', 'active', 'alice', false, undefined, null))
  const b = agendaKey('qa', agendaOwner('cloud', 'active', 'bob', false, undefined, null))
  assert.notEqual(a, b)
  assert.equal(agendaOwner('cloud', 'unknown', 'old', true, undefined, null), '')
  const original = savePersonal(a, sample).items[0]
  const changed = savePersonal(a, { ...sample, time: '', date: '2097-04-14' }, original).items[0]
  assert.equal(changed.time, '')
  assert.equal(changed.id, original.id)
  assert.deepEqual(readBook(b).items, [])
  assert.throws(() => savePersonal(a, sample, original), /变化/)
  assert.throws(() => savePersonal(a, { ...sample, date: '2097-02-29' }), /日期/)
  const done = changePersonal(a, changed, false).items[0]
  assert.equal(done.done, true)
  assert.deepEqual(changePersonal(a, done, true).items, [])
  db.set(a, { items: 'bad' })
  assert.throws(() => savePersonal(a, sample), /保留/)
  assert.deepEqual(db.get(a), { items: 'bad' })
})

test('home reads one upcoming personal item from the current existing book', (t) => {
  const { db } = fixture(t)
  const community = { backendEnvironment: 'qa', backendMode: 'cloud', accountState: 'active', currentUser: { id: 'alice' } }
  const academic = { school: false, student: null }
  const key = agendaStorageKey(community, academic, { identity: null })
  assert.equal(key, agendaKey('qa', 'community:alice'))
  const items = [
    { ...sample, id: 'yesterday', date: '2097-04-12', done: false },
    { ...sample, id: 'done', time: '', done: true },
    { ...sample, id: 'tomorrow', date: '2097-04-14', done: false },
    { ...sample, id: 'timed', time: '08:00', done: false },
    { ...sample, id: 'all-day', time: '', done: false },
    { ...sample, id: 'same-time', time: '08:00', done: false },
  ]
  db.set(key, { items, activities: ['community-activity'], exports: {} })
  assert.deepEqual(readUpcomingPersonal(key, future), { id: 'all-day', title: sample.title, date: future, time: '' })
  assert.deepEqual(readBook(key).items, items)
  changePersonal(key, readBook(key).items[4], false)
  assert.equal(readUpcomingPersonal(key, future).id, 'timed')
  savePersonal(key, { ...sample, date: '2097-04-15' }, readBook(key).items[3])
  assert.equal(readUpcomingPersonal(key, future).id, 'same-time')
  assert.equal(readUpcomingPersonal(key, '2097-04-14').id, 'tomorrow')
  assert.equal(readUpcomingPersonal(agendaStorageKey({ ...community, currentUser: { id: 'bob' } }, academic, { identity: null }), future), undefined)
  assert.equal(agendaStorageKey({ ...community, accountState: 'unknown' }, academic, { identity: null }), '')
  const known = { ...community, loaded: true, ownDataBusy: false }
  const account = { identity: null, checking: false, submitting: false, statusIssue: '' }
  assert.equal(confirmedAgendaStorageKey(known, academic, account), key)
  assert.equal(confirmedAgendaStorageKey({ ...known, loaded: false }, academic, account), '')
  assert.equal(confirmedAgendaStorageKey({ ...known, backendMode: 'local', accountState: 'deleting' }, academic, account), '')
  assert.equal(confirmedAgendaStorageKey(known, academic, { ...account, checking: true }), '')
})

test('calendar uses Beijing Unix seconds and distinguishes denial, expiry and platform acceptance', async (t) => {
  fixture(t)
  const row = { ...sample, id: 'one', label: '个人事项' }
  const options = calendarOptions(row, 10, 0)
  assert.equal(new Date(options.startTime * 1000).toISOString().slice(11, 16), '06:20')
  assert.equal(options.alarmOffset, 600)
  assert.equal(calendarOptions({ ...row, time: '' }, -1, 0).alarm, false)
  assert.equal(calendarOptions({ ...row, time: '' }, 900, 0).alarmOffset, 54000)
  assert.throws(() => calendarOptions(row, 10, options.startTime * 1000), /已过/)
  assert.throws(() => calendarOptions({ ...row, demo: true }, 10), /不能/)
  assert.throws(() => writePhoneCalendar(row, 10), /手机微信/)
  let accepted
  globalThis.wx = { addPhoneCalendar: options => options.fail({ errMsg: 'auth deny' }) }
  t.after(() => {
    delete globalThis.wx
  })
  await assert.rejects(writePhoneCalendar(row, 10), /已保留/)
  globalThis.wx.addPhoneCalendar = (request) => {
    accepted = request
    request.success()
  }
  await writePhoneCalendar(row, 10)
  assert.equal(accepted.location, row.place)
  assert.equal(accepted.alarmOffset, 600)
})

test('calendar omits absent optional fields and preserves explicit lesson times', async (t) => {
  fixture(t)
  const request = { ...sample, id: 'one', label: '个人事项', place: '' }
  const point = calendarOptions(request, 0, 0)
  assert.equal('endTime' in point, false)
  assert.equal('location' in point, false)
  const course = calendarOptions({ ...request, end: '15:00' }, 10, 0)
  assert.equal(course.endTime - course.startTime, 40 * 60)
  assert.throws(() => calendarOptions({ ...request, exportable: false }, 0, 0), /不能/)
  let calls = 0
  globalThis.wx = {
    addPhoneCalendar() {
      calls++
      throw new Error('device-specific implementation detail')
    },
  }
  t.after(() => {
    delete globalThis.wx
  })
  await assert.rejects(writePhoneCalendar(request, 0), /系统日历是否可用/)
  assert.equal(calls, 1)
})

async function futureAgenda(t) {
  const { hooks, view } = fixture(t).page(Agenda)
  hooks.onLoad({ date: future })
  hooks.onShow()
  await view.refresh()
  savePersonal(view.scope.value, { ...sample, note: '私人备忘不写入' })
  await view.refresh()
  const row = view.daysRows.value.find(item => item.title === sample.title)
  return { view, row, hooks }
}

test('near-start calendar export offers a valid default and never changes an expired choice silently', async (t) => {
  const { row, view } = await futureAgenda(t)
  const writes = []
  globalThis.wx = {
    addPhoneCalendar(request) {
      writes.push(request)
      request.success()
    },
  }
  t.after(() => {
    delete globalThis.wx
  })
  const start = calendarOptions(row, 0, 0).startTime * 1000
  const now = t.mock.method(Date, 'now', () => start - 601000)
  view.selectExport(row)
  assert.equal(view.leadIndex.value, 2)
  now.mock.mockImplementation(() => start - 300000)
  await view.exportRow(row)
  assert.equal(writes.length, 0)
  assert.match(view.note.value, /提醒时间已过/)
  assert.equal(view.exportId.value, row.id)
  assert.equal(view.leadIndex.value, 1)
  view.selectExport(row)
  assert.equal(view.leadIndex.value, 1)
  await view.exportRow(row)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].alarmOffset, 0)
  assert.equal(writes[0].alarm, true)
})

test('failed native write offers a user-initiated copy without notes, fake receipts or stale actions', async (t) => {
  const { row, view, hooks } = await futureAgenda(t)
  const copied = []
  uni.showToast = () => {}
  uni.setClipboardData = (request) => {
    copied.push(request.data)
    request.success()
  }
  view.selectExport(row)
  await view.exportRow(row)
  assert.match(view.note.value, /手机微信/)
  assert.equal(view.copyableId.value, row.id)
  assert.deepEqual(copied, [])
  await view.copyCalendarDetails({ ...row, title: '旧标题' })
  assert.deepEqual(copied, [])
  await view.copyCalendarDetails(row)
  assert.deepEqual(copied, ['归还图书\n2097-04-13 14:20\n图书馆\n提醒：提前 10 分钟'])
  assert.deepEqual(readBook(view.scope.value).exports, {})
  hooks.onHide()
  assert.equal(view.copyableId.value, '')
  await view.copyCalendarDetails(row)
  assert.equal(copied.length, 1)
})

test('calendar cancellation and a late native failure never expose the manual action', async (t) => {
  const { row, view, hooks } = await futureAgenda(t)
  globalThis.wx = { addPhoneCalendar: request => request.fail({ errMsg: 'addPhoneCalendar:fail cancel' }) }
  t.after(() => {
    delete globalThis.wx
  })
  view.selectExport(row)
  await view.exportRow(row)
  assert.equal(view.copyableId.value, '')
  let reject
  globalThis.wx.addPhoneCalendar = request => reject = request.fail
  view.selectExport(row)
  const task = view.exportRow(row)
  hooks.onHide()
  reject({})
  await task
  assert.equal(view.copyableId.value, '')
  assert.equal(view.note.value, '')
})

test('manual activity copy rechecks the source and refuses an event that was just cancelled', async (t) => {
  const f = fixture(t)
  let copied = 0
  uni.setClipboardData = (request) => {
    copied++
    request.success()
  }
  uni.showToast = () => {}
  const repository = globalThis.__campusTestCommunityRepository
  repository.getPost = async () => post
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({ activityId: post.id })
  hooks.onShow()
  await view.refresh()
  view.toggleActivity(post.id, true)
  const row = view.daysRows.value.find(item => item.id === 'activity:abc')
  view.selectExport(row)
  await view.exportRow(row)
  assert.equal(view.copyableId.value, row.id)
  repository.getPost = async () => ({ ...post, status: 'cancelled' })
  await view.copyCalendarDetails(row)
  assert.equal(copied, 0)
  assert.match(view.note.value, /活动已失效/)
  assert.equal(view.copyableId.value, '')
})

test('calendar write failure offers the matching permission settings only after a user action', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({ date: future })
  hooks.onShow()
  await view.refresh()
  savePersonal(view.scope.value, sample)
  await view.refresh()
  const row = view.daysRows.value.find(item => item.title === sample.title)

  const opened = []
  let systemDenied = true
  let miniProgramDenied = true
  let message = 'addPhoneCalendar:fail'
  let writes = 0
  let miniProgramQueries = 0
  globalThis.wx = {
    addPhoneCalendar(request) {
      writes++
      request.fail({ errMsg: message })
    },
    getAppAuthorizeSetting: () => ({ phoneCalendarAuthorized: systemDenied ? 'denied' : 'authorized' }),
    getSetting(request) {
      miniProgramQueries++
      request.success({ authSetting: { 'scope.addPhoneCalendar': !miniProgramDenied } })
    },
    openAppAuthorizeSetting: () => opened.push('phone'),
    openSetting: () => opened.push('mini-program'),
  }
  t.after(() => {
    delete globalThis.wx
  })

  view.selectExport(row)
  await view.exportRow(row)
  assert.match(view.note.value, /手机系统未允许微信使用日历/)
  assert.equal(view.calendarPermission.value.settings, 'system')
  assert.equal(miniProgramQueries, 0)
  assert.deepEqual(opened, [])
  view.openCalendarPermissionSettings()
  assert.deepEqual(opened, ['phone'])

  systemDenied = false
  view.selectExport(row)
  await view.exportRow(row)
  assert.match(view.note.value, /小程序没有日历权限/)
  assert.equal(view.calendarPermission.value.settings, 'mini-program')
  view.openCalendarPermissionSettings()
  assert.deepEqual(opened, ['phone', 'mini-program'])

  miniProgramDenied = false
  view.selectExport(row)
  await view.exportRow(row)
  assert.match(view.note.value, /系统日历是否可用/)
  assert.equal(view.calendarPermission.value, undefined)

  message = 'addPhoneCalendar:fail cancel'
  view.selectExport(row)
  await view.exportRow(row)
  assert.match(view.note.value, /已取消写入/)
  assert.equal(view.calendarPermission.value, undefined)
  assert.equal(writes, 4)
  assert.equal(miniProgramQueries, 2)
  assert.equal(readBook(view.scope.value).items.length, 1)
  assert.deepEqual(readBook(view.scope.value).exports, {})
})

test('source dates follow current version, omit pending, expired and ambiguous entries', () => {
  assert.equal(eventSchedule('下周三下午'), undefined)
  assert.equal(eventSchedule(`${future} 14:00–12:30`), undefined)
  assert.equal(activityRow({ ...post, status: 'ended' }), undefined)
  assert.equal(activityRow({ ...post, status: 'cancelled' }), undefined)
  assert.equal(activityRow({ ...post, feedMeta: { archivedAt: '2026-01-01' } }), undefined)
  assert.equal(activityRow({ ...post, eventTime: '2000-01-01' }), undefined)
  const moved = activityRow({ ...post, eventTime: '2097-04-14 09:15–10:15' })
  assert.equal(moved.id, activityRow(post).id)
  assert.equal(moved.date, '2097-04-14')
  const affair = { id: 'guide-a', title: '交表', deadline: future, verificationStatus: 'verified' }
  const rows = followedRows([affair, { ...affair, id: 'guide-b', verificationStatus: 'pending' }], [{ id: 'guide-a' }, { id: 'guide-b' }])
  assert.deepEqual(rows.map(row => [row.title, row.date, row.time]), [['交表', future, '']])
  assert.equal(followedRows([{ ...affair, deadline: '2097-04-13T23:15:00Z' }], [{ id: 'guide-a' }])[0].date, '2097-04-14')
})

test('calendar selects date, agenda reopens personal items and clears previous student on switch', async (t) => {
  const f = fixture(t)
  const calendar = f.page(Calendar)
  calendar.view.selectedDate.value = future
  calendar.view.openAgenda()
  assert.equal(f.nav.at(-1), `/pages/agenda/index?date=${future}`)
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({ date: future })
  hooks.onShow()
  await view.refresh()
  view.startEdit()
  view.form.value = { ...sample }
  view.save()
  assert.equal(view.daysRows.value[0].title, sample.title)
  hooks.onHide()
  hooks.onShow()
  await view.refresh()
  view.mark(view.book.value.items[0])
  assert.equal(view.daysRows.value[0].done, true)
  const session = useAcademicSession()
  session.bindDemo('a')
  await nextTick()
  assert.equal(view.book.value.items.length, 0)
  view.startEdit()
  view.form.value.title = '甲的个人事项'
  view.save()
  session.bindDemo('b')
  await nextTick()
  assert.equal(view.daysRows.value.some(row => row.title === '甲的个人事项'), false)
  session.unbindDemo()
  assert.equal(view.book.value.items[0].title, sample.title)
})

test('returning to an agenda draft preserves only the same account and still checks stale edits', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({ date: future })
  hooks.onShow()
  await view.refresh()
  view.startEdit()
  view.form.value = { ...sample }
  view.extraFields.value = true
  view.weekly.value = true
  view.repeatCount.value = 2
  hooks.onHide()
  assert.equal(view.form.value, undefined)
  hooks.onShow()
  await view.refresh()
  assert.deepEqual(view.form.value, sample)
  assert.equal(view.extraFields.value, true)
  view.save()
  view.save()
  assert.equal(view.book.value.items.length, 2)
  const item = view.book.value.items[0]
  view.startEdit(item)
  view.form.value.title = '未提交的新名称'
  hooks.onHide()
  savePersonal(view.scope.value, { ...sample, title: '另一窗口已更新' }, item)
  hooks.onShow()
  await view.refresh()
  view.save()
  assert.match(view.note.value, /变化/)
  assert.equal(view.form.value.title, '未提交的新名称')
  hooks.onHide()
  useAcademicSession().bindDemo('a')
  hooks.onShow()
  await view.refresh()
  assert.equal(view.form.value, undefined)
  assert.equal(view.editing.value, undefined)
})

test('activity is confirmed by id, joins once and disappears after losing access', async (t) => {
  const f = fixture(t)
  let visible = { ...post }
  globalThis.__campusTestCommunityRepository.getPost = async () => visible
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({ activityId: post.id })
  hooks.onShow()
  await view.refresh()
  assert.equal(view.requested.value.title, '读书会')
  view.toggleActivity(post.id, true)
  view.toggleActivity(post.id, true)
  assert.deepEqual(view.book.value.activities, [post.id])
  assert.equal(view.daysRows.value.filter(row => row.label === '校园活动').length, 1)
  visible = { ...post, eventTime: '2097-04-14 18:00', location: 'B座' }
  await view.refreshSources()
  assert.equal(view.daysRows.value.some(row => row.label === '校园活动'), false)
  view.setDate('2097-04-14')
  assert.equal(view.daysRows.value.find(row => row.label === '校园活动').place, 'B座')
  visible = undefined
  await view.refreshSources()
  assert.equal(view.daysRows.value.some(row => row.label === '校园活动'), false)
  assert.deepEqual(view.unavailable.value, [post.id])
  assert.doesNotMatch(JSON.stringify(readBook(view.scope.value)), /读书会|B座/)
})

test('the requested activity appears before slower saved activities and old requests stop on hide', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({})
  hooks.onShow()
  await view.refresh()
  const started = []
  const slow = Promise.withResolvers()
  globalThis.__campusTestCommunityRepository.getPost = async (id) => {
    started.push(id)
    if (id === post.id)
      return post
    await slow.promise
    return { ...post, id }
  }
  view.book.value.activities = ['old-1', 'old-2', 'old-3', 'old-4', post.id]
  view.requestedId.value = post.id
  const loading = view.refreshSources()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(started, [post.id, 'old-1', 'old-2', 'old-3'])
  assert.equal(view.requested.value.title, post.content)
  assert.equal(view.refreshing.value, true)
  hooks.onHide()
  slow.resolve()
  await loading
  assert.equal(started.includes('old-4'), false)
  assert.equal(view.requested.value, undefined)
  assert.deepEqual(Object.keys(view.activePosts.value), [])
})

test('week includes Monday to Sunday across New Year, preserving notes and completion after reopening', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({ date: '2027-01-01' })
  hooks.onShow()
  await view.refresh()
  for (const day of ['2026-12-27', '2026-12-28', '2027-01-03', '2027-01-04'])
    savePersonal(view.scope.value, { ...sample, date: day, note: ' 记得带证件。 ' })
  view.loadBook()
  view.setDate('2027-01-01', 'week')
  assert.deepEqual(view.weekDays.value.slice(0, 1), ['2026-12-28'])
  assert.equal(view.weekDays.value.at(-1), '2027-01-03')
  const items = view.daysRows.value.filter(row => row.done !== undefined)
  assert.deepEqual(items.map(row => row.date), ['2026-12-28', '2027-01-03'])
  view.mark(view.book.value.items.find(row => row.id === items[1].id))
  hooks.onHide()
  hooks.onShow()
  await view.refresh()
  const completed = view.daysRows.value.find(row => row.id === items[1].id)
  assert.equal(completed.note, '记得带证件。')
  assert.equal(completed.done, true)
  assert.equal(calendarOptions({ ...completed, done: false }, -1, 0).description, undefined)
  view.stepDay(1)
  assert.equal(view.weekDays.value[0], '2027-01-04')
  assert.equal(view.daysRows.value.some(row => row.id === completed.id), false)
  assert.throws(() => savePersonal(view.scope.value, { ...sample, note: '长'.repeat(301) }), /300/)
})

test('opening local lessons after a move targets the actual slot and keeps calendar receipts tied to the original lesson', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(Agenda)
  const from = '2097-04-08'
  const to = '2097-04-15'
  hooks.onLoad({ date: from })
  hooks.onShow()
  await view.refresh()
  const store = view.timetable
  store.createSemester({ semesterStartDate: from, totalWeeks: 3 })
  const id = store.addCourse({ name: '合成课程', weekday: 1, startSection: 1, endSection: 2, room: 'A', weeks: [1, 2] })
  const original = view.daysRows.value.find(row => row.title === '合成课程')
  const writes = []
  globalThis.wx = {
    addPhoneCalendar(request) {
      writes.push(request)
      request.success()
    },
  }
  t.after(() => {
    delete globalThis.wx
  })
  view.selectExport(original)
  await view.exportRow(original)
  assert.equal(writes.length, 1)
  store.setLocalOccurrenceAdjustment(id, from, { kind: 'move', date: to, startSection: 4, endSection: 5, room: 'B' })
  assert.equal(view.daysRows.value.some(row => row.title === original.title), false)
  view.setDate(to)
  const [other, moved] = view.daysRows.value.filter(row => row.title === original.title)
  view.openSource(moved.url)
  const timetable = f.page(Timetable)
  timetable.hooks.onLoad(Object.fromEntries(new URL(f.nav.at(-1), 'https://example.invalid').searchParams))
  assert.equal(timetable.view.detailCourse.value?.room, 'B')
  assert.equal(timetable.view.detailLocalOccurrence.value.originalDate, from)
  assert.equal(moved.id, original.id)
  assert.notEqual(other.id, original.id)
  assert.equal(calendarReceiptState(view.book.value, other), undefined)
  assert.equal(calendarReceiptState(view.book.value, moved), 'changed')

  // An older app may have recorded both the original and the adjusted projection.
  const prior = readBook(view.scope.value)
  prior.exports[receiptKey(`local-course:local-move:${from}:${id}:${to}`)] = receiptStamp(moved)
  f.db.set(view.scope.value, prior)
  view.loadBook()
  assert.equal(calendarReceiptState(view.book.value, moved), 'current')
  view.selectExport(moved)
  await view.exportRow(moved)
  assert.equal(writes.length, 1)
  store.undoLocalOccurrenceAdjustment(id, from)
  view.setDate(from)
  assert.equal(calendarReceiptState(view.book.value, view.daysRows.value.find(row => row.id === original.id)), 'current')
})

test('changing days within a week reuses the schedule while personal changes still update counts', () => {
  const title = '事项'
  const attended = ref([{ date: '2097-04-08', time: '08:00', title, done: false }])
  let lookups = 0
  const page = useAgendaSchedule({ timetableSource: 'legacy' }, { coursesOnDate: () => {
    lookups++
    return []
  } }, computed(() => attended.value), computed(() => true))
  page.date.value = '2097-04-08'
  assert.equal(page.daysRows.value[0].title, title)
  assert.equal(page.weekSummary.value[0].count, 1)
  page.date.value = '2097-04-09'
  assert.equal(page.daysRows.value.length, 0)
  assert.equal(lookups, 7)
  attended.value[0].done = true
  assert.equal(page.weekSummary.value[0].count, 0)
  page.date.value = '2097-04-15'
  assert.equal(page.weekSummary.value[0].day, '2097-04-15')
})

test('共同空档按北京时间在最后完整时段开始时切到次日，跨年离开后重算默认日期', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-12-31T15:59:59+08:00') })
  const { page } = fixture(t)
  const { hooks, view } = page(Availability)
  hooks.onLoad({})
  hooks.onShow()
  assert.equal(view.range.date, '2026-12-31')
  t.mock.timers.tick(1000)
  assert.deepEqual({ ...view.range }, { date: '2027-01-01', through: '2027-01-01', start: '13:00', end: '17:00', duration: 60 })
  hooks.onHide()
  t.mock.timers.tick(86400000)
  assert.equal(view.range.date, '2027-01-01')
  hooks.onShow()
  assert.equal(view.range.date, '2027-01-02')
  assert.equal(view.range.through, '2027-01-02')
})

test('夜间从首页查明天，课表带入日期和手选日期保留，模拟班组不算过期', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-10-25T19:46:00+08:00') })
  const { page } = fixture(t)
  const home = page(Availability)
  home.hooks.onLoad({})
  home.hooks.onShow()
  assert.equal(home.view.range.date, '2026-10-26')
  home.view.changeDay('date', '2026-10-25')
  home.hooks.onHide()
  t.mock.timers.tick(6 * 3600000)
  home.hooks.onShow()
  assert.equal(home.view.range.date, '2026-10-25')
  assert.equal(home.view.range.through, '2026-10-25')
  assert.equal(home.view.rangePast.value, true)
  const { view, hooks } = page(Availability)
  hooks.onLoad({ date: '2026-10-25' })
  hooks.onShow()
  view.toggle(view.groups.value[0].id)
  await nextTick()
  assert.equal(view.range.date, '2026-10-25')
  assert.equal(view.rangePast.value, true)
  const slot = view.groupResult.value.candidates.at(-1)
  view.choose(slot, 'template')
  assert.equal(view.picked.value.date, '2026-10-25')
  assert.equal(view.pickedPast.value, true)
  assert.equal(view.canAddToAgenda.value, false)
  hooks.onHide()
  t.mock.timers.tick(40 * 86400000)
  hooks.onShow()
  view.chooseData(true)
  assert.equal(view.rangePast.value, false)
})

test('共同空档切后台后仅标明已开始的选择，保留未来空档进入日程的能力', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-10-25T12:59:59+08:00') })
  const { page, nav } = fixture(t)
  const { hooks, view } = page(Availability)
  hooks.onLoad({})
  hooks.onShow()
  view.toggle(view.groups.value[0].id)
  await nextTick()
  const [first, next] = view.groupResult.value.candidates
  view.choose(first, 'template')
  assert.equal(view.canAddToAgenda.value, true)
  hooks.onHide()
  t.mock.timers.tick(1000)
  hooks.onShow()
  assert.equal(view.pickedPast.value, true)
  assert.equal(view.rangePast.value, false)
  view.openAgenda()
  assert.equal(nav.length, 0)
  view.choose(next, 'template')
  assert.equal(view.pickedPast.value, false)
  view.openAgenda()
  assert.match(nav.at(-1), /date=2026-10-25&from=availability&start=13:30&end=14:30/)
  t.mock.timers.tick(3 * 3600000)
  assert.equal(view.range.date, '2026-10-25')
  assert.equal(view.pickedPast.value, true)
  assert.equal(view.rangePast.value, true)
})

test('切换模拟班组和成员投票不覆盖活动草稿的时间范围', async (t) => {
  const { hooks, view } = fixture(t).page(Availability)
  hooks.onLoad({ date: future, start: '09:10', end: '11:20', draft: 'draft.A' })
  hooks.onShow()
  view.chooseData(true)
  view.changeDay('date', '2026-12-09')
  view.tab.value = 'poll'
  await nextTick()
  assert.deepEqual({ ...view.range }, { date: future, through: future, start: '09:10', end: '11:20', duration: 60 })
  view.tab.value = 'compare'
  view.toggle('art')
  assert.equal(view.groupResult.value.commonRanges[0].date, '2026-12-09')
  view.chooseData(false)
  assert.equal(view.range.date, future)
  assert.equal(view.draft.value, 'draft.A')
})

test('从成员卡重开可主动继续上次填报，换一份邀请、换号和过期不串票', async (t) => {
  const { db } = fixture(t)
  const now = Date.parse('2026-12-01T12:00:00+08:00')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const range = { date: '2026-12-02', through: '2026-12-02', start: '08:00', end: '09:00', duration: 60 }
  if (!('HTMLElement' in globalThis)) {
    globalThis.HTMLElement = class {}
    t.after(() => {
      delete globalThis.HTMLElement
    })
  }
  const original = newPoll(range, 2, now)
  const other = newPoll(range, 2, now)
  const panel = (scope, memberEntry = true) => {
    const lifetime = effectScope()
    t.after(() => lifetime.stop())
    return mountSetup(lifetime, () => VotePanel.setup({ scope, range, memberEntry }, { emit() {}, expose() {} }))
  }
  const first = panel('student-a')
  first.enter(inviteCode(original, 0))
  first.toggle(0)
  first.prepareReply()
  const code = first.output.value.code
  const saved = structuredClone(db)
  const again = panel('student-a')
  assert.equal(again.mode.value, 'member')
  again.changeMode('member')
  assert.equal(!!again.invite.value, false, '重复点成员页签不应带入旧票')
  assert.equal(again.output.value, undefined)
  assert.equal(again.canResume.value, true)
  assert.equal(panel('student-b').canResume.value, false)
  again.resumeInvite()
  assert.equal(again.invite.value.poll, original.id)
  assert.equal(again.marks.value, '10')
  assert.equal(again.output.value.code, code)
  assert.deepEqual(db, saved)
  const standard = panel('student-a', false)
  assert.equal(standard.mode.value, 'owner')
  standard.changeMode('member')
  assert.equal(standard.output.value.code, code)
  const fresh = panel('student-a')
  fresh.inviteDraft.value = inviteCode(other, 0)
  assert.equal(fresh.canResume.value, false)
  fresh.resumeInvite()
  fresh.changeMode('member')
  fresh.changeMode('owner')
  fresh.changeMode('member')
  assert.equal(fresh.invite.value, undefined)
  assert.equal(fresh.inviteDraft.value, inviteCode(other, 0))
  fresh.enter(fresh.inviteDraft.value)
  assert.equal(fresh.inviteDraft.value, '')
  assert.equal(fresh.invite.value.poll, other.id)
  assert.equal(fresh.marks.value, '00')
  assert.equal(fresh.output.value, undefined)
  assert.equal(fresh.canResume.value, false)
  const waiting = panel('student-a')
  assert.equal(waiting.canResume.value, true)
  await nextTick()
  t.mock.timers.tick(other.expires - now)
  assert.equal(waiting.canResume.value, false)
  assert.equal(panel('student-a').canResume.value, false)
})

test('只有明确的成员填报入口预选成员，不从链接接管投票或导入邀请码', async (t) => {
  const { page, nav } = fixture(t)
  for (const [query, tab, member] of [
    [{ mode: 'poll', role: 'member', code: 'ignored' }, 'poll', true],
    [{ mode: 'poll' }, 'poll', false],
    [{ mode: 'poll', role: 'invalid' }, 'poll', false],
    [{ role: 'member' }, 'compare', false],
  ]) {
    const { hooks, view } = page(Availability)
    hooks.onLoad(query)
    hooks.onShow()
    await nextTick()
    assert.equal(view.tab.value, tab)
    assert.equal(view.memberEntry.value, member)
    assert.equal(view.picked.value, undefined)
    hooks.onHide()
  }
  assert.equal(nav.length, 0)
})

test('选定空档只预填日程，未确认不写入，离开再回来保留编辑而不重复新建', async (t) => {
  const { page, nav } = fixture(t)
  const source = page(Availability)
  source.hooks.onLoad({ mode: 'poll' })
  source.hooks.onShow()
  await nextTick()
  source.view.choose({ date: future, start: '14:10', end: '15:10' }, 'member')
  source.view.openAgenda()
  const target = new URL(nav.at(-1), 'https://local.example')
  assert.equal(target.pathname, '/pages/agenda/index')
  const query = Object.fromEntries(target.searchParams)
  assert.deepEqual(query, { from: 'availability', date: future, start: '14:10', end: '15:10' })
  const { hooks, view } = page(Agenda)
  hooks.onLoad(query)
  hooks.onShow()
  await view.refresh()
  assert.deepEqual({ ...view.form.value }, { date: future, time: '14:10', title: '自习', note: '原选时段 14:10–15:10', place: '' })
  assert.equal(view.extraFields.value, true)
  assert.equal(readBook(view.scope.value).items.length, 0)
  view.form.value.title = '英语复习'
  hooks.onHide()
  hooks.onShow()
  await view.refresh()
  assert.equal(view.form.value.title, '英语复习')
  view.save()
  assert.equal(readBook(view.scope.value).items.length, 1)
  hooks.onHide()
  hooks.onShow()
  await view.refresh()
  assert.equal(view.form.value, undefined)
  assert.equal(view.daysRows.value.find(row => row.title === '英语复习')?.time, '14:10')
})

async function movedStudySlot(t, start, end) {
  const { hooks, view } = fixture(t).page(Agenda)
  const from = '2097-04-08'
  const store = view.timetable
  store.createSemester({ semesterStartDate: from, totalWeeks: 2 })
  const id = store.addCourse({ name: '合成电路实验', weekday: 1, startSection: 1, endSection: 2, weeks: [1] })
  store.setLocalOccurrenceAdjustment(id, from, { kind: 'move', date: future, startSection: 3, endSection: 4 })
  hooks.onLoad({ from: 'availability', date: future, start, end })
  hooks.onShow()
  await view.refresh()
  return { hooks, view, store, id, from }
}

test('自习末尾与单次调课重叠时，保存前能看到课程，仍可自行保存', async (t) => {
  const { hooks, view } = await movedStudySlot(t, '09:00', '10:00')
  assert.equal(view.studyConflict?.value?.title, '合成电路实验')
  view.form.value.note = '和室友复习'
  hooks.onHide()
  hooks.onShow()
  await view.refresh()
  const conflict = view.studyConflict.value
  assert.deepEqual([conflict.time, conflict.end], ['09:55', '11:30'])
  assert.equal(readBook(view.scope.value).items.length, 0)
  view.save()
  const items = readBook(view.scope.value).items
  assert.equal(items.length, 1)
  assert.deepEqual(items[0], { id: items[0].id, title: '自习', date: future, time: '09:00', place: '', note: '和室友复习', done: false })
  view.startEdit(items[0])
  assert.equal(view.studyConflict.value, undefined)
})

test('改日期、切全天或改时间不沿用空档冲突，改回后跟随停课和撤销', async (t) => {
  const { view, store, id, from } = await movedStudySlot(t, '10:30', '11:30')
  const draft = view.form.value
  assert.equal(view.studyConflict?.value?.title, '合成电路实验')
  draft.date = '2097-04-14'
  assert.equal(view.studyConflict.value, undefined)
  draft.date = future
  draft.time = ''
  assert.equal(view.studyConflict.value, undefined)
  draft.time = '10:30'
  assert.equal(view.studyConflict.value.title, '合成电路实验')
  store.setLocalOccurrenceAdjustment(id, from, { kind: 'cancel' })
  assert.equal(view.studyConflict.value, undefined)
  store.undoLocalOccurrenceAdjustment(id, from)
  assert.equal(view.studyConflict.value, undefined)
  store.setLocalOccurrenceAdjustment(id, from, { kind: 'move', date: future, startSection: 3, endSection: 4 })
  assert.equal(view.studyConflict.value.title, '合成电路实验')
  draft.time = '12:30'
  assert.equal(view.studyConflict.value, undefined)
  view.save()
  assert.deepEqual(readBook(view.scope.value).items.map(item => item.time), ['12:30'])
})

test('空档改动后只用新开始时间比对当天课程，换日期也不会沿用旧课', async (t) => {
  const { view, store } = await movedStudySlot(t, '09:00', '10:00')
  const draft = view.form.value
  draft.time = '09:54'
  assert.equal(view.studyConflict.value, undefined)
  for (const time of ['09:55', '11:25']) {
    draft.time = time
    assert.equal(view.studyConflict.value?.title, '合成电路实验')
  }
  draft.time = '11:30'
  assert.equal(view.studyConflict.value, undefined)
  draft.time = '10:00'
  draft.date = '2097-04-14'
  assert.equal(view.studyConflict.value, undefined)
  store.addCourse({ name: '合成工程训练', weekday: 7, startSection: 3, endSection: 4, weeks: [1] })
  assert.equal(view.studyConflict.value?.title, '合成工程训练')
  assert.equal(readBook(view.scope.value).items.length, 0)
})

test('暂选全天再切回保留本次编辑时间，下一个新事项仍独立', async (t) => {
  const { view } = await movedStudySlot(t, '09:00', '10:00')
  view.form.value.time = '11:25'
  view.setAllDay(true)
  assert.equal(view.form.value.time, '')
  assert.equal(view.studyConflict.value, undefined)
  view.setAllDay(false)
  assert.equal(view.form.value.time, '11:25')
  assert.equal(view.studyConflict.value?.title, '合成电路实验')
  view.closeEditor()
  view.startEdit()
  view.setAllDay(false)
  assert.equal(view.form.value.time, '09:00')
  assert.equal(readBook(view.scope.value).items.length, 0)
})

test('自习与课程首尾相接不算重叠，普通新建不根据备注推断时段', async (t) => {
  for (const [start, end] of [['08:55', '09:55'], ['11:30', '12:30']]) {
    const { view } = await movedStudySlot(t, start, end)
    assert.equal(view.form.value.time, start)
    assert.equal(view.studyConflict.value, undefined)
    view.closeEditor()
    view.startEdit()
    Object.assign(view.form.value, { title: '自习', date: future, time: '10:00', note: '原选时段 10:00–11:00' })
    assert.equal(view.studyConflict.value, undefined)
    assert.equal(readBook(view.scope.value).items.length, 0)
  }
})

test('模拟班组、活动草稿和已经开始的选择不进入新建日程', async (t) => {
  const { page, nav } = fixture(t)
  const { hooks, view } = page(Availability)
  const now = t.mock.method(Date, 'now', () => Date.parse('2026-12-01T09:00:00+08:00'))
  hooks.onLoad({})
  hooks.onShow()
  view.chooseData(true)
  view.toggle('art')
  await nextTick()
  view.choose(view.groupResult.value.candidates[0], 'sample')
  assert.ok(view.picked.value)
  view.openAgenda()
  view.tab.value = 'poll'
  await nextTick()
  const slot = { date: future, start: '09:00', end: '10:00' }
  view.draft.value = 'draft.A'
  view.choose(slot, 'member')
  view.openAgenda()
  view.draft.value = ''
  now.mock.mockImplementation(() => Date.parse(`${future}T09:00:00+08:00`))
  view.openAgenda()
  assert.equal(nav.length, 0)
})

test('取消预填不留记录，过期、错误参数和已有定位不会打开新编辑', async (t) => {
  const { page } = fixture(t)
  const query = { from: 'availability', date: future, start: '09:00', end: '10:00' }
  const { hooks, view } = page(Agenda)
  hooks.onLoad(query)
  hooks.onShow()
  await view.refresh()
  assert.ok(view.form.value)
  view.closeEditor()
  hooks.onHide()
  hooks.onShow()
  await view.refresh()
  assert.equal(view.form.value, undefined)
  assert.equal(readBook(view.scope.value).items.length, 0)
  for (const extra of [{ date: '2026-02-30' }, { date: '2000-01-01' }, { start: '09:63' }, { end: '08:00' }, { personalId: 'other' }, { activityId: 'a' }, { from: 'unknown' }]) {
    const target = page(Agenda)
    target.hooks.onLoad({ ...query, ...extra })
    target.hooks.onShow()
    await target.view.refresh()
    assert.equal(target.view.form.value, undefined, JSON.stringify(extra))
  }
})

test('时段开始后不能通过旧选择带回活动草稿或继续查教室', async (t) => {
  const { page, db, nav } = fixture(t)
  const { hooks, view } = page(Availability)
  const start = Date.parse(`${future}T13:30:00+08:00`)
  const now = t.mock.method(Date, 'now', () => start - 1)
  hooks.onLoad({ mode: 'poll', date: future, draft: 'draft.A' })
  hooks.onShow()
  await nextTick()
  const slot = { date: future, start: '13:30', end: '14:30' }
  view.choose(slot, 'member')
  assert.deepEqual({ ...view.picked.value }, slot)
  now.mock.mockImplementation(() => start)
  view.useTime()
  assert.equal(view.picked.value, undefined)
  assert.equal(db.has('nanyue:activity-choice:draft.A'), false)
  view.choose(slot, 'member')
  view.rooms()
  assert.equal(nav.length, 0)
  view.choose({ ...slot, start: '14:00', end: '15:00' }, 'member')
  view.rooms()
  assert.match(nav.at(-1), /start=14:00.*draft=draft.A/)
})

test('a blank timetable cannot prefill a two-day invitation, but manual availability and course changes still work', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(Availability)
  hooks.onLoad({})
  hooks.onShow()
  const store = view.timetable
  const range = { date: '2026-12-02', through: '2026-12-03', start: '08:00', end: '09:00', duration: 60 }
  store.skipSetup()
  await assert.rejects(view.prefill(tiles(range)), /请手填/)
  const now = Date.parse('2026-12-01T12:00:00+08:00')
  const poll = newPoll(range, 2, now)
  const invite = parseInvite(inviteCode(poll, 0), now)
  const results = pollResults(collectReply(poll, replyCode(invite, 1, '1111'), now))
  assert.deepEqual(results.ranked.map(slot => slot.count), [1, 1])

  store.createSemester({ semesterStartDate: '2026-11-30', totalWeeks: 2 })
  await assert.rejects(view.prefill(tiles(range)), /请手填/)
  const id = store.addCourse({ name: '合成课程', weekday: 3, startSection: 1, endSection: 1, weeks: [1] })
  assert.equal((await view.prefill(tiles(range))).marks, '0011')
  store.setLocalOccurrenceAdjustment(id, range.date, { kind: 'move', date: range.through, startSection: 1, endSection: 1 })
  assert.equal((await view.prefill(tiles(range))).marks, '1100')
  store.setLocalOccurrenceAdjustment(id, range.date, { kind: 'cancel' })
  assert.equal((await view.prefill(tiles(range))).marks, '1111')
  store.removeCourse(id)
  await assert.rejects(view.prefill(tiles(range)), /请手填/)
})

test('published lesson follows room changes and keeps its identity across rebind, with no previous student rows', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({ date: '2026-11-25' })
  hooks.onShow()
  await view.refresh()
  const session = useAcademicSession()
  session.bindDemo('a')
  const original = view.daysRows.value.find(row => row.title === '羽毛球')
  assert.equal(original.place, '体育馆 A 场')
  session.setDemoScheduleState('moved')
  const moved = view.daysRows.value.find(row => row.title === '羽毛球')
  assert.equal(moved.place, '体育馆 B 场')
  assert.equal(moved.id, original.id)
  session.unbindDemo()
  session.bindDemo('a')
  assert.equal(view.daysRows.value.find(row => row.title === '羽毛球').id, original.id)
  session.bindDemo('b')
  assert.equal(view.daysRows.value.some(row => row.title === '羽毛球'), false)
})

test('calendar entry creates four weekly items, changes an exported date and cancels the second occurrence', async (t) => {
  const f = fixture(t)
  const calendar = f.page(Calendar)
  calendar.view.selectedDate.value = '2096-12-19'
  calendar.view.openAgenda()
  assert.equal(f.nav.at(-1), '/pages/agenda/index?date=2096-12-19')
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({ date: '2096-12-19' })
  hooks.onShow()
  await view.refresh()
  view.startEdit()
  Object.assign(view.form.value, sample, { date: '2096-12-19' })
  view.weekly.value = true
  view.save()
  view.save()
  const [first, second, third, fourth] = readBook(view.scope.value).items
  assert.deepEqual([first, second, third, fourth].map(row => row.date), ['2096-12-19', '2096-12-26', '2097-01-02', '2097-01-09'])
  assert.equal(new Set([first, second, third, fourth].map(row => row.seriesId)).size, 1)
  const exports = []
  globalThis.wx = {
    addPhoneCalendar(request) {
      exports.push(request)
      request.success()
    },
  }
  t.after(() => {
    delete globalThis.wx
  })
  view.setDate(third.date)
  const row = view.daysRows.value.find(row => row.id === third.id)
  await view.selectExport(row)
  await view.exportRow(row)
  await view.exportRow(row)
  assert.equal(exports.length, 1)
  view.startEdit(third)
  view.form.value.date = '2097-01-03'
  view.form.value.time = '00:15'
  view.save()
  assert.match(view.note.value, /手机日历/)
  await view.remove(second)
  hooks.onHide()
  hooks.onShow()
  await view.refresh()
  view.mode.value = 'mine'
  const result = view.daysRows.value.filter(row => row.seriesId)
  assert.deepEqual(result.map(row => [row.id, row.date, row.time]), [[first.id, first.date, first.time], [third.id, '2097-01-03', '00:15'], [fourth.id, fourth.date, fourth.time]])
  assert.equal(new Set(result.map(row => row.id)).size, 3)
  assert.equal(exports.length, 1)
  assert.equal(readBook(view.scope.value).items.length, 3)
})

test('a pending system calendar write survives leaving and reopening the agenda', async (t) => {
  const f = fixture(t)
  const first = f.page(Agenda)
  first.hooks.onLoad({ date: future })
  first.hooks.onShow()
  await first.view.refresh()
  savePersonal(first.view.scope.value, sample)
  await first.view.refresh()
  const callbacks = []
  globalThis.wx = { addPhoneCalendar: request => callbacks.push(request) }
  t.after(() => {
    delete globalThis.wx
  })
  const row = first.view.daysRows.value.find(item => item.title === sample.title)
  await first.view.selectExport(row)
  const writing = first.view.exportRow(row)
  first.hooks.onHide()

  const reopened = f.page(Agenda)
  reopened.hooks.onLoad({ date: future })
  reopened.hooks.onShow()
  await reopened.view.refresh()
  const sameRow = reopened.view.daysRows.value.find(item => item.id === row.id)
  await reopened.view.selectExport(sameRow)
  const second = reopened.view.exportRow(sameRow)
  const beforeCallback = callbacks.length
  for (const callback of callbacks)
    callback.success()
  await Promise.all([writing, second])

  assert.equal(beforeCallback, 1, 'a second page instance must not send another native request')
  assert.equal(Object.keys(readBook(reopened.view.scope.value).exports).length, 1)
  await reopened.view.exportRow(sameRow)
  assert.equal(callbacks.length, 1)
  assert.equal(Object.keys(reopened.view.book.value.exports).length, 1)
})

test('retrying after a successful phone write and a storage failure only repairs the receipt', async (t) => {
  const f = fixture(t)
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({ date: future })
  hooks.onShow()
  await view.refresh()
  savePersonal(view.scope.value, sample)
  await view.refresh()
  const row = view.daysRows.value.find(item => item.title === sample.title)
  let calls = 0
  globalThis.wx = {
    addPhoneCalendar(request) {
      calls++
      request.success()
    },
  }
  t.after(() => {
    delete globalThis.wx
  })
  const writeStorage = uni.setStorageSync
  uni.setStorageSync = () => {
    throw new Error('simulated storage failure')
  }
  await view.selectExport(row)
  await view.exportRow(row)
  assert.match(view.note.value, /本机回执未能保存/)
  assert.deepEqual(readBook(view.scope.value).exports, {})
  uni.setStorageSync = writeStorage
  await view.selectExport(row)
  await view.exportRow(row)
  assert.equal(calls, 1)
  assert.equal(Object.keys(readBook(view.scope.value).exports).length, 1)
})

test('calendar export verifies an activity at confirmation and respects a cancellation during the read', async (t) => {
  const f = fixture(t)
  const repository = globalThis.__campusTestCommunityRepository
  repository.getPost = async () => post
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({ activityId: post.id })
  hooks.onShow()
  await view.refresh()
  view.toggleActivity(post.id, true)
  const row = view.daysRows.value.find(item => item.id === `activity:${post.id}`)
  let calls = 0
  globalThis.wx = {
    addPhoneCalendar(request) {
      calls++
      request.success()
    },
  }
  t.after(() => {
    delete globalThis.wx
  })

  await view.selectExport(row)
  let finishRead
  repository.getPost = () => new Promise((resolve) => {
    finishRead = resolve
  })
  const waiting = view.exportRow(row)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(typeof finishRead, 'function')
  view.exportId.value = ''
  finishRead(post)
  await waiting
  assert.equal(calls, 0)

  await view.selectExport(row)
  repository.getPost = async () => ({ ...post, status: 'cancelled' })
  await view.exportRow(row)
  assert.equal(calls, 0)
  assert.match(view.note.value, /活动已失效/)
  assert.deepEqual(readBook(view.scope.value).exports, {})
})

test('invalid weekly dates and counts do not partially persist or expand an existing edit', (t) => {
  fixture(t)
  const key = agendaKey('local', 'guest')
  const one = savePersonal(key, sample).items[0]
  assert.equal(one.seriesId, undefined)
  assert.throws(() => savePersonal(key, { ...sample, date: '9999-12-28' }, undefined, 2), /日期范围/)
  assert.throws(() => savePersonal(key, sample, one, 2), /次数/)
  assert.throws(() => savePersonal(key, sample, undefined, 1.5), /次数/)
  assert.deepEqual(readBook(key).items, [one])
  const leap = savePersonal(key, { ...sample, date: '2024-02-22' }, undefined, 2)
  assert.deepEqual(leap.items.slice(1).map(row => row.date), ['2024-02-22', '2024-02-29'])
})

test('日程前台跨年只更新校园今天，编辑中的日期、标题和手选日不被覆盖', async (t) => {
  const ms = Date.parse('2026-12-31T23:59:59.999+08:00')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: ms })
  const f = fixture(t)
  const { hooks, view } = f.page(Agenda)
  hooks.onLoad({ date: '2026-12-31' })
  hooks.onShow()
  await view.refresh()
  view.startEdit()
  view.form.value.title = '图书馆还书'
  assert.equal(view.today.value, '2026-12-31')
  t.mock.timers.tick(1)
  assert.equal(view.today.value, '2027-01-01')
  assert.equal(view.date.value, '2026-12-31')
  assert.equal(view.form.value.title, '图书馆还书')
  assert.equal(view.form.value.date, '2026-12-31')
  hooks.onHide()
  t.mock.timers.tick(86400000)
  assert.equal(view.today.value, '2027-01-01')
  hooks.onShow()
  assert.equal(view.today.value, '2027-01-02')
  hooks.onUnload()
  t.mock.timers.tick(86400000)
  assert.equal(view.today.value, '2027-01-02')
})

test('校历跨年跟随今天并切月，保留主动选中的日期，回到今天后恢复跟随', async (t) => {
  const ms = new Date(2026, 11, 31, 23, 59, 59, 999).getTime()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: ms })
  const { hooks, view } = fixture(t).page(Calendar)
  hooks.onLoad({})
  hooks.onShow()
  await nextTick()
  assert.equal(view.todayKey.value, '2026-12-31')
  t.mock.timers.tick(1)
  assert.equal(view.todayKey.value, '2027-01-01')
  assert.equal(view.selectedDate.value, '2027-01-01')
  assert.equal(view.monthTitle.value, '2027年1月')
  view.chooseDay(view.days.value.find(day => day.key === '2027-01-05'))
  t.mock.timers.tick(86400000)
  assert.equal(view.todayKey.value, '2027-01-02')
  assert.equal(view.selectedDate.value, '2027-01-05')
  hooks.onHide()
  t.mock.timers.tick(86400000)
  assert.equal(view.todayKey.value, '2027-01-02')
  hooks.onShow()
  assert.equal(view.todayKey.value, '2027-01-03')
  assert.equal(view.selectedDate.value, '2027-01-05')
  view.goToday()
  t.mock.timers.tick(86400000)
  assert.equal(view.selectedDate.value, '2027-01-04')
  hooks.onUnload()
  t.mock.timers.tick(86400000)
  assert.equal(view.todayKey.value, '2027-01-04')
})

test('从小粤进入校历后，即使指定的是当天，过零点仍保留明确选择', async (t) => {
  const ms = new Date(2026, 11, 31, 23, 59, 59, 999).getTime()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: ms })
  const { hooks, view } = fixture(t).page(Calendar)
  hooks.onLoad({ date: '2026-12-31' })
  hooks.onShow()
  t.mock.timers.tick(1)
  assert.equal(view.todayKey.value, '2027-01-01')
  assert.equal(view.selectedDate.value, '2026-12-31')
  assert.equal(view.monthTitle.value, '2026年12月')
  view.goToday()
  assert.equal(view.selectedDate.value, '2027-01-01')
})

test('校历在本机课表和本人课表之间切换时按对应时区重新对时', async (t) => {
  const now = Date.parse('2026-12-31T23:59:59.999+08:00')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const { hooks, view } = fixture(t).page(Calendar)
  const session = useAcademicSession()
  hooks.onLoad({})
  hooks.onShow()
  await nextTick()
  assert.equal(view.today.value.getTime(), now)
  session.bindDemo('a')
  await nextTick()
  assert.equal(view.todayKey.value, '2026-12-31')
  t.mock.timers.tick(1)
  assert.equal(view.todayKey.value, '2027-01-01')
  assert.equal(view.selectedDate.value, '2027-01-01')
  session.unbindDemo()
  await nextTick()
  assert.equal(view.today.value.getTime(), now + 1)
  hooks.onHide()
  session.bindDemo('b')
  t.mock.timers.tick(86400000)
  await nextTick()
  assert.equal(view.today.value.getTime(), now + 1)
  hooks.onShow()
  assert.equal(view.todayKey.value, '2027-01-02')
})
