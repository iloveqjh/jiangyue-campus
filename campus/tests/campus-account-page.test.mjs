/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { createApi } from '../cloudfunctions/communityApi/lib/api.js'
import { createStudentProvisioning } from '../cloudfunctions/communityApi/lib/student-records.js'
import { memoryDb } from '../cloudfunctions/communityApi/test-support/memory-db.js'
import snapshots from '../src/data/academic-demo-publications.json' with { type: 'json' }
import { mountSetup } from './helpers/mount-setup.mjs'
import './helpers/app-loader.mjs'

let pages
test.beforeEach(() => {
  pages = effectScope()
})
test.afterEach(() => pages.stop())

register('./helpers/store-integration-loader.mjs', import.meta.url)
// Each Pinia represents a fresh build in the routing-isolation test.
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context)
  if (!url.endsWith('/src/stores/campus-account.ts')) return result
  return { ...result, source: result.source.replaceAll('import.meta.env', 'globalThis.__campusAccountBuildEnv') }
}`)}`)
const { default: AccountPage } = await import('../src/pages/account/index.vue')
const { default: CampusApp } = await import('../src/App.vue')
const { default: TimetablePage } = await import('../src/pages/timetable/index.vue')
const { default: HomePage } = await import('../src/pages/index.vue')
const { default: CalendarPage } = await import('../src/pages/calendar/index.vue')
const { default: AcademicHub } = await import('../src/pages/academic/index.vue')
const { default: GradesPage } = await import('../src/pages/academic/grades.vue')
const { useCampusAccount } = await import('../src/stores/campus-account.ts')
const { useAcademicSession } = await import('../src/stores/academic-preview-session.ts')
const { createLocalCommunityRepository } = await import('../src/repositories/community/local.ts')
const { localDate } = await import('../src/utils/timetable.ts')
const { dateKey } = await import('../src/utils/calendar.ts')
const termId = snapshots.a.published.termId

async function fixture({ pilotPort, formal = false } = {}) {
  const config = { appId: 'wx-test', schoolId: 'test-school', lookupKey: 'integration-test-only-private-lookup-key' }
  const db = memoryDb()
  const api = createApi(db, { studentAccounts: config })
  const admin = createStudentProvisioning(db, config)
  const device = new Map()
  const routes = []
  const actions = []
  const loginFields = []
  const securityFields = []
  const online = [
    { birthDate: '20080409', candidateNumber: '00000000000001' },
    { birthDate: '20090308', candidateNumber: '00000000000002' },
  ]
  const seeds = [
    { studentRef: 'alpha', name: '虚构甲', studentNumber: '00102001', initialPassword: 'initial-alpha-test' },
    { studentRef: 'beta', name: '虚构乙', studentNumber: '00102002', initialPassword: 'initial-beta-test' },
  ]
  const eligibleUntil = Date.now() + 30 * 86400000
  const grants = []
  for (const [index, { initialPassword, ...seed }] of seeds.entries()) {
    grants.push(await admin.provisionStudent({
      ...seed,
      ...(formal ? { onlineVerification: online[index] } : { initialPassword }),
      termId,
      eligibleUntil,
    }))
  }
  let actor = 'fictional-wx-a'
  globalThis.getCurrentPages = () => [{}, {}]
  globalThis.uni = {
    getStorageSync: key => structuredClone(device.get(key) ?? ''),
    setStorageSync: (key, value) => device.set(key, structuredClone(value)),
    removeStorageSync: key => device.delete(key),
    navigateBack: () => routes.push('back'),
    navigateTo: ({ url }) => routes.push(url),
    showToast() {},
    request: async ({ url, method, data }) => {
      const legacy = ['getCampusAccountSession', 'logoutCampusAccount'].includes(data.action)
      assert.equal(url, `http://127.0.0.1:${pilotPort ?? (legacy ? 41789 : 41790)}/campus-account`)
      if (pilotPort)
        assert.equal(legacy, false)
      assert.equal(method, 'POST')
      if (data.action === 'loginStudentAccount')
        loginFields.push(Object.keys(data.input).sort())
      if (['activateStudentAccount', 'restoreStudentWechatSession', 'resetStudentPassword'].includes(data.action))
        securityFields.push([data.action, Object.keys(data.input).sort()])
      if (data.action === 'getMyTimetable')
        assert.deepEqual(Object.keys(data.input).sort(), ['sessionToken', 'termId'])
      actions.push(data.action)
      return { data: await api(data, actor, config.appId) }
    },
  }
  function page(Component = AccountPage) {
    const hooks = {}
    globalThis.__campusTestHooks = hooks
    const view = mountSetup(pages, () => Component.setup({}, { expose() {} }))
    return { hooks, view }
  }
  function publish(i, publication) {
    return admin.publishTimetable({ studentRef: seeds[i].studentRef, termId, grantId: grants[i].grantId, publication })
  }
  async function login(i) {
    const p = page()
    p.hooks.onShow()
    p.hooks.onLoad({ mode: 'activate' })
    p.view.name.value = seeds[i].name
    p.view.studentNumber.value = seeds[i].studentNumber
    p.view.password.value = seeds[i].initialPassword
    await p.view.submit()
    assert.equal(p.view.error.value, '')
    return p
  }
  setActivePinia(createPinia())
  globalThis.__campusTestCommunityRepository = createLocalCommunityRepository()
  function switchWechat(side = 'b', port = pilotPort) {
    actor = `fictional-wx-${side}`
    pilotPort = port
  }
  return { routes, device, actions, loginFields, securityFields, page, seeds, online, admin, api, config, login, publish, switchWechat }
}

