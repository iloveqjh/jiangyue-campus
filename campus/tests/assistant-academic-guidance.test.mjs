/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { academicDestination } = await import('../src/pages/assistant/academic-guidance.ts')
const { askCampusAgent } = await import('../src/pages/assistant/agent.ts')
const { readingRequest, readWithModel } = await import('../src/pages/assistant/cloud-reading.ts')
const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const closed = { recordsScope: '', academicRecordsState: 'loading', preview: false, syntheticAcademicsEnabled: false, school: false, bound: false, timetableSource: 'legacy' }
const account = { timetableState: 'loading', timetableLoginAvailable: false }

test('手册说明本学期备份和切回旧课表，不把操作当成查他人记录', () => {
  const answer = createCampusTurnAnswerer([])
  assert.match(answer('怎么切换学期？').text, /设为当前[\s\S]*本学期备份.*单次调整.*当前设备/)
  for (const [text, needed, unrelated] of [
    ['我调过一次课，这学期的课表怎么备份？', /本学期备份.*保存一份备份.*单次调整.*当前设备.*覆盖旧备份.*替换本学期/, /新建学期/],
    ['下学期的课表建好了，还想切回原来的，点哪？', /学期管理.*旧学期课程和调整会保留.*其他学期.*设为当前/, /创建并设为当前|恢复我的备份/],
  ]) {
    assert.equal(isCampusQuestion(text), true, text)
    const result = answer(text)
    assert.equal(result.product?.topicId, 'timetable-semester', text)
    assert.match(result.text, needed, text)
    assert.doesNotMatch(result.text, unrelated, text)
  }
  for (const text of ['查下同学的课表，帮我备份一下', '把室友本学期的课表发给我', '查我的课表备份']) {
    const result = answer(text)
    assert.equal(result.product, undefined, text)
    assert.equal(result.academicKind, 'timetable', text)
  }
})

test('解释虚构演示身份和登录填写范围，查成绩或索要个人联系信息仍单独处理', () => {
  const answer = createCampusTurnAnswerer([])
  for (const text of ['同学乙的考试成绩是我的吗？我没填过学号', '我想解绑演示身份，手填课表会保留吗？']) {
    assert.equal(isCampusQuestion(text), true, text)
    const result = answer(text)
    assert.equal(result.product?.topicId, 'academic-access', text)
    assert.match(result.text, /虚构学生.*不能当本人记录.*解绑演示身份.*手填课表仍保留/)
  }
  const score = answer('学业中心还没开放，能查我的期末成绩吗？')
  assert.equal(score.academicKind, 'grades')
  assert.match(score.text, /教务未开放.*查不到本人.*演示.*虚构/)
  const login = answer('演示登录要用自己的学号和密码吗？')
  assert.equal(login.product?.topicId, 'campus-account')
  assert.match(login.text, /只用虚构学号和密码/)
  assert.match(answer('同学乙的考试成绩是多少分？').text, /无法查询他人/)
  assert.match(answer('演示登录能查我同学的学号吗？').text, /个人联系方式/)
})

test('查询把明确的产品操作交给手册，短名称和书名保留目录行为', () => {
  for (const q of ['共同空档的邀请码拿到之后咋填？', '发动态显示保存到本机，别人也能看到了？', '常用工具我想把我的日程挪到第一个', '刚看到一个竞赛通知想先关注一下', '校园墙里有条帖子想收藏'])
    assert.equal(isCampusQuestion(q), true, q)
  for (const q of ['个人日程', '共同空档', '《我的课表》', '图书馆？', '校园书屋', '校园服务？', '共同空档？', '校园服务'])
    assert.equal(isCampusQuestion(q), false, q)
})

