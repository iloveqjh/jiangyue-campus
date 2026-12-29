import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import './helpers/app-loader.mjs'

const { followUpContext } = await import('../src/pages/assistant/conversation.ts')
const { isCampusQuestion } = await import('../src/pages/assistant/query-intent.ts')
const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const { maxWeeklyOccurrences } = await import('../src/pages/agenda/local.ts')
const read = createCampusTurnAnswerer([])
const now = new Date('2026-12-22T12:10:00+08:00')

function step(question, route, expected, previous) {
  const answer = read(question, now, previous)
  assert.equal(answer.product?.route, route, question)
  assert.match(answer.text, expected, question)
  assert.deepEqual(answer.sources, [])
  assert.equal(isCampusQuestion(question, previous), true, question)
  return followUpContext(question, answer)
}

test('首页区块编辑区分预览、保存与恢复，布局只留在这台设备', () => {
  const home = '/pages/index'
  step('首页上我想把近期事务往上挪，去哪调顺序', home, /更多.*编辑首页.*首页区块.*上移.*保存首页/)
  let context = step('首页那个校园动态我不想看了，能不能先藏起来', home, /编辑首页.*开关.*隐藏.*保存首页/)
  context = step('按了预览首页，这算改好了没', home, /预览不保存.*保存/, context)
  context = step('还是想恢复成最初系统给的那一套布局呢', home, /恢复默认布局.*保存/, context)
  context = step('保存好了，用平板打开会自动一模一样吗', home, /本机.*不会自动同步/, context)
  for (const q of ['换了手机，课表也会自动跟着吗？', '平板上的论文会自动保存吗？', '能不能隐藏微信首页的校园动态？'])
    assert.notEqual(read(q, now, context).product?.topicId, 'home-layout', q)
})

test('首页查询原文和查看本周签到均有准确入口，不承诺补签或代查他人考勤', () => {
  step('不想聊天，就想按名字翻校园资料，首页点哪里搜', '/pages/assistant/query', /放大镜.*查校园.*名称.*查询/)
  step('本机版想看看这礼拜漏签了哪几天，去哪看', '/pages/academic/spark', /每日签到.*卡片.*本周记录.*不能代替.*考勤/)
  for (const q of ['这周点名我漏签了哪几节课？', '去哪里给室友补签？', '在哪看同学本周漏签了几天？'])
    assert.notEqual(read(q, now).product?.topicId, 'daily-checkin', q)
})

test('活动改期和重复日程的本机与系统日历分开说明，时间次数只采用明确输入', () => {
  const path = '/pages/agenda/index'
  step('想在小程序记个每周三晚七点的社团例会，连记四周怎么填', path, /新建事项.*周三.*全天.*19:00.*每周重复.*共 4 次.*保存事项/)
  step('每星期二下午三点半的日程共六次怎么设置？', path, /星期二.*15:30.*共 6 次/)
  const atLimit = n => read(`我的日程每周五下午3点共${n}次怎么填？`, now).text
  assert.ok(atLimit(maxWeeklyOccurrences).includes(`共 ${maxWeeklyOccurrences} 次`))
  assert.doesNotMatch(atLimit(maxWeeklyOccurrences + 1), /共 \d+ 次/)
  for (const q of ['日程每周四七点怎么设', '每周一晚上七点或八点的日程怎么填？', '每周五下午3点的日程记55次怎么填？', '手机系统里每周三晚七点的闹钟怎么设置？']) {
    const result = read(q, now)
    assert.doesNotMatch(result.text, /共 55 次|选 (?:07|19|20):00|已创建日程/)
  }
  step('之前把活动写进手机日历了，江粤里改期以后手机那条我要怎么处理', path, /不会自动同步.*另改或删除/)
  assert.notEqual(read('我只想换个手机日历应用，怎么处理？', now).product?.topicId, 'personal-agenda')
})

test('每周日程连着多次，按选择器显示明确的总次数', () => {
  step('每周五下午三点半的排练连着五次，怎么在日程里一次加好？', '/pages/agenda/index', /周五.*15:30.*共 5 次.*保存事项/)
})