test('登录后的课表详情保留零学分和小数学分，旧课表记录可缺省', async () => {
  const f = await fixture()
  const template = { weekday: 3, weeks: [11], room: null }
  await f.publish(0, {
    ...snapshots.a.published,
    items: [
      { ...template, courseCode: 'CREDIT-0', courseName: '零学分课程', sections: [1], credits: 0 },
      { ...template, courseCode: 'CREDIT-2', courseName: '小数学分课程', sections: [2], credits: 2.5 },
      { ...template, courseCode: 'CREDIT-OLD', courseName: '旧记录课程', sections: [3] },
      { ...template, courseCode: 'SAMPLE01', courseName: '按课号对照的旧记录课程', sections: [4] },
    ],
  })
  const accountPage = await f.login(0)
  const { hooks, view } = f.page(TimetablePage)
  try {
    hooks.onLoad({ source: 'personal', date: '2026-11-25' })
    const courses = view.selectedDayCourses.value
    assert.deepEqual(courses.map(course => course.credits), [0, 2.5, undefined, 0.5])
    for (const course of courses) {
      view.openCourse(course, view.selectedDayDate.value)
      assert.equal(view.detailCourse.value.credits, course.credits)
      assert.equal(view.detailMetadata.value.find(row => row.label === '学分')?.value, course.credits)
    }
  }
  finally {
    hooks.onUnload?.()
    await accountPage.view.logout()
  }
})

test('名单学生凭姓名、学号和初始密码首次启用，再主动改密、退出和凭证重置，学号保留前导零', async () => {
  const f = await fixture()
  const account = useCampusAccount()
  const academic = useAcademicSession()
  academic.bindDemo('b')
  const p = await f.login(0)
  assert.deepEqual(f.actions, ['loginStudentAccount', 'getMyTimetable'])
  assert.deepEqual(f.loginFields, [['name', 'password', 'studentNumber']])
  assert.equal(account.identity.maskedStudentNumber, '00****01')
  assert.equal(academic.bound, true)
  assert.equal(academic.student, null)
  assert.equal(academic.timetableSource, 'pending')
  assert.equal(academic.preview, false)
  assert.equal(p.view.password.value, '')
  assert.equal(p.view.proof.value, '')
  assert.equal(p.view.name.value, '')
  assert.equal(f.routes.at(-1), 'back')
  assert.equal((await f.api({ action: 'getOwnDataDeletionStatus', input: {} }, 'fictional-wx-a', f.config.appId)).data.status, 'absent')
  const key = [...f.device.keys()].find(key => key.includes('campus-account:session'))
  const saved = f.device.get(key)
  assert.deepEqual(Object.keys(saved).sort(), ['kind', 'token'])
  assert.match(saved.token, /^[a-f0-9]{64}$/)
  p.view.changeMode('change')
  p.view.proof.value = f.seeds[0].initialPassword
  p.view.password.value = 'test-changed-pass'
  await p.view.submit()
  assert.equal(p.view.error.value, '')
  assert.notEqual(f.device.get(key).token, saved.token)
  assert.equal((await f.api({ action: 'getStudentAccountSession', input: { sessionToken: saved.token } }, 'fictional-wx-a', f.config.appId)).data.authenticated, false)
  const refreshed = f.device.get(key)
  setActivePinia(createPinia())
  const restored = useCampusAccount()
  await restored.refresh()
  assert.equal(restored.schoolSession, true)
  const form = f.page().view
  await form.logout()
  assert.equal(restored.identity, null)
  assert.equal(f.device.has(key), false)
  form.studentNumber.value = f.seeds[0].studentNumber
  form.password.value = f.seeds[0].initialPassword
  await form.submit()
  assert.match(form.error.value, /不匹配/)
  form.password.value = 'test-changed-pass'
  await form.submit()
  assert.equal(form.error.value, '')
  assert.deepEqual(f.loginFields.at(-1), ['password', 'studentNumber'])
  assert.notEqual(f.device.get(key).token, refreshed.token)
  await form.logout()
  const reset = await f.admin.issueCredential({ studentRef: f.seeds[0].studentRef })
  form.openRecovery('start')
  form.changeMode('reset')
  form.studentNumber.value = f.seeds[0].studentNumber
  form.proof.value = 'wrong-recovery-credential'
  form.password.value = 'test-replaced-pass'
  await form.submit()
  assert.match(form.error.value, /凭证失效.*重新领取/)
  assert.equal(form.proof.value, '')
  assert.equal(form.password.value, '')
  assert.equal(restored.identity, null)
  form.proof.value = reset.credential
  form.password.value = 'test-replaced-pass'
  await form.submit()
  assert.equal(form.error.value, '')
  assert.equal(restored.identity.maskedStudentNumber, '00****01')
  assert.equal(form.recoveryView.value, null)
  assert.equal(form.proof.value, '')
  assert.equal(form.password.value, '')
})

