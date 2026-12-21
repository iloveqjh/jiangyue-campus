/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/owner-timetable-pilot.mjs', import.meta.url))
const termId = '2026-2027-1'
const activation = {
  name: '合成试点甲',
  studentNumber: '000TEST001',
  initialPassword: 'Fixture-Initial-2026',
  newPassword: 'Fixture-Updated-2026',
}
const first = {
  state: 'ready',
  termId,
  revision: 1,
  sourceExportedAt: '2026-11-20T00:00:00Z',
  verifiedAt: '2026-11-20T00:10:00Z',
  publishedAt: '2026-11-20T00:10:00Z',
  items: [{ courseCode: '0007', courseName: '合成选修实验', weekday: 3, sections: [3, 5], weeks: [1, 3, 11], room: '合成实验室甲' }],
}
const revised = {
  ...first,
  revision: 2,
  sourceExportedAt: '2026-11-21T01:00:00Z',
  verifiedAt: '2026-11-21T01:10:00Z',
  publishedAt: '2026-11-21T01:10:00Z',
  items: [{ ...first.items[0], room: '合成实验室乙' }],
}

async function startPilot(t) {
  const dir = await mkdtemp(join(tmpdir(), 'campus-owner-test-'))
  const save = (name, value) => writeFile(join(dir, name), JSON.stringify(value), { mode: 0o600 })
  const { name, studentNumber, initialPassword } = activation
  await save('owner.json', {
    name,
    studentNumber,
    studentRef: 'fixture-owner',
    termId,
    initialPassword,
    eligibleUntil: Date.now() + 86400000,
  })
  await save('first.json', first)
  await save('revised.json', revised)

  const child = spawn(process.execPath, [script, dir, '--port', '0'], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'], timeout: 30000 })
  const closed = once(child, 'close')
  t.after(async () => {
    child.kill()
    await closed
    await rm(dir, { recursive: true, force: true })
  })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]()
  async function nextLine() {
    const result = await lines.next()
    assert.equal(result.done, false, '试点命令行在返回结果前退出')
    return result.value
  }
  const ready = await nextLine()
  const match = /^READY (http:\/\/127\.0\.0\.1:(\d+)\/campus-account)$/.exec(ready)
  assert.ok(match, '启动应返回本机随机端口')
  assert.notEqual(match[2], '41792')

  async function command(line) {
    child.stdin.write(`${line}\n`)
    return nextLine()
  }
  function post(action, input) {
    return fetch(match[1], {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, input }),
      redirect: 'error',
    })
  }
  async function call(action, input) {
    const response = await post(action, input)
    assert.equal(response.status, 200)
    return response.json()
  }
  async function activate() {
    const response = await call('activateStudentAccount', activation)
    assert.equal(response.ok, true)
    assert.ok(response.data.token)
    return response.data.token
  }
  return { command, call, post, save, activate }
}

function expectDenied(response, code) {
  assert.equal(response.ok, false)
  assert.equal(response.error.code, code)
  assert.equal(Object.hasOwn(response, 'data'), false)
}

test('两份合成课表经终端逐次发布，本人读到完整修订，重复导入和被拒的旧版均保留现版', async (t) => {
  const pilot = await startPilot(t)
  const sessionToken = await pilot.activate()
  const read = () => pilot.call('getMyTimetable', { sessionToken, termId })
  assert.deepEqual(await read(), { ok: true, data: { state: 'pending' } })

  assert.equal(await pilot.command('publish first.json'), 'PUBLISHED r1')
  assert.deepEqual(await read(), { ok: true, data: first })
  assert.equal(await pilot.command('publish first.json'), 'PUBLISHED r1')
  assert.equal(await pilot.command('publish revised.json'), 'PUBLISHED r2')
  assert.deepEqual(await read(), { ok: true, data: revised })

  assert.equal(await pilot.command('publish first.json'), 'ERROR STALE_PUBLICATION')
  await pilot.save('conflict.json', { ...revised, items: first.items })
  assert.equal(await pilot.command('publish conflict.json'), 'ERROR STALE_PUBLICATION')
  await pilot.save('invalid.json', { ...revised, revision: 3, items: [{ ...revised.items[0], sections: [0] }] })
  assert.equal(await pilot.command('publish invalid.json'), 'ERROR INVALID_INPUT')
  assert.deepEqual(await read(), { ok: true, data: revised })

  await pilot.save('empty.json', { ...revised, revision: 3, items: [] })
  assert.equal(await pilot.command('publish empty.json'), 'ERROR REVIEW_REQUIRED')
  assert.deepEqual(await read(), { ok: true, data: revised })
  assert.equal(await pilot.command('publish-confirmed empty.json'), 'PUBLISHED r3')
  assert.deepEqual(await read(), { ok: true, data: { ...revised, revision: 3, items: [] } })
})

test('本人接口拒绝未认证、冒名和跨学期读取，管理命令仅由终端接收，撤销即时失效', async (t) => {
  const pilot = await startPilot(t)
  assert.equal(await pilot.command('publish first.json'), 'PUBLISHED r1')
  expectDenied(await pilot.call('getMyTimetable', { termId }), 'BINDING_REQUIRED')
  expectDenied(await pilot.call('activateStudentAccount', { ...activation, name: '合成试点乙' }), 'INVALID_CREDENTIALS')

  const sessionToken = await pilot.activate()
  const input = { sessionToken, termId }
  expectDenied(await pilot.call('getMyTimetable', { ...input, studentRef: 'fixture-other' }), 'INVALID_INPUT')
  expectDenied(await pilot.call('getMyTimetable', { sessionToken, termId: '2026-2027-2' }), 'ACCESS_DENIED')
  for (const action of ['publishTimetable', 'publish', 'revoke']) {
    const response = await pilot.post(action, { sessionToken, publication: revised })
    assert.equal(response.status, 404, action)
  }
  assert.deepEqual(await pilot.call('getMyTimetable', input), { ok: true, data: first })

  assert.equal(await pilot.command('revoke'), 'REVOKED')
  expectDenied(await pilot.call('getMyTimetable', input), 'BINDING_REQUIRED')
  assert.deepEqual(await pilot.call('getStudentAccountSession', { sessionToken }), { ok: true, data: { authenticated: false } })
  expectDenied(await pilot.call('loginStudentAccount', { studentNumber: activation.studentNumber, password: activation.newPassword }), 'INVALID_CREDENTIALS')
  assert.equal(await pilot.command('publish revised.json'), 'ERROR ACCESS_DENIED')
})
