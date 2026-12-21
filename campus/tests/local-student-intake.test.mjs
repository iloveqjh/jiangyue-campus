/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { createApi } from '../cloudfunctions/communityApi/lib/api.js'
import { openTimetableStore } from '../scripts/persistent-timetable-store.mjs'

const now = () => Date.parse('2026-12-12T08:00:00Z')
const rows = [
  { studentNumber: 'SYN12345', name: '合成甲同学', birthDate: '20080409' },
  { studentNumber: 'SYN12346', name: '合成甲同学', birthDate: '20080409' },
]
test('本机首登名单只接收同批次，重开和重导保留密码及原绑定，失败不展示个人字段', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jy-students-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const config = { schoolId: 'local-admission-v2', lookupKey: randomBytes(32).toString('hex'), appId: 'synthetic-app' }
  function ingest(students, expected = 0, key = config.lookupKey) {
    const child = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `Date.now = () => ${now()}; process.argv.splice(1,0,'intake'); await import(${JSON.stringify(new URL('../scripts/stage-student-accounts.mjs', import.meta.url).href)})`, root], {
      env: { ...process.env, JY_LOCAL_ROSTER_KEY: key },
      input: JSON.stringify({ termId: '2026-2027-1', rows: students }),
      encoding: 'utf8',
    })
    assert.equal(child.status, expected)
    const log = child.stdout + child.stderr
    for (const value of [key, ...students.flatMap(Object.values)])
      assert.equal(log.includes(value), false)
    return child.stdout && JSON.parse(child.stdout)
  }
  assert.equal(ingest(rows).pending, 2)
  const file = join(root, 'admission-local.sqlite')
  const db = openTimetableStore(file)
  const api = createApi(db, { studentAccounts: config, now })
  const { studentNumber, name, birthDate } = rows[0]
  const actor = 'synthetic-owner'
  let activated
  try {
    activated = await api({ action: 'activateStudentAccount', input: { studentNumber, name, initialPassword: birthDate, newPassword: randomBytes(20).toString('hex') } }, actor, config.appId)
    assert.equal(activated.ok, true)
  }
  finally {
    await db.close()
  }
  ingest(rows, 1, randomBytes(32).toString('hex'))
  ingest(rows.slice(0, 1), 1)
  ingest([rows[0], { ...rows[1], birthDate: '20080509' }], 1)
  const repeated = ingest([...rows].reverse())
  assert.equal(repeated.created, 0)
  assert.equal(repeated.pending, 1)
  const reopened = openTimetableStore(file)
  try {
    const restore = createApi(reopened, { studentAccounts: config, now })
    const result = await restore({ action: 'restoreStudentWechatSession', input: {} }, actor, config.appId)
    assert.equal(result.data.bindingId, activated.data.bindingId)
  }
  finally {
    await reopened.close()
  }
})
