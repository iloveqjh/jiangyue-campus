const assert = require('node:assert/strict')
const { execFile, spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const process = require('node:process')
const { createInterface } = require('node:readline')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')

const { chromium } = require(process.env.JY_PLAYWRIGHT || 'playwright')

const candidate = path.join(__dirname, '..')
const localRoot = path.resolve(process.env.JY_PILOT_OUTPUT || path.join(os.tmpdir(), 'jy-persistent-roster-pilot'))
const evidence = process.env.JY_PILOT_EVIDENCE
const batchMode = process.env.JY_PILOT_ROSTER_BATCH === '1'
const syntheticAcademics = process.env.JY_PILOT_SYNTHETIC_ACADEMICS === '1'
const fixtures = require('../src/data/academic-demo-publications.json')

const execute = promisify(execFile)
const serviceScript = 'scripts/persistent-timetable-pilot.mjs'
const actors = [
  { mode: 'a', port: 41920, name: '试点甲', number: 'JYFIX001', initial: 'Fixture-A7p9q2m4k6t8', password: 'Fixture-Page-A-24m6q8', own: '羽毛球', other: '篮球', room: '体育馆 A 场' },
  { mode: 'b', port: 41921, name: '试点乙', number: 'JYFIX002', initial: 'Fixture-B8r3n5h7s9v2', password: 'Fixture-Page-B-27m4q9', own: '篮球', other: '羽毛球', room: '篮球场 2 号场' },
]
// Intentionally distinct for the same synthetic course code. Zero is a supplied value.
const sampleCredits = { a: 1.5, b: 0 }
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.json': 'application/json' }
let stage = '准备合成文件'

async function waitFor(find, description) {
  for (let index = 0; index < 180; index++) {
    const value = find()
    if (value)
      return value
    await delay(50)
  }
  throw new Error(description)
}

async function runTogether(jobs) {
  const results = await Promise.allSettled(jobs)
  const failed = results.find(result => result.status === 'rejected')
  if (failed)
    throw failed.reason
  return results.map(result => result.value)
}

async function prepareSources(directory) {
  const samples = [
    ['a-initial.json', 'a', fixtures.a.published],
    ['b-initial.json', 'b', fixtures.b.published],
    ['a-updated.json', 'a', fixtures.a.moved],
  ]
  for (const [name, actor, snapshot] of samples) {
    const items = snapshot.items.map(item => syntheticAcademics && item.courseCode === 'PE101'
      ? { ...item, credits: sampleCredits[actor] }
      : item)
    const input = { studentRef: `fixture-student-${actor}`, termId: snapshot.termId, items }
    await fs.writeFile(path.join(directory, name), `${JSON.stringify(input, null, 2)}\n`)
  }
}

async function prepareRoster(directory) {
  const rosterActors = actors.map((actor, index) => ({
    ...actor,
    name: `批量试点${index ? '乙' : '甲'}`,
    number: String(index + 1).padStart(8, '0'),
  }))
  const time = Date.now()
  const input = {
    schemaVersion: 1,
    termId: fixtures.a.published.termId,
    students: rosterActors.map(actor => ({
      studentRef: `fixture-student-${actor.mode}`,
      studentNumber: actor.number,
      name: actor.name,
      qualification: 'pilot',
      status: 'active',
      eligibleFrom: new Date(time - 3600000).toISOString(),
      eligibleUntil: new Date(time + 30 * 86400000).toISOString(),
    })),
  }
  await fs.writeFile(path.join(directory, 'roster.json'), JSON.stringify(input, null, 2))
  const run = async (...args) => {
    const { stdout } = await execute(process.execPath, [serviceScript, directory, ...args], { cwd: candidate, windowsHide: true })
    return stdout
  }
  assert.match(await run('--roster-check', 'roster.json'), /^ROSTER_CHECK /)
  assert.match(await run('--roster-import', 'roster.json'), /^ROSTER_IMPORTED /)
  assert.match(await run('--roster-issue', 'page-acceptance', ...input.students.map(student => student.studentRef)), /^ROSTER_ISSUED /)
  const { credentials } = JSON.parse(await fs.readFile(path.join(directory, 'initial-page-acceptance.json'), 'utf8'))
  return rosterActors.map((actor, index) => ({ ...actor, initial: credentials[index].initialPassword }))
}

async function startPilot(directory) {
  const mode = batchMode ? ['--roster-serve', 'fixture-student-a', 'fixture-student-b'] : []
  if (syntheticAcademics)
    mode.push('--synthetic-academics')
  const child = spawn(process.execPath, [serviceScript, directory, ...mode], {
    cwd: candidate,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const closed = once(child, 'close')
  const lines = []
  createInterface({ input: child.stdout }).on('line', line => lines.push(line))
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null)
      child.stdin.end('quit\n')
    assert.deepEqual(await closed, [0, null])
  }
  try {
    await waitFor(() => lines.find(line => line.startsWith('READY ')), '本机试点未就绪，检查 41920/41921')
  }
  catch (error) {
    await stop().catch(() => {})
    throw error
  }
  return {
    stop,
    async publish(actor, seq, name) {
      const offset = lines.length
      child.stdin.write(`publish fixture-student-${actor} ${seq} ${name}\n`)
      const line = await waitFor(
        () => lines.slice(offset).find(row => /^(?:RECEIPT|ERROR) /.test(row)),
        '本机发布未返回回执',
      )
      assert.ok(line.startsWith('RECEIPT '), line)
      return JSON.parse(line.slice('RECEIPT '.length))
    },
    async revoke(studentRef) {
      const offset = lines.length
      child.stdin.write(`revoke ${studentRef}\n`)
      await waitFor(() => lines.slice(offset).includes(`REVOKED ${studentRef}`), '本机撤权未返回回执')
    },
  }
}

async function openActor(browser, actor) {
  const origin = `http://127.0.0.1:${actor.port}`
  const build = path.join(localRoot, `h5-${actor.mode}`)
  await fs.access(path.join(build, 'index.html'))
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    serviceWorkers: 'block',
  })
  const calls = []
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin)
      return route.abort()
    if (request.method() === 'POST' && url.pathname === '/campus-account') {
      const { action } = request.postDataJSON()
      const response = await fetch(origin + url.pathname, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Origin': origin },
        body: request.postData(),
      }).catch(() => null)
      if (!response)
        return route.abort()
      const json = await response.json()
      calls.push({ action, ok: json.ok, state: json.data?.state, revision: json.data?.revision, code: json.error?.code })
      return route.fulfill({ status: response.status, contentType: 'application/json', json })
    }
    if (request.method() !== 'GET')
      return route.abort()
    const file = path.resolve(build, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`)
    if (!file.startsWith(build + path.sep))
      return route.abort()
    try {
      return await route.fulfill({ contentType: mime[path.extname(file)] || 'application/octet-stream', body: await fs.readFile(file) })
    }
    catch {
      return route.fulfill({ status: 404, body: '' })
    }
  })
  const page = await context.newPage()
  await page.clock.setFixedTime(new Date('2026-11-25T12:40:00+08:00'))
  page.setDefaultTimeout(9000)
  const by = label => page.getByText(label, { exact: true }).filter({ visible: true }).last()
  const errors = []
  page.on('pageerror', error => errors.push(error.name))

  async function capture(name) {
    if (evidence)
      await page.screenshot({ animations: 'disabled', path: path.join(evidence, `${actor.mode}-${name}.png`) })
  }
  async function readSince(offset, state, revision) {
    await waitFor(() => calls.slice(offset).find(call =>
      call.action === 'getMyTimetable' && call.ok && call.state === state && call.revision === revision,
    ), `${actor.mode} 没有读到预期服务器快照`)
  }

  async function checkCourseDetail(room, name) {
    const sheet = page.locator('.sheet:visible').filter({ has: page.locator('.sheet-title', { hasText: actor.own }) })
    const close = sheet.locator('[aria-label="关闭课程详情"]')
    // A transitioning sheet can have a nonzero size before entering the screen.
    await close.click({ trial: true })
    await sheet.getByText(room, { exact: true }).waitFor()
    if (syntheticAcademics) {
      const value = sheet.locator('.detail-line').filter({ hasText: '学分' }).locator('.detail-value')
      assert.equal(await value.textContent(), String(sampleCredits[actor.mode]))
      const bounds = await value.boundingBox()
      assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= page.viewportSize().height)
    }
    if (name)
      await capture(name)
    await close.click()
    await sheet.waitFor({ state: 'hidden' })
  }

  async function backTo(label) {
    await page.evaluate(() => history.back())
    await by(label).waitFor()
  }

  async function readAcademicRecordsSince(offset) {
    await waitFor(() => calls.slice(offset).some(call => call.action === 'getMyAcademicRecords' && call.ok), `${actor.mode} 没有读到本人模拟考试和成绩`)
  }

  async function dismissFirstVisitGuide() {
    const begin = by('开始使用')
    if (await begin.isVisible()) {
      await begin.click()
      await begin.waitFor({ state: 'hidden' })
    }
  }

  return {
    calls,
    errors,
    async firstLogin() {
      await page.goto(origin)
      await page.locator('.dashboard:visible').waitFor()
      await dismissFirstVisitGuide()
      await by('我的').click()
      await page.locator('.account-link:visible').filter({ hasText: '登录江粤校园' }).click()
      await by('首次启用学生账号').click()
      await page.locator('#campus-name input:visible').fill(actor.name)
      await page.locator('#campus-number input:visible').fill(actor.number)
      await page.locator('#campus-password input:visible').fill(actor.initial)
      await page.locator('.submit:visible').click()
      await page.locator('.account-link:visible').filter({ hasText: '我的校园账号' }).waitFor()
      const offset = calls.length
      await by('首页').click()
      await by('个人课表待同步').waitFor()
      await readSince(offset, 'pending', undefined)
      assert.ok(calls.some(call => call.action === 'loginStudentAccount' && call.ok))
    },
    async schedule({ name, revision, room = actor.room, move, restart = false }) {
      const offset = calls.length
      if (restart) {
        await page.goto(origin)
      }
      else {
        await by('我的').click()
        await by('首页').click()
      }
      await readSince(offset, 'ready', revision)
      await by(actor.own).waitFor()
      await by(move ? `场地变更 · ${move}` : room).waitFor()
      await dismissFirstVisitGuide()
      assert.equal(await by(actor.other).count(), 0)
      if (name)
        await capture(`${name}-原首页紫卡`)
      await by('查看课表').click()
      await checkCourseDetail(move || room, name && `${name}-原课表详情`)
      await by('周表').click()
      const weekTitle = page.locator('.week-title:visible')
      assert.match(await weekTitle.textContent(), /第\s*11\s*周/)
      assert.equal(await page.locator('.day-head:visible').count(), 7)
      const blocks = page.locator('.course-block:visible')
      await blocks.filter({ hasText: actor.own }).filter({ hasText: room }).first().waitFor()
      assert.equal(await blocks.filter({ hasText: actor.other }).count(), 0)
      if (name)
        await capture(`${name}-原周表`)
      await blocks.filter({ hasText: actor.own }).filter({ hasText: room }).first().click()
      await checkCourseDetail(move || room, name && `${name}-周表点开详情`)
      await backTo('查看课表')
    },
    async academicSchedule({ name, room = actor.room }) {
      const shortcut = page.locator('.quick-grid [aria-label="校历"]:visible')
      if (await shortcut.count()) {
        await shortcut.click()
      }
      else {
        await page.locator('.quick-grid [aria-label="更多工具"]:visible').click()
        await page.locator('.directory-tool:visible').filter({ hasText: '校历' }).click()
      }
      const calendarLessons = page.locator('.personal-lesson:visible')
      await calendarLessons.filter({ hasText: actor.own }).filter({ hasText: room }).waitFor()
      assert.equal(await calendarLessons.filter({ hasText: actor.other }).count(), 0)
      await capture(`${name}-校历`)
      await backTo('查看课表')

      await by('我的').click()
      await page.locator('.personal-tools .tool:visible').filter({ hasText: '学业中心' }).click()
      const academicLessons = page.locator('.agenda .lesson:visible')
      await academicLessons.filter({ hasText: actor.own }).filter({ hasText: room }).waitFor()
      assert.equal(await academicLessons.filter({ hasText: actor.other }).count(), 0)
      await capture(`${name}-学业中心`)
    },
    async records() {
      const isA = actor.mode === 'a'
      const ownExam = isA ? '设计与观察' : '数据库实践'
      const otherExam = isA ? '数据库实践' : '设计与观察'
      const offset = calls.length
      const examLinks = page.locator('.exam-links .tile:visible')
      await examLinks.filter({ hasText: '考试安排' }).click()
      await readAcademicRecordsSince(offset)
      await by('本机教务模拟').waitFor()
      const exam = page.locator('.exam-toggle:visible').filter({ hasText: ownExam })
      await exam.waitFor()
      assert.equal(await by(otherExam).count(), 0)
      assert.match(await page.locator('.exam-tab:visible').first().textContent(), new RegExp(`待考\\s*${isA ? 2 : 1}`))
      await exam.click()
      await page.locator('.exam-info:visible').getByText('座位号', { exact: true }).waitFor()
      await capture('本人考试')
      await backTo('考试成绩')

      await examLinks.filter({ hasText: '考试成绩' }).click()
      await by('本机教务模拟').waitFor()
      const scores = page.locator('.score-reveal:visible')
      if (isA) {
        const masks = page.locator('.masked-score:visible')
        await masks.first().waitFor()
        assert.equal(await masks.count(), 2)
        await by('待公布').waitFor()
        assert.equal(await scores.count(), 0)
        await capture('分数默认隐藏')
        await by('显示分数').click()
        await scores.getByText('92', { exact: true }).waitFor()
        await scores.getByText('86', { exact: true }).waitFor()
        await capture('本人分数显示')
        await backTo('考试成绩')
        await examLinks.filter({ hasText: '考试成绩' }).click()
        await masks.first().waitFor()
        assert.equal(await masks.count(), 2)
        assert.equal(await scores.count(), 0)
      }
      else {
        await by('该学期暂无成绩记录').waitFor()
        assert.equal(await by('城市影像笔记').count(), 0)
        assert.equal(await scores.count(), 0)
        await capture('本人暂无成绩')
      }
      return { exam: ownExam, publishedGrades: isA ? 2 : 0, scoresMaskedOnEntry: isA }
    },
    async revealForRecheck() {
      await by('显示分数').click()
      await page.locator('.score-reveal:visible').getByText('92', { exact: true }).waitFor()
    },
    async waitForRevocation() {
      await by('登录学生账号后查看').waitFor({ timeout: 15_000 })
      assert.equal(await page.locator('.grade-row, .score-value, .visibility-button').count(), 0)
      await capture('前台撤权')
    },
    async recordsAfterRevoke(revoked) {
      const offset = calls.length
      await page.reload()
      if (revoked) {
        await by('登录学生账号后查看').waitFor()
        assert.equal(await page.locator('.grade-row:visible, .score-value:visible, .visibility-button:visible').count(), 0)
      }
      else {
        await readAcademicRecordsSince(offset)
        await by('本机教务模拟').waitFor()
        await by('该学期暂无成绩记录').waitFor()
      }
    },
  }
}

async function run() {
  assert.ok(!syntheticAcademics || batchMode, '模拟考试成绩只用于合成批量名单运行')
  await fs.mkdir(localRoot, { recursive: true })
  if (evidence)
    await fs.mkdir(evidence, { recursive: true })
  const directory = await fs.mkdtemp(path.join(localRoot, 'page-run-'))
  await prepareSources(directory)
  const participants = batchMode ? await prepareRoster(directory) : actors
  let pilot
  let browser
  try {
    stage = '启动持久服务和两个编译页面'
    pilot = await startPilot(directory)
    browser = await chromium.launch({ headless: true, executablePath: process.env.JY_CHROMIUM })
    const [a, b] = await runTogether(participants.map(actor => openActor(browser, actor)))
    stage = '从我的核对两人的姓名、学号和初始密码，并确认发布前状态'
    await runTogether([a.firstLogin(), b.firstLogin()])
    stage = '分别首次发布并核对首页紫卡、课表详情、周表'
    const a1 = await pilot.publish('a', 1, 'a-initial.json')
    const b1 = await pilot.publish('b', 1, 'b-initial.json')
    assert.equal(a1.revision, 1)
    assert.equal(b1.revision, 1)
    await runTogether([a.schedule({ name: '首次发布', revision: 1 }), b.schedule({ name: '首次发布', revision: 1 })])
    stage = '重启后从首页自动读取各自持久课表'
    await pilot.stop()
    pilot = await startPilot(directory)
    await runTogether([a.schedule({ revision: 1, restart: true }), b.schedule({ revision: 1, restart: true })])
    stage = '只发布甲的场地变更并重新进入页面'
    const a2 = await pilot.publish('a', 2, 'a-updated.json')
    assert.equal(a2.revision, 2)
    const replay = await pilot.publish('a', 1, 'a-initial.json')
    assert.deepEqual(replay, a1)
    const repeatedUpdate = await pilot.publish('a', 2, 'a-updated.json')
    assert.deepEqual(repeatedUpdate, a2)
    await runTogether([
      a.schedule({ name: '修订后', revision: 2, room: '体育馆 B 场', move: '体育馆 A 场 → 体育馆 B 场' }),
      b.schedule({ revision: 1 }),
    ])
    let records
    if (syntheticAcademics) {
      stage = '在校历和学业中心核对各自的课表修订'
      await runTogether([a.academicSchedule({ name: '修订后', room: '体育馆 B 场' }), b.academicSchedule({ name: '独立课表' })])
      stage = '分别核对本人考试、成绩及分数隐藏'
      const [aRecords, bRecords] = await runTogether([a.records(), b.records()])
      stage = '显示甲的分数，撤权后停在原页等自动收起'
      await a.revealForRecheck()
      await pilot.revoke('fixture-student-a')
      await a.waitForRevocation()
      stage = '撤权后重新打开成绩，核对受影响账号'
      await runTogether([a.recordsAfterRevoke(true), b.recordsAfterRevoke(false)])
      records = { a: aRecords, b: bRecords, credits: sampleCredits, activeRevoke: '甲停留在原页面收起已展示成绩', afterRevoke: { a: '访问入口要求登录', b: '本人空成绩记录仍可读' } }
    }
    assert.deepEqual([...a.errors, ...b.errors], [])
    const report = {
      scope: '两套已编译 H5，真实回环账号请求和 SQLite 发布；全程合成学生与课程。',
      roster: batchMode ? '命令行校验和导入名单、隔离发放、两端首次登录' : '内置合成名单',
      simulatedPageDate: '2026-11-25 12:40 中国标准时间',
      route: ['我的', '登录江粤校园', '首页紫卡', '查看课表', '课程详情', '周表'],
      firstPublished: { a: a1.revision, b: b1.revision },
      afterRestart: { a: a1.revision, b: b1.revision },
      revised: { a: a2.revision, b: b1.revision },
      originalReceiptAfterUpdate: replay.revision,
      repeatReceipt: repeatedUpdate.revision,
      ...(records ? { records } : {}),
      a: a.calls,
      b: b.calls,
    }
    if (evidence)
      await fs.writeFile(path.join(evidence, '页面验收结果.json'), `${JSON.stringify(report, null, 2)}\n`)
    console.log('PASS 两名学生首次登录、首次发布、重启重读、甲单独换馆、旧批重投、最新版重投、首页和周表隔离。')
    if (records)
      console.log('PASS 首页和周表点入学分、校历、学业中心、考试与成绩、默认隐藏、前台及重开撤权。')
    console.log(`合成运行目录 ${directory}`)
  }
  finally {
    await browser?.close()
    await pilot?.stop()
  }
}

run().catch((error) => {
  const [message, ...details] = String(error.message).split('\n')
  const locator = details.find(line => line.includes('waiting for '))
  console.error(`${stage}：${message}${locator ? `\n${locator.trim()}` : ''}`)
  process.exitCode = 1
})
