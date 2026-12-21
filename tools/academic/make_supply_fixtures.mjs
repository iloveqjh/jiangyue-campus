import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const outputDirectory = fileURLToPath(new URL('./合成供数夹具/', import.meta.url))
const termId = '2026-2027-1'
const headers = [
  '上课班级', '排课人数', '开课编号', '开课课程',
  '授课教师', '教师院系', '开课时间', '上课地点',
  '上课周次', '单双周', '分组名', '周学时',
  '讲课学时', '实践学时', '讲座学时', '实验学时',
]
const students = {
  'fixture-student-a': { studentNumber: '00000001' },
  'fixture-student-b': { studentNumber: '00000002' },
}
const courses = {
  '00001001': { courseCode: 'DX20260001', courseName: '示例计算基础' },
  '00001002': { courseCode: 'DX20260002', courseName: '示例交互实验' },
  '00001003': { courseCode: 'DX20260003', courseName: '示例数字绘图' },
}

function lesson({ offering, time, room, weeks, group = null, courseName = courses[offering]?.courseName }) {
  return [
    '合成信息工程01班', 24, offering, courseName,
    '示例教师甲', '合成信息系', time, room,
    weeks, '全部', group, 2,
    2, 0, 0, 0,
  ]
}

const shared = lesson({ offering: '00001001', time: '10203', room: null, weeks: '1-16' })
const electiveA = { offering: '00001002', time: '30305', room: '示例楼 A201', weeks: '1-3,5', group: '合成选修甲组' }
const electiveB = lesson({ offering: '00001003', time: '40607', room: '示例楼 B301', weeks: '1-3,5', group: '合成选修乙组' })
const sources = [
  { id: 'a-initial', studentRef: 'fixture-student-a', evidenceRef: '合成登记甲首次导出', rows: [shared, lesson(electiveA)] },
  { id: 'b-initial', studentRef: 'fixture-student-b', evidenceRef: '合成登记乙首次导出', rows: [shared, electiveB] },
  {
    id: 'a-update', studentRef: 'fixture-student-a', evidenceRef: '合成登记甲第3周调整后导出',
    rows: [
      shared,
      lesson({ ...electiveA, weeks: '1-2,5' }),
      lesson({ ...electiveA, weeks: '3', time: '30405', room: '示例楼 A202' }),
    ],
  },
  {
    id: 'unresolved', studentRef: 'fixture-student-a', evidenceRef: '合成登记甲导出含未映射编号',
    rows: [lesson({ offering: '00009999', courseName: '示例待核课程', time: '20102', room: '示例楼 C101', weeks: '1-3,5' })],
  },
  {
    id: 'scope-mismatch', studentRef: 'fixture-student-a', evidenceRef: '合成登记拟指向甲且报表学号写乙',
    metadata: [['学号', students['fixture-student-b'].studentNumber], ['学年学期', termId]],
    rows: [electiveB],
  },
]

const sheetName = 'Report'
const oleMagic = Buffer.from('d0cf11e0a1b11ae1', 'hex')
const writerScript = fileURLToPath(new URL('./write_supply_fixture_xls.py', import.meta.url))

function writeXls(grids) {
  const python = process.env.JY_FIXTURE_PYTHON ?? 'python'
  const result = spawnSync(python, ['-X', 'utf8', writerScript], {
    input: JSON.stringify({ sheetName, grids }),
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error('xlwt failed. Install xlwt==1.3.0 in the authoring Python.\n' + result.stderr.trim())
  }
  return JSON.parse(result.stdout).map(data => Buffer.from(data, 'base64'))
}

function fixtureGrid(source) {
  const metadata = source.metadata ?? []
  const rows = [['合成个人课表'], ...metadata, [], headers, ...source.rows]
  const rectangular = rows.map(row => Array.from({ length: headers.length }, (_, index) => row[index] ?? null))
  // xlwt writes exactly this matrix. The Python verifier independently reopens the XLS with xlrd.
  assert.ok(rows.every(row => row.length <= headers.length))
  return rectangular
}

const checkOnly = process.argv.includes('--check')
const registration = { students, sources: {}, courses: { [termId]: courses } }
const output = new Map()
const workbooks = writeXls(sources.map(fixtureGrid))
assert.equal(workbooks.length, sources.length)
for (const [index, source] of sources.entries()) {
  const xls = workbooks[index]
  assert.ok(xls.subarray(0, 8).equals(oleMagic))
  assert.equal(xls.readUInt16LE(512), 0x0809)
  assert.equal(xls.readUInt16LE(516), 0x0600)
  const sha256 = createHash('sha256').update(xls).digest('hex')
  registration.sources[source.id] = {
    studentRef: source.studentRef,
    termId,
    sha256,
    evidenceRef: source.evidenceRef,
    rowCount: source.rows.length,
  }
  output.set(source.id + '.xls', xls)
}
output.set('registration.json', Buffer.from(JSON.stringify(registration, null, 2) + '\n', 'utf8'))

if (!checkOnly) await mkdir(outputDirectory, { recursive: true })
for (const [name, bytes] of output) {
  const path = join(outputDirectory, name)
  if (checkOnly) assert.ok((await readFile(path)).equals(bytes), name + ' differs from the generator')
  else await writeFile(path, bytes)
}
console.log(JSON.stringify({ workbooks: sources.length, registeredSources: Object.keys(registration.sources).length, checkOnly }))
