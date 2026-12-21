/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../scripts/persistent-timetable-pilot.mjs', import.meta.url))
const termId = '2026-2027-1'
const studentA = { name: '试点甲', studentNumber: 'JYFIX001', initialPassword: 'Fixture-A7p9q2m4k6t8', newPassword: 'Test-Persistent-A8' }
const studentB = { name: '试点乙', studentNumber: 'JYFIX002', initialPassword: 'Fixture-B8r3n5h7s9v2', newPassword: 'Test-Persistent-B9' }
const course = { courseCode: '0007', courseName: '合成选修实验', weekday: 3, sections: [3, 5], weeks: [1, 3, 11], room: '合成实验室 A' }
const first = {
  studentRef: 'fixture-student-a',
  termId,
  items: [course, { courseCode: '0008', courseName: '合成专题', weekday: 4, sections: [1, 2], weeks: [2, 4], room: null }],
}
const moved = { ...first, items: [{ ...course, room: '合成实验室 C' }, first.items[1]] }
const other = { studentRef: 'fixture-student-b', termId, items: [{ ...course, courseName: '合成选修调研', room: '合成实验室 B' }] }

async function openFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'campus-persistent-test-'))
  let active
  t.after(async () => {
    if (active) {
      active.child.kill()
      await active.closed
    }
    await rm(directory, { recursive: true, force: true })
  })
  async function start() {
    assert.equal(active, undefined)
    const child = spawn(process.execPath, [cli, directory, '--ports', '0', '0'], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'], timeout: 60000 })
    const closed = once(child, 'close')
    active = { child, closed }
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]()
    async function nextLine() {
      const line = await lines.next()
      assert.equal(line.done, false, '持久试点在回执前退出')
      return line.value
    }
    const ready = await nextLine()
    const match = /^READY (http:\/\/127\.0\.0\.1:\d+\/campus-account) (http:\/\/127\.0\.0\.1:\d+\/campus-account)$/.exec(ready)
    assert.ok(match, `预期两个回环服务地址，收到 ${ready}`)
    const [, a, b] = match
    assert.notEqual(a, b)
    async function command(line) {
      child.stdin.write(`${line}\n`)
      return nextLine()
    }
    async function publish(line) {
      const response = await command(line)
      assert.ok(response.startsWith('RECEIPT '), response)
      const receipt = JSON.parse(response.slice('RECEIPT '.length))
      assert.match(receipt.contentHash, /^[a-f\d]{64}$/)
      for (const stamp of [receipt.sourceExportedAt, receipt.verifiedAt, receipt.publishedAt])
        assert.ok(Number.isFinite(Date.parse(stamp)))
      return receipt
    }
    async function stop() {
      child.stdin.end('quit\n')
      const [code] = await closed
      active = undefined
      assert.equal(code, 0)
    }
    return { a, b, command, publish, stop }
  }
  const save = (name, data) => writeFile(join(directory, name), JSON.stringify(data), { mode: 0o600 })
  return { start, save, directory }
}

function post(url, action, input) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, input }),
    redirect: 'error',
  })
}
async function call(url, action, input) {
  const response = await post(url, action, input)
  assert.equal(response.status, 200, action)
  return response.json()
}
async function success(url, action, input) {
  const response = await call(url, action, input)
  assert.equal(response.ok, true, response.error?.code)
  return response.data
}
function denied(response, code) {
  assert.equal(response.ok, false)
  assert.equal(response.error.code, code)
  assert.equal(Object.hasOwn(response, 'data'), false)
}
const read = (url, sessionToken) => success(url, 'getMyTimetable', { sessionToken, termId })

function verifyPublication(actual, source, receipt) {
  const { revision, sourceExportedAt, publishedAt, verifiedAt } = receipt
  const byCode = (a, b) => a.courseCode.localeCompare(b.courseCode)
  assert.deepEqual({ ...actual, items: [...actual.items].sort(byCode) }, {
    state: 'ready',
    termId,
    revision,
    sourceExportedAt,
    publishedAt,
    verifiedAt,
    items: [...source.items].sort(byCode),
  })
}