test('忘记密码的无凭证帮助不提交账号请求，进退和离开均清空秘密字段', async () => {
  const f = await fixture()
  const { view, hooks } = f.page()
  view.studentNumber.value = f.seeds[0].studentNumber
  view.password.value = 'existing-login-password'
  view.openRecovery('start')
  assert.equal(view.recoveryView.value, 'start')
  assert.equal(view.password.value, '')
  view.openRecovery('help')
  assert.equal(view.recoveryView.value, 'help')
  view.confirmPassword({ detail: { value: 'late-confirm-from-login' } })
  await view.submit()
  assert.equal(view.password.value, '')
  assert.deepEqual(f.actions, [])

  view.openRecovery('start')
  view.changeMode('reset')
  view.proof.value = 'not-submitted-credential'
  view.password.value = 'not-submitted-password'
  view.openRecovery('start')
  assert.equal(view.proof.value, '')
  assert.equal(view.password.value, '')
  view.openStudentLogin()
  assert.equal(view.mode.value, 'login')
  assert.equal(view.recoveryView.value, null)
  view.openRecovery('start')
  view.changeMode('reset')
  view.proof.value = 'not-submitted-credential'
  view.password.value = 'not-submitted-password'
  hooks.onHide()
  assert.equal(view.proof.value, '')
  assert.equal(view.password.value, '')
  assert.deepEqual(f.actions, [])
})

test('线上启用设置独立密码，原微信快捷登录及两种找回都走实际服务', async (t) => {
  t.after(() => {
    delete globalThis.__campusAccountBuildEnv
  })
  const f = await fixture({ formal: true })
  await f.publish(0, snapshots.a.published)
  await f.publish(1, snapshots.b.published)
  function open(side, recovery = true) {
    globalThis.__campusAccountBuildEnv = { VITE_LOCAL_ROSTER_PILOT: side, VITE_CAMPUS_TIMETABLE_LOGIN_GUIDE: 'true', VITE_CAMPUS_CANDIDATE_RECOVERY: String(recovery) }
    f.switchWechat(side, side === 'a' ? 41920 : 41921)
    setActivePinia(createPinia())
    return { account: useCampusAccount(), form: f.page().view }
  }
  async function submit(form, mode, index, proof, password) {
    form.changeMode(mode)
    form.name.value = f.seeds[index].name
    form.studentNumber.value = f.seeds[index].studentNumber
    form.proof.value = proof
    form.password.value = password
    await form.submit()
  }
  function sports() {
    const day = useAcademicSession().lessonsForDay(localDate('2026-11-25'))
    return day.blocks.filter(row => row.courseCode === 'PE101').map(row => row.courseName)
  }

  const plain = open('a', false)
  assert.equal(plain.account.candidateRecoveryEnabled, false)
  await submit(plain.form, 'candidateReset', 0, f.online[0].candidateNumber, 'test-reset-1')
  assert.match(plain.form.error.value, /考生号找回暂未开放/)
  assert.deepEqual(f.actions, [])
  const a = open('a')
  assert.equal(a.account.candidateRecoveryEnabled, true)
  assert.equal(a.account.studentWechatLifecycle, true)
  await a.form.useWechatLogin()
  assert.match(a.form.error.value, /先启用学生账号/)
  assert.equal(a.account.identity, null)
  await submit(a.form, 'activate', 0, '2008-04-09', 'custom-pass-a1')
  assert.match(a.form.error.value, /8 位出生日期/)
  await submit(a.form, 'activate', 0, f.online[0].birthDate, f.online[0].birthDate)
  assert.match(a.form.error.value, /不同的新密码/)
  await submit(a.form, 'activate', 0, f.online[0].birthDate, 'custom-pass-a1')
  assert.equal(a.form.error.value, '')
  assert.equal(a.form.password.value, '')
  assert.equal(a.form.proof.value, '')
  assert.equal(a.account.identity.maskedStudentNumber, '00****01')
  assert.deepEqual(sports(), ['羽毛球'])

  await a.form.logout()
  const afterLogout = f.actions.length
  await a.account.refresh()
  assert.equal(a.account.identity, null)
  assert.equal(f.actions.length, afterLogout)
  await submit(a.form, 'login', 0, '', f.online[0].birthDate)
  assert.match(a.form.error.value, /不匹配/)
  await a.form.useWechatLogin()
  assert.equal(a.form.error.value, '')
  assert.deepEqual(sports(), ['羽毛球'])
  await submit(a.form, 'change', 0, 'custom-pass-a1', 'custom-pass-a2')
  assert.equal(a.form.error.value, '')
  await a.form.logout()

  const b = open('b')
  await submit(b.form, 'candidateReset', 0, f.online[0].candidateNumber, 'other-pass-b1')
  assert.match(b.form.error.value, /原绑定微信/)
  await submit(b.form, 'activate', 1, f.online[1].birthDate, 'custom-pass-b1')
  assert.equal(b.form.error.value, '')
  assert.deepEqual(sports(), ['篮球'])
  await b.form.logout()

  const restored = open('a')
  await submit(restored.form, 'candidateReset', 0, f.online[0].candidateNumber, 'custom-pass-a3')
  assert.equal(restored.form.error.value, '')
  assert.deepEqual(sports(), ['羽毛球'])
  await restored.form.logout()
  const reset = await f.admin.issueCredential({ studentRef: f.seeds[0].studentRef })
  await restored.form.useWechatLogin()
  assert.match(restored.form.error.value, /无法快捷登录/)
  await submit(restored.form, 'reset', 0, reset.credential, 'custom-pass-a4')
  assert.equal(restored.form.error.value, '')
  assert.deepEqual(sports(), ['羽毛球'])
  await restored.form.logout()
  await submit(restored.form, 'reset', 0, reset.credential, 'custom-pass-a5')
  assert.match(restored.form.error.value, /重新领取/)
  await submit(restored.form, 'login', 0, '', 'custom-pass-a4')
  assert.equal(restored.form.error.value, '')
  assert.deepEqual(sports(), ['羽毛球'])
  assert.deepEqual(f.securityFields[0], ['restoreStudentWechatSession', []])
  assert.deepEqual(f.securityFields[1], ['activateStudentAccount', ['initialPassword', 'name', 'newPassword', 'studentNumber']])
  assert.ok(f.securityFields.some(([action, fields]) => action === 'resetStudentPassword' && fields.join() === 'candidateNumber,method,name,newPassword,studentNumber'))
  assert.ok(f.securityFields.some(([action, fields]) => action === 'resetStudentPassword' && fields.join() === 'newPassword,resetCredential,studentNumber'))
})

