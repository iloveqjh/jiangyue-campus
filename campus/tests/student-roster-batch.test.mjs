/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../scripts/persistent-timetable-pilot.mjs', import.meta.url))
const termId = '2026-2027-1'
const a = { name: '合成名单甲', studentNumber: '0007312', studentRef: 'fixture-roster-a' }
const b = { name: '合成名单乙', studentNumber: '7312', studentRef: 'fixture-roster-b' }
const c = { name: '合成名单丙', studentNumber: '0007313', studentRef: 'fixture-roster-c' }
const hour = 3600000
const day = 24 * hour

function row(student, now, until = now + 30 * day) {
  return { ...student, qualification: 'pilot', status: 'active', eligibleFrom: new Date(now - day).toISOString(), eligibleUntil: new Date(until).toISOString() }
}

const roster = students => ({ schemaVersion: 1, termId, students })

function timetable(student, room) {
  return {
    studentRef: student.studentRef,
    termId,
    items: [{ courseCode: '0017', courseName: '合成实验', weekday: 3, sections: [3, 5], weeks: [1, 3], room }],
  }
}

function post(url, action, input) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, input }),
    redirect: 'error',
  })
}

async function request(url, action, input) {
  const response = await post(url, action, input)
  assert.equal(response.status, 200, action)
  return response.json()
}

async function success(url, action, input) {
  const result = await request(url, action, input)
  assert.equal(result.ok, true, result.error?.code)
  return result.data
}

function denied(result, code) {
  assert.equal(result.ok, false)
  assert.equal(result.error.code, code)
  assert.equal(Object.hasOwn(result, 'data'), false)
}

function activation(student, initialPassword, newPassword) {
  return { name: student.name, studentNumber: student.studentNumber, initialPassword, newPassword }
}

async function sandbox(t, now) {
  const dir = await mkdtemp(join(tmpdir(), 'campus-roster-test-'))
  let child
  let closed
  let output = ''
  t.after(async () => {
    if (child) {
      child.kill()
      await closed
    }
    await rm(dir, { recursive: true, force: true })
  })
  const save = (name, data) => writeFile(join(dir, name), JSON.stringify(data), { mode: 0o600 })
  const load = async name => JSON.parse(await readFile(join(dir, name), 'utf8'))
  const clockFile = join(dir, 'test-clock.txt')
  async function setTime(ms) {
    await writeFile(`${clockFile}.tmp`, String(ms))
    await rename(`${clockFile}.tmp`, clockFile)
  }
  await setTime(now)
  // Only these child processes use the fixture clock. SQLite, HTTP and the account API are real.
  const clock = `import { readFileSync } from 'node:fs'; Date.now = () => Number(readFileSync(${JSON.stringify(clockFile)}, 'utf8'))`
  const invocation = ['--import', `data:text/javascript,${encodeURIComponent(clock)}`, cli, dir]

  async function onceCli(args) {
    const proc = spawn(process.execPath, [...invocation, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 })
    const ended = once(proc, 'close')
    let stdout = ''
    for (const stream of [proc.stdout, proc.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (chunk) => {
        output += chunk
        if (stream === proc.stdout)
          stdout += chunk
      })
    }
    const [code] = await ended
    return { code, line: stdout.trim() }
  }
  async function result(args, label) {
    const outcome = await onceCli(args)
    assert.equal(outcome.code, 0, label)
    return parse(outcome.line, label)
  }
  async function issue(id, refs) {
    const { count, file } = await result(['--roster-issue', id, ...refs], 'ROSTER_ISSUED')
    assert.equal(count, refs.length)
    assert.equal(file, `initial-${id}.json`)
    return load(file)
  }

  async function start(participants = [a, b], flags = []) {
    assert.equal(child, undefined)
    const refs = participants.map(student => student.studentRef)
    child = spawn(process.execPath, [...invocation, '--roster-serve', ...refs, ...flags, '--ports', '0', '0'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000 })
    closed = once(child, 'close')
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (chunk) => {
        output += chunk
      })
    }
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]()
    async function nextLine() {
      const result = await lines.next()
      assert.equal(result.done, false, '名单试点在给出结果前退出')
      return result.value
    }
    const match = /^READY (http:\/\/127\.0\.0\.1:\d+\/campus-account) (http:\/\/127\.0\.0\.1:\d+\/campus-account)$/.exec(await nextLine())
    assert.ok(match, '试点应给出两个本机账号端口')
    assert.notEqual(match[1], match[2])
    async function command(line) {
      child.stdin.write(`${line}\n`)
      return nextLine()
    }
    async function stop() {
      child.stdin.end('quit\n')
      const [code] = await closed
      child = undefined
      assert.equal(code, 0)
    }
    return { a: match[1], b: match[2], command, stop }
  }
  function verifyPrivate(passwords) {
    for (const password of passwords)
      assert.ok(!output.includes(password), '试点进程输出包含初始凭据')
  }
  const deliveryFiles = async () => (await readdir(dir)).filter(name => name.startsWith('initial-'))
  return { dir, save, start, issue, result, onceCli, deliveryFiles, setTime, verifyPrivate }
}

