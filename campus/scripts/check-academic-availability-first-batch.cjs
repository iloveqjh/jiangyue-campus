const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const process = require('node:process')
const { createApi } = require('../cloudfunctions/communityApi/lib/api.js')
const { createStudentProvisioning } = require('../cloudfunctions/communityApi/lib/student-records.js')
const { memoryDb } = require('../cloudfunctions/communityApi/test-support/memory-db.js')

const { chromium } = require(process.env.JY_PLAYWRIGHT || 'playwright')
const root = path.join(__dirname, '..')
const target = 'data/activity-availability-public.json'
const fixture = require('../tests/fixtures/academic-availability-first-batch.json')

const instant = new Date('2026-12-03T09:30:00+08:00')
const origin = 'http://127.0.0.1:41920'
const clock = () => instant.getTime()
const configuration = { schoolId: 'synthetic-availability-school', appId: 'synthetic-availability-app', lookupKey: 'synthetic-availability-only-local-test-key' }
const students = [
  { name: '联跑学生甲', studentNumber: '00003101', studentRef: 'fixture-av-a', actor: 'fixture-wechat-a', birth: '20080409', password: 'Synthetic-week-pass-a', courses: ['甲第十二周课', '甲第十三周课'] },
  { name: '联跑学生乙', studentNumber: '00003102', studentRef: 'fixture-av-b', actor: 'fixture-wechat-b', birth: '20090308', password: 'Synthetic-week-pass-b', courses: ['乙第十二周课', '乙第十三周课'] },
]
const testDates = ['2026-12-03', '2026-12-10', '2026-12-17']
const phases = []
let phase = '准备隔离构建'
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.json': 'application/json' }