test('本人发布进入原紫卡和原周表，演示切换无效，换人后迟到请求不能显示旧课', async () => {
  const f = await fixture()
  await f.publish(0, snapshots.a.published)
  await f.publish(1, snapshots.b.published)
  await f.login(0)
  const account = useCampusAccount()
  const academic = useAcademicSession()
  const home = f.page(HomePage).view
  home.now.value = new Date('2026-11-25T14:20:00+08:00')
  assert.equal(home.featuredCourse.value.room, '体育馆 A 场')
  home.openHomeCourse()
  const target = new URL(f.routes.at(-1), 'https://example.test')
  assert.equal(target.pathname, '/pages/timetable/index')
  const table = f.page(TimetablePage)
  table.hooks.onLoad(Object.fromEntries(target.searchParams))
  assert.equal(table.view.detailCourse.value.room, '体育馆 A 场')
  await f.publish(0, snapshots.a.moved)
  await account.refresh()
  assert.equal(home.featuredCourse.value.room, '体育馆 B 场')
  assert.equal(home.featuredCourse.value.previousRoom, '体育馆 A 场')
  academic.bindDemo('b')
  assert.equal(academic.student, null)
  assert.equal(table.view.detailCourse.value.room, '体育馆 B 场')

  const reached = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const original = uni.request
  uni.request = async (options) => {
    const reply = await original(options)
    if (options.data.action === 'getMyTimetable') {
      reached.resolve()
      await resume.promise
    }
    return reply
  }
  const late = account.refresh()
  await reached.promise
  await account.signOut()
  assert.equal(account.publication, undefined)
  assert.equal(table.view.detailCourse.value, undefined)
  uni.request = original
  f.switchWechat()
  await f.login(1)
  resume.resolve()
  await late
  assert.equal(home.featuredCourse.value.room, '篮球场 2 号场')
  assert.equal(academic.lessonsForDay(localDate('2026-11-25')).blocks.some(item => item.room === '体育馆 B 场'), false)
  await f.admin.setEligibility({ studentRef: f.seeds[1].studentRef, termId, disabled: true })
  await account.refresh()
  assert.equal(account.identity, null)
  assert.equal(account.publication, undefined)
  assert.equal(academic.nextLesson(home.now.value), undefined)
})

test('停在本人课表时在前台轻量复核授权，撤权后收起课表和课程详情', async (t) => {
  const f = await fixture()
  await f.publish(0, snapshots.a.published)
  await f.login(0)
  const account = useCampusAccount()
  const academic = useAcademicSession()
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const countCalls = action => f.actions.filter(name => name === action).length
  const sessionCalls = () => countCalls('getStudentAccountSession')
  const timetableCalls = () => countCalls('getMyTimetable')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const app = f.page(CampusApp)
  const table = f.page(TimetablePage)
  t.after(() => {
    app.hooks.onHide()
    table.hooks.onUnload()
  })

  app.hooks.onShow()
  table.hooks.onLoad({ source: 'personal', date: '2026-11-25' })
  await table.hooks.onShow()
  const courses = table.view.selectedDayCourses.value
  const gym = courses.find(item => item.room === '体育馆 A 场')
  assert.ok(gym)
  table.view.openCourse(gym, table.view.selectedDayDate.value)
  assert.equal(table.view.detailCourse.value.room, '体育馆 A 场')
  assert.equal(table.view.detailOpen.value, true)
  const initialSessionCalls = sessionCalls()
  const initialTimetableCalls = timetableCalls()
  t.mock.timers.tick(30000)
  await settle()
  assert.equal(sessionCalls(), initialSessionCalls + 1)
  assert.equal(timetableCalls(), initialTimetableCalls)
  assert.equal(table.view.detailOpen.value, true)

  app.hooks.onHide()
  t.mock.timers.tick(60000)
  await settle()
  assert.equal(sessionCalls(), initialSessionCalls + 1)
  app.hooks.onShow()
  await f.admin.setEligibility({ studentRef: f.seeds[0].studentRef, termId, disabled: true })
  t.mock.timers.tick(30000)
  await settle()
  assert.equal(sessionCalls(), initialSessionCalls + 2)
  assert.equal(timetableCalls(), initialTimetableCalls)
  assert.equal(account.identity, null)
  assert.equal(account.publication, undefined)
  assert.equal(account.previousPublication, undefined)
  assert.equal(academic.lessonsForDay(localDate('2026-11-25')).blocks.length, 0)
  assert.equal(table.view.detailCourse.value, undefined)
  assert.equal(table.view.detailOpen.value, false)

  t.mock.timers.tick(60000)
  await settle()
  assert.equal(sessionCalls(), initialSessionCalls + 2)
})