function parse(line, label) {
  assert.ok(line.startsWith(`${label} `), `预期 ${label} 回执`)
  return JSON.parse(line.slice(label.length + 1))
}

function secret(delivery, student) {
  const value = delivery.credentials.find(item => item.studentRef === student.studentRef)?.initialPassword
  assert.ok(typeof value === 'string' && value.length >= 8, '学生应收到可用于首次启用的独立凭据')
  return value
}

async function publish(pilot, source, sequence, file) {
  const line = await pilot.command(`publish ${source.studentRef} ${sequence} ${file}`)
  const receipt = parse(line, 'RECEIPT')
  assert.equal(receipt.studentRef, source.studentRef)
  assert.equal(receipt.sourceSeq, sequence)
  return receipt
}

test('线上登记名单可在本机先核后导，两名学生各自首登且不生成明文凭据发放件', async (t) => {
  const now = 1_800_000_000_000
  const box = await sandbox(t, now)
  const enrolled = (student, birthDate, candidateNumber) => {
    const { qualification, ...identity } = row(student, now)
    return { ...identity, birthDate, candidateNumber }
  }
  const first = enrolled(a, '20080229', '00000919435275')
  const second = enrolled(b, '20080102', null)
  await box.save('online.json', roster([first, second]))
  const summary = { total: 2, created: 2, existing: 0, active: 2, inactive: 0, withoutCandidateNumber: 1 }
  assert.deepEqual(await box.result(['--online-roster-check', 'online.json'], 'ONLINE_ROSTER_CHECK'), summary)
  assert.deepEqual(await box.result(['--online-roster-import', 'online.json'], 'ONLINE_ROSTER_IMPORTED'), summary)
  assert.deepEqual(await box.result(['--online-roster-import', 'online.json'], 'ONLINE_ROSTER_IMPORTED'), { ...summary, created: 0, existing: 2 })
  assert.deepEqual(await box.onceCli(['--roster-issue', 'online-no-paper', first.studentRef]), { code: 1, line: 'ERROR INITIAL_ALREADY_ISSUED' })
  assert.deepEqual(await box.deliveryFiles(), [])
  const pilot = await box.start([a, b])
  const passwordA = 'Synthetic-local-student-a'
  const passwordB = 'Synthetic-local-student-b'
  denied(await request(pilot.b, 'activateStudentAccount', activation(first, first.birthDate, passwordA)), 'INVALID_CREDENTIALS')
  const aa = await success(pilot.a, 'activateStudentAccount', activation(first, first.birthDate, passwordA))
  const bb = await success(pilot.b, 'activateStudentAccount', activation(second, second.birthDate, passwordB))
  assert.notEqual(aa.bindingId, bb.bindingId)
  assert.notEqual(aa.token, bb.token)
  await pilot.stop()
  box.verifyPrivate([first.birthDate, second.birthDate, first.candidateNumber, passwordA, passwordB])
})