function buildInTemp(scratch) {
  const source = path.join(scratch, 'source')
  const output = path.join(scratch, 'h5')
  fs.mkdirSync(path.join(source, 'scripts'), { recursive: true })
  const sourceRoot = path.join(root, 'src')
  fs.cpSync(sourceRoot, path.join(source, 'src'), {
    recursive: true,
    filter: name => name !== path.join(sourceRoot, 'data', 'timetable-demo.ts') && name !== path.join(sourceRoot, target),
  })
  const sharedRuntime = [
    'campus-notice-facts.mjs',
    'campus-notice-input.mjs',
    'campus-notice-wire.mjs',
    'campus-notice.mjs',
    'campus-product-guide.json',
    'campus-product-match.mjs',
    'campus-sections.mjs',
    'campus-task-scope.mjs',
    'product-intent-model.json',
    'product-intent-vector.mjs',
    'spoken-score.mjs',
  ].map(name => `cloudfunctions/communityApi/lib/${name}`)
  for (const name of ['package.json', 'tsconfig.json', 'components.d.ts', 'index.html', 'vite.config.ts', 'scripts/dev-server-security.mjs', ...sharedRuntime]) {
    fs.mkdirSync(path.dirname(path.join(source, name)), { recursive: true })
    fs.copyFileSync(path.join(root, name), path.join(source, name))
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(source, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  fs.writeFileSync(path.join(source, 'src', target), `${JSON.stringify(fixture, null, 2)}\n`)
  const cli = require.resolve('@dcloudio/vite-plugin-uni/bin/uni.js')
  console.log(`隔离 H5 编译目录 ${output}`)
  execFileSync(process.execPath, [cli, 'build', '-p', 'h5', '--outDir', output], {
    cwd: source,
    env: {
      ...process.env,
      UNI_OUTPUT_DIR: output,
      VITE_COMMUNITY_BACKEND: 'local',
      VITE_CLOUDBASE_ENV_ID: '',
      VITE_LOCAL_STUDENT_PILOT: '',
      VITE_LOCAL_ROSTER_PILOT: 'a',
      VITE_LOCAL_SYNTHETIC_ACADEMICS: 'true',
      VITE_CAMPUS_TIMETABLE_LOGIN_GUIDE: 'true',
    },
    stdio: 'inherit',
  })
  return output
}

async function fakeSchool() {
  const db = memoryDb()
  const api = createApi(db, { studentAccounts: configuration, now: clock })
  const provision = createStudentProvisioning(db, { ...configuration, now: clock })
  for (const [index, student] of students.entries()) {
    const { grantId } = await provision.provisionStudent({
      name: student.name,
      studentNumber: student.studentNumber,
      studentRef: student.studentRef,
      termId: fixture.termId,
      eligibleUntil: Date.parse('2027-01-20T00:00:00.000Z'),
      onlineVerification: { birthDate: student.birth, candidateNumber: String(index + 1).padStart(14, '0') },
    })
    const stamp = '2026-12-01T01:00:00.000Z'
    await provision.publishTimetable({
      studentRef: student.studentRef,
      termId: fixture.termId,
      grantId,
      publication: {
        state: 'ready',
        termId: fixture.termId,
        revision: 1,
        sourceExportedAt: stamp,
        verifiedAt: stamp,
        publishedAt: stamp,
        items: student.courses.map((courseName, lesson) => ({ courseCode: `SYNTH-${index}-${lesson}`, courseName, weekday: 4, sections: [4], weeks: [12 + lesson], room: '合成上课点' })),
      },
    })
  }
  return api
}

async function checkBrowser(browser, build) {
  const api = await fakeSchool()
  let actor = students[0].actor
  let offline = false
  const calls = []
  const errors = []
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', serviceWorkers: 'block' })
  try {
    await context.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin)
        return route.abort()
      if (request.method() === 'POST' && url.pathname === '/campus-account') {
        const event = request.postDataJSON()
        const entry = { action: event.action, offline }
        calls.push(entry)
        if (offline)
          return route.abort()
        const response = await api(event, actor, configuration.appId)
        entry.ok = response.ok
        return route.fulfill({ status: 200, contentType: 'application/json', json: response })
      }
      if (request.method() !== 'GET')
        return route.abort()
      const file = path.resolve(build, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`)
      if (!file.startsWith(build + path.sep))
        return route.abort()
      try {
        return await route.fulfill({ status: 200, contentType: mime[path.extname(file)] || 'application/octet-stream', body: await fsp.readFile(file) })
      }
      catch {
        return route.fulfill({ status: 404, body: '' })
      }
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.name))
    page.setDefaultTimeout(9000)
    await page.clock.setFixedTime(instant)
    const by = (value, exact = true) => page.getByText(value, { exact }).filter({ visible: true }).last()
    let navigation = 0
    const enter = route => page.goto(`${origin}/?scenario=${++navigation}#${route}`)
    const room = () => page.locator('.room-row:visible').filter({ hasText: '联跑教室' })
    const groupRoute = date => `/pages/availability/index?date=${date}&start=14:00&end=15:00`
    const roomRoute = date => `/pages/rooms/index?date=${date}&start=14:00&end=15:00`
    const timetableRoute = date => `/pages/timetable/index?date=${date}&view=week`
    const dayResult = (date) => {
      const [, month, day] = date.split('-')
      return page.locator('.result-day:visible').filter({ hasText: `${Number(month)}月${Number(day)}日` })
    }
    const caseRows = []
    phase = '学生入口'
    await enter(timetableRoute(testDates[0]))
    await page.locator('uni-navigator:visible').filter({ hasText: '查共同空档' }).tap()
    await by('选择班组').waitFor()
    await enter('/pages/services/index')
    await page.locator('uni-navigator:visible').filter({ hasText: '查空教室' }).tap()
    await by('空教室').waitFor()
    phases.push('从课表点进共同空档，从校园服务点进空教室')

    const selectGroups = async (date) => {
      await enter(groupRoute(date))
      await page.locator('.range-editor .summary:visible').filter({ hasText: '时间范围' }).tap()
      await page.locator('.control:visible').filter({ hasText: '开始日期' }).filter({ hasText: date }).waitFor()
      await page.locator('.range-editor .summary:visible').filter({ hasText: '收起' }).tap()
      const chips = page.locator('.chips:visible')
      for (const name of ['联跑甲班', '联跑乙班'])
        await chips.getByText(name, { exact: false }).click()
      await by('查看连续空档').tap()
    }
    for (const [index, date] of testDates.entries()) {
      phase = `同星期对照 ${date}`
      await selectGroups(date)
      const block = dayResult(date).locator('.range-option:visible')
      const option = dayResult(date).locator('.option:visible')
      if (index === 0) {
        await block.waitFor()
        assert.equal(await block.getAttribute('aria-expanded'), 'false')
        assert.equal(await option.count(), 0)
        assert.equal(await by('查这个时段的教室').count(), 0)
        await block.tap()
        await option.waitFor()
        assert.equal(await block.getAttribute('aria-expanded'), 'true')
        assert.equal(await by('查这个时段的教室').count(), 0)
        await option.click()
        await by('请成员自行确认', false).waitFor()
        await by('查这个时段的教室').click()
        await page.waitForURL(url => url.hash.startsWith('#/pages/rooms/index'))
        const query = new URLSearchParams(new URL(page.url()).hash.split('?')[1])
        assert.deepEqual([query.get('date'), query.get('start'), query.get('end')], [date, '14:00', '15:00'])
      }
      else {
        await by('没有可确认的连续时段', false).waitFor()
        assert.equal(await block.count(), 0)
        assert.equal(await option.count(), 0)
        if (index === 2)
          await by('资料覆盖待确认', false).waitFor()
        await enter(roomRoute(date))
      }
      await room().waitFor()
      const expectedStatus = ['available', 'occupied', 'unknown'][index]
      await room().locator(`.status.${expectedStatus}`).waitFor()
      if (index === 0)
        await by('活动草稿不会占用教室', false).waitFor()
      else
        assert.match(await room().textContent(), index === 1 ? /考试/ : /覆盖待确认/)
      caseRows.push({ date, suggestions: index === 0 ? 1 : 0, room: expectedStatus })
    }
    phases.push('三个同星期日期分别为可建议、考试占用和覆盖待核')

    phase = '调休和场地封场'
    await selectGroups('2026-10-10')
    await by('没有可确认的连续时段', false).waitFor()
    await enter(roomRoute('2026-10-10'))
    await room().locator('.status.occupied').waitFor()
    assert.match(await room().textContent(), /固定调课/)
    await selectGroups('2026-12-18')
    await dayResult('2026-12-18').locator('.range-option:visible').waitFor()
    await enter(roomRoute('2026-12-18'))
    await room().locator('.status.closed').waitFor()
    assert.match(await room().textContent(), /关闭|封场/)
    phases.push('调休只影响相应日期，封场不等于成员有课')

    phase = '学校快照到期'
    await page.clock.setFixedTime(new Date(fixture.validUntil))
    await enter(roomRoute(testDates[0]))
    await room().locator('.status.unknown').waitFor()
    assert.match(await room().textContent(), /过期/)
    await selectGroups(testDates[0])
    await by('过期', false).waitFor()
    assert.equal(await page.locator('.range-option:visible').count(), 0)
    assert.equal(await page.locator('.option:visible').count(), 0)
    await page.clock.setFixedTime(instant)
    phases.push('到期的教室和班组都不提供可用建议')

    const activate = async (student) => {
      if (student === students[0]) {
        await enter(timetableRoute(testDates[0]))
        await page.locator('uni-button.academic-entry:visible').filter({ hasText: '登录并查看个人课表' }).tap()
        await page.locator('uni-button.action:visible').filter({ hasText: '登录江粤校园' }).tap()
      }
      else {
        await enter('/pages/account/index')
      }
      await by('首次启用学生账号').click()
      const form = field => page.locator(`#campus-${field} input:visible`)
      for (const [field, value] of [['name', student.name], ['number', student.studentNumber], ['proof', student.birth], ['password', student.password]])
        await form(field).fill(value)
      await by('启用并登录').click()
      await page.waitForFunction(() => {
        const value = localStorage.getItem('jiangyue:campus-account:session:v1:local-roster-pilot-a')
        return value?.includes('token')
      })
    }
    phase = '学生甲首登后断网切周'
    await activate(students[0])
    await page.locator('uni-button.action:visible').filter({ hasText: '查看我的课表' }).tap()
    await by(students[0].courses[0]).waitFor()
    assert.match(await page.locator('.week-title:visible').textContent(), /第\s*12\s*周/)
    offline = true
    await page.locator('button[aria-label="下一周"]:visible, uni-button[aria-label="下一周"]:visible').first().click()
    await by(students[0].courses[1]).waitFor()
    assert.match(await page.locator('.week-title:visible').textContent(), /第\s*13\s*周/)
    assert.equal(await by(students[0].courses[0]).count(), 0)
    offline = false
    phases.push('从个人课表入口首次启用，同一已核身份的整学期快照可断网切周，标题与课程一致')

    phase = '退出甲后登录乙'
    await enter('/pages/account/index')
    await by('退出江粤校园账号').click()
    await by('微信快捷登录').waitFor()
    actor = students[1].actor
    await activate(students[1])
    await enter(timetableRoute(testDates[0]))
    await by(students[1].courses[0]).waitFor()
    assert.equal(await by(students[0].courses[0]).count(), 0)
    assert.equal(await by(students[0].courses[1]).count(), 0)
    assert.deepEqual(errors, [])
    phases.push('乙登录后只看到乙的课表')
    return { cases: caseRows, phases, requests: calls.length, pageErrors: errors }
  }
  finally {
    await context.close()
  }
}

async function main() {
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'src', target), 'utf8')), null, '默认学校发布数据必须为空')
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jy-academic-availability-cross-'))
  const build = process.env.JY_CROSS_BUILD ? path.resolve(process.env.JY_CROSS_BUILD) : buildInTemp(scratch)
  const browser = await chromium.launch({ headless: true })
  try {
    const result = await checkBrowser(browser, build)
    const output = path.resolve(process.env.JY_CROSS_REPORT || path.join(scratch, 'report.json'))
    await fsp.writeFile(output, `${JSON.stringify({ mode: 'synthetic-h5-browser', ...result }, null, 2)}\n`, { flag: 'wx' })
    console.log(`PASS ${result.phases.length} 个学生页面验收阶段 · ${output}`)
  }
  finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(phase, error)
  process.exitCode = 1
})