test('已发布课表断网换周按所选日期取课，复核失败时周次仍可切且不留旧课', async (t) => {
  const f = await fixture()
  await f.publish(0, snapshots.a.published)
  await f.login(0)
  const account = useCampusAccount()
  const academic = useAcademicSession()
  const app = f.page(CampusApp)
  const table = f.page(TimetablePage)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => {
    app.hooks.onHide()
    table.hooks.onUnload()
  })
  app.hooks.onShow()
  table.hooks.onLoad({ source: 'personal', date: '2026-11-25', view: 'week' })
  await table.hooks.onShow()
  const p = table.view
  assert.equal(p.selectedWeek.value, 11)
  assert.equal(p.weekRange.value, '11/23 — 11/29')
  assert.ok(p.selectedDayCourses.value.some(course => course.name === '交互原型实验'))

  const original = uni.request
  const offlineCalls = []
  uni.request = async ({ data }) => {
    offlineCalls.push(data.action)
    throw new Error('synthetic offline')
  }
  p.chooseWeek(12)
  assert.equal(p.selectedWeek.value, 12)
  assert.equal(p.weekRange.value, '11/30 — 12/6')
  assert.deepEqual(p.days.value.map(day => day.date), ['11/30', '12/1', '12/2', '12/3', '12/4', '12/5', '12/6'])
  assert.equal(dateKey(p.selectedDayDate.value), '2026-12-02')
  assert.deepEqual(p.selectedDayCourses.value.map(course => course.name), ['羽毛球'])
  assert.deepEqual(offlineCalls, [])
  p.openCourse(p.selectedDayCourses.value[0], p.selectedDayDate.value)

  t.mock.timers.tick(30000)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(offlineCalls, ['getStudentAccountSession'])
  assert.equal(p.pendingPersonal.value, true)
  assert.equal(p.detailOpen.value, false)
  assert.equal(p.detailCourse.value, undefined)
  assert.equal(academic.unavailableTitle, '个人课表暂时无法读取')
  assert.equal(account.academicRecordsState, 'error')
  p.chooseWeek(11)
  assert.equal(p.selectedWeek.value, 11)
  assert.equal(p.weekRange.value, '11/23 — 11/29')
  assert.equal(dateKey(p.selectedDayDate.value), '2026-11-25')
  assert.equal(p.courseCount.value, 0)
  assert.deepEqual(p.selectedDayCourses.value, [])
  assert.equal(p.viewMode.value, 'week')

  t.mock.timers.tick(30000)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(offlineCalls, ['getStudentAccountSession', 'getStudentAccountSession'])
  uni.request = original
  await academic.refresh()
  assert.equal(p.pendingPersonal.value, false)
  assert.equal(p.selectedWeek.value, 11)
  assert.ok(p.selectedDayCourses.value.some(course => course.name === '交互原型实验'))
})

test('甲的撤权身份回包迟到时不清除乙，乙收到明确无权后不保留学生会话', async (t) => {
  const f = await fixture()
  await f.publish(0, snapshots.a.published)
  await f.publish(1, snapshots.b.published)
  await f.login(0)
  const account = useCampusAccount()
  const academic = useAcademicSession()
  const app = f.page(CampusApp)
  const table = f.page(TimetablePage)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => {
    app.hooks.onHide()
    table.hooks.onUnload()
  })
  app.hooks.onShow()
  table.hooks.onLoad({ source: 'personal', date: '2026-11-25' })
  await table.hooks.onShow()
  assert.ok(table.view.selectedDayCourses.value.some(course => course.name === '羽毛球'))

  await f.admin.setEligibility({ studentRef: f.seeds[0].studentRef, termId, disabled: true })
  const reached = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const original = uni.request
  uni.request = async (options) => {
    const reply = await original(options)
    if (options.data.action === 'getStudentAccountSession') {
      assert.equal(reply.data.data.authenticated, false)
      reached.resolve()
      await resume.promise
    }
    return reply
  }
  t.mock.timers.tick(30000)
  await reached.promise
  await account.signOut()
  f.switchWechat()
  uni.request = original
  await f.login(1)
  const bindingId = account.identity.bindingId
  resume.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(account.identity.bindingId, bindingId)
  assert.equal(account.identity.maskedStudentNumber, '00****02')
  assert.equal(academic.timetableSource, 'published')
  assert.ok(table.view.selectedDayCourses.value.some(course => course.name === '篮球'))
  assert.equal(table.view.selectedDayCourses.value.some(course => course.name === '羽毛球'), false)

  uni.request = options => options.data.action === 'getStudentAccountSession'
    ? Promise.resolve({ data: { ok: false, error: { code: 'UNAUTHORIZED', message: '合成身份已失效' } } })
    : original(options)
  await account.refresh()
  assert.equal(account.identity, null)
  assert.equal(account.schoolSession, false)
  assert.equal(account.statusIssue, '')
  assert.equal(account.publication, undefined)
  assert.equal(f.device.has('jiangyue:campus-account:session:v1:local:'), false)
  assert.equal(academic.timetableSource, 'legacy')
})

test('仍在待同步的学生也会前台复核，撤权后清除会话', async (t) => {
  const f = await fixture()
  await f.login(0)
  const account = useCampusAccount()
  const academic = useAcademicSession()
  assert.equal(academic.timetableSource, 'pending')
  const app = f.page(CampusApp)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(app.hooks.onHide)
  app.hooks.onShow()
  await f.admin.setEligibility({ studentRef: f.seeds[0].studentRef, termId, disabled: true })
  t.mock.timers.tick(30000)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.actions, ['loginStudentAccount', 'getMyTimetable', 'getStudentAccountSession'])
  assert.equal(account.identity, null)
  assert.equal(academic.timetableSource, 'legacy')
})