test('名单按文本学号建档，双人分别启用并读到自己的发布，重复导入和批次冲突保留既有账号', async (t) => {
  const now = Date.now()
  const f = await sandbox(t, now)
  const rosterA = row(a, now)
  const rosterB = { ...row(b, now), qualification: 'enrolled' }
  await f.save('roster.json', roster([rosterA, rosterB]))
  await f.save('numeric.json', roster([rosterA, { ...rosterB, studentNumber: Number(b.studentNumber) }]))
  assert.equal((await f.onceCli(['--roster-import', 'numeric.json'])).line, 'ERROR INVALID_INPUT row=2')
  await f.save('duplicate.json', roster([rosterA, { ...rosterB, studentNumber: a.studentNumber }]))
  assert.equal((await f.onceCli(['--roster-import', 'duplicate.json'])).line, 'ERROR ROSTER_DUPLICATE row=2')
  const fresh = { total: 2, created: 2, existing: 0 }
  assert.deepEqual(await f.result(['--roster-check', 'roster.json'], 'ROSTER_CHECK'), fresh)
  assert.deepEqual(await f.result(['--roster-import', 'roster.json'], 'ROSTER_IMPORTED'), fresh)
  assert.deepEqual(await f.deliveryFiles(), [])

  const delivery = await f.issue('batch-first', [a.studentRef, b.studentRef])
  const aPass = secret(delivery, a)
  const bPass = secret(delivery, b)
  assert.ok(aPass !== bPass, '甲乙的初始凭据应不同')
  assert.ok(JSON.stringify(await f.issue('batch-first', [a.studentRef, b.studentRef])) === JSON.stringify(delivery), '同一发放批次重试应保留凭据')
  // Recreate the state after the SQLite commit and before the final filesystem rename.
  await rename(join(f.dir, 'initial-batch-first.json'), join(f.dir, 'pending-initial-batch-first.json'))
  const recovered = await f.issue('batch-first', [a.studentRef, b.studentRef])
  assert.ok(secret(recovered, a) === aPass && secret(recovered, b) === bPass, '重试应恢复原发放件')
  assert.equal(recovered.expiresAt, delivery.expiresAt)
  assert.equal((await f.onceCli(['--roster-issue', 'batch-first', b.studentRef, a.studentRef])).line, 'ERROR DELIVERY_CONFLICT')
  const pilot = await f.start()
  const inputA = activation(a, aPass, 'Synthetic-Personal-A')
  const inputB = activation(b, bPass, 'Synthetic-Personal-B')
  for (const wrong of [{ ...inputA, name: b.name }, { ...inputA, initialPassword: bPass }])
    denied(await request(pilot.a, 'activateStudentAccount', wrong), 'INVALID_CREDENTIALS')
  assert.equal((await request(pilot.a, 'activateStudentAccount', inputB)).ok, false)
  assert.equal((await request(pilot.b, 'activateStudentAccount', inputA)).ok, false)
  const [loginA, loginB] = await Promise.all([success(pilot.a, 'activateStudentAccount', inputA), success(pilot.b, 'activateStudentAccount', inputB)])
  const sa = { sessionToken: loginA.token, termId }
  const sb = { sessionToken: loginB.token, termId }
  denied(await request(pilot.a, 'getMyTimetable', sb), 'BINDING_REQUIRED')
  denied(await request(pilot.b, 'getMyTimetable', sa), 'BINDING_REQUIRED')
  const first = timetable(a, '合成馆甲')
  const second = timetable(b, '合成馆乙')
  await f.save('a.json', first)
  await f.save('b.json', second)
  await publish(pilot, first, 1, 'a.json')
  await publish(pilot, second, 1, 'b.json')
  const existing = { total: 2, created: 0, existing: 2 }
  assert.deepEqual(await f.result(['--roster-import', 'roster.json'], 'ROSTER_IMPORTED'), existing)

  await f.save('conflict.json', roster([row(c, now), { ...rosterA, name: '冲突姓名' }]))
  const conflict = await f.onceCli(['--roster-import', 'conflict.json'])
  assert.notEqual(conflict.code, 0)
  assert.equal(conflict.line, 'ERROR ROSTER_CONFLICT row=2')
  await f.save('check-c.json', roster([row(c, now)]))
  assert.deepEqual(await f.result(['--roster-check', 'check-c.json'], 'ROSTER_CHECK'), { total: 1, created: 1, existing: 0 })
  const missing = timetable(c, '合成馆丙')
  await f.save('c.json', missing)
  assert.equal(await pilot.command(`publish ${c.studentRef} 1 c.json`), 'ERROR INVALID_INPUT')
  assert.deepEqual((await success(pilot.a, 'getMyTimetable', sa)).items, first.items)
  assert.deepEqual((await success(pilot.b, 'getMyTimetable', sb)).items, second.items)
  const returnedA = await success(pilot.a, 'loginStudentAccount', { studentNumber: a.studentNumber, password: inputA.newPassword })
  assert.equal(returnedA.bindingId, loginA.bindingId)
  await pilot.stop()
  f.verifyPrivate([aPass, bPass, inputA.newPassword, inputB.newPassword])
})