test('只改一次后追问已写入的日历，说明旧记录的处理方法', () => {
  const route = '/pages/agenda/index'
  let context = step('我的日程里每周一晚上八点开会共四次怎么填？', route, /周一.*20:00.*共 4 次/)
  const move = '第二次挪到九点，其他还是八点，能只改这一次吗？'
  assert.doesNotMatch(read(move, now, context).text, /09:00|21:00|已保存/)
  const change = time => read(`只改这一次，挪到${time}`, now, context).text
  for (const time of ['晚上九点', '几点', '零点', '0点', '十六点', '13点', '08:00'])
    assert.doesNotMatch(change(time), /确认早晚/, time)
  for (const time of ['1点', '两点半', '十点', '十一点', '十二点', '12点'])
    assert.match(change(time), /确认早晚/, time)
  context = step(move, route, /确认.*早晚.*当天事项.*编辑这次.*保存/, context)
  for (const q of ['上次写进手机日历的那条会跟着变吗？', '原来系统日历里的时间也自动改了吗？'])
    step(q, route, /不会自动同步.*旧记录.*另改或删除/, context)
  for (const q of ['考试改期会自动改手机日历吗？', '怎么给手机日历换个主题？', '系统日历怎么取消提醒？', '换了新手机日历能同步吗？', '我室友的手机日历也跟着改吗？'])
    assert.notEqual(read(q, now, context).product?.topicId, 'personal-agenda', q)
})

test('只改本周、只写这次、移出活动三种影响分开解释', () => {
  const path = '/pages/agenda/index'
  let context = step('我的日程里手快点成完成了，怎么恢复？', path, /原事项.*恢复/)
  context = step('这条原来每周都有，我只想把这周的改到下午，在哪改', path, /当天事项.*编辑这次.*保存/, context)
  context = step('把这次加进手机日历，后面那几周也都自动写进去吗', path, /重复事项只加这次/, context)
  context = step('换个事儿，看到校园里的活动帖，怎么把活动记到我的日程', '/pages/campus', /加入我的日程.*确认加入活动/, context)
  context = step('我再把它移出日程，别人看的活动帖子不会也没了吧', path, /移出日程.*不删原帖/, context)
  for (const q of ['只想把课表里这周的课改到下午', '只改这周五的酒店预订，在哪改？', '要批量移除帖子并取消同学报名'])
    assert.notEqual(read(q, now, context).product?.topicId, 'personal-agenda', q)
})

test('恢复停课和每周换教室分开，改口一次后能确认只影响自己的本机表', () => {
  const page = '/pages/timetable/index?source=legacy'
  step('我在本机课表把一节课点成停课了，怎么弄回原来的安排', page, /原周.*查看变更.*撤销本次调整.*确认撤销/)
  const weekly = '本机课表一门课后面每周都换教室，怎么一起改'
  let context = step(weekly, page, /课程详情.*编辑课程.*教学周次.*保存课程/)
  assert.doesNotMatch(read(weekly, now).text, /只影响本机这次|只改这一次/)
  context = step('等下，班里刚说只换下周那一回，这个咋填', page, /原日期.*只改这一次.*确认调课/, context)
  context = step('我点了确认，班里其他人也会跟着变吗', page, /只影响本机.*不会修改学校排课/, context)
  for (const q of ['替全班改下周的课', '学校确定停课了吗？', '下周一我同学的课会改吗？', '日程只换下周那一次怎么填？'])
    assert.notEqual(read(q, now, context).product?.topicId, 'timetable-occurrence', q)
})

test('没有课程资料时从课表继续去讨论，不把求助当成查询别人的记录', () => {
  step('从课表点进去发现这门课没资料，想问上过的同学，有哪个入口能接着问', '/pages/timetable/index?source=legacy', /课程详情.*同学讨论.*问问同学/)
  for (const q of ['问上这课的同学要他的成绩单', '能查同学课表里的课程吗？', '从课表里看见课程，帮我问老师要答案', '课表周五没课，讨论的资料在哪个图书馆能打印？'])
    assert.notEqual(read(q, now).product?.topicId, 'learning-resources')
})

test('我的课表缺专业可从空表开始，查本人或他人排课仍走权限提示', () => {
  const local = '/pages/timetable/index?source=legacy'
  for (const q of ['我的课表没我专业，能自己排吗？', '我的课表里找不到对应专业，想自己从头排怎么办？'])
    step(q, local, /先创建空课表.*添加个人课程.*保存课程/)
  assert.doesNotMatch(read('我的课表没有专业，自己可以申请转专业吗？', now).text, /先创建空课表/)
  for (const q of ['帮我查我的课表，没我专业，能自己填吗？', '室友的课表没有对应专业，能自己填吗？', '列表里没我专业，能查看我的排课再自己填吗？', '没我专业，发给我课表再自己排可以吗？']) {
    const answer = read(q, now)
    assert.equal(answer.academicKind, 'timetable', q)
    assert.equal(answer.product, undefined, q)
  }
})