test('旧体验会话不能获取正式课表，离线与错误初始凭证分开提示', async () => {
  const f = await fixture()
  const legacy = await f.api({ action: 'registerCampusAccount', input: { studentNumber: '00102001', password: 'legacy-test-password' } }, 'fictional-wx-a', f.config.appId)
  f.device.set('jiangyue:campus-account:session:v1:local:', legacy.data.token)
  const account = useCampusAccount()
  await account.refresh()
  assert.equal(account.schoolSession, false)
  assert.equal(account.identity.bindingId, undefined)
  assert.deepEqual(f.actions, ['getCampusAccountSession'])
  const p = f.page()
  assert.equal(p.view.showDetails.value, true)
  p.hooks.onLoad({ mode: 'activate' })
  assert.equal(p.view.mode.value, 'activate')
  assert.equal(p.view.showDetails.value, false)
  p.view.studentNumber.value = '00102001'
  p.view.password.value = f.seeds[0].initialPassword
  await p.view.submit()
  assert.match(p.view.error.value, /请填写学籍登记的姓名/)
  assert.deepEqual(f.actions, ['getCampusAccountSession'])
  p.view.name.value = f.seeds[1].name
  await p.view.submit()
  assert.match(p.view.error.value, /不匹配/)
  assert.equal(account.schoolSession, false)
  uni.request = async () => Promise.reject(new Error('offline'))
  await p.view.submit()
  assert.match(p.view.error.value, /连接本机账号服务/)
  p.hooks.onHide()
  assert.equal(p.view.name.value, '')
  assert.equal(p.view.proof.value, '')
  assert.equal(p.view.password.value, '')
})

test('本机学生试点独立启用、还原和退出，不串用演示身份、端口或会话缓存', async (t) => {
  globalThis.__campusAccountBuildEnv = { VITE_LOCAL_STUDENT_PILOT: 'true' }
  t.after(() => {
    delete globalThis.__campusAccountBuildEnv
  })
  const f = await fixture({ pilotPort: 41792 })
  const oldKey = 'jiangyue:campus-account:session:v1:local:'
  const pilotKey = 'jiangyue:campus-account:session:v1:local-student-pilot'
  const oldSession = { kind: 'student', token: 'synthetic-old-session' }
  f.device.set(oldKey, oldSession)
  f.device.set(pilotKey, 'obsolete-string-token')
  const account = useCampusAccount()
  const academic = useAcademicSession()
  await account.refresh()
  academic.bindDemo('a')
  academic.setDemoScheduleState('moved')
  assert.equal(account.demoAccountsEnabled, false)
  assert.equal(academic.preview, false)
  assert.equal(academic.bound, false)
  assert.deepEqual(f.actions, [])
  await f.publish(0, snapshots.a.published)
  await f.login(0)
  assert.deepEqual(f.actions, ['loginStudentAccount', 'getMyTimetable'])
  assert.equal(account.schoolSession, true)
  assert.equal(academic.student, null)
  assert.ok(academic.lessonsForDay(localDate('2026-11-25')).blocks.some(block => block.courseName === '羽毛球'))
  assert.equal(f.device.get(pilotKey).kind, 'student')
  assert.deepEqual(f.device.get(oldKey), oldSession)

  f.device.delete(oldKey)
  globalThis.__campusAccountBuildEnv.VITE_LOCAL_STUDENT_PILOT = 'false'
  setActivePinia(createPinia())
  const demo = useCampusAccount()
  await demo.refresh()
  assert.equal(demo.schoolSession, false)
  assert.equal(useAcademicSession().preview, true)
  assert.deepEqual(f.actions, ['loginStudentAccount', 'getMyTimetable'])

  globalThis.__campusAccountBuildEnv.VITE_LOCAL_STUDENT_PILOT = 'true'
  setActivePinia(createPinia())
  f.device.set(oldKey, oldSession)
  const restored = useCampusAccount()
  await restored.refresh()
  assert.equal(restored.identity.maskedStudentNumber, '00****01')
  await restored.signOut()
  assert.deepEqual(f.actions.slice(-3), ['getStudentAccountSession', 'getMyTimetable', 'logoutStudentAccount'])
  assert.equal(restored.publication, undefined)
  assert.equal(useAcademicSession().preview, false)
  assert.equal(f.device.has(pilotKey), false)
  assert.deepEqual(f.device.get(oldKey), oldSession)
})