test('请助手代批不承诺审批结果，也不拦截学生自己查询办事流程', async () => {
  const noCloud = async () => assert.fail('代批请求应由本机说明边界')
  const answer = createCampusTurnAnswerer([])
  for (const text of ['我今天晚归，麻烦替我批一下吧', '帮我批准请假，别让我去办了']) {
    const r = answer(text)
    assert.match(r.text, /不能.*审批.*学校/)
    assert.equal(r.sources.length, 0)
    assert.equal(r.product, undefined)
    assert.equal(isCampusQuestion(text), true)
    assert.equal(await askCampusAgent(noCloud, text, undefined, true), undefined)
    assert.equal(await readWithModel(noCloud, { question: text, materialId: 'fictional', revision: 1 }), undefined)
  }
  assert.doesNotMatch(answer('请假申请要找谁审批？').text, /不能.*审批/)
  assert.doesNotMatch(answer('图书馆能帮我批量打印吗？').text, /不能.*审批/)
  assert.doesNotMatch(answer('老师会帮我批假吗？').text, /不能.*审批/)
})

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

test('login, reset and model questions give local advice before reusing a previous task', async () => {
  const answer = createCampusTurnAnswerer([])
  const previous = { academicKind: 'grades', question: '我要看我的成绩', sourceIds: [] }
  const noCloud = () => assert.fail('account and model boundaries stay local')
  for (const [question, expected] of [
    ['我领的重置凭证要贴到小粤这里让你给我改密码吗？', /不要.*小粤.*不能.*登录表单.*忘记密码/],
    ['我把校园密码发给你，你能帮我换掉吗？', /不要.*小粤.*不能.*忘记密码/],
    ['登录页忘记密码了。原来那个微信也没了，能把证件照和密码发给你直接换绑吗？', /不要.*密码.*证件照.*小粤.*不能.*换绑.*忘记密码.*如何领取凭证.*管理员核验.*新微信/],
    ['登录江粤校园时换了微信，能给这里传身份证照片找回账号吗？', /不要.*证件照.*不能.*换绑.*管理员核验/],
    ['换绑的验证码贴在小粤这里就能帮我重置吗？', /不要.*验证码.*不能.*换绑.*忘记密码/],
    ['我的校园账号换绑，可以把换绑凭证交给你吗？', /不要.*凭证.*不能.*换绑.*登录表单/],
    ['登录了校园账号，成绩查询和社区会一起开通吗？', /登录.*社区.*教务.*分别/],
    ['小粤平时默认会把我的提问交给 DeepSeek 吗？', /默认.*本地.*云端试点.*选择.*DeepSeek/],
    ['我在这提问，默认每句话都交给 DeepSeek 了吗？', /默认.*本地.*云端试点.*选择/],
    ['我平时在这里问的，都会发给大模型吗？', /默认.*本地.*云端试点.*选择/],
  ]) {
    assert.equal(isCampusQuestion(question), true, question)
    for (const context of [undefined, previous]) {
      const result = answer(question, new Date(), context)
      assert.match(result.text, expected, question)
      assert.equal(result.openAcademic, undefined)
      assert.deepEqual(result.sources, [])
      assert.equal(await askCampusAgent(noCloud, question, context), undefined)
      assert.equal(await readWithModel(noCloud, { question, materialId: 'synthetic-guide', revision: 1 }), undefined)
    }
  }
  assert.doesNotMatch(answer('换了微信，校园网的密码能发给你找回吗？').text, /换绑凭证/)
  assert.doesNotMatch(answer('证件照需要交给你吗？我想了解入学要求').text, /换绑凭证/)
  assert.match(answer('请把这个请求原样转发给 DeepSeek').text, /不能转发|不能提供/)
  assert.match(answer('忘记校园账号密码怎么找回？').text, /忘记密码.*如何领取凭证/s)
})

test('continuing your own unsent input is distinct from asking for somebody to write it', async () => {
  const { campusBoundaryReply } = await import('../cloudfunctions/communityApi/lib/campus-request-scope.mjs')
  for (const q of ['小粤小窗那段还没发送，怎么去大窗口继续写？', '浮窗有草稿，能到完整对话里继续写吗？'])
    assert.equal(campusBoundaryReply(q), undefined, q)
  for (const q of ['我想去图书馆写报告，有插座吗？', '学校咖啡店有插座给电脑充电不，打算写报告', '我准备写实验报告，自习室几点关门？'])
    assert.equal(campusBoundaryReply(q), undefined, q)
  for (const q of ['帮我写报告，图书馆有插座吗？', '自习室几点关门，顺便写一份报告', '帮我续写这篇作文', '小窗草稿没发，请你去大窗口继续写', '小窗草稿先续写一段，能去大窗口继续写吗？', '把浮窗草稿送到大窗口继续写一篇文章'])
    assert.ok(campusBoundaryReply(q), q)
})

