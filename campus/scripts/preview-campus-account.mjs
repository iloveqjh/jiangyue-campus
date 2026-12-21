import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { createApi } from '../cloudfunctions/communityApi/lib/api.js'
import { createStudentProvisioning } from '../cloudfunctions/communityApi/lib/student-account.js'
import { memoryDb } from '../cloudfunctions/communityApi/test-support/memory-db.js'
import { createLoopbackAccountServer, studentActions } from './loopback-account-server.mjs'

const host = '127.0.0.1'
const campusActions = [
  'registerCampusAccount',
  'loginCampusAccount',
  'getCampusAccountSession',
  'logoutCampusAccount',
  'resetCampusPassword',
]
const students = process.argv.includes('--students')
const actions = students ? studentActions : campusActions
const db = memoryDb()
const settings = { schoolId: 'preview-school', appId: 'wx0000000000000001', lookupKey: randomBytes(32).toString('hex') }
const handleAccount = createApi(db, students ? { studentAccounts: settings } : {})

async function seedStudentPreview() {
  const publications = JSON.parse(await readFile(new URL('../src/data/academic-demo-publications.json', import.meta.url), 'utf8'))
  const roster = [
    { name: '模拟甲', studentNumber: 'JYTEST001', initialPassword: 'Demo-A7p9q2m4k6t8', studentRef: 'demo-a', publication: publications.a.published },
    { name: '模拟乙', studentNumber: 'JYTEST002', initialPassword: 'Demo-B8r3n5h7s9v2', studentRef: 'demo-b', publication: publications.b.published },
  ]
  const provisioning = createStudentProvisioning(db, settings)
  const eligibleUntil = Date.now() + 30 * 24 * 60 * 60 * 1000
  for (const { publication, ...student } of roster) {
    const termId = publication.termId
    const { grantId } = await provisioning.provisionStudent({ ...student, termId, eligibleUntil })
    await provisioning.publishTimetable({ studentRef: student.studentRef, termId, grantId, publication })
  }
}

function serve(port, openid) {
  const server = createLoopbackAccountServer(actions, event => handleAccount(event, openid, settings.appId))
  server.listen(port, host, () => {
    process.stdout.write(`本机账号体验服务已启动 ${host}:${port}。重启后恢复初始数据。\n`)
  })
}

if (students) {
  await seedStudentPreview()
  if (process.argv.includes('--test-pair')) {
    // Two isolated WeChat identities share the same roster and session database.
    serve(41890, 'local-wechat-a')
    serve(41891, 'local-wechat-b')
  }
  else {
    serve(41790, 'local-wechat-a')
  }
}
else {
  serve(41789, 'local-preview-wechat-account')
}