test('甲乙从独立端口启用账号并读取各自快照，同库重启后会话、密码、修订与回执仍可用', async (t) => {
  const f = await openFixture(t)
  await f.save('a.json', first)
  await f.save('b.json', other)
  await f.save('moved.json', moved)
  let pilot = await f.start()
  const a = await success(pilot.a, 'activateStudentAccount', studentA)
  const b = await success(pilot.b, 'activateStudentAccount', studentB)
  assert.deepEqual(await read(pilot.a, a.token), { state: 'pending' })
  denied(await call(pilot.a, 'getMyTimetable', { sessionToken: b.token, termId }), 'BINDING_REQUIRED')
  denied(await call(pilot.b, 'getMyTimetable', { sessionToken: a.token, termId }), 'BINDING_REQUIRED')
  const r1 = await pilot.publish('publish fixture-student-a 10 a.json')
  assert.deepEqual([r1.studentRef, r1.termId, r1.sourceSeq, r1.revision, r1.status], [first.studentRef, termId, 10, 1, 'published'])
  assert.equal(r1.operator, 'local-pilot-terminal')
  assert.equal(r1.sourceObservedAt, r1.sourceExportedAt)
  assert.deepEqual(await read(pilot.b, b.token), { state: 'pending' })
  const rb = await pilot.publish('publish fixture-student-b 10 b.json')
  assert.deepEqual([rb.studentRef, rb.termId, rb.sourceSeq, rb.revision, rb.status], [other.studentRef, termId, 10, 1, 'published'])
  verifyPublication(await read(pilot.a, a.token), first, r1)
  verifyPublication(await read(pilot.b, b.token), other, rb)
  await pilot.stop()

  pilot = await f.start()
  verifyPublication(await read(pilot.a, a.token), first, r1)
  verifyPublication(await read(pilot.b, b.token), other, rb)
  denied(await call(pilot.a, 'activateStudentAccount', studentA), 'INVALID_CREDENTIALS')
  const login = await success(pilot.a, 'loginStudentAccount', { studentNumber: studentA.studentNumber, password: studentA.newPassword })
  assert.equal(login.bindingId, a.bindingId)
  denied(await call(pilot.a, 'getMyTimetable', { sessionToken: a.token, termId }), 'BINDING_REQUIRED')
  assert.deepEqual(await pilot.publish('publish fixture-student-a 10 a.json'), r1)

  const r2 = await pilot.publish('publish fixture-student-a 20 moved.json')
  assert.deepEqual([r2.sourceSeq, r2.revision, r2.status], [20, 2, 'published'])
  assert.notEqual(r2.contentHash, r1.contentHash)
  await f.save('reordered.json', { ...moved, items: [...moved.items].reverse() })
  const repeated = await pilot.publish('publish fixture-student-a 21 reordered.json')
  assert.deepEqual([repeated.sourceSeq, repeated.revision, repeated.status, repeated.contentHash, repeated.publishedAt], [21, 2, 'unchanged', r2.contentHash, r2.publishedAt])
  assert.deepEqual(await pilot.publish('publish fixture-student-a 10 a.json'), r1)
  verifyPublication(await read(pilot.a, login.token), moved, repeated)
  verifyPublication(await read(pilot.b, b.token), other, rb)
  await pilot.stop()

  pilot = await f.start()
  assert.deepEqual(await pilot.publish('publish fixture-student-a 21 reordered.json'), repeated)
  verifyPublication(await read(pilot.a, login.token), moved, repeated)
  const restored = await pilot.publish('publish fixture-student-a 22 a.json')
  assert.deepEqual([restored.sourceSeq, restored.revision, restored.contentHash, restored.status], [22, 3, r1.contentHash, 'published'])
  assert.deepEqual(await pilot.publish('publish fixture-student-a 10 a.json'), r1)
  verifyPublication(await read(pilot.a, login.token), first, restored)
  verifyPublication(await read(pilot.b, b.token), other, rb)
  assert.equal(await pilot.command('revoke fixture-student-a'), 'REVOKED fixture-student-a')
  await pilot.stop()
  pilot = await f.start()
  denied(await call(pilot.a, 'getMyTimetable', { sessionToken: login.token, termId }), 'BINDING_REQUIRED')
  denied(await call(pilot.a, 'loginStudentAccount', { studentNumber: studentA.studentNumber, password: studentA.newPassword }), 'INVALID_CREDENTIALS')
  verifyPublication(await read(pilot.b, b.token), other, rb)
})