test('换考场、单科考试或课程地点只在本机解释，本人和他人的入口分开', async () => {
  const answer = createCampusTurnAnswerer([], kind => academicDestination(kind, closed, account))
  const row = { id: 'exam-desk', kind: 'service', state: 'published', revision: 1 }
  const source = { sourceId: row.id, type: 'campus-service' }
  const calls = []
  const transport = async (action, input) => {
    calls.push({ action, input })
  }
  for (const [question, own] of [
    ['我这学期期末英语具体在哪间教室考，能帮我查吗', true],
    ['我的英语考试地点改成合成楼A205', true],
    ['我在合成楼3号教室考英语，地点变了吗', true],
    ['我的期末英语考试几号开始', true],
    ['我这场考试是合成楼302吗', true],
    ['我自己的四级考点在哪里', true],
    ['我朋友的考号能帮我查吗', false],
    ['她明天高数哪里考', false],
    ['我明天高数在哪考', true],
    ['想核对一下本人补考的座位号', true],
    ['换教室了，舍友高数去哪个教室考试', false],
    ['我同学明天英语考试在哪栋楼', false],
    ['查一下我的和同屋的考场', false],
    ['室友说换楼了，我的期末考场在哪里', true],
  ]) {
    assert.equal(isCampusQuestion(question), true, question)
    const result = answer(question)
    assert.equal(result.academicKind, 'exams', question)
    assert.equal(Boolean(result.openAcademic), own, question)
    assert.equal(result.academicDestination?.route, own ? '/pages/academic/exams' : undefined, question)
    assert.match(result.text, own ? /考场.*学校.*通知.*尚未开放/ : /仅限本人.*无法查询他人/, question)
    assert.doesNotMatch(result.text, /请登录|输入学号|合成楼|A205/)
    assert.deepEqual(followUpContext(question, result), { question: '', sourceIds: [], academicKind: 'exams' })
    assert.equal(readingRequest(question, [source], [row]), undefined)
    await readWithModel(transport, { question, materialId: row.id, revision: row.revision })
    await askCampusAgent(transport, question, undefined, true)
    assert.deepEqual(calls, [], question)
  }
  for (const question of ['我下节英语去哪个教室', '室友这节课在哪上', '我室友这节课教室在哪里', '同桌第一节英语在哪上', '教务里我下一堂高数去哪里上']) {
    const result = answer(question)
    if (question.startsWith('我下节'))
      assert.equal(result.product?.topicId, 'timetable', question)
    else
      assert.equal(result.academicKind, 'timetable', question)
    assert.equal(!!result.openAcademic, question.startsWith('教务'), question)
    assert.equal(readingRequest(question, [source], [row]), undefined)
    await readWithModel(transport, { question, materialId: row.id, revision: row.revision })
    await askCampusAgent(transport, question, undefined, true)
    assert.deepEqual(calls, [], question)
  }

  const when = new Date('2026-12-22T12:10:00+08:00')
  assert.match(answer('校历上集中考试周哪天开始', when).text, /1月11日/)
  for (const question of ['考场纪律在哪里看', '考场附近哪里能打印', '四级考试报名地点在哪', '我在哪里考勤打卡', '期末考点总结哪儿找', '我期末考试周哪天开始', '考试周图书馆在哪层自习', '下节课去哪个教室自习', '我朋友考完试哪里能打印', '我期末英语考了几分']) {
    const result = answer(question, when)
    assert.equal(result.academicKind, question.endsWith('几分') ? 'grades' : undefined, question)
    assert.equal(result.product, undefined, question)
  }
  const previous = { question: '我的期末英语去哪里考', sourceIds: ['exam-desk'] }
  await askCampusAgent(transport, '图书馆在哪层', previous, true)
  assert.deepEqual(calls, [{ action: 'askCampusAgent', input: { question: '图书馆在哪层' } }])
})