test('同一设备的名单甲乙端各自启用、恢复、显示本人课表和退出，不能复用对方、owner 或旧体验会话', async (t) => {
  t.after(() => {
    delete globalThis.__campusAccountBuildEnv
  })
  const f = await fixture()
  const scope = 'jiangyue:campus-account:session:v1:'
  const aKey = `${scope}local-roster-pilot-a`
  const bKey = `${scope}local-roster-pilot-b`
  const oldKey = `${scope}local:`
  const ownerKey = `${scope}local-student-pilot`
  const other = { kind: 'student', token: 'unrelated-test-session' }
  f.device.set(oldKey, other)
  f.device.set(ownerKey, other)
  f.device.set(aKey, 'obsolete-legacy-string')
  await f.publish(0, snapshots.a.published)
  await f.publish(1, snapshots.b.published)
  function open(side) {
    globalThis.__campusAccountBuildEnv = { VITE_LOCAL_ROSTER_PILOT: side }
    f.switchWechat(side, side === 'a' ? 41920 : 41921)
    setActivePinia(createPinia())
    return useCampusAccount()
  }
  function sports() {
    const day = useAcademicSession().lessonsForDay(localDate('2026-11-25'))
    return day.blocks.filter(row => row.courseCode === 'PE101').map(row => row.courseName)
  }

  const a = open('a')
  await a.refresh()
  assert.deepEqual(f.actions, [])
  assert.equal(a.rosterPilot, 'a')
  assert.equal(a.demoAccountsEnabled, false)
  const form = f.page().view
  assert.equal(form.rosterSide.value, '甲端')
  await form.submit()
  assert.match(form.error.value, /学号需/)
  useAcademicSession().bindDemo('a')
  assert.equal(useAcademicSession().bound, false)
  await f.login(0)
  const aSession = f.device.get(aKey)
  assert.equal(aSession.kind, 'student')
  assert.deepEqual(sports(), ['羽毛球'])
  const actionsBeforeRecords = f.actions.length
  await useAcademicSession().refreshRecords()
  assert.equal(useAcademicSession().recordsScope, '')
  assert.equal(f.actions.length, actionsBeforeRecords)

  const b = open('b')
  const before = f.actions.length
  await b.refresh()
  assert.equal(f.actions.length, before)
  assert.equal(b.identity, null)
  assert.equal(b.rosterPilot, 'b')
  assert.equal(f.page().view.rosterSide.value, '乙端')
  useAcademicSession().bindDemo('b')
  assert.equal(useAcademicSession().bound, false)
  assert.deepEqual(sports(), [])
  f.device.set(bKey, aSession)
  const copied = open('b')
  await copied.refresh()
  assert.deepEqual(f.actions.slice(before), ['getStudentAccountSession'])
  assert.equal(copied.identity, null)
  assert.equal(f.device.has(bKey), false)
  assert.deepEqual(sports(), [])
  await f.login(1)
  const bSession = f.device.get(bKey)
  assert.notEqual(bSession.token, aSession.token)
  assert.deepEqual(sports(), ['篮球'])

  const restoredA = open('a')
  await restoredA.refresh()
  assert.deepEqual(sports(), ['羽毛球'])
  await restoredA.signOut()
  assert.equal(f.device.has(aKey), false)
  assert.deepEqual(f.device.get(bKey), bSession)
  const restoredB = open('b')
  await restoredB.refresh()
  assert.deepEqual(sports(), ['篮球'])
  assert.deepEqual(f.device.get(ownerKey), other)
  assert.deepEqual(f.device.get(oldKey), other)
  f.device.delete(ownerKey)
  f.device.delete(oldKey)
  const afterRoster = f.actions.length
  for (const build of [{ VITE_LOCAL_STUDENT_PILOT: 'true' }, {}]) {
    globalThis.__campusAccountBuildEnv = build
    setActivePinia(createPinia())
    const account = useCampusAccount()
    await account.refresh()
    assert.equal(account.identity, null)
    assert.equal(account.rosterPilot, null)
  }
  assert.equal(f.actions.length, afterRoster)
  assert.deepEqual(f.device.get(bKey), bSession)
})

test('本机合成学业记录按本人会话读取，退出后到达的回包不会恢复成绩', async (t) => {
  globalThis.__campusAccountBuildEnv = { VITE_LOCAL_ROSTER_PILOT: 'a', VITE_LOCAL_SYNTHETIC_ACADEMICS: 'true' }
  t.after(() => {
    delete globalThis.__campusAccountBuildEnv
  })
  const f = await fixture({ pilotPort: 41920 })
  const account = useCampusAccount()
  const academic = useAcademicSession()
  await f.login(0)
  assert.equal(academic.recordsScope, 'fixture')
  const token = f.device.get('jiangyue:campus-account:session:v1:local-roster-pilot-a').token
  const previousRequest = uni.request
  const rows = { termId, exams: [], grades: [{ code: 'TEST101', name: '模拟考核', kind: '测试', published: '', score: 92 }] }
  let delayed = false
  let finishRequest
  t.mock.method(uni, 'request', async (options) => {
    if (options.data.action !== 'getMyAcademicRecords')
      return previousRequest(options)
    assert.equal(options.url, 'http://127.0.0.1:41920/campus-account')
    assert.deepEqual(options.data.input, { sessionToken: token, termId })
    if (delayed)
      await new Promise((resolve) => { finishRequest = resolve })
    return { data: { ok: true, data: rows } }
  })

  await academic.refreshRecords()
  assert.deepEqual(academic.academicRecords, rows)
  assert.equal(academic.academicRecordsState, 'ready')
  delayed = true
  const oldRequest = academic.refreshRecords()
  assert.equal(academic.academicRecords, undefined)
  assert.equal(academic.academicRecordsState, 'loading')
  await account.signOut()
  finishRequest()
  await oldRequest
  assert.equal(academic.recordsScope, '')
  assert.equal(academic.academicRecords, undefined)
})