test('非法导出、未知低序、未复核减行与事务被锁时均保留现版，释放锁后可原序重试', async (t) => {
  const f = await openFixture(t)
  await f.save('first.json', first)
  await f.save('current.json', moved)
  const pilot = await f.start()
  const { token } = await success(pilot.a, 'activateStudentAccount', studentA)
  await pilot.publish('publish fixture-student-a 10 first.json')
  const current = await pilot.publish('publish fixture-student-a 20 current.json')
  assert.equal(await pilot.command('publish fixture-student-a 19 first.json'), 'ERROR STALE_SOURCE')
  assert.equal(await pilot.command('publish fixture-student-a 20 first.json'), 'ERROR SOURCE_CONFLICT')
  assert.equal(await pilot.command('publish-confirmed fixture-student-a 19 first.json'), 'ERROR STALE_SOURCE')
  const invalid = [
    [{ ...moved, termId: '2026-2027-2' }, 'INVALID_INPUT'],
    [{ ...moved, studentRef: 'fixture-student-c' }, 'INVALID_INPUT'],
    [{ ...moved, revision: 300 }, 'INVALID_INPUT'],
    [{ ...moved, items: [{ ...course, teacher: '模拟值' }] }, 'INVALID_INPUT'],
    [{ ...moved, items: [] }, 'REVIEW_REQUIRED'],
    [{ ...moved, items: [moved.items[0]] }, 'REVIEW_REQUIRED'],
  ]
  for (const [source, code] of invalid) {
    await f.save('candidate.json', source)
    assert.equal(await pilot.command('publish fixture-student-a 21 candidate.json'), `ERROR ${code}`)
    verifyPublication(await read(pilot.a, token), moved, current)
  }
  for (const action of ['publish', 'publishTimetable', 'publish-confirmed']) {
    const response = await post(pilot.a, action, { sessionToken: token, ...first })
    assert.equal(response.status, 404, action)
  }

  const reduced = { ...moved, items: [moved.items[0]] }
  await f.save('reviewed.json', reduced)
  const lock = new DatabaseSync(join(f.directory, 'fixture-pilot.sqlite'))
  try {
    lock.exec('BEGIN IMMEDIATE')
    lock.prepare(`UPDATE documents SET value = json_set(value, '$.publication.items[0].room', ?) WHERE collection = ?`).run('尚未提交的合成地点', 'student_timetables')
    verifyPublication(await read(pilot.a, token), moved, current)
    assert.equal(await pilot.command('publish-confirmed fixture-student-a 21 reviewed.json'), 'ERROR DATABASE_BUSY')
  }
  finally {
    lock.close()
  }
  verifyPublication(await read(pilot.a, token), moved, current)
  const approved = await pilot.publish('publish-confirmed fixture-student-a 21 reviewed.json')
  assert.deepEqual([approved.sourceSeq, approved.revision, approved.status], [21, 3, 'published'])
  verifyPublication(await read(pilot.a, token), reduced, approved)
})

test('终端预期学生须与文件归属一致，减行恢复历史内容经复核成为新修订', async (t) => {
  const f = await openFixture(t)
  const short = { ...first, items: [course] }
  const otherMoved = { ...other, items: [{ ...other.items[0], room: '合成实验室 D' }] }
  await f.save('first.json', short)
  await f.save('full.json', first)
  await f.save('other.json', other)
  await f.save('other-moved.json', otherMoved)
  const pilot = await f.start()
  const a = await success(pilot.a, 'activateStudentAccount', studentA)
  const b = await success(pilot.b, 'activateStudentAccount', studentB)
  const r1 = await pilot.publish('publish fixture-student-a 1 first.json')
  const r2 = await pilot.publish('publish fixture-student-a 2 full.json')
  const rb = await pilot.publish('publish fixture-student-b 1 other.json')
  const rejections = [
    ['publish 3 other-moved.json', 'INVALID_COMMAND'],
    ['publish fixture-student-c 3 other-moved.json', 'INVALID_INPUT'],
    ['publish fixture-student-a 3 other-moved.json', 'SCOPE_MISMATCH'],
    ['publish-confirmed fixture-student-b 3 first.json', 'SCOPE_MISMATCH'],
    ['publish fixture-student-a 3 first.json', 'REVIEW_REQUIRED'],
  ]
  for (const [command, code] of rejections) {
    assert.equal(await pilot.command(command), `ERROR ${code}`)
    verifyPublication(await read(pilot.a, a.token), first, r2)
    verifyPublication(await read(pilot.b, b.token), other, rb)
  }
  const restored = await pilot.publish('publish-confirmed fixture-student-a 3 first.json')
  assert.deepEqual([restored.sourceSeq, restored.revision, restored.contentHash, restored.status], [3, 3, r1.contentHash, 'published'])
  assert.deepEqual(await pilot.publish('publish fixture-student-a 1 first.json'), r1)
  verifyPublication(await read(pilot.a, a.token), short, restored)
  verifyPublication(await read(pilot.b, b.token), other, rb)
})
