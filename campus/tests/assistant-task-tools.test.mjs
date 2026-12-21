import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { requestAssistantTask, missingCourseFields, resolveAssistantTaskChoice } = await import('../src/pages/assistant/task-tools.ts')
const { beginAssistantTask, cancelAssistantTask, finishAssistantTask, readAssistantCourseDraft, takeAssistantTaskReceipt } = await import('../src/pages/assistant/tool-state.ts')

test('小粤只接受本轮允许的工具动作、真实日期和可填写的本机课表参数', async () => {
  const response = data => async () => ({ ok: true, data })
  assert.equal(await requestAssistantTask(response({ mode: 'calendar', date: '2026-02-30' }), '校历', 'calendar'), undefined)
  assert.equal(await requestAssistantTask(response({ mode: 'calendar', date: '2026-12-18' }), '编辑课表', 'course'), undefined)
  assert.equal(await requestAssistantTask(response({ mode: 'course', draft: { startPeriod: 9, endPeriod: 3 } }), '编辑课表', 'course'), undefined)
  const draft = await requestAssistantTask(response({ mode: 'course', draft: { name: '合成课程', weekday: 4 } }), '编辑课表', 'course')
  assert.deepEqual(missingCourseFields(draft.draft), ['节次', '教学周'])
})

test('页面草稿同样拒绝旧教学周和仍未确定的地点', async () => {
  const draft = { name: '合成陶艺', weekday: 3, startPeriod: 3, endPeriod: 4, weeks: [7], location: '合成教室R03' }
  const answer = async (question, reply = draft) => requestAssistantTask(async () => ({ ok: true, data: { mode: 'course', draft: reply } }), question, 'course')
  const pendingWeek = await answer('教学周第7周尚未确定。')
  assert.deepEqual(missingCourseFields(pendingWeek.draft), ['教学周'])
  assert.equal((await answer('地点原来是合成教室R03，现在还没选好。')).draft.location, undefined)
  assert.equal((await answer('原来第7周，现在确认第8周。')).draft.weeks, undefined)
  assert.deepEqual((await answer('原来第7周，现在确认第8周。', { ...draft, weeks: [8] })).draft.weeks, [8])
  assert.equal((await answer('地点原来是合成教室R03，现在确认是合成教室R07。')).draft.location, undefined)
  assert.equal((await answer('地点原来是合成教室R03，现在确认是合成教室R07。', { ...draft, location: '合成教室R07' })).draft.location, '合成教室R07')
  assert.deepEqual(missingCourseFields((await answer('星期原先是周三，现在确认周五。')).draft), ['星期'])
  assert.equal((await answer('星期原先是周三，现在确认周五。', { ...draft, weekday: 5 })).draft.weekday, 5)
  assert.deepEqual(missingCourseFields((await answer('节次原先第3到4节，现在改成第5到6节。')).draft), ['节次'])
  assert.deepEqual((await answer('节次原先第3到4节，现在改成第5到6节。', { ...draft, startPeriod: 5, endPeriod: 6 })).draft, { ...draft, startPeriod: 5, endPeriod: 6 })
})

test('小粤页面交接的回执只读一次，旧卡、取消或不匹配日期无效', () => {
  const date = '2026-12-17'
  const id = beginAssistantTask({ mode: 'calendar', date })
  finishAssistantTask(id, { mode: 'calendar', date: '2026-12-18' })
  assert.equal(takeAssistantTaskReceipt(id), undefined)
  const old = beginAssistantTask({ mode: 'course', draft: { name: '合成课程' } })
  const active = beginAssistantTask({ mode: 'calendar', date })
  assert.equal(readAssistantCourseDraft(old), undefined)
  cancelAssistantTask(old)
  finishAssistantTask(active, { mode: 'calendar', date })
  assert.deepEqual(takeAssistantTaskReceipt(active), { mode: 'calendar', date })
  assert.equal(takeAssistantTaskReceipt(active), undefined)
})

test('双任务二选一保留所选原日期或课程字段', () => {
  const calendar = '帮我打开2026年12月10日的校历'
  const course = '把合成声学记到本机课表'
  const original = `${calendar}，同时${course}，周四第3节第5周。`
  assert.deepEqual(resolveAssistantTaskChoice(original, '先看校历。'), { mode: 'calendar', question: calendar })
  assert.deepEqual(resolveAssistantTaskChoice(original, '那先录课吧。'), { mode: 'course', question: `${course}，周四第3节第5周` })
  assert.deepEqual(resolveAssistantTaskChoice(`${course}，第5周；然后${calendar}。`, '本机课表'), { mode: 'course', question: `${course}，第5周` })
})

test('原话缺日期、任务边界不明或带私密内容时只在本机补问', () => {
  const course = '把合成声学记到本机课表'
  for (const original of [
    `打开校历，同时${course}`,
    `打开明天的校历并${course}`,
    `打开明天校历，打开后天的校历，同时${course}`,
    `打开明天的校历顺便发个帖子，同时${course}`,
    `打开明天的校历，同时${course}，我的验证码是合成占位`,
    '帮我安排下周三的事。',
  ])
    assert.deepEqual(resolveAssistantTaskChoice(original, '先打开校历'), { mode: 'calendar' })

  const original = `打开明天的校历，同时${course}`
  for (const independent of ['都要', '取消', '打开明天的校历', '我的室友想查成绩'])
    assert.equal(resolveAssistantTaskChoice(original, independent), undefined)
  assert.deepEqual(resolveAssistantTaskChoice(original, '先录课再看校历'), { mode: 'clarify' })
})

