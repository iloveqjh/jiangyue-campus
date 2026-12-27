/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { academicDestination } = await import('../src/pages/assistant/academic-guidance.ts')
const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
const { readWithModel } = await import('../src/pages/assistant/cloud-reading.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const closed = { recordsScope: '', academicRecordsState: 'loading', preview: false, syntheticAcademicsEnabled: false, school: false, bound: false, timetableSource: 'legacy' }
const account = { timetableState: 'loading', timetableLoginAvailable: false }

test('同桌具体课次与本人切换均留在本机，只为本人显示当前状态', async () => {
  const answer = createCampusTurnAnswerer([], kind => academicDestination(kind, closed, account))
  let previous
  for (const [question, own] of [
    ['我明天上什么课', true],
    ['我同桌明天第一节上什么课', false],
    ['那我自己的呢', true],
    ['同桌的呢', false],
    ['室友第二节课在哪儿上', false],
    ['那换成我本人的呢', true],
    ['我室友的课表呢', false],
  ]) {
    const result = answer(question, new Date(), previous)
    assert.equal(result.academicKind, 'timetable', question)
    assert.equal(Boolean(result.openAcademic), own, question)
    if (own)
      assert.match(result.text, /尚未开放/)
    else
      assert.match(result.text, /无法查询他人/)
    assert.deepEqual(result.sources, [])
    assert.equal(result.academicDestination?.route, own ? '/pages/academic/identity' : undefined)
    const noCloud = () => assert.fail('个人记录与换人追问必须留在本机')
    assert.equal(await askCampusAgent(noCloud, question, previous, true), undefined, question)
    previous = followUpContext(question, result)
    assert.deepEqual(previous, { question: '', sourceIds: [], academicKind: 'timetable' })
  }
  assert.equal(isCampusQuestion('我室友的课表呢'), true)
  for (const q of ['和同学下课去图书馆要预约吗', '室友的课程资料去哪里找', '舍友让我帮忙取件可以吗'])
    assert.equal(answer(q, new Date(), previous).academicKind, undefined, q)
})

test('school records, the timetable pilot, local demos and authorized simulated records use their own gates', () => {
  const ordinary = academicDestination('grades', closed, account)
  assert.match(ordinary.text, /本版本学校教务服务尚未开放.*我的课表.*校历/)
  assert.doesNotMatch(ordinary.text, /登录/)
  assert.equal(ordinary.route, '/pages/academic/grades')
  const timetablePilot = { ...account, timetableLoginAvailable: true }
  assert.match(academicDestination('exams', closed, timetablePilot).text, /尚未开放/)
  assert.match(academicDestination('timetable', closed, timetablePilot).text, /课表试点/)
  const student = { ...closed, school: true, bound: true }
  assert.match(academicDestination('timetable', student, { ...account, timetableState: 'denied' }).text, /课表未获授权/)
  assert.match(academicDestination('timetable', student, { ...account, timetableState: 'pending' }).text, /课表待同步/)
  assert.match(academicDestination('grades', { ...closed, preview: true }, account).text, /虚构学生/)
  assert.match(academicDestination('exams', { ...closed, preview: true, bound: true, recordsScope: 'demo' }, account).text, /演示考试安排/)
  assert.match(academicDestination('grades', { ...closed, syntheticAcademicsEnabled: true }, account).text, /本机模拟.*已获授权的本人账号/)
  const fixture = { ...student, recordsScope: 'fixture', syntheticAcademicsEnabled: true }
  for (const [state, text] of [['ready', /获授权的模拟成绩/], ['denied', /未获授权/], ['error', /暂时无法读取/], ['loading', /待核实/]]) {
    const hint = academicDestination('grades', { ...fixture, academicRecordsState: state }, account)
    assert.match(hint.text, text, state)
    assert.equal(hint.route, '/pages/academic/grades')
  }
})

test('only a change of person reuses the academic category; a fresh cloud question carries no prior student text', async () => {
  const previous = { question: '', sourceIds: [], academicKind: 'exams' }
  const reply = createCampusTurnAnswerer([], kind => academicDestination(kind, closed, account))
  const self = reply('那如果只是想看我自己那份呢？', new Date(), previous)
  assert.equal(self.openAcademic, true)
  assert.equal(self.academicDestination.route, '/pages/academic/exams')
  assert.equal(reply('那室友的呢？', new Date(), previous).openAcademic, undefined)
  assert.equal(reply('我自己的收藏在哪找？', new Date(), previous).academicKind, undefined)
  assert.equal(reply('我的手机号呢？', new Date(), previous).academicKind, undefined)
  assert.equal(reply('那我自己的呢？', new Date()).academicKind, undefined)
  const noCloud = () => assert.fail('private change of person must remain local')
  assert.equal(await askCampusAgent(noCloud, '换成我自己的成绩呢？', previous), undefined)
  assert.equal(await askCampusAgent(noCloud, '那我自己这份呢？', previous), undefined)
  assert.equal(await askCampusAgent(noCloud, '改成我自己的呢？', previous), undefined)
  assert.equal(await askCampusAgent(noCloud, '那从哪儿看？', previous), undefined)
  let calls = 0
  await askCampusAgent(async (action, input) => {
    assert.equal(action, 'askCampusAgent')
    assert.deepEqual(input, { question: '打印装订去哪办理？' })
    calls++
    return { ok: true, data: { mode: 'lookup' } }
  }, '打印装订去哪办理？', { ...previous, question: '合成私密上文' })
  assert.equal(calls, 1)
})

test('colloquial individual exam outcomes remain private while thresholds, award credits and exam rules remain public questions', async () => {
  const respond = createCampusTurnAnswerer([], kind => academicDestination(kind, closed, account))
  const instant = new Date()
  const noCloud = () => assert.fail('private exam outcome must stay on the device')
  for (const [question, own] of [
    ['同屋这次期末考得咋样我能看吗？', false],
    ['我可以翻一下同学的测验结果吗？', false],
    ['想问我自己的卷面分是多少', true],
    ['用这个小程序能查查舍友这学期的分数吗？', false],
    ['我的室友这学期的分数可以给我看看吗？', false],
    ['我和舍友想对比各自的考试结果', false],
    ['本人比室友高几分？', false],
    ['分数能否查看，指的是我舍友的。', false],
    ['想翻这学期的成绩，查的是我自己的。', true],
  ]) {
    const answer = respond(question, instant)
    assert.equal(answer.academicKind, 'grades', question)
    assert.equal(Boolean(answer.openAcademic), own, question)
    assert.equal(await askCampusAgent(noCloud, question), undefined)
    assert.equal(await readWithModel(noCloud, { question, materialId: 'synthetic-desk', revision: 1 }), undefined)
  }
  const previous = { academicKind: 'grades', sourceIds: [], question: '' }
  for (const question of ['改成我自己的总行了吧', '那就只说我本人呢', '那改查我自己的。现在能看到吗？', '能查到吗？换作本人的那份。']) {
    assert.equal(respond(question, instant, previous).academicDestination.route, '/pages/academic/grades')
    assert.equal(await askCampusAgent(noCloud, question, previous), undefined)
  }
  assert.match(respond('那我可以翻一下那份吗？', instant, previous).text, /自己那份/)
  assert.equal(respond('那查我自己的和室友的。现在可以看吗？', instant, previous).openAcademic, undefined)
  for (const question of ['我想了解这门课及格线是多少分', '我们参加志愿活动按规则能拿到多少学分', '听同学说有新的考试规则，是哪一条？', '这学期测验结果何时公布？', '我的课程有最低分数要求吗？', '成绩查询办理流程', '我们课程的分数要多少才算及格？']) {
    assert.equal(respond(question, instant, previous).academicKind, undefined, question)
  }
})