test('停在成绩页时自动复核授权，后台撤权后清除已展开分数', async (t) => {
  globalThis.__campusAccountBuildEnv = { VITE_LOCAL_ROSTER_PILOT: 'a', VITE_LOCAL_SYNTHETIC_ACADEMICS: 'true' }
  t.after(() => {
    delete globalThis.__campusAccountBuildEnv
  })
  const f = await fixture({ pilotPort: 41920 })
  await f.login(0)
  const academic = useAcademicSession()
  const request = uni.request
  const grades = [{ code: 'TEST101', name: '模拟考核', kind: '测试', published: '', score: 92 }]
  const getRecords = t.mock.method(uni, 'request', async (options) => {
    if (options.data.action !== 'getMyAcademicRecords')
      return request(options)
    const result = await request({ ...options, data: { ...options.data, action: 'getMyTimetable' } })
    return result.data.ok ? { data: { ok: true, data: { termId, exams: [], grades } } } : result
  })
  const settle = () => new Promise(resolve => setImmediate(resolve))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { hooks, view } = f.page(GradesPage)
  t.after(hooks.onUnload)

  hooks.onShow()
  await settle()
  view.visible.value = true
  assert.deepEqual(view.rows.value, grades)
  t.mock.timers.tick(5000)
  assert.deepEqual(view.rows.value, grades)
  await settle()
  assert.equal(view.visible.value, true)
  assert.deepEqual(view.rows.value, grades)

  hooks.onHide()
  t.mock.timers.tick(10000)
  assert.equal(getRecords.mock.callCount(), 2)
  hooks.onShow()
  await settle()
  view.visible.value = true
  await f.admin.setEligibility({ studentRef: f.seeds[0].studentRef, termId, disabled: true })
  t.mock.timers.tick(5000)
  await settle()
  assert.deepEqual(view.rows.value, [])
  assert.equal(view.visible.value, false)
  assert.equal(academic.recordsScope, '')
  assert.equal(academic.academicRecords, undefined)
  assert.equal(f.device.has('jiangyue:campus-account:session:v1:local-roster-pilot-a'), false)
  t.mock.timers.tick(10000)
  assert.equal(getRecords.mock.callCount(), 4)
})

test('本机误开个人与名单试点时展示配置问题、阻止提交，并保持会话缓存不动', async (t) => {
  t.after(() => {
    delete globalThis.__campusAccountBuildEnv
  })
  globalThis.__campusAccountBuildEnv = { VITE_LOCAL_STUDENT_PILOT: 'true', VITE_LOCAL_ROSTER_PILOT: 'b' }
  const f = await fixture()
  const touched = []
  for (const op of ['getStorageSync', 'setStorageSync', 'removeStorageSync', 'request']) {
    uni[op] = () => {
      touched.push(op)
      throw new Error(`unexpected ${op}`)
    }
  }
  const account = useCampusAccount()
  await account.refresh()
  assert.match(account.statusIssue, /同时启用/)
  assert.equal(useAcademicSession().preview, false)
  await assert.rejects(account.signIn('login', { studentNumber: '00102001', password: 'conflict-test-password' }), /同时启用/)
  assert.deepEqual(touched, [])
  assert.equal(account.publication, undefined)
  assert.deepEqual(f.actions, [])
})

test('重新打开已登录账号时保留课表链接的日期和周视图', async () => {
  const f = await fixture()
  await f.publish(0, snapshots.a.published)
  await f.login(0)
  setActivePinia(createPinia())
  const table = f.page(TimetablePage)
  const day = '2026-10-21'
  table.hooks.onLoad({ source: 'personal', date: day, view: 'week' })
  try {
    await table.hooks.onShow()
    assert.equal(table.view.usePersonal.value, true)
    assert.equal(table.view.viewMode.value, 'week')
    assert.equal(dateKey(table.view.selectedDayDate.value), day)
    assert.ok(table.view.selectedDayCourses.value.some(course => course.name === '羽毛球'))
  }
  finally {
    table.hooks.onUnload()
  }
})

test('学生账号在校历和学业中心读取同一天的本人课程，授权或读取失败时收起上次课程', async () => {
  const f = await fixture()
  const account = useCampusAccount()
  const academic = useAcademicSession()
  const day = '2026-11-25'
  await f.publish(0, snapshots.a.published)
  await f.login(0)
  const calendar = f.page(CalendarPage).view
  calendar.chooseDay({ key: day, inMonth: true })
  const hub = f.page(AcademicHub).view
  hub.anchor.value = localDate(day)
  hub.selected.value = 2
  assert.equal(academic.preview, false)
  assert.equal(hub.showAgenda.value, true)
  await f.publish(0, snapshots.a.moved)
  await account.refresh()
  const sport = hub.lessons.value.find(item => item.courseName === '羽毛球')
  assert.equal(sport.room, '体育馆 B 场')
  assert.equal(sport.previousRoom, '体育馆 A 场')
  assert.deepEqual(calendar.dayLessons.value, hub.lessons.value)
  calendar.openDayTimetable(sport.key)
  hub.timetable(sport.key)
  const lessonLink = `/pages/timetable/index?source=personal&date=${day}&lesson=${encodeURIComponent(sport.key)}`
  assert.deepEqual(f.routes.slice(-2), [lessonLink, lessonLink])

  const original = uni.request
  uni.request = options => options.data.action === 'getMyTimetable'
    ? Promise.resolve({ data: { ok: false, error: { code: 'ACCESS_DENIED', message: '本学期未授权' } } })
    : original(options)
  await account.refresh()
  assert.equal(academic.unavailableTitle, '本学期课表未获授权')
  assert.deepEqual(hub.lessons.value, [])
  assert.deepEqual(calendar.dayLessons.value, [])
  assert.equal(account.previousPublication, undefined)
  calendar.openDayTimetable()
  hub.timetable()
  const dayLink = `/pages/timetable/index?source=personal&date=${day}`
  assert.deepEqual(f.routes.slice(-2), [dayLink, dayLink])

  uni.request = original
  await account.refresh()
  assert.ok(calendar.dayLessons.value.some(item => item.room === '体育馆 B 场'))
  uni.request = async () => Promise.reject(new Error('offline'))
  await account.refresh()
  assert.equal(academic.school, true)
  assert.equal(academic.unavailableTitle, '个人课表暂时无法读取')
  assert.equal(academic.preview, false)
  assert.equal(hub.showAgenda.value, true)
  assert.deepEqual(hub.lessons.value, [])
  assert.deepEqual(calendar.dayLessons.value, [])
})