test('撤销与资格自然到期后，旧会话不能再读课表，终端也不能为其继续发布', async (t) => {
  const now = Date.now()
  const deadline = now + 4 * hour
  const f = await sandbox(t, now)
  await f.save('roster.json', roster([row(a, now), row(b, now, deadline), { ...row(c, now), status: 'inactive' }]))
  await f.result(['--roster-import', 'roster.json'], 'ROSTER_IMPORTED')
  assert.equal((await f.onceCli(['--roster-issue', 'inactive', c.studentRef])).line, 'ERROR ACCESS_DENIED')
  const delivery = await f.issue('grant-check', [a.studentRef, b.studentRef])
  const pilot = await f.start()
  const aPass = secret(delivery, a)
  const bPass = secret(delivery, b)
  const loginA = await success(pilot.a, 'activateStudentAccount', activation(a, aPass, 'Synthetic-Grant-A'))
  const loginB = await success(pilot.b, 'activateStudentAccount', activation(b, bPass, 'Synthetic-Grant-B'))
  const first = timetable(a, '合成馆甲')
  const second = timetable(b, '合成馆乙')
  await f.save('a.json', first)
  await f.save('b.json', second)
  await publish(pilot, first, 1, 'a.json')
  await publish(pilot, second, 1, 'b.json')
  const accessA = { sessionToken: loginA.token, termId }
  const accessB = { sessionToken: loginB.token, termId }
  await f.setTime(now - day - 1)
  assert.equal(await pilot.command(`publish ${a.studentRef} 2 a.json`), 'ERROR ACCESS_DENIED')
  await f.setTime(now)
  assert.deepEqual((await success(pilot.a, 'getMyTimetable', accessA)).items, first.items)
  assert.equal(await pilot.command(`revoke ${a.studentRef}`), `REVOKED ${a.studentRef}`)
  denied(await request(pilot.a, 'getMyTimetable', accessA), 'BINDING_REQUIRED')
  assert.equal(await pilot.command(`publish ${a.studentRef} 2 a.json`), 'ERROR ACCESS_DENIED')
  await f.setTime(deadline - 1)
  assert.deepEqual((await success(pilot.b, 'getMyTimetable', accessB)).items, second.items)
  await f.setTime(deadline + 1)
  denied(await request(pilot.b, 'getMyTimetable', accessB), 'ACCESS_DENIED')
  assert.equal(await pilot.command(`publish ${b.studentRef} 2 b.json`), 'ERROR ACCESS_DENIED')
  await pilot.stop()
  f.verifyPrivate([aPass, bPass])
})

test('合成考试与成绩只在显式启用时按本人和学期返回，并与会话撤销和资格到期一起失效', async (t) => {
  const now = Date.now()
  const deadline = now + 4 * hour
  const f = await sandbox(t, now)
  const first = { ...a, studentRef: 'fixture-student-a' }
  const second = { ...b, studentRef: 'fixture-student-b' }
  const fixturePair = [first, second]
  const flag = '--synthetic-academics'
  const action = 'getMyAcademicRecords'
  assert.equal((await f.onceCli([flag])).line, 'ERROR USAGE')
  assert.equal((await f.onceCli(['--roster-serve', a.studentRef, b.studentRef, flag])).line, 'ERROR INVALID_INPUT')
  await f.save('roster.json', roster([row(first, now), row(second, now, deadline)]))
  await f.result(['--roster-import', 'roster.json'], 'ROSTER_IMPORTED')
  const delivery = await f.issue('synthetic-records', fixturePair.map(student => student.studentRef))
  const aPass = secret(delivery, first)
  const bPass = secret(delivery, second)

  const disabled = await f.start(fixturePair)
  const loginA = await success(disabled.a, 'activateStudentAccount', activation(first, aPass, 'Synthetic-Records-A'))
  const loginB = await success(disabled.b, 'activateStudentAccount', activation(second, bPass, 'Synthetic-Records-B'))
  const accessA = { sessionToken: loginA.token, termId }
  const accessB = { sessionToken: loginB.token, termId }
  assert.equal((await post(disabled.a, action, accessA)).status, 404)
  await disabled.stop()

  const enabled = await f.start(fixturePair, [flag])
  assert.deepEqual(await success(enabled.a, 'getMyTimetable', accessA), { state: 'pending' })
  const [recordsA, recordsB] = await Promise.all([success(enabled.a, action, accessA), success(enabled.b, action, accessB)])
  assert.equal(recordsA.termId, termId)
  assert.equal(recordsB.termId, termId)
  assert.deepEqual(recordsA.exams.map(exam => exam.course), ['设计与观察', '数据可视化', '城市影像笔记'])
  assert.deepEqual(recordsA.grades.map(grade => grade.score), [92, 86, null])
  assert.deepEqual(recordsB.exams.map(exam => exam.course), ['数据库实践'])
  assert.deepEqual(recordsB.grades, [])
  denied(await request(enabled.a, action, accessB), 'BINDING_REQUIRED')
  denied(await request(enabled.b, action, accessA), 'BINDING_REQUIRED')
  denied(await request(enabled.a, action, { ...accessA, termId: '2027-2028-1' }), 'ACCESS_DENIED')
  denied(await request(enabled.a, action, { ...accessA, studentRef: second.studentRef }), 'INVALID_INPUT')
  assert.equal(await enabled.command('revoke fixture-student-a'), 'REVOKED fixture-student-a')
  denied(await request(enabled.a, action, accessA), 'BINDING_REQUIRED')
  assert.deepEqual(await success(enabled.b, action, accessB), recordsB)
  await f.setTime(deadline + 1)
  denied(await request(enabled.b, action, accessB), 'ACCESS_DENIED')
  await enabled.stop()
  f.verifyPrivate([aPass, bPass])
})