test('短选择可以点名任务、请求动作或指定先后，真正改期与否定按新问题处理', () => {
  const calendar = '帮我看校历'
  const day = '日期是2026年12月14日'
  const course = '把合成摄影放进本机课表'
  const schedule = '周三第4节第7周'
  const original = `${calendar}，${day}，也${course}，${schedule}`
  for (const answer of ['请先替我翻开日历那一项吧', '请先开日历这一项', '把日期排在第一', '我先选校历', '日历放前面看', '校历先']) {
    assert.deepEqual(resolveAssistantTaskChoice(original, answer), { mode: 'calendar', question: `${calendar}，${day}` })
  }
  for (const answer of ['本地课表先做', '先预填课程这个吧', '先把这门课程存进本机课表', '课表的事先处理']) {
    assert.deepEqual(resolveAssistantTaskChoice(original, answer), { mode: 'course', question: `${course}，${schedule}` })
  }
  for (const answer of ['先打开12月15日的校历', '把合成设计加进课表', '先查看我的课表', '不先开校历', '先存这门课再开校历', '校历还是课表']) {
    assert.equal(resolveAssistantTaskChoice(original, answer), undefined, answer)
  }
  assert.deepEqual(resolveAssistantTaskChoice(`翻明天或者后天的校历，同时${course}`, '先选校历'), { mode: 'calendar' })
})

test('引号内的课程名可以带标点和任务词，两个分支各自保留参数', () => {
  const calendar = '帮我打开2026年12月15日的校历'
  const course = '把「合成日历，同时看」加进本机课表'
  const original = `${calendar}，同时${course}，周一第2节，第7周。`
  assert.deepEqual(resolveAssistantTaskChoice(original, '校历先'), { mode: 'calendar', question: calendar })
  assert.deepEqual(resolveAssistantTaskChoice(original, '课表的事先处理'), { mode: 'course', question: `${course}，周一第2节，第7周` })
  assert.deepEqual(resolveAssistantTaskChoice(original.replace('」', ''), '校历先'), { mode: 'calendar' })
  assert.deepEqual(resolveAssistantTaskChoice(original.replace('合成日历', '我的账号是占位'), '校历先'), { mode: 'calendar' })
})

test('序号按原话里的任务顺序选择，分支不清时继续本地澄清', () => {
  const calendar = '请打开2026年12月27日的校历'
  const courseStart = '把合成口译录进本机课表'
  const times = '周四第5节第9周'
  const course = `${courseStart}，${times}`
  const firstCalendar = `${calendar}，同时${course}`
  const firstCourse = `${course}，同时${calendar}`
  assert.deepEqual(resolveAssistantTaskChoice(firstCalendar, '第一个先走。'), { mode: 'calendar', question: calendar })
  assert.deepEqual(resolveAssistantTaskChoice(firstCourse, '第一个先走。'), { mode: 'course', question: course })
  assert.deepEqual(resolveAssistantTaskChoice(firstCourse, '先做第二项吧。'), { mode: 'calendar', question: calendar })
  assert.deepEqual(resolveAssistantTaskChoice(firstCourse, '先做第三项。'), { mode: 'clarify' })
  assert.deepEqual(resolveAssistantTaskChoice(`${calendar}并${course}`, '第一个先走。'), { mode: 'clarify' })
  assert.deepEqual(resolveAssistantTaskChoice(`打开哪天的校历还不确定，同时${course}`, '第一个先走。'), { mode: 'calendar' })
})

test('暂缓一个分支只规划明确选择的另一项，防止无日期回退到今天', () => {
  const calendar = '请打开2026年12月27日的校历'
  const course = '把合成统计加入本机课表'
  const original = `${calendar}，同时${course}`
  assert.deepEqual(resolveAssistantTaskChoice(original, '课程先不动，校历先打开。'), { mode: 'calendar', question: calendar })
  assert.deepEqual(resolveAssistantTaskChoice(original, '把课表先放一放。校历先打开。'), { mode: 'calendar', question: calendar })
  assert.deepEqual(resolveAssistantTaskChoice(original, '课表晚点再处理，先翻日历。'), { mode: 'calendar', question: calendar })
  assert.deepEqual(resolveAssistantTaskChoice(original, '先别看校历；本机课表先来。'), { mode: 'course', question: course })
  assert.deepEqual(resolveAssistantTaskChoice(original, '课程先不动，帮我打开12月29日的校历。'), { mode: 'calendar', question: '帮我打开12月29日的校历' })
  assert.deepEqual(resolveAssistantTaskChoice(original, '课程先不动，帮我打开下个月的校历。'), { mode: 'calendar', question: '帮我打开下个月的校历' })
  assert.deepEqual(resolveAssistantTaskChoice(original, '课程先不动，先录课。'), { mode: 'clarify' })
  assert.deepEqual(resolveAssistantTaskChoice(original, '第一个先不要动，校历先打开。'), { mode: 'clarify' })
  assert.deepEqual(resolveAssistantTaskChoice(original, '课程先不动，校历打开吧，随便哪个日期。'), { mode: 'clarify' })
  assert.deepEqual(resolveAssistantTaskChoice(original, '课程晚点，还是校历先打开吧。'), { mode: 'clarify' })
  assert.deepEqual(resolveAssistantTaskChoice(original, '先打开那份校历。'), { mode: 'clarify' })
  assert.deepEqual(resolveAssistantTaskChoice(original, '课程明天再看，校历先打开吧。'), { mode: 'clarify' })
  assert.equal(resolveAssistantTaskChoice(original, '先打开下个月的校历。'), undefined)
  assert.deepEqual(resolveAssistantTaskChoice(`打开校历，同时${course}`, '课程先不动，校历先打开。'), { mode: 'calendar' })
})