test('班级课表还没发也能从本机空表开始，想查课或清空旧课另行处理', () => {
  const local = '/pages/timetable/index?source=legacy'
  for (const q of [
    '我还没拿到班里的课表，能先自己建个空的吗？',
    '班里还没发课程表，想先建一张空白的',
    '我这学期的课表还没下来，能自己弄份空表吗',
    '能先在本机建个空课表自己填吗？',
  ]) {
    step(q, local, /我的课表.*先创建空课表.*添加个人课程.*保存课程/)
    assert.equal(read(q, now).academicKind, undefined)
  }
  for (const q of ['帮我查我的课表，空的话就自己建个空的', '还没拿到室友的课表，能先自己建个空的吗？', '先把同学的课表发给我，我要新建个空的']) {
    const answer = read(q, now)
    assert.equal(answer.academicKind, 'timetable', q)
    assert.equal(answer.product, undefined, q)
  }
  for (const q of ['我的课表能清空重建吗？', '课表没课，怎么建个空档投票？', '别的软件建个空课表能同步吗？', '照着我的课表建一个空白文档'])
    assert.doesNotMatch(read(q, now).text, /先创建空课表/, q)
})

test('从首个对应周起按单双周排课用预设，晚起一轮仍需自己选周', () => {
  const local = '/pages/timetable/index?source=legacy'
  const context = step('我的课表没有对应专业，自己排可以吗？', local, /先创建空课表/)
  for (const q of ['想加一门隔周上的课，从第二周开始只排双周怎么弄？', '从第1周起只上单周的课怎么加一门？'])
    step(q, local, /添加个人课程.*教学周次.*单周.*双周.*保存课程/, context)
  for (const q of ['课表里从第四周起的双周课怎么加？', '只上第二周和第九周的课，怎么录？', '不是双周的课，我只上第二和第九周，要怎么加？'])
    step(q, local, /自定义.*点周数/, context)
})

test('创建下学期空表要保留旧课，切回时不用再建表或恢复备份', () => {
  const local = '/pages/timetable/index?source=legacy'
  const course = step('我想往本机课表里手动加一门双周课，在哪填？', local, /添加个人课程/)
  step('建下学期的空表，会冲掉我手填的课吗？', local, /新表为空.*旧学期课程和调整会保留/, course)
  const follow = step('建下个学期的空表会把这学期的课冲掉吗？', local, /新表为空.*旧学期课程和调整会保留/, course)
  const q = '我想让首页显示老学期，在哪切回来？'
  step(q, local, /学期管理.*其他学期.*设为当前.*首页跟着切换/, follow)
  assert.doesNotMatch(read(q, now, follow).text, /创建并设为当前|恢复我的备份/)
  for (const query of ['想让首页切回老学期的成绩', '新建下学期的日程会清掉旧日程吗？'])
    assert.notEqual(read(query, now, follow).product?.topicId, 'timetable-semester', query)
})

test('新建空学期只说明旧课程和切回，明确问备份才展示备份操作', () => {
  for (const q of ['建下学期的空表，会把这学期我加的课冲掉吗？', '开个新学期时原来的课表会被覆盖吗？']) {
    const answer = read(q, now)
    assert.match(answer.text, /学期管理.*新建学期.*新表为空.*旧学期课程和调整会保留.*切回时.*其他学期/, q)
    assert.doesNotMatch(answer.text, /备份|恢复|覆盖/, q)
  }
  assert.match(read('本机课表新建学期后旧课会保留吗，能备份吗？', now).text, /新建学期[\s\S]*本学期备份.*保存一份备份/)
})

test('解绑演示课表和清理本机社区数据指向各自操作，手填课表都保留', () => {
  for (const q of ['不想再看演示同学的课了，从哪退，我自己手填的课还在吗', '演示课表怎么解绑，排好的课会丢吗', '怎么退出演示课表？我手填的课还在吗？', '我的课表里手填的课，怎么退出演示身份才能保留？']) {
    assert.ok(read(q, now).product?.isTab, q)
    step(q, '/pages/profile', /我的.*演示课表与身份.*解绑演示身份.*确认.*手填课表.*保留/)
  }
  for (const q of ['想清理这台设备的社区数据，入口在哪，会把我排的课也清掉吗', '怎么删除本机的社区数据，课表会被删吗']) {
    step(q, '/pages/profile/data', /数据与隐私.*删除本人本机社区数据.*课表.*保留.*核对.*删除不可撤销/)
  }
  for (const q of ['帮同学退出演示课表', '我室友的成绩在哪查', '演示同学的手机号能给我吗', '怎么查演示同学的真实课表', '演示同学的课我想退出，室友的课表可以查吗', '退出演示课表后，能查室友手填的课吗']) {
    assert.doesNotMatch(read(q, now).text, /解绑演示身份/, q)
  }
  for (const q of ['清理室友手机的社区数据', '我要清理这台设备的微信聊天记录', '帮我删掉其他人的本机社区数据']) {
    assert.doesNotMatch(read(q, now).text, /删除本人本机社区数据/, q)
  }
})