test('单独发放的初始凭据随机且有时限，过期后即使仍具备试点资格也不能启用', async (t) => {
  const now = Date.now()
  const rows = roster([row(a, now), row(b, now)])
  const original = await sandbox(t, now)
  await original.save('roster.json', rows)
  await original.result(['--roster-import', 'roster.json'], 'ROSTER_IMPORTED')
  const delivery = await original.issue('first', [a.studentRef])
  const initial = secret(delivery, a)
  const deadline = typeof delivery.expiresAt === 'number' ? delivery.expiresAt : Date.parse(delivery.expiresAt)
  assert.ok(deadline > now && deadline <= now + day, '初始凭据有效期应为 24 小时以内')

  const separate = await sandbox(t, now)
  await separate.save('roster.json', rows)
  await separate.result(['--roster-import', 'roster.json'], 'ROSTER_IMPORTED')
  const independentlyIssued = secret(await separate.issue('first', [a.studentRef]), a)
  assert.ok(independentlyIssued !== initial, '独立建档后不应得到相同初始凭据')
  const pilot = await original.start()
  await original.setTime(deadline + 1)
  denied(await request(pilot.a, 'activateStudentAccount', activation(a, initial, 'Synthetic-New-Password')), 'INVALID_CREDENTIALS')
  await pilot.stop()
  original.verifyPrivate([initial])
  separate.verifyPrivate([independentlyIssued])
})

test('资格或初始凭据到期后，已完成发放仅返回历史回执，尚待收尾的凭据文件不能交付', async (t) => {
  const now = Date.now()
  const shortGrant = now + 2 * hour
  const f = await sandbox(t, now)
  await f.save('roster.json', roster([row(a, now, shortGrant), row(b, now)]))
  await f.result(['--roster-import', 'roster.json'], 'ROSTER_IMPORTED')
  const grant = await f.issue('short-grant', [a.studentRef])
  const credential = await f.issue('short-secret', [b.studentRef])
  assert.equal(Date.parse(grant.expiresAt), shortGrant)
  assert.ok(Date.parse(credential.expiresAt) > shortGrant && Date.parse(credential.expiresAt) < now + 30 * day)

  for (const [id, student, expiresAt] of [['short-grant', a, grant.expiresAt], ['short-secret', b, credential.expiresAt]]) {
    await f.setTime(Date.parse(expiresAt) + 1)
    const file = `initial-${id}.json`
    const path = join(f.dir, file)
    const before = await readFile(path)
    const original = await stat(path, { bigint: true })
    const args = ['--roster-issue', id, student.studentRef]
    const history = await f.result(args, 'ROSTER_ISSUED')
    assert.deepEqual(history, { count: 1, file, status: 'historical' })
    assert.ok(before.equals(await readFile(path)), '历史查询须保留发放件原字节')
    const after = await stat(path, { bigint: true })
    assert.equal(after.ino, original.ino)
    assert.equal(after.mtimeNs, original.mtimeNs)

    await rename(path, join(f.dir, `pending-initial-${id}.json`))
    const retry = await f.onceCli(args)
    assert.notEqual(retry.code, 0)
    assert.equal(retry.line, 'ERROR DELIVERY_INACTIVE')
    assert.equal((await f.deliveryFiles()).includes(file), false)
  }
  f.verifyPrivate([secret(grant, a), secret(credential, b)])
})
